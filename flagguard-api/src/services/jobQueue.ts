import crypto from 'crypto';
import { EventEmitter } from 'events';
import { AsyncJobRecord, VariantAuditReport } from '@flagsight/core';
import { config } from '../config';

/**
 * Global bounded semaphore to cap concurrent Chromium contexts across all requests.
 * Prevents Docker OOM when multiple users trigger VariantLens simultaneously.
 */
export class Semaphore {
  private current = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.current >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.current++;
    try {
      return await fn();
    } finally {
      this.current--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export const playwrightSemaphore = new Semaphore(config.playwrightConcurrency);

export interface JobEvent {
  event: 'progress' | 'variant_result' | 'completed' | 'failed';
  data: any;
}

export class JobQueueService {
  private jobs = new Map<string, AsyncJobRecord>();
  private eventHistory = new Map<string, JobEvent[]>();
  private pruneTimers = new Map<string, NodeJS.Timeout>();
  private dedupeIndex = new Map<string, string>();
  private jobDedupeKeys = new Map<string, string>();
  private emitter = new EventEmitter();
  private readonly MAX_JOBS = config.jobQueueMaxJobs;
  private readonly TTL_MS = config.jobTtlMs;
  private readonly SCREENSHOT_TTL_MS = config.jobScreenshotTtlMs;
  private readonly EVENT_HISTORY_PRUNE_MS = config.jobEventHistoryPruneMs;

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  createOrCoalesceJob<T>(
    type: 'lens' | 'drift',
    total = 1,
    dedupeKey?: string
  ): { job: AsyncJobRecord<T>; coalesced: boolean } {
    if (dedupeKey) {
      const existingId = this.dedupeIndex.get(dedupeKey);
      if (existingId) {
        const existing = this.jobs.get(existingId);
        if (existing && (existing.status === 'queued' || existing.status === 'running')) {
          return { job: existing as AsyncJobRecord<T>, coalesced: true };
        }
        this.dedupeIndex.delete(dedupeKey);
      }
    }

    const job = this.createJob<T>(type, total);
    if (dedupeKey) {
      this.dedupeIndex.set(dedupeKey, job.id);
      this.jobDedupeKeys.set(job.id, dedupeKey);
    }
    return { job, coalesced: false };
  }

  createJob<T>(type: 'lens' | 'drift', total = 1): AsyncJobRecord<T> {
    this.evictOldJobs();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const job: AsyncJobRecord<T> = {
      id,
      type,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      progress: 0,
      total,
      partialReports: type === 'lens' ? [] : undefined,
    };
    this.jobs.set(id, job);
    this.eventHistory.set(id, []);
    return job;
  }

  getJob(id: string): AsyncJobRecord | undefined {
    return this.jobs.get(id);
  }

  markRunning(id: string) {
    const job = this.jobs.get(id);
    if (job) {
      job.status = 'running';
      job.updatedAt = new Date().toISOString();
    }
  }

  emitVariantResult(id: string, report: VariantAuditReport, _index: number, total: number) {
    const job = this.jobs.get(id);
    if (!job) return;
    if (!job.partialReports) job.partialReports = [];
    job.partialReports.push(report);
    job.progress = job.partialReports.length;
    job.total = total;
    job.updatedAt = new Date().toISOString();

    this.publish(id, {
      event: 'variant_result',
      data: { report, progress: job.progress, total },
    });
  }

  completeJob<T>(id: string, result: T) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'completed';
    job.progress = job.total;
    job.result = result;
    // Free duplicated partialReports once final result is stored
    job.partialReports = undefined;
    job.updatedAt = new Date().toISOString();

    // Strip duplicated screenshots from earlier variant_result history entries
    const hist = this.eventHistory.get(id);
    if (hist) {
      for (const evt of hist) {
        if (evt.event === 'variant_result' && evt.data?.report?.screenshotBase64) {
          evt.data = {
            ...evt.data,
            report: { ...evt.data.report, screenshotBase64: undefined },
          };
        }
      }
    }

    this.publish(id, { event: 'completed', data: { result } });
    this.releaseDedupeKey(id);
    this.scheduleEventHistoryPrune(id);
  }

  failJob(id: string, error: string) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'failed';
    job.error = error;
    job.partialReports = undefined;
    job.updatedAt = new Date().toISOString();
    this.publish(id, { event: 'failed', data: { error } });
    this.releaseDedupeKey(id);
    this.scheduleEventHistoryPrune(id);
  }

  subscribe(id: string, listener: (evt: JobEvent) => void): () => void {
    // Replay past events so late subscribers do not miss earlier variant results.
    // If eventHistory was pruned (>60s after completion), synthesize a terminal event from job state.
    const past = this.eventHistory.get(id);
    if (past && past.length > 0) {
      for (const evt of past) {
        listener(evt);
      }
    } else {
      const job = this.jobs.get(id);
      if (job?.status === 'completed') {
        listener({ event: 'completed', data: { result: job.result } });
      } else if (job?.status === 'failed') {
        listener({ event: 'failed', data: { error: job.error || 'Job failed' } });
      }
    }

    const channel = `job:${id}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  private publish(id: string, evt: JobEvent) {
    const hist = this.eventHistory.get(id);
    if (hist) hist.push(evt);
    this.emitter.emit(`job:${id}`, evt);
  }

  private releaseDedupeKey(id: string) {
    const key = this.jobDedupeKeys.get(id);
    if (key) {
      this.jobDedupeKeys.delete(id);
      if (this.dedupeIndex.get(key) === id) {
        this.dedupeIndex.delete(key);
      }
    }
  }

  private scheduleEventHistoryPrune(id: string) {
    const existing = this.pruneTimers.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pruneTimers.delete(id);
      this.eventHistory.delete(id);
    }, this.EVENT_HISTORY_PRUNE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.pruneTimers.set(id, timer);
  }

  private evictOldJobs() {
    const now = Date.now();
    const cutoff = now - this.TTL_MS;
    const screenshotCutoff = now - this.SCREENSHOT_TTL_MS;
    for (const [id, job] of this.jobs.entries()) {
      const updatedMs = new Date(job.updatedAt).getTime();
      if (updatedMs < cutoff) {
        this.jobs.delete(id);
        this.eventHistory.delete(id);
        this.releaseDedupeKey(id);
        const timer = this.pruneTimers.get(id);
        if (timer) {
          clearTimeout(timer);
          this.pruneTimers.delete(id);
        }
      } else if (
        job.status === 'completed' &&
        updatedMs < screenshotCutoff &&
        Array.isArray((job.result as any)?.reports)
      ) {
        for (const report of (job.result as any).reports) {
          if (report.screenshotBase64) report.screenshotBase64 = undefined;
        }
      }
    }
    if (this.jobs.size >= this.MAX_JOBS) {
      const oldestKey = this.jobs.keys().next().value;
      if (oldestKey) {
        this.jobs.delete(oldestKey);
        this.eventHistory.delete(oldestKey);
        this.releaseDedupeKey(oldestKey);
        const timer = this.pruneTimers.get(oldestKey);
        if (timer) {
          clearTimeout(timer);
          this.pruneTimers.delete(oldestKey);
        }
      }
    }
  }
}

export const jobQueue = new JobQueueService();

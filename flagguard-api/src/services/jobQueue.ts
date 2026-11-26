import crypto from 'crypto';
import { EventEmitter } from 'events';
import { AsyncJobRecord, VariantAuditReport } from '../types/flagsight';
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
  private emitter = new EventEmitter();
  private readonly MAX_JOBS = 100;
  private readonly TTL_MS = 60 * 60 * 1000; // 1 hour

  constructor() {
    this.emitter.setMaxListeners(50);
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
    job.updatedAt = new Date().toISOString();
    this.publish(id, { event: 'completed', data: { result } });
  }

  failJob(id: string, error: string) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'failed';
    job.error = error;
    job.updatedAt = new Date().toISOString();
    this.publish(id, { event: 'failed', data: { error } });
  }

  subscribe(id: string, listener: (evt: JobEvent) => void): () => void {
    // Replay past events so late subscribers do not miss earlier variant results
    const past = this.eventHistory.get(id) || [];
    for (const evt of past) {
      listener(evt);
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

  private evictOldJobs() {
    const cutoff = Date.now() - this.TTL_MS;
    for (const [id, job] of this.jobs.entries()) {
      if (new Date(job.updatedAt).getTime() < cutoff) {
        this.jobs.delete(id);
        this.eventHistory.delete(id);
      }
    }
    if (this.jobs.size >= this.MAX_JOBS) {
      const oldestKey = this.jobs.keys().next().value;
      if (oldestKey) {
        this.jobs.delete(oldestKey);
        this.eventHistory.delete(oldestKey);
      }
    }
  }
}

export const jobQueue = new JobQueueService();

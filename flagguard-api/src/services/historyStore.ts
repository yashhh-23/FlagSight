import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DriftScanResult, ScanHistoryEntry, VariantLensScanResult } from '@flagsight/core';
import { config } from '../config';

export class HistoryStoreService {
  private readonly storePath: string;
  private readonly maxEntries: number;
  private writeQueue: Promise<void> = Promise.resolve();
  private cache: ScanHistoryEntry[] | null = null;
  private diskLineCount = 0;
  private needsMigration = false;

  constructor(storePath?: string, maxEntries = config.historyMaxEntries) {
    this.storePath = storePath || process.env.HISTORY_STORE_PATH || path.join(process.cwd(), 'data', 'history.json');
    this.maxEntries = maxEntries;
  }

  private ensureLoaded(): ScanHistoryEntry[] {
    if (this.cache !== null) return this.cache;
    try {
      if (!fs.existsSync(this.storePath)) {
        this.cache = [];
        this.diskLineCount = 0;
        return this.cache;
      }
      const raw = fs.readFileSync(this.storePath, 'utf-8').trim();
      if (!raw) {
        this.cache = [];
        this.diskLineCount = 0;
        return this.cache;
      }
      if (raw.startsWith('[')) {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [];
        this.diskLineCount = list.length;
        this.needsMigration = true;
        this.cache = list.slice(-this.maxEntries);
        return this.cache;
      }
      const lines = raw.split(/\r?\n/);
      const parsedEntries: ScanHistoryEntry[] = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          parsedEntries.push(JSON.parse(trimmed));
        } catch {
          // Skip corrupted partial line safely
        }
      }
      this.diskLineCount = parsedEntries.length;
      this.cache = parsedEntries.slice(-this.maxEntries);
      return this.cache;
    } catch {
      this.cache = [];
      this.diskLineCount = 0;
      return this.cache;
    }
  }

  private enqueueAppend(entry: ScanHistoryEntry): Promise<void> {
    this.writeQueue = this.writeQueue
      .then(async () => {
        const entries = this.ensureLoaded();
        entries.push(entry);
        if (entries.length > this.maxEntries) {
          entries.shift();
        }
        this.diskLineCount++;

        const dir = path.dirname(this.storePath);
        await fs.promises.mkdir(dir, { recursive: true });

        if (this.needsMigration || this.diskLineCount >= this.maxEntries * 2) {
          // Compact NDJSON file periodically when disk lines exceed 2x maxEntries or migrating legacy JSON array
          const tmpPath = `${this.storePath}.${crypto.randomUUID()}.tmp`;
          const compacted = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
          await fs.promises.writeFile(tmpPath, compacted, 'utf-8');
          await fs.promises.rename(tmpPath, this.storePath);
          this.diskLineCount = entries.length;
          this.needsMigration = false;
        } else {
          // O(1) append-only NDJSON write
          await fs.promises.appendFile(this.storePath, `${JSON.stringify(entry)}\n`, 'utf-8');
        }
      })
      .catch((err) => {
        console.warn('[HistoryStore] Failed to persist scan snapshot:', err);
      });
    return this.writeQueue;
  }

  recordDriftScan(projectId: string | number, result: DriftScanResult) {
    return this.enqueueAppend({
      id: crypto.randomUUID(),
      timestamp: result.summary.timestamp || new Date().toISOString(),
      type: 'drift',
      projectId,
      healthScore: result.summary.healthScore,
      zombieCount: result.summary.zombieCount,
      staleCount: result.summary.staleCount,
      unusedCount: result.summary.unusedCount,
      healthyCount: result.summary.healthyCount,
    });
  }

  recordLensScan(result: VariantLensScanResult) {
    const passedVariants = result.reports.filter((r) => r.passed).length;
    return this.enqueueAppend({
      id: crypto.randomUUID(),
      timestamp: result.timestamp || new Date().toISOString(),
      type: 'lens',
      featureKey: result.featureKey,
      passedVariants,
      totalVariants: result.reports.length,
    });
  }

  recordWebhookEvent(event: string, projectId?: string | number) {
    return this.enqueueAppend({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      type: 'webhook',
      projectId,
      event,
    });
  }

  getHistory(projectId?: string | number, limit = 20): ScanHistoryEntry[] {
    const entries = this.ensureLoaded();
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const hasFilter = projectId !== undefined && projectId !== '';
    const targetProject = hasFilter ? String(projectId) : '';
    const result: ScanHistoryEntry[] = [];

    // Iterate from the tail so we stop after collecting `safeLimit` items in O(limit)
    for (let i = entries.length - 1; i >= 0 && result.length < safeLimit; i--) {
      const entry = entries[i];
      if (!hasFilter || String(entry.projectId) === targetProject) {
        result.push(entry);
      }
    }
    return result;
  }
}

export const historyStore = new HistoryStoreService();

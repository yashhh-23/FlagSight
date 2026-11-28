import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DriftScanResult, ScanHistoryEntry, VariantLensScanResult } from '@flagsight/core';

export class HistoryStoreService {
  private readonly storePath: string;
  private readonly maxEntries: number;
  private writeQueue: Promise<void> = Promise.resolve();
  private cache: ScanHistoryEntry[] | null = null;

  constructor(storePath?: string, maxEntries = 200) {
    this.storePath = storePath || process.env.HISTORY_STORE_PATH || path.join(process.cwd(), 'data', 'history.json');
    this.maxEntries = maxEntries;
  }

  private ensureLoaded(): ScanHistoryEntry[] {
    if (this.cache !== null) return this.cache;
    try {
      if (!fs.existsSync(this.storePath)) {
        this.cache = [];
        return this.cache;
      }
      const raw = fs.readFileSync(this.storePath, 'utf-8');
      const parsed = JSON.parse(raw);
      this.cache = Array.isArray(parsed) ? parsed.slice(-this.maxEntries) : [];
      return this.cache;
    } catch {
      this.cache = [];
      return this.cache;
    }
  }

  private enqueueAppend(entry: ScanHistoryEntry): Promise<void> {
    this.writeQueue = this.writeQueue
      .then(() => {
        const entries = this.ensureLoaded();
        entries.push(entry);
        if (entries.length > this.maxEntries) {
          this.cache = entries.slice(-this.maxEntries);
        }
        const dir = path.dirname(this.storePath);
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = `${this.storePath}.${crypto.randomUUID()}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(this.cache), 'utf-8');
        fs.renameSync(tmpPath, this.storePath);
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
    let entries = this.ensureLoaded();
    if (projectId !== undefined && projectId !== '') {
      entries = entries.filter((e) => String(e.projectId) === String(projectId));
    }
    return entries.slice(-Math.max(1, Math.min(limit, 100))).reverse();
  }
}

export const historyStore = new HistoryStoreService();

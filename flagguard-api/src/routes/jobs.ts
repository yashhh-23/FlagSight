import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { jobQueue } from '../services/jobQueue';
import { variantLensService, enrichLensPayload } from '../services/variantLens';
import { DriftScannerService } from '../services/driftScanner';
import { historyStore } from '../services/historyStore';
import { validateDriftPayload, validateLensPayload, scanRateLimiter, requireApiKey } from '../middleware/security';

const router = Router();

// POST /api/jobs/lens - Enqueue async VariantLens scan (202 Accepted)
router.post('/lens', requireApiKey, scanRateLimiter, (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = validateLensPayload(req.body);
    const { callerOrigin, enrichedPayload } = enrichLensPayload(req, payload);

    const dimsKey = enrichedPayload.viewportDimensions
      ? `${enrichedPayload.viewportDimensions.width}x${enrichedPayload.viewportDimensions.height}`
      : '';
    const tagsKey = enrichedPayload.wcagTags ? enrichedPayload.wcagTags.join(',') : '';
    const dedupeKey = `lens:${enrichedPayload.targetUrl}:${enrichedPayload.featureKey}:${enrichedPayload.viewport}:${dimsKey}:${tagsKey}:${JSON.stringify(enrichedPayload.variants)}:${JSON.stringify(enrichedPayload.identitySimulation || null)}:${callerOrigin || ''}`;
    const { job, coalesced } = jobQueue.createOrCoalesceJob('lens', payload.variants.length, dedupeKey);
    if (!coalesced) {
      jobQueue.markRunning(job.id);

      // Execute asynchronously in background
      variantLensService
        .runAudit({
          ...enrichedPayload,
          callerOrigin,
          onVariantComplete: (report, idx, total) => {
            jobQueue.emitVariantResult(job.id, report, idx, total);
          },
        })
        .then((result) => {
          historyStore.recordLensScan(result);
          jobQueue.completeJob(job.id, result);
        })
        .catch((err: any) => {
          jobQueue.failJob(job.id, err.message || 'VariantLens scan failed');
        });
    }

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      coalesced,
      streamUrl: `/api/jobs/${job.id}/stream`,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/jobs/drift - Enqueue async DriftScan job (202 Accepted)
router.post('/drift', requireApiKey, scanRateLimiter, (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = validateDriftPayload(req.body);
    const apiUrl = req.headers['x-flagsmith-api-url'] as string | undefined;
    const adminToken = req.headers['x-flagsmith-admin-token'] as string | undefined;

    const driftKeyHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          projectId: payload.projectId,
          environmentKey: payload.environmentKey || '',
          repoPathOrUrl: payload.repoPathOrUrl || '',
          branch: payload.branch || '',
          staleDaysThreshold: payload.staleDaysThreshold ?? '',
          includeGlobs: payload.includeGlobs || [],
          excludeGlobs: payload.excludeGlobs || [],
          customFlagMethods: payload.customFlagMethods || [],
          customFlagReceivers: payload.customFlagReceivers || [],
          apiUrl: apiUrl || '',
        })
      )
      .digest('hex')
      .slice(0, 24);
    const dedupeKey = `drift:${payload.projectId}:${driftKeyHash}`;
    const { job, coalesced } = jobQueue.createOrCoalesceJob('drift', 1, dedupeKey);
    if (!coalesced) {
      jobQueue.markRunning(job.id);

      const scanner = new DriftScannerService(apiUrl, adminToken);
      scanner
        .runScan(payload)
        .then((result) => {
          historyStore.recordDriftScan(payload.projectId, result);
          jobQueue.completeJob(job.id, result);
        })
        .catch((err: any) => {
          jobQueue.failJob(job.id, err.message || 'Drift scan failed');
        });
    }

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      coalesced,
      streamUrl: `/api/jobs/${job.id}/stream`,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/jobs/:id - Poll job status & partial/final result
router.get('/:id', (req: Request, res: Response) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json(job);
});

// GET /api/jobs/:id/stream - Server-Sent Events (SSE) live stream
router.get('/:id/stream', (req: Request, res: Response) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let closed = false;
  let unsubscribe: () => void = () => {};

  unsubscribe = jobQueue.subscribe(job.id, (evt) => {
    if (closed) return;
    res.write(`event: ${evt.event}\n`);
    res.write(`data: ${JSON.stringify(evt.data)}\n\n`);
    if (evt.event === 'completed' || evt.event === 'failed') {
      closed = true;
      queueMicrotask(() => unsubscribe());
      res.end();
    }
  });

  req.on('close', () => {
    closed = true;
    unsubscribe();
  });
});

export default router;

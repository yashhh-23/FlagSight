import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { jobQueue } from '../services/jobQueue';
import { DriftScannerService } from '../services/driftScanner';
import { historyStore } from '../services/historyStore';

const router = Router();

function verifySignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, secret: string): boolean {
  if (!rawBody || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = signatureHeader.replace(/^sha256=/i, '').trim();
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

// POST /api/webhooks/flagsmith - Flagsmith Environment Webhook receiver
router.post('/flagsmith', (req: Request, res: Response) => {
  const webhookSecret = process.env.FLAGSMITH_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return res.status(503).json({
      error: 'FLAGSMITH_WEBHOOK_SECRET is not configured on the server.',
    });
  }

  const sig = req.headers['x-flagsmith-signature'] as string | undefined;
  const rawBody = (req as any).rawBody as Buffer | undefined;
  if (!verifySignature(rawBody, sig, webhookSecret)) {
    return res.status(401).json({ error: 'Invalid X-Flagsmith-Signature' });
  }

  const eventType = req.body?.event_type || 'FLAG_UPDATED';
  const rawProjectId =
    req.body?.data?.new_state?.feature?.project?.id ||
    req.body?.data?.previous_state?.feature?.project?.id ||
    req.body?.projectId ||
    process.env.DEFAULT_PROJECT_ID;

  if (!rawProjectId) {
    return res.status(400).json({ error: 'Could not resolve projectId from webhook payload or DEFAULT_PROJECT_ID' });
  }

  const environmentKey =
    req.body?.data?.new_state?.environment?.api_key ||
    req.body?.data?.previous_state?.environment?.api_key ||
    req.body?.environmentKey ||
    undefined;

  historyStore.recordWebhookEvent(String(eventType), rawProjectId);

  const job = jobQueue.createJob('drift', 1);
  jobQueue.markRunning(job.id);

  const scanner = new DriftScannerService();
  scanner
    .runScan({ projectId: rawProjectId, environmentKey })
    .then((result) => {
      historyStore.recordDriftScan(rawProjectId, result);
      jobQueue.completeJob(job.id, result);
    })
    .catch((err: any) => {
      jobQueue.failJob(job.id, err.message || 'Webhook-triggered drift scan failed');
    });

  res.status(202).json({
    received: true,
    eventType,
    projectId: rawProjectId,
    jobId: job.id,
  });
});

export default router;

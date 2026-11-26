import { Router, Request, Response, NextFunction } from 'express';
import { DriftScannerService } from '../services/driftScanner';
import { historyStore } from '../services/historyStore';
import { validateDriftPayload } from '../middleware/security';

const router = Router();

// POST /api/audit/drift
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = validateDriftPayload(req.body);
    const apiUrl = req.headers['x-flagsmith-api-url'] as string | undefined;
    const adminToken = req.headers['x-flagsmith-admin-token'] as string | undefined;

    const scanner = new DriftScannerService(apiUrl, adminToken);
    const result = await scanner.runScan(payload);
    historyStore.recordDriftScan(payload.projectId, result);

    res.json(result);
  } catch (err: any) {
    next(err);
  }
});

export default router;

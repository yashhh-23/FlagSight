import { Router, Request, Response, NextFunction } from 'express';
import { VariantLensService } from '../services/variantLens';
import { historyStore } from '../services/historyStore';
import { validateLensPayload } from '../middleware/security';

const router = Router();
const lensService = new VariantLensService();

// POST /api/lens/scan
router.post('/scan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = validateLensPayload(req.body);
    const callerOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const apiUrl = (req.headers['x-flagsmith-api-url'] as string | undefined) || undefined;
    const enrichedPayload = payload.identitySimulation
      ? { ...payload, identitySimulation: { ...payload.identitySimulation, apiUrl } }
      : payload;

    const result = await lensService.runAudit({
      ...enrichedPayload,
      callerOrigin,
    });
    historyStore.recordLensScan(result);

    res.json(result);
  } catch (err: any) {
    next(err);
  }
});

export default router;

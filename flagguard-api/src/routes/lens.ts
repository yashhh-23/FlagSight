import { Router, Request, Response, NextFunction } from 'express';
import { variantLensService, enrichLensPayload } from '../services/variantLens';
import { historyStore } from '../services/historyStore';
import { validateLensPayload } from '../middleware/security';

const router = Router();

// POST /api/lens/scan
router.post('/scan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = validateLensPayload(req.body);
    const { callerOrigin, enrichedPayload } = enrichLensPayload(req, payload);

    const result = await variantLensService.runAudit({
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

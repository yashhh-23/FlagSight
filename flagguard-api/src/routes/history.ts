import { Router, Request, Response } from 'express';
import { historyStore } from '../services/historyStore';

const router = Router();

// GET /api/history?projectId=...&limit=20
router.get('/', (req: Request, res: Response) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;

  res.json({
    entries: historyStore.getHistory(projectId, limit),
  });
});

export default router;

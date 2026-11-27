import { Router, Request, Response } from 'express';
import { config } from '../config';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'flagguard-api',
    timestamp: new Date().toISOString(),
    config: {
      internalFlagsmithUrl: config.internalFlagsmithUrl,
      publicFlagsmithUrl: config.publicFlagsmithUrl,
      hasAdminToken: Boolean(config.flagsmithAdminToken),
      demoAppUrl: config.demoAppUrl,
      protectedTags: config.protectedTags,
      defaultSimulationIdentifier: config.defaultSimulationIdentifier,
    },
  });
});

export default router;

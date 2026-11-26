import express from 'express';
import cors from 'cors';
import { securityHeaders, scanRateLimiter } from './middleware/security';
import healthRouter from './routes/health';
import flagsmithRouter from './routes/flagsmith';
import driftRouter from './routes/drift';
import lensRouter from './routes/lens';
import jobsRouter from './routes/jobs';
import historyRouter from './routes/history';
import webhooksRouter from './routes/webhooks';

export function createApp(): express.Express {
  const app = express();

  app.use(securityHeaders);
  app.use(cors());
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    })
  );

  // Mount API Routes (rate limiter applied on POST scan/job creation & webhooks, not GET SSE/poll)
  app.use('/api/health', healthRouter);
  app.use('/api/flagsmith', flagsmithRouter);
  app.use('/api/audit/drift', scanRateLimiter, driftRouter);
  app.use('/api/lens', scanRateLimiter, lensRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/history', historyRouter);
  app.use('/api/webhooks', scanRateLimiter, webhooksRouter);

  // Global Error Handler
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (process.env.NODE_ENV !== 'test') {
      console.error('[FlagGuard API Error]:', err);
    }
    const status = err.status || 500;
    res.status(status).json({
      error: err.message || 'Internal Server Error',
      details: err.details || null,
    });
  });

  return app;
}

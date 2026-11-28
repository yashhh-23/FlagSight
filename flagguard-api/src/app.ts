import express from 'express';
import cors from 'cors';
import { config } from './config';
import { securityHeaders, scanRateLimiter, requireApiKey } from './middleware/security';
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

  const isProd = process.env.NODE_ENV === 'production';
  const allowedOrigins = new Set(
    [
      config.publicWebOrigin,
      ...(!isProd ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : []),
      ...(process.env.CORS_ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ].map((o) => o.replace(/\/$/, ''))
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin.replace(/\/$/, ''))) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })
  );
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    })
  );

  // Mount API Routes (health and HMAC-verified webhooks first; requireApiKey on protected routes)
  app.use('/api/health', healthRouter);
  app.use('/api/webhooks', scanRateLimiter, webhooksRouter);
  app.use('/api/flagsmith', requireApiKey, flagsmithRouter);
  app.use('/api/audit/drift', requireApiKey, scanRateLimiter, driftRouter);
  app.use('/api/lens', requireApiKey, scanRateLimiter, lensRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/history', requireApiKey, historyRouter);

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

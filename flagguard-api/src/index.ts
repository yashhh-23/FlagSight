import { config } from './config';
import { createApp } from './app';
import { cleanupBrowser } from './services/variantLens';

const app = createApp();

const server = app.listen(config.port, () => {
  console.log(`=========================================`);
  console.log(`🚀 FlagGuard API running on port ${config.port}`);
  console.log(`📡 Internal Flagsmith URL: ${config.internalFlagsmithUrl}`);
  console.log(`🌐 Public Flagsmith URL:   ${config.publicFlagsmithUrl}`);
  console.log(`🔍 Drift Scanner endpoint: POST /api/audit/drift`);
  console.log(`🔬 VariantLens endpoint:   POST /api/lens/scan (SSE: /api/jobs/lens)`);
  console.log(`🪝 Flagsmith Webhook:      POST /api/webhooks/flagsmith`);
  console.log(`=========================================`);
});

const handleShutdown = async (signal: string) => {
  console.log(`\n[FlagGuard API] Received ${signal}. Draining active connections...`);
  server.close(async () => {
    console.log('[FlagGuard API] HTTP server closed. Cleaning up Playwright browser resources...');
    try {
      await cleanupBrowser();
    } catch {
      // Ignore cleanup error on exit
    }
    console.log('[FlagGuard API] Graceful shutdown complete.');
    process.exit(0);
  });

  // Force close after 10s if ongoing requests hang
  setTimeout(() => {
    console.error('[FlagGuard API] Forcefully shutting down after 10s timeout.');
    process.exit(1);
  }, 10000).unref();
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

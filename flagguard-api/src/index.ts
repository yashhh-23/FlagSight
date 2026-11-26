import { config } from './config';
import { createApp } from './app';

const app = createApp();

app.listen(config.port, () => {
  console.log(`=========================================`);
  console.log(`🚀 FlagGuard API running on port ${config.port}`);
  console.log(`📡 Internal Flagsmith URL: ${config.internalFlagsmithUrl}`);
  console.log(`🌐 Public Flagsmith URL:   ${config.publicFlagsmithUrl}`);
  console.log(`🔍 Drift Scanner endpoint: POST /api/audit/drift`);
  console.log(`🔬 VariantLens endpoint:   POST /api/lens/scan (SSE: /api/jobs/lens)`);
  console.log(`🪝 Flagsmith Webhook:      POST /api/webhooks/flagsmith`);
  console.log(`=========================================`);
});

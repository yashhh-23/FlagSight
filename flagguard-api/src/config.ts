import dotenv from 'dotenv';
dotenv.config();

export const config = {
  port: process.env.PORT || 4000,
  internalFlagsmithUrl: process.env.INTERNAL_FLAGSMITH_URL || 'http://flagsmith:8000/api/v1',
  publicFlagsmithUrl: process.env.PUBLIC_FLAGSMITH_URL || 'http://localhost:8000/api/v1',
  flagsmithAdminToken: process.env.FLAGSMITH_ADMIN_TOKEN || '',
  demoAppUrl: process.env.DEMO_APP_URL || 'http://demo-app:3001',
  demoAppPublicUrl: process.env.DEMO_APP_PUBLIC_URL || 'http://localhost:3001',
  publicWebOrigin: process.env.PUBLIC_WEB_ORIGIN || 'http://localhost:3000',
  playwrightConcurrency: Math.max(1, Number(process.env.PLAYWRIGHT_CONCURRENCY) || 2),
  scanRateLimitWindowMs: Math.max(1000, Number(process.env.SCAN_RATE_LIMIT_WINDOW_MS) || 60000),
  scanRateLimitMax: Math.max(1, Number(process.env.SCAN_RATE_LIMIT_MAX) || 30),
  driftExcludeDirs: (process.env.DRIFT_EXCLUDE_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  protectedTags: (process.env.PROTECTED_TAGS || 'permanent,protected')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  maxMatrixEnvironments: Math.max(1, Number(process.env.MAX_MATRIX_ENVIRONMENTS) || 10),
  productionEnvPattern: process.env.PRODUCTION_ENV_PATTERN || 'prod|live',
  defaultSimulationIdentifier: process.env.DEFAULT_SIMULATION_IDENTIFIER || 'flagsight-simulator',
  auditLogMaxPages: Math.max(1, Number(process.env.FLAGSMITH_AUDIT_LOG_MAX_PAGES) || 5),
  customFlagMethods: (process.env.CUSTOM_FLAG_METHODS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  customFlagReceivers: (process.env.CUSTOM_FLAG_RECEIVERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  scanRootDir: process.env.SCAN_ROOT_DIR || '',
  flagguardApiKey: process.env.FLAGGUARD_API_KEY || '',
  allowServerTokenFallback: process.env.ALLOW_SERVER_TOKEN_FALLBACK === 'true',
};

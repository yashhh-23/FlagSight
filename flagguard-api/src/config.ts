import dotenv from 'dotenv';
import { splitGlobsOutsideBraces } from '@flagsight/core';
dotenv.config();

const rawDefaultIncludeGlobs = splitGlobsOutsideBraces(process.env.DRIFT_DEFAULT_INCLUDE_GLOBS || '');
const rawAxeWcagTags = (process.env.AXE_WCAG_TAGS || 'wcag2a,wcag2aa')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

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
  axeWcagTags: rawAxeWcagTags.length > 0 ? rawAxeWcagTags : ['wcag2a', 'wcag2aa'],
  lensDesktopViewport: {
    width: Math.max(320, Number(process.env.LENS_DESKTOP_WIDTH) || 1280),
    height: Math.max(240, Number(process.env.LENS_DESKTOP_HEIGHT) || 800),
  },
  lensMobileViewport: {
    width: Math.max(240, Number(process.env.LENS_MOBILE_WIDTH) || 375),
    height: Math.max(320, Number(process.env.LENS_MOBILE_HEIGHT) || 667),
  },
  lensTabletViewport: {
    width: Math.max(320, Number(process.env.LENS_TABLET_WIDTH) || 768),
    height: Math.max(320, Number(process.env.LENS_TABLET_HEIGHT) || 1024),
  },
  lensNavTimeoutMs: Math.max(1000, Number(process.env.LENS_NAV_TIMEOUT_MS) || 12000),
  lensIdleTimeoutMs: Math.max(500, Number(process.env.LENS_IDLE_TIMEOUT_MS) || 3000),
  lensHydrationIdleTimeoutMs: Math.max(200, Number(process.env.LENS_HYDRATION_IDLE_TIMEOUT_MS) || 1500),
  lensScreenshotQuality: Math.min(100, Math.max(1, Number(process.env.LENS_SCREENSHOT_QUALITY) || 65)),
  lensReportCacheTtlMs:
    process.env.LENS_REPORT_CACHE_TTL_MS !== undefined && !isNaN(Number(process.env.LENS_REPORT_CACHE_TTL_MS))
      ? Math.max(0, Number(process.env.LENS_REPORT_CACHE_TTL_MS))
      : 30000,
  flagsmithCacheTtlMs:
    process.env.FLAGSMITH_CACHE_TTL_MS !== undefined && !isNaN(Number(process.env.FLAGSMITH_CACHE_TTL_MS))
      ? Math.max(0, Number(process.env.FLAGSMITH_CACHE_TTL_MS))
      : 15000,
  flagsmithHttpTimeoutMs: Math.max(1000, Number(process.env.FLAGSMITH_HTTP_TIMEOUT_MS) || 10000),
  jobQueueMaxJobs: Math.max(1, Number(process.env.JOB_QUEUE_MAX_JOBS) || 50),
  jobTtlMs: Math.max(1000, Number(process.env.JOB_TTL_MS) || 60 * 60 * 1000),
  jobScreenshotTtlMs: Math.max(1000, Number(process.env.JOB_SCREENSHOT_TTL_MS) || 10 * 60 * 1000),
  jobEventHistoryPruneMs: Math.max(1000, Number(process.env.JOB_EVENT_HISTORY_PRUNE_MS) || 60 * 1000),
  historyMaxEntries: Math.max(1, Number(process.env.HISTORY_MAX_ENTRIES) || 200),
  driftDefaultIncludeGlobs:
    rawDefaultIncludeGlobs.length > 0 ? rawDefaultIncludeGlobs : ['**/*.{ts,tsx,js,jsx,py,vue,svelte}'],
  gitCloneTimeoutMs: Math.max(1000, Number(process.env.GIT_CLONE_TIMEOUT_MS) || 45000),
};

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns';
import { pathToFileURL } from 'node:url';
import {
  formatFlagsmithAuthHeader,
  getFeatureVariants,
  buildOverrideUrl,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  matchesGitignore,
  matchesGlob,
  splitGlobsOutsideBraces,
  validateRemoteConfigValue,
} from '@flagsight/core';
import { TsAstScanner } from '../src/services/scanners/tsAstScanner';
import { generateAstCleanupPatchForContent } from '../src/services/scanners/astCleanup';
import { RegexScanner } from '../src/services/scanners/regexScanner';
import { isForbiddenIp, validateTargetHost } from '../src/services/variantLens';
import { Semaphore, jobQueue, JobQueueService } from '../src/services/jobQueue';
import { validateDriftPayload, validateLensPayload } from '../src/middleware/security';
import { HistoryStoreService } from '../src/services/historyStore';
import { FlagsmithClientService, FlagsmithApiError } from '../src/services/flagsmithClient';
import { DriftScannerService } from '../src/services/driftScanner';
import axios from 'axios';

test('formatFlagsmithAuthHeader distinguishes DRF Token vs Organisation Api-Key', () => {
  const drfToken = 'b081f82613659d3e262ec89fad9ea0e9350ad298';
  assert.equal(formatFlagsmithAuthHeader(drfToken), `Token ${drfToken}`);
  assert.equal(formatFlagsmithAuthHeader('org-key-xyz'), 'Api-Key org-key-xyz');
  assert.equal(formatFlagsmithAuthHeader('Bearer abc'), 'Bearer abc');
});

test('getFeatureVariants & buildOverrideUrl handle multivariate and hash routes', () => {
  assert.deepEqual(getFeatureVariants(undefined), ['false', 'true']);
  assert.deepEqual(
    getFeatureVariants({
      type: 'MULTIVARIATE',
      initial_value: 'default',
      multivariate_options: [{ string_value: 'bad_contrast' }, { string_value: 'default' }],
    }),
    ['default', 'bad_contrast']
  );
  const url = buildOverrideUrl('http://localhost:3001/#/checkout', 'checkout_theme', 'bad_contrast');
  assert.equal(url, 'http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=bad_contrast#/checkout');
});

test('TsAstScanner resolves const bindings, ignores comments/regexes, and tracks multi-line useFlags', () => {
  const scanner = new TsAstScanner();
  const code = `
    const CHECKOUT_FLAG = 'checkout_theme';
    const re = /https?:\\/\\//i;
    // flagsmith.hasFeature('commented_out')
    const url = "https://example.com"; flagsmith.hasFeature('after_url', getDefault());
    flagsmith.getValue(CHECKOUT_FLAG);
    const flags = useFlags([
      'flag_a',
      'flag_b',
    ]);
    flagsmith.hasFeature(\`ff_\${env}\`);
    flagsmith.hasFeature(dynamicVar);
  `;

  const out = scanner.scan('sample.ts', 'sample.ts', code);
  const keys = out.references.map((r) => r.flagKey);
  assert.deepEqual(keys, ['after_url', 'checkout_theme', 'flag_a', 'flag_b']);
  assert.equal(out.references[2].lineNumber, 8);
  assert.equal(out.references[3].lineNumber, 9);
  assert.equal(out.dynamicReferences.length, 2);
  assert.equal(out.dynamicReferences[0].patternType, 'dynamic_template_literal');
  assert.equal(out.dynamicReferences[1].patternType, 'dynamic_variable');
});

test('RegexScanner preserves Python #hex strings and strips comments', () => {
  const scanner = new RegexScanner();
  const pyCode = `color = "#fff"; x = flagsmith.is_feature_enabled("py_flag") # flagsmith.is_feature_enabled("ignored")\n`;
  const out = scanner.scan('app.py', 'app.py', pyCode);
  assert.deepEqual(
    out.references.map((r) => r.flagKey),
    ['py_flag']
  );
});

test('SSRF protection blocks metadata IPs, IPv6 private/loopback, 0.0.0.0, non-HTTP schemes, internal hostnames, and forbidden local ports', async () => {
  // IPv4 private / loopback / metadata
  assert.equal(isForbiddenIp('169.254.169.254'), true);
  assert.equal(isForbiddenIp('10.0.0.5'), true);
  assert.equal(isForbiddenIp('172.17.0.2'), true);
  assert.equal(isForbiddenIp('0.0.0.0'), true);
  assert.equal(isForbiddenIp('8.8.8.8'), false);

  // IPv6 loopback / private / link-local / IPv4-mapped
  assert.equal(isForbiddenIp('::1'), true);
  assert.equal(isForbiddenIp('fc00::1'), true);
  assert.equal(isForbiddenIp('fe80::1'), true);
  assert.equal(isForbiddenIp('::ffff:127.0.0.1'), true);

  // Non-HTTP schemes
  await assert.rejects(() => validateTargetHost(new URL('file:///etc/passwd')), /SSRF|protocol/i);
  await assert.rejects(() => validateTargetHost(new URL('ftp://example.com/file')), /SSRF|protocol/i);

  // Blocked hosts & IPs
  await assert.rejects(() => validateTargetHost(new URL('http://169.254.169.254/latest/meta-data/')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://0.0.0.0:3001')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://[fe80::1]:3001')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://[fc00::1]:3001')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://[::1]:4000')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://postgres:5432')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://flagsmith:8000/admin/')), /SSRF/);
  await assert.rejects(() => validateTargetHost(new URL('http://localhost:4000/api/health')), /SSRF/);
  await validateTargetHost(new URL('http://localhost:3001'));
  await validateTargetHost(new URL('http://demo-app:3001'));
});

test('Semaphore enforces global concurrency cap', async () => {
  const sem = new Semaphore(2);
  let active = 0;
  let maxSeen = 0;
  await Promise.all(
    [1, 2, 3, 4, 5].map(() =>
      sem.run(async () => {
        active++;
        maxSeen = Math.max(maxSeen, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
      })
    )
  );
  assert.equal(maxSeen, 2);
});

test('validateDriftPayload rejects NaN and negative staleDaysThreshold', () => {
  assert.throws(() => validateDriftPayload({ projectId: 1, staleDaysThreshold: 'abc' }), /staleDaysThreshold/);
  assert.throws(() => validateDriftPayload({ projectId: 1, staleDaysThreshold: -5 }), /staleDaysThreshold/);
  const ok = validateDriftPayload({ projectId: 1, staleDaysThreshold: '30' });
  assert.equal(ok.staleDaysThreshold, 30);
});

test('TsAstScanner resolves object-literal props, block scopes, and ignores unrelated form.getValue() even with flagsmith import', () => {
  const scanner = new TsAstScanner();
  const code = `
    import flagsmith from 'flagsmith';
    const FLAGS = { CHECKOUT: 'checkout_theme' };
    function fnA() {
      const LOCAL = 'flag_one';
      flagsmith.hasFeature(LOCAL);
    }
    function fnB() {
      const LOCAL = 'flag_two';
      flagsmith.hasFeature(LOCAL);
      flagsmith.hasFeature(FLAGS.CHECKOUT);
    }
    function unrelatedForm(form: any, map: any) {
      map.getValue('id');
      return form.getValue('email');
    }
  `;
  const out = scanner.scan('scoped.ts', 'scoped.ts', code);
  assert.deepEqual(
    out.references.map((r) => r.flagKey),
    ['flag_one', 'flag_two', 'checkout_theme']
  );
});

test('jobQueue.emitVariantResult increments progress monotonically regardless of completion order', () => {
  const job = jobQueue.createJob('lens', 2);
  const dummyReport = (variant: string) => ({
    variant,
    url: 'http://localhost:3001',
    passed: true,
    score: 100,
    violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
    totalViolations: 0,
    consoleErrors: [],
    uncaughtExceptions: [],
    iframeBlocked: false,
    screenshotBase64: null,
  });

  // Variant 1 finishes before Variant 0
  jobQueue.emitVariantResult(job.id, dummyReport('true'), 1, 2);
  assert.equal(jobQueue.getJob(job.id)?.progress, 1);
  jobQueue.emitVariantResult(job.id, dummyReport('false'), 0, 2);
  assert.equal(jobQueue.getJob(job.id)?.progress, 2);
});

test('@flagsight/core unified drift classification, health score, and repo URL validation', () => {
  // Test parseAndValidateRemoteRepoUrl
  const parsed = parseAndValidateRemoteRepoUrl('https://github.com/flagsight/flagsight/tree/main');
  assert.equal(parsed.cloneUrl, 'https://github.com/flagsight/flagsight');
  assert.equal(parsed.branch, 'main');
  assert.throws(() => parseAndValidateRemoteRepoUrl('http://insecure.com/repo'), /HTTPS/i);

  // Test classifyFlags with relative dates
  const fortyFiveDaysAgo = new Date(Date.now() - 45 * 86400_000).toISOString();
  const fiveDaysAgo = new Date(Date.now() - 5 * 86400_000).toISOString();

  const codeFlags = new Map([
    ['zombie_flag', [{ flagKey: 'zombie_flag', filePath: 'app.ts', lineNumber: 1, lineContent: '', patternType: 'hasFeature' }]],
    ['stale_flag', [{ flagKey: 'stale_flag', filePath: 'app.ts', lineNumber: 2, lineContent: '', patternType: 'hasFeature' }]],
    ['healthy_recent', [{ flagKey: 'healthy_recent', filePath: 'app.ts', lineNumber: 3, lineContent: '', patternType: 'hasFeature' }]],
    ['healthy_disabled_old', [{ flagKey: 'healthy_disabled_old', filePath: 'app.ts', lineNumber: 4, lineContent: '', patternType: 'hasFeature' }]],
  ]);
  const featureMap = new Map([
    ['stale_flag', { id: 10, name: 'stale_flag', type: 'STANDARD', created_date: fortyFiveDaysAgo, default_enabled: true }],
    ['unused_flag', { id: 20, name: 'unused_flag', type: 'STANDARD', created_date: fortyFiveDaysAgo, default_enabled: true }],
    ['healthy_recent', { id: 30, name: 'healthy_recent', type: 'STANDARD', created_date: fiveDaysAgo, default_enabled: true }],
    ['healthy_disabled_old', { id: 40, name: 'healthy_disabled_old', type: 'STANDARD', created_date: fortyFiveDaysAgo, default_enabled: false }],
  ]);

  const { zombies, stales, unused, healthy } = classifyFlags({
    codeFlags,
    featureMap,
    staleDaysThreshold: 30,
  });

  assert.equal(zombies.length, 1);
  assert.equal(zombies[0].flagKey, 'zombie_flag');
  assert.equal(stales.length, 1);
  assert.equal(stales[0].flagKey, 'stale_flag');
  assert.equal(unused.length, 1);
  assert.equal(unused[0].flagKey, 'unused_flag');
  assert.equal(healthy.length, 2);
  assert.deepEqual(
    healthy.map((h) => h.flagKey).sort(),
    ['healthy_disabled_old', 'healthy_recent']
  );

  // Test calculateHealthScore: 100 - (1*25 + 1*15 + 1*10) = 50
  const score = calculateHealthScore(zombies, stales, unused, healthy);
  assert.equal(score, 50);
});

test('scripts/core/driftEngine resolves const FLAG and FLAGS.CHECKOUT with full parity to TsAstScanner', async () => {
  const enginePath = path.resolve(__dirname, '../../../scripts/core/driftEngine.mjs');
  const engineUrl = pathToFileURL(enginePath).href;
  const dynamicImport = new Function('spec', 'return import(spec)');
  const { extractFlagsFromFiles } = await dynamicImport(engineUrl);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-test-'));
  const testFile = path.join(tmpDir, 'featureComponent.ts');
  fs.writeFileSync(
    testFile,
    `
    const CHECKOUT_FLAG = 'checkout_theme';
    const FIELD = 'email';
    const FLAGS = {
      PAYMENT_V2: 'payment_flow_v2',
    };

    flagsmith.hasFeature(CHECKOUT_FLAG);
    flagsmith.getValue(FLAGS.PAYMENT_V2);
    form.getValue('email');
    form.getValue(FIELD);
    flagsmith.hasFeature(dynamicVar);
    `,
    'utf-8'
  );

  const { codeFlags, dynamicRefs } = extractFlagsFromFiles([testFile], tmpDir);
  assert(codeFlags.has('checkout_theme'), 'checkout_theme should resolve from const string');
  assert(codeFlags.has('payment_flow_v2'), 'payment_flow_v2 should resolve from const object property');
  assert(!codeFlags.has('email'), 'form.getValue should not be flagged as a feature');
  assert.equal(codeFlags.get('checkout_theme')[0].patternType, 'hasFeature');
  assert.equal(dynamicRefs.length, 1);
  assert.equal(dynamicRefs[0].expression, 'dynamicVar');
  assert.equal(dynamicRefs[0].patternType, 'dynamic_variable');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('validateDriftPayload rejects path traversal and validateLensPayload enforces bounds', () => {
  assert.throws(() => validateDriftPayload({ projectId: 1, repoPathOrUrl: '../../etc/passwd' }), /traversal/i);

  assert.throws(
    () =>
      validateLensPayload({
        targetUrl: 'not-a-valid-url',
        featureKey: 'f1',
        variants: ['true', 'false'],
      }),
    /Invalid targetUrl/i
  );

  assert.throws(
    () =>
      validateLensPayload({
        targetUrl: 'http://localhost:3001',
        featureKey: 'f1',
        variants: Array.from({ length: 11 }, (_, i) => `v${i}`),
      }),
    /Maximum 10 variants/i
  );

  const tabletValidated = validateLensPayload({
    targetUrl: 'http://localhost:3001',
    featureKey: 'f1',
    variants: ['true', 'false'],
    viewport: 'tablet',
    viewportDimensions: { width: 900, height: 1200 },
    wcagTags: ['wcag2a', 'wcag2aa', 'wcag21aa'],
  });
  assert.equal(tabletValidated.viewport, 'tablet');
  assert.deepEqual(tabletValidated.viewportDimensions, { width: 900, height: 1200 });
  assert.deepEqual(tabletValidated.wcagTags, ['wcag2a', 'wcag2aa', 'wcag21aa']);

  assert.throws(
    () =>
      validateLensPayload({
        targetUrl: 'http://localhost:3001',
        featureKey: 'f1',
        variants: ['true', 'false'],
        viewport: 'smartwatch',
      }),
    /Invalid viewport/i
  );

  assert.throws(
    () =>
      validateLensPayload({
        targetUrl: 'http://localhost:3001',
        featureKey: 'f1',
        variants: ['true', 'false'],
        viewportDimensions: { width: 100, height: 500 },
      }),
    /Invalid viewportDimensions/i
  );

  assert.throws(
    () =>
      validateLensPayload({
        targetUrl: 'http://localhost:3001',
        featureKey: 'f1',
        variants: ['true', 'false'],
        wcagTags: [],
      }),
    /Invalid wcagTags/i
  );

  const valid = validateLensPayload({
    targetUrl: 'http://localhost:3001',
    featureKey: 'f1',
    variants: ['true', 'false'],
    viewport: 'mobile',
  });
  assert.equal(valid.viewport, 'mobile');
});

test('JobQueueService evicts expired TTL jobs and oldest job at MAX_JOBS cap', () => {
  const queue = new JobQueueService();
  const first = queue.createJob('drift', 1);
  // Force first job past 1-hour TTL
  first.updatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  // Creating next job should evict the expired TTL job
  const second = queue.createJob('drift', 1);
  assert.equal(queue.getJob(first.id), undefined);
  assert.ok(queue.getJob(second.id));

  // Fill up to MAX_JOBS (100) + 1 to trigger eviction of oldest job (second)
  const createdIds: string[] = [second.id];
  for (let i = 1; i <= 100; i++) {
    createdIds.push(queue.createJob('drift', 1).id);
  }
  assert.equal(queue.getJob(second.id), undefined, 'Oldest job should be evicted when reaching MAX_JOBS');
  assert.ok(queue.getJob(createdIds[createdIds.length - 1]));
});

test('HistoryStoreService serializes parallel NDJSON appends, compacts, and caps at maxEntries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-test-'));
  const storePath = path.join(tmpDir, 'history.json');
  const store = new HistoryStoreService(storePath, 10);

  await Promise.all(
    Array.from({ length: 20 }, (_, i) => store.recordWebhookEvent(`EVENT_${i}`, i + 1))
  );

  // Verify compacted NDJSON on disk and tail-first in-memory read
  const raw = fs.readFileSync(storePath, 'utf-8').trim();
  const lines = raw.split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 10);
  assert.equal(lines[0].event, 'EVENT_10');
  assert.equal(lines[9].event, 'EVENT_19');

  const history = store.getHistory(undefined, 10);
  assert.equal(history.length, 10);
  assert.equal(history[0].event, 'EVENT_19');
  assert.equal(history[9].event, 'EVENT_10');

  // Verify fresh instance reloads NDJSON cleanly
  const reloaded = new HistoryStoreService(storePath, 10);
  assert.equal(reloaded.getHistory(undefined, 10).length, 10);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('JobQueueService.createOrCoalesceJob coalesces duplicate running jobs', () => {
  const queue = new JobQueueService();
  const first = queue.createOrCoalesceJob('drift', 1, 'drift:1:dev:');
  assert.equal(first.coalesced, false);
  queue.markRunning(first.job.id);

  const dup = queue.createOrCoalesceJob('drift', 1, 'drift:1:dev:');
  assert.equal(dup.coalesced, true);
  assert.equal(dup.job.id, first.job.id);

  queue.completeJob(first.job.id, { ok: true });
  const afterComplete = queue.createOrCoalesceJob('drift', 1, 'drift:1:dev:');
  assert.equal(afterComplete.coalesced, false);
  assert.notEqual(afterComplete.job.id, first.job.id);
});

test('FlagsmithClientService handles multi-page DRF pagination, project lookup, and 401/403 errors', async () => {
  const clientService = new FlagsmithClientService({
    apiUrl: 'http://flagsmith.local:8000/api/v1',
    adminToken: 'org-test-key',
  });

  const requestedUrls: string[] = [];
  (clientService as any).client = {
    get: async (endpoint: string) => {
      requestedUrls.push(endpoint);
      if (endpoint === '/projects/1/features/') {
        return {
          data: {
            results: [{ id: 1, name: 'flag_a', type: 'STANDARD', default_enabled: true, created_date: '2026-01-01' }],
            next: 'http://flagsmith.local:8000/api/v1/projects/1/features/?page=2',
          },
        };
      }
      if (endpoint === '/projects/1/features/?page=2') {
        return {
          data: {
            results: [{ id: 2, name: 'flag_b', type: 'STANDARD', default_enabled: false, created_date: '2026-01-02' }],
            next: null,
          },
        };
      }
      if (endpoint === '/projects/') {
        return {
          data: [{ id: 7, name: 'FlagSight Demo' }],
        };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const features = await clientService.getFeatures(1);
  assert.equal(features.length, 2);
  assert.deepEqual(
    features.map((f) => f.name),
    ['flag_a', 'flag_b']
  );
  assert.deepEqual(requestedUrls, ['/projects/1/features/', '/projects/1/features/?page=2']);

  const projects = await clientService.getProjects();
  assert.equal(projects[0].id, 7);

  // 401 error propagation
  (clientService as any).client = {
    get: async () => {
      throw { response: { status: 401, data: { detail: 'Unauthorized' } } };
    },
  };
  await assert.rejects(
    () => clientService.getFeatures(1),
    (err: any) => err instanceof FlagsmithApiError && err.status === 401
  );

  // 403 error propagation
  (clientService as any).client = {
    get: async () => {
      throw { response: { status: 403, data: { detail: 'Forbidden' } } };
    },
  };
  await assert.rejects(
    () => clientService.getFeatures(1),
    (err: any) => err instanceof FlagsmithApiError && err.status === 403
  );
});

test('@flagsight/core matchesGitignore and parseAndValidateRemoteRepoUrl handle edge cases', () => {
  const patterns = ['**/dist/**', '/build', '*.ts', '!keep.ts'];
  assert.equal(matchesGitignore('packages/core/dist/index.js', patterns), true);
  assert.equal(matchesGitignore('build/output.js', patterns), true);
  assert.equal(matchesGitignore('src/build/output.js', patterns), false);
  assert.equal(matchesGitignore('src/drop.ts', patterns), true);
  assert.equal(matchesGitignore('src/keep.ts', patterns), false);

  const gitlab = parseAndValidateRemoteRepoUrl('https://gitlab.com/org/team/repo/-/tree/feat/x');
  assert.equal(gitlab.cloneUrl, 'https://gitlab.com/org/team/repo');
  assert.equal(gitlab.branch, 'feat/x');

  assert.throws(() => parseAndValidateRemoteRepoUrl('https://github.com/org/repo', '-c'), /Invalid Git branch/);
  assert.throws(() => parseAndValidateRemoteRepoUrl('https://github.com/org/../secret'), /Invalid remote repository/);
  assert.throws(() => parseAndValidateRemoteRepoUrl('https://github.com/org/repo..evil'), /Invalid remote repository path/);
});

test('classifyFlags excludes protected/permanent tags from Stale and uses audit lastModifiedDate', () => {
  const fiftyDaysAgo = new Date(Date.now() - 50 * 86400_000).toISOString();
  const twoDaysAgo = new Date(Date.now() - 2 * 86400_000).toISOString();

  const codeFlags = new Map([
    ['kill_switch', [{ flagKey: 'kill_switch', filePath: 'a.ts', lineNumber: 1, lineContent: '', patternType: 'hasFeature' }]],
    ['recently_toggled', [{ flagKey: 'recently_toggled', filePath: 'a.ts', lineNumber: 2, lineContent: '', patternType: 'hasFeature' }]],
    ['genuinely_stale', [{ flagKey: 'genuinely_stale', filePath: 'a.ts', lineNumber: 3, lineContent: '', patternType: 'hasFeature' }]],
  ]);
  const featureMap = new Map([
    [
      'kill_switch',
      { id: 1, name: 'kill_switch', type: 'STANDARD', created_date: fiftyDaysAgo, default_enabled: true, resolvedTagLabels: ['Permanent'] },
    ],
    [
      'recently_toggled',
      { id: 2, name: 'recently_toggled', type: 'STANDARD', created_date: fiftyDaysAgo, default_enabled: true, lastModifiedDate: twoDaysAgo, lastModifiedBy: 'alice@example.com' },
    ],
    [
      'genuinely_stale',
      { id: 3, name: 'genuinely_stale', type: 'STANDARD', created_date: fiftyDaysAgo, default_enabled: true, lastModifiedBy: 'bob@example.com' },
    ],
  ]);

  const res = classifyFlags({ codeFlags, featureMap, staleDaysThreshold: 30 });
  assert.equal(res.stales.length, 1);
  assert.equal(res.stales[0].flagKey, 'genuinely_stale');
  assert.equal(res.stales[0].lastModifiedBy, 'bob@example.com');
  assert.equal(res.healthy.length, 2);
  const protectedItem = res.healthy.find((h) => h.flagKey === 'kill_switch');
  assert.equal(protectedItem?.isProtected, true);

  // Test dynamic custom protectedTags configuration
  const customTagRes = classifyFlags({
    codeFlags: new Map([
      ['custom_tag_flag', [{ flagKey: 'custom_tag_flag', filePath: 'a.ts', lineNumber: 1, lineContent: '', patternType: 'hasFeature' }]],
    ]),
    featureMap: new Map([
      ['custom_tag_flag', { id: 9, name: 'custom_tag_flag', type: 'STANDARD', created_date: fiftyDaysAgo, default_enabled: true, resolvedTagLabels: ['long-lived-killswitch'] }],
    ]),
    staleDaysThreshold: 30,
    protectedTags: ['long-lived-killswitch'],
  });
  assert.equal(customTagRes.stales.length, 0);
  assert.equal(customTagRes.healthy.length, 1);
  assert.equal(customTagRes.healthy[0].isProtected, true);
});

test('TsAstScanner detects JSON/number Remote Config expectations and validateRemoteConfigValue catches drift', () => {
  const scanner = new TsAstScanner();
  const code = `
    const cfg = JSON.parse(flagsmith.getValue('ui_config'));
    const fallbackCfg = JSON.parse(flagsmith.getValue('fallback_cfg') || '{}');
    const rawDestructured = flagsmith.getValue('destructured_cfg');
    const parsedDestructured = JSON.parse(rawDestructured);
    const limit = Number(flagsmith.getValue('rate_cap'));
    const nullishLimit = Number(flagsmith.getValue('nullish_cap') ?? 0);
    const timeout = +flagsmith.getValue('timeout_ms');
    const cap = flagsmith.getValue('max_items') as number;
    const rounded = Math.floor(flagsmith.getValue('ratio'));
    function fnA() {
      const raw = flagsmith.getValue('scoped_only_a');
      return raw;
    }
    function fnB() {
      const raw = getOther();
      return JSON.parse(raw);
    }
  `;
  const out = scanner.scan('cfg.ts', 'cfg.ts', code);
  assert.equal(out.references.find((r) => r.flagKey === 'ui_config')?.expectedType, 'json');
  assert.equal(out.references.find((r) => r.flagKey === 'fallback_cfg')?.expectedType, 'json');
  assert.equal(out.references.find((r) => r.flagKey === 'destructured_cfg')?.expectedType, 'json');
  assert.equal(out.references.find((r) => r.flagKey === 'rate_cap')?.expectedType, 'number');
  assert.equal(out.references.find((r) => r.flagKey === 'nullish_cap')?.expectedType, 'number');
  assert.equal(out.references.find((r) => r.flagKey === 'timeout_ms')?.expectedType, 'number');
  assert.equal(out.references.find((r) => r.flagKey === 'max_items')?.expectedType, 'number');
  assert.equal(out.references.find((r) => r.flagKey === 'ratio')?.expectedType, 'number');
  assert.equal(out.references.find((r) => r.flagKey === 'scoped_only_a')?.expectedType, undefined);

  assert.equal(validateRemoteConfigValue('{"ok":true}', 'json').valid, true);
  assert.equal(validateRemoteConfigValue('{broken_json', 'json').valid, false);
  assert.equal(validateRemoteConfigValue('42', 'number').valid, true);
  assert.equal(validateRemoteConfigValue('not-a-number', 'number').valid, false);
});

test('generateAstCleanupPatchForContent generates unified diff removing zombie branches', () => {
  const source = [
    'export function renderCheckout() {',
    "  if (flagsmith.isFeatureActive('zombie_v1')) {",
    "    return 'old-ui';",
    '  } else {',
    "    return 'new-ui';",
    '  }',
    '}',
  ].join('\n');

  const diff = generateAstCleanupPatchForContent('src/checkout.ts', source, 'zombie_v1');
  assert.match(diff, /^--- a\/src\/checkout\.ts/m);
  assert.match(diff, /^\+\+\+ b\/src\/checkout\.ts/m);
  assert.match(diff, /^-  if \(flagsmith\.isFeatureActive\('zombie_v1'\)\) \{/m);
  assert.match(diff, /^\+  return 'new-ui';/m);
});

test('astCleanup handles if(!flag), ternary, JSX &&, const bindings, and multi-hunk files', () => {
  // 1. if (!flag) + ternary + JSX {flag && <Comp />} + const binding
  const jsxSource = [
    "const ZOMBIE_FLAG = 'old_banner';",
    'export function Banner() {',
    '  if (!flagsmith.hasFeature(ZOMBIE_FLAG)) {',
    "    console.log('keep-negated');",
    '  }',
    "  const label = flagsmith.hasFeature('old_banner') ? 'Old' : 'New';",
    "  return <div>{flagsmith.hasFeature('old_banner') && <span>Legacy</span>}{label}</div>;",
    '}',
  ].join('\n');

  const jsxDiff = generateAstCleanupPatchForContent('src/Banner.tsx', jsxSource, 'old_banner');
  assert.match(jsxDiff, /^\+  console\.log\('keep-negated'\);/m);
  assert.match(jsxDiff, /^\+  const label = 'New';/m);
  assert.match(jsxDiff, /^\+  return <div>\{label\}<\/div>;/m);

  // 2. Multi-occurrence file with two occurrences far apart -> two separate @@ hunks
  const filler = Array.from({ length: 12 }, (_, i) => `const line_${i} = ${i};`);
  const multiSource = [
    "if (flagsmith.hasFeature('split_zombie')) {",
    "  doDeadA();",
    '}',
    ...filler,
    "if (flagsmith.hasFeature('split_zombie')) {",
    "  doDeadB();",
    '}',
  ].join('\n');

  const multiDiff = generateAstCleanupPatchForContent('src/split.ts', multiSource, 'split_zombie');
  const hunkHeaders = multiDiff.match(/^@@ .+ @@$/gm) || [];
  assert.equal(hunkHeaders.length, 2, 'Should emit two separate unified diff hunks for distant edits');
});

test('FlagsmithClientService archiveFeature, tagFeature, getFeatures archived filter, and evaluateIdentity', async (t) => {
  const clientService = new FlagsmithClientService({
    apiUrl: 'http://flagsmith.local:8000/api/v1',
    adminToken: 'org-test-key',
  });

  const patchCalls: Array<{ url: string; body: any }> = [];
  const postCalls: Array<{ url: string; body: any }> = [];

  (clientService as any).client = {
    get: async (endpoint: string) => {
      if (endpoint === '/projects/1/features/') {
        return {
          data: [
            { id: 1, name: 'active_flag', type: 'STANDARD', default_enabled: true, created_date: '2026-01-01', is_archived: false },
            { id: 2, name: 'archived_flag', type: 'STANDARD', default_enabled: true, created_date: '2026-01-01', is_archived: true },
          ],
        };
      }
      if (endpoint === '/projects/1/tags/') {
        return { data: [{ id: 10, label: 'permanent', color: '#10b981' }] };
      }
      if (endpoint === '/projects/1/features/5/') {
        return { data: { id: 5, name: 'stale_flag', tags: [10, { id: 11, label: 'beta' }] } };
      }
      throw new Error(`Unexpected GET ${endpoint}`);
    },
    post: async (endpoint: string, body: any) => {
      postCalls.push({ url: endpoint, body });
      return { data: { id: 99, label: body.label, color: body.color } };
    },
    patch: async (endpoint: string, body: any) => {
      patchCalls.push({ url: endpoint, body });
      return { data: { id: 5, ...body } };
    },
  };

  // getFeatures excludes archived features from Drift penalties
  const activeFeatures = await clientService.getFeatures(1);
  assert.deepEqual(
    activeFeatures.map((f) => f.name),
    ['active_flag']
  );

  // archiveFeature sends is_archived: true
  const archived = await clientService.archiveFeature(1, 5);
  assert.equal(archived.is_archived, true);
  assert.deepEqual(patchCalls[0], { url: '/projects/1/features/5/', body: { is_archived: true } });

  // tagFeature reuses existing tag (id: 10) and merges without creating duplicate
  const reused = await clientService.tagFeature(1, 5, 'Permanent');
  assert.equal(reused.tag.id, 10);
  assert.equal(postCalls.length, 0);
  assert.deepEqual(patchCalls[1].body.tags, [10, 11]);

  // tagFeature creates missing tag and merges with existing tag IDs
  const created = await clientService.tagFeature(1, 5, 'cleanup-candidate');
  assert.equal(created.tag.id, 99);
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].url, '/projects/1/tags/');
  assert.deepEqual(patchCalls[2].body.tags, [10, 11, 99]);

  // evaluateIdentity posts traits to /identities/ with X-Environment-Key
  t.mock.method(axios, 'post', async (url: string, body: any, cfg: any) => {
    assert.equal(url, 'http://flagsmith.local:8000/api/v1/identities/');
    assert.equal(cfg.headers['X-Environment-Key'], 'env-sim-key');
    assert.equal(body.identifier, 'user-123');
    assert.deepEqual(body.traits, [{ trait_key: 'plan', trait_value: 'enterprise' }]);
    return {
      data: {
        flags: [{ feature: { name: 'enterprise_ui' }, enabled: true, feature_state_value: 'v2' }],
        traits: [{ trait_key: 'plan', trait_value: 'enterprise' }],
      },
    };
  });

  const sim = await clientService.evaluateIdentity('env-sim-key', 'user-123', [{ key: 'plan', value: 'enterprise' }]);
  assert.equal(sim.flags.length, 1);
  assert.equal(sim.flags[0].feature.name, 'enterprise_ui');
});

test('FlagsmithClientService.getProjectAuditLogs traverses multiple pages and stops at maxPages=5 cap', async () => {
  const clientService = new FlagsmithClientService({
    apiUrl: 'http://flagsmith.local:8000/api/v1',
    adminToken: 'org-test-key',
  });

  const requestedEndpoints: string[] = [];
  (clientService as any).client = {
    get: async (endpoint: string) => {
      requestedEndpoints.push(endpoint);
      const pageNum = requestedEndpoints.length;
      return {
        data: {
          results: [
            {
              id: pageNum,
              created_date: '2026-11-25T10:00:00Z',
              log: `Audit entry ${pageNum}`,
              related_object_id: pageNum,
              related_object_type: 'FEATURE',
            },
          ],
          next: pageNum < 7 ? `http://flagsmith.local:8000/api/v1/audit/?project=1&page_size=100&page=${pageNum + 1}` : null,
        },
      };
    },
  };

  const logs = await clientService.getProjectAuditLogs(1);
  assert.equal(requestedEndpoints.length, 5, 'Should stop after maxPages=5 even when page 6+ exists');
  assert.equal(logs.length, 5);
  assert.equal(logs[4].id, 5);
});

test('DriftScannerService.runScan computes forgottenRollout, prodOnlyEnabled, and configDriftWarnings', async () => {
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-drift-matrix-'));
  fs.writeFileSync(
    path.join(tmpDir, 'app.ts'),
    [
      "flagsmith.hasFeature('rollout_flag');",
      "flagsmith.hasFeature('prod_only_flag');",
      "const cfg = JSON.parse(flagsmith.getValue('bad_json_cfg'));",
      "const limit = Number(flagsmith.getValue('bad_num_cfg'));",
    ].join('\n'),
    'utf-8'
  );

  const fortyDaysAgo = new Date(Date.now() - 40 * 86400_000).toISOString();
  const scanner = new DriftScannerService('http://flagsmith.local:8000/api/v1', 'org-key');

  (scanner as any).flagsmithClient = {
    getFeatures: async () => [
      { id: 1, name: 'rollout_flag', type: 'STANDARD', default_enabled: false, initial_value: null, created_date: fortyDaysAgo },
      { id: 2, name: 'prod_only_flag', type: 'STANDARD', default_enabled: false, initial_value: null, created_date: fortyDaysAgo },
      { id: 3, name: 'bad_json_cfg', type: 'STANDARD', default_enabled: true, initial_value: '{bad', created_date: fortyDaysAgo },
      { id: 4, name: 'bad_num_cfg', type: 'STANDARD', default_enabled: true, initial_value: 'NaN_str', created_date: fortyDaysAgo },
      { id: 5, name: 'archived_unused', type: 'STANDARD', default_enabled: true, initial_value: null, created_date: fortyDaysAgo, is_archived: true },
      { id: 6, name: 'beta', type: 'STANDARD', default_enabled: true, initial_value: null, created_date: fortyDaysAgo },
    ],
    getProjectTags: async () => [],
    getProjectAuditLogs: async () => [
      // Colliding segment id=1 should NOT overwrite feature id=1
      { id: 100, created_date: new Date().toISOString(), log: 'Updated segment', related_object_id: 1, related_object_type: 'SEGMENT', author: { email: 'seg@example.com' } },
      // Substring beta_checkout should NOT match feature named 'beta'
      { id: 101, created_date: new Date().toISOString(), log: 'Toggled beta_checkout', related_object_id: 999, related_object_type: 'FEATURE', author: { email: 'sub@example.com' } },
      // Actual feature id=1 audit log
      { id: 102, created_date: fortyDaysAgo, log: 'Created rollout_flag', related_object_id: 1, related_object_type: 'FEATURE', author: { email: 'owner@example.com' } },
    ],
    getEnvironments: async () => [
      { id: 10, name: 'Development', api_key: 'dev-key' },
      { id: 20, name: 'Production', api_key: 'prod-key' },
    ],
    getLiveFlags: async () => [],
    getEnvironmentFeatureStates: async (envKey: string) => {
      if (envKey === 'dev-key') {
        return [
          { feature: 1, enabled: true, feature_state_value: null },
          { feature: 2, enabled: false, feature_state_value: null },
          { feature: 3, enabled: true, feature_state_value: '{"valid":true}' },
          { feature: 4, enabled: true, feature_state_value: '25' },
        ];
      }
      return [
        { feature: 1, enabled: false, feature_state_value: null },
        { feature: 2, enabled: true, feature_state_value: null },
        { feature: 3, enabled: true, feature_state_value: '{broken-json' },
        { feature: 4, enabled: true, feature_state_value: 'not-a-number' },
      ];
    },
  };

  try {
    const result = await scanner.runScan({
      projectId: 1,
      environmentKey: 'dev-key',
      repoPathOrUrl: tmpDir,
      staleDaysThreshold: 30,
    });

    const rolloutRow = result.crossEnvironmentMatrix?.find((r) => r.flagKey === 'rollout_flag');
    const prodOnlyRow = result.crossEnvironmentMatrix?.find((r) => r.flagKey === 'prod_only_flag');
    assert.equal(rolloutRow?.forgottenRollout, true);
    assert.equal(prodOnlyRow?.prodOnlyEnabled, true);
    assert.equal(result.summary.forgottenRolloutCount, 1);

    assert.equal(result.configDriftWarnings?.length, 2);
    assert.ok(result.configDriftWarnings?.some((w) => w.flagKey === 'bad_json_cfg' && w.environmentName === 'Production'));
    assert.ok(result.configDriftWarnings?.some((w) => w.flagKey === 'bad_num_cfg' && w.environmentName === 'Production'));

    // Archived feature must be excluded from unused/stales
    assert.ok(!result.unused.some((u) => u.flagKey === 'archived_unused'));
    // Audit log matching: segment id=1 and substring 'beta_checkout' must NOT falsely match
    assert.equal(rolloutRow?.lastModifiedBy, 'owner@example.com');
    const betaUnused = result.unused.find((u) => u.flagKey === 'beta');
    assert.equal(betaUnused?.lastModifiedBy, undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SSRF validateTargetHost blocks forbidden ports on demo-app and fails closed on DNS errors', async (t) => {
  // Forbidden port on configuredDemoHost (only 3001 is allowed for demo-app)
  await assert.rejects(() => validateTargetHost(new URL('http://demo-app:5432')), /SSRF/);

  // Fail closed when DNS resolution fails (ENOTFOUND)
  t.mock.method(dns.promises, 'lookup', async () => {
    const err: any = new Error('getaddrinfo ENOTFOUND nonexistent.example');
    err.code = 'ENOTFOUND';
    throw err;
  });
  await assert.rejects(() => validateTargetHost(new URL('https://nonexistent.example/app')), /DNS resolution failed|SSRF/i);
});

test('DriftScanner ignores segment/identity FeatureState overrides, avoids FEATURE_STATE ID collision, and guards bad dates/regex', async () => {
  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-drift-overrides-'));
  fs.writeFileSync(path.join(tmpDir, 'app.ts'), "flagsmith.hasFeature('matrix_flag');\n", 'utf-8');

  const scanner = new DriftScannerService('http://flagsmith.local:8000/api/v1', 'org-key');
  const { config: appCfg } = await import('../src/config');
  const prevPattern = appCfg.productionEnvPattern;
  appCfg.productionEnvPattern = '[unclosed-regex';

  (scanner as any).flagsmithClient = {
    getFeatures: async () => [
      { id: 2, name: 'matrix_flag', type: 'STANDARD', default_enabled: false, initial_value: 'default', created_date: 'invalid-date-string' },
      { id: 3, name: 'no_audit_bad_date', type: 'STANDARD', default_enabled: false, initial_value: null, created_date: 'not-a-valid-date' },
    ],
    getProjectTags: async () => [],
    getProjectAuditLogs: async () => [
      // FeatureState primary key id=2 must NOT falsely match Feature id=2 when object type is FEATURE_STATE
      { id: 500, created_date: '2026-11-26T00:00:00Z', log: 'Updated unrelated feature state', related_object_id: 2, related_object_type: 'FEATURE_STATE', author: { email: 'wrong@example.com' } },
      // EF_VERSION log matched cleanly by word-boundary feature name
      { id: 501, created_date: new Date().toISOString(), log: 'Published EF_VERSION for matrix_flag', related_object_id: 9999, related_object_type: 'EF_VERSION', author: { email: 'ver@example.com' } },
    ],
    getEnvironments: async () => [
      { id: 10, name: 'Development', api_key: 'dev-key' },
      { id: 20, name: 'Production', api_key: 'prod-key' },
    ],
    getLiveFlags: async () => [],
    getEnvironmentFeatureStates: async (envKey: string) => {
      if (envKey === 'dev-key') {
        return [
          // Segment override comes FIRST in API response (must be ignored!)
          { id: 91, feature: 2, feature_segment: 12, identity: null, enabled: true, feature_state_value: 'seg-val' },
          // Base environment state
          { id: 92, feature: 2, feature_segment: null, identity: null, enabled: false, feature_state_value: 'base-dev' },
        ];
      }
      return [
        { id: 93, feature: 2, feature_segment: null, identity: 77, enabled: true, feature_state_value: 'id-val' },
        { id: 94, feature: 2, feature_segment: null, identity: null, enabled: false, feature_state_value: 'base-prod' },
      ];
    },
  };

  try {
    const result = await scanner.runScan({
      projectId: 1,
      environmentKey: 'dev-key',
      repoPathOrUrl: tmpDir,
      staleDaysThreshold: 30,
    });

    const row = result.crossEnvironmentMatrix?.find((r) => r.flagKey === 'matrix_flag');
    const badDateRow = result.crossEnvironmentMatrix?.find((r) => r.flagKey === 'no_audit_bad_date');
    assert.ok(row);
    assert.equal(row.environments[0].enabled, false);
    assert.equal(row.environments[0].value, 'base-dev');
    assert.equal(row.environments[1].enabled, false);
    assert.equal(row.environments[1].value, 'base-prod');
    assert.equal(row.environments[1].isProduction, true);
    assert.equal(row.lastModifiedBy, 'ver@example.com');
    assert.equal(row.daysSinceChange, 0);
    assert.equal(badDateRow?.daysSinceChange, 0);
  } finally {
    appCfg.productionEnvPattern = prevPattern;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('astCleanup supports useFlagsmithOverride hooks and rejects unbound identifier false matches', () => {
  const hookSource = [
    "const legacyBanner = useFlagsmithOverride('legacy_banner', false);",
    'export function Page() {',
    '  return (',
    '    <div>',
    '      {legacyBanner.enabled && <span>Legacy Promo</span>}',
    "      <button>{legacyBanner.enabled ? 'Active' : 'Off'}</button>",
    '    </div>',
    '  );',
    '}',
  ].join('\n');

  const hookDiff = generateAstCleanupPatchForContent('demo-app/src/app/page.tsx', hookSource, 'legacy_banner');
  assert.match(hookDiff, /^-      \{legacyBanner\.enabled && <span>Legacy Promo<\/span>\}/m);
  assert.match(hookDiff, /^\+      <button>\{'Off'\}<\/button>/m);

  // Unbound variable named identically to flagKey must NOT generate a false cleanup patch
  const unboundSource = "const legacy_banner = getDynamicFlag();\nif (flagsmith.hasFeature(legacy_banner)) { keepDynamic(); }\n";
  const unboundDiff = generateAstCleanupPatchForContent('src/dynamic.ts', unboundSource, 'legacy_banner');
  assert.equal(unboundDiff, '');
});

test('scripts/core/driftEngine resolves project names, preserves API origin on pagination, and fetches tags', async (t) => {
  const enginePath = path.resolve(__dirname, '../../../scripts/core/driftEngine.mjs');
  const engineUrl = pathToFileURL(enginePath).href;
  const dynamicImport = new Function('spec', 'return import(spec)');
  const { fetchFlagsmithFeatures, fetchFlagsmithTags } = await dynamicImport(engineUrl);

  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requestedUrls.push(String(url));
    if (String(url) === 'https://fs.custom.example/api/v1/projects/') {
      return {
        ok: true,
        json: async () => ({
          results: [{ id: 7, name: 'FlagSight Demo' }],
          next: null,
        }),
      };
    }
    if (String(url) === 'https://fs.custom.example/api/v1/projects/7/features/') {
      return {
        ok: true,
        json: async () => ({
          results: [{ id: 10, name: 'flag_one', tags: [5] }],
          // Internal host returned by DRF should be rewritten to https://fs.custom.example
          next: 'http://internal-flagsmith:8000/api/v1/projects/7/features/?page=2',
        }),
      };
    }
    if (String(url) === 'https://fs.custom.example/api/v1/projects/7/features/?page=2') {
      return {
        ok: true,
        json: async () => ({
          results: [{ id: 11, name: 'flag_two', tags: [] }],
          next: null,
        }),
      };
    }
    if (String(url) === 'https://fs.custom.example/api/v1/projects/7/tags/') {
      return {
        ok: true,
        json: async () => [{ id: 5, label: 'permanent' }],
      };
    }
    throw new Error(`Unexpected fetch ${url}`);
  });

  const features = await fetchFlagsmithFeatures({
    apiUrl: 'https://fs.custom.example/api/v1',
    adminToken: 'org-token',
    projectId: 'FlagSight Demo',
  });
  assert.deepEqual(
    features.map((f: any) => f.name),
    ['flag_one', 'flag_two']
  );

  const tags = await fetchFlagsmithTags({
    apiUrl: 'https://fs.custom.example/api/v1',
    adminToken: 'org-token',
    projectId: 7,
  });
  assert.deepEqual(tags, [{ id: 5, label: 'permanent' }]);
});

test('classifyFlags guards invalid created_date against NaN daysActive', () => {
  const codeFlags = new Map([
    ['broken_date_flag', [{ flagKey: 'broken_date_flag', filePath: 'a.ts', lineNumber: 1, lineContent: '', patternType: 'hasFeature' }]],
  ]);
  const featureMap = new Map([
    ['broken_date_flag', { id: 1, name: 'broken_date_flag', type: 'STANDARD', created_date: 'not-a-valid-date', default_enabled: true }],
  ]);

  const res = classifyFlags({ codeFlags, featureMap, staleDaysThreshold: 0 });
  assert.equal(res.stales.length, 1);
  assert.equal(res.stales[0].daysActive, 0);
});

test('TsAstScanner resolves as const objects, satisfies, Object.freeze, and TypeScript enums', () => {
  const scanner = new TsAstScanner();
  const code = `
    enum FeatureFlags {
      HEADER_BANNER = 'header_banner',
      DARK_MODE = 'dark_mode',
    }

    const FLAGS = {
      CHECKOUT: 'checkout_v2',
      UPGRADE: 'upgrade_modal',
    } as const;

    const SATISFIED_FLAGS = {
      PROFILE: 'profile_v3',
    } satisfies Record<string, string>;

    const FROZEN = Object.freeze({
      BETA: 'beta_access',
    });

    flagsmith.hasFeature(FeatureFlags.HEADER_BANNER);
    flagsmith.getValue(FLAGS.CHECKOUT);
    flagsmith.hasFeature(SATISFIED_FLAGS.PROFILE);
    flagsmith.hasFeature(FROZEN.BETA);
  `;

  const out = scanner.scan('enums.ts', 'enums.ts', code);
  const keys = out.references.map((r) => r.flagKey);
  assert.ok(keys.includes('header_banner'), 'should resolve enum member');
  assert.ok(keys.includes('checkout_v2'), 'should resolve as const object property');
  assert.ok(keys.includes('profile_v3'), 'should resolve satisfies expression property');
  assert.ok(keys.includes('beta_access'), 'should resolve Object.freeze object property');
});

test('RegexScanner avoids false positives on non-Flagsmith form.getValue() calls', () => {
  const scanner = new RegexScanner();
  const code = `
    const userEmail = form.getValue('email');
    const fieldVal = myField.getValue('username');
    const row = grid.getValue('row_id');
    const valid = flagsmith.getValue('active_feature_flag');
    const sdkVal = useFlagsmith().getValue('another_valid_flag');
  `;

  const out = scanner.scan('Form.vue', 'Form.vue', code);
  const keys = out.references.map((r) => r.flagKey);
  assert.deepEqual(keys, ['active_feature_flag', 'another_valid_flag']);
});

test('matchesGitignore handles brackets in paths and directory-only patterns', () => {
  // Brackets in filename/path should not crash with SyntaxError
  assert.doesNotThrow(() => {
    matchesGitignore('app/[id]/page.tsx', ['node_modules']);
  });
  assert.equal(matchesGitignore('app/[id]/page.tsx', ['[id]']), true);

  // Directory-only pattern 'docs/'
  assert.equal(matchesGitignore('docs', ['docs/'], false), false);
  assert.equal(matchesGitignore('docs', ['docs/'], true), true);
  assert.equal(matchesGitignore('docs/README.md', ['docs/'], false), true);
  assert.equal(matchesGitignore('docs/sub/file.ts', ['docs/'], false), true);
  assert.equal(matchesGitignore('other/docs', ['docs/'], false), false);
});

test('splitGlobsOutsideBraces and matchesGlob preserve brace expansions and glob semantics', () => {
  assert.deepEqual(splitGlobsOutsideBraces('src/**/*.{ts,tsx}, app/**/*.ts; *.py\nlib/**'), [
    'src/**/*.{ts,tsx}',
    'app/**/*.ts',
    '*.py',
    'lib/**',
  ]);

  assert.equal(matchesGlob('src/components/Button.tsx', 'src/**/*.{ts,tsx}'), true);
  assert.equal(matchesGlob('src/styles/app.css', 'src/**/*.{ts,tsx}'), false);
  assert.equal(matchesGlob('dist/bundle.js', 'dist/**'), true);
  assert.equal(matchesGlob('tests/unit/foo.test.ts', '**/*.test.*'), true);
  assert.equal(matchesGlob('tests/unit/foo.test.ts', '*.test.*'), true);
});

test('TsAstScanner and RegexScanner honor customFlagMethods and customFlagReceivers', () => {
  const astScanner = new TsAstScanner();
  const tsCode = `
    featureHub.getValue('alias_flag');
    evaluateCustomFlag('custom_ts_flag');
    unrelatedForm.getValue('ignored_field');
  `;
  const tsOut = astScanner.scan('custom.ts', 'custom.ts', tsCode, {
    customFlagMethods: ['evaluateCustomFlag'],
    customFlagReceivers: ['featureHub'],
  });
  assert.deepEqual(
    tsOut.references.map((r) => r.flagKey),
    ['alias_flag', 'custom_ts_flag']
  );

  const regexScanner = new RegexScanner();
  const pyCode = `
val = featureHub.getValue("py_alias_flag")
c = evaluateCustomFlag("custom_py_flag")
ignored = otherObj.getValue("not_a_flag")
  `;
  const pyOut = regexScanner.scan('custom.py', 'custom.py', pyCode, {
    customFlagMethods: ['evaluateCustomFlag'],
    customFlagReceivers: ['featureHub'],
  });
  assert.deepEqual(
    pyOut.references.map((r) => r.flagKey),
    ['py_alias_flag', 'custom_py_flag']
  );
});

test('DriftScannerService merges custom excludeGlobs with default excludes (keeping node_modules excluded)', async () => {
  const tempRoot = fs.mkdtempSync(path.join(process.cwd(), '.tmp-merge-excl-'));
  try {
    fs.mkdirSync(path.join(tempRoot, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'src', 'app.ts'), "flagsmith.hasFeature('real_src_flag');");
    fs.writeFileSync(path.join(tempRoot, 'src', 'app.test.ts'), "flagsmith.hasFeature('ignored_test_flag');");
    fs.writeFileSync(path.join(tempRoot, 'node_modules', 'pkg', 'index.js'), "flagsmith.hasFeature('dep_flag');");

    const scanner = new DriftScannerService('http://localhost:8000/api/v1', 'tok');
    const mockClient: any = {
      getFeatures: async () => [],
      getProjectTags: async () => [],
      getProjectAuditLogs: async () => [],
      getEnvironments: async () => [],
      getLiveFlags: async () => [],
    };
    (scanner as any).flagsmithClient = mockClient;

    const result = await scanner.runScan({
      projectId: 1,
      repoPathOrUrl: tempRoot,
      excludeGlobs: ['**/*.test.ts'],
    });

    const zombieKeys = result.zombies.map((z) => z.flagKey);
    assert.deepEqual(zombieKeys, ['real_src_flag']);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('scripts/core/driftEngine scanDirectory bypasses validExts when includeGlobs is set and resolveProjectId auto-resolves', async () => {
  const modPath = pathToFileURL(path.resolve(__dirname, '../../../scripts/core/driftEngine.mjs')).href;
  const dynamicImport = new Function('spec', 'return import(spec)');
  const { scanDirectory, resolveProjectId } = await dynamicImport(modPath);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-ci-ext-'));
  try {
    fs.writeFileSync(path.join(tempRoot, 'main.go'), 'flagsmith.hasFeature("go_flag")');
    fs.writeFileSync(path.join(tempRoot, 'app.ts'), 'flagsmith.hasFeature("ts_flag")');

    const defaultFiles = scanDirectory(tempRoot);
    assert.deepEqual(
      defaultFiles.map((f: string) => path.basename(f)),
      ['app.ts']
    );

    const customFiles = scanDirectory(tempRoot, [], tempRoot, null, null, { includeGlobs: ['**/*.go'] });
    const names = customFiles.map((f: string) => path.basename(f)).sort();
    assert.deepEqual(names, ['app.ts', 'main.go']);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ results: [{ id: 42, name: 'Auto Resolved' }], next: null }),
  })) as any;
  try {
    const resolved = await resolveProjectId({
      apiUrl: 'https://api.example.com/api/v1',
      adminToken: 'tok',
      projectId: '',
    });
    assert.equal(resolved, '42');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('RegexScanner ignores template-literal getValue on non-Flagsmith receivers', () => {
  const scanner = new RegexScanner();
  const vueCode = [
    '<script setup>',
    'const val = form.getValue(`field_${id}`);',
    'const real = flagsmith.getValue(`flag_${env}`);',
    '</script>',
  ].join('\n');
  const out = scanner.scan('Comp.vue', 'Comp.vue', vueCode);
  assert.equal(out.dynamicReferences.length, 1);
  assert.equal(out.dynamicReferences[0].expression, '`flag_${env}`');
});

test('astCleanup handles negated ternary (!flag ? a : b) and preserves multi-declarator statements', () => {
  const negatedSource = "const label = !flagsmith.hasFeature('zombie') ? 'Keep' : 'Drop';\n";
  const negatedDiff = generateAstCleanupPatchForContent('src/neg.ts', negatedSource, 'zombie');
  assert.match(negatedDiff, /^\+const label = 'Keep';/m);

  const multiDeclSource = [
    "const a = 1, legacyBanner = useFlagsmithOverride('legacy_banner', false);",
    'export function Page() {',
    '  return <div>{a}{legacyBanner.enabled && <span>Old</span>}</div>;',
    '}',
  ].join('\n');
  const multiDeclDiff = generateAstCleanupPatchForContent('src/multi.tsx', multiDeclSource, 'legacy_banner');
  assert.doesNotMatch(multiDeclDiff, /^-const a = 1/m);
  assert.match(multiDeclDiff, /\{a\}/);
});

test('JobQueueService replays synthetic terminal event after eventHistory prune and strips stale screenshots', () => {
  const queue = new JobQueueService();
  const job = queue.createJob('lens', 1);
  queue.completeJob(job.id, {
    featureKey: 'checkout_theme',
    targetUrl: 'http://localhost:3001',
    timestamp: new Date().toISOString(),
    reports: [{ variant: 'default', screenshotBase64: 'data:image/jpeg;base64,ABC' }],
  });

  // Simulate >60s prune of eventHistory
  (queue as any).eventHistory.delete(job.id);
  const replayed: any[] = [];
  const unsub = queue.subscribe(job.id, (evt) => replayed.push(evt));
  unsub();
  assert.equal(replayed.length, 1);
  assert.equal(replayed[0].event, 'completed');
  assert.equal(replayed[0].data.result.featureKey, 'checkout_theme');

  // Simulate >10 min old completed job triggering screenshot stripping on next job creation
  job.updatedAt = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  queue.createJob('drift', 1);
  assert.equal((job.result as any).reports[0].screenshotBase64, undefined);
});

test('DriftScanner audit log tokenizer matches trailing colons and recovers from invalid dates', async (t) => {
  t.mock.method(FlagsmithClientService.prototype, 'getFeatures', async () => [
    { id: 1, name: 'checkout_theme', type: 'STANDARD', created_date: '2025-01-01T00:00:00Z', default_enabled: true, tags: [] },
  ] as any);
  t.mock.method(FlagsmithClientService.prototype, 'getProjectTags', async () => []);
  t.mock.method(FlagsmithClientService.prototype, 'getEnvironments', async () => [
    { id: 10, name: 'Development', api_key: 'dev-key' },
  ]);
  t.mock.method(FlagsmithClientService.prototype, 'getLiveFlags', async () => []);
  t.mock.method(FlagsmithClientService.prototype, 'getEnvironmentFeatureStates', async () => []);
  t.mock.method(FlagsmithClientService.prototype, 'getProjectAuditLogs', async () => [
    { id: 1, created_date: 'not-a-date', log: 'Feature state updated for checkout_theme: enabled', related_object_type: 'FEATURE_STATE', related_object_id: 99, author: { first_name: 'Old', last_name: 'User' } },
    { id: 2, created_date: '2026-01-15T10:00:00Z', log: 'Feature state updated for checkout_theme: enabled', related_object_type: 'FEATURE_STATE', related_object_id: 100, author: { first_name: 'Valid', last_name: 'Author' } },
  ]);

  const tmpRepo = fs.mkdtempSync(path.join(process.cwd(), '.tmp-audit-colon-'));
  try {
    fs.writeFileSync(path.join(tmpRepo, 'app.ts'), "flagsmith.hasFeature('checkout_theme');");
    const scanner = new DriftScannerService('http://localhost:8000/api/v1', 'tok');
    const res = await scanner.runScan({
      projectId: '1',
      environmentKey: 'dev-key',
      repoPathOrUrl: tmpRepo,
      staleDaysThreshold: 0,
    });
    const allMatched = [...res.healthy, ...res.stales];
    assert.equal(allMatched[0].lastModifiedBy, 'Valid Author');
    assert.equal(allMatched[0].lastModifiedDate, '2026-01-15T10:00:00Z');
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('FlagsmithClientService archiveFeature and tagFeature clear response cache', async (t) => {
  const clearSpy = t.mock.method(FlagsmithClientService, 'clearCache');
  const client = new FlagsmithClientService({ apiUrl: 'http://localhost:8000/api/v1', adminToken: 'tok' });
  const internal = (client as any).client;

  t.mock.method(internal, 'patch', async () => ({ data: { id: 10, is_archived: true, tags: [5] } }));
  t.mock.method(internal, 'get', async () => ({ data: { id: 10, name: 'flag_a', tags: [] } }));
  t.mock.method(client, 'getProjectTags', async () => [{ id: 5, label: 'permanent' }] as any);

  await client.archiveFeature(1, 10);
  assert.equal(clearSpy.mock.callCount(), 1);

  await client.tagFeature(1, 10, 'permanent');
  assert.equal(clearSpy.mock.callCount(), 2);
});

test('HistoryStoreService migrates legacy JSON array file to NDJSON on append', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flagsight-hist-mig-'));
  const histPath = path.join(tmpDir, 'history.json');
  try {
    const legacy = [
      {
        id: 'legacy-1',
        timestamp: '2026-01-01T00:00:00Z',
        type: 'drift',
        projectId: 1,
        summary: { totalFlags: 1, staleFlags: 0, zombieFlags: 0, healthyFlags: 1, healthScore: 100 },
      },
    ];
    fs.writeFileSync(histPath, JSON.stringify(legacy, null, 2), 'utf-8');

    const store = new HistoryStoreService(histPath, 200);
    await store.recordDriftScan(1, {
      projectId: 1,
      environmentKey: 'dev',
      healthy: [],
      stales: [],
      zombies: [],
      dynamicReferences: [],
      cleanupPatches: [],
      summary: {
        totalFlags: 2,
        staleCount: 0,
        zombieCount: 0,
        healthyCount: 2,
        healthScore: 100,
        timestamp: '2026-02-01T00:00:00Z',
      },
    } as any);

    const raw = fs.readFileSync(histPath, 'utf-8').trim();
    assert.equal(raw.startsWith('['), false);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.doesNotThrow(() => JSON.parse(line));
    }
    assert.equal(store.getHistory(1, 10).length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('JobQueueService evictOldJobs releases dedupeKey for expired jobs', () => {
  const queue = new JobQueueService();
  const first = queue.createOrCoalesceJob('drift', 1, 'drift:expired-dedupe');
  assert.equal(first.coalesced, false);

  first.job.status = 'completed';
  first.job.updatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  (queue as any).evictOldJobs();

  const second = queue.createOrCoalesceJob('drift', 1, 'drift:expired-dedupe');
  assert.equal(second.coalesced, false);
  assert.notEqual(second.job.id, first.job.id);
});






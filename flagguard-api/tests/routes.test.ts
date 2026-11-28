process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createApp } from '../src/app';
import { jobQueue } from '../src/services/jobQueue';
import { DriftScannerService } from '../src/services/driftScanner';
import { FlagsmithClientService } from '../src/services/flagsmithClient';
import { VariantLensService, variantLensService } from '../src/services/variantLens';
import { historyStore } from '../src/services/historyStore';
import { config } from '../src/config';

async function invokeApp(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1'
) {
  const app = createApp();
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
  return new Promise<{ status: number; headers: Record<string, any>; text: string; json: () => any }>(
    (resolve, reject) => {
      const req: any = new PassThrough();
      req.method = method;
      req.url = url;
      req.originalUrl = url;
      req.headers = {
        'content-type': 'application/json',
        ...(payload ? { 'content-length': String(payload.length) } : {}),
        ...headers,
      };
      req.socket = { remoteAddress };
      req.connection = req.socket;

      const chunks: Buffer[] = [];
      const res: any = new EventEmitter();
      res.statusCode = 200;
      res._headers = {} as Record<string, any>;
      res.setHeader = (k: string, v: any) => {
        res._headers[k.toLowerCase()] = v;
      };
      res.getHeader = (k: string) => res._headers[k.toLowerCase()];
      res.removeHeader = (k: string) => {
        delete res._headers[k.toLowerCase()];
      };
      res.flushHeaders = () => {};
      res.writeHead = (code: number, hdrs?: Record<string, any>) => {
        res.statusCode = code;
        if (hdrs) {
          Object.entries(hdrs).forEach(([k, v]) => res.setHeader(k, v));
        }
        return res;
      };
      res.write = (chunk: any) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      };
      res.end = (chunk?: any) => {
        if (chunk) res.write(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res._headers,
          text: raw,
          json: () => JSON.parse(raw || '{}'),
        });
        res.emit('finish');
        return res;
      };

      (app as any)(req, res, (err: any) => {
        if (err) reject(err);
      });

      if (payload !== undefined) {
        req.push(payload);
      }
      req.push(null);
    }
  );
}

test('GET /api/health returns 200 OK with service metadata and security headers', async () => {
  const res = await invokeApp('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  const body = res.json();
  assert.equal(body.status, 'ok');
});

test('GET /api/history returns 200 with entries array', async () => {
  const res = await invokeApp('GET', '/api/history?limit=5');
  assert.equal(res.status, 200);
  const body = res.json();
  assert.equal(Array.isArray(body.entries), true);
});

test('GET /api/jobs/:id and /stream return 404 for unknown job', async () => {
  const pollRes = await invokeApp('GET', '/api/jobs/non-existent-job-id');
  assert.equal(pollRes.status, 404);

  const sseRes = await invokeApp('GET', '/api/jobs/non-existent-job-id/stream');
  assert.equal(sseRes.status, 404);
});

test('GET /api/jobs/:id/stream replays completed and failed terminal events for fast jobs', async () => {
  const completedJob = jobQueue.createJob('drift', 1);
  jobQueue.completeJob(completedJob.id, { summary: { healthScore: 95 } });

  const sseCompleted = await invokeApp('GET', `/api/jobs/${completedJob.id}/stream`);
  assert.equal(sseCompleted.status, 200);
  assert.match(sseCompleted.text, /event: completed/);
  assert.match(sseCompleted.text, /"healthScore":95/);

  const failedJob = jobQueue.createJob('lens', 1);
  jobQueue.failJob(failedJob.id, 'Target timed out');

  const sseFailed = await invokeApp('GET', `/api/jobs/${failedJob.id}/stream`);
  assert.equal(sseFailed.status, 200);
  assert.match(sseFailed.text, /event: failed/);
  assert.match(sseFailed.text, /Target timed out/);
});

test('POST /api/jobs/drift rejects invalid staleDaysThreshold with 400', async () => {
  const res = await invokeApp('POST', '/api/jobs/drift', {
    projectId: 1,
    staleDaysThreshold: -10,
  });
  assert.equal(res.status, 400);
});

test('POST /api/webhooks/flagsmith enforces secret, HMAC signature, projectId, and 202 acceptance', async (t) => {
  const prevSecret = process.env.FLAGSMITH_WEBHOOK_SECRET;
  const prevProject = process.env.DEFAULT_PROJECT_ID;

  const mockDriftResult = {
    summary: {
      totalCodeFlags: 0,
      totalFlagsmithFeatures: 0,
      zombieCount: 0,
      staleCount: 0,
      unusedCount: 0,
      healthyCount: 0,
      healthScore: 100,
      scannedFilesCount: 0,
      timestamp: new Date().toISOString(),
    },
    zombies: [],
    stales: [],
    unused: [],
    healthy: [],
    dynamicReferences: [],
  };

  t.mock.method(DriftScannerService.prototype, 'runScan', async () => mockDriftResult);
  t.mock.method(historyStore, 'recordWebhookEvent', () => {});
  t.mock.method(historyStore, 'recordDriftScan', () => {});

  try {
    // 1. Unset secret -> 503
    delete process.env.FLAGSMITH_WEBHOOK_SECRET;
    const res503 = await invokeApp('POST', '/api/webhooks/flagsmith', { event_type: 'FLAG_UPDATED' }, {}, '10.10.10.1');
    assert.equal(res503.status, 503);

    // 2. Missing / tampered signature -> 401
    process.env.FLAGSMITH_WEBHOOK_SECRET = 'test-webhook-secret';
    const resMissingSig = await invokeApp(
      'POST',
      '/api/webhooks/flagsmith',
      { event_type: 'FLAG_UPDATED', projectId: 1 },
      {},
      '10.10.10.2'
    );
    assert.equal(resMissingSig.status, 401);

    const resBadSig = await invokeApp(
      'POST',
      '/api/webhooks/flagsmith',
      { event_type: 'FLAG_UPDATED', projectId: 1 },
      { 'x-flagsmith-signature': 'sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
      '10.10.10.3'
    );
    assert.equal(resBadSig.status, 401);

    // 3. Valid signature + missing projectId -> 400
    delete process.env.DEFAULT_PROJECT_ID;
    const missingProjPayload = { event_type: 'FLAG_UPDATED' };
    const missingProjSig = crypto
      .createHmac('sha256', 'test-webhook-secret')
      .update(Buffer.from(JSON.stringify(missingProjPayload)))
      .digest('hex');
    const res400 = await invokeApp(
      'POST',
      '/api/webhooks/flagsmith',
      missingProjPayload,
      { 'x-flagsmith-signature': `sha256=${missingProjSig}` },
      '10.10.10.4'
    );
    assert.equal(res400.status, 400);

    // 4. Valid signature + projectId -> 202
    const validPayload = { event_type: 'FLAG_UPDATED', projectId: 42 };
    const validSig = crypto
      .createHmac('sha256', 'test-webhook-secret')
      .update(Buffer.from(JSON.stringify(validPayload)))
      .digest('hex');
    const res202 = await invokeApp(
      'POST',
      '/api/webhooks/flagsmith',
      validPayload,
      { 'x-flagsmith-signature': `sha256=${validSig}` },
      '10.10.10.5'
    );
    assert.equal(res202.status, 202);
    const body202 = res202.json();
    assert.equal(body202.received, true);
    assert.equal(body202.projectId, 42);
    assert.ok(body202.jobId);

    // Allow mocked background job promise to settle cleanly before test exit
    await new Promise((resolve) => setImmediate(resolve));
    const completedJob = jobQueue.getJob(body202.jobId);
    assert.equal(completedJob?.status, 'completed');
  } finally {
    if (prevSecret === undefined) delete process.env.FLAGSMITH_WEBHOOK_SECRET;
    else process.env.FLAGSMITH_WEBHOOK_SECRET = prevSecret;
    if (prevProject === undefined) delete process.env.DEFAULT_PROJECT_ID;
    else process.env.DEFAULT_PROJECT_ID = prevProject;
  }
});

test('scanRateLimiter returns 429 after exceeding POST threshold while leaving GET /api/jobs/:id unthrottled', async () => {
  const testIp = '198.51.100.77';
  const max = config.scanRateLimitMax;

  for (let i = 0; i < max; i++) {
    const res = await invokeApp('POST', '/api/jobs/drift', { staleDaysThreshold: -1 }, {}, testIp);
    assert.equal(res.status, 400, `Request ${i + 1}/${max} should pass rate limiter to validation`);
  }

  // Exceeding threshold returns 429
  const throttled = await invokeApp('POST', '/api/jobs/drift', { staleDaysThreshold: -1 }, {}, testIp);
  assert.equal(throttled.status, 429);

  // GET /api/jobs/:id remains unthrottled from the same IP
  const getJob = await invokeApp('GET', '/api/jobs/some-missing-id', undefined, {}, testIp);
  assert.equal(getJob.status, 404);
});

test('POST /api/flagsmith/projects/:id/features/:featureId/tags rejects missing tagLabel with 400', async () => {
  const res = await invokeApp(
    'POST',
    '/api/flagsmith/projects/1/features/10/tags',
    {},
    { 'x-flagsmith-admin-token': 'explicit-admin-tok' }
  );
  assert.equal(res.status, 400);
});

test('Flagsmith archive, tag, and identity evaluation routes delegate to FlagsmithClientService', async (t) => {
  t.mock.method(FlagsmithClientService.prototype, 'archiveFeature', async (projectId: string | number, featureId: string | number) => ({
    id: Number(featureId),
    project: Number(projectId),
    is_archived: true,
  }));
  t.mock.method(FlagsmithClientService.prototype, 'tagFeature', async (_p: string | number, featureId: string | number, tagLabel: string) => ({
    feature: { id: Number(featureId), tags: [77] },
    tag: { id: 77, label: tagLabel },
  }));
  t.mock.method(FlagsmithClientService.prototype, 'evaluateIdentity', async (_envKey: string, identifier: string, traits: any[]) => ({
    flags: [{ feature: { name: 'beta_ui' }, enabled: true, feature_state_value: 'on' }],
    traits: traits.map((tr) => ({ trait_key: tr.key, trait_value: tr.value, identifier })),
  }));

  const archiveRes = await invokeApp(
    'POST',
    '/api/flagsmith/projects/1/features/10/archive',
    { confirm: 'beta_ui', flagKey: 'beta_ui' },
    { 'x-flagsmith-admin-token': 'explicit-admin-tok' }
  );
  assert.equal(archiveRes.status, 200);
  assert.equal(archiveRes.json().archived, true);
  assert.equal(archiveRes.json().feature.is_archived, true);

  const tagRes = await invokeApp(
    'POST',
    '/api/flagsmith/projects/1/features/10/tags',
    { tagLabel: 'permanent' },
    { 'x-flagsmith-admin-token': 'explicit-admin-tok' }
  );
  assert.equal(tagRes.status, 200);
  assert.equal(tagRes.json().tag.label, 'permanent');

  const idRes = await invokeApp('POST', '/api/flagsmith/environments/env-1/identities', {
    identifier: 'sim-user',
    traits: [{ key: 'plan', value: 'enterprise' }],
  });
  assert.equal(idRes.status, 200);
  assert.equal(idRes.json().flags[0].feature.name, 'beta_ui');
});

test('POST /api/lens/scan forwards x-flagsmith-api-url into identitySimulation.apiUrl', async (t) => {
  let capturedInput: any = null;
  t.mock.method(VariantLensService.prototype, 'runAudit', async (input: any) => {
    capturedInput = input;
    return {
      featureKey: input.featureKey,
      targetUrl: input.targetUrl,
      timestamp: new Date().toISOString(),
      reports: [],
    };
  });
  t.mock.method(historyStore, 'recordLensScan', () => {});

  const res = await invokeApp(
    'POST',
    '/api/lens/scan',
    {
      targetUrl: 'http://localhost:3001',
      featureKey: 'checkout_theme',
      variants: ['baseline', 'simulated_traits'],
      identitySimulation: {
        environmentKey: 'env-key-1',
        identifier: 'sim-user',
        traits: [{ key: 'plan', value: 'enterprise' }],
      },
    },
    { 'x-flagsmith-api-url': 'https://custom.flagsmith.dev/api/v1' },
    '10.10.20.1'
  );

  assert.equal(res.status, 200);
  assert.equal(capturedInput?.identitySimulation?.apiUrl, 'https://custom.flagsmith.dev/api/v1');
});

test('GET /api/flagsmith/organisations returns organisations array from FlagsmithClientService', async (t) => {
  t.mock.method(FlagsmithClientService.prototype, 'getOrganisations', async () => [
    { id: 1, name: 'Org 1' },
    { id: 2, name: 'Org 2' },
  ]);

  const res = await invokeApp('GET', '/api/flagsmith/organisations');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json(), [
    { id: 1, name: 'Org 1' },
    { id: 2, name: 'Org 2' },
  ]);
});

test('CORS allowlist allows localhost origins and blocks disallowed external origins', async () => {
  const allowedRes = await invokeApp('GET', '/api/health', undefined, {
    origin: 'http://localhost:3000',
  });
  assert.equal(allowedRes.headers['access-control-allow-origin'], 'http://localhost:3000');

  const disallowedRes = await invokeApp('GET', '/api/health', undefined, {
    origin: 'http://malicious-site.example',
  });
  assert.equal(disallowedRes.headers['access-control-allow-origin'], undefined);

  const prevEnv = process.env.NODE_ENV;
  const prevOrigin = config.publicWebOrigin;
  try {
    process.env.NODE_ENV = 'production';
    config.publicWebOrigin = 'https://flagsight.example.com';

    const prodAllowed = await invokeApp('GET', '/api/health', undefined, {
      origin: 'https://flagsight.example.com',
    });
    assert.equal(prodAllowed.headers['access-control-allow-origin'], 'https://flagsight.example.com');

    const prodLocalhostBlocked = await invokeApp('GET', '/api/health', undefined, {
      origin: 'http://localhost:3000',
    });
    assert.equal(prodLocalhostBlocked.headers['access-control-allow-origin'], undefined);
  } finally {
    process.env.NODE_ENV = prevEnv;
    config.publicWebOrigin = prevOrigin;
  }
});

test('GET /api/health exposes protectedTags and defaultSimulationIdentifier', async () => {
  const res = await invokeApp('GET', '/api/health');
  assert.equal(res.status, 200);
  const body = res.json();
  assert.equal(Array.isArray(body.config?.protectedTags), true);
  assert.deepEqual(body.config.protectedTags, config.protectedTags);
  assert.equal(body.config?.defaultSimulationIdentifier, config.defaultSimulationIdentifier);
});

test('POST /api/flagsmith/environments/:key/identities uses config.defaultSimulationIdentifier when omitted', async (t) => {
  let capturedIdentifier = '';
  t.mock.method(
    FlagsmithClientService.prototype,
    'evaluateIdentity',
    async (_envKey: string, identifier: string, traits: any[]) => {
      capturedIdentifier = identifier;
      return { flags: [], traits };
    }
  );

  const res = await invokeApp('POST', '/api/flagsmith/environments/env-key/identities', {
    traits: [{ key: 'plan', value: 'pro' }],
  });
  assert.equal(res.status, 200);
  assert.equal(capturedIdentifier, config.defaultSimulationIdentifier);
});

test('requireApiKey enforces FLAGGUARD_API_KEY (401 without key, 200 with key, /api/health remains open)', async () => {
  const prevKey = process.env.FLAGGUARD_API_KEY;
  process.env.FLAGGUARD_API_KEY = 'super-secret-api-key';
  try {
    const healthRes = await invokeApp('GET', '/api/health');
    assert.equal(healthRes.status, 200);

    const unauthRes = await invokeApp('GET', '/api/history');
    assert.equal(unauthRes.status, 401);

    const wrongRes = await invokeApp('GET', '/api/history', undefined, { 'x-api-key': 'wrong-key' });
    assert.equal(wrongRes.status, 401);

    const authHeaderRes = await invokeApp('GET', '/api/history', undefined, {
      'x-api-key': 'super-secret-api-key',
    });
    assert.equal(authHeaderRes.status, 200);

    const bearerRes = await invokeApp('GET', '/api/history', undefined, {
      authorization: 'Bearer super-secret-api-key',
    });
    assert.equal(bearerRes.status, 200);
  } finally {
    if (prevKey === undefined) delete process.env.FLAGGUARD_API_KEY;
    else process.env.FLAGGUARD_API_KEY = prevKey;
  }
});

test('Write routes reject missing x-flagsmith-admin-token (401) and archive requires matching confirm (400)', async () => {
  const unauthArchive = await invokeApp('POST', '/api/flagsmith/projects/1/features/10/archive', {
    confirm: 'beta_ui',
  });
  assert.equal(unauthArchive.status, 401);

  const unauthTag = await invokeApp('POST', '/api/flagsmith/projects/1/features/10/tags', {
    tagLabel: 'permanent',
  });
  assert.equal(unauthTag.status, 401);

  const missingConfirm = await invokeApp(
    'POST',
    '/api/flagsmith/projects/1/features/10/archive',
    {},
    { 'x-flagsmith-admin-token': 'explicit-admin-tok' }
  );
  assert.equal(missingConfirm.status, 400);

  const mismatchConfirm = await invokeApp(
    'POST',
    '/api/flagsmith/projects/1/features/10/archive',
    { confirm: 'other_flag', flagKey: 'beta_ui' },
    { 'x-flagsmith-admin-token': 'explicit-admin-tok' }
  );
  assert.equal(mismatchConfirm.status, 400);
});

test('POST /api/jobs/lens includes callerOrigin in dedupeKey to prevent cross-origin job coalescing', async (t) => {
  t.mock.method(variantLensService, 'runAudit', async () => new Promise(() => {}));

  const payload = {
    targetUrl: 'http://localhost:3001',
    featureKey: 'checkout_theme',
    variants: ['default', 'dark'],
  };

  const resOriginA = await invokeApp(
    'POST',
    '/api/jobs/lens',
    payload,
    { origin: 'http://localhost:3000' },
    '10.10.99.1'
  );
  assert.equal(resOriginA.status, 202);
  assert.equal(resOriginA.json().coalesced, false);

  // Different origin should NOT coalesce
  const resOriginB = await invokeApp(
    'POST',
    '/api/jobs/lens',
    payload,
    { origin: 'https://admin.example.com' },
    '10.10.99.2'
  );
  assert.equal(resOriginB.status, 202);
  assert.equal(resOriginB.json().coalesced, false);
  assert.notEqual(resOriginB.json().jobId, resOriginA.json().jobId);

  // Same origin SHOULD coalesce
  const resOriginADup = await invokeApp(
    'POST',
    '/api/jobs/lens',
    payload,
    { origin: 'http://localhost:3000' },
    '10.10.99.3'
  );
  assert.equal(resOriginADup.status, 202);
  assert.equal(resOriginADup.json().coalesced, true);
  assert.equal(resOriginADup.json().jobId, resOriginA.json().jobId);
});




import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { config } from '../config';

/**
 * Shared API key authentication for FlagGuard Studio endpoints.
 * Skipped in local dev / tests when FLAGGUARD_API_KEY is unset; fails closed (503) in production.
 */
export function requireApiKey(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.FLAGGUARD_API_KEY || config.flagguardApiKey;
  if (!expected) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({ error: 'FLAGGUARD_API_KEY not configured' });
    }
    return next();
  }
  const provided = String(
    req.headers['x-api-key'] || req.headers.authorization?.replace(/^Bearer\s+/i, '') || ''
  );
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  if (!crypto.timingSafeEqual(h(provided), h(expected))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

/**
 * Security headers middleware (equivalent to Helmet defaults for API responses)
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  next();
}

/**
 * O(1) token-bucket per-IP rate limiter for resource-intensive scan endpoints
 */
export function createRateLimiter(options: { windowMs: number; max: number }) {
  const buckets = new Map<string, { tokens: number; lastRefill: number }>();
  const refillRate = options.max / Math.max(1, options.windowMs);

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    // Periodic sweep to prevent unbounded Map growth across distinct IPs
    if (buckets.size > 500) {
      for (const [k, b] of buckets.entries()) {
        if (now - b.lastRefill >= options.windowMs) {
          buckets.delete(k);
        }
      }
    }

    let bucket = buckets.get(ip);
    if (!bucket) {
      bucket = { tokens: options.max, lastRefill: now };
      buckets.set(ip, bucket);
    } else {
      const elapsed = Math.max(0, now - bucket.lastRefill);
      bucket.tokens = Math.min(options.max, bucket.tokens + elapsed * refillRate);
      bucket.lastRefill = now;
    }

    if (bucket.tokens < 1) {
      return res.status(429).json({
        error: 'Too many scan requests. Please wait before launching another audit.',
      });
    }

    bucket.tokens -= 1;
    next();
  };
}

export const scanRateLimiter = createRateLimiter({
  windowMs: config.scanRateLimitWindowMs,
  max: config.scanRateLimitMax,
});

export function validateDriftPayload(body: any) {
  if (!body || typeof body !== 'object') {
    const err: any = new Error('Request body must be a JSON object');
    err.status = 400;
    throw err;
  }
  const {
    projectId,
    environmentKey,
    repoPathOrUrl,
    branch,
    staleDaysThreshold,
    includeGlobs,
    excludeGlobs,
    customFlagMethods,
    customFlagReceivers,
  } = body;
  if (!projectId || (typeof projectId !== 'string' && typeof projectId !== 'number')) {
    const err: any = new Error('Missing or invalid required field: projectId');
    err.status = 400;
    throw err;
  }
  let parsedThreshold: number | undefined;
  if (staleDaysThreshold !== undefined && staleDaysThreshold !== null && staleDaysThreshold !== '') {
    parsedThreshold = Number(staleDaysThreshold);
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 0) {
      const err: any = new Error('staleDaysThreshold must be a non-negative finite number');
      err.status = 400;
      throw err;
    }
  }
  if (typeof repoPathOrUrl === 'string' && repoPathOrUrl.includes('..')) {
    const err: any = new Error('Invalid repoPathOrUrl: path traversal ("..") is not permitted');
    err.status = 400;
    throw err;
  }
  return {
    projectId,
    environmentKey: typeof environmentKey === 'string' ? environmentKey : undefined,
    repoPathOrUrl: typeof repoPathOrUrl === 'string' ? repoPathOrUrl : undefined,
    branch: typeof branch === 'string' ? branch : undefined,
    staleDaysThreshold: parsedThreshold,
    includeGlobs: Array.isArray(includeGlobs) ? includeGlobs : undefined,
    excludeGlobs: Array.isArray(excludeGlobs) ? excludeGlobs : undefined,
    customFlagMethods: Array.isArray(customFlagMethods)
      ? customFlagMethods.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : undefined,
    customFlagReceivers: Array.isArray(customFlagReceivers)
      ? customFlagReceivers.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : undefined,
  };
}

export function validateLensPayload(body: any) {
  if (!body || typeof body !== 'object') {
    const err: any = new Error('Request body must be a JSON object');
    err.status = 400;
    throw err;
  }
  const { targetUrl, featureKey, variants, viewport, viewportDimensions, wcagTags, identitySimulation } = body;
  if (!targetUrl || typeof targetUrl !== 'string') {
    const err: any = new Error('Missing or invalid required field: targetUrl');
    err.status = 400;
    throw err;
  }
  try {
    new URL(targetUrl);
  } catch {
    const err: any = new Error('Invalid targetUrl: must be a valid URL');
    err.status = 400;
    throw err;
  }
  if (!featureKey || typeof featureKey !== 'string') {
    const err: any = new Error('Missing or invalid required field: featureKey');
    err.status = 400;
    throw err;
  }
  if (!Array.isArray(variants) || variants.length === 0 || !variants.every((v) => typeof v === 'string')) {
    const err: any = new Error('variants must be a non-empty array of strings');
    err.status = 400;
    throw err;
  }
  if (variants.length > 10) {
    const err: any = new Error('Maximum 10 variants are allowed per audit');
    err.status = 400;
    throw err;
  }
  if (viewport !== undefined && viewport !== 'desktop' && viewport !== 'mobile' && viewport !== 'tablet') {
    const err: any = new Error('Invalid viewport: must be "desktop", "mobile", or "tablet"');
    err.status = 400;
    throw err;
  }
  let normalizedDimensions: { width: number; height: number } | undefined;
  if (viewportDimensions !== undefined) {
    const w = Number(viewportDimensions?.width);
    const h = Number(viewportDimensions?.height);
    if (
      !viewportDimensions ||
      typeof viewportDimensions !== 'object' ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w < 240 ||
      w > 3840 ||
      h < 240 ||
      h > 2160
    ) {
      const err: any = new Error('Invalid viewportDimensions: width must be 240..3840 and height must be 240..2160');
      err.status = 400;
      throw err;
    }
    normalizedDimensions = { width: Math.round(w), height: Math.round(h) };
  }
  let normalizedWcagTags: string[] | undefined;
  if (wcagTags !== undefined) {
    if (
      !Array.isArray(wcagTags) ||
      wcagTags.length === 0 ||
      wcagTags.length > 20 ||
      !wcagTags.every((t) => typeof t === 'string' && t.trim().length > 0)
    ) {
      const err: any = new Error('Invalid wcagTags: must be a non-empty array of up to 20 non-empty strings');
      err.status = 400;
      throw err;
    }
    normalizedWcagTags = wcagTags.map((t) => t.trim());
  }
  const normalizedSim =
    identitySimulation && typeof identitySimulation === 'object' && typeof identitySimulation.environmentKey === 'string'
      ? {
          environmentKey: identitySimulation.environmentKey,
          identifier:
            typeof identitySimulation.identifier === 'string' && identitySimulation.identifier.trim()
              ? identitySimulation.identifier
              : config.defaultSimulationIdentifier,
          traits: Array.isArray(identitySimulation.traits) ? identitySimulation.traits : [],
          segmentName: typeof identitySimulation.segmentName === 'string' ? identitySimulation.segmentName : undefined,
        }
      : undefined;

  return {
    targetUrl,
    featureKey,
    variants,
    viewport: viewport === 'mobile' ? ('mobile' as const) : viewport === 'tablet' ? ('tablet' as const) : ('desktop' as const),
    ...(normalizedDimensions ? { viewportDimensions: normalizedDimensions } : {}),
    ...(normalizedWcagTags ? { wcagTags: normalizedWcagTags } : {}),
    ...(normalizedSim ? { identitySimulation: normalizedSim } : {}),
  };
}

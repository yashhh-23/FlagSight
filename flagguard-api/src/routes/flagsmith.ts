import { Router, Request, Response, NextFunction } from 'express';
import { FlagsmithClientService } from '../services/flagsmithClient';
import { config } from '../config';

const router = Router();

function getClient(req: Request): FlagsmithClientService {
  const apiUrl = (req.headers['x-flagsmith-api-url'] as string | undefined) || undefined;
  const adminToken = (req.headers['x-flagsmith-admin-token'] as string | undefined) || undefined;
  return new FlagsmithClientService({ apiUrl, adminToken });
}

// GET /api/flagsmith/verify
router.get('/verify', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const result = await client.verifyConnection();
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/organisations
router.get('/organisations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const orgs = await client.getOrganisations();
    res.json(orgs);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/projects
router.get('/projects', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const orgId = req.query.organisationId as string | undefined;
    const projects = await client.getProjects(orgId);
    res.json(projects);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/projects/:id/environments
router.get('/projects/:id/environments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const environments = await client.getEnvironments(req.params.id);
    res.json(environments);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/projects/:id/features (Management API)
router.get('/projects/:id/features', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const features = await client.getFeatures(req.params.id);
    res.json(features);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/environments/:key/flags (Flags API Live Evaluation)
router.get('/environments/:key/flags', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const flags = await client.getLiveFlags(req.params.key);
    res.json(flags);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/projects/:id/tags
router.get('/projects/:id/tags', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const tags = await client.getProjectTags(req.params.id);
    res.json(tags);
  } catch (err) {
    next(err);
  }
});

// GET /api/flagsmith/projects/:id/segments
router.get('/projects/:id/segments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const segments = await client.getSegments(req.params.id);
    res.json(segments);
  } catch (err) {
    next(err);
  }
});

// POST /api/flagsmith/projects/:id/features/:featureId/archive
router.post('/projects/:id/features/:featureId/archive', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const explicitToken = (req.headers['x-flagsmith-admin-token'] as string | undefined)?.trim();
    if (!explicitToken && !config.allowServerTokenFallback) {
      return res.status(401).json({
        error: 'Explicit x-flagsmith-admin-token header is required for archive operations',
      });
    }

    const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm.trim() : '';
    if (!confirm) {
      return res.status(400).json({
        error: 'Confirmation flag key ("confirm") is required in request body to archive a feature',
      });
    }
    if (typeof req.body?.flagKey === 'string' && req.body.flagKey.trim() !== confirm) {
      return res.status(400).json({ error: 'Confirmation flag key does not match target feature' });
    }

    const callerIp = req.ip || req.socket.remoteAddress || 'unknown';
    console.info(
      `[Flagsmith Write Audit] ARCHIVE feature=${req.params.featureId} confirm="${confirm}" project=${req.params.id} ip=${callerIp}`
    );

    const client = getClient(req);
    const updated = await client.archiveFeature(req.params.id, req.params.featureId);
    res.json({ archived: true, feature: updated });
  } catch (err) {
    next(err);
  }
});

// POST /api/flagsmith/projects/:id/features/:featureId/tags
router.post('/projects/:id/features/:featureId/tags', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const explicitToken = (req.headers['x-flagsmith-admin-token'] as string | undefined)?.trim();
    if (!explicitToken && !config.allowServerTokenFallback) {
      return res.status(401).json({
        error: 'Explicit x-flagsmith-admin-token header is required for tag operations',
      });
    }

    const tagLabel = typeof req.body?.tagLabel === 'string' ? req.body.tagLabel.trim() : '';
    if (!tagLabel) {
      return res.status(400).json({ error: 'tagLabel is required' });
    }

    const callerIp = req.ip || req.socket.remoteAddress || 'unknown';
    console.info(
      `[Flagsmith Write Audit] TAG feature=${req.params.featureId} tag="${tagLabel}" project=${req.params.id} ip=${callerIp}`
    );

    const client = getClient(req);
    const result = await client.tagFeature(req.params.id, req.params.featureId, tagLabel);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/flagsmith/environments/:key/identities
router.post('/environments/:key/identities', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const client = getClient(req);
    const identifier =
      typeof req.body?.identifier === 'string' && req.body.identifier.trim()
        ? req.body.identifier
        : config.defaultSimulationIdentifier;
    const traits = Array.isArray(req.body?.traits) ? req.body.traits : [];
    const evaluated = await client.evaluateIdentity(req.params.key, identifier, traits);
    res.json(evaluated);
  } catch (err) {
    next(err);
  }
});

export default router;

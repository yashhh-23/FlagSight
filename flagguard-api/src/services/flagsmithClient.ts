import fs from 'fs';
import crypto from 'crypto';
import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { formatFlagsmithAuthHeader } from '@flagsight/core';
import { config } from '../config';

export { formatFlagsmithAuthHeader };

export class FlagsmithApiError extends Error {
  status: number;
  details?: any;

  constructor(message: string, status: number = 500, details?: any) {
    super(message);
    this.name = 'FlagsmithApiError';
    this.status = status;
    this.details = details;
  }
}

export function resolveFlagsmithApiUrl(requestedUrl?: string): string {
  const internalUrl = config.internalFlagsmithUrl.replace(/\/$/, '');
  const publicUrl = config.publicFlagsmithUrl.replace(/\/$/, '');
  const runningInDocker = Boolean(process.env.INTERNAL_FLAGSMITH_URL) || fs.existsSync('/.dockerenv');

  if (!requestedUrl || !requestedUrl.trim()) {
    return runningInDocker ? internalUrl : publicUrl;
  }

  const trimmed = requestedUrl.trim().replace(/\/$/, '');
  let publicPort = '8000';
  try {
    const parsedPub = new URL(publicUrl);
    publicPort = parsedPub.port || (parsedPub.protocol === 'https:' ? '443' : '80');
  } catch {
    // Fallback to default port
  }
  const localFlagsmithRegex = new RegExp(`^https?:\\/\\/(localhost|127\\.0\\.0\\.1):${publicPort}(\\/api\\/v1)?$`, 'i');

  if (runningInDocker && (trimmed === publicUrl || localFlagsmithRegex.test(trimmed))) {
    return internalUrl;
  }

  return trimmed;
}

export interface FlagsmithConfig {
  apiUrl?: string;
  adminToken?: string;
  enableCache?: boolean;
}

export interface FlagsmithFeature {
  id: number;
  name: string;
  type: string; // 'STANDARD' | 'MULTIVARIATE'
  default_enabled: boolean;
  initial_value: any;
  created_date: string;
  description?: string;
  tags?: Array<number | { id?: number; label: string }>;
  is_archived?: boolean;
  multivariate_options?: Array<{
    id: number;
    string_value?: string;
    integer_value?: number;
    boolean_value?: boolean;
    default_percentage_allocation: number;
  }>;
}

export interface FlagsmithTag {
  id: number;
  label: string;
  color?: string;
  description?: string;
}

export interface FlagsmithAuditLog {
  id: number;
  created_date: string;
  log: string;
  author?: {
    id?: number;
    email?: string;
    first_name?: string;
    last_name?: string;
  } | null;
  related_object_id?: number;
  related_object_type?: string;
}

export interface FlagsmithSegment {
  id: number;
  name: string;
  description?: string;
  rules?: any[];
}

export interface IdentityTraitInput {
  key: string;
  value: string | number | boolean;
}

export interface LiveFlagState {
  id: number;
  feature: {
    id: number;
    name: string;
    type: string;
    created_date: string;
    description?: string;
    default_enabled: boolean;
  };
  enabled: boolean;
  feature_state_value: any;
}

export class FlagsmithClientService {
  private static readonly responseCache = new Map<string, { data: any; expiresAt: number }>();
  private static readonly CACHE_TTL_MS = config.flagsmithCacheTtlMs;

  private client: AxiosInstance;
  private baseUrl: string;
  private tokenHash: string;
  private cacheEnabled: boolean;

  static clearCache() {
    FlagsmithClientService.responseCache.clear();
  }

  constructor(customConfig?: FlagsmithConfig) {
    this.baseUrl = resolveFlagsmithApiUrl(customConfig?.apiUrl);
    const token = customConfig?.adminToken || config.flagsmithAdminToken;
    this.tokenHash = token ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 16) : 'anon';
    this.cacheEnabled =
      customConfig?.enableCache !== undefined ? customConfig.enableCache : !process.env.NODE_TEST_CONTEXT;

    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: formatFlagsmithAuthHeader(token) } : {}),
      },
      timeout: config.flagsmithHttpTimeoutMs,
    });
  }

  private handleApiError(err: any, contextMessage: string): never {
    if (err.response?.status === 401) {
      throw new FlagsmithApiError(
        'Flagsmith Management API token invalid, expired, or unauthorized (HTTP 401). Please check your admin token in Settings.',
        401,
        err.response?.data
      );
    }
    if (err.response?.status === 403) {
      throw new FlagsmithApiError(
        `Token lacks required permissions in Flagsmith (HTTP 403). Ensure token has Project/Environment/Feature Read permissions. Details: ${
          err.response?.data?.detail || 'Forbidden'
        }`,
        403,
        err.response?.data
      );
    }
    if (err.response?.status === 404) {
      throw new FlagsmithApiError(
        `${contextMessage}: Resource not found in Flagsmith (HTTP 404).`,
        404,
        err.response?.data
      );
    }
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND') {
      throw new FlagsmithApiError(
        `Cannot reach Flagsmith at ${this.baseUrl}. Is the Flagsmith service running? (HTTP 502)`,
        502
      );
    }
    const status = err.response?.status || 500;
    const detail = err.response?.data?.detail || err.message;
    throw new FlagsmithApiError(`${contextMessage}: ${detail}`, status, err.response?.data);
  }

  // Generic cursor/page paginator across Flagsmith Management API resources (with short-TTL cache)
  private async fetchAllPages<T>(initialEndpoint: string, maxPages = 50): Promise<T[]> {
    const cacheKey = `${this.baseUrl}|${this.tokenHash}|${initialEndpoint}|${maxPages}`;
    if (this.cacheEnabled) {
      const cached = FlagsmithClientService.responseCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.data as T[];
      }
    }

    let results: T[] = [];
    let nextUrl: string | null = initialEndpoint;
    const visitedUrls = new Set<string>();
    let pageCount = 0;

    let basePath = '';
    try {
      basePath = new URL(this.baseUrl).pathname.replace(/\/$/, '');
    } catch {
      basePath = '';
    }

    while (nextUrl && pageCount < maxPages) {
      pageCount++;
      let fetchEndpoint: string = nextUrl;

      // Clean relative URL if full URL is returned by Django REST Framework
      if (fetchEndpoint.startsWith('http')) {
        const parsed = new URL(fetchEndpoint);
        fetchEndpoint = parsed.pathname + parsed.search;
      }

      // Strip baseUrl path prefix (e.g. /api/v1) so Axios baseURL is not doubled
      if (
        basePath &&
        (fetchEndpoint === basePath ||
          fetchEndpoint.startsWith(`${basePath}/`) ||
          fetchEndpoint.startsWith(`${basePath}?`))
      ) {
        fetchEndpoint = fetchEndpoint.slice(basePath.length) || '/';
      }

      if (visitedUrls.has(fetchEndpoint)) {
        break;
      }
      visitedUrls.add(fetchEndpoint);

      const res: AxiosResponse<any> = await this.client.get(fetchEndpoint);
      const data: any = res.data;

      if (Array.isArray(data)) {
        results = results.concat(data);
        nextUrl = null;
      } else if (data && Array.isArray(data.results)) {
        results = results.concat(data.results);
        nextUrl = typeof data.next === 'string' && data.next.length > 0 ? data.next : null;
      } else {
        nextUrl = null;
      }
    }

    if (this.cacheEnabled && FlagsmithClientService.CACHE_TTL_MS > 0) {
      if (FlagsmithClientService.responseCache.size > 200) {
        FlagsmithClientService.responseCache.clear();
      }
      FlagsmithClientService.responseCache.set(cacheKey, {
        data: results,
        expiresAt: Date.now() + FlagsmithClientService.CACHE_TTL_MS,
      });
    }

    return results;
  }

  // Verify connection & credentials with clear, actionable error reporting
  async verifyConnection(): Promise<{ valid: boolean; message: string; organisations?: any[] }> {
    try {
      const res: AxiosResponse<any> = await this.client.get('/organisations/');
      return {
        valid: true,
        message: 'Successfully connected to Flagsmith Management API.',
        organisations: res.data?.results || res.data || [],
      };
    } catch (err: any) {
      this.handleApiError(err, 'Flagsmith Connection Error');
    }
  }

  // Get all organisations available to the authenticated token
  async getOrganisations(): Promise<any[]> {
    const res = await this.verifyConnection();
    return res.organisations || [];
  }

  // Get all projects for an organisation with automatic pagination
  async getProjects(organisationId?: string | number): Promise<any[]> {
    try {
      const url = organisationId ? `/organisations/${organisationId}/projects/` : '/projects/';
      return await this.fetchAllPages<any>(url);
    } catch (err: any) {
      this.handleApiError(err, 'Failed to fetch projects');
    }
  }

  // Get environments for a project with automatic pagination
  async getEnvironments(projectId: string | number): Promise<any[]> {
    try {
      const url = `/projects/${projectId}/environments/`;
      return await this.fetchAllPages<any>(url);
    } catch (err: any) {
      this.handleApiError(err, `Failed to fetch environments for project ${projectId}`);
    }
  }

  // Get all active (non-archived) features for a project from Management API with automatic cursor pagination
  async getFeatures(projectId: string | number): Promise<FlagsmithFeature[]> {
    try {
      const url = `/projects/${projectId}/features/`;
      const features = await this.fetchAllPages<FlagsmithFeature>(url);
      return features.filter((f) => !f.is_archived);
    } catch (err: any) {
      this.handleApiError(err, `Failed to fetch features for project ${projectId}`);
    }
  }

  // Get live evaluated flags from Flags API using environment client key
  async getLiveFlags(environmentApiKey: string): Promise<LiveFlagState[]> {
    try {
      const res: AxiosResponse<any> = await axios.get(`${this.baseUrl}/flags/`, {
        headers: {
          'X-Environment-Key': environmentApiKey,
        },
        timeout: config.flagsmithHttpTimeoutMs,
      });

      const data = res.data;
      if (Array.isArray(data)) {
        return data;
      }
      return data?.results || [];
    } catch (err: any) {
      this.handleApiError(err, `Failed to evaluate flags for environment ${environmentApiKey}`);
    }
  }

  // Get project tags (gracefully falls back to [] if unsupported)
  async getProjectTags(projectId: string | number): Promise<FlagsmithTag[]> {
    try {
      return await this.fetchAllPages<FlagsmithTag>(`/projects/${projectId}/tags/`);
    } catch {
      return [];
    }
  }

  // Archive an unused/stale feature via Flagsmith Management API
  async archiveFeature(projectId: string | number, featureId: string | number): Promise<any> {
    try {
      const res: AxiosResponse<any> = await this.client.patch(
        `/projects/${projectId}/features/${featureId}/`,
        { is_archived: true }
      );
      FlagsmithClientService.clearCache();
      return res.data;
    } catch (err: any) {
      this.handleApiError(err, `Failed to archive feature ${featureId} in project ${projectId}`);
    }
  }

  // Apply or ensure a cleanup/permanent/protected tag on a Flagsmith feature
  async tagFeature(
    projectId: string | number,
    featureId: string | number,
    tagLabel: string
  ): Promise<{ feature: any; tag: FlagsmithTag }> {
    try {
      const normalizedLabel = tagLabel.trim();
      const existingTags = await this.getProjectTags(projectId);
      let targetTag = existingTags.find(
        (t) => t.label.toLowerCase() === normalizedLabel.toLowerCase()
      );

      if (!targetTag) {
        const createRes: AxiosResponse<FlagsmithTag> = await this.client.post(
          `/projects/${projectId}/tags/`,
          {
            label: normalizedLabel,
            color: config.protectedTags.includes(normalizedLabel.toLowerCase())
              ? '#10b981'
              : '#f59e0b',
            description: `Applied by FlagSight (${normalizedLabel})`,
          }
        );
        targetTag = createRes.data;
      }

      const featRes: AxiosResponse<FlagsmithFeature> = await this.client.get(
        `/projects/${projectId}/features/${featureId}/`
      );
      const currentTagIds = (featRes.data.tags || []).map((t) =>
        typeof t === 'number' ? t : (t.id as number)
      ).filter((id) => typeof id === 'number');

      const mergedTagIds = Array.from(new Set([...currentTagIds, targetTag.id]));
      const patchRes: AxiosResponse<any> = await this.client.patch(
        `/projects/${projectId}/features/${featureId}/`,
        { tags: mergedTagIds }
      );
      FlagsmithClientService.clearCache();
      return { feature: patchRes.data, tag: targetTag };
    } catch (err: any) {
      this.handleApiError(err, `Failed to tag feature ${featureId} with "${tagLabel}"`);
    }
  }

  // Get project segments from Flagsmith Management API
  async getSegments(projectId: string | number): Promise<FlagsmithSegment[]> {
    try {
      return await this.fetchAllPages<FlagsmithSegment>(`/projects/${projectId}/segments/`);
    } catch (err: any) {
      this.handleApiError(err, `Failed to fetch segments for project ${projectId}`);
    }
  }

  // Get recent Audit Logs for project across pages (gracefully returns [] if restricted or unavailable)
  async getProjectAuditLogs(
    projectId: string | number,
    maxPages = config.auditLogMaxPages
  ): Promise<FlagsmithAuditLog[]> {
    try {
      return await this.fetchAllPages<FlagsmithAuditLog>(
        `/audit/?project=${projectId}&page_size=100`,
        maxPages
      );
    } catch {
      return [];
    }
  }

  // Get Management API FeatureStates for an environment (for cross-env drift matrix)
  async getEnvironmentFeatureStates(environmentApiKey: string): Promise<any[]> {
    try {
      return await this.fetchAllPages<any>(`/environments/${environmentApiKey}/featurestates/`);
    } catch {
      return [];
    }
  }

  // Evaluate full flag bundle for an identity with mock traits via Flags API
  async evaluateIdentity(
    environmentApiKey: string,
    identifier: string,
    traits: IdentityTraitInput[]
  ): Promise<{ flags: LiveFlagState[]; traits: any[] }> {
    try {
      const res: AxiosResponse<any> = await axios.post(
        `${this.baseUrl}/identities/`,
        {
          identifier: identifier || config.defaultSimulationIdentifier,
          traits: traits.map((t) => ({
            trait_key: t.key,
            trait_value: t.value,
          })),
        },
        {
          headers: {
            'X-Environment-Key': environmentApiKey,
            'Content-Type': 'application/json',
          },
          timeout: config.flagsmithHttpTimeoutMs,
        }
      );
      return {
        flags: Array.isArray(res.data?.flags) ? res.data.flags : [],
        traits: Array.isArray(res.data?.traits) ? res.data.traits : [],
      };
    } catch (err: any) {
      this.handleApiError(err, `Failed to evaluate identity traits for environment ${environmentApiKey}`);
    }
  }
}

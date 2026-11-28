export interface FeatureLike {
  name?: string;
  type?: string;
  initial_value?: unknown;
  multivariate_options?: Array<{
    string_value?: string;
    integer_value?: number;
    boolean_value?: boolean;
  }>;
}

export function getFeatureVariants(feature?: FeatureLike): string[] {
  if (!feature) {
    return ['false', 'true'];
  }

  if (feature.type === 'MULTIVARIATE' && Array.isArray(feature.multivariate_options)) {
    const vars: string[] = [];

    const initialVal =
      feature.initial_value !== null &&
      feature.initial_value !== undefined &&
      String(feature.initial_value).trim() !== ''
        ? String(feature.initial_value)
        : 'default';
    vars.push(initialVal);

    for (const opt of feature.multivariate_options) {
      const val = opt.string_value ?? opt.integer_value ?? opt.boolean_value;
      if (val !== undefined && val !== null) {
        const strVal = String(val);
        if (!vars.includes(strVal)) {
          vars.push(strVal);
        }
      }
    }

    return vars;
  }

  return ['false', 'true'];
}

export function buildOverrideUrl(baseUrl: string, flagKey: string, val: string): string {
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('__fg_flag', flagKey);
    parsed.searchParams.set('__fg_val', val);
    return parsed.toString();
  } catch {
    const [withoutHash, hash] = baseUrl.split('#');
    const sep = withoutHash.includes('?') ? '&' : '?';
    const next = `${withoutHash}${sep}__fg_flag=${encodeURIComponent(flagKey)}&__fg_val=${encodeURIComponent(val)}`;
    return hash !== undefined ? `${next}#${hash}` : next;
  }
}

export function formatFlagsmithAuthHeader(token: string): string {
  const trimmed = token.trim();
  if (/^(Api-Key|Token|Bearer)\s+/i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-f0-9]{40}$/i.test(trimmed)) {
    return `Token ${trimmed}`;
  }
  return `Api-Key ${trimmed}`;
}

import type {
  CodeFlagReference,
  ClassifyFlagsOptions,
  ClassifyFlagsResult,
} from './types';

/**
 * Parse and validate remote Git repository URL with branch detection
 */
export function parseAndValidateRemoteRepoUrl(
  rawUrl: string,
  explicitBranch?: string
): { cloneUrl: string; branch?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const err = new Error(
      `Invalid remote repository URL: "${rawUrl}". Only HTTPS Git repository URLs are supported.`
    );
    (err as any).status = 400;
    throw err;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.hostname ||
    parsed.hostname.startsWith('-') ||
    !/^[a-zA-Z0-9.-]+$/.test(parsed.hostname)
  ) {
    const err = new Error(
      `Invalid remote repository URL: "${rawUrl}". Only clean HTTPS Git repository URLs are permitted.`
    );
    (err as any).status = 400;
    throw err;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (
    !cleanPath ||
    cleanPath.includes('..') ||
    !/^\/[a-zA-Z0-9._\-/]+$/.test(cleanPath)
  ) {
    const err = new Error(
      `Invalid remote repository path in URL: "${rawUrl}".`
    );
    (err as any).status = 400;
    throw err;
  }

  let repoPath = cleanPath;
  let detectedBranch: string | undefined;
  const gitlabTreeIdx = cleanPath.indexOf('/-/tree/');
  const githubTreeIdx = cleanPath.indexOf('/tree/');

  if (gitlabTreeIdx > 0) {
    repoPath = cleanPath.slice(0, gitlabTreeIdx);
    detectedBranch = cleanPath.slice(gitlabTreeIdx + '/-/tree/'.length);
  } else if (githubTreeIdx > 0) {
    repoPath = cleanPath.slice(0, githubTreeIdx);
    detectedBranch = cleanPath.slice(githubTreeIdx + '/tree/'.length);
  }

  const segments = repoPath.split('/').filter(Boolean);
  if (segments.length < 2) {
    const err = new Error(
      `Invalid remote repository URL: "${rawUrl}". Expected HTTPS URL with at least owner/repo.`
    );
    (err as any).status = 400;
    throw err;
  }

  const branch = (explicitBranch || '').trim() || detectedBranch;
  if (
    branch &&
    (branch.startsWith('-') || branch.includes('..') || !/^[a-zA-Z0-9._\-/]+$/.test(branch))
  ) {
    const err = new Error(`Invalid Git branch name: "${branch}".`);
    (err as any).status = 400;
    throw err;
  }

  return {
    cloneUrl: `${parsed.origin}${repoPath}`,
    branch,
  };
}

/**
 * Generate code snippet suggesting cleanup for a zombie flag
 */
export function generateCleanupSnippet(flagKey: string, occurrences: CodeFlagReference[]): string {
  const loc = occurrences[0];
  return `// [FlagGuard Cleanup] Remove obsolete/zombie flag "${flagKey}":\n// Found at: ${loc?.filePath || 'unknown'}:${loc?.lineNumber || 1}\n// Action: Delete the conditional block or promote the winning branch permanently.`;
}

export function isProtectedTagList(tags?: string[], customProtectedTags?: string[]): boolean {
  if (!Array.isArray(tags)) return false;
  const matchSet = new Set(
    (customProtectedTags && customProtectedTags.length > 0
      ? customProtectedTags
      : ['protected', 'permanent']
    ).map((t) => t.trim().toLowerCase())
  );
  return tags.some((t) => matchSet.has(t.trim().toLowerCase()));
}

/**
 * Validate a live Remote Config value against an expected code consumption type ('json' | 'number')
 */
export function validateRemoteConfigValue(
  rawValue: unknown,
  expectedType: 'json' | 'number'
): { valid: boolean; reason?: string } {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return {
      valid: false,
      reason: `Expected ${expectedType} value in Remote Config, but value is empty/null`,
    };
  }
  if (expectedType === 'json') {
    if (typeof rawValue === 'object') return { valid: true };
    if (typeof rawValue !== 'string') {
      return { valid: false, reason: `Expected JSON string, got ${typeof rawValue}` };
    }
    try {
      JSON.parse(rawValue);
      return { valid: true };
    } catch (err: any) {
      return { valid: false, reason: `Invalid JSON: ${err?.message || 'parse error'}` };
    }
  }
  if (expectedType === 'number') {
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) return { valid: true };
    const trimmed = String(rawValue).trim();
    if (!trimmed || Number.isNaN(Number(trimmed)) || !Number.isFinite(Number(trimmed))) {
      return { valid: false, reason: `Expected numeric value, got "${String(rawValue)}"` };
    }
    return { valid: true };
  }
  return { valid: true };
}

/**
 * Classify code flags vs Flagsmith definitions (Zombies, Stales, Unused, Healthy)
 */
export function classifyFlags(options: ClassifyFlagsOptions): ClassifyFlagsResult {
  const {
    codeFlags,
    featureMap,
    liveStateMap,
    staleDaysThreshold = 30,
    publicBaseUrl = '',
    projectId,
    environmentKey = '',
  } = options;

  const now = new Date();
  const zombies: ClassifyFlagsResult['zombies'] = [];
  const stales: ClassifyFlagsResult['stales'] = [];
  const unused: ClassifyFlagsResult['unused'] = [];
  const healthy: ClassifyFlagsResult['healthy'] = [];

  // 1. Detect Zombies: In code, missing in Flagsmith
  for (const [flagKey, occurrences] of codeFlags.entries()) {
    if (!featureMap.has(flagKey)) {
      zombies.push({
        flagKey,
        occurrences,
        cleanupSnippet: generateCleanupSnippet(flagKey, occurrences),
        status: 'zombie',
      });
    }
  }

  // 2. Detect Stale, Unused, and Healthy flags from Flagsmith features
  for (const [featureName, feature] of featureMap.entries()) {
    const occurrences = codeFlags.get(featureName) || [];
    const deepLinkUrl =
      publicBaseUrl && projectId !== undefined && projectId !== null && String(projectId).trim() !== ''
        ? `${publicBaseUrl}/project/${projectId}/environment/${environmentKey || 'default'}/features?feature=${feature.id}`
        : '';
    const tags = feature.resolvedTagLabels || [];
    const isProtected = isProtectedTagList(tags, options.protectedTags);

    // Unused: in Flagsmith, 0 occurrences in code
    if (occurrences.length === 0) {
      unused.push({
        flagKey: featureName,
        featureId: feature.id,
        type: feature.type,
        createdDate: feature.created_date,
        lastModifiedDate: feature.lastModifiedDate,
        lastModifiedBy: feature.lastModifiedBy,
        tags,
        isProtected,
        deepLinkUrl,
        status: 'unused',
      });
      continue;
    }

    // Stale: active/enabled without modification for >= staleDaysThreshold (uses audit lastModifiedDate when available)
    const stalenessAnchor = new Date(feature.lastModifiedDate || feature.created_date);
    const diffMs = now.getTime() - stalenessAnchor.getTime();
    const daysActive = Number.isFinite(diffMs) ? Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24))) : 0;

    const liveState = liveStateMap?.get(featureName);
    const isEnabled = liveState ? liveState.enabled : Boolean(feature.default_enabled);

    // Exclude flags tagged protected or permanent from Stale classification
    const isStale = !isProtected && isEnabled && daysActive >= staleDaysThreshold;

    if (isStale) {
      stales.push({
        flagKey: featureName,
        featureId: feature.id,
        createdDate: feature.created_date,
        lastModifiedDate: feature.lastModifiedDate,
        lastModifiedBy: feature.lastModifiedBy,
        daysActive,
        enabled: isEnabled,
        tags,
        occurrences,
        deepLinkUrl,
        status: 'stale',
      });
    } else {
      healthy.push({
        flagKey: featureName,
        featureId: feature.id,
        type: feature.type,
        tags,
        isProtected,
        lastModifiedDate: feature.lastModifiedDate,
        lastModifiedBy: feature.lastModifiedBy,
        occurrences,
        status: 'healthy',
      });
    }
  }

  return { zombies, stales, unused, healthy };
}

/**
 * Calculate Flag Health Score (0-100)
 */
export function calculateHealthScore(
  zombies: unknown[] | number,
  stales: unknown[] | number,
  unused: unknown[] | number,
  healthy: unknown[] | number
): number {
  const zCount = typeof zombies === 'number' ? zombies : zombies.length;
  const sCount = typeof stales === 'number' ? stales : stales.length;
  const uCount = typeof unused === 'number' ? unused : unused.length;
  const hCount = typeof healthy === 'number' ? healthy : healthy.length;

  const total = zCount + sCount + uCount + hCount;
  if (total === 0) return 100;
  const penalty = (zCount * 25) + (sCount * 15) + (uCount * 10);
  return Math.max(0, Math.min(100, 100 - penalty));
}

interface CompiledGitignoreRule {
  isNegation: boolean;
  isDirOnly: boolean;
  regexAll: RegExp;
  regexFilesOnly: RegExp;
}

/**
 * Compile gitignore patterns into reusable RegExp rules once before walking a directory.
 */
export function createGitignoreMatcher(
  patterns: string[]
): (relPath: string, isDirectory?: boolean) => boolean {
  const compiled: CompiledGitignoreRule[] = [];

  for (const rawPattern of patterns) {
    let pattern = rawPattern.trim();
    if (!pattern || pattern.startsWith('#')) continue;

    const isNegation = pattern.startsWith('!');
    if (isNegation) {
      pattern = pattern.slice(1).trim();
    }

    const isDirOnly = pattern.endsWith('/');
    if (isDirOnly) {
      pattern = pattern.slice(0, -1);
    }

    const rooted = pattern.startsWith('/');
    if (rooted) {
      pattern = pattern.slice(1);
    }

    const reStr = pattern
      .replace(/\\ $/g, ' ')
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '\0GLOBSTAR_SLASH\0')
      .replace(/\/\*\*/g, '\0SLASH_GLOBSTAR\0')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]')
      .replace(/\0GLOBSTAR_SLASH\0/g, '(?:.*/)?')
      .replace(/\0SLASH_GLOBSTAR\0/g, '(?:/.*)?');

    try {
      const hasSlash = rooted || pattern.includes('/');
      const regexAll = hasSlash
        ? new RegExp(`^${reStr}(?:/.*)?$`)
        : new RegExp(`(?:^|/)${reStr}(?:/.*)?$`);
      const regexFilesOnly = isDirOnly
        ? hasSlash
          ? new RegExp(`^${reStr}/.+`)
          : new RegExp(`(?:^|/)${reStr}/.+`)
        : regexAll;

      compiled.push({ isNegation, isDirOnly, regexAll, regexFilesOnly });
    } catch {
      // Ignore pattern syntax errors safely
    }
  }

  return (relPath: string, isDirectory?: boolean): boolean => {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\//, '');
    if (!normalized) return false;

    let isIgnored = false;
    for (const rule of compiled) {
      if (rule.isDirOnly && isDirectory === false && !normalized.includes('/')) {
        continue;
      }
      const regex = rule.isDirOnly && isDirectory === false ? rule.regexFilesOnly : rule.regexAll;
      if (regex.test(normalized)) {
        isIgnored = !rule.isNegation;
      }
    }
    return isIgnored;
  };
}

/**
 * Check if a relative path matches gitignore patterns
 */
export function matchesGitignore(relPath: string, patterns: string[], isDirectory?: boolean): boolean {
  return createGitignoreMatcher(patterns)(relPath, isDirectory);
}

/**
 * Load .gitignore patterns from root directory
 */
export function loadGitignorePatterns(
  rootDir: string,
  fsImpl: { existsSync(p: string): boolean; readFileSync(p: string, enc: string): string }
): string[] {
  if (!fsImpl) return [];
  const gitignorePath = `${rootDir.replace(/[\\/]$/, '')}/.gitignore`;
  if (!fsImpl.existsSync(gitignorePath)) return [];
  try {
    const content = fsImpl.readFileSync(gitignorePath, 'utf-8');
    return content
      .split(/\r?\n/)
      .map((line: string) => line.trim())
      .filter((line: string) => line && !line.startsWith('#'));
  } catch {
    return [];
  }
}

/**
 * Split comma-, semicolon-, or newline-delimited glob patterns without splitting inside `{...}` braces.
 */
export function splitGlobsOutsideBraces(raw: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const results: string[] = [];
  let current = '';
  let braceDepth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') {
      braceDepth++;
      current += ch;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      current += ch;
    } else if ((ch === ',' || ch === ';' || ch === '\n' || ch === '\r') && braceDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) results.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) results.push(tail);
  return results;
}

function expandGlobBraces(pattern: string, depth = 0): string[] {
  if (depth > 5) return [pattern];
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];

  let braceCount = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    if (pattern[i] === '{') braceCount++;
    else if (pattern[i] === '}') {
      braceCount--;
      if (braceCount === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return [pattern];

  const prefix = pattern.slice(0, open);
  const body = pattern.slice(open + 1, close);
  const suffix = pattern.slice(close + 1);

  const alternatives: string[] = [];
  let cur = '';
  let nested = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{') nested++;
    else if (c === '}') nested = Math.max(0, nested - 1);
    if (c === ',' && nested === 0) {
      alternatives.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  alternatives.push(cur);

  const out: string[] = [];
  for (const alt of alternatives) {
    for (const expandedSuffix of expandGlobBraces(suffix, depth + 1)) {
      out.push(`${prefix}${alt}${expandedSuffix}`);
      if (out.length >= 128) return out;
    }
  }
  return out;
}

/**
 * Compile one or more glob patterns (supports `**`, `*`, `?`, and `{a,b}` braces) into a reusable matcher.
 */
export function createGlobMatcher(patterns: string | string[]): (relPath: string) => boolean {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const regexes: RegExp[] = [];

  for (const pattern of list) {
    const trimmedPattern = pattern.trim();
    if (!trimmedPattern) continue;

    const expanded = expandGlobBraces(trimmedPattern);
    for (const rawBranch of expanded) {
      let p = rawBranch.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
      if (!p) continue;
      if (p.endsWith('/')) {
        p = `${p}**`;
      }

      const reBody = p
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\//g, '\0GLOBSTAR_SLASH\0')
        .replace(/\/\*\*/g, '\0SLASH_GLOBSTAR\0')
        .replace(/\*\*/g, '\0GLOBSTAR\0')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/\0GLOBSTAR_SLASH\0/g, '(?:.*/)?')
        .replace(/\0SLASH_GLOBSTAR\0/g, '(?:/.*)?')
        .replace(/\0GLOBSTAR\0/g, '.*');

      try {
        regexes.push(p.includes('/') ? new RegExp(`^${reBody}$`) : new RegExp(`(?:^|/)${reBody}$`));
      } catch {
        // Ignore malformed pattern safely
      }
    }
  }

  return (relPath: string): boolean => {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) return false;
    return regexes.some((re) => re.test(normalized));
  };
}

/**
 * Match a normalized relative file path against a glob pattern (supports `**`, `*`, `?`, and `{a,b}` braces).
 */
export function matchesGlob(relPath: string, pattern: string): boolean {
  return createGlobMatcher(pattern)(relPath);
}



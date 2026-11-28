import fs from 'fs';
import path from 'path';
import {
  formatFlagsmithAuthHeader,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  matchesGitignore,
  matchesGlob,
  createGitignoreMatcher,
  createGlobMatcher,
  splitGlobsOutsideBraces,
  loadGitignorePatterns,
  generateCleanupSnippet,
  scanContentWithRegex,
} from '../../packages/core/dist/index.js';

// Re-export shared core logic to maintain full backward compatibility and zero duplication
export {
  formatFlagsmithAuthHeader,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  matchesGitignore,
  matchesGlob,
  createGitignoreMatcher,
  createGlobMatcher,
  splitGlobsOutsideBraces,
  loadGitignorePatterns,
  generateCleanupSnippet,
  scanContentWithRegex,
};

/**
 * Preserve configured Flagsmith API origin across DRF pagination links
 */
function resolveNextPageUrl(nextLink, apiUrl) {
  if (!nextLink) return null;
  const baseParsed = new URL(apiUrl);
  const parsedNext = new URL(nextLink, apiUrl);
  return `${baseParsed.origin}${parsedNext.pathname}${parsedNext.search}`;
}

/**
 * Resolve a Flagsmith project identifier (numeric ID or project name) to a numeric project ID
 */
export async function resolveProjectId({ apiUrl, adminToken, projectId }) {
  const raw = String(projectId ?? '').trim();
  if (/^\d+$/.test(raw)) return raw;

  let nextUrl = `${apiUrl}/projects/`;
  try {
    while (nextUrl) {
      const res = await fetch(nextUrl, {
        headers: {
          'Authorization': formatFlagsmithAuthHeader(adminToken),
          'Content-Type': 'application/json',
        },
      });
      if (!res.ok) {
        // Try fallback to /organisations/ projects if /projects/ is not found or unsupported
        if (res.status === 404) {
          const orgRes = await fetch(`${apiUrl}/organisations/`, {
            headers: {
              'Authorization': formatFlagsmithAuthHeader(adminToken),
              'Content-Type': 'application/json',
            },
          });
          if (orgRes.ok) {
            const orgData = await orgRes.json();
            const orgList = Array.isArray(orgData) ? orgData : (orgData?.results || []);
            for (const org of orgList) {
              const projRes = await fetch(`${apiUrl}/organisations/${org.id}/projects/`, {
                headers: {
                  'Authorization': formatFlagsmithAuthHeader(adminToken),
                  'Content-Type': 'application/json',
                },
              });
              if (projRes.ok) {
                const projData = await projRes.json();
                const projList = Array.isArray(projData) ? projData : (projData?.results || []);
                const match = projList.find(
                  (p) => String(p.id) === raw || (typeof p.name === 'string' && p.name.toLowerCase() === raw.toLowerCase())
                );
                if (match) return String(match.id);
                if (projList.length > 0) return String(projList[0].id);
              }
            }
          }
        }
        const errText = await res.text();
        console.warn(`[DriftEngine] Flagsmith API error (${res.status}) resolving projects: ${errText}`);
        break;
      }
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data?.results || []);
      if (!raw && list.length > 0) {
        return String(list[0].id);
      }
      const match = list.find(
        (p) => String(p.id) === raw || (typeof p.name === 'string' && p.name.toLowerCase() === raw.toLowerCase())
      );
      if (match) return String(match.id);
      if (list.length > 0) {
        console.warn(`[DriftEngine] Target project "${raw}" not found; falling back to accessible project "${list[0].name}" (ID: ${list[0].id}).`);
        return String(list[0].id);
      }
      nextUrl = !Array.isArray(data) && data?.next ? resolveNextPageUrl(data.next, apiUrl) : null;
    }
  } catch (err) {
    console.warn(`[DriftEngine] Could not auto-resolve project via API: ${err.message}`);
  }

  return raw || '1';
}

/**
 * Fetch feature definitions from Flagsmith Management API with DRF pagination
 */
export async function fetchFlagsmithFeatures({ apiUrl, adminToken, projectId }) {
  const resolvedProjectId = await resolveProjectId({ apiUrl, adminToken, projectId });
  let features = [];
  let nextUrl = `${apiUrl}/projects/${resolvedProjectId}/features/`;

  while (nextUrl) {
    console.log(`Fetching Flagsmith features from: ${nextUrl}`);
    const res = await fetch(nextUrl, {
      headers: {
        'Authorization': formatFlagsmithAuthHeader(adminToken),
        'Content-Type': 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text();
      if (res.status === 404) {
        console.warn(`[DriftEngine] Flagsmith features endpoint 404 for project ${resolvedProjectId}: ${errText}`);
        return [];
      }
      throw new Error(`Flagsmith API error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    if (Array.isArray(data)) {
      features = features.concat(data);
      nextUrl = null;
    } else if (data && Array.isArray(data.results)) {
      features = features.concat(data.results);
      nextUrl = data.next ? resolveNextPageUrl(data.next, apiUrl) : null;
    } else {
      nextUrl = null;
    }
  }
  return features;
}

/**
 * Fetch project tags from Flagsmith Management API to map numeric tag IDs to labels
 */
export async function fetchFlagsmithTags({ apiUrl, adminToken, projectId }) {
  try {
    const resolvedProjectId = await resolveProjectId({ apiUrl, adminToken, projectId });
    let tags = [];
    let nextUrl = `${apiUrl}/projects/${resolvedProjectId}/tags/`;

    while (nextUrl) {
      const res = await fetch(nextUrl, {
        headers: {
          'Authorization': formatFlagsmithAuthHeader(adminToken),
          'Content-Type': 'application/json',
        },
      });
      if (!res.ok) {
        return tags;
      }
      const data = await res.json();
      if (Array.isArray(data)) {
        tags = tags.concat(data);
        nextUrl = null;
      } else if (data && Array.isArray(data.results)) {
        tags = tags.concat(data.results);
        nextUrl = data.next ? resolveNextPageUrl(data.next, apiUrl) : null;
      } else {
        nextUrl = null;
      }
    }
    return tags;
  } catch {
    return [];
  }
}

/**
 * Fetch evaluated flags from Flags API using Environment Key
 */
export async function fetchLiveFlags({ apiUrl, environmentKey }) {
  if (!environmentKey) return [];
  try {
    console.log(`Evaluating live flags from Flags API using environment key...`);
    const res = await fetch(`${apiUrl}/flags/`, {
      headers: {
        'X-Environment-Key': environmentKey,
      },
    });

    if (!res.ok) {
      console.warn(`⚠️ Flags API returned ${res.status}. Falling back to Management API default_enabled.`);
      return [];
    }

    const data = await res.json();
    return Array.isArray(data) ? data : (data.results || []);
  } catch (err) {
    console.warn(`⚠️ Could not fetch live flags for environment key: ${err.message}`);
    return [];
  }
}

/**
 * Recursively scan directory for code files while respecting .gitignore and ignored dirs
 */
export function scanDirectory(
  dir,
  fileList = [],
  rootDir = dir,
  gitignorePatterns = null,
  ignoredDirs = null,
  scanOptions = {}
) {
  if (gitignorePatterns === null) {
    gitignorePatterns = loadGitignorePatterns(rootDir, fs);
  }
  if (ignoredDirs === null) {
    const baseIgnored = ['node_modules', '.next', 'dist', 'build', '.git'];
    const customIgnored = (process.env.DRIFT_EXCLUDE_DIRS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const isFlagSightRepo =
      fs.existsSync(path.join(rootDir, 'flagguard-api')) &&
      fs.existsSync(path.join(rootDir, 'flagguard-web'));
    if (isFlagSightRepo) {
      baseIgnored.push('flagguard-api', 'flagguard-web', 'scripts');
    }
    ignoredDirs = new Set([...baseIgnored, ...customIgnored]);
  }
  const validExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.py', '.vue', '.svelte']);
  const bypassExtFilter = Boolean(
    scanOptions?.bypassExtFilter ||
      (Array.isArray(scanOptions?.includeGlobs) && scanOptions.includeGlobs.length > 0)
  );
  const binaryExts = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
    '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.mp3', '.exe', '.dll', '.so', '.bin', '.lock',
  ]);

  const gitignoreMatcher = scanOptions?._compiledGitignore || createGitignoreMatcher(gitignorePatterns);
  const effectiveScanOptions = scanOptions?._compiledGitignore
    ? scanOptions
    : { ...scanOptions, _compiledGitignore: gitignoreMatcher };

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return fileList;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.env') continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath);

    if (gitignoreMatcher(relPath, entry.isDirectory())) {
      continue;
    }

    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) {
        scanDirectory(fullPath, fileList, rootDir, gitignorePatterns, ignoredDirs, effectiveScanOptions);
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (bypassExtFilter ? !binaryExts.has(ext) : validExts.has(ext)) {
        fileList.push(fullPath);
      }
    }
  }
  return fileList;
}

/**
 * Extract feature flag references from codebase files
 * Supports string literals, array useFlags, const string resolution, and const object property resolution
 * for full parity between GitHub Actions CI and dashboard AST scanner.
 */
export function extractFlagsFromFiles(files, rootDir, customConfig = {}) {
  const codeFlags = new Map();
  const dynamicRefs = [];

  for (const filePath of files) {
    const relPath = path.relative(rootDir, filePath).replace(/\\/g, '/');
    let rawContent = '';
    try {
      rawContent = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    const { references, dynamicReferences } = scanContentWithRegex(filePath, relPath, rawContent, {
      resolveConstants: true,
      customFlagMethods: customConfig?.customFlagMethods,
      customFlagReceivers: customConfig?.customFlagReceivers,
    });

    for (const ref of references) {
      const existing = codeFlags.get(ref.flagKey) || [];
      existing.push(ref);
      codeFlags.set(ref.flagKey, existing);
    }
    dynamicRefs.push(...dynamicReferences);
  }

  return { codeFlags, dynamicRefs };
}

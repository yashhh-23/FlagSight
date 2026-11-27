import fs from 'fs';
import path from 'path';
import {
  formatFlagsmithAuthHeader,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  matchesGitignore,
  matchesGlob,
  splitGlobsOutsideBraces,
  loadGitignorePatterns,
  generateCleanupSnippet,
} from '../../packages/core/dist/index.js';

// Re-export shared core logic to maintain full backward compatibility and zero duplication
export {
  formatFlagsmithAuthHeader,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  matchesGitignore,
  matchesGlob,
  splitGlobsOutsideBraces,
  loadGitignorePatterns,
  generateCleanupSnippet,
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
  while (nextUrl) {
    const res = await fetch(nextUrl, {
      headers: {
        'Authorization': formatFlagsmithAuthHeader(adminToken),
        'Content-Type': 'application/json',
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Flagsmith API error (${res.status}) resolving project "${raw || 'default'}": ${errText}`);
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
    nextUrl = !Array.isArray(data) && data?.next ? resolveNextPageUrl(data.next, apiUrl) : null;
  }

  throw new Error(raw ? `Flagsmith project "${raw}" not found.` : 'No accessible Flagsmith projects found.');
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

    if (matchesGitignore(relPath, gitignorePatterns, entry.isDirectory())) {
      continue;
    }

    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) {
        scanDirectory(fullPath, fileList, rootDir, gitignorePatterns, ignoredDirs, scanOptions);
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
export function extractFlagsFromFiles(files, rootDir) {
  const isAllowedGetValueReceiver = (receiver) => {
    if (!receiver) return true;
    const r = receiver.toLowerCase();
    return r === 'flagsmith' || r === 'flagsmithclient' || r === 'flags' || r === 'fg' || r.includes('flagsmith');
  };

  const literalPatterns = [
    { regex: /(?:flagsmith\.)?hasFeature\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'hasFeature' },
    { regex: /(?<!\.)(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\(\))?)\.)?getValue\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'getValue', checkReceiver: true },
    { regex: /(?:flagsmith\.)?getFeatureState\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'getFeatureState' },
    { regex: /(?:flagsmith\.)?isFeatureEnabled\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'isFeatureEnabled' },
    { regex: /(?:flagsmith\.)?is_feature_enabled\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'is_feature_enabled' },
    { regex: /(?:flagsmith\.)?get_feature_value\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'get_feature_value' },
    { regex: /useFlagsmithOverride\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, patternType: 'useFlagsmithOverride' },
  ];

  const arrayPattern = /useFlags\(\s*\[([^\]]+)\]\s*\)/g;
  const dynamicPattern = /(?<!(?:function\s+|def\s+|class\s+|\.))(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\(\))?)\.)?(hasFeature|getValue|getFeatureState|isFeatureEnabled|is_feature_enabled|get_feature_value|useFlagsmithOverride)\(\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\s*[,)]/g;
  const templateInterpolatedPattern = /(?<!\.)(?:([a-zA-Z_$][a-zA-Z0-9_$]*)\.)?(hasFeature|getValue|getFeatureState|isFeatureEnabled|is_feature_enabled|get_feature_value|useFlagsmithOverride)\(\s*(`[^`]*\$\{[^}]+\}[^`]*`)/g;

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

    const lineOffsets = [0];
    for (let i = 0; i < rawContent.length; i++) {
      if (rawContent[i] === '\n') {
        lineOffsets.push(i + 1);
      }
    }

    const getLineInfo = (index) => {
      let low = 0;
      let high = lineOffsets.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (lineOffsets[mid] <= index) {
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      const lineNumber = high + 1;
      const lineStart = lineOffsets[high];
      const nextStart = high + 1 < lineOffsets.length ? lineOffsets[high + 1] : rawContent.length;
      const lineContent = rawContent.slice(lineStart, nextStart).replace(/\r?\n$/, '').trim();
      return { lineNumber, lineContent };
    };

    const isPython = filePath.endsWith('.py');
    let cleanedContent = rawContent;
    if (isPython) {
      const pyTokenRegex = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|(#[^\r\n]*)/g;
      cleanedContent = rawContent.replace(pyTokenRegex, (match, strLiteral, lineComment) => {
        if (strLiteral) return strLiteral;
        if (lineComment) return ' '.repeat(lineComment.length);
        return match;
      });
    } else {
      const jsTokenRegex = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(?<=[=(,:!&|?{}\[;\n\s])\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^\/\\\r\n])+\/[gimsuy]*)|(\/\*[\s\S]*?\*\/)|(\/\/[^\r\n]*)/g;
      cleanedContent = rawContent.replace(jsTokenRegex, (match, strLiteral, blockComment, lineComment) => {
        if (strLiteral) return strLiteral;
        if (blockComment) return blockComment.replace(/[^\r\n]/g, ' ');
        if (lineComment) return ' '.repeat(lineComment.length);
        return match;
      });
    }

    // Static constant resolution for JS/TS: resolve const FLAG = '...' and const FLAGS = { CHECKOUT: '...' }
    // Provides full parity with TsAstScanner for constants without requiring external dependencies
    const constStrings = new Map();
    const constObjects = new Map();
    if (!isPython) {
      const constStrRegex = /(?:export\s+)?const\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
      let csMatch;
      while ((csMatch = constStrRegex.exec(cleanedContent)) !== null) {
        constStrings.set(csMatch[1], csMatch[2]);
      }

      const constObjRegex = /(?:export\s+)?const\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:Object\.freeze\()?\s*\{([^}]+)\}/g;
      let coMatch;
      while ((coMatch = constObjRegex.exec(cleanedContent)) !== null) {
        const objName = coMatch[1];
        const body = coMatch[2];
        const propRegex = /([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:\s*['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
        let propMatch;
        const props = new Map();
        while ((propMatch = propRegex.exec(body)) !== null) {
          props.set(propMatch[1], propMatch[2]);
        }
        if (props.size > 0) {
          constObjects.set(objName, props);
        }
      }
    }

    // Check literal patterns
    for (const { regex, patternType, checkReceiver } of literalPatterns) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(cleanedContent)) !== null) {
        if (checkReceiver && !isAllowedGetValueReceiver(match[1])) {
          continue;
        }
        const key = checkReceiver ? match[2] : match[1];
        const { lineNumber, lineContent } = getLineInfo(match.index);
        const existing = codeFlags.get(key) || [];
        existing.push({ filePath: relPath, lineNumber, lineContent, patternType });
        codeFlags.set(key, existing);
      }
    }

    // Check array pattern: useFlags(['flagA', 'flagB']) with per-item line tracking
    arrayPattern.lastIndex = 0;
    let arrayMatch;
    while ((arrayMatch = arrayPattern.exec(cleanedContent)) !== null) {
      const itemsRaw = arrayMatch[1];
      const itemsStartOffset = arrayMatch.index + arrayMatch[0].indexOf(itemsRaw);
      const itemRegex = /['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
      let itemMatch;
      while ((itemMatch = itemRegex.exec(itemsRaw)) !== null) {
        const key = itemMatch[1];
        const { lineNumber, lineContent } = getLineInfo(itemsStartOffset + itemMatch.index);
        const existing = codeFlags.get(key) || [];
        existing.push({ filePath: relPath, lineNumber, lineContent, patternType: 'useFlags' });
        codeFlags.set(key, existing);
      }
    }

    // Check dynamic & const-resolved patterns
    dynamicPattern.lastIndex = 0;
    let dynMatch;
    while ((dynMatch = dynamicPattern.exec(cleanedContent)) !== null) {
      const receiver = dynMatch[1];
      const patternType = dynMatch[2];
      const expr = dynMatch[3];
      if (patternType === 'getValue' && !isAllowedGetValueReceiver(receiver)) {
        continue;
      }
      if (!expr.startsWith("'") && !expr.startsWith('"') && !expr.startsWith('`')) {
        if (!['true', 'false', 'null', 'undefined'].includes(expr)) {
          let resolvedKey = null;
          if (constStrings.has(expr)) {
            resolvedKey = constStrings.get(expr);
          } else if (expr.includes('.')) {
            const [obj, prop] = expr.split('.');
            if (constObjects.has(obj) && constObjects.get(obj).has(prop)) {
              resolvedKey = constObjects.get(obj).get(prop);
            }
          }

          const { lineNumber, lineContent } = getLineInfo(dynMatch.index);
          if (resolvedKey) {
            const existing = codeFlags.get(resolvedKey) || [];
            existing.push({ filePath: relPath, lineNumber, lineContent, patternType });
            codeFlags.set(resolvedKey, existing);
          } else {
            dynamicRefs.push({ expression: expr, filePath: relPath, lineNumber, lineContent, patternType: 'dynamic_variable' });
          }
        }
      }
    }

    // Check template literal expressions
    templateInterpolatedPattern.lastIndex = 0;
    let tplMatch;
    while ((tplMatch = templateInterpolatedPattern.exec(cleanedContent)) !== null) {
      const receiver = tplMatch[1];
      const patternType = tplMatch[2];
      const expr = tplMatch[3];
      if (patternType === 'getValue' && !isAllowedGetValueReceiver(receiver)) {
        continue;
      }
      const { lineNumber, lineContent } = getLineInfo(tplMatch.index);
      dynamicRefs.push({ expression: expr, filePath: relPath, lineNumber, lineContent, patternType: 'dynamic_template_literal' });
    }
  }

  return { codeFlags, dynamicRefs };
}

import { CodeFlagReference, DynamicReference } from './types';

export const DEFAULT_REGEX_METHODS = [
  'hasFeature',
  'getValue',
  'getFeatureState',
  'isFeatureEnabled',
  'is_feature_enabled',
  'get_feature_value',
  'useFlagsmithOverride',
];

export const DEFAULT_REGEX_RECEIVERS = ['flagsmith', 'flagsmithclient', 'flags', 'fg'];

export const escapeRegexLiteral = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface RegexScannerOptions {
  customFlagMethods?: string[];
  customFlagReceivers?: string[];
  resolveConstants?: boolean;
}

export interface RegexScanOutput {
  references: CodeFlagReference[];
  dynamicReferences: DynamicReference[];
}

export const MAX_REGEX_SCAN_BYTES = 1024 * 1024; // 1 MB cap to avoid heavy regex backtracking on minified bundles

interface CompiledRegexPatterns {
  needles: string[];
  allowedReceivers: Set<string>;
  literalPatterns: Array<{ regex: RegExp; type: string; checkReceiver?: boolean }>;
  dynamicPattern: RegExp;
  templateInterpolatedPattern: RegExp;
}

const REGEX_CONFIG_CACHE = new Map<string, CompiledRegexPatterns>();
const ARRAY_PATTERN = /useFlags\(\s*\[([^\]]+)\]\s*\)/g;
const PY_TOKEN_REGEX = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|(#[^\r\n]*)/g;
const JS_TOKEN_REGEX = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(?<=[=(,:!&|?{}\[;\n\s])\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^\/\\\r\n])+\/[gimsuy]*)|(\/\*[\s\S]*?\*\/)|(\/\/[^\r\n]*)/g;

function getCompiledRegexPatterns(options: RegexScannerOptions): CompiledRegexPatterns {
  const methodsKey = (options.customFlagMethods || []).join(',');
  const receiversKey = (options.customFlagReceivers || []).join(',');
  const cacheKey = `${methodsKey}|${receiversKey}`;
  const existing = REGEX_CONFIG_CACHE.get(cacheKey);
  if (existing) return existing;

  const allowedReceivers = new Set([
    ...DEFAULT_REGEX_RECEIVERS,
    ...(options.customFlagReceivers || []).map((r) => r.trim().toLowerCase()).filter(Boolean),
  ]);

  const customMethods = Array.from(
    new Set(
      (options.customFlagMethods || [])
        .map((m) => m.trim())
        .filter((m) => m && !DEFAULT_REGEX_METHODS.includes(m))
    )
  );

  const literalPatterns: Array<{ regex: RegExp; type: string; checkReceiver?: boolean }> = [
    { regex: /(?:flagsmith\.)?hasFeature\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'hasFeature' },
    { regex: /(?<!\.)(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\(\))?)\.)?getValue\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'getValue', checkReceiver: true },
    { regex: /(?:flagsmith\.)?getFeatureState\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'getFeatureState' },
    { regex: /(?:flagsmith\.)?isFeatureEnabled\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'isFeatureEnabled' },
    { regex: /(?:flagsmith\.)?is_feature_enabled\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'is_feature_enabled' },
    { regex: /(?:flagsmith\.)?get_feature_value\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'get_feature_value' },
    { regex: /useFlagsmithOverride\(\s*['"`]([a-zA-Z0-9_\-:]+)['"`]\s*[,)]/g, type: 'useFlagsmithOverride' },
    ...customMethods.map((method) => ({
      regex: new RegExp(`(?:[a-zA-Z_$][a-zA-Z0-9_$]*(?:\\(\\))?\\.)?${escapeRegexLiteral(method)}\\(\\s*['"\`]([a-zA-Z0-9_\\-:]+)['"\`]\\s*[,)]`, 'g'),
      type: method,
    })),
  ];

  const allMethodsAlt = [...DEFAULT_REGEX_METHODS, ...customMethods].map(escapeRegexLiteral).join('|');
  const dynamicPattern = new RegExp(
    `(?<!(?:function\\s+|def\\s+|class\\s+|\\.))(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\\(\\))?)\\.)?(${allMethodsAlt})\\(\\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\\s*[,)]`,
    'g'
  );
  const templateInterpolatedPattern = new RegExp(
    `(?<!\\.)(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\\(\\))?)\\.)?(${allMethodsAlt})\\(\\s*(\`[^\`]*\\$\\{[^}]+\\}[^\`]*\`)`,
    'g'
  );

  const needles = Array.from(new Set([...DEFAULT_REGEX_METHODS, ...customMethods, 'useFlags']));
  const compiled: CompiledRegexPatterns = {
    needles,
    allowedReceivers,
    literalPatterns,
    dynamicPattern,
    templateInterpolatedPattern,
  };
  if (REGEX_CONFIG_CACHE.size > 32) REGEX_CONFIG_CACHE.clear();
  REGEX_CONFIG_CACHE.set(cacheKey, compiled);
  return compiled;
}

export function scanContentWithRegex(
  filePath: string,
  relativePath: string,
  rawContent: string,
  options: RegexScannerOptions = {}
): RegexScanOutput {
  const references: CodeFlagReference[] = [];
  const dynamicReferences: DynamicReference[] = [];

  if (!rawContent || rawContent.length > MAX_REGEX_SCAN_BYTES) {
    return { references, dynamicReferences };
  }

  const compiled = getCompiledRegexPatterns(options);
  // Early-exit substring check before building lineOffsets or running comment-stripping tokenizer
  if (!compiled.needles.some((n) => rawContent.includes(n))) {
    return { references, dynamicReferences };
  }

  const lineOffsets: number[] = [0];
  for (let i = 0; i < rawContent.length; i++) {
    if (rawContent[i] === '\n') {
      lineOffsets.push(i + 1);
    }
  }

  const getLineInfo = (index: number) => {
    let low = 0;
    let high = lineOffsets.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (lineOffsets[mid] <= index) low = mid + 1;
      else high = mid - 1;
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
    PY_TOKEN_REGEX.lastIndex = 0;
    cleanedContent = rawContent.replace(PY_TOKEN_REGEX, (match, strLiteral, lineComment) => {
      if (strLiteral) return strLiteral;
      if (lineComment) return ' '.repeat(lineComment.length);
      return match;
    });
  } else {
    JS_TOKEN_REGEX.lastIndex = 0;
    cleanedContent = rawContent.replace(JS_TOKEN_REGEX, (match, strLiteral, blockComment, lineComment) => {
      if (strLiteral) return strLiteral;
      if (blockComment) return blockComment.replace(/[^\r\n]/g, ' ');
      if (lineComment) return ' '.repeat(lineComment.length);
      return match;
    });
  }

  const allowedReceivers = compiled.allowedReceivers;

  const isAllowedGetValueReceiver = (receiver?: string) => {
    if (!receiver) return true;
    const r = receiver.toLowerCase();
    return allowedReceivers.has(r) || r.includes('flagsmith');
  };

  const constStrings = new Map<string, string>();
  const constObjects = new Map<string, Map<string, string>>();

  if (options.resolveConstants && !isPython) {
    const constStrRegex = /(?:export\s+)?const\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
    let csMatch: RegExpExecArray | null;
    while ((csMatch = constStrRegex.exec(cleanedContent)) !== null) {
      constStrings.set(csMatch[1], csMatch[2]);
    }

    const constObjRegex = /(?:export\s+)?const\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:Object\.freeze\()?\s*\{([^}]+)\}/g;
    let coMatch: RegExpExecArray | null;
    while ((coMatch = constObjRegex.exec(cleanedContent)) !== null) {
      const objName = coMatch[1];
      const body = coMatch[2];
      const propRegex = /([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:\s*['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
      let propMatch: RegExpExecArray | null;
      const props = new Map<string, string>();
      while ((propMatch = propRegex.exec(body)) !== null) {
        props.set(propMatch[1], propMatch[2]);
      }
      if (props.size > 0) {
        constObjects.set(objName, props);
      }
    }
  }

  const { literalPatterns, dynamicPattern, templateInterpolatedPattern } = compiled;

  for (const { regex, type, checkReceiver } of literalPatterns) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(cleanedContent)) !== null) {
      if (checkReceiver) {
        const receiver = match[1];
        const flagKey = match[2];
        if (!isAllowedGetValueReceiver(receiver)) continue;
        const { lineNumber, lineContent } = getLineInfo(match.index);
        references.push({
          flagKey,
          filePath: relativePath,
          lineNumber,
          lineContent,
          patternType: type,
        });
      } else {
        const flagKey = match[1];
        const { lineNumber, lineContent } = getLineInfo(match.index);
        references.push({
          flagKey,
          filePath: relativePath,
          lineNumber,
          lineContent,
          patternType: type,
        });
      }
    }
  }

  ARRAY_PATTERN.lastIndex = 0;
  let arrayMatch: RegExpExecArray | null;
  while ((arrayMatch = ARRAY_PATTERN.exec(cleanedContent)) !== null) {
    const itemsRaw = arrayMatch[1];
    const itemsStartOffset = arrayMatch.index + arrayMatch[0].indexOf(itemsRaw);
    const itemRegex = /['"`]([a-zA-Z0-9_\-:]+)['"`]/g;
    let itemMatch: RegExpExecArray | null;
    while ((itemMatch = itemRegex.exec(itemsRaw)) !== null) {
      const { lineNumber, lineContent } = getLineInfo(itemsStartOffset + itemMatch.index);
      references.push({
        flagKey: itemMatch[1],
        filePath: relativePath,
        lineNumber,
        lineContent,
        patternType: 'useFlags',
      });
    }
  }

  dynamicPattern.lastIndex = 0;
  let dynMatch: RegExpExecArray | null;
  while ((dynMatch = dynamicPattern.exec(cleanedContent)) !== null) {
    const receiver = dynMatch[1];
    const method = dynMatch[2];
    const expression = dynMatch[3];
    if (method === 'getValue' && receiver && !isAllowedGetValueReceiver(receiver)) {
      continue;
    }
    if (!['true', 'false', 'null', 'undefined'].includes(expression)) {
      let resolvedKey: string | null = null;
      if (options.resolveConstants) {
        if (constStrings.has(expression)) {
          resolvedKey = constStrings.get(expression)!;
        } else if (expression.includes('.')) {
          const [obj, prop] = expression.split('.');
          if (constObjects.has(obj) && constObjects.get(obj)!.has(prop)) {
            resolvedKey = constObjects.get(obj)!.get(prop)!;
          }
        }
      }

      const { lineNumber, lineContent } = getLineInfo(dynMatch.index);
      if (resolvedKey) {
        references.push({
          flagKey: resolvedKey,
          filePath: relativePath,
          lineNumber,
          lineContent,
          patternType: method,
        });
      } else {
        dynamicReferences.push({
          expression,
          filePath: relativePath,
          lineNumber,
          lineContent,
          patternType: 'dynamic_variable',
        });
      }
    }
  }

  templateInterpolatedPattern.lastIndex = 0;
  let tplMatch: RegExpExecArray | null;
  while ((tplMatch = templateInterpolatedPattern.exec(cleanedContent)) !== null) {
    const receiver = tplMatch[1];
    const method = tplMatch[2];
    const expression = tplMatch[3];
    if (method === 'getValue' && receiver && !isAllowedGetValueReceiver(receiver)) {
      continue;
    }
    const { lineNumber, lineContent } = getLineInfo(tplMatch.index);
    dynamicReferences.push({
      expression,
      filePath: relativePath,
      lineNumber,
      lineContent,
      patternType: 'dynamic_template_literal',
    });
  }

  return { references, dynamicReferences };
}

import { CodeFlagReference, DynamicReference } from '../../types/flagsight';
import { config } from '../../config';
import { LanguageScanner, ScannerCustomConfig, ScannerOutput } from './types';

const DEFAULT_REGEX_METHODS = [
  'hasFeature',
  'getValue',
  'getFeatureState',
  'isFeatureEnabled',
  'is_feature_enabled',
  'get_feature_value',
  'useFlagsmithOverride',
];

const DEFAULT_REGEX_RECEIVERS = ['flagsmith', 'flagsmithclient', 'flags', 'fg'];

const escapeRegexLiteral = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class RegexScanner implements LanguageScanner {
  readonly name = 'Python/Vue/Svelte Pattern Scanner';
  private readonly exts = new Set(['.py', '.vue', '.svelte']);

  supports(filePath: string): boolean {
    const idx = filePath.lastIndexOf('.');
    return idx >= 0 && this.exts.has(filePath.slice(idx).toLowerCase());
  }

  scan(
    filePath: string,
    relativePath: string,
    rawContent: string,
    customConfig?: ScannerCustomConfig
  ): ScannerOutput {
    const references: CodeFlagReference[] = [];
    const dynamicReferences: DynamicReference[] = [];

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

    const allowedReceivers = new Set([
      ...DEFAULT_REGEX_RECEIVERS,
      ...config.customFlagReceivers,
      ...(customConfig?.customFlagReceivers || []).map((r) => r.trim().toLowerCase()).filter(Boolean),
    ]);

    const isAllowedGetValueReceiver = (receiver?: string) => {
      if (!receiver) return true;
      const r = receiver.toLowerCase();
      return allowedReceivers.has(r) || r.includes('flagsmith');
    };

    const customMethods = Array.from(
      new Set([
        ...config.customFlagMethods,
        ...(customConfig?.customFlagMethods || []),
      ].map((m) => m.trim()).filter((m) => m && !DEFAULT_REGEX_METHODS.includes(m)))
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

    for (const { regex, type, checkReceiver } of literalPatterns as any[]) {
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

    const arrayPattern = /useFlags\(\s*\[([^\]]+)\]\s*\)/g;
    let arrayMatch: RegExpExecArray | null;
    while ((arrayMatch = arrayPattern.exec(cleanedContent)) !== null) {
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

    const dynamicPattern = new RegExp(
      `(?<!(?:function\\s+|def\\s+|class\\s+|\\.))(?:([a-zA-Z_$][a-zA-Z0-9_$]*(?:\\(\\))?)\\.)?(${allMethodsAlt})\\(\\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\\s*[,)]`,
      'g'
    );
    let dynMatch: RegExpExecArray | null;
    while ((dynMatch = dynamicPattern.exec(cleanedContent)) !== null) {
      const receiver = dynMatch[1];
      const method = dynMatch[2];
      const expression = dynMatch[3];
      if (method === 'getValue' && receiver && !isAllowedGetValueReceiver(receiver)) {
        continue;
      }
      if (!['true', 'false', 'null', 'undefined'].includes(expression)) {
        const { lineNumber, lineContent } = getLineInfo(dynMatch.index);
        dynamicReferences.push({
          expression,
          filePath: relativePath,
          lineNumber,
          lineContent,
          patternType: 'dynamic_variable',
        });
      }
    }

    const templateInterpolatedPattern = new RegExp(
      `(?:flagsmith\\.)?(?:${allMethodsAlt})\\(\\s*(\`[^\`]*\\$\\{[^}]+\\}[^\`]*\`)`,
      'g'
    );
    let tplMatch: RegExpExecArray | null;
    while ((tplMatch = templateInterpolatedPattern.exec(cleanedContent)) !== null) {
      const { lineNumber, lineContent } = getLineInfo(tplMatch.index);
      dynamicReferences.push({
        expression: tplMatch[1],
        filePath: relativePath,
        lineNumber,
        lineContent,
        patternType: 'dynamic_template_literal',
      });
    }

    return { references, dynamicReferences };
  }
}

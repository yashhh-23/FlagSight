import ts from 'typescript';
import { CodeFlagReference, DynamicReference } from '@flagsight/core';
import { config } from '../../config';
import { LanguageScanner, ScannerCustomConfig, ScannerOutput } from './types';

const DEFAULT_SDK_METHODS = [
  'hasFeature',
  'getValue',
  'getFeatureState',
  'isFeatureEnabled',
  'is_feature_enabled',
  'get_feature_value',
  'useFlagsmithOverride',
];

const DEFAULT_FLAGSMITH_RECEIVERS = ['flagsmith', 'flagsmithclient', 'flags', 'fg'];

// Generic method names that commonly collide with form/state libraries when not on a Flagsmith receiver
const AMBIGUOUS_METHODS = new Set(['getValue']);

const VALID_FLAG_KEY = /^[a-zA-Z0-9_\-:]+$/;

interface ScopeFrame {
  strings: Map<string, string>;
  objects: Map<string, Map<string, string>>;
  varRefs: Map<string, CodeFlagReference | null>;
}

interface CompiledAstConfig {
  sdkMethods: Set<string>;
  needles: string[];
  baseReceivers: string[];
}

export class TsAstScanner implements LanguageScanner {
  readonly name = 'TypeScript/JavaScript AST Scanner';
  private readonly exts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
  private readonly configCache = new Map<string, CompiledAstConfig>();

  private getCompiledConfig(customConfig?: ScannerCustomConfig): CompiledAstConfig {
    const customMethods = customConfig?.customFlagMethods || [];
    const customReceivers = customConfig?.customFlagReceivers || [];
    const cacheKey = `${config.customFlagMethods.join(',')}|${customMethods.join(',')}|${config.customFlagReceivers.join(',')}|${customReceivers.join(',')}`;
    let cached = this.configCache.get(cacheKey);
    if (cached) return cached;

    const sdkMethods = new Set([
      ...DEFAULT_SDK_METHODS,
      ...config.customFlagMethods,
      ...customMethods,
    ]);
    const needles = Array.from(new Set([...sdkMethods, 'flagsmith', 'useFlags']));
    const baseReceivers = [
      ...DEFAULT_FLAGSMITH_RECEIVERS,
      ...config.customFlagReceivers,
      ...customReceivers.map((r) => r.trim().toLowerCase()).filter(Boolean),
    ];
    cached = { sdkMethods, needles, baseReceivers };
    if (this.configCache.size > 32) this.configCache.clear();
    this.configCache.set(cacheKey, cached);
    return cached;
  }

  supports(filePath: string): boolean {
    const idx = filePath.lastIndexOf('.');
    return idx >= 0 && this.exts.has(filePath.slice(idx).toLowerCase());
  }

  scan(
    filePath: string,
    relativePath: string,
    content: string,
    customConfig?: ScannerCustomConfig
  ): ScannerOutput {
    const references: CodeFlagReference[] = [];
    const dynamicReferences: DynamicReference[] = [];

    const compiledCfg = this.getCompiledConfig(customConfig);
    // Cheap substring prefilter skips ts.createSourceFile() on files that cannot contain a flag call
    if (!compiledCfg.needles.some((n) => content.includes(n))) {
      return { references, dynamicReferences };
    }

    const sdkMethods = compiledCfg.sdkMethods;

    const scriptKind = filePath.endsWith('.tsx')
      ? ts.ScriptKind.TSX
      : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : filePath.endsWith('.ts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;

    const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
    let lines: string[] | null = null;

    const getLineInfo = (node: ts.Node) => {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      if (!lines) lines = content.split(/\r?\n/);
      const lineNumber = pos.line + 1;
      const lineContent = (lines[pos.line] || '').trim();
      return { lineNumber, lineContent };
    };

    // Detect Flagsmith/override imports so generic methods like form.getValue() don't cause false positives
    const flagsmithIdentifiers = new Set<string>(compiledCfg.baseReceivers);
    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const mod = stmt.moduleSpecifier.text.toLowerCase();
        if (mod.includes('flagsmith') || mod.includes('useflagsmithoverride')) {
          if (stmt.importClause?.name) {
            flagsmithIdentifiers.add(stmt.importClause.name.text.toLowerCase());
          }
          if (stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
            for (const el of stmt.importClause.namedBindings.elements) {
              flagsmithIdentifiers.add(el.name.text.toLowerCase());
            }
          }
        }
      }
    }

    const scopeStack: ScopeFrame[] = [{ strings: new Map(), objects: new Map(), varRefs: new Map() }];
    const pushScope = () => scopeStack.push({ strings: new Map(), objects: new Map(), varRefs: new Map() });
    const popScope = () => {
      if (scopeStack.length > 1) scopeStack.pop();
    };

    const lookupVarFlagRef = (name: string): CodeFlagReference | undefined => {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        if (scopeStack[i].varRefs.has(name)) {
          return scopeStack[i].varRefs.get(name) ?? undefined;
        }
      }
      return undefined;
    };

    const lookupConstString = (name: string): string | undefined => {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const found = scopeStack[i].strings.get(name);
        if (found !== undefined) return found;
      }
      return undefined;
    };

    const lookupConstObjectProp = (objName: string, propName: string): string | undefined => {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const obj = scopeStack[i].objects.get(objName);
        if (obj) {
          const val = obj.get(propName);
          if (val !== undefined) return val;
        }
      }
      return undefined;
    };

    const unwrapExpression = (expr: ts.Expression): ts.Expression => {
      let cur: ts.Expression = expr;
      while (true) {
        if (ts.isParenthesizedExpression(cur)) {
          cur = cur.expression;
        } else if (ts.isAsExpression(cur)) {
          cur = cur.expression;
        } else if (ts.isTypeAssertionExpression(cur)) {
          cur = cur.expression;
        } else if ((ts as any).isSatisfiesExpression && (ts as any).isSatisfiesExpression(cur)) {
          cur = (cur as any).expression;
        } else if (
          ts.isCallExpression(cur) &&
          ts.isPropertyAccessExpression(cur.expression) &&
          ts.isIdentifier(cur.expression.expression) &&
          cur.expression.expression.text === 'Object' &&
          cur.expression.name.text === 'freeze' &&
          cur.arguments.length > 0
        ) {
          cur = cur.arguments[0];
        } else {
          break;
        }
      }
      return cur;
    };

    const recordConstInCurrentScope = (node: ts.VariableDeclaration) => {
      const parentList = node.parent;
      if (!ts.isVariableDeclarationList(parentList) || (parentList.flags & ts.NodeFlags.Const) === 0) {
        return;
      }
      if (!ts.isIdentifier(node.name) || !node.initializer) return;
      const frame = scopeStack[scopeStack.length - 1];
      const unwrappedInit = unwrapExpression(node.initializer);

      if (ts.isStringLiteral(unwrappedInit) || ts.isNoSubstitutionTemplateLiteral(unwrappedInit)) {
        const val = unwrappedInit.text;
        if (VALID_FLAG_KEY.test(val)) {
          frame.strings.set(node.name.text, val);
        }
      } else if (ts.isObjectLiteralExpression(unwrappedInit)) {
        const props = new Map<string, string>();
        for (const prop of unwrappedInit.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
          ) {
            const propKey = prop.name.text;
            const propInit = unwrapExpression(prop.initializer);
            if (ts.isStringLiteral(propInit) || ts.isNoSubstitutionTemplateLiteral(propInit)) {
              const propVal = propInit.text;
              if (VALID_FLAG_KEY.test(propVal)) {
                props.set(propKey, propVal);
              }
            }
          }
        }
        if (props.size > 0) {
          frame.objects.set(node.name.text, props);
        }
      }
    };

    const recordEnumInCurrentScope = (node: ts.EnumDeclaration) => {
      if (!ts.isIdentifier(node.name)) return;
      const enumName = node.name.text;
      const props = new Map<string, string>();
      for (const member of node.members) {
        if ((ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) && member.initializer) {
          const init = unwrapExpression(member.initializer);
          if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
            const val = init.text;
            if (VALID_FLAG_KEY.test(val)) {
              props.set(member.name.text, val);
            }
          }
        }
      }
      if (props.size > 0) {
        const frame = scopeStack[scopeStack.length - 1];
        frame.objects.set(enumName, props);
      }
    };

    const resolveStaticKey = (arg: ts.Expression): string | undefined => {
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        return VALID_FLAG_KEY.test(arg.text) ? arg.text : undefined;
      }
      if (ts.isIdentifier(arg)) {
        return lookupConstString(arg.text);
      }
      if (ts.isPropertyAccessExpression(arg) && ts.isIdentifier(arg.expression)) {
        return lookupConstObjectProp(arg.expression.text, arg.name.text);
      }
      return undefined;
    };

    const isBlockScopedContainer = (node: ts.Node): boolean =>
      ts.isBlock(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node);

    const inferExpectedType = (exprNode: ts.Expression): 'json' | 'number' | undefined => {
      let current: ts.Node = exprNode;
      let parent = current.parent;
      // Unwrap parenthesized expressions and fallback binary expressions (e.g. getValue('k') || '{}', getValue('k') ?? 0)
      while (
        parent &&
        (ts.isParenthesizedExpression(parent) ||
          (ts.isBinaryExpression(parent) &&
            parent.left === current &&
            (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
              parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)))
      ) {
        current = parent;
        parent = current.parent;
      }
      if (!parent) return undefined;
      if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.PlusToken) {
        return 'number';
      }
      if (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) {
        const typeText = parent.type.getText(sourceFile).toLowerCase();
        if (typeText === 'number') return 'number';
      }
      if (ts.isCallExpression(parent) && parent.arguments[0] === current) {
        const callee = parent.expression.getText(sourceFile).trim();
        if (callee === 'JSON.parse') return 'json';
        if (
          callee === 'Number' ||
          callee === 'parseInt' ||
          callee === 'parseFloat' ||
          callee === 'BigInt' ||
          callee === 'Math.floor' ||
          callee === 'Math.ceil' ||
          callee === 'Math.round'
        ) {
          return 'number';
        }
      }
      return undefined;
    };

    const visit = (node: ts.Node) => {
      const opensScope = isBlockScopedContainer(node);
      if (opensScope) pushScope();

      if (ts.isVariableDeclaration(node)) {
        recordConstInCurrentScope(node);
        // Shadow any outer varFlagRef with the same variable name in this block scope
        if (ts.isIdentifier(node.name)) {
          scopeStack[scopeStack.length - 1].varRefs.set(node.name.text, null);
        }
      }

      if (ts.isEnumDeclaration(node)) {
        recordEnumInCurrentScope(node);
      }

      // Detect destructured/assigned variable consumption: const raw = flagsmith.getValue('k'); JSON.parse(raw)
      if (ts.isIdentifier(node)) {
        const isDeclName = ts.isVariableDeclaration(node.parent) && node.parent.name === node;
        if (!isDeclName) {
          const ref = lookupVarFlagRef(node.text);
          if (ref) {
            const inferred = inferExpectedType(node);
            if (inferred && !ref.expectedType) {
              ref.expectedType = inferred;
            }
          }
        }
      }

      if (ts.isCallExpression(node)) {
        let methodName: string | null = null;
        let receiverName: string | null = null;

        if (ts.isIdentifier(node.expression)) {
          methodName = node.expression.text;
        } else if (ts.isPropertyAccessExpression(node.expression)) {
          methodName = node.expression.name.text;
          if (ts.isIdentifier(node.expression.expression)) {
            receiverName = node.expression.expression.text.toLowerCase();
          }
        }

        // Skip ambiguous methods (e.g. form.getValue('email')) unless receiver is Flagsmith-like or bare call
        const isAllowedReceiver =
          !receiverName ||
          flagsmithIdentifiers.has(receiverName) ||
          receiverName.includes('flagsmith');

        if (methodName === 'useFlags' && node.arguments.length >= 1) {
          const firstArg = node.arguments[0];
          if (ts.isArrayLiteralExpression(firstArg)) {
            for (const el of firstArg.elements) {
              const staticKey = resolveStaticKey(el);
              if (staticKey) {
                const { lineNumber, lineContent } = getLineInfo(el);
                references.push({
                  flagKey: staticKey,
                  filePath: relativePath,
                  lineNumber,
                  lineContent,
                  patternType: 'useFlags',
                });
              }
            }
          }
        } else if (
          methodName &&
          sdkMethods.has(methodName) &&
          node.arguments.length >= 1 &&
          (!AMBIGUOUS_METHODS.has(methodName) || isAllowedReceiver)
        ) {
          const firstArg = node.arguments[0];
          const { lineNumber, lineContent } = getLineInfo(node);
          const staticKey = resolveStaticKey(firstArg);

          if (staticKey) {
            const expectedType =
              methodName === 'getValue' || methodName === 'get_feature_value'
                ? inferExpectedType(node)
                : undefined;
            const ref: CodeFlagReference = {
              flagKey: staticKey,
              filePath: relativePath,
              lineNumber,
              lineContent,
              patternType: methodName,
              ...(expectedType ? { expectedType } : {}),
            };
            references.push(ref);

            // Track variable assignment in current block scope: const raw = flagsmith.getValue('k')
            if (
              (methodName === 'getValue' || methodName === 'get_feature_value') &&
              ts.isVariableDeclaration(node.parent) &&
              ts.isIdentifier(node.parent.name)
            ) {
              scopeStack[scopeStack.length - 1].varRefs.set(node.parent.name.text, ref);
            }
          } else if (ts.isTemplateExpression(firstArg)) {
            dynamicReferences.push({
              expression: firstArg.getText(sourceFile),
              filePath: relativePath,
              lineNumber,
              lineContent,
              patternType: 'dynamic_template_literal',
            });
          } else if (
            firstArg.kind !== ts.SyntaxKind.TrueKeyword &&
            firstArg.kind !== ts.SyntaxKind.FalseKeyword &&
            firstArg.kind !== ts.SyntaxKind.NullKeyword &&
            !(ts.isIdentifier(firstArg) && firstArg.text === 'undefined')
          ) {
            dynamicReferences.push({
              expression: firstArg.getText(sourceFile),
              filePath: relativePath,
              lineNumber,
              lineContent,
              patternType: 'dynamic_variable',
            });
          }
        }
      }

      ts.forEachChild(node, visit);
      if (opensScope) popScope();
    };

    visit(sourceFile);

    return { references, dynamicReferences };
  }
}

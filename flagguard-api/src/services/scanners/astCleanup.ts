import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { CodeFlagReference } from '@flagsight/core';

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

const FLAG_SDK_CALLS = new Set([
  'hasFeature',
  'has_feature',
  'isFeatureEnabled',
  'is_feature_enabled',
  'isFeatureActive',
  'featureEnabled',
  'getFeatureState',
  'useFlagsmithOverride',
]);

function matchesFlagArg(
  firstArg: ts.Expression,
  flagKey: string,
  constStrings: Map<string, string>,
  constObjects: Map<string, Map<string, string>>
): boolean {
  if (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) {
    return firstArg.text === flagKey;
  }
  if (ts.isIdentifier(firstArg) && constStrings.get(firstArg.text) === flagKey) {
    return true;
  }
  if (ts.isPropertyAccessExpression(firstArg) && ts.isIdentifier(firstArg.expression)) {
    const objMap = constObjects.get(firstArg.expression.text);
    if (objMap?.get(firstArg.name.text) === flagKey) {
      return true;
    }
  }
  return false;
}

function getCallMethodName(node: ts.CallExpression): string {
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  return '';
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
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
}

function isFlagCallForKey(
  rawNode: ts.Expression,
  flagKey: string,
  constStrings: Map<string, string>,
  constObjects: Map<string, Map<string, string>>,
  hookVars: Set<string>
): boolean {
  let node = rawNode;
  while (ts.isParenthesizedExpression(node)) {
    node = node.expression;
  }

  // Handle hook state property access: legacyBanner.enabled or useFlagsmithOverride('flag').enabled
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'enabled') {
    if (ts.isIdentifier(node.expression) && hookVars.has(node.expression.text)) {
      return true;
    }
    if (
      ts.isCallExpression(node.expression) &&
      getCallMethodName(node.expression) === 'useFlagsmithOverride' &&
      node.expression.arguments.length > 0 &&
      matchesFlagArg(node.expression.arguments[0], flagKey, constStrings, constObjects)
    ) {
      return true;
    }
  }

  if (!ts.isCallExpression(node) || node.arguments.length === 0) return false;
  const methodName = getCallMethodName(node);
  if (!FLAG_SDK_CALLS.has(methodName)) return false;

  return matchesFlagArg(node.arguments[0], flagKey, constStrings, constObjects);
}

function unwrapStatementOrBlock(stmt: ts.Statement, content: string, outerStartOffset: number): string {
  if (ts.isBlock(stmt)) {
    const inner = content.slice(stmt.getStart() + 1, stmt.getEnd() - 1);
    const stripped = inner.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '');
    // Determine outer `if` statement's leading indentation on its line
    const lineStart = content.lastIndexOf('\n', Math.max(0, outerStartOffset - 1)) + 1;
    const outerIndentMatch = content.slice(lineStart, outerStartOffset).match(/^[ \t]*/);
    const outerIndent = outerIndentMatch ? outerIndentMatch[0] : '';

    const rawLines = stripped.split(/\r?\n/);
    const nonEmptyIndents = rawLines
      .filter((l) => l.trim().length > 0)
      .map((l) => (l.match(/^[ \t]*/) || [''])[0].length);
    const minBlockIndent = nonEmptyIndents.length > 0 ? Math.min(...nonEmptyIndents) : 0;

    return rawLines
      .map((line, idx) => {
        if (line.trim().length === 0) return '';
        const dedented = line.slice(Math.min(minBlockIndent, line.length));
        return idx === 0 ? dedented : `${outerIndent}${dedented}`;
      })
      .join('\n');
  }
  return content.slice(stmt.getStart(), stmt.getEnd());
}

type DiffOp = { type: ' ' | '-' | '+'; line: string; origIdx?: number; nextIdx?: number };

function computeLineOps(origLines: string[], nextLines: string[]): DiffOp[] {
  let prefix = 0;
  while (prefix < origLines.length && prefix < nextLines.length && origLines[prefix] === nextLines[prefix]) {
    prefix++;
  }
  let origSuffix = origLines.length - 1;
  let nextSuffix = nextLines.length - 1;
  while (origSuffix >= prefix && nextSuffix >= prefix && origLines[origSuffix] === nextLines[nextSuffix]) {
    origSuffix--;
    nextSuffix--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: ' ', line: origLines[i], origIdx: i, nextIdx: i });
  }

  const m = origSuffix - prefix + 1;
  const n = nextSuffix - prefix + 1;

  if (m === 0) {
    for (let j = 0; j < n; j++) {
      ops.push({ type: '+', line: nextLines[prefix + j], nextIdx: prefix + j });
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ type: '-', line: origLines[prefix + i], origIdx: prefix + i });
    }
  } else {
    // Myers' O((m+n)*D) diff with O(D^2) compact diagonal trace (capped at MAX_D to bound memory)
    const MAX_D = 2000;
    const max = m + n;
    const dLimit = Math.min(max, MAX_D);
    const offset = dLimit;
    const v = new Int32Array(2 * dLimit + 1);
    v.fill(-1);
    v[offset + 1] = 0;
    const trace: Int32Array[] = [];
    let finalD = dLimit;
    let found = false;

    outer: for (let d = 0; d <= dLimit; d++) {
      trace.push(v.slice(offset - d, offset + d + 1));
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < m && y < n && origLines[prefix + x] === nextLines[prefix + y]) {
          x++;
          y++;
        }
        v[offset + k] = x;
        if (x >= m && y >= n) {
          finalD = d;
          found = true;
          break outer;
        }
      }
    }

    if (!found) {
      for (let i = 0; i < m; i++) {
        ops.push({ type: '-', line: origLines[prefix + i], origIdx: prefix + i });
      }
      for (let j = 0; j < n; j++) {
        ops.push({ type: '+', line: nextLines[prefix + j], nextIdx: prefix + j });
      }
    } else {
      const getV = (d: number, k: number) => trace[d][k + d];
      const reversedMiddle: DiffOp[] = [];
      let x = m;
      let y = n;

      for (let d = finalD; d > 0; d--) {
        const k = x - y;
        let prevK: number;
        if (k === -d || (k !== d && getV(d, k - 1) < getV(d, k + 1))) {
          prevK = k + 1;
        } else {
          prevK = k - 1;
        }
        const prevX = getV(d, prevK);
        const prevY = prevX - prevK;

        while (x > prevX && y > prevY) {
          x--;
          y--;
          reversedMiddle.push({ type: ' ', line: origLines[prefix + x], origIdx: prefix + x, nextIdx: prefix + y });
        }
        if (x === prevX) {
          reversedMiddle.push({ type: '+', line: nextLines[prefix + prevY], nextIdx: prefix + prevY });
        } else {
          reversedMiddle.push({ type: '-', line: origLines[prefix + prevX], origIdx: prefix + prevX });
        }
        x = prevX;
        y = prevY;
      }

      while (x > 0 && y > 0) {
        x--;
        y--;
        reversedMiddle.push({ type: ' ', line: origLines[prefix + x], origIdx: prefix + x, nextIdx: prefix + y });
      }

      for (let i = reversedMiddle.length - 1; i >= 0; i--) {
        ops.push(reversedMiddle[i]);
      }
    }
  }

  for (let i = origSuffix + 1, j = nextSuffix + 1; i < origLines.length; i++, j++) {
    ops.push({ type: ' ', line: origLines[i], origIdx: i, nextIdx: j });
  }
  return ops;
}

/**
 * Generates a multi-hunk unified diff patch (`git apply` compatible) removing zombie flag branches in TS/JS files
 */
export function buildUnifiedDiff(relPath: string, original: string, updated: string): string {
  if (original === updated) return '';
  const origLines = original.split(/\r?\n/);
  const nextLines = updated.split(/\r?\n/);
  const ops = computeLineOps(origLines, nextLines);
  const CONTEXT = 2;

  // Identify changed op indices and build merged hunk ranges
  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== ' ') changeIndices.push(i);
  }
  if (changeIndices.length === 0) return '';

  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - CONTEXT);
    const end = Math.min(ops.length - 1, idx + CONTEXT);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const lines: string[] = [`--- a/${relPath}`, `+++ b/${relPath}`];

  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const firstOrig = slice.find((o) => o.origIdx !== undefined)?.origIdx ?? 0;
    const firstNext = slice.find((o) => o.nextIdx !== undefined)?.nextIdx ?? 0;
    const origCount = slice.filter((o) => o.type !== '+').length;
    const nextCount = slice.filter((o) => o.type !== '-').length;
    lines.push(`@@ -${firstOrig + 1},${origCount} +${firstNext + 1},${nextCount} @@`);
    for (const op of slice) {
      lines.push(`${op.type}${op.line}`);
    }
  }

  return lines.join('\n');
}

function getScriptKind(relPath: string): ts.ScriptKind {
  return relPath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : relPath.endsWith('.jsx')
    ? ts.ScriptKind.JSX
    : relPath.endsWith('.ts')
    ? ts.ScriptKind.TS
    : ts.ScriptKind.JS;
}

export function generateAstCleanupPatchForContent(
  relPath: string,
  content: string,
  flagKey: string
): string {
  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, getScriptKind(relPath));
  return generateAstCleanupPatchForSourceFile(relPath, content, sourceFile, flagKey);
}

export function generateAstCleanupPatchForSourceFile(
  relPath: string,
  content: string,
  sourceFile: ts.SourceFile,
  flagKey: string
): string {
  const edits: TextEdit[] = [];
  const constStrings = new Map<string, string>();
  const constObjects = new Map<string, Map<string, string>>();
  const hookVars = new Set<string>();
  const hookVarStatements = new Map<string, ts.VariableStatement>();
  const hookVarReferences = new Map<string, ts.Identifier[]>();

  const visit = (node: ts.Node) => {
    if (ts.isEnumDeclaration(node) && ts.isIdentifier(node.name)) {
      const props = new Map<string, string>();
      for (const member of node.members) {
        if ((ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) && member.initializer) {
          const init = unwrapExpression(member.initializer);
          if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
            props.set(member.name.text, init.text);
          }
        }
      }
      if (props.size > 0) {
        constObjects.set(node.name.text, props);
      }
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isVariableDeclarationList(node.parent) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const unwrappedInit = unwrapExpression(node.initializer);
      if (ts.isStringLiteral(unwrappedInit) || ts.isNoSubstitutionTemplateLiteral(unwrappedInit)) {
        constStrings.set(node.name.text, unwrappedInit.text);
      } else if (ts.isObjectLiteralExpression(unwrappedInit)) {
        const props = new Map<string, string>();
        for (const prop of unwrappedInit.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
          ) {
            const propInit = unwrapExpression(prop.initializer);
            if (ts.isStringLiteral(propInit) || ts.isNoSubstitutionTemplateLiteral(propInit)) {
              props.set(prop.name.text, propInit.text);
            }
          }
        }
        if (props.size > 0) {
          constObjects.set(node.name.text, props);
        }
      } else if (
        ts.isCallExpression(unwrappedInit) &&
        getCallMethodName(unwrappedInit) === 'useFlagsmithOverride' &&
        unwrappedInit.arguments.length > 0 &&
        matchesFlagArg(unwrappedInit.arguments[0], flagKey, constStrings, constObjects)
      ) {
        hookVars.add(node.name.text);
        if (node.parent.declarations.length === 1 && ts.isVariableStatement(node.parent.parent)) {
          hookVarStatements.set(node.name.text, node.parent.parent);
        }
      }
    }

    if (ts.isIdentifier(node) && hookVars.has(node.text)) {
      if (!ts.isVariableDeclaration(node.parent) || node.parent.name !== node) {
        const list = hookVarReferences.get(node.text) || [];
        list.push(node);
        hookVarReferences.set(node.text, list);
      }
    }

    if (ts.isIfStatement(node)) {
      const expr = node.expression;
      // Case 1: if (flagsmith.hasFeature('zombie')) { dead } [else { keep }]
      if (isFlagCallForKey(expr, flagKey, constStrings, constObjects, hookVars)) {
        const replacement = node.elseStatement
          ? unwrapStatementOrBlock(node.elseStatement, content, node.getStart(sourceFile))
          : '';
        let end = node.getEnd();
        if (!replacement && (content[end] === '\r' || content[end] === '\n')) {
          end += content[end] === '\r' && content[end + 1] === '\n' ? 2 : 1;
        }
        edits.push({ start: node.getStart(sourceFile), end, replacement });
        return;
      }
      // Case 2: if (!flagsmith.hasFeature('zombie')) { keep }
      if (
        ts.isPrefixUnaryExpression(expr) &&
        expr.operator === ts.SyntaxKind.ExclamationToken &&
        isFlagCallForKey(expr.operand, flagKey, constStrings, constObjects, hookVars)
      ) {
        const replacement = unwrapStatementOrBlock(node.thenStatement, content, node.getStart(sourceFile));
        edits.push({ start: node.getStart(sourceFile), end: node.getEnd(), replacement });
        return;
      }
    }

    // Case 3: flagsmith.hasFeature('zombie') ? whenTrue : whenFalse -> whenFalse
    // and negated: !flagsmith.hasFeature('zombie') ? whenTrue : whenFalse -> whenTrue
    if (ts.isConditionalExpression(node)) {
      if (isFlagCallForKey(node.condition, flagKey, constStrings, constObjects, hookVars)) {
        edits.push({
          start: node.getStart(sourceFile),
          end: node.getEnd(),
          replacement: content.slice(node.whenFalse.getStart(sourceFile), node.whenFalse.getEnd()),
        });
        return;
      }
      if (
        ts.isPrefixUnaryExpression(node.condition) &&
        node.condition.operator === ts.SyntaxKind.ExclamationToken &&
        isFlagCallForKey(node.condition.operand, flagKey, constStrings, constObjects, hookVars)
      ) {
        edits.push({
          start: node.getStart(sourceFile),
          end: node.getEnd(),
          replacement: content.slice(node.whenTrue.getStart(sourceFile), node.whenTrue.getEnd()),
        });
        return;
      }
    }

    // Case 4: {flagsmith.hasFeature('zombie') && <JSX />} or flagsmith.hasFeature('zombie') && expr
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      isFlagCallForKey(node.left, flagKey, constStrings, constObjects, hookVars)
    ) {
      if (node.parent && ts.isJsxExpression(node.parent)) {
        edits.push({
          start: node.parent.getStart(sourceFile),
          end: node.parent.getEnd(),
          replacement: '',
        });
      } else {
        edits.push({
          start: node.getStart(sourceFile),
          end: node.getEnd(),
          replacement: 'false',
        });
      }
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  // If all usages of a useFlagsmithOverride variable were removed by edits, remove the variable declaration
  for (const [varName, varStmt] of hookVarStatements.entries()) {
    const refs = hookVarReferences.get(varName) || [];
    const allRefsCleaned = refs.every((ref) => {
      const refStart = ref.getStart(sourceFile);
      const refEnd = ref.getEnd();
      return edits.some((e) => refStart >= e.start && refEnd <= e.end);
    });

    if (allRefsCleaned) {
      const lineStart = content.lastIndexOf('\n', Math.max(0, varStmt.getStart(sourceFile) - 1)) + 1;
      const leadingText = content.slice(lineStart, varStmt.getStart(sourceFile));
      const start = /^[ \t]*$/.test(leadingText) ? lineStart : varStmt.getStart(sourceFile);
      let end = varStmt.getEnd();
      if (content[end] === '\r' && content[end + 1] === '\n') {
        end += 2;
      } else if (content[end] === '\n') {
        end += 1;
      }
      edits.push({ start, end, replacement: '' });
    }
  }

  if (edits.length === 0) return '';

  // Assemble updated content in O(N) using chunks[] instead of repeated string slicing
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  const chunks: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start >= cursor) {
      chunks.push(content.slice(cursor, edit.start), edit.replacement);
      cursor = edit.end;
    }
  }
  chunks.push(content.slice(cursor));
  const updated = chunks.join('');

  return buildUnifiedDiff(relPath, content, updated);
}

export function generateAstCleanupPatchesBatch(
  occurrencesByFlag: Map<string, CodeFlagReference[]>,
  rootDir: string
): Map<string, string> {
  // Group zombie flag keys by filePath so each file is read and parsed into a TS AST once
  const flagsByFile = new Map<string, Set<string>>();
  for (const [flagKey, occurrences] of occurrencesByFlag.entries()) {
    for (const occ of occurrences) {
      if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(occ.filePath)) continue;
      let set = flagsByFile.get(occ.filePath);
      if (!set) {
        set = new Set();
        flagsByFile.set(occ.filePath, set);
      }
      set.add(flagKey);
    }
  }

  const diffsByFlag = new Map<string, string[]>();
  for (const [relPath, flagKeys] of flagsByFile.entries()) {
    const absPath = path.resolve(rootDir, relPath);
    if (!fs.existsSync(absPath)) continue;
    let content = '';
    try {
      content = fs.readFileSync(absPath, 'utf-8');
    } catch {
      continue;
    }
    const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, getScriptKind(relPath));
    for (const flagKey of flagKeys) {
      const diff = generateAstCleanupPatchForSourceFile(relPath, content, sourceFile, flagKey);
      if (diff) {
        let list = diffsByFlag.get(flagKey);
        if (!list) {
          list = [];
          diffsByFlag.set(flagKey, list);
        }
        list.push(diff);
      }
    }
  }

  const result = new Map<string, string>();
  for (const [flagKey, diffs] of diffsByFlag.entries()) {
    if (diffs.length > 0) {
      result.set(flagKey, diffs.join('\n'));
    }
  }
  return result;
}

export function generateAstCleanupPatch(
  flagKey: string,
  occurrences: CodeFlagReference[],
  rootDir: string
): string | undefined {
  const seenFiles = new Set<string>();
  const diffs: string[] = [];

  for (const occ of occurrences) {
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(occ.filePath) || seenFiles.has(occ.filePath)) {
      continue;
    }
    seenFiles.add(occ.filePath);

    const absPath = path.resolve(rootDir, occ.filePath);
    if (!fs.existsSync(absPath)) continue;
    try {
      const content = fs.readFileSync(absPath, 'utf-8');
      const diff = generateAstCleanupPatchForContent(occ.filePath, content, flagKey);
      if (diff) diffs.push(diff);
    } catch {
      // Skip unreadable file
    }
  }

  return diffs.length > 0 ? diffs.join('\n') : undefined;
}

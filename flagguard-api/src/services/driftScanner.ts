import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { execFile } from 'child_process';
import util from 'util';
import fg from 'fast-glob';
import ignore from 'ignore';
import { FlagsmithClientService, FlagsmithFeature, LiveFlagState } from './flagsmithClient';
import { config } from '../config';
import {
  CodeFlagReference,
  DynamicReference,
  DriftScanResult,
  CrossEnvFeatureRow,
  CrossEnvStateCell,
  ConfigDriftWarning,
  FeatureDefinitionLike,
  parseAndValidateRemoteRepoUrl,
  calculateHealthScore,
  classifyFlags,
  validateRemoteConfigValue,
} from '@flagsight/core';
import { LanguageScanner, ScannerCustomConfig } from './scanners/types';
import { TsAstScanner } from './scanners/tsAstScanner';
import { RegexScanner } from './scanners/regexScanner';
import { generateAstCleanupPatchesBatch } from './scanners/astCleanup';

export type { CodeFlagReference, DynamicReference, DriftScanResult };

const execFileAsync = util.promisify(execFile);

export interface DriftScanOptions {
  projectId: string | number;
  environmentKey?: string;
  repoPathOrUrl?: string;
  branch?: string;
  staleDaysThreshold?: number;
  includeGlobs?: string[];
  excludeGlobs?: string[];
  customFlagMethods?: string[];
  customFlagReceivers?: string[];
}

export class DriftScannerService {
  private flagsmithClient: FlagsmithClientService;
  private publicBaseUrl: string;

  constructor(apiUrl?: string, adminToken?: string) {
    this.flagsmithClient = new FlagsmithClientService({ apiUrl, adminToken });
    const internalBase = config.internalFlagsmithUrl.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
    const publicBase = config.publicFlagsmithUrl.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
    let candidateBase = (apiUrl || config.publicFlagsmithUrl).replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
    if (candidateBase === internalBase || /^https?:\/\/flagsmith(?::\d+)?$/i.test(candidateBase)) {
      candidateBase = publicBase;
    }
    this.publicBaseUrl = candidateBase;
  }

  async runScan(options: DriftScanOptions): Promise<DriftScanResult> {
    const {
      projectId,
      environmentKey,
      staleDaysThreshold = 30,
      includeGlobs = config.driftDefaultIncludeGlobs,
      excludeGlobs,
      customFlagMethods,
      customFlagReceivers,
    } = options;
    const hasCustomIncludeGlobs = Boolean(options.includeGlobs && options.includeGlobs.length > 0);
    const scannerCustomConfig: ScannerCustomConfig | undefined =
      customFlagMethods || customFlagReceivers
        ? { customFlagMethods, customFlagReceivers }
        : undefined;

    // 1. Resolve target repository scanning path (supports local path and remote Git/GitHub/GitLab URLs)
    const { scanRoot, isTemporary } = await this.resolveScanPath(options.repoPathOrUrl, options.branch);

    const baseExcludes = [
      '**/node_modules/**',
      '**/.next/**',
      '**/dist/**',
      '**/build/**',
      '**/.git/**',
      ...config.driftExcludeDirs.map((d) => `**/${d}/**`),
    ];
    // Only exclude FlagSight's own app/script folders when scanning the FlagSight monorepo itself
    const isFlagSightRepo =
      fs.existsSync(path.join(scanRoot, 'flagguard-api')) &&
      fs.existsSync(path.join(scanRoot, 'flagguard-web'));
    if (isFlagSightRepo) {
      baseExcludes.push('**/flagguard-api/**', '**/flagguard-web/**', '**/scripts/**');
    }
    const effectiveExcludeGlobs =
      excludeGlobs && excludeGlobs.length > 0
        ? Array.from(new Set([...baseExcludes, ...excludeGlobs]))
        : baseExcludes;

    try {
      // 2. Fetch live Flagsmith Management API features, tags, audit logs, environments & live states
      const flagsmithFeatures = await this.flagsmithClient.getFeatures(projectId);
      const [projectTags, auditLogs, projectEnvs, liveFlags] = await Promise.all([
        this.flagsmithClient.getProjectTags(projectId),
        this.flagsmithClient.getProjectAuditLogs(projectId),
        this.flagsmithClient.getEnvironments(projectId).catch(() => []),
        environmentKey
          ? this.flagsmithClient.getLiveFlags(environmentKey).catch((err) => {
              console.warn(`[DriftScanner] Could not fetch live flags for env ${environmentKey}:`, err);
              return [] as LiveFlagState[];
            })
          : Promise.resolve([] as LiveFlagState[]),
      ]);

      // Build tag ID -> label lookup
      const tagLabelById = new Map<number, string>();
      for (const tag of projectTags) {
        tagLabelById.set(tag.id, tag.label);
      }

      // Match latest audit log per feature ID (FEATURE only — FEATURE_STATE/EF_VERSION IDs are not feature IDs)
      // or via O(1) tokenized feature name lookup against log text.
      const activeFeatures = flagsmithFeatures.filter((f) => !f.is_archived);
      const featureNameByLower = new Map<string, string>();
      for (const f of activeFeatures) {
        featureNameByLower.set(f.name.toLowerCase(), f.name);
      }

      const latestAuditByFeature = new Map<string | number, { date: string; ms: number; author: string }>();
      const tokenRegex = /[a-zA-Z0-9_:-]+/g;
      for (const entry of auditLogs) {
        const parsedMs = Date.parse(entry.created_date);
        const entryMs = Number.isFinite(parsedMs) ? parsedMs : 0;
        const authorName = entry.author
          ? [entry.author.first_name, entry.author.last_name].filter(Boolean).join(' ') || entry.author.email || 'Unknown'
          : 'System';
        const objType = (entry.related_object_type || '').toUpperCase();
        if (entry.related_object_id && objType === 'FEATURE') {
          const prev = latestAuditByFeature.get(entry.related_object_id);
          if (!prev || entryMs > prev.ms) {
            latestAuditByFeature.set(entry.related_object_id, {
              date: entry.created_date,
              ms: entryMs,
              author: authorName,
            });
          }
        }
        const logText = entry.log || '';
        if (logText) {
          tokenRegex.lastIndex = 0;
          let tokMatch: RegExpExecArray | null;
          while ((tokMatch = tokenRegex.exec(logText)) !== null) {
            const rawTok = tokMatch[0].toLowerCase();
            const matchedName =
              featureNameByLower.get(rawTok) || featureNameByLower.get(rawTok.replace(/:+$/, ''));
            if (matchedName) {
              const prev = latestAuditByFeature.get(matchedName);
              if (!prev || entryMs > prev.ms) {
                latestAuditByFeature.set(matchedName, {
                  date: entry.created_date,
                  ms: entryMs,
                  author: authorName,
                });
              }
            }
          }
        }
      }

      // Map non-archived feature definitions by name with resolved tags & audit log metadata
      const flagsmithFeatureMap = new Map<string, FeatureDefinitionLike & FlagsmithFeature>();
      for (const f of activeFeatures) {
        const resolvedTagLabels = (f.tags || [])
          .map((t) => (typeof t === 'number' ? tagLabelById.get(t) : t?.label))
          .filter((lbl): lbl is string => Boolean(lbl));
        const auditInfo = latestAuditByFeature.get(f.id) || latestAuditByFeature.get(f.name);
        flagsmithFeatureMap.set(f.name, {
          ...f,
          resolvedTagLabels,
          lastModifiedDate: auditInfo?.date,
          lastModifiedBy: auditInfo?.author,
        });
      }

      // Map live state by name
      const liveStateMap = new Map<string, LiveFlagState>();
      for (const lf of liveFlags) {
        liveStateMap.set(lf.feature.name, lf);
      }

      // Fetch cross-environment feature states (Dev vs Staging vs Prod)
      const envsToInspect = (projectEnvs || []).slice(0, config.maxMatrixEnvironments);
      const envStatesList = await Promise.all(
        envsToInspect.map(async (env: any) => ({
          env,
          states: await this.flagsmithClient.getEnvironmentFeatureStates(env.api_key),
        }))
      );

      // 3. Scan codebase for flag invocations
      const { references, dynamicReferences, scannedFilesCount } = await this.scanCodebase(
        scanRoot,
        includeGlobs,
        effectiveExcludeGlobs,
        scannerCustomConfig,
        hasCustomIncludeGlobs
      );

      // Group references by flagKey
      const codeFlagsMap = new Map<string, CodeFlagReference[]>();
      for (const ref of references) {
        const existing = codeFlagsMap.get(ref.flagKey) || [];
        existing.push(ref);
        codeFlagsMap.set(ref.flagKey, existing);
      }

      // 4. Classify flags using shared core classification engine
      const { zombies, stales, unused, healthy } = classifyFlags({
        codeFlags: codeFlagsMap,
        featureMap: flagsmithFeatureMap,
        liveStateMap,
        staleDaysThreshold,
        publicBaseUrl: this.publicBaseUrl,
        projectId,
        environmentKey,
        protectedTags: config.protectedTags,
      });

      // Enhance zombie flags with AST-generated unified diff cleanup patches (single-parse batching per file)
      if (zombies.length > 0) {
        const zombieOccs = new Map(zombies.map((z) => [z.flagKey, z.occurrences]));
        const batchPatches = generateAstCleanupPatchesBatch(zombieOccs, scanRoot);
        for (const zombie of zombies) {
          const astPatch = batchPatches.get(zombie.flagKey);
          if (astPatch) {
            zombie.cleanupPatch = astPatch;
          }
        }
      }

      // 5. Build Cross-Environment Drift Matrix & Remote Config Type/JSON checks
      const crossEnvironmentMatrix: CrossEnvFeatureRow[] = [];
      const configDriftWarnings: ConfigDriftWarning[] = [];
      const nowMs = Date.now();
      let prodRegex: RegExp;
      try {
        prodRegex = new RegExp(config.productionEnvPattern, 'i');
      } catch {
        prodRegex = /prod|live/i;
      }

      // Pre-index each environment's base states (excluding segment/identity overrides) for O(1) lookup
      const envIndexedStates = envStatesList.map(({ env, states }) => {
        const stateById = new Map<number | string, any>();
        const stateByName = new Map<string, any>();
        for (const st of states) {
          if (st.feature_segment != null || st.identity != null) continue;
          const fid = typeof st.feature === 'object' ? st.feature?.id : st.feature;
          if (fid !== undefined && fid !== null) stateById.set(fid, st);
          const fname = typeof st.feature === 'object' ? st.feature?.name : undefined;
          if (fname) stateByName.set(fname, st);
        }
        return { env, isProd: prodRegex.test(env.name || ''), stateById, stateByName };
      });

      for (const [featureName, feature] of flagsmithFeatureMap.entries()) {
        const cells: CrossEnvStateCell[] = [];
        const featureId = feature.id;

        for (const { env, isProd, stateById, stateByName } of envIndexedStates) {
          const matchState = stateById.get(featureId) ?? stateByName.get(featureName);
          const enabled = matchState ? Boolean(matchState.enabled) : Boolean(feature.default_enabled);
          const value = matchState ? matchState.feature_state_value : feature.initial_value;
          cells.push({
            environmentName: env.name,
            environmentKey: env.api_key,
            enabled,
            value,
            isProduction: isProd,
          });
        }

        const anchorMs = new Date(feature.lastModifiedDate || feature.created_date).getTime();
        const diffMs = Number.isFinite(anchorMs) ? nowMs - anchorMs : 0;
        const daysSinceChange = Math.max(0, Math.floor(diffMs / 86400_000));
        const prodCells = cells.filter((c) => c.isProduction);
        const nonProdCells = cells.filter((c) => !c.isProduction);

        const forgottenRollout =
          prodCells.length > 0 &&
          nonProdCells.length > 0 &&
          nonProdCells.some((c) => c.enabled) &&
          prodCells.every((c) => !c.enabled) &&
          daysSinceChange >= staleDaysThreshold;

        const prodOnlyEnabled =
          prodCells.length > 0 &&
          nonProdCells.length > 0 &&
          prodCells.some((c) => c.enabled) &&
          nonProdCells.every((c) => !c.enabled);

        if (cells.length > 0) {
          crossEnvironmentMatrix.push({
            flagKey: featureName,
            featureId,
            environments: cells,
            forgottenRollout,
            prodOnlyEnabled,
            daysSinceChange,
            lastModifiedBy: feature.lastModifiedBy,
          });
        }

        // Validate Remote Config JSON/Number expectations detected by TsAstScanner
        const typedRefs = (codeFlagsMap.get(featureName) || []).filter((r) => r.expectedType);
        for (const typedRef of typedRefs) {
          const expectedType = typedRef.expectedType!;
          if (cells.length > 0) {
            for (const cell of cells) {
              const check = validateRemoteConfigValue(cell.value, expectedType);
              if (!check.valid) {
                configDriftWarnings.push({
                  flagKey: featureName,
                  expectedType,
                  environmentName: cell.environmentName,
                  rawValue: cell.value,
                  reason: check.reason || 'Remote Config type mismatch',
                  filePath: typedRef.filePath,
                  lineNumber: typedRef.lineNumber,
                });
              }
            }
          } else {
            const liveState = liveStateMap.get(featureName);
            const rawVal = liveState ? liveState.feature_state_value : feature.initial_value;
            const check = validateRemoteConfigValue(rawVal, expectedType);
            if (!check.valid) {
              configDriftWarnings.push({
                flagKey: featureName,
                expectedType,
                environmentName: environmentKey || 'Default',
                rawValue: rawVal,
                reason: check.reason || 'Remote Config type mismatch',
                filePath: typedRef.filePath,
                lineNumber: typedRef.lineNumber,
              });
            }
          }
        }
      }

      const protectedCount = healthy.filter((h) => h.isProtected).length;
      const forgottenRolloutCount = crossEnvironmentMatrix.filter((r) => r.forgottenRollout).length;

      // 6. Calculate Flag Health Score (0-100) using shared core calculation
      const healthScore = calculateHealthScore(zombies, stales, unused, healthy);

      return {
        summary: {
          totalCodeFlags: codeFlagsMap.size,
          totalFlagsmithFeatures: flagsmithFeatureMap.size,
          zombieCount: zombies.length,
          staleCount: stales.length,
          unusedCount: unused.length,
          healthyCount: healthy.length,
          protectedCount,
          forgottenRolloutCount,
          configDriftCount: configDriftWarnings.length,
          healthScore,
          scannedFilesCount,
          timestamp: new Date().toISOString(),
        },
        zombies,
        stales,
        unused,
        healthy,
        dynamicReferences,
        crossEnvironmentMatrix,
        configDriftWarnings,
      };
  } finally {
    if (isTemporary) {
      try {
        fs.rmSync(scanRoot, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup error
      }
    }
  }
}

  private async resolveScanPath(
    targetPath?: string,
    explicitBranch?: string
  ): Promise<{ scanRoot: string; isTemporary: boolean }> {
    const defaultRoot = config.scanRootDir
      ? path.resolve(config.scanRootDir)
      : fs.existsSync('/repo')
      ? '/repo'
      : process.cwd();
    if (!targetPath || targetPath.trim() === '' || targetPath === '.') {
      return { scanRoot: defaultRoot, isTemporary: false };
    }

    const trimmed = targetPath.trim();

    // Check for remote Git / GitHub / GitLab URLs
    if (/^https?:\/\//i.test(trimmed) || /^git@/i.test(trimmed) || /\.git$/i.test(trimmed)) {
      const { cloneUrl, branch } = parseAndValidateRemoteRepoUrl(trimmed, explicitBranch);

      const tempDir = path.join(
        os.tmpdir(),
        'flagguard-repos',
        `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
      );
      fs.mkdirSync(path.dirname(tempDir), { recursive: true });

      try {
        console.log(`[DriftScanner] Cloning remote repository "${cloneUrl}"${branch ? ` (branch: ${branch})` : ''} into ${tempDir}...`);
        const cloneArgs = ['clone', '--depth', '1'];
        if (branch) {
          cloneArgs.push('--branch', branch);
        }
        cloneArgs.push('--', cloneUrl, tempDir);
        await execFileAsync('git', cloneArgs, {
          timeout: config.gitCloneTimeoutMs,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_ASKPASS: '',
          },
        });
        return { scanRoot: tempDir, isTemporary: true };
      } catch (cloneErr: any) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Ignore
        }
        const rawErr = (cloneErr.stderr || cloneErr.message || '').trim();
        let userMessage = `Failed to clone remote repository "${cloneUrl}".`;
        if (/could not read username|authentication failed|terminal prompts disabled|not found|access denied|repository.*not found/i.test(rawErr)) {
          userMessage = `Remote repository "${cloneUrl}" could not be accessed. The repository may be private, require authentication, or not exist. Ensure the repository is public or scan from a local directory path.`;
        } else if (rawErr) {
          userMessage = `Failed to clone remote repository "${cloneUrl}": ${rawErr}`;
        }
        const err = new Error(userMessage);
        (err as any).status = 400;
        throw err;
      }
    }

    // Resolve local path relative to defaultRoot
    let resolved: string;
    if (path.isAbsolute(trimmed)) {
      resolved = path.resolve(trimmed);
    } else {
      resolved = path.resolve(defaultRoot, trimmed);
    }

    // Confine to defaultRoot to prevent arbitrary path traversal outside repo
    const normalizedRoot = path.resolve(defaultRoot);
    const relative = path.relative(normalizedRoot, resolved);
    if (relative.startsWith('..') || (path.isAbsolute(relative) && relative !== normalizedRoot)) {
      const err = new Error(`Access denied: Target scan path "${targetPath}" is outside allowed repository directory.`);
      (err as any).status = 403;
      throw err;
    }

    if (!fs.existsSync(resolved)) {
      const err = new Error(`Target scan directory "${resolved}" does not exist.`);
      (err as any).status = 400;
      throw err;
    }

    return { scanRoot: resolved, isTemporary: false };
  }

  private async scanCodebase(
    rootDir: string,
    includeGlobs: string[],
    excludeGlobs: string[],
    scannerCustomConfig?: ScannerCustomConfig,
    hasCustomIncludeGlobs = false
  ): Promise<{
    references: CodeFlagReference[];
    dynamicReferences: DynamicReference[];
    scannedFilesCount: number;
  }> {
    const references: CodeFlagReference[] = [];
    const dynamicReferences: DynamicReference[] = [];

    // Load .gitignore rules if present
    const ig = ignore();
    const gitignorePath = path.join(rootDir, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      try {
        const gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
        ig.add(gitignoreContent);
      } catch (err) {
        console.warn('[DriftScanner] Could not read .gitignore:', err);
      }
    }

    const tsScanner = new TsAstScanner();
    const regexScanner = new RegexScanner();
    const scanners: LanguageScanner[] = [tsScanner, regexScanner];
    const binaryExts = new Set([
      '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz',
      '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.mp3', '.exe', '.dll', '.so', '.bin', '.lock',
    ]);

    // Discover files
    const entries = await fg(includeGlobs, {
      cwd: rootDir.replace(/\\/g, '/'),
      ignore: excludeGlobs,
      dot: false,
      onlyFiles: true,
      absolute: true,
    });

    let scannedFilesCount = 0;

    const tasks: Array<{ absolutePath: string; relativePath: string; scanner: LanguageScanner }> = [];
    for (const absolutePath of entries) {
      const relativePath = path.relative(rootDir, absolutePath).replace(/\\/g, '/');

      // Check against .gitignore
      if (ig.ignores(relativePath)) {
        continue;
      }

      const ext = path.extname(absolutePath).toLowerCase();
      let scanner = scanners.find((s) => s.supports(absolutePath));
      if (!scanner && hasCustomIncludeGlobs && !binaryExts.has(ext)) {
        scanner = regexScanner;
      }
      if (!scanner) {
        continue;
      }
      tasks.push({ absolutePath, relativePath, scanner });
    }

    const MAX_SCAN_FILE_BYTES = 1024 * 1024; // 1 MB cap to skip minified/generated bundles
    const FILE_READ_CONCURRENCY = 16;
    const YIELD_EVERY_N_FILES = 16;
    let nextIdx = 0;

    const worker = async () => {
      while (nextIdx < tasks.length) {
        const idx = nextIdx++;
        const { absolutePath, relativePath, scanner } = tasks[idx];
        let rawContent = '';
        try {
          const stat = await fs.promises.stat(absolutePath);
          if (stat.size > MAX_SCAN_FILE_BYTES) {
            continue;
          }
          scannedFilesCount++;
          rawContent = await fs.promises.readFile(absolutePath, 'utf-8');
        } catch {
          continue;
        }
        const { references: fileRefs, dynamicReferences: fileDynRefs } = scanner.scan(
          absolutePath,
          relativePath,
          rawContent,
          scannerCustomConfig
        );
        for (const r of fileRefs) references.push(r);
        for (const d of fileDynRefs) dynamicReferences.push(d);

        // Yield to event loop periodically so /health and SSE streams remain responsive
        if ((idx + 1) % YIELD_EVERY_N_FILES === 0) {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
    };

    const workerCount = Math.min(FILE_READ_CONCURRENCY, tasks.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return { references, dynamicReferences, scannedFilesCount };
  }
}

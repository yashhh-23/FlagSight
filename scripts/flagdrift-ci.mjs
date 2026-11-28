#!/usr/bin/env node

/**
 * FlagGuard Studio - FlagDrift Guardian CI CLI Runner
 * Evaluates feature flag drift between Flagsmith and code in GitHub Actions / CI/CD pipelines.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import {
  fetchFlagsmithFeatures,
  fetchFlagsmithTags,
  fetchLiveFlags,
  resolveProjectId,
  parseAndValidateRemoteRepoUrl,
  scanDirectory,
  extractFlagsFromFiles,
  classifyFlags,
  calculateHealthScore,
  createGitignoreMatcher,
  createGlobMatcher,
  splitGlobsOutsideBraces,
} from './core/driftEngine.mjs';

// Parse CLI arguments & environment variables
const args = process.argv.slice(2);
function getArg(name, envName, defaultValue = '') {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(`--${name}=`.length);
  }
  return process.env[envName] || defaultValue;
}

const apiUrl = (getArg('api-url', 'FLAGSMITH_API_URL', 'http://localhost:8000/api/v1')).replace(/\/$/, '');
const adminToken = getArg('admin-token', 'FLAGSMITH_ADMIN_TOKEN', '');
const projectId = getArg('project-id', 'PROJECT_ID', '');
const environmentKey = getArg('environment-key', 'ENVIRONMENT_KEY', '');
const targetPath = getArg('target-path', 'TARGET_PATH', '.');
const targetBranch = getArg('branch', 'TARGET_BRANCH', '');
const staleDaysThreshold = Number(getArg('stale-days', 'STALE_DAYS_THRESHOLD', '30'));
const includeGlobs = splitGlobsOutsideBraces(
  getArg('include-globs', 'INCLUDE_GLOBS', process.env.DRIFT_DEFAULT_INCLUDE_GLOBS || '')
);
const gitCloneTimeoutMs = Math.max(1000, Number(process.env.GIT_CLONE_TIMEOUT_MS) || 45000);
const excludeGlobs = splitGlobsOutsideBraces(getArg('exclude-globs', 'EXCLUDE_GLOBS', ''));
const protectedTags = (getArg('protected-tags', 'PROTECTED_TAGS', 'permanent,protected'))
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const failOnZombie = (getArg('fail-on-zombie', 'FAIL_ON_ZOMBIE', 'false')).toLowerCase() === 'true';
const githubToken = getArg('github-token', 'GITHUB_TOKEN', '');

console.log('====================================================');
console.log('🛡️  FlagGuard Studio: FlagDrift Guardian CI Engine');
console.log('====================================================');
console.log(`📡 Flagsmith API:    ${apiUrl}`);
console.log(`📁 Target Scan Path: ${path.resolve(targetPath)}`);
console.log(`🎯 Project ID:       ${projectId || 'Auto-detect first accessible project'}`);
console.log(`⏳ Stale Threshold:  ${staleDaysThreshold} days`);
console.log(`🚫 Fail on Zombie:   ${failOnZombie}`);
console.log('====================================================');

// Check if running on CI without hosted Flagsmith credentials configured
const isCI = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
const isLocalhostApi = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?/i.test(apiUrl);

if (isCI && (isLocalhostApi || !adminToken || !adminToken.trim())) {
  console.warn('\n⚠️  NOTICE: FLAGSMITH_ADMIN_TOKEN or hosted FLAGSMITH_API_URL secret is not configured in this repository.');
  console.warn('To run live flag audits on PRs, configure FLAGSMITH_ADMIN_TOKEN and FLAGSMITH_API_URL in Settings -> Secrets and variables -> Actions.');
  console.warn('Skipping remote Flagsmith audit step gracefully for this workflow run.\n');
  process.exit(0);
}

function resolvePrNumber() {
  if (process.env.PR_NUMBER && /^\d+$/.test(process.env.PR_NUMBER.trim())) {
    return process.env.PR_NUMBER.trim();
  }
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath && fs.existsSync(eventPath)) {
    try {
      const event = JSON.parse(fs.readFileSync(eventPath, 'utf-8'));
      const num = event?.pull_request?.number ?? event?.issue?.number;
      if (num !== undefined && /^\d+$/.test(String(num))) {
        return String(num);
      }
    } catch {
      // Ignore malformed event JSON
    }
  }
  return null;
}

async function main() {
  try {
    const resolvedProjectId = await resolveProjectId({ apiUrl, adminToken, projectId });
    const [flagsmithFeatures, projectTags, liveFlags] = await Promise.all([
      fetchFlagsmithFeatures({ apiUrl, adminToken, projectId: resolvedProjectId }),
      fetchFlagsmithTags({ apiUrl, adminToken, projectId: resolvedProjectId }),
      fetchLiveFlags({ apiUrl, environmentKey }),
    ]);

    const tagLabelById = new Map();
    for (const tag of projectTags) {
      if (tag && tag.id !== undefined && tag.label) {
        tagLabelById.set(tag.id, tag.label);
      }
    }

    const featureMap = new Map();
    for (const f of flagsmithFeatures.filter((feat) => !feat.is_archived)) {
      const resolvedTagLabels = (f.tags || [])
        .map((t) => (typeof t === 'number' ? tagLabelById.get(t) : typeof t === 'string' ? t : t?.label))
        .filter(Boolean);
      featureMap.set(f.name, { ...f, resolvedTagLabels });
    }

    const liveStateMap = new Map();
    for (const lf of liveFlags) {
      const featName = lf.feature?.name || lf.name;
      if (featName) {
        liveStateMap.set(featName, lf);
      }
    }

    let resolvedRoot = path.resolve(targetPath);
    let tempDirToClean = null;
    const trimmedTarget = targetPath.trim();

    if (/^https?:\/\//i.test(trimmedTarget) || /^git@/i.test(trimmedTarget) || /\.git$/i.test(trimmedTarget)) {
      const { cloneUrl, branch } = parseAndValidateRemoteRepoUrl(trimmedTarget, targetBranch);
      tempDirToClean = path.join(os.tmpdir(), `flagdrift-ci-${Date.now()}`);
      fs.mkdirSync(tempDirToClean, { recursive: true });
      console.log(`Cloning remote repository ${cloneUrl}${branch ? ` (branch: ${branch})` : ''} into ${tempDirToClean}...`);
      try {
        const cloneArgs = ['clone', '--depth', '1'];
        if (branch) {
          cloneArgs.push('--branch', branch);
        }
        cloneArgs.push('--', cloneUrl, tempDirToClean);
        execFileSync('git', cloneArgs, { timeout: gitCloneTimeoutMs });
        resolvedRoot = tempDirToClean;
      } catch (cloneErr) {
        try {
          fs.rmSync(tempDirToClean, { recursive: true, force: true });
        } catch {
          // Ignore cleanup error
        }
        throw new Error(`Failed to clone remote repository "${cloneUrl}": ${cloneErr.message}`);
      }
    }

    try {
      let files = scanDirectory(resolvedRoot, [], resolvedRoot, null, null, { includeGlobs });
      if (includeGlobs.length > 0) {
        const includeMatcher = createGlobMatcher(includeGlobs);
        files = files.filter((f) => {
          const rel = path.relative(resolvedRoot, f).replace(/\\/g, '/');
          return includeMatcher(rel);
        });
      }
      if (excludeGlobs.length > 0) {
        const excludeGlobMatcher = createGlobMatcher(excludeGlobs);
        const excludeGitignoreMatcher = createGitignoreMatcher(excludeGlobs);
        files = files.filter((f) => {
          const rel = path.relative(resolvedRoot, f).replace(/\\/g, '/');
          return !(excludeGlobMatcher(rel) || excludeGitignoreMatcher(rel, false));
        });
      }
      let codeFlags = new Map();
      let dynamicRefs = [];

      let TsAstScannerClass = null;
      try {
        const astScannerMod = await import('../flagguard-api/dist/src/services/scanners/tsAstScanner.js');
        if (typeof astScannerMod.TsAstScanner === 'function') {
          TsAstScannerClass = astScannerMod.TsAstScanner;
        }
      } catch {
        // Fallback to regex/pattern scanner if flagguard-api is not built
      }

      if (TsAstScannerClass) {
        const astScanner = new TsAstScannerClass();
        const nonAstFiles = [];
        for (const filePath of files) {
          if (astScanner.supports(filePath)) {
            try {
              const content = fs.readFileSync(filePath, 'utf-8');
              const relPath = path.relative(resolvedRoot, filePath).replace(/\\/g, '/');
              const out = astScanner.scan(filePath, relPath, content);
              for (const ref of out.references || []) {
                const existing = codeFlags.get(ref.flagKey) || [];
                existing.push(ref);
                codeFlags.set(ref.flagKey, existing);
              }
              if (out.dynamicReferences?.length) {
                dynamicRefs.push(...out.dynamicReferences);
              }
            } catch {
              // Skip unreadable file
            }
          } else {
            nonAstFiles.push(filePath);
          }
        }
        if (nonAstFiles.length > 0) {
          const extra = extractFlagsFromFiles(nonAstFiles, resolvedRoot);
          for (const [k, refs] of extra.codeFlags.entries()) {
            const existing = codeFlags.get(k) || [];
            existing.push(...refs);
            codeFlags.set(k, existing);
          }
          dynamicRefs.push(...extra.dynamicRefs);
        }
      } else {
        const extracted = extractFlagsFromFiles(files, resolvedRoot);
        codeFlags = extracted.codeFlags;
        dynamicRefs = extracted.dynamicRefs;
      }
      const { zombies, stales, unused, healthy } = classifyFlags({
        codeFlags,
        featureMap,
        liveStateMap,
        projectId: resolvedProjectId,
        staleDaysThreshold,
        protectedTags,
      });

      const healthScore = calculateHealthScore(zombies, stales, unused, healthy);

      console.log('\n📊 Scan Summary:');
      console.log(`- Total Code Flags:       ${codeFlags.size}`);
      console.log(`- Flagsmith Features:     ${featureMap.size}`);
      console.log(`- Zombie Flags:           ${zombies.length}`);
      console.log(`- Stale Flags:            ${stales.length}`);
      console.log(`- Unused Flags:           ${unused.length}`);
      console.log(`- Healthy Flags:          ${healthy.length}`);
      console.log(`- Dynamic References:     ${dynamicRefs.length}`);
      console.log(`- Scanned Files:          ${files.length}`);
      console.log(`- Overall Health Score:   ${healthScore} / 100\n`);

      // Write GitHub Actions Step Outputs
      const outputFile = process.env.GITHUB_OUTPUT;
      if (outputFile) {
        const outputs = [
          `zombie_count=${zombies.length}`,
          `stale_count=${stales.length}`,
          `unused_count=${unused.length}`,
          `healthy_count=${healthy.length}`,
          `health_score=${healthScore}`,
          `has_zombies=${zombies.length > 0}`,
          `scanned_files=${files.length}`,
        ].join('\n');
        fs.appendFileSync(outputFile, outputs + '\n');
      }

      // Generate Markdown Audit Report (shared by PR comment, GITHUB_STEP_SUMMARY, and flagdrift-report.md)
      const marker = '<!-- FLAGDRIFT_GUARDIAN_COMMENT -->';
      let markdownOutput = `${marker}\n`;
      markdownOutput += `## 🛡️ FlagDrift Guardian CI Debt Audit\n\n`;
      markdownOutput += `| Metric | Value | Status |\n`;
      markdownOutput += `| :--- | :--- | :--- |\n`;
      markdownOutput += `| **Overall Flag Health Score** | **${healthScore} / 100** | ${healthScore >= 80 ? '🟢 Healthy' : healthScore >= 60 ? '🟡 Warning' : '🔴 Critical Debt'} |\n`;
      markdownOutput += `| **Zombie Flags (Missing in Flagsmith)** | **${zombies.length}** | ${zombies.length === 0 ? '✅ Clean' : '🚨 Requires Immediate Cleanup'} |\n`;
      markdownOutput += `| **Stale Flags (Active > ${staleDaysThreshold}d)** | **${stales.length}** | ${stales.length === 0 ? '✅ None' : '⚠️ Pending Promotion'} |\n`;
      markdownOutput += `| **Unused Flags (Dead in Config)** | **${unused.length}** | ${unused.length === 0 ? '✅ None' : 'ℹ️ Consider Deletion'} |\n`;
      markdownOutput += `| **Healthy Verified Flags** | **${healthy.length}** | 🟢 In Sync |\n`;
      markdownOutput += `| **Scanned Files Count** | **${files.length}** | 📁 Scanned |\n\n`;

      if (zombies.length > 0) {
        markdownOutput += `### 🚨 Zombie Flags Detected (Referenced in Code, Missing in Flagsmith)\n`;
        markdownOutput += `*These flags will evaluate to false or undefined and may cause subtle application defects:*\n\n`;
        markdownOutput += `| Flag Key | Code Locations | Suggested Action |\n`;
        markdownOutput += `| :--- | :--- | :--- |\n`;
        for (const z of zombies) {
          const locs =
            z.occurrences.length > 0
              ? z.occurrences.map((o) => `\`${o.filePath}:${o.lineNumber}\``).join('<br>')
              : 'Unknown';
          markdownOutput += `| \`${z.flagKey}\` | ${locs} | Delete conditional logic or restore flag in Flagsmith |\n`;
        }
        markdownOutput += `\n`;
      }

      if (stales.length > 0) {
        markdownOutput += `### ⏳ Stale Flags (Active for > ${staleDaysThreshold} days)\n`;
        markdownOutput += `| Flag Key | Days Active | Code Locations |\n`;
        markdownOutput += `| :--- | :--- | :--- |\n`;
        for (const s of stales) {
          const locs =
            s.occurrences.length > 0
              ? s.occurrences.map((o) => `\`${o.filePath}:${o.lineNumber}\``).join('<br>')
              : 'Unknown';
          markdownOutput += `| \`${s.flagKey}\` | ${s.daysActive} days | ${locs} |\n`;
        }
        markdownOutput += `\n`;
      }

      if (dynamicRefs.length > 0) {
        markdownOutput += `### 🔍 Dynamic References (Runtime Evaluated Variables)\n`;
        markdownOutput += `*These flags were accessed via dynamic variables/expressions rather than static string literals:*\n\n`;
        markdownOutput += `| Expression | Code Location |\n`;
        markdownOutput += `| :--- | :--- |\n`;
        for (const d of dynamicRefs.slice(0, 10)) {
          markdownOutput += `| \`${d.expression}\` | \`${d.filePath}:${d.lineNumber}\` |\n`;
        }
        if (dynamicRefs.length > 10) {
          markdownOutput += `| *...and ${dynamicRefs.length - 10} more dynamic references* | |\n`;
        }
        markdownOutput += `\n`;
      }

      markdownOutput += `---\n*Generated automatically by [FlagSight / FlagDrift Guardian](https://github.com/yashhh-23/FlagSight) CI/CD Automation Engine.*`;

      // Write report artifact, real AST unified diff cleanup patch (when available), and GitHub Actions Step Summary
      try {
        fs.writeFileSync('flagdrift-report.md', markdownOutput, 'utf-8');
        if (zombies.length > 0) {
          let astPatchFn = null;
          try {
            const astModule = await import('../flagguard-api/dist/src/services/scanners/astCleanup.js');
            if (typeof astModule.generateAstCleanupPatch === 'function') {
              astPatchFn = astModule.generateAstCleanupPatch;
            }
          } catch {
            // Optional: flagguard-api may not be compiled in zero-dependency CI
          }

          const cleanupPatches = zombies
            .map((z) => z.cleanupPatch || (astPatchFn ? astPatchFn(z.flagKey, z.occurrences, resolvedRoot) : ''))
            .filter(Boolean)
            .join('\n');
          if (cleanupPatches) {
            fs.writeFileSync('flagdrift-cleanup.patch', cleanupPatches + '\n', 'utf-8');
          }
        }
        if (process.env.GITHUB_STEP_SUMMARY) {
          fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownOutput + '\n');
        }
      } catch (summaryErr) {
        console.warn('⚠️ Could not write markdown report / step summary:', summaryErr.message);
      }

      // Post or update single non-duplicative PR comment if GITHUB_TOKEN is available
      const githubRepo = process.env.GITHUB_REPOSITORY;
      const prNumber = resolvePrNumber();

      if (githubToken && githubRepo && prNumber) {

        // Post or update single non-duplicative PR comment (with pagination for >30 comments)
        try {
          const baseCommentsUrl = `https://api.github.com/repos/${githubRepo}/issues/${prNumber}/comments`;
          const ghHeaders = {
            'Authorization': `Bearer ${githubToken}`,
            'Accept': 'application/vnd.github.v3+json',
            'User-Agent': 'FlagGuard-Action',
          };

          let existing = null;
          let listOk = true;
          let listStatus = 200;
          let page = 1;
          const MAX_COMMENT_PAGES = 10;

          while (page <= MAX_COMMENT_PAGES) {
            const commentsRes = await fetch(`${baseCommentsUrl}?per_page=100&page=${page}`, {
              headers: ghHeaders,
            });
            if (!commentsRes.ok) {
              listOk = false;
              listStatus = commentsRes.status;
              break;
            }
            const pageComments = await commentsRes.json();
            if (!Array.isArray(pageComments) || pageComments.length === 0) break;
            existing = pageComments.find((c) => c.body && c.body.includes(marker)) || null;
            if (existing || pageComments.length < 100) break;
            page++;
          }

          if (listOk) {
            if (existing) {
              const patchRes = await fetch(`https://api.github.com/repos/${githubRepo}/issues/comments/${existing.id}`, {
                method: 'PATCH',
                headers: {
                  ...ghHeaders,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ body: markdownOutput }),
              });
              if (patchRes.ok) {
                console.log(`✓ Updated existing PR comment #${existing.id}`);
              } else {
                console.warn(`⚠️ Failed to update PR comment #${existing.id} (${patchRes.status})`);
              }
            } else {
              const postRes = await fetch(baseCommentsUrl, {
                method: 'POST',
                headers: {
                  ...ghHeaders,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ body: markdownOutput }),
              });
              if (postRes.ok) {
                console.log('✓ Created new PR comment');
              } else {
                console.warn(`⚠️ Failed to create PR comment (${postRes.status})`);
              }
            }
          } else {
            console.warn(`⚠️ Could not list PR comments (${listStatus})`);
          }
        } catch (commentErr) {
          console.warn('⚠️ Could not post PR comment:', commentErr.message);
        }
      }

      // Check fail-on-zombie rule
      if (failOnZombie && zombies.length > 0) {
        console.error(`\n❌ CI FAILURE: ${zombies.length} Zombie Flag(s) detected with --fail-on-zombie enabled!`);
        process.exit(1);
      }

      console.log('✅ FlagDrift CI Audit completed successfully.');
    } finally {
      if (tempDirToClean) {
        try {
          fs.rmSync(tempDirToClean, { recursive: true, force: true });
        } catch {
          // Ignore
        }
      }
    }
  } catch (err) {
    console.error(`\n❌ Error during FlagDrift execution:`, err.message);
    process.exit(1);
  }
}

main();

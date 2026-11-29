'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import { 
  FileCode, 
  Copy, 
  ExternalLink, 
  Play, 
  RefreshCw, 
  Code2,
  Trash2,
  Clock,
  Archive,
  Check,
  Search,
  Sparkles,
  Sliders
} from 'lucide-react';
import { CodeFlagReference, DriftScanResult, ScanHistoryEntry, splitGlobsOutsideBraces } from '@flagsight/core';

export type { CodeFlagReference, DriftScanResult };

interface FlagDriftTabProps {
  data: DriftScanResult | null;
  isLoading: boolean;
  onRunScan: (options?: { branch?: string; includeGlobs?: string[]; excludeGlobs?: string[] }) => void;
  targetPath: string;
  setTargetPath: (path: string) => void;
  staleDaysThreshold?: number;
  apiUrl?: string;
  selectedProject?: number | null;
  selectedEnv?: string | null;
  historyEntries?: ScanHistoryEntry[];
  onArchiveFeature?: (featureId: number, flagKey: string) => Promise<void> | void;
  onTagFeature?: (featureId: number, flagKey: string, tagLabel: string) => Promise<void> | void;
  permanentTagLabel?: string;
}

export const FlagDriftTab: React.FC<FlagDriftTabProps> = ({
  data,
  isLoading,
  onRunScan,
  targetPath,
  setTargetPath,
  staleDaysThreshold = 30,
  apiUrl = 'http://localhost:8000/api/v1',
  selectedProject = null,
  selectedEnv = null,
  historyEntries = [],
  onArchiveFeature,
  onTagFeature,
  permanentTagLabel = 'permanent',
}) => {
  const [filter, setFilter] = useState<'all' | 'zombies' | 'stale' | 'unused' | 'healthy' | 'dynamic'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [expandedLocations, setExpandedLocations] = useState<Record<string, boolean>>({});
  const [actionBusyKey, setActionBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archiveConfirmTarget, setArchiveConfirmTarget] = useState<{
    featureId: number;
    flagKey: string;
    rowKey: string;
  } | null>(null);
  const [showAllMatrix, setShowAllMatrix] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [branch, setBranch] = useState<string>('');
  const [includeGlobsInput, setIncludeGlobsInput] = useState<string>('');
  const [excludeGlobsInput, setExcludeGlobsInput] = useState<string>('');

  const handleTriggerScan = () => {
    const includeGlobs = splitGlobsOutsideBraces(includeGlobsInput);
    const excludeGlobs = splitGlobsOutsideBraces(excludeGlobsInput);

    onRunScan({
      branch: branch.trim() || undefined,
      includeGlobs: includeGlobs.length > 0 ? includeGlobs : undefined,
      excludeGlobs: excludeGlobs.length > 0 ? excludeGlobs : undefined,
    });
  };

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleCopySnippet = async (key: string, snippet: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(snippet);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = snippet;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      setCopiedKey(key);
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedKey(null);
        copyTimeoutRef.current = null;
      }, 2000);
    } catch (err) {
      console.warn('Failed to copy to clipboard:', err);
    }
  };

  const toggleLocationExpand = (key: string) => {
    setExpandedLocations((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const flagsmithBase = apiUrl.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
  const projId = selectedProject ?? '';
  const envId = selectedEnv || 'default';

  const summary = data?.summary || {
    totalCodeFlags: 0,
    totalFlagsmithFeatures: 0,
    zombieCount: 0,
    staleCount: 0,
    unusedCount: 0,
    healthyCount: 0,
    healthScore: 100,
    scannedFilesCount: 0,
  };

  const buildFeatureDeepLink = useCallback((featureId: number, backendUrl?: string) => {
    if (backendUrl) return backendUrl;
    if (!projId) return `${flagsmithBase}/projects`;
    return `${flagsmithBase}/project/${projId}/environment/${envId}/features?feature=${featureId}`;
  }, [projId, envId, flagsmithBase]);

  const deferredSearchQuery = useDeferredValue(searchQuery);

  // Compile unified items for the table with precomputed lowercase search haystack
  const allItems = useMemo(() => {
    const withHaystack = <T extends { flagKey: string; location: string; occurrences: CodeFlagReference[] }>(item: T) => ({
      ...item,
      _searchHaystack: [
        item.flagKey,
        item.location,
        ...item.occurrences.flatMap((o) => [o.filePath, String(o.lineNumber), o.lineContent]),
      ]
        .join('\0')
        .toLowerCase(),
    });

    return [
      ...(data?.zombies.map((z) =>
        withHaystack({
          flagKey: z.flagKey,
          featureId: null as number | null,
          type: 'zombie' as const,
          badge: 'Zombie Flag',
          badgeColor: 'bg-red-500/10 text-red-400 border-red-500/30',
          description: 'Referenced in code but deleted/missing in Flagsmith',
          location: z.occurrences[0] ? `${z.occurrences[0].filePath}:${z.occurrences[0].lineNumber}` : 'Unknown',
          occurrences: z.occurrences,
          cleanupSnippet: z.cleanupPatch || z.cleanupSnippet,
          hasAstPatch: Boolean(z.cleanupPatch),
          deepLinkUrl: null as string | null,
          ownerInfo: null as string | null,
          tags: [] as string[],
          isProtected: false,
        })
      ) || []),
      ...(data?.stales.map((s) =>
        withHaystack({
          flagKey: s.flagKey,
          featureId: s.featureId as number | null,
          type: 'stale' as const,
          badge: 'Stale Flag',
          badgeColor: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
          description: `Enabled for ${s.daysActive} days without modification`,
          location: s.occurrences[0] ? `${s.occurrences[0].filePath}:${s.occurrences[0].lineNumber}` : 'Unknown',
          occurrences: s.occurrences,
          cleanupSnippet: `// [FlagSight Cleanup] Remove permanently enabled flag "${s.flagKey}":\n// Found at: ${s.occurrences[0]?.filePath}:${s.occurrences[0]?.lineNumber}\n// Action: Promote feature branch and remove condition.`,
          hasAstPatch: false,
          deepLinkUrl: buildFeatureDeepLink(s.featureId, s.deepLinkUrl),
          ownerInfo: s.lastModifiedBy
            ? `Last modified by ${s.lastModifiedBy}${s.lastModifiedDate ? ` (${new Date(s.lastModifiedDate).toLocaleDateString()})` : ''}`
            : null,
          tags: s.tags || [],
          isProtected: false,
        })
      ) || []),
      ...(data?.unused.map((u) =>
        withHaystack({
          flagKey: u.flagKey,
          featureId: u.featureId as number | null,
          type: 'unused' as const,
          badge: 'Unused in Code',
          badgeColor: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
          description: 'Active in Flagsmith, but zero references exist in codebase',
          location: 'No code occurrences',
          occurrences: [] as CodeFlagReference[],
          cleanupSnippet: `// [FlagSight Cleanup] Flag "${u.flagKey}" is defined in Flagsmith but never wired in code.\n// Action: Delete from Flagsmith dashboard to clean up project config.`,
          hasAstPatch: false,
          deepLinkUrl: buildFeatureDeepLink(u.featureId, u.deepLinkUrl),
          ownerInfo: u.lastModifiedBy ? `Owner: ${u.lastModifiedBy}` : null,
          tags: u.tags || [],
          isProtected: Boolean(u.isProtected),
        })
      ) || []),
      ...(data?.healthy.map((h) =>
        withHaystack({
          flagKey: h.flagKey,
          featureId: h.featureId as number | null,
          type: 'healthy' as const,
          badge: h.isProtected ? 'Protected / Permanent' : 'Healthy Flag',
          badgeColor: h.isProtected
            ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30'
            : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
          description: h.isProtected
            ? `Excluded from stale penalties via protected/permanent tag (${h.type})`
            : `Actively toggled and verified in Flagsmith (${h.type})`,
          location: h.occurrences[0] ? `${h.occurrences[0].filePath}:${h.occurrences[0].lineNumber}` : 'Unknown',
          occurrences: h.occurrences,
          cleanupSnippet: `// Flag "${h.flagKey}" is active and healthy.`,
          hasAstPatch: false,
          deepLinkUrl: buildFeatureDeepLink(h.featureId),
          ownerInfo: h.lastModifiedBy ? `Modified by ${h.lastModifiedBy}` : null,
          tags: h.tags || [],
          isProtected: Boolean(h.isProtected),
        })
      ) || []),
    ];
  }, [data, buildFeatureDeepLink]);

  const filteredItems = useMemo(() => {
    const q = deferredSearchQuery ? deferredSearchQuery.toLowerCase() : '';
    return allItems.filter((item) => {
      if (filter !== 'all') {
        if (filter === 'zombies' && item.type !== 'zombie') return false;
        if (filter === 'stale' && item.type !== 'stale') return false;
        if (filter === 'unused' && item.type !== 'unused') return false;
        if (filter === 'healthy' && item.type !== 'healthy') return false;
      }
      return !q || item._searchHaystack.includes(q);
    });
  }, [allItems, filter, deferredSearchQuery]);

  const recentDriftHistory = useMemo(
    () => historyEntries.filter((h) => h.type === 'drift').slice(0, 6),
    [historyEntries]
  );

  return (
    <div className="space-y-6">
      {/* Metric KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Total Flags Scanned */}
        <div className="bg-slate-900 border border-slate-800 p-5 rounded-xl shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Total Code Flags</span>
            <FileCode className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl font-black text-white">{summary.totalCodeFlags}</span>
            <span className="text-[11px] text-slate-400">in {summary.scannedFilesCount} files</span>
          </div>
        </div>

        {/* Zombie Flags */}
        <div className="bg-slate-900 border border-red-500/20 p-5 rounded-xl shadow-sm relative overflow-hidden">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-red-400">Zombie Flags</span>
            <Trash2 className="h-4 w-4 text-red-400" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl font-black text-red-400">{summary.zombieCount}</span>
            <span className="text-[11px] text-red-400/80">missing in Flagsmith</span>
          </div>
        </div>

        {/* Stale Flags */}
        <div className="bg-slate-900 border border-amber-500/20 p-5 rounded-xl shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-amber-400">Stale Flags</span>
            <Clock className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl font-black text-amber-400">{summary.staleCount}</span>
            <span className="text-[11px] text-amber-400/80">&gt; {staleDaysThreshold} days 100% active</span>
          </div>
        </div>

        {/* Unused Flags */}
        <div className="bg-slate-900 border border-blue-500/20 p-5 rounded-xl shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-blue-400">Unused in Code</span>
            <Archive className="h-4 w-4 text-blue-400" />
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl font-black text-blue-400">{summary.unusedCount}</span>
            <span className="text-[11px] text-blue-400/80">0 occurrences found</span>
          </div>
        </div>

        {/* Overall Flag Health Score */}
        <div className="bg-slate-900 border border-emerald-500/25 p-5 rounded-xl shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-emerald-400">Flag Health Score</span>
            <Sparkles className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline space-x-2">
            <span className={`text-2xl font-black ${
              summary.healthScore >= 80 ? 'text-emerald-400' :
              summary.healthScore >= 50 ? 'text-amber-400' : 'text-red-400'
            }`}>
              {summary.healthScore}%
            </span>
            <span className="text-[11px] text-slate-400">
              {summary.healthScore >= 80 ? 'Optimal' : 'Debt Detected'}
            </span>
          </div>
        </div>
      </div>

      {/* Control Banner: Trigger Audit and Target Path */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <h3 className="font-bold text-white text-sm">Static Codebase Drift Audit</h3>
              <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700">
                fast-glob + Static Pattern Scanner
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Parses SDK methods (<code className="text-emerald-400">hasFeature</code>, <code className="text-emerald-400">getValue</code>, <code className="text-emerald-400">useFlags</code>, <code className="text-emerald-400">useFlagsmithOverride</code>) and compares with live Flagsmith definitions.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
            {/* Target Scan Directory Input */}
            <div className="relative">
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleTriggerScan();
                  }
                }}
                placeholder="Local path or GitHub URL (e.g. .)"
                title="Enter a local repository path or remote GitHub URL (https://github.com/org/repo)"
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 font-mono w-full sm:w-64"
              />
            </div>

            <button
              onClick={handleTriggerScan}
              disabled={isLoading}
              className="flex items-center justify-center space-x-2 bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2.5 rounded-lg text-xs font-semibold shadow-lg shadow-emerald-600/30 transition-all disabled:opacity-50 shrink-0"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  <span>Scanning Codebase...</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  <span>Run Code Drift Audit</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Scan Status Summary */}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
            <span className="flex items-center space-x-1.5">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>
                Audited <strong>{summary.scannedFilesCount}</strong> files in <code className="text-slate-300 font-mono">{targetPath || '.'}</code>: found <strong>{summary.totalCodeFlags}</strong> code flag reference{summary.totalCodeFlags === 1 ? '' : 's'}.
              </span>
            </span>
            {summary.totalCodeFlags === 0 && (
              <span className="text-amber-400/90 font-medium">
                (No Flagsmith flag invocations detected in this target. All {summary.totalFlagsmithFeatures} Flagsmith features classified as Unused in Code.)
              </span>
            )}
          </div>
        )}

        {/* Collapsible Advanced Scan Options (Branch & Globs) */}
        <div className="pt-2 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="text-slate-400 hover:text-white flex items-center space-x-1.5 text-xs font-medium transition-colors"
          >
            <Sliders className="h-3.5 w-3.5 text-emerald-400" />
            <span>{showAdvanced ? 'Hide Advanced Scan Options' : 'Advanced Scan Options (Branch & Globs)'}</span>
          </button>

          {showAdvanced && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">Git Branch (Optional)</label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="e.g. main, feat/v2"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white font-mono placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">Include Globs (comma-separated)</label>
                <input
                  type="text"
                  value={includeGlobsInput}
                  onChange={(e) => setIncludeGlobsInput(e.target.value)}
                  placeholder="e.g. src/**/*.{ts,tsx}, app/**/*.ts"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white font-mono placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">Exclude Globs (comma-separated)</label>
                <input
                  type="text"
                  value={excludeGlobsInput}
                  onChange={(e) => setExcludeGlobsInput(e.target.value)}
                  placeholder="e.g. **/*.test.*, dist/**"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white font-mono placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Recent Scan History Trend Strip */}
      {recentDriftHistory.length > 0 && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-2 text-xs text-slate-300">
            <Clock className="h-3.5 w-3.5 text-emerald-400" />
            <span className="font-semibold">Recent Health Score Trend:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {recentDriftHistory.map((h) => (
                <span
                  key={h.id}
                  title={`Scanned at ${new Date(h.timestamp).toLocaleString()} (Zombies: ${h.zombieCount ?? 0}, Stale: ${h.staleCount ?? 0})`}
                  className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300"
                >
                  {h.healthScore ?? 100}%
                </span>
              ))}
          </div>
        </div>
      )}

      {/* Remote Config Type & JSON Drift Warnings */}
      {data?.configDriftWarnings && data.configDriftWarnings.length > 0 && (
        <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-4 space-y-2">
          <div className="text-xs font-bold text-amber-300">
            Remote Config JSON &amp; Type Drift ({data.configDriftWarnings.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {data.configDriftWarnings.map((warn, idx) => (
              <div key={idx} className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5 text-[11px] space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-white">{warn.flagKey}</span>
                  <span className="text-amber-400 font-semibold">{warn.environmentName} ({warn.expectedType})</span>
                </div>
                <div className="text-slate-400">{warn.reason}</div>
                <div className="text-slate-500 font-mono text-[10px]">{warn.filePath}:{warn.lineNumber}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Cross-Environment Drift Matrix (Dev vs. Staging vs. Prod) */}
      {data?.crossEnvironmentMatrix && data.crossEnvironmentMatrix.length > 0 && (
        <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-900/80">
          <div className="px-4 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <span className="text-xs font-bold text-white">Cross-Environment Drift Matrix</span>
              {data.crossEnvironmentMatrix.length > 12 && (
                <button
                  onClick={() => setShowAllMatrix((prev) => !prev)}
                  className="text-[11px] text-cyan-400 hover:text-cyan-300 underline"
                >
                  {showAllMatrix ? 'Show fewer' : `Show all (${data.crossEnvironmentMatrix.length})`}
                </button>
              )}
            </div>
            <span className="text-[11px] text-slate-400">
              Forgotten Rollouts: <strong className="text-amber-400">{data.summary.forgottenRolloutCount ?? 0}</strong>
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] text-slate-300">
              <thead className="bg-slate-950/60 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 px-4">Flag</th>
                  {data.crossEnvironmentMatrix[0].environments.map((env) => (
                    <th key={env.environmentKey} className="py-2 px-3">{env.environmentName}</th>
                  ))}
                  <th className="py-2 px-4">Drift Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(showAllMatrix ? data.crossEnvironmentMatrix : data.crossEnvironmentMatrix.slice(0, 12)).map((row) => (
                  <tr key={row.flagKey} className="hover:bg-slate-800/30">
                    <td className="py-2 px-4 font-mono font-semibold text-white">{row.flagKey}</td>
                    {row.environments.map((cell) => {
                      const hasVal = cell.value !== null && cell.value !== undefined && cell.value !== '';
                      const rawStr = hasVal ? (typeof cell.value === 'string' ? cell.value : JSON.stringify(cell.value)) : '';
                      const shortVal = rawStr.length > 18 ? `${rawStr.slice(0, 16)}…` : rawStr;
                      return (
                        <td key={cell.environmentKey} className="py-2 px-3">
                          <div className="flex items-center space-x-1.5">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              cell.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-800 text-slate-400'
                            }`}>
                              {cell.enabled ? 'ON' : 'OFF'}
                            </span>
                            {hasVal && (
                              <span
                                title={rawStr}
                                className="font-mono text-[10px] text-slate-300 bg-slate-800/80 px-1.5 py-0.5 rounded border border-slate-700/60 truncate max-w-[110px]"
                              >
                                {shortVal}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="py-2 px-4">
                      {row.forgottenRollout ? (
                        <span className="text-amber-400 font-semibold">Forgotten Rollout ({row.daysSinceChange}d)</span>
                      ) : row.prodOnlyEnabled ? (
                        <span className="text-red-400 font-semibold">Prod-Only Enabled</span>
                      ) : (
                        <span className="text-slate-500">Aligned</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Inline Action Error Banner (e.g. 403 Permission Denied on Archive / Tag) */}
      {actionError && (
        <div className="bg-red-950/60 border border-red-500/40 rounded-xl px-4 py-3 flex items-center justify-between text-xs text-red-200">
          <span>{actionError}</span>
          <button
            onClick={() => setActionError(null)}
            className="text-red-300 hover:text-white underline ml-4 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Tabs and Search */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'all'
                ? 'bg-slate-800 text-white font-semibold'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            All Issues ({allItems.length})
          </button>
          <button
            onClick={() => setFilter('zombies')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'zombies'
                ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                : 'text-slate-400 hover:text-red-400'
            }`}
          >
            Zombies ({summary.zombieCount})
          </button>
          <button
            onClick={() => setFilter('stale')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'stale'
                ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                : 'text-slate-400 hover:text-amber-400'
            }`}
          >
            Stale Flags ({summary.staleCount})
          </button>
          <button
            onClick={() => setFilter('unused')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'unused'
                ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                : 'text-slate-400 hover:text-blue-400'
            }`}
          >
            Unused ({summary.unusedCount})
          </button>
          <button
            onClick={() => setFilter('healthy')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'healthy'
                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                : 'text-slate-400 hover:text-emerald-400'
            }`}
          >
            Healthy ({summary.healthyCount})
          </button>
          <button
            onClick={() => setFilter('dynamic')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === 'dynamic'
                ? 'bg-purple-500/20 text-purple-400 border border-purple-500/30'
                : 'text-slate-400 hover:text-purple-400'
            }`}
          >
            Dynamic References ({data?.dynamicReferences.length || 0})
          </button>
        </div>

        {filter !== 'dynamic' && (
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter flag key or file..."
              className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>
        )}
      </div>

      {/* Dynamic References Notice (Edge Case 2) */}
      {filter === 'dynamic' ? (
        <div className="space-y-4">
          <div className="bg-purple-950/30 border border-purple-500/30 rounded-xl p-4 text-xs text-purple-300">
            <div className="flex items-center space-x-2 font-semibold text-purple-200 mb-1">
              <Code2 className="h-4 w-4" />
              <span>Dynamic / Unresolvable References Detected</span>
            </div>
            <p className="leading-relaxed text-slate-300">
              Developers sometimes pass variable identifiers (e.g. <code className="text-purple-300">hasFeature(flagKey)</code> or <code className="text-purple-300">hasFeature(FLAGS.CHECKOUT)</code>) instead of string literals. FlagSight catalogs them below rather than throwing false-positive zombie errors.
            </p>
          </div>

          <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-900">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">Expression</th>
                  <th className="py-3 px-4">Pattern Type</th>
                  <th className="py-3 px-4">File Location</th>
                  <th className="py-3 px-4">Code Line</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {data?.dynamicReferences && data.dynamicReferences.length > 0 ? (
                  data.dynamicReferences.map((dyn, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-mono font-semibold text-purple-400">
                        {dyn.expression}
                      </td>
                      <td className="py-3 px-4 text-slate-400">
                        {dyn.patternType}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {dyn.filePath}:{dyn.lineNumber}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-400 truncate max-w-md">
                        {dyn.lineContent}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      No dynamic / unresolvable flag references found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Standard Issues Table */
        <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-900 shadow-xl">
          <table className="w-full text-left text-xs text-slate-300">
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">Feature Flag Key</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Details / Classification</th>
                <th className="py-3 px-4">Code Location</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    No matching flags found for the selected filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => {
                  const rowKey = `${item.type}-${item.flagKey}`;
                  return (
                  <tr key={rowKey} className="hover:bg-slate-800/40 transition-colors">
                    {/* Flag Name */}
                    <td className="py-3.5 px-4 font-mono font-bold text-white">
                      <div className="flex items-center space-x-2">
                        <span>{item.flagKey}</span>
                      </div>
                    </td>

                    {/* Badge */}
                    <td className="py-3.5 px-4">
                      <span className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border ${item.badgeColor}`}>
                        {item.badge}
                      </span>
                    </td>

                    {/* Details */}
                    <td className="py-3.5 px-4 text-slate-400 max-w-xs space-y-1">
                      <div>{item.description}</div>
                      {item.ownerInfo && (
                        <div className="text-[10px] text-slate-500 font-mono">{item.ownerInfo}</div>
                      )}
                      {item.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {item.tags.map((t) => (
                            <span key={t} className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>

                    {/* Location */}
                    <td className="py-3.5 px-4 font-mono text-[11px] text-slate-300">
                      {item.occurrences && item.occurrences.length > 0 ? (
                        <div className="space-y-1">
                          <div>
                            {item.occurrences[0].filePath}:{item.occurrences[0].lineNumber}
                          </div>
                          {item.occurrences.length > 1 && (
                            <div>
                              <button
                                onClick={() => toggleLocationExpand(rowKey)}
                                className="text-[10px] text-emerald-400 hover:underline"
                              >
                                {expandedLocations[rowKey]
                                  ? 'Hide extra locations'
                                  : `+ ${item.occurrences.length - 1} more location(s)`}
                              </button>
                              {expandedLocations[rowKey] && (
                                <div className="mt-1 space-y-0.5 pl-2 border-l border-slate-700 text-slate-400">
                                  {item.occurrences.slice(1).map((occ, oIdx) => (
                                    <div key={oIdx}>
                                      {occ.filePath}:{occ.lineNumber}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span>{item.location}</span>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                      {/* Copy Snippet / AST Patch Button */}
                      <button
                        onClick={() => handleCopySnippet(rowKey, item.cleanupSnippet)}
                        title={item.hasAstPatch ? 'Copy git apply AST Cleanup Patch' : 'Copy Cleanup Snippet'}
                        className="inline-flex items-center space-x-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 px-2.5 py-1.5 rounded-md border border-slate-700 transition-colors"
                      >
                        {copiedKey === rowKey ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            <span className="text-[11px] text-emerald-400 font-semibold">Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span className="text-[11px]">{item.hasAstPatch ? 'Copy Patch' : 'Copy Cleanup'}</span>
                          </>
                        )}
                      </button>

                      {/* One-click Tag Permanent (Stale) */}
                      {item.type === 'stale' && item.featureId && onTagFeature && (
                        <button
                          onClick={async () => {
                            setActionBusyKey(`tag-${rowKey}`);
                            setActionError(null);
                            try {
                              await onTagFeature(item.featureId!, item.flagKey, permanentTagLabel);
                            } catch (err: any) {
                              setActionError(
                                `Failed to tag "${item.flagKey}": ${err?.response?.data?.error || err?.message || 'Request failed'}`
                              );
                            } finally {
                              setActionBusyKey(null);
                            }
                          }}
                          disabled={actionBusyKey === `tag-${rowKey}`}
                          title={`Tag as ${permanentTagLabel} to exclude from Stale penalties`}
                          className="inline-flex items-center bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 px-2 py-1.5 rounded-md border border-cyan-500/30 text-[11px] transition-colors disabled:opacity-50"
                        >
                          {actionBusyKey === `tag-${rowKey}` ? 'Tagging...' : `Mark ${permanentTagLabel}`}
                        </button>
                      )}

                      {/* One-click Archive (Stale / Unused) */}
                      {(item.type === 'stale' || item.type === 'unused') && item.featureId && onArchiveFeature && (
                        <button
                          onClick={() => {
                            setActionError(null);
                            setArchiveConfirmTarget({
                              featureId: item.featureId!,
                              flagKey: item.flagKey,
                              rowKey,
                            });
                          }}
                          disabled={actionBusyKey === `arch-${rowKey}`}
                          title="Archive flag in Flagsmith"
                          className="inline-flex items-center bg-red-500/10 hover:bg-red-500/20 text-red-300 px-2 py-1.5 rounded-md border border-red-500/30 text-[11px] transition-colors disabled:opacity-50"
                        >
                          {actionBusyKey === `arch-${rowKey}` ? 'Archiving...' : 'Archive'}
                        </button>
                      )}

                      {/* Deep Link to Flagsmith */}
                      {item.deepLinkUrl && (
                        <a
                          href={item.deepLinkUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Open Flag in Flagsmith UI"
                          className="inline-flex items-center space-x-1 bg-slate-800 hover:bg-slate-700 text-slate-300 p-1.5 rounded-md border border-slate-700 transition-colors"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Archive Feature Confirmation Modal */}
      {archiveConfirmTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="archive-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h4 id="archive-confirm-title" className="text-sm font-bold text-white">
              Archive Feature in Flagsmith?
            </h4>
            <p className="text-xs text-slate-300 leading-relaxed">
              This will archive <code className="text-red-400 font-mono">{archiveConfirmTarget.flagKey}</code> in Flagsmith. Ensure any remaining code references are cleaned up before archiving.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setArchiveConfirmTarget(null)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = archiveConfirmTarget;
                  setArchiveConfirmTarget(null);
                  setActionBusyKey(`arch-${target.rowKey}`);
                  setActionError(null);
                  try {
                    await onArchiveFeature?.(target.featureId, target.flagKey);
                  } catch (err: any) {
                    setActionError(
                      `Failed to archive "${target.flagKey}": ${err?.response?.data?.error || err?.message || 'Request failed'}`
                    );
                  } finally {
                    setActionBusyKey(null);
                  }
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors"
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

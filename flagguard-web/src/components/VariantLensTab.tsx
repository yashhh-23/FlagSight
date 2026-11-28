'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { 
  Play, 
  RefreshCw, 
  Monitor, 
  Smartphone, 
  Tablet,
  ShieldAlert, 
  ShieldCheck, 
  AlertTriangle, 
  ChevronDown, 
  ChevronUp, 
  ExternalLink,
  Code2,
  Terminal,
  Image as ImageIcon
} from 'lucide-react';
import { ViolationDetail, VariantAuditReport, VariantLensScanResult, getFeatureVariants, buildOverrideUrl } from '@flagsight/core';

export type { ViolationDetail, VariantAuditReport, VariantLensScanResult };

export interface IdentitySimulationPayload {
  environmentKey: string;
  identifier: string;
  traits: Array<{ key: string; value: string | number | boolean }>;
  segmentName?: string;
}

interface VariantLensTabProps {
  targetAppUrl: string;
  setTargetAppUrl: (url: string) => void;
  features: Array<{
    id: number;
    name: string;
    type: string;
    initial_value?: any;
    multivariate_options?: Array<{
      string_value?: string;
      integer_value?: number;
      boolean_value?: boolean;
      default_percentage_allocation: number;
    }>;
  }>;
  selectedFeature: string;
  setSelectedFeature: (feature: string) => void;
  onRunAudit: (viewport?: 'desktop' | 'mobile' | 'tablet', simulation?: IdentitySimulationPayload) => void;
  isAuditing: boolean;
  auditResults: VariantLensScanResult | null;
  segments?: Array<{ id: number; name: string; description?: string; rules?: any[] }>;
  selectedEnv?: string | null;
  defaultSimulationIdentifier?: string;
}

export function deriveTraitsFromSegmentRules(rules?: any[]): string {
  if (!Array.isArray(rules) || rules.length === 0) return '';
  const pairs: string[] = [];
  const seen = new Set<string>();

  const isNumeric = (v: any) =>
    typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));

  const walk = (ruleList: any[]) => {
    for (const rule of ruleList) {
      if (!rule || rule.type === 'NONE') continue;
      if (Array.isArray(rule.conditions)) {
        for (const cond of rule.conditions) {
          const prop = typeof cond?.property === 'string' ? cond.property.trim() : '';
          const op = typeof cond?.operator === 'string' ? cond.operator.toUpperCase() : 'EQUAL';
          if (!prop || op.startsWith('NOT_') || op === 'IS_NOT_SET' || op === 'PERCENTAGE_SPLIT') continue;
          let val = cond.value ?? '';
          if (op === 'IS_SET') {
            val = 'true';
          } else if (op === 'GREATER_THAN' && isNumeric(val)) {
            val = String(Number(val) + 1);
          } else if (op === 'LESS_THAN' && isNumeric(val)) {
            val = String(Number(val) - 1);
          } else if (op === 'IN') {
            if (typeof val === 'string') {
              const trimmed = val.trim();
              if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                try {
                  const parsed = JSON.parse(trimmed);
                  if (Array.isArray(parsed) && parsed.length > 0) {
                    val = String(parsed[0]);
                  }
                } catch {
                  // Keep as string
                }
              } else if (trimmed.includes(',')) {
                val = trimmed.split(',')[0].trim();
              }
            } else if (Array.isArray(val) && val.length > 0) {
              val = String(val[0]);
            }
          }
          if (!seen.has(prop)) {
            seen.add(prop);
            pairs.push(`${prop}=${val}`);
          }
        }
      }
      if (Array.isArray(rule.rules)) {
        walk(rule.rules);
      }
    }
  };

  walk(rules);
  return pairs.join(', ');
}

export const VariantLensTab: React.FC<VariantLensTabProps> = ({
  targetAppUrl,
  setTargetAppUrl,
  features,
  selectedFeature,
  setSelectedFeature,
  onRunAudit,
  isAuditing,
  auditResults,
  segments = [],
  selectedEnv = null,
  defaultSimulationIdentifier = 'flagsight-simulator',
}) => {
  const [viewport, setViewport] = useState<'desktop' | 'mobile' | 'tablet'>('desktop');
  const [evaluationMode, setEvaluationMode] = useState<'flagsmith' | 'override'>(
    selectedEnv ? 'flagsmith' : 'override'
  );
  const [hasManualModeChoice, setHasManualModeChoice] = useState<boolean>(false);
  const [expandedVariants, setExpandedVariants] = useState<Record<string, boolean>>({});
  const [forceScreenshotMode, setForceScreenshotMode] = useState<Record<string, boolean | undefined>>({});
  const [selectedSegment, setSelectedSegment] = useState<string>('');
  const [simulationIdentifier, setSimulationIdentifier] = useState<string>('');
  const [traitInput, setTraitInput] = useState<string>('');
  const [isSimulationDismissed, setIsSimulationDismissed] = useState<boolean>(false);

  useEffect(() => {
    setIsSimulationDismissed(false);
  }, [selectedFeature]);

  useEffect(() => {
    if (!hasManualModeChoice) {
      setEvaluationMode(selectedEnv ? 'flagsmith' : 'override');
    }
  }, [selectedEnv, hasManualModeChoice]);

  const parseTraits = (raw: string): Array<{ key: string; value: string | number | boolean }> => {
    return raw
      .split(',')
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0) return null;
        const key = pair.slice(0, eqIdx).trim();
        const rawVal = pair.slice(eqIdx + 1).trim();
        let value: string | number | boolean = rawVal;
        if (rawVal === 'true') value = true;
        else if (rawVal === 'false') value = false;
        else if (rawVal !== '' && !Number.isNaN(Number(rawVal))) value = Number(rawVal);
        return { key, value };
      })
      .filter((t): t is { key: string; value: string | number | boolean } => Boolean(t));
  };

  // Determine variants for the selected feature using unified helper, or simulation variants when active
  const currentFeature = features.find((f) => f.name === selectedFeature);
  const featureVariants = getFeatureVariants(currentFeature);
  const isSimulation = Boolean(
    auditResults &&
      auditResults.featureKey === selectedFeature &&
      (auditResults.isSimulationResult ||
        auditResults.reports.some(
          (r) => r.variant === 'simulated_traits' || r.variant.startsWith('segment:')
        ))
  );
  const hasSimulationReports = !isSimulationDismissed && isSimulation;
  const variants = hasSimulationReports
    ? auditResults!.reports.map((r) => r.variant)
    : featureVariants;
  const controlVariant = variants[0];

  const toggleExpand = (variant: string) => {
    setExpandedVariants((prev) => ({ ...prev, [variant]: !prev[variant] }));
  };

  const toggleScreenshotMode = (variant: string, currentShowScreenshot: boolean) => {
    setForceScreenshotMode((prev) => ({ ...prev, [variant]: !currentShowScreenshot }));
  };

  // Pre-index audit reports by variant in O(V) for O(1) lookup per rendered card
  const reportsByVariant = useMemo(() => {
    const map = new Map<string, VariantAuditReport>();
    if (!auditResults || auditResults.featureKey !== selectedFeature) {
      return map;
    }
    if (isSimulation && isSimulationDismissed) {
      return map;
    }
    for (const r of auditResults.reports) {
      map.set(r.variant, r);
    }
    return map;
  }, [auditResults, selectedFeature, isSimulation, isSimulationDismissed]);

  const getReport = (variant: string): VariantAuditReport | undefined => {
    return reportsByVariant.get(variant);
  };

  return (
    <div className="space-y-6">
      {/* Control Configuration Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold text-white text-sm">VariantLens A11y & UI Matrix</h3>
              <span className="text-[10px] bg-purple-500/10 text-purple-400 border border-purple-500/20 px-2 py-0.5 rounded font-semibold">
                Playwright + axe-core
              </span>
              {selectedEnv && evaluationMode === 'flagsmith' && (
                <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded font-semibold">
                  Evaluated via Flagsmith Engine
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 max-w-2xl">
              {evaluationMode === 'flagsmith' && selectedEnv
                ? 'Evaluates your Flagsmith environment identities, traits, and segments via the Flags API, then audits baseline vs evaluated renders with Playwright + axe-core.'
                : 'Renders all multivariate feature variations simultaneously via direct override URLs. Automated Playwright Chromium scans detect color contrast, layout breaking, and WCAG violations.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {/* Evaluation Mode Toggle */}
            {selectedEnv && (
              <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setHasManualModeChoice(true);
                    setEvaluationMode('flagsmith');
                  }}
                  className={`px-2.5 py-1.5 rounded-md font-medium transition-colors ${
                    evaluationMode === 'flagsmith'
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 font-semibold shadow'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Flagsmith Identity
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHasManualModeChoice(true);
                    setEvaluationMode('override');
                  }}
                  className={`px-2.5 py-1.5 rounded-md font-medium transition-colors ${
                    evaluationMode === 'override'
                      ? 'bg-slate-800 text-white font-semibold shadow'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Direct Override
                </button>
              </div>
            )}

            {/* Viewport Toggle */}
            <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs">
              <button
                onClick={() => setViewport('desktop')}
                className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-md font-medium transition-colors ${
                  viewport === 'desktop'
                    ? 'bg-slate-800 text-white font-semibold shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                <span>Desktop</span>
              </button>
              <button
                onClick={() => setViewport('tablet')}
                className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-md font-medium transition-colors ${
                  viewport === 'tablet'
                    ? 'bg-slate-800 text-white font-semibold shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Tablet className="h-3.5 w-3.5" />
                <span>Tablet (768px)</span>
              </button>
              <button
                onClick={() => setViewport('mobile')}
                className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-md font-medium transition-colors ${
                  viewport === 'mobile'
                    ? 'bg-slate-800 text-white font-semibold shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>Mobile (375px)</span>
              </button>
            </div>

            {/* Run Audit Button */}
            <button
              onClick={() => {
                setIsSimulationDismissed(false);
                if (evaluationMode === 'flagsmith' && selectedEnv) {
                  const resolvedIdentifier =
                    simulationIdentifier.trim() ||
                    (selectedSegment ? `segment-${selectedSegment}` : defaultSimulationIdentifier);
                  onRunAudit(viewport, {
                    environmentKey: selectedEnv,
                    identifier: resolvedIdentifier,
                    traits: parseTraits(traitInput),
                    ...(selectedSegment ? { segmentName: selectedSegment } : {}),
                  });
                } else {
                  onRunAudit(viewport);
                }
              }}
              disabled={isAuditing || !selectedFeature}
              className="flex items-center space-x-2 bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2.5 rounded-lg text-xs font-semibold shadow-lg shadow-emerald-600/30 transition-all disabled:opacity-50"
            >
              {isAuditing ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin text-white" />
                  <span>Scanning Variants...</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  <span>Run A11y & Error Audit</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Dynamic Target App URL & Feature Selector */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Application URL
            </label>
            <input
              type="text"
              value={targetAppUrl}
              onChange={(e) => setTargetAppUrl(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
              placeholder="http://localhost:3001"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Selected Feature Flag
            </label>
            <select
              value={selectedFeature}
              onChange={(e) => setSelectedFeature(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              {features.length === 0 ? (
                <option value="">No features found</option>
              ) : (
                features.map((f) => (
                  <option key={f.id} value={f.name}>
                    {f.name} ({f.type})
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {/* Segment & Identity-Trait Multi-Flag Simulation */}
        {selectedEnv && (
          <div className="pt-3 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Target Segment (Optional)
              </label>
              <select
                value={selectedSegment}
                onChange={(e) => {
                  const segName = e.target.value;
                  setSelectedSegment(segName);
                  if (segName) {
                    const segObj = segments.find((s) => s.name === segName);
                    const derived = deriveTraitsFromSegmentRules(segObj?.rules);
                    if (derived) setTraitInput(derived);
                  }
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500"
              >
                <option value="">Custom Trait Simulation</option>
                {segments.map((seg) => (
                  <option key={seg.id} value={seg.name}>
                    Segment: {seg.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="variantlens-identity-input" className="block text-[11px] font-medium text-slate-400 mb-1">
                Identity Identifier (Optional)
              </label>
              <input
                id="variantlens-identity-input"
                type="text"
                value={simulationIdentifier}
                onChange={(e) => setSimulationIdentifier(e.target.value)}
                placeholder={selectedSegment ? `segment-${selectedSegment}` : defaultSimulationIdentifier}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-purple-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Mock Identity Traits (key=value, comma-separated)
              </label>
              <input
                type="text"
                value={traitInput}
                onChange={(e) => setTraitInput(e.target.value)}
                placeholder="e.g. plan=enterprise, beta=true"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-purple-500"
              />
            </div>
            <div>
              <button
                onClick={() => {
                  setIsSimulationDismissed(false);
                  const resolvedIdentifier =
                    simulationIdentifier.trim() ||
                    (selectedSegment ? `segment-${selectedSegment}` : defaultSimulationIdentifier);
                  onRunAudit(viewport, {
                    environmentKey: selectedEnv,
                    identifier: resolvedIdentifier,
                    traits: parseTraits(traitInput),
                    ...(selectedSegment ? { segmentName: selectedSegment } : {}),
                  });
                }}
                disabled={isAuditing || !selectedFeature}
                className="w-full flex items-center justify-center space-x-2 bg-purple-600/80 hover:bg-purple-500 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-all disabled:opacity-50"
              >
                <span>Simulate Combined Traits Audit</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Simulation Mode Indicator & Exit Banner */}
      {hasSimulationReports && (
        <div className="bg-purple-950/40 border border-purple-500/30 rounded-xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs shadow-lg">
          <div className="flex items-center space-x-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-purple-400 animate-pulse shrink-0" />
            <div>
              <span className="text-purple-200 font-semibold mr-1.5">Simulation Active:</span>
              <span className="text-slate-300">
                Viewing baseline vs simulated identity traits / segment.
              </span>
            </div>
          </div>
          <button
            onClick={() => setIsSimulationDismissed(true)}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white border border-slate-700 rounded-lg text-xs font-medium transition-colors shrink-0"
          >
            Exit Simulation (View Feature Variants)
          </button>
        </div>
      )}

      {/* Side-by-Side Live Variant Grid */}
      {!selectedFeature ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-200">No feature flag selected</p>
          <p className="text-xs text-slate-400">
            Select or create a feature flag in Flagsmith to preview variants and run VariantLens accessibility audits.
          </p>
        </div>
      ) : (
      <div className={`grid grid-cols-1 ${variants.length > 1 ? 'md:grid-cols-2' : ''} gap-6`}>
        {variants.map((variant) => {
          const report = getReport(variant);
          const isExpanded = Boolean(expandedVariants[variant]);
          const defaultScreenshot = Boolean(report?.iframeBlocked) || Boolean(report?.bundleTooLargeForUrl) || Boolean(hasSimulationReports && report?.screenshotBase64);
          const showScreenshot = forceScreenshotMode[variant] ?? defaultScreenshot;
          const overrideUrl =
            hasSimulationReports && report?.url
              ? report.url
              : buildOverrideUrl(targetAppUrl, selectedFeature, variant);

          return (
            <div
              key={variant}
              className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl flex flex-col transition-all"
            >
              {/* Variant Card Header */}
              <div className="bg-slate-950/90 px-5 py-3 border-b border-slate-800 flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <span className="text-xs font-bold text-white uppercase tracking-wider">
                    Variant: <span className="text-emerald-400 font-mono">{variant}</span>
                  </span>
                  {variant === controlVariant ? (
                    <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700">
                      Control
                    </span>
                  ) : (
                    <span className="text-[10px] bg-amber-500/10 text-amber-400 px-2 py-0.5 rounded border border-amber-500/30">
                      Variant
                    </span>
                  )}
                </div>

                {/* Audit Outcome Badge */}
                {report ? (
                  <div className="flex items-center space-x-2">
                    {report.viewport && (
                      <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700 flex items-center space-x-1">
                        {report.viewport === 'mobile' ? (
                          <>
                            <Smartphone className="h-3 w-3 text-cyan-400" />
                            <span>Mobile (375px)</span>
                          </>
                        ) : report.viewport === 'tablet' ? (
                          <>
                            <Tablet className="h-3 w-3 text-cyan-400" />
                            <span>Tablet (768px)</span>
                          </>
                        ) : (
                          <>
                            <Monitor className="h-3 w-3 text-cyan-400" />
                            <span>Desktop</span>
                          </>
                        )}
                      </span>
                    )}
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border flex items-center space-x-1 ${
                      report.passed
                        ? 'bg-emerald-950/80 text-emerald-400 border-emerald-500/40'
                        : 'bg-red-950/80 text-red-400 border-red-500/40'
                    }`}>
                      {report.passed ? (
                        <>
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>PASS ({report.score}%)</span>
                        </>
                      ) : (
                        <>
                          <ShieldAlert className="h-3.5 w-3.5" />
                          <span>FAIL ({report.score}%)</span>
                        </>
                      )}
                    </span>
                  </div>
                ) : (
                  <span className="text-[11px] text-slate-500">Audit Not Run</span>
                )}
              </div>

              {/* Viewport Window */}
              <div className="p-4 bg-slate-950/50 flex flex-col items-center justify-center border-b border-slate-800/80 relative">
                {/* Fallback Banner for Iframe Blocking or Bundle Too Large */}
                {report?.bundleTooLargeForUrl && (
                  <div className="w-full mb-3 bg-amber-950/40 border border-amber-500/30 text-amber-300 px-3 py-1.5 rounded-lg text-[11px] flex items-center justify-between">
                    <span>⚠️ Simulation bundle exceeds 4KB URL cap; displaying verified Playwright capture.</span>
                    <span className="font-semibold text-amber-400">Headless Screenshot</span>
                  </div>
                )}
                {report?.iframeBlocked && !report?.bundleTooLargeForUrl && (
                  <div className="w-full mb-3 bg-amber-950/40 border border-amber-500/30 text-amber-300 px-3 py-1.5 rounded-lg text-[11px] flex items-center justify-between">
                    <span>⚠️ External site blocks iframe embedding (X-Frame-Options / CSP).</span>
                    <span className="font-semibold text-amber-400">Showing Playwright Screenshot</span>
                  </div>
                )}

                {/* Viewport Frame */}
                <div
                  className={`bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow-inner transition-all duration-300 relative ${
                    viewport === 'mobile'
                      ? 'w-[375px] h-[580px]'
                      : viewport === 'tablet'
                        ? 'w-[768px] max-w-full h-[540px]'
                        : 'w-full h-[450px]'
                  }`}
                >
                  {showScreenshot && report?.screenshotBase64 ? (
                    // Playwright Screenshot Fallback
                    <div className="w-full h-full relative group">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={report.screenshotBase64}
                        alt={`Screenshot of variant ${variant}`}
                        className="w-full h-full object-cover object-top"
                      />
                      <div className="absolute top-2 right-2 bg-black/70 backdrop-blur-md text-[10px] text-slate-300 px-2 py-1 rounded border border-slate-700 flex items-center space-x-1">
                        <ImageIcon className="h-3 w-3 text-emerald-400" />
                        <span>Playwright Headless Capture</span>
                      </div>
                    </div>
                  ) : (
                    // Live Iframe
                    <iframe
                      src={overrideUrl}
                      className="w-full h-full border-0"
                      title={`Variant ${variant} Preview`}
                    />
                  )}
                </div>

                {/* Viewport Controls */}
                <div className="w-full flex items-center justify-between text-[11px] text-slate-500 mt-2 px-1">
                  <span className="font-mono truncate max-w-xs">{overrideUrl}</span>
                  <div className="flex items-center space-x-3">
                    {report?.screenshotBase64 && (
                      <button
                        onClick={() => toggleScreenshotMode(variant, Boolean(showScreenshot))}
                        className="text-slate-400 hover:text-white underline text-[10px]"
                      >
                        {showScreenshot ? 'Switch to Live Iframe' : 'View Headless Screenshot'}
                      </button>
                    )}
                    <a
                      href={overrideUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-slate-400 hover:text-white flex items-center space-x-1"
                    >
                      <span>Open tab</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              </div>

              {/* Audit Summary & Expandable Details Drawer */}
              {report ? (
                <div className="p-4 bg-slate-900 flex-1 flex flex-col justify-between">
                  <div>
                    {/* Severity Counter Badges */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-slate-400 mr-1">Status:</span>
                        {report.error && (
                          <span className="bg-red-500/20 text-red-400 border border-red-500/40 px-2 py-0.5 rounded text-[11px] font-bold">
                            Scan Error
                          </span>
                        )}
                        {report.uncaughtExceptions?.length > 0 && (
                          <span className="bg-red-500/20 text-red-400 border border-red-500/40 px-2 py-0.5 rounded text-[11px] font-semibold">
                            {report.uncaughtExceptions.length} Crash
                          </span>
                        )}
                        {report.consoleErrors?.length > 0 && (
                          <span className="bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded text-[11px] font-semibold">
                            {report.consoleErrors.length} Console Err
                          </span>
                        )}
                        {report.violationsGrouped.critical.length > 0 && (
                          <span className="bg-red-500/10 text-red-400 border border-red-500/30 px-2 py-0.5 rounded text-[11px] font-semibold">
                            {report.violationsGrouped.critical.length} Critical
                          </span>
                        )}
                        {report.violationsGrouped.serious.length > 0 && (
                          <span className="bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded text-[11px] font-semibold">
                            {report.violationsGrouped.serious.length} Serious
                          </span>
                        )}
                        {report.violationsGrouped.moderate.length > 0 && (
                          <span className="bg-slate-800 text-slate-300 border border-slate-700 px-2 py-0.5 rounded text-[11px]">
                            {report.violationsGrouped.moderate.length} Moderate
                          </span>
                        )}
                        {report.violationsGrouped.minor.length > 0 && (
                          <span className="bg-slate-800 text-slate-400 border border-slate-700 px-2 py-0.5 rounded text-[11px]">
                            {report.violationsGrouped.minor.length} Minor
                          </span>
                        )}
                        {report.totalViolations === 0 && !report.error && report.uncaughtExceptions?.length === 0 && (
                          <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded text-[11px] font-semibold">
                            0 Violations / Clean
                          </span>
                        )}
                      </div>

                      <button
                        onClick={() => toggleExpand(variant)}
                        className="text-xs text-slate-400 hover:text-white flex items-center space-x-1 font-medium transition-colors"
                      >
                        <span>{isExpanded ? 'Hide Details' : 'View A11y & Crash Details'}</span>
                        {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </button>
                    </div>

                    {/* Expandable Violations & Crash Details Drawer */}
                    {isExpanded && (
                      <div className="mt-3 space-y-3 pt-1">
                        {/* Audit execution failure error */}
                        {report.error && (
                          <div className="bg-red-950/40 border border-red-500/40 rounded-xl p-3 text-xs text-red-300 space-y-1">
                            <div className="font-bold flex items-center space-x-1.5 text-red-400">
                              <AlertTriangle className="h-4 w-4" />
                              <span>Audit Scan Error</span>
                            </div>
                            <p className="font-mono text-[11px]">{report.error}</p>
                          </div>
                        )}

                        {/* Uncaught runtime crashes */}
                        {report.uncaughtExceptions?.length > 0 && (
                          <div className="bg-red-950/30 border border-red-500/30 rounded-xl p-3 text-xs space-y-2">
                            <div className="font-bold flex items-center space-x-1.5 text-red-400">
                              <Terminal className="h-4 w-4" />
                              <span>Uncaught Runtime Exceptions ({report.uncaughtExceptions.length})</span>
                            </div>
                            {report.uncaughtExceptions.map((ex, exIdx) => (
                              <pre
                                key={exIdx}
                                className="bg-slate-950 text-red-300 p-2 rounded text-[11px] font-mono whitespace-pre-wrap border border-red-500/20"
                              >
                                {ex}
                              </pre>
                            ))}
                          </div>
                        )}

                        {/* Console errors */}
                        {report.consoleErrors?.length > 0 && (
                          <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-3 text-xs space-y-2">
                            <div className="font-bold flex items-center space-x-1.5 text-amber-400">
                              <Code2 className="h-4 w-4" />
                              <span>Console Errors ({report.consoleErrors.length})</span>
                            </div>
                            {report.consoleErrors.map((cErr, cIdx) => (
                              <pre
                                key={cIdx}
                                className="bg-slate-950 text-amber-300 p-2 rounded text-[11px] font-mono whitespace-pre-wrap border border-amber-500/20"
                              >
                                {cErr}
                              </pre>
                            ))}
                          </div>
                        )}

                        {/* A11y Violations */}
                        {report.totalViolations === 0 && !report.error && report.uncaughtExceptions?.length === 0 ? (
                          <p className="text-xs text-emerald-400 py-2">
                            ✓ No accessibility violations or runtime crashes found on this variant!
                          </p>
                        ) : report.totalViolations === 0 && (report.error || report.uncaughtExceptions?.length > 0) ? (
                          <p className="text-xs text-red-400 py-2">
                            ⚠️ Audit failed due to scan error or uncaught exceptions shown above.
                          </p>
                        ) : (
                          [
                            ...report.violationsGrouped.critical,
                            ...report.violationsGrouped.serious,
                            ...report.violationsGrouped.moderate,
                            ...report.violationsGrouped.minor,
                          ].map((violation, vIdx) => (
                            <div
                              key={vIdx}
                              className="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  violation.impact === 'critical' ? 'bg-red-500/20 text-red-400' :
                                  violation.impact === 'serious' ? 'bg-amber-500/20 text-amber-400' :
                                  violation.impact === 'moderate' ? 'bg-slate-800 text-slate-300' : 'bg-slate-800 text-slate-400'
                                }`}>
                                  {violation.impact} Impact
                                </span>
                                {violation.helpUrl && (
                                  <a
                                    href={violation.helpUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[10px] text-emerald-400 hover:underline flex items-center space-x-1"
                                  >
                                    <span>WCAG Guideline</span>
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              </div>

                              <p className="font-semibold text-slate-200">{violation.help}</p>
                              <p className="text-[11px] text-slate-400">{violation.description}</p>

                              {violation.failureSummary && (
                                <p className="text-[11px] text-red-400 font-mono bg-red-950/20 p-2 rounded border border-red-500/20">
                                  {violation.failureSummary}
                                </p>
                              )}

                              {violation.selectors.length > 0 && (
                                <div className="space-y-1 pt-1">
                                  <span className="text-[10px] font-medium text-slate-500">Target Elements:</span>
                                  {violation.selectors.map((sel, sIdx) => (
                                    <code
                                      key={sIdx}
                                      className="block bg-slate-900 text-emerald-400 px-2 py-1 rounded text-[11px] font-mono border border-slate-800 truncate"
                                    >
                                      {sel}
                                    </code>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-slate-900 text-center text-xs text-slate-500">
                  Click &ldquo;Run A11y &amp; Error Audit&rdquo; above to run automated Playwright axe-core checks on this variant.
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
};

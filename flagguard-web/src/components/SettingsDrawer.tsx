'use client';

import React, { useState, useEffect, useRef } from 'react';
import { X, Server, Key, Globe, CheckCircle2, AlertCircle, RefreshCw, Sliders } from 'lucide-react';

export interface SavedSettings {
  apiUrl: string;
  adminToken: string;
  backendUrl: string;
  targetAppUrl: string;
  staleDaysThreshold: number;
  flagguardApiKey?: string;
}

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  apiUrl: string;
  adminToken: string;
  backendUrl: string;
  targetAppUrl: string;
  staleDaysThreshold: number;
  flagguardApiKey?: string;
  onTestConnection: (draftSettings?: { apiUrl: string; adminToken: string; backendUrl: string; flagguardApiKey?: string }) => void;
  isTesting: boolean;
  connectionStatus: {
    tested: boolean;
    valid: boolean;
    message: string;
  };
  onClearConnectionStatus?: () => void;
  onSave: (settings?: SavedSettings) => void;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  isOpen,
  onClose,
  apiUrl,
  adminToken,
  backendUrl,
  targetAppUrl,
  staleDaysThreshold,
  flagguardApiKey = '',
  onTestConnection,
  isTesting,
  connectionStatus,
  onClearConnectionStatus,
  onSave,
}) => {
  // Local draft state isolates form inputs from active dashboard queries until 'Apply & Save' is clicked
  const [draftApiUrl, setDraftApiUrl] = useState(apiUrl);
  const [draftAdminToken, setDraftAdminToken] = useState(adminToken);
  const [draftBackendUrl, setDraftBackendUrl] = useState(backendUrl);
  const [draftTargetAppUrl, setDraftTargetAppUrl] = useState(targetAppUrl);
  const [draftStaleDays, setDraftStaleDays] = useState(String(staleDaysThreshold));
  const [draftFlagguardApiKey, setDraftFlagguardApiKey] = useState(flagguardApiKey);
  const drawerRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  const parseStaleDays = (raw: string): number => {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    const parsed = parseInt(trimmed, 10);
    if (Number.isNaN(parsed)) return staleDaysThreshold;
    return Math.max(0, Math.min(365, parsed));
  };

  // Sync draft state from active props and clear stale test banners only when drawer transitions from closed to open
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setDraftApiUrl(apiUrl);
      setDraftAdminToken(adminToken);
      setDraftBackendUrl(backendUrl);
      setDraftTargetAppUrl(targetAppUrl);
      setDraftStaleDays(String(staleDaysThreshold));
      setDraftFlagguardApiKey(flagguardApiKey);
      onClearConnectionStatus?.();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, apiUrl, adminToken, backendUrl, targetAppUrl, staleDaysThreshold, flagguardApiKey, onClearConnectionStatus]);

  const handleCancel = () => {
    setDraftApiUrl(apiUrl);
    setDraftAdminToken(adminToken);
    setDraftBackendUrl(backendUrl);
    setDraftTargetAppUrl(targetAppUrl);
    setDraftStaleDays(String(staleDaysThreshold));
    setDraftFlagguardApiKey(flagguardApiKey);
    onClearConnectionStatus?.();
    onClose();
  };

  // Handle Escape key to dismiss without saving
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, apiUrl, adminToken, backendUrl, targetAppUrl, staleDaysThreshold, onClose]);

  if (!isOpen) return null;

  const handleApply = () => {
    const clampedDays = parseStaleDays(draftStaleDays);
    const saved: SavedSettings = {
      apiUrl: draftApiUrl.trim(),
      adminToken: draftAdminToken.trim(),
      backendUrl: draftBackendUrl.trim(),
      targetAppUrl: draftTargetAppUrl.trim(),
      staleDaysThreshold: clampedDays,
      flagguardApiKey: draftFlagguardApiKey.trim(),
    };
    onSave(saved);
    onClose();
  };

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      handleCancel();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 overflow-hidden bg-slate-950/70 backdrop-blur-sm transition-opacity flex justify-end"
    >
      <div
        ref={drawerRef}
        className="w-full max-w-md bg-slate-900 border-l border-slate-800 h-full p-6 flex flex-col shadow-2xl overflow-y-auto"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-lg text-emerald-400">
              <Sliders className="h-5 w-5" />
            </div>
            <div>
              <h2 id="settings-drawer-title" className="text-base font-bold text-white">Runtime Settings</h2>
              <p className="text-xs text-slate-400">Dynamic Flagsmith connection & target parameters</p>
            </div>
          </div>
          <button
            onClick={handleCancel}
            aria-label="Close settings drawer"
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Fields */}
        <div className="flex-1 py-6 space-y-5 text-xs">
          {/* Flagsmith API URL */}
          <div className="space-y-1.5">
            <label htmlFor="settings-api-url" className="flex items-center space-x-1.5 font-medium text-slate-300">
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              <span>Flagsmith API URL</span>
            </label>
            <input
              id="settings-api-url"
              type="text"
              value={draftApiUrl}
              onChange={(e) => {
                setDraftApiUrl(e.target.value);
                onClearConnectionStatus?.();
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
              placeholder="http://localhost:8000/api/v1"
            />
            <p className="text-[11px] text-slate-500">
              Self-hosted Flagsmith API host (Management & Flags API).
            </p>
          </div>

          {/* Admin Token */}
          <div className="space-y-1.5">
            <label htmlFor="settings-admin-token" className="flex items-center space-x-1.5 font-medium text-slate-300">
              <Key className="h-3.5 w-3.5 text-amber-400" />
              <span>Flagsmith Admin / Master Token</span>
            </label>
            <input
              id="settings-admin-token"
              type="password"
              value={draftAdminToken}
              onChange={(e) => {
                setDraftAdminToken(e.target.value);
                onClearConnectionStatus?.();
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 font-mono"
              placeholder="Paste Flagsmith Organisation API Key or Token"
            />
            <p className="text-[11px] text-slate-500">
              Used by FlagGuard Engine to query features, environments, and multivariate configs.
            </p>
          </div>

          {/* Backend API Engine URL */}
          <div className="space-y-1.5">
            <label htmlFor="settings-backend-url" className="flex items-center space-x-1.5 font-medium text-slate-300">
              <Server className="h-3.5 w-3.5 text-cyan-400" />
              <span>FlagGuard API Engine URL</span>
            </label>
            <input
              id="settings-backend-url"
              type="text"
              value={draftBackendUrl}
              onChange={(e) => {
                setDraftBackendUrl(e.target.value);
                onClearConnectionStatus?.();
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
              placeholder="http://localhost:4000"
            />
            <p className="text-[11px] text-slate-500">
              Backend service powering AST Drift Scans and Playwright audits.
            </p>
          </div>

          {/* FlagGuard API Key */}
          <div className="space-y-1.5">
            <label htmlFor="settings-flagguard-api-key" className="flex items-center space-x-1.5 font-medium text-slate-300">
              <Key className="h-3.5 w-3.5 text-cyan-400" />
              <span>FlagGuard API Key (optional)</span>
            </label>
            <input
              id="settings-flagguard-api-key"
              type="password"
              value={draftFlagguardApiKey}
              onChange={(e) => {
                setDraftFlagguardApiKey(e.target.value);
                onClearConnectionStatus?.();
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 font-mono"
              placeholder="Matches FLAGGUARD_API_KEY on backend"
            />
          </div>

          {/* Target App URL for VariantLens */}
          <div className="space-y-1.5">
            <label htmlFor="settings-target-app-url" className="flex items-center space-x-1.5 font-medium text-slate-300">
              <Globe className="h-3.5 w-3.5 text-purple-400" />
              <span>Target App Base URL (VariantLens)</span>
            </label>
            <input
              id="settings-target-app-url"
              type="text"
              value={draftTargetAppUrl}
              onChange={(e) => setDraftTargetAppUrl(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
              placeholder="http://localhost:3001"
            />
            <p className="text-[11px] text-slate-500">
              URL of the application implementing Flagsmith flag overrides.
            </p>
          </div>

          {/* Stale Days Threshold */}
          <div className="space-y-1.5">
            <label htmlFor="settings-stale-days" className="font-medium text-slate-300">
              Stale Flags Threshold (Days)
            </label>
            <input
              id="settings-stale-days"
              type="number"
              min={0}
              max={365}
              value={draftStaleDays}
              onChange={(e) => setDraftStaleDays(e.target.value)}
              onBlur={() => setDraftStaleDays(String(parseStaleDays(draftStaleDays)))}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
            />
            <p className="text-[11px] text-slate-500">
              Flags 100% active older than this duration are flagged as technical debt. Set to 0 to audit new flags immediately.
            </p>
          </div>

          {/* Connection Test Box */}
          <div className="pt-2">
            <button
              onClick={() =>
                onTestConnection({
                  apiUrl: draftApiUrl.trim(),
                  adminToken: draftAdminToken.trim(),
                  backendUrl: draftBackendUrl.trim(),
                  flagguardApiKey: draftFlagguardApiKey.trim(),
                })
              }
              disabled={isTesting}
              className="w-full flex items-center justify-center space-x-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 py-2.5 rounded-lg font-medium transition-colors disabled:opacity-50"
            >
              {isTesting ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin text-emerald-400" />
                  <span>Testing Connection...</span>
                </>
              ) : (
                <>
                  <Server className="h-4 w-4 text-emerald-400" />
                  <span>Verify Flagsmith Connection</span>
                </>
              )}
            </button>

            {connectionStatus.tested && (
              <div
                className={`mt-3 p-3 rounded-lg border flex items-start space-x-2 ${
                  connectionStatus.valid
                    ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-950/40 border-red-500/30 text-red-300'
                }`}
              >
                {connectionStatus.valid ? (
                  <CheckCircle2 className="h-4 w-4 mt-0.5 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 mt-0.5 text-red-400 shrink-0" />
                )}
                <p className="text-[11px] leading-relaxed">{connectionStatus.message}</p>
              </div>
            )}
          </div>
        </div>

        {/* Drawer Footer */}
        <div className="border-t border-slate-800 pt-4 flex items-center justify-end space-x-3">
          <button
            onClick={handleCancel}
            className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white"
          >
            Cancel
          </button>
          <button
            onClick={handleApply}
            className="bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2 rounded-lg text-xs font-semibold shadow-md shadow-emerald-600/30 transition-all"
          >
            Save & Apply Settings
          </button>
        </div>
      </div>
    </div>
  );
};

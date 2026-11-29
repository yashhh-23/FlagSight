'use client';

import React from 'react';
import { ShieldCheck, Settings, RefreshCw, Layers, AlertCircle, Eye } from 'lucide-react';

interface TopBarProps {
  activeTab: 'drift' | 'lens';
  setActiveTab: (tab: 'drift' | 'lens') => void;
  organisations?: Array<{ id: number; name: string }>;
  selectedOrg?: number | null;
  setSelectedOrg?: (id: number | null) => void;
  projects: Array<{ id: number; name: string }>;
  selectedProject: number | null;
  setSelectedProject: (id: number) => void;
  environments: Array<{ id: number; name: string; api_key: string }>;
  selectedEnv: string | null;
  setSelectedEnv: (key: string) => void;
  onOpenSettings: () => void;
  isConnected: boolean;
  isLoading: boolean;
  onRefresh: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  setActiveTab,
  organisations = [],
  selectedOrg = null,
  setSelectedOrg,
  projects,
  selectedProject,
  setSelectedProject,
  environments,
  selectedEnv,
  setSelectedEnv,
  onOpenSettings,
  isConnected,
  isLoading,
  onRefresh,
}) => {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-800 bg-slate-950/85 backdrop-blur-md px-6 py-3">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Logo and Tagline */}
        <div className="flex items-center space-x-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 shadow-lg shadow-emerald-500/25 text-slate-950 font-bold">
            <ShieldCheck className="h-6 w-6 text-white" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-lg font-black tracking-tight text-white">FlagSight</span>
              <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-400 border border-emerald-500/20">
                Flagsmith Studio
              </span>
            </div>
            <p className="text-xs text-slate-400 font-medium">FlagDrift Guardian + VariantLens</p>
          </div>
        </div>

        {/* Dynamic Project & Environment Selectors */}
        <div className="flex items-center flex-wrap gap-2.5">
          {/* Dynamic Organisation Selector */}
          {organisations.length > 0 && (
            <div className="flex items-center space-x-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300">
              <label htmlFor="topbar-org-select" className="text-slate-400">Org:</label>
              <select
                id="topbar-org-select"
                aria-label="Select organisation"
                value={selectedOrg ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedOrg?.(val ? Number(val) : null);
                }}
                disabled={isLoading}
                className="bg-transparent text-white font-medium focus:outline-none cursor-pointer disabled:opacity-50"
              >
                <option value="" className="bg-slate-900 text-white">
                  All Orgs
                </option>
                {organisations.map((org) => (
                  <option key={org.id} value={org.id} className="bg-slate-900 text-white">
                    {org.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Dynamic Project Selector */}
          <div className="flex items-center space-x-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300">
            <label htmlFor="topbar-project-select" className="text-slate-400">Project:</label>
            <select
              id="topbar-project-select"
              aria-label="Select project"
              value={selectedProject || ''}
              onChange={(e) => setSelectedProject(Number(e.target.value))}
              disabled={isLoading || projects.length === 0}
              className="bg-transparent text-white font-medium focus:outline-none cursor-pointer disabled:opacity-50"
            >
              {projects.length === 0 ? (
                <option value="" key="no-projects">No projects</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id} className="bg-slate-900 text-white">
                    {p.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Dynamic Environment Selector */}
          <div className="flex items-center space-x-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300">
            <label htmlFor="topbar-env-select" className="text-slate-400">Environment:</label>
            <select
              id="topbar-env-select"
              aria-label="Select environment"
              value={selectedEnv || ''}
              onChange={(e) => setSelectedEnv(e.target.value)}
              disabled={isLoading || environments.length === 0}
              className="bg-transparent text-white font-medium focus:outline-none cursor-pointer disabled:opacity-50"
            >
              {environments.length === 0 ? (
                <option value="" key="no-environments">No environments</option>
              ) : (
                environments.map((env) => (
                  <option key={env.id} value={env.api_key} className="bg-slate-900 text-white">
                    {env.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Connection Status Badge */}
          <div className={`flex items-center space-x-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium border ${
            isConnected
              ? 'bg-emerald-950/60 text-emerald-400 border-emerald-800/60'
              : 'bg-amber-950/60 text-amber-400 border-amber-800/60'
          }`}>
            {isConnected ? (
              <>
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>Flagsmith Connected</span>
              </>
            ) : (
              <>
                <AlertCircle className="h-3.5 w-3.5" />
                <span>Config Required</span>
              </>
            )}
          </div>

          {/* Reload button */}
          <button
            onClick={onRefresh}
            disabled={isLoading}
            title="Refresh Flagsmith Data"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 border border-slate-800 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin text-emerald-400' : ''}`} />
          </button>

          {/* Settings Drawer Button */}
          <button
            onClick={onOpenSettings}
            className="flex items-center space-x-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border border-slate-700"
          >
            <Settings className="h-3.5 w-3.5 text-slate-300" />
            <span>Connection</span>
          </button>
        </div>
      </div>

      {/* Primary Tab Navigation */}
      <div className="mt-3.5 flex space-x-2 border-t border-slate-800/70 pt-2.5">
        <button
          onClick={() => setActiveTab('drift')}
          className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
            activeTab === 'drift'
              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900 border border-transparent'
          }`}
        >
          <Layers className="h-4 w-4" />
          <span>FlagDrift Guardian (Static Code Drift Audit)</span>
        </button>

        <button
          onClick={() => setActiveTab('lens')}
          className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
            activeTab === 'lens'
              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow-sm'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900 border border-transparent'
          }`}
        >
          <Eye className="h-4 w-4" />
          <span>VariantLens (A11y Matrix & Headless Audit)</span>
        </button>
      </div>
    </header>
  );
};

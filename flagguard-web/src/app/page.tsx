'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { TopBar } from '@/components/TopBar';
import { SettingsDrawer } from '@/components/SettingsDrawer';
import { FlagDriftTab } from '@/components/FlagDriftTab';
import { VariantLensTab, IdentitySimulationPayload } from '@/components/VariantLensTab';
import { DriftScanData, VariantLensScanResult, ScanHistoryEntry } from '@/types/flagsight';
import { getFeatureVariants } from '@/utils/featureUtils';
import { Sparkles, Server, ExternalLink, Eye, AlertCircle, X } from 'lucide-react';

const DEFAULT_FLAGSMITH_URL = process.env.NEXT_PUBLIC_FLAGSMITH_URL || 'http://localhost:8000/api/v1';
const DEFAULT_BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const DEFAULT_TARGET_APP_URL = process.env.NEXT_PUBLIC_DEMO_APP_URL || 'http://localhost:3001';

const getSafeExternalUrl = (rawUrl: string, stripApiV1 = false): string => {
  try {
    let clean = (rawUrl || '').trim();
    if (stripApiV1) {
      clean = clean.replace(/\/api\/v1\/?$/, '');
    }
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Return safe fallback
  }
  return '#';
};

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState<'drift' | 'lens'>('drift');

  // Connection & runtime config (SSR-safe defaults, hydrated in single client useEffect)
  const [apiUrl, setApiUrl] = useState<string>(DEFAULT_FLAGSMITH_URL);
  const [adminToken, setAdminToken] = useState<string>('');
  const [backendUrl, setBackendUrl] = useState<string>(DEFAULT_BACKEND_URL);
  const [targetAppUrl, setTargetAppUrl] = useState<string>(DEFAULT_TARGET_APP_URL);
  const [staleDaysThreshold, setStaleDaysThreshold] = useState<number>(30);
  const [isHydrated, setIsHydrated] = useState<boolean>(false);

  // Flagsmith metadata state
  const [organisations, setOrganisations] = useState<Array<{ id: number; name: string }>>([]);
  const [selectedOrg, setSelectedOrg] = useState<number | null>(null);
  const [projects, setProjects] = useState<Array<{ id: number; name: string }>>([]);
  const [selectedProject, setSelectedProject] = useState<number | null>(null);
  const [environments, setEnvironments] = useState<Array<{ id: number; name: string; api_key: string }>>([]);
  const [selectedEnv, setSelectedEnv] = useState<string | null>(null);
  const [features, setFeatures] = useState<any[]>([]);
  const [segments, setSegments] = useState<Array<{ id: number; name: string; description?: string; rules?: any[] }>>([]);
  const [selectedFeature, setSelectedFeature] = useState<string>('');

  // Status & Drawer state
  const [isConnected, setIsConnected] = useState(false);
  const [isLoadingMetadata, setIsLoadingMetadata] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [protectedTags, setProtectedTags] = useState<string[]>(['permanent', 'protected']);
  const [defaultSimIdentifier, setDefaultSimIdentifier] = useState<string>('flagsight-simulator');
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const [connectionStatus, setConnectionStatus] = useState<{
    tested: boolean;
    valid: boolean;
    message: string;
  }>({ tested: false, valid: false, message: '' });

  // Tab Data State
  const [driftData, setDriftData] = useState<DriftScanData | null>(null);
  const [isDriftLoading, setIsDriftLoading] = useState(false);
  const [driftError, setDriftError] = useState<string | null>(null);
  const [driftTargetPath, setDriftTargetPath] = useState('');
  const autoScanAttemptedKeyRef = useRef<string | null>(null);
  const lensEventSourceRef = useRef<EventSource | null>(null);
  const driftEventSourceRef = useRef<EventSource | null>(null);
  const lensAbortControllerRef = useRef<AbortController | null>(null);
  const driftAbortControllerRef = useRef<AbortController | null>(null);

  const [lensResults, setLensResults] = useState<VariantLensScanResult | null>(null);
  const [isLensAuditing, setIsLensAuditing] = useState(false);
  const [lensError, setLensError] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<ScanHistoryEntry[]>([]);

  // Helper headers for backend calls
  const getHeaders = useCallback(() => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const trimmedApiUrl = apiUrl.trim();
    if (trimmedApiUrl && trimmedApiUrl !== DEFAULT_FLAGSMITH_URL) {
      headers['x-flagsmith-api-url'] = trimmedApiUrl;
    }
    const trimmedToken = adminToken.trim();
    if (trimmedToken) {
      headers['x-flagsmith-admin-token'] = trimmedToken;
    }
    return headers;
  }, [apiUrl, adminToken]);

  // Hydrate all saved settings from localStorage once after mount (prevents SSR mismatch)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const savedToken = localStorage.getItem('FLAGSMITH_ADMIN_TOKEN');
      if (savedToken) setAdminToken(savedToken);

      const savedApiUrl = localStorage.getItem('FLAGSMITH_API_URL');
      if (savedApiUrl) setApiUrl(savedApiUrl);

      const savedBackendUrl = localStorage.getItem('FLAGGUARD_API_URL');
      if (savedBackendUrl) setBackendUrl(savedBackendUrl);

      const savedTargetUrl = localStorage.getItem('FLAGGUARD_TARGET_APP_URL');
      if (savedTargetUrl) setTargetAppUrl(savedTargetUrl);

      const savedStaleDays = localStorage.getItem('FLAGGUARD_STALE_DAYS');
      if (savedStaleDays && !isNaN(Number(savedStaleDays))) {
        setStaleDaysThreshold(Number(savedStaleDays));
      }
    }
    setIsHydrated(true);
  }, []);

  // Fetch projects, organisations, and server config defaults
  const fetchProjectsAndMetadata = useCallback(
    async (override?: {
      backendUrl?: string;
      apiUrl?: string;
      adminToken?: string;
      organisationId?: number | null;
      signal?: AbortSignal;
    }) => {
      setIsLoadingMetadata(true);
      const bUrl = override?.backendUrl ?? backendUrl;
      const aUrl = (override?.apiUrl ?? apiUrl).trim();
      const aToken = (override?.adminToken ?? adminToken).trim();
      const targetOrg = override && 'organisationId' in override ? override.organisationId : selectedOrg;
      const signal = override?.signal;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (aUrl && aUrl !== DEFAULT_FLAGSMITH_URL) {
        headers['x-flagsmith-api-url'] = aUrl;
      }
      if (aToken) {
        headers['x-flagsmith-admin-token'] = aToken;
      }

      try {
        const [orgsRes, projsRes, healthRes] = await Promise.allSettled([
          axios.get(`${bUrl}/api/flagsmith/organisations`, {
            headers,
            signal,
            timeout: 8000,
          }),
          axios.get(`${bUrl}/api/flagsmith/projects`, {
            headers,
            params: targetOrg ? { organisationId: targetOrg } : undefined,
            signal,
            timeout: 8000,
          }),
          axios.get(`${bUrl}/api/health`, {
            signal,
            timeout: 5000,
          }),
        ]);

        if (signal?.aborted) return;

        if (healthRes.status === 'fulfilled' && healthRes.value.data?.config) {
          const cfg = healthRes.value.data.config;
          if (Array.isArray(cfg.protectedTags) && cfg.protectedTags.length > 0) {
            setProtectedTags(cfg.protectedTags);
          }
          if (typeof cfg.defaultSimulationIdentifier === 'string' && cfg.defaultSimulationIdentifier.trim()) {
            setDefaultSimIdentifier(cfg.defaultSimulationIdentifier.trim());
          }
        }

        if (orgsRes.status === 'fulfilled' && Array.isArray(orgsRes.value.data)) {
          setOrganisations(orgsRes.value.data);
        }

        if (projsRes.status === 'fulfilled') {
          const projs = projsRes.value.data || [];
          setProjects(projs);
          setIsConnected(true);

          setSelectedProject((prev) => {
            if (prev && projs.some((p: any) => p.id === prev)) return prev;
            return projs[0]?.id ?? null;
          });
        } else {
          if (axios.isCancel(projsRes.reason) || signal?.aborted) return;
          throw projsRes.reason;
        }
      } catch (err: any) {
        if (axios.isCancel(err) || err?.name === 'AbortError' || signal?.aborted) return;
        console.warn('[Dashboard] Could not fetch projects:', err);
        setIsConnected(false);
      } finally {
        if (!signal?.aborted) {
          setIsLoadingMetadata(false);
        }
      }
    },
    [backendUrl, apiUrl, adminToken, selectedOrg]
  );

  // Save settings handler
  const handleSaveSettings = (savedSettings?: {
    apiUrl: string;
    adminToken: string;
    backendUrl: string;
    targetAppUrl: string;
    staleDaysThreshold: number;
  }) => {
    const finalApiUrl = savedSettings ? savedSettings.apiUrl : apiUrl;
    const finalAdminToken = savedSettings ? savedSettings.adminToken : adminToken;
    const finalBackendUrl = savedSettings ? savedSettings.backendUrl : backendUrl;
    const finalTargetAppUrl = savedSettings ? savedSettings.targetAppUrl : targetAppUrl;
    const finalStaleDays = savedSettings ? savedSettings.staleDaysThreshold : staleDaysThreshold;

    const connectionChanged =
      finalApiUrl !== apiUrl ||
      finalAdminToken !== adminToken ||
      finalBackendUrl !== backendUrl;

    if (savedSettings) {
      setApiUrl(finalApiUrl);
      setAdminToken(finalAdminToken);
      setBackendUrl(finalBackendUrl);
      setTargetAppUrl(finalTargetAppUrl);
      setStaleDaysThreshold(finalStaleDays);
    }

    if (typeof window !== 'undefined') {
      if (finalAdminToken.trim()) {
        localStorage.setItem('FLAGSMITH_ADMIN_TOKEN', finalAdminToken.trim());
      } else {
        localStorage.removeItem('FLAGSMITH_ADMIN_TOKEN');
      }
      localStorage.setItem('FLAGSMITH_API_URL', finalApiUrl);
      localStorage.setItem('FLAGGUARD_API_URL', finalBackendUrl);
      localStorage.setItem('FLAGGUARD_TARGET_APP_URL', finalTargetAppUrl);
      localStorage.setItem('FLAGGUARD_STALE_DAYS', String(finalStaleDays));
    }
    autoScanAttemptedKeyRef.current = null;
    if (!connectionChanged) {
      setRefreshNonce((n) => n + 1);
    }
  };

  // Test connection function (scoped to drawer only; does not mutate global isConnected)
  const handleTestConnection = async (draft?: { apiUrl: string; adminToken: string; backendUrl: string }) => {
    setIsTestingConnection(true);
    const targetBackend = draft ? draft.backendUrl : backendUrl;
    const testHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const targetApiUrl = (draft ? draft.apiUrl : apiUrl).trim();
    if (targetApiUrl && targetApiUrl !== DEFAULT_FLAGSMITH_URL) {
      testHeaders['x-flagsmith-api-url'] = targetApiUrl;
    }
    const targetToken = (draft ? draft.adminToken : adminToken).trim();
    if (targetToken) {
      testHeaders['x-flagsmith-admin-token'] = targetToken;
    }

    try {
      const res = await axios.get(`${targetBackend}/api/flagsmith/verify`, {
        headers: testHeaders,
        timeout: 8000,
      });
      setConnectionStatus({
        tested: true,
        valid: res.data.valid,
        message: res.data.message || 'Connected to Flagsmith successfully!',
      });
    } catch (err: any) {
      setConnectionStatus({
        tested: true,
        valid: false,
        message: err.response?.data?.error || err.message || 'Connection failed',
      });
    } finally {
      setIsTestingConnection(false);
    }
  };

  const cancelActiveStreamsAndPolls = useCallback(() => {
    driftEventSourceRef.current?.close();
    driftEventSourceRef.current = null;
    lensEventSourceRef.current?.close();
    lensEventSourceRef.current = null;
    driftAbortControllerRef.current?.abort();
    driftAbortControllerRef.current = null;
    lensAbortControllerRef.current?.abort();
    lensAbortControllerRef.current = null;
  }, []);

  // Project and environment selection handlers with stale state clearing
  const handleSelectOrg = (orgId: number | null) => {
    cancelActiveStreamsAndPolls();
    setSelectedOrg(orgId);
    setSelectedProject(null);
    setSelectedEnv(null);
    setSelectedFeature('');
    setEnvironments([]);
    setFeatures([]);
    setDriftData(null);
    setDriftError(null);
    setLensResults(null);
    setLensError(null);
    setHistoryEntries([]);
    setIsDriftLoading(false);
    setIsLensAuditing(false);
    autoScanAttemptedKeyRef.current = null;
  };

  const handleSelectProject = (id: number) => {
    cancelActiveStreamsAndPolls();
    setSelectedProject(id);
    setSelectedEnv(null);
    setSelectedFeature('');
    setEnvironments([]);
    setFeatures([]);
    setDriftData(null);
    setDriftError(null);
    setLensResults(null);
    setLensError(null);
    setHistoryEntries([]);
    setIsDriftLoading(false);
    setIsLensAuditing(false);
    autoScanAttemptedKeyRef.current = null;
  };

  const handleSelectEnv = (envKey: string) => {
    cancelActiveStreamsAndPolls();
    setSelectedEnv(envKey);
    setDriftData(null);
    setDriftError(null);
    setLensResults(null);
    setLensError(null);
    setIsDriftLoading(false);
    setIsLensAuditing(false);
    autoScanAttemptedKeyRef.current = null;
  };

  // Initial load & reactive reload when connection parameters, selected org, or refreshNonce change
  useEffect(() => {
    if (!isHydrated) return;
    const controller = new AbortController();
    fetchProjectsAndMetadata({ signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [isHydrated, fetchProjectsAndMetadata, refreshNonce]);

  // When project changes, fetch environments and features (with cancellation against rapid switching)
  useEffect(() => {
    if (!selectedProject) {
      setEnvironments([]);
      setSelectedEnv(null);
      setFeatures([]);
      setSegments([]);
      setSelectedFeature('');
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const fetchProjectDetails = async () => {
      try {
        // Fetch environments
        const envRes = await axios.get(`${backendUrl}/api/flagsmith/projects/${selectedProject}/environments`, {
          headers: getHeaders(),
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted) return;
        const envs = envRes.data || [];
        setEnvironments(envs);

        const preferredEnvName = (process.env.NEXT_PUBLIC_DEFAULT_ENV || 'development').toLowerCase();
        const defaultEnv = envs.find((e: any) => e.name.toLowerCase() === preferredEnvName) || envs[0];
        setSelectedEnv(defaultEnv ? defaultEnv.api_key : null);

        // Fetch features & segments
        const [featRes, segRes] = await Promise.all([
          axios.get(`${backendUrl}/api/flagsmith/projects/${selectedProject}/features`, {
            headers: getHeaders(),
            signal: controller.signal,
          }),
          axios
            .get(`${backendUrl}/api/flagsmith/projects/${selectedProject}/segments`, {
              headers: getHeaders(),
              signal: controller.signal,
            })
            .catch((segErr) => {
              if (axios.isCancel(segErr) || controller.signal.aborted) throw segErr;
              return { data: [] };
            }),
        ]);
        if (cancelled || controller.signal.aborted) return;

        const feats = featRes.data || [];
        setFeatures(feats);
        setSegments(Array.isArray(segRes.data) ? segRes.data : []);

        // Default feature selection (clear when project has no features)
        const multi = feats.find((f: any) => f.type === 'MULTIVARIATE');
        if (multi) {
          setSelectedFeature(multi.name);
        } else if (feats.length > 0) {
          setSelectedFeature(feats[0].name);
        } else {
          setSelectedFeature('');
        }
      } catch (err: any) {
        if (cancelled || axios.isCancel(err) || err?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        console.warn('[Dashboard] Failed to fetch project details:', err);
      }
    };

    fetchProjectDetails();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedProject, backendUrl, getHeaders]);

  // Clean up any active SSE connections and polling requests on unmount
  useEffect(() => {
    return () => {
      cancelActiveStreamsAndPolls();
    };
  }, [cancelActiveStreamsAndPolls]);

  const fetchScanHistory = useCallback(async (projId?: number | null) => {
    try {
      const res = await axios.get(`${backendUrl}/api/history`, {
        params: { projectId: projId ?? undefined, limit: 10 },
        timeout: 8000,
      });
      if (Array.isArray(res.data?.entries)) {
        setHistoryEntries(res.data.entries);
      }
    } catch {
      // Ignore history fetch errors if backend is still starting
    }
  }, [backendUrl]);

  // Run FlagDrift Codebase Audit via async job queue + SSE (with polling fallback)
  const handleRunDriftScan = useCallback(
    async (options?: { branch?: string; includeGlobs?: string[]; excludeGlobs?: string[] }) => {
      if (!selectedProject) return;
      driftEventSourceRef.current?.close();
      driftEventSourceRef.current = null;
      driftAbortControllerRef.current?.abort();
      const controller = new AbortController();
      driftAbortControllerRef.current = controller;

      setIsDriftLoading(true);
      setDriftError(null);

      try {
        const enqueueRes = await axios.post(
          `${backendUrl}/api/jobs/drift`,
          {
            projectId: selectedProject,
            environmentKey: selectedEnv,
            repoPathOrUrl: driftTargetPath,
            staleDaysThreshold,
            branch: options?.branch,
            includeGlobs: options?.includeGlobs,
            excludeGlobs: options?.excludeGlobs,
          },
          { headers: getHeaders(), timeout: 15000, signal: controller.signal }
        );
      if (controller.signal.aborted) return;
      const { jobId } = enqueueRes.data;

      await new Promise<void>((resolve, reject) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const es = new EventSource(`${backendUrl}/api/jobs/${jobId}/stream`);
        driftEventSourceRef.current = es;

        const onAbort = () => {
          es.close();
          if (driftEventSourceRef.current === es) {
            driftEventSourceRef.current = null;
          }
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });

        es.addEventListener('completed', (evt: MessageEvent) => {
          controller.signal.removeEventListener('abort', onAbort);
          if (controller.signal.aborted) {
            es.close();
            resolve();
            return;
          }
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.result) setDriftData(payload.result);
          } catch {
            // Ignore
          }
          es.close();
          driftEventSourceRef.current = null;
          resolve();
        });

        es.addEventListener('failed', (evt: MessageEvent) => {
          controller.signal.removeEventListener('abort', onAbort);
          if (controller.signal.aborted) {
            es.close();
            resolve();
            return;
          }
          let errMsg = 'Drift scan failed';
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.error) errMsg = payload.error;
          } catch {
            // Ignore
          }
          es.close();
          driftEventSourceRef.current = null;
          reject(new Error(errMsg));
        });

        es.onerror = async () => {
          es.close();
          driftEventSourceRef.current = null;
          for (let attempt = 0; attempt < 35; attempt++) {
            if (controller.signal.aborted) {
              resolve();
              return;
            }
            try {
              const pollRes = await axios.get(`${backendUrl}/api/jobs/${jobId}`, {
                timeout: 10000,
                signal: controller.signal,
              });
              if (controller.signal.aborted) {
                resolve();
                return;
              }
              if (pollRes.data?.status === 'completed' && pollRes.data?.result) {
                setDriftData(pollRes.data.result);
                controller.signal.removeEventListener('abort', onAbort);
                resolve();
                return;
              }
              if (pollRes.data?.status === 'failed') {
                controller.signal.removeEventListener('abort', onAbort);
                reject(new Error(pollRes.data.error || 'Drift scan failed'));
                return;
              }
            } catch (pollErr: any) {
              if (controller.signal.aborted) {
                resolve();
                return;
              }
              if (pollErr?.response?.status === 404) {
                controller.signal.removeEventListener('abort', onAbort);
                reject(new Error(`Job ${jobId} not found on server (404)`));
                return;
              }
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
          controller.signal.removeEventListener('abort', onAbort);
          if (!controller.signal.aborted) {
            reject(new Error('Lost SSE stream connection during Drift scan'));
          } else {
            resolve();
          }
        };
      });

      if (!controller.signal.aborted) {
        fetchScanHistory(selectedProject);
      }
    } catch (err: any) {
      if (!controller.signal.aborted) {
        setDriftError(`Drift scan failed: ${err.response?.data?.error || err.message}`);
      }
    } finally {
      if (driftAbortControllerRef.current === controller) {
        driftAbortControllerRef.current = null;
        setIsDriftLoading(false);
      }
    }
  }, [selectedProject, selectedEnv, driftTargetPath, staleDaysThreshold, backendUrl, getHeaders, fetchScanHistory]);

  // Trigger drift scan once per project/environment when loaded initially
  useEffect(() => {
    if (!selectedProject || !selectedEnv) return;
    fetchScanHistory(selectedProject);
    const scanKey = `${selectedProject}:${selectedEnv}`;
    if (autoScanAttemptedKeyRef.current === scanKey) return;

    if (!driftData && !isDriftLoading) {
      autoScanAttemptedKeyRef.current = scanKey;
      handleRunDriftScan();
    }
  }, [selectedProject, selectedEnv, driftData, isDriftLoading, handleRunDriftScan, fetchScanHistory]);

  // Run VariantLens A11y Audit via async job queue + live SSE streaming
  const handleRunLensAudit = async (
    auditViewport: 'desktop' | 'mobile' = 'desktop',
    identitySimulation?: IdentitySimulationPayload
  ) => {
    if (!selectedFeature) return;
    lensEventSourceRef.current?.close();
    lensEventSourceRef.current = null;
    lensAbortControllerRef.current?.abort();
    const controller = new AbortController();
    lensAbortControllerRef.current = controller;

    setIsLensAuditing(true);
    setLensError(null);

    const currentFeat = features.find((f) => f.name === selectedFeature);
    const variantsToScan = identitySimulation
      ? ['baseline', identitySimulation.segmentName ? `segment:${identitySimulation.segmentName}` : 'simulated_traits']
      : getFeatureVariants(currentFeat);

    try {
      const enqueueRes = await axios.post(
        `${backendUrl}/api/jobs/lens`,
        {
          targetUrl: targetAppUrl,
          featureKey: selectedFeature,
          variants: variantsToScan,
          viewport: auditViewport,
          ...(identitySimulation ? { identitySimulation } : {}),
        },
        { headers: getHeaders(), timeout: 15000, signal: controller.signal }
      );
      if (controller.signal.aborted) return;

      const { jobId } = enqueueRes.data;

      await new Promise<void>((resolve, reject) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const es = new EventSource(`${backendUrl}/api/jobs/${jobId}/stream`);
        lensEventSourceRef.current = es;
        const streamedReports: VariantLensScanResult['reports'] = [];

        const onAbort = () => {
          es.close();
          if (lensEventSourceRef.current === es) {
            lensEventSourceRef.current = null;
          }
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });

        es.addEventListener('variant_result', (evt: MessageEvent) => {
          if (controller.signal.aborted) return;
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.report) {
              streamedReports.push(payload.report);
              setLensResults({
                featureKey: selectedFeature,
                targetUrl: targetAppUrl,
                timestamp: new Date().toISOString(),
                reports: [...streamedReports],
                isSimulationResult: Boolean(identitySimulation),
              });
            }
          } catch {
            // Ignore malformed stream frame
          }
        });

        es.addEventListener('completed', (evt: MessageEvent) => {
          controller.signal.removeEventListener('abort', onAbort);
          if (controller.signal.aborted) {
            es.close();
            resolve();
            return;
          }
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.result) {
              setLensResults(payload.result);
            }
          } catch {
            // Ignore
          }
          es.close();
          lensEventSourceRef.current = null;
          resolve();
        });

        es.addEventListener('failed', (evt: MessageEvent) => {
          controller.signal.removeEventListener('abort', onAbort);
          if (controller.signal.aborted) {
            es.close();
            resolve();
            return;
          }
          let errMsg = 'VariantLens scan failed';
          try {
            const payload = JSON.parse(evt.data);
            if (payload?.error) errMsg = payload.error;
          } catch {
            // Ignore
          }
          es.close();
          lensEventSourceRef.current = null;
          reject(new Error(errMsg));
        });

        es.onerror = async () => {
          es.close();
          lensEventSourceRef.current = null;
          // Loop polling while job is still running/queued
          for (let attempt = 0; attempt < 45; attempt++) {
            if (controller.signal.aborted) {
              resolve();
              return;
            }
            try {
              const pollRes = await axios.get(`${backendUrl}/api/jobs/${jobId}`, {
                timeout: 10000,
                signal: controller.signal,
              });
              if (controller.signal.aborted) {
                resolve();
                return;
              }
              if (Array.isArray(pollRes.data?.partialReports) && pollRes.data.partialReports.length > 0) {
                setLensResults({
                  featureKey: selectedFeature,
                  targetUrl: targetAppUrl,
                  timestamp: new Date().toISOString(),
                  reports: pollRes.data.partialReports,
                  isSimulationResult: Boolean(identitySimulation),
                });
              }
              if (pollRes.data?.status === 'completed' && pollRes.data?.result) {
                setLensResults(pollRes.data.result);
                controller.signal.removeEventListener('abort', onAbort);
                resolve();
                return;
              }
              if (pollRes.data?.status === 'failed') {
                controller.signal.removeEventListener('abort', onAbort);
                reject(new Error(pollRes.data.error || 'VariantLens scan failed'));
                return;
              }
            } catch (pollErr: any) {
              if (controller.signal.aborted) {
                resolve();
                return;
              }
              if (pollErr?.response?.status === 404) {
                controller.signal.removeEventListener('abort', onAbort);
                reject(new Error(`Job ${jobId} not found on server (404)`));
                return;
              }
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
          controller.signal.removeEventListener('abort', onAbort);
          if (!controller.signal.aborted) {
            reject(new Error('Lost SSE stream connection during VariantLens audit'));
          } else {
            resolve();
          }
        };
      });

      if (!controller.signal.aborted) {
        fetchScanHistory(selectedProject);
      }
    } catch (err: any) {
      if (!controller.signal.aborted) {
        setLensError(`VariantLens audit failed: ${err.response?.data?.error || err.message}`);
      }
    } finally {
      if (lensAbortControllerRef.current === controller) {
        lensAbortControllerRef.current = null;
        setIsLensAuditing(false);
      }
    }
  };

  const safeFlagsmithUrl = getSafeExternalUrl(apiUrl, true);
  const safeTargetAppUrl = getSafeExternalUrl(targetAppUrl);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-emerald-500 selection:text-black">
      {/* Top Connection Bar */}
      <TopBar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        organisations={organisations}
        selectedOrg={selectedOrg}
        setSelectedOrg={handleSelectOrg}
        projects={projects}
        selectedProject={selectedProject}
        setSelectedProject={handleSelectProject}
        environments={environments}
        selectedEnv={selectedEnv}
        setSelectedEnv={handleSelectEnv}
        onOpenSettings={() => setIsSettingsOpen(true)}
        isConnected={isConnected}
        isLoading={isLoadingMetadata}
        onRefresh={() => setRefreshNonce((n) => n + 1)}
      />

      {/* Main View Area */}
      <main className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">
        {/* Banner with Direct External Shortcuts */}
        <section className="bg-gradient-to-r from-emerald-950/40 via-slate-900 to-slate-900 border border-emerald-500/20 rounded-2xl p-6 shadow-2xl relative overflow-hidden">
          <div className="absolute right-0 top-0 w-96 h-96 bg-emerald-500/5 rounded-full blur-3xl -mr-20 -mt-20 pointer-events-none" />

          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 relative z-10">
            <div className="space-y-2">
              <div className="inline-flex items-center space-x-2 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-full text-xs font-semibold text-emerald-400">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Track 03 • Open Source Track • Flagsmith Sponsor</span>
              </div>
              <h1 className="text-2xl md:text-3xl font-black tracking-tight text-white">
                FlagGuard Studio
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                Automated feature flag observability for Flagsmith. Catch inaccessible UI variants before rollout with VariantLens and eliminate zombie/stale flag debt with FlagDrift Guardian.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <a
                href={safeFlagsmithUrl}
                target={safeFlagsmithUrl !== '#' ? '_blank' : undefined}
                rel="noreferrer"
                className={`flex items-center space-x-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-lg shadow-emerald-600/30 transition-all ${safeFlagsmithUrl === '#' ? 'pointer-events-none opacity-50' : ''}`}
              >
                <Server className="h-4 w-4" />
                <span>Flagsmith Dashboard</span>
                <ExternalLink className="h-3.5 w-3.5 opacity-70" />
              </a>

              <a
                href={safeTargetAppUrl}
                target={safeTargetAppUrl !== '#' ? '_blank' : undefined}
                rel="noreferrer"
                className={`flex items-center space-x-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 px-4 py-2 rounded-xl text-xs font-bold transition-all ${safeTargetAppUrl === '#' ? 'pointer-events-none opacity-50' : ''}`}
              >
                <Eye className="h-4 w-4" />
                <span>
                  {(() => {
                    try {
                      return `Target App (${new URL(targetAppUrl).host})`;
                    } catch {
                      return 'Target App';
                    }
                  })()}
                </span>
                <ExternalLink className="h-3.5 w-3.5 opacity-70" />
              </a>
            </div>
          </div>
        </section>

        {/* Inline Error Banners */}
        {activeTab === 'drift' && driftError && (
          <div className="bg-red-950/50 border border-red-500/40 rounded-xl p-4 flex items-center justify-between gap-3 text-xs text-red-200">
            <div className="flex items-center space-x-2.5">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
              <span>{driftError}</span>
            </div>
            <button
              onClick={() => setDriftError(null)}
              aria-label="Dismiss drift error"
              className="text-red-300 hover:text-white p-1 rounded hover:bg-red-900/50 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {activeTab === 'lens' && lensError && (
          <div className="bg-red-950/50 border border-red-500/40 rounded-xl p-4 flex items-center justify-between gap-3 text-xs text-red-200">
            <div className="flex items-center space-x-2.5">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
              <span>{lensError}</span>
            </div>
            <button
              onClick={() => setLensError(null)}
              aria-label="Dismiss VariantLens error"
              className="text-red-300 hover:text-white p-1 rounded hover:bg-red-900/50 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Tab 1: FlagDrift Guardian */}
        {activeTab === 'drift' && (
          <FlagDriftTab
            data={driftData}
            isLoading={isDriftLoading}
            onRunScan={handleRunDriftScan}
            targetPath={driftTargetPath}
            setTargetPath={setDriftTargetPath}
            staleDaysThreshold={staleDaysThreshold}
            apiUrl={apiUrl}
            selectedProject={selectedProject}
            selectedEnv={selectedEnv}
            historyEntries={historyEntries}
            permanentTagLabel={protectedTags[0] || 'permanent'}
            onArchiveFeature={async (featureId) => {
              if (!selectedProject) return;
              await axios.post(
                `${backendUrl}/api/flagsmith/projects/${selectedProject}/features/${featureId}/archive`,
                {},
                { headers: getHeaders() }
              );
              await handleRunDriftScan();
            }}
            onTagFeature={async (featureId, _flagKey, tagLabel) => {
              if (!selectedProject) return;
              await axios.post(
                `${backendUrl}/api/flagsmith/projects/${selectedProject}/features/${featureId}/tags`,
                { tagLabel },
                { headers: getHeaders() }
              );
              await handleRunDriftScan();
            }}
          />
        )}

        {/* Tab 2: VariantLens Matrix */}
        {activeTab === 'lens' && (
          <VariantLensTab
            targetAppUrl={targetAppUrl}
            setTargetAppUrl={setTargetAppUrl}
            features={features}
            selectedFeature={selectedFeature}
            setSelectedFeature={setSelectedFeature}
            onRunAudit={handleRunLensAudit}
            isAuditing={isLensAuditing}
            auditResults={lensResults}
            segments={segments}
            selectedEnv={selectedEnv}
            defaultSimulationIdentifier={defaultSimIdentifier}
          />
        )}
      </main>

      {/* Settings Drawer */}
      <SettingsDrawer
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        apiUrl={apiUrl}
        setApiUrl={setApiUrl}
        adminToken={adminToken}
        setAdminToken={setAdminToken}
        backendUrl={backendUrl}
        setBackendUrl={setBackendUrl}
        targetAppUrl={targetAppUrl}
        setTargetAppUrl={setTargetAppUrl}
        staleDaysThreshold={staleDaysThreshold}
        setStaleDaysThreshold={setStaleDaysThreshold}
        onTestConnection={handleTestConnection}
        isTesting={isTestingConnection}
        connectionStatus={connectionStatus}
        onClearConnectionStatus={() => setConnectionStatus({ tested: false, valid: false, message: '' })}
        onSave={handleSaveSettings}
      />
    </div>
  );
}

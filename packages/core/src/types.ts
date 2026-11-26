export interface CodeFlagReference {
  flagKey: string;
  filePath: string;
  lineNumber: number;
  lineContent: string;
  patternType: string;
  expectedType?: 'json' | 'number';
}

export interface CrossEnvStateCell {
  environmentName: string;
  environmentKey: string;
  enabled: boolean;
  value: unknown;
  isProduction: boolean;
}

export interface CrossEnvFeatureRow {
  flagKey: string;
  featureId: number;
  environments: CrossEnvStateCell[];
  forgottenRollout: boolean;
  prodOnlyEnabled: boolean;
  daysSinceChange: number;
  lastModifiedBy?: string;
}

export interface ConfigDriftWarning {
  flagKey: string;
  expectedType: 'json' | 'number';
  environmentName: string;
  rawValue: unknown;
  reason: string;
  filePath: string;
  lineNumber: number;
}

export interface DynamicReference {
  expression: string;
  filePath: string;
  lineNumber: number;
  lineContent: string;
  patternType: string;
}

export interface ViolationDetail {
  id: string;
  impact: 'critical' | 'serious' | 'moderate' | 'minor' | null;
  description: string;
  help: string;
  helpUrl: string;
  selectors: string[];
  failureSummary?: string;
}

export interface VariantAuditReport {
  variant: string;
  url: string;
  passed: boolean;
  score: number;
  viewport?: 'desktop' | 'mobile';
  violationsGrouped: {
    critical: ViolationDetail[];
    serious: ViolationDetail[];
    moderate: ViolationDetail[];
    minor: ViolationDetail[];
  };
  totalViolations: number;
  consoleErrors: string[];
  uncaughtExceptions: string[];
  iframeBlocked: boolean;
  screenshotBase64: string | null;
  bundleTooLargeForUrl?: boolean;
  error?: string;
}

export interface VariantLensScanResult {
  featureKey: string;
  targetUrl: string;
  timestamp: string;
  reports: VariantAuditReport[];
  isSimulationResult?: boolean;
}

export interface DriftScanResult {
  summary: {
    totalCodeFlags: number;
    totalFlagsmithFeatures: number;
    zombieCount: number;
    staleCount: number;
    unusedCount: number;
    healthyCount: number;
    protectedCount?: number;
    forgottenRolloutCount?: number;
    configDriftCount?: number;
    healthScore: number;
    scannedFilesCount: number;
    timestamp: string;
  };
  zombies: Array<{
    flagKey: string;
    occurrences: CodeFlagReference[];
    cleanupSnippet: string;
    cleanupPatch?: string;
    status: 'zombie';
  }>;
  stales: Array<{
    flagKey: string;
    featureId: number;
    createdDate: string;
    lastModifiedDate?: string;
    lastModifiedBy?: string;
    daysActive: number;
    enabled: boolean;
    tags?: string[];
    occurrences: CodeFlagReference[];
    deepLinkUrl: string;
    status: 'stale';
  }>;
  unused: Array<{
    flagKey: string;
    featureId: number;
    type: string;
    createdDate: string;
    lastModifiedDate?: string;
    lastModifiedBy?: string;
    tags?: string[];
    isProtected?: boolean;
    deepLinkUrl: string;
    status: 'unused';
  }>;
  healthy: Array<{
    flagKey: string;
    featureId: number;
    type: string;
    tags?: string[];
    isProtected?: boolean;
    lastModifiedDate?: string;
    lastModifiedBy?: string;
    occurrences: CodeFlagReference[];
    status: 'healthy';
  }>;
  dynamicReferences: DynamicReference[];
  crossEnvironmentMatrix?: CrossEnvFeatureRow[];
  configDriftWarnings?: ConfigDriftWarning[];
}

export type DriftScanData = DriftScanResult;

export interface FeatureDefinitionLike {
  id: number;
  name: string;
  type: string;
  created_date: string;
  default_enabled?: boolean;
  lastModifiedDate?: string;
  lastModifiedBy?: string;
  resolvedTagLabels?: string[];
}

export interface LiveFlagStateLike {
  enabled: boolean;
  feature?: {
    name?: string;
  };
}

export interface ClassifyFlagsOptions {
  codeFlags: Map<string, CodeFlagReference[]>;
  featureMap: Map<string, FeatureDefinitionLike>;
  liveStateMap?: Map<string, LiveFlagStateLike>;
  staleDaysThreshold?: number;
  publicBaseUrl?: string;
  projectId?: string | number;
  environmentKey?: string;
  protectedTags?: string[];
}

export interface ClassifyFlagsResult {
  zombies: DriftScanResult['zombies'];
  stales: DriftScanResult['stales'];
  unused: DriftScanResult['unused'];
  healthy: DriftScanResult['healthy'];
}


export interface ScanHistoryEntry {
  id: string;
  timestamp: string;
  type: 'drift' | 'lens' | 'webhook';
  projectId?: string | number;
  featureKey?: string;
  healthScore?: number;
  zombieCount?: number;
  staleCount?: number;
  unusedCount?: number;
  healthyCount?: number;
  passedVariants?: number;
  totalVariants?: number;
  event?: string;
}

export interface AsyncJobRecord<T = unknown> {
  id: string;
  type: 'lens' | 'drift';
  status: 'queued' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
  progress: number;
  total: number;
  partialReports?: VariantAuditReport[];
  result?: T;
  error?: string;
}

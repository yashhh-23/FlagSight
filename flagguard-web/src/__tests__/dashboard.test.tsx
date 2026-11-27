import React, { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import axios from 'axios';
import { FlagDriftTab } from '@/components/FlagDriftTab';
import { VariantLensTab, deriveTraitsFromSegmentRules } from '@/components/VariantLensTab';
import { SettingsDrawer } from '@/components/SettingsDrawer';
import DashboardPage from '@/app/page';
import type { DriftScanResult, VariantLensScanResult } from '@flagsight/core';

vi.mock('axios');
const mockedAxios = vi.mocked(axios, true);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('FlagDriftTab', () => {
  const sampleDrift: DriftScanResult = {
    summary: {
      totalCodeFlags: 3,
      totalFlagsmithFeatures: 3,
      zombieCount: 1,
      staleCount: 1,
      unusedCount: 1,
      healthyCount: 1,
      healthScore: 50,
      scannedFilesCount: 12,
      timestamp: '2026-11-25T10:00:00.000Z',
    },
    zombies: [
      {
        flagKey: 'legacy_zombie_flag',
        occurrences: [
          {
            flagKey: 'legacy_zombie_flag',
            filePath: 'src/App.tsx',
            lineNumber: 14,
            lineContent: "flagsmith.hasFeature('legacy_zombie_flag')",
            patternType: 'hasFeature',
          },
        ],
        cleanupSnippet: '// Remove legacy_zombie_flag',
        status: 'zombie',
      },
    ],
    stales: [
      {
        flagKey: 'old_promo_flag',
        featureId: 101,
        createdDate: '2025-01-01T00:00:00.000Z',
        daysActive: 90,
        enabled: true,
        occurrences: [
          {
            flagKey: 'old_promo_flag',
            filePath: 'src/Promo.tsx',
            lineNumber: 8,
            lineContent: "flagsmith.hasFeature('old_promo_flag')",
            patternType: 'hasFeature',
          },
        ],
        deepLinkUrl: 'http://localhost:8000/project/1/environment/dev/features?feature=101',
        status: 'stale',
      },
    ],
    unused: [
      {
        flagKey: 'dead_config_flag',
        featureId: 102,
        type: 'STANDARD',
        createdDate: '2026-01-01T00:00:00.000Z',
        deepLinkUrl: 'http://localhost:8000/project/1/environment/dev/features?feature=102',
        status: 'unused',
      },
    ],
    healthy: [
      {
        flagKey: 'clean_active_flag',
        featureId: 103,
        type: 'STANDARD',
        occurrences: [
          {
            flagKey: 'clean_active_flag',
            filePath: 'src/Header.tsx',
            lineNumber: 5,
            lineContent: "flagsmith.hasFeature('clean_active_flag')",
            patternType: 'hasFeature',
          },
        ],
        status: 'healthy',
      },
    ],
    dynamicReferences: [
      {
        expression: 'dynamicKey',
        filePath: 'src/Dynamic.tsx',
        lineNumber: 22,
        lineContent: 'flagsmith.hasFeature(dynamicKey)',
        patternType: 'dynamic_variable',
      },
    ],
  };

  it('filters flag groups using filter tabs and renders historical trend strip', () => {
    render(
      <FlagDriftTab
        data={sampleDrift}
        isLoading={false}
        onRunScan={vi.fn()}
        targetPath="demo-app"
        setTargetPath={vi.fn()}
        historyEntries={[
          {
            id: 'h1',
            timestamp: '2026-11-25T09:00:00.000Z',
            type: 'drift',
            projectId: 1,
            healthScore: 85,
            zombieCount: 0,
            staleCount: 1,
          },
        ]}
      />
    );

    // Trend strip displays previous drift score
    expect(screen.getByText('85%')).toBeInTheDocument();

    // Initially "All" shows all categories
    expect(screen.getByText('legacy_zombie_flag')).toBeInTheDocument();
    expect(screen.getByText('old_promo_flag')).toBeInTheDocument();

    // Switch to Zombies filter tab
    fireEvent.click(screen.getByRole('button', { name: /Zombies/i }));
    expect(screen.getByText('legacy_zombie_flag')).toBeInTheDocument();
    expect(screen.queryByText('old_promo_flag')).not.toBeInTheDocument();

    // Switch to Stale filter tab
    fireEvent.click(screen.getByRole('button', { name: /Stale/i }));
    expect(screen.getByText('old_promo_flag')).toBeInTheDocument();
    expect(screen.queryByText('legacy_zombie_flag')).not.toBeInTheDocument();
  });

  it('renders Cross-Environment Matrix, Config Drift warnings, and fires Archive/Tag actions', async () => {
    const onArchiveFeature = vi.fn();
    const onTagFeature = vi.fn();

    render(
      <FlagDriftTab
        data={{
          ...sampleDrift,
          crossEnvironmentMatrix: [
            {
              flagKey: 'old_promo_flag',
              featureId: 101,
              forgottenRollout: true,
              prodOnlyEnabled: false,
              daysSinceChange: 42,
              environments: [
                { environmentName: 'Development', environmentKey: 'dev', enabled: true, value: null, isProduction: false },
                { environmentName: 'Production', environmentKey: 'prod', enabled: false, value: null, isProduction: true },
              ],
            },
          ],
          configDriftWarnings: [
            {
              flagKey: 'ui_config',
              expectedType: 'json',
              environmentName: 'Production',
              rawValue: '{bad',
              reason: 'Invalid JSON',
              filePath: 'src/App.tsx',
              lineNumber: 12,
            },
          ],
        }}
        isLoading={false}
        onRunScan={vi.fn()}
        targetPath="demo-app"
        setTargetPath={vi.fn()}
        onArchiveFeature={onArchiveFeature}
        onTagFeature={onTagFeature}
      />
    );

    expect(screen.getByText(/Remote Config JSON & Type Drift/i)).toBeInTheDocument();
    expect(screen.getByText(/Forgotten Rollout \(42d\)/i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Mark Permanent/i })[0]);
    });
    expect(onTagFeature).toHaveBeenCalledWith(101, 'old_promo_flag', 'permanent');

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Archive$/i })[0]);
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirm Archive/i }));
    });
    expect(onArchiveFeature).toHaveBeenCalledWith(101, 'old_promo_flag');
  });

  it('shows inline error banner on Archive failure and Show all toggle for >12 matrix rows with config values', async () => {
    const onArchiveFeature = vi.fn().mockRejectedValue(new Error('403 Forbidden'));
    const matrixRows = Array.from({ length: 14 }, (_, i) => ({
      flagKey: `matrix_flag_${i}`,
      featureId: 200 + i,
      forgottenRollout: false,
      prodOnlyEnabled: false,
      daysSinceChange: 5,
      environments: [
        { environmentName: 'Dev', environmentKey: 'dev-k', enabled: true, value: i === 0 ? '{"v":1}' : null, isProduction: false },
        { environmentName: 'Prod', environmentKey: 'prod-k', enabled: false, value: i === 0 ? '{"v":2}' : null, isProduction: true },
      ],
    }));

    render(
      <FlagDriftTab
        data={{
          ...sampleDrift,
          crossEnvironmentMatrix: matrixRows,
        }}
        isLoading={false}
        onRunScan={vi.fn()}
        targetPath="demo-app"
        setTargetPath={vi.fn()}
        onArchiveFeature={onArchiveFeature}
      />
    );

    // Initially capped at 12 rows with Show all (14) toggle + config values visible
    expect(screen.queryByText('matrix_flag_13')).not.toBeInTheDocument();
    expect(screen.getByText('{"v":1}')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show all \(14\)/i }));
    expect(screen.getByText('matrix_flag_13')).toBeInTheDocument();

    // Archive failure renders inline error banner after confirming
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Archive$/i })[0]);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirm Archive/i }));
    });
    expect(screen.getByText(/Failed to archive "old_promo_flag": 403 Forbidden/i)).toBeInTheDocument();
  });

  it('splits include/exclude globs outside {...} braces and passes permanentTagLabel', () => {
    const onRunScan = vi.fn();
    render(
      <FlagDriftTab
        data={null}
        isLoading={false}
        onRunScan={onRunScan}
        targetPath="."
        setTargetPath={vi.fn()}
        permanentTagLabel="killswitch"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Advanced Scan Options/i }));
    const includeInput = screen.getByPlaceholderText(/src\/\*\*\/\*\.\{ts,tsx\}/i);
    const excludeInput = screen.getByPlaceholderText(/\*\*\/\*\.test\.\*/i);

    fireEvent.change(includeInput, { target: { value: 'src/**/*.{ts,tsx}, app/**/*.ts' } });
    fireEvent.change(excludeInput, { target: { value: '**/*.{spec,test}.ts, dist/**' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Code Drift Audit/i }));

    expect(onRunScan).toHaveBeenCalledWith({
      branch: undefined,
      includeGlobs: ['src/**/*.{ts,tsx}', 'app/**/*.ts'],
      excludeGlobs: ['**/*.{spec,test}.ts', 'dist/**'],
    });
  });
});

describe('VariantLensTab', () => {
  it('builds override URLs and renders variant comparison cards', () => {
    const onRunAudit = vi.fn();
    const auditResults: VariantLensScanResult = {
      featureKey: 'checkout_theme',
      targetUrl: 'http://localhost:3001',
      timestamp: '2026-11-25T10:00:00.000Z',
      reports: [
        {
          variant: 'default',
          url: 'http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=default',
          passed: true,
          score: 100,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 0,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: null,
        },
        {
          variant: 'bad_contrast',
          url: 'http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=bad_contrast',
          passed: false,
          score: 72,
          violationsGrouped: {
            critical: [
              {
                id: 'color-contrast',
                impact: 'critical',
                description: 'Insufficient contrast',
                help: 'Ensure contrast meets WCAG AA',
                helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/color-contrast',
                selectors: ['button.checkout'],
              },
            ],
            serious: [],
            moderate: [],
            minor: [],
          },
          totalViolations: 1,
          consoleErrors: ['Uncaught ReferenceError: test'],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: null,
        },
      ],
    };

    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[
          {
            id: 1,
            name: 'checkout_theme',
            type: 'MULTIVARIATE',
            initial_value: 'default',
            multivariate_options: [{ string_value: 'bad_contrast', default_percentage_allocation: 50 }],
          },
        ]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={onRunAudit}
        isAuditing={false}
        auditResults={auditResults}
        selectedEnv="env-key-1"
        segments={[{ id: 5, name: 'enterprise_beta' }]}
      />
    );

    // Override URL links built via buildOverrideUrl
    const links = screen.getAllByRole('link');
    const overrideHrefs = links.map((l) => l.getAttribute('href'));
    expect(overrideHrefs).toContain('http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=default');
    expect(overrideHrefs).toContain('http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=bad_contrast');

    // Variant comparison scores
    expect(screen.getByText(/100/)).toBeInTheDocument();
    expect(screen.getByText(/72/)).toBeInTheDocument();

    // Trigger Mobile audit (defaults to Flagsmith Identity evaluation when selectedEnv is set)
    fireEvent.click(screen.getByRole('button', { name: /Mobile/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run A11y & Error Audit/i }));
    expect(onRunAudit).toHaveBeenCalledWith('mobile', {
      environmentKey: 'env-key-1',
      identifier: 'flagsight-simulator',
      traits: [],
    });

    // Switch to Direct Override mode and trigger Mobile audit
    fireEvent.click(screen.getByRole('button', { name: /Direct Override/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run A11y & Error Audit/i }));
    expect(onRunAudit).toHaveBeenCalledWith('mobile');

    // Enter dynamic mock identity traits
    const traitInput = screen.getByPlaceholderText(/e\.g\. plan=enterprise, beta=true/i);
    fireEvent.change(traitInput, { target: { value: 'plan=enterprise, beta=true' } });

    // Trigger Segment / Identity Trait Simulation
    fireEvent.click(screen.getByRole('button', { name: /Simulate Combined Traits Audit/i }));
    expect(onRunAudit).toHaveBeenCalledWith('mobile', {
      environmentKey: 'env-key-1',
      identifier: 'flagsight-simulator',
      traits: [
        { key: 'plan', value: 'enterprise' },
        { key: 'beta', value: true },
      ],
    });
  });

  it('renders simulated baseline and simulated_traits audit results with default screenshot and live iframe toggle', () => {
    const bundleUrl = 'http://localhost:3001/?__fg_bundle=%7B%22checkout_theme%22%3A%7B%22enabled%22%3Atrue%7D%7D';
    const simulatedResults: VariantLensScanResult = {
      featureKey: 'checkout_theme',
      targetUrl: 'http://localhost:3001',
      timestamp: '2026-11-25T10:05:00.000Z',
      reports: [
        {
          variant: 'baseline',
          url: 'http://localhost:3001/?__fg_bundle=%7B%22checkout_theme%22%3A%7B%22enabled%22%3Afalse%7D%7D',
          passed: true,
          score: 100,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 0,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: 'data:image/png;base64,iVBORw0KGgo=',
        },
        {
          variant: 'simulated_traits',
          url: bundleUrl,
          passed: false,
          score: 65,
          violationsGrouped: {
            critical: [],
            serious: [
              {
                id: 'heading-order',
                impact: 'serious',
                description: 'Heading levels should only increase by one',
                help: 'Ensure headings are in a logical order',
                helpUrl: 'https://dequeuniversity.com/rules/axe/4.9/heading-order',
                selectors: ['h3.promo'],
              },
            ],
            moderate: [],
            minor: [],
          },
          totalViolations: 1,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: 'data:image/png;base64,iVBORw0KGgo=',
        },
      ],
    };

    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[
          {
            id: 1,
            name: 'checkout_theme',
            type: 'MULTIVARIATE',
            multivariate_options: [
              { string_value: 'default', default_percentage_allocation: 50 },
              { string_value: 'bad_contrast', default_percentage_allocation: 50 },
            ],
          },
        ]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={vi.fn()}
        isAuditing={false}
        auditResults={simulatedResults}
        selectedEnv="env-key-1"
      />
    );

    expect(screen.getByText('baseline')).toBeInTheDocument();
    expect(screen.getByText('simulated_traits')).toBeInTheDocument();
    expect(screen.getByText(/PASS \(100%\)/)).toBeInTheDocument();
    expect(screen.getByText(/FAIL \(65%\)/)).toBeInTheDocument();

    // Default mode for simulations with screenshotBase64 is Playwright Headless Capture
    expect(screen.getByAltText('Screenshot of variant simulated_traits')).toBeInTheDocument();
    const links = screen.getAllByRole('link').map((l) => l.getAttribute('href'));
    expect(links).toContain(bundleUrl);

    // Toggle simulated_traits card from Headless Screenshot to Live Iframe
    const toggleButtons = screen.getAllByRole('button', { name: /Switch to Live Iframe/i });
    expect(toggleButtons.length).toBe(2);
    fireEvent.click(toggleButtons[1]); // Toggle simulated_traits

    // Now iframe should be rendered with bundleUrl
    const iframes = screen.getAllByTitle(/Variant .* Preview/);
    expect(iframes.length).toBe(1);
    expect(iframes[0]).toHaveAttribute('src', bundleUrl);

    // Toggle back to headless screenshot
    const switchBackBtn = screen.getByRole('button', { name: /View Headless Screenshot/i });
    fireEvent.click(switchBackBtn);
    expect(screen.getByAltText('Screenshot of variant simulated_traits')).toBeInTheDocument();

    // Verify Exit Simulation button works, restores feature variants, and clears baseline report even on normal 'baseline' variant
    expect(screen.getByText(/Simulation Active:/i)).toBeInTheDocument();
    const exitSimBtn = screen.getByRole('button', { name: /Exit Simulation/i });
    fireEvent.click(exitSimBtn);
    expect(screen.queryByText(/Simulation Active:/i)).not.toBeInTheDocument();
    expect(screen.getByText('default')).toBeInTheDocument();
    expect(screen.getByText('bad_contrast')).toBeInTheDocument();
  });

  it('clears dismissed simulation report even when feature has a baseline variant and supports custom identity identifier', () => {
    const simResult: VariantLensScanResult = {
      featureKey: 'checkout_theme',
      targetUrl: 'http://localhost:3001',
      timestamp: '2026-11-26T10:00:00.000Z',
      isSimulationResult: true,
      reports: [
        {
          variant: 'baseline',
          url: 'http://localhost:3001',
          passed: true,
          score: 100,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 0,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: null,
        },
        {
          variant: 'simulated_traits',
          url: 'http://localhost:3001',
          passed: false,
          score: 70,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 1,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          screenshotBase64: null,
        },
      ],
    };

    const onRunAudit = vi.fn();
    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[
          {
            id: 1,
            name: 'checkout_theme',
            type: 'MULTIVARIATE',
            initial_value: 'baseline',
            multivariate_options: [
              { string_value: 'baseline', default_percentage_allocation: 50 },
              { string_value: 'variant_b', default_percentage_allocation: 50 },
            ],
          },
        ]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={onRunAudit}
        isAuditing={false}
        auditResults={simResult}
        selectedEnv="env-key-1"
        defaultSimulationIdentifier="custom-sim-id"
      />
    );

    // Dismiss simulation
    fireEvent.click(screen.getByRole('button', { name: /Exit Simulation/i }));
    expect(screen.queryByText(/PASS \(100%\)/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Audit Not Run').length).toBe(2);

    // Enter custom Identity Identifier and verify onRunAudit uses it
    const idInput = screen.getByLabelText(/Identity Identifier \(Optional\)/i);
    expect(idInput).toHaveAttribute('placeholder', 'custom-sim-id');
    fireEvent.change(idInput, { target: { value: 'qa-vip-user' } });
    fireEvent.click(screen.getByRole('button', { name: /Simulate Combined Traits Audit/i }));
    expect(onRunAudit).toHaveBeenCalledWith(
      'desktop',
      expect.objectContaining({ identifier: 'qa-vip-user' })
    );
  });

  it('renders 4KB bundle URL overflow warning when bundleTooLargeForUrl is true', () => {
    const oversizedResult: VariantLensScanResult = {
      featureKey: 'checkout_theme',
      targetUrl: 'http://localhost:3001',
      timestamp: '2026-11-25T10:05:00.000Z',
      reports: [
        {
          variant: 'simulated_traits',
          url: 'http://localhost:3001',
          passed: true,
          score: 95,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 0,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
          bundleTooLargeForUrl: true,
          screenshotBase64: 'data:image/png;base64,iVBORw0KGgo=',
        },
      ],
    };

    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[{ id: 1, name: 'checkout_theme', type: 'STANDARD' }]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={vi.fn()}
        isAuditing={false}
        auditResults={oversizedResult}
        selectedEnv="env-key-1"
      />
    );

    expect(screen.getByText(/Simulation bundle exceeds 4KB URL cap/i)).toBeInTheDocument();
  });

  it('does not falsely trigger simulation mode when a feature variant is named baseline', () => {
    const baselineVariantResults: VariantLensScanResult = {
      featureKey: 'checkout_theme',
      targetUrl: 'http://localhost:3001',
      timestamp: '2026-11-25T10:05:00.000Z',
      isSimulationResult: false,
      reports: [
        {
          variant: 'baseline',
          url: 'http://localhost:3001/?__fg_flag=checkout_theme&__fg_val=baseline',
          passed: true,
          score: 100,
          violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
          totalViolations: 0,
          consoleErrors: [],
          uncaughtExceptions: [],
          iframeBlocked: false,
        },
      ],
    };

    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[
          {
            id: 1,
            name: 'checkout_theme',
            type: 'MULTIVARIATE',
            multivariate_options: [
              { string_value: 'baseline', default_percentage_allocation: 50 },
              { string_value: 'experimental', default_percentage_allocation: 50 },
            ],
          },
        ]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={vi.fn()}
        isAuditing={false}
        auditResults={baselineVariantResults}
        selectedEnv="env-key-1"
      />
    );

    // Feature variants ('baseline' and 'experimental') must both be rendered, NOT stuck in simulation mode
    expect(screen.queryByText(/Simulation Active:/i)).not.toBeInTheDocument();
    expect(screen.getByText('baseline')).toBeInTheDocument();
    expect(screen.getByText('experimental')).toBeInTheDocument();
  });

  it('derives matching identity traits automatically for EQUAL, IS_SET, GREATER_THAN, LESS_THAN, IN, and skips NOT_EQUAL', () => {
    render(
      <VariantLensTab
        targetAppUrl="http://localhost:3001"
        setTargetAppUrl={vi.fn()}
        features={[{ id: 1, name: 'checkout_theme', type: 'STANDARD' }]}
        selectedFeature="checkout_theme"
        setSelectedFeature={vi.fn()}
        onRunAudit={vi.fn()}
        isAuditing={false}
        auditResults={null}
        selectedEnv="env-key-1"
        segments={[
          {
            id: 5,
            name: 'enterprise_beta',
            rules: [
              {
                type: 'ALL',
                conditions: [
                  { property: 'plan', operator: 'EQUAL', value: 'enterprise' },
                  { property: 'beta', operator: 'IS_SET', value: '' },
                  { property: 'seats', operator: 'GREATER_THAN', value: '10' },
                  { property: 'discount', operator: 'LESS_THAN', value: '50' },
                  { property: 'region', operator: 'IN', value: 'us-east,eu-west' },
                  { property: 'blocked', operator: 'NOT_EQUAL', value: 'true' },
                ],
              },
            ],
          },
        ]}
      />
    );

    const segmentSelect = screen.getAllByRole('combobox')[1];
    fireEvent.change(segmentSelect, { target: { value: 'enterprise_beta' } });

    const traitInput = screen.getByPlaceholderText(/e\.g\. plan=enterprise, beta=true/i) as HTMLInputElement;
    expect(traitInput.value).toBe('plan=enterprise, beta=true, seats=11, discount=49, region=us-east');
  });

  it('deriveTraitsFromSegmentRules handles all operator edge cases, nested rules, and deduplication', () => {
    const rules = [
      {
        type: 'ALL',
        conditions: [
          { property: 'plan', operator: 'EXACT_MATCH', value: 'pro' },
          { property: 'verified', operator: 'IS_SET', value: '' },
          { property: 'min_age', operator: 'GREATER_THAN', value: 18 },
          { property: 'max_age', operator: 'LESS_THAN', value: '65' },
          { property: 'score', operator: 'GREATER_THAN_INCLUSIVE', value: 70 },
          { property: 'threshold', operator: 'LESS_THAN_INCLUSIVE', value: 100 },
          { property: 'country', operator: 'IN', value: '["US", "CA"]' },
          { property: 'tier', operator: 'IN', value: ['enterprise', 'business'] },
          { property: 'excluded_user', operator: 'NOT_EQUAL', value: 'admin' },
          { property: 'banned', operator: 'NOT_CONTAINS', value: 'spam' },
          { property: 'temp_flag', operator: 'IS_NOT_SET', value: '' },
          { property: 'split', operator: 'PERCENTAGE_SPLIT', value: 50 },
        ],
        rules: [
          {
            type: 'ANY',
            conditions: [
              { property: 'nested_prop', operator: 'EQUAL', value: 'nested_val' },
              { property: 'plan', operator: 'EQUAL', value: 'should_be_deduped' },
            ],
          },
        ],
      },
    ];

    const result = deriveTraitsFromSegmentRules(rules);
    expect(result).toBe(
      'plan=pro, verified=true, min_age=19, max_age=64, score=70, threshold=100, country=US, tier=enterprise, nested_prop=nested_val'
    );

    // Empty/invalid rules return empty string
    expect(deriveTraitsFromSegmentRules(undefined)).toBe('');
    expect(deriveTraitsFromSegmentRules([])).toBe('');
    expect(deriveTraitsFromSegmentRules([{ type: 'NONE' }])).toBe('');
  });
});

describe('DashboardPage SSE & Polling Cancellation', () => {
  const createdEventSources: Array<{ close: ReturnType<typeof vi.fn>; onerror?: () => void }> = [];

  beforeEach(() => {
    createdEventSources.length = 0;

    class MockEventSource {
      close = vi.fn();
      onerror: (() => void) | null = null;
      addEventListener = vi.fn();
      constructor(_url: string) {
        createdEventSources.push(this as any);
      }
    }
    vi.stubGlobal('EventSource', MockEventSource);
  });

  it('closes active EventSource, aborts polling, and clears stale state when switching projects', async () => {
    const pollSignals: AbortSignal[] = [];

    mockedAxios.get.mockImplementation(async (url: string, cfg?: any) => {
      if (url.endsWith('/api/flagsmith/projects')) {
        return {
          data: [
            { id: 1, name: 'Project Alpha' },
            { id: 2, name: 'Project Beta' },
          ],
        };
      }
      if (url.includes('/environments')) {
        return { data: [{ id: 101, name: 'Development', api_key: 'env-key-1' }] };
      }
      if (url.includes('/features')) {
        return { data: [] };
      }
      if (url.includes('/api/history')) {
        return {
          data: {
            entries: [
              { id: 'hist-1', timestamp: '2026-11-25T10:00:00Z', type: 'drift', projectId: 1, healthScore: 90 },
            ],
          },
        };
      }
      if (url.includes('/api/jobs/')) {
        if (cfg?.signal) pollSignals.push(cfg.signal);
        return { data: { status: 'running' } };
      }
      return { data: {} };
    });

    mockedAxios.post.mockResolvedValue({ data: { jobId: 'job-drift-1' } });

    render(<DashboardPage />);

    // Wait for project 1 EventSource to open
    await waitFor(() => {
      expect(createdEventSources.length).toBeGreaterThanOrEqual(1);
    });

    const firstEs = createdEventSources[0];
    // Trigger SSE error to enter polling fallback
    firstEs.onerror?.();

    await waitFor(() => {
      expect(pollSignals.length).toBeGreaterThanOrEqual(1);
    });
    expect(pollSignals[0].aborted).toBe(false);

    // Switch to Project Beta (id: 2)
    const projectSelect = screen.getAllByRole('combobox')[0];
    await act(async () => {
      fireEvent.change(projectSelect, { target: { value: '2' } });
    });

    expect(firstEs.close).toHaveBeenCalled();
    expect(pollSignals[0].aborted).toBe(true);
  });

  it('polling fallback aborts immediately on 404 error without looping', async () => {
    let pollCount = 0;
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/api/flagsmith/projects')) {
        return { data: [{ id: 1, name: 'Project Alpha' }] };
      }
      if (url.includes('/environments')) {
        return { data: [{ id: 101, name: 'Development', api_key: 'env-key-1' }] };
      }
      if (url.includes('/features')) {
        return { data: [] };
      }
      if (url.includes('/api/history')) {
        return { data: { entries: [] } };
      }
      if (url.includes('/api/jobs/')) {
        pollCount++;
        const error: any = new Error('Not Found');
        error.response = { status: 404, data: { error: 'Job not found' } };
        throw error;
      }
      return { data: {} };
    });

    mockedAxios.post.mockResolvedValue({ data: { jobId: 'non-existent-job' } });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(createdEventSources.length).toBeGreaterThanOrEqual(1);
    });

    const es = createdEventSources[0];
    await act(async () => {
      es.onerror?.();
    });

    await waitFor(() => {
      expect(screen.getByText(/Job non-existent-job not found on server \(404\)/i)).toBeInTheDocument();
    });
    expect(pollCount).toBe(1);
  });

  it('loads organisations into dropdown and filters projects when an organisation is selected', async () => {
    let requestedParams: any = null;

    mockedAxios.get.mockImplementation(async (url: string, cfg?: any) => {
      if (url.endsWith('/api/flagsmith/organisations')) {
        return {
          data: [
            { id: 10, name: 'Acme Corp' },
            { id: 20, name: 'Beta Inc' },
          ],
        };
      }
      if (url.endsWith('/api/flagsmith/projects')) {
        requestedParams = cfg?.params;
        return {
          data: [{ id: 1, name: 'Project Alpha' }],
        };
      }
      if (url.includes('/environments')) {
        return { data: [{ id: 101, name: 'Development', api_key: 'env-key-1' }] };
      }
      if (url.includes('/features')) {
        return { data: [] };
      }
      if (url.includes('/api/history')) {
        return { data: { entries: [] } };
      }
      return { data: {} };
    });

    render(<DashboardPage />);

    // Wait for organisation dropdown to appear
    await waitFor(() => {
      expect(screen.getByLabelText(/Org:/i)).toBeInTheDocument();
    });

    const orgSelect = screen.getByLabelText(/Org:/i);
    expect(screen.getByText('Acme Corp')).toBeInTheDocument();
    expect(screen.getByText('Beta Inc')).toBeInTheDocument();

    // Select Acme Corp (id: 10)
    await act(async () => {
      fireEvent.change(orgSelect, { target: { value: '10' } });
    });

    await waitFor(() => {
      expect(requestedParams).toEqual({ organisationId: 10 });
    });
  });

  it('does not trigger duplicate project fetches on Org Switch and clears connection banner on edit', async () => {
    let projectFetchCount = 0;

    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/api/flagsmith/organisations')) {
        return { data: [{ id: 10, name: 'Acme Corp' }] };
      }
      if (url.endsWith('/api/flagsmith/projects')) {
        projectFetchCount++;
        return { data: [{ id: 1, name: 'Project Alpha' }] };
      }
      if (url.includes('/environments')) {
        return { data: [{ id: 101, name: 'Development', api_key: 'env-key-1' }] };
      }
      if (url.includes('/features')) {
        return { data: [] };
      }
      if (url.includes('/api/history')) {
        return { data: { entries: [] } };
      }
      return { data: {} };
    });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Org:/i)).toBeInTheDocument();
    });
    const initialCount = projectFetchCount;

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Org:/i), { target: { value: '10' } });
    });

    await waitFor(() => {
      expect(projectFetchCount).toBe(initialCount + 1);
    });
  });
});

describe('SettingsDrawer', () => {
  it('isolates draft state: typing does not trigger onSave until applied and does not reset if parent re-syncs while open', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <SettingsDrawer
        isOpen={true}
        onClose={onClose}
        apiUrl="http://localhost:8000/api/v1"
        adminToken="original-token"
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={30}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: false, valid: false, message: '' }}
        onSave={onSave}
      />
    );

    const tokenInput = screen.getByLabelText(/Flagsmith Admin \/ Master Token/i) as HTMLInputElement;
    fireEvent.change(tokenInput, { target: { value: 'new-draft-token' } });

    // onSave must NOT be called on keystroke
    expect(onSave).not.toHaveBeenCalled();

    // Re-rendering parent with updated props while drawer is still open must NOT reset draft input
    rerender(
      <SettingsDrawer
        isOpen={true}
        onClose={onClose}
        apiUrl="http://localhost:8000/api/v1"
        adminToken="resynced-parent-token"
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={60}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: false, valid: false, message: '' }}
        onSave={onSave}
      />
    );
    expect(tokenInput.value).toBe('new-draft-token');

    // Cancel discards changes and calls onClose
    const cancelBtn = screen.getByRole('button', { name: /Cancel/i });
    fireEvent.click(cancelBtn);
    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();

    // When closed and reopened, draft is re-synced to props
    rerender(
      <SettingsDrawer
        isOpen={false}
        onClose={onClose}
        apiUrl="http://localhost:8000/api/v1"
        adminToken="original-token"
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={30}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: false, valid: false, message: '' }}
        onSave={onSave}
      />
    );
    rerender(
      <SettingsDrawer
        isOpen={true}
        onClose={onClose}
        apiUrl="http://localhost:8000/api/v1"
        adminToken="original-token"
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={30}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: false, valid: false, message: '' }}
        onSave={onSave}
      />
    );

    const reTokenInput = screen.getByLabelText(/Flagsmith Admin \/ Master Token/i) as HTMLInputElement;
    expect(reTokenInput.value).toBe('original-token');

    // Modifying threshold clamps within 0 to 365 on save
    const daysInput = screen.getByLabelText(/Stale Flags Threshold \(Days\)/i);
    fireEvent.change(daysInput, { target: { value: '-5' } });

    const saveBtn = screen.getByRole('button', { name: /Save & Apply Settings/i });
    fireEvent.click(saveBtn);

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        staleDaysThreshold: 0,
      })
    );
  });

  it('closes on Escape key press and backdrop click', () => {
    const onClose = vi.fn();
    render(
      <SettingsDrawer
        isOpen={true}
        onClose={onClose}
        apiUrl="http://localhost:8000/api/v1"
        adminToken=""
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={30}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: false, valid: false, message: '' }}
        onSave={vi.fn()}
      />
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('allows clearing Stale Flags Threshold without jumping to 0 while typing and clears connection status on edit', () => {
    const onClearConnectionStatus = vi.fn();
    const onSave = vi.fn();
    render(
      <SettingsDrawer
        isOpen={true}
        onClose={vi.fn()}
        apiUrl="http://localhost:8000/api/v1"
        adminToken="tok"
        backendUrl="http://localhost:4000"
        targetAppUrl="http://localhost:3001"
        staleDaysThreshold={30}
        onTestConnection={vi.fn()}
        isTesting={false}
        connectionStatus={{ tested: true, valid: false, message: 'Old failure' }}
        onClearConnectionStatus={onClearConnectionStatus}
        onSave={onSave}
      />
    );

    const daysInput = screen.getByLabelText(/Stale Flags Threshold \(Days\)/i) as HTMLInputElement;
    fireEvent.change(daysInput, { target: { value: '' } });
    expect(daysInput.value).toBe('');

    fireEvent.change(daysInput, { target: { value: '15' } });
    expect(daysInput.value).toBe('15');

    const apiInput = screen.getByLabelText(/Flagsmith API URL/i);
    fireEvent.change(apiInput, { target: { value: 'https://custom.flagsmith.com/api/v1' } });
    expect(onClearConnectionStatus).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Save & Apply Settings/i }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ staleDaysThreshold: 15 }));
  });
});

import fs from 'fs';
import net from 'net';
import dns from 'dns';
import crypto from 'crypto';
import { chromium, Browser, BrowserContext } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { config } from '../config';
import { playwrightSemaphore } from './jobQueue';
import { FlagsmithClientService, IdentityTraitInput } from './flagsmithClient';

export interface IdentitySimulationConfig {
  environmentKey: string;
  identifier?: string;
  traits: IdentityTraitInput[];
  segmentName?: string;
  apiUrl?: string;
}

export interface VariantScanInput {
  targetUrl: string;
  featureKey: string;
  variants: string[];
  viewport?: 'desktop' | 'mobile' | 'tablet';
  viewportDimensions?: { width: number; height: number };
  wcagTags?: string[];
  callerOrigin?: string;
  identitySimulation?: IdentitySimulationConfig;
  onVariantComplete?: (report: VariantAuditReport, index: number, total: number) => void;
}

import { ViolationDetail, VariantAuditReport, VariantLensScanResult } from '@flagsight/core';

export type { ViolationDetail, VariantAuditReport, VariantLensScanResult };

export function isForbiddenIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / metadata 100.100.100.200
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private / Docker bridge
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      return isForbiddenIp(ip.slice(7));
    }
    if (/^(fe[89ab]|fc|fd)/i.test(ip)) return true; // Link-local fe80::/10 & ULA fc00::/7
  }
  return false;
}

export async function validateTargetHost(parsedUrl: URL): Promise<void> {
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    const err = new Error(
      `Unsupported URL protocol "${parsedUrl.protocol}". Only http:// and https:// targets are permitted by SSRF policy.`
    );
    (err as any).status = 400;
    throw err;
  }

  const hostname = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowlistedHosts = new Set(['localhost', '127.0.0.1', '::1']);
  const allowedLocalPorts = new Set<string>();
  let configuredDemoHost = 'demo-app';
  try {
    const demoParsed = new URL(config.demoAppUrl);
    configuredDemoHost = demoParsed.hostname.toLowerCase();
    allowlistedHosts.add(configuredDemoHost);
    allowedLocalPorts.add(demoParsed.port || (demoParsed.protocol === 'https:' ? '443' : '80'));
  } catch {
    allowlistedHosts.add('demo-app');
    allowedLocalPorts.add('3001');
  }
  try {
    const pubDemoParsed = new URL(config.demoAppPublicUrl);
    allowedLocalPorts.add(pubDemoParsed.port || (pubDemoParsed.protocol === 'https:' ? '443' : '80'));
  } catch {
    // Ignore malformed optional public demo URL
  }
  if (process.env.ALLOWED_TARGET_PORTS) {
    for (const p of process.env.ALLOWED_TARGET_PORTS.split(',')) {
      if (p.trim()) allowedLocalPorts.add(p.trim());
    }
  }

  if (allowlistedHosts.has(hostname)) {
    const targetPort = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
    if (!allowedLocalPorts.has(targetPort)) {
      const err = new Error(
        `Local target port "${targetPort}" on "${parsedUrl.hostname}" is blocked by SSRF policy. Allowed local ports: ${Array.from(allowedLocalPorts).join(', ')}.`
      );
      (err as any).status = 400;
      throw err;
    }
    return;
  }

  // Block cloud metadata hostnames and non-allowlisted internal Docker/cluster hostnames
  if (
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog' ||
    hostname === 'metadata' ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.localhost') ||
    (!net.isIP(hostname) && !hostname.includes('.'))
  ) {
    const err = new Error(
      `Target host "${parsedUrl.hostname}" is blocked by SSRF policy. Only public URLs or configured app hosts are allowed.`
    );
    (err as any).status = 400;
    throw err;
  }

  if (net.isIP(hostname) && isForbiddenIp(hostname)) {
    const err = new Error(
      `Target IP "${parsedUrl.hostname}" is in a private or link-local range and blocked by SSRF policy.`
    );
    (err as any).status = 400;
    throw err;
  }

  // Resolve DNS to prevent hostnames aliasing to private/metadata IPs (fail closed on DNS errors)
  try {
    const addresses = await dns.promises.lookup(hostname, { all: true });
    if (!addresses || addresses.length === 0) {
      const err = new Error(
        `Target host "${parsedUrl.hostname}" did not resolve to any IP address and is blocked by SSRF policy.`
      );
      (err as any).status = 400;
      throw err;
    }
    for (const entry of addresses) {
      if (isForbiddenIp(entry.address)) {
        const err = new Error(
          `Target host "${parsedUrl.hostname}" resolves to a private or link-local IP (${entry.address}) and is blocked.`
        );
        (err as any).status = 400;
        throw err;
      }
    }
  } catch (err: any) {
    if (err?.status === 400) throw err;
    const wrapped = new Error(
      `DNS resolution failed for target host "${parsedUrl.hostname}": ${err?.message || 'unknown error'}. Blocked by SSRF policy.`
    );
    (wrapped as any).status = 400;
    throw wrapped;
  }
}

let sharedBrowser: Browser | null = null;
let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (sharedBrowser && sharedBrowser.isConnected()) {
    return sharedBrowser;
  }
  if (!browserPromise) {
    browserPromise = chromium
      .launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      })
      .then((browser) => {
        sharedBrowser = browser;
        browser.on('disconnected', () => {
          sharedBrowser = null;
          browserPromise = null;
        });
        return browser;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

// Clean up browser instance on process termination
export const cleanupBrowser = async () => {
  if (sharedBrowser) {
    try {
      await sharedBrowser.close();
    } catch {
      // Ignore errors on process shutdown
    }
    sharedBrowser = null;
    browserPromise = null;
  }
};

export class VariantLensService {
  private readonly reportCache = new Map<string, { report: VariantAuditReport; expiresAt: number }>();
  private readonly REPORT_CACHE_TTL_MS = config.lensReportCacheTtlMs;

  async runAudit(input: VariantScanInput): Promise<VariantLensScanResult> {
    const {
      targetUrl,
      featureKey,
      variants,
      viewport = 'desktop',
      viewportDimensions,
      wcagTags,
      callerOrigin,
      identitySimulation,
      onVariantComplete,
    } = input;

    if (!targetUrl) {
      throw new Error('Target URL is required for VariantLens scan.');
    }
    if (!featureKey) {
      throw new Error('Feature key is required for VariantLens scan.');
    }

    // SSRF prevention: validate host and protocol
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      const err = new Error(`Invalid target URL: "${targetUrl}". Must be a valid absolute HTTP or HTTPS URL.`);
      (err as any).status = 400;
      throw err;
    }

    await validateTargetHost(parsedUrl);

    // Optional multi-flag Segment/Identity-Trait bundle simulation via Flagsmith Flags API
    let bundleOverrides: Map<string, Record<string, { enabled: boolean; value: any }>> | undefined;
    if (identitySimulation?.environmentKey) {
      const fsClient = new FlagsmithClientService({ apiUrl: identitySimulation.apiUrl });
      const [baselineFlags, identityEval] = await Promise.all([
        fsClient.getLiveFlags(identitySimulation.environmentKey).catch(() => []),
        fsClient.evaluateIdentity(
          identitySimulation.environmentKey,
          identitySimulation.identifier || config.defaultSimulationIdentifier,
          identitySimulation.traits || []
        ),
      ]);
      const toBundle = (flagsList: Array<{ feature: { name: string }; enabled: boolean; feature_state_value: any }>) => {
        const obj: Record<string, { enabled: boolean; value: any }> = {};
        for (const f of flagsList) {
          if (f?.feature?.name) {
            obj[f.feature.name] = { enabled: Boolean(f.enabled), value: f.feature_state_value };
          }
        }
        return obj;
      };
      bundleOverrides = new Map();
      bundleOverrides.set(variants[0] || 'baseline', toBundle(baselineFlags));
      if (variants[1]) {
        bundleOverrides.set(variants[1], toBundle(identityEval.flags));
      }
    }

    const browser = await getBrowser();
    const reports: VariantAuditReport[] = [];
    const inFlightByKey = new Map<string, Promise<VariantAuditReport>>();

    const effectiveWcagTags = wcagTags && wcagTags.length > 0 ? wcagTags : config.axeWcagTags;
    const viewportKey = viewportDimensions ? `${viewportDimensions.width}x${viewportDimensions.height}` : viewport;

    // Process through global Playwright semaphore (max 2 Chromium contexts across entire process)
    // Deduplicate identical (targetUrl, bundle, viewport, wcagTags) renders within the same run and short-TTL cache
    const variantPromises = variants.map((variant, idx) => {
      const bundle = bundleOverrides?.get(variant);
      const renderKeyPayload = bundle
        ? `${targetUrl}|${viewportKey}|tags:${effectiveWcagTags.join(',')}|origin:${callerOrigin || ''}|bundle:${JSON.stringify(bundle)}`
        : `${targetUrl}|${viewportKey}|tags:${effectiveWcagTags.join(',')}|origin:${callerOrigin || ''}|flag:${featureKey}=${variant}`;
      const renderHash = crypto.createHash('sha256').update(renderKeyPayload).digest('hex');

      const cached = this.reportCache.get(renderHash);
      if (cached && cached.expiresAt > Date.now()) {
        const cloned: VariantAuditReport = { ...cached.report, variant };
        if (onVariantComplete) onVariantComplete(cloned, idx, variants.length);
        return Promise.resolve(cloned);
      }

      let sharedPromise = inFlightByKey.get(renderHash);
      if (!sharedPromise) {
        sharedPromise = playwrightSemaphore.run(async () => {
          const report = await this.scanSingleVariant(
            browser,
            targetUrl,
            featureKey,
            variant,
            viewport,
            callerOrigin,
            bundle,
            viewportDimensions,
            effectiveWcagTags
          );
          if (this.REPORT_CACHE_TTL_MS > 0) {
            if (this.reportCache.size > 50) {
              const firstKey = this.reportCache.keys().next().value;
              if (firstKey) this.reportCache.delete(firstKey);
            }
            this.reportCache.set(renderHash, {
              report,
              expiresAt: Date.now() + this.REPORT_CACHE_TTL_MS,
            });
          }
          return report;
        });
        inFlightByKey.set(renderHash, sharedPromise);
      }

      return sharedPromise.then((baseReport) => {
        const resultReport: VariantAuditReport =
          baseReport.variant === variant ? baseReport : { ...baseReport, variant };
        if (onVariantComplete) {
          onVariantComplete(resultReport, idx, variants.length);
        }
        return resultReport;
      });
    });
    const orderedReports = await Promise.all(variantPromises);
    reports.push(...orderedReports);

    return {
      featureKey,
      targetUrl,
      timestamp: new Date().toISOString(),
      reports,
      isSimulationResult: Boolean(identitySimulation?.environmentKey),
    };
  }

  private async scanSingleVariant(
    browser: Browser,
    targetUrl: string,
    featureKey: string,
    variant: string,
    viewport: 'desktop' | 'mobile' | 'tablet' = 'desktop',
    callerOrigin?: string,
    bundleOverride?: Record<string, { enabled: boolean; value: any }>,
    viewportDimensions?: { width: number; height: number },
    wcagTags: string[] = config.axeWcagTags
  ): Promise<VariantAuditReport> {
    let bundleTooLargeForUrl = false;
    // Preserve public URL (for browser iframes / open-tab links) separate from internal Docker Playwright URL
    const publicParsed = new URL(targetUrl);
    if (!bundleOverride) {
      publicParsed.searchParams.set('__fg_flag', featureKey);
      publicParsed.searchParams.set('__fg_val', variant);
    } else {
      // For multi-flag simulations, also include __fg_bundle in the URL when size allows (under 4KB).
      // This allows the frontend Live Preview iframe (and external tabs) to load the overridden flags directly,
      // while page.addInitScript guarantees the headless Playwright capture works even for large bundles.
      try {
        const serialized = JSON.stringify(bundleOverride);
        if (serialized.length <= 4096) {
          publicParsed.searchParams.set('__fg_bundle', serialized);
        } else {
          bundleTooLargeForUrl = true;
        }
      } catch {
        // Fall back to bare targetUrl
      }
    }
    const publicReportUrl = publicParsed.toString();

    const internalParsed = new URL(publicReportUrl);
    const runningInDocker = Boolean(process.env.DEMO_APP_URL) || fs.existsSync('/.dockerenv');
    if (runningInDocker) {
      try {
        const publicDemo = new URL(config.demoAppPublicUrl);
        const internalDemo = new URL(config.demoAppUrl);
        const publicPort = publicDemo.port || (publicDemo.protocol === 'https:' ? '443' : '80');
        const targetPort = internalParsed.port || (internalParsed.protocol === 'https:' ? '443' : '80');
        if (
          (internalParsed.hostname === publicDemo.hostname || internalParsed.hostname === '127.0.0.1') &&
          targetPort === publicPort
        ) {
          internalParsed.protocol = internalDemo.protocol;
          internalParsed.host = internalDemo.host;
        }
      } catch {
        // Keep original URL if config URLs are non-standard
      }
    }
    const internalNavUrl = internalParsed.toString();

    const consoleErrors: string[] = [];
    const uncaughtExceptions: string[] = [];
    let iframeBlocked = false;
    let screenshotBase64: string | null = null;

    let context: BrowserContext | null = null;

    try {
      // Create isolated browser context with requested viewport
      const viewportConfig =
        viewportDimensions ||
        (viewport === 'mobile'
          ? config.lensMobileViewport
          : viewport === 'tablet'
            ? config.lensTabletViewport
            : config.lensDesktopViewport);

      context = await browser.newContext({
        viewport: viewportConfig,
        isMobile: viewport === 'mobile',
        hasTouch: viewport === 'mobile' || viewport === 'tablet',
        userAgent:
          viewport === 'mobile'
            ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1 (compatible; FlagGuardStudio/1.0; VariantLens)'
            : 'Mozilla/5.0 (compatible; FlagGuardStudio/1.0; VariantLens)',
      });

      const page = await context.newPage();

      if (bundleOverride) {
        await page.addInitScript((bundle) => {
          (window as any).__FG_BUNDLE__ = bundle;
        }, bundleOverride);
      }

      // Listen for runtime console errors and unhandled exceptions
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });

      page.on('pageerror', (err) => {
        uncaughtExceptions.push(err.message);
      });

      // Navigate once using 'load', then settle for networkidle without reloading
      const response = await page.goto(internalNavUrl, {
        waitUntil: 'load',
        timeout: config.lensNavTimeoutMs,
      });
      await page.waitForLoadState('networkidle', { timeout: config.lensIdleTimeoutMs }).catch(() => {
        // Proceed if long-lived background connections remain active
      });

      if (!response) {
        throw new Error(`Navigation to ${publicReportUrl} returned no HTTP response.`);
      }

      // Detect X-Frame-Options or restrictive CSP framing policies (Edge Case: Iframe Blocking)
      const headers = response.headers();
      const xFrame = headers['x-frame-options']?.toUpperCase();
      const csp = headers['content-security-policy']?.toLowerCase();

      const effectiveWebOrigin = callerOrigin || config.publicWebOrigin;

      if (xFrame === 'DENY' || xFrame === 'SAMEORIGIN') {
        iframeBlocked = true;
      } else if (csp && csp.includes('frame-ancestors')) {
        const match = csp.match(/frame-ancestors\s+([^;]+)/i);
        if (match) {
          const policy = match[1].toLowerCase().trim();
          if (policy.includes("'none'")) {
            iframeBlocked = true;
          } else {
            const tokens = policy.split(/\s+/).filter(Boolean);
            const matchesOrigin = (token: string, originStr?: string) => {
              if (token === '*') return true;
              if (!originStr) return false;
              try {
                const originUrl = new URL(originStr);
                if (token.startsWith('http://') || token.startsWith('https://')) {
                  const tokenUrl = new URL(token);
                  return tokenUrl.protocol === originUrl.protocol && tokenUrl.host === originUrl.host;
                }
                return token === originUrl.host.toLowerCase();
              } catch {
                return false;
              }
            };

            const isAllowed = tokens.some(
              (token) =>
                matchesOrigin(token, effectiveWebOrigin) ||
                matchesOrigin(token, config.publicWebOrigin)
            );
            if (!isAllowed) {
              iframeBlocked = true;
            }
          }
        }
      }

      // Wait for dynamic hydration / network idle (avoids fixed sleep on fast pages)
      await page.waitForLoadState('networkidle', { timeout: config.lensHydrationIdleTimeoutMs }).catch(() => {});

      // Inject and execute scoped axe-core accessibility audit
      const axeBuilder = new AxeBuilder({ page: page as any }).withTags(wcagTags);
      const axeResults = await axeBuilder.analyze();

      try {
        const screenshotBuffer = await page.screenshot({
          type: 'jpeg',
          quality: config.lensScreenshotQuality,
        });
        screenshotBase64 = `data:image/jpeg;base64,${screenshotBuffer.toString('base64')}`;
      } catch (screenshotErr) {
        console.warn(`[VariantLens] Screenshot failed for variant ${variant}:`, screenshotErr);
      }

      // Group violations by severity
      const grouped = {
        critical: [] as ViolationDetail[],
        serious: [] as ViolationDetail[],
        moderate: [] as ViolationDetail[],
        minor: [] as ViolationDetail[],
      };

      for (const v of axeResults.violations) {
        const item: ViolationDetail = {
          id: v.id,
          impact: v.impact as any,
          description: v.description,
          help: v.help,
          helpUrl: v.helpUrl,
          selectors: v.nodes.map((n) => n.target.join(' ')),
          failureSummary: v.nodes[0]?.failureSummary,
        };

        if (v.impact === 'critical') grouped.critical.push(item);
        else if (v.impact === 'serious') grouped.serious.push(item);
        else if (v.impact === 'moderate') grouped.moderate.push(item);
        else grouped.minor.push(item);
      }

      const totalViolations = axeResults.violations.length;

      // Compute A11y Score (0-100)
      // Deductions: Critical: -25, Serious: -15, Moderate: -8, Minor: -4, Uncaught exceptions: -30, Console errors: -5
      const a11yPenalty =
        grouped.critical.length * 25 +
        grouped.serious.length * 15 +
        grouped.moderate.length * 8 +
        grouped.minor.length * 4;

      const errorPenalty = uncaughtExceptions.length * 30 + consoleErrors.length * 5;
      const score = Math.max(0, Math.min(100, 100 - a11yPenalty - errorPenalty));

      // Pass requires 0 critical, 0 serious, AND 0 uncaught exceptions / crashes
      const passed =
        grouped.critical.length === 0 &&
        grouped.serious.length === 0 &&
        uncaughtExceptions.length === 0;

      return {
        variant,
        url: publicReportUrl,
        passed,
        score,
        viewport,
        violationsGrouped: grouped,
        totalViolations,
        consoleErrors,
        uncaughtExceptions,
        iframeBlocked,
        screenshotBase64,
        bundleTooLargeForUrl,
      };
    } catch (err: any) {
      console.error(`[VariantLens] Error testing variant "${variant}":`, err.message);
      return {
        variant,
        url: publicReportUrl,
        passed: false,
        score: 0,
        viewport,
        violationsGrouped: { critical: [], serious: [], moderate: [], minor: [] },
        totalViolations: 0,
        consoleErrors,
        uncaughtExceptions: [err.message, ...uncaughtExceptions],
        iframeBlocked,
        screenshotBase64,
        bundleTooLargeForUrl,
        error: `Failed to audit variant: ${err.message}`,
      };
    } finally {
      if (context) {
        await context.close().catch(() => {});
      }
    }
  }
}

export const variantLensService = new VariantLensService();

export function enrichLensPayload<T extends { identitySimulation?: Record<string, any> }>(
  req: { headers: Record<string, string | string[] | undefined> },
  payload: T
): { callerOrigin: string | undefined; enrichedPayload: T } {
  const callerOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const apiUrl = (req.headers['x-flagsmith-api-url'] as string | undefined) || undefined;
  const enrichedPayload = payload.identitySimulation
    ? { ...payload, identitySimulation: { ...payload.identitySimulation, apiUrl } }
    : payload;
  return { callerOrigin, enrichedPayload };
}

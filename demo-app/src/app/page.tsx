'use client';

import React, { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import flagsmith from '@flagsmith/flagsmith';
import { useFlagsmithOverride } from '@/hooks/useFlagsmithOverride';
import { ShoppingCart, AlertCircle, Check, ArrowRight, Sliders } from 'lucide-react';

export default function DemoStorePage() {
  const searchParams = useSearchParams();
  useEffect(() => {
    let cancelled = false;

    const initFlagsmith = async () => {
      // Skip live Flagsmith SDK network initialization only when running under VariantLens full bundle simulation or headless auditor
      if (typeof window !== 'undefined') {
        const search = window.location.search;
        const hasBundleOverride = search.includes('__fg_bundle=');
        const hasWindowBundle = Boolean((window as any).__FG_BUNDLE__);
        const isVariantLensAuditor = typeof navigator !== 'undefined' && navigator.userAgent?.includes('VariantLens');
        if (hasBundleOverride || hasWindowBundle || isVariantLensAuditor) {
          return;
        }
      }

      let environmentKey = process.env.NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY || '';
      let api = process.env.NEXT_PUBLIC_FLAGSMITH_API_URL || 'http://localhost:8000/api/v1';

      // Runtime fallback when env vars are supplied at container start without rebuilding
      if (!environmentKey) {
        try {
          const res = await fetch('/api/config', { cache: 'no-store' });
          if (res.ok) {
            const cfg = await res.json();
            environmentKey = cfg.environmentKey || '';
            if (cfg.apiUrl) api = cfg.apiUrl;
          }
        } catch {
          // Ignore if runtime config endpoint is unavailable
        }
      }

      if (!cancelled && environmentKey) {
        flagsmith.init({
          environmentID: environmentKey,
          api,
          onChange: () => {
            console.log('[Flagsmith SDK] Flags updated');
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('flagsmith:updated'));
            }
          },
        });
      }
    };

    initFlagsmith();
    return () => {
      cancelled = true;
    };
  }, []);

  // --------------------------------------------------------------------------
  // Flag 1: Multivariate checkout_theme (A: default, B: bad_contrast)
  // --------------------------------------------------------------------------
  const checkoutTheme = useFlagsmithOverride('checkout_theme', 'default');
  const isBadContrast = checkoutTheme.value === 'bad_contrast';

  // --------------------------------------------------------------------------
  // Flag 2: Zombie flag (legacy_banner) - referenced in code but removed in Flagsmith
  // --------------------------------------------------------------------------
  const legacyBanner = useFlagsmithOverride('legacy_banner', false);

  // --------------------------------------------------------------------------
  // Flag 3: Stale flag (dark_mode_v1) - 100% active for > 30 days
  // --------------------------------------------------------------------------
  const darkModeV1 = useFlagsmithOverride('dark_mode_v1', true);

  const isVariantA = searchParams.get('__fg_flag') === 'checkout_theme' && searchParams.get('__fg_val') === 'default';
  const isVariantB = searchParams.get('__fg_flag') === 'checkout_theme' && searchParams.get('__fg_val') === 'bad_contrast';
  const isZombieActive = searchParams.get('__fg_flag') === 'legacy_banner' && searchParams.get('__fg_val') === 'true';

  return (
    <div className={`min-h-screen p-6 transition-colors duration-200 ${
      darkModeV1.enabled ? 'bg-slate-900 text-slate-100' : 'bg-slate-50 text-slate-900'
    }`}>
      <div className="max-w-4xl mx-auto space-y-6">
        <main className="space-y-6">
          {/* Interactive Flag Tester Bar (For Demo Video & Verification) */}
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-2 text-slate-400">
            <Sliders className="h-4 w-4 text-emerald-400" />
            <span className="font-semibold text-slate-200">FlagSight Test Bar:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="?__fg_flag=checkout_theme&__fg_val=default"
              className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
                isVariantA ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 font-semibold' : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              Variant A (Pass Contrast)
            </a>
            <a
              href="?__fg_flag=checkout_theme&__fg_val=bad_contrast"
              className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
                isVariantB ? 'bg-amber-500/20 text-amber-400 border-amber-500/40 font-semibold' : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              Variant B (Fail Contrast)
            </a>
            <a
              href={isZombieActive ? "/" : "?__fg_flag=legacy_banner&__fg_val=true"}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
                isZombieActive ? 'bg-red-500/20 text-red-400 border-red-500/40 font-semibold' : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              Zombie Banner ({isZombieActive ? 'Active' : 'Off'})
            </a>
          </div>
        </div>

        {/* Legacy Banner (Zombie Flag Demo) */}
        {legacyBanner.enabled && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 flex items-center justify-between text-amber-600 dark:text-amber-400 text-xs font-medium">
            <div className="flex items-center space-x-2">
              <AlertCircle className="h-4 w-4" />
              <span>[Zombie Flag: legacy_banner] Welcome to our Legacy Promotion! (Missing in Flagsmith)</span>
            </div>
            <span className="text-[10px] bg-amber-500/20 px-2 py-0.5 rounded">Zombie Code</span>
          </div>
        )}

        {/* Header */}
        <header className="flex items-center justify-between border-b border-slate-700/50 pb-4">
          <div className="flex items-center space-x-3">
            <div className="h-9 w-9 bg-emerald-500 rounded-lg flex items-center justify-center text-slate-950 font-bold">
              <ShoppingCart className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold">Acme Cloud Store</h1>
              <p className="text-xs text-slate-400">Target App for FlagSight Studio Verification</p>
            </div>
          </div>
          <div className="text-right">
            <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2.5 py-1 rounded-full font-medium">
              Variant: {String(checkoutTheme.value)}
            </span>
          </div>
        </header>

        {/* Checkout Card - Multivariate Theme Demonstration */}
        <section className="bg-slate-800/60 border border-slate-700 rounded-2xl p-6 shadow-xl space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold">Enterprise Cloud Plan</h2>
              <p className="text-xs text-slate-400">Unlimited scale, global flag management & real-time analytics.</p>
            </div>
            <div className="text-right">
              <span className="text-2xl font-extrabold">$299</span>
              <span className="text-xs text-slate-400">/mo</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="flex items-center space-x-2 text-slate-300">
              <Check className="h-4 w-4 text-emerald-400" />
              <span>Multi-environment feature flag toggling</span>
            </div>
            <div className="flex items-center space-x-2 text-slate-300">
              <Check className="h-4 w-4 text-emerald-400" />
              <span>Dynamic remote configurations</span>
            </div>
            <div className="flex items-center space-x-2 text-slate-300">
              <Check className="h-4 w-4 text-emerald-400" />
              <span>Automated Playwright a11y checks</span>
            </div>
            <div className="flex items-center space-x-2 text-slate-300">
              <Check className="h-4 w-4 text-emerald-400" />
              <span>Zero-downtime flag retirement</span>
            </div>
          </div>

          {/* Checkout CTA Button: Intentional Contrast Bug in Variant B */}
          <div className="pt-2">
            {isBadContrast ? (
              // INTENTIONAL ACCESSIBILITY FLAW:
              // Bright yellow text (#fde047) on light grey background (#e2e8f0) -> Contrast ~1.3:1 (Severe WCAG Fail!)
              <button 
                id="cta-checkout-btn"
                className="w-full py-3.5 px-6 rounded-xl font-bold text-sm shadow-md transition-all flex items-center justify-center space-x-2"
                style={{
                  backgroundColor: '#e2e8f0',
                  color: '#fde047', // Low contrast flaw
                  border: '1px solid #cbd5e1'
                }}
              >
                <span>Complete Purchase (Variant B - Inaccessible Contrast)</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              // Accessible Control Variant A:
              // White text on Emerald 800 (#065f46) -> High contrast ~7.68:1 (WCAG AAA Pass)
              <button 
                id="cta-checkout-btn"
                className="w-full py-3.5 px-6 rounded-xl font-bold text-sm bg-emerald-800 hover:bg-emerald-700 text-white shadow-lg shadow-emerald-900/30 transition-all flex items-center justify-center space-x-2"
              >
                <span>Complete Purchase (Variant A - Accessible Control)</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}

            {isBadContrast && (
              <p className="text-[11px] text-red-400 mt-2 text-center">
                ⚠️ Accessibility Defect: Color contrast ratio is below 1.5:1 (WCAG 2.1 AA violation). VariantLens will detect this!
              </p>
            )}
          </div>
        </section>
        </main>

        {/* Feature Flag Audit Footnote */}
        <footer className={`text-center text-xs pt-4 border-t border-slate-800 ${
          darkModeV1.enabled ? 'text-slate-300' : 'text-slate-700'
        }`}>
          Target App for FlagSight Studio • Powered by Flagsmith Management & Flags API
        </footer>
      </div>
    </div>
  );
}

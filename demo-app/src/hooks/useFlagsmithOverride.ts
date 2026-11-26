'use client';

import { useSearchParams } from 'next/navigation';
import { useState, useEffect, useCallback } from 'react';
import flagsmith from '@flagsmith/flagsmith';

// Reusable Flagsmith Flag Override Hook with async initialization & event subscription
export function useFlagsmithOverride(flagKey: string, defaultValue?: any) {
  const searchParams = useSearchParams();
  const initialEnabled = typeof defaultValue === 'boolean' ? defaultValue : Boolean(defaultValue);

  const [flagState, setFlagState] = useState<{ enabled: boolean; value: any }>({
    enabled: initialEnabled,
    value: defaultValue ?? null,
  });

  const evaluateFlagsmith = useCallback(() => {
    try {
      // Do not overwrite defaults before Flagsmith SDK has finished initializing
      if (!(flagsmith as { initialised?: boolean }).initialised) {
        return;
      }
      const isEnabled = flagsmith.hasFeature(flagKey);
      const val = flagsmith.getValue(flagKey);
      setFlagState({
        enabled: isEnabled,
        value: val !== undefined && val !== null ? val : defaultValue ?? null,
      });
    } catch {
      setFlagState({
        enabled: typeof defaultValue === 'boolean' ? defaultValue : Boolean(defaultValue),
        value: defaultValue ?? null,
      });
    }
  }, [flagKey, defaultValue]);

  useEffect(() => {
    // 1. Check for Playwright-injected Multi-Flag Bundle (window.__FG_BUNDLE__)
    const injectedBundle = typeof window !== 'undefined' ? (window as any).__FG_BUNDLE__ : undefined;
    if (injectedBundle && typeof injectedBundle === 'object' && flagKey in injectedBundle) {
      const entry = injectedBundle[flagKey];
      setFlagState({
        enabled: Boolean(entry?.enabled),
        value: entry?.value !== undefined && entry?.value !== null ? entry.value : defaultValue ?? null,
      });
      return;
    }

    // 2. Check for Multi-Flag Bundle Query Override (?__fg_bundle={"flagA":{"enabled":true,"value":"v2"}})
    const bundleRaw = searchParams.get('__fg_bundle');
    if (bundleRaw) {
      try {
        const bundle = JSON.parse(bundleRaw);
        if (bundle && typeof bundle === 'object' && flagKey in bundle) {
          const entry = bundle[flagKey];
          setFlagState({
            enabled: Boolean(entry?.enabled),
            value: entry?.value !== undefined && entry?.value !== null ? entry.value : defaultValue ?? null,
          });
          return;
        }
      } catch {
        // Ignore malformed bundle parameter
      }
    }

    // 2. Check for Single-Flag VariantLens Query Parameter Override (?__fg_flag=<key>&__fg_val=<val>)
    const overrideKey = searchParams.get('__fg_flag');
    const overrideVal = searchParams.get('__fg_val');

    if (overrideKey === flagKey && overrideVal !== null) {
      setFlagState({
        enabled: overrideVal !== 'false' && overrideVal !== '0',
        value: overrideVal,
      });
      return;
    }

    // 3. Evaluate from Flagsmith SDK
    evaluateFlagsmith();

    // 4. Subscribe to Flagsmith SDK async updates
    if (typeof window !== 'undefined') {
      window.addEventListener('flagsmith:updated', evaluateFlagsmith);
      return () => {
        window.removeEventListener('flagsmith:updated', evaluateFlagsmith);
      };
    }
  }, [flagKey, searchParams, defaultValue, evaluateFlagsmith]);

  return flagState;
}

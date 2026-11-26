import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@flagsmith/flagsmith', () => ({
  default: {
    initialised: true,
    hasFeature: (key: string) => key === 'sdk_only_flag',
    getValue: (key: string) => (key === 'sdk_only_flag' ? 'sdk_val' : null),
  },
}));

import { useFlagsmithOverride } from '../../../demo-app/src/hooks/useFlagsmithOverride';

function Probe({ flagKey, defaultValue }: { flagKey: string; defaultValue?: any }) {
  const state = useFlagsmithOverride(flagKey, defaultValue);
  return (
    <div data-testid="probe">
      {String(state.enabled)}:{String(state.value)}
    </div>
  );
}

afterEach(() => {
  cleanup();
  mockSearchParams = new URLSearchParams();
  delete (window as any).__FG_BUNDLE__;
});

describe('useFlagsmithOverride', () => {
  it('gives window.__FG_BUNDLE__ precedence over URL query overrides', () => {
    (window as any).__FG_BUNDLE__ = {
      checkout_theme: { enabled: true, value: 'init_script_winner' },
    };
    mockSearchParams = new URLSearchParams({
      __fg_flag: 'checkout_theme',
      __fg_val: 'single_override',
      __fg_bundle: JSON.stringify({
        checkout_theme: { enabled: false, value: 'query_bundle' },
      }),
    });

    render(<Probe flagKey="checkout_theme" defaultValue="default" />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true:init_script_winner');
  });

  it('gives __fg_bundle precedence over single-flag __fg_flag and Flagsmith SDK', () => {
    mockSearchParams = new URLSearchParams({
      __fg_flag: 'checkout_theme',
      __fg_val: 'single_override',
      __fg_bundle: JSON.stringify({
        checkout_theme: { enabled: true, value: 'bundle_winner' },
      }),
    });

    render(<Probe flagKey="checkout_theme" defaultValue="default" />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true:bundle_winner');
  });

  it('falls back to single-flag __fg_flag when flag is not in __fg_bundle', () => {
    mockSearchParams = new URLSearchParams({
      __fg_flag: 'promo_banner',
      __fg_val: 'false',
      __fg_bundle: JSON.stringify({
        other_flag: { enabled: true, value: 'v2' },
      }),
    });

    render(<Probe flagKey="promo_banner" defaultValue={true} />);
    expect(screen.getByTestId('probe')).toHaveTextContent('false:false');
  });

  it('falls back to Flagsmith SDK when no URL overrides match', () => {
    mockSearchParams = new URLSearchParams();
    render(<Probe flagKey="sdk_only_flag" defaultValue="fallback" />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true:sdk_val');
  });
});

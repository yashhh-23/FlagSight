# FlagSight

[![Tests](https://img.shields.io/badge/tests-82%20passing-brightgreen.svg)](#testing)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Built on Flagsmith](https://img.shields.io/badge/built%20on-Flagsmith-0aaddf.svg)](https://github.com/Flagsmith/flagsmith)

Feature flag debt detection and pre-rollout accessibility testing for self-hosted Flagsmith.

**FlagSight** combines two tools in one dashboard and GitHub Action:

- FlagDrift Guardian finds zombie, stale and unused flags in your codebase and generates cleanup patches.
- VariantLens renders flag variants in a headless browser and audits them for accessibility and runtime errors.

Built for the WeMakeDevs Flagsmith Hackathon, Track 3: Build on Open Source Flagsmith.

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Features](#features)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Testing](#testing)
- [Flagsmith CLI](#flagsmith-cli)
- [GitHub Action](#github-action)
- [Repository Structure](#repository-structure)
- [License](#license)

---

## Overview

Feature flags enable experimentation, canary rollouts and trunk-based development, but they create two recurring problems:

1. Flag debt after rollout. Flags remain in the code after reaching 100% rollout, which clutters conditional logic and adds maintenance cost.
2. Broken variants before rollout. Multivariate variations, such as a new theme or checkout button, can fail WCAG contrast rules or throw uncaught exceptions before they reach users.

**FlagSight** treats Flagsmith as the single source of truth. It uses the Management API, Flags API, Audit Logs, Segments and Webhooks to decide what is stale and which variants to test.

### How FlagSight complements Flagsmith

Flagsmith already provides stale-flag indicators, code references and per-environment toggles. **FlagSight** builds on those workflows:

| Capability | Flagsmith provides | FlagSight adds |
| :--- | :--- | :--- |
| Stale flag detection | Stale flag indicators and code references | Multi-environment audit logs combined with local TypeScript AST reference tracking |
| Dead code removal | Identifies references in repositories | `git apply` cleanup patches (`flagdrift-cleanup.patch`) in the dashboard and CI |
| Environment parity | Per-environment state management | Cross-environment drift matrix for forgotten rollouts and production-only flags |
| Remote config safety | Typed and raw remote config values | AST type and JSON drift checks that catch `JSON.parse` and `Number()` mismatches before deploy |
| Pre-rollout QA | Identity and segment evaluation API | VariantLens: Playwright and `axe-core` audits driven by Flagsmith identity evaluation |

---

## Architecture

```mermaid
flowchart TB
    FS["Flagsmith (self-hosted)<br/>API and Admin UI, port 8000"]
    WEB["FlagSight Web<br/>Next.js 14 and Tailwind, port 3000"]
    API["FlagSight API<br/>Node.js, Playwright, axe-core, port 4000"]
    DEMO["Demo target app<br/>Next.js storefront, port 3001"]

    WEB -->|"REST and SSE"| API
    API -->|"Management API"| FS
    API -->|"Flags API and identities"| FS
    FS -->|"Webhooks"| API
    API -->|"Headless audit<br/>?__fg_flag or ?__fg_bundle"| DEMO
    DEMO -->|"Flagsmith SDK"| FS
```

| Component | Responsibilities |
| :--- | :--- |
| Web dashboard | Project and environment selectors, drift matrix, cleanup patches, segment and trait simulator, variant grid |
| API | TypeScript AST scanner, cleanup diff engine, audit-log ownership, remote config type drift, headless accessibility scanner |
| Demo app | Reusable `useFlagsmithOverride` hook with `__fg_bundle` support and a multivariate theme flag |

---

## Features

### Archiving and permanent-tag awareness

- Archive stale or unused flags from the dashboard through the Flagsmith Management API (`POST /api/flagsmith/projects/:id/features/:featureId/archive`).
- Flags tagged `permanent`, `protected`, or any tag listed in `PROTECTED_TAGS` are treated as permanent infrastructure and exempt from stale penalties.
- Apply permanent tags from the drift view (`POST /api/flagsmith/projects/:id/features/:featureId/tags`).

### Segment and identity-trait simulation (VariantLens)

- Simulate combined flag state across Flagsmith segments or arbitrary identity traits, for example `plan=enterprise, beta=true`.
- Evaluate rule-based overrides through the Flags API `/identities/` endpoint.
- Pass the full multi-flag state to the target app as `__fg_bundle`, so Playwright and `axe-core` can audit cross-flag layout and accessibility collisions.

### Audit-log ownership and real staleness

- Query Flagsmith's `/audit/` log (`getProjectAuditLogs`) to find who created or last modified each flag.
- Calculate staleness from the latest audit-log timestamp rather than `created_date` alone.

### Cross-environment drift matrix

- Fetch feature states across all project environments concurrently.
- Highlight flags enabled in Dev or Staging for more than 30 days (or `staleDaysThreshold`) but disabled in Production.
- Detect flags active only in Production.
- Configure with `MAX_MATRIX_ENVIRONMENTS` and `PRODUCTION_ENV_PATTERN`.

### Remote config type and JSON drift

- `TsAstScanner` infers the expected type of `flagsmith.getValue(...)` from `JSON.parse`, `Number`, `parseInt`, `parseFloat`, `BigInt`, `Math.floor/ceil/round`, unary `+` and `as number` assertions.
- Live remote config values are validated against those expectations across environments, catching malformed JSON and non-numeric strings before they cause runtime failures.

### AST-generated cleanup patches

- `astCleanup.ts` generates `git apply`-compatible unified diffs that remove obsolete `if (flagsmith.hasFeature('flag'))` blocks, ternaries and JSX expressions.
- Copy the diff from the dashboard, or collect it from CI as `flagdrift-cleanup.patch`.

---

## Quick Start

Requires Docker with Compose, and Node.js for the seed script.

### 1. Clone and configure

```bash
git clone https://github.com/yashhh-23/FlagSight.git
cd FlagSight
cp .env.example .env
```

### 2. Start the services

```bash
docker compose up -d --build
```

### 3. Create a Flagsmith admin key (manual, required before seeding)

1. Open [http://localhost:8000](http://localhost:8000) and create your admin account, an Organisation and a Project named `FlagSight Storefront`.
2. Go to Settings, then Keys, and create an Organisation Admin API Key.
3. Add the key to `.env`:

   ```env
   FLAGSMITH_ADMIN_TOKEN=your_copied_admin_token_here
   ```

### 4. Seed demo flags and reload containers

```bash
npm run seed
docker compose up -d flagguard-api demo-app
```

The seed script:

- creates `checkout_theme`, `dark_mode_v1` and `beta_export`, using `@flagsmith/cli` when installed and falling back to the Management API otherwise;
- creates the `enterprise_users` segment (`plan == enterprise`) with a `bad_contrast` override on `checkout_theme`;
- leaves out `legacy_banner` on purpose, so it is detected as a zombie flag;
- writes `NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY` into `.env`.

Recreating `flagguard-api` and `demo-app` makes them pick up the updated `.env`.

### 5. Run the end-to-end demo

1. Change a flag in Flagsmith. Update `checkout_theme`, evaluate an identity or segment, or send a webhook to `POST /api/webhooks/flagsmith`.
2. Open VariantLens at [http://localhost:3000](http://localhost:3000), choose Evaluated via Flagsmith Engine and set the trait `plan=enterprise`. **FlagSight** evaluates the baseline and the identity through `/api/v1/identities/`, renders the served `bad_contrast` variant, and reports the WCAG 2.1 AA contrast failure.
3. Open Settings and set Stale Flags Threshold (Days) to `0`, because flags on a fresh database are 0 days old. Run FlagDrift Guardian on the repository. It reports `legacy_banner` as a zombie flag (missing in Flagsmith), `dark_mode_v1` as stale and `beta_export` as unused, and produces a `git apply`-ready `flagdrift-cleanup.patch`.

### Service ports

| Service | URL | Role |
| :--- | :--- | :--- |
| Flagsmith Admin UI and API | `http://localhost:8000` | Feature flag management |
| FlagSight Web | `http://localhost:3000` | FlagDrift and VariantLens interface |
| FlagSight API | `http://localhost:4000` | Drift scanner and headless Playwright auditor |
| Demo app | `http://localhost:3001` | Sample storefront using the Flagsmith SDK |

---

## Configuration

Behavior is configured through environment variables or runtime headers. Nothing about projects, environments or repositories is hardcoded.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `4000` | API port |
| `INTERNAL_FLAGSMITH_URL` | `http://flagsmith:8000/api/v1` | Flagsmith endpoint inside the Docker network |
| `PUBLIC_FLAGSMITH_URL` | `http://localhost:8000/api/v1` | Flagsmith endpoint reachable from the browser |
| `FLAGSMITH_ADMIN_TOKEN` | `""` | Flagsmith organisation or master admin token |
| `PROTECTED_TAGS` | `permanent,protected` | Tags exempt from stale penalties |
| `MAX_MATRIX_ENVIRONMENTS` | `10` | Maximum environments in the cross-environment matrix |
| `PRODUCTION_ENV_PATTERN` | `prod\|live` | Regex used to identify production environments |
| `PLAYWRIGHT_CONCURRENCY` | `2` | Maximum concurrent Chromium instances |
| `SCAN_RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window for scan requests |
| `SCAN_RATE_LIMIT_MAX` | `30` | Maximum scan requests per IP per window |
| `DRIFT_EXCLUDE_DIRS` | `""` | Additional directories to exclude from drift analysis |

---

## Testing

The repository includes 82 automated tests: 60 API tests and 22 web component tests.

### API and core (60 tests)

```bash
npm run test:api
```

Covers:

- SSRF protection: link-local, cloud metadata, private IPv4 and IPv6 ranges, `0.0.0.0` and non-HTTP schemes.
- TypeScript AST scanning: constant strings, object literals and multi-line `useFlags` arrays, while ignoring unrelated calls.
- Remote config type drift: inference of `json` and `number` types and runtime mismatches.
- Cleanup diff generation: unified diff syntax compatible with `git apply`.
- Concurrency and rate limiting: the Playwright semaphore and sliding-window limits.

### Web dashboard (22 tests)

```bash
npm --workspace=flagguard-web test
```

Covers:

- FlagDriftTab: filter tabs, trend metrics, cross-environment matrix and tag and archive actions.
- VariantLensTab: responsive viewports, override URLs, variant comparison cards and identity trait simulation.
- DashboardPage: SSE streaming, polling fallback and cancellation when the project or environment changes.

---

## Flagsmith CLI

`npm run seed` uses `@flagsmith/cli` (`flagsmith feature create`) when it is installed, and falls back to the Management API otherwise.

```bash
npm install -g @flagsmith/cli

# Bash, Linux, macOS
export FLAGSMITH_API_URL="http://localhost:8000/api/v1"
export FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# PowerShell
$env:FLAGSMITH_API_URL="http://localhost:8000/api/v1"
$env:FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# Verify the connection
flagsmith project list
flagsmith feature list --project 1
```

---

## GitHub Action

Add this workflow to any repository to audit flags on every pull request:

```yaml
name: FlagDrift Guardian CI

on:
  pull_request:
    branches: [main]

jobs:
  audit-flags:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: yashhh-23/FlagSight@main
        with:
          flagsmith-api-url: ${{ secrets.FLAGSMITH_API_URL }}
          flagsmith-admin-token: ${{ secrets.FLAGSMITH_ADMIN_TOKEN }}
          project-id: '1'
          fail-on-zombie: 'false'
          protected-tags: 'permanent,protected,killswitch'
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

The action posts a single updating pull request comment, can fail the build on zombie flags, and uploads `flagdrift-cleanup.patch`. The Flagsmith URL must be reachable from the CI runner, so a `localhost` instance will not work.

---

## Repository Structure

```
.
├── .github/workflows/flagsight.yml   # Pull request and push audit workflow
├── action.yml                        # GitHub Action manifest
├── docker-compose.yml                # Local stack (Flagsmith, API, web, demo app)
├── packages/
│   └── core/                         # @flagsight/core shared types and utilities
│       └── src/
│           ├── types.ts              # Shared TypeScript models
│           └── utils.ts              # Classification, URL parsing, gitignore handling
├── demo-app/                         # Sample Next.js app using the Flagsmith SDK
│   └── src/
│       ├── hooks/useFlagsmithOverride.ts   # Override hook with __fg_bundle support
│       └── app/page.tsx                    # Storefront showing four flag states
├── flagguard-api/                    # Express, Playwright and axe-core backend
│   ├── src/services/
│   │   ├── driftScanner.ts           # Codebase scanner, matrix and debt analysis
│   │   ├── variantLens.ts            # Headless Chromium accessibility engine
│   │   ├── flagsmithClient.ts        # Management and Flags API client
│   │   └── scanners/
│   │       ├── tsAstScanner.ts       # TypeScript AST scanner with type inference
│   │       ├── regexScanner.ts       # Comment-stripping scanner for other languages
│   │       └── astCleanup.ts         # Unified diff patch generator
│   └── tests/                        # Unit and integration tests
├── flagguard-web/                    # Next.js 14 and Tailwind dashboard
│   └── src/
│       ├── components/
│       │   ├── FlagDriftTab.tsx      # Debt overview, matrix and patch viewer
│       │   ├── VariantLensTab.tsx    # Variant previews and accessibility drawer
│       │   ├── TopBar.tsx            # Project and environment switcher
│       │   └── SettingsDrawer.tsx    # Connection settings
│       └── __tests__/                # Vitest and React Testing Library suite
└── scripts/
    ├── flagdrift-ci.mjs              # CI entry point for GitHub Actions
    ├── core/driftEngine.mjs          # Shared CI drift engine
    └── seed-flagsmith.mjs            # Flagsmith demo seeding script
```

---

## License

Released under the [MIT License](./LICENSE).

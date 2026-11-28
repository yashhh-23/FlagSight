# 🛡️ FlagGuard Studio

[![Tests: 78 Passed](https://img.shields.io/badge/tests-78%20passed-brightgreen.svg)](#-comprehensive-testing-guide)
[![API Tests: 56 Passed](https://img.shields.io/badge/api%20tests-56%20passed-blue.svg)](#1-backend-api--core-tests-56-passing-tests)
[![Web Tests: 22 Passed](https://img.shields.io/badge/vitest-22%20passed-blueviolet.svg)](#2-frontend-web-dashboard-tests-22-passing-tests)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

> **FlagDrift Guardian + VariantLens**  
> Built for the **WeMakeDevs Hackathon** (Track 03 — Open Source Track), powered by **[Flagsmith](https://github.com/Flagsmith/flagsmith)**.

---

## 💡 Overview

Modern development teams leverage feature flags for rapid experimentation, canary rollouts, and trunk-based development. However, feature flags introduce two major engineering headaches:

1. **Zombie & Stale Flag Debt (Post-Rollout)**: Flags linger in the codebase after 100% rollout, cluttering conditional logic, slowing build ASTs, and creating technical debt.
2. **Broken & Inaccessible Variants (Pre-Rollout)**: Multivariate feature variations (e.g. experimental theme variations, new checkout CTAs) often break WCAG accessibility standards, degrade contrast, or throw uncaught console exceptions before reaching users.

**FlagGuard Studio** unifies **FlagDrift Guardian** (post-rollout debt & governance) and **VariantLens** (pre-rollout accessibility & visual QA) into a developer tool and GitHub Action. It integrates directly with **Flagsmith's Management API**, **Flags API**, **Audit Logs**, **Segments**, and **Webhooks** as the single source of truth.

### How FlagSight Complements Flagsmith

Flagsmith provides built-in stale-flag indicators, code references, and environment toggles. FlagSight complements those workflows with local AST patch generation, cross-environment matrices, remote config type checks, and automated Playwright accessibility auditing:

| Capability | Flagsmith Foundation | How FlagSight Complements It |
| :--- | :--- | :--- |
| **Stale Flag Detection** | Built-in stale flags & code references | Combines multi-env audit logs + local **TypeScript AST code reference tracking** |
| **Dead Code Removal** | Identifies references in repos | Generates **AST `git apply` cleanup patches** (`flagdrift-cleanup.patch`) in dashboard & CI |
| **Environment Parity** | Per-environment state management | Adds a **Cross-Environment Drift Matrix** (highlights forgotten rollouts & prod-only flags) |
| **Remote Config Safety** | Typed/raw remote config values | Runs **AST Type & JSON Drift Checks** (catches `JSON.parse` / `Number()` mismatches pre-deploy) |
| **Pre-Rollout QA** | Identity & segment evaluation API | Adds **VariantLens**: Playwright + `axe-core` WCAG & crash audit driven by Flagsmith Identity evaluation |

---

## 🏛️ Architecture

```
                                     +-------------------------------------------+
                                     |           Flagsmith Self-Hosted           |
                                     |         (Port 8000: API + Admin UI)       |
                                     +-------------------------------------------+
                                              ^                         ^
                                              | Management API          | Flags API (Live Eval)
                                              | (/api/v1/projects/...)  | (/api/v1/flags/ & identities)
+------------------------------------+        |                         |
|           FlagGuard Web            |--------+                         |
|  (Next.js 14 + Tailwind: Port 3000)|                                  |
|  - Dynamic Project/Env Selectors   |                                  |
|  - FlagDrift Debt Matrix & Cleanup |                                  |
|  - Cross-Env Dev/Stage/Prod Matrix |                                  |
|  - Segment & Trait Simulator       |                                  |
|  - VariantLens Live <iframe> Grid  |                                  |
+------------------------------------+                                  |
                  |                                                     |
                  v REST / SSE (Port 4000)                              |
+------------------------------------+                                  |
|           FlagGuard API            |                                  |
|  (Node.js + Playwright + axe-core) |                                  |
|  - TypeScript AST Code Scanner     |                                  |
|  - AST Unified Diff Cleanup Engine |                                  |
|  - Audit Log Ownership Engine      |                                  |
|  - Remote Config Type Drift Engine |                                  |
|  - Headless A11y & Contrast Scanner|                                  |
+------------------------------------+                                  |
                  |                                                     |
                  v Headless Audit (?__fg_flag=... or ?__fg_bundle=...)  |
+-----------------------------------------------------------------------+---------+
|                                Demo Target App                                  |
|                       (Next.js Storefront on Port 3001)                         |
|  - Reusable useFlagsmithOverride Hook with Multi-Flag __fg_bundle Support       |
|  - Multivariate Theme Flag (Accessible Variant A vs Low-Contrast Variant B)     |
+---------------------------------------------------------------------------------+
```

---

## 🌟 Advanced Open-Source Flagsmith Add-Ons

FlagGuard Studio integrates natively with Flagsmith's open-source capabilities to provide automated flag governance and accessibility QA:

### 1. One-Click Archiving & Permanent-Tag Awareness
- **Flagsmith Management API Integration**: Directly archive Stale or Unused flags from the dashboard with one click (`POST /api/flagsmith/projects/:id/features/:featureId/archive`).
- **Protected Tag Exclusions**: Flags tagged `permanent`, `protected`, or custom tags defined via `PROTECTED_TAGS` are automatically recognized as permanent infrastructure or kill switches and exempted from Stale debt penalties.
- **One-Click Tagging**: Quickly apply permanent status tags directly from the drift view (`POST /api/flagsmith/projects/:id/features/:featureId/tags`).

### 2. Segment & Identity-Trait Multi-Flag Simulation (VariantLens)
- **Multi-Flag State Simulation**: Rather than testing only isolated flags, simulate combined flag evaluations across Flagsmith **Segments** or arbitrary **Identity Traits** (e.g. `plan=enterprise, beta=true`).
- **Flags API Identity Evaluation**: Evaluates rule-based flag overrides using Flagsmith's `/identities/` endpoint.
- **`__fg_bundle` Injection**: Passes the full multi-flag state JSON bundle to the target app via `__fg_bundle`, allowing Playwright + axe-core to audit complex cross-flag layout and accessibility collisions.

### 3. Audit-Log Ownership & Real Staleness Tracking
- **Flagsmith Audit Log Integration**: Queries Flagsmith's `/audit/` log stream (`getProjectAuditLogs`) to determine the exact author who created or last modified each feature flag.
- **True Modification Staleness**: Rather than relying solely on `created_date`, flags active without modifications use their latest audit log timestamp for precise staleness calculations.

### 4. Cross-Environment Drift Matrix (Dev vs. Staging vs. Prod)
- **Multi-Environment Inspection**: Concurrently fetches feature states across all project environments.
- **Forgotten Rollout Detection**: Automatically highlights flags that have been enabled in Dev/Staging for >30 days (or user-defined `staleDaysThreshold`) but remain disabled in Production.
- **Production-Only Zombies**: Detects flags active only in Production but disabled elsewhere.
- **Configurable Environments**: Configured via `MAX_MATRIX_ENVIRONMENTS` and `PRODUCTION_ENV_PATTERN`.

### 5. Remote Config Type & JSON Drift Checks
- **TypeScript AST Type Inference**: `TsAstScanner` inspects code consumption patterns around `flagsmith.getValue(...)`, identifying expected types from `JSON.parse(...)`, `Number(...)`, `parseInt(...)`, `parseFloat(...)`, `BigInt(...)`, `Math.floor/ceil/round(...)`, unary `+`, and TypeScript `as number` assertions.
- **Pre-Deploy Validation**: Validates live Remote Config values against inferred code expectations across environments, catching malformed JSON or non-numeric strings before they cause runtime crashes.

### 6. AST-Generated Cleanup Unified Diff Patches
- **Automated Code Cleanup**: Generates `git apply`-compatible unified diff patches (`astCleanup.ts`) that automatically remove obsolete `if (flagsmith.hasFeature('zombie'))` blocks, ternary conditions, and JSX expressions.
- **One-Click Copy**: Developers can copy the clean unified diff directly from the dashboard and apply it locally or via CI automation.

---

## ⚙️ Dynamic Configuration & Environment Variables

All behavior in FlagGuard Studio is fully dynamic and configurable via environment variables or runtime headers:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `4000` | FlagGuard API backend port |
| `INTERNAL_FLAGSMITH_URL` | `http://flagsmith:8000/api/v1` | Flagsmith API endpoint used inside Docker network |
| `PUBLIC_FLAGSMITH_URL` | `http://localhost:8000/api/v1` | Flagsmith API endpoint reachable from browser clients |
| `FLAGSMITH_ADMIN_TOKEN` | `""` | Flagsmith organisation or master admin token |
| `PROTECTED_TAGS` | `permanent,protected` | Comma-separated tag names exempted from Stale penalties |
| `MAX_MATRIX_ENVIRONMENTS` | `10` | Maximum number of environments to compare in Cross-Env matrix |
| `PRODUCTION_ENV_PATTERN` | `prod\|live` | Regex pattern to detect production environments |
| `PLAYWRIGHT_CONCURRENCY` | `2` | Global semaphore cap for concurrent Chromium instances |
| `SCAN_RATE_LIMIT_WINDOW_MS` | `60000` | Rate limiter sliding window for resource-intensive scan jobs |
| `SCAN_RATE_LIMIT_MAX` | `30` | Max scan requests per IP per window |
| `DRIFT_EXCLUDE_DIRS` | `""` | Additional directories to exclude from drift analysis |

---

## ✨ Key Features & Scoring Pillar Alignment

| Feature | Description | Hackathon Pillar |
| :--- | :--- | :--- |
| **Flagsmith as Source of Truth** | Connects to Flagsmith Management API (projects, environments, features, tags, segments, audit logs) & Flags API (live evaluation, identities). | **Use of Flagsmith** |
| **FlagDrift Guardian** | Statically audits codebases via fast-glob + TypeScript AST scanner to catch **Zombie Flags**, **Stale Flags**, **Unused Flags**, and **Remote Config Type Drift**. | **Impact & Debt Elimination** |
| **VariantLens Studio** | Multi-viewport side-by-side rendering with Playwright + axe-core to detect WCAG contrast violations, uncaught exceptions, and console errors across single variants and multi-flag identity simulations. | **Creativity & Accessibility** |
| **Zero Hardcoded Architecture** | All endpoints, project IDs, environments, protected tags, and repositories are resolved dynamically via headers, `.env`, or UI settings. | **Dynamic-First Rule** |
| **Reusable GitHub Action** | Ships with `action.yml` + `.github/workflows/flagdrift.yml` to post non-duplicative PR comments, enforce `--fail-on-zombie`, and accept `--protected-tags`. | **Track 03 Open Source** |

---

## 🚀 Quick Start (Local Docker Stack)

### 1. Clone & Setup Environment
```bash
git clone https://github.com/yashhh-23/FlagSight.git
cd FlagSight
cp .env.example .env
```

### 2. Boot All Services
```bash
docker-compose up -d --build
```

### 3. Manual Flagsmith Setup (Required Before Seeding)
1. Open **[http://localhost:8000](http://localhost:8000)** in your browser and create your initial Flagsmith admin account, Organisation, and Project (`FlagGuard Storefront`).
2. Navigate to **Settings -> Keys** (Organisation Admin API Keys) and create an Admin API Key.
3. Add the key to your `.env` file:
   ```env
   FLAGSMITH_ADMIN_TOKEN=your_copied_admin_token_here
   ```

### 4. Seed the Demo Flags & Reload Containers
Once `FLAGSMITH_ADMIN_TOKEN` is in `.env`, run:
```bash
npm run seed
docker compose up -d flagguard-api demo-app
```
This uses `@flagsmith/cli` (when installed, with Management API fallback) to create `checkout_theme`, `dark_mode_v1`, and `beta_export`, provisions the `enterprise_users` (`plan == enterprise` -> `bad_contrast`) segment override, intentionally omits `legacy_banner` for Zombie detection, and writes `NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY` into `.env`. Recreating `flagguard-api` and `demo-app` ensures they pick up the updated `.env` keys.

### 5. End-to-End Demo Story
1. **Flagsmith Flag Change -> Re-Scan**: Update `checkout_theme` or evaluate an identity/segment in Flagsmith (or trigger the Flagsmith Webhook to `POST /api/webhooks/flagsmith`).
2. **VariantLens Catches Contrast Failure**: Run VariantLens in **Evaluated via Flagsmith Engine** mode (`http://localhost:3000`) with trait `plan=enterprise`. FlagGuard evaluates baseline vs. the Flagsmith identity via `/api/v1/identities/`, renders the Flagsmith-served `bad_contrast` variant in Playwright + `axe-core`, and flags the WCAG 2.1 AA contrast failure.
3. **FlagDrift Produces Cleanup Patch**: Open **Settings (⚙️)** and set **Stale Flags Threshold (Days)** to `0` (on a fresh DB, flags have `0` days active), then run FlagDrift Guardian on the repository. It detects `legacy_banner` as a **Zombie Flag** (missing in Flagsmith), `dark_mode_v1` as **Stale**, and `beta_export` as **Unused**, and generates a `git apply`-ready `flagdrift-cleanup.patch` unified diff.

### 6. Port Map
| Service | URL | Role |
| :--- | :--- | :--- |
| **Flagsmith Admin UI & API** | `http://localhost:8000` | Feature Flag Management Engine |
| **FlagGuard Web Dashboard** | `http://localhost:3000` | FlagDrift & VariantLens Interface |
| **FlagGuard Backend API** | `http://localhost:4000` | Static Drift Scanner & Headless Playwright Auditor |
| **Demo Target App** | `http://localhost:3001` | Sample Storefront implementing Flagsmith SDK |

---

## 🧪 Comprehensive Testing Guide

FlagGuard Studio includes a complete suite of **78 automated tests** across unit, integration, and frontend component suites (**56 API unit/integration tests** + **22 Web/Component Vitest tests**):

### 1. Backend API & Core Tests (56 Passing Tests)
Runs TypeScript compile and executes Node.js native test runner across security, AST scanning, pagination, rate limiting, and unified classification:
```bash
npm run test:api
```
Includes:
- **SSRF Security Protection**: Blocks link-local, cloud metadata, private IPv4/IPv6, `0.0.0.0`, and non-HTTP schemes.
- **TypeScript AST Scanning**: Resolves constant strings, object literals, and multi-line `useFlags` arrays while ignoring unrelated form calls.
- **Remote Config Type Drift**: Verifies dynamic inference of `json` and `number` types and catches runtime mismatches.
- **AST Cleanup Diff Generator**: Verifies unified diff patch syntax compatible with `git apply`.
- **Concurrency & Rate Limiting**: Enforces Playwright semaphore concurrency and sliding-window rate limits.

### 2. Frontend Web Dashboard Tests (22 Passing Tests)
Runs Vitest + React Testing Library for the Next.js dashboard:
```bash
npm --workspace=flagguard-web test
```
Includes:
- **FlagDriftTab**: Filter tabs, trend metrics strip, Cross-Environment Matrix, and one-click Tag/Archive action dispatch.
- **VariantLensTab**: Responsive viewports, override URL links, variant comparison cards, and mock identity trait simulation.
- **DashboardPage**: SSE streaming lifecycle, polling fallback, and automatic abort/cancellation upon project or environment switching.

---

## 🛠️ Flagsmith CLI Integration

`npm run seed` uses `@flagsmith/cli` (`flagsmith feature create`) when installed to provision demo flags, falling back cleanly to the Management API if the CLI is absent:

```bash
# Install globally
npm install -g @flagsmith/cli

# Configure environment variables in your terminal session:
# (PowerShell)
$env:FLAGSMITH_API_URL="http://localhost:8000/api/v1"
$env:FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# (Bash / Linux / macOS)
export FLAGSMITH_API_URL="http://localhost:8000/api/v1"
export FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# Test listing projects and features directly from CLI
flagsmith project list
flagsmith feature list --project 1
```

---

## 🤖 Reusable GitHub Action Integration

Drop FlagGuard into any repository by adding `.github/workflows/flagdrift.yml`:

```yaml
name: 'FlagDrift Guardian CI'

on:
  pull_request:
    branches: [main]

jobs:
  audit-flags:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ./
        with:
          flagsmith-api-url: ${{ secrets.FLAGSMITH_API_URL }}
          flagsmith-admin-token: ${{ secrets.FLAGSMITH_ADMIN_TOKEN }}
          project-id: '1'
          fail-on-zombie: 'false'
          protected-tags: 'permanent,protected,killswitch'
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

---

## 📁 Repository Structure

```
.
├── .github/workflows/flagdrift.yml   # Reusable CI/CD PR audit workflow
├── action.yml                         # Standalone GitHub Action manifest
├── docker-compose.yml                 # Orchestration for all 7 microservices
├── packages/
│   └── core/                          # @flagsight/core shared types and utilities
│       ├── src/types.ts               # Unified TypeScript models
│       └── src/utils.ts               # Shared classification, URL parser, gitignore
├── demo-app/                          # Sample Next.js app with Flagsmith SDK
│   ├── src/hooks/useFlagsmithOverride.ts # Reusable flag override hook with __fg_bundle support
│   └── src/app/page.tsx               # Storefront showcasing 4 demo flag states
├── flagguard-api/                     # Express + Playwright + axe-core backend
│   ├── src/services/
│   │   ├── driftScanner.ts            # Codebase Scanner, Matrix, & Debt Analyzer
│   │   ├── variantLens.ts             # Playwright Headless Chromium A11y Engine
│   │   ├── flagsmithClient.ts         # Flagsmith Management & Flags API Client
│   │   └── scanners/
│   │       ├── tsAstScanner.ts        # TypeScript AST Scanner with type inference
│   │       ├── regexScanner.ts        # Multi-language comment-stripping scanner
│   │       └── astCleanup.ts          # AST Unified Diff Patch Generator
│   └── tests/                         # Unit and integration test suites
├── flagguard-web/                     # Next.js 14 + Tailwind CSS dashboard
│   ├── src/components/
│   │   ├── FlagDriftTab.tsx           # Debt overview, Cross-Env Matrix, & patch generator
│   │   ├── VariantLensTab.tsx         # Multi-variant preview & a11y drawer
│   │   ├── TopBar.tsx                 # Dynamic project & environment switcher
│   │   └── SettingsDrawer.tsx         # Real-time connection manager
│   └── src/__tests__/                 # Vitest React Testing Library suite
└── scripts/
    ├── flagdrift-ci.mjs               # Standalone CI script for GitHub Actions
    └── core/driftEngine.mjs           # Reusable CI engine leveraging @flagsight/core
```

---

## 📄 License
MIT © WeMakeDevs Hackathon — Open Source Track

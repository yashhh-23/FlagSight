# 🚀 FlagGuard Studio: Manual Actions & Setup Guide

This guide covers all manual actions needed from your end: spinning up self-hosted Flagsmith, generating required API tokens, connecting the **Flagsmith CLI**, and seeding the demo flags.

---

## 📋 Overview of Ports & Architecture

| Service | Port | Description |
| :--- | :--- | :--- |
| **Flagsmith Dashboard & API** | `http://localhost:8000` | Self-hosted feature flag management platform |
| **FlagGuard Web UI** | `http://localhost:3000` | FlagDrift Guardian & VariantLens dashboard |
| **FlagGuard API Engine** | `http://localhost:4000` | Headless Playwright a11y & AST code drift engine |
| **Demo Target App** | `http://localhost:3001` | Sample storefront implementing Flagsmith SDK |
| **PostgreSQL** | `5432` | Flagsmith relational database |

---

## 🛠️ Step 1: Spin Up the Stack with Docker Compose

Open your terminal in the `FlagSight` directory and run:

```bash
# 1. Ensure .env is present (already configured with default ports)
cp .env.example .env

# 2. Boot all 7 services in detached mode
docker-compose up -d --build
```

Wait ~20-30 seconds for PostgreSQL and the database migrations (`migrate-db`) to complete.

---

## 🔑 Step 2: Create Your Flagsmith Admin Account & Project

1. Open your browser and navigate to: **[http://localhost:8000](http://localhost:8000)**
2. Fill out the initial signup form:
   - **Email:** `admin@flagguard.local` (or your preferred email)
   - **Password:** `AdminPassword123!` (or your chosen password)
3. Create your first Organisation:
   - **Organisation Name:** `FlagGuard Studio Org`
4. Create your first Project:
   - **Project Name:** `FlagGuard Storefront`

---

## 🎟️ Step 3: Generate the Management API / Admin Token

FlagGuard Studio needs a Flagsmith **Management API Token** to dynamically fetch organisations, projects, environments, and feature flag variants.

1. In the Flagsmith Dashboard at `http://localhost:8000`:
2. Click on **Settings** (bottom left navigation) -> **Organisation** tab.
3. Click on **API Keys / Tokens** (or **Admin API Keys**).
4. Click **Create Admin API Key** / **Create Token**:
   - Name: `FlagGuard Engine Token`
5. Copy the generated key (starts with `ser.` or standard alphanumeric token).
6. Paste this token into your `.env` file:
   ```env
   FLAGSMITH_ADMIN_TOKEN=your_copied_admin_token_here
   ```
   *(You can also paste it directly into FlagGuard Web's UI Settings Drawer at `http://localhost:3000`)*.

---

## 🌐 Step 4: Get Environment Client Key for Demo App

1. In the Flagsmith Dashboard, select your project: `FlagGuard Storefront`.
2. Under Environments, select **Development**.
3. Click **Settings** (or Environment Settings) -> **Keys**.
4. Copy the **Client-Side Environment Key** (starts with `ser.` or a key hash).
5. Update your `.env` file:
   ```env
   NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY=your_copied_client_key_here
   ```

---

## 💻 Step 5: Connect with the Flagsmith CLI

Flagsmith provides an official CLI (`@flagsmith/cli` on npm / Go binary on GitHub).

### Option A: Install via npm globally
```bash
npm install -g @flagsmith/cli
```

### Option B: PowerShell Installation (Windows)
```powershell
irm https://raw.githubusercontent.com/Flagsmith/flagsmith-cli/main/install.ps1 | iex
```

### Connecting CLI to your Self-Hosted Instance:
Because you are running self-hosted Flagsmith at `http://localhost:8000/api/v1`, pass your custom `--api-url` and `--api-key` (the Admin Token created in Step 3):

```bash
# Test connection and list projects
flagsmith --api-url http://localhost:8000/api/v1 --api-key <YOUR_ADMIN_TOKEN> project list

# Or export them as environment variables in your terminal session:
# (PowerShell)
$env:FLAGSMITH_API_URL="http://localhost:8000/api/v1"
$env:FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# (Bash / Git Bash)
export FLAGSMITH_API_URL="http://localhost:8000/api/v1"
export FLAGSMITH_API_KEY="<YOUR_ADMIN_TOKEN>"

# Now run commands directly:
flagsmith project list
flagsmith environment list
```

---

## 🎯 Step 6: Seed the 4 Demo Flag Scenarios in Flagsmith

### Option A: One-Command Automated Seed (Recommended)
Once your `FLAGSMITH_ADMIN_TOKEN` is set in `.env`, run:
```bash
npm run seed
```
This script verifies `@flagsmith/cli` connectivity (when installed), provisions the 3 active Flagsmith demo flags (`checkout_theme`, `dark_mode_v1`, `beta_export`), leaves `legacy_banner` omitted for Zombie detection, and automatically writes `NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY` into `.env`.

### Option B: Manual Flagsmith UI Setup
Create the 3 active flags below in the Flagsmith UI under the `Development` environment (the 4th demo scenario, `legacy_banner`, is intentionally omitted to test Zombie flag detection):

| Flag Key | Type | Configuration / Description & Traits |
| :--- | :--- | :--- |
| **`checkout_theme`** | **Multivariate** | **Initial Value:** `default`<br>**Variant 1:** `bad_contrast` (Weight: 50%)<br>**Description:** *Multivariate checkout theme flag tested by VariantLens.*<br>**Traits / Behavior:** Variant A (`default`) passes WCAG AA contrast; Variant B (`bad_contrast`) intentionally fails contrast (~1.3:1). Supports identity trait simulation (e.g. `plan=enterprise`, `beta=true`) and `?__fg_flag=checkout_theme&__fg_val=bad_contrast`. |
| **`dark_mode_v1`** | **Standard Boolean** | **Default Enabled:** `true` (Enabled in Development)<br>**Description:** *Legacy dark mode toggle for Stale Flag detection demo.*<br>**Traits / Behavior:** 100% active flag; FlagDrift detects this as a **Stale Flag** (active with no recent changes).<br>💡 **Demo Tip:** On a fresh Flagsmith database, flags created today have `0` days elapsed. Open **Settings (⚙️)** in FlagGuard Studio and set **Stale Flag Threshold (Days)** to `0` so fresh demo flags are immediately detected as Stale during live demos! |
| **`beta_export`** | **Standard Boolean** | **Default Enabled:** `false`<br>**Description:** *Unused config flag in Flagsmith (not referenced in code).*<br>**Traits / Behavior:** Created in Flagsmith, but NOT referenced in `demo-app` code AST. FlagDrift detects this as an **Unused Flag** (candidate for archiving). |
| **`legacy_banner`** | **DO NOT CREATE IN FLAGSMITH** | **Code Default:** `false`<br>**Description:** *Legacy promotion banner referenced in `demo-app/src/app/page.tsx` AST, but omitted/deleted in Flagsmith.*<br>**Traits / Behavior:** FlagDrift detects this as a **Zombie Flag** and generates an AST unified diff cleanup patch (`flagdrift-cleanup.patch`). Test live via `?__fg_flag=legacy_banner&__fg_val=true`. |

---

## 🚀 Verification

Once containers are running and tokens are configured:
- Visit **[http://localhost:3000](http://localhost:3000)** to view **FlagGuard Studio**.
- Visit **[http://localhost:3001](http://localhost:3001)** to view the **Demo Storefront**.
  - Try appending `?__fg_flag=checkout_theme&__fg_val=bad_contrast` to see the intentional contrast bug!
  - Try appending `?__fg_flag=legacy_banner&__fg_val=true` to see the zombie banner!

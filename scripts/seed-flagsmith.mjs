#!/usr/bin/env node

/**
 * FlagSight - One-Command Flagsmith Demo Seeder
 *
 * Uses @flagsmith/cli (when installed) and the Flagsmith Management API to:
 *  1. Verify connection and resolve (or create) the target Project
 *  2. Retrieve the Development environment client API key
 *  3. Seed the 3 active demo flags (checkout_theme, dark_mode_v1, beta_export)
 *     while intentionally omitting legacy_banner so FlagDrift detects it as a Zombie flag
 *  4. Write NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY (and FLAGSMITH_ADMIN_TOKEN if passed) to .env
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

let formatFlagsmithAuthHeader;
try {
  const coreMod = await import('../packages/core/dist/index.js');
  formatFlagsmithAuthHeader = coreMod.formatFlagsmithAuthHeader;
} catch {
  formatFlagsmithAuthHeader = (token) => {
    const trimmed = String(token || '').trim();
    if (/^(Api-Key|Token|Bearer)\s+/i.test(trimmed)) return trimmed;
    return /^[a-f0-9]{40}$/i.test(trimmed) ? `Token ${trimmed}` : `Api-Key ${trimmed}`;
  };
}

const ROOT_DIR = path.resolve(process.cwd());
const ENV_PATH = path.join(ROOT_DIR, '.env');

function loadDotEnv(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    vars[k] = v;
  }
  return vars;
}

function updateDotEnv(filePath, updates) {
  let content = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf-8')
    : fs.existsSync(path.join(ROOT_DIR, '.env.example'))
    ? fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf-8')
    : '';

  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null || value === '') continue;
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${value}`);
    } else {
      content += `${content.endsWith('\n') || content === '' ? '' : '\n'}${key}=${value}\n`;
    }
  }
  fs.writeFileSync(filePath, content, 'utf-8');
}

const args = process.argv.slice(2);
function getArg(name, fallback = '') {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(`--${name}=`.length);
  }
  return fallback;
}

const dotEnv = loadDotEnv(ENV_PATH);
const apiUrl = (
  getArg('api-url') ||
  process.env.FLAGSMITH_API_URL ||
  dotEnv.PUBLIC_FLAGSMITH_URL ||
  'http://localhost:8000/api/v1'
).replace(/\/$/, '');
const adminToken = (
  getArg('token') ||
  process.env.FLAGSMITH_ADMIN_TOKEN ||
  dotEnv.FLAGSMITH_ADMIN_TOKEN ||
  ''
).trim();
const targetProjectName = getArg('project', 'FlagSight Storefront');

if (!adminToken) {
  console.error('❌ FLAGSMITH_ADMIN_TOKEN is required (set in .env, environment, or pass --token <TOKEN>).');
  process.exit(1);
}

const headers = {
  Authorization: formatFlagsmithAuthHeader(adminToken),
  'Content-Type': 'application/json',
};

async function apiRequest(method, endpoint, body) {
  const res = await fetch(`${apiUrl}${endpoint}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) {
    const err = new Error(`Flagsmith API ${method} ${endpoint} failed (${res.status}): ${typeof json === 'string' ? json : JSON.stringify(json)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function getFlagsmithCliBin() {
  const bin = process.platform === 'win32' ? 'flagsmith.cmd' : 'flagsmith';
  try {
    execFileSync(bin, ['--version'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      shell: process.platform === 'win32',
    });
    return bin;
  } catch {
    return null;
  }
}

function runFlagsmithCli(cliBin, cliArgs) {
  return execFileSync(cliBin, cliArgs, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15000,
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      FLAGSMITH_API_URL: apiUrl,
      FLAGSMITH_API_KEY: adminToken,
    },
  });
}

async function main() {
  console.log('====================================================');
  console.log('🌱 FlagSight: Automated Flagsmith Demo Seeder');
  console.log('====================================================');
  console.log(`📡 Flagsmith API: ${apiUrl}`);

  const cliBin = getFlagsmithCliBin();
  if (cliBin) {
    console.log(`✓ Found Flagsmith CLI (${cliBin}) — will use CLI for feature provisioning`);
  } else {
    console.log('ℹ @flagsmith/cli not found globally; using Flagsmith Management API');
  }

  // 1. Resolve Organisation
  const orgsData = await apiRequest('GET', '/organisations/');
  const orgs = Array.isArray(orgsData) ? orgsData : orgsData?.results || [];
  if (orgs.length === 0) {
    throw new Error('No Flagsmith organisations found for this admin token.');
  }
  const orgId = orgs[0].id;
  console.log(`🏢 Organisation:  ${orgs[0].name} (ID: ${orgId})`);

  // 2. Resolve or Create Project
  const projsData = await apiRequest('GET', '/projects/');
  const projects = Array.isArray(projsData) ? projsData : projsData?.results || [];
  let project = projects.find((p) => p.name === targetProjectName) || projects[0];
  if (!project) {
    project = await apiRequest('POST', '/projects/', {
      name: targetProjectName,
      organisation: orgId,
    });
    console.log(`✨ Created Project: ${project.name} (ID: ${project.id})`);
  } else {
    console.log(`📁 Using Project:   ${project.name} (ID: ${project.id})`);
  }

  // 3. Resolve Development Environment
  const envsData = await apiRequest('GET', `/environments/?project=${project.id}`);
  const envs = Array.isArray(envsData) ? envsData : envsData?.results || [];
  const devEnv = envs.find((e) => e.name.toLowerCase() === 'development') || envs[0];
  if (!devEnv) {
    throw new Error(`No environments found in project ${project.name}.`);
  }
  console.log(`🌐 Environment:   ${devEnv.name} (Key: ${devEnv.api_key})`);

  // 4. Fetch existing features
  const featsData = await apiRequest('GET', `/projects/${project.id}/features/`);
  const existingFeatures = Array.isArray(featsData) ? featsData : featsData?.results || [];
  const featureByName = new Map(existingFeatures.map((f) => [f.name, f]));

  // Helper to ensure feature exists (prefers @flagsmith/cli when installed, falls back to Management API)
  async function ensureFeature(spec) {
    const existing = featureByName.get(spec.name);
    if (existing) {
      console.log(`  • Flag "${spec.name}" already exists (ID: ${existing.id})`);
      return existing;
    }

    if (cliBin) {
      try {
        const cliArgs = [
          'feature',
          'create',
          spec.name,
          '--project',
          String(project.id),
          '--api-url',
          apiUrl,
          '--no-input',
          '--json',
        ];
        if (spec.description) cliArgs.push('--description', spec.description);
        if (spec.default_enabled) cliArgs.push('--enabled');
        if (spec.initial_value !== undefined) cliArgs.push('--value', String(spec.initial_value));
        if (Array.isArray(spec.multivariate_options) && spec.multivariate_options.length > 0) {
          cliArgs.push('--variants', JSON.stringify(spec.multivariate_options));
        }
        const out = runFlagsmithCli(cliBin, cliArgs);
        const created = JSON.parse(out);
        console.log(`  ✓ Created flag "${spec.name}" via @flagsmith/cli (ID: ${created.id}, type: ${created.type})`);
        return created;
      } catch (cliErr) {
        console.warn(`  ⚠️ @flagsmith/cli create failed for "${spec.name}", falling back to API: ${cliErr.message}`);
      }
    }

    const created = await apiRequest('POST', `/projects/${project.id}/features/`, spec);
    console.log(`  ✓ Created flag "${spec.name}" via Management API (ID: ${created.id}, type: ${created.type})`);
    return created;
  }

  // Seed Demo Flags (3 active Flagsmith flags; legacy_banner is intentionally omitted to simulate Zombie drift)
  const checkoutFlag = await ensureFeature({
    name: 'checkout_theme',
    type: 'MULTIVARIATE',
    initial_value: 'default',
    description: 'Multivariate checkout theme flag tested by VariantLens',
    multivariate_options: [
      {
        type: 'unicode',
        string_value: 'bad_contrast',
        default_percentage_allocation: 50,
      },
    ],
  });

  const darkModeFlag = await ensureFeature({
    name: 'dark_mode_v1',
    type: 'STANDARD',
    default_enabled: true,
    description: 'Legacy dark mode toggle for Stale Flag detection demo',
  });

  // Ensure dark_mode_v1 is enabled in Development environment
  try {
    const statesData = await apiRequest(
      'GET',
      `/environments/${devEnv.api_key}/featurestates/?feature=${darkModeFlag.id}`
    );
    const states = Array.isArray(statesData) ? statesData : statesData?.results || [];
    if (states[0] && !states[0].enabled) {
      await apiRequest(
        'PATCH',
        `/environments/${devEnv.api_key}/featurestates/${states[0].id}/`,
        { enabled: true }
      );
      console.log(`  ✓ Enabled "dark_mode_v1" in ${devEnv.name}`);
    }
  } catch (err) {
    console.warn(`  ⚠️ Could not toggle dark_mode_v1 state: ${err.message}`);
  }

  await ensureFeature({
    name: 'beta_export',
    type: 'STANDARD',
    default_enabled: false,
    description: 'Unused config flag in Flagsmith (not referenced in code)',
  });

  // 4b. Seed Segment (enterprise_users: plan == enterprise) + checkout_theme -> bad_contrast override
  try {
    const segsData = await apiRequest('GET', `/projects/${project.id}/segments/`);
    const existingSegments = Array.isArray(segsData) ? segsData : segsData?.results || [];
    let enterpriseSegment = existingSegments.find((s) => s.name === 'enterprise_users');

    if (!enterpriseSegment) {
      enterpriseSegment = await apiRequest('POST', `/projects/${project.id}/segments/`, {
        name: 'enterprise_users',
        description: 'Enterprise plan users for VariantLens identity & segment simulation',
        project: project.id,
        rules: [
          {
            type: 'ALL',
            rules: [
              {
                type: 'ANY',
                conditions: [
                  { operator: 'EQUAL', property: 'plan', value: 'enterprise' },
                ],
              },
            ],
          },
        ],
      });
      console.log(`  ✓ Created segment "enterprise_users" (plan == enterprise, ID: ${enterpriseSegment.id})`);
    } else {
      console.log(`  • Segment "enterprise_users" already exists (ID: ${enterpriseSegment.id})`);
    }

    // Ensure feature_segment & feature_state override exist for checkout_theme -> bad_contrast
    const fsData = await apiRequest(
      'GET',
      `/environments/${devEnv.api_key}/featurestates/?feature=${checkoutFlag.id}`
    );
    const envStates = Array.isArray(fsData) ? fsData : fsData?.results || [];
    const hasSegmentOverride = envStates.some((st) => st.feature_segment != null);

    if (!hasSegmentOverride) {
      const featureSegment = await apiRequest('POST', `/features/feature-segments/`, {
        feature: checkoutFlag.id,
        segment: enterpriseSegment.id,
        environment: devEnv.id,
      });

      const mvOptions = checkoutFlag.multivariate_options || [];
      const badContrastOption = mvOptions.find((o) => o.string_value === 'bad_contrast');

      await apiRequest('POST', `/environments/${devEnv.api_key}/featurestates/`, {
        feature: checkoutFlag.id,
        feature_segment: featureSegment.id,
        enabled: true,
        feature_state_value: 'bad_contrast',
        ...(badContrastOption
          ? {
              multivariate_feature_state_values: [
                {
                  multivariate_feature_option: badContrastOption.id,
                  percentage_allocation: 100,
                },
              ],
            }
          : {}),
      });
      console.log(`  ✓ Created segment override: enterprise_users -> checkout_theme = "bad_contrast" (100%)`);
    } else {
      console.log(`  • Segment override for "checkout_theme" already exists in ${devEnv.name}`);
    }
  } catch (segErr) {
    console.warn(`  ⚠️ Could not seed enterprise_users segment override: ${segErr.message}`);
  }

  // 5. Write environment key back to .env
  updateDotEnv(ENV_PATH, {
    FLAGSMITH_ADMIN_TOKEN: adminToken,
    NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY: devEnv.api_key,
  });

  console.log('\n====================================================');
  console.log('✅ Seeding Complete!');
  console.log(`   • Updated .env with NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY=${devEnv.api_key}`);
  console.log('   • Seeded: checkout_theme (MULTIVARIATE), dark_mode_v1 (STALE), beta_export (UNUSED)');
  console.log('   • Intentionally omitted: legacy_banner (ZOMBIE demo flag in demo-app)');
  console.log('   • Tip: Recreate running containers to load updated .env keys:');
  console.log('       docker compose up -d flagguard-api demo-app');
  console.log('   • Tip: In FlagGuard Settings (⚙️), set Stale Flags Threshold = 0 on a fresh DB to see dark_mode_v1 flagged immediately.');
  console.log('====================================================');
}

main().catch((err) => {
  console.error('❌ Seed failed:', err.message);
  process.exit(1);
});

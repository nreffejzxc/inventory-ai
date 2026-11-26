#!/usr/bin/env node

/**
 * Read-only Render environment-name guard.
 *
 * WHAT IT CHECKS. Production is driven by names that exist in three places: the server source
 * that reads them, `.env.example` that documents them, and the Render service that supplies
 * them. A rename in one place used to be visible only when a feature silently disappeared or a
 * boot refused. This script compares the explicit contract below against all three and exits 1
 * on any missing or stale name.
 *
 * WHAT IT NEVER READS OR PRINTS. Only environment NAMES are compared. A names file may contain
 * one name per line and is rejected if it contains `=` or any other value syntax. In `--render`
 * mode the API response is parsed with a reviver that discards every `value` property before the
 * result is used; no value is logged, compared, or retained.
 *
 * MODES
 *   node scripts/check-render-config.mjs --names-file=render-env-names.txt
 *   RENDER_API_KEY=... RENDER_SERVICE_ID=srv-... node scripts/check-render-config.mjs --render
 *
 * Exit codes: 0 = all names agree, 1 = drift found, 2 = usage or read failure.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(scriptDir, '..');
const examplePath = path.join(serverRoot, '.env.example');
const sourceRoots = [
  path.join(serverRoot, 'src'),
  path.join(serverRoot, 'platform-console'),
];

/**
 * The production-managed names this repository supports. This is deliberately explicit: it is
 * the contract a rename must update, rather than whatever a regex happens to find in the tree.
 */
export const REQUIRED_RENDER_ENV = Object.freeze([
  'NODE_ENV',
  'MONGODB_URI',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'TRUST_PROXY',
  'MAIL_PROVIDER',
  'MAIL_FROM',
  'BREVO_API_KEY',
  'PASSWORD_RESET_URL',
  'EMAIL_VERIFICATION_CODE_PEPPER',
  'AUDIT_ALERT_OWNER_EMAIL',
  'AUDIT_ALERT_BACKUP_1_EMAIL',
  'AUDIT_ALERT_BACKUP_2_EMAIL',
  'AUDIT_ALERT_ENABLED',
  'AUDIT_ALERT_MIN_SEVERITY',
  'AUDIT_ALERT_REPEAT_MS',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'AI_PROVIDER',
  'OPENROUTER_BASE_URL',
  'OPENROUTER_API_KEY',
  'AI_MODEL_OPENROUTER',
  'AI_FALLBACK_MODELS_OPENROUTER',
  'AI_REASONING_FREE_MODELS',
  'AI_REASONING_PAID_MODELS',
  'AI_RESEARCH_MODEL_OPENROUTER',
  'AI_WEB_SEARCH',
  'AI_WEB_FETCH',
  'AI_MODEL_COOLDOWN_MS',
  'AI_MODEL_FAILURE_THRESHOLD',
  'PLATFORM_ADMIN_JWT_SECRET',
  'PLATFORM_MFA_ENCRYPTION_KEY',
  'PLATFORM_CONSOLE_ORIGIN',
  'PLATFORM_API_ORIGIN',
  'PLATFORM_WEBAUTHN_ORIGIN',
  'PLATFORM_WEBAUTHN_RP_ID',
  'PLATFORM_ACCESS_KEY',
  'PLATFORM_ACCESS_USER',
]);

/** Render's own runtime selector, not a variable the application reads. */
export const PLATFORM_RENDER_ENV = Object.freeze(['NODE_VERSION']);

function uniqueNames(values) {
  return [...new Set(values)];
}

function nameLines(text) {
  return text.split(/\r?\n/).map((line) => line.trim());
}

/** A names-only file: blank lines and comments are allowed, values are refused. */
export function parseNamesFile(text) {
  const names = [];
  for (const line of nameLines(text)) {
    if (!line || line.startsWith('#')) continue;
    if (line.includes('=') || line.includes(':') || /\s/.test(line)) {
      throw new Error('names file must contain environment names only, never a value');
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(line)) {
      throw new Error(`names file contains an invalid environment name: ${line}`);
    }
    names.push(line);
  }
  return uniqueNames(names);
}

/** Every NAME documented by `.env.example`, whether active or commented out. */
export function parseExampleNames(text) {
  const names = [];
  const pattern = /^[ \t]*#?[ \t]*([A-Z][A-Z0-9_]*)[ \t]*=/gm;
  let match;
  while ((match = pattern.exec(text)) !== null) names.push(match[1]);
  return uniqueNames(names);
}

/** Every application source file is searched for a literal reference to a contract name. */
export function collectServerSourceText(roots = sourceRoots) {
  const chunks = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|js|mjs)$/.test(entry.name)) chunks.push(fs.readFileSync(full, 'utf8'));
    }
  };
  for (const root of Array.isArray(roots) ? roots : [roots]) walk(root);
  return chunks.join('\n');
}

/** Parse a Render env-vars response without retaining any value. */
export function extractRenderNames(payload) {
  if (!Array.isArray(payload)) throw new Error('Render env-vars response was not an array');
  const names = [];
  for (const row of payload) {
    if (!row || typeof row !== 'object') continue;
    const candidate = row.envVar && typeof row.envVar === 'object' ? row.envVar.key : row.key;
    if (typeof candidate === 'string' && /^[A-Z][A-Z0-9_]*$/.test(candidate)) {
      names.push(candidate);
    }
  }
  return uniqueNames(names);
}

/**
 * Pure comparison. `sourceText` is searched for each required literal, so a contract entry the
 * code no longer references is reported even when Render and `.env.example` still carry it.
 */
export function assessRenderConfig({
  required = REQUIRED_RENDER_ENV,
  platform = PLATFORM_RENDER_ENV,
  renderNames = [],
  sourceText = '',
  exampleText = '',
} = {}) {
  const requiredNames = uniqueNames(required);
  const platformNames = new Set(platform);
  const render = new Set(renderNames);
  const documented = new Set(parseExampleNames(exampleText));

  const missingOnRender = requiredNames.filter((name) => !render.has(name));
  const missingFromSource = requiredNames.filter(
    (name) => !new RegExp(`\\b${name}\\b`).test(sourceText),
  );
  const missingFromExample = requiredNames.filter((name) => !documented.has(name));
  const staleOnRender = [...render].filter(
    (name) => !requiredNames.includes(name) && !platformNames.has(name),
  );

  return {
    ok:
      missingOnRender.length === 0 &&
      missingFromSource.length === 0 &&
      missingFromExample.length === 0 &&
      staleOnRender.length === 0,
    required: requiredNames,
    platform: [...platformNames],
    renderNames: [...render].sort(),
    missingOnRender,
    missingFromSource,
    missingFromExample,
    staleOnRender,
  };
}

export function formatReport(report) {
  const list = (values) => (values.length === 0 ? 'none' : values.join(', '));
  const lines = [
    `[check-render-config] required=${report.required.length} render=${report.renderNames.length} ` +
      `platformAllowlist=${report.platform.length}`,
    `missing on Render: ${list(report.missingOnRender)}`,
    `not referenced by server source: ${list(report.missingFromSource)}`,
    `not documented in .env.example: ${list(report.missingFromExample)}`,
    `on Render but not in the contract (outdated or renamed): ${list(report.staleOnRender)}`,
  ];
  lines.push(report.ok ? 'OK — environment names agree.' : 'FAIL — environment-name drift found.');
  return lines.join('\n');
}

async function readRenderNames(serviceId) {
  const key = (process.env.RENDER_API_KEY || '').trim();
  if (!key) throw new Error('RENDER_API_KEY is required for --render');
  if (!serviceId) throw new Error('RENDER_SERVICE_ID is required for --render');
  if (!/^srv-[A-Za-z0-9-]+$/.test(serviceId)) {
    throw new Error('RENDER_SERVICE_ID does not look like a Render service id');
  }

  const url =
    `https://api.render.com/v1/services/${encodeURIComponent(serviceId)}` +
    '/env-vars?limit=100';
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Render API returned HTTP ${res.status}`);

  // The endpoint includes values because that is its contract. The reviver drops every `value`
  // property before the payload reaches the rest of this script.
  const text = await res.text();
  const namesOnly = JSON.parse(text, (name, value) => (name === 'value' ? undefined : value));
  return extractRenderNames(namesOnly);
}

function usage() {
  return [
    'Usage:',
    '  node scripts/check-render-config.mjs --names-file=<path>',
    '  RENDER_API_KEY=... RENDER_SERVICE_ID=srv-... node scripts/check-render-config.mjs --render',
    '',
    'A names file contains one environment variable name per line. Values are refused.',
  ].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage());
    return 0;
  }

  const namesFileArg = args.find((arg) => arg.startsWith('--names-file='));
  const useRender = args.includes('--render');
  if (Boolean(namesFileArg) === useRender) {
    console.error(`[check-render-config] Choose exactly one source.\n${usage()}`);
    return 2;
  }

  const renderNames = namesFileArg
    ? parseNamesFile(
        fs.readFileSync(
          path.resolve(serverRoot, namesFileArg.slice('--names-file='.length)),
          'utf8',
        ),
      )
    : await readRenderNames((process.env.RENDER_SERVICE_ID || '').trim());

  const report = assessRenderConfig({
    renderNames,
    sourceText: collectServerSourceText(),
    exampleText: fs.readFileSync(examplePath, 'utf8'),
  });
  console.log(formatReport(report));
  return report.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`[check-render-config] ${err instanceof Error ? err.message : 'check failed'}`);
      process.exit(2);
    });
}

export default {
  REQUIRED_RENDER_ENV,
  PLATFORM_RENDER_ENV,
  parseNamesFile,
  parseExampleNames,
  collectServerSourceText,
  extractRenderNames,
  assessRenderConfig,
  formatReport,
};

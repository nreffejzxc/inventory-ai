// Pure security/redaction helpers for the inventory-integrity runner.
//
// These helpers keep credentials, connection strings and tenant/business
// identifiers out of public logs, GitHub Issues, persisted notification state
// and error messages. Nothing here connects to MongoDB or writes data.

import { createHash } from 'node:crypto';

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** A stable, explicit per-execution identifier: workflow run id + attempt, GUID, etc. */
export function isValidRunId(value) {
  return typeof value === 'string' && RUN_ID_PATTERN.test(value.trim());
}

/** Keep credentials, connection strings and newlines out of logs and errors. */
export function sanitizeIntegrityDetail(value, maxLength = 400) {
  let text = String(value ?? '')
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://[redacted]')
    .replace(/\b(password|passwd|pwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1)}…`;
  return text;
}

/**
 * Fixed public-safe error classification. Public Issues and workflow output
 * must never contain raw driver/exception text, credential material or database
 * identifiers beyond the fixed database name.
 */
export function safeIntegrityError(value) {
  const text = String(value ?? '').toLowerCase();
  if (/invalid arguments/.test(text)) {
    return { code: 'invalid_arguments', message: 'integrity runner arguments were invalid' };
  }
  if (/baseline/.test(text)) {
    return { code: 'baseline_invalid', message: 'accepted baseline unavailable or invalid' };
  }
  if (/state/.test(text)) {
    return { code: 'state_unavailable', message: 'persistent integrity state unavailable or invalid' };
  }
  if (/heartbeat/.test(text)) {
    return { code: 'heartbeat_failed', message: 'integrity heartbeat could not be published' };
  }
  if (/notification|github|gh\b|issue/.test(text)) {
    return { code: 'notification_failed', message: 'GitHub notification could not be delivered' };
  }
  if (/timeout|timed out/.test(text)) {
    return { code: 'audit_timeout', message: 'integrity audit did not complete in time' };
  }
  if (/mongo|atlas|server selection|econn|etimedout|connection|network/.test(text)) {
    return { code: 'database_unavailable', message: 'production database could not be reached' };
  }
  if (/audit/.test(text)) {
    return { code: 'audit_not_completed', message: 'integrity audit did not complete' };
  }
  return { code: 'not_checked', message: 'integrity audit did not complete' };
}

/** Opaque, stable reference for a finding key (never the raw transaction id). */
export function opaqueFindingRef(key, length = 12) {
  return createHash('sha256').update(String(key ?? '')).digest('hex').slice(0, length);
}

/** Short deterministic digest for markers/signatures. */
export function stableDigest(value, length = 32) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, length);
}

const GITHUB_TOKEN_KEYS = new Set([
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'ACTIONS_RUNTIME_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
]);

/** Strip GitHub tokens before spawning the read-only MongoDB audit child. */
export function auditChildEnv(env = process.env) {
  const out = { ...env };
  for (const key of Object.keys(out)) {
    if (GITHUB_TOKEN_KEYS.has(key.toUpperCase())) delete out[key];
  }
  return out;
}

/** Strip database credentials before spawning the trusted GitHub CLI. */
export function ghChildEnv(env = process.env) {
  const out = { ...env };
  for (const key of ['MONGODB_URI', 'TEST_MONGODB_URI', 'BACKUP_MONGODB_URI', 'DRILL_MONGODB_URI']) {
    delete out[key];
  }
  return out;
}

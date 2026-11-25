#!/usr/bin/env node

/**
 * Read-only Brevo health check.
 *
 * WHAT IT PROVES. A deployment can have a syntactically present Brevo key and still be unable to
 * send: the key may be rejected, `MAIL_FROM` may not be an active sender, or the account may have
 * exhausted its email credits. This asks Brevo three questions and sends no email:
 *
 *   GET /v3/account  — is the API key accepted, and what are the remaining email credits?
 *   GET /v3/senders  — is the configured MAIL_FROM an active sender?
 *
 * IP AUTHORIZATION. Brevo can reject a valid key from an unauthorized source IP. The ordinary API
 * does not expose that account's authorized-IP list (the master-account `/corporate/ip` endpoint is
 * a different product surface), so this check does not claim an allowlist proof. A 401/403 is
 * reported as an authentication-or-IP refusal, and a 200 is explicitly labelled "not proven" for
 * allowlisting rather than being mistaken for one.
 *
 * WHAT IT NEVER PRINTS. The API key, MAIL_FROM, any address from either response, the account
 * email, company details, or a raw error body. Only sanitized statuses, HTTP status codes and safe
 * snake_case error codes are shown.
 *
 * EXIT CODES
 *   0  OK             authentication, active sender and a positive email-credit balance verified
 *   1  FAILED         Brevo rejected the key, the sender is missing/inactive, or credits are zero
 *   2  NOT VERIFIED   configuration is missing, Brevo/network could not be checked, or the
 *                      response did not contain enough information to verify all three checks
 *
 * USAGE
 *   npm run check:brevo
 *
 * The script is read-only. It never calls /v3/smtp/email and never changes account settings.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ACCOUNT_URL = 'https://api.brevo.com/v3/account';
const SENDERS_URL = 'https://api.brevo.com/v3/senders';
const USER_AGENT = 'InventoryAI-brevo-check/1.0';
const DEFAULT_TIMEOUT_MS = 15000;
const SAFE_ERROR_CODE = /^[a-z0-9_]{1,64}$/;

const USAGE = `Read-only Brevo health check.

Usage:
  npm run check:brevo

Checks the configured API key, MAIL_FROM active-sender status and remaining email credits.
Sends no email and prints no key, address or raw upstream body.
`;

/** Extract the address from `Name <address>` or a bare address, lower-cased for matching. */
export function parseMailFrom(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const angle = /^(.*?)\s*<\s*([^<>]+?)\s*>$/.exec(raw);
  const candidate = (angle ? angle[2] : raw).trim().toLowerCase();
  return /^[^\s<>@]+@[^\s<>@]+$/.test(candidate) ? candidate : '';
}

/**
 * Sum the remaining email credits in Brevo's account response.
 *
 * `/v3/account` returns a `plan` array; SMS also uses `creditsType: "sendLimit"`, so `type: "sms"`
 * is excluded explicitly. Credit values are documented as numeric but can arrive as strings.
 */
export function emailPlanCredits(account) {
  const plans = Array.isArray(account?.plan) ? account.plan : [];
  const emailPlans = plans.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const creditsType =
      typeof entry.creditsType === 'string' ? entry.creditsType.trim().toLowerCase() : '';
    const type = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
    return creditsType === 'sendlimit' && type !== 'sms';
  });

  if (emailPlans.length === 0) return { known: false, credits: null, plans: 0 };

  const values = emailPlans.map((entry) => {
    const raw = entry.credits;
    if (typeof raw !== 'number' && typeof raw !== 'string') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  });
  if (values.some((value) => value === null)) {
    return { known: false, credits: null, plans: emailPlans.length };
  }

  return {
    known: true,
    credits: values.reduce((total, value) => total + value, 0),
    plans: emailPlans.length,
  };
}

/** Match MAIL_FROM against Brevo's sender list; any active match wins. */
export function assessSenderMatch(payload, mailFrom) {
  const wanted = parseMailFrom(mailFrom);
  if (!wanted) return { state: 'invalid' };
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.senders)) {
    return { state: 'malformed' };
  }

  const matches = payload.senders.filter(
    (sender) =>
      sender &&
      typeof sender === 'object' &&
      typeof sender.email === 'string' &&
      sender.email.trim().toLowerCase() === wanted,
  );
  if (matches.length === 0) return { state: 'missing' };
  if (matches.some((sender) => sender.active === true)) return { state: 'active' };
  return { state: 'inactive' };
}

function safeErrorCode(body) {
  if (!body || typeof body !== 'object') return '';
  const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
  return SAFE_ERROR_CODE.test(code) ? code : '';
}

function statusSuffix(status, body) {
  const code = safeErrorCode(body);
  return `HTTP ${status}${code ? ` (${code})` : ''}`;
}

async function requestJson(url, apiKey, fetchImpl, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'api-key': apiKey,
        'user-agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { kind: 'transport' };
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    // A non-JSON body is not relayed; the caller reports only the HTTP status.
  }
  return { kind: 'response', ok: response.ok, status: response.status, body };
}

function formatCredits(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/**
 * Run all three checks. Dependency injection keeps the test suite network-free and deterministic.
 */
export async function runBrevoCheck({
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const lines = [];
  const line = (label, value) => lines.push(`[brevo:check] ${label.padEnd(8)}: ${value}`);

  const provider = (env.MAIL_PROVIDER || '').trim().toLowerCase();
  const apiKey = (env.BREVO_API_KEY || '').trim();
  const mailFrom = (env.MAIL_FROM || '').trim();

  if (provider !== 'brevo') {
    line('config', 'NOT VERIFIED — MAIL_PROVIDER must be brevo.');
    line('result', 'NOT VERIFIED — no request was sent.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  if (!apiKey) {
    line('config', 'NOT VERIFIED — BREVO_API_KEY is not set.');
    line('result', 'NOT VERIFIED — no request was sent.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  if (!mailFrom || !parseMailFrom(mailFrom)) {
    line('config', 'NOT VERIFIED — MAIL_FROM is not a usable address.');
    line('result', 'NOT VERIFIED — no request was sent.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  line('config', 'OK — MAIL_PROVIDER=brevo; credential and sender are set.');

  const account = await requestJson(ACCOUNT_URL, apiKey, fetchImpl, timeoutMs);
  if (account.kind === 'transport') {
    line('auth', 'NOT VERIFIED — Brevo could not be reached.');
    line('ip', 'NOT CHECKED — no response was received.');
    line('result', 'NOT VERIFIED — network or timeout; no conclusion about the key.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  if (!account.ok) {
    line('auth', `FAILED — ${statusSuffix(account.status, account.body)}.`);
    if (account.status === 403) {
      line(
        'ip',
        'FAILED — 403 can mean this source IP is not authorized, or the key lacks permission. ' +
          'Brevo does not expose the authorized-IP list through this API.',
      );
      line('result', 'FAILED — the API key or this source IP is not authorized.');
    } else if (account.status === 401) {
      line('ip', 'NOT CHECKED — authentication failed before the IP policy could be evaluated.');
      line('result', 'FAILED — the API key was rejected.');
    } else {
      line('ip', 'NOT CHECKED — authentication failed before the IP policy could be evaluated.');
      line('result', 'FAILED — Brevo rejected the authentication check.');
    }
    return { exitCode: 1, status: 'failed', lines };
  }
  line('auth', `OK — ${statusSuffix(account.status, account.body)}.`);
  line(
    'ip',
    'NOT PROVEN — this source IP reached Brevo, but the authorized-IP list is not exposed here. ' +
      'A 200 does not prove allowlisting while IP blocking is inactive.',
  );

  const senders = await requestJson(SENDERS_URL, apiKey, fetchImpl, timeoutMs);
  if (senders.kind === 'transport') {
    line('sender', 'NOT VERIFIED — Brevo could not be reached for the sender list.');
    line('result', 'NOT VERIFIED — authentication passed, but sender status is unknown.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  if (!senders.ok) {
    line('sender', `FAILED — ${statusSuffix(senders.status, senders.body)}.`);
    line(
      'ip',
      senders.status === 403
        ? 'NOT VERIFIED — a sender-list 403 can be an IP refusal or a key-permission refusal.'
        : 'NOT CHECKED — the sender list could not be read.',
    );
    line('result', 'FAILED — the sender list could not be read.');
    return { exitCode: 1, status: 'failed', lines };
  }

  const sender = assessSenderMatch(senders.body, mailFrom);
  if (sender.state === 'malformed' || sender.state === 'invalid') {
    line('sender', 'NOT VERIFIED — Brevo returned an unusable sender list.');
    line('result', 'NOT VERIFIED — authentication passed, but the active sender was not proven.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  if (sender.state === 'missing') {
    line('sender', 'FAILED — MAIL_FROM is not a configured sender.');
    line('result', 'FAILED — create or verify this sender in Brevo.');
    return { exitCode: 1, status: 'failed', lines };
  }
  if (sender.state === 'inactive') {
    line('sender', 'FAILED — MAIL_FROM is configured but not active.');
    line('result', 'FAILED — verify the sender in Brevo before relying on mail.');
    return { exitCode: 1, status: 'failed', lines };
  }
  line('sender', 'ACTIVE — MAIL_FROM matches an active sender.');

  const credits = emailPlanCredits(account.body);
  if (!credits.known) {
    line('credits', 'UNKNOWN — no usable email send-limit plan in the account response.');
    line('result', 'NOT VERIFIED — authentication and sender passed; credits are unknown.');
    return { exitCode: 2, status: 'not-verified', lines };
  }
  line('credits', `${formatCredits(credits.credits)} remaining (${credits.plans} email plan(s)).`);
  if (credits.credits <= 0) {
    line('result', 'FAILED — no email credits remain; Brevo cannot send.');
    return { exitCode: 1, status: 'failed', lines };
  }

  line('result', 'OK — API authentication, active sender and remaining credits verified.');
  return { exitCode: 0, status: 'ok', lines };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (args.length > 0) {
    console.error('[brevo:check] Unknown argument; use --help.');
    return 2;
  }

  await import('dotenv/config');
  const result = await runBrevoCheck();
  console.log(result.lines.join('\n'));
  return result.exitCode;
}

const invokedDirectly =
  process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch(() => {
      // Never print provider text: it can contain an address or an upstream detail.
      console.error('[brevo:check] NOT VERIFIED — check failed; no credential or address is printed.');
      process.exitCode = 2;
    });
}

export default { parseMailFrom, emailPlanCredits, assessSenderMatch, runBrevoCheck };

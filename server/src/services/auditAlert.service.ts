/**
 * Audit-outbox alert routing.
 *
 * WHAT THIS ADDS. `auditHealth.service.ts` computes a bounded health snapshot and writes
 * `[audit-health] ALERT` lines to the server log. Those lines are only useful to somebody
 * already reading the log. This module turns the same snapshot into an operational email
 * to the people named in the environment, so a FAILED audit row is discovered by the owner
 * rather than by a later audit.
 *
 * WHO RECEIVES WHAT. The three variables are the complete recipient list:
 *
 *   AUDIT_ALERT_OWNER_EMAIL     accountable owner / CEO
 *   AUDIT_ALERT_BACKUP_1_EMAIL  primary backup
 *   AUDIT_ALERT_BACKUP_2_EMAIL  secondary backup
 *
 * P1, P2, P3 and the recovery message all go to every VALID configured address. This is a
 * uniform fan-out by design: email cannot observe acknowledgement, so a "secondary" address
 * is a redundant recipient, not a system-triggered escalation. One message per address means
 * no recipient sees another's address in a `To:` header, and two roles that share an inbox
 * produce one message rather than two.
 *
 * NO RECIPIENT IS HARDCODED. The values are read from the environment at call time, so the
 * same build runs locally (`server/.env`) and on Render (Environment variables) with no code
 * change. Nothing in this module returns, logs or throws an address; a log line names a role
 * ("accountable owner"), never the mailbox.
 *
 * MISSING OR INVALID VALUES DEGRADE, THEY DO NOT CRASH. A blank address is simply not a
 * recipient. A malformed address is skipped and reported by variable name, so a typo costs
 * that one recipient and never the other two, and never a boot. With no valid recipient at
 * all, the existing `[audit-health]` log remains the alert channel.
 *
 * TRANSITIONS, NOT A HEARTBEAT. The scheduler runs every five minutes. Sending on every pass
 * would deliver 288 messages a day for one stuck row, so:
 *
 *   - first occurrence of a severity sends once;
 *   - a severity CHANGE sends immediately;
 *   - an unchanged condition repeats at most every `AUDIT_ALERT_REPEAT_MS` (default 6 h);
 *   - a transport failure retries with bounded exponential backoff instead of waiting for the
 *     six-hour repeat window;
 *   - clearing the condition sends one recovery message.
 *
 * The state is DURABLE. A singleton `audit_alert_state` document holds the current severity,
 * event key, repeat/retry cadence and a short lease; `audit_alert_deliveries` holds one row per
 * event and unique recipient. A restart resumes the same event, and two instances cannot both
 * deliver it while the lease is held. The provider has no idempotency key, so a crash between a
 * provider acceptance and the ledger write can still produce one duplicate; every other retry
 * and restart is deduplicated. That boundary is documented in `docs/AUDIT_ALERTS.md` and the
 * runbook.
 *
 * TEST SAFETY. `dispatchAuditAlert` returns without sending when the process declares itself a
 * test run (`NODE_ENV=test` or `TEST_MODE`), even if addresses happen to be configured. Unit
 * tests pass `testProcess: false` explicitly and inject a memory store; the production default is
 * the MongoDB store.
 */

import { randomUUID } from 'node:crypto';

import { isTestProcess } from '../config/env.ts';
import { INSTANCE_ID } from '../config/instanceIdentity.ts';
import { sendAuditAlertEmail } from './mail/index.ts';
import {
  auditAlertRecipientKey,
  createMongoAuditAlertStore,
  emptyAuditAlertState,
  type AuditAlertStore,
} from './auditAlertState.service.ts';
import type { AuditAlertEmailSeverity } from './mail/templates/auditAlert.ts';
import {
  recordAuditEmailDeliveryFailure,
  recordAuditEmailDeliverySuccess,
} from './auditEmailHealth.service.ts';
import { isValidEmailAddress, normalizeEmail } from '../utils/validate.ts';

export const AUDIT_ALERT_OWNER_ENV = 'AUDIT_ALERT_OWNER_EMAIL';
export const AUDIT_ALERT_BACKUP_1_ENV = 'AUDIT_ALERT_BACKUP_1_EMAIL';
export const AUDIT_ALERT_BACKUP_2_ENV = 'AUDIT_ALERT_BACKUP_2_EMAIL';

export type AuditAlertRole = 'owner' | 'backup1' | 'backup2';
export type AuditAlertSeverity = 'P1' | 'P2' | 'P3';

/**
 * The bounded subset of the audit-health snapshot this module needs. Declaring it structurally
 * keeps alert routing independent of the outbox reader, so it can be reviewed and deployed as
 * an alert-only change and tested with a plain object.
 */
export type AuditAlertHealthSnapshot = {
  outbox?: {
    counts?: Partial<Record<'PENDING' | 'SENDING' | 'DELIVERED' | 'FAILED', number>>;
    oldest?: {
      FAILED?: { statusAgeMs?: number | null } | null;
    } | null;
  } | null;
  failedOverdue?: { count?: number | null; oldestAgeMs?: number | null } | null;
  /**
   * FAILED rows that have reached a retry count, regardless of the last `updatedAt`. A row that
   * fails every five minutes never becomes old by `updatedAt`, so attempts are a separate input.
   */
  failedAttempts?: {
    atLeast3?: number | null;
    atLeast6?: number | null;
    max?: number | null;
  } | null;
  unmarked?: { overdue?: number | null; overdueOldestAgeMs?: number | null } | null;
};

export const AUDIT_ALERT_ROLES: readonly AuditAlertRole[] = ['owner', 'backup1', 'backup2'];

const ROLE_ENV: Record<AuditAlertRole, string> = {
  owner: AUDIT_ALERT_OWNER_ENV,
  backup1: AUDIT_ALERT_BACKUP_1_ENV,
  backup2: AUDIT_ALERT_BACKUP_2_ENV,
};

const ROLE_LABEL: Record<AuditAlertRole, string> = {
  owner: 'accountable owner',
  backup1: 'primary backup',
  backup2: 'secondary backup',
};

/** P1 — a row stuck for 24 hours, or 25 or more FAILED rows. */
export const AUDIT_FAILED_INCIDENT_MS = 24 * 60 * 60_000;
export const AUDIT_FAILED_INCIDENT_ROWS = 25;
/** P2 — 3 or more FAILED rows, or one that has not retried for 60 minutes. */
export const AUDIT_FAILED_PAGE_ROWS = 3;
export const AUDIT_UNMARKED_PAGE_MS = 60 * 60_000;

/** An unchanged condition repeats at most this often. Six hours is the documented default. */
export const AUDIT_ALERT_DEFAULT_REPEAT_MS = 6 * 60 * 60_000;
const AUDIT_ALERT_MIN_REPEAT_MS = 60_000;

/** A failed delivery is retried sooner than the repeat window, with a bounded delay. */
export const AUDIT_ALERT_RETRY_BASE_MS = 5 * 60_000;
export const AUDIT_ALERT_RETRY_MAX_MS = 60 * 60_000;
export const AUDIT_ALERT_MAX_RETRIES = 6;
/** A dispatch lease is longer than a mail request timeout but short enough to recover quickly. */
export const AUDIT_ALERT_LEASE_MS = 2 * 60_000;
/** FAILED rows that have reached this many attempts are P3 even when their last retry is fresh. */
export const AUDIT_FAILED_ATTENTION_ATTEMPTS = 3;
/** The same row at this many attempts is P2. */
export const AUDIT_FAILED_PAGE_ATTEMPTS = 6;

/** Retry 1 waits 5 min, then 10, 20, 40, 60 and 60 min; later failures stop retrying. */
export function auditAlertRetryDelayMs(retryNumber: number): number {
  const retry = Number.isFinite(retryNumber) ? Math.max(1, Math.floor(retryNumber)) : 1;
  return Math.min(AUDIT_ALERT_RETRY_BASE_MS * 2 ** (retry - 1), AUDIT_ALERT_RETRY_MAX_MS);
}

export type AuditAlertConfigProblem = { variable: string; message: string };

/** One address and every role it holds, so a shared inbox is mailed once. */
export type AuditAlertRecipient = {
  address: string;
  roles: AuditAlertRole[];
};

export type AuditAlertConfig = {
  enabled: boolean;
  minSeverity: AuditAlertSeverity;
  repeatMs: number;
  recipients: AuditAlertRecipient[];
  problems: AuditAlertConfigProblem[];
};

function trimmed(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function parseEnabled(raw: string): { enabled: boolean; invalid: boolean } {
  if (!raw) return { enabled: true, invalid: false };
  const value = raw.toLowerCase();
  if (['true', '1', 'on', 'yes'].includes(value)) return { enabled: true, invalid: false };
  if (['false', '0', 'off', 'no'].includes(value)) return { enabled: false, invalid: false };
  return { enabled: true, invalid: true };
}

function parseSeverity(raw: string): { severity: AuditAlertSeverity; invalid: boolean } {
  if (!raw) return { severity: 'P3', invalid: false };
  const value = raw.toUpperCase();
  if (value === 'P1' || value === 'P2' || value === 'P3') {
    return { severity: value, invalid: false };
  }
  return { severity: 'P3', invalid: true };
}

function parseRepeatMs(raw: string): { repeatMs: number; invalid: boolean } {
  if (!raw) return { repeatMs: AUDIT_ALERT_DEFAULT_REPEAT_MS, invalid: false };
  const value = Number(raw);
  if (Number.isFinite(value) && value >= AUDIT_ALERT_MIN_REPEAT_MS) {
    return { repeatMs: Math.round(value), invalid: false };
  }
  return { repeatMs: AUDIT_ALERT_DEFAULT_REPEAT_MS, invalid: true };
}

/**
 * Read and validate the complete audit-alert configuration.
 *
 * Pure in the sense that matters for a test: it reads only the value bag it is given and
 * returns a value. Problems name a VARIABLE and a reason — never the rejected address — so
 * this object is safe to print.
 */
export function auditAlertConfig(
  values: Record<string, string | undefined> = process.env,
): AuditAlertConfig {
  const problems: AuditAlertConfigProblem[] = [];

  const enabled = parseEnabled(trimmed(values.AUDIT_ALERT_ENABLED));
  if (enabled.invalid) {
    problems.push({
      variable: 'AUDIT_ALERT_ENABLED',
      message: 'AUDIT_ALERT_ENABLED must be true or false; using true.',
    });
  }

  const minimum = parseSeverity(trimmed(values.AUDIT_ALERT_MIN_SEVERITY));
  if (minimum.invalid) {
    problems.push({
      variable: 'AUDIT_ALERT_MIN_SEVERITY',
      message: 'AUDIT_ALERT_MIN_SEVERITY must be P1, P2 or P3; using P3.',
    });
  }

  const repeat = parseRepeatMs(trimmed(values.AUDIT_ALERT_REPEAT_MS));
  if (repeat.invalid) {
    problems.push({
      variable: 'AUDIT_ALERT_REPEAT_MS',
      message:
        `AUDIT_ALERT_REPEAT_MS must be a whole number of milliseconds of at least ` +
        `${AUDIT_ALERT_MIN_REPEAT_MS}; using ${AUDIT_ALERT_DEFAULT_REPEAT_MS}.`,
    });
  }

  const byAddress = new Map<string, AuditAlertRecipient>();
  for (const role of AUDIT_ALERT_ROLES) {
    const variable = ROLE_ENV[role];
    const raw = trimmed(values[variable]);
    if (!raw) continue;
    if (!isValidEmailAddress(raw)) {
      problems.push({
        variable,
        message: `${variable} is not a valid email address; that recipient will not receive audit alerts.`,
      });
      continue;
    }
    const address = normalizeEmail(raw);
    const existing = byAddress.get(address);
    if (existing) existing.roles.push(role);
    else byAddress.set(address, { address, roles: [role] });
  }

  const recipients = [...byAddress.values()];
  const hasOwner = recipients.some((recipient) => recipient.roles.includes('owner'));
  if (!hasOwner && recipients.length > 0) {
    problems.push({
      variable: AUDIT_ALERT_OWNER_ENV,
      message:
        `${AUDIT_ALERT_OWNER_ENV} is not set; audit alerts will go only to the configured ` +
        'backup recipients, so no accountable owner is directly notified.',
    });
  }

  return {
    enabled: enabled.enabled,
    minSeverity: minimum.severity,
    repeatMs: repeat.repeatMs,
    recipients,
    problems,
  };
}

/**
 * The one boot line for this integration. It names roles and settings, never an address,
 * and it has no error-level variant: an unconfigured audit alert is a log-only state, not
 * a reason to alarm an operator who has not asked for email.
 */
export function auditAlertConfigurationLine(config: AuditAlertConfig = auditAlertConfig()): string {
  if (!config.enabled) {
    return '[config] audit alerts off (AUDIT_ALERT_ENABLED=false); alerts are logged only';
  }
  if (config.recipients.length === 0) {
    return '[config] audit alerts on but no recipient is configured; alerts are logged only';
  }
  const present = new Set<AuditAlertRole>();
  for (const recipient of config.recipients) {
    for (const role of recipient.roles) present.add(role);
  }
  const roles = AUDIT_ALERT_ROLES.filter((role) => present.has(role)).join('+');
  const repeatHours = (config.repeatMs / 3_600_000).toFixed(1);
  return (
    `[config] audit alerts on recipients=${roles} minSeverity=${config.minSeverity} ` +
    `repeatHours=${repeatHours}`
  );
}

export type AuditAlertEvaluation = {
  severity: AuditAlertSeverity | null;
  reasons: string[];
};

function ageWords(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return 'an unknown time';
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} minutes`;
  return `${(minutes / 60).toFixed(1)} hours`;
}

/**
 * Turn one health snapshot into a severity, using the runbook's thresholds.
 *
 * P1 outranks P2 outranks P3; only the highest crossed threshold is reported, with every
 * reason that supports it. The snapshot's own `alerts` strings are not reused as severity
 * input: they describe ages, while the runbook also has row-count thresholds that the alert
 * text does not state.
 */
export function evaluateAuditAlert(snapshot: AuditAlertHealthSnapshot): AuditAlertEvaluation {
  const failed = snapshot.outbox?.counts?.FAILED ?? 0;
  const oldestFailedStatusAgeMs = snapshot.outbox?.oldest?.FAILED?.statusAgeMs ?? null;
  const failedOverdue = snapshot.failedOverdue?.count ?? 0;
  const oldestFailedOverdueAgeMs = snapshot.failedOverdue?.oldestAgeMs ?? null;
  const failedAtLeast3 = snapshot.failedAttempts?.atLeast3 ?? 0;
  const failedAtLeast6 = snapshot.failedAttempts?.atLeast6 ?? 0;
  const unmarkedOverdue = snapshot.unmarked?.overdue ?? 0;
  const oldestUnmarkedOverdueAgeMs = snapshot.unmarked?.overdueOldestAgeMs ?? null;

  const reasons: string[] = [];

  if (
    failed >= AUDIT_FAILED_INCIDENT_ROWS ||
    (oldestFailedStatusAgeMs != null && oldestFailedStatusAgeMs >= AUDIT_FAILED_INCIDENT_MS)
  ) {
    if (failed >= AUDIT_FAILED_INCIDENT_ROWS) {
      reasons.push(
        `${failed} FAILED audit-outbox rows meet the P1 threshold of ` +
          `${AUDIT_FAILED_INCIDENT_ROWS} or more.`,
      );
    }
    if (
      oldestFailedStatusAgeMs != null &&
      oldestFailedStatusAgeMs >= AUDIT_FAILED_INCIDENT_MS
    ) {
      reasons.push(
        `The oldest FAILED audit-outbox row has not left FAILED for ` +
          `${ageWords(oldestFailedStatusAgeMs)} (P1 threshold: 24 hours).`,
      );
    }
    return { severity: 'P1', reasons };
  }

  if (
    failed >= AUDIT_FAILED_PAGE_ROWS ||
    failedAtLeast6 > 0 ||
    (failedOverdue > 0 &&
      oldestFailedOverdueAgeMs != null &&
      oldestFailedOverdueAgeMs >= AUDIT_UNMARKED_PAGE_MS) ||
    (unmarkedOverdue > 0 &&
      oldestUnmarkedOverdueAgeMs != null &&
      oldestUnmarkedOverdueAgeMs >= AUDIT_UNMARKED_PAGE_MS)
  ) {
    if (failed >= AUDIT_FAILED_PAGE_ROWS) {
      reasons.push(
        `${failed} FAILED audit-outbox rows meet the P2 threshold of ` +
          `${AUDIT_FAILED_PAGE_ROWS} or more.`,
      );
    }
    if (failedAtLeast6 > 0) {
      reasons.push(
        `${failedAtLeast6} FAILED audit-outbox row(s) have reached ` +
          `${AUDIT_FAILED_PAGE_ATTEMPTS} delivery attempts (P2 threshold).`,
      );
    }
    if (
      failedOverdue > 0 &&
      oldestFailedOverdueAgeMs != null &&
      oldestFailedOverdueAgeMs >= AUDIT_UNMARKED_PAGE_MS
    ) {
      reasons.push(
        `A FAILED audit-outbox row has not retried for ${ageWords(oldestFailedOverdueAgeMs)} ` +
          '(P2 threshold: 60 minutes).',
      );
    }
    if (
      unmarkedOverdue > 0 &&
      oldestUnmarkedOverdueAgeMs != null &&
      oldestUnmarkedOverdueAgeMs >= AUDIT_UNMARKED_PAGE_MS
    ) {
      reasons.push(
        `A completed receipt has had no audit hand-off for ` +
          `${ageWords(oldestUnmarkedOverdueAgeMs)} (P2 threshold: 60 minutes).`,
      );
    }
    return { severity: 'P2', reasons };
  }

  if (failedOverdue > 0 || failedAtLeast3 > 0 || unmarkedOverdue > 0) {
    if (failedOverdue > 0) {
      reasons.push(
        `${failedOverdue} FAILED audit-outbox row(s) have been in the failure state for at ` +
          'least 15 minutes.',
      );
    }
    if (failedAtLeast3 > 0) {
      reasons.push(
        `${failedAtLeast3} FAILED audit-outbox row(s) have reached ` +
          `${AUDIT_FAILED_ATTENTION_ATTEMPTS} delivery attempts (P3 threshold).`,
      );
    }
    if (unmarkedOverdue > 0) {
      reasons.push(
        `${unmarkedOverdue} completed receipt(s) have had no audit hand-off for at least ` +
          '10 minutes.',
      );
    }
    return { severity: 'P3', reasons };
  }

  return { severity: null, reasons: [] };
}

const SEVERITY_RANK: Record<AuditAlertSeverity, number> = { P1: 1, P2: 2, P3: 3 };

/** Does a severity cross the configured minimum? P1 always does. */
export function severityMeetsMinimum(
  severity: AuditAlertSeverity,
  minimum: AuditAlertSeverity,
): boolean {
  return SEVERITY_RANK[severity] <= SEVERITY_RANK[minimum];
}

function roleLabels(roles: AuditAlertRole[]): string {
  return roles.map((role) => ROLE_LABEL[role]).join(' and ');
}

function buildAlertText({
  severity,
  snapshot,
  evaluation,
  repeatMs,
  now,
}: {
  severity: AuditAlertSeverity;
  snapshot: AuditAlertHealthSnapshot;
  evaluation: AuditAlertEvaluation;
  repeatMs: number;
  now: Date;
}): string {
  const counts = snapshot.outbox?.counts;
  const repeatHours = (repeatMs / 3_600_000).toFixed(1);
  return [
    `Inventory AI audit monitoring detected a ${severity} condition at ${now.toISOString()}.`,
    '',
    'Outbox snapshot:',
    `  pending=${counts?.PENDING ?? 0} sending=${counts?.SENDING ?? 0} ` +
      `delivered=${counts?.DELIVERED ?? 0} failed=${counts?.FAILED ?? 0}`,
    `  oldest FAILED status age: ${ageWords(snapshot.outbox?.oldest?.FAILED?.statusAgeMs ?? null)}`,
    `Dispatch backlog: failedOverdue=${snapshot.failedOverdue?.count ?? 0} ` +
      `unmarkedOverdue=${snapshot.unmarked?.overdue ?? 0}`,
    '',
    'Why this alert:',
    ...evaluation.reasons.map((reason) => `- ${reason}`),
    '',
    'Action: follow docs/AUDIT_OUTBOX_RUNBOOK.md. Keep every FAILED row as evidence; do not ' +
      'delete it, edit it, or mark it DELIVERED by hand.',
    `This alert repeats at most every ${repeatHours} hours while the condition is unchanged, ` +
      'and one recovery message is sent when it clears.',
  ].join('\n');
}

function buildRecoveryText({
  snapshot,
  previousSeverity,
  now,
}: {
  snapshot: AuditAlertHealthSnapshot;
  previousSeverity: AuditAlertSeverity;
  now: Date;
}): string {
  const counts = snapshot.outbox?.counts;
  return [
    `Inventory AI audit monitoring no longer detects an audit-delivery condition at ${now.toISOString()}.`,
    '',
    `Previous severity: ${previousSeverity}.`,
    'Outbox snapshot:',
    `  pending=${counts?.PENDING ?? 0} sending=${counts?.SENDING ?? 0} ` +
      `delivered=${counts?.DELIVERED ?? 0} failed=${counts?.FAILED ?? 0}`,
    `  failedOverdue=${snapshot.failedOverdue?.count ?? 0} ` +
      `unmarkedOverdue=${snapshot.unmarked?.overdue ?? 0}`,
    '',
    'No action is required for this alert. Close the incident record only after the audit ' +
      'hand-off is confirmed by the runbook procedure.',
    'This is the single recovery message for the previous condition; no further recovery ' +
      'messages will be sent until a new condition is detected.',
  ].join('\n');
}

export type AuditAlertSenders = (input: {
  to: string;
  severity: AuditAlertEmailSeverity;
  text: string;
}) => Promise<unknown>;

export type AuditAlertDispatchAction =
  | 'disabled'
  | 'test-process'
  | 'busy'
  | 'none'
  | 'below-minimum'
  | 'suppressed'
  | 'no-recipients'
  | 'sent'
  | 'recovery-sent'
  | 'failed'
  | 'state-error';

export type AuditAlertDispatchResult = {
  action: AuditAlertDispatchAction;
  severity: AuditAlertSeverity | null;
  recipients: number;
  /** Provider accepted the message; this is not proof of inbox delivery. */
  accepted: number;
  /** Confirmed by a later provider event; the send path cannot set this. */
  confirmed: number;
  failed: number;
  /** Present on a failed alert attempt: delay before the next transport retry, or null at the limit. */
  retryInMs?: number | null;
  /** The durable event/ledger key, useful for operator diagnosis without an address. */
  eventKey?: string | null;
};

const DEFAULT_STORE = createMongoAuditAlertStore();

function result({
  action,
  severity,
  recipients = 0,
  accepted = 0,
  confirmed = 0,
  failed = 0,
  retryInMs,
  eventKey = null,
}: {
  action: AuditAlertDispatchAction;
  severity: AuditAlertSeverity | null;
  recipients?: number;
  accepted?: number;
  confirmed?: number;
  failed?: number;
  retryInMs?: number | null;
  eventKey?: string | null;
}): AuditAlertDispatchResult {
  return {
    action,
    severity,
    recipients,
    accepted,
    confirmed,
    failed,
    ...(retryInMs !== undefined ? { retryInMs } : {}),
    eventKey,
  };
}

function safeErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)) return code;
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(name) ? name : 'Error';
}

function providerMetadata(value: unknown): { provider: string | null; providerMessageId: string | null } {
  if (!value || typeof value !== 'object') {
    return { provider: null, providerMessageId: null };
  }
  const record = value as Record<string, unknown>;
  return {
    provider:
      typeof record.provider === 'string' && record.provider.trim()
        ? record.provider.trim().slice(0, 50)
        : null,
    providerMessageId:
      typeof record.id === 'string' && record.id.trim()
        ? record.id.trim().slice(0, 200)
        : null,
  };
}

function newEventKey(prefix: 'alert' | 'recovery', now: Date): string {
  return `${prefix}:${now.toISOString()}:${randomUUID()}`;
}

function nextRetryDelayMs(attemptNumber: number): number | null {
  return attemptNumber <= AUDIT_ALERT_MAX_RETRIES
    ? auditAlertRetryDelayMs(attemptNumber)
    : null;
}

function logRetry(
  logger: { log: (message: string) => void; error: (message: string) => void },
  label: string,
  retryInMs: number | null,
): void {
  logger.error(
    retryInMs !== null
      ? `[audit-alert] ${label} alert will retry in ${Math.round(retryInMs / 60_000)} minute(s).`
      : `[audit-alert] ${label} alert retry limit reached; waiting for the repeat window.`,
  );
}

type DeliverySummary = {
  accepted: number;
  confirmed: number;
  failed: number;
  attempted: number;
};

/**
 * Deliver only the ledger rows that are not already accepted or confirmed. A partial failure
 * therefore retries the failed addresses on the next pass without sending a second copy to the
 * addresses that already accepted. This is the per-recipient half of the retry policy.
 */
async function deliverEvent({
  store,
  owner,
  eventKey,
  severity,
  body,
  config,
  send,
  logger,
  now,
}: {
  store: AuditAlertStore;
  owner: string;
  eventKey: string;
  severity: AuditAlertEmailSeverity;
  body: string;
  config: AuditAlertConfig;
  send: AuditAlertSenders;
  logger: { log: (message: string) => void; error: (message: string) => void };
  now: Date;
}): Promise<DeliverySummary> {
  await Promise.all(
    config.recipients.map((recipient) =>
      store.ensureDelivery({
        eventKey,
        recipientKey: auditAlertRecipientKey(recipient.address),
        roles: recipient.roles,
        severity,
      }),
    ),
  );

  const before = await store.listDeliveries(eventKey);
  const byRecipient = new Map(before.map((row) => [row.recipientKey, row]));
  let attempted = 0;

  await Promise.all(
    config.recipients.map(async (recipient) => {
      const recipientKey = auditAlertRecipientKey(recipient.address);
      const row = byRecipient.get(recipientKey);
      if (!row || row.status === 'ACCEPTED' || row.status === 'CONFIRMED') return;

      const claimed = await store.claimDelivery({ eventKey, recipientKey, owner, now });
      if (!claimed) return;
      attempted += 1;

      try {
        const sent = await send({
          to: recipient.address,
          severity,
          text: `${body}\n\nYou are receiving this as the ${roleLabels(recipient.roles)}.`,
        });
        const metadata = providerMetadata(sent);
        await store.completeDelivery({
          eventKey,
          recipientKey,
          outcome: {
            status: 'ACCEPTED',
            at: now,
            provider: metadata.provider,
            providerMessageId: metadata.providerMessageId,
          },
        });
        recordAuditEmailDeliverySuccess(recipient.roles, now);
      } catch (err) {
        const code = safeErrorCode(err);
        await store.completeDelivery({
          eventKey,
          recipientKey,
          outcome: { status: 'FAILED', at: now, errorCode: code },
        });
        recordAuditEmailDeliveryFailure(recipient.roles, now);
        logger.error(
          `[audit-alert] ${severity} email was not accepted for the ` +
            `${roleLabels(recipient.roles)} recipient (${code}).`,
        );
      }
    }),
  );

  const after = await store.listDeliveries(eventKey);
  const accepted = after.filter(
    (row) => row.status === 'ACCEPTED' || row.status === 'CONFIRMED',
  ).length;
  const confirmed = after.filter((row) => row.status === 'CONFIRMED').length;
  const failed = after.filter((row) => row.status === 'FAILED').length;

  if (accepted > 0) {
    logger.log(
      `[audit-alert] ${severity} email accepted by the provider for ${accepted} of ` +
        `${config.recipients.length} configured recipient(s).`,
    );
  } else if (attempted > 0) {
    logger.error(
      `[audit-alert] ${severity} email was not accepted for any configured recipient.`,
    );
  }

  return { accepted, confirmed, failed, attempted };
}

/**
 * Route one health snapshot to the configured recipients.
 *
 * This is safe to call on every scheduled pass: it returns `suppressed` unless the severity
 * changed, a retry is due, or the repeat window elapsed. The singleton Mongo lease makes that
 * decision across instances; the ledger makes a partial send resumable. It never throws for a
 * missing/invalid configuration, and mail transport failures are caught per recipient.
 */
export async function dispatchAuditAlert(
  snapshot: AuditAlertHealthSnapshot,
  {
    now = new Date(),
    values = process.env,
    logger = console,
    send = sendAuditAlertEmail,
    testProcess = isTestProcess(),
    config = auditAlertConfig(values),
    store = DEFAULT_STORE,
    owner = INSTANCE_ID,
  }: {
    now?: Date;
    values?: Record<string, string | undefined>;
    logger?: { log: (message: string) => void; error: (message: string) => void };
    send?: AuditAlertSenders;
    testProcess?: boolean;
    config?: AuditAlertConfig;
    store?: AuditAlertStore;
    owner?: string;
  } = {},
): Promise<AuditAlertDispatchResult> {
  if (!config.enabled) return result({ action: 'disabled', severity: null });
  if (testProcess) return result({ action: 'test-process', severity: null });

  const evaluation = evaluateAuditAlert(snapshot);
  const severity = evaluation.severity;
  if (severity !== null && !severityMeetsMinimum(severity, config.minSeverity)) {
    return result({
      action: 'below-minimum',
      severity,
      recipients: config.recipients.length,
    });
  }

  let acquired: boolean;
  try {
    acquired = await store.acquireLease(owner, now, AUDIT_ALERT_LEASE_MS);
  } catch (err) {
    logger.error(
      `[audit-alert] durable notification state could not be leased (${safeErrorCode(err)}); ` +
        'no email was sent this pass.',
    );
    return result({ action: 'state-error', severity, recipients: config.recipients.length });
  }
  if (!acquired) {
    return result({
      action: 'busy',
      severity,
      recipients: config.recipients.length,
    });
  }

  try {
    let state = await store.readState();

    if (severity === null) {
      const nowMs = now.getTime();
      if (!state.severity && !state.eventKey) {
        return result({ action: 'none', severity: null });
      }

      const previousSeverity = state.severity;
      if (!previousSeverity) {
        await store.writeState(emptyAuditAlertState());
        return result({ action: 'none', severity: null });
      }
      if (config.recipients.length === 0) {
        await store.writeState(emptyAuditAlertState());
        return result({ action: 'no-recipients', severity: null });
      }

      let eventKey: string;
      if (state.eventType === 'RECOVERY' && state.eventKey) {
        eventKey = state.eventKey;
      } else {
        eventKey = newEventKey('recovery', now);
        state = {
          ...emptyAuditAlertState(),
          severity: previousSeverity,
          eventKey,
          eventType: 'RECOVERY',
          lastNotifiedAt: now,
          nextAttemptAt: now,
        };
        await store.writeState(state);
      }

      // Recovery uses the same bounded retry sequence as an alert. Without this gate the
      // five-minute scheduler would retry every pass and ignore the backoff entirely.
      const recoveryRetryDue =
        state.nextAttemptAt != null && nowMs >= state.nextAttemptAt.getTime();
      if (!recoveryRetryDue) {
        return result({
          action: 'suppressed',
          severity: null,
          recipients: config.recipients.length,
          eventKey,
        });
      }

      const outcome = await deliverEvent({
        store,
        owner,
        eventKey,
        severity: 'RECOVERED',
        body: buildRecoveryText({ snapshot, previousSeverity, now }),
        config,
        send,
        logger,
        now,
      });

      if (outcome.accepted > 0 && outcome.failed === 0) {
        await store.writeState(emptyAuditAlertState());
        return result({
          action: 'recovery-sent',
          severity: null,
          recipients: config.recipients.length,
          accepted: outcome.accepted,
          confirmed: outcome.confirmed,
          eventKey,
        });
      }

      const attemptNumber = state.retryAttempts + 1;
      const retryInMs = nextRetryDelayMs(attemptNumber);
      state = {
        ...state,
        retryAttempts: attemptNumber,
        nextAttemptAt: retryInMs === null ? null : new Date(now.getTime() + retryInMs),
        lastNotifiedAt: now,
        lastAttemptAt: now,
        lastErrorCode: outcome.failed > 0 ? 'DELIVERY_FAILED' : null,
      };
      await store.writeState(state);
      logRetry(logger, 'RECOVERED', retryInMs);
      return result({
        action: outcome.accepted > 0 ? 'recovery-sent' : 'failed',
        severity: null,
        recipients: config.recipients.length,
        accepted: outcome.accepted,
        confirmed: outcome.confirmed,
        failed: outcome.failed,
        retryInMs,
        eventKey,
      });
    }

    const sameAlert =
      state.eventType === 'ALERT' && state.severity === severity && state.eventKey != null;
    const nowMs = now.getTime();
    const retryDue =
      sameAlert &&
      state.nextAttemptAt != null &&
      nowMs >= state.nextAttemptAt.getTime();
    const repeatDue =
      sameAlert &&
      state.nextAttemptAt == null &&
      state.lastNotifiedAt != null &&
      nowMs - state.lastNotifiedAt.getTime() >= config.repeatMs;

    if (sameAlert && !retryDue && !repeatDue) {
      return result({
        action: 'suppressed',
        severity,
        recipients: config.recipients.length,
        eventKey: state.eventKey,
      });
    }

    if (config.recipients.length === 0) {
      return result({ action: 'no-recipients', severity, recipients: 0 });
    }

    let eventKey: string;
    if (!sameAlert || repeatDue) {
      eventKey = newEventKey('alert', now);
      state = {
        ...emptyAuditAlertState(),
        severity,
        conditionSince: now,
        eventKey,
        eventType: 'ALERT',
        lastNotifiedAt: now,
        nextAttemptAt: now,
      };
      await store.writeState(state);
    } else {
      eventKey = state.eventKey as string;
    }

    const outcome = await deliverEvent({
      store,
      owner,
      eventKey,
      severity,
      body: buildAlertText({
        severity,
        snapshot,
        evaluation,
        repeatMs: config.repeatMs,
        now,
      }),
      config,
      send,
      logger,
      now,
    });

    if (outcome.failed > 0) {
      const attemptNumber = (retryDue ? state.retryAttempts : 0) + 1;
      const retryInMs = nextRetryDelayMs(attemptNumber);
      state = {
        ...state,
        retryAttempts: attemptNumber,
        nextAttemptAt: retryInMs === null ? null : new Date(nowMs + retryInMs),
        lastNotifiedAt: now,
        lastAttemptAt: now,
        lastErrorCode: 'DELIVERY_FAILED',
      };
      await store.writeState(state);
      logRetry(logger, severity, retryInMs);
      return result({
        action: outcome.accepted > 0 ? 'sent' : 'failed',
        severity,
        recipients: config.recipients.length,
        accepted: outcome.accepted,
        confirmed: outcome.confirmed,
        failed: outcome.failed,
        retryInMs,
        eventKey,
      });
    }

    if (outcome.accepted === 0) {
      return result({
        action: 'suppressed',
        severity,
        recipients: config.recipients.length,
        eventKey,
      });
    }

    state = {
      ...state,
      lastNotifiedAt: now,
      lastAttemptAt: now,
      retryAttempts: 0,
      nextAttemptAt: null,
      lastErrorCode: null,
    };
    await store.writeState(state);
    return result({
      action: 'sent',
      severity,
      recipients: config.recipients.length,
      accepted: outcome.accepted,
      confirmed: outcome.confirmed,
      failed: 0,
      eventKey,
    });
  } catch (err) {
    logger.error(
      `[audit-alert] durable notification state failed (${safeErrorCode(err)}); ` +
        'the log alert remains and a later pass may retry.',
    );
    return result({ action: 'state-error', severity, recipients: config.recipients.length });
  } finally {
    try {
      await store.releaseLease(owner);
    } catch (err) {
      logger.error(
        `[audit-alert] could not release the durable notification lease (${safeErrorCode(err)}).`,
      );
    }
  }
}

export default {
  AUDIT_ALERT_OWNER_ENV,
  AUDIT_ALERT_BACKUP_1_ENV,
  AUDIT_ALERT_BACKUP_2_ENV,
  AUDIT_ALERT_LEASE_MS,
  auditAlertConfig,
  auditAlertConfigurationLine,
  evaluateAuditAlert,
  severityMeetsMinimum,
  dispatchAuditAlert,
};

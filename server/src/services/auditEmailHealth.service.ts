/**
 * Process-local delivery health for audit-alert email.
 *
 * The audit health log already says whether the outbox has stuck rows; this module answers the
 * separate question of whether the alert channel itself is working. It records one provider
 * ACCEPTANCE or failure per configured recipient and the time of the last accepted send. A
 * provider 2xx is not proof of inbox delivery, so the snapshot names acceptance separately and
 * keeps `confirmed` at zero until a later provider event is recorded. Every value is keyed by
 * ROLE (`owner`, `backup1`, `backup2`), never by address, so the snapshot is safe to publish on
 * `/api/health`.
 *
 * The totals are process-local by design, like the audit repair totals: they describe what this
 * serving process has attempted since boot. The durable ledger in `audit_alert_deliveries` is the
 * restart-safe record; this view is observation only.
 */

import type { AuditAlertRole } from './auditAlert.service.ts';

export const AUDIT_EMAIL_ROLES: readonly AuditAlertRole[] = [
  'owner',
  'backup1',
  'backup2',
];

export type AuditEmailRoleHealth = {
  /** Legacy name; this is provider acceptance, not confirmed delivery. */
  successes: number;
  accepted: number;
  confirmed: number;
  failures: number;
  /** Legacy name; this is the last provider acceptance. */
  lastSuccessAt: string | null;
  lastAcceptedAt: string | null;
  lastConfirmedAt: string | null;
  lastFailureAt: string | null;
};

export type AuditEmailHealthSnapshot = {
  /** Legacy name; last provider acceptance. See `lastAcceptedAt`. */
  lastSuccessfulDeliveryAt: string | null;
  lastAcceptedAt: string | null;
  lastConfirmedAt: string | null;
  lastAttemptAt: string | null;
  deliveries: {
    attempted: number;
    /** Legacy name for `accepted`. */
    succeeded: number;
    accepted: number;
    confirmed: number;
    failed: number;
  };
  recipients: Record<AuditAlertRole, AuditEmailRoleHealth>;
};

type AuditEmailHealthState = AuditEmailHealthSnapshot;

function emptyRoleHealth(): AuditEmailRoleHealth {
  return {
    successes: 0,
    accepted: 0,
    confirmed: 0,
    failures: 0,
    lastSuccessAt: null,
    lastAcceptedAt: null,
    lastConfirmedAt: null,
    lastFailureAt: null,
  };
}

function emptyState(): AuditEmailHealthState {
  return {
    lastSuccessfulDeliveryAt: null,
    lastAcceptedAt: null,
    lastConfirmedAt: null,
    lastAttemptAt: null,
    deliveries: { attempted: 0, succeeded: 0, accepted: 0, confirmed: 0, failed: 0 },
    recipients: {
      owner: emptyRoleHealth(),
      backup1: emptyRoleHealth(),
      backup2: emptyRoleHealth(),
    },
  };
}

let state = emptyState();

function timestamp(at: Date): string {
  return (at instanceof Date && !Number.isNaN(at.getTime()) ? at : new Date()).toISOString();
}

function knownRoles(roles: readonly AuditAlertRole[]): AuditAlertRole[] {
  const selected = new Set(roles);
  return AUDIT_EMAIL_ROLES.filter((role) => selected.has(role));
}

/** Record one recipient accepting an audit alert. Unknown or empty role lists are ignored. */
export function recordAuditEmailDeliverySuccess(
  roles: readonly AuditAlertRole[],
  at: Date = new Date()
): AuditEmailHealthSnapshot {
  const selected = knownRoles(roles);
  if (selected.length === 0) return auditEmailHealth();

  const when = timestamp(at);
  state.lastAttemptAt = when;
  state.deliveries.attempted += 1;
  state.deliveries.succeeded += 1;
  state.deliveries.accepted += 1;
  state.lastSuccessfulDeliveryAt = when;
  state.lastAcceptedAt = when;
  for (const role of selected) {
    state.recipients[role].successes += 1;
    state.recipients[role].accepted += 1;
    state.recipients[role].lastSuccessAt = when;
    state.recipients[role].lastAcceptedAt = when;
  }
  return auditEmailHealth();
}

/**
 * Record a provider confirmation for a previously accepted send. No webhook calls this yet; it is
 * the seam a future transactional-event handler uses so `confirmed` never means "accepted".
 */
export function recordAuditEmailDeliveryConfirmation(
  roles: readonly AuditAlertRole[],
  at: Date = new Date()
): AuditEmailHealthSnapshot {
  const selected = knownRoles(roles);
  if (selected.length === 0) return auditEmailHealth();

  const when = timestamp(at);
  state.lastConfirmedAt = when;
  state.deliveries.confirmed += 1;
  for (const role of selected) {
    state.recipients[role].confirmed += 1;
    state.recipients[role].lastConfirmedAt = when;
  }
  return auditEmailHealth();
}

/** Record one recipient failing to accept an audit alert. Never records an address or error. */
export function recordAuditEmailDeliveryFailure(
  roles: readonly AuditAlertRole[],
  at: Date = new Date()
): AuditEmailHealthSnapshot {
  const selected = knownRoles(roles);
  if (selected.length === 0) return auditEmailHealth();

  const when = timestamp(at);
  state.lastAttemptAt = when;
  state.deliveries.attempted += 1;
  state.deliveries.failed += 1;
  for (const role of selected) {
    state.recipients[role].failures += 1;
    state.recipients[role].lastFailureAt = when;
  }
  return auditEmailHealth();
}

/** Return a copy so a caller cannot mutate the live counters. */
export function auditEmailHealth(): AuditEmailHealthSnapshot {
  return {
    lastSuccessfulDeliveryAt: state.lastSuccessfulDeliveryAt,
    lastAcceptedAt: state.lastAcceptedAt,
    lastConfirmedAt: state.lastConfirmedAt,
    lastAttemptAt: state.lastAttemptAt,
    deliveries: { ...state.deliveries },
    recipients: {
      owner: { ...state.recipients.owner },
      backup1: { ...state.recipients.backup1 },
      backup2: { ...state.recipients.backup2 },
    },
  };
}

/** Test seam: start from an empty process history. */
export function resetAuditEmailHealth(): void {
  state = emptyState();
}

export default {
  AUDIT_EMAIL_ROLES,
  auditEmailHealth,
  recordAuditEmailDeliverySuccess,
  recordAuditEmailDeliveryConfirmation,
  recordAuditEmailDeliveryFailure,
  resetAuditEmailHealth,
};

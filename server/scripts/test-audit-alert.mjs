#!/usr/bin/env node

/**
 * Controlled audit-alert email test. DRAFT — do not run it as part of normal checks.
 *
 * DEFAULTS TO NO SEND. With no flags it reads the same audit-alert configuration the server
 * uses, verifies that all three roles and three distinct recipients are configured, verifies
 * that mail is configured, and prints counts only.
 *
 * To send one synthetic P2 alert to those three recipients:
 *
 *   node scripts/test-audit-alert.mjs \
 *     --send --confirm=send-audit-alert-test
 *
 * The confirmation phrase is exact and required. The script refuses a test process, refuses a
 * partial role set, sends no recovery message, and writes nothing to MongoDB. It never prints,
 * formats or returns an address: output is limited to configured role names and delivery counts.
 */

import 'dotenv/config';

import {
  AUDIT_ALERT_ROLES,
  auditAlertConfig,
  dispatchAuditAlert,
} from '../src/services/auditAlert.service.ts';
import { createMemoryAuditAlertStore } from '../src/services/auditAlertState.service.ts';
import { isMailConfigured } from '../src/services/mail/index.ts';
import { isTestProcess } from '../src/config/env.ts';

const CONFIRMATION = 'send-audit-alert-test';

const USAGE = `Controlled audit-alert email test — DRY RUN by default.

Usage:
  node scripts/test-audit-alert.mjs
  node scripts/test-audit-alert.mjs --send --confirm=${CONFIRMATION}

No email is sent without both --send and the exact confirmation phrase.
No address is printed in either mode.
`;

function fail(message) {
  console.error(`[test-audit-alert] ${message}`);
  process.exitCode = 2;
}

/** A P2 snapshot, assembled here so this script never reads Mongo or waits for a real incident. */
function syntheticP2Snapshot(at) {
  const emptyOldest = { at: null, ageMs: null, statusSince: null, statusAgeMs: null };
  return {
    now: at.toISOString(),
    outbox: {
      counts: { PENDING: 0, SENDING: 0, DELIVERED: 0, FAILED: 3 },
      oldest: {
        PENDING: { ...emptyOldest },
        SENDING: { ...emptyOldest },
        DELIVERED: { ...emptyOldest },
        FAILED: { ...emptyOldest },
      },
    },
    failedOverdue: { count: 0, thresholdMs: 15 * 60_000, oldestAt: null, oldestAgeMs: null },
    unmarked: {
      total: 0,
      overdue: 0,
      thresholdMs: 10 * 60_000,
      oldestAt: null,
      oldestAgeMs: null,
      overdueOldestAt: null,
      overdueOldestAgeMs: null,
      byProducer: { productImports: 0, movements: 0, poReceipts: 0 },
      overdueByProducer: { productImports: 0, movements: 0, poReceipts: 0 },
    },
    repair: {
      passes: 0,
      lastPassAt: null,
      movement: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      po: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      imports: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
      outbox: { scanned: 0, groups: 0, enqueued: 0, delivered: 0, failed: 0, skipped: 0 },
    },
    alerts: [],
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return 0;
  }

  const send = args.includes('--send');
  const confirm = args.find((arg) => arg.startsWith('--confirm='))?.slice('--confirm='.length);
  const unknown = args.filter(
    (arg) => arg !== '--send' && arg !== '--help' && arg !== '-h' && !arg.startsWith('--confirm='),
  );
  if (unknown.length > 0) {
    fail(`unknown argument(s): ${unknown.join(' ')}`);
    return 2;
  }
  if (!send && confirm) {
    fail('--confirm is only meaningful with --send; nothing was sent');
    return 2;
  }

  const config = auditAlertConfig();
  const configuredRoles = AUDIT_ALERT_ROLES.filter((role) =>
    config.recipients.some((recipient) => recipient.roles.includes(role)),
  );
  const distinctRecipients = config.recipients.length;
  const rolesComplete = configuredRoles.length === AUDIT_ALERT_ROLES.length;
  const recipientsComplete = distinctRecipients === AUDIT_ALERT_ROLES.length;

  console.log('[test-audit-alert] configuration');
  console.log(`enabled=${config.enabled} recipients=${distinctRecipients} roles=${configuredRoles.join('+') || 'none'}`);
  console.log(`mailConfigured=${isMailConfigured()} problems=${config.problems.length}`);
  if (config.problems.length > 0) {
    console.log(`problemVariables=${config.problems.map((problem) => problem.variable).join(',')}`);
  }

  if (!config.enabled) {
    fail('audit alerts are disabled');
    return 2;
  }
  if (!rolesComplete || !recipientsComplete) {
    fail(
      `exactly three distinct recipients and all three roles are required ` +
        `(recipients=${distinctRecipients}, roles=${configuredRoles.length})`,
    );
    return 2;
  }
  if (!isMailConfigured()) {
    fail('mail is not configured');
    return 2;
  }
  if (isTestProcess() || process.env.NODE_ENV === 'test') {
    fail('refusing to send from a test process');
    return 2;
  }

  if (!send) {
    console.log('[test-audit-alert] DRY RUN — no email sent');
    console.log('rerun with --send --confirm=send-audit-alert-test to deliver one P2 message');
    return 0;
  }
  if (confirm !== CONFIRMATION) {
    fail(`--send requires --confirm=${CONFIRMATION}; no email sent`);
    return 2;
  }

  const result = await dispatchAuditAlert(syntheticP2Snapshot(new Date()), {
    testProcess: false,
    // A controlled send is a one-shot test, so it deliberately uses the memory store and writes
    // no notification state to MongoDB. The production scheduler uses the durable Mongo store.
    store: createMemoryAuditAlertStore(),
    // The dispatcher's log lines are suppressed so this command prints only counts.
    logger: { log() {}, error() {} },
  });

  console.log(
    `[test-audit-alert] result action=${result.action} ` +
      `recipients=${result.recipients} accepted=${result.accepted} ` +
      `confirmed=${result.confirmed} failed=${result.failed}`,
  );
  return result.accepted === result.recipients ? 0 : 1;
}

main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch(() => {
    // Never print provider text: it can contain a recipient or a transport detail.
    fail('delivery test failed; no address or provider detail is printed');
  });

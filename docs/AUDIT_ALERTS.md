# Audit alert email

**Status:** alert slice with automatic evaluation, 2026-11-24. Covers the dispatcher, its durable
state and delivery ledger, the audit-health reader, the five-minute scheduler pass and the
operator-facing checks.

**Branch scope:** this branch carries the dispatcher, stores, audit-health reader, scheduler pass,
tests and Brevo preflight. A dedicated five-minute timer in server boot calls
`runAuditAlertPass()` independently of integrity recovery; a slow recovery pass therefore cannot
delay a notification. The pass reads a bounded snapshot and hands it to the dispatcher; the
dispatcher's own singleton lease decides which serving instance sends. A test process never emails,
and a disconnected database returns `not-connected` before any read, so a boot without MongoDB
never evaluates or delivers an alert.

## Routing

A health snapshot with a P1, P2 or P3 condition is sent to every valid configured recipient. The
three variables are the complete list:

| Variable | Purpose |
| --- | --- |
| `AUDIT_ALERT_OWNER_EMAIL` | Accountable owner / CEO. Strongly recommended. |
| `AUDIT_ALERT_BACKUP_1_EMAIL` | Primary redundant contact. |
| `AUDIT_ALERT_BACKUP_2_EMAIL` | Secondary redundant contact. |

`AUDIT_ALERT_ENABLED` defaults to `true`; `false` keeps alerts log-only.
`AUDIT_ALERT_MIN_SEVERITY` defaults to `P3`. `AUDIT_ALERT_REPEAT_MS` defaults to six hours.

One message is sent per unique address, so two roles sharing an inbox receive one message. A blank
address is not a recipient. A malformed address is skipped and named by variable, never by value.
With no valid recipient, the dispatcher remains log-only. No address is hardcoded. Delivery needs
`MAIL_PROVIDER=brevo`, `MAIL_FROM` and `BREVO_API_KEY`; see
[`BREVO_MAIL_OPERATIONS.md`](BREVO_MAIL_OPERATIONS.md).

Audit alerts are operator messages: they carry aggregate counts and ages, never tenant data, a reset
link or a verification code.

## Durable state

`audit_alert_state` is one system-wide document. It holds:

- the current severity and the event key;
- when the condition started and when it was last attempted;
- the retry attempt count and next retry time;
- a short dispatch lease.

Two serving instances may both run the five-minute scheduler. The lease lets only one of them
deliver an event; the other returns `busy`. If the holder dies, the two-minute lease expires and the
next pass resumes the same event. A restart reads the same document, so it does not forget that an
alert was already sent.

`audit_alert_deliveries` is one row per event and unique recipient. The unique key is the event key
plus a SHA-256 digest of the normalized address; the address itself is never stored. The row records
attempts, provider acceptance, provider message id, failure code and timestamps.

The provider has no idempotency key. A crash between a Brevo `2xx` and the ledger write can therefore
produce one duplicate on the retry. Every other retry path is deduplicated by the event key and the
accepted row. That is an at-least-once boundary, stated rather than hidden.

## Transitions and retries

- First occurrence of a severity sends once.
- A severity change starts a new event and sends immediately, even while a retry is pending.
- An unchanged condition repeats at most once per `AUDIT_ALERT_REPEAT_MS`.
- A failed recipient is retried after **5, 10, 20, 40, 60 and 60 minutes** (six retries, exponential
  backoff capped at one hour). Accepted recipients are skipped, so a partial failure retries only
  the addresses that did not accept the message.
- After the sixth retry fails, the dispatcher waits for the normal repeat window instead of trying
  on every five-minute scheduler pass.
- A successful retry resets the retry sequence.
- Clearing the condition sends one recovery message and then clears the state. A failed recovery
  message uses the same bounded ladder; after the sixth retry it stays quiet until a later alert
  event starts a new recovery attempt, rather than retrying every five minutes forever.

Retry state is separate from the six-hour repeat window. A retry does not wait six hours, and a
repeat does not reset a pending retry.

## Acceptance versus confirmation

A Brevo `2xx` with a `messageId` means **the provider accepted the message**. It does not prove
inbox delivery, bounce handling or a read. The dispatcher records that as `ACCEPTED` and sets
`acceptedAt`; `confirmedAt` remains null. `CONFIRMED` is reserved for a later transactional-provider
event and is never set by the send path. `/api/health` labels the process-local counters
`accepted` and `confirmed` separately; the durable ledger is the restart-safe record.

## Detection and operator surface

- `[audit-health] ALERT:` log lines remain the durable fallback and are emitted whether or not mail
  is configured.
- `GET /api/health` publishes process-local `auditEmail` counters by role: attempted, accepted,
  confirmed and failed, with timestamps. It never contains an address.
- `npm run triage:audit-outbox -- --with-production` is the read-only FAILED-row view. It exits `0`
  when no row crosses the age/attempt threshold, `1` when one does, and `2` when the check could not
  run.

## Controlled test

`server/scripts/test-audit-alert.mjs` is a dry run by default. It sends nothing unless both `--send`
and `--confirm=send-audit-alert-test` are supplied, and it refuses unless all three roles and three
distinct recipients are configured. It uses an in-memory store, so the controlled send does not
write alert state to MongoDB. It prints only role/count information. Do not run it without owner
approval.

## Verification

The focused unit suite is `server/test/AUDIT-ALERTS.test.mjs`; the scheduled pass suite is
`server/test/AUDIT-ALERT-SCHEDULER.test.mjs`; the durable state/ledger suite is
`server/test/AUDIT-ALERT-STATE.test.mjs`. The health snapshot and first-failure/attempt thresholds
are covered by `server/test/AUDIT-HEALTH.test.mjs`.

```bash
cd server
TEST_MODE=unit node --test test/AUDIT-ALERTS.test.mjs test/AUDIT-ALERT-SCHEDULER.test.mjs
TEST_MODE=db node --test test/AUDIT-ALERT-STATE.test.mjs test/AUDIT-HEALTH.test.mjs
```

## Limits

- No hosted pager and no acknowledgement tracking; every valid recipient receives every severity.
- No Brevo delivery webhook, so `confirmedAt` stays null in normal operation.
- No automatic low-credit alert; run `npm run check:brevo` deliberately.
- The dispatch lease is time-based. A pass that loses its lease during a very slow send can overlap
  the next owner; the recipient ledger still prevents a second send for a row already marked
  accepted, but the provider-acceptance crash window remains.

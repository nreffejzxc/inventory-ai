# Audit outbox FAILED-row runbook

**Status:** operating policy, 2026-11-23. Applies to every `FAILED` row in `audit_outboxes` and to a completed receipt whose audit hand-off never happened.

## 0. Deploy the indexes first

The outbox's exactly-once boundary is a **readiness dependency**, not an application convenience. `GET /api/health/ready` fails closed (`503`) when it is missing or has the wrong shape, so a new server deployed before its index will never take traffic:

- `audit_outbox` — `businessId_1_dedupeKey_1` on `(businessId, dedupeKey)`, unique. Without it a concurrent enqueue writes two durable rows and the same audit can be delivered twice.

Run the read-only preflight first and require `ready=yes`:

```bash
# Read-only. Exit 0 only when all nine required indexes are ready.
npm run migrate:required-indexes -- --with-production

# Apply only after reviewing the report; a unique target with duplicate
# keys is refused before anything is created.
REQUIRED_INDEXES_CONFIRM=ENSURE-REQUIRED-INDEXES \
  npm run migrate:required-indexes -- --with-production --apply

# Re-run the read-only form and require: ready=yes changed=0 attention=0
npm run migrate:required-indexes -- --with-production
```

Deploy the server only after that second read proves every target `READY`. An index build on a large collection can outlive the deploy; the readiness gate is what prevents traffic from reaching a process whose dedupe guard is still building. The command never drops an index or deletes a document; duplicate keys are a human data decision.

## 1. Ownership

| Role | Owner | Responsibility |
| --- | --- | --- |
| **Accountable owner** | Project owner `nreffejzxc` (repository and Render owner) | Approves any audit-impact decision, owns the incident, decides when a permanently failing event needs a code change or a reviewed migration. |
| **First responder / on-call** | The project owner until a second maintainer is explicitly named | Runs triage, checks dependencies, triggers recovery and records the outcome. |
| **Backup** | Configured through `AUDIT_ALERT_BACKUP_1_EMAIL` and `AUDIT_ALERT_BACKUP_2_EMAIL`; their addresses live in Render, not in this repository. | Receives every alert as a redundant contact. Acknowledgement is best-effort outside business hours; there is no separate on-call rota. |

A `FAILED` row is **evidence**, not garbage. It is never deleted, marked `DELIVERED`, or edited by hand. The row is retained so the missing audit remains visible and recoverable.

## 2. Thresholds and escalation

The scheduled health snapshot warns when the **first failure** is at least **15 minutes old OR the row has reached 3 attempts**. The age is read from `failedAt`, which is set on the first failure and preserved across retries; it is not `updatedAt`, which every retry advances. Triage uses the same age-or-attempts union. The table below turns those signals into a response.

| Severity | Trigger (any one) | Response | Escalate to |
| --- | --- | --- | --- |
| **P3 — review** | 1–2 `FAILED` rows whose first failure is 15 minutes old or that reach 3 attempts; no successful delivery after a retry pass. | Triage within **1 business day**. Fix the dependency and let the flusher retry. | First responder. |
| **P2 — page** | The same row is `FAILED` at **60 minutes** or **6 attempts**; or 3 or more `FAILED` rows; or a repeated repair pass makes no progress. | Acknowledge within **1 hour**, start the recovery steps, post the triage evidence. | Accountable owner. |
| **P1 — incident** | A row is `FAILED` for **24 hours**; 25 or more `FAILED` rows; or an audit is missing for a stock, receipt or purchase-order financial action without a known benign cause. | Start immediately. Preserve evidence, declare an incident to the owner, and do not close it until the audit is delivered or the owner records a reviewed resolution. | Accountable owner and repository admin. |
| **Unmarked receipt** | A completed import/movement/PO receipt has no audit hand-off after **10 minutes**. | Treat as P3 at 10 minutes and P2 at 60 minutes. | First responder → owner. |
| **Ledger audit backlog** | A marked ledger row has no confirmed direct audit after **15 minutes**. | Treat as P3; inspect the aggregate `ledgerRepair.pending/overdue/oldest` fields, run the normal integrity recovery, and verify the audit row exists for the ledger entity. Do not insert an audit by hand. | First responder. |

The email fan-out is uniform: every valid configured recipient receives P1, P2, P3 and the recovery message. The **Escalate to** column describes the human acknowledgement order, not the mailing list. Email cannot observe acknowledgement, so a backup address is a redundant recipient rather than a system-triggered escalation.

The health log emits `[audit-health]` with a plain warning at 15 minutes and an `ESCALATE:` line at 60 minutes. When mail is configured, the same snapshot is also emailed to the configured recipients; the log remains the durable record and the fallback when mail cannot be delivered. There is still no hosted pager, so the named owner remains responsible for acknowledging the alert. This limitation is recorded in [`MONITORING.md`](MONITORING.md).

### Alert recipients

Audit alerting reads exactly three optional recipient variables. **No address is hardcoded in the source.** P1, P2, P3 and the one recovery message all go to every valid address, one message per address; two roles that share an inbox produce one message.

| Variable | Purpose | Required? |
| --- | --- | --- |
| `AUDIT_ALERT_OWNER_EMAIL` | Accountable owner / CEO; owns the incident and the decision to change code or migrate data. | Strongly recommended. Without it, alerts reach only the backups and the boot log says so. |
| `AUDIT_ALERT_BACKUP_1_EMAIL` | Primary backup; receives every alert as a redundant contact. | Optional. |
| `AUDIT_ALERT_BACKUP_2_EMAIL` | Secondary backup; receives every alert as a redundant contact. | Optional. |
| `AUDIT_ALERT_ENABLED` | `true` (default) sends; `false` leaves alerts log-only. | Optional. |
| `AUDIT_ALERT_MIN_SEVERITY` | `P1`, `P2` or `P3` (default); the lowest severity that is emailed. | Optional. |
| `AUDIT_ALERT_REPEAT_MS` | Repeat an unchanged condition at most this often; default `21600000` (6 hours). | Optional. |

A blank address is simply not a recipient. A malformed one is skipped and reported by **variable name** in the boot log — the value itself is never printed — and the other recipients still receive the alert. With no valid recipient, the alert stays in the `[audit-health]` log. The alert sends on first occurrence, on a severity change, at most once per repeat window while unchanged, and once when the condition clears. A failed mail transport is retried after 5, 10, 20, 40, 60 and 60 minutes; after those six retries it returns to the normal repeat window, so a broken provider does not turn every five-minute scheduler tick into an attempt or a message. A partial failure retries only the recipient rows that did not accept; the durable ledger holds one row per event and unique recipient.

The mail provider must also be configured: `MAIL_PROVIDER=brevo`, `MAIL_FROM` (a sender Brevo has verified) and `BREVO_API_KEY`. These are operator messages: they carry aggregate outbox counts and ages, never a tenant id, row payload, reset link or verification code.

#### Changing a recipient on Render

1. Open the Render dashboard → **ai-inventory** → **Environment**.
2. Edit `AUDIT_ALERT_OWNER_EMAIL`, `AUDIT_ALERT_BACKUP_1_EMAIL` or `AUDIT_ALERT_BACKUP_2_EMAIL`. Never commit the address to this repository.
3. Save the change and let Render deploy or restart the service. A running process reads environment variables at startup, so a save that does not restart it changes nothing yet.
4. In the boot log, confirm the line `[config] audit alerts on recipients=owner+backup1+backup2 minSeverity=…`. It names roles, never addresses. `recipients=none` means the monitor is log-only; `[config] warning: AUDIT_ALERT_…` names a value that was rejected.

For local development, set the same variable names in `server/.env` and restart `npm run dev`. `server/.env.example` documents the names with blank values.

#### Temporary test window

For the current audit-alert test window, all three recipient variables are populated with temporary test mailboxes supplied by the owner. The addresses are stored only in the target environment (Render for production, `server/.env` for local development). They are deliberately not recorded in this repository, logs, screenshots, examples or reports.

The audit-alert module must be present in the deployed commit before this test can run; changing the recipient variables alone does not activate it. The test window is complete only after all of the following:

1. All three variable names are present and valid in the target environment.
2. The deployed process logs `[config] audit alerts on recipients=owner+backup1+backup2 minSeverity=…`, naming roles only.
3. One owner-approved controlled alert reaches all three temporary mailboxes, with one message per address.
4. The recovery/clear message is observed, or the absence of a duplicate is explained by the unchanged-condition repeat window.

Do not send a test alert until the owner approves it. Replace the temporary addresses with the final owner and backup addresses in the environment after verification; never commit either set. The variable names and purposes above do not change.

Notification state and the delivery ledger are durable in MongoDB. A restart reads the same event key and accepted rows, and a short lease prevents two serving instances from sending the same event together. A provider `2xx` is recorded as **accepted**, not confirmed delivery; `confirmedAt` stays null until a later provider event exists. The one remaining duplicate window is a crash between provider acceptance and the ledger write, because Brevo has no idempotency key. The `[audit-health]` log line remains the source of truth. See [`AUDIT_ALERTS.md`](AUDIT_ALERTS.md).

## 3. Detection

- Scheduled integrity pass: every five minutes (while a serving process is up). It runs the mutation-intent replay, the outbox flusher and `monitorAuditHealth`; alert lines are `[audit-health]`.
- The same snapshot reports `ledgerRepair.pending`, `ledgerRepair.overdue`, `ledgerRepair.oldestAgeMs` and the pass's scanned/repaired/confirmed/failed totals. A 15-minute overdue backlog is one aggregate alert; it never contains a ledger id, tenant id or audit payload.
- Manual read-only view:

  ```bash
  cd server
  npm run triage:audit-outbox -- --with-production --format=json
  ```

  Exit `0` means no threshold-crossing row; `1` means at least one row needs attention; `2` means **NOT CHECKED** (arguments, connection, test database or read failure). The report deliberately omits metadata, user ids and business ids.
- The FAILED row's `lastError` is an error class, not an upstream message. Do not ask the triage command to print metadata; it will not.
- The health snapshot reads `failedAt`, not `updatedAt`, and reports attempt counts separately. A row that fails every five minutes is still P3 at 3 attempts and P2 at 6.

## 4. Recovery procedure

1. **Acknowledge and timestamp.** Record the alert time, database, row count, action and `attempts`. Do not delete, retry by hand, or edit `status`.
2. **Capture the bounded view.** Run the triage command with `--format=json` and preserve the output in the incident record. It contains only event identity, attempts, age and error class.
3. **Classify the failure.**
   - **MongoDB/network/timeout:** check `/api/health` and the database provider. If the dependency is healthy, wait for the next five-minute pass; the row is retried with backoff.
   - **Producer/payload/code error:** identify the producer from `action`/`entityType`. Fix the cause in code or data first. Replaying the same broken payload is not recovery.
   - **Duplicate-key/ambiguous audit:** do not assume the audit is missing. Check `audit_logs` by the event's action/entity; the unique audit key may already hold the event. Preserve the FAILED row and investigate.
4. **Run the normal recovery, not a manual mutation.**

   ```bash
   cd server
   npm run ops:integrity -- --command=recover:integrity --with-production
   ```

   This runs the integrity-recovery lease, replays durable mutation intents, flushes the outbox and emits audit health. The scheduler does the same automatically when a serving process is running. A `FAILED` row is retried by the flusher; its stored `attempts`, `failedAt` and backoff are not reset by an operator.
5. **Confirm convergence.** Re-run triage. The row should leave `FAILED` and `audit_logs` should contain the expected action for the entity. A row may move to `PENDING` or `SENDING` before `DELIVERED`; that is progress, not a second incident.
6. **If it is still failing after the 60-minute threshold,** page the accountable owner with the triage JSON, the producer, the dependency status and what was already attempted. If it reaches 24 hours, declare a P1 incident.

## 5. Permanent failures and manual intervention

Indefinite retry is safe because delivery uses the audit dedupe key; it is not a resolution. If a payload can never succeed:

- keep the `FAILED` row as the durable gap;
- open an incident rather than hiding the gap;
- fix the producer, then replay the corrected event through the normal outbox path;
- if a data correction is unavoidable, the accountable owner must approve a reviewed migration that records the original evidence and the replacement event. This runbook does not authorize ad-hoc database edits.

Never “clean up” a `FAILED` row to make the dashboard green. That converts a visible audit gap into an invisible one.

## 6. Verification and review

- `server/test/AUDIT-MUTATION-INTENTS.test.mjs` proves product/reference/PO intents, replay exactly once, and concurrent claim recovery.
- `server/test/AUDIT-OUTBOX.test.mjs` proves enqueue/delivery recovery and concurrent retry deduplication.
- `server/test/AUDIT-HEALTH.test.mjs` proves the first-failure age, the 3/6 attempt thresholds and the 60-minute `ESCALATE` alert.
- `server/test/AUDIT-ALERT-STATE.test.mjs` proves the durable state lease, restart suppression, partial-recipient retry and acceptance-versus-confirmation ledger.
- Review this runbook when the outbox status model, alert thresholds, retention or the named owner changes.

# Monitoring completion audit — 2026-11-24

**Status:** Audit and safe local implementation complete. The six missing production indexes were
applied on 2026-11-24 after explicit approval; all seven are now `READY`. No email was sent, no
record was deleted, and nothing was committed, pushed, deployed or restarted.

**Scope.** The public health surface, UptimeRobot and the local Task Scheduler, audit-outbox alerting
and its durable state, Brevo mail readiness, durable 5xx/AI/platform-security signals, the seven
required indexes, backup/restore verification and the remaining account-level or delivery gaps.

**Method.** Read the monitoring/alert/config code and the operational documents; called the public
`GET` endpoints; ran the read-only rollout preflight against `inventoryai_prod_db`; ran the Brevo
`GET` preflight; queried the three `InventoryAI*` scheduled tasks; and added a read-only status
command plus focused tests. Nothing in this audit depends on a value that was printed from a secret.

## 1. Bottom line

| Area | State on 2026-11-24 | Meaning |
| --- | --- | --- |
| Public API | `fe646c1`, `status: ok`, `db: connected`, `environment: production` | The process is healthy and serving the production posture. |
| Deployed readiness gate | `200` with only `{status, db, timestamp}` | The **repository's seven-index readiness gate is not deployed**. A `200` here does not mean the required indexes exist. |
| Production indexes | **All seven required indexes `READY`** | The approved apply created the six missing indexes. No document was deleted. |
| Audit-alert code | Not deployed; production `/api/health` has no `auditEmail` field | Durable alert state, retries and delivery ledger are local-only until the branch is deployed. |
| Audit outbox | `FAILED=0`, overdue `0`, attempts 3/6 `0` | Quiet at the time of the audit. |
| 5xx | `135` since process start; last at `2026-11-23T20:46:21Z`; `0` in the last 5 min, 15 min and 24 h | Historical, not an active burst. |
| Integrity heartbeat | `/api/health/integrity` `200`, fresh | The daily integrity monitor is publishing. |
| Local integrity audit task | `Ready`; last run 2026-11-24 12:49:30 local, result `0`; next 07:30 | Scheduled and succeeding. |
| Local production health task | `Disabled` since 2026-11-12; last result `0` | UptimeRobot is the active watch. |
| Local integrity-operations task | **Not registered** | The runner exists but does not run on a schedule on this machine. |
| Brevo | Auth `200`, sender `ACTIVE`, `297` credits; authorized-IP list **not proven** | Mail can authenticate from this host; allowlisting is an account check. |
| Alert routing (this copy) | `owner+backup1+backup2`, min `P3`, repeat `6 h` | The local configuration is complete. Production's environment cannot be read without the Render account. |

## 2. Live evidence

Commands and endpoints used (all read-only):

```bash
npm run check:monitoring -- --with-db --with-production --brevo
npm run migrate:required-indexes -- --with-production
curl https://ai-inventory-l1mi.onrender.com/api/health/ready
powershell -NoProfile -Command 'Get-ScheduledTask -TaskName "InventoryAI*"'
```

Key results:

- `/api/health`: HTTP `200`; `status=ok`, `db=connected`, `environment=production`,
  `commit=fe646c1f3714ffc0a9b6087df0946a279d4a4df5`; `serverErrors=135` since boot, last
  `2026-11-23T20:46:21.851Z`.
- `/api/health/ready`: HTTP `200`, body `{status: "ready", db: "connected", timestamp: …}`. This is
  the **pre-index-gate** response shape.
- `/api/health/live`: HTTP `200`.
- `/api/health/integrity`: HTTP `200`, `fresh=true`, state `UNCHANGED`.
- Production index preflight before the apply (`inventoryai_prod_db`): `READY` for
  `inventory_transactions.uniq_transfer_operation_location`; `MISSING` for the other six targets;
  exit `1`, no write.
- Approved apply: `CREATED` for `uniq_purchase_order_request_key`, `uniq_audit_business_dedupe_key`,
  `audit_outbox_delivered_ttl`, `movement_audit_repair`, `po_receive_audit_repair`; the alert-delivery
  target was blocked by a duplicate-preflight defect (`Location15959`) and created nothing.
- Preflight defect fixed and regression-tested: a unique index with no partial filter now omits the
  `$match` stage instead of emitting `{ $match: undefined }`. The rerun created
  `audit_alert_deliveries.audit_alert_delivery_event_recipient`.
- Final production preflight: all seven `READY`, `changed=0`, `attention=0`, exit `0`.
- Durable signals: audit outbox `FAILED=0`; alert state `retryAttempts=0`; failed delivery rows `0`;
  durable 5xx `0` in 5 min/15 min/24 h; platform high-risk/login-failure/MFA-failure/denial events
  all `0`; AI turns `0` in 15 min, 7-day p95 `29,470 ms`, provider-reported cost today `$0`.
- Brevo: authentication `200`, `MAIL_FROM` active, `297` email credits. The check labels the
  authorized-IP list **NOT PROVEN**: a `200` does not prove the source is on the allowlist while IP
  blocking is inactive.
- Task Scheduler: `InventoryAI Inventory Integrity Audit` = `Ready`; `InventoryAI Production Health
  Watch` = `Disabled`; `InventoryAI Integrity Operations` = not present.

The deployed commit is an ancestor of `origin/main` (one docs merge behind). The alert/index work is
still uncommitted in a separate worktree; the main worktree has unrelated dirty files.

## 3. What this pass added

### 3.1 The seventh readiness index

`audit_alert_deliveries` now exports one index specification,
`AUDIT_ALERT_DELIVERY_UNIQUE_INDEX`, with the unique key `(eventKey, recipientKey)`. It is wired
into:

- `server/src/config/indexReadiness.ts` — the readiness gate checks it and fails closed;
- `server/src/services/requiredIndexRollout.service.ts` — `migrate:required-indexes` targets it;
- `server/scripts/ensure-required-indexes.mjs` — the command header and usage now say seven;
- `server/src/routes/health.routes.ts` — the route comment now says seven;
- the focused readiness/rollout tests and the current operational docs.

This is the idempotency boundary for operator email: without it, a retry can append a second delivery
row for the same event and recipient. The schema already declared the index; it is now a verified
readiness target rather than an unstated dependency.

### 3.2 `check:monitoring`

`server/scripts/check-monitoring.mjs` (and `CHECK-MONITORING.test.mjs`) is a new read-only status
command:

```bash
npm run check:monitoring
npm run check:monitoring -- --with-db --with-production --brevo
```

It reports:

- the four public probes, production posture, expected SHA and freshness;
- audit-alert routing (roles and counts only, never an address);
- the durable outbox snapshot, alert state and failed delivery rows;
- durable 5xx in 5 min/15 min/24 h;
- AI turns, failures, p95 latency and provider-reported spend (with an optional
  `AI_ALERT_DAILY_BUDGET_USD` comparison);
- platform high-risk events, login failures, MFA failures and denials;
- all seven required indexes.

Exit codes are `0` clean, `1` attention, `2` not checked. `--format=json` is available for a future
scheduled job. The command never sends mail, writes a row, creates an index, retries an alert or
prints a secret/address/tenant id.

## 4. Coverage matrix

| Signal | Existing mechanism | Verified this pass | Remaining gap |
| --- | --- | --- | --- |
| Availability and readiness | UptimeRobot (readiness, health keyword, integrity freshness), `/api/health*` | Live probes `200`; integrity fresh | UptimeRobot account state and contact list unverified; deployed readiness does not check indexes |
| 5xx | Process counters, durable `ops_error_events`, platform report | `135` since boot, `0` recent | No automatic durable-5xx email/issue alert; the external script is manual/fallback |
| Audit outbox | Scheduled audit health, `[audit-health]` log, email routing, durable state/ledger | `FAILED=0`; alert state clean | Alert/index branch not deployed; no acknowledgment or pager |
| Required indexes | Readiness gate and `migrate:required-indexes` | All seven `READY`; apply and final preflight exit `0` | Deploy order remains index-then-code |
| Integrity | Daily Windows audit, hosted heartbeat, UptimeRobot monitor | Task `Ready`, last result `0`; endpoint fresh | Integrity-operations task is not registered |
| AI | AI-101 turn metrics, AI-34 health watchdog, metrics endpoint | 7-day p95 `29,470 ms`; `0` turns in 15 min | No delivered alert for AI failure/latency/spend; daily budget not set |
| Platform security | Append-only platform audit, daily aggregate service | `0` high-risk/login/MFA/denial events | No evaluator or delivery; the proposal is still planning-only |
| Brevo | `check:brevo` GET preflight | Auth OK, sender active, `297` credits | No scheduled low-credit check; authorized-IP list unverified |
| Backup/restore | `backup:db`, `restore:db`, OPS-1 tests | Commands/tests exist | No freshness or scheduled restore-verification signal |
| Mobile crashes | None | Not applicable to this host | No crash telemetry or alert path |

## 5. Remaining work, in order

### Must happen before the alert/index branch is deployed

1. **Apply the six missing production indexes — COMPLETED 2026-11-24.** The approved apply created
   all six; the only blocked target was fixed and rerun. Final preflight: seven `READY`, no write.
   No document was deleted.
2. **Deploy the alert/index branch.** Production currently serves `fe646c1`, which does not expose
   `auditEmail`; the durable alert state, retry ladder and seven-index gate are local commits. If the
   code is deployed before step 1, `/api/health/ready` will answer `503`.
3. **Integrate the local work cleanly.** The alert branch is a separate worktree with uncommitted
   files and the main worktree has unrelated dirty files. A clean commit/push is needed before a
   Render deploy; do not fold unrelated work into it.

### Monitoring and operations still to complete

4. **Verify UptimeRobot from the account.** Confirm the three five-minute monitors, their current
   states, the alert contact list and a second independent contact. The repository cannot read the
   account; the documented monitors are readiness `804639237`, health keyword `804639270` and
   integrity freshness `804681164`.
5. **Verify the production alert recipients.** The local copy has owner, backup 1 and backup 2. Read
   the Render environment and confirm the same three roles (or the intended subset) are present and
   that a bad address is not silently reducing the fan-out.
6. **Decide the security-alert path.** The platform audit data exists and the aggregate service
   exists, but no evaluator or delivery is wired. Choose the recipient set and channel before writing
   one.
7. **Set an AI daily budget.** `AI_ALERT_DAILY_BUDGET_USD` is read by `check:monitoring` but is not
   set. A budget without a delivery path is still only a report; decide whether that is enough for
   now.
8. **Schedule the Brevo low-credit check.** `check:brevo` is manual. A daily or weekly run around the
   existing integrity task would catch a zero-credit account before an alert cannot be sent.
9. **Define backup/restore verification.** Decide the cadence for `backup:db` and a restore into a
   disposable database, and where the result is recorded. There is no freshness signal today.
10. **Register the integrity-operations task if it should run here.** The script exists; the task does
    not. It runs recovery commands and can open GitHub issues, so registration is an owner decision,
    not a silent setup step.
11. **Keep the external watch's limits explicit.** The GitHub workflow is manual/fallback and the
    Windows health task is disabled; UptimeRobot is the active availability watch. Do not treat a
    green `/api/health` as proof that indexes, alerts or security delivery work.

## 6. Decisions that need the owner

### Decision 1 — Apply the six missing production indexes (completed)

**Result.** The approved command ran in two passes because the first exposed a real duplicate-preflight
defect. Pass one created five indexes and blocked the alert-delivery target. After the fix and
regression test, pass two created that target. A final read-only preflight reported all seven `READY`,
`changed=0`, `attention=0`, exit `0`. No document was deleted.

The historical command, kept for the next rollout:

```bash
cd server
REQUIRED_INDEXES_CONFIRM=ENSURE-REQUIRED-INDEXES npm run migrate:required-indexes -- --with-production --apply
```

### Decision 2 — Deploy the alert/index branch

**Why it is necessary.** The durable notification state, retry ladder, recipient ledger, health
`auditEmail` counters and seven-index readiness gate are not on production. Until they are deployed,
the monitoring setup is partly a local design.

**Options:** deploy immediately after the index apply (recommended); or keep the branch local and
continue monitoring production with the current endpoints only.

**What I need from you:** approval to commit/push/deploy the clean branch. I will not include
unrelated dirty files.

### Decision 3 — Who receives security alerts, and through which channel

**Why it is necessary.** Platform high-risk events, login/MFA failures and access denials are stored,
but nothing evaluates or delivers them. The planning documents name the owner and a backup; the
channel is still undecided.

**Options:**

- **Existing Brevo email to the owner and backup, plus the existing GitHub issue path for durable
  follow-up (recommended).** No new subscription; reuses the alert plumbing and the operations runner.
- Email only.
- GitHub issues only.
- A paid pager — deferred under the current `$0 incremental spend` baseline.

**What I need from you:** the recipient roles/addresses and whether GitHub issues are acceptable. I
can implement the evaluator and delivery after that.

### Decision 4 — The AI daily budget and whether spend should alert

**Why it is necessary.** `check:monitoring` can compare provider-reported spend with
`AI_ALERT_DAILY_BUDGET_USD`, but the variable is unset and there is no delivery path for an
exceeded budget.

**Options:** set a number and report it only (cheapest); set a number and email when exceeded
(recommended if paid fallback is enabled); leave it unset and rely on the metrics screen.

**What I need from you:** the daily USD figure you are willing to treat as an incident, and whether it
should email the same recipients as audit alerts.

## 7. Owner action checklist

- [ ] Approve and run the production index apply (Decision 1).
- [ ] Approve the clean commit/push/deploy (Decision 2).
- [ ] Verify the three UptimeRobot monitors and add a second contact.
- [ ] Verify the production alert recipients in Render.
- [ ] Choose the security-alert recipients and channel (Decision 3).
- [ ] Set `AI_ALERT_DAILY_BUDGET_USD` and decide whether spend emails (Decision 4).
- [ ] Schedule `check:brevo` (daily or weekly) and record who reads a non-zero exit.
- [ ] Decide the backup/restore verification cadence and record the first result.
- [ ] Decide whether to register `InventoryAI Integrity Operations` on this machine.
- [ ] Approve one controlled end-to-end email test after the deploy; none was sent in this pass.

## 8. Verification and limits

**Passed**

- `node --test test/CHECK-MONITORING.test.mjs test/transfer-ledger-index-readiness.test.mjs
  test/required-index-rollout.test.mjs` — **39 tests, 0 failed**.
- `npm run typecheck` — exit `0`.
- Targeted `eslint` over the changed script, test, model, readiness config and rollout service —
  exit `0`.
- `npm run check:monitoring -- --with-db --with-production --brevo` — completed read-only; exit `1`
  solely because the six production indexes are missing.
- `npm run migrate:required-indexes -- --with-production` — read-only, exit `1`, no write.

**Not run or not verifiable here**

- The full server suite and `npm run lint` across the repository. The repository-wide lint currently
  walks `server/.tmp-alert-worktree/mobile`, whose dependencies are absent, and fails on
  `eslint-config-expo/flat` before it reaches this change; targeted lint covers the changed files.
- Any production write: no index apply, no deploy, no restart.
- Any email send: no audit alert, no Brevo test message, no inbox-delivery proof.
- UptimeRobot account state, Render environment variables and Brevo's authorized-IP list.
- Mobile crash telemetry, because this host has no mobile crash store.
- A production restore drill, because it requires a disposable target and an owner-approved window.

**Rule for reading this record.** A green public probe is not proof that the seven indexes exist, the
alert code is deployed or a page reached a human. The bottom-line table separates those claims; keep
that separation when updating the runbook.

# Audit recovery — code review and architecture evaluation (2026-11-25)

**Status:** local review and implementation only. No commit, push, deployment, production read or
production write. The development-database check was read-only.

**Scope.** The uncommitted audit-recovery slice: the required-index gate and rollout, the bounded
outbox delivery, the PO undo race, and the ledger audit-repair index that the same slice introduced.

## 1. Verdict

The delivery budget and the PO undo race are sound: every database operation in a row delivery is
now bounded server-side, and the confirmation/suppression ordering closes the late-audit window in
both orders. One index was not justified by any reader and was removed; one real gap remains — a
direct audit that never lands is alerted, not repaired.

## 2. Code-review findings

| ID | Finding | Evidence | Decision |
| --- | --- | --- | --- |
| R1 | `ledger_audit_repair` had no reader | `grep` found no query on `auditEnqueuedAt`/`auditRecordedAt` outside the model and tests; confirmation and suppression filter `_id`; no repair scan exists | **Removed** from the schema, readiness, rollout, CLI and docs |
| R2 | The audit insert had no server-side cap | `_createSaveOptions` in Mongoose copies only `writeConcern`, `checkKeys` and `session`; `save({ maxTimeMS })` is silently dropped | **Fixed** with a direct collection insert used only when a cap is supplied |
| R3 | `flushAuditOutbox`'s candidate scan was unbounded | The `find(...).sort().limit().select().lean()` had no `maxTimeMS` | **Fixed** with `.maxTimeMS(timeoutMs)` |
| R4 | Replacing `AuditLog.create` with `save()` broke the failure-injection seam | `phase13-receiving` and `phase07a-inventory-compensation` failed: two H3 tests assert no audit on an injected `create` failure, and the late-audit test waits for that seam | **Fixed**: the ordinary path stays on `AuditLog.create`; only the capped recovery path uses the direct insert |
| R5 | A direct audit that never lands has no repair scan | `recordMovement` catches the failure, calls `monitorAuditFailure`, and leaves `auditEnqueuedAt` set with no `auditRecordedAt` | **Open**; see §5 |
| R6 | `createWithName` existed only for the removed spec | The remaining specs use generated names or declared names already matching the model | Removed with R1 |

The H3 failures are the useful part of the review: they proved that the insert seam is part of the
tested contract, not an implementation detail. A direct insert on every audit write would also have
bypassed any future model middleware.

## 3. Architecture evaluation

### 3.1 Invariants

1. The ledger row is authoritative; the audit is best-effort and never blocks or reverses a movement.
2. A direct audit is kept only while the ledger row it describes still exists. `auditRecordedAt`
   records the confirmed hand-off; `auditSuppressed` records a compensation.
3. A compensation writes `auditSuppressed` **before** deleting the ledger row. The confirmation
   refuses a suppressed or missing row and deletes the audit it just inserted, so both orders are
   safe.
4. The outbox unique `(businessId, dedupeKey)` key is the exactly-once boundary; a retry re-inserts
   the same audit and the duplicate is absorbed.
5. A recovery pass owns a claim for a bounded time. A timed-out delivery leaves `SENDING` for the
   60-second stale reclaim rather than writing a status it did not observe.

### 3.2 Failure matrix

| Failure | Result | Recovery |
| --- | --- | --- |
| Crash after ledger write, before audit insert | Row has `auditEnqueuedAt`, no `auditRecordedAt`; movement stands | Alert today; a repair scan is the missing step (R5) |
| Audit insert times out | Ambiguous commit; delivery returns `pending`, claim stays `SENDING` | Stale reclaim retries; dedupe key prevents a second row |
| Crash after audit insert, before `DELIVERED` | Audit exists; outbox row stays `SENDING` | Reclaim re-inserts as a duplicate and stores `DELIVERED` |
| Undo races the insert (either order) | Confirmation refuses suppressed/deleted row and deletes the audit; suppression deletes an already-confirmed audit | Closed by the marker + confirmation pair |
| Duplicate enqueue / duplicate delivery | One outbox row, one audit | Unique key + `recordAuditOnce` |
| Database stalls during a pass | Each query/write carries `maxTimeMS`; the wall clock aborts the row at 10 s | Next pass reclaims; the scan and per-row work are bounded |

### 3.3 Index policy

An index enters the fail-closed readiness gate only when a query in this repository reads it. That
policy is why the outbox unique key stays (it is the enqueue arbiter and every claim filters on it)
and why `ledger_audit_repair` was removed: the only ledger confirmation is by `_id`, which is already
indexed. A future repair scan must add its index in the same change, shaped from the scan's exact
filter and sort, and must handle the case where the original insert did land late.

## 4. Decisions kept and removed

**Kept**

- The outbox unique `(businessId, dedupeKey)` readiness target and its generated name.
- `auditEnqueuedAt`, `auditRecordedAt` and `auditSuppressed` on the ledger row.
- The 10-second per-row delivery budget, the stale-claim reclaim and the `FAILED` retention policy.
- The ordinary audit path through `AuditLog.create`.

**Removed**

- `LEDGER_AUDIT_REPAIR_INDEX` and its `createWithName` flag, from the model, `indexReadiness.ts`,
  the rollout target list, `migrate:required-indexes`, the health-route comment and the operational
  references. Readiness now covers eight indexes.

## 5. Remaining risks and next steps

1. **No ledger repair scan (R5).** A direct audit that fails permanently leaves a visible alert and a
   marked row, but nothing replays it. The scan must first check for an audit that landed late, then
   insert idempotently; that is a separate slice with its own index.
2. **Development database is not fully ready.** The read-only preflight reports the alert-delivery
   index missing (`audit_alert_delivery_event_recipient`), so a readiness-gated development boot
   would answer `503`. Applying it needs an explicit `--apply`; none was run.
3. **Deployment is still index-first.** The code requires indexes that the target database may not
   have. No target environment was inspected or changed here.
4. **A timed-out insert is ambiguous by nature.** The dedupe key makes the retry safe; the audit row
   may exist before the outbox records `DELIVERED`, which is the intended at-least-once hand-off.
5. **Per-reaper deadlines are still missing.** This slice bounds an outbox row, not a stuck transfer,
   claim or movement-receipt reaper. The same deadline pattern should be applied there next.

## 6. Verification

- `npm run typecheck` — exit `0`.
- Targeted `eslint` over the changed server files — exit `0`.
- Readiness/rollout unit suites — **33/33**.
- `AUDIT-OUTBOX` + `AUDIT-HEALTH` — **19/19**, including a delivery that forwards the remaining
  budget, a bounded insert that receives `maxTimeMS` and writes both timestamps, and the stalled
  writer deadline.
- `phase13-receiving` + `phase07a-inventory-compensation` — **28/28**, including the concurrent
  reaper/late-audit race.
- `phase-index-integrity` — **14/14** against `127.0.0.1:27018/inventoryai_test_db`.
- `test:audit-crash` — **4/4** boundaries, exactly one audit per case.
- `migrate:required-indexes` read-only against `inventoryai_dev_db` — **7 READY, 1 MISSING**,
  `changed=0`, exit `1`; no index was created, dropped or modified.

**Not checked:** any production environment, any deployment, the full repository test suite, and a
live email or alert delivery. This record does not claim them.

## 7. Architecture evaluation outcome (2026-11-25)

**Decision: keep the architecture, with the adjustments below — do not replace it.** This evaluation
was completed before the task-5 watchdog implementation; the code changes listed here are the
separately requested follow-ups, not changes made in order to justify the verdict.

**Why keep it.** The correctness boundary is already the right one for this product: the ledger write
is authoritative and committed first, the audit hand-off is a durable tenant-scoped outbox row keyed
by `(businessId, dedupeKey)`, and a confirmation/suppression pair closes the undo race in either
order. That gives at-least-once delivery with an exactly-once observable audit, without making an
audit or an external provider part of the inventory transaction's success. The fail-closed readiness
gate, the bounded delivery budget and the shared recovery lease are proportionate operational
controls for a single-replica Render deployment and Atlas MongoDB.

**Adjustments, now made.**

1. The unused `createWithName` flag and its rollout branch are removed; every remaining readiness
   spec either has a unique/TTL name MongoDB must preserve or is an unnamed plain repair index.
2. Each named reaper runs under a wall-clock deadline, an `AbortSignal` and a matching Mongo
   `maxTimeMS`; the scheduler records `completed` / `timed_out` / `failed` per reaper, and the
   `finally` release means a stuck promise cannot keep renewing the lease. This closes §5 item 5.
3. Purchase-order currency is a separate rule, not an audit-recovery concern: one header and line
   currency snapshot, with mixed or missing product currencies refused and legacy totals reported
   as unknown rather than silently summed.

**Alternatives considered.**

- **Synchronous audit in the request path.** Rejected: it couples an inventory movement to audit
  availability and recreates the latency/failure problem the outbox exists to remove.
- **MongoDB multi-document transactions.** Rejected for this boundary: the ledger, audit and outbox
  writes span retries and recovery after the request has ended, and a transaction would not cover a
  crashed process or a provider call. The durable row plus idempotent replay is the stronger
  guarantee here.
- **Change streams as the producer.** Rejected: it adds a replica-set-dependent consumer, resume
  tokens and a second delivery path for no correctness gain over the existing durable outbox.
- **An external queue (SQS/Redis/etc.).** Rejected for V1: another credential, failure domain and
  cost, while MongoDB is already the source of truth and carries the dedupe key.

**When to revisit.** A sustained `FAILED` outbox backlog or an audit-latency SLO breach; more than
one serving replica with independent schedulers (the lease already covers this, but measure it); a
repair scan that needs its own index; or a compliance requirement for an immutable external audit
store. Until then, keep the design and measure it rather than replacing it.

## 8. R5 resolution — bounded ledger repair (2026-11-25)

The missing repair scan from §5 item 1 and §2 R5 is implemented in §27LM. It selects only direct
ledger rows marked older than five minutes with no confirmed audit, confirms a late-arriving audit
when it finds one (including historical unkeyed rows), otherwise inserts with the deterministic
`ledger:<transactionId>:direct` key, and deletes the audit if the ledger row was suppressed or
removed before confirmation. The normal direct path now uses the same key, so a normal insert and a
repair cannot produce two audits. The scan is bounded by `limit` and a 10-second `maxTimeMS`.

The supporting index is a partial `{ auditEnqueuedAt: 1, _id: 1 }` named
`ledger_direct_audit_repair`. The removed index's old name, `ledger_audit_repair`, was not reused
because a database that still has the removed shape would reject the new one with
`IndexKeySpecsConflict`. Readiness and the rollout now require nine indexes. The development
preflight found the alert-delivery index and the new scan index missing; `--apply` created both and
the verification preflight reported all nine ready.

**Still open.** A pre-deploy process can theoretically insert an unkeyed audit after the scan's
lookup; the grace window makes this a narrow deployment-transition case. The old orphan index
remains until reviewed cleanup. The complete suite could not be rerun because the local test MongoDB
went unavailable after the focused runs.

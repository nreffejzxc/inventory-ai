# Audit recovery follow-up assessment

**Date:** 2026-11-25
**Status:** LR-03 and LR-04 were implemented on 2026-11-25 as §27LS; the three P2/P3 items remain
**unimplemented**. No production read/write, database change, deployment or application change was
made for this assessment or the implementation.

**Basis.** §27LO implemented the repair-backlog health fields, the schema-derived coverage guard and
the restored DB suite. §27LP added the retained-lease fence and DB-backed budget failpoints. This
assessment rechecks the five remaining items against the current tree and current tests, then ranks
them by technical importance. It does not repeat the LR-01 through LR-12 catalogue in
`AUDIT_RECOVERY_NEXT_2026-11-25.md`.

## 1. Prioritized result

| Rank | Item | Priority | Effort | Status |
| --- | --- | --- | --- | --- |
| 1 | Direct-ledger crash-injection boundaries (LR-03) | **P1** | M | Implemented (§27LS) |
| 2 | Read-only deployment index preflight (LR-04) | **P1** | S/M | Implemented (§27LS) |
| 3 | Historical unkeyed-audit duplicate race | **P2** | S/M | Unimplemented |
| 4 | Absolute deadline for the complete 20-row ledger repair batch | **P2** | M | Unimplemented |
| 5 | Durable (not process-local) audit repair counters | **P3** | M | Unimplemented |

The first two are P1 because they close a correctness-proof gap and a release-safety gap,
respectively. The unkeyed race is narrow (a deployment transition) and cannot corrupt inventory or
ledger data; it produces a duplicate audit row. The missing batch deadline affects recovery latency
and diagnostics, not the final state. Process-local counters affect observability only.

## 2. LR-03 — Direct-ledger crash-injection boundaries

**Existing finding.** `server/scripts/audit-crash-harness.mjs` injects exactly four producer
boundaries: `import-commit`, `movement-enqueued`, `po-receipt` and `audit-in-flight`. Its test
(`server/test/AUDIT-CRASH-HARNESS.test.mjs`) asserts four cases. None is the direct-ledger path in
`server/src/services/inventory.service.ts`: create the `InventoryTransaction` with
`auditEnqueuedAt`, insert the keyed audit with `recordAuditOnce`, then confirm with
`auditRecordedAt`. `LEDGER-AUDIT-REPAIR` has a simulated failed audit insert, a late unkeyed audit and
two concurrent repair passes, but it does not kill a process at those windows.

**Technical risk.** The repair contract depends on the exact order of the ledger insert, keyed audit
insert and confirmation mark. A future refactor could leave a ledger row with no audit, an audit with
no confirmation marker, or a duplicate audit and still pass the current tests. That is a silent
audit-history defect: stock and ledger state remain correct, but compliance/review evidence does not.

**Proposed follow-up.** Extend the child-process harness with direct-ledger cases that leave the
database in each reachable state:

1. before `InventoryTransaction.create` — no ledger row and no audit;
2. after the ledger insert, before the audit insert — marked row, zero audits;
3. after the keyed audit insert, before the confirmation mark — one audit, unconfirmed row;
4. after confirmation, before the request returns — one audit, confirmed row.

The parent should run the real repair path and assert exactly one audit in cases 2–4, no invented
audit in case 1, and the expected ledger/confirmation state. **Expected outcome:** every crash window
in the direct path is exercised by a real process death, with no production behavior change.

**Resolution (2026-11-25, §27LS).** The harness now has the four direct-ledger cases: before the
ledger insert, after the insert, before confirmation and after confirmation. Each child exits **86**;
the parent calls the real `repairLedgerAudits`. The before-insert case proves the repair invents
nothing; the other three finish with one keyed audit and a confirmed ledger marker, and the
post-confirmation case is not rescanned. `AUDIT-CRASH-HARNESS` passes **8/8**; the focused crash,
repair and index set passed **46/46**, including the retained `LEDGER-AUDIT-REPAIR` **7/7** DB cases.
`npm run test:audit-crash` itself printed **8/8 boundaries passed**.

## 3. LR-04 — Read-only deployment index preflight

**Existing finding.** `migrate:required-indexes` is a manual, read-only-by-default operator command.
The repository has no `render.yaml` and no `preDeployCommand`; the only deployment-time index
protection found is `/api/health/ready`, which checks the nine indexes at runtime. CI starts an
ephemeral MongoDB and runs tests, but does not preflight the deployed database. The documented order
is index-then-code, while a deploy can still publish code first and wait for readiness to fail.

**Technical risk.** A deploy can reach a database missing the unique transfer-ledger, DRAFT-PO,
audit-dedupe or outbox guard. Requests may execute against an unguarded collection until `/ready`
is consulted by the platform or an operator, and a missing repair index degrades recovery scans.
The failure is observable but late.

**Proposed follow-up.** Add one read-only release gate that runs
`npm run migrate:required-indexes -- --with-production` (or the platform-specific equivalent) and
fails the release on exit **1** or **2**. It must never pass `--apply`; applying remains a separate,
reviewed operator action. The gate should name the missing/wrong index and the runbook. **Expected
outcome:** a release cannot proceed while a required index is missing or wrong-shaped, with no
automatic database writes.

**Resolution (2026-11-25, §27LS).** Added `npm run predeploy:indexes`, a deployment-only wrapper
that always invokes `migrate:required-indexes -- --with-production`, rejects every forwarded argument
(including `--apply`) before spawning, and preserves **0** ready / **1** not-ready / **2**
not-checked. It never creates, modifies or drops an index. The release-gate tests pass **5/5**:
argument construction, status **0**, status **1**, status **2**, and an explicit `--apply` refusal with
no child spawned. Existing `required-index-rollout` tests still prove the read-only report performs
no write and reports MISSING/WRONG_SHAPE. The wrapper, package script and README/Guide 6 instructions
are present. It was **not** run against production: production verification needs owner
authorization. A command-level `--apply` refusal was exercised and exited **2** without a database
connection.

## 4. Historical unkeyed-audit duplicate race

**Existing finding.** `repairLedgerAudits` first calls `AuditLog.findOne` by business, entity,
expected action and entity id — deliberately not by `dedupeKey`, so it can adopt a historical
unkeyed audit. If it finds none, it inserts with `ledger:<transactionId>:direct`. A pre-deploy
process using the old unkeyed path can insert an audit after that lookup; the keyed repair insert
then sees no unique-key conflict and appends a second row. The five-minute grace window makes this a
narrow deployment-transition case. `LEDGER-AUDIT-REPAIR` covers a late unkeyed audit that arrives
before the lookup, not after it.

**Technical risk.** One movement can produce two audit rows: the late original and the repair copy.
Inventory and ledger state are unchanged, but audit history is duplicated and a reviewer cannot tell
which row is authoritative. The unique `(businessId, dedupeKey)` index does not help because the
late row has no key.

**Proposed follow-up.** Make the repair's adoption decision safe against a late insert. Options, in
order of preference:

- after the keyed insert, re-read for any matching unkeyed audit and, if one appeared, remove the
  just-created repair copy and confirm the original; or
- fence the new repair scan until old unkeyed writers are drained, with an explicit cutover marker.

**Expected outcome:** exactly one audit for the movement regardless of which process wins, and an
auditable explanation when a repair copy is removed. **Verification.** Add a DB test that pauses
between the repair lookup and insert, injects an unkeyed audit, resumes the repair, and asserts one
row plus a confirmed ledger row. Keep the existing late-before-lookup, different-action, suppressed
and concurrent-pass cases.

## 5. Absolute deadline for a complete 20-row ledger repair batch

**Existing finding.** The scheduler calls `repairLedgerAudits({ limit: 20 })` outside `runReaper`.
The service has a **10-second `maxTimeMS` per query** and processes up to 20 rows sequentially. It
has no `deadlineAt`, abort signal or total-batch budget. A slow lookup, insert or confirmation can
consume the per-query bound on multiple rows, so the complete batch has no wall-clock ceiling. The
lease heartbeat keeps the pass alive while this runs.

**Technical risk.** A slow or wedged repair batch can make one recovery pass run far past its expected
duration, delay the next health/outbox cycle and make shutdown less predictable. It does not overlap
a second pass (the lease and single-pass guard still hold), so the risk is latency and operational
control rather than duplicate writes.

**Proposed follow-up.** Thread one absolute `deadlineAt` (or the pass's remaining budget) through
`repairLedgerAudits`; check it before each row and each write; stop with an explicit
`budgetExhausted`/`truncated` result instead of starting another row. Expose the stop reason and
processed count in the existing repair summary and health/log fields. **Expected outcome:** a full
20-row batch cannot exceed its declared wall-clock budget, and the scheduler can distinguish
"nothing to do" from "budget stopped the batch".

**Verification.** Hold a repair write beyond the deadline and assert no later row starts; assert the
summary and log stop reason; reuse the DB-backed budget/failpoint patterns from §27LP and the
`LEDGER-AUDIT-REPAIR` suite.

## 6. Process-local audit repair counters

**Existing finding.** `auditHealth.service.ts` keeps `repairTotals` in module state.
`recordAuditRepairPass` increments it, and `ledgerRepair.scanned/repaired/confirmed/failed` plus the
aggregate `repair` object are read from that in-memory value. The durable `pending/overdue/oldest`
fields come from `inventory_transactions`, but pass totals reset to zero on restart. Separate
instances report separate totals.

**Technical risk.** After a restart, health can show zero scans/repaired rows even though repairs
happened before the restart. An operator cannot tell whether the repair has ever run, and a
multi-instance deployment has no aggregate view. The durable backlog is still correct, so this is an
observability gap, not a recovery correctness defect.

**Proposed follow-up.** Persist one bounded repair-run summary (last pass time, counts, stop reason,
lease owner) in a dedicated collection with a retention policy, or explicitly label the current
fields as "since process start" and add a durable last-pass record. **Expected outcome:** the repair
history survives a restart and can be aggregated without turning health into an unbounded log.

**Verification.** A DB test writes two passes, reconnects a fresh module/connection, and reads the
persisted totals; a health test proves the process-local fields are labelled or backed by the durable
record. No source-data backfill is needed.

## 7. Recommended sequence and boundaries

1. LR-03 and LR-04 are delivered in §27LS.
2. **Unkeyed race**, then the **batch deadline** (both local, DB-backed, and independent of the
   deployment path).
3. **Durable counters** last (observability only).

Out of scope here, and still open from the existing catalogue: **LR-05** orphan-index cleanup and
**LR-06** through **LR-12**. This document does not authorize production preflight, index apply,
deployment or data change for the remaining items. The persistent local test MongoDB is separate
from production and development.

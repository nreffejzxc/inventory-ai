# Audit recovery and purchase-order follow-ups

**Date:** 2026-11-25
**Status:** the fixture-aware audit, fenced-reaper observability and DB-backed operation-level
budget failpoints are now implemented (§27LP). Items marked implemented are done; the rest remain
recommendations. Nothing in the cleanup path has been executed. It extends, and does not replace,
`AUDIT_RECOVERY_NEXT_2026-11-25.md`.
**Inputs:** the §27LL/§27LM recovery work, the watchdog/deadline review in §27LN, and the read-only
classification of the **107** non-conforming development purchase orders.

## What the latest review established

- A timed-out reaper used to be abandoned while the pass released its lease. The next pass could
  therefore overlap work that was still writing. The fix now aborts, drains for a bounded window,
  and if the callback still has not settled it **retains the lease until expiry** instead of
  releasing it. Later reapers and audit repairs are skipped for that pass.
- The deadline is threaded into the transfer, PO-claim and movement-receipt operations. Each row
  uses the pass's absolute `deadlineAt` and the remaining `maxTimeMS`, not a fresh timeout.
- The 107 development findings are **not legacy business data**. They are 89 orders in the
  `PAID20`/`rak gears` performance tenant plus 18 in the explicit `ROLE TEST — role boundary
  fixture (do not use)` tenant. Every order carries `Seeded purchase order for AI scale testing`,
  none has a header or line currency, and all 192 referenced products have no recorded currency.

## Ranking

1. **Fenced-reaper observability and an operator runbook — implemented §27LP.** Audit health now
   returns `recoveryFence` with the abandoned reaper, measured `drainMs`, owner, expiry and remaining
   milliseconds; an active fence emits one safe pause alert and structured log fields, and the
   scheduler logs `[integrity-recovery] FENCED`. `docs/RECOVERY_FENCE_RUNBOOK.md` explains why
   recovery pauses and why a second pass or lease deletion is wrong.

2. **Finish operation-level budget propagation through audit/outbox writes — operation-level proof
   implemented §27LP, audit/outbox remainder open.** Reads and state transitions now use the
   remaining deadline, and DB-backed failpoints prove a held transfer ledger, PO-claim release and
   movement-receipt ledger write cannot let a later pass overlap the retained lease. The remaining
   gap is `deliverAuditIntent`/outbox delivery and some `clearIntent`/audit writes, which still have
   their own internal budgets; hold one of those open and prove the same fencing property.

3. **Schema-derived audit coverage matrix.** Keep the existing top recommendation: derive every
   audit-producing mutation and its expected key/evidence from the models and routes, then fail a
   check when a new mutation ships without an audit path. The value is prevention rather than
   another recovery scan for a gap nobody noticed.

4. **Fixture-aware PO currency audit and a disposable-data resolution — implemented §27LP.**
   `audit:po-currency` now requires both the seeder marker and the fixture number convention
   (`PO-PAID20-` or `PO-ROLE-` in the named ROLE TEST tenant), reports fixture and legacy findings
   separately, and exits 0 for a fixture-only run. The reviewed development-only path is
   `npm run cleanup:po-fixtures`, a dry run by default that selects only those classified rows.
   It was not executed; no PO was modified.

5. **Legacy DRAFT currency gate at issue time.** A pre-rule DRAFT with no header currency can still
   be issued and received, even though every newly created order must carry a currency. Decide and
   enforce the lifecycle boundary: require a currency snapshot before `OPEN`, or record an explicit
   exception for historical orders. The value is preventing a legacy row from entering the active
   receiving path with an unknown tender.

6. **Line/header currency consistency in the audit.** `assessPoCurrency` uses product currencies and
   the header, but ignores the stored line snapshot. A header that matches its products can hide a
   line carrying a different code. Include line currencies as evidence and report a mismatch; the
   value is catching a write bug before it becomes an accounting ambiguity.

7. **Repair-backlog observability and alerting.** Expose ledger/PO/movement repair counts, oldest
   unconfirmed audit age and repeated-failure streaks. This is the existing recommendation, now
   more valuable because a fenced pass can leave work waiting without a visible backlog signal.

8. **Direct-ledger crash-injection boundaries.** Exercise before-insert, after-insert and
   pre-confirmation deaths, plus a late unkeyed insert, through the real recovery path. The value is
   proving the deterministic key and suppression ordering at the exact windows they were designed
   for, rather than only testing the happy path.

9. **Read-only index preflight in deployment.** Run the existing inspection before release and
   block on missing/wrong-shape readiness indexes, with no automatic `createIndex`. The value is
   catching a deployment that would otherwise fail closed or, worse, start with a missing guard.

10. **Safe audit-replay command with a dry-run default and per-row audit.** A reviewed operator
    command that names one tenant/row, previews the hand-off and records who replayed it. The value
    is replacing ad-hoc scripts while preserving the exactly-once boundary and an audit of the
    repair itself.

11. **Orphan-index audit and reviewed cleanup.** The old `ledger_audit_repair` index still exists
    under a name the new index cannot reuse. Inventory every declared-but-unread index, report its
    shape and reader evidence, and require explicit approval before any drop. The value is avoiding
    both a silent readiness failure and an unreviewed index deletion.

12. **Two-host lease drill and restore coverage for recovery state.** Run two processes through
    timeout, retained lease, expiry and takeover, then repeat after a backup/restore. The value is
    proving the fencing behavior is a property of the deployed topology, not only a single-process
    test; also verify outbox/repair state survives the restore window.

## Implemented PO fixture path (§27LP)

The read-only report now returns `fixtureFindings`, `legacyFindings`, `fixtureCounts`
(`PAID20_PERFORMANCE`, `ROLE_TEST`), `fixtureSamples` and `legacySamples`. Classification requires
both:

- `notes === 'Seeded purchase order for AI scale testing'`; and
- `PO-PAID20-…`, or `PO-ROLE-…` **and** the business name
  `ROLE TEST — role boundary fixture (do not use)`.

A genuine order in the performance tenant is therefore still a legacy finding. The live read-only
run classified all **107** development findings as **89 PAID20 + 18 ROLE TEST** and **0 legacy**;
it exited **0** because only fixtures were found. No record was changed.

Reviewed cleanup (development only, dry run by default, never automatic):

```bash
cd server
CLEANUP_CONFIRM=cleanup:po-fixtures npm run cleanup:po-fixtures
```

Review the count. Only then apply, naming the database:

```bash
CLEANUP_CONFIRM=cleanup:po-fixtures CLEANUP_DB_CONFIRM=inventoryai_dev_db \
  npm run cleanup:po-fixtures -- --apply
```

The guard refuses production and the test database. The delete is restricted to the selected
fixture purchase-order rows (still requiring the seeder marker); it does not touch products,
inventory, ledger rows, accounts or genuine legacy orders. This document does not authorize running
it, and this session did not run it.

## Explicit non-goals

- Do not backfill production products or purchase orders from the development fixture findings.
- Do not drop the old index, change a lease TTL or enable a new recovery job as part of this list.
- Do not replace the durable outbox/confirmation architecture; §27LL's **keep, with adjustments**
  verdict still applies.
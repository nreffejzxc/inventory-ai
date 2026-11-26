# Development Log

**What this file is.** The living state of Inventory AI: what is being worked on now, what each
session actually finished and verified, what is blocked, and what should happen next. It is updated
at the end of every development session, newest entry first.

**What this file is not.** It is not the roadmap, the specification, or a release note.

| Question | Document |
| --- | --- |
| What is true today, what is half-done, what is next? | **this file** |
| What happened in a phase, with its measurements? | [`DEVELOPMENT_ROADMAP.md`](DEVELOPMENT_ROADMAP.md) — append-only §27 records |
| Has this already been built, in one line? | [`PHASE_HISTORY.md`](PHASE_HISTORY.md) |
| What must the system do? | [`SYSTEM_SPECIFICATION.md`](SYSTEM_SPECIFICATION.md) |
| What are the architecture, security and phase rules? | [`../CLAUDE.md`](../CLAUDE.md) |

## How to maintain this log

1. **One entry per development session**, newest first. Same-day sessions may be merged if they
   share a plan; otherwise give each its own dated heading with a short purpose.
2. **"Completed" means executed and observed.** A file written, a commit made, a test written or a
   deploy triggered is not completion. State the command and the result, or leave the item under
   *In progress* / *Not completed*. A passing build is not a passing feature.
3. **Record what failed and why.** An abandoned approach that cost an hour is worth two lines; it
   is how the next session avoids repeating it.
4. **Never rewrite an old entry.** If a later session proves an earlier statement wrong, add a new
   entry that names the correction. The roadmap's append-only rule applies here too.
5. **Update *Current position* in the same edit** as the new entry. If it no longer matches the newest
   entry, the log is wrong at the top, which is where people read.
6. **Link evidence** to the roadmap record, test file, commit or evidence directory rather than
   pasting long output.
7. **No secrets, no credentials, no personal data.** Environment variable *names* only.
8. **Start the next session here.** Read *Current position*, the newest entry and the newest roadmap
   record before choosing work. Continue unfinished work unless a higher-priority issue is found.
9. **Record resource use in the entry** — EAS builds, OTA publications, noteworthy CI runs and
   deploys — and update *Resource budgets* when a limit or reset changes. The full operating rules
   are `CLAUDE.md` §20.

---

## Current position

**Updated:** 2026-11-25
**Goal:** finish and harden Inventory AI **V1** through production testing. No Play Store or App
Store release is being prepared.

**Bounded recovery-fence writes and cross-process health proof (2026-11-25, local; §27LT correction):**
durable fence persistence and clearing now have one **2 s** client deadline (`maxTimeMS` plus a
race against the driver call), so a wedged write can no longer hold a recovery pass or the
scheduler's `running` guard forever. Clearing is scoped to evidence present when the pass started,
and persistence refuses to replace newer evidence, so a timed-out write cannot erase or move a
fence backwards. A focused no-database test proves both bounds and filters; the TLI DB suite adds a
hung-persistence-after-abandoned-audit case and a two-process writer/reader case where a fresh
process reports `recoveryFenceSource: durable`. Typecheck, focused ESLint, the complete TLI suite
(**18/18**), audit health (**7/7**) and the complete server suite (**3,552 tests / 571 suites, 0
failed, 0 skipped, 0 todo, 160,021.9445 ms**) passed. No production or development database was
changed, and no commit or deployment was made.

**Bounded audit repair, durable fence evidence, real process death and disposable cleanup apply (2026-11-25, local; §27LT):**
the six audit-repair/outbox stages after the reapers now share one absolute **60 s** deadline and
one abort signal. A stage that drains is `timed_out` and ends the audit batch; one that ignores
abort is `abandoned`, retains the lease and records durable evidence. `RecoveryFence`
(`integrity_recovery_fences`) stores the abandoned stage, drain, owner, lease token and expiry;
health reads it across restarts and instances, reports `durable`/`process`/`none`, and reconciles
it as `fenced`/`expired`/`stale`. A real child worker was killed with `SIGKILL` mid-ledger-write;
a second worker was `lease-held`, and after moving the stored expiry into the past a third worker
completed exactly two ledger legs. The cleanup apply helper was exercised by the real CLI against
the disposable `inventoryai_dev_db` on `127.0.0.1:27018`: the reviewed PAID20/ROLE fixtures were
deleted, a genuine legacy PO survived, and a row changed after selection was excluded. Typecheck
and focused ESLint passed; the combined focused DB set passed **49 tests / 10 suites** in
**231,994.8622 ms** (TLI **16/16**, cleanup apply **2/2**, audit suites **31/31**; 0 failed, 0
skipped). No production or development database was changed, and no commit or deployment was made.

**Direct-ledger crash proof, read-only deployment preflight and MongoDB wrapper review (2026-11-25, local; §27LS):**
the crash harness now kills a child at each of the four direct-ledger boundaries and runs the real
`repairLedgerAudits`: before the insert leaves no ledger or audit, and the other three leave exactly
one keyed audit with `auditRecordedAt` set. The harness passed **8/8** boundaries and the focused
crash/repair/index set **46/46**. `npm run predeploy:indexes` runs the existing nine-index command
with `--with-production`, refuses `--apply` and every other argument, and maps **0/1/2** without ever
writing; its tests pass **5/5**. The MongoDB wrapper review removed one redundant `mkdir` and corrected
the Guide 20 reboot wording; a marker survived stop/start and restart. Typecheck and focused ESLint
are clean, the complete unit runner passed **2,441 tests / 487 suites (2,362 pass, 79 skipped,
0 failed)**, documentation tests passed **31/31**, and `check-docs` indexed **95** active documents.
No production preflight, database change, commit or deployment was made.

**Recovery-fence review, PO cleanup safety and complete server verification (2026-11-25, local; §27LR):**
the §27LP fencing path was re-reviewed and the successful-takeover case is now tested. The cleanup
`--apply` filter was tightened to re-check the fixture marker, PAID20/ROLE number and ROLE tenant at
delete time; pure selection and delete-filter helpers have **7** focused tests. The development
dry run selected exactly **107** POs (**89 PAID20 + 18 ROLE TEST**), **0** excluded marker rows and
**0** legacy rows, and the before/after content fingerprint was unchanged; nothing was deleted.
The complete server suite passed **3,535 tests / 569 suites, 0 failed, 0 skipped, 0 todo,
234,453.7181 ms**. Follow-ups remain planning only: bound the later audit repairs, persist fence
evidence for cross-process health, add real OS/two-host proofs, and close the cleanup race/batch
gaps. No production data was read or written.

**Restart-safe local test MongoDB and audit follow-up assessment (2026-11-25, local; §27LQ):**
the old `mongodb-memory-server` process used a temporary data directory. `server/scripts/test-mongo.mjs`
now starts the cached MongoDB **7.0.28** binary on `127.0.0.1:27018` with a persistent, gitignored
data directory at `server/.local/mongodb-test/data`; it refuses a non-7.x binary and an unmanaged
listener. `test:mongo:start/status/stop/restart` were exercised. A marker row in
`inventoryai_test_db` survived **stop → start** and **restart**; the data directory remained after
stop. The DB-backed recovery, repair, crash-harness and index set passed **94/94 in 19 suites** in
**18,622 ms** against the persistent instance. `docs/AUDIT_RECOVERY_FOLLOWUPS_2026-11-25.md` verifies
and prioritizes LR-03, LR-04, the historical unkeyed-audit race, the missing complete-batch deadline
and process-local repair counters. All are **unimplemented**; LR-03 and LR-04 remain open. Docker is
still unavailable, the native path requires a cached/installed MongoDB 7 binary, and the full server
suite was not rerun. No production or development data, configuration, commit or deployment was
changed.

**Fenced-lease visibility, DB-backed failpoints and PO fixture classification (2026-11-25, local;
§27LP):** the requested TLI, INTEGRITY-RECOVERY, MOVEMENT-RECEIPT-RECOVERY and PO-claim suites plus
the new health/PO tests passed **72/72 in 14 suites** on the temporary MongoDB **7.0.28** at
`127.0.0.1:27018`; TLI alone passed **11/11** in 4 suites. Test-only failpoints hold a real transfer
ledger insert, PO-claim release and movement-receipt ledger insert beyond a **1.5 s** deadline: each
pass is `abandoned`, retains its lease, records a measured **~2.0 s** drain, skips later reapers, and
a later pass is `lease-held`. Audit health/logs now expose `recoveryFence` (abandoned reaper,
`drainMs`, owner, expiry, remaining milliseconds), with `docs/RECOVERY_FENCE_RUNBOOK.md`.
`audit:po-currency` classifies only the seeder marker plus the PAID20/ROLE TEST number convention;
the live read-only development run found **107 fixtures (89 PAID20 + 18 ROLE TEST), 0 legacy**, exit
**0**. `cleanup:po-fixtures` is a reviewed dry-run-by-default, production-refusing path; it was not
executed and no PO was modified. Typecheck **0**, focused ESLint **0**. The full suite was not rerun
for this increment; the requested DB suites are the evidence. No production read/write, commit,
push, merge or deployment was made.

**Audit coverage, repair alerts and a restored DB suite (2026-11-25, local; §27LO):** the temporary
MongoDB **7.0.28** restored `127.0.0.1:27018` (outside the repository, not a project dependency).
The complete server suite passed **3,519 tests / 567 suites, 0 failed, 0 skipped, 0 todo** in
**130,504.5644 ms (2 m 10.5 s)**; `phase-index-integrity` passed **14/14** across all nine required
indexes. The first complete run exposed one test-isolation failure in `LEDGER-AUDIT-REPAIR`: its
unscoped repair scan counted a parallel suite's pending ledger row. Every scan in that file is now
tenant-scoped and the clean rerun is the result above. The review fixed a real late-audit adoption
bug: repair now matches the expected action as well as the entity, so a transfer audit on the first
ledger leg cannot satisfy that leg's movement repair. Audit health now reports a **15-minute**
unconfirmed-ledger backlog (`pending`, `overdue`, oldest age and scanned/repaired/confirmed/failed
counts) with a safe alert. A **43-entry** schema-derived matrix covers **11** models and all **40**
actions, with explicit key shapes or `null`; 11 business models have written exclusions and the
guard fails on synthetic new model/action inputs. Typecheck, focused ESLint and `git diff --check`
pass. The temporary Mongo is not a Windows service and will not survive a reboot; LR-03 and LR-04
remain open. No production read/write, commit, push, merge or deployment was made.

**Bounded reaper fencing, PO fixture classification and follow-up ranking (2026-11-25, local;
§27LN):** the watchdog review found that a timed-out reaper was abandoned while its lease was
released, allowing a later pass to overlap work that could still write. Reapers now receive one
absolute deadline; transfer, PO-claim and movement-receipt operations use the remaining `maxTimeMS`
and check abort/deadline before each state change. A timeout drains for **2 s**: a callback that
settles is `timed_out` and releases the lease; one that does not is `abandoned` and the pass retains
the lease until expiry, skips later reapers and repairs, and returns `skipped:
'reaper-abandoned'`. The old unsafe test was replaced with both cases. The 107 development PO
findings are disposable fixtures: **89** in the `PAID20` performance tenant and **18** in the
explicit `ROLE TEST` tenant, all seeded with the same note and no product currency; no data was
modified. Pure watchdog/budget tests passed **8/8**; the non-DB suite passed **2,423 tests / 487
suites, 2,343 passed, 79 skipped, 0 failed**. The local test MongoDB remained closed, so DB-backed
fence/claim/movement suites were not rerun. Typecheck and focused ESLint passed. The next twelve
items are in `docs/AUDIT_RECOVERY_PO_NEXT_2026-11-25.md`; none was implemented.

**Direct-ledger audit repair and index verification (2026-11-25, local; §27LM):** the new
`ledgerAuditRepair` scan selects marked ledger rows older than five minutes with no confirmed audit,
confirms a late-arriving audit when present, otherwise inserts with `ledger:<txnId>:direct`, and
deletes the audit if the row was suppressed or removed meanwhile. The normal direct path uses the
same key. The scan is bounded by `limit` and a 10-second `maxTimeMS`; the scheduler and audit-health
totals now include `ledger` counts. Because the old removed `ledger_audit_repair` index still exists
in some databases with a different shape, the required new index is `ledger_direct_audit_repair`;
readiness now covers **nine** indexes. The development preflight reported **7 READY / 2 MISSING**,
`--apply` created both (`changed=2`), and a second preflight reported all **nine READY**. Repair
suite **6/6**, compensation **16/16**, pure readiness/rollout **33/33**. The local test MongoDB became
unreachable before the complete suite could be rerun; that is recorded as a limitation, not a pass.

**Audit-recovery close-out (2026-11-25, local; §27LL):** the required-index review removed the last
unused `createWithName` branch, and the new purchase-order tests caught a real restock projection
that omitted `currency`; both are fixed. Purchase orders now snapshot one currency on the header and
every line, refuse mixed or missing product currencies (`PO_MIXED_CURRENCY` /
`PO_CURRENCY_REQUIRED`), and report `currency` with totals while a legacy order with lines but no
recorded currency returns `estimatedCost: null`. `npm run audit:po-currency` is read-only; the
development run read **107** orders, all **107** non-conforming (no resolvable product currency),
and exited **1** without repairing anything. Each named reaper now runs under a **60 s** default
deadline with `AbortSignal` and Mongo `maxTimeMS`, records `completed`/`timed_out`/`failed`, and the §27LL behavior was later corrected in §27LN: an abandoned reaper now retains the lease
instead of releasing it, so a later pass cannot overlap it. The architecture verdict is **keep, with adjustments** — no replacement. The
complete server suite passed **3,496 tests in 566 suites, 0 failed, 0 skipped, 0 todo**, in
**124,272.3686 ms (2 m 04.3 s)**. No production read, index apply, commit, push, merge or deployment
was made.

**Audit-recovery hardening (2026-11-25, local):** the readiness gate and rollout require **eight**
indexes — the outbox's unique `(businessId, dedupeKey)` key joins the existing seven — so exact-once
audit delivery fails closed when it is missing. Outbox delivery runs under a **10 s** recovery
deadline with `maxTimeMS` on every query, status write and the audit insert itself; a stalled insert
returns `pending` instead of holding the recovery pass. A direct movement audit is now confirmed
against its ledger row, and a compensation suppresses it first, closing the window where an audit
landing after a PO claim reaper undo survived. A review removed the speculative
`ledger_audit_repair` index: no code reads it and the confirmation addresses its row by `_id`. All
results are local; **no index was applied and nothing was deployed.**

**Schema-derived tenant coverage and read-only FAILED outbox triage (2026-11-23, local; §27LJ):**
the new guard reads every registered `businessId` model and every `userId`-only model from the
Mongoose schema set, then compares them with `TENANT_TEARDOWN_PLAN`. It found two real teardown
gaps — keyed `stock_movement_operations` receipts and 24-hour `idempotency_records` — both now in
`TENANT_DATA_COLLECTIONS`; DEMO-2 seeds distinct counts **20** and **19** and removes them in its
reset. `readAuditOutboxTriage` and `npm run triage:audit-outbox` expose only FAILED rows crossing a
**15-minute-or-3-attempt** threshold, scoped and bounded, with no metadata or user ids; they never
retry, resolve or delete. A development run reported **0 FAILED / 0 matching**, exit **0**. A
read-only and an explicit development `--apply` run both reported all six required indexes `READY`
on `inventoryai_dev_db` with `changed=0`, exit **0**; production was not read or changed.

Verification: server typecheck, focused ESLint, `check:extensions`, `check:specifiers`; schema
coverage **3/3**, triage **6/6**, DEMO-2 **8/8**, perf-tenant **23/23**, CLI help exit **0** and the
development triage exit **0**. The complete server suite passed **3,419 tests in 554 suites, 0
failed, 0 skipped, 0 todo**, in **919,169.0855 ms (15 m 19.2 s)**. A first full run had two OPS7
fixed-window failures with empty fixture reads; the file then passed **3/3** complete-file reruns
and the next full run passed. The seven documentation/command guard files passed **43/43**, and
`check-docs` indexed 79 active documents with 30 invariant rows and 56 living references within
cadence. No merge, deployment or production change was made for this stage.

**Six-index readiness, bounded audit health and a four-boundary crash harness (2026-11-23, local;
§27LI):** the partial PO receive regression applies two of three lines in one request, replays the
same key/body, then runs eight concurrent repair calls; both receipts keep one `receiveId` and the
tenant keeps exactly one audit with exactly the two applied lines. The review found no duplicate
audit defect, and the three producers now share `enqueueAndDeliverAudit` with an `onEnqueued`
callback instead of repeating the outbox hand-off. Readiness and `migrate:required-indexes` now
cover the 30-day `DELIVERED` TTL and the movement/PO receive repair indexes as well as the three
unique guards; plain repair indexes adopt their auto-generated names and skip the unique duplicate
preflight. `auditHealth.service.ts` records cumulative repair totals and logs outbox counts/oldest
age by status, unmarked completed imports/movements/PO receipts, and alerts for a `FAILED` row over
15 minutes or an unmarked receipt over 10 minutes. The child-process harness exits **86** at
`import-commit`, `movement-enqueued`, `po-receipt` and `audit-in-flight`, then proves exactly one
audit and one `DELIVERED` outbox row per case after real recovery; `npm run test:audit-crash` runs
it against `inventoryai_test_db` only.

Verification: server typecheck passed; pure readiness/rollout **28/28 in 5 suites**; combined
index/readiness/rollout **42/42 in 8 suites**; `AUDIT-OUTBOX` **10/10**, `AUDIT-HEALTH` **2/2**,
crash-harness suite **1/1** (four child exits **86**, 8.08 s) and standalone CLI **4/4, exit 0**;
scheduler/movement/CLI/TLI **44/44 in 10 suites** (84.7 s). Documentation guards and `check-docs` are rerun after this entry. No index
`--apply`, production read, deployment, commit, push or merge was made.

**Dashboard/History cleanup, full mobile suite and required-index rollout (2026-11-23, local;
§27LG):** History now resolves a name-only location parameter only after `useActiveRef` reports
`locations.complete`; a page-one match no longer scopes the query while another page is still
unread, and a focused test holds page two open to prove it. The secondary Dashboard sections lost
the unused `error` field; only the summary keeps its rendered error and timestamp, and a no-token
`reload` clears `refreshing`. The first full mobile run found one stale assertion after §27LD's
copy change (**pull to retry** vs **tap to retry**) in `release-notes.test.tsx`; the stale
expectations were corrected without changing app behavior. The final full mobile suite passed **126 suites /
1,428 tests, 0 failed, 0 skipped, 51.733 s**.

The readiness side already existed from §27LE. The missing deployment path is now
`npm run migrate:required-indexes`: read-only by default, exact-spec inspection, duplicate-key
preflight before any apply, targeted `createIndex`, re-inspection, and no `syncIndexes()` or deletes.
It covers the transfer-operation/location, DRAFT request-key and audit dedupe indexes; production
apply requires `REQUIRED_INDEXES_CONFIRM=ENSURE-REQUIRED-INDEXES`. The rollout tests passed **11/11**
and the combined rollout/readiness/boot set **53/53 in 10 suites**. A read-only development run
(`inventoryai_dev_db`) reported transfer `READY`, DRAFT and audit `MISSING`, and exited **1** without
writing. `--apply` was not run anywhere and production was not inspected; duplicate keys remain a
manual data decision. Server typecheck, focused ESLint, `check:extensions`, `check:specifiers` and
`check-docs` pass, and the six documentation/command guards pass **32/32** (plus
`git diff --check`). No commit, push, merge, deployment or production data/config change was made.

**Resume-key gates, truthful cleanup and a serial-guarded install helper (2026-11-23, local;
§27LH):** Draft PO submission now requires `saveRestockPurchaseOrderDraft` to succeed before
`createFromRestock`; a failed save clears the in-memory attempt and sends nothing. A confirmed create
retries its expected-key local clear once; if it still fails, the screen keeps **Resume draft creation**
and says the server order exists but the local resume copy could not be removed, rather than silently
navigating. Server replay is unchanged. The import review found the same save-failure warning on a new
key and fixed it: a new import is not sent when its CSV/key cannot be saved, while a restored key is
already durable. A completed import also retries its clear and keeps a truthful Resume path on failure.

The device harness now rejects a force-stop proxy without `--serial`, refuses `draft-resume` without
an explicit serial, ignores proxy entries older than the run, requires the matching
`force-stop-before-forward` event, and checks the full restock fingerprint instead of only product ids.
The new `scripts/device/install.mjs` is check-only by default, requires an exact attached serial,
reads APK/package/debug state, refuses unreadable state, downgrades, wrong packages and a debuggable
APK over non-debuggable `com.inventoryai.app`, and only calls `adb -s <serial> install -r` with
`--apply`. No uninstall or data clear is performed.

Verification: install safety **10/10**, device harness plus install **90/90**, the focused server set
(index rollout/readiness plus device tests) **116/116 in 27 suites**, Draft PO resume **6/6**, import resume **12/12**; proxy without
`--serial` exits **1**, install without serial/APK exits **2**, harness self-test **6 journeys / 142
steps**; mobile typecheck and focused ESLint pass. Complete mobile **126 suites / 1,432 tests, 1,432
passed, 0 failed, 0 skipped, 50.657 s**. The install helper was not run against a real APK/phone; full
server suite not rerun, no index apply and no production read. No commit, push, merge, deployment or
production data/config change was made.

**Tenant receipt cleanup, PO/movement audit outboxes and bounded retention (2026-11-23, local;
§27LF):** `product_imports` is now in `TENANT_DATA_COLLECTIONS`, and DEMO-2 seeds **17** distinct
receipts so the preview/delete count is falsifiable. Keyed movement completion enqueues
`movement:<receiptId>:completed`; new receipts carry `auditTracked`, and completion/replay plus a
bounded repair scan close the crash window. PO receive stamps one `receiveId` per request on every
receipt line and enqueues `po-receive:<poId>:<receiveId>`; replay and recovery reconstruct the batch
from those receipts. Historical receipts without the new markers are skipped so pre-dedupe audits are
never appended twice. `audit_outbox` now has a **30-day partial TTL** for `DELIVERED` rows and a
`{status, updatedAt}` triage index; `FAILED` rows are retained, retried with capped backoff and
triaged, not TTL-deleted. Focused `AUDIT-OUTBOX` **9/9**, DEMO-2 **8/8**, FW-01 **17 pass / 1 parser
mode-skip**, Phase 13 receiving **17/17**, phase-index-integrity **14/14**, and the scheduler /
movement-recovery / CLI / transfer-guard regression set **44/44**; server typecheck and focused ESLint
pass. The eighteen-item ranking is in
[`AUDIT_DURABILITY_FOLLOWUPS_2026-11-23.md`](AUDIT_DURABILITY_FOLLOWUPS_2026-11-23.md); production
index/TTL rollout, outbox alerting and real process-kill proof are the top three. No complete server
suite, commit, push, deployment, production read or production data/config change was made.

**Full server suite, three-index readiness and an automated Draft PO restart proof (2026-11-23,
local; §27LE):** `cd server && npm test -- --test-concurrency=8` passed **3,380 tests / 544 suites,
3,380 pass, 0 fail, 0 skipped, 0 todo** in **1,017,508.3381 ms (16 m 57.5 s)**. The transfer-ledger,
Draft PO request-key and audit-deduplication indexes now share exported specs with the readiness
checker. `/api/health/ready` fails closed on any missing, non-unique, reordered or differently
filtered index; the production boot logs the same result without delaying the listener; the checker
only reads index metadata. Focused server **42/42 in 7 suites** and real-DB index **14/14 in 3
suites** passed.

Android was rebuilt from a clean prebuild with `com.inventoryai.app`, `versionName 1.0.2` and
`versionCode 1`. The arm64 APK took **5 m 07 s** and the x86_64 APK **1 m 20 s**; both are 94 MB,
debug-signed, and recorded with SHA-256 in the §27LE evidence. The build used the known `C:\iab`
short-path copy and `CMAKE_OBJECT_PATH_MAX=250`. On the Android 15 emulator, the automated
`draft-resume` journey passed **20/20, exit 0**: key `op-mwswjpgd-qxpii9119ib5in6h`, 251-byte body,
force-stop after receipt and before forward, cold relaunch, restored form, resumed same key/body, and
exactly one DRAFT `PO-0005`. The proxy now kills only the first request per key and logs
`force-stop-skipped` on replay. `run.mjs --self-test` passes **6 journeys / 142 steps**.

Review of the import guard added the confirmed **Discard unreadable saved import** escape hatch,
removed a duplicate guard and stale restore message, and kept transient SecureStore failures
blocking rather than treating them as “no draft.” Two pre-merge judgment calls remain flagged: a
failed SecureStore save still allows the Draft PO submit (it warns, but a process death in that
state loses the key), and a failed post-success local clear leaves a safe-but-stale saved attempt.
During the first install one command omitted `-s`; ADB selected the physical CPH1969 after the
emulator shut down, replaced the production app and cleared its local data. No server/production
data or configuration changed. The prior production APK (versionCode 10, versionName 1.0.2, valid
v2 signature) was recovered locally and reinstalled; the phone needs a new sign-in. Every later
command used an explicit serial. Focused mobile import restore and Draft PO replay **4 suites / 26 tests** (import restore alone
2 suites / 14 tests), mobile and server typechecks and focused ESLint pass. No full mobile suite rerun, commit, deployment, OTA/APK
publication or production data change was made.

**Dashboard freshness cleanup, complete History filters and a follow-up ranking (2026-11-23, local;
§27LD):** the Dashboard section type now carries only `data`, `state` and `error`; only the summary
adds the `updatedAt` the screen actually displays. The whole-summary `summaryRef` and both secondary
timestamps were removed, and a restock retry now derives its attention count from the current
summary. Section isolation is unchanged: a successful restock retry calls only the restock loader,
and an open-order retry calls only the order loader. The summary shows **Last updated** from its
accepted response, the stale banner says **tap to retry**, and the focused tests assert the timestamp,
cleared retry controls and both request counts.

`useActiveRef` now prefers the server's `totalPages` over arithmetic from the requested page size, so
a server that caps pages smaller than `limit` can no longer stop the loop early with unseen rows and
`complete: false`; the fallback to `total` remains when no page count is sent. The unused
`useCatalogOptions` wrapper was removed, leaving `useActiveRef` and `referenceAvailability` as the
only reference-lifecycle entry points. History's product and
location filters now read every active page. A saved page-two product and location stay selected and
in the `inventoryApi.history` query, and a name-only saved location resolves from the complete list.
The old effect/once-only ref was replaced with a render-derived effective id, so clearing a location
cannot be undone by the route name and the previous set-state-in-effect lint error is gone.

The focused command
`npx jest __tests__/dashboard-freshness.test.tsx __tests__/reference-pagination.test.tsx __tests__/history-filters.test.tsx --runInBand --silent`
passed **3 suites / 18 tests**: Dashboard freshness 2, History page-two filters 2, reference
pagination/availability/call-site guard 14. Mobile `npm run typecheck` passed; focused ESLint over
both screens, both hooks and the three tests passed with **0 errors / 0 warnings**. The five
documentation guard files passed **31/31** across six suites, `node scripts/check-docs.mjs` reports 78
active documents and `git diff --check` is clean. The new sixteen-item ranking lives in
[`DASHBOARD_REFERENCE_HISTORY_FOLLOWUPS_2026-11-23.md`](DASHBOARD_REFERENCE_HISTORY_FOLLOWUPS_2026-11-23.md);
restore proof, named alert delivery and the schema/index readiness gate remain the top three. No
device run, visual review, screenshot, full mobile suite, production read, commit, deployment or
production data change was made.

**Terminal recovery receipts, deterministic audit keys and a durable import outbox (2026-11-23, local;
§27LC):** Movement receipts now accept completion and inventory-stage writes only while they are not
`COMPLETED` (and not `REQUIRES_ATTENTION` for a late stage), so a delayed writer cannot replace the
stored response. Transfer journals follow their declared progression; `FAILED`, `COMPENSATED`,
`REQUIRES_ATTENTION` and `COMPLETED` are terminal against late synchronous writes, and recovery
returns `noop` for a completed journal even when its response is missing. Focused regressions cover a
completed receipt resisting late completion/stage writes, concurrent movement recovery (one ledger
row, one audit), a response-less completed transfer, and concurrent transfer recovery (two ledger
rows, one audit).

Recovery audits now use deterministic keys: `movement-receipt:<receiptId>:recovered|pruned`,
`transfer:<operationId>:completed` (shared by synchronous and recovery writers) and
`po-claim:<poId>:<claimId>:recovered`. Concurrent recovery of one receipt, transfer or PO claim
appends one audit row instead of racing. Product Import adds the durable half: an `audit_outbox` row
is written before the AuditLog insert, the completed receipt is fenced with `auditEnqueuedAt`, and a
bounded repair scan re-enqueues a receipt that crashed before the hand-off. The outbox claims rows
atomically, reclaims a stale `SENDING` claim after 60 seconds, retries `FAILED` rows after backoff,
and is flushed in the integrity recovery pass. Repair also fences a pre-dedupe completed import
whose legacy audit exists, instead of appending a second historical event. `audit_outbox` is in the
model barrel and in tenant teardown, and the DEMO-2 fixture seeds it. The focused `AUDIT-OUTBOX`
suite passes **6/6** (repair, legacy-audit fence without duplication, replay after a lost marker,
crash-before-insert delivery, stale-claim reclaim after the audit committed, `FAILED` retry, and
eight concurrent deliveries leaving one row each). Movement recovery **10/10**,
`INTEGRITY-RECOVERY` **21/21**, FW-01 **17 pass / 1 mode-skip**, TLI **5/5** and server typecheck all
pass. The complete server suite passed **3,375 tests / 544 suites, 3,375 pass, 0 fail, 0 skipped, 0
todo**, exit 0, in **929,908 ms (15 m 30 s)**, run as `npm test -- --test-concurrency=8` on Windows.
`node scripts/check-docs.mjs` and `git diff --check` are clean. No production data, configuration,
commit or deployment was touched.

**Import-restore guard, crash-safe DRAFT keys, and an emulator force-stop proof (2026-11-23, local;
§27LB):** the import screen no longer treats a temporary SecureStore failure as “no saved draft”.
`readProductImportDraft` distinguishes `ok`, `missing` and `error`; `error` keeps the picker disabled
behind **Check saved import first**, and only a confirmed `missing` unlocks a new file. The outer
`finally` now clears `checking` even when the read throws. Focused mobile **28/28** (import draft
9, resume 9, account deletion 10); the complete mobile suite passed **125 suites / 1,422 tests**.

The Restock → Draft PO server window is closed durably: the DRAFT now stores its `requestKey` and a
canonical `requestFingerprint`, with a unique partial `(businessId, requestKey)` index. A same-key
retry replays the existing DRAFT before validation; a different body gets `422
IDEMPOTENCY_KEY_REUSED`. The focused real-DB suite passed **6/6**, including a lost HTTP claim and
the index assertion, and both typechecks plus focused ESLint passed.

The physical CPH1969 disconnected and never returned to ADB, so the force-stop proof was run on the
Android emulator `sdk_gphone64_x86_64` with a debug development build compiled from this tree. Key
`op-mwsquuwv-w7fgh5se445ud204` created `PO-0001` at **04:06:48Z**; a watcher force-stopped the app as
the request was logged. Cold relaunch restored both selected rows, **Resume draft creation** resent the
identical key/body at **04:09:00.827Z**, and the test database still held exactly **one** DRAFT with
no duplicate line. Requests, database output and screenshot:
[`evidence/draft-po-force-stop-2026-11-23`](evidence/draft-po-force-stop-2026-11-23/README.md).
This is explicitly emulator evidence, not a phone proof; a Firebase-unconfigured local login path
was used, and the generated Android project's package/version mismatch is recorded there. The
whole-project ranking was revised, with automating this proof still item 7. No production data,
configuration, commit, deployment or publication was touched.

**Complete reference lists, sectioned Dashboard freshness, and saved-reference repair (2026-11-23,
local; §27LA):** the review fixed a real completeness bug before extending it. `useActiveRef` used to
discard pages 1–N when page N+1 failed; it now keeps those options, marks the list incomplete, dedupes
ids and ignores late answers from a superseded request. Inventory now validates a deep-linked
`locationId` exactly like a saved one instead of treating the route as a user choice, so an archived
deep link shows the repair notice and is omitted from the query.

The named active-reference pickers now ask for all pages: Movement and Transfer
(products/locations), PO form (suppliers/locations/products), Product form (categories), Products and
Restock filters (categories/locations), and Restock → Draft PO (suppliers/locations). A source guard
fails if any of those returns to a first-page-only call. The Dashboard now consumes
`useDashboardOverview`, a three-section contract with independent `loading`/`ok`/`error` states,
timestamps and retries. Summary and open orders load in parallel; the preview loads only after a
summary with attention. A failed preview keeps the summary-backed row route, a failed order read
shows a retry rather than nothing, and neither secondary retry re-reads the summary.

Saved references are judged only after the complete active list is known. Locations, categories and
PO suppliers that are missing are omitted from filters/payloads and shown with an explicit repair:
Reset/another filter, choose an active replacement, remove an archived category, or — for a saved
draft attempt whose key cannot legally change — check Purchase orders and Start over. The server
still refuses a reference archived between the read and the write; no screen silently clears a value
while the list is loading or failed.

**Verification.** Mobile typecheck passed; focused ESLint on all changed files passed with 0 errors
and 0 warnings. Focused Jest **14 suites / 95 tests** passed. The full mobile suite passed **125
suites / 1,419 tests** in 52.0 s (`npx jest --runInBand --silent`). No device run, visual review,
screenshot, production read or deployment was made. Remaining risks: the Dashboard is not an atomic
server snapshot; all-page reads are serial and may be slow on a very large product catalogue;
archived PO product lines still rely on server refusal; lifecycle detection stays `checking` on an
endpoint without pagination metadata. Details and exact limitations are in §27LA.

**Terminal import receipts, shared audit deduplication, and a disposable restore drill (2026-11-23, local):**
All `ProductImport` status writes remain behind the conditional `markReceiptUnlessCompleted`
(`status: { $ne: 'COMPLETED' }`). The fresh review found three ways a late worker could still change a
completed receipt and closed them: the product-create failure `$pull`, `reserveImportProduct`, and
`recordImportStockProgress` now require `status != COMPLETED`. `receiptAfterCompletion` also fails
closed with `409 IMPORT_RECEIPT_STATE_CHANGED` if the receipt is absent or no longer completed,
instead of replaying a null result. New regressions cover late failure transitions, late reservation
and stock-progress writes, and a failure/completion race whose final state must be `COMPLETED` with
the completion result intact.

Audit writes now have a shared dedupe primitive. `AuditLog` has an optional `dedupeKey` and a unique
partial index on `(businessId, dedupeKey)`; `recordAuditOnce` inserts and, on duplicate key `11000`,
returns the committed winner. Product import is the first adopter with
`product-import:<receiptId>:completed`. Twelve concurrent same-key writes produce one row and one id;
the same key in a second business produces a second row; keyless ordinary events stay append-only.
The remaining replayable surfaces (keyed movements, transfers, PO receive/recovery, transport-only
product/reference/PO mutations) are inventoried with key recipes and an adoption order in
[`AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md`](AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md). The guarantee
is **at most one**, not exactly one: a crash after `COMPLETED` before the audit insert can still leave
a missing row, and no pending-audit/outbox marker is implemented.

A real backup/restore drill ran against a new synthetic source database,
`inventoryai_restore_drill_src`, with **16 documents in 7 collections** (ObjectId, Date and
Decimal128 included). The backup was written outside the repository and restored only into
`inventoryai_test_db`; development and production were not opened or changed. The dry run verified
all seven files and wrote nothing. The live restore wrote **16/16 documents in 3.032 s**;
independent verification took **2.087 s**, giving **5.119 s end-to-end database RTO**. Every count
matched; on-hand summed to **11**, the ledger to **{inflow 16, outflow 5, net 11}**, and the BSON
types survived. The observed last-write-to-backup-finish gap was **4.931 s RPO**. This is a command
path and fidelity proof, not a production-sized drill: no index rebuild, `/api/health/ready`, tenant
smoke, off-host retrieval or secret-escrow walk was performed. The exact record is §14 of
[`PLATFORM_DATABASE_RESTORE_DRILL_PLAN.md`](PLATFORM_DATABASE_RESTORE_DRILL_PLAN.md). The synthetic
source database was dropped after evidence capture; the test database remains disposable.

Server `npm run typecheck` and focused ESLint pass;
`TEST_MODE=db node --test test/FW01-product-import.test.mjs` passed **17 / 0 fail / 1 parser
mode-skip**. `TEST_MODE=db node --test test/phase-index-integrity.test.mjs
 test/OPS1-backup-restore.test.mjs` passed **24/24**, including the new partial unique audit index
and the backup/restore guards. No full server/mobile suite, device run, commit, push, merge,
deployment, OTA/APK, production configuration or production data change was made.

**Import-draft cleanup guard and durable Draft PO resume (2026-11-22, local):**
`lib/productImportDraft.ts` now distinguishes `ok`, `missing`, `corrupt` and `error` metadata reads;
cleanup aborts on a transient SecureStore failure instead of deleting a valid CSV, and save/load/
cleanup/clear/purge share one serialization queue. Completion and Discard keep expected-key clears.
Account deletion calls `purgeProductImportDraft`, which removes the account's CSV directory before a
best-effort metadata delete, so a failed SecureStore delete cannot retain local product data. The
review also removed two stale-state paths in the Restock draft screen: a location change clears the
old rows/selection before a new restock read, and an account/attempt change clears the previous saved
attempt before checking storage.

The Restock → Draft PO attempt is now durable. `lib/restockPurchaseOrderDraft.ts` stores the exact
request body, operation key and timestamp under an account digest; the screen saves before the first
request, restores on a cold reopen, locks supplier/location/rows while unresolved, resends the stored
body with the same key, and clears with the expected key only after success or a definite
operation-ending refusal. A failed storage read blocks a new draft and offers **Check saved attempt
again** rather than minting a second key. **Start over** removes only the local attempt after a
confirmation. The server's `/api/purchase-orders/from-restock` now requires `Idempotency-Key`.

Focused mobile Jest `restock-purchase-order-draft`, `draft-po-from-restock-resume`, `restock-screen`,
`product-import-draft` and `account-deletion` passed **5 suites / 35 tests, 0 failures**. Mobile
`npx tsc --noEmit` and focused ESLint passed. Server `npm run typecheck` and focused ESLint passed;
`TEST_MODE=db node --test test/FW01-draft-po-from-restock.test.mjs` passed **5/5**, including the new
missing-key refusal. Documentation was updated in the FW-01 record, the PR #364 ranking and §27KY. No
full-suite rerun was made; no commit, push, merge, deployment, OTA/APK, production configuration or
database data was changed. The Draft PO restart proof is unit/screen-level, not a physical
force-stop.

**Complete location lists, Dashboard fallback, and revised follow-ups (2026-11-22, local):**
`useActiveRef` now exposes `complete` separately from `loading`. Inventory requests `allPages: true`,
reads every active-location page, and only treats a saved location as deleted when the last page is
confirmed and the collected total matches the server's. A failed page or a total mismatch leaves the
saved id and query filter in place; duplicate ids across page boundaries are removed. The focused
regression covers a saved location on page 2 of **101** active locations and a failed page-2 read.

The Dashboard now keeps a route to Inventory's row-level Needs attention view when the optional
restock preview fails. It renders the summary's low/out counts and the existing
`/inventory?needsAttention=true` action instead of dropping the whole section. A focused test fails
the preview request and verifies the route and counts.

`npx jest __tests__/inventory-filters.test.tsx __tests__/dashboard-attention-link.test.tsx
__tests__/dashboard-restock-fallback.test.tsx --runInBand` passed **3 suites / 15 tests, 0 failures**
in **4.306 s**; mobile `tsc --noEmit` and focused ESLint passed. [`PROJECT_FOLLOWUP_REVIEW_2026-11-22.md`](PROJECT_FOLLOWUP_REVIEW_2026-11-22.md)
was revised to **fifteen** ranked items, adding complete reference pagination in every picker,
reference lifecycle repair, and a Dashboard freshness contract. **No follow-up was implemented.** No
full suite, device render, commit, push, merge, deployment, OTA, APK publication, production
configuration or database data was changed.

**Full suites, import audit exactly-once, and whole-project follow-up review (2026-11-22, local):**
`cd server && npm test -- --test-concurrency=4` passed **3,354 tests in 542 suites — 3,354 pass,
0 fail, 0 skipped** in **1,125 s**. `cd mobile && npx jest --runInBand` passed **120 suites /
1,381 tests, 0 fail** in **64 s**. No regression required a test change.

The new direct service-level regression reset an applied import receipt to `IN_PROGRESS` and ran two
`productImportService.apply` calls with the same key and no transport row. It found a real race: both
finalizers returned **201** and each wrote a `PRODUCTS_IMPORTED` audit row. Receipt completion is now a
conditional single-winner transition; the loser returns the durable result as **200 replayed**, and
the database has one audit row. `FW01-product-import.test.mjs` passes **13/13 database tests with one
parser mode-skip**; removing the conditional transition makes the new test fail.

The whole-project review is [`PROJECT_FOLLOWUP_REVIEW_2026-11-22.md`](PROJECT_FOLLOWUP_REVIEW_2026-11-22.md).
It ranks restore proof, security-alert delivery, audit exactly-once/failure durability, durable Draft
PO resume, import execution bounds, import operator recovery, global AI spend control, AI accuracy,
release readiness, receipt retention/cross-device visibility, tenant export/retention and mobile crash
diagnostics. The audit and import-concurrency findings are new; **no follow-up was implemented**.

**Superseded by the §27KX entry above:** the review now ranks fifteen items and adds complete
reference pagination, reference lifecycle repair and a Dashboard freshness contract. Nothing in that
new list was implemented either.

**PR #364 follow-ups: archive-safe stock filters, import resume and ranked improvements (2026-11-22, local):**
`GET /api/products?stockStatus=...` is now pinned to ACTIVE in `product.service.ts`; a direct request
without `status`, or one asking for `status=ARCHIVED`, cannot return an archived product. Legacy
`lowStock`/`outOfStock` and ordinary status filters keep their existing scope. The new DB guard suite
passes **2/2**, and Phase 11 product/stock regressions pass **10 with 1 mode-skip, 0 failures**. Server
typecheck and focused ESLint pass.

The product import now saves its file name, CSV and operation key before the apply request. Metadata
and key are in SecureStore under an account digest; the CSV is in an account-digest app-sandbox
directory because SecureStore is not a safe 512 KiB container. A cold start restores the file and key
and asks `GET /api/products/import/:key` immediately: **the server receipt controls resume, not a fresh
dry run.** `PARTIAL` shows its counts and Resume, `IN_PROGRESS` polls, `COMPLETED` clears and opens
Products, `FAILED` offers a confirmed Discard, and a `404`/status failure keeps the same-key Resume
visible. This removes the dead end where already-applied rows made a restored dry run invalid. A
completed receipt or definite refusal clears the draft; partial, failed and ambiguous outcomes keep it;
a late completion cannot delete a newer key. The import workbench is keyed by account id, so an account
switch remounts it instead of leaving the previous file/key/progress on screen. Drafts now carry a
seven-day expiry, mount-time cleanup removes orphan CSVs and unreadable/expired metadata, Discard
removes the device copy without changing the server receipt, and account deletion purges the
account-scoped draft before sign-out. Ordinary sign-out keeps the draft for the same account.

Import draft tests **5/5**, screen resume tests **7/7**, and account-deletion tests **9/9** pass; the
focused mobile batch is **21/21**. Mobile typecheck and focused ESLint pass. Server typecheck and
focused ESLint pass; the DB-backed stock-status guard remains **2/2** after simplifying the service
branch to one explicit `stockStatus -> ACTIVE` decision.

The same session added a deterministic concurrent same-key regression: 40 duplicate calls to each
receipt write must leave one reservation and one stock-progress row, and two parallel HTTP deliveries
of one 8-row file must leave one catalogue/receipt with no duplicate products, inventory rows or
ledger transactions. A direct service-level race also proves one audit row and one completion;
`FW01-product-import.test.mjs` now passes **13/13 with one mode-skip**. OPS7 fixture simplification
reran **14 pass / 2 mode-skip / 0 fail**.

The connected CPH1969 development build then proved the full lifecycle on a disposable local owner
(0 products). A 300-row file with 300 opening-stock rows at `Resume Warehouse` previewed cleanly; a
watcher archived that location as soon as product creation began. The phone showed **300 of 300
product rows created; 0 opening-stock movements**, the partial message, a locked picker and
operation key `op-mws30ap3-c61h0sb4698evfcq`. A real `am force-stop` and dev-client relaunch restored
the CSV, the same key and the same counts; the server saw only the status `GET` for that key after
relaunch, **not a dry run**. After the location was restored, Resume completed **300/300 products and
300/300 stock movements**. Database read-back found **one** `COMPLETED` receipt with 300 unique created
lines and 300 unique stock lines, 300 products/SKUs/names, 300 inventory rows (300 unique
product+location pairs), and 300 ledger transactions (300 unique products, one reference). No
duplicate. The 300-row catalogue, inventory, ledger rows, receipt and temporary location were removed
from the local development tenant after read-back; no production or remote environment was touched.

Eleven follow-ups were ranked in
[`PR364_FOLLOWUP_IMPROVEMENTS_2026-11-22.md`](PR364_FOLLOWUP_IMPROVEMENTS_2026-11-22.md). Ranks 2
(import-draft lifecycle) and 10 (native restart proof) are now implemented; the remaining top item is
shared durable resume for long writes (Draft PO), followed by a repairable error-CSV workflow.

The complete local server and mobile suites are green with the counts above. The direct audit test
does not cover a process crash between the `COMPLETED` write and the audit insert, and other
replayable services are not yet proved exactly-once. No commit, push, merge, deployment, production
data, OTA or APK publication was made.

**Inventory attention, four counts, Dashboard row action and saved filters (2026-11-22, local):**
reviewed `c697943` against the current branch (it is not an ancestor) and ported the good parts. The
review found a real defect: `needsAttention` used the same `available <= minimumStock` predicate as
the legacy broad `lowStock`, so Low and Needs attention returned identical rows, and the commit's
mobile test mocked totals the server could not produce. The fix adds canonical disjoint row statuses
(`LOW_STOCK` = above zero but at/below minimum, `OUT_OF_STOCK` = zero or less) and keeps `lowStock`
as the legacy broad API filter only. `includeCounts=true` now returns all four chip totals from one
scoped aggregate; Low + Out equals Needs attention, and each total equals its filtered list. The
mobile client requests them on page 1 only and preserves them while paging. The
product-first search path now also applies an Out filter instead of ignoring it. Inventory shows the
four server counts, restores each account's last location/status from SecureStore with route
parameters winning per dimension, clears those route params once the person changes a filter, and
has Reset that deletes the saved choice. The Dashboard keeps its product-level Restock link and adds
**View stock rows needing attention**, now hidden when the restock preview is empty. A later deep
link delivered while Inventory was already mounted used to be ignored; route-supplied status/location
are now derived during render until the person acts, and a new `q` route replaces the search field.
A saved location that is no longer in the loaded active list falls back to All locations with Reset
available instead of querying the stale id. The new DB suites are registered in `run-tests.mjs`.

Verified on the CPH1969 at 360 dp (`1080 / 480`): **All · 622 / Needs attention · 311 /
Low stock · 311 / Out of stock · 0** in two rows, 44 dp chips, no clipping; every chip tap matched
its list total. Demo Shop + Low survived force-stop/relaunch; a mounted `?needsAttention=true` link
kept Demo Shop and changed to 6 attention rows; a named Warehouse + Out link won both dimensions
(612 / 303 / 303 / 0); Reset cleared both filters and stayed cleared after relaunch; the Dashboard
action opened 311 rows at All locations; a second mounted `?q=Demo` link changed the search field
from “Import Verify” to “Demo”. Server attention **2/2**, archive-safe product stock **2/2**,
Phase 04 inventory **20/20**, stock-query shape **7/7**; mobile focused Jest **41/41** across five
suites; focused lint and both typechecks pass; `check-docs` and the five documentation guard files
(**31/31**) pass. The Out chip was device-verified at zero/empty because the fixture has no out stock
row; server fixtures cover non-zero. No commit, push, merge, deployment, production data or full-suite
rerun.

**PR #364: Q68, Overview evidence, resumable import and visible stock filters (2026-11-22):**
pushed at `25e2f62` on `fix/overview-stock-filters`; three local commits (`15f859c`,
`af22f00`, and a docs commit) follow it and are **not pushed**. **Not merged or deployed.**
Production data, OTAs and APKs were not touched.

- **Q68:** reproduced on the PR branch as **20 pass / 1 fail** at
  `server/test/ai-stress-assertions.test.mjs:61` (`false !== true`). The fixture classification is
  **4 LOW + 1 OUT**; the old assertion still required **5 LOW + 1 OUT**. The test now derives both
  figures from `expectedSummary()` and retains the swapped-value negative assertion. The focused run
  passed **21/21** on the final PR branch.
- **Device evidence:** on CPH1969 the four tiles read In **309**, Low **4**, Out **1**, Active **314**
  and on-hand **436**; **309 + 4 + 1 = 314**. Each stock tile opened its Product list with the same
  total and the **Active products** scope. The Active tile previously opened the list without a
  total; it now reads **314 active products**. Canonical archived-plus-legacy links still pinned
  ACTIVE; a legacy-only `lowStock=true` link now maps to the visible **Low stock** chip. Screenshots:
  [`evidence/overview-stock-filters-2026-11-22/`](evidence/overview-stock-filters-2026-11-22/README.md).
- **Products filters:** added visible, mutually exclusive **In stock / Low stock / Out of stock**
  chips. Selecting one sets `status=ACTIVE` and `stockStatus`, hides the status switch while the
  filter is active, and shows the returned count; **Clear** returns to the ACTIVE list. Legacy
  low/out params are cleared on selection/clear so a link cannot re-apply itself. The named
  category/location resolvers now derive their effective ids during render; this removed the two
  pre-existing `react-hooks/set-state-in-effect` lint errors. Focused mobile tests **13/13**, mobile
  typecheck and focused ESLint pass.
- **Import progress and resume:** the FW-01 CSV stack was brought onto the PR branch without the
  unrelated draft-PO/stocktake work. It adds bounded CSV parsing, dry-run preview, `POST
  /api/products/import` with a **ten-minute** transport claim, tenant-scoped `GET
  /api/products/import/:key`, deterministic product reservations, per-line stock receipt keys and
  the mobile timeout → poll → same-key resume flow. Focused parser **2/2** (one DB mode-skip), FW-01
  DB suite **9/9** (one parser mode-skip), server typecheck and focused ESLint pass. No duplicate
  products or movements: the existing device run counted **300 products / 300 opening-stock
  transactions / one COMPLETED receipt** after a timeout and resume
  ([`evidence/fw01-device-resume-2026-11-22/`](evidence/fw01-device-resume-2026-11-22/README.md)). The mobile audit
  label table now covers `PRODUCTS_IMPORTED` and `PRODUCT_IMPORT`; the parity guard passes **8/8**.
- **Review:** dashboard aggregation is one grouped pass and its three stock buckets are disjoint;
  availability uses summed quantity minus reserved; product lists apply the same canonical
  classifier. The two resolver effects and the inert legacy low/out state were removed. Residual
  risks: a direct API `stockStatus` request without `status=ACTIVE` is not server-pinned (the mobile
  route always pins); the selected CSV/key is not persisted across an app restart; and the earlier
  draft-PO hardening remains on the local stack, not this PR.
- **Checks:** server and mobile typecheck pass; Q68 **21/21**; FW-01 parser **2/2** and DB **9/9**;
  dashboard/product DB suites **33 pass / 0 fail / 1 mode-skip**; Phase 22/23 **32/32**, Phase 24 DB
  **10/10**; audit-label parity **8/8**; Overview/Products mobile **13/13**; complete mobile suite **115 suites / 1,349 tests**
  pass; five documentation guards pass after updating the module count to **248** and the route
  inventory to **129 / 72 gated / 24 authenticated / 33 public**. Focused server ESLint is clean; the
  repository-wide server lint still reports seven pre-existing errors in ignored `.scratch` scripts,
  not in changed source. CI run `45017494538` at `ed1a245` passed **7/7** checks; this log-only
  update follows that verified code head. PR #364 is updated and remains unmerged.

**Local review and repeat-device hardening (2026-11-22, not pushed):** `15f859c` hardens the OPS7
fixtures and import progress appends; `af22f00` fixes partial-validation reporting; the docs commit
records the evidence. No push, merge, deploy, OTA/APK publication or production access.

- **OPS7 fixture stability:** the fixed-window suite now waits for the MongoDB connection before a
  fixture write, retries a transient disconnect for up to 10 s, and uses fixed-id upserts for direct
  fixture rows. The focused suite passed **14 pass / 0 fail / 2 mode-skip**. This removes the
  failure mode where a correct aggregation was reported as wrong immediately after a lost
  connection, without weakening any assertion.
- **Import review:** tenant scope is enforced on receipt lookup, status, product/category/location
  checks and stock writes; deterministic product ids are reserved before create and recovered after
  a lost acknowledgement; partial stock failures remain explicit and same-key resumable. Two
  genuine concurrency/reporting gaps were fixed locally: receipt reservations and stock-progress
  markers now use `$addToSet` instead of `$push` (a duplicate delivery cannot append the same line
  twice), and a retry that fails validation after earlier rows landed now returns **409
  `IMPORT_PARTIAL`** with the completed rows/stock instead of the false “Nothing was written” 422.
  The focused FW-01 suite passes **10 pass / 0 fail / 1 mode-skip**, including a new partial-retry
  test; the exact `f143252` tree passes **9 pass / 0 fail / 1 mode-skip**.
- **Repeat device run on `f143252`:** a fresh 300-row file (`import-verify-1795349900.csv`, 42,427
  bytes, unique SKU prefix) previewed **300 products / 300 movements / 300 units** at **11:50:49 UTC**.
  The apply started **11:51:26 UTC**, outlived the 15 s client budget with the file and key locked,
  progressed from **111/300 with 0 stock** to **300/300**, and reached the completion alert by
  **11:54:32 UTC**. Database proof: receipt `COMPLETED` with 300 created / 300 stock, **300 products,
  300 unique SKUs, 300 transactions**, zero duplicate SKUs/products/receipt stock lines, and
  **0/300 deterministic-id mismatches**. Evidence:
  [`evidence/fw01-f143252-reimport-2026-11-22/`](evidence/fw01-f143252-reimport-2026-11-22/README.md).
- **Checks:** full server suite at `af22f00` passed **3,347 tests / 540 suites, 3,347 pass, 0 fail,
  0 skipped** in 840.8 s; server typecheck and focused ESLint pass. The device run itself did not
  crash mid-apply; recovery of a reserved row is covered by the focused DB test. Residual risks: an
  import that exceeds the **ten-minute** transport claim can overlap a takeover, and the selected
  CSV/key is still not persisted across an app restart.

**Earlier local FW-01 import timeout/progress work (2026-11-22):** local-only work on
`fix/fw01-import-resume`; no push, merge, deploy, OTA/APK publication or production access.

- **Q68 was a stale test expectation, not a parser defect.** `node --test
test/ai-stress-assertions.test.mjs` passed **21/21** on `main` and failed **1/21** on the feature
stack; the assertion still required the old “5 products are low” text while the corrected fixture
summary had **4 LOW + 1 OUT**. The test now derives both figures from `expectedSummary()` and passes
**21/21** on the stack branch.
- **Long import UX:** added `GET /api/products/import/:key`, scoped to the authenticated business,
with `Cache-Control: no-store` and `404 IMPORT_NOT_FOUND` for an unknown or foreign key. The mobile
screen polls it after an ambiguous timeout and shows created/total rows and opening-stock progress;
the file and key stay locked until the result is terminal, with **Resume import** for a partial or
failed receipt. The import route's transport claim now lasts **ten minutes** instead of 60 seconds, so
a timeout retry cannot start a second writer while the first is still creating products. The
product-create/receipt gap is closed by reserving a deterministic product id in the receipt before the
create and recreating/recognising that id on the same-key retry.
- **Draft PO review:** the restock path was already tenant-scoped, revalidated the location snapshot
and created only one `DRAFT`. Two genuine defects were fixed: an ambiguous retry could change the
supplier, location or selected rows while reusing the key, so those controls now lock until the
operation has a definite result; and `unitCost: product.costPrice || undefined` discarded a legitimate
zero cost, which now stays as `0`.
- **Device proof (2026-11-22, CPH1969, development build 1.0.2 code 10):** a fresh 300-row CSV
previewed **300 products / 300 movements / 300 units**. The apply started at **09:59:54 UTC**,
outlived the 15 s client budget, and the screen showed the timeout message, locked the picker and
polled the status route. The captured state at **10:00:16 UTC** was **84/300 products, 0 stock**; it
completed at **10:04:28 UTC** with **300/300** and the alert “300 product(s) created; 300
opening-stock movement(s) recorded.” Database counts were **300 products**, **300 opening-stock
transactions** and one `COMPLETED` receipt (300 created / 300 stock) — **no duplicate**. Evidence:
[`evidence/fw01-device-resume-2026-11-22`](evidence/fw01-device-resume-2026-11-22/README.md).
- **Checks run:** server typecheck; mobile typecheck; FW-01 import DB suite **9/9 with one
mode-skipped parser suite**; Draft PO DB suite **5/5**; Phase 22/23 **32/32**; route-inventory guard
**11/11**; Q68 **21/21**. The route inventory is now **130 / 73 gated / 24 authenticated / 33 public /
0 role-gated**. The first complete mobile run exposed the FW-01 native additions at one patch above
  the installed SDK's own ranges (`expo-document-picker` and `expo-file-system`); the manifest now
  matches `bundledNativeModules.json`, both names are in the Dependabot ignore list, and the focused
  pin guard passes **8/8**. The complete mobile suite then passed **114 suites / 1,337 tests** with the
  import-screen changes and the corrected hook order. The complete server suite ran **3,351 tests in 541
  suites: 3,349 passed, 2 failed, 0 skipped**. Both failures were the two `OPS7` PLAT-1 fixed-window
  aggregation assertions immediately after the runner logged `[db] MongoDB connection lost`; an
  isolated `TEST_MODE=db` rerun of that file passed **14/16 with 2 mode skips and 0 failures**. No failure
  touched the FW-01 routes, import receipt or Draft PO path.
- **Task 4:** `docs/fw-03-stocktake-plan` was at `7f583a3`, fully contained in the current stack and
identical to the current FW-03 plan file; the local branch was retired with `git branch -d` (no
content loss).

Remaining at that point: persist the selected CSV/import key if cross-restart resume is required. That
is now implemented in §27KT (SecureStore metadata/key plus a sandbox CSV). The draft-PO attempt key is
still screen-session scoped. No production or deployment action was taken.

**Inventory and Overview action clarity (2026-11-22):** reviewed the Scan/Purchase Orders placement
and the Low/Out actions and changed the hierarchy rather than adding controls. **Dashboard:** the
five Overview tiles are count drill-downs; Scan and New PO stay in **Quick actions**, and Purchase
orders has its **Procurement** section, so no action buttons were added to Overview. The tiles now
carry a chevron and an accessibility hint, and Low/Out add "Review products" / "Restock products"
subtitles. **Inventory:** the heavy Scan + Purchase Orders button row was removed; scanning is now
the barcode action inside the search field, and Restock list and Purchase orders are full shortcut
rows with subtitles and chevrons. Both routes stay available because STAFF use Inventory as home and
cannot open the Dashboard. **Filters:** added an **All** choice, a live count with **Clear**, and made
Low/Out mutually exclusive — the API's row flags cannot both be true, so selecting both previously
returned an empty list. **Products:** the standalone scan button uses the same in-search action.
Device-verified on the CPH1969: Overview Low → **4 products low stock**, Out → **1 product out of
stock**, Inventory Low → **11 stock rows low on stock**, Out → 0 rows with an empty state explaining
that a zero-stock product has no inventory row (Products is the product-level view), and the search
barcode action opens **Scan Barcode**. Mobile typecheck passes, screen suites **11/11**, and the only
lint findings are the three pre-existing `set-state-in-effect` resolver errors
(`inventory.tsx:61`, `products/index.tsx:89/99`). No server, deployment or production change. Evidence:
[`evidence/ui-review-2026-11-22/`](evidence/ui-review-2026-11-22/README.md).


**Overview stock-count parity (2026-11-22):** the four Overview cards now use one product-level,
mutually exclusive classification: IN = available > minimum, LOW = 0 < available <= minimum, OUT =
available <= 0, and Active = every ACTIVE product. This fixes three separate mismatches. The cards
counted products across all locations, but Low/Out opened the inventory-row list, where a product
with a row at several locations appeared more than once. Low also included out-of-stock products,
so 94 In + 19 Low + 10 Out double-counted the 10 Out products instead of partitioning the 113
ACTIVE catalogue. In stock and Active products both opened an unfiltered product list. The
dashboard links now open product lists filtered by `status=ACTIVE` plus the new validated
`stockStatus=IN_STOCK|LOW_STOCK|OUT_OF_STOCK` filter, and the product screen shows the returned
total. Overview counts are now expected to read 94 / 9 / 10 / 113 for the reported tenant: 9 Low +
10 Out + 94 In = 113 Active. Focused DB suites passed **33 tests / 0 failed / 1 mode-skipped**
(`SCALE-dashboard-counts`, `phase04-inventory`, `phase11-intelligence`), including a two-location
case where a product has low-looking rows but healthy summed availability; the Phase 20D list-filter
recheck also passed **16/16** across the SCALE and Phase 20D suites, including rejection of an unknown
`stockStatus`; unit suites
passed 32 / 0 failed / 1 mode-skipped. Server and mobile typecheck pass. The dashboard screen lints clean; the
products screen retains its two pre-existing `set-state-in-effect` errors in the named-category and
named-location resolvers. The review added route/API tests for all four product cards (**9/9**); the focused mobile run is
**20/20**. It also pinned stock-status views to ACTIVE, ignored the legacy low/out flags there, and
computed availability once in the dashboard aggregation. Server and mobile typecheck pass; server
lint is clean and mobile lint reports only the three pre-existing resolver errors. PR **#364** is open
from `fix/overview-stock-filters`; it is not merged or deployed, and production data was not changed.

**Bulk import, draft-from-restock and FW-03 plan (2026-11-21):** local feature work only; no push,
deploy, OTA/APK publication or production data change. FW-01 adds an OWNER/ADMIN CSV dry run and
apply path with row errors, opening stock, a durable tenant/key receipt and one audit event, plus a
mobile picker/preview screen. The restock list can create exactly one `DRAFT` purchase order through
`POST /api/purchase-orders/from-restock`, with stale-row refusal and no issue/send path. A detailed,
planning-only stocktake design is in `docs/FW_03_STOCKTAKE_IMPLEMENTATION_PLAN.md`. Server typecheck,
the parser and two focused DB suites (2/2, 6/6, 5/5), the Phase 22/23 and docs/index guards, Phase 13
purchase orders, Phase 24 runtime authorization, focused lint and mobile typecheck passed; the mobile
file picker cannot run on the installed binary because it is a native module.

**Release delivered and production-tested (2026-11-21):** the release is merged to `main` as
`ae6ec297d8f39f425f17dc95d4b04590635c2f4c` (PR #359). All seven required checks passed. The direct
push was refused by branch protection, so delivery used the required PR path; no protection rule was
changed. The post-deploy verifier reached the merged SHA on attempt 5 (60.9 s) and `/health`,
`/ready` and `/live` all returned **200** with the database connected. Android OTA update group
`095457c2-e427-4805-b17d-0f945812e701` (runtime **1.0.2**, commit `1f7e94c`) is live on the
installed CPH1969 build. Production device checks passed: the new What's New note appeared once,
opened with all three points, and disappeared after acknowledgement; a legacy demo product required
a correction reason and price reconfirmation and saved as PHP; and the assistant returned the
stock-cover window, its no-rate outcome and the movement-proxy caveat from production data. One
intentional test write was made in the demo test tenant (the demo product's currency); no real
tenant data changed. The only test-log warning investigated was the transient MongoDB fixture
disconnect notice; a focused unit run produced no Mongoose deprecation output and no source change
was warranted. Remaining work is ordinary follow-up, not a release blocker.

**Repository and branch audit; DEV-10 completed (2026-11-21):** reviewed every remote branch and
open GitHub surface. The only open pull request was #355, a conflicting DEV-10 branch; its approved
changes were rebuilt on current `main` and delivered instead of force-landing the old history. All
other remote branches mapped to merged PRs or a closed duplicate; 30 were removed after their PR
state and content were verified. The closed scratch branch `tmp/branch-protection-proof` was kept
because its only change is the deliberate negative-control edit, not shipped work. One open issue
remains: #32 tracks the TypeScript 7 upgrade, blocked by the `@typescript-eslint` peer range rather
than by this repository. No new feature review was started.

**Server dependency patch and production verification (2026-11-21):** Dependabot PR #362 merged as
`fe646c1f3714ffc0a9b6087df0946a279d4a4df5`. It updates **Mongoose 9.12.1 → 9.12.2** (query sanitizer
and projection hardening) and **typescript-eslint 8.72.2 → 8.73.0** (development tooling only). All
seven required checks passed. Render reached the merged SHA on attempt 7 (**61.3 s**); health,
readiness and liveness returned **200** with the database connected. The installed Android app then
loaded the authenticated dashboard through the updated backend with the expected **113 active
products / 26,975 on-hand** figures. This is a server dependency change only; the existing OTA is
unchanged and no new APK is needed.

**Currency code review and complete-suite proof (2026-11-21):** reviewed every uncommitted currency
change and corrected three client/tool mismatches without weakening a server guard: the mobile
correction now sends top-level `reason`/`priceReconfirmed` (the documented endpoint shape), a legacy
raw code such as `php` now triggers the correction UI because the server accepts only the exact
stored code, and an empty `findProducts` price search reports “No products matched” rather than a
currency ambiguity. The controller's three duplicated product-field projections now share one
helper. The complete server suite passed **3,334/3,334 tests across 538 suites — 0 failed, 0
skipped, 0 cancelled**, exit **0**, **1,877,787.3521 ms**; the first pass's only failure was the
AI-18 page-return count guard, updated for the new empty-result path before the complete rerun.
Server and mobile typecheck and the focused mobile form tests **6/6** pass. `check-docs` **71 active
/ 48 living**, docs suites **31/31**, `git diff --check` clean. The ranked currency/FX
recommendations are in [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) §6; none was implemented. No
production data, model configuration, commit, push, merge or deployment was made.

**Stock-coverage suite proof and ranked candidates (2026-11-21):** the complete unit suite passed
**2,321 tests across 472 suites — 2,244 passed, 77 deliberately skipped, 0 failed** (exit **0**,
**59,565.0832 ms**); the DB suite reported **1,231 tests across 271 suites — 1,110 passed, 120
skipped, 1 failed** (exit **1**, **817,686.5622 ms**). The single DB failure was the timing-sensitive
phase07b per-IP rate-limit window test (`skipSuccessfulRequests survives a window reset on the
per-IP bucket`, final relock `401 !== 429`); rerun alone in DB mode it passed **27/27** (exit **0**,
**66,690.5835 ms**), so it is a load-timing flake, not a coverage regression, and no source change
was made. Unit and DB modes both include the mixed files, so their totals are not additive to the
538-suite full-suite figure. The coverage tool, its tests and the earlier live audit were reviewed;
ten remaining candidates are ranked in
[`INVENTORY_AI_FOLLOWUP_ASSESSMENT.md`](INVENTORY_AI_FOLLOWUP_ASSESSMENT.md) §3. `check-docs`
reported **71 active / 48 living** and the five documentation suites passed **31/31**. No live-model
rerun, model/fallback/reasoning configuration, production data, migration, commit, push, merge or
deployment was made. Details: §27KQ and the assessment's 2026-11-21 refresh.

**Currency correction, mixed-currency comparisons and bounded FX retry (2026-11-20):** ordinary
product PATCH now refuses an actual currency change; `POST /api/products/:id/currency-correction`
requires a 3–500-character reason and literal `priceReconfirmed: true`, saves the corrected fields
and records `PRODUCT_CURRENCY_CORRECTED` with both codes. Assistant price ceilings/rankings scope to
one recorded currency, block mixed/unrecorded sets and accept an explicit ISO code; unrecorded
prices are never ranked as zero. FX lookups coalesce per pair, negative-cache failures for 30 s with
exponential backoff capped at 5 min and clear the entry on success, preserving the existing health
counters and adding `negativeCacheHits`/`coalescedRequests`. Currency unit **17 pass / 1 skipped**,
DB **8 pass / 3 skipped**; AI-45 DB **14 pass / 1 skipped**; INTEGRITY-RECOVERY **17/17**; phase04
catalog plus phase20 filter/pagination **47/47**; Phase 23/docs guards **41/41**; audit-label parity
**8/8**; server typecheck and focused ESLint pass; mobile
typecheck, focused form Jest **5/5**, audit-label Jest **4/4** and focused ESLint pass; `check-docs`
**71 active / 48 living**; `git diff --check` clean. The full server suite was not rerun. No
production data, migration, commit, push, merge or deployment was made. Details: §27KR.

**Run-out regression and live coverage audit (2026-11-20):** added Q7b, which proves a first draft
with no tool call receives the one coverage-specific re-ask and then answers from
`getProductStockCoverage`, and Q7c, which proves a second miss ships the exact `UNGROUNDED_ANSWER`
sentence; Q7 and Q8 remain unchanged. The approved six-paraphrase live run used the configured
`openai/gpt-oss-20b` primary with two fallbacks and a disposable development tenant, changed no
configuration and removed the tenant. Coverage was selected **5/6 anywhere but 0/6 first**; one
wrong-tool draft was corrected, one corrected turn still ended ungrounded, and one turn selected
coverage but stored a quantity-only answer. The harness exited **1 by design** for the 5/6 selection
result, with **0 errors** and no infinite-cover claims; the exact caveat phrase was **0/6**, while
manual reading found only **1/5 grounded answers** explicitly explaining the movement proxy. Phase
06 passed **16/16**; the complete suite was not rerun. No production data, model configuration,
commit, push, merge or deployment was touched. Details and the ranked follow-ups: §27KO.

**Deterministic stock coverage, exact-name resolution and semantic evaluation (2026-11-20):**
added a finalizer that rebuilds a successful `getProductStockCoverage` answer from the returned
quantity, window, units out, movement count, average rate and `daysOfCover`, always including the
movement-proxy caveat (or the explicit no-rate outcome for a null estimate). `getProductStockCoverage`
now accepts an exact recorded product name, scoped to the business, and refuses partial or
duplicate names with candidates rather than choosing one. Q7b/Q7c were re-read and retained; Q7d
and Q7e prove missing-estimate and missing-caveat repair. The evaluator now separates selected,
succeeded and finalized/used coverage, and judges the proxy caveat semantically: the old exact
phrase count was 0/6, while the recorded artifact's Samsung answer is correctly 1/6. The recorded
artifact matches §27KO exactly (0/6 first, 5/6 anywhere, 1 correction, 0 errors, $0.007846, 5.6–45.8
seconds); no paid evaluation was rerun. AI-118 DB **9/9**, unit **5/5**, Phase 06 **18/18**, metrics
**4/4**, focused AI-2 read-only scan, typecheck and ESLint pass. No model/fallback/reasoning/web
configuration, production data, commit, push, merge or deployment was changed. Details: §27KQ.

**Release candidate gate for AI coverage, currency, receipts and Pending Operations (2026-11-20):**
reviewed and assembled §27KJ–§27KM into PR #358. A fresh review closed a stored-retry boundary in
the mobile operation store: a retry descriptor may replay only the endpoint that belongs to its
operation, and a corrupt or tampered descriptor is refused before `apiFetch`; 24 idempotency tests
and 6 Pending Operations render tests pass. The complete server suite passed **3,312/3,312 tests
across 538 suites** with **0 failures, 0 skips and 0 cancelled** (exit 0,
`--test-concurrency=2`, 1,827,574.0981 ms); the complete mobile run passed **1,333/1,333 tests
across 114 suites** (exit 0). Server/mobile typecheck, focused ESLint, `phase-docs-fact-drift`
**9/9**, `check-docs` **71 active / 48 living** and `git diff --check` pass. No production data was
read or written, no migration or live model call was made, and no maintenance command was run in
production. The merge and Render proof are recorded in the final release report; the only release
path is PR #358 through all seven required checks. Details: §27KN.

**Currency review follow-up (2026-11-20):** added a real-database cap test proving
`unresolvedCurrencyCandidates()` returns **5,000** of **5,001** unresolved rows with `truncated:
true`; reviewed the CLI refactor, narrowed its template projection to `name`, removed unused parser
assertions and exports, and made evidence-mode-only flags fail instead of being ignored. Focused
currency, CLI, typecheck, ESLint and documentation checks pass. The complete server suite now
passed **3,314/3,314 tests across 538 suites**, with **0 failures, 0 skips and 0 cancelled**, exit
**0**, duration **1,826,533.4359 ms**; the cap case passed in **6,859.8979 ms**. The log recorded
**107** transient `MongoDB connection lost` notices and **106** reconnects, with no
`MongooseServerSelectionError` and no failed assertions. The workflow review and ranked new ideas
are in [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) §6; none is implemented.

**Run-out correction and bounded live selection evaluation (2026-11-20):** added a narrow
`asksForStockCoverage()` intent guard and one corrective re-ask, so a run-out answer cannot ship
from `getProduct`/`getInventory` alone; a second miss becomes the existing honest ungrounded
sentence. Q7 now scripts the wrong `getProduct` choice and proves the correction before the stored
answer, while Q8 keeps the null-cover no-history behaviour and the movement-proxy caveat. Added
`npm run eval:stock-coverage`, an opt-in maximum-six-paraphrase live harness on a disposable
development tenant that records first/all tool choices without changing model or CI configuration;
its `--validate-only` path passed for all six questions with no provider call. Focused results:
AI-118 unit **5 passed/1 skipped**, AI-118 DB **8 passed/1 skipped**, Phase 06 behavior **14/14**,
typecheck and focused ESLint passed. The complete server suite passed **3,311/3,311 tests across 538
suites**, with **0 failures, 0 skips and 0 cancelled** (exit 0, `--test-concurrency=2`,
1,840,452.9 ms). No live-model run, production data, migration, commit, push, merge or deployment
was performed.

**AI assistant audit and bounded run-out read (2026-11-20):** audited every read-only tool, the
turn loop, tenant/permission gates, conversation persistence and response finalizers. Fixed
`getProductsByLocation` returning archived products as current shelf stock and `getProduct`
silently preferring one identifier when two were supplied. Added `getProductStockCoverage`, which
estimates one product's days of cover from recorded `STOCK_OUT` over a bounded 7–365 day window and
explicitly labels stock-out as a movement proxy, not sales. Focused DB/unit, read-only scan, Phase
06 tool suite, typecheck, ESLint and docs guards pass. The DB-backed Phase 06 turn regression now
passes 14/14, including a coverage turn and a no-history turn. The complete server suite passed
**3,296 / 3,297 tests across 537 suites**; the one failure was PLAT-8’s child Mongo fixture timing
out, and it passed 1/1 on rerun. No production data, migration, commit, push or deployment was
touched.
Full matrix and boundaries:
[`AI_ASSISTANT_AUDIT_2026-11-20.md`](AI_ASSISTANT_AUDIT_2026-11-20.md).

**Movement receipt recovery and Pending Operations (2026-11-20):** completed the five reliability
tasks. A test-only post-commit 503 proves the same key replays one committed movement; recovery now
validates the ledger row against the receipt's kind, product, location and quantities before it
resolves attention; the scheduled pass and dry-run-first `recover:movement-receipts` command prune
only completed receipts whose matching ledger still proves the movement; the authenticated status
route returns state and a support reference only; and the mobile Pending Operations screen lists,
checks and safely retries this device's stored operations for the signed-in account without
exposing a key. The stale
transport-claim state is `UNKNOWN`, never a false "safe to retry" claim. Verification and ranked
future improvements are in §27KK; no production data, migration, commit or deployment was touched.

**Required product currency and marketplace accuracy (2026-11-20):** completed the currency
enforcement and AI-accuracy pass. Product create requires an ISO 4217 active-tender code, PATCH
cannot clear it and cannot omit it on a legacy row with no valid code, and the model keeps old
documents readable while requiring the field on new documents. The catalogue, demo/perf seeders and
evaluation seeders state `PHP`; `audit:product-currency` reports missing/invalid legacy codes
read-only, and resolution is an explicit verified PATCH. The product form uses a searchable ISO
picker (code and English name) and the API/UI labels cost and selling price separately; the
assistant carries selling price and the recorded currency only, because cost is internal;
marketplace listings carry the marketplace
country, listing currency (never guessed from a bare `$`), match evidence, original price and an
optional ECB/Frankfurter-dated conversion. Verification and residual risks are in §27KJ; no
production data, migration, commit or deployment was touched.

**Currency rate visibility and resolver operations (2026-11-20):** exposed the existing
process-local exchange-rate availability counters at `GET /api/health.exchangeRates` without making
`/ready` or `/live` depend on them; the no-fallback conversion rule is unchanged. Refactored the
resolver command into an injectable `runCli`, added a clear 5,000-row template truncation warning,
and proved template/dry-run/apply/exit behavior with 13 database-free tests. Restored the phase
record and suite citation, indexed §27KL in `CLAUDE.md`, and recorded 12 ranked follow-up ideas
without implementing them. No production data, migration, commit, push or deployment was touched.

**Currency follow-up review and AUTH-03 stabilization (2026-11-20):** confirmed `CLAUDE.md` states
**245** `.ts` modules (the count is already correct in the working tree); `phase-docs-fact-drift` passed
**9/9** and the documentation guards passed **31/31**. Made the AUTH-03 capped-session fixture TTL-safe:
the test now expires a known row, asserts the `401 SESSION_REVOKED` refusal, explicitly deletes the
TTL-eligible row and asserts cleanup, rather than racing the TTL monitor with a post-request read.
The focused suite passes **17/17** in DB mode (one unit suite skipped). The receipt review factored
the duplicate prune-item builder, stopped counting a `noop` recovery as a completion, and clarified
the CLI limit wording; the two parser-only CLI cases were folded into their apply cases, reducing
the resolver suite from 14 to **13/13** and the receipt CLI suite from 10 to **9/9** without
dropping a contract assertion. The complete server suite then passed **3,310/3,310 tests across 538
suites**, with **0 failures, 0 skips and 0 cancelled** (exit 0, `--test-concurrency=2`, 1,832,650
ms). No production data, migration, commit, push, merge or deployment was touched.

**Alert deduplication and DB-backed triage (2026-11-20):** completed the four §27KH follow-ups.
Alert issues and recovery comments carry stable hidden markers, so a retry whose response was lost
and a second scheduler host do not post the same comment twice; an unreadable issue stays pending
rather than posting blind. Triage DB reads moved into a read-only module and gained a DB-backed
test that seeds a `REQUIRES_ATTENTION` transfer and quarantine row, checks the exact evidence and
proves zero writes. Verification is in §27KH; no production data, migration, commit or deployment
was touched.

**Idempotency and movement receipts (2026-11-20):** completed the five requested hardening tasks.
Mobile idempotency buckets are account-scoped (`v3` owner digest), every bucket mutation is
serialized, and v1/v2 global records migrate per account without taking another account's keys.
Plain stock-in, stock-out and adjustment now write a unique durable receipt before stock moves;
a retry under the same key replays the stored answer, recovers the ledger row, or refuses an
unprovable outcome with `409 MOVEMENT_REQUIRES_ATTENTION`. AI streaming failures capture and show
the server's `X-Request-ID` as the shared copyable reference. `triage:integrity` now lists
attention movement receipts as well as transfer journals and quarantine rows. Verification and
residual risks are in §27KI; no production data, migration, commit or deployment was touched.

**Integrity tranche (2026-11-19):** completed the five-part hardening pass. The transfer ledger now
has a unique partial `(businessId, transferOperationId, locationId)` guard and a preflight/quarantine
migration; recovery validates existing rows, tolerates a duplicate-key race only after re-read, and
runs under a MongoDB lease shared by serving instances and the operator CLI. The three integrity
commands have a scheduler runner with per-command locks, local history and one GitHub issue per
command. The complete DB suite passed after the DEMO-2 fixture was corrected. Production migration,
task registration, commit and deployment were not performed.

**FW-07 form references and persisted operation keys (2026-11-19):** completed the FW-07 follow-up.
Form-level `Banner` and `Alert` failures now use the shared safe `requestId` helper and copyable
reference across inventory forms, settings, users/invitations, authentication, verification,
password recovery, scan, profile connect, product actions and purchase-order actions. Alert bodies
include the reference and a `Copy reference` button because native Alert text is not selectable.
Idempotency keys for ambiguous creates and stock movements now persist in SecureStore with an
in-memory fallback: a bounded `version: 2` bucket per operation kind, holding up to eight unresolved
records keyed by owner, target and a canonical payload fingerprint, each expiring after the server's
24-hour TTL. A new operation adds a record and never overwrites an earlier unresolved one; a full
bucket refuses with `PendingOperationsFullError` and the form shows the message without sending.
Existing v1 single records migrate into the bucket. Status 0, 408, every 5xx,
`IDEMPOTENT_REQUEST_IN_PROGRESS` and `RECEIVE_IN_PROGRESS` retain the key because the server may have
committed; success and definite refusals remove only the matching key. The HTTP PO receive contract
was already key-required and fingerprint-checked; a new test proves cross-tenant key isolation and
PO isolation, and the existing Phase 13 case proves an apply-then-throw retry replays the receipt
without adding stock. The currency-safe ranking was re-verified. Verification: mobile typecheck
passed; focused key-retention/store suites **21/21**; full mobile Jest **113 suites / 1,305 tests**;
mobile lint still exits 1 on the six pre-existing `react-hooks/set-state-in-effect` errors with no
new warnings; server typecheck passed; `INTEGRITY-RECOVERY.test.mjs` **16/16**; Phase 13 receiving
**17/17**; Phase 19 transfers **25/25**; Phase 04 catalog **23/23**; inventory idempotency **10/10**.
`check-docs` passed with 69 active documents and 46 cadence rows; the documentation suites passed
31/31; `git diff --check` is clean. The documented limitation is the eight-record cap and the lack of
a server-side durable receipt for plain stock-in/out/adjust: keeping the key after a 5xx is necessary
but cannot recover a commit whose transport key the server released. No server runtime source,
production data, commit or deployment changed. §27KF records the design and evidence.

**Integrity recovery, currency-safe ranking and price quality (2026-11-19):** implemented the ten
approved improvements as one change. Transfers now write a durable `stock_transfer_operations`
journal before stock moves; a boot/scheduled reaper completes both exact legs, undoes a source-only
debit, or marks `REQUIRES_ATTENTION`, and a reused transfer key with a different request is `422`.
PO receiving requires `Idempotency-Key` over HTTP and stores a canonical request fingerprint on the
claim and receipt; a complete match replays, a partial batch reports its applied lines, and a
changed request is `422`. Claims older than 10 minutes are reconciled from their stock-in
transaction. Category archiving is refused while ACTIVE products remain. Failed best-effort audit
writes produce bounded `audit_failures` rows and a read-only operator summary. `audit:price-quality`
reports missing/zero prices and missing/invalid currencies without writing. AI `findProducts` ranks
only within one recorded currency, blocks mixed known/unrecorded groups, and breaks price ties by
name then `_id`.

Verification: server `npm run typecheck` passed; `INTEGRITY-RECOVERY.test.mjs` passed **15/15**;
Phase 13 receiving **17/17**; Phase 19 transfers **25/25**; Phase 04 catalog **23/23**; the
inventory idempotency suite **10/10**. Broader `npm run test:unit` passed **2,221 tests — 2,146
passed, 75 deliberately skipped, 0 failed**; the six documentation suites passed **40/40**; and
`check-docs` passed with 69 active documents and 46 cadence rows. Mobile typecheck passed. Server
lint still exits 1 on seven pre-existing `.scratch` errors; none is in `src/` or `test/`. The operator/design reference is
[`INTEGRITY_RECOVERY.md`](INTEGRITY_RECOVERY.md); Guide 6 lists `audit:failures`,
`audit:price-quality` and `recover:integrity`; §27KE records design, limits and remaining risks
(no multi-document transaction, per-process reaper and no unique transfer-ledger index, legacy
rows without fingerprints, conservative stock-unaware currency blocking). No production data,
commit or deployment was touched.

**FW-07 mobile request reference (2026-11-19):** mobile-only implementation of the approved plan.
`ApiError.requestId` now carries the server's `X-Request-ID` after the same bounded URL-safe
validation the server applies; absent, blank, over-long, CR/LF-bearing or otherwise unsafe values
remain `null`, and network failures have no reference. `ListState` exposes a selectable
`Reference: <id>` with a copy action and a local two-second `Copied` confirmation, and `ErrorState`
renders it only for a safe value. `ListScreen` derives the id from its existing `error` prop, and
every direct `ErrorState` caller was updated, so list/detail failures gain the reference without a
per-screen change. Form-level `Alert`/`Banner` surfaces were extended in §27KF. Verification: mobile typecheck passed; the new FW-07 suite passed **10/10**; the full
mobile Jest run passed **112 suites / 1,283 tests**. The new test lint warning was fixed. The
repository-wide `npm run lint` still exits 1 on six pre-existing `react-hooks/set-state-in-effect`
errors (`history.tsx`, `inventory.tsx`, `products/index.tsx` twice, `restock.tsx`, `AiChat.tsx`);
none is introduced by FW-07. No server file, production data, configuration or deployment changed.
`check-docs` passed with 68 active documents, 45 living references in cadence and 30
invariant/register rows; the six documentation suites passed 31/31, and `git diff --check` is clean.

**Audit fixes, AI price ranking, transfer retry, receive replay and catalog integrity (2026-11-19):**
implemented the four selected audit findings. `findProducts` now ranks by recorded selling price in
the database before paging, excludes unrecorded/zero prices from rankings and price ceilings, exposes
`sellingPrice: null` for an unrecorded price, keeps `inStockOnly` through the rank and makes `up to`
inclusive. Transfers retry a duplicate-key destination write with the full upsert, so a vanished row
is re-created rather than documented by ledger rows alone. PO receives store the client idempotency
key on the claim and receipt; an apply-then-throw retry replays the durable receipt with
`replayed: true` and adds no stock. The mobile receive screen retains its key across that 5xx and
`RECEIVE_IN_PROGRESS`, so its retry is recognised. Catalog PATCH can explicitly clear fields, archived categories
are refused, catalog creates mount idempotency, and post-commit audit failures are logged instead of
returning a 500. Verification: AI-45 13/13 runnable (1 mode-skipped), Phase 19 25/25, Phase 13 17/17,
Phase 04 23/23 over the local test MongoDB; server and mobile typechecks passed. The review document
ranks ten next improvements; transfer/receiving crash recovery is assessed there and remains a
documented residual. No production data, deployment, account or permission was changed.
`check-docs` passed with **68** active documents, **45** living references in cadence and 30
invariant/register rows; the six documentation suites passed **31/31**, and server/mobile
typechecks passed. `git diff --check` is run at close-out.

**Five implementation plans, FW-04/FW-07/FW-05/reversal/supplier terms (2026-11-19):** documentation only. Added the five plans after re-reading the purchase-order model/service, mail boundary, mobile client and error state, inventory ledger/service, supplier/product models, restock service and the documentation guards. The FW-04 correction is the load-bearing finding: there is no `ISSUED` or `PARTIALLY_RECEIVED` status, a partial receipt remains `OPEN`, the mail contract has no attachments and the server has no PDF generator. The plans record the missing PDF/font dependency, the missing attachment interface, the current `maxTimeMS` gap, the transfer/PO-receipt reversal exclusions, and the blank-vs-absent PATCH problem for supplier terms. Recommended order: FW-07, reversal, supplier terms, FW-04, FW-05. `check-docs` passed with 67 active documents, 44 living references in cadence and 30 invariant/register rows; documentation tests passed 31/31 across six suites and `git diff --check` passed. No code test, database test, PDF render, email, migration, production read or deployment was run. The FW-05 p95 table remains unfilled until real samples exist. Next: FW-07.

**Console guide claim audit (2026-11-19):** audited the guide against the operator CLIs, package scripts, platform env/security configuration, role capabilities, routes and the 16 section declarations. Corrected the manual TOTP secret (no QR), `READ_ONLY`'s missing deployment access, the non-runnable developer command, the production-guard condition, the step-up scope, the lost-key order and the production commit (`3587e71`). Public health was 200, readiness 200 and `/platform/` 401 with a Basic challenge. Five unimplemented follow-ups are ranked in §27KA; documentation checks and `git diff --check` pass. No code, account, permission or deployment change.

**Console user guide, PLAT-29 (2026-11-19):** added
[`platform-console/00-user-guide.md`](platform-console/00-user-guide.md) as the beginner-facing
entry point for access, MFA/recovery, Superadmin/support/developer accounts, the 16 daily-operation
sections and security. Corrected the tenant-read-only wording, labelled the 2026-11-18 account and
production snapshots as dated rather than current, fixed the support-credential sentence and the
stale `platform.admin.manage` comment. Public health reported `f95b5e4`; no authenticated console
session, account creation, permission change or production setting was touched. Documentation
checks and the read-only production recheck pass; see §27JY.

**Compose MongoDB required check, DEV-03 (2026-11-19):** `compose-mongo` is now a
required `main` check; strict and admin enforcement remain on. `audit-access.mjs` expects
seven contexts and exits 0 with `PASS required checks`. PR template, CONTRIBUTING, source
protection, the migration runbook and Guide 20 now say seven.

**Pinned MongoDB and bounded CI jobs, DEV-04 (2026-11-19):** all three Mongo references
use `mongo:7.0.48`, and a weekly `docker-compose` Dependabot entry tracks 7.0 patches with
majors ignored. Every `ci.yml` job now has a timeout: server/mobile 20 minutes, compose 5,
WebAuthn 10 and both guards 5. PR #349 run `44459482854` passed the six CI jobs; the
compose container was healthy in about 11 s and pinged `1`. Dependabot pickup awaits its
first scheduled run.

**Workflow guard, checkout hygiene and security policy, DEV-09 (2026-11-19):** added the
dependency-free invariant guard to the required `server` job; every checkout now sets
`persist-credentials: false`; `SECURITY.md` is a concise private-reporting policy with
supported versions and scope. Local guard: 9 controls, 4 workflows, 15 action refs, 9 jobs,
2 Mongo refs, Node 24; exit 0. PR #353 run `44469309631` passed all seven required checks.

**GitHub workflow roadmap, DEV-08 (2026-11-19):** recorded six ranked, unimplemented
recommendations: workflow invariant check, checkout credential hygiene, runner pinning,
Dependabot security-update grouping, a concise `SECURITY.md`, and a scheduled WebAuthn
repeat. No tool, service or workflow was added.

**Production health and Mongo review, DEV-07 (2026-11-19):** manually dispatched
`production-health-watch-v2`; run `44466873886` succeeded with the SHA-pinned checkout and
no production-health alert open. The probe is GET-only; its only writes are GitHub issues.
Kept the native Mongo service containers because Compose would add blocking startup and
cleanup steps to both jobs and duplicate `compose-mongo`.

**Simple PR flow, DEV-06 (2026-11-19):** removed the inactive `merge_group` wiring from
both required workflows. The repository stays on the personal account; there is no merge
queue and no third-party service. Branch protection is unchanged: seven required checks,
strict up-to-date, admin enforcement, pull request required, conversation resolution, force
pushes and deletions blocked, and zero required approvals because the sole owner cannot
approve their own PR. All Actions are SHA-pinned and the repository now enforces that
policy. PR #351 run `44464908485` passed all seven checks.

**Compose MongoDB CI job, DEV-02 (2026-11-19):** `compose-mongo` boots
`compose.yaml`, waits for healthy and asserts a MongoDB ping on every PR and main push.
PR #347 run `44443515084` passed in 28 s; the container was healthy at 19 s and the ping
returned `1`. It is now a required check (§27JR); the deployed path is unchanged.

**WebAuthn invalid-attempt reliability, PLAT-28 (2026-11-19):** merged after six green
`webauthn-e2e` results — the original run at `b7e58a1` and five concurrent runs at
`9d0a505` (44441934771, 44441968598, 44441972926, 44441977632, 44441982055). The fix
stops late session responses from clearing the MFA challenge. Local E2E is still blocked
by the missing Docker/MongoDB install.

**Optional local MongoDB container, DEV-01 (2026-11-19):** added `compose.yaml` for a
loopback-only `mongo:7` and [Guide 20](guides/20-local-mongodb-with-docker.md). It is not
part of the deployed path and was not executed, because Docker is not installed on this
host.

**Dependency-review gate, DEP-02 (2026-11-19):** `.github/workflows/dependency-review.yml`
now fails a pull request that introduces a high or critical advisory in any scope. The action is
pinned to the full `v5.0.1` commit `bbc44d14a204704ccc493733616cd1e93a0321ec`. PR #342 passed the
clean run (5 s) and merged as `5a4e26a`; scratch PR #343 then failed on `lodash@4.17.20`
(GHSA-35jh-r3h4-6jhm and GHSA-r5fr-rjxr-66jc, high, run `44438250810`) and was closed without
merging. `dependency-review` is now a required `main` check beside `server`, `secret-guard`,
`attribution-guard`, `mobile` and `webauthn-e2e`; API readback confirmed all six with strict and
admin enforcement. No dependency version changed.

**Dependency advisories, DEP-01 (2026-11-18):** `server/` and `mobile/` now override
`glob` to **14.0.2**, the patched floor for GHSA-3g3m-2fjr-6pw4; both lockfiles resolve one copy.
CommonJS globbing, `rimraf` async/sync glob deletion and the Expo config smoke pass. PR #339
squash-merged as `ecbdb87` and Render deployed it; #14/#16 closed. `picomatch` #25 remains at
the latest 4.0.7 with no published fix; it is confined to Expo/Metro/Jest/ESLint build and test
tooling, no application module imports it and no user-supplied glob reaches it. It is accepted
as residual risk under D-16. A read-only `picomatch (advisory)` row now lives in
`scripts/check-upgrade-watches.mjs`; it reports `DEFERRED` at 4.0.7 and will turn `READY`
only when a release above 4.0.7 exists and the installed `@expo/cli` range admits it.

**Console delivery merged and deployed, PLAT-20–27 (2026-11-18):** PR #336
squash-merged as `e7ce455` after CI passed all five required checks (`server`
**3,161/3,161** across 508 suites, `webauthn-e2e`, `mobile`, `secret-guard`,
`attribution-guard`). Render deployed `e7ce455`; dependency PR #318 then squash-merged
as `74e4b87` and deployed. `/api/health` reports `74e4b87` with `status: ok`,
`db: connected` and **0** `serverErrors`, readiness is 200, `/platform/` and
`/api/platform/status` remain 401, and the destructive-route preflight is 204 with
credentials and `x-platform-step-up`. No authenticated browser proof was made after the
deploys.

**Audited CLI creation and bounded outer-gate state, PLAT-26/PLAT-25 (2026-11-18,
code and tests only):** the operator CLI now requires an operator identity and writes
exactly one `platform.admin.created` audit event with source, target and optional grant;
a duplicate/failed creation writes no success event. The outer gate also stops creating
per-source buckets and audit rows once its global failure cap is reached, and clears its
map when the window resets. Address verification/activation is not implemented. No
deployment, merge or credential change.
**Outer-gate failure bounding, PLAT-25 (2026-11-18, code and tests only):** the shared
outer access gate now returns 429 after repeated wrong keys, keeps a valid key working,
and writes one sampled `platform.access.gate_denied` audit event per source per window
without key material. No deployment, merge or production configuration change.
**Dedicated console documentation, PLAT-24 (2026-11-18, documentation only):** the eight
console documents moved to `docs/platform-console/` with numbered names and an index; the
root docs map and checker now treat the folder as one active set. Corrected tenant-disable
session behavior, TOTP-versus-WebAuthn wording and the 58-vs-0 5xx explanation. No code,
deployment, account or credential change. Docs: **63 active documents / 41 living
references**.
**Owner/CEO account, credential and access guide, PLAT-23 (2026-11-18, documentation only):**
added `PLATFORM_ACCOUNT_CREDENTIAL_AND_ACCESS_GUIDE.md` as the practical companion to the
PLAT-21 assessment. It covers the four platform roles and exact console-section access;
tenant role permissions; platform CLI creation, disable/enable/delete and the absence of a
role-change route; tenant registration, invitation, direct creation, disable-only member
management and self-deletion; every platform, tenant and server credential with purpose,
storage, regeneration and revocation; TOTP, recovery codes, WebAuthn, email codes, reset
tokens and mechanisms that do not exist; normal access, failure diagnosis and break-glass;
and an owner checklist, cadence and incident response. Current production gaps: one
SUPERADMIN, TOTP, 0 WebAuthn keys, 7 unused recovery codes and a stale local recovery file.
No deployment, account creation, credential rotation or production write was made. Docs:
**62 active documents / 40 living references**.

**Additive security roadmap and PR #336 CI, PLAT-22 (2026-11-18, recommendations only):**
PR #336 at `6f61e11` is CLEAN: `server`, `mobile`, `secret-guard`, `attribution-guard` and
`webauthn-e2e` all pass. The first `webauthn-e2e` attempt failed in the third password
step with `VALIDATION_ERROR`; the same script passed locally and on a rerun of the failed
job. No code changed and no merge occurred. Added
`PLATFORM_SECURITY_IMPROVEMENTS_BEYOND_PLAT21.md` with seven additive controls not owned
by the existing SEC/CI/TS/NX/NY/NZ records: NS-01 password-breach screening, NS-03
versioned platform key rotation, NS-02 audited/address-verified operator CLI, NS-04
platform session inventory, NS-07 AI web-egress boundary, NS-05 outer-gate
anti-automation and NS-06 platform factor rotation. Recommended first: NS-02, NS-05 and
NS-01, then NS-03. Docs: **61 active documents / 39 living references**.

**Console status assessment and role/account guide, PLAT-21 (2026-11-18, documentation and
read-only production reads):** added
`PLATFORM_CONSOLE_STATUS_AND_ACCOUNT_GUIDE.md` with the current feature status, a measured
production snapshot, AI monitoring accuracy, platform/tenant authentication and
account-creation steps for every role. Read-only production at 06:37 UTC found 6 active
businesses, 11 accounts (9 active), 86 AI turns in 7 days (78 ok / 4 degraded / 4 failed;
36 free / 50 paid; 4 failovers; p95 22.7 s), 0 durable 5xx events, and 1 ACTIVE SUPERADMIN
with TOTP, 0 WebAuthn keys and 7 unused recovery codes. `/api/health` still reported 58
process server errors while the durable store held 0 — the pre-deploy #336 gap, not a new
regression. No deployment, account creation, tenant write or recovery rotation was
performed. Docs checks: **60 active documents / 38 living references**; focused docs suites
**32/32**.

**Atomic SUPERADMIN guard and monitoring restoration, PLAT-20 (2026-11-18, code and documentation):**
the lifecycle service now leases only a disable or delete; enabling is lock-free. The PLAT-8 fixture
proves ten concurrent disables commit one, a delete/disable race leaves one active, an enable succeeds
under a live lease and a stale lease is taken over. `serverErrors` excludes only the monitoring-only
`/api/health/integrity` 503; readiness 503s remain counted. The heartbeat writer now resolves
`server/.env` from its own path and the PowerShell wrapper no longer treats native stderr as fatal;
the registered task returned 0 and the endpoint answered 200. Full server suite **3,150/3,150**; no
deployment. Recovery-code rotation and WebAuthn registration remain owner actions.

**AI-118 inspection and NZ-01–NZ-07 roadmap, PLAT-19 (2026-11-17, docs-only):** inspected the two
pre-existing AI-118 working-tree files without changing them. The diff adds a
`filteredOutOfStockRead` flag in `ai.service.ts` so a successful `filterPreviousResults` read that
explicitly asked for out-of-stock rows satisfies the grounded-stock guard, and adds Q1b to
`phase06-ai-behavior.test.mjs`; the focused suite passed **12/12**, `tsc` exited 0, ESLint on both
files exited 0, and `git diff --check` was clean. No AI-118 file was reset, stashed, committed or
modified. The recommended clean-tree path remains a dedicated AI-118 branch/PR with explicit
approval; local `main` therefore still carries those two modifications. Added
[`PLATFORM_NEXT_IMPROVEMENTS_BEYOND_NY07.md`](PLATFORM_NEXT_IMPROVEMENTS_BEYOND_NY07.md) with
NZ-01–NZ-07: CodeQL (25/30), dependency review (23), deploy rollback drill (22), workflow audit (22),
Android manifest privacy (21), privacy-policy drift (19) and App Check (18). No implementation,
notification, alert, rollback drill, database operation, deployment or paid service was performed.
Docs checks: **59 active documents / 37 living references**; focused docs suites **31/31**;
`git diff --check` clean. The two-contact evidence remains **NOT RUN / PENDING** and alerts remain
inactive.

**RD-01 fact-check, NX-01 design and NY-01–NY-06, PLAT-18 (2026-11-17, docs-only):** checked the
dependency outage matrix against the current source and focused tests. Four corrections: invitation
delivery failure is **502 `INVITATION_MAIL_FAILED`** with the row withdrawn (disabled transport is
**503 `INVITATION_MAIL_NOT_CONFIGURED`**); Firebase terminal rejection is **401** only on the public
exchange/registration path and **400** on authenticated renewal, link, credentials-change, deletion
and verification; `MAIL_UNAVAILABLE` is internal and each flow remaps or hides it; and
`bufferTimeoutMS = 1500` is the buffering bound, not a universal deadline. The matrix now records
provider-timeout vs turn-deadline and the authenticated-vs-public dependency order. Created the
NX-01 design with S1–S4 classification, approved log appearances, nine code findings (the deliberate
Firebase uid logging decision, platform-audit query/metadata, tenant-audit `Mixed` metadata, raw
`err.message` paths, AI body-prefix heuristic, missing no-store outside `/api/auth`, no cross-sink
canary, undocumented approved PII, support-ticket free text), C1–C14 canary and acceptance checks. Created six new
free-first recommendations beyond NX-07: NY-01 provider data-handling attestation (26/30), NY-02
release-artifact secret/PII scan (24), NY-03 runbook ownership/freshness (24), NY-04 TTL
effectiveness (22), NY-05 audit tamper-evidence (20) and NY-06 external-link freshness (18). No
implementation, notification, alert, production fault injection, database operation, deployment or
paid service was created. Docs checks: **58 active documents / 36 living references**; focused docs
suites **31/31**. The two-contact evidence remains **NOT RUN / PENDING** and alerts remain inactive.

**Checklist restoration, path-safe renderer, RD-01 plan and NX-01–NX-07, PLAT-17 (2026-11-17,
docs/tooling only):** removed the printing instruction from the security checklist and rebuilt the
PDF at exactly one page; made the Windows renderer quote repository and `TEMP` paths correctly, then
proved a full run from a path containing spaces; added the MongoDB/Firebase/Brevo/AI outage matrix
and D1–D9 local drill plan; and ranked NX-01–NX-07 beyond RD-06 (sensitive-data/log canary 27/30,
remaining-write idempotency 26, cross-tenant route matrix 25, emergency switches 24, incident
tabletop 23, dependency rollback 22, header drift 21). No implementation, notification, alert,
production fault injection or paid service was created. Docs checks: **56 active documents / 34
living references**; focused docs suites **31/31**. The two-contact evidence remains **NOT RUN /
PENDING** and alerts remain inactive.

**TS-01 plan, reproducible renderer and next improvement tranche, PLAT-16 (2026-11-17, docs/tooling
only):** added the planning-only tenant security notification plan (explicit events, server-derived
recipients, privacy, dedupe/rate limits, Brevo failure behaviour and acceptance checks) and
`scripts/render-notification-checklist.mjs`, which uses pinned Markdown, Chrome and `pdftotext` and
refuses to replace the PDF unless it is exactly one page with all required fields. The renderer passed
and regenerated the PDF. Added RD-01–RD-06 beyond TS-06/IA-45: dependency outage matrix (26/30),
security review gate (25), notification outbox (24), tenant fairness budgets (22), config drift (22)
and command verification (21). No implementation, notification, alert, production change or paid
service was created. Docs checks: **54 active documents / 32 living references**; focused docs suites
**31/31**; the renderer exited 0 and wrote the PDF after verifying **exactly 1 page**. The two-contact
evidence remains **NOT RUN / PENDING** and alerts remain inactive.

**One-page PDF verification and tenant security review, PLAT-15 (2026-11-17, docs-only):**
rendered the checklist through Chrome at Letter size and verified with `pdftotext` that the PDF is
**exactly one page**, contains every required field and has **0 replacement characters**; the rendered
PDF is checked in beside the Markdown. Added
[`PLATFORM_SECURITY_IMPROVEMENTS_BEYOND_IA45.md`](PLATFORM_SECURITY_IMPROVEMENTS_BEYOND_IA45.md),
which ranks six tenant-facing improvements beyond IA-45: TS-01 security notifications (27/30), TS-02
access recertification (25/30), TS-03 AI isolation canary (23/30), TS-04 posture scorecard (23/30),
TS-05 tenant MFA (22/30, free-path gate) and TS-06 mail anti-spoofing (19/30, domain gate). No
notification, alert, implementation, DNS change, deployment or paid service was created. Docs checks:
**51 active documents / 29 living references**; focused docs suites **31/31**. The PDF remains a
one-page verification artifact, not proof that a notification was sent; alerts remain inactive.

**Printable two-contact test checklist, PLAT-14 (2026-11-17, docs-only):** added
[`PLATFORM_SECURITY_NOTIFICATION_TEST_CHECKLIST.md`](PLATFORM_SECURITY_NOTIFICATION_TEST_CHECKLIST.md),
a one-page owner form for the test ID, UTC send/received timestamps for both contacts, confirmation
methods, Cucumber's written acknowledgement, evidence redaction and the final activation gate. Every
field is blank; the checklist includes a STOP rule for a failed delivery. The evidence record links
to it, and `docs/README.md` indexes it with a 90-day cadence. Rendered it to
`PLATFORM_SECURITY_NOTIFICATION_TEST_CHECKLIST.pdf` with Chrome at Letter size: `pdftotext` reports
**exactly 1 page**, all required fields are present and **0 replacement characters** remain. No
notification, acknowledgement, timestamp, alert activation, production change or paid service was
created. Docs checks: **50 active documents / 28 living references**; focused docs suites **31/31**.
The checklist remains blank and pending; security alerts remain inactive.

**Two-contact test procedure and fourth ranking, PLAT-13 (2026-11-17, docs-only):** added the
ten-step owner-run test procedure to
[`PLATFORM_SECURITY_NOTIFICATION_EVIDENCE.md`](PLATFORM_SECURITY_NOTIFICATION_EVIDENCE.md): existing
free channels only, no secrets or tenant data, both contacts must confirm receipt and Cucumber must
acknowledge the duty, and a failed delivery stops activation. No message was sent. Added IA-42–IA-45
(business ownership transfer 22/35, large-adjustment approval 21/35, owner activity log 21/35 and
scheduled inventory digest 21/35) and reconciled the ranking to **27 rows** with joint ranks. No alert,
notification, Firebase project, drill, database operation, deployment, domain or paid service was
created; production remains `e218bb0`. Docs checks: **49 active documents / 27 living references**;
focused docs suites **31/31**; the ranking script verified all 27 rows, score sums and joint ranks.
The two-contact test remains **PENDING** and security alerts remain inactive.

**Contact wording, joint ranks, notification evidence and third ranking, PLAT-12 (2026-11-17,
docs-only):** corrected the contact wording to say the backup details were deliberately not copied
into the repository, commits, issues, or pull requests, and remain in the owner's private record.
Reconciled the improvement ranking into one **23-row table with joint ranks**; IA-31 now shares rank 4
(21/35), not a separate sixth place. Added
[`PLATFORM_SECURITY_NOTIFICATION_EVIDENCE.md`](PLATFORM_SECURITY_NOTIFICATION_EVIDENCE.md) with every
delivery field **PENDING** — no test has been sent and no alert is active. Added IA-38–IA-41: minimum
supported app version, tenant data export, provider readiness probe and redacted support diagnostics.
No alert, notification, Firebase project, drill, database operation, deployment, domain or paid
service was created; production remains `e218bb0`. Docs checks: **49 active documents / 27 living
references**; focused docs suites **31/31**; the separate ranking script verified all 23 rows, joint
ranks and score sums. The two-contact test remains **PENDING** and security alerts remain inactive.

**Backup contact, Firebase-plan review and second ranking, PLAT-11 (2026-11-17, docs-only):**
recorded **Cucumber** as backup security contact/reviewer in
[`PLATFORM_SECURITY_CONTACTS.md`](PLATFORM_SECURITY_CONTACTS.md). The actual email/phone remain only
in the owner's private record; they are not in the repo, commit, issue or chat. **Security alerts
remain inactive** pending Cucumber's acknowledgement and a test notification to both contacts.
Corrected the Firebase plan's project-deletion window (30-day owner restore, then permanent), key-
revocation cache timing, emulator statement and network-failure simulation (no host-wide
firewall/DNS/proxy changes). Added IA-34–IA-37 to
[`INVENTORY_AI_MULTI_CRITERIA_RANKING.md`](INVENTORY_AI_MULTI_CRITERIA_RANKING.md): API contract
drift, recovery/rotation freshness, incident communication templates and query-plan/index watch. No
alert, Firebase project, drill, database operation, deployment, domain or paid service was created;
production remains `e218bb0`. Docs checks: **48 active documents / 26 living references**; `git diff
--check` clean; focused docs suites **31/31**. Security alerts remain inactive pending the two-contact
test.

**Security contacts, Firebase recovery and multi-criteria ranking, PLAT-10 (2026-11-17, docs-only):**
added [`PLATFORM_SECURITY_CONTACTS.md`](PLATFORM_SECURITY_CONTACTS.md), recording `nreffejzxc` as
primary and the backup as **UNASSIGNED**; **security alerts remain inactive** until a named backup
accepts and a test notification succeeds. Added
[`PLATFORM_FIREBASE_RECOVERY_DRILL_PLAN.md`](PLATFORM_FIREBASE_RECOVERY_DRILL_PLAN.md), an isolated
free Firebase Spark/local-API/disposable-database drill with transient-vs-terminal expectations,
recovery procedures, evidence, stop conditions and 14 acceptance tests. Added
[`INVENTORY_AI_MULTI_CRITERIA_RANKING.md`](INVENTORY_AI_MULTI_CRITERIA_RANKING.md), an equal-weight
seven-criterion ranking of IA-19–IA-29 plus IA-30–IA-33. No alert, mailbox, Firebase project,
credential, database operation, deployment, domain or paid service was created; production remains
`e218bb0`. Docs checks: **48 active documents / 26 living references**; `git diff --check` clean; the
five focused docs suites passed **31/31**. No Firebase project, database operation, application suite
or deployment was performed. The backup contact remains **UNASSIGNED**, so security alerts remain
inactive.

**Free-first planning package, PLAT-9 (2026-11-17, docs-only):** added the conditional Cloudflare
Access migration plan with a zero-spend/domain gate and 18 acceptance tests
([`PLATFORM_CLOUDFLARE_ACCESS_IMPLEMENTATION_PLAN.md`](PLATFORM_CLOUDFLARE_ACCESS_IMPLEMENTATION_PLAN.md)),
the alert-owner decision sheet with free channels and explicit "backup unassigned" activation gates
([`PLATFORM_SECURITY_ALERT_DECISION_SHEET.md`](PLATFORM_SECURITY_ALERT_DECISION_SHEET.md)),
the disposable-database restore drill with RPO/RTO, index-gap finding, free secret escrow and stop
conditions ([`PLATFORM_DATABASE_RESTORE_DRILL_PLAN.md`](PLATFORM_DATABASE_RESTORE_DRILL_PLAN.md)),
and the additive IA-19–IA-29 free-first follow-up shortlist
([`INVENTORY_AI_FOLLOWUP_ASSESSMENT.md`](INVENTORY_AI_FOLLOWUP_ASSESSMENT.md)), with roadmap record
§27IT and map/index links. **No code, domain, Cloudflare/Render/Atlas setting, database operation,
deployment or paid service changed;** production remains `e218bb0`. The package defers Cloudflare
Access unless a controlled domain already exists, uses only free alert channels and local/separate
free restore targets, and records that the current backup is data-only (indexes/collection options
are not captured). Docs checks: **45 active documents / 23 living references**; `git diff --check`
clean; the five focused docs suites passed **31/31**. No database operation, application suite or
deployment was performed.

**PLAT-8 merge evidence (2026-11-17, `400cf45`):** PR #322 passed all five required checks —
`server` (2m44s), `webauthn-e2e` (1m5s), `mobile` (1m15s), `secret-guard` (8s) and
`attribution-guard` (9s) — and squash-merged as `400cf45`. A first PR (#321) was closed because its
commit included a forbidden AI footer; it was replaced with the same documentation tree on a clean
owner-only commit, without a force-push or history rewrite. A read-only `/api/health` check after
the merge still reported `status: ok`, `db: connected`, `environment: production` and commit
`e218bb0`; the `[skip render]` docs merge did not deploy or change production. The two pre-existing
AI-118 files remain unstaged.

**Planning assessment only, PLAT-8 (2026-11-17, docs-only):** wrote the access-layer decision brief
([05 — Access layer](./platform-console/05-access-layer.md)), the platform security
alert catalogue/ownership plan ([06 — Security monitoring](./platform-console/06-security-monitoring.md))
and the 18-item whole-product ranking ([`INVENTORY_AI_IMPROVEMENT_ASSESSMENT.md`](INVENTORY_AI_IMPROVEMENT_ASSESSMENT.md)),
with a roadmap record §27IS and links from `docs/README.md`, `CLAUDE.md`, the console/security
roadmaps and `MONITORING.md`. **No code, configuration, deployment or production state changed;**
production remains `e218bb0`. The access research finds Cloudflare Access is the best low-cost
candidate but needs a custom domain and origin JWT validation, Tailscale Personal is non-commercial,
and Render web-service IP rules need Scale ($499/month plus compute). The monitoring plan names
thresholds and role owners but no channel is live; the outer gate remains unaudited, while CSRF
refusals are already audited as `platform.access.denied` with a bounded reason. The
whole-product ranking puts access, alerting, audit durability, restore/secret escrow, AI cost/model
health and step-up/dual control first. Docs checks: `node scripts/check-docs.mjs` **41 active
documents / 19 living references**, `git diff --check` clean, and the five focused docs suites
passed **31/31** (links, fact drift, invariant register, route inventory, section integrity). No
application suite was run because this is documentation only. No implementation is authorized by
this entry.

**Platform Operations recovery and outer gate live, PLAT-7 (2026-11-17, `e218bb0`):** PR #317
squash-merged as `e218bb0` after the route-inventory parser was made middleware-aware and a
stale-sign-in race in the WebAuthn E2E was removed. CI run `43961123024` passed all five jobs:
`server` (2 m 56 s; **3,146 tests / 505 suites, 3,146 passed, 0 failed, 0 skipped**),
`webauthn-e2e` (50 s), `mobile`, `attribution-guard` and `secret-guard`. Render auto-deployed
`e218bb0`; `/api/health` reports production, `db: connected`, that commit. Production proof:
anonymous `/platform/` and `/api/platform/status` 401 `PLATFORM_ACCESS_REQUIRED` with a Basic
challenge and `no-store`; Basic shell 200 with strict CSP; wrong key 401; correct key without a
session 401 `PLATFORM_AUTH_REQUIRED`. Password + TOTP and a real browser rendered the dashboard
(16 sections) and signed out with no console errors. The administrator began at 0 recovery codes,
generated 10 with the recovery-code endpoint, saved them to the ignored offline file, and a later
production recovery-code login returned 200 with 9 remaining; logout 200 and the old cookie 401.
The guarded break-glass CLI reset a disposable test administrator locally (old password refused,
new password accepted, all factors cleared, zero sessions). `main` branch protection now requires
`secret-guard`, `attribution-guard`, `server`, `mobile` and `webauthn-e2e`, with strict and
enforce-admins; a temporary PR (#319) with a deliberately failing `webauthn-e2e` and passing other
checks reported `mergeStateStatus: BLOCKED` and GitHub refused the merge. PR #319 was closed without
merging and its branch deleted. The ranked long-term roadmap remains recommendations-only in
`docs/platform-console/03-console-improvements.md`; no roadmap item was implemented. Residual gates: Render
free has no edge IP allowlist (PR-03 remains partial), audit retention/least privilege (PR-09) and
named security sign-off (PR-15) remain open. The two pre-existing AI-118 working-tree files were not
staged.

**Platform Operations console live, PLAT-6 (2026-11-16, `56e8c27`):** the INTERNAL console is deployed at
`https://ai-inventory-l1mi.onrender.com/platform` on the existing Render API service, with no new
paid service. PR #315 passed all five observed CI jobs (`server`, `mobile`, `webauthn-e2e`,
`attribution-guard`, `secret-guard`) and squash-merged as `56e8c27`; Render auto-deployed that
commit and `/api/health` reports `status: ok`, `db: connected`, `environment: production`. Production
browser proof completed password + TOTP, rendered the dashboard and signed out with no console
errors. The API smoke observed 200 for status/operations/deployments/tickets, the exact cookie
flags, a 204 preflight from the exact origin, a 403 for a foreign Origin, 200 logout and 401 on the
old cookie; no tenant row was read or written. Full server suite: **3,143 passed / 0 failed / 0
skipped / 503 suites**, exit 0 (663 s). The deployment is internal and the residual gates stay open: network
isolation (PR-03), forced recovery ceremony/break-glass drill (PR-06), audit retention/least
privilege (PR-09) and named security sign-off (PR-15). The local browser smoke left the production
administrator enrolled in TOTP; the bootstrap credential file is ignored and was not printed.

**Internal Platform Operations, PLAT-1 (2026-11-16, committed in `d02a549`; not deployed):** the customer-facing OPS-7 draft was removed before commit — `GET /api/operations`, `operations.view`, the mobile Operations tile/screen, stack entry, API helper and RBAC-mirror entry are gone. In their place is a separate `/api/platform` plane: `platform_admins` with no businessId or tenant role, `platform_admin_sessions` with a 15-minute idle timeout and 8-hour absolute cap, a distinct `PLATFORM_ADMIN_JWT_SECRET` with fixed issuer/audience, and platform-only capabilities. `GET /api/platform/operations` returns cross-tenant aggregate service, AI, feedback, usage and 5xx data with no tenant selector and no PII. `ops_error_events` and `ops_feature_usage` are preserved with their 90-day TTLs and tenant teardown; the `operations` feature key was removed and `/api/ai/metrics` counts as `ai`. The focused PLAT-1 suite passed **14 tests with its two unit suites mode-skipped in db mode**; phase 23 **21/21** (32/32 with the route-inventory guard), runtime matrix **10/10**, route inventory **96 routes / 56 gated / 17 authenticated / 23 public / 0 role-gated**, tenant teardown **8/8**, server `tsc`; mobile Jest **111 suites / 1,273 tests**; full server unit suite **2,125 pass / 69 skipped / 0 failed** (439 suites); docs guards **31/31** and `scripts/check-docs.mjs` **35 active documents**. Committed in `d02a549`; no deploy, OTA, device run or production exposure was performed. There is no operator UI, dedicated admin origin, WebAuthn/TOTP, platform audit log or support grant at PLAT-1; a password-only platform login was a release gate, not the final design.

**Platform Operations console, MFA and audit, PLAT-2/PLAT-3 (2026-11-16, committed and browser-verified; not deployed):** the three approved layers are implemented. A dedicated static console (`cd server && npm run platform-console`, `http://localhost:4100`) uses an HttpOnly `platform_session` cookie plus a readable `platform_csrf` cookie and requires both the exact `PLATFORM_CONSOLE_ORIGIN` and a matching `X-Platform-CSRF` header; Bearer API clients are unchanged. Its CSP is `default-src 'none'`, same-origin script/style, API-origin-only `connect-src`, `frame-ancestors 'none'`, with no inline script, style or handler. Platform login is password + **mandatory** TOTP (WebAuthn as an enrolled alternative); a password alone returns only a challenge. TOTP secrets and WebAuthn public keys are AES-256-GCM encrypted under `PLATFORM_MFA_ENCRYPTION_KEY`, codes are single-use, WebAuthn registration exists only inside an authenticated session, and a WebAuthn login challenge is stored as a hash and consumed atomically with the counter so an assertion cannot be replayed. `platform_audit_events` records login failure, MFA/WebAuthn changes, capability denials, operations/audit reads, renewal and logout, and its model refuses update/replace/delete/save-existing with no TTL; SECURITY and SUPERADMIN alone hold `platform.audit.read`. Route inventory is **105 / 57 gated / 20 authenticated / 28 public / 0 role-gated**. `PLAT2` **9/9**, `PLAT3` **8/8 with one unit suite mode-skipped in db mode**, `OPS7` **14/0 with two unit suites mode-skipped**, phase 23 **32/32** and the route-inventory guard pass; server `tsc` passes. Committed in `d02a549`, followed by the CORS-contract fix and browser-E2E support; no deployment, OTA or public exposure was performed. The first full server run found that the new fixed CORS `allowedHeaders` list changed the established preflight response; removing it restored reflection and `phase07c-http-security.test.mjs`. The final full server suite passed **3,121/3,121, 499 suites, 0 failures, 0 skipped**. `npm run test:webauthn-e2e` then passed against headless Chrome with a CDP virtual authenticator: TOTP enrollment, security-key registration, security-key login, replay refusal (`PLATFORM_WEBAUTHN_INVALID`) and a tampered assertion refused with no session; the disposable administrator and its audit rows were removed. That run also caught and fixed the console's missing `/api/platform` fetch base, now asserted by `PLAT2` (9/9). An external dedicated identity project remains unverified; support grants and tenant-detail reads remain open gates.

**Platform Operations review and CI browser proof, PLAT-4 (2026-11-16; committed locally, not pushed):** the fresh review is `40f2758` and touches only platform files. It removes dead helpers, gates the console CORS origin on a configured platform plane, requires `PLATFORM_CONSOLE_ORIGIN` in production and makes the WebAuthn E2E cleanup fail closed; the AI-118 files remain excluded. `.github/workflows/ci.yml` now has a `webauthn-e2e` job with a disposable MongoDB, headless Chrome and the existing virtual-authenticator script. The pre-exposure checklist is `docs/platform-console/04-production-readiness.md`; the P0–P2 future list is `docs/platform-console/07-security-recommendations.md`. Focused checks pass: PLAT2 **9/9**, PLAT3 **12/12**, phase07c **17/17**, local E2E, `tsc`, ESLint and `git diff --check`. The CI job and full suite were not rerun/observed; no push, deploy or OTA was made. The console remains **not ready to expose** until the readiness checklist's P0 items close.

**Platform Operations recovery and lifecycle, PLAT-5 (2026-11-16; committed locally, not pushed):** one-time recovery codes (10, hashed, single-use, generated only after the current password), a durable account-scoped MFA lock (five failures in 15 minutes locks verification for 15 minutes across IPs), self-service password change with every-session revocation, and SUPERADMIN list/disable/enable/delete/WebAuthn-key-removal routes with self and last-SUPERADMIN guards. Non-loopback origins must be bare HTTPS origins, and a missing `NODE_ENV` can no longer downgrade the session cookie to non-Secure. `PLAT2` **10/10**, `PLAT3` **13/13**, `PLAT4` **13/13** (including a separate WebAuthn-failure lock test), focused platform **36/36**, Phase 23 **21/21**, browser E2E pass, and the full server suite **3,135/3,135 across 501 suites (0 failed, 0 skipped, 0 todo)**; the later test-only WebAuthn-lock addition was verified separately in `PLAT4` **13/13**. Route inventory is **112 routes / 61 gated / 22 authenticated / 29 public / 0 role-gated**; docs guards show **38 active documents** and **16 living references**. No push, deploy, OTA, public exposure, tenant-detail read or support grant was made.

**Feedback conversation preview, AI-117 (2026-11-16, deployed and device-verified; one finding):** the OWNER/ADMIN review
queue gained **View conversation**. `GET /api/ai/feedback/:id/conversation` returns the complete
reported answer, six USER/ASSISTANT messages on each side and `omittedBefore`/`omittedAfter`; it
is business-scoped, requires `ai.metrics.view`, returns no email or product id, and answers `404`
to another tenant. The preview screen shows the report context, labels the reported answer and can
mark the report reviewed or reopen it. Focused checks pass: AI-117 server **4/4**, feedback review
**4/4**, preview **3/3**, both typechecks, targeted ESLint, route inventory **11/11** and the docs
map guard. The full server unit suite passed **2,118 / 67 skipped / 0 failed** (435 suites); the
full mobile Jest run passed **111 suites / 1,273 tests**. PR #312 merged as `13fb3f8`; production
serves that commit with `status: ok` / `db: connected` / **0** `5xx`, and an unauthenticated
feedback request answers **401**. OTA group `a6c66e94-8672-4308-a817-1ca679a283b6` (Android
`01a1e151-8a83-7213-94a5-c2382069afbe`, runtime 1.0.2) applied on the OPPO. OWNER read the
complete 19-line reported answer in the preview and marked it Reviewed; MANAGER and STAFF were
both denied the queue on the installed app; follow-ups narrowed 19 low-stock products to **10** at
Shop Front and **6** out of stock. The out-of-stock card also printed “I could not read that from
your records just now” beside the correct six zero-quantity rows; that contradiction is an open
text finding. Temporary accounts were disabled. Evidence:
[`ai117-2026-11-16`](evidence/ai117-2026-11-16/README.md); the record is §27II.

**Feedback, follow-up context and answer freshness, AI-115/AI-116 (2026-11-16, in progress):** the
assistant footer now rates an answer UP or DOWN. DOWN requires one of four reasons and accepts a
bounded note; a changed rating updates the same row. OWNER and ADMIN review a business-scoped queue
with bounded excerpts and an OPEN/REVIEWED toggle through `ai.metrics.view`; MANAGER and STAFF do
not see the entry. The previous answer now leaves a bounded product-id set, and an explicit
referent such as “which of those” offers `filterPreviousResults`, which re-reads current stock for
exactly those ids with the new category/location/stock filter. A new question never inherits the
old scope; no cached quantity is used. The first provider call of a recognised follow-up names
`filterPreviousResults` as its required tool, because an on-device probe found the model answering
“no such category” without reading the previous set; a filtered read is also counted as
`Inventory records` and can seed the next follow-up. Every new answer also stores retrieval time, tools, source
classes, product count, total and filters, rendered as one freshness line with **Inspect**; an
answer that read nothing says `No data read`. Focused tests pass: AI-115 server **3/3**, footer
**7/7** and review **3/3**; AI-116 pure **6/6**, DB **3/3** and mobile **4/4**. The full server unit suite passed
**2,118 / 66 skipped / 0 failed** (434 suites), the full mobile Jest run passed **110 suites /
1,268 tests**, the documentation guards passed **25/25**, and both typechecks and targeted ESLint
pass. Production serves the fix at `9f81e34` with `status: ok` and `db: connected`; EAS OTA
`06d16237-ee08-4c41-9419-b4760f54a918` puts the mobile UI on the OPPO at `1.0.2`. On the phone, a
19-product answer showed its freshness and Inspect detail, an UP rating was changed to DOWN with
`Incorrect data` and a note, the OWNER queue showed it and marked it reviewed (`Open 0`, `Bad 1`),
and “which of those are in Keyboards and Mice?” narrowed the fresh 19 to **9** with `Filtered
previous results`. The first device pass answered that follow-up without reading its set; that gap
is the forced-tool fix above, and the passing repeat is
[evidence](evidence/ai115-ai116-2026-11-16/README.md). Records §27IG/§27IH.

**Deterministic complete restock list, AI-114 (2026-11-16):** a complete `getReorderNeededProducts`
or `getLowStockProducts` read is now rendered by the server instead of being retyped by the
model. The answer states the total, the whole-set unit gap when present, and one line per product
with SKU, availability, minimum and gap; it can rescue an `OUTPUT_LIMIT` turn when the rows are
complete. Partial, duplicated, malformed or oversized sets keep the existing qualification path.
The structured list is suppressed when the answer itself carries every row, while its screen
links survive. Server typecheck, focused suites **70/70**, full unit suite **2,111 / 64 skipped / 0
failed**, targeted ESLint and both module-graph checks pass. PR #307 passed all four CI jobs and
merged as `e5c1c1d`; Render serves it with `status: ok` and 0 `5xx`. On the production OPPO app,
“List every product that needs restocking” returned **19 products / 721 units**, items 1–19 with
no reasoning or duplicate list; Copy Answer pasted all 19 items. The filtered list returned **9
products / 272 units**, items 1–9, with Open Restock preserved. The dev client loaded on the phone
but could not sign in locally (no auth request reached the server); the DB-free tests and the
production app supplied the end-to-end proof. The complete record is §27IF.

**AI answer actions and deterministic answers, PR #304 (2026-11-15–16):** AI-111–AI-113 are
**merged, deployed and device-verified**. PR #304 merged as `af366c1` after CI run `43748694544`
passed all four jobs; OTA group `9d759ee5-82c5-4fbe-afe0-3a0ea2c44f6c` published from that commit
on runtime `1.0.2`. The assistant copies the complete stored answer as plain text, renders product
links only from server-issued ids, and attaches filter-preserving screen links plus a bounded
“Show next 5” page to list answers. A new read-only `getHighestStockProducts` tool ranks products
by availability, and `getReorderNeededProducts` returns the whole-set `totalUnitsBelowMinimum` so
a unit-shortfall question is no longer answered by adding page rows. Server typecheck, mobile
typecheck, the server unit suite (**2,108 pass / 64 skipped / 0 fail**), the focused AI-110–AI-113
suites (**21/21**), the AI-2 read-only scan and the full mobile Jest run (**107 suites / 1,252
tests**) pass. Targeted ESLint passed; repository-wide `npm run lint` still fails on two
pre-existing `.scratch/` scripts this change did not touch.

**Production device verification (2026-11-16):** on the OPPO (`com.inventoryai.app`, version
`1.0.2`, signed in as Owner), Copy Answer changed to **Copied** and pasted the full answer; the
Razer BlackWidow V4 Pro link opened SKU `DEMOSKU-73` at 0 available, minimum 40; **Show next 5**
moved **5 of 19** to **10 of 19**; Open Restock showed **19 products at or below minimum stock**;
and the question “Which products need restocking in Keyboards & Mice” returned **Showing 5 of 9**
from **9 products** with **Category: Keyboards & Mice** already selected. The highest-stock answer
ranked **Top 5 of 103**: Razer 846, ASUS 834, Royal Kludge 800, Anker 786, Logitech 719. The
unit-shortfall answer read **19 products … combined gap of 721 units**. Device verification also
found a misleading auxiliary list under the ranking; PR #305 removed it
(`withoutInventoryActions`, merged as `91d635d`), and the repeat device run showed the ranking with
Copy Answer and **no** unrelated “Showing 5 of 12”. Production serves `91d635d` with `status: ok`,
`db: connected`, 0 `5xx`.

**Known limitation (superseded by AI-114).** The verbose question “List every product that needs
restocking” previously produced a model-composed answer that hit the output limit and exposed
reasoning fragments. AI-114 now renders a complete restock/low-stock list deterministically; the
limitation remains only for sets that do not fit the answer ceiling. The complete record is §27IF.

**Current production server (2026-11-17):** `e218bb0` — PR #317, the Platform Operations recovery
and outer-gate release, auto-deployed and confirmed by `/api/health` with `status: ok`,
`db: connected`, `environment: production`, commit `e218bb0`, 0 `5xx`. Before it, production served
`56e8c27` (PR #315, the console release); before that, production served
`e5c1c1d` (PR #307, the deterministic complete restock-list release),
`91d635d` (PR #305, the auxiliary-list correction), `af366c1` (PR #304, the answer
actions release), `1c3928b` (PR #300, the final partial-restock completeness guard), `af13bf6`
(PR #299), `233d47f` (PR #298), `657e041` (PR #297, the first partial-restock guard), `7315675`
(PR #295, AI-110 contextual assistant entry and restock shortfall), `7ebc9a3` (PR #293, hosted
freshness), `9d09962` (PR #291, the scheduled read-only monitor), then `cd3b1c0` (PR #289),
`996e49b` (PR #287), `cb4fcf7` (the PR #282 stock-value centavo fix), `cd4efcc` (the PR #275
reliability merge), `8245e54` (PR #273), `304e2ea` (PR #272) and `65d9ef1` (PR #270).
The current production OTA is `9d759ee5-82c5-4fbe-afe0-3a0ea2c44f6c`, message “Copy answers,
open products and full lists, and rank highest stock”, published from `af366c1` on runtime `1.0.2`;
AI-114 was server-only, so no new OTA was published. The prior group was `1d139ae9-c7e2-48a2-b33e-63561b761515` from `7315675`, then
`2110458d-40ca-4975-813c-f182acb3e3aa` from `a7be9cd` and
`39f78213-cc77-45f6-8b1b-0b9232b44a62` from `8b99f46`. Local `main` contains the PR #307 merge
`e5c1c1d`, the PR #306 docs merge `8502ed0`, the PR #305 merge
`91d635d`, the PR #304 merge `af366c1`, the PR #300 merge
`1c3928b`, the PR #299 merge `af13bf6`, the PR #298 merge `233d47f`, the PR #297 merge
`657e041`, the PR #296 docs merge `698a856`, the PR #295 merge `7315675`, the PR #294 docs merge
`315fe9f`, the PR #293 merge `7ebc9a3`, the PR #291 merge `9d09962` and the PR #289 merge
`cd3b1c0`. The contextual-assistant entry is the newest below; the scheduler-proof/hosted-freshness
entry, post-deploy/monitor entry, stock-in/audit/device entry, installed-app/audit, transfer
follow-up, original stock-transfer, restock, stock-out, stock-value centavo and product-creation
entries follow it.

**Post-deploy proof and monitoring (2026-11-15):** the deployed `cd3b1c0` build passed the phone
transfer journey **60/60** with six ledger rows and the fixture back at **3 / 0**; the 2,517 orphan
findings were triaged read-only into 2,502 perf-seed and 15 SteelSeries rows, with no repair; and a
daily read-only monitor now compares against an accepted baseline of those ids, records local
history, and alerts only on new findings. The first run was **UNCHANGED / 0 new**, task result `0`.
The complete record is §27IA.

**Contextual assistant entry (2026-11-15):** AI-110 adds **Ask about this product** on product
detail and **Ask about this stock** on a per-location stock row, only for members who can use the
assistant. Each opens `/ai/new` with a question built from the recorded name, SKU and location
already on screen; the question sits in the composer and is **not sent automatically**, so the
provider turn is still the member's decision. The same reorder row now carries
`unitsBelowMinimum`, computed server-side; the restock screen shows e.g. **40 below minimum** and
the assistant is told to quote it rather than subtract. PR #295 passed all four CI jobs and merged
as `7315675`; Render reports that commit with `status: ok` and 0 `5xx`. OTA group
`1d139ae9-c7e2-48a2-b33e-63561b761515` loaded on the installed production app: the restock
shortfall was visible, the Razer product card opened **New Chat** with the exact-SKU question
prefilled, and Send returned **0 units at both locations** with `Ref: cf0f55c5`. A follow-up
restock question then found a **false completeness claim**: the answer read 10 of 19 rows and
called them “The full restock list”. PR #297 added a deterministic qualification; #298 fixed a
misleading `first N` lead-in, #299 counted a claim's own names when tool rows were missing, and
#300 added the final text-only guard after every other transformation. The final retest named
**19** as the total and ended `Showing 10 of 19 restock products; open the Restock screen for all
of them.` (`Ref: 5740bc83`). The complete record is §27IC.

**Assistant improvement roadmap (2026-11-16):** the owner's eight assistant improvements were
audited against the current implementation and recorded permanently in
[`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md). This was a docs-only
review: no tool, route, schema, UI or production deployment changed. Restock navigation already
exists; Copy Answer and product navigation do not; complete-list paths, deterministic answer
coverage, follow-ups, comparisons, insights and report summaries are partially present. The
baseline remains production server `1c3928b` and OTA
`1d139ae9-c7e2-48a2-b33e-63561b761515`. The complete record is §27ID.

**Scheduler proof and hosted freshness (2026-11-15):** a temporary one-off Task Scheduler task
fired the wrapper automatically at **19:11:35 local**, returned task result **0**, and was then
removed; the daily task remained Ready with its 07:30 next run. That run reported **UNCHANGED**,
**0 new**, **1 resolved**, **4,896** rows: one old SteelSeries orphan had been resolved by an
external PO receipt (`PO-DEMO-00006`), not by any repair, and the accepted baseline was left
unchanged. PR #293 added one operational heartbeat document and the public
`GET /api/health/integrity` freshness endpoint; UptimeRobot monitor `Inventory AI integrity
freshness` (**804681164**) checks it every five minutes and is **Up**. The complete record is §27IB.

**Inventory reliability (2026-11-15):** PR #289 merged as `cd3b1c0` and deployed; the stock-in
upsert now retries the full write after a duplicate key, the read-only `audit:integrity` command is
available, and the installed-app transfer journey proves both directions, both refusals and the six
ledger rows. Local checks pass, and the production phone run passed **60/60** with the fixture back at
**3 / 0**. The production audit is read-only and found **2,517 orphan `STOCK_IN` rows** (2,502
synthetic perf-seed, 15 old `steelseries` demo rows) and **0 unreceipted PO receipts**; `rak gears`
is clean. The audit exits 1 because findings exist; no production data was modified.

**Production product creation + required-name test (2026-11-14):** the designated test tenant
`rak gears` now holds one test product, `Phone Smoke Product` (`PHONE-SMOKE-20261115`), and
the original test location, `Phone Smoke Location`; the transfer check added `Phone Smoke Location 2`. After production stock-in verification the product held
**6 units**; the list, detail, edit read-back, dashboard and history agreed, and the row survived a
force-stop/cold start. The stock-out checks then blocked a 7-unit attempt, recorded a valid `6 → 4`
movement, and took the product to **0 units** through a repeated-press boundary test. A 3-unit
restock then returned it to **3 units**, with **In stock 1**, **Low stock 0**, **Out of stock 0**,
and six movements; the product is healthy above its minimum of 2. After the installed-app transfer checks, all 3 units are back at `Phone Smoke Location`; `Phone Smoke Location 2` is at 0 and the product has **14 movements**. The two UI transfers used `SMOKE-UI-TRANSFER-001` and `SMOKE-UI-TRANSFER-002`. The empty-name retest on the same production build focused the
name field and showed `Name is required`; PR #278 merged as `a7be9cd`, and the component test merged
as PR #279 (`6b6ef1f`). A 5-unit movement then a double-pressed 1-unit movement produced exactly
`0 → 5` and `5 → 6`, not a duplicate. The stock-value answer initially rendered the exact `94.50`
as `PHP 95`; PR #282 fixed only the monetary formatter, and the production retest now answers
`PHP 94.50` (`Ref: 28910dc7`). See the three newest entries and
[product evidence](evidence/product-creation-name-focus-2026-11-14/README.md) /
[stock-in evidence](evidence/stock-in-2026-11-14/README.md) /
[centavo evidence](evidence/stock-value-cents-2026-11-14/README.md) /
[stock-out evidence](evidence/stock-out-and-negative-2026-11-14/README.md) /
[restock evidence](evidence/restock-2026-11-14/README.md). The transfer checks are recorded in
[installed-app and write-path audit evidence](evidence/transfer-ui-and-write-audit-2026-11-15/README.md),
[transfer follow-up evidence](evidence/transfer-followups-2026-11-14/README.md) and
[the original transfer evidence](evidence/transfer-2026-11-14/README.md).

Production's 25-question zero-cost gate remains blocked; the staging gate passed **25/25** at
**$0**, and the P3 drill passed with a real HTTP `503` and a tool-grounded free fallback. The two
merges before the single-flight work (`4e4c6f7`, `17d4fd0`) changed tests, CI and documentation
only; no AI runtime code or production AI configuration changed.

**P4/P5/P6 reliability sequence (2026-11-14):** all three approved staging checks are complete. P4
concurrency passed **8/8** simultaneous turns across two users with one refused duplicate (`409`),
**6 free / 2 paid**, no `5xx` and no duplicate messages; the free provider's concurrent `429` limit
was the only finding. The advanced evaluation answered **4/4** with **4/4 automated checks**:
location value, exact-SKU coverage and Tagalog restock count were correct; research was **partial**
because RK61 review content could not be retrieved. The sustained-503 drill failed **all three**
configured models for three consecutive requests; each returned a bounded `502 AI_UNAVAILABLE` after
exactly **3** provider attempts (**9** total, no loop), then two recovery turns answered with the exact
tool total **49,991,557,115**. The recovery discrepancy exposed a real model-copy error, fixed by the
deterministic **AI-107** total-stock-value finalizer. The disposable tenant was removed
(**44,624** documents, **0** remaining). Production is now `cd4efcc`; AI-107 is **deployed**, and
one production smoke returned the exact business-wide total **46,922,439,210** with `getStockValue`
and no model-copy discrepancy.

**Hosted scheduler status (2026-11-11T19:56Z):** **UptimeRobot is live and alert delivery is
verified** with two five-minute monitors (readiness HTTP 200 and `/api/health` keyword
`"db":"connected"`; both Up). The account inbox received both built-in test messages and a real
synthetic-monitor DOWN at 03:49 and UP at 03:51 after switching the temporary monitor from `/500`
to `/200`; the monitor was deleted. Only the account email is configured. The Windows task is
**disabled** after its last successful run at 19:31:36Z. GitHub never emitted a scheduled run for
any attempted path; the dispatcher was removed, the private watch repository was archived, the
TypeScript watch is weekly-only, and v2 is manual-only. The 10K gate rerun remains **24/25 written,
25/25 semantically correct**, 0 errors, 0 degraded and $0; the later `705d192` deployment did not
re-run that gate, so the approved post-deploy rerun is still pending.

**Docs maintenance:** On 2026-11-06 the active guide set was consolidated, the device reference and
the specification's obsolete planning tail were trimmed, and a documentation-link guard was added;
see the documentation entries below. The auth checklist and account runbook now state current
decisions; Guides 9, 11, 12 and 13 keep their commands and safety rules, with the phrase matrix owned
by Guide 10 and dated measurements removed; the auth architecture and checklist keep one invariant
register and one status owner, with overlapping client-authority and email clauses narrowed to one row
each. On 2026-11-07 the account runbook's provider snapshot was re-measured: GitHub and Render remain on the current account, Render auto-deploy is limited to `server/`, and EAS is already on the target Gmail's Expo account. The AI-48–AI-84 work is recorded in §27HQ, §27HR and §27HS. On the same day the documentation map gained a maintenance loop: a root `check-docs` guard, a close-out `check-repo-state` script, [`CONTRIBUTING.md`](../CONTRIBUTING.md) and a pull-request template, delivered through PR #165. The living reference set now carries a review cadence enforced by the same guard, and the per-IP login limiter has a window-reset regression test, both delivered in PR #168. The server suite again carries the invariant-register guard after #166 was reopened, rebased and merged; the root guard remains the docs-only gate. `PHASE_HISTORY.md` now records AI-84 as delivered, the deployed AI-87/AI-88 work, and AI-91/AI-92 as then pending, and the dependency record was re-measured at 15 server / 35 mobile entries before the minimatch merge; it now records 5 / 27. The runbook's production anchor was corrected from `98a4282` to `e18264e` after the dependency-only PR #162 merged. On 2026-11-07 the minimatch investigation ended in the reviewed D-13 override: #173 (mobile) and #174 (server) merged, the minimatch alerts closed, production moved to `8fe6403`, and the security record now carries D-13 plus post-merge evidence. PR #177 adds a weekly TypeScript 7 readiness watch so the deferred upgrade no longer depends on a manual check. On the same day the Firebase Admin API confirmed the production authorized domain and closed L-17 as not applicable to the Brevo six-digit reset flow. A repository-wide documentation audit on 2026-11-09 reconciled the living references with the current tree: `PHASE_HISTORY.md` now records AI-84 as delivered, the deployed AI-87/AI-88 work, and AI-91/AI-92 as then pending; the specification lists all 19 read-only tools; the security policy names the current glob/deepmerge alerts rather than the cleared zod set; and the account runbook's production anchor has since advanced to `8b6353a`.

| | |
| --- | --- |
| **UptimeRobot hosted health watch (2026-11-11)** | **Complete.** UptimeRobot now provides two five-minute production checks: readiness at `/api/health/ready` (HTTP 200) and a keyword check at `/api/health` that alerts when `"db":"connected"` is absent. Both monitors were **Up** at cutover, and UptimeRobot accepted an email test alert. Monitor IDs `804639237` and `804639270`. The Windows task `InventoryAI Production Health Watch` was **disabled** at 19:32:14Z; its last run at 19:31:36Z succeeded with task result 0, and it remains on disk as a manual fallback. GitHub scheduled workflows still produced zero runs, so the code paths remain fallbacks rather than the active watch. Evidence: [`hosted-scheduler`](evidence/production-health-scheduler-hosted-2026-11-12/README.md). |
| **UptimeRobot alert verification + schedule cleanup (2026-11-11)** | **Complete.** The account inbox received the built-in test pair and a real synthetic-monitor pair: `httpbin.org/status/500` went **Down** at 03:49 local, then **Up** at 03:51 after the same monitor was switched to `/200`; the incident lasted 2m09s. The temporary monitor was deleted, leaving only the two production monitors. The failed GitHub scheduling experiments were retired: the dispatcher was removed, the private watch repository was archived, the TypeScript watch is weekly-only, and v2 is manual-dispatch-only. Evidence: [`hosted-scheduler`](evidence/production-health-scheduler-hosted-2026-11-12/README.md). |
| **10K gate rerun + hosted scheduler attempts (2026-11-11)** | **Gate complete; scheduler blocked.** The deployed 10K gate on `c3bd692` completed all 25 questions: **24/25 written, 25/25 semantically correct**, 25 free, 0 paid, 0 errors, 0 degraded, **$0.000000**; median 7,102 ms, p95 17,724 ms. The only written miss is the known absent-SKU checker false negative. The tenant was restored and re-read at 10,000 products / 20,006 rows / 1,535 low. For the hosted scheduler, v2's cron was corrected to `*/5` (`83a9f26`), a hosted dispatcher was added (`66b0929`), and a separate private watch repository was created; a five-minute dispatch guard was added to the working TypeScript watch (`8a89a53`), but all four paths produced no **`event=schedule`** run through 19:21Z. The Windows task remains enabled; no cutover is claimed. Evidence: [`deployed-gate`](evidence/deployed-gate-2026-11-12/README.md), [`hosted-scheduler-attempt`](evidence/production-health-scheduler-hosted-2026-11-12/README.md). |
| **AI-105 live trim + external scheduler (2026-11-11)** | **Complete.** The production drill on `c3bd692` used the owner-only `x-ai-output-limit-drill: retry` header against a 12-message conversation. Turn `2d856074` returned 201, logged `empty=1 retries=1`, and Render recorded **`AI output limit retry: trimmed 8 prior message(s), kept the current turn`**. The AI-106 low-stock share answer was live-verified at `47ad058` as **19 / 1,633,025 / 0.47%** (`Ref: cb84331e`). PR #236 merged `47ad058`; PR #237 merged `c3bd692`. A Windows Task Scheduler job (`InventoryAI Production Health Watch`) dispatches `production-health-watch-v2.yml` every five minutes; its first automatic run `43069829375` (`workflow_dispatch`) succeeded with task result 0. Evidence: [`ai105-output-limit`](evidence/ai105-output-limit-2026-11-11/README.md), [`ai106-low-stock-share`](evidence/ai106-low-stock-share-2026-11-11/README.md), [`production-health-scheduler`](evidence/production-health-scheduler-2026-11-11/README.md). |
| **AI-106 finalizer audit + reset-UX OTA (2026-11-11)** | **Task 2:** local finalizer fixes preserve compound count-plus-value answers, no longer read a bare “total” as a value request, and recognize hyphenated and preamble count questions; focused tests pass **91/91** and the full unit suite passes **408 suites / 1,984 tests / 0 fail / 62 skipped**. **Task 1:** production OTA group `58f75323-eeab-4aee-b48d-5f3c38e2396a` (update `01a1ca6c-b450-7def-ab6f-b013782918fe`, runtime 1.0.2) loaded on the OPPO; count turns `ffc1524a` and `6769b530` answered **19**, while `d8aadd1a` exposed the old bare-total value bug. **Deployed and live-verified:** PR #229 squash-merged as `26eb0d4`; Render served that commit with `status: ok` / `db: connected`. The exact count question answered **19** (`Ref: 4cef1383`) and the compound question answered **19 low-stock items / 1,633,025** (`Ref: 771dc31f`); both refs match Render `turn=` log records. The “Correcting the answer…” label remains unobserved live; a same-thread compound attempt hit the pre-existing output limit (`turn=c6d62a6a`) before a clean fresh-chat pass. |
| **Close-out: schedule, standalone APK, AI-105 staging (2026-11-11)** | **Scheduled watch not verified:** the v2 workflow (ID `414656117`) is active after #228 `1c7a1d8`; manual dispatch `43022962990` succeeded, but `event=schedule` stayed at **0** through 13:51Z despite a public repository, `main` as the default branch, Actions enabled, an active workflow, an owner-authored commit, a disable/enable cycle and a new workflow file. **Android:** the Reanimated long-path failure was cleared by building from a real short `C:\iab` copy and applying `CMAKE_OBJECT_PATH_MAX=250`; `BUILD SUCCESSFUL` in 4m41s. `mobile/build/standalone/app-release.apk` is `com.inventoryai` v1.0 (code 1), 38 MB, SHA-256 `c315d4e6…de3e`, debug-signed, and installed beside `com.inventoryai.app` v1.0.2 (code 10). It launches to the login screen; Google sign-in returned “Unable to sign in with Google. Please try again.”, so the Ref line and What's New card are **not verified**. **AI-105 staging:** the local-stub harness retried at 2,400 tokens with a 1,200-token reasoning budget and returned a readable answer; production AI was untouched. See `docs/evidence/closeout-2026-11-11/README.md`. |
| **Four-task close-out (2026-11-11)** | **Complete.** **Task 3:** the 2026-11-11 Dependabot read found 8 open alerts; lockfile-only fixes took `node-forge` to **1.4.3** (#20–#23) and `fast-xml-parser` to **5.12.0** (#24), with no `package.json` change. Audits are now 5 server / 27 mobile entries and only `glob` + `deepmerge`; Dependabot closed **#20–#24** after the lockfiles reached `main`, leaving #13/#14/#16 deferred. **Task 1:** `scripts/check-production-health.mjs` and the five-minute `production-health-watch.yml` are live; the deliberate bad-URL run opened issue **#223** and the production run commented on and closed it. **Task 2:** AI-105 reserves answer space on the one empty output-limit retry and AI-84 adds the direct Bisaya/Tagalog instruction; the Tagalog live retest now answers the low-stock count in Tagalog and the Bisaya retest answers in Bisaya, both **19** and matching the Restock screen. **Task 4:** the production OTA bundle shows **`Ref: 566f6d71`** on a fresh answer and its What's New card was dismissed with **Got it**; screenshots are linked below. |
| **Working now** | Production serves **`8245e54`** (PR #273, test harness/evidence only; `/api/health` ok, 0 `5xx`); P1 production sign-in and dashboard are verified; the P2 production gate is blocked after two zero-cost aborts, with one paid call per attempt and exact inventory restores; a paid-disabled loopback staging gate then passed **25/25** at **$0** with exact restore, and a provider-boundary **503** produced one bounded free fallback plus a normal primary recovery ([evidence](evidence/staging-503-2026-11-13/README.md)); the current production OTA is **`39f78213-cc77-45f6-8b1b-0b9232b44a62`** (runtime 1.0.2, loaded on the OPPO; Profile shows the AI limits card — [evidence](evidence/ai-limits-profile-2026-11-13/README.md); the earlier “Correcting the answer…” label is recorded in [evidence](evidence/ai105-production-2026-11-11/README.md)). The spent-allowance sentence is now device-verified in an isolated dev-client run ([evidence](evidence/ai-quota-device-2026-11-13/README.md)). The deployed 10K artifact remains **24/25 written, 25/25 semantically correct** because it ran the old checker; the corrected evaluator then passed a fresh local gate **25/25 written, 25/25 accurate**, all free, 0 errors and 0 degraded for **$0.000000**, and its synthetic tenant was removed (0 seed tenants). The long-thread production test did not trigger the compact-history trim organically; the owner-only drill later did (turn `2d856074`, eight messages). UptimeRobot now provides the automatic five-minute checks; email DOWN/UP delivery is verified, and the dead GitHub scheduling paths were removed/archived. On 2026-11-11, AI-103 fixed whole-set receipt and transfer totals in history answers and OPS-3 added the operator monitoring runbook; both were deployed as `e15136a` with the mongoose 9.12.0 bump, and the dependency queue has no open Dependabot PR. AI-101 assistant monitoring now writes one complete record per turn with a shared `turn=` id (model/tier, the free/paid/legacy reasoning switches and sources, web switches, intent, duration in ms and seconds, status, upstream provider, tools, tokens/credits, retries/failovers/re-asks), and the 25-question simple-inventory gate passed 25/25 for $0.003269; the same gate against the deployed Render URL scored 24/25 as written (25/25 semantically) for $0.002957; AI-101 monitoring, the AI-101 answer reference, AI-102 durable metrics and AI-99 routing were live as `eda08d0`; the AI-100 free-reasoning switch remains live in the same deployment, with OFF, ON and restored OFF verified. The aggregate question now uses the paid default route and reports the full 2,446,801 units. AI-99 is merged as `8b6353a`; Render later served `e15136a`, `47ad058` and `c3bd692`. OTA group `e38e07bf` remains the "AI answers now include a support reference" release; the newest production group is `39f78213-cc77-45f6-8b1b-0b9232b44a62` (runtime 1.0.2), and `0e4eca55` remains the "Clearer stock totals and restock counts" release. After the 2026-11-10 quota reset, three live simple turns were served by `nvidia/nemotron-3.5-lightning:free` (reasoning OFF, ON and restored OFF) for the correct 401-unit answer; the earlier pre-reset attempt had fallen forward to `openai/gpt-oss-20b`; the on-device What's New card was observed on 2026-11-10; the 20-question 10k phone matrix scored 15 PASS / 3 PARTIAL / 2 FAIL, with research grounding and language still open; the AI-99 aggregate-question false positive found during that audit is fixed in `87041c3`; three live free-served turns succeeded on 2026-11-10. AI-87 remains deployed: ordinary turns use `openai/gpt-oss-20b`; research turns try `openai/gpt-oss-120b` first, with the 20B primary as fallback and no promotion of the research model. PR #185 merged as `47353af` and Render deployed it. Two live turns verified 20B/120B routing, native search, exact costs and `failovers=0`. PR #187 then added and executed a controlled research failover drill (AI-88): one OWNER request forced a simulated 120B `503` and the real 20B fallback answered (`failovers=1`, `$0.016796`). Firebase sign-in is **restored**: the credential was rotated on 2026-11-07 and the old key deleted. PR #179 carries the runbook, the checker and this record. Minimatch alerts #18/#19 are closed; L-17 is closed as not applicable to AUTH-06. Phone verification of the deployed AI behavior passed on 2026-11-08: the app's ordinary turn used `openai/gpt-oss-20b` (`failovers=0`, 6,583 ms) and its research turn used `openai/gpt-oss-120b` with native search (`failovers=0`, 11,681 ms). After PR #190 merged as `04eb92c`, a fresh streamed phone turn (low-stock question) logged `cost=$0.000567` on `openai/gpt-oss-20b` with `getLowStockProducts` and `failovers=0`; streamed turns now preserve the provider-reported cost and native source URLs. A phone-rendered fallback answer is now observed (turn `65cd27fb`, real OpenRouter 404 → free fallback). On 2026-11-09, PR #193 merged as `6d95168`; PR #196 (`67e8dbc`), #197 (`787c2b3`), #198 (`72e225c`) and #199 (`162db9c`) closed the production assistant defects found in the same conversation. Production now serves `5b05307`; the production APK is 1.0.2 (versionCode 10), and OTA group `0e4eca55` is the newest group on the production channel. |
| **Just verified** | Post-merge, production serves **`3b275df`** with `status: ok` and `db: connected`; the deployed 10K gate passed **24/25 written, 25/25 semantically correct** (0 errors, 0 degraded, $0) with no output-limit log and a verified restore (10,000 / 20,006 / 1,535 low); the long-thread production test repeated the compound answer correctly but did not exercise `trimmed`; manual workflow dispatch `43060542900` succeeded while `event=schedule` stayed at 0; the exact same-thread AI-105 count/compound test returned **19** and **19 / 1,633,025** with Render-matched refs `bf777146` and `e4570da9`, the output-limit retry recovered, and the **“Correcting the answer…”** label was captured at `008a1583` ([evidence](evidence/ai105-production-2026-11-11/README.md)); earlier, the AI-106 count/compound turns returned **19** and **19 / 1,633,025** with refs `4cef1383` and `771dc31f`; the external watch opened and closed issue #223, Dependabot #20–#24 closed, and the live Tagalog/Bisaya count turns both answered **19** and matched the Restock screen. On 2026-11-11, `/api/health` served the merge commits and the runtime commit `e15136a` reported `status: ok`, `db: connected`, environment `production` and 0 server errors; `/api/health/ready` returned 200 and `/api/ai/metrics` returned 401 unauthenticated. PRs #217, #194 and #218 passed all four required checks; the unit suite passed 2,027 tests (1,965 pass, 62 skipped, 0 fail); the live simple-inventory smoke was 1/1 accurate and free-served for $0.000000. PR #214 passed all four required checks and squash-merged as `eda08d0`; Render reported `eda08d0` then, status `ok`, database `connected` and 0 server errors. The production metrics endpoint returned `401` unauthenticated and `200` for a real OWNER session with `Cache-Control: no-store`; the window was empty because no turn had completed after the deploy. OTA group `39f78213-cc77-45f6-8b1b-0b9232b44a62` is the newest production group; `58f75323` is the prior reset-label group and `e38e07bf` is the support-reference group. AI-99 aggregate routing is live as `87041c3`; the AI-100 free switch logged `field=disabled` with OFF, `field=omitted` with ON, and `field=disabled` again after restore; paid reasoning logged `field=omitted source=AI_REASONING_PAID_MODELS` on `openai/gpt-oss-20b`. At 08:41 UTC, `How many total units do we have?` logged `route=default`, used `getInventorySummary`, and answered 2,446,801 units on `openai/gpt-oss-20b` for `$0.001073`. On 2026-11-10 the same gate ran against the deployed Render URL at `6924c50`: 24/25 as scored (the one failure was a checker false negative — the answer correctly denied an absent SKU), 21 free / 4 paid, median 3,933 ms, p95 6,501 ms, $0.002957; see [the deployed-gate evidence](evidence/deployed-gate-2026-11-10/README.md). On 2026-11-10, two fresh 10,256-product gates recorded 24/25 each; the first exposed and fixed a false-negative absent-SKU check, and the corrected rerun passed that question but hit one real `AiOutputLimit`. With 0/1000 free requests left, all 24 answers were paid; median 4.5 s, p95 8.1 s. See [the 10k evidence](evidence/simple-10k-2026-11-09/README.md). The installed 1.0.2 app showed the "Clearer stock totals and restock counts" card, and [the 20-question phone matrix](evidence/paid20-2026-11-09/README.md) recorded 15 PASS / 3 PARTIAL / 2 FAIL in one 10k-tenant conversation. The merge auto-deployed as `5b05307`; `/api/health` reports `status: ok`, `db: connected` and 0 server errors. On 2026-11-10, PR #201 passed all four required checks in run `42674969198` and squash-merged as `8b6353a`; Render deploy `dep-dbp16ap42hec738c5b2g` reached `live`, and `/api/health` reports `8b6353a`, `status: ok`, `db: connected`, environment `production` and **0** server errors. Production OTA group `0e4eca55-0e4f-47fc-b2d6-507f91b529b8` (Android update `01a1c19d-06e8-79c9-9a46-7302c4be1c69`) was published from `8b6353a` and is the newest production group; `update:list` confirms it. On 2026-11-09, PRs #193 and #196–#199 passed all four required checks and merged. A 10,000-product production tenant was seeded and checked against DB totals; one continuous conversation verified 20B ordinary routing, 120B research with returned sources, SKU-bearing value answers, the no-sales-ranking limitation, and a clean 1,535-item restock answer. The final PR #199 check run was `42595929652`; Render serves `162db9c`. OTA group `58ab8e76` was published from that commit and applied on the installed APK. On 2026-11-08, PR #190 merged as `04eb92c`; all four required checks passed on run `42480189959`; Render deploy `dep-dbo6m2ks728c739rl40g` reached `live`; a post-deploy streamed phone turn logged `cost=$0.000567` on `openai/gpt-oss-20b`; the two `cost=unknown` phone turns described next predate this fix. On 2026-11-08, PR #187 merged as `c98d688`; all four required checks passed on run `42451318595`; Render serves `c98d688` with `status: ok`, `db: connected` and **0** server errors. One OWNER drill forced a simulated 120B `503` and the 20B fallback answered (`201`, 28,214 ms, `failovers=1`, `$0.016796`). Two phone turns then ran: ordinary `20B` (`failovers=0`, 6,583 ms, `cost=unknown`) and research `120B` with native search (`failovers=0`, 11,681 ms, `cost=unknown`). PR #185 merged as `47353af`; all four required checks passed on run `42448637562`; Render deploy `dep-dbo028ks728c739m8d20` reached `live`; `/api/health` reports `status: ok`, `db: connected`, `environment: production`, and **0** server errors. One ordinary turn used `openai/gpt-oss-20b` (`$0.001749`, `failovers=0`); one research turn used `openai/gpt-oss-120b` with native search (`$0.008803`, `failovers=0`); total **$0.010552**. Live failover was not triggered. PR #162 was rebased onto `d313620` and merged as `e18264e`; all four required checks passed, Render deployed the merge, and `/api/health` returns 200 with `status: ok`, `db: connected` and the expected commit. PR #165 merged as `d313620` at `2026-11-07T06:17:42Z`, and its final head `5941956` passed all four required checks in run `42346155717`; documentation guards **39/39**; the root map guard indexes **27/27** active documents with **30** unique invariants and **10** living reference documents within cadence; the four documentation test files pass **27/27**; `git diff --check` clean. PR #168 merged as `c99760d` at `2026-11-07T07:22:01Z` after head `d901a2a` passed all four required checks in run `42350783903`; Render redeployed and `/api/health` reports `c99760d`, `status: ok`, `db: connected`, **0** server errors. PR #166 was reopened, rebased onto `783daf3`, and merged as `ebafae3` at `2026-11-07T07:49:57Z` after head `03a7418` passed all four required checks in run `42352706388`; Render redeployed and `/api/health` reports `ebafae3`, `status: ok`, `db: connected`, **0** server errors. On 2026-11-07 the minimatch override merged: #173 head `e7cc2d3` passed run `42355968583` and merged as `0eca990`; #174 head `608d811` passed run `42356272906` and merged as `8fe6403`; mobile Jest passed **101 suites / 1,203 tests**, and the server CI job ran the full suite and boot smoke. Render deployed `8fe6403`; `/api/health` reports `status: ok`, `db: connected`, **0** server errors. Minimatch alerts #18/#19 are closed; `glob` and `deepmerge` remain. On 2026-11-07 the TypeScript 7 watch self-test passed **32/32**; the live row is **DEFERRED** with both parser chains at `8.72.1` and peer `<6.1.0`; the extracted gate matrix and stubbed issue creation/deduplication passed; `check-docs` and `git diff --check` are clean. On 2026-11-07 the Firebase Admin API returned authorized domains `localhost`, `inventoryai-d0d20.firebaseapp.com`, `inventoryai-d0d20.web.app` and `ai-inventory-l1mi.onrender.com`; the Password Reset template is Firebase's default with callback `https://inventoryai-d0d20.firebaseapp.com/__/auth/action`, not the custom server URL. The mobile reset path is AUTH-06 (`/api/auth/password-reset/code` → `/verify` → `/confirm`), and `sendPasswordResetEmail` is absent from the mobile Firebase boundary. | On 2026-11-07 `npm run verify:firebase` was added and, run against `server/.env`, returned `400 invalid_grant: Invalid JWT Signature` (exit 1), detecting the production outage locally; `check-docs` and `secret-guard` are clean. On 2026-11-07 the Firebase credential was rotated end to end: `npm run verify:firebase` returned `VERIFIED`, `/api/health` reported 200 with no unexplained server errors, and production created session rows at 13:06:29Z, 13:07:33Z, 13:09:49Z and 13:15:03Z, the last after the old key was deleted.
| **Blocked** | The phone-rendered fallback answer and a real model-specific failover are now observed: a retired free research slug returned a genuine OpenRouter `404` and the turn answered on the dev client with `Ref: 65cd27fb` (turn `65cd27fb`, `failovers=1`). The provider boundary is now exercised for one model-specific real `503` (P3) and for a sustained three-turn outage of every configured model with exact recovery (P6); a real 120B outage remains unobserved, and the AI-88 drill still covers the synthetic path and cannot fire while the research model is cooling. The Render access review awaits the owner's plan and member list. No dependency decision is blocking; two Android builds were spent on 2026-11-09, and production OTAs were published on 2026-11-10 (`e38e07bf`), 2026-11-11 (`58f75323`) and 2026-11-13 (`39f78213`). The earlier same-thread compound attempt hit the 1,200-token output limit (`turn=c6d62a6a`); the deployed AI-105 retry now recovers the same thread's count/compound sequence (`bf777146`/`e4570da9`), so the user-visible reliability gap is closed. The compact-history trim is now exercised in production by the owner-only drill (turn `2d856074`, eight messages trimmed); the 20-message regression remains the focused proof. The v2 health workflow still has no `event=schedule` run despite the public repository, default `main`, active workflow, owner commit, disable/enable, replacement file and stepped cron; UptimeRobot now provides the hosted five-minute checks, and the Windows task is disabled. Free-served answers and the paid aggregate route are verified: three live free-model turns succeeded on 2026-11-10, and the aggregate question used `getInventorySummary` on `openai/gpt-oss-20b` for 2,446,801 units. The corrected 10k gate's one `AiOutputLimit` failure is closed by the 2026-11-11 rerun: **24/25 written, 25/25 semantically correct**, 0 errors, 0 degraded and no output-limit log. Render environment values were read successfully on 2026-11-13 through the Render API (the installed CLI v2.28.0 itself still could not read them); use the API or console for future reads. |
| **Next after this** | The on-device `Ref:` line, the e38 What's New card, the live Tagalog/Bisaya count turns, the AI-105 same-thread retry and the “Correcting the answer…” label are verified. The deployed 10K artifact stays **24/25** (old checker); the corrected local gate passed **25/25** and its tenant cleanup returned 0, while the deployed rerun remains pending. UptimeRobot now provides the automatic five-minute production checks; the Windows task is disabled; the GitHub scheduling experiments were removed/archived and v2 is manual-only. The compact-history trim is now live-exercised by the drill (turn `2d856074`). The local database suite should be rerun end-to-end after the test-isolation fix. No hosted pager or dashboard exists; the runbook documents the operator-side check. The free-served answer and the AI-99 aggregate fix are verified: three live free-model turns succeeded on 2026-11-10, and the aggregate question at 08:41 UTC answered 2,446,801 units on the paid default route. The 25-question gate has now run against the deployed URL. The installed 1.0.2 app showed the e38 support-reference What's New card; the 20-question 10k phone matrix is complete. The optional acceptance step remains installing the development APK on a spare device without replacing the production install. A real 120B outage remains unobserved; the retired-free-model 404 and the staging provider-boundary 503 prove the real model-specific failover, while the AI-88 drill still covers the synthetic research path. P4, the advanced-task evaluation and the sustained provider-wide 503 drill are complete; see the newest entry. Review and merge the harness plus AI-107, then decide whether to deploy AI-107 and rerun the deployed zero-cost gate. Do not retry that production gate by disabling its paid fallback. |

### Open items carried forward

| Item | State | Why it is open |
| --- | --- | --- |
| Single-location default, on a real device | Ready, phone pending | The production tenant `6ae6f1d8baa72cee39730240` now has exactly one ACTIVE location, and §27HF pins the late-arriving list for all three kinds; the visual check needs the owner to sign in on the phone |
| AI-42 live answer | Resolved 2026-11-02 | `getInventoryHistory` folds a transfer into one `from`/`to` event; the server reports `1c1734b` and the phone answered **From: Main Warehouse, To: Shop Front**, 2 units, once — [evidence](evidence/ai42-transfer-2026-11-02/README.md) |
| Brand and specification fields | Brand phone-verified; specifications pending | The product records an optional `brand` (max 80) and, since AI-48, an optional `specifications` string (max 1,000). Both seeders write real sourced rows; the assistant searches and researches specifications. The 2026-11-14 production creation persisted and read back `PhoneSmoke Brand`; the specification phone check is still pending, and there is still no rating or review field. |
| `minimatch` advisory | Resolved 2026-11-07 | D-13 accepted the reviewed override; both lockfiles resolve `minimatch@11.0.5`, #173/#174 merged, and alerts #18/#19 are closed. |
| `glob` advisory | Deferred, D-10 | Patched `14.0.2` is a major outside every consumer's range; the installed chain still cannot reach it — see `SECURITY_DEPENDENCY_DECISIONS.md` §4 gate 6 |
| `zod` high advisory | Resolved 2026-11-02 | Cleared by `expo@58.0.22`; the nested `zod@3.25.76` is gone and the mobile audit reports **0 high** |
| `deepmerge` low advisory | Deferred | No fix inside the consumer's declared range; do not force versions |
| OTA code signing | Blocked by EAS plan | Free plan only; a signed binary would reject unsigned publishes |
| Play release | Not started, deliberately | V1 testing first |
| iOS device acceptance | External verification required | No macOS on the development host |
| GitHub contributor residue | Default branch clean; historical refs remain | The contributors API returns exactly **nreffejzxc 452** and **dependabot[bot] 7**. `main`'s five merge subjects were rewritten to `nreffejzxc`, and no merge subject names `jeffernqwerty`. Two non-merge documentation commit messages still quote the old login as historical context. PRs #99–#106 still show `jeffernqwerty` as author, and 18 Codebuff commits remain in 44 old PR refs; Git cannot rewrite either. The surgical rewrite preserved **38** of **42** commit signatures; **4** signed descendants lost theirs. Ticket #4936796 was closed without action because this account only has self-service resources. At the rewrite, local `main` matched `origin/main` (`d6bdbc35`); the old tip `afd7088` is preserved at `refs/backup/main-before-merge-subject-rewrite-afd7088` and in a verified bundle. The superseded `af44b60` pass is preserved at `refs/backup/main-before-signature-preserving-rewrite-af44b60` and in `main-af44b60.bundle`. The 16 identity-carrying local branches and four linked worktrees were retired after their tips and dirty states were saved under `refs/backup/local-branches-2026-11-02` and `refs/backup/worktree-wip-2026-11-02`. The 13 stale clean-identity branches were retired on 2026-11-02 after merged/ancestor/superseded checks, with each tip saved under `refs/backup/local-branches-retired-2026-11-02`; the merged work branches and the WIP backup remained locally at that point. On 2026-11-06, after their PRs were confirmed merged, 13 further local branches and 14 remote branches were retired; the #159 branch was deleted on merge. At that cleanup only `main` and the open server Dependabot ref remained; the two minimatch PR branches were deleted when #173/#174 merged, leaving `main` alone. |
| Current branch identity | Resolved 2026-11-01; PR #120 repaired 2026-11-02 | The three local commits were replayed onto `5d74f8e`; replayed head `ee7e710`, **3 ahead / 0 behind**, no retired email. The documentation commit follows on top, the branch was delivered through PR #119, and its local ref was retired on 2026-11-02 after backup. PR #120 now carries docs commit `d347b70`, replayed directly onto new `main`; its tree matches `ddc1474`, it is one commit ahead, and the branch no longer contains the old `main` ancestry. |

### Resource budgets

Known limits, checked before spending one of them:

- **EAS builds** — free plan: **15 Android + 15 iOS per monthly cycle** (30 total). Read with
  `eas account:usage jeffernqwes-team --non-interactive` on 2026-11-02: **Android 3/15, iOS 0/15,
  3 of 30 total, overage $0**; the cycle is **2026-11-01 → 2026-12-01 UTC**, with 30 days remaining.
  The October quota was exhausted; the reset was used for **one** build on 2026-11-01 (`64958ea2`,
  versionCode 7), which carried AI-41 and the Sprint 1 mobile fixes together on purpose. The attempt
  the quota refused still incremented `versionCode` 5 → 6 without producing an artifact; the
  successful build took it to 7. The 2026-11-02 preview build (`5500e6be`, versionCode 8) took the
  cycle to **3/15 Android, 3/30 total**. Do not retry a build while the quota message is present,
  and prefer
  an OTA when the change is JavaScript-only *and* `mobile/scripts/check-ota-publish.mjs` passes.
- **EAS Update allowance** — free plan: **100 GiB bandwidth** and **1 000 unique updaters** per
  monthly cycle. Read with the same command on 2026-11-01: **3,069 bytes (0.00 MiB) of 100 GiB
  used** and **0 of 1 000 updaters**, with **$0 overage**; the cycle is the same 2026-11-01 →
  2026-12-01 UTC window as the build quota. A publication itself is free — bandwidth is counted
  when a device downloads a bundle, and unique updaters counts distinct devices that download an
  update.
- **OTA updates** — free, but not unconditional. Runtime is `appVersion`; a native dependency or
  config that moved after the installed binary makes an OTA unsafe even when the change is JS-only.
  `check-ota-publish.mjs` is the gate; `--allow-native-change` is for a declared emergency only.
  On 2026-11-01 it correctly refused an OTA to the installed `1.0.0`, which is why a build was spent.
- **GitHub Actions** — free minutes. CI runs per pull request and on `main`. Batch small changes
  into one push rather than re-running the suite for each tweak.
- **Render** — one production service; it deploys only when `server/` changes. A docs or mobile
  merge will not move the serving commit, so verify at `GET /api/health` (`commit` field) instead of
  expecting every push to redeploy.
- **MongoDB Atlas** — the free tier has a storage and connection ceiling (measured at 512 MB,
  §27GE). Seeding and cleanup follow the phrase-gated commands in
  [`guides/9-seeding-development.md`](guides/9-seeding-development.md) and
  [`guides/10-seeding-production.md`](guides/10-seeding-production.md); never delete data to free
  space that a backup or an index change would explain.
- **Brevo** — used for verification codes, reset codes and invitations. Do not send test mail in
  bulk; a delivery failure is not a code regression until the provider log says so.

---

## 2026-11-25 — Bounded audit repair, durable fence evidence, real process death and disposable cleanup apply (§27LT)

**Goal.** Close the four audit-recovery follow-ups identified for this increment without changing the lease as the
mutex, weakening a guarded write, or touching production/development data.

**Bounded audit repairs.** `runAuditRepairStage` now runs each of the six stages under one shared
`auditRepairTimeoutMs` deadline and one `AbortController`; each service receives the remaining
`maxTimeMS` and absolute `deadlineAt` and rechecks the budget before its next row. A stage that
settles during the 2 s drain is `timed_out`: later audit stages do not start and the lease is
released. A stage that does not settle is `abandoned`: later stages do not start, the lease is
retained and the fence is persisted. The outcomes are exposed as `auditRepair.outcomes` and the
recovery CLI reports non-completed stages as a failure. Normal completed stages still record pass
totals.

**Durable fence evidence.** Added `server/src/models/recoveryFence.model.ts` and the singleton
`integrity_recovery_fences` collection. `recoveryFence.service.ts` writes the abandoned stage,
drain, lease owner, token and expiry; health prefers this durable record and labels its source.
Reconciliation trusts it as `fenced` only when the same token/owner and a future current lease
expiry still match. A different lease is `stale` (historical, not a pause), an expired lease is
`expired`, and only a later pass that acquires the lease clears the record. A failed persistence
write leaves process-local evidence and the retained lease in place.

**Real process death.** `server/test/fixtures/recovery-crash-worker.mjs` is a real child process.
The parent holds worker A at the first ledger write, starts worker B while the lease is live and
observes `lease-held` with no transfer work, kills A with `SIGKILL`, moves the stored lease expiry
into the past, then lets worker C take over. Exactly two ledger legs exist and B never overlapped
A. The failpoint pauses a real write; the failure is an OS kill, not a Mongoose error injection.

**Disposable cleanup apply.** `cleanup-po-fixtures.mjs` now exports
`applyPoFixtureCleanup(selected, { beforeDelete, model })`. The CLI uses the default model; the
hook/model are test seams. Failure is based on `stillEligible`, so a row changed after selection is
reported as skipped/reclassified instead of failing the whole apply. The new DB suite starts the
real CLI against `inventoryai_dev_db` on the disposable local MongoDB and verifies both reviewed
fixture types are deleted and a genuine legacy PO remains; a second case changes a selected row in
the hook and proves the delete-time filter excludes it. The database is dropped before and after;
no development or production database is used.

**Verification.** `npm run typecheck` exited **0**; focused ESLint exited **0**. The combined focused
DB command passed **49 tests / 10 suites, 0 failed, 0 skipped** in **231,994.8622 ms**. TLI alone
passed **16/16**, including the real two-worker kill/takeover and durable restart/stale/expiry
cases; `CLEANUP-PO-FIXTURES-DB` passed **2/2**; the audit suites passed **31/31**.

**Not done / risks.** The complete server suite was not rerun. The audit stages check the budget
between rows, so one in-flight driver call can still be abandoned; the retained lease is the
overlap guard and the next pass retries. If the durable fence write fails, a restart loses the
explanatory record even though the lease remains retained. The takeover test moves the stored
expiry rather than waiting the real 30 s minimum. The changed-row cleanup case uses the shared
helper and test hook, while the CLI case covers the normal apply path. No commit, push, merge,
deploy, production preflight or production/development cleanup was performed.

## 2026-11-25 — Direct-ledger crash proof, read-only deployment index preflight and MongoDB wrapper review (§27LS)

**Goal.** Review the local MongoDB wrapper and the audit-recovery assessment, implement the LR-04
read-only deployment index preflight, and extend the child-process audit harness to the four
direct-ledger boundaries (LR-03). No production database or configuration was touched.

**Wrapper review.** The start/status/stop/restart state machine, stale-PID cleanup, unmanaged-listener
refusal, clean admin shutdown and PID fallback are all load-bearing and were kept. One redundant
`mkdirSync(stateRoot)` was removed because `mkdirSync(dataDir, { recursive: true })` already creates
the parent. Guide 20 now states correctly that the **data** survives a reboot while the process must
be restarted. On the persistent instance, `stop` ended PID 15972, `start` brought up PID 856, and a
marker row survived stop → start; `restart` moved to PID 8248 and the marker survived again. The
marker was removed and the database left running.

**LR-03.** Added `direct-ledger-before-insert`, `direct-ledger-after-insert`,
`direct-ledger-before-confirmation` and `direct-ledger-after-confirmation` to
`server/scripts/audit-crash-harness.mjs`. Each child exits **86** after committing its boundary
state; the parent invokes the real `repairLedgerAudits`. Before the insert, repair creates no ledger
row and no audit. After the insert, repair inserts one audit with the deterministic direct key.
Before confirmation, repair adopts the existing audit and sets `auditRecordedAt`. After
confirmation, repair scans nothing and leaves exactly one audit. `AUDIT-CRASH-HARNESS` now asserts
all eight cases and the marker states; the focused run passed **46/46 in 7 suites**.

**LR-04.** Added `server/scripts/deploy-index-preflight.mjs` and `npm run predeploy:indexes`. It
always invokes `migrate:required-indexes -- --with-production`, accepts no arguments, and refuses
any forwarded `--apply` before spawning. The exit contract is **0** ready, **1** not ready
(missing, wrong-shaped or failed verification), **2** not checked; no index is created, modified or
dropped. `deploy-index-preflight`
passed **5/5**, including the exact invocation, both blocking statuses and the `--apply` refusal with
no child process. A command-level `--apply` attempt exited **2** without connecting. README and Guide
6 document using it as Render's Pre-Deploy Command; that dashboard setting is external and was not
changed. The existing read-only rollout tests still prove no writes on READY/MISSING/WRONG reports.

**Verification.** `npm run test:audit-crash` printed **8/8 boundaries passed**; focused
`node --test` passed **46 tests / 7 suites, 0 failed, 0 skipped**; `tsc --noEmit` exited **0**;
focused ESLint exited **0**; the complete unit runner passed **2,441 tests / 487 suites (2,362
passed, 79 skipped, 0 failed)** and included the new preflight test; the five documentation suites
passed **31/31** and `node scripts/check-docs.mjs` indexed **95** active documents and exited **0**.
The complete server suite was not rerun. No production preflight was run because it targets
the production database and needs owner authorization.

**Limitations.** The crash harness uses a child `process.exit(86)`, not an external OS kill. The
LR-04 test proves the wrapper contract and relies on the existing read-only rollout tests for index
inspection; it does not read production. LR-03 and LR-04 are closed. The unkeyed-audit race, the
20-row batch deadline and durable repair counters remain unimplemented P2/P3 follow-ups.

## 2026-11-25 — Recovery-fence review, PO cleanup safety and complete server verification (§27LR)

**Goal.** Review the §27LP fencing and fixture work, verify the cleanup utility against the
development database in dry-run mode, add focused selection/guard tests, and run the complete server
suite. No production database was read or written and no PO was deleted or modified.

**Review and fixes.** The abandoned/expired/takeover lease path and failpoint isolation were re-read;
no production correctness defect was found there. One concrete cleanup deletion gap was fixed: the
`--apply` filter now re-checks the seeder marker, PAID20/ROLE number and the selected ROLE tenant ids
instead of relying only on the earlier `_id`/notes selection. `selectPoFixtures` and
`buildPoFixtureDeleteFilter` are exported for testing; selection is unchanged, and importing the
module no longer runs the command. A successful-takeover test proves an expired retained fence is
cleared when a later pass acquires the lease. `docs/RECOVERY_FENCE_RUNBOOK.md` now states that the
fence is process-local, does not prove the abandoned callback stopped, and that guarded writes remain
the correctness boundary after expiry.

**PO cleanup verification.** The development dry run selected **107** rows (**89 PAID20 + 18 ROLE
TEST**), with **0** excluded marker rows and **0** legacy rows. The database contained **107** POs,
all selected; the pre/post fingerprint over every order's `_id`, business, number, notes and
`updatedAt` was identical (**8b6ac13f…a8ffe17b**), and the command reported nothing deleted. Negative
guard runs refused before connecting for no `CLEANUP_CONFIRM`, the test database, production, and
missing/wrong `CLEANUP_DB_CONFIRM` on `--apply`. The only `--apply` invocations were those refusal
checks; no valid apply was run. New cleanup tests passed **7/7**.

**Complete suite.** `npm test -- --test-concurrency=4` against `127.0.0.1:27018` /
`inventoryai_test_db` passed **3,535 tests / 569 suites, 3,535 passed, 0 failed, 0 skipped, 0
cancelled, 0 todo, 234,453.7181 ms (3 m 54.5 s)** across **239 files**. TLI passed **12/12**;
typecheck **0**, focused ESLint **0**, docs **20/20** and `check-docs` **95** active documents / exit 0.

**Follow-ups (planning only).** Bound the audit-repair stages under a total deadline (P1); persist
fence evidence and expose it across processes/restarts (P2); add a real OS/driver crash and two-host
takeover proof (P2); make cleanup apply transactional or staged with a bounded batch (P2); persist
repair counters and a cleanup plan fingerprint (P3). No follow-up was implemented.

## 2026-11-25 — Restart-safe local test MongoDB and audit follow-up assessment (§27LQ)

**Goal.** Replace the temporary test-Mongo process with a restart-safe local setup, document startup
and shutdown, and reassess the remaining audit-recovery follow-ups without implementing them.

**Test MongoDB.** Docker and a system `mongod` are absent. The cached MongoDB **7.0.28** binary was
available at `~/.cache/mongodb-binaries/mongod-x64-win32-7.0.28.exe`. Added
`server/scripts/test-mongo.mjs` and the `test:mongo:*` scripts. It runs on `127.0.0.1:27018`, keeps
data under `server/.local/mongodb-test/data`, logs to `mongod.log`, and records a managed PID. It
starts detached, accepts an already-running managed instance, refuses a non-7.x binary or a port
with no matching pid file, and shuts down through the MongoDB admin command before falling back to
the PID. The data directory is gitignored; no Compose or production configuration changed.

**Verification.** `start` reported pid **6892**; `status` matched; a marker row written in
`inventoryai_test_db` was found after `stop`/`start` and again after `restart`; `stop` kept the data
directory and `status` reported stopped. Guide 20 now documents the native path and Guide 6 lists the
commands. The DB-backed set — TLI, INTEGRITY-RECOVERY, MOVEMENT-RECEIPT-RECOVERY, Phase 13 receiving,
mutation intents, AUDIT-HEALTH, PO fixtures, LEDGER-AUDIT-REPAIR, AUDIT-CRASH-HARNESS and index
integrity — passed **94 tests / 19 suites, 94 passed, 0 failed, 0 skipped, 18,622 ms**.

**Assessment.** `docs/AUDIT_RECOVERY_FOLLOWUPS_2026-11-25.md` rechecks LR-03, LR-04, the unkeyed
audit race, the missing absolute 20-row ledger-repair deadline, and process-local counters. It names
the exact code and existing tests, proposes verification, and ranks the work P1/P1/P2/P2/P3. No
follow-up was implemented; no index was applied and no production preflight was run.

**Limitations.** The native path is a detached process, not a service, and depends on the cached or
installed MongoDB 7 binary. Docker remains unverified here because it is not installed. The full
server suite was not rerun; the 94 DB tests above are the evidence. LR-03, LR-04 and the other three
items remain open. No production read/write, commit, push, merge or deployment was made.

## 2026-11-25 — Fenced-lease visibility, DB-backed recovery failpoints and PO fixture classification (§27LP)

**Goal.** Complete four ordered follow-ups: run the DB-backed recovery suites, add failpoints that
hold transfer/PO-claim/movement writes past the reaper deadline, expose the retained lease in audit
health/logs with a runbook, and classify PO currency fixtures without modifying any PO.

**DB-backed recovery.** The temporary MongoDB 7.0.28 on `127.0.0.1:27018` remained available. The
TLI, `INTEGRITY-RECOVERY`, `MOVEMENT-RECEIPT-RECOVERY`, `phase13-receiving` and
`AUDIT-MUTATION-INTENTS` suites passed, together with `AUDIT-HEALTH` and
`PO-CURRENCY-FIXTURES`: **72 tests / 14 suites, 72 passed, 0 failed, 0 skipped, 16,815.895 ms**.
TLI alone passed **11/11** in 4 suites. The retained-lease test proves later reapers do not start and
a later owner cannot acquire the lease; the drain test proves a settling reaper releases it.

**Failpoints.** The cases live in `test/fixtures/recovery-fencing-cases.mjs`, imported by the TLI
file so the single `integrity-recovery` lease is not raced by two test files. Each seeds the real
intermediate row and holds one Mongoose write with `test/helpers/modelWriteFailpoint.mjs`:
`InventoryTransaction.create` for the transfer ledger, `PurchaseOrder.updateOne` for claim release,
and `InventoryTransaction.create` for movement replay. Every case reports `abandoned`, retains the
lease, records `drainMs` (~2.0 s), skips later reapers, and confirms a second pass is `lease-held`.
An expired per-operation budget writes nothing and leaves all three row states unchanged.

**Fence visibility.** `recoveryFence.service.ts` and `AuditHealthSnapshot.recoveryFence` expose
`state`, `active`, `abandonedReaper`, `abandonedAt`, `drainMs`, `leaseOwner`, `leaseExpiresAt` and
`leaseRemainingMs`; an active fence adds a safe pause alert and monitor fields. The scheduler emits
`[integrity-recovery] FENCED ...`; `runReaper` reports measured drain. The next successful lease
acquisition clears the process-local state. `docs/RECOVERY_FENCE_RUNBOOK.md` documents recognition
and the no-forced-takeover procedure.

**PO fixtures.** Classification requires both the seeder marker and the fixture number convention
(`PO-PAID20-`, or `PO-ROLE-` in the named ROLE TEST tenant). The report separates fixture/legacy
counts and samples; a genuine order in a fixture tenant remains legacy. The live read-only run read
**107** orders, classified **89 PAID20 + 18 ROLE TEST**, **0 legacy**, exit **0**. The new
`cleanup:po-fixtures` command is development-only, dry-run by default, requires `CLEANUP_CONFIRM`,
refuses production/test, and requires the named database on `--apply`. Only `--help` was executed.

**Verification.** Typecheck **0**, focused ESLint **0**, focused DB **72/72** in **14 suites**, new
failpoint cases **4/4**, TLI **11/11**, initial health/PO focused set **14/14**. The development audit
was read-only; no cleanup was applied and no PO was modified. Production was not read or written.

**Limitations.** The temporary Mongo is not a service. Fence evidence is process-local; the durable
truth is the lease row. The 2 s drain and 10-minute TTL are constants. The cleanup removes fixture
PO rows only; full tenant teardown remains `cleanup:roles` / `cleanup:perf-tenant`, and neither was
run. The full server suite was not rerun for this increment.

## 2026-11-25 — Audit repair review, coverage guard, repair alerts and a restored DB suite (§27LO)

**Completed.** The local test MongoDB was unavailable (no Docker, no `mongod`), so a temporary
`mongodb-memory-server@10` installed under the OS temp directory downloaded MongoDB 7.0.28 and
served `inventoryai_test_db` on `127.0.0.1:27018`. No project manifest or dependency changed.

The complete server suite passed **3,519 tests / 567 suites, 3,519 passed, 0 failed, 0 skipped, 0
todo**, in **130,504.5644 ms (2 m 10.5 s)**. The DB-backed `phase-index-integrity` suite passed
**14/14** in 3 suites, including all nine live required indexes. A first full run failed one
`LEDGER-AUDIT-REPAIR` isolation assertion because its repair scan had no `businessId`; a parallel
suite's pending row was counted. All repair calls in that file are tenant-scoped; the clean rerun is
the result above. The focused audit-health file passed **6/6** and ledger repair **8/8**.

**Review.** The repair's late-audit lookup was scoped only by business, entity type and entity id.
It now also requires the expected action, because a transfer audit names the first ledger leg and
could otherwise confirm that leg without its own movement audit. A regression test proves both rows
coexist. The suppression ordering (mark suppressed before delete; confirm only a present row; delete
an audit whose row was suppressed/removed) was re-read and left unchanged. Stale "eight required
indexes" comments in the readiness route and index test were corrected to nine. No speculative
refactor was made.

**Repair alerts.** `auditHealth` now has `AUDIT_LEDGER_UNCONFIRMED_OVERDUE_MS` (15 minutes) and a
`ledgerRepair` snapshot: pending/overdue rows, oldest marked age, threshold, and process-local
scanned/repaired/confirmed/failed totals. The aggregate excludes suppressed or confirmed rows; an
overdue backlog emits one aggregate-only alert and the monitor log now carries the pending count and
oldest age.

**Coverage guard.** `audit-coverage-matrix.mjs` declares 43 mutations across 11 models and all 40
`AUDIT_ACTIONS`, each with an expected action and exact key shape or `dedupeKey: null`. Eleven
business-owned non-mutation models have explicit exclusion reasons. `AUDIT-COVERAGE.test.mjs`
derives the live model/action sets from Mongoose and the constants, fails on an undeclared new
business model or action, and includes a synthetic negative control; it is registered in
`run-tests.mjs` under `PURE_UNIT`.

**Verification.** Server typecheck exited 0, focused ESLint exited 0, and `git diff --check` was
clean apart from line-ending notices. The 43-entry matrix is a declaration/guard, not a claim that
historical audit rows were replayed.

**Limitations and next priority.** The temporary MongoDB is a temp-directory background process,
not a Windows service; it will not survive its process ending or a reboot. LR-03 (direct-ledger
crash-injection boundaries) and LR-04 (read-only deployment index preflight) remain unimplemented.
The narrow historical unkeyed-late-audit race after the repair lookup remains possible in principle;
the normal path is keyed, so it cannot produce that duplicate. No production read/write, commit,
push, merge or deployment was made.

## 2026-11-25 — Bounded reaper fencing, PO fixture classification and the next ranking (§27LN)

**Goal.** The four ordered follow-ups: review the PO-currency and recovery-watchdog changes, bound
individual reaper work by the watchdog deadline, classify the 107 development POs read-only, and
rank the next audit-recovery/PO work. No production read/write, index apply, commit, push, merge or
deployment.

**Review.** `runReaper` bounded the batch with `AbortSignal` and `maxTimeMS`, but raced the callback
against a timer and returned while it could still be running; the pass then released its lease and
the next pass could overlap it. The existing test expected that release. The individual transfer,
PO-claim and movement-receipt operations did not receive the signal or cap. No PO-currency
write-path defect was found; the legacy issue and line/header audit gaps are ranked instead of
changed without a product decision.

**Implementation.** Added `recoveryBudget.service.ts` with an absolute `deadlineAt`, remaining
`maxTimeMS`, abort/deadline assertion and `RecoveryBudgetExceeded`. The scheduler passes the absolute
deadline to all three reapers; each operation uses the remaining cap on reads and writes and checks
before its next transition. A timeout now aborts, drains for `REAPER_ABORT_DRAIN_MS` (2 s), then
either continues/releases (`timed_out`) or retains the lease and skips the rest of the pass
(`abandoned`). `recoverMovementReceiptById`/`assessMovementReceiptById` and
`recoverTransferOperation` accept the shared budget; the ordinary movement path still uses
`create(doc)` unchanged.

**Fixture classification.** The read-only development audit reported **107** orders / **0**
conforming, all `PRODUCT_CURRENCY_MISSING`, exit **1**. A second read-only query classified them:
**89** in `PAID20`/`rak gears` (`6aee0e2c451a92d902af1190`) and **18** in `ROLE TEST — role boundary
fixture (do not use)` (`6af9a5f260411adea021eebe`); all carry `Seeded purchase order for AI scale
testing`, none has any header/line currency, and all **192** referenced products have no recorded
currency. They are disposable fixtures, not legacy business data. Nothing was repaired or deleted.

**Verification.** Typecheck and focused ESLint passed. Pure watchdog/budget tests **8/8**. The
non-DB suite passed **2,423 tests / 487 suites, 2,343 passed, 79 skipped, 0 failed**; its first run
failed only the module-count documentation guard, which was corrected from **266** to **267**.
DB-backed suites could not rerun because the local test MongoDB at `127.0.0.1:27018` remained
closed; no DB result is claimed.

**Ranking.** `docs/AUDIT_RECOVERY_PO_NEXT_2026-11-25.md` ranks twelve items: fenced-reaper
observability/runbook; complete audit/outbox budget propagation; schema-derived audit coverage;
fixture-aware PO audit/cleanup; legacy DRAFT currency gate; line/header currency consistency;
repair-backlog observability; crash-injection boundaries; deployment index preflight; safe replay;
orphan-index cleanup; two-host lease/restore drill. None was implemented.

## 2026-11-25 — Ledger audit repair, development indexes and ranked next work

**Scope.** The four ordered follow-ups to §27LK: restore the missing §27LK record and citation,
implement the bounded direct-ledger audit-repair scan with its index, apply the two missing required
indexes to development and verify readiness, and rank the next work without implementing it. No
production read or write, commit, push, merge or deployment.

**Completed.**

- **Records.** Added §27LK for the ledger-index removal and bounded audit insert; renumbered the
  earlier close-out record to §27LL and added §27LM for this slice. `CLAUDE.md` now cites all three
  and lists them in its index; the module and record counts were updated for the documentation
  guards.
- **Repair scan.** `ledgerAuditRepair.service.ts` scans `inventory_transactions` with an
  `auditEnqueuedAt` older than five minutes, `auditRecordedAt` absent/null and `auditSuppressed` not
  true, sorted by marker age and bounded by `limit`/`maxTimeMS`. It adopts a late unkeyed audit if one
  exists; otherwise it inserts through `recordAuditOnce` with `ledger:<txnId>:direct`, then confirms
  against the still-present row and deletes the audit if the row was suppressed or removed. The
  normal direct movement path now uses the same deterministic key, making a concurrent repair and
  insert idempotent.
- **Index and scheduler.** The scan index is the partial `{ auditEnqueuedAt: 1, _id: 1 }`
  `ledger_direct_audit_repair`; the old `ledger_audit_repair` name was not reused because an existing
  index with that name has a different shape. Readiness, rollout and the scheduler now include the
  scan; audit-health totals and logs carry `ledger` counts.
- **Development indexes.** Read-only preflight: **7 READY, 2 MISSING**
  (`ledger_direct_audit_repair`, `audit_alert_delivery_event_recipient`), `changed=0`, exit **1**.
  `--apply`: both created, `ready=true`, `changed=2`, `attention=0`, exit **0**. Verification preflight:
  all **nine READY**, `changed=0`, exit **0**. The original eight requested indexes are ready and the
  ninth is the scan's index.
- **Ranking.** `docs/AUDIT_RECOVERY_NEXT_2026-11-25.md` ranks twelve follow-ups. The top four are a
  schema-derived audit coverage matrix, repair-backlog observability/alerting, direct-ledger
  crash-injection boundaries and a read-only deployment index preflight. None was implemented.

**Verification.** Typecheck and focused ESLint passed. `LEDGER-AUDIT-REPAIR` **6/6** (failed insert,
late unkeyed audit, suppressed row, concurrent scans, grace window and normal key), compensation
**16/16**, pure readiness/rollout **33/33**. The documentation checks are rerun after this edit.

**Remaining.** The local test MongoDB at `127.0.0.1:27018` became unreachable after the focused tests,
so the complete server suite and the DB-backed index-integrity rerun could not be made in this
session. The old `ledger_audit_repair` index remains in databases that already had it; it is listed
for the orphan-index cleanup in the ranking. No production database was read or changed.

## 2026-11-25 — Audit-recovery close-out: review, single-currency POs and reaper deadlines

**Scope.** The five ordered tasks for §27LL: documentation plus the complete server suite; a review
and simplification pass; an architecture keep/adjust/replace evaluation; single-currency purchase
orders with a legacy audit and focused tests; and per-reaper deadlines/outcomes for the transfer,
PO-claim and movement-receipt recovery work. No production read or write, index `--apply`,
database repair, commit, push, merge or deployment.

**Completed.**

- **Review.** Removed the unused `createWithName` field from `RequiredIndexSpec` and its only branch
  in the rollout service; no spec set it after the ledger index removal. The new purchase-order
  currency test then found that `createFromRestock` did not project `currency`, which made every
  restock draft fail the new rule; the projection now includes it. No other dead audit-recovery
  path was found, and no broad refactor was made.
- **Architecture.** The durable-outbox/confirmation design is kept with adjustments, not replaced.
  The verdict, rejected alternatives and revisit triggers are in
  `docs/AUDIT_RECOVERY_REVIEW_2026-11-25.md` §7; no code changed for the evaluation itself.
- **Purchase orders.** The model stores a validated three-letter code on the header and each line.
  Create, restock and DRAFT edit collect the referenced products' currencies and refuse a missing
  one (`409 PO_CURRENCY_REQUIRED`) or more than one (`409 PO_MIXED_CURRENCY`). Totals include
  `currency`; a legacy order with lines but no code returns `estimatedCost: null`, while an empty
  order returns `0`. `purchaseOrderCurrencyReport` plus `npm run audit:po-currency` are read-only,
  bounded, refuse the test database unless explicitly production is selected, and exit `0` clean /
  `1` findings / `2` NOT CHECKED. The development run read **107** orders, found **0** conforming
  and **107** with no resolvable product currency, and exited **1**; nothing was repaired.
- **Watchdog.** `runIntegrityRecoveryPass` takes `reaperTimeoutMs` (default **60 s**). Each reaper
  runs against a wall-clock timer, receives an `AbortSignal` and the same budget as Mongo
  `maxTimeMS`, and the three batch selectors apply it. The pass records a duration and
  `completed`/`timed_out`/`failed` per reaper. A stuck promise is abandoned before the existing
  `finally` releases the lease, so it cannot renew indefinitely. The TLI test supplies a
  never-settling transfer reaper with a **50 ms** deadline and proves `timed_out`, an aborted
  signal, a fast return and a lease the next owner can acquire.

**Verification.** Server typecheck and focused ESLint passed. Purchase-order core **13/13**,
receiving **18/18**, Restock → Draft PO **6/6**, TLI **6/6**, and the recovery/outbox/index set
**102/102**. `audit:po-currency --help` exited **0**; the development audit was read-only and exited
**1** with 107 findings. The first complete run failed only the two documentation-fact guards
(module count 258 vs 265 and record count 320 vs 321); both were corrected, the guard file passed
**9/9**, and the clean complete run passed **3,496 tests in 566 suites, 0 failed, 0 skipped, 0 todo**
in **124,272.3686 ms (2 m 04.3 s)**.

**Remaining.** The 107 development findings are legacy test data and have no resolution recorded;
production was not read. The watchdog cannot kill a native driver call — it abandons the promise
and relies on `maxTimeMS` plus the released lease. No deployment or mobile runtime check was made.

## 2026-11-25 — Audit recovery: exact-once indexes, bounded delivery and the PO undo race (§27LK)

**Complete locally. No commit, push, deployment or production data/index change.**

- **Eight required indexes.** `audit_outbox (businessId, dedupeKey)` (unique, under MongoDB's
generated name) joined `indexReadiness.ts`, the rollout targets and `migrate:required-indexes`.
Readiness and rollout share one spec and one order; `/api/health/ready` answers `503` when it is
missing or wrong-shaped. Review removed the speculative `ledger_audit_repair` index: the
confirmation and suppression paths address one row by `_id`, no repair scan reads the marker pair,
and the index would have taxed every ledger insert for no read. The marker fields stay; a future
repair scan should add its own partial index with the scan.
- **Bounded delivery.** `deliverAuditOutbox` claims and delivers one row under a 10-second
`AUDIT_OUTBOX_DELIVERY_TIMEOUT_MS` budget; every query and status write carries `maxTimeMS`, and a
timeout returns `pending` with the SENDING claim intact for the stale reclaim. The audit insert now
carries the same cap through a direct collection insert — Mongoose's save path copies only
writeConcern/checkKeys/session into the driver options, so `save({ maxTimeMS })` would look bounded
and not be — and `flushAuditOutbox`'s candidate scan is bounded too. The ordinary audit path stays on
`AuditLog.create`, preserving the failure-injection seam the H3 suites use. The dedupe key makes a
timed-out or late insert harmless.
- **PO undo race.** A directly audited movement now stamps `auditEnqueuedAt` on its ledger row and is
confirmed against that row (`auditRecordedAt`). A compensation writes `auditSuppressed` and removes
the audit before deleting the row; the confirmation refuses a suppressed or deleted row and removes
the audit it just inserted. Both compensators — the receive undo and the claim reaper — use the
shared `suppressMovementAudit`. The reaper previously deleted the ledger row before the audit, so an
audit landing in that window survived an undone movement.

**Docs.** `AUDIT_OUTBOX_RUNBOOK.md` opens with the index-first deployment sequence (read-only
preflight, guarded apply, a second read requiring `ready=yes changed=0 attention=0`); the
operational references state eight indexes, and the removed ledger row is gone. The review record is
`AUDIT_RECOVERY_REVIEW_2026-11-25.md`.

**Verification.** Typecheck passed; focused ESLint passed; readiness/rollout **33/33**;
`phase-index-integrity` **14/14** against `127.0.0.1:27018/inventoryai_test_db`; `AUDIT-OUTBOX` +
`AUDIT-HEALTH` **19/19** (including the forwarded-budget, bounded-insert and stalled-writer cases);
`phase13-receiving` + `phase07a-inventory-compensation` **28/28** (including the late-audit race);
`INTEGRITY-RECOVERY` and `phase04-inventory` passed in the combined 73-test run — the three failures
were the audit-failure injection suites, fixed by restoring the `AuditLog.create` seam and rerun
**28/28**; `test:audit-crash` **4/4 boundaries** with exactly one audit per case. Read-only dev
preflight (`inventoryai_dev_db`): **7 READY, 1 MISSING** (`audit_alert_delivery_event_recipient`),
`changed=0`, exit **1**; `inventory_transactions` has no `ledger_audit_repair` index, so the removal
loses nothing. **Remaining risk:** the code is not deployed and the alert-delivery index is missing
in dev, so a readiness-gated boot there would answer `503` until it is applied; the outbox unique
build can fail if a database already holds duplicate `(businessId, dedupeKey)` rows, which the
rollout refuses rather than resolves. A direct audit that never lands still has no automatic repair
scan; it raises `monitorAuditFailure` and the ledger marker, not a replay.

## 2026-11-22 — Overview stock filters: review, route tests and PR #364

**Purpose.** Review the committed-but-unmerged Overview stock-count fix across the dashboard, product
filters and mobile navigation, simplify it where it repeats itself, fix issues without weakening the
mutually exclusive classification, and prepare a focused PR. No merge, deployment or production data
change.

**Review changes.**

- Extracted `productListRoute()` so the four product cards share one ACTIVE-pinned route builder, and
  corrected the Total on-hand tile's hint (it opens Inventory, not a product list).
- The Products screen parses `stockStatus` through one label map. While a canonical status is active
  the list is pinned to ACTIVE and the All/Active/Archived chips are replaced by an "Active products"
  scope label; the legacy broad `lowStock`/`outOfStock` flags are ignored. Previously a member could
  switch a Low-stock view to Archived and see a count that was no longer the Overview card's count.
- The dashboard aggregation computes `available = quantity - reserved` once per product instead of
  repeating the expression in both stock conditions. OUT stays `<= 0`, LOW stays
  `0 < available <= minimum`; no classification was broadened or collapsed.
- Added `mobile/__tests__/overview-stock-filters.test.tsx`: all four product cards push the exact
  product route, the three statuses send the matching `stockStatus` with `status=ACTIVE`, Active sends
  none, and the pinned-ACTIVE/legacy-flag regression is covered.

**Verification.** Server and mobile typecheck pass. Focused DB suites (`SCALE-dashboard-counts`,
`phase04-inventory`, `phase11-intelligence`) are **33 pass / 0 fail / 1 mode-skip**. Focused mobile
Jest (`overview-stock-filters`, `profile-reachability`, `screen-focus-load`) is **20/20**. Server lint
on the touched files is clean; mobile lint reports only the three pre-existing
`set-state-in-effect` resolver errors (`products/index.tsx:89,99`, `inventory.tsx:61`). CI ran the
complete server suite: **3,335 tests / 538 suites — 3,334 pass, 1 fail, 0 skipped**. The only
failure is the inherited Q68 assertion (`ai-stress-assertions.test.mjs:61`, `false !== true`); that
test file and its fixtures are unchanged from `main`, so it is pre-existing and was not weakened.
The other six PR checks pass (mobile, compose-mongo, webauthn-e2e, secret-guard, attribution-guard,
dependency-review); the server check stays red only on Q68.

**PR.** [#364](https://github.com/nreffejzxc/inventory-ai/pull/364), `fix/overview-stock-filters` →
`main`, commits `ad0b874`, `5593854`, `9d6b819` plus this documentation. Open only; not merged or
deployed.

**Ranked follow-ups (planning only; none implemented).**

1. **Import progress/status for large files** — the earlier 3.5-minute apply still outlives the mobile
   timeout. A status endpoint keyed by the existing operation id would turn a timeout into progress
   or a safe resume; highest user impact from the recent device work.
2. **Rename or tighten the Inventory Low filter** — it is a row-level `available <= minimum` filter
   that includes zero-stock rows, so "Low stock" means a broader set than the product-level LOW card.
   Either exclude zero rows (canonical 0 < available <= minimum) or label it "At or below minimum".
   This is the largest remaining consistency trap in the same surface.
3. **Combined "Needs attention" product filter** — add one product-level low-or-out filter with a
   count, so triage does not require switching between two cards; the API currently exposes only the
   two disjoint statuses.
4. **Visible canonical stock filter on Products** — today the exact In/Low/Out status arrives only
   from an Overview deep link, and the only other control is Clear. Expose it as a chip or select so
   members can change the filter without going back to the Dashboard; this also makes the ACTIVE pin
   explicit instead of an invisible rule.
5. **Zero-row bridge on Inventory** — when the Out chip finds no rows but products are out of stock,
   show "N products have no stock row" with a link to Products → Out of stock. The demo tenant
   already demonstrates this mismatch and the current empty copy only partly explains it.
6. **Persist all product filters in the URL** — category, location, search and status currently
   initialize from params but are not written back, so back/refresh/share loses the working context.
7. **Per-chip counts** — return low/out facet counts with the inventory list so the chips show 11/0
   before a tap and an empty result is predictable.
8. **Share the stock classifier with the aggregation** — the product list and dashboard use the same
   rules but express them separately. A tested pipeline/expression helper (or a parity fixture) would
   stop future drift without changing the classification.
9. **Router test helper for query-string navigation** — Expo Router's test navigator kept its location
   after a push and did not unwind with back/replace in this suite. A documented helper would make
   future route tests less brittle; this suite avoids the issue by testing the route contract and the
   Products API payload separately.

## 2026-11-22 — Inventory and Overview action clarity

**Purpose.** Review whether Scan and Purchase Orders belong in the Dashboard Overview or beside the
Low/Out filters, evaluate the Low/Out actions themselves, and make only the changes that improve
everyday stock work. No server, deployment or production change.

**Decisions and changes.**

| Area | Change | Why |
| --- | --- | --- |
| Dashboard Overview | Kept the five count tiles as drill-downs; added a chevron and an accessibility hint, plus "Review products" / "Restock products" subtitles on Low and Out. | Scan and New PO already sit in Quick actions and Purchase orders has Procurement; adding them to Overview would duplicate actions and crowd the counts. The hint makes the existing drill-down discoverable. |
| Inventory actions | Removed the top Scan + Purchase Orders button row. Scan is now the barcode action inside the search field; Restock list and Purchase orders are shortcut rows with subtitles and chevrons. | Search-first layout, one obvious way to scan, and both STAFF-needed routes preserved — STAFF cannot open the Dashboard, so removing them entirely would strand them. |
| Inventory filters | Added an **All** choice, a live "N stock rows …" count with **Clear**, and made Low/Out mutually exclusive. | The row flags cannot both be true (low is 0 < available ≤ minimum; out is 0), so selecting both previously returned an empty list. The Restock list remains the combined product-level view. |
| Inventory out empty state | Explains that a product with no stock at any location has no inventory row, and points to Products → Out of stock. | The demo tenant has one out-of-stock product but no out-of-stock row; the old "Nothing is out of stock" message contradicted the Dashboard. |
| Products | Replaced the standalone "Scan a barcode" button with the same in-search action. | Consistency with Inventory and less vertical chrome. |
| Shared search field | Optional `onScanPress` action with a 44 px target and accessibility label. | One reusable control; no new screen or route. |

**Verification.** Mobile typecheck passes. Jest screen suites **11/11** (`profile-reachability`,
`screen-focus-load`). On the CPH1969 development build: Dashboard Low → **4 products low stock**;
Out → **1 product out of stock**; Inventory Low → **11 stock rows low on stock**; Out → **0 rows**
with the explanatory empty state; the search barcode action opens **Scan Barcode**. ESLint reports
only the three pre-existing `set-state-in-effect` resolver errors (`inventory.tsx:61`,
`products/index.tsx:89/99`); none was introduced here. Evidence:
[`evidence/ui-review-2026-11-22/`](evidence/ui-review-2026-11-22/README.md).

**Not completed / follow-ups.** No combined row-level "low or out" filter: the API exposes two
mutually exclusive row flags, so it would need a new `needsAttention` query parameter; the Restock
list is the combined view today. The filter summary is text, not per-chip counts. No server, merge,
deploy or production change was made.

## 2026-11-21 — server dependency patch and production verification

**Dependabot PR #362, merged as `fe646c1f3714ffc0a9b6087df0946a279d4a4df5`.** The server-minor-and-patch
group moved Mongoose **9.12.1 → 9.12.2** and typescript-eslint **8.72.2 → 8.73.0**. Mongoose 9.12.2
includes query sanitizer/projection hardening and connection-retry fixes; typescript-eslint is
development tooling only. No application source changed.

**Verification.** All seven required checks passed. `node scripts/verify-production-deploy.mjs
--sha=fe646c1…` returned `verified: true` after **7** attempts and **61.3 s**: health/readiness/liveness
**200**, database `connected`, exact commit. The installed Android app loaded the authenticated
dashboard through the updated backend with **113** active products and **26,975** on-hand quantity.
No mobile or native change was made, so the existing OTA remains current and no APK rebuild was needed.

---

## 2026-11-21 — repository audit and DEV-10 completion

**Complete locally; CI is the merge gate.** The repository had one genuinely unfinished delivery:
PR #355 (DEV-10) was open and `DIRTY`, with approved CI fixture proof, Dependabot security grouping
and a future roadmap. Its branch was based on the 2026-11-19 tree and conflicted with later records.
The changes were reconstructed on current `main` — code, workflow configuration, the new roadmap page
and the documentation references — rather than merging the stale branch or rewriting history.

**Branch audit.** Thirty remote branches were verified as merged by PR (or, for
`docs/plat8-assessment`, identical to the merged #322 content) and deleted. The open #355 branch is
superseded by the rebuilt branch; the closed scratch #319 remains because its diff is the deliberate
WebAuthn negative-control edit, not work to ship. Local refs with no upstream were checked against
`main`: their evidence directories, the centavo fix and the product-form tests are already present.
Several earlier evidence branches remain recoverable from Git history but had no unmerged code.

**Verification.** `node scripts/test-workflow-invariants.mjs` — **PASS, 5 fixture repositories**;
`node scripts/check-workflow-invariants.mjs` — **PASS**, 9 controls, 4 workflows, 15 action refs,
9 jobs, 2 Mongo image refs, Node 24; `node scripts/check-docs.mjs` passes with the new page linked;
`git diff --check` clean. The change touches no server or mobile runtime, so no Render deploy or OTA
is required. No production data, account or configuration was changed.

---

## 2026-11-21 — release delivered, deployed and production-tested

**Complete and observed in production.** This session closed the four remaining follow-ups and
delivered the working tree rather than adding another review round.

**The four follow-ups.**
1. **Stale-reporting regression.** Added a dashboard test that keeps earlier figures on screen after
a failed refresh, shows `Showing earlier data — pull to retry.`, keeps the What's New card reachable
below the warning, and clears the warning after retry. The release-notes suite passes **32/32**.
2. **Documentation and release note.** Added a new top `RELEASE_NOTES` entry describing the currency
correction, mixed-currency price scope and stock-cover behaviour, and recorded the release outcome
here and in [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) §5.
3. **Warning investigation.** The complete-suite log's only recurring notices were **107** transient
`MongoDB connection lost` fixture messages with zero server-selection failures. A focused phase07b
unit run produced no Mongoose deprecation warning, so no model or runtime change was made.
4. **Deployment verification.** The §27KP verifier, health aliases and ranked refresh were already
implemented; the deploy/health contract tests passed **26/26**.

**Delivery.** The working tree moved from `feat/product-currency-resolution` to `main` without
conflict. A direct push was rejected (`GH006`, PR-only, seven required checks), so commit `1f7e94c`
was pushed on `release/2026-11-21-currency-deploy` and merged as PR #359 at
`ae6ec297d8f39f425f17dc95d4b04590635c2f4c`. The first CI run failed `attribution-guard` because the
commit carried a generated-by footer; the footer was removed and the amended commit passed all
seven checks.

**Production proof.**
- `node scripts/verify-production-deploy.mjs --sha=ae6ec29…` returned `verified: true` after **5**
  attempts and **60.9 s**: health/readiness/liveness **200**, database `connected`, exact commit.
- OTA `eas update --channel production --environment production --platform android` published
  group `095457c2-e427-4805-b17d-0f945812e701` for runtime **1.0.2** at commit `1f7e94c`. The
  installed app on the CPH1969 device showed the new note, the three points, and the acknowledged
  state after `Done` (the card did not return).
- The demo-tenant product `DEMOSKU-112` opened with `Select a currency…`; choosing **PHP**, entering a
  reason and checking the reconfirmation saved successfully. The detail page then showed
  `PHP 4,700.00` and `PHP 6,290.00` with an updated timestamp.
- The assistant answered a production stock-cover question with **149** units at Main Warehouse, a
  **30-day** window, **no** stock-out rate, no days-of-cover estimate, and the explicit statement
  that stock-out is a movement proxy rather than confirmed sales.

**Resource and data note.** One OTA publication, one successful seven-check CI run, one Render deploy
and one intentional write in the demo test tenant. No migration, seed, deletion or real-tenant write
was made. A scratch screenshot and UI dump remain untracked and are not part of the release.

## 2026-11-21 — currency code review and complete-suite verification

**Scope.** Reviewed all uncommitted currency changes — product service/controller/routes, validation,
audit action, mobile form/API/labels, the AI price-comparison tool and the FX service — and
simplified or corrected only what was provably wrong or duplicated. No server safeguard, audit
field, currency scope rule or no-fallback FX rule changed, and no recommendation was implemented.

**Review findings and corrections.**
1. The mobile edit form sent `currencyCorrection: { reason, priceReconfirmed }` while the endpoint
   reads top-level fields, so a real correction from the app would have failed validation. The form
   and API wrapper now send top-level `reason` and `priceReconfirmed: true`, matching
   [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) and the server tests; the focused test asserts it.
2. A legacy row holding a non-canonical code such as `php` was normalised to `PHP` by the form, so
   the UI hid the correction the server requires for the raw value. The comparison now uses the
   exact stored code, and a new mobile test proves the reason/reconfirmation fields appear.
3. `findProducts` returned a currency-ambiguity note when a price-ranked search simply matched no
   products. It now returns a plain “No products matched this search” page, and AI45 covers the
   empty case. AI-18's page-return count guard was updated (17 → 18) for the third `findProducts`
   page path.
4. Create, ordinary edit and currency correction built the same 13-field product payload three
   times. They now share `productWritePayload(v)`; no field or validation changed.

**Verification.** Server `npm run typecheck` and mobile `npm run typecheck` pass; the focused mobile
form suite passes **6/6**. The first complete run reported **3,334 tests / 538 suites, 3,333 passed,
1 failed, 0 skipped**, exit **1**, **1,921,771.2591 ms**; the sole failure was the stale AI-18 count
guard, not a product regression. After updating it, AI-18 unit passed **3 pass / 1 DB-suite skip**,
and the complete suite was rerun on the final tree: **3,334/3,334 passed across 538 suites, 0 failed,
0 skipped, 0 cancelled**, exit **0**, **1,877,787.3521 ms**. The log recorded **107** transient fixture
`MongoDB connection lost` notices and **0** `MongooseServerSelectionError` entries; all currency and
FX suites passed. `check-docs` reports **71 active / 48 living**, the five documentation suites pass
**31/31**, and `git diff --check` is clean.

**Recommendations and limits.** Six new and six existing candidates are ranked in
[`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) §6 (2026-11-21): immutable currency/price snapshots,
dependency-aware correction, FX age bands, correction evidence, rounding policy and opt-in converted
comparison are new. Only the focused mobile form suite was run, not all mobile Jest; no live FX or
provider call was made. No production data, migration, model configuration, commit, push, merge or
deployment was touched.

## 2026-11-21 — stock-coverage suite proof and ranked remaining candidates

**Scope.** Ran the complete server unit and DB suites on the current stock-coverage tree (§27KQ),
without editing source while they ran, then reviewed `getProductStockCoverage`, its tests and the
earlier live audit. No genuine regression was found, and no runtime source or model, fallback or
reasoning configuration was changed.

**Unit suite.** `cd server && npm run test:unit` → **2,321 tests across 472 suites: 2,244 passed,
77 deliberately skipped, 0 failed**, exit **0**, **59,565.0832 ms**. The 77 skips are the DB-backed
suites inside mixed files, skipped visibly by `TEST_MODE=unit`.

**DB suite.** `npm run test:db` → **1,231 tests across 271 suites: 1,110 passed, 120 skipped,
1 failed**, exit **1**, **817,686.5622 ms**. The failure was
`phase07b-auth-security.test.mjs` → “skipSuccessfulRequests survives a window reset on the per-IP
bucket”: the final relock returned 401 instead of 429 because the 5-second per-IP window expired
between the two post-reset failures on the loaded machine. Rerun alone with `TEST_MODE=db` it
passed **27/27**, exit **0**, **66,690.5835 ms**. No coverage suite failed: AI-118 and the semantic
metrics suite passed in both applicable modes, and the Phase 06 turn regressions passed in DB mode.
The DB log also carries the expected fixture `MongoDB connection lost` notices; they produced no
failed assertion. Unit and DB modes both include the mixed files, so their sums are not comparable
to a one-pass full-suite total.

**Coverage review and ranked candidates.** `getProductStockCoverage` remains a one-product,
one-window estimate over `STOCK_OUT`, using current available quantity and returning a null
estimate with no movement; it is a movement proxy, not confirmed sales. The ten remaining
candidates and their order are recorded in
[`INVENTORY_AI_FOLLOWUP_ASSESSMENT.md`](INVENTORY_AI_FOLLOWUP_ASSESSMENT.md) §3 (2026-11-21
refresh): an evidence/confidence gate, days-to-minimum, catalogue-wide run-out ranking,
stockout-censored demand correction, outlier-resistant estimation, intermittent-demand handling,
transfer-aware location coverage, a coverage outcome ledger, supplier/PO-aware restock and
controlled stock-out reason codes. Ranks 1, 2, 4, 5, 6, 7 and 8 are new; 3, 9 and 10 were already
recorded. Nothing was implemented.

**Documentation and checks.** Added the ranked section to the follow-up assessment, added the
pointer in [`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md) §6 and
recorded this session here. `node scripts/check-docs.mjs` reported **71 active / 48 living** and
the five documentation suites passed **31/31**. `git diff --check` is clean.

**Limits and remaining work.** The six-question live coverage evaluation was not rerun, so the
current live selection/use rate is still unproven; a repeat ledger remains necessary. The phase07b
per-IP window test is still timing-sensitive under a fully loaded DB suite and should be stabilised
separately if it recurs. No production data, migration, model configuration, commit, push, merge or
deployment was touched.

## 2026-11-20 — currency correction, mixed-currency comparisons and bounded FX retry

**Currency hardening, server/mobile/tests/docs.** Completed the three requested follow-ups without
changing the unrelated AI-118, release or reliability work.

**Currency edit guard.** `product.service.update()` now separates the stored exact code from the
requested code. An ordinary PATCH can omit `currency` while a valid code exists or repeat that exact
code; a different code is refused with `CURRENCY_CORRECTION_REQUIRED`. Clearing and a legacy row
with no valid code are refused as before. The new correction controller validates a partial product
payload plus a 3–500-character reason and literal `priceReconfirmed: true`, then calls the same
service with a `ProductCurrencyCorrection`. The service independently re-checks reason/reconfirmation
(for direct callers), refuses a same-code correction with `CURRENCY_CORRECTION_NOT_APPLICABLE`, and
records `PRODUCT_CURRENCY_CORRECTED` with `previousCurrency`, `currency`, `reason`, `priceReconfirmed`
and changed fields. The route is `POST /api/products/:id/currency-correction`, requires
`products.manage` and is tenant-scoped.

**Mobile correction flow.** `ProductForm` compares the selected code with the initial product. An
ordinary edit still calls `productsApi.update`; a changed code reveals a reason field and a
reconfirmation chip, refuses to submit without both, then calls `productsApi.correctCurrency` with
the edited fields and correction metadata. The legacy product with no code follows the same
correction path. `ProductInput.currencyCorrection` and the API wrapper were added; the existing form
test mock and expectation were updated.

**Mixed-currency ranking and filtering.** `productService.priceCurrencies()` groups the whole
matching set by exact stored code, including `null`. `findProducts` uses the named ISO code when the
member supplied one; otherwise it uses the single unambiguous code or blocks the comparison,
returning `priceRankBlocked` / `priceFilterBlocked`, the groups and no items. `productService.list()`
also refuses a price ceiling or ranking without exactly one recorded currency, so direct service
callers cannot bypass it. Unrecorded prices stay `null`, are excluded from rankings and never match
a ceiling. An explicit code scopes both the ceiling and the ranking and returns
`priceFilterCurrency`/`priceFilterNote`.

**FX retry.** `exchangeRates.ts` adds a per-pair in-flight map, a 256-entry negative cache starting
at 30 seconds and doubling to a 5-minute cap, and counters `negativeCacheHits` and
`coalescedRequests`. A successful quote deletes the negative entry; a failure returns `null` and
never a guessed number. The existing six-hour positive cache, seven-day rate-age check, structured
warning and `/api/health.exchangeRates` publication are intact; `/ready` and `/live` do not depend on
FX state.

**Tests and verification.** Currency unit mode passed **17/18 with the DB suite skipped** (0 failed);
DB mode passed **8/11 with the unit suite skipped** (0 failed). AI-45 DB passed **14/15 with the unit
suite skipped**; the mixed-currency case proves a PHP/USD/unrecorded set blocks both a ceiling and a
ranking, while an explicit PHP or USD code returns only that currency. Phase 23 and documentation
guards passed **41/41**, including the route inventory's **127 = 70 + 24 + 33 + 0** split and the
record-count/index checks. INTEGRITY-RECOVERY passed **17/17**; phase04 catalog plus phase20
filter/pagination passed **47/47**. Audit-label parity passed **8/8** after
`mobile/lib/auditLabels.json` gained "Currency corrected"; the mobile audit-label suite passed
**4/4**. Server `tsc --noEmit` and focused ESLint pass. Mobile typecheck, the focused product-form
Jest suite **5/5** and focused ESLint pass. `check-docs` reports **71 active / 48 living**, and
`git diff --check` is clean. Documentation was updated in
`PRODUCT_CURRENCY.md`, `INTEGRITY_RECOVERY.md`, `SYSTEM_SPECIFICATION.md`, the Firebase auth design
§2.6, `CLAUDE.md` and `PHASE_HISTORY.md`.

**Limitations.** No full server suite was run in this session. Mixed-currency blocking deliberately
ignores `inStockOnly`, so an out-of-stock other-currency row can still block; an explicit code scopes
around it. The ordinary product list has no price sort, so a future list-level price control must
reuse the same single-currency guard. FX failure state remains process-local, with no durable alert
or second provider. No production data, migration, live FX outage, commit, push, merge or deployment
was touched.

## 2026-11-20 — run-out regressions and live coverage audit

**AI-118 follow-up, tests/docs/live evaluation.** Added **Q7b** (no tool call on the first draft) and
**Q7c** (a second failed coverage attempt) to `phase06-ai-behavior.test.mjs`. Q7b asserts the one
corrective re-ask, the coverage call and the 6-unit/4-unit/15-day stored answer with only
`getProductStockCoverage` used. Q7c asserts the correction is issued once, the turn stops after the
second draft, and the stored text is exactly the existing ungrounded sentence with no quantity or
forecast. Q7 and Q8 were not edited. The focused suite passed **16/16**.

**Live run.** `AI_TEST_ALLOW_PAID_MODELS=true npm run eval:stock-coverage` ran the six fixed
paraphrases against the current OpenRouter configuration (`openai/gpt-oss-20b`, two fallbacks) and a
disposable development tenant seeded with 14 products, 22 stock rows and 30 movements. The tenant
was removed in `finally`; no model, fallback, reasoning or web setting was changed and no production
data was read. The script exited **1 by design** because coverage was not selected in every turn;
there were **0 errors** and no infinite-cover claims.

| Question | First tool | All tools | Coverage | Corrected | Outcome |
| --- | --- | --- | --- | --- | --- |
| `how-long` | `searchProducts` | `searchProducts` | not selected | yes | ungrounded after one correction |
| `days-of-cover` | `findProducts` | `findProducts`, `getProductStockCoverage` | later | no | 45 days |
| `run-out-soon` | `findProducts` | `findProducts`, `getInventory`, `getProductStockCoverage` | later | no | about 100 days |
| `stock-coverage` | `searchProducts` | `searchProducts`, `getProductStockCoverage`, `getInventory` | later | no | quantity only; estimate and caveat omitted |
| `until-runs-out` | `searchProducts` | `searchProducts`, `getProductStockCoverage` | later | no | about 120 days |
| `longer-at-rate` | `findProducts` | `findProducts`, `getProductStockCoverage` | later | no | about 120 days; explicit stock-out caveat |

Summary: **0/6 first-read coverage, 5/6 coverage anywhere, 1 correction, 0 errors, 0 exact
proxy-caveat phrases, 0 infinite claims**. Manual reading found **1/5 grounded answers** explicitly
saying stock-out includes sales, usage, damage or write-offs; three named the stock-out/outflow
basis without that boundary, and `stock-coverage` omitted the estimate entirely. The run used 3–5
calls per turn, 5.6–45.8 seconds, and recorded about **$0.007846** of turn cost. It is one sample,
not a selection-rate guarantee.

**Findings.** First-choice selection is structurally unlikely for name questions because the tool
accepts only id/SKU/barcode; the model must search first. A successful coverage read does not
guarantee the answer uses it (`stock-coverage`). The one correction can fail (`how-long`) and then
correctly degrades. The proxy caveat is not reliably repeated by the model. These are ranked as
recommendations in §27KO and in
[`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md) §6; none is
implemented in this pass.

**Verification and limitations.** Phase 06 **16/16**; AI-118 unit **5 pass / 1 skipped** and DB
**8 pass / 1 skipped**, both 0 failed; `npm run typecheck`; focused ESLint; documentation tests
**31/31**; `check-docs` **71 active / 48 living**; `git diff --check`. The complete server suite was
not rerun. The six-question run is evidence from one configured model and one development seed; it
does not prove production selection, reliability under other phrasings or answer quality in every
language. No production data, migration, commit, push, merge or deployment was performed.

## 2026-11-20 — run-out correction and bounded live selection evaluation

**AI-118 follow-up, server/tests/scripts/docs.** Completed the three requested follow-ups without
touching the unrelated currency or reliability work.

**Selection enforcement.** Added `asksForStockCoverage()` to `answerCompletion.ts`: it recognises the
run-out/stock-cover/“how long” family but deliberately not ordinary stock counts, low-stock lists or
delivery-duration questions. In `ai.service.ts`, a run-out answer that did not successfully use
`getProductStockCoverage` is discarded; one corrective re-ask names the exact-one-identifier rule,
the optional location and the bounded window. A second miss ships the existing
`UNGROUNDED_ANSWER` sentence, so a plausible forecast from a stock quantity cannot pass. The tool's
movement-proxy caveat and null `daysOfCover` behaviour are unchanged.

**Q7 proof.** The DB-backed turn now starts with the common wrong choice (`getProduct`), tries to
answer from its quantity, then receives the corrective re-ask and calls coverage. The test asserts
`toolsUsed = getProduct,getProductStockCoverage`, the 6-unit/4-unit/15-day figures, the proxy caveat
and Inventory records provenance. Q8 still proves no stock-out history returns null cover.

**Review.** The coverage executor keeps the whole-set `productAvailability` aggregate, one
exact-identifier resolution, the business-scoped location check and the ledger totals; each is
needed for accuracy or isolation. The paraphrase predicate is now shared by the turn loop and the
evaluator. No distinct schema, isolation, whole-set, null-rate, archive or identifier regression was
removed.

**Live evaluation.** `server/scripts/eval-stock-coverage.mjs` and the `eval:stock-coverage` script run
at most six paraphrases against the CURRENT configured model on a disposable development tenant.
They record first/all tools, whether the correction fired, model, route, calls and a bounded answer
excerpt to `.tmp-stock-coverage-live.json`. The harness refuses a non-development database and a
run without `AI_TEST_ALLOW_PAID_MODELS=true`; it does not change model, fallback, reasoning or web
configuration and is not registered in the test runner or CI. `--validate-only` proves all six
questions classify and makes no provider or database call.

**Verification.** `npm run typecheck` and focused ESLint passed. `AI118-stock-coverage.test.mjs`
unit mode passed **5/6 with the DB suite skipped**; DB mode passed **8/9 with the unit suite
skipped**. Phase 06 behavior passed **14/14**, including Q7 and Q8. `eval:stock-coverage
--validate-only` passed for **6/6** paraphrases with no provider call. Documentation guards passed
**31/31**. The complete server suite passed **3,311/3,311 tests across 538 suites**, with **0 failures, 0 skips and 0 cancelled** (exit 0, `--test-concurrency=2`, 1,840,452.9 ms).

**Limitations.** No live-model run was executed at that point, so the harness proved its bounded
setup and the scripted correction path, not the configured model's real selection rate. A live run
spends quota and needs separate approval. The disposable tenant is removed in `finally`; a hard kill
can leave it for inspection. No production data, migration, commit, push, merge or deployment was
performed. The approved live run and the new Q7b/Q7c regressions are recorded in §27KO.

## 2026-11-20 — currency follow-up review, AUTH-03 stabilization and full-suite proof

**Server, tests and documentation, §27KK/§27KL follow-up.** Completed the three requested follow-ups
without touching the unrelated AI-118 work.

**Module count and documentation.** `CLAUDE.md` states **245** `server/src` `.ts` modules, matching
`find server/src -name '*.ts'`. `phase-docs-fact-drift` passed **9/9**; all documentation guards
passed **31/31** across 6 suites; `check-docs` reports **71 active documents / 48 living reference
documents** within cadence.

**AUTH-03 capped-session stabilization.** The expired-session fixture was TTL-eligible, so a
post-request `findById` could return `null` under a full-suite sweep. The case now creates a live
session, expires that known row, asserts the `401 SESSION_REVOKED` refusal, explicitly deletes the
fixture, and asserts the cleanup. Case 6 retains the live near-cap proof that a failed renewal does
not move the session cap. The focused suite passes **17/17** in DB mode (one unit suite skipped).

**Receipt/CLI review.** `runMovementReceiptMaintenance` now uses one `pruneItem` builder for dry-run
and apply reports; a `noop` recovery is no longer counted as a completion; and the CLI usage now
states that `--limit` bounds unfinished and completed rows separately. The resolver and receipt CLI
parser-only cases were folded into their existing apply cases, so the resolver suite is **13/13** and
the receipt CLI suite is **9/9** without losing any default/apply, bounds or exit-code assertion.
The receipt recovery suite remains **8/8** DB cases.

**Verification.** Typecheck, focused ESLint, resolver CLI **13/13**, receipt CLI **9/9**, receipt
recovery **8/8**, AUTH-03 **17/17** in DB mode, docs guards **31/31** and fact drift **9/9** passed.
The complete server suite passed **3,310/3,310 tests across 538 suites** (`--test-concurrency=2`),
with **0 failures, 0 skips and 0 cancelled** (exit 0; 1,832,650 ms).

**Limitations.** The full suite runs against the shared test database and emits transient MongoDB
reconnect warnings, but no assertion failed. The AUTH-03 cleanup assertion proves the fixture was
removed; it does not assert a post-request read of a TTL-eligible row, because that read is inherently
racy. No production data, migration, commit, push, merge or deployment was performed.

## 2026-11-20 — currency rate metrics, resolver CLI proof and ranked follow-ups

**Server, tests and documentation, §27KL.** Completed the four follow-ups to the §27KJ currency
work without touching the uncommitted AI-118 or reliability changes.

**Rate visibility.** `GET /api/health` now returns `exchangeRates`, the existing
`exchangeRateAvailability()` snapshot: status, request/cache-hit/verified/same-currency/stale/
unavailable counts, and the last verified date, failure timestamp and failure kind. It contains
aggregate process state only — no tenant, product, request, URL, API key or provider body. The
legacy endpoint remains `200` while the process is up; `/api/health/live` and `/api/health/ready`
are unchanged and never consult this snapshot. A missing or stale rate still returns no converted
price, exactly as before, so the new field cannot introduce a fallback.

**Resolver CLI.** `server/scripts/resolve-product-currency.mjs` now exports `runCli`; the direct-execution guard keeps imports inert, and the utility helpers stay private.
Dependencies are injectable, so the command can be tested without MongoDB. `runCli` preserves the
existing write contract: dry run is the default, `--apply` is explicit, the test database is
refused, production writes need `RESOLVE_PROD_CONFIRM=RESOLVE-PRODUCTION-CURRENCY`, invalid evidence
is rejected before connecting, and exits stay `0` clean / `1` findings / `2` NOT CHECKED. Template
mode is read-only. `unresolvedCurrencyCandidates()` reads one extra row so a capped template can be
distinguished from a complete one; at 5,000 rows the CLI prints a clear stderr warning and tells the
operator to resolve that batch and rerun. The cap is exported as
`MAX_CURRENCY_RESOLUTION_ENTRIES`.

**Tests and citations.** `CURRENCY-RESOLVER-CLI.test.mjs` adds 13 database-free cases for empty and
populated templates, the truncation warning, `--out`, dry-run, apply, all five unresolved fields,
invalid arguments (including `--out` and `--business` in evidence mode), test-database refusal,
unreachable MongoDB, unreadable/invalid evidence, production confirmation and help. It is classified
as a pure suite in `run-tests.mjs` with the **§27KL** citation; the existing currency suite keeps
**§27KJ**. Its DB suite now inserts **5,001** unresolved rows and proves the real candidate read
returns **5,000**, marks the result `truncated: true` and excludes the probe row. The health test
injects a fixed snapshot and proves `/api/health` publishes it while `/ready` and `/live` do not.

**Documentation and ranked work.** Added `§27KL` to `docs/DEVELOPMENT_ROADMAP.md`, raised the record
count to **295**, and added the table/index entry to `CLAUDE.md`. `docs/PRODUCT_CURRENCY.md` now
documents the health field, the 5,000-row warning, the CLI test commands and 12 ranked proposals.
`docs/MONITORING.md` includes the response field and its process-local/public limits. The proposals
are not implemented; the highest-value dependencies are durable cross-instance rate telemetry and
an alert owner, followed by conversion provenance and resumable review batches.

**Verification.** `npm run typecheck` passed and focused ESLint on the changed route, service,
script and tests passed. `CURRENCY-RESOLVER-CLI.test.mjs` passed **13/13**; the focused health suite
passed **24/24** (5 suites); the currency suite passed **13/14** in unit mode (1 skip) and **6/8** in
DB mode (3 skips) with zero failures, including the 5,001-row cap proof. Documentation guards passed **31/31** across 6 suites and
`check-docs` reports **71 active documents / 48 living reference documents** within cadence.

**Limitations.** The rate counters are per process and reset on restart; they are not a
cluster-wide or durable metric and are not a readiness gate. No live ECB request was made. The
complete server suite was later rerun at `--test-concurrency=2` and passed **3,310/3,310 tests
across 538 suites**, with no failures or skips. The 12 ideas are recommendations only. No production
data, migration, commit, push, merge or deployment was performed.

**Currency follow-up review (2026-11-20).** Added a real-database cap test: 5,001 unresolved products
return exactly 5,000 rows with `truncated: true`, and the extra probe row is excluded. The CLI review
narrowed the template projection to `name`, kept the parser/output helpers private, removed duplicate
parser assertions, and rejects `--out`/`--business` in evidence mode instead of silently ignoring
them. Focused checks: typecheck and ESLint passed; CLI **13/13**; currency unit **13 passed/1
skipped**; currency DB **6 passed/3 skipped**; docs guards **31/31**; `check-docs` **71 active / 48
living**. No complete server suite was rerun in this follow-up, so no new full-suite count is claimed.

## 2026-11-20 — assistant audit, archived-stock correction and bounded run-out read

**Server, tests and documentation; AI-118.** Audited the complete assistant read path against the
code, not the feature list: HTTP/SSE and conversation persistence, model routing, the 22 read-only
tools and their services, the grounded answer finalizers, and the mobile chat entry points. The
feature matrix and remaining boundaries are in
[`AI_ASSISTANT_AUDIT_2026-11-20.md`](AI_ASSISTANT_AUDIT_2026-11-20.md).

**Correctness fixes.** `getProductsByLocation` now filters to `ACTIVE` products, so a retired product
cannot be presented as current shelf stock. `getProduct` now requires exactly one of id/SKU/barcode;
before, a call carrying both an id and a SKU silently preferred the id and could return a different
product than the one named. The dead-stock description now distinguishes a bounded `from` window from
the whole-ledger default.

**New read.** `getProductStockCoverage` takes one identified product, an optional location and a
7–365 day window (default 30). It sums availability over every matching inventory row and `STOCK_OUT`
units over the same scope, then returns the average daily outflow, days of cover and a 30-day
run-rate projection. Transfers, stock-in and adjustments are excluded. A no-movement window returns
`daysOfCover: null`; stock-out is labelled a movement proxy, not confirmed sales. Missing/foreign
locations and products are refused. No write tool, model configuration or provider was added.

**Verification.** `npm run typecheck`, targeted ESLint, the AI-2 read-only scan, AI-118 unit and DB
suites, Phase 06's 22-tool catalogue suite, the four documentation guards and the focused OpenRouter
all-tools rerun pass. The full server run returned **3,277 tests / 535 suites: 3,274 passed, 3
failed**. The OpenRouter failure was the old 20-tool list, fixed and rerun green; the other two were
remote MongoDB connection timeouts in DEMO-4 (green on rerun) and PLAT-8 (its fixture could not
establish a connection on two reruns; the Atlas replica set reported no primary, then TLS socket
timeouts), neither on the AI path. No production data, migration, commit, push or deployment was
touched.

**Follow-up — end-to-end run-out turn and review.** The Phase 06 DB-backed suite now has `Q7` and
`Q8`. `Q7` asks a run-out question, proves `getProductStockCoverage` is offered to the provider, the
turn executes it, the stored answer carries the current quantity, the 10-day stock-out basis and the
proxy caveat, and provenance names `Inventory records`. `Q8` proves a product with no stock-out in
the window returns `daysOfCover: null` and the answer refuses to say “forever”. The provider is
scripted, so these tests prove the offer → selection → execution → persistence contract, not live
model judgement. The tool now takes the window and `asOf` from one clock and uses a clearer
`daysOfCover` branch; arithmetic, location scoping, tenant isolation and the permission gate are
unchanged. Focused checks: typecheck and targeted ESLint pass; Phase 06 DB passes **14/14**; AI-118
passes **8/8** DB cases (one unit suite intentionally skipped in DB mode); the OpenRouter workload
passes **6/6** runnable tests with four DB-independent suites intentionally skipped, including the
all-tools turn. The complete server run after these changes: **3,297 tests / 537 suites, 3,296
passed, 1 failed**. The only failure was PLAT-8’s race fixture, whose child process could not
connect to MongoDB (`MongooseServerSelectionError` after 15 s); its assertions never ran, and it
passed **1/1** on a focused rerun. That is an Atlas connection timeout, not a code or AI-path
failure. The previous AUTH-03 full-run fixture failure and the `CLAUDE.md` 244-vs-245 module-count
drift did not recur; the count is corrected to **245**.
The ranked follow-up opportunities, with benefits, dependencies and priorities, are in
[`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md) §6; none is implemented
here. No production data, model configuration, commit, push or deployment was touched.

## 2026-11-20 — post-commit proof, receipt recovery and Pending Operations

**Server, mobile, tests and documentation, §27KK.** Completed the five requested reliability tasks.
No production data, migration, commit, push or deployment was touched.

**Post-commit 503.** All four keyed movement controllers now raise a test-only `503
TEST_FAULT_AFTER_COMMIT` only after the service has committed, gated on `TEST_MODE`/`NODE_ENV=test`
and an explicit header, and impossible under `NODE_ENV=production`. The DB test proves the first
delivery fails after the receipt and ledger are durable, then the same key replays the committed
result with one ledger row, one receipt and unchanged stock. The test waits for the middleware's
asynchronous failed-claim release before retrying; the momentary 409 is a transport window, not a
second movement.

**Fresh review.** The ledger proof in attention resolution accepted any row carrying the movement
operation id. Recovery now requires the row's kind, product, location, previous/new quantities and
movement quantity to match the receipt, and the exact-snapshot path requires an arithmetically valid
snapshot. A contradictory ledger row becomes `REQUIRES_ATTENTION` with no audit; a new DB case
corrupts a ledger quantity and proves it is not resolved. Retention was also tightened: a completed
receipt is pruned only while its matching ledger row still proves the movement, and a ledger-less
row is blocked and kept. The review kept the existing key identity and proof order intact.

**Operator recovery.** `recoverStaleMovementReceipts` and `runMovementReceiptMaintenance` share the
proof hierarchy, scope by business, use a 60-second stale threshold and 30-day completed-retention,
and never auto-delete attention or unfinished rows. The scheduler runs the pass under the existing
MongoDB integrity lease. `npm run recover:movement-receipts` is dry-run by default and supports
`--apply`, `--with-production`, `--older-than-minutes`, `--retention-days`, `--limit`,
`--business=<24-hex-id>` and JSON output, with `0/1/2` exit codes. Recovery and pruning write tenant
audit events `MOVEMENT_RECEIPT_RECOVERED` and `MOVEMENT_RECEIPT_PRUNED` under entity type
`STOCK_MOVEMENT_OPERATION`; neither includes the idempotency key.

**Status and mobile.** `POST /api/inventory/operations/status` is authenticated, business-scoped and
returns `COMPLETED`, `PROCESSING`, `RECOVERY_PENDING`, `REQUIRES_ATTENTION` or `UNKNOWN` plus a
support reference and timestamp, never the key or stored answer. A stale transport claim is
`UNKNOWN` because the handler may have committed before the claim went stale. Phase 23's route
inventory is now **124 = 69 permission-gated + 24 authenticated + 31 public + 0 role-gated**.
Mobile records gained a bounded label/request descriptor, and the new Pending Operations screen
lists the signed-in account's attempts saved on this device, checks status, explains each state and
retries under the original key after confirmation. The raw key remains inside `lib/idempotency.ts`.

**Verification.** Server and mobile typechecks passed; focused server and mobile ESLint passed. The
post-commit/status suite `INVENTORY-IDEMPOTENCY.test.mjs` passed **17/17**; the new
`MOVEMENT-RECEIPT-RECOVERY.test.mjs` passed **8/8** DB-backed cases; mobile
`idempotency-persistence.test.ts` passed **22/22** including safe listing, internal status lookup
and exact-key retry; audit-label parity passed **8/8**. The complete mobile Jest run passed **1,331
tests across 114 suites** (exit 0). The complete server suite was also run against this working
tree: **3,295 tests across 537 suites**, **3,293 passed**. Its two failures were outside this
increment: the then-uncommitted AI-118 work left `CLAUDE.md` one module behind (244 stated, 245 on
disk; corrected to 245 in the 2026-11-20 follow-up above), and the AUTH-03 capped-session fixture
row was absent under the full run; that suite passes **17/17** when rerun alone. The focused receipt,
CLI, mobile and documentation checks for this increment are green.

**Post-review hardening.** A bounded receipt pass now selects stale `IN_PROGRESS` /
`INVENTORY_WRITTEN` rows first and gives `REQUIRES_ATTENTION` rows only the remaining slots, so a
full old attention backlog cannot starve a newer unfinished receipt. The regression fills a two-row
batch with old attention and proves the newer receipt is still recovered. `recover:movement-receipts`
now has **9/9** database-free contract cases for dry-run default, no write intent without
`--apply`, bounded options and the `0/1/2` exits; an apply that flags attention is exit **1**. The
Pending Operations screen has **6/6** render cases for empty, completed, attention, retry
confirmation, retry failure and list failure. The full mobile suite passed **1,331/1,331** tests in
**114** suites.

**Ranked future opportunities (not implemented).** The ten ranked ideas — offline operation queue,
guided reconciliation workbench, cycle counts, dual-control thresholds, point-in-time replay,
reorder-point suggestions, tamper-evident audit anchors, tenant export, anomaly detection and a
signed event stream — are recorded with benefit, effort and risk in §27KK.

**Limitations.** An unprovable receipt remains `REQUIRES_ATTENTION` and needs an operator; the
scheduled batch reserves stale unfinished receipts before attention, so an old attention backlog
cannot starve newer receipts; attention still waits when the batch is full of unfinished work, and
the scoped dry-run command is the operational tool for a backlog. Retention requires ledger proof
and is limited to completed rows.
The mobile screen stores replay details only when they fit 2.4 KB; larger operations can be checked
but must be retried from their original screen. No production data, migration, commit, push or
deployment was touched.

## 2026-11-20 — alert-comment deduplication and DB-backed triage

**Server, tests and documentation, §27KH follow-up.** Completed the four requested follow-ups. No
production data, migration, commit, push or deployment was touched.

**Alert comments.** Alert issues and recovery comments now carry a stable hidden HTML marker derived
from the command, status and result signature; recovery markers are per command. Before commenting,
`ops:integrity` reads `gh issue view --json body,comments` and skips a comment whose marker already
appears in the body or comments. This covers a retry that posted successfully but lost the response,
and a second scheduler host with separate local history. A failed view is persisted as a pending
comment rather than posted blind. The existing close-retry path resumes at the close only when the
pending issue number still matches, so a replacement issue with the same title gets its own recovery
comment. Issue creation remains title-deduplicated, so two simultaneous first runs can still create
two issues, and two hosts can both pass the read before either posts.

**Triage.** Database reads moved from `scripts/triage-integrity.mjs` into
`scripts/lib/triage-read.mjs`; the CLI keeps arguments, connection, formatting and exit codes. The
new `triage-integrity-db` test seeds one `REQUIRES_ATTENTION` transfer with source/destination
snapshots and a ledger row, one quarantined duplicate carrying `keptId`, and a second tenant. It
asserts the exact report evidence and tenant scoping, then compares every touched collection before
and after to prove the read changed nothing. The source guard now also covers the read module.

**Verification.** `npm run typecheck` and eslint on every changed file passed. Focused coverage
passed **45/45** (`ops-integrity` 17, `ops-integrity-cli` 9, `transfer-ledger-index-readiness` 12,
`triage-integrity` 6, `triage-integrity-db` 1). The complete `npm test -- --test-concurrency=4`
ran **3,244 tests / 529 suites, 3,244 pass, 0 fail, 0 skipped, 976 s**. `check-docs` reported 69
active documents and 46 living reference documents within cadence; the documentation guards passed
**16/16**.

**Limitations.** Exact simultaneous comment posts can still race, and issue creation still
deduplicates by title. Alert delivery remains local-history plus GitHub, with no hosted queue. The
DB test proves zero writes for the collections and tenant it touches; it is not a global MongoDB
write witness.

**Next.** No further work is required for this tranche. Keep the marker format stable; changing it
would let an older host's comment look absent and post a duplicate.

## 2026-11-20 — required product currency, legacy audit and marketplace accuracy

**Server, mobile, tests and documentation, §27KJ.** Completed the currency enforcement and AI
accuracy pass. No production data, migration, commit, push or deployment was touched.

**Currency contract.** `server/src/constants/currencies.ts` is an explicit ISO 4217 active-tender
list and `mobile/lib/currencies.ts` mirrors it; a regression test compares both arrays. Create
requires a valid code (lower-case input is normalised), PATCH may omit it only when the stored row
already has a valid code, and no request can clear it. The service repeats the validation for
direct callers, the Mongoose schema requires it on new documents, and existing null/legacy rows stay
readable and archivable. The catalogue and all seeders now state `PHP` explicitly; test fixtures
carry the same default.

**Audit and AI output.** `npm run audit:product-currency` is read-only, covers every status, reports
missing and invalid codes with samples, and never guesses or writes. Resolution is a verified
`PATCH /api/products/:id { "currency": "PHP" }` (or the edit form). The product API/UI labels
`costPrice` and `sellingPrice` separately with `currency`; the assistant row stays limited to
`sellingPrice` and `currency` because cost is internal accounting data, and the prompts say cost is
not available rather than inferring it from a selling or market price. `audit:price-quality` now
validates against the full ISO set rather than accepting any three letters.

**Marketplace comparison.** Listings carry `marketplaceCountry`, listing `currency` only when the
page or a country-specific dollar market proves it, `matchEvidence`, `originalPrice`, and an optional
`convertedPrice` from the ECB reference rates via keyless Frankfurter with `rateDate`/`rateSource`.
A bare `$` stays `unknown` unless the country resolves it; a failed, unsupported or ambiguous pair
stays unconverted. The assistant prompt now permits only the server-returned conversion and never a
self-computed one.

**Review and picker.** The uncommitted diff was re-read end to end. A malformed legacy currency no
longer reaches the exchange-rate fetcher (the listing stays `currency-unverified`), the catalogue's
bulk list no longer applies `PHP` twice, and the mobile form now opens a searchable ISO 4217 picker
showing `CODE — English name` and filtering on either. Selection sends only the code; the server
still validates every write. Tests cover name search, selection, payload currency and a legacy
product with no recorded currency. The ranked follow-up list is recorded in §27KJ; none of it is
implemented here.

**Verification.** Server and mobile typechecks passed; focused mobile lint passed and the product-form
Jest file passed **5/5** (including picker search, selection and a legacy row without currency).
Focused server coverage passed **8/8** unit and **3/3** DB currency tests,
AI-48 passed, AI-49 passed **4/4** unit and **2/2** DB, AI-50 passed **7/7**, AI-51 passed **8/8**
with one DB suite skipped, the Phase 06 AI-tools suite passed **22/22**, the catalog suite passed
**23/23**, SEED-1 passed its unit and DB catalog checks, Phase 20 filter/pagination passed **24/24**
after its fixtures were given the now-required currency, and PLAT-8 passed **1/1** on rerun. The final
complete server run covered **3,255 tests / 532 suites**: **3,255 passed, 0 failed, 0 cancelled**.
One transient MongoDB reconnect occurred during the run; the suite recovered and every test passed.
`git diff --check` is clean; documentation guards passed **16/16** and `check-docs` reports **69
active documents / 46 living references**.

**Residual risks.** Frankfurter covers the ECB currency set, so unsupported pairs remain plainly
unconverted; there is no fallback rate. Marketplace country is host-derived, and a page with no
explicit currency stays `unknown` rather than being guessed. There is no automatic legacy backfill:
a human must verify and PATCH each missing code. The picker searches the accepted list by code and
English name, but it is not a locale-aware symbol catalogue. The final full server suite passed
3,255/3,255 across 532 suites with no remaining failure; a transient MongoDB reconnect recovered
during the run.

## 2026-11-20 — account-scoped keys, durable movement receipts and AI stream references

**Mobile, server, tests and documentation, §27KI.** Completed the five requested tasks. The fifth
(a ranked follow-up list) is a recommendation in the session report, not code. No production data,
migration, commit, push or deployment was touched.

**Mobile keys.** Idempotency buckets are now `v3` and account-scoped by a 64-bit, non-reversible
owner digest; the record still carries the full owner id and resumes only on an exact owner, target
and payload match. Signing out keeps an account's unresolved keys, while another account on the
same device gets a separate bucket and its own eight-operation allowance. v1/v2 global records
migrate only the signed-in account's entries; a v2 bucket belonging to another account no longer
strands an older v1 record. Mint and completion run through one promise chain, so concurrent
submissions cannot overwrite each other's pending keys.

**Server receipts.** `stock_movement_operations` is unique on `(businessId, requestKey)` and is
written before a keyed stock-in, stock-out or adjustment. It stores the request fingerprint, exact
row/quantity snapshots, ledger id, response and the stock-in `createdRow` flag. A retry replays the
stored answer, recovers the ledger row, rolls a missing ledger row forward only while the inventory
row still equals `newQuantity`, or refuses with `409 MOVEMENT_REQUIRES_ATTENTION`. The ledger
remains the truth. A new partial unique `(businessId, movementOperationId)` ledger index makes two
recoverers safe. `triage:integrity` now lists attention receipts and their request keys.

**AI references.** `chatStream` captures `X-Request-ID` from the response headers and attaches it
to pre-stream, SSE, idle, abort, timeout and network failures; `AiChat` renders the shared
selectable/copyable reference under the error banner.

**Verification.** Both typechecks passed; server lint on changed files and mobile lint on
`lib/idempotency.ts` passed (six pre-existing mobile effect-warnings remain elsewhere). Focused
mobile Jest passed **59/59**; complete mobile Jest passed **113 suites / 1,317 tests**. Focused
server DB coverage passed **20/20** (`INVENTORY-IDEMPOTENCY` 14, `triage-integrity` 6); the complete
server run passed **3,237 tests / 528 suites, 0 fail, 0 skipped, 998 s**. The complete run preceded
the final recovery-query hardening, and `INVENTORY-IDEMPOTENCY` was rerun after it (**14/14**).
`check-docs` passed with 69 active documents and 46 living reference documents; the documentation
guards passed **16/16**; `git diff --check` was clean apart from existing CRLF warnings.

**Limitations.** The mutation queue is process-local. Completed and abandoned receipts have no TTL
or reaper, and an attention receipt has no unflag/repair command. The 5xx regression reproduces
the post-5xx state by releasing the transport claim rather than injecting a 500 at the HTTP layer.
Receipts exist only when the client sends a key, and receipt plus ledger remain two documents, so
recovery narrows the ambiguity window rather than removing it.

**Next.** Ranked recommendations are in the session report: receipt retention/reaper and operator
resolution, a pending-operations screen, broader idempotency coverage, cross-device recovery,
literal fault injection/readiness for the new indexes, and a support lookup by reference. None was
implemented.

## 2026-11-19 — ledger guard, cross-instance recovery lease and scheduled integrity operations

**Server, migration, operations and documentation, §27KG.** Completed the five-part integrity
tranche requested after the audit review. No production database, production command,
configuration, commit or deployment was touched, and no `REQUIRES_ATTENTION` row was reviewed or
changed.

**Ledger guard and recovery.** `inventory_transactions` declares
`uniq_transfer_operation_location` on `(businessId, transferOperationId, locationId)`, unique and
partial on `transferOperationId: { $type: 'objectId' }`. Ordinary movements remain outside it. The
recovery path validates every existing row against the journal's location, product, quantity and
before/after snapshots; a duplicate-key insert is accepted only after re-reading the winning exact
row; the no-marker branch accepts two rows only when both legs match; the returned pair is ordered
by `locationId`. `migrate:transfer-ledger-index` is read-only by default, refuses ambiguous groups
before any write, quarantines exact copies by original id, compares an existing quarantine copy,
and builds and verifies the index. Production apply requires
`TRANSFER_LEDGER_MIGRATION_CONFIRM=MIGRATE-TRANSFER-LEDGER`.

**Multi-instance safety.** `integrity_recovery_leases` is a fixed-id, token-scoped, TTL-backed
lease. Acquisition never overwrites an active owner; an expired lease is taken over immediately;
renewal is heartbeat-based; release cannot delete a newer owner's lease. A second serving instance
returns `skipped: lease-held` instead of scanning. The lease reduces duplicate work and recovery
audits; guarded writes and the unique index remain the correctness boundary.

**Scheduling and alerting.** `ops:integrity` runs `audit:failures`, `audit:price-quality` or
`recover:integrity` as a child and preserves `0` clean, `1` finding/attention, `2` NOT CHECKED.
Each command has a local lock (stale after 30 minutes, or longer than the child timeout), atomic
latest state plus `history.jsonl`, and one GitHub issue deduplicated by a stable signature; a
recovery closes it. `scripts/run-integrity-ops.ps1` runs all three in order and exits with the worst
result; `scripts/register-integrity-ops-scheduler.ps1` defines the daily 08:00 task. Both scripts
were parse-checked; the task was not registered.

**Re-review corrections.** The migration now scans the index predicate rather than only
`type: 'TRANSFER'`; it blocks before any write when a same-key index is not the unique partial
guard; it blocks when the duplicate scan reaches `--limit`; and it refuses to delete a row whose
existing quarantine copy has different movement fields. The runner's lock lifetime now exceeds its
allowed child timeout, the GitHub CLI calls have a timeout, and the task execution limit is 60
minutes. The DEMO-2 fixture now seeds `audit_failures` and `stock_transfer_operations`, which the
shared teardown plan had already started measuring.

**Verification.** `npm run typecheck` passed. `TLI-transfer-ledger-guard` passed **5/5** after the
migration hardening; `ops-integrity` passed **15/15**. The earlier focused integrity/index/TLI set
passed **35/35**. The complete `npm run test:db -- --test-concurrency=4` passed **1,182 tests,
262 suites, 1,066 pass, 0 fail, 116 skipped, 885 s**. The first unbounded run was invalid: 54 files
failed from Windows child-process exhaustion (`0xC0000142`), and DEMO-2 exposed the stale fixture.
The four-worker rerun was clean. The complete run preceded the final migration-hardening edits; the
affected TLI suite and typecheck were rerun after them.

**Not done.** The production migration preflight/apply, the scheduled-task registration, a commit and
a deployment remain pending explicit approval. The operational runner's local lock is single-host
for the read-only audits; the recovery lease is the cross-instance guard.

## 2026-11-19 — console guide claim audit and follow-up review

**Documentation, §27KA.** Audited `docs/platform-console/00-user-guide.md` line by line against
`server/scripts/create-platform-admin.mjs`, `server/scripts/platform-break-glass.mjs`,
`server/package.json`, the platform JWT/MFA/access configuration, the role/capability catalogue,
the platform routes and the console's 16 section declarations. No code, configuration, account,
permission, database or deployment was changed. The record is numbered §27KA because open PR #355
already claims JZ; merge after #355.

**Corrections.** First-login TOTP setup is a manual secret, not a QR code; the guide now says to add
the secret. `READ_ONLY` cannot read deployments, so the developer table now says health/status only.
The developer-account example was a role-only command that could not run; it now points to the full
§2.2 command. The production phrases are enforced only when the process sees `NODE_ENV=production`,
and the guide now states that condition. Step-up applies to enable as well as disable/delete/key
removal. The lost-key procedure removes the lost key before adding a replacement. The production
recheck now records `3587e71`.

**Verified unchanged.** Four roles and capabilities; all 16 sections and their capability gates;
`PLATFORM_ACCESS_USER` default and 32-character key floor; 401/429 gate behavior; 15-minute token,
15-minute idle timeout and 8-hour cap; mandatory TOTP, 10 recovery codes, 10 WebAuthn keys and
required user verification; five failures/15-minute MFA lock; five-minute session-bound step-up;
self/last-SUPERADMIN guards; one `platform.admin.created` event; break-glass clearing factors and
sessions but not role/status; tenant-free support tickets; no role-change or deploy route; local
`/platform` and 4100/4000 defaults.

**Recommendations (not implemented).** Ranked in §27KA: step-up before WebAuthn key registration;
explicit CLI role/operator and fail-closed production guards; a guide-to-source contract test; a
read-only `platform-admin:inspect` command; and a bounded two-key outer-gate rotation. Existing
IA/NS/SEC/NY items remain the authority for their subjects.

**Production recheck (read-only).** `/api/health` 200 with `db: connected`, `production`, commit
`3587e71`, zero process `serverErrors`; `/api/health/ready` 200; `/platform/` 401
`PLATFORM_ACCESS_REQUIRED` with a Basic challenge and `no-store`. No login, write, account creation
or permission change.

**Verification.** `check-docs` 66 active documents, 43 living references, 30 invariant rows and 30
register rows; documentation tests 31/31; `git diff --check` clean.

**Not verified.** An authenticated production console session, live administrator/factor/recovery
counts, or a live break-glass/WebAuthn/recovery login.

---

## 2026-11-19 — console user guide and documentation reconciliation

**Documentation, PLAT-29 / §27JY.** Added `docs/platform-console/00-user-guide.md` as the single
short entry point: two-layer access, mandatory TOTP and recovery codes, Superadmin creation and
break-glass, separate SUPPORT accounts, the absence of a `DEVELOPER` role, least-privilege role
choice, all 16 console sections, tenant-data limits and security/recovery rules. Linked it from the
console index, documentation map, review cadence and root README.

**Corrections.** Replaced “console is read-only” with “tenant-data read-only; support tickets and
administrator lifecycle are platform-only writes.” Labelled the 2026-11-18 account and production
snapshots as dated, retained `74e4b87` only as the last full authenticated proof, and recorded that
public health reported `f95b5e4` on 2026-11-19. Corrected the sentence that said support staff need
none of the shared access material: each operator needs their own account and the shared outer key.
Updated the stale `platform.admin.manage` comment to name its actual administrator routes.

**Production recheck (read-only).** `/api/health` 200 with `db: connected`, `production`,
`f95b5e4`, zero process `serverErrors`; `/api/health/ready` 200. `/platform/` and
`/api/platform/status` 401 `PLATFORM_ACCESS_REQUIRED` with a Basic challenge and `no-store`.
No login, write, account creation or permission change.

**Verification.** `check-docs` 66 active documents, 43 living references in cadence, 30 invariant
rows and 30 register rows; workflow-invariant 9/9 controls; documentation tests 16/16 (section
integrity 5/5, fact drift 9/9, links 2/2).

**Not verified.** An authenticated production console session, live administrator/factor/recovery
counts, and a live recovery or break-glass login. The dated snapshot is evidence, not a guarantee;
the last full authenticated browser proof is `e218bb0`/`74e4b87`.

---

## 2026-11-19 — workflow invariant guard, checkout hygiene and security policy

**Workflow guard, DEV-09 / §27JX.** Added `scripts/check-workflow-invariants.mjs` and run it in the
required `server` job before `npm ci`. It checks full-SHA action pins, a positive job timeout in
every workflow, Mongo image parity with `compose.yaml`, and `.nvmrc`/`engines.node` major parity.
Its nine controls run first on every invocation. Local run: 4 workflows, 15 action refs, 9 jobs,
2 Mongo refs, Node 24; exit 0.

**Checkout hygiene, DEV-09 / §27JX.** All eight checkout steps now set
`persist-credentials: false`; the production-health checkout already had it. The attribution
guard keeps `fetch-depth: 0`; no job pushes from its checkout.

**Security policy, DEV-09 / §27JX.** Replaced the long, stale `SECURITY.md` with a concise policy:
`main` is the only supported version, private GitHub advisory reporting is the route, scope and
testing rules are stated, and known items link to the maintained auth checklist and dependency
decisions. Linked from the root README and the documentation map.

**Verification.** PR #353 run `44469309631` passed all seven required checks: `server` 3m27s,
`mobile` 1m42s, `webauthn-e2e` 1m2s, `compose-mongo` 36s, `secret-guard` 10s,
`attribution-guard` 8s and `dependency-review` 11s. The server log shows the guard's nine
controls and `PASS — 4 workflows, 15 action refs, 9 jobs, 2 Mongo image refs; Node 24`. Temporary
fixtures confirmed the guard fails on each of its four rules being broken. `check-docs`, section
integrity 5/5 and fact drift 9/9 pass; all four workflow YAML files parse. Branch protection and
all seven required checks are unchanged.

---

## 2026-11-19 — GitHub workflow roadmap and operational review

**Workflow roadmap, DEV-08 / §27JW.** Six recommendations are recorded in the roadmap, ranked
by value, effort, maintenance and risk. They are not implemented: a dependency-free workflow
invariant check, checkout credential hygiene, runner pinning, Dependabot security-update
grouping, a concise `SECURITY.md`, and a scheduled WebAuthn repeat. No new tool or service is
proposed, and the merge queue remains excluded.

**Production health, DEV-07 / §27JV.** Manual dispatch of `production-health-watch-v2` at
`d423024` produced run `44466873886`: success. The log shows the pinned checkout SHA and
`main`; both health endpoints were healthy. No production-health issue was open, so the
recovery step only printed “Production is healthy; no open alert to close.” The probe script
uses unauthenticated GETs and prints no response body; the workflow's only writes are GitHub
issues.

**Mongo CI review, DEV-07 / §27JV.** Kept the native `services.mongo` blocks in `server` and
`webauthn-e2e`. They start and health-check before job steps and need no cleanup. Compose
would add a blocking `up --wait` step and an `always()` `down -v` step to both jobs, duplicate
the required `compose-mongo` proof, and add a failure surface. Both image lines now comment
that they must stay in sync with `compose.yaml`; the residual Dependabot drift is the first
roadmap recommendation.

---

## 2026-11-19 — simple PR flow; merge queue wiring removed

**Status.** DEV-06 / §27JU. The personal-account repository keeps the normal flow: create PR,
run the seven required checks, review, squash-merge. `merge_group` and its base/head handling
were removed from both required workflows; no queue is active and no third-party service was
added.

**Branch protection.** Unchanged and deliberate: seven checks, strict up-to-date, admin
enforcement, pull request required, conversation resolution, force pushes and deletions
blocked. Zero required approvals remains because the sole owner cannot approve their own PR.
No check was removed: `server`, `mobile`, `secret-guard`, `attribution-guard`,
`webauthn-e2e`, `dependency-review` and `compose-mongo` cover distinct surfaces.

**The workflow review.** Six `ci.yml` jobs remain distinct and timed. The manual-only
production health watch's checkout was pinned, and repository policy now requires SHA pinning;
every `uses:` is a full SHA. `audit-access.mjs` asserts the pinning policy.

**Evidence.** PR #351 run `44464908485` passed all seven checks (`server` 2m32s,
`compose-mongo` 38s, `webauthn-e2e` and `mobile` 1m10s, guards 11–12s,
`dependency-review` 6s). Audit exits 0 with seven contexts and `PASS Actions require SHA
pinning`; the API reports `sha_pinning_required=true`.

---

## 2026-11-19 — merge queue prerequisites (blocked)

**Status.** DEV-05 / §27JT. `ci.yml` and `dependency-review.yml` now accept
`merge_group`; the attribution guard reads `merge_group.base_sha`, and dependency-review
uses the queued base/head refs with per-group concurrency.

**Blocker.** This repository is user-owned. GitHub offers merge queues only to public
repositories owned by organizations. `POST /rulesets` with a `merge_queue` rule returned
HTTP 422 `Invalid rule 'merge_queue'`; no ruleset was created. The triggers are inert until
the repository moves to an organization.

**Evidence.** YAML assertions passed for both workflows and all three merge-group refs;
`BASE_SHA=HEAD~1 node scripts/check-commit-attribution.mjs` read the expected range and
passed. PR #350 run `44461481592` passed six CI jobs and failed only the docs
section-integrity test because this record did not yet exist. The follow-up run
`44461982376` passed all seven required checks; `merge_group` itself remains unexecuted.

---

## 2026-11-19 — pinned MongoDB and bounded CI jobs

**Status.** DEV-04 / §27JS. `mongo:7.0.48` replaces the floating `mongo:7` in
`compose.yaml` and both CI service blocks. Dependabot's new `docker-compose` entry checks
weekly, majors ignored. `server`, `mobile`, `secret-guard` and `attribution-guard` gained
timeouts; every `ci.yml` job is now bounded.

**Evidence.** YAML assertions: 6/6 jobs timed, 3/3 Mongo references pinned. Docker Hub
resolves `mongo:7.0.48` (digest `sha256:884c055…`). PR #349 run `44459482854` passed all six
CI jobs; `compose-mongo` took 25 s, the container was healthy in about 11 s and
`OK: MongoDB ping = 1`. The dependent `dependency-review` check passed in 5 s. Dependabot's
first scheduled run is still the pickup proof.

---

## 2026-11-19 — compose-mongo required check

**Status.** Promoted `compose-mongo` to a required `main` check, DEV-03 / §27JR. Strict
up-to-date and admin enforcement are unchanged; branch protection now lists seven contexts.
`scripts/audit-access.mjs` expects seven, and every current doc reference says seven.

**Evidence.** API readback: seven contexts, `strict=true`, `enforce_admins=true`. Audit:
exit 0, `PASS required checks — attribution-guard, compose-mongo, dependency-review,
mobile, secret-guard, server, webauthn-e2e`.

**History.** §27JN, §27JP and the DEV-02 entry correctly recorded six contexts at the
time; §27JR supersedes the count only.

---

## 2026-11-19 — Compose MongoDB CI job

**Status.** Added `compose-mongo` to `.github/workflows/ci.yml`, DEV-02 / §27JQ. It boots
the committed `compose.yaml`, waits for its healthcheck, pings MongoDB, prints logs on
failure and always tears down the container, volume and network.

**Evidence.** PR #347 run `44443515084`: job passed in 28 s; `Container
inventory-ai-mongo-1 Healthy` at 19 s; `OK: MongoDB ping = 1`; teardown removed all three
resources.

**Limit.** The job is not a required check, so branch protection still lists six contexts.

---

## 2026-11-19 — WebAuthn invalid-attempt reliability

**Status.** Fixed and merged as PLAT-28, §27JP. A late session response no longer clears the
console's MFA challenge; the E2E now asserts the challenge and the current MFA view before
clicking.

**Evidence.** Six green `webauthn-e2e` jobs: the original PR run at `b7e58a1`, then five
runs at rebased commit `9d0a505` (44441934771, 44441968598, 44441972926, 44441977632,
44441982055). Each run passed all six required checks; WebAuthn took 41–53 s.

**Limit.** Local reproduction still needs Docker or `mongod`; neither is installed.

---

## 2026-11-19 — optional local MongoDB container

**Status.** Added `compose.yaml` and
[Guide 20](guides/20-local-mongodb-with-docker.md). This is DEV-01, §27JO.
**Not executed:** Docker is not installed on this host.

**Why.** The deployed path needs no container: Render runs Node directly, Atlas hosts
the database, EAS builds the app, and CI already starts `mongo:7` as a service
container. The local container is only for DB-backed tests and the browser E2E
without the cloud database.

**Verified.** Compose YAML parses (`PyYAML 6.0.3`); the image and healthcheck match CI;
`node scripts/check-docs.mjs` passes.

---

## 2026-11-19 — dependency-review pull-request gate

**Status.** PR #342 squash-merged as `5a4e26a`; the workflow is on `main` and the
`dependency-review` context is a required check. This is DEP-02, recorded as §27JN.

**What changed.** `.github/workflows/dependency-review.yml` runs
`actions/dependency-review-action` at the full `v5.0.1` commit
`bbc44d14a204704ccc493733616cd1e93a0321ec`. It fails a pull request that introduces a
high or critical advisory in the runtime, development or unknown scope. Licence checks
are off, the action needs only `contents: read`, and it posts no PR comment.

**Clean run.** PR #342's `dependency-review` job passed in **5 s** (run
`44286358498`), with "did not detect any vulnerable packages with severity level
\"high\" or higher". The other five checks passed and the PR merged as `5a4e26a`.

**Failure proof.** Scratch PR #343 added `lodash@4.17.20` as a server devDependency.
Run `44438250810` failed in **5 s**, naming `lodash@4.17.20`, GHSA-35jh-r3h4-6jhm and
GHSA-r5fr-rjxr-66jc (both high). The PR was closed without merging and the branch
deleted; nothing reached `main`.

**Required check.** Added only after both runs. API readback lists six contexts:
`server`, `secret-guard`, `attribution-guard`, `mobile`, `webauthn-e2e` and
`dependency-review`, with strict up-to-date enforcement and admin enforcement on.

**Not changed.** No dependency version was changed by the gate; Dependabot #25
`picomatch` remains open under D-16 and the read-only watch still reports `DEFERRED`.
The licence policy and workflow lockfile remain future NZ-02 work.

---

## 2026-11-18 — dependency advisories: glob 14.0.2 and picomatch residual

**Status.** PR #339 squash-merged as `ecbdb87`; Render deployed it. This is DEP-01,
recorded as §27JM and decisions D-15/D-16 in `docs/SECURITY_DEPENDENCY_DECISIONS.md`.

**What changed.** Both manifests add `overrides.glob: "14.0.2"`; both lockfiles resolve
exactly one `glob@14.0.2` and no older copy remains. The server path is
`firebase-admin → @google-cloud/firestore → google-gax → rimraf`; mobile is Expo
CLI/config/Metro, `expo-updates` and Jest. No application source imports `glob`.

**Test correction.** The PLAT-2 MFA tamper test now flips the final Base64 pair to a
guaranteed-different value and asserts the envelope changed. The old fixed `AA` suffix
could leave the ciphertext unchanged when the tag already ended in `AA`; that is the
failure the first CI run hit.

**Verification.** `glob`/`globSync`/`sync` direct smoke tests, async and sync `rimraf` with
`{ glob: true }`, and `npx expo config --type public --json` all pass. Server `tsc`,
source ESLint (excluding local `.scratch` artifacts), `npm run test:unit` and `npm ci
--dry-run` pass: **2,221 tests / 453 suites, 2,146 pass, 75 skipped, 0 fail**. Mobile
`tsc`, `npm test -- --ci --runInBand` and `npm ci --dry-run` pass: **111 suites / 1,273
tests**. Mobile lint still reports six pre-existing `react-hooks/set-state-in-effect`
findings; mobile CI does not run lint and no changed file is involved. CI run
`44281607437` passed all five required checks on this change.

**Picomatch.** GHSA-fc5q-39xc-vjpf / CVE-2026-112366 affects `picomatch <= 4.0.7`;
4.0.7 is the latest npm release and upstream PR #237 is merged but unreleased. No
override to an unreleased commit or fork was made. Dependabot #14/#16 closed after the
merge; **#25 remains open** with no patched release.

**Deployment.** Render served `ecbdb87` with `/api/health` `status: ok`,
`db: connected` and **0** `serverErrors`; readiness is 200, the platform gate/status
remain 401, and the destructive preflight is 204.

**Not verified.** No authenticated browser run; production smoke covered only health,
readiness, the platform gate and the preflight.

---

## 2026-11-18 — server dependency bump and Firebase classifier guard deployed

**Status.** PR #318 squash-merged as `74e4b87`; Render deployed it. This closes the last
open pull request on the repository at the time.

**What changed.** The grouped server minor/patch bump updates `dotenv` to 18.0.10,
`express-rate-limit` to 8.7.4, `firebase-admin` to 14.5.1, `mongoose` to 9.12.1, `eslint`
to 10.15.0 and `typescript-eslint` to 8.72.2. The AUTH-01 version guard correctly failed
on the `firebase-admin` bump; its terminal, transient and not-configured code sets were
re-derived from the installed 14.5.1 sources and are unchanged. The guard and derivation
notes now name 14.5.1.

**Verification.** CI run `44276607356` passed all five required checks on `ec43838`:
`server`, `webauthn-e2e`, `mobile`, `secret-guard` and `attribution-guard`. AUTH-01
passes **23/23**, `tsc --noEmit` passes and ESLint passes on the three changed files. The
post-deploy health check reports `74e4b87`, `status: ok`, `db: connected` and **0**
`serverErrors`; readiness is 200; `/platform/` and `/api/platform/status` are 401; the
destructive-route preflight is 204 with credentials and `x-platform-step-up`.

**Not verified.** No authenticated platform browser session was opened after this deploy.

---

## 2026-11-18 — console delivery merged and deployed

**Status.** PR #336 squash-merged as `e7ce455`; Render deployed that commit. No address
activation, production account creation or credential change was made.

**Deployment verification.** `GET /api/health` reports `status: ok`, `db: connected`,
`environment: production`, commit `e7ce455`, and **0** `serverErrors` after the restart.
`GET /api/health/ready` is 200 with `db: connected`. Anonymous `/platform/` and
`/api/platform/status` return 401 with `no-store`. The same-origin preflight for
`PATCH /api/platform/admins/:id/status` returns 204 with
`access-control-allow-credentials: true`, `PATCH` allowed, and
`x-platform-step-up` in the allowed-header list. The production snapshot in the console
status guide was measured on the previous build and was not re-read after the deploy.

**Not verified.** No authenticated platform browser session was opened after the deploy,
so the rendered dashboard, step-up dialog and destructive lifecycle action are not
post-deploy browser-proven. The pre-deploy CI browser WebAuthn job and the focused
platform suites remain the evidence for those paths.

**Next.** The ranked console follow-up remains NS-04 platform session inventory and
targeted revocation; dual control, WebAuthn key registration, recovery-code rotation and
network isolation remain open. Address activation is still out of scope.

---

## 2026-11-18 — console delivery committed and CI verified

**Status.** Code, tests and documentation are committed as `282c8d6` and pushed to PR #336;
the PR is CLEAN. No deployment or merge was made before this entry.

**What changed.** The uncommitted PLAT-20–27 body of work is now one console-delivery
commit: the PLAT-20 SUPERADMIN/monitoring foundation, the PLAT-24 numbered console
documentation set, the PLAT-25 outer-gate failure budget, the PLAT-26 audited operator
CLI, and the PLAT-27 step-up proof with CORS and reused-code handling. The commit also
classifies `PLAT9-platform-stepup.test.mjs` in `server/scripts/run-tests.mjs`; the runner
had correctly refused the full suite while the file was unclassified.

**Verification.** CI run `44271986057` passed all five required checks on `282c8d6`:
`server` **3,161/3,161** (508 suites), `webauthn-e2e`, `mobile`, `secret-guard` and
`attribution-guard`. Locally, the platform-focused suites pass **90/90**, `tsc --noEmit`
passes, the changed files pass ESLint, the four docs guards pass **20/20**, and
`check-docs` reports **64 active documents / 42 living references**. A local full-suite
attempt hit a Windows child-process resource failure in the PLAT-8 race fixture; the
same full suite passed in CI, which is the authoritative run.

**Next.** Merge and verify the Render deployment, then re-observe the production
`/platform` and health surfaces. No address activation or production account change is
part of this delivery.

---

## 2026-11-18 — PLAT-23 owner/CEO account, credential and access guide

**Status.** Documentation only; no code, deployment, account creation, credential
rotation, WebAuthn registration or production write. PR #336 remains open and undeployed.

**What changed.** Added `docs/platform-console/02-accounts-and-credentials.md` as a living
reference and linked it from the PLAT-21 status/account guide. The guide covers:

- the four platform roles, their purpose and the exact console sections each can open;
- tenant `OWNER`/`ADMIN`/`MANAGER`/`STAFF` permissions and the rules that keep `OWNER`
  unassignable and immutable;
- platform CLI-only creation, first-login TOTP/recovery setup, disable/enable/delete,
  WebAuthn-key removal and the absence of a role-change route;
- tenant verified registration, 7-day email-bound invitations, direct password creation,
  role/status updates, disable-only member management and self-deletion;
- every platform, tenant and server credential: password, TOTP secret, 10 recovery codes,
  WebAuthn key, session/CSRF/challenge tokens, outer access key, email/reset codes,
  invitation token, JWTs, database URI, Firebase key, Brevo/OpenRouter keys and the shared
  code pepper, with storage and rotation effects;
- platform login and MFA, tenant login/verification, lockout, break-glass and lost-access
  diagnosis;
- owner/CEO priorities, cadence, account-protection rules, incident response, tenant
  responsibilities and explicit non-existent mechanisms.

**Current production state recorded.** One ACTIVE SUPERADMIN with TOTP, **0 WebAuthn
keys**, **7 unused recovery codes** and 0 active sessions. The local recovery-code file is
stale. The guide's immediate actions are two hardware keys, recovery-code rotation, outer
key confirmation, a second trusted SUPERADMIN or tested break-glass, and provider-account
MFA. It also records the shared-gate/network-isolation gap, no immutable audit sink or
pager, destructive MFA-key rotation, and the missing PIN, biometric lock, SMS OTP, tenant
MFA, tenant recovery codes, self-service platform reset, platform role change, admin
delete-member route, tenant ownership transfer, TOTP rotation UI and platform session
inventory.

**Verification.** `node scripts/check-docs.mjs` reports **62 active documents / 40 living
references**; the focused docs suites pass **31/31** across six suites; `git diff --check`
is clean. No application code changed; no deployment, account creation or credential
change was made.

---

## 2026-11-18 — PLAT-22 additive security roadmap and PR #336 CI

**Status.** Recommendations only; no code, configuration, notification, drill, database
operation, deployment, merge or paid service. PR #336 remains open.

**CI.** PR #336 at `6f61e11` is CLEAN and mergeable. All five required checks pass:
`server`, `mobile`, `secret-guard`, `attribution-guard` and `webauthn-e2e`. The first
`webauthn-e2e` attempt failed in the third password step with `VALIDATION_ERROR`; the same
script passed locally, and the failed job passed on rerun in 1m49s. No code was changed to
obtain the pass.

**Roadmap.** Added `docs/platform-console/08-security-roadmap.md` with seven new
ranked controls: NS-01 password-breach screening (26/30), NS-03 versioned rotation for
platform JWT and MFA-encryption keys (24/30), NS-02 audited and address-verified operator
CLI (24/30), NS-04 platform session inventory and one-device revocation (22/30), NS-07 AI
web-egress boundary and canary (21/30), NS-05 outer-gate anti-automation and audit
(21/30), and NS-06 self-service factor rotation (20/30). Each entry names the code gap,
why it matters, the free path, acceptance checks and dependencies. The recommended first
three are NS-02, NS-05 and NS-01; NS-03 should precede the next rotation drill.

**Exclusions.** Existing SEC/CI/TS/NX/NY/NZ items are not re-listed as new: recovery,
lifecycle, MFA budgets, audit export/least privilege, support grants, step-up/dual
control, identity provider, alerting, E2E durability, tenant notifications/MFA, AI
cross-tenant canary, redaction, CodeQL, dependency review, rollback, workflow audit,
Android privacy, policy drift, App Check and network isolation remain owned elsewhere.

**Verification.** `check-docs` reports **61 active documents / 39 living references**;
focused docs suites pass **32/32**; `git diff --check` is clean. No application code
changed; PLAT-20's full suite remains **3,150/3,150** across 506 suites.

---

## 2026-11-18 — PLAT-27 SEC-08 step-up proof for destructive administrator actions

**Status.** Code, tests and console documentation only; no deployment, merge, address
activation or PR #336 commit. PR #336 remains open and undeployed.

**What changed.** Destructive platform lifecycle routes no longer accept a session
capability alone. `POST /api/platform/auth/step-up` re-checks the current password and a
TOTP code, advances the login replay counter atomically, and issues a five-minute proof
bound to the administrator id, the session `jti` and the `platform.admin.lifecycle`
scope. `PATCH /admins/:id/status`, `DELETE /admins/:id` and
`DELETE /admins/:id/webauthn/:credentialId` enforce the proof after the capability gate
and before the controller, returning `403 PLATFORM_STEP_UP_REQUIRED` when it is missing,
expired, malformed, cross-session or cross-admin. The proof has a separate JWT audience
and is refused as an access token. It is stateless and replayable within its five-minute
window by the same session; the documentation says so.

**Audit and console.** Four closed-catalogue actions record issuance success/failure,
required refusals and successful use, without passwords, TOTP codes or proof tokens. The
Team management panel prompts for the two factors when the API asks and retries once;
the server remains authoritative. The API CORS allow-list now names `X-Platform-Step-Up`,
and a code whose step was just spent at login returns `409
PLATFORM_MFA_CODE_ALREADY_USED` (wait for the next code) rather than `PLATFORM_MFA_INVALID`;
the used-code path does not count a failed factor.

**Verification.** PLAT-4 **13/13**, PLAT-9 **9/9**, PLAT-2 **10/10** and Phase 07C HTTP
security **17/17**; route/document guards **32/32** with §2.6 at **123 = 69 + 23 + 31**. `tsc --noEmit`, ESLint,
`git diff --check`, `check-docs` (**64 active / 42 living**) and the focused docs suites
pass. No deployment, production change or address activation was made.

---

## 2026-11-18 — PLAT-26 audited operator CLI creation and bounded outer-gate state

**Status.** Code and tests only; no deployment, merge, production account creation or
PR #336 commit. Address verification and `PENDING` activation are deliberately not
implemented. PR #336 remains open and undeployed.

**What changed.** `createPlatformAdminAccount` accepts an explicit audit context and
writes exactly one `platform.admin.created` event on success with the operator identity
(actor email), source (`cli`), target email, target role and optional grant id. The
operator CLI now requires `PLATFORM_ADMIN_OPERATOR` and accepts
`PLATFORM_ADMIN_GRANT_ID`; the WebAuthn E2E supplies a disposable operator. A duplicate
or failed creation writes no success event, and no password, hash, TOTP secret or recovery
code is recorded.

**Limiter follow-up.** The PLAT-25 outer gate now has one shared window for both the
per-source and global budgets. At/above the global cap it returns 429 without creating a
new source bucket or writing another audit row; the map is cleared when the window
resets, so state is bounded by the cap. The valid-key bypass remains first. PLAT-7 now
proves the global cap, bounded state, exactly one audit row and continued valid-key
access.

**Verification.** PLAT-7 **6/6** in full mode; `tsc --noEmit`, ESLint and
`git diff --check` pass. `check-docs` reports **64 active documents / 42 living
references**; focused docs suites pass **31/31**. The recommendations-only ranking is
[`platform-console/09-remaining-security-priorities.md`](platform-console/09-remaining-security-priorities.md).
No deployment or production account was created.

---

## 2026-11-18 — PLAT-25 outer access-gate failure bounding and sampled audit

**Status.** Code and tests only; no deployment, merge, production configuration or
PR #336 commit. PR #336 remains open and undeployed.

**What changed.** `platformAccessGate` now counts failed key checks per source address
and per process in a bounded window. After the budget it answers
`429 PLATFORM_ACCESS_RATE_LIMITED` with `Retry-After`; a valid key is checked first and
is never blocked by the failure budget. The first failure from an address in each
window writes one sampled `platform.access.gate_denied` audit event with the source,
route and time, never the supplied key. Budgets: `PLATFORM_ACCESS_GATE_WINDOW_MS`
(15 min), `PLATFORM_ACCESS_GATE_MAX_FAILURES` (20 per address) and
`PLATFORM_ACCESS_GATE_GLOBAL_MAX_FAILURES` (200 per process). Process-local by design;
CI-09 tracks the shared store.

**Verification.** PLAT-7 proves three bounded 401s, the fourth request as 429 with
`Retry-After`, a correct key still reaching platform authentication during the window,
exactly one sampled audit row, and no key material in that row. `tsc --noEmit` passes;
`git diff --check` is clean. No deployment or production change was made.

---
## 2026-11-18 — PLAT-24 dedicated console documentation and accuracy corrections

**Status.** Documentation only; no application code, deployment, account creation,
credential change or PR #336 commit. PR #336 remains open and undeployed.

**What changed.** The eight console documents now live in `docs/platform-console/` with
stable numbered names and a dedicated `README.md` index (scope, reading order, boundaries
and maintenance rules). `docs/README.md` gives the console its own section and review
rows; `scripts/check-docs.mjs` treats the folder as active documentation. Cross-links,
`CLAUDE.md`, the roadmap and this log were rebased to the new paths.

**Accuracy corrections.** Tenant disable is recorded as blocking the next request without
deleting session rows; re-enabling can revive an unexpired token, and there is no admin
member-session revocation route. Platform MFA is described as mandatory TOTP enrollment
with optional WebAuthn. The 58-vs-0 5xx difference is recorded as a process-counter
versus durable-store scope difference, not 58 missing incidents.

**Verification.** `node scripts/check-docs.mjs` reports **63 active documents / 41 living
references**; focused docs suites pass **31/31** across six suites; `git diff --check` is
clean. No application code changed; no deployment, account creation or production write
was made.

---
## 2026-11-18 — PLAT-21 console status assessment and account guide

**Status.** Documentation and read-only production assessment; no deployment, account
creation, tenant write or recovery rotation. PR #336 remains open and undeployed.

**What changed.** Added `docs/platform-console/01-status-and-accounts.md`, indexed as a
living reference. It records the console's feature-by-feature status, the measured
production aggregates, the AI metric definitions and current values, the platform login
and MFA flow, the READ_ONLY / SUPPORT / SECURITY / SUPERADMIN capability matrix, and the
account-creation and verification steps for platform administrators and the four tenant
roles. It also records the known limits: no WebAuthn key on the sole SUPERADMIN, the stale
local recovery-code file, the shared outer gate rather than network isolation, CLI-only
platform provisioning, no step-up/dual control, no immutable audit sink, no platform
pager, unavailable host/Atlas/mobile/job telemetry, and no live AI model/provider health.

**Verification.** Production read-only at 2026-11-18 06:37 UTC against
`inventoryai_prod_db` (build `5016553`): 6 active businesses, 11 accounts (9 active), 86
AI turns in the 7-day window (78 ok, 4 degraded, 4 failed; 36 free, 50 paid; 4 failovers;
p95 22,719 ms; $0.053025 provider-reported with 4 unknown), 0 durable 5xx, and 1 ACTIVE
SUPERADMIN with TOTP, 0 WebAuthn keys, 7 unused recovery codes and 0 sessions. AI totals,
model rows, daily rows, outcomes, movement counts, feedback reasons and audit action counts
all reconcile. `/api/health` reported 58 process server errors (last 05:47:53 UTC) while
the durable store held 0: the known pre-deploy #336 gap. `check-docs` reports **60 active
documents / 38 living references**; focused docs suites pass **32/32**; `git diff --check`
is clean. No application code changed.

**Still open.** Deploy #336 when authorized; register a WebAuthn key; rotate the stale
recovery codes; close the access-layer, step-up, audit-retention and alerting gaps in §7 of
the guide. An authenticated browser session was not re-observed in this pass.

---

## 2026-11-18 — PLAT-20 atomic SUPERADMIN guard, monitoring accounting and heartbeat restoration

**Status.** Implemented in the working tree and verified locally; no deployment, recovery-code
rotation or WebAuthn registration was performed. The PR is the review gate.

**What changed.** The administrator lifecycle takes the `platform_admin_guards` lease only for a
disable or delete; enabling no longer queues behind it. The lease is one conditional
`findOneAndUpdate` with a 30 s expiry, a 5 s wait and a retryable 409; a crashed holder's lease is
taken over, and release is token-checked and idempotent. PLAT-8 exercises ten concurrent disables, a
delete/disable race, an enable under a live lease and stale-lease takeover in a disposable database;
the old service fails the first round with two committed disables. The OPS-2 recorder excludes only
the monitoring-only `/api/health/integrity` 503 from `serverErrors`/`lastServerErrorAt`; it is still a
response and a 5xx, and `/api/health/ready` 503s remain server errors. The finish listener passes the
normalised `req.originalUrl` path because `req.path` can be router-relative there. The heartbeat
writer now loads `server/.env` from its own module location with `quiet: true`; the PowerShell wrapper
scopes its error preference around native calls so dotenv's stderr banner is logged, not fatal.

**Verification.** The first full run exposed one expected documentation failure only: `CLAUDE.md`
still stated 222 `server/src` modules after the guard model added the 223rd. After correcting that
count and adding this record, the full suite passes **3,150/3,150** across **506** suites; `tsc`
exits 0, PLAT-8 passes, PLAT-4/PLAT-7 pass **14/14** with two mode skips, OPS-2 passes **13/13**, and
the focused docs suites pass **32/32**. The registered integrity task returned `0`, the heartbeat is
`checkedAt=2026-11-18T05:49:03.828Z`, and `/api/health/integrity` answered **200 / fresh**. No
deployment was made.

**Still open.** Recovery-code rotation needs the current password plus a live TOTP or current recovery
code; WebAuthn registration needs the physical key and PIN. The local recovery-code file is stale
until rotation.

---

## 2026-11-16 — PLAT-5 administrator recovery, MFA lockout and lifecycle hardening

**Status.** LOCALLY COMMITTED IN THIS SESSION (see `git log`); NOT PUSHED, DEPLOYED OR PUBLICLY
EXPOSED. No CI run was observed.

**What changed.** Recovery codes are generated only after the signed-in administrator re-enters the
current password; ten 12-character codes are shown once, stored only as SHA-256 digests, consumed
atomically and refused on reuse. Password change proves the current password, stores a new bcrypt
hash, stamps `passwordChangedAt` and revokes every platform session, including the caller's. A new
SUPERADMIN-only lifecycle surface lists administrators, disables/enables, deletes and removes a
WebAuthn key; disable/delete/key removal revoke the target's sessions, self-disable/self-delete are
refused, and the last active SUPERADMIN is protected. Every operation is audited with actor and
target metadata; no code, password or hash is written to the trail.

**MFA lockout.** Five failed TOTP, WebAuthn or recovery-code factors in 15 minutes lock MFA for 15
minutes. The counter and lock live on the administrator row and are updated with one atomic pipeline,
so concurrent failures cannot each pass a read-then-increment check; the lock is shared across IP
addresses and a successful factor clears it. The misleading `platform.routes.ts` comment now states
that the per-IP limiter is one layer and the durable account lock is the other.

**HTTPS and cookies.** `PLATFORM_CONSOLE_ORIGIN`, `PLATFORM_API_ORIGIN` and
`PLATFORM_WEBAUTHN_ORIGIN` must be bare origins; non-loopback values must be HTTPS. A path, query,
fragment or userinfo fails closed in runtime configuration and production validation. The WebAuthn
RP ID must be the origin host or a parent domain. Session and CSRF cookies are `Secure` in
production, on any HTTPS origin and when `NODE_ENV` is missing; only explicit development/test on
loopback HTTP may omit it.

**Verification.** `npx tsc --noEmit` and targeted ESLint pass. `PLAT2` **10/10**, `PLAT3` **13/13**,
`PLAT4` **13/13** (TOTP and WebAuthn lock paths), focused platform **36/36**, Phase 23 **21/21**,
real-browser `npm run test:webauthn-e2e` pass. The full server suite passed **3,135/3,135 across 501
suites — 0 failed, 0 skipped, 0 todo**, exit 0; the WebAuthn-lock test was added after that run and
passes in `PLAT4` **13/13**. `node scripts/check-docs.mjs` reports **38 active
documents, 30 invariant rows and 16 living references**; the route-inventory and documentation
suites pass at **112 routes / 61 gated / 22 authenticated / 29 public / 0 role-gated**. The first
full run's only failures were the three new routes missing from the Phase 23 declaration register;
they are now declared with reasons and the rerun is clean. No push, PR, deploy, OTA, external
identity project, tenant-detail read or support grant was made.

**Next.** Before any exposure, add the forced first-login recovery-code ceremony and a rehearsed
break-glass runbook, choose audit retention/least-privilege database access, and prove the real
HTTPS/origin boundary. Observe the `webauthn-e2e` CI job and add it to branch protection after a
push is authorized.

---

## 2026-11-16 — PLAT-4 review, CI browser proof and production gates

**Status.** LOCALLY COMMITTED IN `40f2758`; NOT PUSHED, DEPLOYED OR PUBLICLY EXPOSED. No CI run
was observed for the new job.

**What changed.** The four platform commits were re-reviewed with the CORS fix, the console API-base
fix and the browser E2E as the focus. `40f2758` removes unused platform helpers, adds the console
origin to CORS only when the platform secret is configured, requires `PLATFORM_CONSOLE_ORIGIN` when
that secret is set in production, and makes the E2E cleanup remove actorless replay/tamper audit rows
and fail if any administrator, session or audit row remains. The CORS reflection regression is now
pinned by a test using `x-platform-csrf` and `x-platform-console`; `PLAT2` and the real browser
sign-in confirm the `/api/platform` mount. The AI-118 files are not in any of the five commits and
remain uncommitted in the working tree.

**CI and gates.** `.github/workflows/ci.yml` gained a fifth job, `webauthn-e2e`, with a disposable
`mongo:7` service, headless Chrome and a 10-minute bound. The script now accepts a configurable CDP
port, Linux Chrome paths and a CI-only no-sandbox flag. Two living reference documents were added:
`docs/platform-console/04-production-readiness.md` (HTTPS/domains, network isolation, separate credentials,
cookie/CORS proof, MFA recovery, audit retention/database permissions, support grants, CI evidence
and sign-off) and `docs/platform-console/07-security-recommendations.md` (P0–P2 recommendations only).

**Verification.** `npx tsc --noEmit`, ESLint on every changed file, `git diff --check`, PLAT2 **9/9**,
PLAT3 **12/12**, phase07c **17/17**, `npm run test:webauthn-e2e` and `node scripts/check-docs.mjs`
(**37 active documents**, **15 cadence rows**) pass. A `CI=true` E2E run found a harness race that
could accept the previous `/auth/login` response; the wait now requires a new call, and the CI-flag
rerun passes. The local E2E's cleanup
verification reports zero administrators, sessions and audit rows; the CI job itself is unrun. The
full server suite was not rerun after the review edits; the last run was **3,121/3,121**. No push,
PR, deploy, OTA, external identity project or support grant was made.

**Next.** Close the P0 items in the readiness checklist before any exposure: recovery/break-glass and
administrator lifecycle, per-account MFA attempt budgeting, a fail-closed HTTPS/network deployment
guard, and audit retention plus least-privilege database access. Then observe the `webauthn-e2e` CI
job on GitHub and rerun the full suite.

---

## 2026-11-16 — PLAT-1 internal Platform Operations, durable monitoring and platform-admin alignment

**Status.** COMMITTED IN `d02a549`; NOT DEPLOYED. No operator UI, device/emulator pass or
production exposure was performed at PLAT-1; §27IM later added the console, MFA and audit, committed
and browser-verified.

**What changed.** The customer-facing OPS-7 draft was removed before commit: `GET /api/operations`,
the `operations.view` capability, the mobile Operations tile/screen, its stack entry, API helper and
RBAC-mirror entry are gone. In their place is a separate `/api/platform` plane: `platform_admins`
with no `businessId` and no tenant role, `platform_admin_sessions` with a 15-minute idle timeout and
8-hour absolute cap, a distinct `PLATFORM_ADMIN_JWT_SECRET` with fixed issuer
`inventory-ai-platform` and audience `platform-admin`, and platform-only capabilities
(`platform.health.read`, `platform.metrics.read`, `platform.audit.read`,
`platform.admin.manage`). `GET /api/platform/operations` returns cross-tenant aggregate service,
AI, feedback, usage and 5xx data with no tenant selector and no PII. `ops_error_events` and
`ops_feature_usage` are preserved with their 90-day TTLs and tenant teardown; the `operations`
feature key was removed and `/api/ai/metrics` counts as `ai`. The bootstrap is
`npm run platform-admin:create`; the password is read from the environment and never printed.

**Verification.** PLAT-1 suite **14 pass / 2 mode-skipped unit suites** in db mode: unauthenticated
401; OWNER/ADMIN/MANAGER/STAFF all 401; both-direction token rejection; READ_ONLY 403 on the
report; missing-secret 503 on both the report and login, with no right/wrong-password oracle;
same-token demotion/disable; logout revocation; renewal without a second
session row; exact two-tenant aggregation in a fixed window; ignored `businessId`; no emails or user
ids in the body; durable writers preserved. Phase 23 **21/21** (32/32 with route inventory); runtime
matrix **10/10**; route inventory **96 routes / 56 gated / 17 authenticated / 23 public / 0 role-gated**; DEMO-2 tenant
teardown **8/8** (both new collections are seeded, previewed and removed); server
`tsc --noEmit` and targeted ESLint pass; mobile `tsc` and targeted ESLint pass; mobile Jest **111
suites / 1,273 tests**; full server unit suite **2,125 pass / 69 skipped / 0 failed** (439 suites);
docs guards **31/31**; `scripts/check-docs.mjs` reports 35 indexed active documents.

**Not done at PLAT-1 (superseded for the first three by §27IM).** There was no console UI, dedicated
admin origin, WebAuthn/TOTP or platform audit log at that point; §27IM later implemented and
committed them. A support grant, hosted load test, restart drill and real database outage remain
undone. The interim platform credential was a local password. Committed in `d02a549`; no push, PR,
deploy or OTA.

**Next.** The console and MFA gates are closed; an external dedicated identity project, support
grants and tenant-detail reads remain open before any production exposure. Run mobile Jest and the
docs guards again before a release.

## 2026-11-16 — AI-117 feedback conversation preview

**Status.** DEPLOYED AND DEVICE-VERIFIED; one out-of-stock wording finding. Server and mobile
implementation are tested, PR #312 merged as `13fb3f8`, and the OTA plus the ordered OPPO passes
are complete.

**What changed.** The review queue remains excerpt-only. A new OWNER/ADMIN-only read returns one
report's complete stored answer and at most six surrounding USER/ASSISTANT messages, with the
reported message marked and the window's omissions explicit. The mobile queue gains **View
conversation**, and the preview screen can mark the report reviewed. The design records the new
permission-gated route as **91 routes / 55 gated**; §27II records the feature and its limits.

**Verification so far.** `AI117-ai-feedback-conversation.test.mjs` passed **4/4**; the two mobile
suites passed **7/7**; server and mobile `tsc --noEmit` passed; targeted ESLint passed; the
route-inventory guard passed **11/11**; `scripts/check-docs.mjs` passed. The full server unit suite
passed **2,118 / 67 skipped / 0 failed** (435 suites) and the full mobile Jest run passed **111
suites / 1,273 tests**.

**Production and device verification.** Production serves `13fb3f8` with `status: ok`,
`db: connected` and **0** `5xx`; an unauthenticated feedback request answers **401**. OTA group
`a6c66e94-8672-4308-a817-1ca679a283b6` (Android update `01a1e151-8a83-7213-94a5-c2382069afbe`,
runtime 1.0.2) applied after clearing a stale local update state on the test device. In the app,
OWNER opened the queue with **View conversation**, read the complete 19-line reported answer and
the surrounding 05:24–05:44 thread, saw the outlined **Reported answer** card, marked the report
Reviewed and saw the queue reload with **Reviewed** / **Reopen report**. MANAGER and STAFF each
signed in and were denied with the role message. Follow-ups narrowed a fresh 19-product low-stock
answer to **10** at Shop Front and then **6** out of stock; Inspect named `Filtered previous
results`, `Products: 10` and `Location: Shop Front`. The out-of-stock answer also printed “I could
not read that from your records just now” beside the correct six zero-quantity rows; this is
recorded as an open answer-composition defect, not a data leak. The temporary accounts were
disabled after the pass. Evidence: [`ai117-2026-11-16`](evidence/ai117-2026-11-16/README.md).

**Next.** No AI-117 code change remains. Fix the contradictory out-of-stock sentence separately;
the role and tenant boundaries are intact.

---

## 2026-11-16 — AI Assistant improvement roadmap and implementation audit

**Status.** PASS (docs-only). The owner's eight-item improvement list was reviewed against the
current code and production baseline and established as a permanent roadmap. No product code was
changed, no deployment was made, and no AI provider turn was spent.

**What changed.** Added
[`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md), linked it from the
docs map and the AI limits guide, and recorded the audit as §27ID. The roadmap separates what is
already implemented from what is planned. In particular, **Open the full restock list** is already
implemented and tested; **Copy Answer** and **direct product navigation from an answer** are not.
The complete-list work is partially served by the app's Inventory, Restock, History, Products and
Locations screens, but the assistant has no in-chat paging or search. Deterministic finalizers cover
many high-value figures, but not every wording. Follow-ups carry text history, not the previous
structured result set. Location comparison and restock priorities exist; two-product/minimum
comparison, decreasing-inventory verdicts, run-out forecasts, excess rules and a single consistent
report read do not. Transparency is strong for grounding and partial restock pages, with residual
gaps for generic lists and silent length trimming.

**Verification.** The docs map guard and whitespace check were run after the edit; no server or
mobile typecheck/test was appropriate because no executable source changed. Production health,
readiness and integrity were not re-queried for this docs-only record; their last recorded results
remain `1c3928b`, 0 `5xx`, ready 200 and integrity `fresh`.

**Next.** Slice A is the answer-actions increment already prioritised by the owner: copy the full
answer, verify the existing Restock action, and add product-detail actions backed by server-issued
ids. No later slice starts until Slice A is tested, documented and verified in production.

---

## 2026-11-15 — AI-110: contextual assistant entry and the restock shortfall

**Status.** PASS. PR #295 merged as `7315675` with all four required CI checks green and
auto-deployed; the production OTA from the same commit loaded on the installed app and the new
entry points and shortfall were exercised there. A follow-up turn found a false completeness claim
in a partial restock answer; PRs #297–#300 closed the remaining wording paths and the final
production retest showed the truthful partial-list sentence on the phone.

**What changed.** Product detail now offers **Ask about this product** and a per-location stock row
offers **Ask about this stock** to members with assistant access. Both open `/ai/new` with a
question built from the recorded product name, SKU and (for stock) location on screen. The
question is **prefilled, not sent**: opening the card spends no provider turn. The shared builder
is bounded at the assistant's 4,000-character limit, and a missing, blank or oversized route
parameter renders nothing. Separately, `productService.unitsBelowMinimum` computes the gap to the
configured minimum once, server-side: `null` without a minimum, `0` at the threshold, otherwise
the positive gap. The reorder row and the assistant's stock card carry it, so the Restock screen
and the assistant quote the same number. It is a threshold shortfall, not a recommended order
quantity. The assistant remains read-only; no tool, permission or data scope changed.

The same restock question exposed a false completeness claim: the answer read 10 of 19 rows and
called them “The full restock list”. The existing AI-90 guard stopped the finalizer from adding
names to a partial page, but did not correct the model's own claim. Four deterministic changes
closed it: `withCompleteRestockNames` qualifies a partial page; #298 corrects a `first N are below`
lead-in to the rows actually shown; #299 counts the names in a full-list sentence when the tool
rows were not captured; and #300 adds a text-only guard **after every other transformation** that
reads the total from the answer itself. The result is `Showing 10 of 19 restock products; open the
Restock screen for all of them.` The correct total and urgent rows are kept, and an answer whose
names already match its total is untouched.

**Verification.** `npm run typecheck` passed on both server and mobile; mobile `npm run lint` and
scoped server ESLint passed. Focused Jest **2 suites / 15 tests** passed. The AI-110 server tests
are **4/4**, the AI-2 read-only invariant suite is **14/14**, and the AI-60 suite is **64/64**
including the partial-page guards and the final text-only case. The full server unit suite is
**2,151 tests — 2,087 pass, 64 skipped, 0 fail**. Full mobile Jest is **105 suites / 1,240 tests,
all pass**. `node scripts/check-docs.mjs` and `git diff --check` passed. The AI-2 scan initially
refused the new service call, correctly; the fix names `productService.unitsBelowMinimum` in the
allow-list as a pure formatter. That follow-up is `a5eb4dd`.

**Production and phone.** Render auto-deployed the server changes. `/api/health` reports commit
`1c3928b`, `status: ok`, `db: connected`, **0** `5xx`; `/api/health/ready` returned **200** and
`/api/health/integrity` returned **200 fresh**. OTA
group `1d139ae9-c7e2-48a2-b33e-63561b761515` (update
`01a1df51-b3a3-71a8-b8cf-244282f91ff4`, runtime `1.0.2`, from `7315675`) was published to the
production channel. On the installed `com.inventoryai.app`, the Restock screen showed **19**
products with shortfall lines from **11** to **87** units; the Razer BlackWidow V4 Pro detail
showed the assistant card, and its button opened **New Chat** with
`How much stock do we have for Razer BlackWidow V4 Pro (SKU DEMOSKU-73), and at which locations?`
in the composer and no turn spent. Send returned **0 units at Shop Front and 0 units at Main
Warehouse**, `Read: Inventory rows`, `Ref: cf0f55c5`. A follow-up restock question produced the
10-of-19 “full list” answer; after the four guards, the final fresh-chat retest at
**2026-11-16 01:22 local** (17:22Z) named **19** as the total and ended with
`Showing 10 of 19 restock products; open the Restock screen for all of them.` — `Ref: 5740bc83`,
on the wirelessly mirrored OPPO CPH1969. No “full restock list” claim remained.

**Limits and resource use.** The contextual card is not on history, purchase-order or restock rows.
The shortfall ignores lead time, pack size and supplier minimums. The guard corrects a completeness
claim; it does not turn a ten-row page into the whole restock list, so the answer still links to the
Restock screen for all 19. The device proof used the production app because the local
`com.inventoryai` development client cannot complete Firebase sign-in without its native
`google-services.json`; the shared code is unit-tested, but this UI was not re-run in the dev
client. One production OTA was published; no EAS build was spent. PRs #298–#300 are server-only, so
no further OTA was needed.

---

## 2026-11-15 — Scheduler proof and hosted freshness for the integrity monitor

**Status.** PASS for the trigger proof and the hosted freshness path. PR #293 merged as `7ebc9a3`
with all four required CI checks green and auto-deployed; `/api/health` reports `status: ok`,
`db: connected`, commit `7ebc9a3`, **0** `5xx`, and `/api/health/integrity` returns **200** `fresh`.
The audit and monitor remain read-only with respect to inventory and ledger data; the accepted
2,517-id baseline was not modified.

**1. The scheduler mechanism — proven now, without waiting.** A temporary current-user task,
`InventoryAI Integrity Audit - Trigger Proof`, was registered with a single one-off trigger at
**2026-11-15 19:11:35 local** and the same wrapper action as the daily task. It fired automatically;
`LastTaskResult` was **0** and the scheduler log ended `finished with exit 0`. The temporary task was
then unregistered. The permanent `InventoryAI Inventory Integrity Audit` task was unchanged:
**Ready**, last result **0**, next run **2026-11-16 07:30 local**, and no duplicate task remains.
Evidence: [`scheduler-trigger-proof-2026-11-15.md`](evidence/inventory-integrity-monitor/scheduler-trigger-proof-2026-11-15.md).

**2. What changed during the proof — one resolved, none new.** The proof run recorded
`2026-11-15T11:11:36.859Z`: **UNCHANGED**, **0 new**, **1 resolved**, **4,896** `STOCK_IN` rows.
The resolved id is `ORPHAN_STOCK_IN:6aef380db94b2abdac698af8` (SteelSeries, `DEMO-8-8`, quantity
14). A matching inventory row was created at **2026-11-15T09:43:59.735Z** by external PO receipt
activity (`PO-DEMO-00006`), alongside five new stock-ins; the scan count rose from 4,891 to 4,896.
This was not a monitor repair. The baseline still contains the resolved id, so it will report one
resolved row on each run until an explicitly approved refresh. Current findings are **2,516**
(2,502 perf-seed + 14 SteelSeries). Addendum:
[`TRIAGE.md`](evidence/inventory-integrity-2026-11-15/TRIAGE.md).

**3. Hosted freshness — deployed and monitored.** The wrapper now calls
`server/scripts/write-integrity-heartbeat.mjs`, which upserts **one** document in
`integrity_monitor_heartbeats`; it imports no inventory, ledger, purchase-order, product, location,
user or business model. `GET /api/health/integrity` returns **200** only when that heartbeat is at
most **26 hours** old and marked `UNCHANGED` or `NEW_FINDINGS`; missing, stale, malformed and
`NOT CHECKED` all return **503**. The production document was written and read back: `UNCHANGED`,
4,896 scanned, 0 new, 1 resolved. UptimeRobot monitor **Inventory AI integrity freshness**
(**804681164**) checks the endpoint every five minutes, is **Up**, and reported a test notification
sent to the account e-mail. Evidence:
[`hosted-heartbeat-2026-11-15.md`](evidence/inventory-integrity-monitor/hosted-heartbeat-2026-11-15.md).

**Verification.** `npm run test:unit`: **2,079 pass, 0 fail, 64 skipped**. The new
`integrity-heartbeat.test.mjs` is **14/14**: the 26-hour threshold, missing/stale/NOT CHECKED/invalid
states, the HTTP 200/503 contract, the writer's single-collection surface and its refusal of a
free-form database. `npm run typecheck` passed; scoped ESLint on the changed server files passed;
the route/module documentation guards passed after updating §2.6 and the Phase 23 public register.
The four CI jobs are green.

**Limits.** The live transition to stale was **not** forced on the production heartbeat; the 503
branches are unit-tested and the 26-hour threshold is the production setting. The first automatic
daily run is still pending at **2026-11-16 07:30 local**; this entry proves the trigger mechanism
and the monitor, not that daily run.

**Next.** After the 07:30 run, verify `LastRunTime`, task result, new/resolved counts, history and
logs, then confirm the endpoint advanced its `checkedAt`. No repair or baseline refresh is approved
by this entry.

## 2026-11-15 — Post-deploy phone proof, orphan triage, and scheduled read-only monitor

**Status.** PASS for all three approved steps. PR #291 merged as `9d09962` with all four required
CI checks green and auto-deployed; `/api/health` reports `status: ok`, `db: connected`, commit
`9d09962`, **0** `5xx`, and readiness 200. The deployed production commit `cd3b1c0` answered health
the same way before the phone run. Only the designated `Phone Smoke Product` fixture was written;
no production inventory outside it was modified.

**1. The deployed build on the phone — 60/60, exit 0.** Run
`2026-11-15T04-38-41-598Z-transfer` on the CPH1969, Android 11, against
`https://ai-inventory-l1mi.onrender.com` at commit `cd3b1c0`. The journey did one stock-in, a forward
transfer, a reverse transfer, the same-location refusal, the over-quantity refusal and one stock-out.
Both refusals ended with `Transfer stock` disabled, and no `SAME` or `OVER` row was written. The
run's own verifier read six rows and the standalone verifier returned `result.ok: true`, `rows: 6`,
`errors: []`, net `0` at both locations, source **3**, destination **0**. Report and screenshot:
[`evidence/device-runs/2026-11-15T04-38-41-598Z-transfer`](evidence/device-runs/2026-11-15T04-38-41-598Z-transfer/report.md).

**2. The 2,517 orphan findings — triaged, not repaired.** The read-only provenance pass confirmed
**2,502** in the synthetic `PERF SEED` tenant and **15** old `steelseries` `DEMO-*` movements; all
are `STOCK_IN`, all belong to those two synthetic tenants, and `rak gears` is clean. In the perf
tenant, **2,216** are `SEED-*` seeded movements and **286** are purchase-order receipts; all 286
reference a receipt line across 186 POs. `unreceiptedPoStockIns` is **0**. The options, the backup
requirement and the explicit approval gate are in
[`TRIAGE.md`](evidence/inventory-integrity-2026-11-15/TRIAGE.md). The recommendation is to keep the
rows as accepted history and monitor for new findings; **no row was deleted or repaired.**

**3. The scheduled monitor — installed and run.** `server/scripts/lib/inventory-integrity-monitor.mjs`
compares the audit with an accepted baseline; `server/scripts/monitor-inventory-integrity.mjs` is the
CLI; `scripts/run-integrity-audit.ps1` is the task wrapper. The baseline of 2,517 ids was accepted at
`2026-11-15T04:45:59Z`. Windows task `InventoryAI Inventory Integrity Audit` runs daily at **07:30
local** with `StartWhenAvailable`; its first run was `UNCHANGED`, **0 new / 0 resolved**, scanned
**4,891** rows, task result **0**, next run **2026-11-16 07:30 local**. History is in
`%LOCALAPPDATA%\InventoryAI\integrity-audit\` (`latest.json`, `latest.md`, `history.jsonl`), and a new
finding opens one GitHub issue titled `[inventory-integrity] New findings detected`. The monitor
tests are **16/16**, including a source scan that refuses a write call; the alert path itself was not
exercised against GitHub because there were no new findings.

**Verification.** `TEST_MODE=unit node --test test/inventory-integrity-monitor.test.mjs` **16/16**.
The six targeted suites (phase 04 inventory, inventory idempotency, integrity audit, transfer UI
verification, device harness, monitor) passed **163/163** with `TEST_MODE=db`, 0 fail and 0 skipped.
`npm run typecheck`, scoped ESLint on the three new JavaScript files, and
`node scripts/check-docs.mjs` passed; the four CI jobs (server, mobile, secret-guard,
attribution-guard) are green. The wrapper ran once under Task Scheduler and once manually
after the GitHub CLI fallback guard was added; both exited 0, and the second run at 04:59:55Z was
**UNCHANGED / 0 new** with three local history entries.

**Limits.** The monitor is a current-user Windows task, not a hosted pager: it runs only while the
laptop is signed in and online. GitHub's own `schedule` trigger has never fired in this repository.
The baseline accepts known candidates; it does not make them correct. The alert path itself was not
exercised against GitHub because there were no new findings; its policy and source are unit-tested.

**Next.** The first automatic monitor run is 2026-11-16 07:30 local; review only a **new** finding
against the baseline. No repair or tenant cleanup is approved by this entry.

## 2026-11-15 — Stock-in retry, read-only integrity audit, and automated transfer proof

**Status.** PASS. PR #289 merged as `cd3b1c0` with all four required checks green and deployed; the
production health endpoint reports `status: ok`, `db: connected`, **0** `5xx`, and readiness 200.
The stock-in retry was hardened, the read-only inventory audit was added and run against production,
and the installed-app transfer journey now covers both directions, both refusals, and the ledger.
Only the test fixture `Phone Smoke Product` at the two smoke locations was written; the audit
modified nothing.

**Stock-in retry.** `inventoryService.stockIn` now retries the **whole upsert** after a duplicate-key
race, up to three attempts, instead of retrying an update-only write. The old retry returned `null`
if the winning row had been removed by its own compensation, which would let the loser write a
ledger row with no inventory row. `createdRow` is tracked from the successful attempt, so
compensation still chooses between deleting a newly created row and reverting an existing one. The
new regression in `phase07a-inventory-compensation.test.mjs` simulates the winner inserting at 7,
removing that row, and throwing `E11000`; the loser must insert its own row and leave exactly one
ledger row. Phase 07A passed **10/10**.

**Read-only audit.** `npm run audit:integrity` reports (1) a `STOCK_IN` with no exact
business/product/location inventory row and (2) a `STOCK_IN` with `reason: "PO receipt"` and a PO
number whose receipts reference no movement for it — the signature of an ambiguous finalize that
may have applied. It defaults to all history, accepts one tenant or a bounded window, and is fixed
to development, or production only with `--with-production`; there is no free-form database flag
and no repair flag. Both read-only CLIs disable Mongoose `autoIndex`/`autoCreate`, so connecting
cannot build indexes. The audit passed **22/22** against real MongoDB fixtures, including tenant and
cutoff controls, plus a source scan that fails if a write call or index build is reintroduced.

**Production audit finding.** The read-only run scanned **4,891** `STOCK_IN` rows and found
**2,517 orphans** and **0 unreceipted PO receipts**. It exited **1** by contract, not as a pass. The
findings are confined to the synthetic `PERF SEED — AI assistant stress test (do not use)` tenant
(**2,502**, mostly `Seeded movement` plus 286 perf-seed `Purchase order receipt` rows) and
`steelseries` (**15** old `Shop Front` demo-seed movements). The test tenant `rak gears` is clean.
No row, inventory quantity, PO or index was changed; the evidence records the finding for an owner
decision rather than deleting history.

**Installed-app transfer.** The installed `com.inventoryai.app` **1.0.2** on CPH1969 / Android 11
ran the production journey with `--verify-ledger --verify-production`: **60/60 steps passed, exit
0**. It stocked one unit in, transferred it across and back, refused the same-location and
over-quantity forms (each with the submit’s own `enabled="false"`, not only the warning), stocked
one out, and left the fixture at **3 at `Phone Smoke Location`, 0 at `Phone Smoke Location 2`**.
The read-only verifier read back exactly **6 rows** under
`PHONE-TRF-2026-11-15T03-54-10-861Z-{IN,F,R,OUT}`, with no `SAME`/`OVER` rows, net **0** at both
locations. Running it exposed four harness defects that are now fixed and tested: `{{runId}}` was
not substituted into a typed value, a slow location picker was re-tapped until it toggled closed,
the warning banner is above the fold and had to be scrolled into the accessibility tree, and opening
the same transfer deep link while its form was mounted did not reset it. Harness self-test is
**122 steps**; the harness suites pass **80/80**.

**Limit.** The audit’s production finding is a candidate list, not a repair; no operational
inventory was touched. Android only; no iOS device. Evidence:
[`inventory-integrity-2026-11-15`](evidence/inventory-integrity-2026-11-15/README.md) and
[`2026-11-15T03-54-10-861Z-transfer`](evidence/device-runs/2026-11-15T03-54-10-861Z-transfer).

---

## 2026-11-15 — Installed-app transfer checks and inventory write-path audit

**Status.** PASS. PR #287 merged the permanent transfer regression as `996e49b` with all four
required checks green; Render auto-deployed it at 02:24Z, and `/api/health` reported `status: ok`,
`db: connected`, commit `996e49b`, 0 `5xx` while readiness returned **200**. The installed
`com.inventoryai.app` **1.0.2** build then exercised the transfer form on a CPH1969 Android device,
and the other inventory write paths were reviewed and tested. Only the two smoke locations and
`Phone Smoke Product` were touched; no operational location or inventory changed.

**Installed-app transfers.** The forward form moved **2** units, showing `Phone Smoke Location:
3 → 1` and `Phone Smoke Location 2: 0 → 2` under `SMOKE-UI-TRANSFER-001`. The reverse form moved
them back, showing `Phone Smoke Location 2: 2 → 0` and `Phone Smoke Location: 1 → 3` under
`SMOKE-UI-TRANSFER-002`. The final dashboard showed **In stock 1**, **Low stock 0**, **Out of stock
0**, **Active products 1** and **Total on-hand qty 3**. The ledger read back **14 movements**, of
which **8** are `TRANSFER` rows; each UI reference has exactly one row per location, and there are
**0** rows whose reference contains `SAME` or `OVER`.

**Installed-app refusals.** Choosing `Phone Smoke Location` as both source and destination showed
“Choose two different locations — a transfer moves stock somewhere else” and left the submit button
disabled. With 3 available, quantity 4 showed “Only 3 available to move — the server will not let
stock go below zero” and also left submit disabled. Neither attempt called the API, changed stock,
or wrote a ledger row. The matching server-side refusals remain independently covered by the
production API checks and Phase 19.

**Write-path audit.** Every quantity-changing route mounts `idempotent()`:
`POST /api/inventory/stock-in`, `/stock-out`, `/adjust`, `/transfer` and
`POST /api/purchase-orders/:id/receive`; PO creation is also keyed. The services use atomic
single-document guards plus quantity-anchored compensation, write one transaction per movement
(two for a transfer), and the PO path is claim-first so a losing concurrent receive moves no stock.
PO update/issue/cancel are guarded state transitions with no inventory movement. The four relevant
DB-backed files passed **69/69** (`phase04-inventory`, `phase07a-inventory-compensation`,
`phase13-receiving`, `phase19-transfers`), and the idempotency file passed **10/10**.

**Residual risks.** The architecture is deliberately single-document atomic plus compensation, not
a multi-document transaction: a concurrent movement can make a compensation no-op, which is logged
and leaves the original movement durable. A narrow stock-in duplicate-key retry window remains — if
the winning row is removed by its own compensation before the loser's retry, the loser can write a
ledger row without the row. It requires a concurrent failed first stock-in, was not reproduced here,
and is a hardening candidate. Idempotency also applies only when the caller sends
`Idempotency-Key`; every current mobile write form does. These are recorded in the evidence rather
than treated as observed production failures.

**Limit.** Android only; no iOS device is available. No APK, OTA, runtime source, deployment
configuration or AI model changed. The screenshots are of the installed build, not a new one.
Evidence:
[`transfer-ui-and-write-audit-2026-11-15`](evidence/transfer-ui-and-write-audit-2026-11-15/README.md).

---

## 2026-11-14 — Reverse and refused transfers, with permanent idempotency coverage

**Status.** PASS. The 2 units returned from `Phone Smoke Location 2` to `Phone Smoke Location`, both
invalid transfer forms were refused without moving stock or writing a ledger row, and the existing
DB-backed transfer idempotency test now pins both ledger entries and duplicate delivery. Only the two
test locations and the `Phone Smoke Product` fixture were used. No operational location or inventory
was touched, and no server code, configuration, AI model or OTA changed.

**Reverse.** Before the reverse, `Phone Smoke Location` held **1** and `Phone Smoke Location 2` held
**2**. A 2-unit API transfer with reason `Production reverse stock-transfer validation` and reference
`SMOKE-TRANSFER-002` moved the destination `2 → 0` and the source `1 → 3`. Two `TRANSFER` rows were
written: the source leg was previous 2/new 0 and the destination leg was previous 1/new 3. History
grew from **8 to 10**, and the duplicate delivery replayed the same `201` response with both
transaction ids and added no row.

**Invalid requests.** A 1-unit transfer from `Phone Smoke Location` to itself was rejected with
`400 VALIDATION_ERROR`; the field error was on `toLocationId` (`must differ from fromLocationId`).
With **3 units** available, a 4-unit transfer to `Phone Smoke Location 2` was rejected with
`409 INSUFFICIENT_STOCK`. After both refusals the source was still **3**, the destination still **0**,
history was still **10**, and neither reference existed in the ledger.

**Permanent coverage.** The focused transfer case in
[`server/test/INVENTORY-IDEMPOTENCY.test.mjs`](../server/test/INVENTORY-IDEMPOTENCY.test.mjs) now
asserts the source and destination arithmetic, exactly one `TRANSFER` row per location with the
correct previous/new quantities, identical response transaction ids on replay, an unchanged
history total on the second delivery, and an unchanged product total. It stays in the existing
idempotency suite rather than duplicating its setup in a second file. Focused run:
`TEST_MODE=db node --test --test-name-pattern="writes both legs once" test/INVENTORY-IDEMPOTENCY.test.mjs`
→ **1 pass, 0 fail**; the complete idempotency file passed **10/10**, and ESLint on it exited 0. The
existing Phase 19 transfer test still covers the same-location and over-quantity refusal paths.

**Production state.** `/api/health` at 18:16Z reported `status: ok`, `db: connected`, commit
`cb4fcf752c03fe138c8091761f6c2119fb6dfa9c`, 0 `5xx`; `/api/health/ready` returned 200. The product
is back at **3 units at `Phone Smoke Location`**, `Phone Smoke Location 2` is at **0**, total on-hand
is **3**, and history has **ten movements**. Evidence:
[`transfer-followups-2026-11-14`](evidence/transfer-followups-2026-11-14/README.md).

**Limit.** The production checks were driven through the API, not the phone UI; no app screenshot
was captured. The permanent test ran against `inventoryai_test_db`, not production. The test-only
destination remains active with no stock.

---

## 2026-11-14 — Production stock transfer preserves total inventory

**Status.** PASS. A 2-unit transfer moved stock from `Phone Smoke Location` to the new test-only
location `Phone Smoke Location 2`, and the business-wide total stayed **3**. No operational
location was selected, and no code, configuration or OTA changed.

**Setup.** The existing product `Phone Smoke Product` (`PHONE-SMOKE-20261115`, minimum stock 2)
held 3 units at the source. `Phone Smoke Location 2` was created for this check with the description
`Test-only inventory transfer destination; not an operational location.` The first attempt stopped
at a `400 VALIDATION_ERROR` before any stock moved — the one-off harness sent `undefined` because
the location-create response uses `id`, not `_id`; the harness was corrected and the empty location
was reused. That was a harness defect, not a server defect.

**Transfer.** With reason `Production stock-transfer validation` and reference
`SMOKE-TRANSFER-001`, the production API returned source `3 → 1` and destination `0 → 2`. The same
request was delivered twice under the same `Idempotency-Key`; the second call replayed the first
`201` body and added no stock or ledger rows.

**Both ledgers.** History grew from **6 to 8** rows. Exactly two rows carried the reference: the
source leg was `TRANSFER`, quantity 2, previous 3, new 1; the destination leg was `TRANSFER`,
quantity 2, previous 0, new 2. There was one row per location, no missing leg and no duplicate.

**Availability and dashboard.** Read-back showed source **1 available** and destination **2
available**, totaling **3**. The dashboard stayed active **1**, in stock **1**, low **0**, out **0**,
total on-hand **3** before and after. The transfer moved stock; it neither created nor removed any.

**Production state.** `/api/health` at 18:05Z reported `status: ok`, `db: connected`, commit
`cb4fcf752c03fe138c8091761f6c2119fb6dfa9c`, 0 `5xx`; `/api/health/ready` returned 200. The product
now holds **3 units across two test locations** (1 and 2) with **eight movements**. No OTA was
published. Evidence: [`transfer-2026-11-14`](evidence/transfer-2026-11-14/README.md).

**Limit.** The check was driven through the production API, not the phone UI; no app screenshot was
captured. The destination was created by the first attempted run, which applied no stock, and was
reused after the empty preflight.

---

## 2026-11-14 — Production restock closes the inventory lifecycle

**Status.** PASS. The existing fixture was restocked from **0 to 3 units**, moving from Out of Stock
to healthy stock and clearing both the out-of-stock and low-stock counts. No product or location was
created, and no code or configuration changed.

**Restock.** In the production app, `Phone Smoke Product` at `Phone Smoke Location` received a
3-unit stock-in with reason `Production restock validation` and reference `SMOKE-RESTOCK-001`. The
confirmation read `Done. Phone Smoke Product at Phone Smoke Location: 0 → 3`. Product detail then
read `3 available` with no Out badge, above its minimum of 2. The dashboard showed active **1**, in
stock **1**, low stock **0**, out of stock **1 → 0**, total on-hand **3**. The low count also fell
from **1 to 0** because 3 exceeds the minimum of 2.

**History.** Inventory History grew from five to **six movements**, newest first. The new row was
`Phone Smoke Location · 0 → 3`, stock in, `+3`, with the reason and reference. Its movement detail
carried previous quantity 0, new quantity 3, change +3, the product, location, reason, reference and
timestamp.

**Cold restart.** After `am force-stop`, the app cold-started into the dashboard and re-read the
production API: active 1, in stock 1, low 0, out 0, total on-hand 3; product detail `3 available`;
History the same six movements and `SMOKE-RESTOCK-001`. The three surfaces agreed after the restart.

**Production state.** `/api/health` at 17:40Z reported `status: ok`, `db: connected`, commit
`cb4fcf752c03fe138c8091761f6c2119fb6dfa9c`, 0 `5xx`; `/api/health/ready` returned 200. The test
product now holds **3 units** and six movements. No OTA was published. Evidence:
[`restock-2026-11-14`](evidence/restock-2026-11-14/README.md).

---

## 2026-11-14 — Production stock-out, negative-stock, and repeated-request checks

**Status.** PASS. The production app removed stock correctly, blocked an attempt to remove more
than was available, and did not produce a negative quantity under an immediate double press. No code
or configuration changed in this session.

**Negative-stock attempt.** With **6 units** of `Phone Smoke Product` at `Phone Smoke Location`, the
stock-out form was given quantity **7**. It displayed `Only 6 available — the server will not let
stock go below zero.` and disabled **Remove stock**. Inventory History stayed at two rows and the
product stayed at 6, so the invalid movement was not recorded. The production form prevents the
submission client-side; the server's `409 INSUFFICIENT_STOCK` path was exercised separately below.

**Valid stock-out.** A 2-unit movement with reason `Production stock-out validation` and reference
`SMOKE-STOCKOUT-002` returned `6 → 4`. The dashboard read total on-hand **4**, in stock **1**, low
stock **0**, out of stock **0**; product detail read `4 available`; History showed three movements,
and the `−2` row's detail carried previous 6, new 4, change −2, stock out, the location, reason,
reference and timestamp.

**Repeated boundary test.** A one-unit movement (`4 → 3`) was recorded while preparing the boundary
test after a keyboard-dismiss layout shift made the automation tap **Remove stock** instead of the
optional reference field; it is included in the final history. Then, with **3 units** available,
quantity **3** was submitted with the button pressed twice in immediate succession. The app returned
one `3 → 0` confirmation and History grew by exactly one `−3` row, from four to five. Final stock was
**0**, never negative. The dashboard then read active **1**, in stock **0**, low stock **1**, out of
stock **1**, total on-hand **0**; the low/out overlap is §19's `available <= minimum` and
`available <= 0` definitions, already pinned by `server/test/SCALE-dashboard-counts.test.mjs`, not a
new regression. Product detail read `0 available` and `Out`.

**Simultaneous guard.** `TEST_MODE=db node --test --test-name-pattern="concurrent stock-outs never
oversell" test/phase04-inventory.test.mjs` passed **1/1**: four concurrent 3-unit stock-outs against
10 units produced three 200s, one `409 INSUFFICIENT_STOCK`, final quantity **1**, and exactly three
`STOCK_OUT` ledger rows. This covers the simultaneous case; the production phone test covers the
repeated-press case.

**Production state.** `/api/health` at 17:26Z reported `status: ok`, `db: connected`, commit
`cb4fcf752c03fe138c8091761f6c2119fb6dfa9c`, 0 `5xx`; `/api/health/ready` returned 200. The test
product remains in the designated tenant at **0 units** with five movements (two stock-ins, three
stock-outs). No OTA was published. Evidence:
[`stock-out-and-negative-2026-11-14`](evidence/stock-out-and-negative-2026-11-14/README.md).

---

## 2026-11-14 — Stock-value answers keep centavos

**Status.** PASS. The production assistant now answers the exact stock value with centavos: the same
6-unit product that previously produced `PHP 95` produced `PHP 94.50` after the change. The
underlying stock-value calculation and the AI model configuration were not touched.

**Defect and change.** The stock-value finalizer's `money()` helper formatted every amount with
`Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 })`, so `15.75 × 6 = 94.50` was displayed as
`PHP 95`. The helper now rounds to cents, uses two fraction digits for a fractional amount, and
keeps a whole-peso amount compact (`PHP 95`, `PHP 12,345`). Only
`server/src/services/ai/answerCompletion.ts` changed; `productService.stockValue()` was not
modified.

**Regression tests.** `server/test/AI93-routing-total-and-evidence.test.mjs` now covers `94.5` →
`PHP 94.50`, `95` → `PHP 95`, and a combined total/highest-value answer at `PHP 94.50`. The focused
suite passed **13/13**; server `typecheck` and `lint` passed.

**Delivery and live retest.** PR **#282** squash-merged as
**`cb4fcf752c03fe138c8091761f6c2119fb6dfa9c`** after all four required checks passed (`server` 3m
10s, `mobile` 1m 34s, `secret-guard` 11s, `attribution-guard` 10s). Render deployed `cb4fcf7` at
17:04Z; `/api/health` reported `status: ok`, `db: connected`, 0 `5xx`, and `/ready` returned 200.
The production app's new answer was “The total stock value at the recorded selling price is PHP
94.50.” with `Read: Stock value` and `Ref: 28910dc7`; the prior `PHP 95` answer (`Ref: 0d48db06`)
remained visible above it. A server-only change, so no OTA was published.

**Limits.** One product, six units and one currency were exercised; mixed-currency and multi-product
totals were not. The production proof is an AI turn over the live tool, not a direct database read.
Android only; no iOS device was tested. Evidence:
[`stock-value-cents-2026-11-14`](evidence/stock-value-cents-2026-11-14/README.md).

---

## 2026-11-14 — Production stock-in and duplicate-submit check

**Status.** PASS, with one display-precision finding. The production app moved the existing test
product from **0 to 6** units across two confirmed movements. The tenant had no location, so the
first step was one clearly labeled test location, `Phone Smoke Location`; it was required for the
stock-in form to have a target.

**Movements.** A 5-unit stock-in with reason `Production stock-in validation` and reference
`SMOKE-STOCKIN-001` returned the alert `Done. Phone Smoke Product at Phone Smoke Location: 0 → 5`.
A second 1-unit movement with reason `Duplicate-submit guard check` and reference
`SMOKE-STOCKIN-002` was submitted with the **Add stock** button pressed twice in immediate
succession; it returned `5 → 6`, not `5 → 7`, and added one history row. After a force-stop/cold
start, Inventory History showed exactly two movements, `0 → 5` and `5 → 6`; each movement detail
carried the correct quantity, previous/new quantity, change, reason, reference, location and
timestamp. The double-press check covers the app's submit guard; the server's same-key idempotency
is covered by `server/test/INVENTORY-IDEMPOTENCY.test.mjs`, which was not rerun in this session.

**Consistency.** Product detail showed `Phone Smoke Location — 6 available`; the dashboard showed
**Active products 1**, **In stock 1**, **Low stock 0**, **Out of stock 0**, total on-hand **6**.
All three surfaces agreed after a cold start.

**Stock value.** One production assistant question returned “The total stock value at the recorded
selling price is PHP 95.” (`Read: Stock value`, `Ref: 0d48db06`). The exact arithmetic is
`15.75 × 6 = 94.50`; the answer's `PHP 95` is a display rounding because the server's `money()`
helper uses `Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 })`. The underlying calculation
is consistent, but the rendered answer loses the centavos. If exact centavos are required, that is
a separate formatter change.

**Limits.** Android only. Persistence is the production API read-back after a cold start, not a
direct MongoDB query. The duplicate test is one immediate double press, not a server-level replay
exercise. The test product and test location remain in the designated tenant; the final stock is
**6 units**. Evidence:
[`stock-in-2026-11-14`](evidence/stock-in-2026-11-14/README.md).

---

## 2026-11-14 — Production product creation and required-name component test

**Status.** PASS. All three production-testing follow-ups were completed: one real product was
created and persisted in the production app, the empty-name behavior has an automated component
test, and the development/production screenshots plus OTA details are recorded in
[evidence](evidence/product-creation-name-focus-2026-11-14/README.md).

**Production product creation.** The designated owner tenant `joffy rak gears` held zero products
before the run. Using production app `com.inventoryai.app` **1.0.2** (versionCode 10), one clearly
labeled test product was created: `Phone Smoke Product`, brand `PhoneSmoke Brand`, SKU
`PHONE-SMOKE-20261115`, description `Created during production phone validation`, cost `10.50`,
selling `15.75`, currency `PHP`, unit `piece`, minimum stock `2`, stock `0`, status `Active`, no
barcode. The Products list showed the row; the detail showed the name, brand, SKU, description,
prices, unit, minimum stock and stock; the edit form read back all values including `PHP`; and the
dashboard reported **Active products 1**, **In stock 0**, **Low stock 1**, **Out of stock 1**, total
on-hand **0**, with the product card at `0 available · minimum 2`. After `am force-stop` and a cold
start, Products and the detail returned the same record and `Updated: Nov 15, 2026 · 00:13`, proving
the production API was reading a persisted row rather than app memory. No direct MongoDB query was
run from the development host; the production API read-back after process death is the persistence
evidence. The test product was **not deleted**; it remains in that tenant with stock `0`.

Screenshots: [list](evidence/product-creation-name-focus-2026-11-14/prod-product-list.png),
[detail](evidence/product-creation-name-focus-2026-11-14/prod-product-detail.png),
[edit read-back](evidence/product-creation-name-focus-2026-11-14/prod-product-edit-prices.png),
[dashboard](evidence/product-creation-name-focus-2026-11-14/prod-dashboard-after-create.png) and
[after cold restart](evidence/product-creation-name-focus-2026-11-14/prod-product-after-cold-restart.png).

**Required-name fix.** PR **#278** squash-merged as
**`a7be9cd43f25ceca8aaa1c6a47bcfbcff67626ac`** after all four required checks passed. The production
OTA ran on runtime **1.0.2**, update group **`2110458d-40ca-4975-813c-f182acb3e3aa`**, Android update
ID `01a1dac9-0c80-7372-b8de-d63aba0cf62f`, from commit `a7be9cd`; the publish output is preserved in
[`ota-publish.txt`](evidence/product-creation-name-focus-2026-11-14/ota-publish.txt). On the OPPO,
an empty form submitted with **Create product** focused the name field, opened the keyboard and
displayed `Name is required`; development and production screenshots agree. Products,
dashboard totals and the AI thread-opening regression checks passed in the same production session.

**Automated component test.** PR **#279** adds
`mobile/__tests__/product-form-required-name.test.tsx` and squash-merged as
**`6b6ef1f0ac41d44bd09268658bbe91023361f65c`**. The test renders the real `ProductForm` with an
empty name and asserts that `productsApi.create` is not called, the name field's focus handle is
called, and `Name is required` is visible. It passes **1/1**; `npm run typecheck` and `npm run lint`
both passed locally, and the PR's four required checks passed (`server` 2m 59s, `mobile` 1m 17s,
`secret-guard` 11s, `attribution-guard` 7s). The test stubs the visual `Input`; the real ref
forwarding is covered by `keyboard-avoidance.test.tsx` and the phone retest.

**Limitations.** Android only; iOS was not tested. The component test proves the form requests
focus, not that Android moves the cursor; the screenshots and the OTA retest cover the device
behavior. The product persistence evidence is an end-to-end API read-back after a cold start, not a
DBA query. These mobile and documentation changes did not change the production server; Render was
not redeployed, and production served `cd4efcc` throughout.

---

## 2026-11-14 — AI-107 production smoke: exact total confirmed

**Status.** PASS. One authorized production turn on the synthetic `PERF SEED` tenant returned the
exact business-wide total computed by `productService.stockValue`: **46,922,439,210** (currency
none recorded, **10,000** products, **2,446,801** units, **0** unpriced). The production tenant's
total differs from the staging P6 tenant's **49,991,557,115** because the data differs; the expected
value was read live, not hard-coded.

**Turn.** Question: “What is the total stock value of all my inventory?” Answer: “The total stock
value at the recorded selling price is 46,922,439,210.” Model `openai/gpt-oss-20b` (paid), tools
`getStockValue`, turn `c103afad`, **9,304 ms**, 18,641 input / 244 output tokens, not degraded.
Deployed commit `cd4efcc`. All five checks passed: HTTP 201, `getStockValue` present, exact total,
no other large total, non-empty answer. Evidence:
[`production-ai107-smoke`](evidence/production-ai107-smoke-2026-11-14/README.md).

**Limits.** This is one paid turn on one synthetic tenant, not a production-wide evaluation. It
verifies AI-107's total-only finalizer against live tool data; it does not establish multi-instance
behavior or the scoped/mixed-currency paths. Inventory was not modified; the ordinary
conversation/message and quota records were created. No configuration, model order or data was
changed, and cost was not separately measured.

**Supersedes.** This entry corrects the PR #275 entry's statement that no production AI prompt was
run and that AI-107's behavior under a production question remained unverified.

---

## 2026-11-14 — PR #275 merged and production deployment

**Status.** Complete. PR #275 squash-merged as `cd4efcc` after all four required checks passed:
`server` 3m 0s, `mobile` 1m 38s, `secret-guard` 11s, `attribution-guard` 7s. No separate GitHub
review record was required by branch protection; the owner's merge instruction was the approval.
Render replaced `8245e54` with `cd4efcc` in about 45 seconds.

**Production health.** At 14:27:11Z, `/api/health` returned 200 with `status: ok`, `db: connected`,
`environment: production`, commit `cd4efcc`, uptime **32 s**, **9** `2xx`, **0** `5xx` and
`serverErrors: 0`; `/api/health/ready` returned 200. At 14:28:36Z, after the boot window, health
returned 200 with uptime **116 s**, **31** `2xx`, **0** `5xx` and `serverErrors: 0`; readiness
returned 200. Evidence:
[`production-deploy-275`](evidence/production-deploy-275-2026-11-14/README.md).

**Scope and limits.** This deployment carries the staging drills/evidence and the AI-107
total-stock-value finalizer. No production AI prompt or evaluation was run, so this verifies the
deployment and service health, not AI-107's behavior under a production question. No production
configuration, model order, data or credentials were changed, and no additional AI spend was
incurred. This docs-only follow-up does not trigger Render.

**Supersedes.** This entry supersedes the preceding entry's pre-merge statements that the branch was
awaiting review, that no merge or deploy had been made, and that AI-107 was not deployed.

---

## 2026-11-14 — Reliability sequence: concurrency, advanced tasks, sustained 503

**Status.** Complete as a staging test sequence. P4 concurrency/single-flight, the advanced-task
evaluation and the sustained provider-wide 503 drill all ran against one disposable PERF SEED
tenant in `inventoryai_dev_db`. The tenant was removed afterward and the guarded command verified
**0 remaining**. Production configuration, data, model order and Render deployment were not changed.

**P4 — concurrency and single-flight.** Two users (OWNER + temporary MANAGER), four conversations,
two waves of four simultaneous turns. **8/8** admitted, **8 distinct turn IDs**, **8 correct**
answers, median **4,313 ms**, p95 **4,990 ms**, max **4,990 ms**, health `5xx` delta **0** and
serverErrors delta **0**. A duplicate request in the same conversation was refused with
`409 AI_TURN_IN_PROGRESS`; exactly **1 USER / 1 ASSISTANT** message persisted, then a follow-up
returned 201 and the conversation had **4** messages. The free model returned upstream `429` on the
second wave; with a `$0` budget that correctly became `429 AI_QUOTA_EXCEEDED`, and with a **$0.10**
staging budget the production-like paid fallback served **2** turns. Final cost **$0.004131**
(6 free / 2 paid). The free-provider concurrency limit is a capacity finding, not a single-flight
defect. Evidence: [`staging-concurrency`](evidence/staging-concurrency-2026-11-13/README.md).

**P5 — advanced tasks.** Four turns in one conversation: research comparison, two-location value,
exact-SKU coverage and Tagalog restock count. **4/4 answered, 4/4 automated checks**; **3 fully
correct**, research **partial**. The research turn used the paid 120B model with native
`search`/`fetch`, sourced two Keychron reviews, and honestly reported that RK61 review content was
not retrieved rather than inventing it. The other findings: Main Warehouse **30,365,156,925** vs
Shop Front **14,024,388,565** at recorded selling price; SKU `SEEDSKU-0` **401** units
(Main **200**, Shop **201**) and cannot cover **500**; Tagalog answer **“May 1,535 na produktong
mababa ang stock.”** Total wall time **64.9 s**; final cost **$0.029522**. The free attempt for the
Tagalog turn timed out and the paid primary answered, a bounded fallback. An initial name-only
question exposed that this seed has **179 ACTIVE products named “Logitech MX Keys S”** and a 25-row
inventory page; the model summed a partial page to **3,737** and presented it as the total (true
name-level total **40,682**, exact SKU **401**). The final test used the exact SKU; the ambiguity
is recorded as a real follow-up risk, not hidden. Evidence:
[`staging-advanced`](evidence/staging-advanced-2026-11-13/README.md).

**P6 — sustained provider-wide 503.** A loopback proxy returned a real HTTP `503` for
`openai/gpt-oss-20b`, `nvidia/nemotron-3.5-lightning:free` and
`nvidia/nemotron-3-ultra-550b-a55b:free`. Three consecutive requests each returned a bounded
`502 AI_UNAVAILABLE` after exactly **3** provider attempts (**2** failovers, **9** failed calls total,
no loop, no partial answer). Health `5xx` delta **3** / serverErrors delta **3**. After pass-through,
two recovery turns returned **201** on `openai/gpt-oss-20b` with `getStockValue` and the exact total
**49,991,557,115** both times; cost **$0.001296**; no new `5xx`. The first recovery pair exposed a
**14,000** model-copy discrepancy (`49,991,557,115` vs `49,991,571,115`); AI-107 now quotes the
tool's business-wide `totalValue` deterministically, with a focused test. A test-proxy upstream base
(`/v1/messages` needs `https://openrouter.ai/api`) was corrected; that was not an app failure.
Staging-only guards were used: `AI_MODEL_FAILURE_THRESHOLD=99` so the breaker could not mask the
bounded walk, and `AI_MODEL_HEALTH_TTL_MS=1` so the test proxy's health-probe 404s did not hold the
free models out. Production keeps its defaults. Evidence:
[`staging-503-sustained`](evidence/staging-503-sustained-2026-11-13/README.md).

**Cleanup and verification.** The local listeners on 4000, 4001 and 5055 were stopped. The dry run
counted **44,624** documents; the guarded real run removed all of them and verified **0 remaining**;
an independent read then found **0** matching businesses and **0** matching users. The Firebase
identity `perf-seed-ai@example.invalid` is retained by design. Evidence:
[`cleanup`](evidence/staging-ai-reliability-cleanup-2026-11-13/README.md). Server `lint` and
`typecheck` passed, the focused `AI93-routing-total-and-evidence.test.mjs` passed **12/12**
(including the new AI-107 case), and `node scripts/check-docs.mjs` plus `git diff --check` passed.
The changes are committed on `test/ai-reliability-sequence` for review; no merge or deploy was
made, and production remains `8245e54`.

**Not covered.** This was one staging process, a small concurrent burst and a three-request outage;
it does not establish multi-instance behavior, a long-duration outage, or a production deployment of
AI-107. The advanced research comparison remains partial. The name-only duplicate-product ambiguity
is documented and not fixed. The production zero-cost gate remains blocked; do not disable its paid
fallback to retry it.

---

## 2026-11-13 — Paid-disabled staging gate and a real provider 503

**Status.** Complete. The 25-question 10K gate passed **25/25** at **$0.000000** in an isolated
loopback staging process, and the P3 provider drill passed with a real HTTP `503` for the ordinary
primary, a bounded fallback to the free model, and a normal primary answer after the provider
recovered. This used the development database and a disposable tenant; production data,
configuration, model order, paid fallback and quota were not changed.

**Why staging.** The deployed P2 gate is blocked because production escalates to
`openai/gpt-oss-20b` whenever the free route fails, and disabling that paid fallback in production
would reduce reliability. A Render preview was unavailable (no Render API credentials), so the
server ran locally on port 4000 with `AI_SIMPLE_PAID_DAILY_BUDGET_USD=0` **for that process only**.
The gate tenant was `6af74f801f2f46d5506554c2` in `inventoryai_dev_db`: 10,000 products / 20,006
inventory rows / 2,446,801 units. A second seed, `6af75498f7d87d784c49db49`, was used only for the
hardened P3 re-run. The full model chain
(`openai/gpt-oss-20b -> nvidia/nemotron-3.5-lightning:free ->
nvidia/nemotron-3-ultra-550b-a55b:free`) stayed configured.

**Gate.** The staging mode of `deployed-gate.mjs` sent 25 questions at a 10 s gap. Results:
**25 answered, 25 accurate, 25 free, 0 paid, 0 errors, 0 degraded, $0.000000**; median **4,569 ms**,
p95 **8,059 ms**. Free requests moved **902 -> 847** (55 calls because some turns re-asked for the
required shortage read), and provider paid usage stayed at `1.211761734`. The gate restored all
**20,006** inventory rows exactly and the post-run read returned 10,000 / 20,006 / 2,446,801 / 0
reserved. A second staging server on port 4001 used the same development database but pointed at the
provider proxy; it was used only for P3.

**P3.** A loopback proxy on port 5055 returned a real `503` at the provider boundary for
`openai/gpt-oss-20b`. The server logged one bounded failover:

```text
AI provider openrouter upstream HTTP 503
AI failover attempt=1 model=openai/gpt-oss-20b -> nvidia/nemotron-3.5-lightning:free reason=HTTP 503 remaining=59993ms
AI turn outcome=ok ... calls=3 ... failovers=1 ... cost=$0.000000 ... model=nvidia/nemotron-3.5-lightning:free
```

The free fallback answered the stock-value question with **`getStockValue`** and the real
PHP 49,991,557,115 / 10,000 / 2,446,801 figures; it did not invent inventory data. The proxy counted
**one** failed request, not a retry loop. After pass-through was restored, a control turn answered
normally on `openai/gpt-oss-20b` for **$0.000349**.

**Harness correction.** The first P3 probe was invalid: the proxy inspected only
`/chat/completions`, while the provider request used `/api/v1/messages`, so the primary answered
normally instead of failing (one paid staging turn, **$0.000388**). The proxy was corrected to
inspect both model-bearing paths. The first corrected run passed, but its drill still used a
simple-route question, so it would have accepted a free answer without a `503`. The drill now
requires exactly **one new** proxy failure and defaults to a question that routes to the ordinary
primary; the tenant was reseeded once and the hardened run passed. Combined staging paid cost
(invalid probe, first control, hardened control) was **$0.001103**; the 25-turn gate was **$0**.

**Cleanup.** The staging processes on ports 4000, 4001 and 5055 were stopped. The guarded
`cleanup:perf-tenant` command removed the gate tenant (**44,575** documents) and then the
hardened-drill tenant (**44,455** documents), verifying **0** remaining each time; it kept the
Firebase identity `perf-seed-ai@example.invalid` for a future seed. No production data was touched.

**Verification.** New staging guards: loopback-only base, development/staging database names, and
the existing free/cost/inventory/restore guards. The hardened drill requires exactly one new
provider `503`; the reseeded run passed at `failedRequests: 1`. Server `lint` and `typecheck`
passed; `AI109-production-gate-guards.test.mjs` passed **5/5**; `node scripts/check-docs.mjs` and
`git diff --check` were clean. Evidence:
[`staging-503-2026-11-13`](evidence/staging-503-2026-11-13/README.md).

**Deployment.** PR #273 squash-merged as `8245e54`; Render served it at 18:28Z with `status: ok`,
`db: connected`, 0 `5xx` and `/ready` 200. The commit contains the harness and evidence only; the AI
runtime configuration is unchanged.

**Not covered.** This is not the hosted Render preview; P4 concurrency, sustained provider-wide
failure, and the global breaker threshold remain unrun. Production's zero-cost 25/25 gate remains
unachieved and must not be bought by weakening its paid fallback. The next reliability step is P4,
not another production gate retry.

---

## 2026-11-13 — P1 production sign-in; P2 zero-cost gate blocked twice

**Status.** P1 complete. P2 **blocked, not passed**: two 25-question attempts against Render stopped on
the first paid call, so the corrected checker still has no zero-cost production gate.

**P1 — production app.** The restored `com.inventoryai.app` (versionName **1.0.2**, versionCode
**10**) signed in with the owner's Google account and rendered the dashboard for `joffy rak gears`
(Owner). The owner tenant currently has zero products, so the Overview counts are all `0`; this
verifies authentication and the dashboard request/render path, not a populated catalogue. At the
same time `/api/health` reported commit **`65d9ef1`**, `status: ok`, `db: connected`, environment
`production`, 280 responses and 0 `5xx`; `/api/health/ready` returned **200**. Evidence:
[`production-signin-2026-11-13`](evidence/production-signin-2026-11-13/README.md).

**P2 — production HTTP gate.** The new committed harness
`server/scripts/perf/deployed-gate.mjs` ran the 25-question gate against
`https://ai-inventory-l1mi.onrender.com` on the disposable PERF SEED tenant (10,000 products /
20,006 inventory rows / 2,446,801 on hand), snapshotting and restoring only that tenant's inventory.
The guards are in `server/scripts/perf/productionGateGuards.mjs` and pass **5/5** in
`AI109-production-gate-guards.test.mjs`: free allowance, free model plus known zero cost, inventory
shape, exact restore and provider paid-usage delta.

| Attempt | Progress | Free accurate | First paid call | Estimated cost |
| --- | --- | --- | --- | --- |
| 1 s gap | 12 / 25 | 11 / 11 | turn 12, `openai/gpt-oss-20b` | $0.0009919 |
| 10 s gap | 3 / 25 | 2 / 2 | turn 3, `openai/gpt-oss-20b` | $0.00065109 |

Each guard stopped the gate immediately after the paid response; total estimated paid cost
**$0.00164299**. The provider usage endpoint's `paidUsage` did not move on either attempt, so the
per-turn token pricing is the evidence of the paid model calls, not the aggregate counter. The
10-second gap did not prevent the second escalation, so this is not only a per-minute rate limit:
the free route failed and production's designed paid escalation answered. No request-scoped
free-only control exists on the deployed endpoint.

**Restore.** Both attempts restored and verified all **20,006** rows exactly, including
`reservedQuantity`, and re-checked the shape at 10,000 products / 20,006 rows / 2,446,801 on hand /
0 reserved; the backup was removed and `staleBackup` was false. No tenant, product, account or
inventory row was created or deleted. The only new AI rows are the gates' own conversations/messages
inside the disposable PERF SEED tenant. No production AI configuration, model order, paid-fallback
setting or quota was changed.

**Verification.** Guard suite **5/5**; server `lint` and `typecheck` passed; `node scripts/check-docs.mjs`
and `git diff --check` passed. The production app check is recorded above; no P3 `503` test, P4
concurrency test or paid-disabled preview was run. Evidence:
[`production-gate-2026-11-13`](evidence/production-gate-2026-11-13/README.md).

**Next.** Do not retry production as configured. The recommended next step is a paid-disabled
preview/staging 25-question gate, then the P3 provider-wide `503` failover test; a request-scoped
free-only control is the alternative if production itself must be tested.

---

## 2026-11-13 — A real research failover on the phone, and a 25/25 10K gate

**Status.** Complete. The staging failover that the AI-88 drill could only simulate now has a real
provider failure and a phone-rendered fallback answer, and the corrected absent-SKU checker has a
25/25 gate on a fresh 10,256-product tenant. Production configuration, quota and data were not
touched.

**The failure was real, and the first attempt proved the classifier.** An invalid model id
(`invalid/failover-research-does-not-exist`) made OpenRouter return HTTP `400`
`is not a valid model ID`; the turn correctly ended with `failovers=0` because a bad request is not
model-specific evidence. The run then used `openai/gpt-oss-120b:free`, a retired free slug that
OpenRouter still lists as paid. A research question — `Compare the Keychron K8 Pro and Royal Kludge
RK61 for me.` — called it and received a genuine HTTP `404` (`This model is unavailable for free`).
The chain walked once:

```text
AI failover attempt=1 model=openai/gpt-oss-120b:free -> nvidia/nemotron-3.5-lightning:free reason=HTTP 404 remaining=59812ms
AI turn outcome=ok status=ok duration=11.47s ... failovers=1 ... cost=$0.000000 ... model=nvidia/nemotron-3.5-lightning:free tier=free route=research ... turn=65cd27fb
```

The free fallback ran `searchProducts` and `getInventory`, answered with the real stock split, and
rendered on the Android dev client with **`Ref: 65cd27fb`**. The API process used only local
overrides; the development client, a temporary guest user and the development database were the
whole scope. Evidence: [`ai-failover-staging-2026-11-13`](evidence/ai-failover-staging-2026-11-13/README.md).

**The checker.** The 2026-11-12 deployed gate's only miss was `No product with SKU SEEDSKU-999999 was
found in your inventory.` — a correct answer the denial regex did not recognise. `normalise` and
`existenceCheck` now live in `server/scripts/perf/answerCheckers.mjs`; the rule accepts the observed
no-product form and the 2026-11-10 `not present in our inventory` form, while a negative stock
sentence is still not a denial. `AI108-absent-sku-checker.test.mjs` covers the wording, the
boundary and a positive control: **6/6** passed.

**The gate.** A fresh `seed:perf --size=10256 --seed=1` tenant produced 10,256 products and 20,539
inventory rows. All 25 questions were served by `nvidia/nemotron-3.5-lightning:free` with web
disabled: **25/25 written, 25/25 accurate, 0 errors, 0 degraded, 25 free / 0 paid, $0.000000**;
median **3,835 ms**, p95 **31,580 ms**. Free requests moved **997 → 948**. The host's 295-second
ceiling cut the shell wrapper off, but the runner completed and wrote the artifact at
`16:41:45Z`; `findSeedTenantIds()` returned **0** after cleanup. Evidence:
[`ai108-10k-2026-11-13`](evidence/ai108-10k-2026-11-13/README.md).

**Verification.** The focused checker suite **6/6**; server `lint`, `typecheck` and
`git diff --check` passed. No production deploy, OTA, EAS build or paid model call was made.

**Delivery.** PR [#270](https://github.com/nreffejzxc/inventory-ai/pull/270), branch commit
`fe9241a` plus this log update. Production remains `705d192`; the deployed gate artifact stays at
24/25 until the corrected evaluator is deployed and rerun there.

---

## 2026-11-13 — One active AI turn per conversation

**Status.** Complete. A second chat turn for the same member and conversation is now refused
before the AI service or provider runs. This closes the concurrency gap Guide 18 §11 carried; it
does not add a global concurrency cap or a full idempotency key.

**Defect.** The chat limiter counts requests in a 60 s window, not simultaneous turns. Two
devices, a retried request or a hand-built client could run two turns for one conversation, spend
two provider turns and append two answers to one thread. The phone hides Send while it is sending,
but that is a UI property, not a server guarantee.

**Change.** `server/src/services/ai/singleFlight.ts` holds one in-memory slot keyed by the
authenticated user id and the requested `conversationId`; a request without one shares the `new`
key. It runs after the existing rate limiter and before the controller. A duplicate gets
`409 AI_TURN_IN_PROGRESS` with the exact sentence `The assistant is still answering your previous
message. Wait for it to finish and try again.`; no provider turn runs and nothing is persisted.
The slot is released on response finish, close/abort, failure, or a 120 s safety hold. A stale
slot is replaced on the next attempt, and its old release cannot delete the newer slot.

**Scope.** The guard is process-local, like the limiter, breaker, health gate and paid budget. A
restart clears it and multiple server instances do not share it. Different conversations and
different members remain independent; the global concurrency cap is still none. This is not the
`Idempotency-Key` mechanism used by inventory and purchase-order writes, and it does not make a
turn replay-safe.

**Client.** `sendErrorMessage` maps the code to the same sentence, and the AI-40 stream fallback
returns false for 409, so the refusal cannot start a second JSON turn. Guide 19 lists the code;
Guide 18 documents the slot, its release paths and its process-local boundary.

**Verification.** `AI107-ai-single-flight` passes its 3 middleware cases and 3 real-route cases:
same conversation refused before the provider, another conversation still answers, success and
failure release, and a client abort releases the conversation. Adjacent `AI40` and `AI6` DB suites
passed **16/16** with no failures. The full mobile suite passed **103 suites / 1,231 tests**. Server
and mobile typecheck/lint passed, as did `node scripts/check-docs.mjs` and `git diff --check`.

**Delivery.** PR [#269](https://github.com/nreffejzxc/inventory-ai/pull/269). The squash merge is
the delivery commit; the three required code checks and the attribution guard are the gate.

---

## 2026-11-13 — Documentation truth pass before AI reliability work

**Status.** Complete. The top of the log and the two AI reference guides now point at the current
tree without claiming that a documentation/test merge changed AI behaviour. No runtime code,
production configuration or provider quota was touched.

**Corrections.** `Current position` now names local `main` `17d4fd0` (it still said `e6629ab`) and
records that the two latest merges changed tests, CI and documentation only. Guide 18's production
snapshot and Guide 19's error-code reference now name `705d192` as the AI runtime commit rather than
the local tree, because docs-only and test-only commits followed it.

**Evidence status.** The quota evidence index is guarded by `scripts/check-docs.mjs`; every
`docs/evidence/ai-quota-*` directory must be linked and carry a README. The new committed-stub
record is linked, and the previously unindexed spent-allowance record is now in the table.

**Verification.** `node scripts/check-docs.mjs` passed with 33 active documents and 5 quota
evidence records linked; the five documentation suites passed **31/31**; `git diff --check` was
clean. No device or production run was performed for this documentation-only change.

**Next.** The remaining AI reliability work is tracked in the open-items table and the new
follow-up plan: single-flight protection, a staging real-provider failover drill, and the
post-deploy 10K gate after its checker is corrected.

---

## 2026-11-13 — AI limits checked against production, an error-code reference, and the in-app AI card

**Status.** The three approved documentation/UX items are complete: production values reviewed,
error codes and Android messages documented, and a short AI limits card added to the profile
screen. The deprecated production reasoning alias was also removed. No AI behaviour or server code
changed.

**Production verification.** The live Render service `ai-inventory` was read through the Render API,
not from a local `.env` or a remembered value. It is on branch `main` at commit `705d192`, the same
commit as the local tree; the newest deploy is live. `/api/health` returned `status: ok`,
`db: connected`, `environment: production`, commit `705d192c9c39…`, and `/api/health/ready`
returned 200. The non-secret AI settings are:

- ordinary primary `openai/gpt-oss-20b`; research `openai/gpt-oss-120b`; one free fallback
  `nvidia/nemotron-3.5-lightning:free`;
- `AI_WEB_SEARCH=enable` and `AI_WEB_FETCH=enable`, so **native-web-first is active** in production;
- paid reasoning `enable`, free reasoning `disable`; the deprecated `AI_REASONING=enable` alias was
  present at the snapshot and is ignored because the new paid name wins;
- no timeout, rate-limit, context, output, iteration or budget override. The source defaults are
  therefore the production values: 60 s turn, 20 requests/60 s, 20 context messages, 4,000-character
  input, 1,200 output tokens, 6 ordinary/8 research iterations, $0.25 simple-paid daily budget.
- `TRUST_PROXY=1`; the AI limiter is user-keyed, so this affects only its no-user IP fallback.

**Production cleanup.** `AI_REASONING` was deleted from the production service through the Render
API. The list went from 25 to 24 variables; `AI_REASONING_PAID_MODELS=enable` and
`AI_REASONING_FREE_MODELS=disable` remain. The change was not applied to the running process until a
deploy, so the same server commit `705d192` was redeployed as `dep-dbr90j8u01pc73ai2pgg`. Render
reported it **live** at 04:22:29Z; `/api/health` then reported `status: ok`, `db: connected` and
commit `705d192c9c39…`, and `/api/health/ready` returned 200. `AI_REASONING` is absent from the
service's current environment list.

**Documentation.** Guide 18 gained §0, a dated production snapshot, production columns in the route
table, a production note in the web section, and a corrected short-version web line. Guide 19 is new
and maps every AI error code, transport outcome and drill-only code to the exact Android sentence or
screen behaviour, including the stop note and the truncated-answer marker. Both guides are linked
from `docs/README.md` and `docs/guides/README.md`; Guide 18 had been missing from the map.

**UI.** The profile screen now has an **AI assistant** section with four member-facing facts: up to
20 messages per minute, an answer can take up to a minute, stopping cancels the answer (a finished
answer appears on reopen), and an unavailable/limit-hit assistant leaves the rest of the app
working. It also states that the assistant is read-only. No token, model, tool, provider-quota or
fallback detail is shown.

**Quota wording.** The assistant's spent-allowance sentence now names **midnight UTC only**. The
previous `(8AM in Manila)` parenthetical was a city-specific local time shown to every member,
whether or not they were in that city. The client copy, both exact-copy tests, Guide 19 and this log
were updated together; UTC remains unambiguous without guessing the device's time zone.

**Verification.** `node scripts/check-docs.mjs` passed: 33 active documents indexed, 12 living
references within cadence. The four server documentation tests passed **27/27**. `mobile/npm run
typecheck` and `mobile/npm run lint` both exited 0. The full mobile suite passed **102 suites /
1,210 tests / 0 failures**. `git diff --check` passed. The production health check passed after the
Render redeploy.

**Delivery.** PR [#250](https://github.com/nreffejzxc/inventory-ai/pull/250) passed all four
required checks and was squash-merged as `8b99f46`. Android production OTA group
`39f78213-cc77-45f6-8b1b-0b9232b44a62` was published from that commit. After two cold starts, the
production phone loaded the dashboard with live stock and Profile showed the complete **AI
assistant** card with no clipped text or horizontal overflow. The device run and screenshot are in
[`evidence/ai-limits-profile-2026-11-13`](evidence/ai-limits-profile-2026-11-13/README.md). The
spent-allowance sentence was not triggered in that production-OTA run. It was subsequently
rendered on the phone in an isolated development-client run against a local OpenRouter-shaped
stub that returned `429` with `x-ratelimit-remaining: 0`; the app showed the exact UTC sentence,
the server logged `AI_QUOTA_EXCEEDED` with `quota=0/50`, and Products still loaded. No production
provider call or shared quota was used. The production APK was restored as 1.0.2 (versionCode 10)
and its dashboard and Profile were checked. See
[`evidence/ai-quota-device-2026-11-13`](evidence/ai-quota-device-2026-11-13/README.md).

**Regression coverage.** The streamed and pre-stream AI error paths are now pinned at the
transport-to-screen seam. `mobile/__tests__/ai40-assistant-streaming.test.tsx` feeds realistic
SSE `event: error` frames through the real `chatStream` transport for the six member-facing AI
codes (`AI_QUOTA_EXCEEDED`, `AI_RATE_LIMITED`, `AI_NOT_CONFIGURED`, `AI_UNAVAILABLE`,
`AI_OUTPUT_LIMIT` and `AI_TIMEOUT`); `AI_ABANDONED` is a server-side record and has no banner.
It also drives the ordinary JSON HTTP refusal for `AI_RATE_LIMITED` and `AI_NOT_CONFIGURED`, and
three retry sequences: a rate-limit refusal and a quota refusal each restore the question and
succeed on the next Send without retyping (the quota case after the allowance resets), while a
second refusal (timeout after rate limit) restores it again and replaces the old banner with the
newest sentence. A third mobile case drives `AI_RATE_LIMITED` → `AI_TIMEOUT` → `AI_UNAVAILABLE`
across three consecutive failures, asserting after each that the question is back in the composer,
the previous banner is gone, and the Send button is available again; a fourth Send from that same
restored question then succeeds. On the server, `AI36-quota-header-awareness.test.mjs` passes
**14/14** and drives `runAiChat` through a refusal and a fail-fast turn, advances one UTC day, and
verifies the next turn reaches the fake provider, succeeds, and records `50/50`; the provider owns
the daily counter, so this verifies the server's recovery boundary rather than a local daily
counter. `AI6-ai-quota-limit.test.mjs` passes **15/15** and pins the same recovery at the HTTP
boundary with a shortened test window: `429 AI_QUOTA_EXCEEDED` with the exact sentence, a second
fail-fast 429 with no extra provider call, then `201` after the window with one persisted
conversation. A second HTTP case proves a retry with the original `conversationId` returns that
same id, adds exactly one question and answer, keeps the total at one conversation, and sends the
earlier answer as provider history. `AI40-ai-streaming.test.mjs` passes **26/26** and pins the
quota refusal on the streamed transport as an error event carrying `status: 429`, code
`AI_QUOTA_EXCEEDED`, the exact sentence, and no persisted conversation; a second streamed case
retries the same `conversationId` after the window and verifies one continued conversation, four
messages, and the earlier answer in provider history. A third streamed case refuses twice in that
same conversation, recovers after each window, and verifies six messages, one conversation, and
the first recovered answer in the second recovery's provider history. A fourth streamed case starts
a new conversation without a `conversationId`, refuses its first turn before anything is persisted,
and after the window verifies one conversation, exactly two messages, and a provider context that
contains only the new question and no assistant history. On the mobile side,
`ai40-chat-stream-transport.test.ts` reads the shared `test-fixtures/ai-quota-sse-event.txt` fixture
that the server suite asserts byte for byte, so a format change cannot leave one side green
against a stale event; it asserts the transport raises `ApiError` with status 429, code
`AI_QUOTA_EXCEEDED`, and the same message, not `AI_RATE_LIMITED`. `ai40-assistant-streaming.test.tsx`
also refuses the first question of a brand-new chat, verifies the retry still sends
`conversationId: null` and loads no thread, then clears the banner and composer after success. A
controlled OPPO walkthrough
against the same local stub showed the quota banner, kept the unsent question in the composer,
and succeeded on the next Send after the window while retaining both earlier turns; a second OPPO
walkthrough refused the same open conversation twice and recovered each time, leaving all six
messages in one thread. Both runs used a temporary guest profile and no production provider call
or shared quota. See
[`evidence/ai-quota-retry-2026-11-13`](evidence/ai-quota-retry-2026-11-13/README.md) and
[`evidence/ai-quota-second-refusal-2026-11-13`](evidence/ai-quota-second-refusal-2026-11-13/README.md).
Every quota evidence directory is indexed in
[`evidence/ai-quota-recovery-index.md`](evidence/ai-quota-recovery-index.md), and the reusable local
stub is documented in
[`DEVELOPING_ON_A_PHYSICAL_DEVICE.md`](DEVELOPING_ON_A_PHYSICAL_DEVICE.md#11-local-quota-refusal-stub).
CI now runs the stub self-test in the required `server` job; the mobile suite also verifies that the
next message uses the conversation created by the retry and that the id survives a second refusal
and recovery, and the evidence index carries a checklist for the next device run. A fresh OPPO
walkthrough used only the committed helper, refused a turn, and recovered on the next Send without a
scratch server ([record](evidence/ai-quota-committed-stub-2026-11-13/README.md)); the docs guard now
fails when an `ai-quota-*` evidence directory is unlisted or lacks a README. The full mobile suite
passed **102 suites / 1,226 tests**, with typecheck and lint clean.

---

## 2026-11-11 (late) — AI-105 live trim, AI-106 share answer, and the external health scheduler

**Status.** The three approved reliability tasks are complete and validated; no new AI feature was
introduced. Production serves `c3bd692` from PR #237 with `/api/health` healthy.

**AI-106.** The low-stock share question returned **19 products / 1,633,025 / 0.47% of
346,118,013** on the OPPO (`Ref: cb84331e`). The earlier 41-row answer counted paged stock rows as
products; the deterministic route now uses `getLowStockProducts(limit 50)` and `getStockValue` only
for the denominator. The screenshot is
[`low-stock-share.png`](evidence/ai106-low-stock-share-2026-11-11/low-stock-share.png). The focused
regression suite passed 11/11; the full unit suite passed 1,990 / 0 fail / 62 skipped.

**AI-105.** A request-scoped, owner-only `x-ai-output-limit-drill: retry` header makes the otherwise
intermittent path testable. On production `c3bd692`, against a 12-message conversation, turn
`2d856074` returned 201, logged `empty=1 retries=1`, and Render emitted
`AI output limit retry: trimmed 8 prior message(s), kept the current turn`. The empty completion was
simulated by the drill; the retry, larger cap, reasoning budget, trim, provider calls and persisted
answer were real. PR #237 passed all four required checks (run `43067882255`), merged as `c3bd692`.
Focused suite 15/15; full unit suite 1,991 / 0 fail / 62 skipped; typecheck and lint clean. Evidence:
[`ai105-output-limit`](evidence/ai105-output-limit-2026-11-11/README.md).

**Scheduler.** GitHub still emits no `event=schedule` for v2. The current-user Windows task
`InventoryAI Production Health Watch` now dispatches the workflow every five minutes through
`scripts/trigger-production-health-watch.ps1`; it uses the existing `gh` login and stores no token.
Its first automatic run fired at 2026-11-12 01:36:35 +08:00 with task result 0 and dispatched
[`43069829375`](https://github.com/nreffejzxc/inventory-ai/actions/runs/43069829375)
(`workflow_dispatch`), which succeeded in 14 seconds. The task runs only while the operator is signed
in and the laptop is awake and online; this limitation is documented rather than presented as hosted
monitoring. Evidence:
[`production-health-scheduler`](evidence/production-health-scheduler-2026-11-11/README.md).

**Checks.** The wrapper was executed manually (`43069607155`) and by the task (`43069829375`); the
registration script created the task and reported `Ready`, with task result 0 and 0 missed runs. The
docs/scheduler delivery runs `node scripts/check-docs.mjs` and `git diff --check`; the required
four-check CI gate is recorded on its PR.

## 2026-11-11 — deployed 10K gate rerun, long-thread production test, and the schedule fallback

**10K gate.** The one-off deployed gate ran 25 sequential questions against production `3b275df` over the synthetic `PERF SEED` tenant (10,000 products / 20,006 rows, five low SKUs). Result: **25/25 accurate, 25 free-served, 0 errors, 0 degraded, $0.000000**; median 4,932 ms, p95 10,549 ms. Render logged **no output-limit event** in the run window, so the earlier intermittent `AiOutputLimit` occurrence is closed for this rerun. The 20,006-row snapshot was restored and a read-only re-read matched the pre-run shape: 10,000 ACTIVE products, 20,006 rows, 1,535 low-stock products, `SEEDSKU-0=401`, `SEEDSKU-5000=331`. See [`evidence/deployed-gate-2026-11-11/README.md`](evidence/deployed-gate-2026-11-11/README.md).

**Long-thread production test.** The same OPPO thread was extended past four prior messages and the compound question was repeated. It answered **19 / 1,633,025** correctly multiple times (`0d4bbbf4`, `283aaf89`, `9100219d`, `1c4e64c2`, `a5cc6da5`), with Render showing `retries=0` and `empty=0`. No `trimmed` line and no empty output-limit event appeared, so the compact-history trim was **not exercised live**; the 20-message regression remains its direct proof. See [`evidence/ai105-long-thread-2026-11-11/README.md`](evidence/ai105-long-thread-2026-11-11/README.md).

**Schedule.** PR #234 replaced the v2 workflow's comma-list cron with `2-59/5 * * * *` and documented manual dispatch. A manual run `43060542900` succeeded in 12 s; `event=schedule` remained **0** through the 16:42 UTC window. The repository is public, not a fork, active, and has a working scheduled TypeScript watch, so this is a GitHub schedule-registration limitation, not a cron or branch defect. The practical fallback is `gh workflow run production-health-watch-v2.yml`, documented in `MONITORING.md` and Guide 6.

## 2026-11-11 — AI-105 same-thread retry fixed and the reset label observed

**Status.** PR [#232](https://github.com/nreffejzxc/inventory-ai/pull/232) squash-merged as `3b275df` at 2026-11-11T15:48:49Z. Production `/api/health` reports that commit with `status: ok`, `db: connected`, environment `production` and 0 server errors; `/api/health/ready` returns 200. CI run `43051417184` passed all four required checks. No provider, token-limit or Render environment setting changed.

**Fix.** The empty output-limit retry now keeps at most the four most recent prior messages and the current turn's question, tool calls and tool results. The full 20-message thread is no longer replayed on retry. The normal 1,200-token cap is unchanged; the retry keeps the existing larger cap and paid reasoning budget.

**Exact same-thread production test.** In one new chat, `How many low-stock products are there in total?` answered **19 products need restocking** (`Ref: bf777146`), and `How many products are low on stock and what is their total value?` answered **19 / 1,633,025** (`Ref: e4570da9`). Render matched both refs. The compound turn hit `maxTokens=1200` on its first attempt and recovered on the retry, ending `outcome=ok calls=3 empty=1 retries=1 tools=getLowStockProducts out=879`; the app showed the answer, not the output-limit sentence. See [`evidence/ai105-production-2026-11-11/README.md`](evidence/ai105-production-2026-11-11/README.md).

**Label.** The “Correcting the answer…” label was observed live in a fresh count chat. The screen displayed **“Correcting the answer…”** and “The earlier draft was replaced with the final answer.”; the turn then completed with **19** at `Ref: 008a1583`. Render logged the matching reset: `AI simple route (restock_count) answered without its shortage read — asking again turn=008a1583`, followed by `outcome=ok calls=3 reasks=1 tools=getReorderNeededProducts`. Screenshot: [`correcting-answer.png`](evidence/ai105-production-2026-11-11/correcting-answer.png).

**Checks.** The focused AI-105 suite passes **3/3**, including the 20-message regression; the full server unit suite passes **2,047 tests (1,985 pass, 62 skipped, 0 fail)**; server `typecheck` and targeted ESLint pass. Android only; iOS remains untested.

**Scope note.** The live same-thread conversation had only the count exchange before the compound turn, so the four-message trim did not remove anything in that run (`trimmed` did not appear in Render); the 20-message regression test is the focused proof of the trim. The production turn did exercise the output-limit retry and proved the user-visible recovery.

## 2026-11-11 — AI-106 finalizer audit and the reset-UX OTA: detail preservation, a count misread as value, and an unobserved live label

**Status.** Task 2 is **fixed, deployed and live-verified** at Render commit `26eb0d4`; Task 1's OTA is **published and loaded** on the OPPO, but the new **“Correcting the answer…”** label was **not observed live**. The count and compound answers and their Render turn logs match. No Render environment value, OpenRouter setting or AI model changed.

**Task 2 — deterministic finalizer audit.** The audit found three ways a finalizer could discard requested detail. First, “How many products are low on stock and what is their total value?” matched the count finalizer because `asksForLowStockValue` only looked for “low stock”, not the common “low on stock”; a count replacement could therefore overwrite the value sentence. `asksForMultipleFacts`, `SECOND_REQUEST`, `SECOND_AVAILABILITY`, `RANKED_COUNT` and `ASKS_LOW_STOCK_LIST` now recognise the compound shape, and the single-fact replacement predicates for most-expensive, price-threshold, stock-out count, top-out, brand range, best-selling, product-location, product-total and highest-stock-value leave a compound draft alone. The value-plus-names path keeps the value and appends the names instead of replacing the value with a name-free sentence.

Second, the live phone exposed a count being answered with money. “You already told me. How many low-stock products are there in total” returned **“The total recorded value of the 19 low-stock items is 1,633,025.”** (`Ref: d8aadd1a`). `asksForLowStockValue` accepted a bare “total”; it now requires **value** or **worth**, so “in total” is a count. The count predicate also accepts a short preamble (“You already told me.”) and hyphenated “low-stock”, and the simple-route restock wording accepts the same hyphen. The exact phone sentence is now a regression case: it is not a value ask, it is a restock count, and `restockCountAnswer(19, 2000)` returns **“19 products need restocking.”**

Third, the audit's earlier compound guard still had a blind spot for a count question whose “how many” was not the first words. The broadened `ASKS_ONLY_FOR_A_COUNT` plus the existing list/which/show exclusions covers that wording without turning a deliberate list request into a count.

**Tests.** `server/test/AI106-finalizer-detail-preservation.test.mjs` adds six focused tests covering count-plus-value, the bare-total phone sentence, value-plus-names, compound and ranked questions, the single-fact replacement guards, and the combined total-plus-highest finalizer. The focused server suites pass **91/91**; server `typecheck` and `lint` pass. The full DB-independent unit suite passes **408 suites, 1,984 tests, 0 failures, 62 skipped** (`UNIT_EXIT=0`) after `AI106-finalizer-detail-preservation.test.mjs` was added to `server/scripts/run-tests.mjs`. Mobile `typecheck`/`lint` pass and the focused AI-40 Jest suites pass **18/18**; the mobile code was not changed in this phase.

**Task 1 — OTA publication.** `npx eas-cli@latest update --channel production --environment production --platform android --message "Show 'Correcting the answer...' when AI replaces a draft" --non-interactive` published group `58f75323-eeab-4aee-b48d-5f3c38e2396a`, Android update `01a1ca6c-b450-7def-ab6f-b013782918fe`, runtime `1.0.2`, from commit `7bfec39`. The EAS production channel points at that group. The installed `com.inventoryai.app` 1.0.2 (versionCode 10) downloaded the manifest and logcat reported `NEW_UPDATE_LOADED` for the same group; the chat UI opened at **New Chat**.

**Phone evidence.** The Tagalog count turn “Ilan ang low stock na produkto?” answered **“May 19 na produktong mababa ang stock.”** (`Ref: ffc1524a`), and “How many are those” answered **“May 19 mga produktong nababa ang stock.”** (`Ref: 6769b530`). The later “You already told me. How many low-stock products are there in total” answered with the **value** above (`Ref: d8aadd1a`), which is the finalizer bug this entry fixes locally. A question beginning “Without checking again…” returned the full restock list (`Ref: 5ee2cb23`), another sign that the old count rule did not see past a preamble. A controlled repeat prompt still performed a tool read and returned **19** products (`Ref: 128c30d7`); a controlled failure-notice prompt was refused (`Ref: 4f5571e9`). None of these turns invoked the server's reset/re-ask path, so **the “Correcting the answer…” label itself was not observed**. The handler is live code (`onReset` clears the draft and sets `correcting`; `ThinkingRow` renders the label only while `sending && !streamingText`), but a screenshot is required evidence and no such screenshot exists.

**Production deployment and live retest.** PR #229 squash-merged as `26eb0d4`; `/api/health` reported that commit with `status: ok`, `db: connected`, environment `production` and zero server errors; `/api/health/ready` returned 200. On the installed OPPO, `How many low-stock products are there in total?` answered **“19 products need restocking.”** (`Ref: 4cef1383`), and `How many products are low on stock and what is their total value?` answered **“The total recorded value of the 19 low-stock items is 1,633,025.”** (`Ref: 771dc31f`). Render's application logs for the same turn tokens show `getReorderNeededProducts` for the first and `getLowStockProducts` plus `AI low-stock value computed from the returned rows` for the second. The count is **19**, not the value; the compound answer retains both facts. A first compound attempt in the same conversation hit the existing output-budget path (`turn=c6d62a6a`, `AI_OUTPUT_LIMIT`, maxTokens=1200, tools=none) rather than returning either fact; a clean fresh-chat compound turn passed.

**Evidence.** [`docs/evidence/ai106-ota-2026-11-11/README.md`](evidence/ai106-ota-2026-11-11/README.md) records the OTA and its phone turns; [`docs/evidence/ai106-production-2026-11-11/README.md`](evidence/ai106-production-2026-11-11/README.md) records the deployment, the two production turns, the matching Render log excerpts and the output-limit observation. No credentials, tokens or personal data are included.

**Limits.** The server fix is deployed at `26eb0d4`; the count and compound answers and their Render `turn=` logs are verified. The reset label remains an unverified UI item, not a claimed pass. The same-thread compound attempt hit the pre-existing output-limit path before a clean fresh-chat turn passed. iOS was not tested; no standalone APK was built in this phase.

**Checks.** `node scripts/check-docs.mjs` and `git diff --check` are run with this record; the focused and full server results above are the actual command results.

## 2026-11-11 — Four-task close-out: dependency lockfiles, external health watch, AI language/output limit, and phone UI

**Status.** This entry records the work performed and the checks actually run before the post-merge
verification. It is deliberately not a completion claim: the external workflow's real failure and
recovery cycle, the live language turns after deployment, and Dependabot's alert closure are still
pending at the time of writing.

**Task 3 — Dependabot.** The 2026-11-11 API read showed **8 open alerts**, not the three previously
documented: #20–#23 `node-forge` (three medium, one low), #24 `fast-xml-parser` (low), #14/#16
`glob` (medium) and #13 `deepmerge` (low). The two packages with patched releases inside their
consumers' declared ranges were updated in the lockfiles only: mobile `node-forge` **1.4.3** and
server `fast-xml-parser` **5.12.0** (with its nested parser dependencies). `package.json` is unchanged.
Post-update audits report server **5 entries / 1 advisory** (`glob`) and mobile **27 entries / 2
advisories** (`glob`, `deepmerge`), 0 high or critical. `node-forge` and `fast-xml-parser` are absent
from their vulnerable ranges; their five alerts are expected to close when the lockfiles reach the
default branch. `glob` and `deepmerge` stay accepted under D-10/D-4 because no patched release exists
inside any installed consumer's range.

**Task 1 — external uptime.** `scripts/check-production-health.mjs` probes `/api/health/ready` and
`/api/health`, requires `status: ok` and `db: connected`, and exits 1 only after two consecutive
failures. `.github/workflows/production-health-watch.yml` runs every five minutes from GitHub and
opens one issue titled `[production-health] Production endpoint is unhealthy`; recovery comments and
closes it. GitHub issue notifications are the delivery channel; there is no hosted pager. The local
probe against production returned healthy (`e15136a`, `/ready` 200, `db: connected`), and the OPS-4
test covers healthy, readiness-down, degraded/database-down and transient-recovery decisions.
Post-merge, the bad-URL run `42997930724` created issue #223 and the production run `42998077450`
commented on and closed it.

**Task 2 — AI.** AI-105 adds optional per-call `maxOutputTokens`/`reasoningBudgetTokens` overrides. The
one retry after an empty `AiOutputLimit` now uses 2,400 max tokens and a 1,200-token reasoning budget
for a paid model, leaving the original cap for the answer; free models get the larger cap without a
reasoning field, and the normal configured cap is unchanged. AI-84 adds deterministic Bisaya/Tagalog
detection and a direct `LANGUAGE FOR THIS ANSWER` instruction in the system prompt, final answer
round and simple route; English turns get no directive. The focused AI-105/AI-84/OPS-4 suites pass
**12/12** plus the new localized-count cases; the server unit suite is **2,040 tests (1,978 pass, 62 skipped, 0 fail)**, including real-wire assertion of `max_tokens: 2400` and the reasoning field.

**Task 4 — phone.** The first `Ref: 74ef2707` observation came from the production OTA bundle; after
clearing local data the app fell back to the Nov 9 embedded 1.0.2 bundle, which predates the ref
feature. A force-stop/relaunch re-downloaded the OTA bundle, the dashboard showed the OTA
**What's new — AI answers now include a support reference** card, **Got it** dismissed it, and a
fresh answer rendered **`Ref: 566f6d71`**. The live Bisaya and Tagalog count turns rendered
**`Ref: 0d1ed88c`** and **`Ref: 9adeefa7`**. Evidence:
[`evidence/task4-2026-11-11/README.md`](evidence/task4-2026-11-11/README.md).

**Checks actually run.** Server `typecheck`, `lint`, `check:extensions` and `check:specifiers` exit
0; `npm run test:unit` is **2,040 tests: 1,978 pass, 62 skipped, 0 fail**. Mobile `typecheck` and
`lint` exit 0; Jest is **102 suites / 1,208 tests**, all pass. `check-docs` reports 31 active
documents; the upgrade-watch self-test is **32/32**; `git diff --check` is clean. The full server
database suite is left to CI because the local Mongo connection is not reliable at this hour.

**Streaming reset UX (2026-11-11).** A phone reproduction showed the sequence the owner reported:
a draft was streamed, then the bubble showed **“Analyzing your inventory…”**, then the shorter final
answer. The server had deliberately discarded the draft (`reset`) and replayed the stored answer;
the final Tagalog count was **19**, matching the Restock screen, so the response was not truncated.
The client now labels this state **“Correcting the answer…”** and says the earlier draft was
replaced. The focused AI-40 streaming suite passes **11/11**; mobile typecheck and lint pass. The
installed app needs the next OTA to show the new label.

---

## 2026-11-11 — Post-close-out verification status: scheduled watch, AI-105 live path, standalone APK

**Status.** These are verification results, not completion claims. No AI or monitoring feature work
was started in this phase.

**Scheduled production watch — PENDING.** The workflow is active on `main`, with cron
`*/5 * * * *`. After more than an hour, GitHub has emitted **no `schedule` event** for it. The only
runs listed are the two manual dispatches `42997930724` and `42998077450`; those are not evidence
for the automatic path. The next scheduled run remains the required check.

**AI-105 live retry — NOT REPRODUCED.** A live production turn on the physical OPPO (serial
`PV4DDMIZZLTCIVSK`) at 2026-11-11 11:04 UTC returned `Ref: d245d0e7`. The server log for that turn
is `outcome=ok calls=3 attempts=3 empty=0 retries=0` on `openai/gpt-oss-20b`; there was no
output-limit retry. The focused controlled suite passes **2/2** and proves the paid retry asks for
`max_tokens: 2400` with a 1,200-token reasoning budget, but that is not a live occurrence. No
Render environment variable was changed and no provider failure was forced.

**Standalone development APK — BLOCKED.** The local build initially failed because the Android
NDK was absent; NDK `27.1.12297006` is now installed. A separate release package
(`com.inventoryai`, distinct from the installed `com.inventoryai.app`) was built against
production. The first retry failed at `:react-native-firebase_auth:compileReleaseKotlin` because
Firebase Auth's metadata is Kotlin 2.4.0 while Gradle selected 2.2.10; selecting
`android.kotlinVersion=2.4.0` fixed that step. The `arm64-v8a` build then failed at
`:react-native-reanimated:buildCMakeRelWithDebInfo[arm64-v8a][reanimated]` with
`ninja: error: mkdir(CMakeFiles/reanimated.dir/C_/Users/jeffe/inventory-ai/mobile/node_modules/react-native-reanimated/Common/cpp/reanimated/CSS/common/transforms): No such file or directory`.
No APK was produced or installed. The installed production app remains `com.inventoryai.app`
1.0.2 (versionCode 10; last update 2026-11-09 17:20:27).

---

## 2026-11-11 — AI-103 history totals, OPS-3 monitoring runbook, and a cleared dependency queue

**Why.** A review of the assistant's tool layer found that `getInventoryHistory` built its
whole-set summary only when a stock-out existed. A question about receipts or transfers could
therefore return no `unitsReceived` and no `transferLegs`, leaving the model to add page rows —
the arithmetic AI-68 moved into MongoDB to prevent. The monitoring work from AI-101/AI-102 also
had no operator runbook: the health endpoints, the OPS-2 pulse, the turn records and the metrics
aggregate were documented in different places, and the auth checklist still recorded monitoring
as unaddressed.

**Changed.** `historyMovementSummary` now emits each whole-set total whenever its own movement
type has rows, independently; `getProduct` marks a partial stock page. `docs/MONITORING.md`
records the three health endpoints, the response pulse, the AI turn records, the metrics
aggregate, the alert thresholds, the incident procedure and the limits. The auth checklist and
the dated production anchors now point at it. Two test-isolation defects found by the local
database run were fixed: the full-catalogue provider suite no longer inherits a developer's
native-web switches, and the per-IP limiter boundary test uses a five-second window.

**Verified.** `npm run typecheck` exit 0; `npm run test:unit` **2,027 tests, 1,965 passed, 62
intentionally skipped, 0 failed**; the focused AI-103/AI-68 suite 6/6; lint and both module-graph
checks exit 0; `node scripts/check-docs.mjs` reports 31 active documents and 12 living references.
A live one-question simple-inventory evaluation was 1/1 accurate: the paid baseline answered in
7,132 ms for $0.000273, and the free-first turn was served by
`nvidia/nemotron-3.5-lightning:free` with 0 escalations, 3 calls, 4,542 ms and `$0.000000`; the
disposable tenant was removed. PRs #217, #194 and #218 each passed all four required checks.
Production `/api/health` served the merge commits; the final runtime commit is `e15136a` with
`status: ok`, `db: connected`, environment `production`, 0 server errors, and `/api/health/ready`
returned 200. `GET /api/ai/metrics` returned 401 unauthenticated, as designed.

**Delivery.** PR #217 → `c00365d`; PR #194 (mongoose 9.11.4 → 9.12.0) → `326730f`; PR #218
(test isolation) → `e15136a`. The docs-only close-out does not redeploy. The dependency queue now
has no open Dependabot PR; the remaining alerts are `glob` #14/#16 and `deepmerge` #13, and
TypeScript 7 is still the only deferred upgrade.

**Not done.** The `Ref:` line and the answer-reference What's New card have not been observed on
a phone. No hosted pager, dashboard or shared counter exists: the runbook documents an
operator-side uptime check, and the OPS-2 counters remain process-local. A genuine upstream 120B
outage remains unobserved. The local database suite was not rerun end-to-end after the two test
fixes; the required `server` CI job ran the full suite on #218 and passed.

**Evidence.** PRs #217, #194 and #218; [`MONITORING.md`](MONITORING.md);
`AI68-history-totals.test.mjs`; `server/.tmp-ai103-live-smoke.json` (git-ignored);
`GET /api/health`; `GET /api/health/ready`; `GET /api/ai/metrics` (401 unauthenticated).

---

## 2026-11-10 — Close-out: AI-102 deployed and the answer-reference OTA published

**Shipped.** PR #214 passed all four required checks and squash-merged as
`eda08d05209130b3290456ece092ee3e0d25bbd1`. Render auto-deployed it; `/api/health` reports
`eda08d0`, `status: ok`, database `connected`, environment `production` and 0 server errors. The
production metrics endpoint returned `401` without a session and `200` for a real OWNER session with
`Cache-Control: no-store`; the seven-day window was empty because no completed turn had yet written a
row after the deploy. Its response is `range`, `totals` (including `totals.cost`) and `daily`.

**Mobile.** Production OTA group `e38e07bf-6eab-4b71-be90-c3604cab5c3a` (Android update
`01a1c524-5ae0-71d8-af9e-6e6711da6ba6`) was published from `eda08d0` for runtime `1.0.2` with the
message "Release notes: AI answers now include a support reference". `update:list` confirms it is the
newest production group, and it carries the selectable `Ref:` answer reference and the matching
What's New card. The first publish attempt failed before upload on Windows (`spawn UNKNOWN` from the
Hermes compiler under Node 26); the retry under the repository's Node 24 succeeded and uploaded the
2.9 MB Hermes bundle.

**Docs and evidence.** The specification and Guide 16 now describe the answer reference and the
metrics contract, including the nested `totals.cost` fields. The deployed gate evidence and the
permission binding (`ai.metrics.view`, OWNER/ADMIN) are recorded. See
[the deployed-gate evidence](evidence/deployed-gate-2026-11-10/README.md).

**Not done.** The new What's New card and the `Ref:` line have not been observed on a phone. No live
turn has yet produced a production `ai_turn_metrics` row or provider cost after this deploy. A genuine
upstream 120B outage, the corrected 10k gate's remaining `AiOutputLimit`, and the phone matrix's
research-grounding/language findings remain open.

## 2026-11-10 — AI-101 answer reference merged and deployed

**Why.** A stored answer had no user-visible way to name its turn, so support could only search by
text and approximate time. The turn id already joined the server records; the missing piece was
carrying it to the mobile thread.

**Changed.** The assistant `AIMessage` stores the turn's id, both chat transports return it,
conversation reads include it, and `AiChat` renders a selectable `Ref: <id>` beneath the answer. User
messages and answers written before the field existed show nothing. PR #213 squash-merged as
`603a8e8` after all four required checks passed; the post-merge main run `42801486881` passed the
same four jobs. Render auto-deployed `603a8e8`; `/api/health` reported `production`, database
connected and 0 server errors.

**Not done.** The reference has not been observed on a phone; the installed production bundle
predates it. The production OTA that carries it is pending in this close-out. Verification used the
controller tests and repository checks, not a device.

## 2026-11-10 — AI-102: durable turn metrics and a protected metrics endpoint

**Why.** AI monitoring was text-only. The closing `AI turn` line is excellent for diagnosing one
request, but it cannot answer “how much did we spend today?” without scanning logs, and Render log
retention eventually removes the history. The approved scope was a secure endpoint and accurate
structured aggregation first; no dashboard or alerting.

**Built.** `AI-102` adds `ai_turn_metrics`, one row per completed assistant turn, written from
`reportTurn` on every exit path (success, degraded and failure). The unique key
`{ businessId, turnId, startedAt }` makes a retried report an upsert, so provider calls, retries and
re-asks never become extra turns; two real turns that collide on the short turn id remain two rows.
The row records counts, durations, model/tier, upstream, tokens, quota/web labels and provider cost
provenance. It never records a prompt, answer, tool argument or tool result.

`GET /api/ai/metrics?days=7` (permission `ai.metrics.view`, granted only to OWNER/ADMIN; `days` 1–90,
default 7) aggregates the caller's business in MongoDB with a `{ businessId, completedAt }`-indexed `$match` and a single `$facet`.
It reports free/paid/unknown turns, failover turns and total failovers separately from retries and
re-asks, latency mean/median/p95/min/max, and daily spend for every UTC day in the window. Cost is
**provider-reported only**: `providerReportedUsd` is `null` when nothing was reported, partial and
unknown coverage are explicit, `complete` is false unless every cost was reported, and
`estimatedUsd` is `null` with `estimatedAvailable:false` rather than a fabricated estimate.

**Also wired.** The model barrel exports/registers `AiTurnMetric`; tenant teardown removes
`ai_turn_metrics`; test cleanup does the same; the DEMO-2 teardown fixture now seeds and verifies a
distinct count for the collection; and the test runner registers the new suite.

**Verified.** `AI102` unit suite 4/4 and DB suite 7/7 (auth 401, MANAGER/STAFF 403, OWNER/ADMIN 200,
tenant isolation, invalid `days` 400, zero turns with null spend, duplicate-report and
same-id/different-start persistence, plus a real stubbed turn proving `reportTurn` writes the
provider cost and paid tier). The DEMO-2 teardown
suite passed 8/8, including the new `ai_turn_metrics` fixture and preview/delete counts. Server
typecheck, changed-file lint and docs checks pass. **Not deployed**, and no dashboard or alerting
was added.

## 2026-11-10 — 25-question simple-inventory gate run against the deployed Render URL

**Why.** Every previous 25-question gate called `runAiChat` in-process against a disposable
development tenant. The routing, free-first escalation and response path had not been measured over
the deployed HTTP surface with production authentication.

**Ran.** The same 25 question texts went to `https://ai-inventory-l1mi.onrender.com` (commit
`6924c50`, `/api/health` `status: ok`) as `POST /api/ai/chat`, one at a time with a 1,000 ms gap and
no `conversationId`. Authentication was the app's own production path — Firebase Admin custom token
→ Firebase ID token → `POST /api/auth/firebase/exchange`; no JWT secret was read and no token was
logged. The production `PERF SEED` tenant has 10,000 products and 20,006 inventory rows (the dev
gate has 10,256 and 20,539). Its 20,006 quantities were snapshotted, normalized to the gate's five
low-stock shape, and restored in `finally`; the tenant again reports 1,535 products at or below
minimum and `SEEDSKU-0` = 401.

**Result.** **24/25 as the gate scores it, 25/25 semantically**, 0 errors, 0 degraded, 21 served by
`nvidia/nemotron-3.5-lightning:free` and 4 by `openai/gpt-oss-20b`, median **3,933 ms**, p95
**6,501 ms**, mean 4,142.36 ms, min 2,749 ms, max 7,244 ms, estimated cost **$0.00295702**
(provider-reported paid delta **$0.00248445**), 127.7 s, free allowance 933 → 882 (51 requests).
Compared with the in-process run at 08:55Z (25/25, 20 free / 5 paid, median 5,132 ms, p95 8,284 ms,
$0.003269, 155.1 s), the deployed median was **−23.4%**, p95 **−21.5%**, estimated cost **−9.5%**
and wall-clock **−17.7%**. The one scored failure was `exists-absent`: the free model answered “No
product with SKU SEEDSKU-999999 is recorded in your inventory” after a `getProduct` read, which is
correct; the evaluator's `existenceCheck` does not recognise that denial wording. The datasets also
differ, so the latency and cost comparison is indicative rather than controlled.

**Not done.** Nothing was fixed or deployed. The scorer's absent-SKU wording gap is recorded, not
changed, so the artifact's 24/25 still matches the code that produced it. The one-off runner and
inventory snapshot were temporary and are not committed. Evidence and the full artifact:
[deployed-gate-2026-11-10](evidence/deployed-gate-2026-11-10/README.md).

## 2026-11-10 — AI monitoring deployed and verified with free and paid turns

**Shipped.** PR #211 passed all four required checks (attribution, secret guard, mobile and server)
and squash-merged as `6924c50`. Render auto-deployed it; `/api/health` reports commit `6924c50`,
status `ok`, database `connected`, environment `production`. The boot log wrote the new record:
`AI configuration models=openai/gpt-oss-20b->nvidia/nemotron-3.5-lightning:free
reasoning-free=disabled reasoning-free-source=AI_REASONING_FREE_MODELS reasoning-paid=enabled
reasoning-paid-source=AI_REASONING_PAID_MODELS reasoning-legacy=enable web-search=enabled
web-fetch=enabled`.

**Verified with real turns.** Two production turns on the synthetic perf-seed tenant:

- Free: `AI request intent=inventory:product_stock route=simple model=nvidia/nemotron-3.5-lightning:free
  tier=free … turn=f0dc8264`, three `AI model call` records with the same turn, and `AI turn
  outcome=ok status=ok duration=3.93s total=3928ms calls=3 … tools=getInventory toolRuns=1
  in=35894 out=85 cost=$0.000000 upstream=Nvidia tier=free turn=f0dc8264`.
- Paid: `AI request intent=inventory route=default model=openai/gpt-oss-20b tier=paid …
  turn=372dddfc`, two model calls with `reasoning=enabled field=omitted
  source=AI_REASONING_PAID_MODELS`, and `AI turn outcome=ok status=ok duration=5.69s total=5688ms
  calls=2 … tools=getInventorySummary toolRuns=1 in=19244 out=95 cost=$0.001033 upstream=Parasail
  model=openai/gpt-oss-20b tier=paid turn=372dddfc`.

In both, the request, every model call and the result carried the same turn id.

**Not done.** The records remain text logs: no metrics endpoint, dashboard, retention policy or
alerting. Verification used the synthetic perf-seed tenant and a Firebase custom-token session, not
real-member traffic.

## 2026-11-10 — AI-101 one `turn=` id joins a request to its model calls

**Why.** The monitoring records stated what happened but not which turn it belonged to. A
multi-call turn wrote one `AI request`, several `AI model call` lines and one `AI turn`; joining
them meant matching model ids and timestamps, and two concurrent turns on the same model were
indistinguishable.

**Changed.** `newTurnId()` mints an eight-character hex id once per `runAiChat` turn. It travels on
`AI request`, every `AI model call` (through `ProviderRequest.turnId`), the turn's web-tool,
empty-completion, output-limit and ignored-stream records, the simple-route warnings, and
`AI turn` / `AI degraded turn`. Direct provider calls print `turn=none`. The id is a label only:
no prompt, tenant or user data is derived from it, and `AI101-ai-monitor.test.mjs` pins its shape,
its presence on every record and the uniqueness of two turns.

**Verified.** `npm run typecheck` and changed-file ESLint passed. The focused suites passed 198
tests (194 passed, 4 intentionally skipped, 0 failed), including the wire, OpenRouter-provider,
usage-report, failover and simple-routing suites. The guide samples and the scripts' `AI turn`
anchors still match because `turn=` is appended at the end of each line.

**Not done.** Nothing was committed or deployed; the records remain text logs, not a metrics
endpoint.

## 2026-11-10 — AI-101 assistant monitoring records, and a 25/25 gate

**Why.** The assistant's operational facts were spread across four lines with two shapes — a turn
cost line, a per-request reasoning line, a web-tool line and three boot lines. Answering "which
model answered, was it free, did reasoning or the web run, which upstream served it, how long did it
take, what did it cost and did it retry" meant joining them by model id and time. This session also
ran the full 25-question simple-inventory gate after the AI-99 routing fix.

**Changed.** Added `server/src/services/ai/aiMonitor.ts` with one formatter per record:
`AI request` (intent, route, model tier, the free/paid/legacy reasoning switches and the variable
that supplied each, web switches, allowed tools), `AI model call` (provider, model, tier, reasoning
field actually sent), `AI turn` (outcome, status, duration in ms and seconds, provider/tool time,
calls, attempts, empty completions, retries, failovers, re-asks, tools, tokens, credits, quota, web
use, upstream provider, model, route, iterations) and one `AI configuration` boot record. The
provider contract now carries the upstream provider OpenRouter reports; a live probe answered
`provider=Groq`. The generic `[ai]` prefixes were replaced with descriptive `AI …` labels across the
service, providers, watchdog and CLI output, and `scripts/ai-usage.mjs` plus the focused tests were
updated to the new anchors.

**Verified.** `npm run typecheck` passed and changed-file ESLint passed. The 25-question gate ran to
completion with exit 0: **25/25 accurate, 0 errors, 0 degraded**, all 25 on `route=simple`, 20 served
free by `nvidia/nemotron-3.5-lightning:free` and 5 by `openai/gpt-oss-20b` (20% paid fallback), median
5,132 ms, p95 8,284 ms, estimated cost **$0.003269** (provider-reported paid delta $0.002579). The
seeded 10,256-product dev tenant was removed afterwards (0 seed tenants/users remain). The new
`AI101-ai-monitor.test.mjs` and the focused AI suites passed (178/180, 53/57 and 73/74, with the
remainder intentionally skipped); the full unit suite reported 2,017 tests, 1,955 passed, 61 skipped
and one failure — the documentation fact-drift guard, because the new module changed the stated
count from 171 to 172; the count is corrected here and the guard was rerun.

**Not done.** Nothing was deployed or committed; the gate ran the service in-process against the
disposable development tenant, not against the deployed Render URL, and no mobile, OTA or provider
configuration changed.

## 2026-11-10 — 25-question simple-inventory gate passed 25/25 after AI-99

**Why.** AI-99 widened the aggregate guard so whole-inventory questions stay on the paid route, and
its entry recorded that the full gate had not been rerun. The gate was then run against a disposable
10,256-product development tenant to measure the assistant end to end after that change.

**Ran.** `SEED_CONFIRM=seed-perf-ai AI_TEST_ALLOW_PAID_MODELS=true NODE_ENV=development
AI_REASONING_FREE_MODELS=disable AI_REASONING_PAID_MODELS=enable npm run eval:simple-10k --
--phase=gate` — 25 requests, one per wave with a 1,000 ms gap, service transport, primary
`openai/gpt-oss-20b` and free start `nvidia/nemotron-3.5-lightning:free`. The run started at
08:55:10Z, finished at 08:57:45Z (155.1 s) and wrote
`server/.tmp-simple-inventory-scale-gate.json`.

**Result.** **25/25 answered and accurate (100%), 0 errors, 0 degraded**, exit 0. 20 turns were
served by the free model and 5 by the paid primary (20% paid fallback; free success 80%). Latency:
median **5,132 ms**, p95 **8,284 ms**, mean 5,235.72 ms, min 2,850 ms, max 10,647 ms. Estimated cost
**$0.003269** with complete cost reporting; the provider-reported paid-usage delta was **$0.002579**.
The free allowance moved 991 → 949 requests, so retries and the five paid fallbacks are included in
that spend. Dataset: 10,256 products, 20,539 inventory rows, 5 low-stock SKUs. The disposable seed
tenant was removed after the run.

**Not done.** This was an in-process gate against a development tenant, not the deployed Render URL,
and it did not exercise the mobile client. No mobile, OTA or provider-configuration change was made,
and nothing was committed or deployed for the run.

## 2026-11-10 — AI-99 aggregate totals stay on the paid route

**Why.** The AI-100 production audit found that "How many total units do we have?" matched the
simple/free route because the aggregate guard did not cover "total units". The free model answered
20,006 units from a 25-row page instead of the paid whole-inventory total.

**Changed.** Extended `AGGREGATE_NOUN` to cover a leading `total`, `units`, `pieces`, `pcs`,
inventory/stock units and "in total"/"of inventory|stock|merchandise". The negative lookahead keeps
named-product questions such as "How many units of the Logitech MX Master 3S are in stock?" on the
simple route. Added eight aggregate wordings and two named-product controls to
`AI99-simple-inventory-routing.test.mjs`.

**Verified.** `npm run typecheck` passed; changed-file ESLint passed; the focused suite passed
25/25; the full unit suite passed with 2,017 tests, 1,956 passed, 61 skipped, 0 failed. PR #209
passed all four required checks in run `42783935777` and squash-merged as
`87041c309ac0c94a118a28ec76c9fe9efb80ce39`. Render deploy `dep-dbpdgevavr4c73ej9djg` reached
`live`; `/api/health` reports `87041c3`, `status: ok`, `db: connected`, environment `production`
and 0 server errors. The live aggregate turn at 08:41 UTC logged `route=default`, used
`getInventorySummary`, answered **2,446,801 units**, and ran on `openai/gpt-oss-20b` with
`paid-model reasoning=enabled field=omitted source=AI_REASONING_PAID_MODELS` for `$0.001073`; no
free-model line was emitted for that turn.

**Not done.** No mobile, OTA or provider-config change was made. The 25-question gate that followed
is recorded in the entry above; it ran in-process against a disposable development tenant, not
production.

## 2026-11-10 — AI-100 free-model reasoning is a separate, observable switch

**Why.** AI-55 made `AI_REASONING` one value for the whole chain. The cost-balanced deployment
needs reasoning enabled for the paid gpt-oss models, but the simple route starts on a `:free`
fallback; inheriting the paid requirement can spend the free answer's output budget on hidden
reasoning. The operator also needs proof in Render that a free request actually disabled it. The
paid switch was renamed `AI_REASONING_PAID_MODELS` so the two controls cannot be mistaken for each
other.

**Changed.** Added `AI_REASONING_FREE_MODELS` (`enable`/`disable`) for every model id ending in
`:free`. It defaults to `disable`, takes precedence over the paid switch and the advanced rules for
those ids, and leaves paid models on `AI_REASONING_PAID_MODELS`. Tightened both reasoning switches
and `AI_WEB_SEARCH`/`AI_WEB_FETCH` to reject aliases such as `true`, `on` and `yes`; production
validation fails an invalid value. Every submitted turn logs the effective free and paid policy,
and each provider request logs the field sent (`field=disabled` for off, `field=omitted` for the
model's own default, `field=enabled` for an explicit budget) plus `source=` and `model=`. Updated
`.env.example`, README, Guides 16/17, the specification and `CLAUDE.md`.

**Verified.** `npm run typecheck` passed. The full unit suite passed: 2,016 tests, 1,955 passed,
61 intentionally skipped, 0 failed. The fallback test pins that the old name is used only when the
new name is absent, and that the new name wins when both are set. `AI99-simple-inventory-routing`
passed 24/24, including the new turn-line assertion. The request-body test confirms a free model receives
`thinking: { type: 'disabled' }` with `AI_REASONING_FREE_MODELS=disable` and no field with `enable`,
while a paid model in the same process follows `AI_REASONING_PAID_MODELS`. The old `AI_REASONING`
name remains a deprecated fallback for one release; the new name wins when both are set, and the
boot log warns while the old name is in use.

**Merged and deployed.** PR #207 passed all four required checks in run `42778340938` and squash-merged as `27873cabafdc000d64412c372d74598c25797098`; Render deploy `dep-dbpd1049v7es73bidck0` reached `live`, and `/api/health` reports `27873ca`, `status: ok`, `db: connected`, environment `production` and 0 server errors. Render's environment now
has `AI_REASONING_PAID_MODELS=enable` and `AI_REASONING_FREE_MODELS=disable`; the legacy `AI_REASONING` key remains as the one-release fallback, and the new paid key won.
**Production verification (2026-11-10).** With free reasoning OFF, a live simple turn at 08:03 UTC returned the correct 401 units on `nvidia/nemotron-3.5-lightning:free`; the turn line read `free-model reasoning=disabled source=AI_REASONING_FREE_MODELS` and both provider lines read `field=disabled ... source=AI_REASONING_FREE_MODELS` (cost `$0.000000`, `route=simple`, no escalation). After switching only the free key to `enable` (08:06 UTC boot), the same turn at 08:07 UTC returned 401 units; the provider lines read `reasoning=enabled field=omitted ... source=AI_REASONING_FREE_MODELS` and the paid key stayed `enabled`. The free key was restored to `disable` (08:09 UTC boot) and the same turn again logged `field=disabled`; a separate paid default-route turn at 08:10 UTC logged `paid-model reasoning=enabled field=omitted source=AI_REASONING_PAID_MODELS model=openai/gpt-oss-20b`, model `openai/gpt-oss-20b`, cost `$0.000465` and `route=default`. Separately, the audit found an AI-99 false positive: "How many total units do we have?" matched `route=simple` and was answered by the free model from a 25-row page, not the paid aggregate path.

## 2026-11-10 — 1.0.2 OTA card and 20-question phone matrix on the 10k tenant

**Why.** The published 1.0.2 OTA and the phone's actual assistant behavior had not been observed on
the 10k tenant.

**Verified.** The installed 1.0.2 app displayed the "Clearer stock totals and restock counts" card.
The one-conversation matrix (`6af22ae9df2d0cea08b4d596`) scored **15 PASS / 3 PARTIAL / 2 FAIL**:
18 final answers used `openai/gpt-oss-20b`, B7 and T7 used `openai/gpt-oss-120b`, and 21 attempts
include the T6 retry. B7 and T7 cited web prices but recorded only `findProducts`; B2 and E1 drifted
to Tagalog; T6 named a valid 2,499 product but misplaced its stock. Cost was **$0.043875745**; the
free allowance was **0/1000**, so every answer was paid.

**Not done.** No answer was served by the free model: the live simple turn selected it, was refused
at `0/1000`, and fell forward to a paid correct answer; the phone matrix was paid-only. A free-served
answer still awaits the reset at `2026-11-10T00:00:00Z`. No inventory record was written and no deploy
was made.

**Evidence.** [Phone matrix](evidence/paid20-2026-11-09/README.md), conversation
`6af22ae9df2d0cea08b4d596`, and OTA group `0e4eca55-0e4f-47fc-b2d6-507f91b529b8`.

---

## 2026-11-10 — 10k evidence merge deployed as 5b05307

**Why.** The evidence PR included the evaluator script under `server/scripts`, so Render auto-deployed
the merge commit even though the runtime imports no evaluator code.

**Verified.** Deploy `dep-dbp2cjt9el5s739r9o5g` is live and `/api/health` reports commit `5b05307`,
`status: ok`, `db: connected`, environment `production` and **0** server errors. The served
application code is unchanged from `8b6353a`; only the evaluator and documentation moved.

**Delivery.** PR #204 → `5b05307`. No production data migration.

---

## 2026-11-10 — 10k simple-inventory gate: 24/25, one real output-limit failure

**Why.** The AI-99 evaluator had checkpoint unit coverage but no production-scale gate record.
The owner asked for the resumable 10k gate to be run against the 10,256-product dataset and for
the result to be recorded.

**Changed.** `server/scripts/eval-simple-inventory-scale.mjs` now recognises "not present in our
inventory" as a denial in the absent-SKU check. The first gate produced that correct wording and
the older pattern scored it as a failure. The assistant route and production code are unchanged.

**Verified.** Two fresh `--phase=gate` runs created a disposable `inventoryai_dev_db` tenant
(10,256 products, 20,539 inventory rows, 20,593 transactions, seed 1), checkpointed each request
and removed the tenant afterwards. The first run (19:38 UTC) scored 24/25 with 25 paid answers,
0 errors; its only failure was the checker false negative. The corrected run (19:48 UTC) scored
**24/25**: 24 accurate, 0 free, 24 paid, 0 degraded, and **1 `AiOutputLimit`** on
`stock-SEEDSKU-0` after 23,374 ms; median 4,519.5 ms, p95 8,071 ms. The corrected check passed
`exists-absent`. OpenRouter reported **0/1000** free requests before and after both runs. The
corrected run moved provider paid usage $1.017035355 → $1.046629108 (**$0.029593753**); its
known per-row cost was $0.015825, but the failed row had no cost, so the artifact's total is
deliberately `unknown`. A pre-existing same-day 15:19 UTC artifact recorded 25/25 with **4 free /
21 paid** ($0.01413951) before the allowance reached zero; it is retained as context, not as a
fresh run.

**Not done.** No free-served request was possible in the fresh runs; the allowance resets at
`2026-11-10T00:00:00Z`. The `AiOutputLimit` is a real model reliability finding, not a parser
failure, and is not fixed here. The evaluator did not touch production data or the production
server.

**Delivery.** PR #204; evidence
[README](evidence/simple-10k-2026-11-09/README.md). Resource use: two fresh gate runs (50
requests) and **$0.029593753** provider-paid delta on the corrected run; the first run's delta
was $0.027882885.

---

## 2026-11-10 — AI-99 merged, deployed and the 1.0.2 OTA published

**Why.** The AI-99 branch had passed its local checks but existed only on the development copy;
production still served `162db9c` and the installed 1.0.2 APK had no note for the simple stock fixes.

**Changed.** PR #201 delivered the free-first simple-inventory route, deterministic stock totals and
restock counts, the bounded paid fallback and the resumable 10k evaluator. The squash merge is
`8b6353a`, and the production What's New note is "Clearer stock totals and restock counts".

**Verified.** All four required checks passed on run `42674969198` (server job 3m02s) and the PR
squash-merged. Render auto-deploy `dep-dbp16ap42hec738c5b2g` is `live`; `GET /api/health` reports
`status: ok`, `db: connected`, `environment: production`, commit `8b6353a` and **0** server errors.
`npx eas-cli update:list --branch production --limit 3 --non-interactive` shows group
`0e4eca55-0e4f-47fc-b2d6-507f91b529b8` (Android update `01a1c19d-06e8-79c9-9a46-7302c4be1c69`) as
the newest production update, published from `8b6353a`.

**Not done.** No live free or paid simple turn has been run; OpenRouter's free quota resets at
`2026-11-10T00:00:00Z`. The OTA was not installed or opened on the phone during this session, so
the new What's New card is unobserved. The 10k evaluator has not been run against live production
traffic.

**Delivery.** PR #201 → `8b6353a`; Render `dep-dbp16ap42hec738c5b2g`; OTA group
`0e4eca55-0e4f-47fc-b2d6-507f91b529b8`. Resource use: one production OTA and one final CI run.

---

## 2026-11-10 — AI-99 free-first simple inventory and resumable 10k evaluation

**Why.** Five narrow stock questions still spent the paid model even when a tool-capable free
fallback was configured, and a stalled free attempt could consume the share of the turn the paid
fallback needed. The 10k evaluator also began again at request zero after a transport fault.

**Changed.** Added the simple-inventory route in `server/src/services/ai/simpleInventory.ts` and the
budget in `simplePaidBudget.ts`. Those five shapes now start on the first tool-capable `:free`
fallback, keep the same business-scoped tools, re-ask once when a draft has no required read, and
escalate once to the paid primary on a timeout, empty completion, output limit, free-quota refusal,
or a second ungrounded draft. The server computes a single product's total only from a complete,
unambiguous read; a restock count uses the tool's own total; an explicit SKU is an exact identifier.
`AI_SIMPLE_FREE_ATTEMPT_MS`, `AI_SIMPLE_PAID_DAILY_BUDGET_USD` and
`AI_SIMPLE_PAID_TURN_RESERVE_USD` bound the route. Added `eval:simple-inventory` and
`eval:simple-10k`, with an atomic `<out>.checkpoint.json` that resumes only the same config and
dataset fingerprint. Updated the specification, README, Guides 6 and 16, `CLAUDE.md`, and the
production What's New note.

**Verified.** The AI-99 suites pass 28/28 (routing, totals, budget, checkpoint); the server unit
suite passes **2,008 tests: 1,947 pass, 0 fail, 61 skipped**; the isolated AI-12 empty-completion
route test passes against the test database; the docs guard and its 27 tests pass; mobile
typecheck, lint and 1,205 tests pass; scoped server lint passes over `src`, `scripts` and `test`.
The AI-18 paged-return guard caught the new exact-SKU `getInventory` path and was updated to
count it. The full suite was stopped after the shared test database repeatedly dropped; the
required `server` CI job will run it on the branch.

**Not done.** No live free or paid simple turn has been run: the OpenRouter free quota resets at
`2026-11-10T00:00:00Z`. Merge, Render verification and the production OTA are still pending.

**Delivery.** Branch `feat/ai-99-simple-inventory`; no pull request has been opened at the time of
this entry.

---

## 2026-11-09 — Production 10k sync, assistant cleanups, and OTA

**Why.** Development and production disagreed about the seeded catalogue and the assistant's grounded
answers. The production tenant needed a realistic multi-category account, matching Android artifacts,
and acceptance in one conversation rather than separate resets.

**Changed.** PR #193 merged AI-91/AI-92 exact identity and per-location answers. PR #196 kept the stock
total with the highest-value item, held ordinary comparisons on 20B, and added 24 cross-category seed
products; #197 normalised Unicode SKU punctuation and re-asked unsourced web URLs; #198 carried the
winning SKU into value answers, repaired malformed restock counts, and replaced the best-selling
fragment with an explicit no-sales-ranking answer; #199 removed a residual leading list marker and
normalised emitted SKU hyphens. A new What's New note announces the copyable details, and
`ota-native-runtime.json` records both 1.0.2 builds.

**Verified.** All four required checks passed on PRs #193 and #196–#199. Production tenant
`6af18628a9a409131a84235b` holds 10,000 products, 2,446,801 units, 1,535 low, 632 out, and value
46,922,439,210; the phone dashboard and API agree. `GET /api/health` at `162db9c` returns
`ok`/`connected`. In conversation `6af18cfa639a932cb2b678b0`, value used 20B/`getStockValue` and
returned SKU `SEEDSKU-344`; best-selling used 20B/`getInventoryHistory` and refused a ranking; restock
used 20B/`getReorderNeededProducts` and returned `1,535` with `SEEDSKU-9992`–`9979`; research used
120B/`findProducts` and cited three pages that were fetched and found relevant. The installed APK is
versionName 1.0.2 / versionCode 10; development `76440404` and production-apk `820251b4` share
fingerprint `f5a6fdde…`. OTA `58ab8e76` was published from `162db9c`; after two cold starts the
dashboard shows "Cleaner details you can copy".

**Not done.** The development APK was built and its metadata/fingerprint compared, but it was not
installed because doing so would replace the production install used for OTA acceptance. Render
environment values remain unreadable through CLI v2.28.0; no Render configuration was changed. A
genuine 120B outage remains unobserved.

**Delivery.** PRs #193 and #196–#199; final production commit `162db9c`; OTA group
`58ab8e76-0b18-4e73-8822-7766e6dad7e3`. Resource use: two Android builds and one production OTA.

---

## 2026-11-09 — Documentation audit: living references reconciled with the tree

**Why.** A repository-wide review compared every living guide and reference with the current code,
package manifests, environment templates, dependency alerts and production health. Several statements
had survived a feature change, and two living documents contradicted the auth and security records.

**Changed.** `mobile/AGENTS.md` now points at Expo SDK 58; `mobile/.env.example` no longer claims the
retired `com.inventoryai.app` scheme is still configured; `CLAUDE.md` corrects the source/runtime
distinction, lists all 19 read-only AI tools, records the deployed AI-87/AI-88 work and the pending
AI-91/AI-92 branch, and closes L-17 to match the auth records; `SYSTEM_SPECIFICATION.md` lists the
current tools and removes the stale SDK 57 config-plugin gate; `SECURITY.md` names the live glob and
deepmerge advisories; `SECURITY_DEPENDENCY_DECISIONS.md` records the 2026-11-09 re-measurement and the
current production commit; `ACCOUNT_MIGRATION_RUNBOOK.md` records production `04eb92c`; `README.md`
points current status at this log; `PHASE_HISTORY.md` and Guide 4 now carry the complete assistant and
demo-fixture history; and the guides index again distinguishes the roadmap record from the CLAUDE
working contract.

**Verified.** `node scripts/check-docs.mjs`: **30** active documents, **30** invariant rows, **30**
register rows and **11** living references within cadence. The four documentation test files:
**27/27 pass**. `git diff --check` clean. `npm audit`: server `{low:0, moderate:5, high:0,
critical:0, total:5}`; mobile `{low:1, moderate:26, high:0, critical:0, total:27}`. `GET
/api/health`: `status: ok`, `db: connected`, environment `production`, commit `04eb92c`, **0** server
errors.

**Not done.** No application behaviour, code, dependency, deployment, EAS build, OTA or phone run was
changed or performed. This entry records a documentation audit; the AI-91/AI-92 branch remains
unmerged and unverified on a phone.

**Delivery.** Branch `docs/seeding-fixture`, PR #193; the new head requires the four required checks.

---

## 2026-11-09 — AI-91/AI-92 exact identity and location answers; seeding docs aligned

**Why.** The 2026-11-08 phone matrix still exposed exact-product false negatives, category aliasing,
a lost numeric suffix, and unverified web answers. Follow-up phone observations on 2026-11-09 also
showed a top stock-out name and single-product location quantities drifting from the recorded rows.

**Changed.** The assistant now derives exact product identity and per-location quantities from tool
rows; `findProducts` has an exact name/SKU/barcode fallback; category lookup treats `and` and `&` as
equivalent; out-of-stock reads are ACTIVE-only; paged lists state when partial; stock value is grouped
by recorded currency; and an unsourced research answer is re-asked or refused instead of presenting
an unread price, review or URL. The seeding guides and seeder headers were aligned in the same branch.

**Verified.** `npm run test:unit`: **1,967 tests, 1,906 pass, 0 fail, 61 skipped**. `npm run typecheck`
and `npm run lint` exit 0. Documentation tests: **11/11**. `git diff --check` is clean. No production
seed, verification or cleanup command was executed.

**Not done.** No phone run, EAS build, OTA or Render deployment has exercised this branch. The next
phone matrix must re-check B4, T4, T6, B7, T7 and the AI-91/AI-92 cases after merge.

**Delivery.** Branch `docs/seeding-fixture`, PR #193. Counts are from the local unit suite; the PR
records the required-check status for the final head.

---

## 2026-11-08 — Streamed turns keep their provider cost; phone turn logs $0.000567

**Why.** Streamed phone turns logged `cost=unknown` even when the provider reported a charge,
while the non-streamed path logged the same provider's charge exactly. The provider sends the
cost on the final streamed event; the wire kept only earlier events that omitted it. The same
deployment also carried native citation extraction and the appended `Source URLs:` list.

**Delivery.** PR #190 merged as `04eb92cf3d56dbde36618d532fcfd24040b3dd18`; all four required
checks passed on run `42480189959`. Render deploy `dep-dbo6m2ks728c739rl40g` reached `live` at
`2026-11-08T12:29:57Z`. `GET /api/health` answers **200** with commit `04eb92c`, `status: ok`,
`db: connected` and `environment: production`; `/api/health/ready` reports `ready`.

**Fix.** The latest reported `costUsd` now wins, an event that omits it no longer erases an earlier
value, and the assembled response re-emits `cost` so the turn line can record it. Native
`web_search_tool_result` and `web_fetch_tool_result` blocks, text-block citations,
`citations_delta` and annotations are retained; the turn appends any omitted source URL once as a
Markdown-autolink list.

**Phone evidence.** At `2026-11-08T12:36:58Z` the installed app on the CPH1969, connected over USB,
sent “Which products are low on stock?” as a streamed request. It reached the answered state at
23 s with the correct low-stock list. The deployed log at `12:37:06` records:

```text
[ai] turn outcome=ok total=7194ms providerMs=6966ms calls=2 toolMs=222ms toolRuns=1 tools=getLowStockProducts empty=0 failovers=0 quota=unknown in=20337 out=327 cost=$0.000567 web=none model=openai/gpt-oss-20b iterations=2
```

This is the first post-fix streamed **phone** turn with an exact provider cost. The two earlier
phone turns from 2026-11-08 remain recorded as `cost=unknown`; they ran before this fix and are not
retroactively changed.

**What it proves, and what it does not.** It proves the deployed streamed path now carries the
provider's charge through to the turn log on a real phone turn, and that ordinary routing still
uses `openai/gpt-oss-20b` with `failovers=0`. The answer used no web tool (`web=none`), so it does
not verify native citations or the appended source list on the phone. A phone-rendered fallback
answer and a genuine upstream 120B outage remain unobserved.

**Checks before merge.** Server `npm run typecheck`, `npm run lint` and `npm run test:unit`
(**1,953 tests, 1,892 pass, 61 skipped, 0 fail**); mobile `npm run typecheck`, `npm run lint` and
`npm test -- --runInBand` (**101 suites / 1,205 tests**); `node scripts/check-docs.mjs`;
`git diff --check`. No EAS build or OTA was spent.

---

## 2026-11-08 — AI-88: controlled 120B → 20B failover drill executed in production

**Why.** AI-87's fallback was covered by the unit suite, and both live turns logged `failovers=0`,
so nothing showed the DEPLOYED failover path working. Waiting for a real upstream failure is not a
plan, and temporarily changing Render's research model would put ordinary traffic at risk and need
a revert nobody would verify.

**Delivery.** PR #187 merged as `c98d68851c35a85eedd55daf7eb86cb468cec59e`; all four required
checks passed on run `42451318595`; Render auto-deployed it and `GET /api/health` reports commit
`c98d688`, `status: ok`, `db: connected`, `environment: production`, **0** server errors.

**The drill.** `POST /api/ai/chat` with `x-ai-failover-drill: research` makes the research model
fail once, on purpose, before any provider request is built. It is OWNER-only; it requires
`AI_PROVIDER=openrouter` with `AI_RESEARCH_MODEL_OPENROUTER` different from
`AI_MODEL_OPENROUTER`; it accepts only a research question; and the simulated failure is skipped by
the model breaker, so the real 120B's health is untouched. `npm run drill:ai-failover` sends it,
requires `AI_DRILL_CONFIRM=ai-failover:production` for a non-loopback base, and reads
`AI_ACCESS_TOKEN` without printing it. Guide 16 §9 documents the header, script and expected lines.

**Executed drill.** One request, using a short-lived session for the existing OWNER comparison
fixture; the session was revoked with `POST /api/auth/logout` (200). No password, credential or
Render environment variable changed.

| Check | Evidence |
| --- | --- |
| HTTP result | `201` in 28,214 ms; `openai/gpt-oss-20b` answered; tool `findProducts` |
| Simulated failure | `[ai] failover drill: simulated HTTP 503 from openai/gpt-oss-120b; no provider request` |
| Real failover | `[ai] failover attempt=1 model=openai/gpt-oss-120b -> openai/gpt-oss-20b reason=HTTP 503 remaining=59999ms` |
| Turn line | `outcome=ok … calls=3 … failovers=1 … cost=$0.016796 web=search,fetch model=openai/gpt-oss-20b iterations=3` |
| Breaker | No `model cooling down` line; the suite proves one drill failure cannot cool a model at threshold 1 |

The drill attempt never reached OpenRouter, so `calls=3` counts the real 20B rounds (a tool round
and a re-ask), not the simulated attempt. The **$0.016796** is a real 20B turn with native search
and fetch, not a 120B call.

**What this proves.** The deployed research turn starts on `openai/gpt-oss-120b`; the model-level
failover path is the code that actually answered; and the fallback really served the turn, tools and
web research included. **What it does not prove.** The failure was synthesised inside the server, so
a genuine OpenRouter 120B outage, a revoked key or a withdrawn model remains a separate question.
A drill requested when the research model is already cooling or reported unavailable logs that it
could not fire instead of passing silently.

**Suite.** `npm run typecheck`, `npm run lint`,
`node --test test/phase-openrouter-provider.test.mjs` (**59/59**), `node scripts/check-docs.mjs` and
`git diff --check` all pass. The new cases prove the drill sends the research model nothing, the 20B
answers with `failovers=1 calls=1`, the breaker stays closed at threshold 1, an ordinary turn is
unaffected, and the route refuses a STAFF member (`403 AI_DRILL_FORBIDDEN`), a non-research message
(`400 AI_DRILL_REQUIRES_RESEARCH`) and an unknown drill name (`400 AI_DRILL_UNKNOWN`).

**Not done.** A phone-rendered fallback answer: on 2026-11-08 the phone ran the ordinary and research
prompts (20B, `failovers=0`, 6,583 ms; 120B with native search, `failovers=0`, 11,681 ms) and both
answers rendered, but neither turn needed the fallback. This entry proves the server's failover route,
not the mobile client's rendering of a fallback answer. The OWNER-only header is not exposed in the
app, by design.

---

## 2026-11-08 — AI-87: 20B ordinary / 120B research routing deployed and measured

**Why.** AI-87 keeps `openai/gpt-oss-20b` as the default for ordinary inventory work and
starts with `openai/gpt-oss-120b` only when the message asks for research-heavy work
(comparisons, market pricing, reviews, recommendations, explicit web research or a URL).
The research chain is `[120b, 20b, ...fallbacks]`; a research success never promotes 120B
into the persistent default slot. Native OpenRouter search/fetch remains primary when both
switches are enabled, and every turn logs the provider-reported cost.

**Delivery.** PR #185 merged as `47353af99c61e6cc25049bebc9fc6383f77308b4`. All four required
checks passed on run `42448637562`. Render auto-deploy `dep-dbo028ks728c739m8d20` reached
`live`; `/api/health` reports commit `47353af`, `status: ok`, `db: connected`,
`environment: production`, and **0** server errors. Startup logs show the ordinary chain
`openai/gpt-oss-20b -> nvidia/nemotron-3.5-lightning:free` and web tools
`enabled: search, fetch`.

**Live turns.** Two authenticated turns were sent through the deployed `POST /api/ai/chat`
route using an existing active comparison fixture; its short-lived session was revoked with
`POST /api/auth/logout`. No password or credential was changed. The fixture has no products,
so the ordinary question verifies model routing and tool use rather than inventory figures.

| Turn | Result | Model | Tools | Calls | Cost | Web | Failovers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ordinary: "How many products do I have, and how many are low stock?" | `201`, 6,699 ms | `openai/gpt-oss-20b` | `getInventorySummary`, `getCatalogOverview` | 3 | `$0.001749` | `none` | 0 |
| Research: "Search the web for current reviews of the Sony WH-1000XM5 and Bose QuietComfort Ultra, compare them, and recommend one." | `201`, 18,128 ms | `openai/gpt-oss-120b` | `findProducts` | 2 | `$0.008803` | `search` | 0 |

The ordinary turn logged `web tools enabled=search,fetch offered=none used=none
intent=inventory`; the research turn logged `offered=search,fetch used=search intent=web`.
Both turn lines carried `quota=unknown`, because the provider did not report remaining
allowance. The two exact turn costs sum to **$0.010552**.

**Fallback.** Both live turns logged `failovers=0`; neither needed a fallback, so this evidence
shows the field and the successful route but does **not** prove a live failover. The research
chain's `[120b, 20b, ...]` order, the 120B-to-20B fallback, the non-promotion rule, and the
native-tool refusal path are covered by the passing unit suite (**1,946 tests, 1,885 pass,
61 skipped, 0 fail**). A live failover drill would require an upstream failure or a temporary
production model change; it was not induced.

**Not done.** No phone observation. The research turn used native search but did not request
a page fetch, and the fixture's empty catalogue means the ordinary answer's inventory figures
were not checked against a populated tenant. No credentials were changed; the only writes
were the two verification conversations, one session and its audit rows, and that session was
revoked.

---

## 2026-11-08 — AI-86: native web tools are the primary research path

**Why.** AI-85 made the two OpenRouter server tools configurable, but the assistant still
reached for the local `researchInventoryProducts` / `researchMarketPrices` implementations
even when both native capabilities were enabled. The local path is slower, can spend the
research budget on its own search ladder, and duplicates capability the gateway already
provides.

**Changed.** `aiConfig.nativeWebPrimary` is true only for an OpenRouter deployment with
both switches enabled. In that mode the turn loop withholds the two local research tools,
adds prompt rule 39 (which supersedes rules 21, 23 and 35), and passes `nativeWeb: true` so
the wire sends `openrouter:web_search` and `openrouter:web_fetch`. The provider reports the
native tools it actually ran via content blocks or usage, and the turn treats that as a
real research read. A research answer with no native read is re-asked once for the native
tools; a second failure switches that turn to the local tools. An HTTP 400/403 refusal
falls back immediately. The provider also withholds native tools on a fallback turn. The
turn line now carries `web=...`, and no query, URL or page content is logged.

**Verified.** Typecheck and lint exit 0. Full unit suite: **1,939 tests, 1,878 pass, 61
skipped, 0 fail**. The OpenRouter unit suite: **49 tests, 48 pass, 1 skipped**. The
DB-backed provider suite also passes. Tests cover native-primary tool selection, the
blocked local-tool call, provider refusal fallback, usage-detail parsing, and prompt rule
39. No live OpenRouter search or fetch was made.

**Not done.** The change is uncommitted locally; no push or deployment. Production is
still on `f376ad5` until the branch is delivered.

## 2026-11-08 — AI-86: paid web tools are offered only for research intent

**Why.** AI-85 made the two OpenRouter server tools configurable, but an enabled switch was
attached to every tool-capable round. OpenRouter's server tools are model-invoked rather than
automatic, yet a model could still choose to search for a plain inventory question, and each
search costs about $0.007 and each fetched page about $0.001.

**Changed.** `asksForWebResearch` in `webCapabilities.ts` is a conservative gate over the
member's message: explicit web work, product reviews, quality or reliability, online or
marketplace prices, product recommendations, current news, or a named URL. Stock, movements,
locations, catalogue fields, recorded selling prices and “review my stock” do not pass.
`runAiChat` computes the intent once and sends it with every provider request; the Anthropic
wire withholds both server tools when it is false, so a failover request inherits the same
decision. That one boolean now also drives the existing extra-iteration budget and the
research-without-a-read re-ask, so the two rules cannot disagree. Each definition carries a
hard per-request cap: search `max_uses: 2` and `max_total_results: 10`; fetch `max_uses: 2`
and `max_content_tokens: 30000`. System prompt rule 36 keeps public research separate from
inventory facts and prefers the local research tools. Guide 17 documents the gate, the caps
and how to read the log.

**Verified.** Typecheck and lint exit 0. Full unit suite: **1,923 tests, 1,862 pass, 61
skipped, 0 fail**. The OpenRouter stub suite (45 tests, 44 pass, 1 skipped) proves both sides
end to end through `runAiChat`: with both switches on, a stock question carries no
`openrouter:*` tool on any request and logs `offered=none used=none intent=inventory`, while
a review question offers both tools. The wire suite also proves the caps, the per-request
log, and that no query, URL or page content reaches that log.

**Not done.** No live OpenRouter search or fetch was made. The change is uncommitted on
`main`; delivery needs a pull request because the branch is protected.

## 2026-11-08 — AI-85: OpenRouter web search and fetch are independent switches

**Why.** The assistant already had product and price research tools, but no operator-level
control over OpenRouter's built-in web tools. A deployment that wanted general web search or
page fetching had no `.env` switch, and enabling either for one model would have been a source
change.

**Changed.** `AI_WEB_SEARCH` and `AI_WEB_FETCH` accept `enable` or `disable` independently.
Both default to disabled; an invalid value also stays disabled and is reported. Enabled tools
are sent as OpenRouter server tools (`openrouter:web_search` / `openrouter:web_fetch`) in the
same `tools` array as the assistant's client tools. They are added only on tool-capable rounds,
so the AI-50 final answer round remains tool-free. The same switches travel with every fallback
model, while `AI_REASONING` still resolves per model. `npm run ai:check` prints the effective
state, and Guide 17 documents the two variables, copy-ready examples and verification.

**Verified.** Typecheck and lint exit 0. Full unit suite: **1,915 tests, 1,854 pass, 61
skipped, 0 fail**. The OpenRouter stub suite proves disabled tools are omitted, each switch
works alone, both coexist with `thinking: disabled`, a fallback request keeps the tools and its
own reasoning rule, an invalid value is rejected by production config, and a no-tools answer
round carries neither server tool. `check-docs`, `check-secrets` and `git diff --check` exit 0.

**Not done.** No live OpenRouter web-tool request was made; that would spend provider credits
and is left for the operator's verification. The full database-backed suite was not run because
this change is request construction, not data access.

## 2026-11-07 — AI-55: reasoning follows the model, with a simple switch

**Why.** AI-54 disabled reasoning globally. Models that require it, such as
`openai/gpt-oss-*`, then failed every turn with HTTP 400. One global value cannot
serve both mandatory-reasoning and free-chain models.

**Changed.** `AI_REASONING=enable` omits the reasoning field and lets the model use
its own default (required by `openai/gpt-oss-*`); `disable` sends
`thinking: { type: 'disabled' }` (the free-chain behaviour). It deliberately
overrides the advanced `AI_REASONING_DEFAULT` and
`AI_REASONING_MODELS_OPENROUTER` rules, which remain for deployments that need a
policy per model; `AI_THINKING_DISABLED=false` still means `auto` when the new
default is unset. The probe sends the same setting as the turn, and an invalid
`AI_REASONING` fails `npm run ai:check` with the accepted values. Guide 16 and the
README config table document the two-variable switch.

**Verified.** Typecheck and lint exit 0. Targeted reasoning tests: 15 tests,
15 pass, 0 skipped, 0 fail. Full unit suite: 1,908 tests, 1,847 pass, 61 skipped,
0 fail. `check-docs` and `check-secrets` exit 0; `git diff --check` clean.

**State.** Branch `fix/ai-55-per-model-reasoning`; PR #180. The separate
environment-template cleanup remains outside this branch.
## 2026-11-07 — Firebase credential rotated; production sign-in restored

| Item | Evidence |
| --- | --- |
| **Why** | Every real sign-in had returned `503 FIREBASE_UNAVAILABLE` since the deployed service-account key stopped being accepted by Google. |
| **Done** | New key `781cada95e09cfd634a6aaf754d8b879b692257e` written to `server/.env` and Render; `npm run verify:firebase` returned `VERIFIED`; the old key `3fd33d78d26453dd32ad96f45325fd6b9aca3174` was deleted in the Google Cloud console. |
| **Verified** | `/api/health` 200, `status: ok`, `db: connected`, commit `37c42e3`; new sessions at 13:06:29Z, 13:07:33Z, 13:09:49Z and **13:15:03Z (unrevoked, Android · CPH1969)**, the last created after the old key was deleted; `SESSION_CREATED` 13:15:03.685Z. PR #179 passed all four required checks on its first head. |
| **Limit** | The IAM API is disabled on the project, so the key inventory could only be checked in the console; after the `.env` backups were deleted there was no local copy of the old key to test rejection. The `aaa.bbb.ccc` probe answers 503 because it fails token parsing before the credential is used — it is not a credential test, and it produced the single server error at 13:09:13. |
| **Not done** | The Render access review (measure 1) still needs the owner's plan and member list. No other Render setting was changed. |
| **Delivery** | Branch `docs/firebase-credential-runbook`, PR #179. |

---

## 2026-11-07 — Firebase credential checker and runbook added; rotation awaiting a new key

| Item | Evidence |
| --- | --- |
| **Why** | Production sign-in returned `503 FIREBASE_UNAVAILABLE` for real users on 2026-11-07 while `/api/health` stayed green. The configured service-account key parses but Google rejects it (`400 invalid_grant: Invalid JWT Signature`), and nothing asked Google before a user did. |
| **Added** | `server/scripts/verify-firebase-credential.mjs` (`npm run verify:firebase`) signs its own RS256 assertion and makes one request to the token endpoint. Exit `0` verified, `1` rejected, `2` not verified — so "could not check" cannot read as "fine". |
| **Docs** | `docs/FIREBASE_CREDENTIAL_RUNBOOK.md` covers where each value comes from, the minified-JSON write, the Render steps, the rotation order, failure meanings and the security rules. The map links it with a 90-day cadence. |
| **Verified** | Against the current `server/.env` the checker printed `400 invalid_grant: Invalid JWT Signature` and exited 1, naming the outage without a user. `check-docs` exit 0 (28 active documents, 11 within cadence); `secret-guard` exit 0 (22/22 controls, no credential-shaped content); ESLint clean on the new script; `git diff --check` clean. |
| **Not done** | Production is **not** fixed. The credential has not been replaced, Render has not been touched, and no key has been deleted. Rotation waits on the owner creating a new Google Cloud key. |
| **Delivery** | Branch `docs/firebase-credential-runbook`. |

---

## 2026-11-07 — Firebase reset template and authorized domains verified; L-17 closed

| Item | Evidence |
| --- | --- |
| **Why** | The Firebase console settings were still listed as an open recovery gate after AUTH-06 replaced Firebase's reset link with a Brevo six-digit code. |
| **Verified** | The Firebase Admin API (`GET /admin/v2/projects/inventoryai-d0d20/config`) returned authorized domains `localhost`, `inventoryai-d0d20.firebaseapp.com`, `inventoryai-d0d20.web.app` and `ai-inventory-l1mi.onrender.com`. The Password Reset template is Firebase's default with callback `https://inventoryai-d0d20.firebaseapp.com/__/auth/action`; no custom action URL is set. |
| **Active path** | Mobile `forgot-password` calls `POST /api/auth/password-reset/code`, then `/verify`, then `/confirm`; the server sends its own six-digit template through Brevo. `sendPasswordResetEmail` is absent from the mobile Firebase boundary. |
| **Decision** | L-17 is **closed as not applicable**, not as a fixed Firebase template. The authorized domains are verified and unchanged. If the Firebase link path is reintroduced, L-17 reopens. |
| **Docs** | The checklist, authentication architecture, security policy and this log now agree. |
| **Not done** | No Firebase console write, code change, deployment, or new reset email was made. This is configuration verification; it does not claim the unused Firebase template was repaired. |

---

## 2026-11-07 — scheduled TypeScript 7 readiness watch added

| Item | Evidence |
| --- | --- |
| **Why** | TypeScript 7 readiness was a manual, deferred check, with issue #32 as the ledger. A weekly read-only check turns the upstream condition into one actionable issue without a false green from a parser that admits only one workspace. |
| **Added** | `.github/workflows/typescript-7-watch.yml` runs Monday **06:17 UTC** and on `workflow_dispatch`, only on `main`. It installs the server and mobile trees, runs `check-upgrade-watches`, and opens one issue only when the gate is `READY`, a workspace is below TypeScript 7, and no open issue has the exact title. It fails on `UNREADABLE`, `UNPARSED`, or a missing TypeScript row. |
| **Guard** | The job has `contents: read` and `issues: write` only. It does not upgrade TypeScript, change a lockfile, deploy, or spend an EAS build. Installing `mobile/` is required because the gate reads the SDK-pinned parser chain. |
| **Verified** | Watch self-tests **32/32**; the live row is **DEFERRED** with server and mobile parsers at `8.72.1` (peer `>=4.8.4 <6.1.0`); the extracted gate matrix (`DEFERRED`, `READY` with TypeScript 6 and 7, `UNREADABLE`, missing row) and stubbed `gh` issue creation/deduplication passed; `node scripts/check-docs.mjs` and `git diff --check` are clean. |
| **Delivery** | PR #177. The schedule becomes active only after merge to `main`. |
| **Not done** | No TypeScript 7 upgrade; issue #32 remains open. No EAS build or OTA was spent. |

---

## 2026-11-07 — minimatch fixed by reviewed override; alerts #18/#19 closed

| Item | Evidence |
| --- | --- |
| **Why** | The owner directed a full resolution of the remaining dependency and documentation state. The two tested override PRs were the only path to the patched minimatch release; D-10 was amended by D-13 rather than silently ignored. |
| **Merge** | #173 (mobile) rebased to `e7cc2d3`, passed all four checks in run `42355968583`, and squash-merged as `0eca990`. #174 (server) rebased to `608d811`, passed all four checks in run `42356272906`, and squash-merged as `8fe6403`. |
| **Deploy** | Render deployed `8fe6403` because `server/` changed. `/api/health` returns 200, `status: ok`, `db: connected`, `environment: production`, commit `8fe6403`, and **0** server errors. |
| **Alerts** | Minimatch alerts #18/#19 are closed. The remaining alerts are `glob` #14/#16 and `deepmerge` #13; both stay under D-10/D-4. |
| **Docs** | `SECURITY_DEPENDENCY_DECISIONS.md` now records the post-merge audit, D-13 and evidence rows 25–27; `CLAUDE.md` and the runbook production anchor are updated; this entry supersedes the draft-PR entry below. |
| **Not done** | No EAS build or OTA was spent. Phone verification of the AI behavior and the 60 s research-budget check remain; the new major upgrade is still to be planned. |

---

## 2026-11-07 — minimatch update triaged into green draft PRs; D-10 decision pending

| Item | Evidence |
| --- | --- |
| **Why** | Dependabot's minimatch security-update jobs for `/server` and `/mobile` failed without creating branches (for example runs `42347428202` and `42347426123`). The updater logged `security_update_not_possible`: the patched floor is `11.0.1`, every consumer declares `^3` or `^10`, and on mobile the only computed path downgraded Expo `58.0.22` to `52.0.49`. |
| **PRs** | [#173](https://github.com/nreffejzxc/inventory-ai/pull/173) (mobile, `ca97a96`) and [#174](https://github.com/nreffejzxc/inventory-ai/pull/174) (server, `2b269bf`) add a workspace `overrides.minimatch` of `^11.0.1`; each branch lock resolves one `minimatch@11.0.5`. Both are drafts, based on `36d70db`, and not merged. |
| **Checks** | Local mobile: typecheck, lint and **101 suites / 1,203 tests** pass; branch audit has no minimatch finding. Local server: typecheck and lint pass; branch audit has no minimatch finding, but the 167-file full suite was stopped after exceeding the local run window. CI: runs `42354522923` and `42354554146` pass all four required checks; the server job ran the full suite and boot smoke, and the mobile job ran `expo export`. |
| **Docs** | `SECURITY_DEPENDENCY_DECISIONS.md` adds D-12 and branch evidence rows 23–24; this entry and Current position record the drafts. No dependency, lockfile, runtime or provider state changed on `main`. |
| **Not done** | Not merged. D-10 remains in force; alerts #18/#19 stay open. No Render deploy, EAS build or OTA was spent. |

---

## 2026-11-07 — Invariant-register guard restored to the server suite (#166)

| Item | Evidence |
| --- | --- |
| **Why** | The owner asked to reopen and merge #166, reversing the earlier superseded closure. The root `check-docs` guard remains the docs-only gate; this adds the same single-register rule to `npm run test:unit` and `npm test`. |
| **Rebase** | #166 was closed on 2026-11-07T07:28:53Z with its branch deleted. The head was restored from `refs/pull/166/head`, replayed onto `783daf3` as `03a7418bbd3e5ed69ca4d0384c72ce768e90d1f4`, and force-pushed with lease after the PR was reopened. |
| **Checks** | Run `42352706388` on `03a7418`: `server` pass (2m42s), `mobile` pass (1m24s), `secret-guard` pass (7s), `attribution-guard` pass (8s). Local: the new guard file passes **4/4**, ESLint clean, docs guard exit 0. |
| **Merge** | Squash-merged at `2026-11-07T07:49:57Z` as `ebafae31d77f7931a05ed0ba7e15b367eacb48d1`. |
| **Deploy** | Render redeployed because `server/` changed. `GET /api/health` returned 200 with `status: ok`, `db: connected`, `environment: production`, commit `ebafae3`, and **0** server errors. The runtime is unchanged. |
| **Docs** | The runbook Production row moved from `c99760d` to `ebafae3`; Current position names the merge. Earlier entries were not rewritten; this entry supersedes the #165 rationale only as to the server-suite copy. |
| **Not done** | No dependency, provider, mobile build, OTA or application-code change. Phone verification of the AI behavior and the 60 s research-budget check remain open. |

---

## 2026-11-07 — Dependabot #132 closed as superseded by #162

| Item | Evidence |
| --- | --- |
| **Why** | The 2026-11-06 entries still said Dependabot #132 "remains green but behind" and that #162 "remains open". Both statements are now stale. |
| **#132** | `build(deps): bump the server-minor-and-patch group in /server with 2 updates` — state **CLOSED**, closed at `2026-11-06T21:18:19Z`, `mergedAt: null`, head `a4813f5`. It was not rebased or merged. |
| **Replacement** | #162 (`chore(deps): bump the server-minor-and-patch group across 1 directory with 4 updates`) merged at `2026-11-07T06:31:42Z` as `e18264ec95cdf5c0e41230eff976a0122a9bf4c3`. It is the refreshed group that supersedes #132. |
| **Recorded** | This entry is additive; the 2026-11-06 entries were not rewritten. No dependency, lockfile, runtime, deploy or pull-request state changed. |

---

## 2026-11-07 — Dependency record re-measured under the new cadence

| Item | Evidence |
| --- | --- |
| **Why** | The first review under the living-reference cadence checked every open advisory against the current trees and the published consumer ranges. |
| **Measured** | `server/` **15** entries, 2 advisories (0 high); `mobile/` **35** entries, 3 advisories (0 high, 1 low) — unchanged. `glob@14.0.4` and `minimatch@11.0.5` are the newest patches, but no installed consumer admits them. `rimraf@6.1.4` now declares `glob ^14.0.3`, yet `google-gax@5.0.8` and `gaxios@7.1.3` still declare `rimraf ^5.0.1`; `@google-cloud/firestore@9.4.0` still declares `firestore-api ^0.2.0`, which cannot reach the latest `0.7.1` (`google-gax ^6`). |
| **Updated** | `SECURITY_DEPENDENCY_DECISIONS.md`: gate 6 now requires a widening parent to be admitted by the installed chain, gate 7 names the current minimatch ranges, and evidence row 22 records the registry measurement. The review date remains 2026-11-07, the adoption date. |
| **Not done** | No dependency, lockfile, runtime, mobile build, OTA or deploy change. D-10 remains accepted; no override and no `npm audit fix`. |

---

## 2026-11-07 — Review-cadence guard and rate-limit reset test merged

| Item | Evidence |
| --- | --- |
| **Why** | Two guard gaps: the ten living reference documents had no review clock, and no test proved `skipSuccessfulRequests` survives a rate-limit window reset on the bucket a success cannot clear. |
| **Added** | `scripts/check-docs.mjs` parses the `### Review cadence` table in `docs/README.md` §2 and fails on a missing, duplicate, malformed or overdue row; nine documents use a 90-day cadence and `SECURITY_DEPENDENCY_DECISIONS.md` uses 30 days, with every clock starting at the 2026-11-07 adoption date. The auth suite adds a DB-backed window-reset test on the per-IP bucket. |
| **Merge** | PR #168 head `d901a2a28216fd69655e63fd33a52859b0fc713a` passed all four required checks in run `42350783903` (`server` 2m13s, `mobile` 1m40s, `secret-guard` 9s, `attribution-guard` 9s), then squash-merged at `2026-11-07T07:22:01Z` as `c99760d5bee9fe1ef0a60da59ff2f461e9bf4f6f`. |
| **Deploy** | Render redeployed because `server/test/` changed. `GET /api/health` returned 200 with `status: ok`, `db: connected`, `environment: production`, commit `c99760d`, and **0** server errors. The runtime is unchanged. |
| **Docs** | The runbook Production row moved from `e18264e` to `c99760d`; the log's Current position names the merge and its verification. The earlier entries were not rewritten. |
| **Not done** | No runtime, dependency, provider, mobile build or OTA change. Phone verification of the AI behavior and the 60 s research-budget check remain open. |

---

## 2026-11-07 — PR #165 merge commit and final CI run recorded

| Item | Evidence |
| --- | --- |
| **Why** | The PR #165 entry records the code-commit run `42345889077` but not the squash-merge commit or the final head's CI run, so the delivery was only half-linked to its evidence. |
| **Merge** | PR #165 (`docs: make the documentation map a checked workflow`) was squash-merged at `2026-11-07T06:17:42Z` as `d31362009dda17f598ffa018c818aad4900214d1`. Its final head was `5941956bf47b27a777c1fb601bfa4f3c17994fe9`. |
| **Final CI** | Run [`42346155717`](https://github.com/nreffejzxc/inventory-ai/actions/runs/42346155717), event `pull_request`, completed **success** on `5941956`: `server` pass (2m27s), `mobile` pass (1m14s), `secret-guard` pass (8s), `attribution-guard` pass (9s). |
| **Recorded** | This entry is additive; the earlier #165 entry and its `0f8472a`/`42345889077` evidence were not rewritten. Current position now names the merge commit and final run. |
| **Not done** | No code, runtime, dependency, provider, mobile or deployment change. The docs-only merge does not trigger Render. |

---

## 2026-11-07 — Production anchor corrected after the dependency merge

| Item | Evidence |
| --- | --- |
| **Why** | PR #162 merged after the runbook and the log's Current position were written; both still named `98a4282` while production had moved to `e18264e`. |
| **Merge** | PR #162 was rebased onto `d313620`; its head `a5babbe` passed all four required checks; squash-merged as `e18264ec95cdf5c0e41230eff976a0122a9bf4c3` at 2026-11-07T06:31:42Z. |
| **Deploy** | Render deployed the merge. `GET /api/health` returned 200 with `status: ok`, `db: connected`, `environment: production`, commit `e18264e`, and no 5xx/server errors. |
| **Docs** | The runbook Production row and the log's Current position/Just verified now name `e18264e`; historical entries were not rewritten. |
| **Not done** | No account, credential, access, history, mobile build or OTA change. |

---

## 2026-11-07 — Documentation map, guard and close-out workflow

| Item | Evidence |
| --- | --- |
| **Why** | The active set had outgrown the map: `PHASE_HISTORY.md` stopped at AI-25 and still called release engineering "the last records", the dependency record carried counts from 2026-11-02, and the AI language review sheet was not indexed. Separately, the new invariant-register guard was sitting uncommitted under `server/`, where merging it would trigger a Render deploy for a documentation check. |
| **Audit** | The audit covered **124** Markdown files before this change. The four categories in `docs/README.md` are sound; no active document was removed. The historical folders (`evidence/`, `freebuff/`, `superpowers/`) remain frozen, and the roadmap/records stay append-only. |
| **Added** | A dependency-free root guard, `scripts/check-docs.mjs`, checks that all **27** active pages are linked from the map, that map links resolve, and that the auth checklist is the only invariant register. It runs in the required `server` CI job before `npm ci`, so a docs-only PR needs no database or server install. `scripts/check-repo-state.mjs` fetches `origin/main` and fails on a dirty, ahead or behind `main`. [`CONTRIBUTING.md`](../CONTRIBUTING.md) records the branch, documentation, check, PR and clean-close loop; the pull-request template asks for documentation impact and deployment scope. |
| **Corrected** | `PHASE_HISTORY.md` now reaches AI-84, names the current records (`§27HQ`–`§27HS`) and no longer calls release engineering the newest work. `SECURITY_DEPENDENCY_DECISIONS.md` was re-measured at **15** server and **35** mobile entries; the same three advisories remain, and the record explains that the totals count dependents. The AI language review sheet is now indexed. |
| **Verified** | `node scripts/check-docs.mjs` passes: 27 active documents indexed, 30 invariant rows, checklist-only. The existing documentation tests pass **27/27** (links, fact drift, section integrity, route inventory); `git diff --check` is clean. PR #165's code commit `0f8472a` passed all four required checks in run `42345889077`; this log-only follow-up is the final PR commit. |
| **Not done** | No runtime, server, mobile, dependency, provider or deployment change. The docs-only PR does not trigger Render. |

---

## 2026-11-07 — WIP backup audited and retired

| Item | Evidence |
| --- | --- |
| **Why** | `wip/backup-working-tree` was the last local-only non-`main` branch: one 2026-09-28 commit, `d94bec2`, preserved because its working-tree snapshot existed in no other commit. |
| **Audit** | The commit changed six files from `a7baa72`. Each was compared with the first `main` commit that later touched it; the WIP commit is not an ancestor of `main`. |
| **Preserved** | `mobile/eas.json` and `server/src/services/ai/providers/http.ts` match `main` blob-for-blob in `168487b` and `9a210e6`. The test diagnostics were committed in `9a210e6`, whose only changes from the WIP version were the AgentRouter→OpenRouter retargeting; the checklist and both Phase 18 plans were committed in reconciled form in `372db91` and `976c49c`. No unique content remained. |
| **Retired** | Deleted the local branch after confirming it had no remote-tracking ref or `refs/backup/*` copy. The open server Dependabot branch is now the only non-`main` remote branch. |
| **Verified** | Every change is accounted for; `main` remains `26656ab`, level with `origin/main`. No product code, test, build, deployment or provider setting changed. |

---

## 2026-11-07 — Account runbook reconciled with GitHub, Render and EAS

| Item | Evidence |
| --- | --- |
| **Why** | The runbook's provider snapshot was dated 2026-11-06, still said no Render GitHub App was installed, and did not record that EAS is already controlled by the target Gmail. |
| **GitHub** | `nreffejzxc/inventory-ai` is public; `main` is clean at `26656ab`; the owner is the only direct collaborator, with 0 pending invitations; branch protection, secret scanning, push protection and private vulnerability reporting match the table; GitHub settings show 2FA still disabled and the primary email is `jefferndullamalinaozxc@gmail.com`; `scripts/audit-access.mjs` reports no policy violations. |
| **Render** | `ai-inventory` is live at `https://ai-inventory-l1mi.onrender.com`; source `nreffejzxc/inventory-ai`, branch `main`, root `server`; Auto-Deploy is **On Commit** but scoped to `server/`, so the docs-only merges after `98a4282` did not redeploy; the Render GitHub App is installed; `/api/health` returns 200, `status: ok`, `db: connected`, commit `98a4282`. |
| **EAS** | `eas project:info` resolves `@jeffernqwes-team/inventory-ai` at `607eca05-1175-43ed-86a0-1829e91c9531`; `eas whoami` is `jeffernqwe` (`jeffernmalinaoqwe@gmail.com`), the paused target, so EAS is already under that account while GitHub and Render are not. |
| **Correction** | The runbook now scopes auto-deploy, records the installed Render GitHub App, states the EAS account split, and updates the verification date. |
| **Verified** | Documentation guards **39/39**; `git diff --check` clean; `node scripts/audit-access.mjs` exited 0. No account, permission, deployment, build or OTA change. |
| **Not done** | No provider setting was changed. EAS ownership remains a decision for the owner. |

---

## 2026-11-06 — Auth architecture and checklist now own one copy of each rule

| Item | Evidence |
| --- | --- |
| **Why** | The architecture repeated the checklist's invariant register and implementation-status table; the checklist repeated the architecture's identity/session model and failure classification. A rule could be changed in one file and left stale in the other. |
| **Architecture** | `AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md` **287 → 266** lines. §11 now points to the checklist's single invariant register (30 unique rows); §12 points to checklist control status, decisions and gates. The duplicate 15-item invariant list and 11-row status table are gone. |
| **Checklist** | `AUTH_SECURITY_MASTER_CHECKLIST.md` **216 → 194** lines. §2 now points to architecture §§1–10 instead of repeating the model and failure table. I-25…I-30 add the six architecture invariants the register did not already carry: revoked credential, unverified identity, raw errors, retry timing, transient preservation and one mechanism for every role. |
| **Ownership map** | `docs/README.md` now sends auth design/session/recovery changes to the architecture and invariant/control/decision/gate changes to the checklist. |
| **Verified** | **30** invariants, all unique; no numbered invariant list remains in the architecture; documentation guards **39/39** pass; `git diff --check` clean. |
| **Not done** | No code, test or configuration change; no deployment. |

---

## 2026-11-06 — Guides 11 and 13 keep commands and refusals, not repeated proof

| Item | Evidence |
| --- | --- |
| **Why** | Both guides restated the database-first/identity-second rule and phrase mechanics that Guide 11 owns. Guide 11 repeated the witness and re-count proof in its verification section; Guide 13 repeated the self-service deletion explanation and split one boundary statement across three bullets. |
| **Guide 11** | `11-deleting-development.md` **234 → 218** lines. Removed the duplicate per-account proof, the witness restatement, the repeated fixture-rule paragraph and the long order explanation. All **21** command lines and **13** refusal rows remain. |
| **Guide 13** | `13-firebase-identities.md` **244 → 235** lines. Points phrase mechanics to Guide 11, condenses the role-cleanup and Profile warning, and folds the no-command boundary into one paragraph. All **7** command lines and **9** refusal rows remain. |
| **Verified** | Documentation guards **39/39** pass; command lists and refusal rows compare identical to `HEAD`; `git diff --check` clean. No code, test or configuration change. |
| **Not done** | No data, identity, credential or deployment change. |

---

## 2026-11-06 — Auth and account-migration docs reduced to current decisions

| Item | Evidence |
| --- | --- |
| **Why** | The account runbook still carried the full paused handover procedure, restored-account history and old definition of done; the auth checklist still carried a historical section map and separate resolved-decision rows. A reader had to separate current rules from procedure that no longer applies. |
| **Account runbook** | `ACCOUNT_MIGRATION_RUNBOOK.md` **571 → 136** lines. Keeps the current owner and repository, the pause decision, the single-email rule, hard rules, provider anchors, read-only verification, approval gates and current open items. Removes the per-provider transfer recipes, the restoration narrative, the paused completion checklist and the provider source list. |
| **Auth checklist** | `AUTH_SECURITY_MASTER_CHECKLIST.md` **239 → 216** lines. Removes the old-section map; folds resolved O-2/O-4/O-7/O-9 into one line while keeping open decisions; removes the paused `auth:import` migration gate; drops the superseded 2026-10-26 protected-path note. All 24 invariants, control status, remaining gates, production posture and protected hashes stay. |
| **Index** | `docs/README.md` now describes the runbook as current owner state, the paused decision, anchors, checks and gates, not a handover plan. |
| **Verified** | Documentation guards **39/39** pass; `git diff --check` clean. No code, test or configuration change. |
| **Not done** | No account, credential, repository-permission or history change; no deployment. A docs-only merge does not redeploy the server. |

---

## 2026-11-06 — Google Sign-In routine updates blocked at the P-2 native pin

| Item | Evidence |
| --- | --- |
| **Why** | Dependabot #133 proposed `@react-native-google-signin/google-signin` 16.1.5 → 16.2.0. P-2 (FB-D-125) freezes 16.1.5 and `phase1-rnfirebase-foundation.test.ts` rejects the move, so the PR could never be green and contradicted the dependency policy's normal queue. |
| **Config** | `.github/dependabot.yml` now lists the package in the `/mobile` version-update ignore rules, with the native-upgrade reason. Security updates remain outside the version-update ignore. |
| **PR** | #133 closed as a routine-update conflict; no dependency, lockfile, test, app or native change. |
| **Verified** | Documentation guards **39/39**; `git diff --check`; the focused Expo pin test passes; Dependabot YAML parses. |
| **Not done** | No mobile build, OTA, device verification or deployment. `16.1.5` remains installed. Dependabot #132 was closed by the refresh that opened #162; #162 remains open, and merging it would deploy the server. |

---

## 2026-11-06 — Documentation queue merged and merged branches retired

| Item | Evidence |
| --- | --- |
| **Why** | The three documentation PRs were green but each edited the shared log block, and merged topic branches remained locally and on `origin`. |
| **Merged** | #156 `5021636` (AI-50–AI-84 register), #157 `dffa2da` (guide phrase and measurement trim), #158 `016326b` (auth invariant dedupe), and #159 `46397f9` (summary correction). The log conflicts kept every entry and the combined maintenance summary. |
| **Repository** | 13 pre-existing merged local branches and 14 merged remote branches were retired after their PRs were confirmed; the #159 branch was deleted on merge. `wip/backup-working-tree` was kept; at that point the only other remote refs were the two Dependabot branches. |
| **Verified** | PRs #156–#159 passed `server`, `mobile`, `secret-guard` and `attribution-guard`; post-merge `main` CI `42291758396` passed all four jobs on `46397f9`; documentation guards **39/39**; `git diff --check` clean. |
| **Not done** | No product code, prompt, test or deployment change in this queue. Dependabot #132 remains green but behind; #133 is resolved separately in the newer entry. |

---

## 2026-11-06 — Auth invariants narrowed to one owner each

| Item | Evidence |
| --- | --- |
| **Why** | PR #155 made checklist §1 the single register, but I-5 still repeated I-4's business/role/status rule, I-14 repeated I-7's email rule, and architecture §8 repeated the checklist's dead `assertBusinessAccess` note. |
| **Consolidated** | I-4 owns server-derived request identity; I-5 now covers Firebase-linkage choice only. I-14 no longer restates the email rule. Architecture §8 points to I-19 instead of repeating the exception. |
| **Unchanged** | All 30 invariant IDs, control status, decisions, gates, production posture and protected paths. |
| **Verified** | Documentation guards **39/39**; `git diff --check` clean. |
| **Not done** | No code, test, prompt, configuration or deployment change. |

---

## 2026-11-06 — Guides 9, 11, 12 and 13 stop repeating phrases and dated measurements

| Item | Evidence |
| --- | --- |
| **Why** | Guides 9, 11 and 12 repeated command-to-confirmation-phrase tables that Guide 10 already owns as the one phrase and safety matrix. Guides 9, 12 and 13 also carried dated measurements that no longer help an operator. |
| **Phrase tables** | Guide 9 **481 → 467** lines, Guide 11 **218 → 207**, Guide 12 **278 → 260**. Each now points to Guide 10's [phrase and safety matrix](guides/10-seeding-production.md#phrase-and-safety-matrix); the command tables, code blocks and refusal rows stay. Guide 11's refusal row points at the same matrix instead of “the table above”. |
| **Guide 12 measurements** | Removed the 2026-10-25 80,006-document result and the 2026-10-27 index-space figures. Kept the rule that a delete frees documents but not index allocation, the `dropIndexes()` / `syncIndexes()` rebuild and `audit:indexes`. |
| **Guide 13 measurement** | Removed the 2026-10-26 stale-uid measurement; the both-link check and the refusal table stay. |
| **Guide 10** | Its matrix footer now names Guide 11 for development cleanup, so the one table points at the right owner. |
| **Verified** | Documentation guards **39/39**; `git diff --check` clean. No code, test, prompt, configuration or deployment change. |
| **Not done** | No deployment; a docs-only merge does not redeploy the server. |

---

## 2026-11-06 — AI-50–AI-84 itemised in one increment register

| Item | Evidence |
| --- | --- |
| **Why** | §27HQ records the AI-48–AI-84 delivery as one change, and §27HR records its merge; neither maps each AI-50–AI-84 number to the failure it closed or the test/source guard that keeps it closed. |
| **Recorded** | Roadmap §27HS: 35 increments in five groups, each with its measured symptom, change and pin. Record count 224 → 225; `CLAUDE.md` index updated. |
| **Boundary** | Documentation only: no server, mobile, prompt, test or deployment change. It records work already merged in `98a4282`; PR #151 remains the code review. |
| **Verified** | Documentation guards **39/39**; `git diff --check` clean. No server or mobile suite was re-run; the merge counts remain those in §27HQ/§27HR. |
| **Not done** | No EAS build, OTA, phone observation or research-budget measurement; those limits remain as §27HR states. |
| **Review** | The docs-only PR is the review gate for this register. |

---

## 2026-11-06 — AI-48–AI-84 merged and deployed

| Item | Evidence |
| --- | --- |
| **Merged** | PR #151 squash-merged as `98a4282`; 90 files, 12,543 insertions and 376 deletions. |
| **CI** | The PR's four required checks passed; the post-merge `main` CI run `42277471424` also passed all four jobs. |
| **Deployed** | Production `/api/health` reports `commit: 98a4282`, `status: ok`, `db: connected` (2026-11-06T19:16:04Z). |
| **Not done** | No EAS build, OTA or phone observation; the 60 s research budget and the phone behavior are still unverified. |
| **Recorded** | Roadmap §27HR; record count 223 → 224; `CLAUDE.md` index updated. |

---

## 2026-11-06 — AI-48–AI-84 recorded and delivered for review

| Item | Evidence |
| --- | --- |
| **Why** | The AI work existed only as uncommitted files; the log still described AI-49 as local, and the roadmap stopped at §27HP. A reviewer could not tell what the branch changed or what had been measured. |
| **Committed** | 88 files on `wip/ai-hardening-2026-11-06`, commit `da2ea80`. The change covers recorded specifications and currency, grounded answer completion, scoped stock/value/history reads, keyless research fallbacks, dead-stock routing, revenue qualification, and the member-language policy; the mobile branch carries the matching markdown, streaming, price and specification surfaces. |
| **Tests** | Server unit **1,832 pass, 0 fail, 61 skipped**; mobile **101 suites / 1,203 tests**; documentation guards **39/39**; `git diff --check` clean. CI on PR #151 at `da2ea80`: `server`, `mobile`, `secret-guard` and `attribution-guard` all pass. |
| **Documented** | Roadmap §27HQ; record count 222 → 223; `CLAUDE.md` index updated. PR [#151](https://github.com/nreffejzxc/inventory-ai/pull/151) is the review gate. |
| **Not done** | No deployment, EAS build, OTA or phone observation of this branch in this session. This entry records the branch, not a production result. |

---

## 2026-11-06 — Data guides keep the commands, not the repeated proof

| Item | Evidence |
| --- | --- |
| **Why** | Guide 9 printed three near-identical `seed:accounts` examples and a preview table whose rows repeated each command's section. Guide 12 restated Guide 11's verification reasoning and carried a dated per-collection cleanup measurement. |
| **Development seeding** | `9-seeding-development.md` **512 → 481** lines. One mixed `seed:accounts` preview replaces three repeated examples; the dry-run section now states the one distinction that matters — which previews read, which only plan. Every command and safety rule remains. |
| **Production deletion** | `12-deleting-production.md` **302 → 278** lines. The verification section keeps the read-back command and exit meanings, points to Guide 11 for the shared reasoning, and retains the witness check. The 2026-10-25 cleanup measurement is one line; the index-space measurements stay because Guide 12 owns them. |
| **Verified** | Documentation guards **39/39** pass; `git diff --check` clean. No code, test or configuration change. |
| **Not done** | No commit, push, deployment or production change. |

---

## 2026-11-06 — Wireless and production-seeding guides trimmed to current procedure

| Item | Evidence |
| --- | --- |
| **Why** | Guide 15 repeated its manual procedure in a "short version" and carried a machine-specific snapshot table and dated timings. Guide 10 repeated Guide 9's verifier semantics and printed a verification example whose sizes (1,000 each) did not match the seed example (1,000 / 2,000 / 3,000). |
| **Wireless guide** | `15-wireless-phone-session.md` **365 → 291** lines. Kept the one-command path, manual fallback, tunnel explanation, verification, stop behavior and wireless-specific failures. Removed the snapshot table, dated timings/excerpts and the duplicated short version. |
| **Production guide** | `10-seeding-production.md` **491 → 434** lines. Verification now shows the matching 1,000 / 2,000 / 3,000 addresses and points to Guide 9 for output and code-mode semantics; the role-fixture check keeps its production-only `--signin` reason. The dated cluster measurements are replaced by the shared-limit warning and a pointer to Guide 12. |
| **Verified** | Documentation guards **39/39** pass; `git diff --check` clean. No code, test or configuration change. |
| **Not done** | No commit, push, deployment or production change. |

---

## 2026-11-06 — OTA guide and account runbook shortened to current decisions

| Item | Evidence |
| --- | --- |
| **Why** | Both documents carried long dated snapshots that the log and roadmap already own: the OTA guide listed old update groups and build IDs, and the runbook repeated the history-rewrite measurement. A reader had to separate current rules from history to act. |
| **OTA guide** | `7-over-the-air-updates.md` **541 → 505** lines. The dated live-state table, the full paid-plan comparison, the evidence table and the historical build-record list are replaced by the current constraint, the code-signing decision, and pointers to the evidence directory and roadmap. Every command, release step, troubleshooting row and security rule remains. |
| **Account runbook** | `ACCOUNT_MIGRATION_RUNBOOK.md` **655 → 571** lines. §2.1's 17-commit narrative is now a six-row result table that points to the detailed log and roadmap records; the current state, hard rules, provider runbooks, approval gates and definition of done are unchanged. |
| **Verified** | Documentation guards **39/39** pass; `git diff --check` clean. No code, test or configuration change. |
| **Not done** | No commit, push, deployment or production change. The frozen `freebuff/` provenance trail and the dated roadmap records were left intact. |

---

## 2026-11-06 — Root workspace cleaned of capture and backup debris

| Item | Evidence |
| --- | --- |
| **Why** | Device runs and history rewrites had left screenshots, logs, XML dumps, APKs and scratch checkouts in the project root; none were referenced by the application or its documentation. |
| **Removed** | 183 ignored `.tmp-*` files (logs, screenshots, XML, HTML, three APKs), 19 untracked `phone-*.png` screenshots, two clean scratch worktrees, five temporary backup directories, `.scratch/`, `.cloud-attachments/` and `logs/`. |
| **Preserved** | Every commit tip the backup bundles held: `git show-ref` still lists **37** `refs/backup/*` refs. `.tmp-demo-tenant/password` is retained because the log cites it as the generated demo-account credential; it is one hidden 1 KB file, not a capture artifact. |
| **Result** | Workspace **2.6 GB → 1.5 GB**; `git worktree list` names only the main checkout; the 126 modified/untracked entries were unchanged by the cleanup. |
| **Not done** | No commit, push, deployment or source change. Older log entries that name the removed bundle paths remain as written; this entry records why those paths are gone. |

---

## 2026-11-06 — Documentation trimmed to the questions each document owns

| Item | Evidence |
| --- | --- |
| **Why** | A second pass found duplication, not gaps. The phone reference re-taught Guides 2 and 15, and the specification still carried its original fifteen-section build plan — including claims that contradicted shipped behaviour. |
| **Removed** | `DEVELOPING_ON_A_PHYSICAL_DEVICE.md` §§1–3 and §9 (install, dev build, stack start, routine) are taught in Guide 2; §10 is now a pointer to Guide 15; eight troubleshooting rows Guide 2 owns were removed. `SYSTEM_SPECIFICATION.md` §§41–55 retired: generic test lists, git strategy, proposed document types, V1 screen and flow sketches, scope summary, the V2–V4 wish list, cost control, deployment and store boilerplate, observability, backup, acceptance criteria and the phase sequence. |
| **Kept** | The authenticated walkthrough (§7), the failure table (§8), the headless-harness traps (§9b), the measured wireless note (§10), and every rule above §41. Section numbers stay stable so dated roadmap citations resolve; the retirement note names §44 and §48 for readers following old references. |
| **Maintenance rule** | `docs/README.md` now maps each kind of change to the one document that owns it, so an edit lands in the specification, a task guide, a dated decision or the log — not in all four. |
| **Verified** | Device reference **563 → 394** lines; specification **3,226 → 2,704**. The six documentation guards pass **39/39**: links, data-guide commands, fact drift, section integrity, route inventory and issue records. `git diff --check` clean. |
| **Not done** | No commit, push, deployment or production change. The historical records (`DEVELOPMENT_ROADMAP.md`, `freebuff/`, `evidence/`) were not rewritten; the frozen Freebuff audit trail and the closed GitHub-support record were kept as provenance. |
| **Next** | Keep §56 and §57 as the only planning principles; record a new decision in the roadmap rather than restoring a removed section. |

---

## 2026-11-06 — Documentation consolidated around the reader's task

| Item | Evidence |
| --- | --- |
| **Why** | The active guide set had two copies of the phone-session workflow and a 1,488-line command runbook that repeated Guides 9–13. The first check also exposed a stale mobile-version claim and evidence links written under the wrong root. |
| **What changed** | Guide 3's USB mirroring is now Step 10 of Guide 2 and Guide 3 is retired. Guide 14 is retired; Guides 9–13 keep the data rules and complete invocations, Guide 6 keeps backup/restore and the command index, and the duplicated test was removed. Indexes, `CLAUDE.md`'s `1.0.2` version, the spec's tree/shipped distinction, the CI summary and the README dependency wording were corrected. Evidence links and the CI repository-visibility comment were fixed. |
| **Guard added** | [`docs-links.test.mjs`](../server/test/docs-links.test.mjs) resolves every relative Markdown path under the root/docs tree and is registered in the pure-unit list. It skips temp clones and dependencies; it does not validate anchors or HTTP targets. |
| **Verified** | `node --test` on the link, data-guide, fact-drift, section-integrity, route-inventory and issue-record guards: **39 passed, 0 failed**. `node --check` and ESLint on the changed test files: clean. `git diff --check`: clean. |
| **Not done** | No commit, push, deployment, EAS build, OTA or production change. The full database suite and GitHub Actions were not run from this machine. |
| **Next** | Let CI run the link guard; keep historical roadmap/evidence records append-only and link-checked. |

---

## 2026-11-04 — Market prices from cited pages, and a faster research fan-out

| Item | Evidence |
| --- | --- |
| **Why** | AI-47 could research quality but had no price path. A model-written price is unverifiable; Shopee returned an anti-bot shell, Lazada JSON-LD carried no price, and Amazon’s target price block was empty. |
| **What shipped** | Read-only **researchMarketPrices**: one to three tenant-owned product ids, one OpenRouter web-plugin request per product (two at a time), exact price strings from cited page text only, brand + model token required, up to five listings per product and twelve total, with marketplace, URL, snippet and retrieval time. Prompt rules 23–24 keep recorded prices separate and handle price-threshold/multi-kind questions. Research fan-out is bounded at three brand groups; price subjects at two. |
| **Tests** | AI-49 **13 unit + 2 DB**; AI-47 **13 unit + 3 DB**; focused docs/AI-49 checks **30 pass / 1 skip**; server `tsc` and ESLint clean. Full unit suite **1,676 pass, 0 fail, 60 skipped** (1,736 tests). |
| **Live** | Disposable 14-product/22-row tenant, process-local Nemotron Ultra, 3,000 tokens and 120 s: Q1 23.1 s, Q2 26.3 s, Q3 60.7 s, Q4 59.8 s, Q5 76.3 s, Q6 49.1 s. Q4 cited Keychron PH ₱6,000, Game One ₱5,895, PriceMe ₱5,195–₱5,895, iTech ₱1,995–₱2,369 and Bermor ₱1,995–₱2,350, and stated no verified Shopee/Lazada/Amazon price. Q6 called its evidence professional-review snippets, not owner reviews. |
| **Cost audit** | The signed-in OpenRouter Logs view showed 31 generations in 24 h, all on free models; **15** rows cost **$0.007 each ($0.105)**, the paid web-search plugin, while every other row cost $0.00. `AI_ALLOW_PAID_WEB_SEARCH` now defaults false; both research tools use the keyless free path, and a live free price lookup found Keychron PH at **₱6,000.00** for the K8 Pro. The test harnesses also refuse non-`:free` models without approval. |
| **Remaining** | A second Q5 run spent six tool rounds and hit 120 s; broad value questions are not stable. The 60 s/1,200-token default cannot fit these research turns. Product has no currency field; Q1/Q4 inferred ₱ while Q5 omitted it. No direct marketplace price was verified. |
| **Not done** | No commit, deploy, OTA publication or production config change. |
| **Follow-up** | Four brand groups and three price products now run concurrently; the price result returns only source titles/URLs. Q4 after trim **47.5 s** (36.2 s provider, 11,001 input tokens); Q3 **60.0 s** with ultra research and **67.1 s** with default liquid research (56.9 s final generation). Phone: installed preview build lacks the new JS; Expo Go is blocked by native Firebase. |
| **Record** | Roadmap **§27HP**; indexed in `CLAUDE.md`; record count **221 → 222**. Evidence: [`docs/evidence/ai49-market-price-research-2026-11-04/`](evidence/ai49-market-price-research-2026-11-04/README.md). |

---

## 2026-11-04 — Recorded specifications, and a real seed catalogue

| Item | Evidence |
| --- | --- |
| **Why** | The assistant had no specification field, and the seeders wrote “Demo Coffee Beans 1kg” or “Premium Kettle 10001” with “Seeded row N” descriptions. A comparison could not be grounded in recorded facts. |
| **What shipped** | Optional `Product.specifications` (max 1,000), validated and carried through create/get/update; `findProducts` searches it and `getProduct` returns it in full; prompt rules 16/19/22 and the research prompt use it as recorded data. A shared 14-product catalogue (12 brands, four categories) now backs both demo and bulk seeders, with manufacturer/support sources and no placeholder names. Mobile form/detail support and a release note were added. |
| **Tests** | AI-48 **4 unit + 3 DB**; SEED-1 **2 unit + 1 DB**; AI-47 **12 unit + 3 DB**; DEMO-1 **22/22**; server and mobile `tsc`/ESLint clean. The full unit suite is **1,650 pass, 0 fail, 58 skipped** after fixing the issue-record guard, which had been scanning git-ignored local artifacts (a stale `.tmp-*` copy of the suite) and reporting their identifiers as citations. |
| **Live trial** | A disposable development tenant (14 products, 22 stock rows) was asked a keyboard comparison and a reliability/research recommendation. The configured `nvidia/nemotron-3.5-lightning:free` primary timed out at 60 s. The configured fallback `nvidia/nemotron-3-ultra-550b-a55b:free`, used as a process-local primary with an evaluation-only 3,000-token output budget and 120 s deadline, completed both: the comparison in **30.5 s** (`findProducts`, 1,102 output tokens) with the recorded RK61/K8 Pro layout, switch, battery and stock facts, an explicit “not recorded” for missing RK61 details, and a recommendation limited to the recorded small-desk case; research in **84.8 s** (`findProducts` + `researchInventoryProducts`, 2,045 output tokens) with four stocked keyboards, recorded facts kept separate from web snippets, the URLs the tool returned, an explicit “no snippets” for Keychron/ASUS, and a K8 Pro office recommendation grounded in recorded facts. At the default 60 s/1,200 tokens the research turn would not fit; no production config was changed. |
| **Not done** | No commit, deploy, OTA publication or phone observation. The production model/config was not changed; the evaluation override was process-local. |
| **Record** | Roadmap **§27HO**; indexed in `CLAUDE.md`; record count **220 → 221**. Evidence: [`docs/evidence/ai48-product-specifications-2026-11-04/`](evidence/ai48-product-specifications-2026-11-04/README.md). |

---

## 2026-11-04 — Research the web, recommend only what we stock

| Item | Evidence |
| --- | --- |
| **Why** | Product names and recorded prices cannot answer a reliability or value question, and a free-text web search would let an outside brand into a recommendation. |
| **What shipped** | The 16th read-only tool, `researchInventoryProducts`, takes up to eight product IDs, resolves them inside the session's business and searches each recorded brand separately through OpenRouter's web plugin. Findings are filtered back to the exact recorded subjects; no valid public citation means no research. A keyless DuckDuckGo HTML fallback supplies bounded titles, snippets and URLs when the free model is refused. Prompt rule 21 keeps recommendations inside the inventory and requires the source links. |
| **Live failure** | On preview OTA `1ac39b80` / `178cbe6`, the phone answered the keyboard-brand question with inventory-only ROG, RAK Gears and Royal Kludge findings, but named publications without URLs and left Royal Kludge unsourced. The last screenshot still showed the old **Research inventory products** label; the OTA carries **Web research**. |
| **Fix** | PR #147 appends every source URL the answer omits, once, including in the streamed suffix, and retries an empty fallback query once with the recorded brand alone. |
| **Tests** | AI-47 **12 unit + 3 DB**; recorded-names-only request, per-brand search, citation requirement, public URL parsing, snippet retention, append-once and the read-only cross-tenant refusals. Server `tsc` and ESLint clean. All four checks green on #145, #146 and #147. |
| **Production** | Health reports `f0eefb5`, database `connected`, **0** server errors. No EAS build; one preview OTA published. |
| **Phone** | The `178cbe6` run proves the inventory boundary and sourced snippets on the device, but not the URL list or new label. The final retest is blocked: on 2026-11-04 ADB and Windows USB enumerated no phone, and ADB mDNS was empty. |
| **Record** | Roadmap **§27HN**; indexed in `CLAUDE.md`; record count **219 → 220**. Evidence: [`docs/evidence/ai47-inventory-web-research-2026-11-04/`](evidence/ai47-inventory-web-research-2026-11-04/README.md). |

---

## 2026-11-03 — What the catalogue contains, in one read

| Item | Evidence |
| --- | --- |
| **Why** | The phone could say "no engine oils" honestly, but answering what the catalogue *does* contain took several category and brand reads. Brand rows also lacked the recorded descriptions and price range needed for a factual comparison. |
| **What shipped** | `getCatalogOverview` (15th read): total active products, per-category counts, distinct recorded brands, and how many products have a brand or description. `listBrands` now includes each sample's recorded description and a brand price range. Prompt rule 20 sends "what do we carry / how complete is our data" there; rule 18 uses the descriptions and price range for differences, never quality. |
| **Boundary** | The overview has no stock, price or quality data; `listBrands` still has no stock. Price range is the recorded selling price, not value; a count is not a quality ranking. Brand remains optional: no recorded brand is not no brand. |
| **Tests** | AI-46 **4/4** (2 unit + 2 DB), including category counts, brand/description coverage, price range and sample descriptions. AI-44 **7/7**, AI-45 **8/8**, phase06 **18/18**, AI-2/AI-18 guards, and the OpenRouter full-catalogue turn with all **15** tools. Server and mobile typecheck clean; mobile label suite **8/8**. |
| **CI** | The first full-suite run caught two integration mirrors: a stray prompt comma and the OpenRouter all-tools list missing the new read. Both were fixed; PR #141 merged as **`96bc659`** with all four checks green. |
| **Production** | Health reports `96bc659`, database `connected`, **0** server errors. Preview OTA `12c6435d` is published. |
| **Phone** | **Not run.** After the runner restart, `adb devices` was empty and Windows did not enumerate the phone; scrcpy was not running. No screenshot or UI claim is made. The OTA is ready for the next connected test. |
| **Record** | Roadmap **§27HM**; indexed in `CLAUDE.md`; record count **218 → 219**. Evidence: [`docs/evidence/ai46-catalog-overview-2026-11-03/`](evidence/ai46-catalog-overview-2026-11-03/README.md). |

---

## 2026-11-03 — A natural product question finishes

| Item | Evidence |
| --- | --- |
| **Why** | The owner wants everyday questions — *"Do we have engine oils suitable for cars and motorcycles? Recommend the best brands"* — answered without exact product names, from real inventory data. |
| **What shipped** | `findProducts` accepts several comma-separated everyday terms and searches name, recorded brand, recorded description, SKU and barcode; it returns stock and supports exact category and in-stock filters. Prompt rules 17 and 19 send use/task/kind questions there before absence and forbid a quality ranking without recorded evidence. |
| **First phone attempt failed** | On `aae32ea` the model called `findProducts`, then `listCategories`, then repeated one-word product searches and exhausted the six-step budget: *"I could not finish that request within the allowed number of steps."* The data was right; the turn never delivered it. [Screenshot](evidence/ai45-natural-search-2026-11-03/first-loop-failure.png). |
| **Fix** | PR #139: a no-match `findProducts` result carries the ACTIVE categories and an explicit stop instruction; rules 17 and 19 say the no-match result is terminal. No iteration cap was raised. |
| **Phone retest** | On `e1af99c`, the same question answered: searched *engine oil* and *motor oil*, no matching products, listed **Personal Care, Household, Snacks, Beverages**, and refused to recommend brands or report stock for a product type it does not hold. Provenance **Product discovery**. [Screenshot](evidence/ai45-natural-search-2026-11-03/natural-answer.png). |
| **Tests** | AI-45 **8/8** (3 unit + 5 DB: synonym, description-only match, multi-term/in-stock, no-match categories + guidance, category filter). AI-43 and AI-2 guards pass; AI-18 page guard passes; server `tsc` clean. All four checks green on #138 and #139. |
| **Production** | PR #138 merged as `aae32ea`; PR #139 as `e1af99c`. Health reports `e1af99c`, database `connected`, **0** server errors. Preview OTA `5d89b55b`. |
| **Boundary** | This tenant has 1,001 products, no brands, and no automotive/electronics/construction categories. The phone proves honest absence; the positive path is DB-tested. Recommendations compare only recorded brand, description, price, unit and stock. |
| **Record** | Roadmap **§27HL**; indexed in `CLAUDE.md`; record count **217 → 218**. Evidence: [`docs/evidence/ai45-natural-search-2026-11-03/`](evidence/ai45-natural-search-2026-11-03/README.md). |

---

## 2026-11-03 — Recorded brands, and the question they answer

### Completed and verified

| Item | Evidence |
| --- | --- |
| Why | AI-43 could only say the catalogue had no brand field. The next request asked for brand checking and recommendations; a prompt cannot invent a field, so this is the schema/API/mobile change §27HJ deferred. |
| Change | Product gains an optional `brand` (trimmed, max 80) through the model, DTO, create/update API, mobile form, detail and list. Product search `q` matches brand. New read-only `listBrands` aggregates ACTIVE products by brand with product count, categories and three sample names; optional exact category and brand text; stock is deliberately a separate read. Prompt rules 16 and 18 treat brand as recorded data, distinguish `null` from "no such brand", and route brand questions to `listBrands`. AI-43's grounding note now says brand is optional and a description is not a specification field. |
| Tests | `AI44-brand-lookup` **7/7** (2 unit + 5 DB): brand search, aggregation, category filter, no-match page, `getProduct` recorded/null brand. AI-43 **10/10**; AI-2 read-only guard passes; OpenRouter all-tools turn covers **13** tools. `tsc --noEmit`, ESLint, mobile typecheck and mobile lint clean. |
| Merged and deployed | PR #136, all four required checks green, merged as **`a99aed7`**. Production `/api/health` reports `a99aed7`, database `connected`, **0** server errors. |
| OTA | Preview update `ecff412c-1312-4901-9686-7cc8d397b7c7`, runtime `1.0.1`, commit `a99aed7`; `check-ota-publish --channel preview` was **ready** first. No build spent. |
| Phone | New chat: *"What brands do we carry?"* Answered *"No brands are currently recorded for the active products in your inventory — brand is an optional field…"*, provenance **Read: Brands**. Correct for a tenant with no brand values; the positive aggregation is DB-tested. Screenshot: [evidence](evidence/ai44-brand-lookup-2026-11-03/README.md). |
| Record | Roadmap §27HK; record count **216 → 217**; `CLAUDE.md` index updated. |

### Not completed

- The production tenant still has **no brand values**, so the phone proves the honest empty state, not a positive brand summary. The positive path is covered by the DB fixture and the UI field is shipped.
- `listBrands` does not report stock; the assistant must follow with `searchProducts`/`getProduct`/`getInventory`.
- The product list has no dedicated brand filter yet; search matches brand text.

### Next priority

- Record brands on the demo or real products, then re-ask the brand question on the phone to verify the positive answer. Keep the empty-state wording: *not recorded* is not *no such brand*.

---

## 2026-11-03 — A recommendation rests only on catalogue facts

### Completed and verified

| Item | Evidence |
| --- | --- |
| Baseline | On `1c1734b`, the phone answered the vehicle-repair, battery/charger and cleaning-brand questions honestly: no engine oil, only the four real categories, and brand names not stored. That was model compliance, not a boundary. |
| Gap | The product model has no brand, model, specification, rating or review field, and its names are adjective plus noun (**Ultra Detergent**, **Premium Battery**); `searchProducts` and `getProduct` also omitted `description`, the only free text that can record a brand or specification. |
| Change | Product rows now carry `description` — 160 characters in a list, full up to 500 in `getProduct` — and both tools attach a note: no separate brand/specification/rating field, recommend only returned products, never infer brand or quality from a name. Prompt rules 16–17 add the stock check, the honest gap statement, no outside brands, and the category-plus-words check for a kind-of-product question. |
| Tests | `AI43-recommendation-grounding` **10/10**; AI-42, AI-2, AI-16 and phase06 AI tools **45/45**; `tsc --noEmit` clean; ESLint clean on the changed source, test and runner. |
| Merged and deployed | PR #134, all four required checks green, merged as **`94ebe80`**. Production `/api/health` reports `94ebe80`, database `connected`, **0** server errors. |
| Phone retest | Against `94ebe80`: the vehicle-repairs question found no engine-oil or automotive-repair products and said the system stores no brand names, specifications or ratings; the cleaning question said *"Because brand data is not available, I cannot recommend specific effective or trusted brands from the catalogue"*; the detergent comparison named only the fields that exist. No invented brand or product. Screenshots: [evidence](evidence/ai43-recommendations-2026-11-03/README.md). |
| Ground truth | **Ultra Detergent 10990** is Household, box, ₱43.80, minimum 91 — exactly the fields the assistant quoted. |
| Record | Roadmap §27HJ; record count **215 → 216**; `CLAUDE.md` index updated. |

### Not completed

- The catalogue still has no brand or specification field, so this tenant cannot receive ranked brand recommendations from any assistant. The assistant now says so and uses a description when one carries a fact; adding the fields is a product-schema decision.
- Model compliance is not deterministic. One phone pass proves the boundary travels with the prompt and the rows; it does not prove every future answer.

### Next priority

- Decide whether the product catalog should record brand and specification fields. Until then, the honest gap statement is the correct answer, not a defect to be prompted away.

---

## 2026-11-02 — The transfer's direction, carried by the event itself

### Completed and verified

| Item | Evidence |
| --- | --- |
| Defect | After #128 deployed, a live answer counted the transfer once but said **From: Shop Front** and omitted the destination. The dashboard's activity row for the same movement shows **Main Warehouse → Shop Front**, 2 units at 2026-11-01 08:47 — so the direction was reversed, not merely unstated. A ledger leg has only its own location and before/after quantities. |
| Change | `getInventoryHistory` now classifies each TRANSFER leg with `direction` (`out` when the location lost stock, `in` when it gained) and folds a complete, directionally consistent pair into **one event** with explicit `from`, `to`, `reference`, `quantity`, product and time. A lone leg — location-filtered page, or a pair split by the page edge — stays a leg and keeps its `direction`. |
| Count | The logical total is `rows - transferRows + transferReferences` over the **whole filtered set**, via `transactionsService.transferStats`, which shares one `historyMatch` with `list`. A pair beyond the page boundary cannot inflate the count. The History screen still gets the raw total and both rows. |
| Guard | `AI42-transfer-event.test.mjs` **3/3**: the pair folds with correct `from`/`to`, quantity 4 and count 2; a location-filtered page keeps one leg with the correct direction; a stock-in page is unchanged. `AI2-ai-readonly-tools` first **failed** because the new service call was not allow-listed — the guard doing its job — then passed **10/10** after `transactionsService.transferStats` was added explicitly. |
| Neighbours | AI-18 paged results, AI-19 history shape, phase19 transfers and phase06 AI tools — **55/55**, including phase19's *history still shows BOTH ledger rows*. |
| Checks | Server `tsc --noEmit` clean; ESLint clean on the changed source, both tests and the allow-list. |
| Merged and deployed | PR #130, all four required checks green, merged as **`1c1734b`**. Production `/api/health` reports `1c1734b`, database `connected`, **0** server errors. |
| Device evidence | The phone is mirrored with `scrcpy` over USB. The app's dashboard was read on the device and shows the transfer as **Main Warehouse → Shop Front**, establishing the direction the old answer reversed. |
| Live answer | After the provider key was reset, the phone asked *"Show the latest transfer: which location sent it and which location received it?"* against `1c1734b`. The answer: **From: Main Warehouse**, **To: Shop Front**, 2 units of ZZ Sprint1 Verify at 2026-11-01 08:47 local — matching the dashboard, naming the destination, and reporting it once. Screenshot: [`docs/evidence/ai42-transfer-2026-11-02/answer.png`](evidence/ai42-transfer-2026-11-02/answer.png). |
| Record | Roadmap §27HI; record count **214 → 215**; `CLAUDE.md` index updated. |

### Not completed

- The one-location movement check on the production tenant still needs the owner at the device.

### Next priority

- Run the one-location movement check on the phone; the AI-42 half is now device-verified.

---

## 2026-11-02 — A transfer is one event to the assistant

### Completed and verified

| Item | Evidence |
| --- | --- |
| Why | A production answer counted one transfer as two movements. The ledger keeps two rows sharing one `reference` — phase19 pins that History shows both — and the assistant read those rows without being told they are one event. |
| Change | `getInventoryHistory` appends a `note` only when both legs of a transfer are on the page: report it once with source and destination, not as two movements. The tool description states the same rule. |
| Deliberately unchanged | `transactionsService.list` and the History screen still return both ledger rows; the dashboard's logical grouping is untouched. |
| Guard | `server/test/AI42-transfer-event.test.mjs` **3/3**: a transfer page has two rows with the shared reference **and** the note; a `STOCK_IN`-only page has no `note` key; a location-filtered page with one leg also has none. The first case was written first and failed on the missing note. |
| Merged | PR #128 → **`be28464`**, a merge commit. All four required checks green on `main`. |
| Deployed | `GET /api/health` reports commit **`be28464`**, environment `production`, database `connected`, **0** server errors. |
| Neighbours | AI-18 paged results, AI-19 history shape, phase19 transfers and phase06 AI tools — **54/54**, including phase19’s explicit *"history still shows BOTH ledger rows"* case. |
| Checks | Server `tsc --noEmit` clean; ESLint clean on `tools.ts`, the new test and `run-tests.mjs`; the new file is registered in the DB-backed list so the full suite runs it. |
| Record | Roadmap §27HH; record count **213 → 214**; `CLAUDE.md` index updated. |

### Not completed

- Not observed on hardware: model compliance is not deterministic, and no turn was spent on the installed preview APK.
- The one-location movement check on the production tenant still needs the owner at the device.

### Next priority

- Open the PR, let the four required checks run, merge, and confirm `main`.

---

## 2026-11-02 — The stock-in link keeps its product

### Completed and verified

| Item | Evidence |
| --- | --- |
| Defect | `MovementForm` seeded `initialProductId` once at mount. A cold link whose product params resolved after the first render left `productId` empty; the locked card drew the name from the prop, so the screen looked correct while the submit button stayed disabled. |
| Fix | The product now uses the same ref-tracked adoption as the location: a param that arrives or changes is adopted, and a manual choice is marked touched and never overwritten. Shared by Stock In, Stock Out and Adjust. |
| Guard | `stock-in-deep-link.test.tsx` now types a quantity, presses **Add stock**, and asserts the request payload carries `productId: 'p1'`; the second case chooses a different product first and asserts the link cannot replace it. |
| The guard can fail | With `HEAD`'s `MovementForm.tsx` restored, the adopt-and-submit case failed with **0** calls and the other five passed. The fixed file was restored and all six passed. |
| Checks | Deep-link suite **6/6**; the four movement suites together **17/17**; `tsc --noEmit` clean; ESLint clean on both changed files. |
| Merged | PR #124 → **`a8fbff5`**, a merge commit. All four required checks green on `main`; branch protection unchanged. |
| Record | Roadmap §27HG; record count **212 → 213**; `CLAUDE.md` index updated. The dated **Open items** snapshot was corrected from the 2026-10-30 state: five advisories remain, `zod` is closed, and the stale `zod`/`deepmerge` sentence was replaced. |

### Not completed

- Not observed on hardware: the installed preview APK predates this JavaScript-only change, and no build or OTA was spent for it.
- The one-location movement check on the production tenant still needs the owner at the device.

### Next priority

- Open the PR, let the four required checks run, merge, and confirm `main`.

---

## 2026-11-02 — Expo 58.0.22 preview APK built and exercised on the CPH1969

### Completed and verified

| Item | Evidence |
| --- | --- |
| Build | `eas build --profile preview --platform android`; build **`5500e6be-bc45-46f9-a334-f738f4bd1bea`**, status **FINISHED**; channel `preview`; runtime `1.0.1`; versionCode **8**; commit `6631d37`. |
| Artifact | 112 MB APK; SHA-256 `0e19095be18748f379347694bda217876b83ff2167f0536e7efe92c90c612486`; saved locally as `.tmp-expo-58.0.22-preview.apk` (untracked). |
| Quota | Free plan after the build: **Android 3/15**, iOS 0/15, **3/30 total**, $0 overage; cycle 2026-11-01 → 2026-12-01 UTC. |
| Install | `adb install -r` → **Success**; versionCode **7 → 8**; versionName `1.0.1`; `firstInstallTime` stayed 2026-10-17, so app data and session survived. |
| APK metadata | `aapt dump badging`: `com.inventoryai.app`, versionCode **8**, versionName **1.0.1**, minSdk **24**, targetSdk **36**, compileSdk **37**; native code `arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`. Device ABI is `arm64-v8a`. |
| Device | OPPO CPH1969, serial `PV4DDMIZZLTCIVSK`, USB. |
| Mirror | `scrcpy 4.1 -s PV4DDMIZZLTCIVSK -m 1024 --no-audio`; `Texture: 472x1024`; window kept open for the run (process 18700). |
| Launch | `com.inventoryai.app/.MainActivity` resumed, PID 13731; `ReactNativeJS: Running "main"`; no `FATAL EXCEPTION`, ANR, `Unable to load script`, `TypeError` or `ReferenceError`. |
| Screens | Dashboard: 835 in stock, 166 low, 58 out, 1,001 active products, 233,451 on-hand. Products: live rows including `ZZ Sprint1 Verify` and `Deluxe Tape 10999`. Product detail: stock at Shop Front and Main Warehouse. Inventory: live stock rows. AI assistant: 6 stored conversations; stored answer rendered “We hold 233,451 units of stock across 1,001 active products.” Scan: permission-request screen rendered. |
| Scan camera | The in-app **Allow camera access** prompt opened the Android dialog; **Allow** set `android.permission.CAMERA: granted=true`. The live back-camera preview rendered, the reticle and hint stayed visible, and no crash or ANR followed. |
| Barcode decode | EAN-13 **2000053337540** decoded from a label in view; the authenticated lookup returned the **Product not found** state with the decoded code, and **Scan again** re-armed the camera. The intended product barcode **2221997960193** (`Deluxe Tape 10999`) was not captured because the phone was not aimed at that label. No stock was changed. |
| OTA | None published. `mobile/ota-native-runtime.json` now records build `5500e6be` (expo 58.0.22, expo-modules-core 58.0.29, React Native 0.88.1); `check-ota-publish --channel preview` and `--channel production` both exit **0** and report **ready**, with only branch/unpushed warnings. |

### Not completed

- The product barcode **2221997960193** was not captured; the scanner path was verified with **2000053337540** and the not-found state.
- The one-location movement check on the production tenant still needs the owner at the device.
- The APK is a temporary local artifact; it is not committed.

### Next priority

- After this documentation merge, run the one-location movement check on the phone. TypeScript 7 remains issue #32.

---

## 2026-11-02 — Thirteen stale local branches retired

### Completed and verified

| Item | Evidence |
| --- | --- |
| Candidates | 13 local branches, each scanned **0** retired-identity author/committer hits and **0** Codebuff trailers. |
| Merged work | 9 branches map to merged PRs **#74, #77, #78, #82, #83, #84, #85, #86, #87**. |
| Already in `main` | `chore/expo-sdk-58`, `fix/auth03-renewal-pacing` and `fix/script-environment-guards` are ancestors of `main`. |
| Superseded | `chore/server-dependency-minor-bumps` is closed PR **#75**; PR **#76** merged the same five server bumps and §27CB, and `main` contains the replacement work. |
| Backups | Every tip was written to `refs/backup/local-branches-retired-2026-11-02/<branch>` and asserted equal before deletion; all 13 refs verify. |
| Retired set | `chore/docs-section-guard`, `chore/expo-sdk-58`, `chore/server-dependency-minor-bumps`, `docs/ai27-request-count`, `docs/device-measurements-2026-10-15`, `feature/ai1-ai4-assistant-reliability-and-rendering`, `feature/ai10-output-limit-and-upgrade-watch`, `feature/ai27-allowance-preflight`, `fix/ai-turn-probe-ground-truth`, `fix/auth03-renewal-pacing`, `fix/dep-2-cold-start-budget`, `fix/dependabot-mobile-transitive`, `fix/script-environment-guards`. |
| Result | **3** local branches remain: `main`, `docs/contributor-cleanup-2026-11-02` and `wip/backup-working-tree`. The WIP branch was deliberately kept because it has one unique commit (`d94bec2`, "not for merge"). |
| Worktree | The current branch and its uncommitted log/Expo changes were untouched; no remote branch was deleted. |

### Not completed

- `wip/backup-working-tree` still holds its one unique WIP commit. It is intentionally not merged or deleted.
- The 13 retired tips are preserved locally only; they are not remote branches.

### Next priority

- Merge PR #120 (all four checks green), then confirm `main` and branch protection remain clean.

## 2026-11-02 — Five merge subjects rewritten; 38 signatures preserved

### Completed and verified

| Item | Evidence |
| --- | --- |
| Scope | The five merge commits `#99`–`#103` on `main` replaced `jeffernqwerty` with the canonical `nreffejzxc` in their subjects. No other commit message was changed. |
| Method | A separate clone rebuilt the range `0647187d..main` (50 commits) with `filter-branch`; the 409 earlier commits were untouched, including their signatures. Only merge subjects containing the retired login changed. An initial filter-repo pass that rebuilt all 459 commits was superseded because it dropped all 42 signatures. |
| Content parity | 459 commits before and after. The tree sequence, author/committer names, emails, raw dates and parent-count sequence are identical; `git diff afd7088 main` is empty. The 409 earlier commits kept their original IDs; the 50 rebuilt commits keep every tree. |
| Message result | `main` `d6bdbc35`: **0** merge subjects and **0** commit subjects name the old login. Two non-merge documentation commit messages still quote it (`7` occurrences before, `2` after; both are historical prose, not subjects). |
| Signatures | **42** signature-bearing commits before (**7** merges, **35** non-merges): **38 preserved** on the untouched ancestors, **4 lost** on rebuilt descendants. The five rewritten merge commits were not signed. The 4 signed descendants could not keep signatures once their parent changed; they cannot be restored locally. |
| Backup | `refs/backup/main-before-merge-subject-rewrite-afd7088` and `.tmp-merge-subject-rewrite-2026-11-02/main-before.bundle`; the bundle verifies. The superseded `af44b60` pass is at `refs/backup/main-before-signature-preserving-rewrite-af44b60` and in `main-af44b60.bundle` (also verified). |
| Guarded push | Branch protection was temporarily set to `allow_force_pushes=true` / `enforce_admins=false`. The first push (`afd7088`→`af44b60`) and the corrected push (`af44b60`→`d6bdbc35`) were both dry-run and `--force-with-lease` guarded; the corrected push is the final history. |
| Protection restored | `gh api` after the corrected push matches the saved original exactly: force pushes **off**, admins **enforced**, strict checks `secret-guard`, `attribution-guard`, `server`, `mobile`, PR review settings, conversation resolution and restrictions unchanged. |
| CI | The final `main` commit `d6bdbc35` has all four required checks green; PR #120 `d347b70` has all four green and `mergeStateStatus` **CLEAN**. |
| Deployment | `GET /api/health` reports commit `d6bdbc35`; the tree is identical to `afd7088`, so no application code changed. |
| PR #120 repair | The force update made the docs branch conflict on an add/add in `docs/DEVELOPMENT_LOG.md`. A first merge-based repair was discarded because it retained the old `main` ancestry and all five old subjects. The branch now replays `ddc1474` directly onto the final `main` as `d347b70`; the tree matches exactly (`git diff ddc1474 d347b70` empty), it is one commit ahead, the old ancestry is gone, and PR #120 is mergeable with all four checks green (`mergeStateStatus` **CLEAN**). |
| Contributor count | `GET /contributors` still returns exactly **nreffejzxc 452** and **dependabot[bot] 7**. |

### Not completed

- PRs #99–#106 still show `jeffernqwerty` as their author, and 18 Codebuff trailers remain reachable from 44 old PR refs. Those are GitHub metadata and immutable refs, not `main` history.
- The two non-merge documentation commit messages that mention the old login were left intact because the request scoped the rewrite to the five merge subjects.

### Next priority

- Merge PR #120 (all four checks green). Do not rewrite the remaining two historical prose references unless explicitly asked.

## 2026-11-02 — Expo 58.0.22 patch clears the zod high advisory

### Completed and verified

| Item | Evidence |
| --- | --- |
| Expo patch | `mobile/package.json` moves `expo` `~58.0.19 → ~58.0.22`. The install resolves `expo@58.0.22` and nested `@expo/cli@58.1.18`, which declares no `zod`. |
| Managed pins | The 58.0.22 SDK table moved 14 pins. `npx expo install --fix` aligned 12; the remaining three (`expo-constants ~58.0.14`, `expo-font ~58.0.11`, `jest-expo ~58.0.13`) were set to the table exactly. `npx expo install --check` now says "Dependencies are up to date." |
| Audit | `npm audit --json` in `mobile/`: `{low:1, moderate:46, high:0, critical:0, total:47}`. `zod` is absent; `@expo/cli` remains moderate via `glob`. The only `zod` is `4.6.7` via `eslint-config-expo → eslint-plugin-react-hooks → zod-validation-error`. |
| Watch | `node scripts/check-upgrade-watches.mjs`: `zod` **CLOSED**, `node-forge` **CLOSED**, `deepmerge` **DEFERRED**, `expo` and `jest-expo` **READY**. |
| Typecheck | `cd mobile && npm run typecheck` — exit **0**. |
| Tests | First run after the Expo bump: **1 suite / 3 tests failed** in `expo-sdk-pins.test.ts` because the SDK table had moved. After aligning all 14 pins: **101 suites, 1 191 tests, all pass**. |
| Decision record | `docs/SECURITY_DEPENDENCY_DECISIONS.md` marks the zod advisory **CLEARED 2026-11-02** (D-11), records the 0-high audit, and leaves `deepmerge` (D-4) plus `glob`/`minimatch` (D-10) as the accepted mobile advisories. |

### Not completed

- `expo install --fix` printed a dynamic-config warning for `expo-sharing`; the plugin's defaults are both disabled (`ios.enabled` and `android.enabled` are false), so no `app.config.js` change was made. The existing sharing behaviour is unchanged.
- No OTA publication was made. The patch is committed as `6631d37` on `chore/expo-58.0.22-zod-patch` and opened as PR #121, whose four checks are green; the separate contributor-cleanup documentation changes remain uncommitted.

### Next priority

- Review and merge PR #121. A native build is required before relying on the new managed native versions; do not publish an OTA across that native change.
- Re-run the mobile audit and tests after any further Expo-managed pin movement.

## 2026-11-02 — Contributor cache refreshed; historical PR refs remain immutable

### Completed and verified

| Item | Evidence |
| --- | --- |
| Stale contributor sidebar | The web sidebar still reported **4** contributors after the default branch was rewritten, while `GET /repos/nreffejzxc/inventory-ai/contributors` returned **2**. Switching the default branch to `chore/reconcile-main-2026-11-01` and back to `main` forced the refresh; signed-in and logged-out incognito loads both then showed **2**. |
| Current contributor list | `nreffejzxc` **452** and `dependabot[bot]` **7**. Neither `jeffernqwerty` nor `codebuff-team` is listed. |
| Default branch | `origin/main` `afd7088`: **0** commits with the retired email, **0** `Co-Authored-By: Codebuff` trailers. No branch-protection change was made in this session. |
| Merged branch | `chore/reconcile-main-2026-11-01` `cb1a52d` and PR #119 `refs/pull/119/head` are clean on both counts; PR #119 author is `nreffejzxc`; merge commit `afd7088`. |
| What still exposes the retired identity | PRs **#99–#106** were opened by `jeffernqwerty`; **18** distinct Codebuff-trailer commits remain reachable from **44** PR refs (**#7–#31**, **#33–#51**); **18** PR refs still contain the retired email (**#98**, **#100–#107**, **#110–#118**). These are immutable `refs/pull/*` objects and PR author metadata. |
| Stale remote branches retired | **Retired 2026-11-02.** `docs/one-location-tenant-record` (12 old-email commits), `fix/stock-in-deep-link` (10), `test/single-location-default` (11) were deleted from origin after tree- and patch-equivalence checks. Their exact tips remain at `refs/pull/116/head`, `refs/pull/117/head` and `refs/pull/118/head`, and in the local branches. |
| Local `main` aligned | Local `main` now points at `origin/main` (`afd7088`), **0 ahead / 0 behind**, with **0** retired-identity commits and **0** Codebuff trailers. The old tip `28ca110` is preserved in `refs/backup/local-main-28ca110` and a verified bundle at `.tmp-main-alignment-2026-11-02/local-main-28ca110.bundle`. |
| Support request | Submitted **2026-11-02 01:44 GMT+8** as ticket **#4936796**; GitHub Support closed it at **01:45** because the account's available resources are Community Discussions, Docs and Skills (self-service). No redaction was performed. The prepared wording remains at [`support/github-attribution-redaction-request.md`](support/github-attribution-redaction-request.md). |

### Support ticket

Ticket **#4936796** was opened on 2026-11-02 at 01:44 GMT+8 and closed at 01:45. GitHub Support (Ivy) replied that the account's available resources are GitHub Community Discussions, GitHub Docs and GitHub Skills. Because those are self-service resources, the ticket was closed. No redaction was performed, so the historical PR and commit attributions remain.

### Not completed

- The historical PR author and Codebuff co-author displays were not removed. GitHub pull refs are read-only and commit metadata is part of the object; no Git-side operation can change them.
- GitHub Support closed the request without action; no GitHub settings were changed.
- The local branch and worktree copies were retired on 2026-11-02 after backup; only the remote PR metadata remains outside Git's reach.

### Findings

- The contributor sidebar is a cached view. The REST API was already correct at 2 before the web view changed; the default-branch toggle invalidated the cache.
- PR #104 is the one closed-unmerged old PR; the other seven in #99–#106 were merged. Their PR pages still name the old author even though `main` no longer contains their commits.
- Counting identities across `--all` over-matches merge subjects such as `Merge pull request #101 from jeffernqwerty/...`; only the author/committer fields should be counted. The precise count is 30 commit objects with the retired email across all local refs; 11 were on the old local `main` before alignment and remain in the backup ref.
- This supersedes the 2026-11-01 contributor-residue measurement: the API now reports **2**, not **435 / 12 / 7**. The older entry is left unchanged as the record of what was observed before the cache refresh.

### Stale branch review

| Branch | Tip | Landed as | Tree parity | Decision |
| --- | --- | --- | --- | --- |
| `docs/one-location-tenant-record` | `48a4fe2` | `5d74f8e` (#118) | `git diff --quiet` equal | Retire |
| `fix/stock-in-deep-link` | `092c79a` | `a3b0240` (#116) | `git diff --quiet` equal | Retire |
| `test/single-location-default` | `143fa5c` | `95ae43b` (#117) | `git diff --quiet` equal | Retire |

All branch-only commits are patch-equivalent on `main` (`git cherry` all `-`); the three tip patches have the same patch IDs as `95e41da`, `68aa210` and `cdc9f0d`. The exact old commits remain at `refs/pull/116/head`, `refs/pull/117/head` and `refs/pull/118/head`, so deletion loses no work. Rewriting would only create new SHAs for already-merged history; retire instead. All three were deleted on 2026-11-02; `git ls-remote` confirmed the branch refs are gone, `git fetch --prune` removed the tracking refs, and the PR refs still resolve to `092c79a`, `143fa5c` and `48a4fe2`. The local copies were retired in the same cleanup; their tips, and the four worktree snapshots, are preserved under `refs/backup/`.

### Local branch and worktree cleanup

The 16 local branches whose reachable history contained the retired email or a Codebuff trailer were deleted after every tip was asserted equal to its `refs/backup/local-branches-2026-11-02/<branch>` ref; the merged `chore/reconcile-main-2026-11-01` (`cb1a52d`) was deleted with them. The four linked worktrees were removed only after their uncommitted states matched the `refs/backup/worktree-wip-2026-11-02/*` snapshots exactly; `.tmp-owner-access` was clean. `git worktree list` now names only the main checkout.

| Check | Result |
| --- | --- |
| Deleted branches | **17** — 16 identity-carrying plus the merged reconciliation branch |
| Worktrees | **4** removed; no linked worktree remains |
| Backup refs | **17** tips under `refs/backup/local-branches-2026-11-02`; **4** WIP snapshots under `refs/backup/worktree-wip-2026-11-02` |
| Bundle | `local-cleanup-complete-2026-11-02.bundle`; `git bundle verify` reports "records a complete history"; **22** backup refs in the bundle |
| Remaining local branches | **15**, all scanning **0/0** for the retired email and Codebuff trailers; 13 stale clean-identity branches and `wip/backup-working-tree` are left alone |
| PR refs | **118** remote `refs/pull/*/head` on `origin`; the 12 spot-checked (#99–#106 and #116–#119) all resolve. The local repository holds no `refs/pull/*`, so none were deleted locally. |

The uncommitted documentation edits (this log and `docs/support/github-attribution-redaction-request.md`) remain in the working tree on `main`; the exact state is also preserved at `refs/backup/worktree-wip-2026-11-02/main-docs` (`5b61f76`).

### Next priority

- Do not resubmit the support request unless the account's support tier changes; ticket #4936796 confirmed the historical metadata is not actionable through support.
- Keep local `main` pinned to `origin/main`; the stale tip is preserved only in the local backup ref.
- The remote and local branch retirement is complete. Keep the backup refs and bundle until the old PR metadata is no longer needed; do not re-create a branch from them.

## 2026-11-01 — GitHub identity cleanup: `main` rewritten to `5d74f8e`

### Completed and verified

| Item | Evidence |
| --- | --- |
| Targeted metadata rewrite | 454 commits: **433 unchanged**, **21 rebuilt**, **12** author/committer emails changed, **9** merge commits above them. No tree, message, name, date or parent-count changes; HEAD tree `1373a117f890386f8765b331fd6bd873e153f356`. |
| Signature cost | 50 signed commits before, 41 after: only the 9 rebuilt GitHub merge commits lost their web-flow signatures, which could not remain valid after their parents changed. |
| Force-push and CI | `git push --force-with-lease` moved `main` `e687184` → `5d74f8e`; run [41296545346](https://github.com/nreffejzxc/inventory-ai/actions/runs/41296545346) is **success** for `secret-guard`, `attribution-guard`, `server` and `mobile`. |
| Protection restored | Temporary `allow_force_pushes=true` / `enforce_admins=false`; the restore PUT verified against the saved original: force pushes **disabled**, admins **enforced**, four required checks, PR required. |
| Attribution at the commit API | `11fcefad15` (one of the 12) now reports `author.login = nreffejzxc`; the new `main` tree matches the pre-rewrite tree. |
| Backup | Verified bundle at `.tmp-attribution-rewrite-2026-11-01/pre-rewrite-main.bundle`; temporary branch `backup/main-before-attribution-rewrite-2026-11-01` was deleted after CI. |
| Contributor residue | After the 60-second cache window the contributors API still reports `nreffejzxc 435`, `jeffernqwerty 12`, `dependabot[bot] 7`. The 12 old commits remain reachable through `refs/pull/110`–`118` and the merged branches `docs/one-location-tenant-record`, `fix/stock-in-deep-link` and `test/single-location-default`; PRs #99–#106 still name the retired account as author. |
| Reconciliation branch | Replayed the three local commits onto `5d74f8e`; new head `ee7e710`. Both retired email fields changed; trees, messages, names and dates are identical to the backed-up branch; **3 ahead / 0 behind before this documentation commit**. The full map is in `.tmp-attribution-rewrite-2026-11-01/branch-splice-map.txt`. |
| Delivery | The three replayed commits plus this documentation commit are delivered through the branch PR; CI is the gate. |

### Not completed

- The contributor-list residue cannot be removed by rewriting the default branch alone. It needs the merged PR refs/branches deleted, or a GitHub support action; neither was approved.
- The reconciliation branch is delivered through its PR; the contributor-list residue remains open.

### Next priority

- Review and push the reconciliation branch through the normal PR and CI path, then decide whether the old merged branches and PRs should be deleted or retained as history.

## 2026-11-01 — Repository identity aligned to the restored account

### Planned

- Resolve the mismatch between the repository-local Git email and the account restored on 2026-10-31.
- Align `CLAUDE.md` and the attribution guard to the chosen account without rewriting history.

### Completed and verified

| Item | Evidence |
| --- | --- |
| Chosen account read from the live session. | `gh auth status` lists only `nreffejzxc`; `git remote -v` is `nreffejzxc/inventory-ai`; the runbook and the `CLAUDE.md` identity block agree. |
| Repository-local Git identity. | `user.name` is `jeffernzxc`; `user.email` is now `jefferndullamalinaozxc@gmail.com` (was the retired `jeffernmalinaoqwe@gmail.com`). |
| `CLAUDE.md` §20. | The stale Git-identity line now names the restored email; the canonical identity block already did. |
| Attribution guard. | No edit was needed: `ALLOWED_LINES` and the self-test already name the restored email. `BASE_SHA=origin/main node scripts/check-commit-attribution.mjs` reads both commits, self-test **17/17**, exit 0. |
| Existing commits. | `8aae1b3` and `f93327d` still carry the retired email. They were not rewritten: rule 9 requires an explicit request for a history rewrite. |

### Not completed

- Rewriting the two local commits' author and committer fields. They are unpushed; this needs explicit approval.
- Nothing was pushed.

### Findings

- `main` itself carries both identities: direct commits use the retired email and merge commits use `nreffejzxc`'s GitHub noreply address. The branch's two local commits add to that mix; they will carry the restored identity only after an approved rewrite.

### Attribution audit (Git and GitHub)

| Item | Result |
| --- | --- |
| GitHub access | `nreffejzxc` is the only owner and collaborator; no pending invitations; no other human PR author, reviewer or commenter. |
| Contributors API | 435 `nreffejzxc`, 12 `jeffernqwerty`, 7 `dependabot[bot]`; no unlinked authors. The 12 are the 1 November direct commits using the retired email. |
| Public commit trailers | None on `origin/main`: no AI co-author or generated-by line. The only trailers are 7 Dependabot lines. |
| Retired-account PRs | 8 PRs (#99–#106; seven merged, #104 closed unmerged) and one comment on #104 still display `jeffernqwerty`. GitHub does not allow a PR author to be changed. |
| Local-only attribution | 7 Codebuff co-author trailers in two backup refs; `.git/pre-rewrite-backup.bundle` (3.9 MB) holds 91 Claude Code and 5 Codebuff trailers. None is on a remote. |
| Rewrite gate | The 12 commits plus 9 merge commits (21 total) would get new SHAs. Branch protection forbids force pushes even for admins, so a metadata rewrite needs a temporary protection change and explicit approval. |
| Not done | No history rewrite, force-push, settings change, PR/comment deletion or backup deletion. |

### Next priority

- Decide the missing-`zod` gate, then push the reconciled branch through the normal PR and CI path; rewrite the two local commits first if that is wanted.
- Decide whether to approve the 21-commit metadata rewrite; the current branch's two retired-email commits must be rewritten before it is pushed.

## 2026-11-01 — The reconciliation: work `main` documented but did not contain

### Planned

- Reconcile the pre-rewrite checkout with `origin/main` without losing unique work, then retire the old branch.
- Recover §27HA and §27GY, which `main`'s roadmap and policy documents describe as shipped but whose code was absent from its tree.

### Completed and verified

| Item | Evidence |
| --- | --- |
| Checkout preserved before any reset. | `archive/runbook-verification-updates-2026-11-01` points at the old HEAD `a7ff713`; `.tmp-reconcile-backup/` holds the tracked patch and every untracked file. |
| Unique work identified, not guessed. | The pre-rewrite tree was compared file by file with `origin/main`: the duplicate audit, its test, the npm script, the test registration, the zod published-CLI gate and the implementation plan §27GY cites were the only missing pieces. Older dependency versions and superseded documents were not carried. |
| Recovered files. | `8aae1b3`: `server/scripts/audit-duplicate-ledger.mjs`, `server/scripts/lib/duplicate-ledger.mjs`, `server/test/audit-duplicate-ledger.test.mjs`, `audit:duplicates` in `server/package.json`, the MIXED registration in `server/scripts/run-tests.mjs`, `scripts/check-upgrade-watches.mjs`, and matching `SECURITY.md` / `docs/SECURITY_DEPENDENCY_DECISIONS.md` text. |
| §27GY's cited plan. | `docs/superpowers/plans/2026-10-30-expo-cli-zod4.md` is restored so the roadmap's link resolves; its Gate Z describes the same published-CLI gate the watch now measures. |
| Duplicate audit tested against MongoDB. | `TEST_MODE=full node --test test/audit-duplicate-ledger.test.mjs` → **30/30 pass, 0 fail**, including the real-MongoDB pairs, the hour-boundary case and the planted-write control. |
| Zod gate controls. | `node scripts/check-upgrade-watches.mjs --self-test` → **32 controls passed** (6 must-fire, 24 must-not-fire, 2 range), exit 0. |
| Live watch. | `node scripts/check-upgrade-watches.mjs` exits 0. `node-forge` **CLOSED**, `deepmerge` **DEFERRED**, `zod` **UNPARSED**: latest `expo` 58.0.22 admits `@expo/cli` 58.1.18, whose manifest declares no `zod`; the installed tree still resolves 3.25.76. |
| Old branch retired. | `chore/reconcile-main-2026-11-01` is based directly on `origin/main`; the old branch is deleted and retained only as the archive ref. |
| Documentation guards. | The four doc suites pass **28/28** in a clean worktree at this commit. In the main checkout the issue-record scan also reads the stale `.tmp-*` worktrees and reports the fabricated identifier in the guard's own comment, so that reading is environmental, not a record. |

### Not completed

- The full server and mobile suites were not re-run. No application source, dependency or lockfile was carried, so the recovered scripts are the only executable change.
- The identity question raised here was resolved later on 2026-11-01 in favor of the restored account; see the entry above. The two reconciliation commits still carry the retired email because they predate the fix.
- Nothing was pushed; the commit is local.
- Four registered `.tmp-*` worktrees and several untracked scratch files remain. They were left untouched because they may hold pending work; their copies of that comment are what the main-checkout guard reads.

### Findings

- The `zod` watch returns `UNPARSED` rather than a pass because the admitted CLI's `zod` dependency is absent, not because the registry was unreachable. The conservative rule treats a missing range as unreadable. Whether an absent dependency should mean the advisory is closed by removal is a decision for the next session.
- The verification ran on Node **26.10.0**, while the repository pins **24** in `.nvmrc`. The suite passed, but the runtime is outside the pin.

### Next priority

- Decide the missing-`zod` gate, then push the reconciled branch through the normal PR and CI path.

## 2026-11-01 — minimatch/glob advisories: no safe in-range fix, deferred with evidence

### Planned

- Triage the four medium Dependabot alerts: two advisories (`minimatch`, `glob`) across the server and
  mobile lockfiles.
- Fix them if a safe in-range release exists; otherwise record the disposition and the exact gate.

### Completed and verified

| Item | Evidence |
| --- | --- |
| Advisory records read. | `minimatch` GHSA-g3hv-75wg-m249, `< 11.0.1`; `glob` GHSA-3g3m-2fjr-6pw4, `>= 9.0.0 <= 14.0.1`; both medium, DoS/traversal class. |
| Dependency paths traced in both trees. | Server: `firebase-admin → google-gax → rimraf → glob@10.5.0 → minimatch@9.0.9` in production, plus `eslint`/`typescript-eslint` `minimatch@10.2.6` in development. Mobile: `glob@13.0.6` through Expo CLI/config/Metro/Jest, `glob@10.5.0` through `test-exclude`, and `minimatch@10.2.6 / 9.0.9 / 3.1.5` through ESLint and the same chains. |
| Patch floors measured against every consumer. | `glob` consumers declare `^7`, `^10` or `^13`; `minimatch` consumers declare `^3` or `^10`. The patched releases are `14.0.2+` and `11.0.1+` — majors no parent admits. `npm view` confirms the newest are `14.0.3` and `11.0.3`. |
| The "fix" was checked rather than assumed. | `npm audit fix --dry-run` on the server changes 14 packages including a `google-gax` **downgrade** `5.0.8 → 5.0.4` and still leaves the `glob` advisory. `--force` proposes `eslint@4.0.0` or `expo-updates@0.27.5`. Not taken. |
| Reachability measured, not inferred. | No `glob`/`minimatch` import in `server/src`, `mobile/app`, `mobile/lib`, `mobile/components` or `mobile/hooks`. Server path is google-gax/rimraf temp-file cleanup; mobile path is build/test tooling. Neither is in a shipped bundle. |
| Disposition recorded. | `docs/SECURITY_DEPENDENCY_DECISIONS.md` D-10: accepted and documented, no override, no forced audit fix; §4 lists the gates that end it. |
| Documentation guards. | `phase-docs-section-integrity` + `phase-docs-fact-drift` **14/14** on the clean tree. |

### Not completed

- No dependency was changed. There is no patched release inside any consumer's declared range, and an
  override would be an unreviewed major upgrade of build tooling for a non-reachable advisory.

### Findings

- `npm audit` counts dependents: the server's 16 entries are 2 distinct advisories; mobile's 48 are 4.
- Dependabot's six open alerts are four advisories across two manifests, not six separate defects.
- The existing upgrade-watch script cannot model these two: each has several consumers with different
  ranges, so a single-consumer watch would report `READY` when only one parent had widened. The gates
  are therefore explicit prose in the decision record, not a misleading machine status.

### Blockers

- Upstream only: `glob`/`minimatch` need a release inside `^7`/`^10`/`^13` and `^3`/`^10`, or the
  parents (`expo-updates`, `@expo/cli`, `rimraf`, `test-exclude`, `eslint`, `@typescript-eslint`) must
  widen. Nothing in this repository can close them without an override.

### Next priority

1. The stock-in deep-link bug that ignored `locationId`.
2. The single-location default on a real one-location tenant.
3. Re-run this triage when a parent widens or `firebase-admin` moves; then a normal bump should close
   both alerts.

**Resource use:** no EAS build, no OTA, one CI run.

---

## 2026-11-01 — A one-location tenant in production, for the default to be seen

### Planned

1. Check whether production already holds a one-location tenant.
2. If not, create one through the sanctioned seeder rather than a hand-written record.
3. Leave exactly one ACTIVE location through the app's own audited route.
4. Record the login, the ids and how to remove it.

### Completed and verified

| Item | Evidence |
| --- | --- |
| The three real test tenants were read only. | `check:accounts --with-production` → **3/3 READY**; each holds a multi-location seeded business |
| The seeder's plan was checked before writing. | `seed:perf-tenant --size=50 --dry-run` → "would be CREATED (no seed tenant exists yet)", so no existing tenant would be replaced |
| A new tenant was created. | `seed:perf-tenant --size=50` → business `6ae6f1d8baa72cee39730240`, login `perf-seed-ai@example.invalid`, **11 products / 2 locations / 19 inventory rows / 12 ledger movements**; the seeder re-counted every collection and checked all 12 movements |
| Exactly one location is left. | `Main Warehouse` (`6ae6f1d9baa72cee39730246`) **ACTIVE**; `Shop Front` (`…247`) **ARCHIVED** — through `POST /api/locations/:id/archive` as the tenant's OWNER, which writes an audit row |
| The app's own query returns one. | `GET /api/locations?status=ACTIVE&page=1&limit=100`, the exact query `useActiveRef` sends → **1 — Main Warehouse** |
| The login works through the production path. | Firebase REST password sign-in → `POST /api/auth/firebase/exchange` both succeeded; the script prints no token |
| No build, OTA or deploy. | The installed `1.0.1` already carries the default; switching tenants needs no new binary |

### Not completed

| Item | Reason |
| --- | --- |
| Signed in on the phone | The app is still in `jaffy royal kludge`; switching accounts signs that session out, so the owner has to do it at the device. The generated password is in `.tmp-demo-tenant/password`, deliberately untracked |
| A presentable tenant name | The seeder fixes it as "PERF SEED — AI assistant stress test (do not use)"; there is no business-rename route, and a raw database rename was not taken |

### Bugs and findings

- **"One location" is not a seeder option.** The generator always makes 2–6
  (`scale(0.0001, 2, 6)`), so a one-location tenant is reached by archiving the extras through the
  location lifecycle, not by a seed flag.
- **Archiving keeps the inventory rows.** `Shop Front` still holds its stock but disappears from every
  picker, because the pickers read `status=ACTIVE`. For a default-to-one demo that is the intended
  effect; it is not a data deletion.
- **The tenant's name is a fixture name.** A demo-shaped seeder (name, location count) would need code
  and tests; it was not built for this check.

### Blockers

- None. The remaining step needs the phone and the owner's sign-in.

### Next priority

1. Sign in on the phone as `perf-seed-ai@example.invalid` and open Stock In: the location should
   already read **Main Warehouse**, with no picker interaction.
2. Remove the tenant with `cleanup:perf-tenant` once the check is done (three phrases in production),
   or keep it as a standing one-location demo.
3. Decide whether a demo-specific tenant shape deserves a seeder flag.

---

## 2026-11-01 — The single-location default, timed the way a phone loads it

### Planned

1. Choose between a device run and a focused test, and spend the cheaper honest one.
2. Test the default at the timing a phone produces: list in flight at mount, arriving after.
3. Cover all three movement kinds, plus the two-location control.
4. Prove the guard can fail before trusting its green.

### Completed and verified

| Item | Evidence |
| --- | --- |
| Chose the test, not a build. | No one-location tenant exists in production, and the logic is JavaScript; the EAS cap stayed untouched |
| Found the gap in the existing proof. | `movement-workflow-guards` hands the form a **loaded** list; the default is applied by an effect on the `loading → loaded` transition, which no test exercised |
| New focused suite. | `single-location-default` **4/4**: stock-in, stock-out and adjust each fill the only location when it arrives after mount |
| Visibility, not just payload. | Each kind shows the location's name and no placeholder; the submitted payload carries the same id |
| The control. | With two locations the field stays on "Choose a location…", submit stays disabled after a quantity, and nothing is sent |
| The guard can fail. | With the default line commented out, the three one-location tests failed and the control passed; file restored, suite green again |
| The movement group. | `single-location-default`, `movement-workflow-guards`, `inventory-submit-once`, `stock-in-deep-link` **15/15** |
| Static checks. | `tsc --noEmit` clean; ESLint clean on the new file |
| Recorded. | Roadmap §27HF; record count 211 → 212; `CLAUDE.md` index updated |

### Not completed

| Item | Reason |
| --- | --- |
| The same check on hardware | The production test tenant has two locations, so a device would show the two-location control; a one-location tenant would have to be created, and neither a build nor an OTA was spent |
| An OTA carrying §27HE | Not published: production publishing needs authorization, a clean tree and the `check:ota` preflight, none of which this verification session had |

### Bugs and findings

- **"Covered by Jest" was narrower than it read.** The guard mounted the form with the reference list
  already resolved, so the effect that applies the default on a phone never ran in it. A test can exist,
  pass, and still miss the timing that matters.
- **A test-only increment still costs a CI run.** It was sent as one purpose-built pull request rather
  than appended to an unrelated push later.

### Blockers

- None.

### Next priority

1. Decide whether the assistant should group a transfer's two ledger legs.
2. Ship §27HE and §27HF with the next authorized OTA or build, together with anything else pending.
3. Re-check `glob`/`minimatch` when a parent widens (D-10 §4 gates).

---

## 2026-11-01 — The stock-in link keeps its location

### Planned

1. Reproduce the stock-in entry that opened on "Choose a location…" while carrying `locationId`.
2. Fix the cause in the shared movement form, not the screen's presentation.
3. Cover the prefill through the screen with a test that fails before the change.
4. Record it without spending a build, an OTA or a deploy.

### Completed and verified

| Item | Evidence |
| --- | --- |
| Reproduced through the screen, so the param plumbing is under test. | `mobile/__tests__/stock-in-deep-link.test.tsx` mounts `StockInScreen` with `useLocalSearchParams` mocked |
| The first theory was half wrong, and the test said so. | Immediate params already prefilled: named-before-list and id-only both passed on `main`. The only failing case was a param that resolves **after** mount |
| The cause: state seeded once. | `MovementForm` copied `initialLocationId` into `useState`; a late or changed param never reached the field, which kept the placeholder while the payload named the location |
| The fix. | `MovementForm` adopts a supplied location that arrives or changes, unless the member has chosen one on this screen (`locationTouched`); the single-location default and caller precedence are unchanged |
| The regression suite. | `stock-in-deep-link` **4/4**: named prefill before the list answers, id-only resolution, late-param adoption (failed before the fix), and a manual choice that survives a changed link |
| Neighbouring movement behaviour. | `movement-workflow-guards`, `inventory-submit-once`, `screen-focus-load` **16/16** |
| Static checks. | `tsc --noEmit` clean; ESLint clean on `components/MovementForm.tsx` and the new test |
| Recorded. | Roadmap §27HE; the roadmap's record count moved 210 → 211; `CLAUDE.md` index updated |

### Not completed

| Item | Reason |
| --- | --- |
| Re-run on the phone | The installed `1.0.1` predates the change and a JavaScript-only fix does not justify spending the build cap; the failing mechanism is covered by a test, not re-observed on hardware |
| The late product param | `initialProductId` still seeds once; the same class, but the product picker is visible and required, so it is recorded instead of bundled into this fix |

### Bugs and findings

- **"From a row" could not have been the failing path.** A push from a stock row sends `locationId`
  synchronously and the test proves that case already worked. The entry point that legitimately asks
  is the product screen's Stock In, which names no location because a product can sit at several; a
  late-resolving deep link is the other way to see the symptom. §27HD's note is narrowed, not edited.
- **A shown placeholder can hide a set value.** `SelectField` renders "Choose a location…" whenever no
  option matches the value, even if the value is non-empty, so the form can look unset while it would
  submit a location. The adoption fix removes the case seen here; an id that matches no location still
  reads as unset, which is a presentation question rather than this defect.

### Blockers

- None.

### Next priority

1. Verify the single-location default on a one-location tenant (focused test or a device run).
2. Decide whether the assistant should group the two ledger legs of one transfer.
3. Re-check `glob`/`minimatch` when a parent widens its range (D-10 §4 gates).
4. Ship this fix with the next authorized build or OTA, together with anything else pending.

---

## 2026-11-01 — AI-41 local time and the Sprint 1 movement fixes, shipped and measured on the phone

### Planned

1. Ship the timezone-aware assistant to production (server change + a phone build that sends the
   device zone).
2. Ask "what moved today?" on the production app and compare the answer with the phone clock and
   the ledger.
3. Capture the same question on the old build first, so the fix has a measured contrast.
4. Build and install the same APK with the Sprint 1 movement changes, then verify the adjustment
   confirmation and the row-level transfer on the phone.
5. Record both increments and leave the repository, the log and the evidence in agreement.

### Completed and verified

| Item | Evidence |
| --- | --- |
| AI-41 implemented: the client sends the phone's IANA zone; the server validates it, states the local date/time/offset in the prompt, and adds `localTime` to history and dashboard rows. Absent or unknown zone falls back to UTC, never a 400. | Commit `792f7d4`; `server/src/utils/timeZone.ts`; `server/test/AI41-local-time.test.mjs` |
| Merged to `main` and deployed. | PR #111 → `28840f9`; `GET /api/health` reported that commit, environment `production`, database connected |
| Local suite green after the deploy. | `TEST_MODE=1 node --test test/AI41-local-time.test.mjs` → **8/8 pass** (2 suites) |
| **Before** measurement on the installed `1.0.0`, phone in `Asia/Manila`, local clock 2026-11-01 07:29. | Answer: "15 movements recorded today (2026-10-31)", and a movement logged at 06:17 local was quoted as "2026-10-31 22:17" — the UTC instant, labelled "Local time". The defect reproduced end to end. |
| OTA ruled out honestly, not worked around. | `check-ota-publish.mjs` refused a publish to runtime `1.0.0` because native dependencies moved after the installed binary. The guard was correct, so the path became a new production-channel APK rather than `--allow-native-change`. |
| One APK carried both changes. | `production-apk` profile (temporary, not merged) on `deploy/ai-local-time`; mobile `tsc` clean; EAS build **`64958ea2`**, version/runtime `1.0.1`, versionCode 7, commit `452c329`. |
| Installed over `1.0.0` with data preserved. | `adb install -r` → **Success**; `versionName=1.0.1`, `versionCode=7`; the session, tenant and ledger survived, so no sign-in was needed. |
| Adjustment confirmation, cancelled first. | Confirmation named the product, `Main Warehouse`, `from 10 to 7 (-3)` and the reason. **CANCEL** left the form open, wrote **no** `ADJUSTMENT` row and left on-hand at 10. |
| Adjustment confirmation, then confirmed. | **ADJUST** → "Done. … 10 → 7"; exactly **one** `ADJUSTMENT` row (previous 10, new 7, reason `ZZ sprint1 adjust`); on-hand 7. |
| Transfer from the inventory row. | The row screen offered **Transfer to another location**; the form opened with product and source **Main Warehouse** prefilled, available 7. Moved 2 to **Shop Front** → "7 → 5", "0 → 2"; **two** ledger legs under one reference; inventory rows 5 and 2. |
| Recent Activity had no duplicates. | Three cards: transfer 08:47, adjustment 08:45 (−3), stock-in 08:42 (+10). The transfer renders **once** although the ledger has two legs. |
| **After** answer matched the phone clock. | "Four stock movements were recorded today (**2026-11-01**)", at `08:47`, `08:47`, `08:45`, `08:42` — the same instants as the Manila ledger (`00:42Z` → `08:42`). |
| Sprint 1 merged and deployed. | PR #112 (`5ac95e1`, merged **`ad8426e`**); CI green (server, mobile, secret and attribution guards); production `/api/health` moved to `ad8426e`, so the server-side reason gate is live. |
| Both increments recorded. | Roadmap §27HC and §27HD; `CLAUDE.md` index updated to 210 records; evidence in [`evidence/production-device-2026-11-01/`](evidence/production-device-2026-11-01/README.md). |
| Fresh local runs of the affected suites. | `phase04-inventory` **20/20**; mobile `movement-workflow-guards`, `inventory-submit-once`, `screen-focus-load` **16/16**; documentation guards **14/14**. |
| Permanent operating rules recorded, without a second document. | `CLAUDE.md` §20: session protocol, EAS/OTA conservation, Actions and Render facts, GitHub security and repository health, priority order. The log gained a session-start checklist and a resource-use rule; the dated roadmap remains the evidence. The Render bullet here was corrected: a docs-only merge does not move the production commit. |

**Resource use this session:** one EAS Android build (`64958ea2`); four CI runs — PR #112 once,
PR #113 three times, two of them failing on the scratch-copy identifier before the wording fix; one
Render deploy (the server merge `ad8426e`); zero OTA publications.

### Not completed

| Item | Reason |
| --- | --- |
| Single-location default observed on a phone | The production test tenant has two locations; the behaviour is only covered by Jest |
| Server reason gate exercised with a raw production request | No production credential was used for a direct `POST`; the refusal is proven in the test database and the gate is deployed |
| A same-tenant before/after for the clock | The new APK restored a different stored session (`jaffy` / royal kludge) than the one used for the before reading (`jeffy` / inplay). The clock comparison is against the phone and the ledger, and stands; a same-tenant pair would be cleaner |

### Bugs and findings

- **The defect was bigger than a date.** The old answer rendered the UTC instant under the label
  "Local time", so a member could not tell it was eight hours off without checking the clock.
- **A refused EAS build is not free.** The attempt refused by the quota incremented `versionCode`
  5 → 6 before failing; the successful build then took it to 7. The installed APK therefore reports
  versionCode 7.
- **Installing over the app restored a different session than expected.** The phone was signed in as
  `jeffy inplay` before the install and `jaffy royal kludge` after it. Data and session survived, but
  the "after" half ran in a clean tenant with no movements that day; the test records were created
  there deliberately.
- **A stock-in deep link ignored its `locationId`.** `/stock-in?...&locationId=<Main>` opened with
  "Choose a location…", while the row-level transfer prefilled its source from the same params. Not
  fixed here; recorded as the first follow-up.
- **The assistant counts a transfer twice.** Its answer lists both ledger legs as separate
  movements; Recent Activity shows one card. Accurate to the ledger, but a member may read it as a
  duplicate. Candidate for a future prompt or tool-shape change.
- **The lock screen blocked adb.** The six-digit passcode cannot be supplied over adb; the run paused
  until the owner unlocked the phone. Plan for that in future device sessions.
- **`TZ=Asia/Manila` does not work in this Git Bash.** The host's `date` ignored it and printed UTC.
  Read the phone's own zone (`getprop persist.sys.timezone`) and clock instead.

### Blockers

- None for the work above. The next EAS build is bounded by the monthly quota; the OTA path remains
  gated by the native-runtime check.

### Next priority

1. Remove the temporary build worktrees and scratch scripts, keeping the evidence directory.
2. Reproduce and fix the stock-in deep link's ignored `locationId`; add a guard that a supplied
   location is shown, not silently dropped.
3. Verify the single-location default on a one-location tenant (device or a focused test).
4. Decide whether the assistant should group the two legs of one transfer before more members see
   the current wording.
5. Keep this log's *Current position* updated at the start and end of the next session.

## 2026-11-20 — Deployment verification, health aliases and follow-up refresh

**Complete. No production data, commit, push, merge or deployment.** The follow-up to the
`7d112cc` release added four things:

- **Startup 5xx review.** The merge landed at 18:18:21Z and the serving process began at about
  18:19:01Z. Its one 5xx was at 18:19:18.513Z; by 19:24Z the same process had served 1,031
  responses (988 `2xx`, 34 `3xx`, 8 `4xx`, 1 `5xx`) and all three health signals were green. This
  is consistent with a transient readiness/startup probe, not a genuine startup failure. The
  process counter has no path and Render logs were unavailable, so the exact path is unproven. No
  startup code changed; the regression suite pins the readiness-503 signature.
- **Post-deploy SHA verifier.** `scripts/verify-production-deploy.mjs` polls `/api/health` for the
  expected SHA, then requires readiness `200` / `ready` / `db: connected` and liveness `200` /
  `live`. It is read-only and reports distinct `sha_mismatch`, `health_check_failed` and `timeout`
  failures. The `verify-production-deploy.yml` workflow runs it on `server/`-scoped `main` pushes
  and manual dispatch. The live check verified `7d112cc22f66a7c871d22e2c573313df1f493427` in 361 ms; an
  all-zero control failed in 1,083 ms with the observed commit named.
- **Bare aliases.** `GET /health` and `GET /ready` now use `createHealthHandlers()`, the same
  implementation as `/api/health` and `/api/health/ready`; there is no `/health/live` or
  `/health/ready` alias. The route inventory is 126 routes / 33 public, and the Phase 23 public
  contract declares both.
- **Ranked refresh.** `docs/INVENTORY_AI_FOLLOWUP_ASSESSMENT.md` §3 now has a 2026-11-20 top-ten
  list, adding answer provenance/scope (`PD-01`), a pre-answer data-quality gate (`PD-02`), a
  required deployment-verification gate (`PD-03`) and unit-of-measure/pack metadata (`PD-04`).
  Planning only; none is implemented.

**Verification.** New POST-DEPLOY test 5/5; Phase 23 authorization contract 21/21; OPS-2 unit
9/9 (DB suite skipped); route inventory 11/11; typecheck passed; focused ESLint on `app.ts` and
`health.routes.ts` passed; live verifier passed and mismatch control failed as designed;
documentation tests 31/31 and `check-docs` 71 active / 48 living passed; `git diff --check` passed.
No complete-suite run was made for this follow-up.

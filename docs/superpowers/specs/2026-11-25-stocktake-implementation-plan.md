# Stocktake / cycle-count implementation plan

**Date:** 2026-11-25
**Status:** Planning only. No schema, route, permission or client change is made by this document.
**Scope owner:** Inventory accuracy (FW-03)
**Baseline:** `fix/alert-monitoring-clean` at `4fb3173`, plus the uncommitted durable-audit work described in the session report.

## 1. Goal and boundaries

### Goal

Add a location stocktake that:

1. freezes a location while a count is open, so the expected quantities cannot change underneath it;
2. snapshots the expected quantity for every in-scope product at that location;
3. lets an authorised member record counted quantities, including an explicit "missing" outcome;
4. produces a variance report and requires a separate approval before stock is changed;
5. posts exactly one `ADJUSTMENT` ledger row per differing product, with the existing movement receipt, audit hand-off and duplicate protection;
6. survives a process death at every hand-off and can be resumed without posting twice;
7. keeps tenant scope, role scope, non-negative stock and auditability intact.

### Deliberately out of scope for v1

- One session spanning several locations.
- Scheduled cycle-count programmes, rotating count frequencies or automatic session creation.
- Inventory valuation, shrink accounting, cost revaluation or margin reporting.
- Supplier claims, write-off approval workflows or accounting exports.
- Offline counting or a client-side count queue.
- Changing the existing movement, transfer or purchase-order semantics.
- A new database, queue, worker framework or external service.

The design uses the existing MongoDB models, movement receipts, audit outbox, recovery scheduler, permission middleware and mobile stack.

## 2. The central decision: freeze the whole location

A count is only trustworthy if the expected quantity is stable. The plan therefore freezes the **entire location**, not just the selected category.

| Action while a session is `STARTING`, `COUNTING`, `REVIEW`, `POSTING` or `POSTING_ATTENTION` | Allowed? | Rule |
| --- | --- | --- |
| Read inventory, products, history, reports | Yes | Read-only paths are unchanged. |
| Create or edit a stocktake session / count line | Yes | Counts are not stock movements. |
| Stock-in at the frozen location | No | `409 STOCKTAKE_LOCATION_FROZEN`. |
| Stock-out at the frozen location | No | `409 STOCKTAKE_LOCATION_FROZEN`. |
| Manual adjustment at the frozen location | No | `409 STOCKTAKE_LOCATION_FROZEN`. |
| Transfer into or out of the frozen location | No | `409 STOCKTAKE_LOCATION_FROZEN`; both legs are checked. |
| Purchase-order receive into the frozen location | No | `409 STOCKTAKE_LOCATION_FROZEN`. |
| Bulk import or any future write that changes stock at the location | No | Must call the shared freeze guard; this is an implementation requirement for FW-01. |
| Stocktake posting for this session | Yes, internal only | The posting service passes the session id; public callers cannot. |
| Recovery/compensation of an older failed movement | Yes, internal only | It may complete an exact undo; approval revalidates the baseline afterwards (see §7.3). |
| Product/location/category metadata edit | Yes | No quantity effect. |
| Archive/delete a location, product or category in an open session | No | `409 STOCKTAKE_SESSION_ACTIVE`; the count must be finished or abandoned first. |
| AI assistant writes | None exist | Read-only AI tools are unaffected. |

Why not a category-only freeze: category membership is a product property, and a transfer, purchase-order receipt or adjustment can touch a product outside the category at the same location. A scope-only lock would need a second lock for every write path and would still leave shared location rows ambiguous. Freezing the location is the smallest rule that is provably complete.

Why not allow movements and "rebase" the count: a sale, receipt or transfer after the physical count can be a real physical change or a bookkeeping change. Re-basing counted quantities by ledger deltas assumes every movement corresponds to a physical event at that location and at the right time; that assumption is not recorded. The plan rejects it for v1 and documents the operational cost instead.

### Enforcement mechanism

Add one internal field to `Inventory`:

```text
stocktakeFreezeId: ObjectId | null   // the open session that owns this row
```

and one public session field:

```text
freezeActive: boolean
```

The start sequence is:

1. CAS the session from `DRAFT` to `STARTING` and set `freezeActive: true`.
2. A unique partial index on `stocktake_sessions` over
   `{ businessId: 1, locationId: 1 }` where `freezeActive: true` makes a second open
   session at the same location a duplicate-key refusal, including across processes.
3. `Inventory.updateMany({ businessId, locationId, stocktakeFreezeId: null },
   { $set: { stocktakeFreezeId: sessionId } })` marks every existing row at the location.
4. Snapshot lines from rows carrying that marker.
5. Set `snapshotCompletedAt` and move to `COUNTING`.

Every ordinary movement's inventory update includes `stocktakeFreezeId: null` in its
filter. The freeze write and the movement write therefore serialize on the row:

- movement lands first → the marker update follows and the snapshot sees the new quantity;
- marker lands first → the movement update matches no row and is refused as frozen.

For stock-in's upsert path, a row may not exist yet. The service still checks the active
session before the upsert; a new row created during a freeze is additionally detected by
the approval baseline validation because it has no snapshot line. This narrow race does
not let posting overwrite stock, and a follow-up check at approval reports the new row
rather than silently ignoring it.

The marker is internal: it must not be returned by inventory DTOs or AI tools. Add an
index for the freeze lookup (`{ businessId: 1, locationId: 1, stocktakeFreezeId: 1 }`)
and a sparse index on `stocktakeFreezeId` for release scans.

The freeze is released only by:

- `ABANDONED` from `DRAFT`/`STARTING`/`COUNTING`/`REVIEW` (no stock changed), or
- `POSTED` after every line is terminal (stock changes committed).

A session in `POSTING_ATTENTION` stays frozen. It cannot be abandoned after any line has
posted; a partial posting must be repaired, not discarded.

## 3. Data model

### 3.1 `StocktakeSession` (`stocktake_sessions`)

```text
businessId            ObjectId, required, tenant key
locationId            ObjectId, required
categoryId            ObjectId | null       // line filter only; location is still frozen
status                DRAFT | STARTING | COUNTING | REVIEW | POSTING |
                      POSTING_ATTENTION | POSTED | ABANDONED
freezeActive          Boolean, default false
freezeAcquiredAt      Date | null
snapshotStartedAt     Date | null
snapshotCompletedAt   Date | null
snapshotCursor        ObjectId | null       // last inventory row copied
lineCount             Number
countedLineCount      Number
missingLineCount      Number
varianceLineCount     Number
totalAbsoluteVariance Number
postingOperationId    String | null         // UUID generated once, at approval
postingLeaseOwner     String | null
postingLeaseUntil     Date | null
postingStartedAt      Date | null
postedAt              Date | null
postedAuditAt         Date | null
createdBy             ObjectId, required
startedBy             ObjectId | null
submittedBy           ObjectId | null
approvedBy            ObjectId | null
completedBy           ObjectId | null
abandonedBy           ObjectId | null
version               Number, default 0     // CAS for every transition
note                  String, max 500
attentionReason       String | null, max 500
```

Indexes:

```text
{ businessId: 1, status: 1, createdAt: -1, _id: -1 }   // list pages
{ businessId: 1, locationId: 1, createdAt: -1 }        // location history
{ businessId: 1, locationId: 1 } unique partial
  where { freezeActive: true }                          // one open session per location
{ status: 1, postingLeaseUntil: 1, updatedAt: 1 }       // recovery scan
```

The unique partial index is the cross-process lock. It must be created before the
feature is exposed; adding it to the existing index-readiness check is part of the first
implementation slice.

### 3.2 `StocktakeLine` (`stocktake_lines`)

```text
businessId              ObjectId, required, tenant key
sessionId               ObjectId, required
productId               ObjectId, required
productNameSnapshot     String
skuSnapshot             String
expectedQuantity        Number, required, >= 0
reservedQuantity        Number, required, >= 0
countedQuantity         Number | null, >= 0
outcome                 PENDING | COUNTED | MISSING
note                    String, max 500
countedBy               ObjectId | null
countedAt               Date | null
version                 Number, default 0
postingState            PENDING | POSTED | NO_VARIANCE | SKIPPED_MISSING | ATTENTION
adjustmentTransactionId ObjectId | null
postedAt                Date | null
postingError            String | null, max 500
```

Indexes:

```text
{ sessionId: 1, productId: 1 } unique
{ sessionId: 1, postingState: 1, _id: 1 }       // bounded posting batches
{ sessionId: 1, outcome: 1, productId: 1 }      // progress and report
{ businessId: 1, sessionId: 1 }                 // tenant teardown and defence in depth
```

`expectedQuantity` is the quantity at the freeze instant. `reservedQuantity` is the
reservation at that instant. `varianceQuantity` is derived (`countedQuantity -
expectedQuantity`) and is never stored, so it cannot drift. A zero variance is a real
result; `countedQuantity: 0` is distinct from `null` (not counted).

Product name and SKU are snapshotted so a later rename does not rewrite an old report.
The line still links to the live product id.

### 3.3 `Inventory` addition

Add the internal `stocktakeFreezeId` described in §2, default `null`, index as above.
No backfill is required: absent means `null` and Mongo's `{ stocktakeFreezeId: null }`
matches both absent and explicit null.

### 3.4 Existing models used unchanged

- `StockMovementOperation` remains the per-adjustment idempotency receipt.
- `InventoryTransaction` remains the ledger of record.
- `AuditOutbox` / `AuditLog` remain the durable audit path.
- `Inventory` remains the quantity source. A stocktake line is a plan, never a quantity
  source.

## 4. Scope and snapshot rules

### 4.1 Scope validation

- Location must belong to the caller's business and be `ACTIVE`.
- Category, if supplied, must belong to the business and be `ACTIVE`.
- Both checks happen at creation and again at start.
- The caller's businessId is taken from the session/user context, never from the body.
- Cross-tenant IDs return the same `404` as a missing resource.

### 4.2 Which rows become lines

At snapshot time, include every `Inventory` row at the location after the optional
category filter, when either:

- the row has `quantity > 0` or `reservedQuantity > 0`, or
- its product is `ACTIVE` (including a zero-quantity row, so an empty shelf can be
  confirmed).

Exclude archived products with zero quantity and zero reservations: there is nothing to
count and no live shelf to reconcile.

The category filter is applied through the product's category. The freeze still covers
every row at the location, including rows outside the category.

A session is capped at **20,000 lines**. If the count exceeds the cap, start releases the
freeze and returns `409 STOCKTAKE_TOO_LARGE` with the measured count; the caller narrows
by category. This keeps a single session and its report bounded. The cap is a named
constant and a test fixture, not a magic number in the controller.

An empty scope returns `409 STOCKTAKE_EMPTY` after releasing the freeze; an empty count
is not a useful approval unit.

### 4.3 Snapshot algorithm and crash recovery

The snapshot runs in batches (for example 500 rows), ordered by inventory `_id`:

1. Read the next page of inventory rows carrying `stocktakeFreezeId: sessionId`, after
   `snapshotCursor`, with the product/category filter.
2. `bulkWrite` line upserts with `$setOnInsert` on `{ sessionId, productId }`.
3. Update `snapshotCursor` to the last row id and repeat.
4. On completion set `lineCount` and move `STARTING → COUNTING`.

If the process dies:

- after the freeze but before the first batch, the session is still `STARTING` and a
  recovery pass can resume from `snapshotCursor: null`;
- during a batch, the unique `(sessionId, productId)` index makes the replayed batch an
  upsert, not a duplicate; `$setOnInsert` preserves the first frozen expected quantity;
- after the last batch but before the status change, recovery repeats the final empty
  page and moves to `COUNTING`.

No count editing is accepted before `snapshotCompletedAt` exists. This prevents a member
counting a half-built list.

## 5. Session lifecycle

| From | Action | To | Freeze after | Notes |
| --- | --- | --- | --- | --- |
| `DRAFT` | start | `STARTING` | on | CAS `version`; acquire freeze and begin snapshot. |
| `DRAFT` | abandon | `ABANDONED` | off | No stock changed. |
| `STARTING` | snapshot complete | `COUNTING` | on | Recovery may perform this. |
| `STARTING` | abandon | `ABANDONED` | off | Releases the marker. |
| `COUNTING` | submit | `REVIEW` | on | Requires every line resolved. |
| `COUNTING` | abandon | `ABANDONED` | off | No stock changed. |
| `REVIEW` | reopen | `COUNTING` | on | Preserves counts; permits corrections. |
| `REVIEW` | resnapshot | `COUNTING` | on | Refreshes expected values; resets affected lines (see §7.3). |
| `REVIEW` | approve | `POSTING` | on | Generates `postingOperationId`; no stock change yet. |
| `REVIEW` | abandon | `ABANDONED` | off | No stock changed. |
| `POSTING` | all lines terminal | `POSTED` | off after commit | CAS to `POSTED`, then release markers. |
| `POSTING` | any line attention | `POSTING_ATTENTION` | on | Freeze retained; retry only. |
| `POSTING_ATTENTION` | retry | `POSTING` | on | Resets selected attention lines to pending. |
| `POSTING_ATTENTION` | resolve all | `POSTED` | off | Only when every line is terminal. |
| `POSTED` / `ABANDONED` | — | — | — | Terminal; no reopen, no delete. |

Every transition is a conditional `findOneAndUpdate` on
`{ _id, businessId, status, version }` with `$inc: { version: 1 }`. A stale transition
returns `409 STOCKTAKE_VERSION_CONFLICT` and changes nothing. This is what makes a
double-clicked approve or a retried request harmless.

There is no transition from `POSTING` or `POSTING_ATTENTION` to `ABANDONED`. Once a
single line has posted, abandoning would leave stock changed and the session saying it
was not. Repair is the only exit.

## 6. Permissions and API

### 6.1 Permissions

Add two catalogue entries and wire both:

| Permission | OWNER | ADMIN | MANAGER | STAFF | Used for |
| --- | --- | --- | --- | --- | --- |
| `inventory.stocktake.count` | yes | yes | yes | yes | Read a session, enter counts, submit. |
| `inventory.stocktake.manage` | yes | yes | yes | no | Create, start, resnapshot, reopen, approve, retry, abandon. |

`inventory.view` remains required for list/detail reads. Both new permissions are actual
enforcement points, so they must not be added to `CATALOGUE_ONLY_PERMISSIONS`. Update
`phase22-authorization-contract.test.mjs`, the mobile permission mirror
(`mobile/lib/permissions.ts`), the permission contract tests, and the specification's
role matrix in the same slice. STAFF can count but cannot approve; this is the v1
separation-of-duties boundary.

The approver may also have counted in v1. A strict "approver must not be the counter"
rule is documented as a future policy option, not implemented, because small teams often
have one manager on shift. The audit records both actors either way.

### 6.2 Routes

All routes are under `/api/stocktakes`, behind `requireAuth`, tenant-scoped by
`req.user.businessId`, and return the standard error envelope.

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `POST` | `/` | `inventory.stocktake.manage` | Create a `DRAFT` session (`locationId`, optional `categoryId`, `note`). |
| `GET` | `/` | `inventory.view` | Paginated list, filters `status`, `locationId`; newest first. |
| `GET` | `/:id` | `inventory.view` | Session summary and progress. |
| `POST` | `/:id/start` | `inventory.stocktake.manage` | Freeze and snapshot. |
| `GET` | `/:id/lines` | `inventory.view` | Paginated lines; filters `outcome`, `variance=nonzero`, `q`. |
| `PATCH` | `/:id/lines/:lineId` | `inventory.stocktake.count` | Set `countedQuantity`, `outcome`, `note`, with `version`. |
| `POST` | `/:id/submit` | `inventory.stocktake.count` | `COUNTING → REVIEW` after every line is resolved. |
| `POST` | `/:id/reopen` | `inventory.stocktake.manage` | `REVIEW → COUNTING`; counts preserved. |
| `POST` | `/:id/resnapshot` | `inventory.stocktake.manage` | Refresh expected values and reset changed lines. |
| `POST` | `/:id/approve` | `inventory.stocktake.manage` | Validate and claim posting; returns progress. |
| `POST` | `/:id/retry` | `inventory.stocktake.manage` | Retry attention lines or resume a stale lease. |
| `POST` | `/:id/abandon` | `inventory.stocktake.manage` | Allowed only before posting starts. |
| `GET` | `/:id/report` | `inventory.view` | JSON variance report with totals and line detail. |

`POST /:id/approve` is idempotent at the domain level: a repeat while `POSTING` returns
the current progress instead of creating a second posting operation. The existing
`Idempotency-Key` middleware may be added to create/start/approve for transport replay,
but correctness does not depend on it.

### 6.3 Request and response shapes

Create:

```json
{ "locationId": "...", "categoryId": "...", "note": "Quarterly count" }
```

Line patch:

```json
{ "countedQuantity": 17, "outcome": "COUNTED", "note": "", "version": 3 }
```

or

```json
{ "countedQuantity": null, "outcome": "MISSING", "note": "Shelf empty; item not found", "version": 3 }
```

Session response:

```json
{
  "stocktake": {
    "id": "...",
    "status": "REVIEW",
    "location": { "id": "...", "name": "Main Warehouse" },
    "category": { "id": "...", "name": "Keyboards" },
    "freezeActive": true,
    "progress": { "lines": 120, "counted": 119, "missing": 1, "varianceLines": 8 },
    "variance": { "netUnits": -14, "absoluteUnits": 21 },
    "version": 7,
    "createdAt": "...",
    "approvedAt": null
  }
}
```

The report returns per-line `productId`, name, SKU, expected, counted, variance, outcome,
posting state and adjustment transaction id. It never returns reserved quantities to a
caller without inventory view, and it never returns internal freeze ids.

### 6.4 Validation and stable errors

- `countedQuantity` is an integer from `0` to `1_000_000_000`; fractional and negative
  values are rejected before any write.
- `MISSING` requires a non-empty note. `COUNTED` requires a number.
- A line update increments `version`; a stale update returns
  `409 STOCKTAKE_LINE_CHANGED` with the current line so the client can refresh.
- Submit requires zero `PENDING` lines; otherwise `409 STOCKTAKE_INCOMPLETE` with a
  bounded list of ids.
- Approval checks every line and every current quantity; a mismatch returns
  `409 STOCKTAKE_BASELINE_CHANGED` with up to 50 changed line ids.
- A count below the frozen reserved quantity returns
  `409 STOCKTAKE_COUNT_BELOW_RESERVED`; stock must never become negative.
- A frozen-location movement returns `409 STOCKTAKE_LOCATION_FROZEN` with the session id
  (same tenant, no cross-tenant disclosure) and a stable code.
- Unknown or cross-tenant ids return `404 STOCKTAKE_NOT_FOUND`.
- A wrong state returns `409 STOCKTAKE_INVALID_STATE`.
- A duplicate open session returns `409 STOCKTAKE_ALREADY_ACTIVE`.
- A session over the line cap returns `409 STOCKTAKE_TOO_LARGE`; an empty one returns
  `409 STOCKTAKE_EMPTY`.

## 7. Variance, approval and baseline validation

### 7.1 Count and variance

For each counted line:

```text
variance = countedQuantity - expectedQuantity
absoluteVariance = abs(variance)
```

A positive variance is found stock; a negative variance is missing/shrunk stock. The
header totals sum signed and absolute variance separately, so a positive and negative
error of the same size do not cancel in the "total error" figure.

`MISSING` lines are reported and counted in the progress, but produce no adjustment.
They remain explicit evidence that the shelf was checked.

### 7.2 Submit and review

Submit requires:

- the session is `COUNTING` with a completed snapshot;
- every line has outcome `COUNTED` or `MISSING`;
- no line update is in flight (the line `version` check handles this);
- the caller has `inventory.stocktake.count`.

Submit sets `REVIEW`, records totals, `submittedBy` and `submittedAt`, and writes
`STOCKTAKE_SUBMITTED`. It does not touch stock or release the freeze.

`reopen` returns to `COUNTING` and keeps all counts. `resnapshot` is the only operation
that changes expected values while a session is open.

### 7.3 Approval baseline validation

Before approval, for every line:

1. Re-read the current inventory row for `(businessId, productId, locationId)`.
2. Require `stocktakeFreezeId === sessionId` and `quantity === expectedQuantity`.
3. Require `countedQuantity >= reservedQuantity` for counted lines.
4. Require the product and location to still be operational (not archived).

If any check fails, approval does **not** start posting. It returns
`STOCKTAKE_BASELINE_CHANGED`, leaves the session in `REVIEW`, and records the changed
line ids. The manager can:

- `resnapshot`: update `expectedQuantity` to the current frozen quantity for every line,
  reset `countedQuantity`/`outcome` only on lines whose expected value changed, and return
  to `COUNTING`; or
- investigate and reopen the count.

This closes the race where a movement began before the freeze but its write landed after
the snapshot. Recovery/compensation writes are allowed to finish even while frozen; the
baseline check detects them and refuses to overwrite the result.

A resnapshot must be audited as `STOCKTAKE_RESNAPSHOTTED` with the number of lines whose
baseline changed. It does not silently adjust stock.

### 7.4 What approval means

`REVIEW → POSTING` records `approvedBy`, `approvedAt`, `postingOperationId` (a UUID) and
`postingStartedAt`. It is an authorisation to post the frozen variance, not a claim that
posting finished. The session remains frozen until every line is terminal.

## 8. Crash-safe posting

### 8.1 Why posting is a resumable queue

The repository deliberately avoids multi-document transactions for inventory writes and
uses single-document guards plus receipts. A stocktake with many differing products
cannot be made atomic without changing that architecture. The plan therefore makes
posting **eventually complete and exactly-once per line**, not all-or-nothing:

- each line is an independent adjustment with its own idempotency key;
- the session records progress;
- a crash leaves the location frozen and a resumable queue;
- a retry cannot create a second ledger row or audit event.

This is a deliberate, documented trade-off. A partial posting can be visible for the
duration of a failure; the freeze prevents unrelated movements and the UI shows
`POSTING`/`POSTING_ATTENTION` rather than claiming success.

### 8.2 Line preparation

At approval (before the first adjustment), set posting state for every line:

- `NO_VARIANCE` when `variance === 0`;
- `SKIPPED_MISSING` when outcome is `MISSING`;
- `PENDING` when a non-zero adjustment is required.

Only `PENDING` lines call the inventory service. `NO_VARIANCE` and `SKIPPED_MISSING`
produce no ledger row and no stock audit. This makes the report say exactly why a line
did not post.

### 8.3 Claiming a posting pass

A poster claims the session with a conditional update:

```text
status: POSTING
postingLeaseUntil: null or < now
→ postingLeaseOwner = random UUID
  postingLeaseUntil = now + 2 minutes
  $inc: version
```

Only one process owns the batch. The lease is not a correctness boundary: every
adjustment is independently idempotent. It is a work-reduction boundary.

Read at most 50 `PENDING` lines ordered by `_id`, and process them sequentially (or with
a small fixed concurrency). Sequential processing keeps failure attribution simple and
avoids a burst of writes on the small production instance.

For each line, call the inventory service's internal adjustment path:

```text
productId, locationId,
quantity: countedQuantity,
expectedQuantity: expectedQuantity,       // CAS guard
stocktakeBypassSessionId: sessionId,      // only this session's freeze
idempotencyKey: `stocktake:${sessionId}:${lineId}`,
reason: `Stocktake ${session.publicReference}`,
reference: session.publicReference,
```

The key is deterministic and unique per line. The existing
`StockMovementOperation` unique `(businessId, requestKey)` index and the ledger's unique
`movementOperationId` index make a replay return the first outcome. The adjustment path
also participates in the durable audit hand-off added in this session: if the process
dies after the ledger row, the audit outbox/repair pass eventually writes the stock-in
audit.

### 8.4 Per-line outcomes

| Outcome | Line state | Session effect |
| --- | --- | --- |
| Adjustment committed and ledger row confirmed | `POSTED` + `adjustmentTransactionId` | Progress advances. |
| Adjustment returns `NO_CHANGE`, but an exact ledger row exists for the key | `POSTED` with that transaction | Treated as a replay, not an error. |
| Adjustment returns `NO_CHANGE` with no ledger row | `ATTENTION` | `POSTING_ATTENTION`; human/retry. |
| `ADJUSTMENT_CONFLICT` / baseline mismatch | `ATTENTION` | `POSTING_ATTENTION`; freeze retained. |
| Below reserved quantity | `ATTENTION` | `POSTING_ATTENTION`; no negative stock. |
| Transient DB/network error | stays `PENDING` | Lease released; a later pass retries with backoff. |
| Product/location archived unexpectedly | `ATTENTION` | `POSTING_ATTENTION`; archive guard should have prevented it. |

A line marked `POSTED` is never returned to `PENDING` by a later pass. If the session
still has pending lines, the next batch continues.

### 8.5 Finalisation and unfreeze

When no `PENDING` or `ATTENTION` lines remain:

1. Re-read the line counts in one aggregation.
2. CAS the session `POSTING → POSTED`, set `postedAt`, `completedBy`,
   `postingLeaseUntil: null`.
3. `Inventory.updateMany({ businessId, locationId, stocktakeFreezeId: sessionId },
   { $unset: { stocktakeFreezeId: 1 } })`.
4. CAS the same session to `freezeActive: false`.
5. Write `STOCKTAKE_POSTED`; set `postedAuditAt` when the audit row exists.

Order matters. The session is marked `POSTED` before markers are cleared, so a crash can
only leave a posted session still frozen (safe; a recovery pass clears it), never an
unfrozen session that can still be posted twice. If the audit write fails after step 2,
the adjustment audits are already durable; `postedAuditAt` is a small repair marker for
the session-level event.

### 8.6 Crash-window proof

| Crash point | Durable evidence | Recovery |
| --- | --- | --- |
| After session CAS to `STARTING`, before freeze markers | Session + unique `freezeActive` | Recovery re-runs marker update and snapshot. |
| After some freeze markers, before snapshot | Session `STARTING`, marker ids | Recovery resumes; markers are idempotent. |
| After a line insert, before snapshot cursor | Unique line upsert | Replayed batch is a no-op for existing lines. |
| After approval CAS, before first adjustment | Session `POSTING` + `postingOperationId` | Scheduler claims and posts. |
| After inventory write, before ledger row | Movement receipt `INVENTORY_WRITTEN` | Existing movement receipt recovery writes the exact ledger row. |
| After ledger row, before audit outbox | Ledger `auditEnqueuedAt: null` | Existing movement audit repair enqueues/delivers exactly once. |
| After adjustment, before line `POSTED` | Movement receipt completed | Retry under the same key replays the stored answer; line is marked. |
| After all lines, before session `POSTED` | All lines terminal | Recovery finalises and unfreezes. |
| After session `POSTED`, before markers cleared | Session `POSTED`, markers still set | Recovery clears markers; no second posting. |
| After unfreeze, before session audit | `postedAuditAt: null` | Dedupe-key repair writes the session event once. |

This is the same evidence-over-locks pattern as the existing PO-receive and movement
receipt recovery, so it fits the repository's operational model.

### 8.7 Recovery scheduler integration

Add `stocktakePostingRecovery.service.ts` and call it from the existing recovery pass,
under the same lease, deadline, abort signal and `maxTimeMS` rules as the other reapers:

- resume stale `STARTING` snapshots (older than 5 minutes);
- claim stale `POSTING` sessions whose lease expired (older than 2 minutes);
- process one bounded batch per session, at most 10 sessions per pass;
- finalise sessions whose lines are all terminal;
- clear freeze markers for `POSTED` sessions whose `freezeActive` is still true;
- record counts in the scheduler log (`snapshotsResumed`, `postingsResumed`,
  `linesPosted`, `finalised`, `attention`).

The pass must check `throwIfRecoveryAborted` before each batch and before every write
after an abort. It must never run a late write after the deadline. Add these to the
existing watchdog source-guard test in the same slice.

A session in `POSTING_ATTENTION` is not retried blindly. `POST /retry` resets only the
lines the operator asks to retry, after the cause is fixed; the scheduler reports it but
does not loop on it.

## 9. Audit and observability

### 9.1 Audit events

Add to `AUDIT_ACTIONS` and `AUDIT_ENTITY_TYPES`:

```text
STOCKTAKE_CREATED
STOCKTAKE_STARTED
STOCKTAKE_SUBMITTED
STOCKTAKE_REOPENED
STOCKTAKE_RESNAPSHOTTED
STOCKTAKE_APPROVED
STOCKTAKE_POSTED
STOCKTAKE_ABANDONED
STOCKTAKE_POSTING_ATTENTION

entity type: STOCKTAKE
```

Each session transition writes one event, with `entityId = sessionId`, actor, previous
and next status, line counts, variance totals and `postingOperationId` where applicable.
The dedupe key is deterministic:

```text
stocktake:<sessionId>:<action>:<resultingVersion>
```

`recordAuditOnce` makes a retried transition audit idempotent. If a session audit write
fails, `postedAuditAt`/the recovery pass can repair it without failing the stock change;
the per-adjustment audits are already covered by the durable movement path.

Each adjustment emits the existing `INVENTORY_ADJUSTED` audit through `recordMovement`,
with the stocktake reference in `reference` and the session id in metadata. No new
adjustment-audit mechanism is needed.

### 9.2 Logs and metrics

One structured log per transition and per posting batch:

```text
stocktake=<id> status=<status> lines=<n> posted=<n> attention=<n> ms=<duration>
```

Never log count notes, product names or user emails. Add health counters:

- open sessions;
- frozen locations;
- sessions in `POSTING_ATTENTION`;
- oldest open freeze age;
- posting batch failures.

Alert on:

- any `POSTING_ATTENTION`;
- `POSTING` older than 15 minutes;
- `STARTING` older than 10 minutes;
- a freeze older than 24 hours;
- repeated `STOCKTAKE_LOCATION_FROZEN` refusals at one location (possible stuck session).

The existing monitoring runbook gets a short "stuck stocktake" procedure: inspect the
session, retry, or repair the line; do not delete the session or clear markers by hand.

## 10. Automated tests

### 10.1 Unit tests (no database)

- Transition matrix: every allowed transition succeeds; every forbidden transition
  returns `STOCKTAKE_INVALID_STATE`; terminal sessions cannot move.
- Version CAS: stale transition and stale line update change nothing.
- Validation: negative/fractional counts, missing note on `MISSING`, count below
  reserved, empty and over-cap scopes.
- Permission matrix: STAFF can count/submit but cannot create/approve/abandon; ADMIN and
  MANAGER can manage; OWNER has all; unknown role denies.
- Authorization contract: both new permissions are enforced, not catalogue-only.
- Source guards: every stock-writing path calls the freeze guard; the posting path is
  the only public bypass; recovery checks abort before writes.
- Audit dedupe key is deterministic and includes the resulting version.

### 10.2 Database integration tests

Add `STOCKTAKE-SESSIONS.test.mjs`, `STOCKTAKE-FREEZE.test.mjs`,
`STOCKTAKE-POSTING.test.mjs` and `STOCKTAKE-RECOVERY.test.mjs` to
`scripts/run-tests.mjs`.

Required cases:

1. **Create/start/snapshot:** a location with several products produces one line per
   in-scope row, correct `expectedQuantity`, product/SKU snapshot, and `COUNTING`.
2. **Category filter:** only the category's products become lines; all rows at the
   location still carry the freeze marker.
3. **Tenant isolation:** another tenant's session/location/category/line returns 404 and
   cannot be read or changed.
4. **Concurrent start:** two starts for one location; exactly one wins, the loser gets
   `STOCKTAKE_ALREADY_ACTIVE`, and only one set of lines exists.
5. **Freeze:** stock-in, stock-out, adjust, transfer (both directions) and PO receive at
   the frozen location all return `STOCKTAKE_LOCATION_FROZEN` and change no quantity.
   Reads and metadata edits still succeed.
6. **Freeze race:** a movement that begins before the freeze either lands before the
   snapshot (and is included) or is refused; it cannot land after the snapshot and be
   silently overwritten.
7. **Snapshot recovery:** simulate a crash after freeze and after a partial batch;
   recovery resumes, does not duplicate lines, and preserves the first expected value.
8. **Count rules:** set, correct and clear counts; `0` is valid; `MISSING` requires a
   note; stale version conflicts; submit refuses a pending line.
9. **Review:** submit is idempotent at the state level; reopen preserves counts;
   resnapshot updates expected values and resets only changed lines.
10. **Approval validation:** baseline drift, below-reserved count, archived product and
    wrong role all refuse approval without posting anything.
11. **Variance posting:** one `ADJUSTMENT` per non-zero line, none for zero variance or
    missing lines; ledger `previousQuantity`/`newQuantity` are exact; one
    `INVENTORY_ADJUSTED` audit per adjustment.
12. **Duplicate posting:** repeated approve/posting passes and a lost response produce
    exactly one transaction and one audit per line.
13. **Crash after inventory write, before ledger:** existing movement-receipt recovery
    writes the missing ledger row, then stocktake retry marks the line posted exactly
    once.
14. **Crash after line posted, before line mark:** retry uses the receipt replay and
    does not create a sibling transaction.
15. **Partial posting:** a failure after line 3 leaves `POSTING_ATTENTION`, retains the
    freeze, shows progress, and a later retry completes the remaining lines.
16. **Finalisation:** all lines terminal → `POSTED`, freeze markers gone, location
    writable again, session audit present.
17. **Abandon:** before posting leaves inventory, ledger and audit unchanged and
    unfreezes; after any line posts, abandon is refused.
18. **No negative stock:** a count below reserved cannot post; reserved quantity is
    checked again at posting time.
19. **Large session:** a 10,000-line fixture snapshots and paginates within the agreed
    local budget, and the 20,000-line cap refuses with a useful error.
20. **Cleanup:** tenant teardown removes `stocktake_sessions` and `stocktake_lines`;
    `support.mjs` tracker cleans both; a teardown test proves zero residue.

### 10.3 Commands

```bash
cd server
MONGODB_URI='mongodb://127.0.0.1:27018/inventoryai_test_db' \
MONGODB_DB_NAME='inventoryai_test_db' \
TEST_MODE=db NODE_ENV=test JWT_SECRET='local-disposable-test-secret' \
node --test --test-concurrency=1 \
  test/STOCKTAKE-SESSIONS.test.mjs \
  test/STOCKTAKE-FREEZE.test.mjs \
  test/STOCKTAKE-POSTING.test.mjs \
  test/STOCKTAKE-RECOVERY.test.mjs
```

The existing unit suite, typecheck, focused ESLint, authorization contract, recovery
watchdog, movement audit and tenant teardown suites must also pass. No production
database is used at any point.

## 11. Implementation sequence

Each slice ends with its tests and is independently reviewable.

### Slice 1 — model, permissions, freeze, create/list/start

- Add `StocktakeSession`, `StocktakeLine`, `Inventory.stocktakeFreezeId` and the indexes.
- Add the two permissions and mobile mirror; update contract tests.
- Add create/list/get/start routes, validation, snapshot and freeze guard.
- Add the freeze guard to every ordinary inventory write path.
- Add `STOCKTAKE_CREATED`/`STOCKTAKE_STARTED` audit.
- Tests: 1–7, 19, 20; authorization and source guards.

### Slice 2 — counting and review

- Add line read/update, submit, reopen, resnapshot and report.
- Add progress/variance totals and stable errors.
- Add `STOCKTAKE_SUBMITTED`/`STOCKTAKE_REOPENED`/`STOCKTAKE_RESNAPSHOTTED`.
- Tests: 8, 9, 10; line tenant/version cases.

### Slice 3 — approval and crash-safe posting

- Add approve, posting service, per-line idempotency and finalisation.
- Add retry/attention handling and the unfreeze sequence.
- Add `STOCKTAKE_APPROVED`/`STOCKTAKE_POSTED`/`STOCKTAKE_POSTING_ATTENTION` and
  `postedAuditAt` repair.
- Add the stocktake recovery reaper to the existing scheduler and watchdog guards.
- Tests: 11–18; crash-window and scheduler cases.

### Slice 4 — mobile

- Stocktake list and status badges.
- Create/scope screen with location and optional category.
- Count screen: search/scan product, expected (optionally hidden for a blind count),
  counted input, missing reason, progress; absolute counts are safe to retry.
- Review screen: variance table, totals, approve confirmation explaining the freeze and
  the adjustments.
- Posting progress/attention screen with retry, not a success claim until `POSTED`.
- Add permission checks and screen tests; no offline queue in v1.

### Slice 5 — operations and documentation

- Update `SYSTEM_SPECIFICATION.md` (data, roles, routes, state machine).
- Add a short operator runbook: start, count, approve, what a freeze means, how to
  recover a stuck posting, why not to delete a session.
- Update `DEVELOPMENT_LOG.md`/roadmap only when implementation actually ships.
- Add the new models to tenant teardown, backup/restore coverage and index readiness.
- Run the full DB suite, unit suite, typecheck and lint before review.

## 12. Acceptance criteria

- A location can have exactly one open stocktake; a second start is refused.
- Starting a session snapshots expected quantities and freezes every stock write at the
  location; reads still work.
- A count line accepts a non-negative integer or an explicit missing outcome with a
  reason; stale edits cannot overwrite a newer count.
- A session cannot be submitted with unresolved lines.
- Variance is reported without changing stock; approval is a separate, role-gated act.
- Approval refuses if the frozen baseline changed or a count is below reservations.
- Every differing counted product produces exactly one `ADJUSTMENT` ledger row and one
  durable audit event; zero-variance and missing lines produce none.
- A crash at any hand-off is recoverable without a duplicate transaction or audit.
- A partial posting leaves the location frozen and reports `POSTING_ATTENTION`; it never
  claims success and never allows unrelated movements.
- Abandoning before posting changes no stock and releases the freeze.
- A posted session cannot be posted again, reopened or abandoned.
- All reads and writes are tenant-scoped; STAFF cannot approve; unknown roles deny.
- No path can make available quantity negative.
- Teardown and test cleanup leave no stocktake rows behind.

## 13. Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| A long count blocks all stock movement at a location. | Operational disruption. | Show the freeze clearly; alert on age; allow abandon before posting; keep sessions short; category filter reduces line count but not freeze scope. |
| A process dies during posting. | Partial stock changes and a frozen location. | Durable line states, per-line receipts, scheduler resume, `POSTING_ATTENTION`, operator retry; never auto-abandon. |
| A movement races the freeze. | Snapshot could be stale. | Row marker serializes existing rows; approval revalidates every current quantity; resnapshot path. |
| A new inventory row is created during the freeze. | It is not in the snapshot. | Session-level pre-check refuses stock-in; approval reports an unexpected row; final scope check can require resnapshot. |
| A large session creates many adjustments. | Long posting and write load. | 20,000-line cap; 50-line batches; sequential writes; scheduler backoff; progress endpoint. |
| Product/category/location archive during a count. | Posting references an archived product. | Block archives for active sessions; approval rechecks operational status. |
| A manager approves their own count. | Weak separation of duties. | Audit both actors; permission boundary is manager+; document two-person approval as a future policy. |
| Category-scoped session freezes unrelated products at the location. | Surprise for staff. | Documented rule; the UI states "this location is frozen"; narrow the location or finish the session. |
| Index creation is missed during deploy. | Duplicate sessions possible if the unique index is absent. | Add to index-readiness check; fail readiness before enabling the route. |
| Session/line collections grow without bound. | Storage and report cost. | Retain posted sessions as audit evidence; add archival/export as a later, explicit task. |
| Rollback while sessions are open. | Frozen locations with no code to release them. | Feature flag off only before exposure; drain/abandon open sessions before rollback; never delete markers manually. |

## 14. Decisions made and deliberately deferred

**Made now**

- Freeze the whole location for the session's lifetime; category only filters lines.
- One open session per location, enforced by a unique partial index.
- Counts are absolute and versioned; no offline queue.
- Approval is explicit; manager+ only; STAFF can count but not approve.
- Posting is per-line idempotent and eventually complete, not all-or-nothing.
- `POSTING_ATTENTION` retains the freeze; no abandon after a partial posting.
- Missing lines are explicit and produce no adjustment.
- No new dependency, queue or external service.

**Deferred**

- Multi-location sessions and scheduled cycle counts.
- Two-person approval and blind-count enforcement.
- Barcode-first counting and offline sync.
- Cost/valuation impact and accounting export.
- Automatic write-off or supplier claim creation.
- Session archival/retention policy.

## 15. What this plan does not change

This document is planning only. It does not add models, routes, permissions, indexes,
tests or mobile screens. It does not touch a database, deploy, or modify production. The
implementation starts only after review and approval of this plan.

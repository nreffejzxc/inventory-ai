# FW-03 — Stocktake / cycle-count sessions: implementation plan

**Status:** planning only. This document authorizes no code, schema change, migration, production data
change, deployment or mobile release. FW-01 (bulk CSV import) and its restock-to-draft-order companion
are implemented separately; this plan is deliberately scoped to stocktaking.

**Prepared:** 2026-11-21.
**Basis:** the tree at `33f9d53` with the FW-01 work, the acceptance criteria in
`docs/PLATFORM_NEXT_IMPROVEMENTS_BEYOND_DEV09.md` §FW-03, and the existing inventory, transaction,
idempotency and audit architecture described below.

---

## 1. Goal and non-goals

**Goal.** A manager can start a count for one location (optionally narrowed to one category), snapshot
the expected quantities, record physical counts, review variances, approve them, and post exactly one
inventory adjustment per differing product. A session can be paused, resumed or abandoned. Abandoning
never changes stock.

**Non-goals for this increment.**

- No multi-location count in one session. A session has exactly one location so its expected and
  counted quantities describe the same shelf.
- No automatic reorder, purchasing, transfer or stock-out creation from a variance.
- No count while the app is offline; the session is server-authoritative.
- No editing or deleting a posted adjustment. Corrections are new movements under the existing
  reversal/compensating design, not part of this plan.
- No AI write access. The assistant stays read-only.
- No new vendor or external service.

---

## 2. What the current code already provides

| Need | Existing fact the plan must use |
| --- | --- |
| Tenant scope | Every inventory/product query is filtered by the server-derived `businessId`; client-supplied business ids are never trusted. |
| Expected quantity | `Inventory` is keyed by `(businessId, productId, locationId)`; a missing row means zero stock. `quantity` and `reservedQuantity` are the authoritative figures. |
| Write a correction | `inventoryService.adjust` sets an absolute target, refuses a negative target, records one `ADJUSTMENT` transaction and one audit event. It is single-document atomic and already used by the mobile Adjust screen. |
| Retry safety | `inventoryService.adjust` has a durable `stock_movement_operations` receipt keyed by `(businessId, idempotencyKey)`. A retried post must reuse the same key per session line. |
| Transport retry | `idempotent()` middleware is mounted on movement and PO writes. It is a transport guard, not a substitute for the domain receipt. |
| Audit | `recordAudit` writes the append-only tenant trail. Inventory writes already audit themselves; a session-level event is additional evidence, not a replacement. |
| Mobile patterns | README-style list/detail screens, `SelectField`, `usePagedList`, shared `Banner`/`Button`, and the existing movement forms. No new UI framework is needed. |

**There is no stocktake model, route, service or screen today.** A stocktake must not be implemented
as a sequence of ordinary "adjust" taps on the client: that loses the snapshot, the variance review and
the proof that an abandoned session changed nothing.

---

## 3. Data model

Add one collection, `stocktake_sessions`, and keep the snapshot inside it. No inventory document is
rewritten to hold count state.

```text
StocktakeSession {
  _id
  businessId: ObjectId            // required, indexed
  locationId: ObjectId            // required; one shelf per session
  categoryId: ObjectId | null     // optional scope
  reference: String               // ST-0001, unique per business
  status: 'COUNTING' | 'PAUSED' | 'PENDING_APPROVAL' | 'POSTING' | 'POSTED' | 'ABANDONED'
  version: Number                 // optimistic concurrency for count saves
  snapshotAt: Date
  snapshotBy: ObjectId
  snapshotVersion: Number         // incremented if an approved refresh re-snapshots
  lines: [{
    lineId: String                // stable within the session; used in the movement key
    productId: ObjectId
    productName: String           // snapshot for review
    sku: String | null
    expectedQuantity: Number      // at snapshotAt
    countedQuantity: Number | null
    countedAt: Date | null
    countedBy: ObjectId | null
    note: String | null
    conflict: 'MOVED' | 'PRODUCT_ARCHIVED' | 'LOCATION_ARCHIVED' | 'RESERVED_EXCEEDS_COUNT' | null
  }]
  notes: String | null
  approvedBy: ObjectId | null
  approvedAt: Date | null
  postedBy: ObjectId | null
  postedAt: Date | null
  abandonedBy: ObjectId | null
  abandonedAt: Date | null
  postingStartedAt: Date | null
  postedLines: [{ lineId, inventoryTransactionId, previousQuantity, newQuantity }]
  createdAt, updatedAt
}
```

Indexes:

- `{ businessId: 1, reference: 1 }` unique.
- `{ businessId: 1, createdAt: -1, _id: -1 }` for the list.
- `{ businessId: 1, locationId: 1, status: 1 }` for “open count at this shelf”.

`lineId` is generated server-side (a UUID or a short random id) once and never recomputed from the
product id. The movement idempotency key is `stocktake:<sessionId>:<lineId>`; that key stays stable even
if the product name or counted quantity is edited before approval.

**Snapshot rows are immutable after posting.** Count values may change only while the session is
`COUNTING`/`PAUSED` and before approval. A posted session's lines are evidence.

### 3.1 Snapshot timing and content

The snapshot is taken **inside `start`**, after the location and optional category are validated, and
before the session is returned:

1. Load ACTIVE products in the caller's business, filtered by the category when supplied.
2. Load inventory rows for those products at the chosen location only.
3. For each product, `expectedQuantity = inventory.quantity ?? 0`; a missing row is zero, not absent.
4. Copy `productName` and `sku` into the line so a later rename does not rewrite what was counted.
5. Store `snapshotAt` and `snapshotVersion: 1`; write `STOCKTAKE_STARTED` once.

The snapshot is a **read**; starting a session creates no inventory or transaction row. A 50,000-product
catalogue must be bounded: use the existing aggregate/filter shapes and cap a session at
`STOCKTAKE_LINES_MAX = 2,000` (a category/location count above the cap is refused with
`STOCKTAKE_TOO_LARGE`; the operator narrows the category). The cap is a review decision, not a claim
that 2,000 is the right number for every tenant.

### 3.2 Count entry

`PATCH /api/stocktakes/:id/counts` accepts a bounded array of `{ lineId, countedQuantity, note? }`.

- `countedQuantity` is a whole number ≥ 0. A negative count is impossible, not a variance.
- Lines must belong to the session; a foreign/unknown line is `400`.
- Duplicate `lineId` in one request is `400`.
- `version` is required and must equal the session's current version. A stale save returns
  `409 STOCKTAKE_VERSION_CONFLICT` with the fresh session; the client re-renders rather than
  overwriting another counter's work.
- Saving a count writes no inventory and one audit event (`STOCKTAKE_COUNTS_SAVED`) with the session
  id, location, line count and version. It does not audit each product name or quantity.

A count is **not** an adjustment. The variance (`countedQuantity - expectedQuantity`) is derived, never
stored as a second source of truth.

---

## 4. Lifecycle and role boundaries

```text
COUNTING ⇄ PAUSED
COUNTING/PAUSED -> PENDING_APPROVAL (submit for review)
PENDING_APPROVAL -> COUNTING (send back for recount)
COUNTING/PAUSED/PENDING_APPROVAL -> ABANDONED
PENDING_APPROVAL -> POSTING -> POSTED
```

- Any authenticated member with `inventory.view` may start a count and save counts. Counts are
  operational work; a STAFF member can do them.
- Moving a session to `PENDING_APPROVAL`, approving, posting and abandoning require
  `inventory.manage` (OWNER, ADMIN, MANAGER). Posting is a stock write, so `STAFF` must be refused by
  the route and again by the service.
- The creator cannot approve their own count if the business has more than one manager? **No** — do not
  invent a segregation-of-duties rule in this increment. Record `approvedBy`; a later audit can show
  whether the same person counted and approved. A configurable dual-control rule is a follow-up.
- A session is tenant-scoped on every read and write. A cross-tenant id is `404`, never `403`, so the
  route does not reveal another tenant's record.

### 4.1 Pause, resume, abandon

- **Pause** changes `COUNTING -> PAUSED` and writes `STOCKTAKE_PAUSED`. It changes no line, no
  inventory and no transaction.
- **Resume** changes `PAUSED -> COUNTING` and writes `STOCKTAKE_RESUMED`. The snapshot is unchanged.
- **Abandon** is allowed from `COUNTING`, `PAUSED` or `PENDING_APPROVAL`. It sets `ABANDONED`, stores
  the actor/time and writes `STOCKTAKE_ABANDONED`. It deliberately calls **no** inventory service.
  A test must read inventory, inventory transactions and stock-movement receipts before and after and
  prove no difference (the session/audit rows are the only allowed change).
- Abandon is refused from `POSTING` and `POSTED` (`409 STOCKTAKE_NOT_ABANDONABLE`) because stock may
  already have moved. A partial posting needs the documented recovery path in §6, not a misleading
  “abandoned” flag.

---

## 5. Concurrent stock movements — the policy

**A count does not freeze the warehouse.** Blocking every stock-in/out/transfer for the duration of a
count would make the feature unusable on a busy shelf and would require a second, global lock path.
Movements are allowed, and the session detects the consequence.

The rule:

1. The expected quantity is the value at `snapshotAt`.
2. At **approval** and again at **posting**, re-read the current inventory row for each line.
3. If current `quantity` differs from `expectedQuantity`, mark the line `conflict: 'MOVED'` and refuse
   the transition with `409 STOCKTAKE_ROWS_MOVED`. No adjustment is written.
4. The response carries the affected `lineId`s and the current/expected values, but not another
   tenant's data and not unrelated rows.
5. The operator can:
   - recount the affected lines against the current shelf and save them (the count remains the
     physical truth); then submit for approval again, or
   - **refresh the snapshot** (a manager-only action) which sets `expectedQuantity` to the current
     quantity, increments `snapshotVersion`, marks all counted lines `conflict: null` only after an
     explicit confirmation, and audits `STOCKTAKE_RESNAPSHOTTED`. Counted quantities are preserved;
     the operator must re-review the variance because the baseline moved.
6. A product archived or a location archived between snapshot and posting is a conflict
   (`PRODUCT_ARCHIVED`/`LOCATION_ARCHIVED`). An archived product cannot be adjusted by
   `inventoryService.adjust`; the session must be abandoned or the line excluded after a fresh count.
7. A count below `reservedQuantity` is `RESERVED_EXCEEDS_COUNT`: the target cannot be written without
   making available stock negative. The operator must resolve the reservation or abandon the count.

This is a compare-and-refuse rule, not a compare-and-swap claim over the inventory document. It is
safe because it happens **before** any adjustment; the actual adjustment remains the existing
single-document atomic write with its own guard. There is a small race between the final re-read and
the first adjustment; the adjustment's own `previousQuantity` result is compared with the expected
snapshot, and a mismatch stops the loop and reports a partial posting (see §6). Do not claim the
snapshot check and the adjustment are one transaction.

**Negative stock:** all counted quantities are ≥ 0; the target is the count; the existing adjust path
refuses a negative target and a target below reserved. No new negative-stock path is introduced.

---

## 6. Approval and posting

### 6.1 Approval

`POST /api/stocktakes/:id/approve` (MANAGER+):

1. Load `{ _id, businessId }`; require status `PENDING_APPROVAL`.
2. Verify every line has a count; a missing count is `409 STOCKTAKE_INCOMPLETE`.
3. Re-read current inventory for the selected location and compare each line's current quantity with
   its expected quantity. Refuse with `STOCKTAKE_ROWS_MOVED` and the conflict list if any differ.
4. Set `approvedBy`, `approvedAt`, status `POSTING`? **No.** Approval is a review decision, not a stock
   write. Keep `PENDING_APPROVAL` and record approval; posting is a separate explicit action. This
   prevents an approval from silently becoming a write.
5. Write `STOCKTAKE_APPROVED` with `lineCount`, `varianceLineCount`, `netVariance` and the location.
   No product names or counted rows in metadata.

A later movement invalidates the approval; the post step rechecks and returns `STOCKTAKE_ROWS_MOVED`.
The approval row remains as evidence of what was reviewed, not as authority to write stale numbers.

### 6.2 Posting — claim first, one adjustment per variance

`POST /api/stocktakes/:id/post` (MANAGER+, `idempotent()`):

1. Atomically claim:
   `findOneAndUpdate({_id, businessId, status:'PENDING_APPROVAL'}, {$set:{status:'POSTING', postingStartedAt: now, postedBy: userId}}, {new:true})`.
   A null result is `409 STOCKTAKE_NOT_READY` (or `STOCKTAKE_ALREADY_POSTING`/`STOCKTAKE_POSTED` when
   the current status says so). Only one post call can own the session.
2. For each line with `countedQuantity !== expectedQuantity` (derived variance, including negative):
   - Re-read the current row.
   - If current quantity differs from `expectedQuantity`, stop before that line, mark the session
     `PENDING_APPROVAL` (or `POSTING` with a conflict marker), and return
     `409 STOCKTAKE_ROWS_MOVED` with `posted` lines that already landed. The client must not retry
     blindly; the operator re-reviews.
   - If current quantity equals the snapshot, call
     `inventoryService.adjust(businessId, userId, { productId, locationId, quantity: countedQuantity, reason: 'Stocktake <reference>', idempotencyKey: 'stocktake:<sessionId>:<lineId>' })`.
   - The existing durable receipt makes a retry of the same line a replay, not a second adjustment.
   - Append `{lineId, inventoryTransactionId, previousQuantity, newQuantity}` to `postedLines` only
     after the adjust returns. Do not append a line that failed.
3. Zero-variance lines produce **no** adjustment and no transaction.
4. When every line is processed, set status `POSTED`, `postedAt`, and write `STOCKTAKE_POSTED` with
   `lineCount`, `varianceLineCount`, `postedCount`, `netVariance`, location, and `postedLines` count.
   Each adjustment already wrote its own `INVENTORY_ADJUSTED` audit; the session audit is the summary,
   not a duplicate of every row.
5. Return the fresh session with `postedLines` and a summary.

**Partial-failure contract.** There is no multi-document transaction. If the process dies after some
adjustments, the session remains `POSTING` with the lines recorded in `postedLines` and the durable
movement receipts for the rest. A retry with a **new** post request (same session) must:
- load `postedLines` and skip them;
- for every other line, use the same deterministic key (replay if it already landed);
- complete the remaining lines; or
- stop on a contradiction (`current != expected`, archived product, reserved conflict) and report the
  exact landed lines.

Never delete or rewrite a transaction to “roll back” a posting. The ledger is append-only. A session
that cannot be completed is `POSTING`/`REQUIRES_ATTENTION` (name the status explicitly in the
implementation) and is surfaced to an operator; it is never reported as `POSTED` or `ABANDONED`.

### 6.3 Posting is idempotent

Two layers, both required:

- `idempotent()` on the HTTP route deduplicates a retried delivery.
- The session claim prevents a second concurrent post even under different keys, and the per-line
  `stocktake:<session>:<line>` key makes each adjustment a durable replay.
- A second post after `POSTED` returns `409 STOCKTAKE_ALREADY_POSTED` with the stored summary; it does
  not write a second adjustment.

---

## 7. API surface and validation

```text
POST   /api/stocktakes                    inventory.view   start (snapshot; no stock write)
GET    /api/stocktakes                    inventory.view   list (status/location, paginated)
GET    /api/stocktakes/:id                inventory.view   detail + lines/variance
PATCH  /api/stocktakes/:id/counts         inventory.view   save counts (version required)
POST   /api/stocktakes/:id/pause          inventory.view   COUNTING -> PAUSED
POST   /api/stocktakes/:id/resume         inventory.view   PAUSED -> COUNTING
POST   /api/stocktakes/:id/submit         inventory.view   -> PENDING_APPROVAL (all lines counted)
POST   /api/stocktakes/:id/approve        inventory.manage PENDING_APPROVAL -> approved record
POST   /api/stocktakes/:id/post           inventory.manage claim + adjustments + POSTED
POST   /api/stocktakes/:id/resnapshot     inventory.manage refresh expected after MOVED conflict
POST   /api/stocktakes/:id/abandon        inventory.manage -> ABANDONED, no stock calls
```

- `POST /api/stocktakes` is `idempotent()` because a retried start must not create two sessions. The
  body contains `locationId`, optional `categoryId`, optional `notes`; the server allocates the
  reference. The client never sends `businessId`, a snapshot quantity or a transaction id.
- `/post` is `idempotent()`. `/approve` and `/counts` are safe to retry but the version/status guards
  are authoritative; adding `idempotent()` to them is a small consistency improvement, not a
  requirement for stock integrity.
- All array bodies are bounded (`STOCKTAKE_LINES_MAX = 2,000`; count saves at most 500 lines per
  request). `notes` is bounded to the existing notes cap.
- Counts are whole numbers ≥ 0. `version` is a non-negative integer.
- Every mutation re-loads the session by `{_id, businessId}`; an unknown id is `404 STOCKTAKE_NOT_FOUND`.
- The detail DTO exposes `reference`, `status`, location, category, timestamps, line count, variance
  count, `canApprove`/`canPost` derived from the role, and the lines. It never exposes another
  tenant's data and never exposes the raw idempotency key.

---

## 8. Audit records

Add to `AUDIT_ACTIONS`:

```text
STOCKTAKE_STARTED
STOCKTAKE_COUNTS_SAVED
STOCKTAKE_PAUSED
STOCKTAKE_RESUMED
STOCKTAKE_SUBMITTED
STOCKTAKE_RESNAPSHOTTED
STOCKTAKE_APPROVED
STOCKTAKE_POSTED
STOCKTAKE_ABANDONED
```

Entity type `STOCKTAKE`, `entityId` = session id.

Metadata is summary-only and stable:

- `reference`, `locationId`, `categoryId`, `lineCount`, `countedLineCount`, `varianceLineCount`,
  `netVariance`, `snapshotVersion`, `fromStatus`, `toStatus`.
- No product names, SKUs, counted rows, credentials, tokens or raw request bodies.
- The per-product evidence is the existing `INVENTORY_ADJUSTED` audit written by `adjust`, plus the
  session's `postedLines` transaction ids.

Audit failures follow the existing rule: they never roll back a durable movement. They are logged and
monitored; a stocktake must not be reported as failed after its adjustments committed merely because
the summary audit insert failed.

---

## 9. Tests that must exist before this is called complete

### Unit (no database)

- State machine: every allowed/refused transition, including pause/resume/abandon from the wrong state.
- Count validation: negative, non-integer, missing line, duplicate line, stale version, over-cap.
- Variance arithmetic: count − expected, including zero and negative variance.
- Conflict detection for MOVED, PRODUCT_ARCHIVED, LOCATION_ARCHIVED, RESERVED_EXCEEDS_COUNT.
- Posting plan skips zero-variance lines and uses exactly one deterministic key per varying line.
- Permission/route bindings: STAFF cannot approve/post; MANAGER/OWNER/ADMIN can; tenant id is not
  accepted from the body.
- Audit metadata contains no product name/SKU/row content.

### Database-backed

1. **Start** snapshots expected quantities at the selected location, includes a product with no
   inventory row as expected 0, excludes another location's quantity, and creates zero inventory and
   zero inventory-transaction rows.
2. **Count + variance**: save counts, read detail, assert variance exactly; saving counts writes no
   stock.
3. **Pause/resume** preserve lines, version and snapshot; no stock movement.
4. **Abandon changes no inventory**: read every inventory row, transaction and movement receipt before
   and after `abandon`; assert byte-for-byte unchanged. The session becomes `ABANDONED` and one audit
   row exists.
5. **Post** from an approved session writes exactly one `ADJUSTMENT` per differing product, none for
   equal products, and the new quantity equals the count. Assert one transaction per variance, one
   session `STOCKTAKE_POSTED`, and the existing `INVENTORY_ADJUSTED` rows.
6. **Post twice / same key** returns one result and one set of adjustments; after `POSTED` the second
   call is `409 STOCKTAKE_ALREADY_POSTED`.
7. **Concurrent movement**: stock-in after the snapshot but before post returns
   `409 STOCKTAKE_ROWS_MOVED`, writes no adjustment for the moved line, and leaves the session
   re-reviewable. A resnapshot + recount + approve + post then succeeds with the new baseline.
8. **Reserved conflict** (count below reserved) writes no adjustment and returns the stable code.
9. **Archived product/location** writes no adjustment and reports the conflict.
10. **Tenant isolation**: another business cannot read, count, approve, post or abandon the session;
    its own identical reference and location names do not collide.
11. **Partial posting recovery**: force a failure after the first adjustment (the existing test-only
    post-commit fault seam is a model, but this must fail before the session is marked POSTED), retry,
    and prove the first line is not adjusted twice while the remaining lines complete.
12. **Audit**: one start, one counts-save, one approval, one post, one abandon per action as applicable;
    no row contents; the summary counts match the lines.

**Regression boundary:** the existing `phase04-inventory`, `phase07a-inventory-compensation`,
`INVENTORY-IDEMPOTENCY`, `MOVEMENT-RECEIPT-RECOVERY` and phase13 PO/receiving suites must remain green,
because posting reuses `adjust` and must not alter their contracts.

---

## 10. Mobile screens (planned, not implemented)

1. **Stocktakes list** — reference, location, status, snapshot age, variance count; start action for
   `inventory.view`.
2. **Start sheet** — one location, optional category, notes. The explainer says a snapshot is taken
   and no stock changes when starting.
3. **Count screen** — expected, counted input, computed variance, per-line note; save with the current
   `version`; pause/resume; a visible “last saved” state. Do not auto-submit.
4. **Review screen** — variance-only summary, total positive/negative units, conflict banner, submit
   for approval. A manager sees Approve/Post; a staff member sees “waiting for approval”.
5. **Post confirmation** — states exactly how many adjustments will be written and that each creates a
   transaction; no issue/send language. The result screen shows posted line count and reference.
6. **Abandon confirmation** — explicitly says stock will not change.
7. **Conflict state** — stale rows listed with current vs snapshot values and a Refresh/Resnapshot
   action restricted to managers.

The screens follow existing `Screen`, `ListScreen`, `Banner`, `SelectField`, `Button` and
`usePagedList` patterns. No new dependency is required.

---

## 11. Acceptance criteria

- Starting a count snapshots the selected location's expected quantities and writes no stock.
- A count cannot post twice; every posted difference creates exactly one transaction and the session
  audit.
- An abandoned session leaves inventory, transactions and movement receipts unchanged.
- A concurrent movement is detected and either blocks posting with a stable conflict code or is
  handled by the documented resnapshot rule; it is never silently overwritten.
- No adjustment produces negative stock or a target below reserved quantity.
- Tenant scope is enforced on every route and service call.
- The count and approval roles are server-enforced, not just hidden in the UI.
- Audit metadata is summary-only and every posted adjustment is traceable through `postedLines`.
- A partial posting is visible as partial and recoverable; it is never reported as a clean success or
  as an abandon.

---

## 12. Rollout and rollback

**Rollout:** additive collection and routes; no migration of existing inventory. Ship read/start/count
first, then approval/posting behind the same routes after the DB tests above are green. Do not enable a
mobile action until the server contract is deployed and the workerd/Node tests pass. No production data
is needed; a disposable test tenant is enough.

**Rollback:** hide the mobile entry points and disable the routes; revert the server commit. The
`stocktake_sessions` collection can remain without affecting old code. Posting is the only write path;
if it is disabled after a partial post, existing ledger rows remain valid history and the session is
left visibly `POSTING` for an operator. Never delete posted transactions or sessions to roll back.

---

## 13. Open decisions for the implementation review

These are deliberately not guessed here:

1. **Line cap** — 2,000 is a starting bound; measure the snapshot aggregate and page size against the
   seeded 50,000-product tenant before freezing it.
2. **Who may count** — this plan allows any member with `inventory.view`. If the owner wants counts
   restricted to managers, that is a one-line route change but a different operational model.
3. **Dual control** — whether the same person may count and approve. This plan records both actors but
   does not forbid it.
4. **Resnapshot policy** — whether it is always manager-only and whether it preserves or clears counts.
   This plan preserves counts and requires re-review; clearing would force a full recount.
5. **Partial-posting status name** — `POSTING` plus `postedLines` is the minimal visible state. A
   separate `POSTING_ATTENTION` is clearer but adds a status the UI must handle.

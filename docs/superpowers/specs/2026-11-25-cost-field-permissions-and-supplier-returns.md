# Cost field permissions and supplier returns — design

**Status:** planning and audit only. This document does not implement a cost-field change and does
not implement supplier returns. No production database, deployment or paid service is involved.

**Reviewed:** 2026-11-25
**Scope:** the catalog read surface and a future supplier-return/credit-note workflow tied to existing
purchase-order receipt lines. The timeout and disposable-backup work is reported separately in the
session log and is not part of this design.

---

## Part A — `costPrice` and margin exposure

### A.1 Finding

The exposure is real and confirmed over HTTP, not only by source inspection.

| Evidence | Result |
| --- | --- |
| `GET /api/products/:id` as STAFF | 200 with `costPrice: 4`, `sellingPrice: 10` |
| `GET /api/products?q=...` as STAFF | 200 with the same `costPrice` on the row |
| STAFF list permission | `PERMISSIONS.PRODUCTS_VIEW` is granted to `STAFF` in `server/src/constants/roles.ts` |
| Product serializer | `toProductDTO` always emits `costPrice` in `server/src/services/product.service.ts` |
| Product routes | list, barcode, and detail all use `PRODUCTS_VIEW` in `server/src/routes/products.routes.ts` |
| Mobile detail | `mobile/app/(app)/products/[id]/index.tsx` renders a “Cost price” field with no role guard |
| Mobile scan | `mobile/app/(app)/scan.tsx` renders the same field for a barcode lookup |
| Mobile margin | No margin field is returned or computed in the mobile tree; a reader can derive it as `sellingPrice - costPrice` from the two exposed values |

`reorderItemPublic` already omits `costPrice`, and the AI tool rows already omit it. The ordinary
catalog list, detail, and barcode DTO are the gaps.

### A.2 Proposed field permission

Add one capability, **`products.cost.view`**, to the server permission catalogue and the mobile mirror.

- **Granted to:** `OWNER`, `ADMIN`, `MANAGER`.
- **Not granted to:** `STAFF`.
- **Controls:** `costPrice`, any future stored cost field, and any server-computed margin/profit
  field. Margin is derived, so hiding cost is sufficient today; a future margin field must use the
  same capability rather than a second one.
- **Does not control:** `sellingPrice`, the catalog, stock, or the existing `products.manage`
  mutation gate. A role can hold `products.view` without holding `products.cost.view`.

The server remains the security boundary. The controller derives the caller's field visibility from
the authenticated role and passes a single `includeCost` flag into the serializer:

- `GET /api/products`
- `GET /api/products/:id`
- `GET /api/products/barcode`
- any future product read that returns the ordinary DTO

When `includeCost` is false, **omit the `costPrice` key** rather than returning `null` or `0`. An
absent key is unambiguous and keeps a client from displaying a false zero. The mobile `Product` type
already makes `costPrice` optional, so the client change is compatible.

`reorderItemPublic` should keep omitting cost. Internal readers such as the currency audit and the
AI tools keep their current rules; the AI prompt already states that cost is internal.

### A.3 API tests

Add to the product/authorization suites:

1. STAFF `GET /api/products/:id` returns 200 but has no own-property `costPrice`; `sellingPrice` and
   `currency` remain.
2. STAFF list rows have no `costPrice`; the list remains paginated and searchable.
3. STAFF barcode lookup returns no `costPrice`; barcode lookup remains tenant-scoped.
4. MANAGER, ADMIN, and OWNER reads still return the recorded `costPrice` (including `0`).
5. STAFF `PATCH /api/products/:id` with `costPrice` remains 403; the field permission does not
   accidentally grant a write.
6. A source/authorization-contract guard pins the new permission to its route/serializer use and
   pins the mobile role mirror.
7. Existing AI-tool tests continue to assert that no assistant row contains `costPrice`.

### A.4 Mobile tests

1. Product detail as STAFF has no “Cost price” field; as MANAGER/OWNER it does.
2. Scan result as STAFF has no “Cost price” field; as MANAGER/OWNER it does.
3. The product form is already a manage-only surface; add a route/role test proving STAFF cannot
   reach it and that a manager's cost input still round-trips.
4. A permissions-mirror test asserts `canViewProductCost` is true only for OWNER/ADMIN/MANAGER.
5. Snapshot/accessibility test: hiding the field leaves no empty label or separator.

### A.5 Rollout and decisions

- This is a **response-shape change** for STAFF. It is intentional, but release notes must say that
  a STAFF client should no longer expect `costPrice`.
- No database migration is required.
- Decision: should MANAGER retain cost visibility? Recommendation: yes; MANAGER already holds
  `products.manage` and uses cost for purchasing. If the owner wants MANAGER excluded, only the
  role grant changes; the serializer and tests stay the same.
- Decision: should the mobile UI show a “cost hidden” explanation? Recommendation: no; omit the
  row entirely rather than drawing attention to an internal field.

---

## Part B — Supplier returns and credit notes (planning only)

### B.1 Why the receipt line is the anchor

The current PO receipt is the only durable proof that specific stock arrived:

- `purchaseOrder.receipts[]` stores one receiving event per line.
- Each receipt line stores `productId`, `quantity`, `inventoryTransactionId`,
  `previousQuantity`, and `newQuantity`.
- The linked `inventory_transactions` row is the stock-in ledger entry.
- The PO stores the supplier, receiving location, and item snapshots.

A supplier return must therefore be created **from a receipt line**, not from a PO item or an
arbitrary product. Returning “10 units of product X” without naming the receipt cannot support a
quantity cap or a supplier credit.

**Schema gap:** receipt and receipt-line subdocuments currently have `_id: false` and no per-line
cost snapshot. Before returns are implemented, add:

- `receiptId` on each receipt (a stable `ObjectId`, generated at receive time)
- `lineId` on each receipt line (a stable `ObjectId`, generated at receive time)
- `unitCost` snapshot on the receipt line, copied from the PO item at receive time
- `returnedQuantity` (durable completed returns) and `returningQuantity` (in-flight reservation)

Historical receipts have no ids. The safe rollout is to mark them non-returnable (or derive a
deterministic legacy key) rather than guessing a line identity. Do not rewrite historical receipt
documents merely to backfill ids without an owner-approved migration.

### B.2 Proposed documents

**`SupplierReturn`** (new collection, tenant-scoped):

```text
_id, businessId, number (SR-0001), supplierId, purchaseOrderId,
locationId (the PO's receiving location, immutable),
status: DRAFT | OPEN | COMPLETED | CANCELED,
reason, requestKey (unique per business), requestFingerprint,
lines: [{
  receiptId, lineId, productId, quantity, unitCost, currency,
  inventoryTransactionId (the stock-out, once applied),
  phase: CLAIMED | MOVED | COMPLETED | REQUIRES_ATTENTION
}],
completedAt, completedBy,
credit: {
  status: PENDING | RECORDED | DISPUTED,
  supplierReference, creditNoteDate, amount, currency, recordedAt, recordedBy, note
},
createdAt, updatedAt
```

**Indexes:** unique `(businessId, number)`, unique partial `(businessId, requestKey)` when a key is
present, `(businessId, purchaseOrderId)`, `(businessId, supplierId)`, and
`(businessId, status, createdAt)`.

**Inventory traceability:** add optional `supplierReturnId` and `supplierReturnLineId` to the
inventory movement input and the `InventoryTransaction` model. The stock-out must be traceable to
the return line without parsing a display reference. `reference` alone is not an identity.

### B.3 Quantity caps and claim-first reservation

For every return line, the server resolves the PO and receipt, then enforces:

```text
1 <= requested <= receiptLine.quantity
                - receiptLine.returnedQuantity
                - receiptLine.returningQuantity
```

The check and reservation happen in one atomic receipt-line update. A separate pre-read is only
for a friendly error; it is not the concurrency guard. Reject duplicate receipt-line ids in one
request, unknown/foreign lines, and a line whose PO/supplier/location does not match the return.

The cap is **per receipt line**, not per product: two receipts of the same product are separate
sources, and returning against one must not consume the other's cap. Multiple partial returns are
allowed until the line is exhausted. A completed return moves `returningQuantity` to
`returnedQuantity`; a failed/canceled return releases the reservation.

### B.4 Stock-out rules

- **Location:** the PO's receiving location. Do not let the client choose another location; that
  would make the return look like it came from stock the supplier never delivered there.
- **Movement:** call the existing `inventoryService.stockOut` with
  `reason: 'Supplier return'`, `reference: return.number`, a stable idempotency key, and the new
  `supplierReturnId`/`supplierReturnLineId` fields.
- **No negative stock:** the existing atomic available-quantity guard is authoritative. If the
  receiving location does not currently hold enough, reject the return with 409
  `INSUFFICIENT_STOCK`; the operator must transfer stock back to that location first. Do not
  silently borrow from another location.
- **All-or-nothing by default:** reserve every line first, then stock out each line. A later line
  failure compensates earlier stock-outs using the existing quantity-anchored stock-in undo and
  releases all reservations, so a credit note is never issued for a partially applied batch. A
  future `allowPartial` flag would need its own explicit UI and credit semantics; do not add one
  in the first implementation.
- **Idempotency:** the return create/complete endpoints require `Idempotency-Key`; the same key and
  same body replays the stored result, and a changed body returns 422
  `IDEMPOTENCY_KEY_REUSED`. The stock-out call uses a stable per-line key derived from the return
  and line ids so an ambiguous response cannot move stock twice.
- **Archived product/location:** refuse before any write, using the existing operational checks.

### B.5 Status and credit-note flow

1. `POST /api/purchase-orders/:id/returns` creates a `DRAFT` or `OPEN` return with receipt-line
   references and quantities. `DRAFT` does not reserve stock; `OPEN` is the reserved, ready state.
2. `POST /api/supplier-returns/:id/complete` validates caps, reserves, stocks out, and atomically
   marks lines `COMPLETED` and the return `COMPLETED`. The supplier credit is `PENDING`.
3. `POST /api/supplier-returns/:id/credit` records the supplier's credit-note number, date, amount,
   currency and optional note. It is a separate event because stock can leave before the supplier
   issues the credit, and a credit can be disputed.
4. `POST /api/supplier-returns/:id/cancel` releases reservations only while no line is `MOVED` or
   `COMPLETED`; a completed return is not cancelable. Stock reversal requires a separate,
   explicitly audited correction, never a silent cancel.
5. A credit amount may be **less than** the expected `quantity × unitCost` (supplier deduction,
   freight, dispute), but not greater without an explicit owner override. Currency must match the
   receipt-line currency; no FX conversion is invented.

`creditStatus` is independent of `status`: a `COMPLETED` return can remain `PENDING` until the
supplier document arrives. Do not make `COMPLETED` wait on credit.

### B.6 Audit events

Add these first-class actions and a `SUPPLIER_RETURN` entity type:

- `SUPPLIER_RETURN_CREATED` — header and receipt-line references, no cost amount required.
- `SUPPLIER_RETURN_COMPLETED` — return id, PO id, supplier id, location id, each line's quantity,
  receipt line id, stock-out transaction id; this is the stock-movement audit in addition to the
  existing `INVENTORY_STOCK_OUT` row.
- `SUPPLIER_RETURN_CANCELED` — reason and actor.
- `SUPPLIER_CREDIT_RECORDED` — supplier reference, amount, currency, date, and whether it differs
  from the expected amount.
- `SUPPLIER_RETURN_RECOVERED` — only when a reaper proves an interrupted stock-out/completion;
  include the proof and never invent stock.

Use stable dedupe keys (`supplier-return:<id>:completed`, `supplier-return:<id>:credit`) and the
existing audit outbox/dedupe path. The stock-out's own audit remains the ledger-level event; the
return audit is the commercial event. Never put a bank account, tax id or attachment contents in
audit metadata.

### B.7 Recovery

The completion sequence has a crash window between the stock-out and the return-line completion.
Mirror the PO receive recovery pattern:

- The stock-out's `InventoryTransaction` carries `supplierReturnId`/`supplierReturnLineId`.
- A line is `MOVED` once the stock-out commit is proven; that is the recovery marker.
- A scheduled/operator reaper may complete the return from the ledger proof only when the exact
  transaction, product, location, quantity and receipt line all match.
- Anything ambiguous becomes `REQUIRES_ATTENTION`; never auto-credit, never delete a ledger row,
  and never reverse a return whose stock has since moved.
- Reuse the movement-receipt/PO-claim recovery style and the existing lease; do not add a
  background loop with unbounded queries.

### B.8 API and permissions

Suggested routes:

```text
GET  /api/purchase-orders/:id/returns        purchase-orders.view
POST /api/purchase-orders/:id/returns        purchase-orders.manage or new supplier-returns.manage
GET  /api/supplier-returns/:id               purchase-orders.view
POST /api/supplier-returns/:id/complete      supplier-returns.manage
POST /api/supplier-returns/:id/cancel        supplier-returns.manage
POST /api/supplier-returns/:id/credit        supplier-returns.credit
```

Recommendation: `supplier-returns.manage` granted to OWNER/ADMIN/MANAGER, not STAFF. STAFF may
receive stock, but a supplier return changes the payable/credit position; it should not be a
receive-level action. If the owner wants STAFF to initiate returns, split “create draft” from
“complete/credit” rather than granting both.

The PO detail response should add a bounded `returnableLines` summary (receipt id, line id, product,
received, returned, returning, remaining, unit cost only under `products.cost.view`) so the mobile
form does not calculate caps itself. `unitCost` remains gated by the cost-field permission.

### B.9 Mobile

- PO detail: a “Return to supplier” action for permitted roles on `RECEIVED` (or partially received
  `OPEN`) POs.
- Return form: receipt-line rows with `remaining` shown; quantity input capped client-side, but the
  server cap is authoritative. No free-form product/location picker.
- Confirmation: state the location, quantities, and that stock will decrease immediately; warn when
  the receiving location lacks enough on-hand.
- Return detail: stock-out references, line states, credit status, and the supplier credit form.
- Tests: permission gate, cap clamping, insufficient stock error, idempotent retry, credit status
  rendering, and no cost/unit-cost field for a role without `products.cost.view`.

### B.10 Test matrix

Server/DB:

1. Over-return rejected; exact remaining accepted; second partial return capped.
2. Two concurrent returns for the same receipt line: exactly one wins; no over-return.
3. Stock-out at the PO location; on-hand decreases by the returned quantity.
4. Insufficient stock rejects with no ledger row, no credit, no completed status.
5. Different location is refused; cross-tenant PO/line is 404.
6. Archived product/location refused before writes.
7. Same idempotency key + same body replays; changed body 422; stock moves once.
8. Crash between stock-out and completion is recovered from the ledger; ambiguous case is
   `REQUIRES_ATTENTION`.
9. Credit reference/amount/currency recorded; over-amount requires override; audit rows exactly
   once.
10. Cancel before completion releases reservations; cancel after completion is refused.

Mobile:

1. MANAGER sees the return action; STAFF does not.
2. Quantity cannot exceed remaining; server 409 is displayed with a request reference.
3. Insufficient-stock error leaves the form recoverable, no optimistic stock change.
4. Credit status and supplier reference round-trip.
5. Cost/unit cost hidden without `products.cost.view`.

### B.11 Open decisions

- **Role boundary:** MANAGER+ for complete/credit, or STAFF draft only? Recommendation: MANAGER+.
- **Historical receipts:** remain non-returnable, or an owner-approved backfill of stable line ids?
  Recommendation: non-returnable until a migration is approved.
- **Partial completion:** all-or-nothing first, or a later explicit partial mode? Recommendation:
  all-or-nothing first.
- **Credit amount:** allow less than expected but not more without an override. Confirm the business
  rule for freight/tax/deductions before implementation.
- **Supplier invoice linkage:** the PO has no supplier invoice number. If credits must match an
  invoice, add that field in a separate, approved step rather than overloading the receipt
  `reference`.
- **Accounting export:** out of scope. This design records a credit reference and amount; it does
  not post to an accounting system.

---

## Part C — Risks and non-goals

- The cost exposure is a **read authorization gap**, not a bug in stock or tenant isolation. It is
  low severity for an internal STAFF role but should be closed before cost-derived analytics or
  supplier-return unit costs are exposed.
- The supplier-return design adds fields and indexes but no tax/accounting engine. It must not
  promise a legally valid credit note; it records the supplier's reference and amount.
- The backup audit proves a data-only copy is internally consistent for the synthetic transfer and
  receipt relationships; it does not prove index creation, collection validators, or production
  data recovery. Those remain separate gaps.
- No production access, deployment, migration, email, paid service or supplier-return code is
  included in this design.

# FW-01 — Bulk CSV import and restock-to-draft-order: implementation record

**Status:** implemented locally on the feature branch; not merged, deployed or OTA-published. It was
exercised on a physical Android development build on 2026-11-22 (section 4). Planning and acceptance
criteria remain in
[`PLATFORM_NEXT_IMPROVEMENTS_BEYOND_DEV09.md`](PLATFORM_NEXT_IMPROVEMENTS_BEYOND_DEV09.md) §FW-01.
**Date:** 2026-11-21.

---

## 1. Bulk product import

### API

```text
POST /api/products/import        OWNER or ADMIN
Body: { fileName: string, csv: string, dryRun: boolean }
Apply headers: Idempotency-Key: op-…
```

- `dryRun: true` validates and returns the row summary; it writes no product, no stock, no receipt.
- `dryRun: false` requires a valid `Idempotency-Key`. A retry with the same key and the same payload
  replays the stored result instead of creating a second catalogue.
- OWNER/ADMIN is deliberately narrower than `products.manage`. The check is server-side
  (`products.import`, held by OWNER and ADMIN), independent of the mobile button.
- Errors use the existing API envelope. Validation returns `422 IMPORT_VALIDATION_FAILED` with
  `errors: [{ line, field, message }]` and a matching `fields` list the mobile client already renders.
  An applied-then-stopped import returns `409 IMPORT_PARTIAL` with the lines already created and the
  exact rows still needing attention.

### Bounds and file format

- Maximum 512 KiB, 500 data rows and 30 columns. Because JSON escaping can expand the CSV,
  `POST /api/products/import` uses a dedicated 2 MiB transport body cap; every other route keeps the
  configured global cap (100 KiB by default), and the import validator still enforces 512 KiB.
- Dependency-free RFC 4180 parser: BOM, CRLF, quoted fields, escaped quotes and embedded newlines
  are supported; an unterminated quote or an over-limit file is refused with a line number.
- Required headers: `name`, `currency`.
- Optional headers: `sku`, `barcode`, `brand`, `description`, `specifications`, `category`, `unit`,
  `costPrice`, `sellingPrice`, `minimumStock`, `openingLocation`, `openingQuantity`, `imageUrl`.
- `currency` must be an ISO 4217 tender code; the importer uses the same product-currency contract as
  the ordinary create route.
- `openingLocation` and `openingQuantity` are one location+quantity pair per product row. An opening
  quantity without a matching location, a non-positive quantity, or an unknown location is a row error.
- Duplicate SKUs/barcodes are checked within the file and against the existing tenant. Archived
  products still own their SKU/barcode, so an import cannot collide with them silently.

### Write path and failure semantics

1. Validate every row first. A validation failure returns `422` and writes nothing.
2. Resolve categories and opening-stock locations inside the authenticated business only.
3. Create the product through `productService.create` with per-product audit disabled, then record one
   import-level `PRODUCTS_IMPORTED` audit.
4. Apply opening stock through `inventoryService.stockIn` using a deterministic per-line receipt key.
   Each quantity has a stock transaction; no negative stock is possible.
5. The durable `product_imports` receipt stores the key, file name, created products, stock operations,
   failures and result. It is unique on `(businessId, key)`.

Products are archive-only, so a runtime failure after some creates cannot delete what already exists.
The response is explicitly `IMPORT_PARTIAL`; retrying with the same key resumes only the missing
products and opening-stock lines. A validation error remains a clean all-or-nothing refusal. This is
the documented partial-failure contract, not a silent success.

### Audit

`PRODUCTS_IMPORTED` / entity `PRODUCT_IMPORT` contains the file name, row counts, created product count,
opening-stock count and operator. It does **not** contain row contents, credentials or the raw CSV.

---

## 2. Draft purchase order from the restock list

### API

```text
POST /api/purchase-orders/from-restock     purchase-orders.manage
Body: {
  supplierId,
  locationId,
  items: [{ productId, availableQuantity, minimumStock }],
  notes?
}
Idempotency-Key required
```

- The server re-reads the location-scoped restock list before creating anything.
- It computes the replenishment quantity from the current availability and the product's minimum; the
  client's quantities are **expected values**, not the source of the order quantity.
- If a row has moved, is no longer at/below its minimum, or its availability/minimum changed from the
  submitted snapshot, the request is refused with `409 RESTOCK_ROWS_STALE` and per-row `fields`.
  The mobile screen refreshes the list rather than submitting old numbers.
- Exactly one purchase order is created, always in `DRAFT`. There is no issue, send, mail, PDF or
  supplier-facing action in this path.
- A same-key retry replays the stored `DRAFT` order. A different key is a new request: because
  creating a draft does not move stock, the same rows can still be below their minimum and a second
  draft can be created. The server does not claim uniqueness on a restock selection; the client's
  operation key is the duplicate guard.

### Mobile

- `restock.tsx` shows **Create draft PO** to `purchase-orders.manage` users.
- `purchase-orders/from-restock.tsx` selects one supplier and one receiving location, loads that
  location's restock rows, allows per-row selection, and submits the selection. It shows a maximum of
  100 rows and states when more rows were omitted; narrowing the list is the supported path for a
  larger restock set.
- The screen never offers issue/send. Its footer says the order is created as a draft only.
- A stale-row answer clears the screen's operation key and refreshes the rows; resetting a changed
  selection is intentional.
- The draft attempt key lives for the screen session. A restart followed by selecting the same rows
  can create a second DRAFT; durable cross-restart resume needs a status endpoint for this operation
  kind, which is not part of this increment. The server still protects an in-flight retry with the
  same key.

---

## 3. Mobile file import

- `mobile/app/(app)/products/import.tsx` uses `expo-document-picker` and `expo-file-system/legacy` to
  read a bounded CSV, requests a dry run first, shows the summary or the row errors, and only then
  offers **Import products**.
- Only OWNER/ADMIN sees the entry point (`canImportProducts`), matching the server role gate.
- The operation key is reused while the same selected file is retried. It is not persisted in the
  device's Pending Operations store: the server receipt is the durable replay guard, and a fresh app
  launch cannot resume an import that has no stored request. This is a deliberate scope limit.
- `expo-document-picker` is a native module. A development build containing it was installed on the
  physical phone for the 2026-11-22 device run (section 4); no OTA or APK was published.

---

## 4. Verification actually run

| Check | Result |
| --- | --- |
| `cd server && npm run typecheck` | pass |
| Focused ESLint on changed server files | pass |
| `TEST_MODE=db node --test test/FW01-product-import.test.mjs` | 6 database tests pass; parser suite skipped in db mode; includes a >100 KiB CSV proving the route transport cap |
| `TEST_MODE=db node --test test/FW01-draft-po-from-restock.test.mjs` | 5/5 pass |
| `cd mobile && npm run typecheck` | pass |
| Mobile screen/flow, 2026-11-22 | Development APK `888d0228-0a9b-42cc-b32c-a0b91cb3c0f4` (1.0.2, versionCode 10) installed with `adb install -r`; picker, both previews, apply and the partial retry were exercised |
| Invalid CSV on the phone | 422 `IMPORT_VALIDATION_FAILED`, "Nothing was written", the row error and a request reference shown; server log 422 |
| Valid CSV on the phone | Preview 3 products / 3 opening-stock movements / 10 units; apply returned 201; alert "3 product(s) created; 3 opening-stock movement(s) recorded." |
| Partial retry on the phone | A 300-row import with a SKU conflict injected after validation produced a `PARTIAL` receipt (299 created, 0 stock, line 301); after the SKU was freed, the same file and key resumed to `COMPLETED` 300 created / 300 stock, and the replayed response showed "300 product(s) created; 300 opening-stock movement(s) recorded." The apply outlived the client timeout; the screen kept the key and the retry resumed. |

The parser suite is registered for the full (non-db) run. The focused DB suites cover tenant scope,
dry-run no-write, duplicate/row errors, one-key replay, opening stock, stale restock rejection, one
DRAFT order and no issue/send side effect. No production data, deployment or OTA/APK publish occurred.

---

## 5. Remaining work

1. ~~Build and install a native client and exercise the picker, preview, apply and partial retry~~ done
   on 2026-11-22. Still open: a long import outlives the mobile request timeout, so it needs a status
   endpoint or a progress/resume UX instead of a bare timeout message.
2. Merge the server work. The complete suite was run once on 2026-11-22: 3,348 tests, 3,345 pass,
   3 fail — two audit-label gaps (fixed; parity 8/8) and the pre-existing Q68 stress assertion.
3. Consider persisting import/draft-attempt keys in the existing account-scoped Pending Operations
   store only after the server can answer its status endpoint for those kinds; until then the server
   receipt is the durable guard and a restart is treated as a new attempt.
4. No action needed for the mobile draft order's 100-row cap until a real tenant's restock list exceeds
   one page; then add pagination/selection across pages.

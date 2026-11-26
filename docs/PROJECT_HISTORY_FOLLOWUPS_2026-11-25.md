# Project-history follow-ups — additions beyond the existing roadmaps

**Status:** Planning only. Nothing here is implemented, scheduled, deployed or enabled.

**Why another list.** `docs/FOLLOWUP_ROADMAP_2026-11-25.md` ranks 14 improvements drawn from
monitoring, recovery, deployment, tests, backup, email and supply chain.
`docs/MONITORING_ALERT_FOLLOWUPS_2026-11-24.md` ranks 14 more, and
`docs/INVENTORY_AI_IMPROVEMENT_ASSESSMENT.md` covers the platform/security portfolio. This document
adds only items those lists do not cover, read from the current server code and the project's own
scale evidence (a 50,625-product tenant is already a measured case).

**Ranking rule.** Priority is the recommended order, not a severity label. Impact is the correctness
or operator risk reduced. Effort is the smallest honest slice: S = days, M = one to two weeks,
L = multi-week or cross-team.

## Ranked additions

| # | Improvement | Priority | Impact | Effort | Evidence and why it is not already covered |
| --- | --- | --- | --- | --- | --- |
| 1 | **Currency-safe purchase-order totals** | P0 | High | S/M | A PO line stores `unitCost` but no currency (`purchaseOrder.model.ts`, `poItemSchema`), and `totalsOf` adds `quantityOrdered * unitCost` across every line (`purchase-orders.service.ts:329`). Product currency exists and the dashboard already refuses to add mixed currencies (`product.service.ts:1339`); the PO header did not get the same rule. A tenant with PHP and USD products sees one `estimatedCost` in no currency. This is the same defect class AI-59 fixed for stock value, still present in purchasing. |
| 2 | **Decimal money arithmetic** | P1 | High | M/L | `costPrice` and `sellingPrice` are `Number` (`product.model.ts:56`), `unitCost` is a number, and validation accepts any finite value (`validate.ts:946`). Totals multiply and add floats without rounding (`product.service.ts:1379`, `purchase-orders.service.ts:332`). A price of `19.999` is accepted, and cent-level reconciliation can drift. A currency's minor units vary (JPY 0, PHP 2), so a global `toFixed(2)` is not a fix. |
| 3 | **Bounded search and pagination for catalogue, inventory and audit** | P1 | High | M | Product, brand and inventory lookups use unanchored `$regex` (`product.service.ts:271,275,1210,1519`; `inventory.service.ts:1972,2034`), which cannot use a b-tree prefix and scans the tenant's rows. The audit viewer also runs an unanchored regex and `countDocuments` on every page (`audit.service.ts:122,132`), then deep `skip`s. These are the paths that degrade first at the project's own measured scale. |
| 4 | **Per-request query deadlines and slow-query visibility** | P1/P2 | Medium | S/M | Only the AI turn (`ai.service.ts:652`) and the index checks have deadlines. No `maxTimeMS` appears in services, middleware or routes, and there is no request timeout beyond the platform proxy. A pathological regex or a cold Atlas query can hold a request and a connection until the proxy gives up, with no log naming the operation. Distinct from the SLO/saturation item IA-08, which observes outcomes rather than bounding a query. |
| 5 | **Explicit production index-build policy** | P2 | Medium | S/M | The serving connection sets no `autoIndex` (`db.ts:254`), and `scripts/audit-indexes.mjs:10` states the build path is Mongoose's default. The seven critical indexes have a controlled rollout and a `/ready` gate; every other declared index builds in the serving process on the next boot. A code change that adds a large index can therefore start a build on the production primary outside the preflight. Distinct from roadmap #8, which observes the rollout rather than preventing an out-of-band build. |
| 6 | **Inventory-ledger growth and archival** | P2 | Medium | L | `inventory_transactions` has no TTL and every movement is retained forever. History, audit and valuation read it by business and date; the collection only grows. The project already has a retention plan for alert deliveries and platform audit events, but the business ledger — the largest of the three — has no written retention or archive decision. |
| 7 | **JWT signing-key rotation with an overlap window** | P2 | Medium | S/M | `config/jwt.ts` verifies with one secret. Sessions are durable and revocable, but a suspected signing-secret leak currently means a global logout or living with the leak until the 14-day absolute session cap. A `JWT_SECRET_PREVIOUS` verification window plus a `kid` header makes rotation an ordinary operation. Adjacent to the secret-rotation calendar (monitoring #14), which schedules credentials but does not give the code a rotation path. |
| 8 | **Atlas connection budget and pool sizing** | P3 | Medium | S | `db.ts` sets no `maxPoolSize`; Mongoose defaults to 100 connections per process, and the Atlas M0 ceiling is shared by the API, operator scripts and any second instance. A scale-out or a burst of maintenance commands can exhaust connections and look like a database outage. Only matters when more than one process runs, like IA-16, but it is cheaper to bound now than to diagnose later. |

## Top four, in order

1. **Currency-safe PO totals** — a live correctness defect in a daily workflow, with a small fix.
2. **Decimal money arithmetic** — the underlying cause; needs a migration decision, so start with a
   read-only audit of values that violate their currency's scale.
3. **Bounded search/pagination** — the first user-visible slowdown at the project's measured scale.
4. **Query deadlines and slow-query logging** — turns an invisible stall into one named line.

## Recommended sequence

**Now (small, no migration):** #1 currency-safe PO totals, #4 query deadlines, #8 connection budget.

**Next (needs measurement or a migration decision):** #2 decimal audit and migration, #3 search
index/contract, #5 index policy.

**Quarterly planning:** #6 ledger archival, #7 signing-key rotation.

## Gates and non-goals

| Item | Gate |
| --- | --- |
| PO totals | Product decision: may one PO contain lines in different currencies, or must it be single-currency? |
| Decimal money | Representation decision (minor units vs decimal), migration approval, a read-only audit first. |
| Search/pagination | Index and API-contract review; mobile compatibility for any response-shape change. |
| Query deadlines | Per-route budget; confirm driver `maxTimeMS` behavior; stable error mapping. |
| Index policy | Full declared-index manifest; a production change only after review. |
| Ledger archival | Records-retention decision and a checksummed export/readback proof; no deletion without owner approval. |
| JWT rotation | Secret-management owner; coordinate with the Render environment change. |
| Connection budget | Confirm the Atlas tier's connection limit and the expected instance count. |

No new vendor, no second database, no production data deletion, no automatic remediation and no
change to the alert path. Every item requires the normal branch/review gate before code.

# Project improvement ranking — 2026-11-23

**Scope:** a ranked, business-first list of improvements for Inventory AI after the audit-durability work. This is a planning document only; **none of these items is implemented by this change.** Existing backlog entries are labelled; the rest are new observations from this review.

**Baseline considered:** a small multi-tenant inventory product with a web app, an Expo mobile app, a read-only AI assistant, purchase orders/receiving, transfers, stock movements, audit history and a local+Render deployment. The recent work closed durable audit-outbox gaps for imports, movements, PO receipts, product/reference mutations and PO claim recovery. The next improvements should therefore move from “the records are correct” to “the operator acts on them” and “the business can trust the numbers.”

## Ranking method

Each item is scored on:

- **Value (V):** expected revenue, retention or operator time saved for a small inventory business. 5 = direct daily pain, 1 = nice-to-have.
- **Risk reduction (R):** protects money, stock accuracy, audit evidence or uptime. 5 = prevents silent loss, 1 = cosmetic.
- **Effort (E):** S (days), M (1–3 weeks), L (multi-week / new integration).
- **Confidence (C):** how well the current code and user workflows support the item. High means the data already exists.

Ranking is **V + R first, then effort and dependency**. A high-value item blocked by a prerequisite is ranked below the prerequisite.

## Ranked list

| Rank | Improvement | Source | V | R | E | Why it matters | What exists / gap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | **Deliver low-stock and expiring-stock alerts to a real channel** (email or push) with per-tenant thresholds, location scope and a link back to the filtered rows. | Existing dashboard follow-up (#8) | 5 | 4 | M | A stockout is currently discovered only when someone opens the app. This is the highest-value operational feature not already shipped. | Dashboard/low-stock views and movement history exist; there is no scheduler, recipient model, consent, digest dedupe or delivery channel. Needs the existing alert-ownership decision. |
| **2** | **Route integrity/security alerts to the named owner and a backup** through a channel with acknowledgement and escalation. | Existing dashboard follow-up (#2); this review | 4 | 5 | M | The audit trail is now durable, but a `FAILED` row or break-glass event can still finish before anyone reads a log. Detection without delivery is not an operational control. | Health snapshot, triage commands and a GitHub-issue wrapper exist for some commands; no hosted pager, no named backup, and `triage:audit-outbox` is not yet part of the wrapper's alert set. |
| **3** | **Sales/consumption capture plus demand-based reorder points** (days of cover, seasonality-aware or simple velocity). | **New** | 5 | 3 | L | Reorder advice based only on current stock and minimums misses fast movers and over-orders slow ones. This is the core economic value of an inventory system. | Stock movements and AI read tools exist; there is no sales feed, demand model, reorder-point field or confidence display. Requires a data-source decision and a bounded, explainable model. |
| **4** | **Cycle counting / stocktake with variance review and approval.** | **New** | 5 | 4 | M | Physical counts drift from the ledger because of damage, mis-scanning and receiving errors. Without a count workflow, every report inherits that drift. | Inventory rows, movements and audit history exist; no count session, expected-vs-counted snapshot, variance reason or approval trail. Must reuse the movement/ledger primitives, not overwrite quantity directly. |
| **5** | **Turn a reorder recommendation into a PO draft with supplier lead time, MOQ and pack size.** | **New** (extends existing restock draft) | 4 | 3 | M | The AI/restock view can suggest what to buy, but the operator still translates it into a supplier order by hand. Closing that loop saves the most time per restock. | Restock screen and PO-draft creation exist; supplier lead time/MOQ/pack size and a recommendation-to-draft contract do not. |
| **6** | **Supplier lead-time and on-time/in-full (OTIF) scorecard.** | **New** | 4 | 3 | S–M | Reorder points are only as good as the supplier's actual delay. A simple scorecard turns PO receipts into a buying decision and negotiation evidence. | PO `expectedAt`, receipts and supplier records exist; no aggregation, no late-receipt reason, no supplier view. Low schema cost. |
| **7** | **High-value stock-adjustment approval workflow.** | **New** | 3 | 4 | M | One role can currently adjust stock; a large unexplained adjustment is both a shrink risk and an audit question. Approval makes the exception visible without slowing normal work. | RBAC, audit and movement reasons exist; no threshold, approver queue, two-person rule or “pending adjustment” state. |
| **8** | **Offline-first mobile mutation queue with explicit conflict resolution.** | **New** | 4 | 3 | L | Warehouses and stockrooms lose connectivity. The mobile app has idempotency keys and an offline auth boot path, but a durable queued-write/conflict UX is a different guarantee. | Idempotency persistence and restart-resume tests exist; no general mutation outbox, replay UI, conflict policy or sync status. Needs a careful product decision about stale stock. |
| **9** | **Dead-stock and carrying-cost report.** | **New** | 3 | 3 | S–M | Cash tied up in slow movers is invisible today. A bounded “no movement in N days, value at cost” view is a quick win for an owner. | Product cost, stock and movement timestamps exist; no aging buckets, carrying-cost assumption or export. |
| **10** | **Multi-location transfer suggestions.** | **New** | 3 | 3 | M | One location is out while another holds cover. The transfer primitive exists, but the operator must notice the imbalance manually. | Transfer operations and per-location stock exist; no imbalance detector, suggested quantity or approval step. Must respect in-flight transfers and claims. |
| **11** | **Tamper-evident audit export and retention controls.** | **New** | 3 | 4 | M | Audit rows are append-only in normal code paths, but an owner or auditor cannot easily prove completeness or export a bounded period. Required before selling to a regulated buyer. | Audit log, dedupe keys, outbox and indexes exist; no hash chain/checkpoint, signed export, retention owner or deletion procedure. Do not add a chain without deciding what it proves. |
| **12** | **Onboarding and data-import quality checklist.** | **New** | 3 | 2 | S | New tenants stall on categories, locations, opening stock and supplier setup; bad opening data poisons every later report. A guided checklist plus import validation reduces time-to-value. | Product import, demo/seed flows and validation errors exist; no tenant-facing completeness score, resumable checklist or “fix these rows” loop. |
| **13** | **AI evaluation, latency and cost dashboard.** | Existing AI roadmap | 3 | 2 | M | The assistant is a differentiator, but answer quality and token spend are not visible in one place. Needed before expanding AI features or charging for them. | AI turn metrics and usage scripts exist; no bounded dashboard, regression set trend or per-tenant cost guard. |

## Top three in more detail

### 1. Low-stock alert delivery

**Business case:** stockouts are the most expensive routine failure in a small inventory business: lost sales, emergency buys and idle staff. The product already knows the threshold and the rows; the missing piece is timely delivery.

**Smallest useful slice:** a daily digest at a tenant-chosen hour for products at or below minimum, grouped by location, with a deep link to the existing filtered inventory view. No AI write, no automatic ordering. Add per-tenant recipients and a dedupe key so a retry does not spam.

**Why not first in code:** it needs a delivery channel decision and consent/retention rules. Reuse the existing alert-owner work rather than building a second notification stack.

### 2. Integrity-alert delivery and acknowledgement

**Business case:** this protects every other feature. A durable audit row that nobody sees is still an operational blind spot. The current GitHub-issue wrapper is useful but partial; the outbox triage is manual and there is no named backup.

**Smallest useful slice:** add the existing `triage:audit-outbox` result to the integrity-ops wrapper, route the existing issue alerts to the owner, and add one backup recipient. Do not build a pager abstraction first.

**Dependency:** the owner and backup must be named. The repository currently names `nreffejzxc` as owner; no backup exists.

### 3. Sales/consumption capture and demand-based reorder points

**Business case:** this is the largest long-term differentiator. Current reorder logic can only reason from stock and configured minimums, so it cannot distinguish a product that sells ten a day from one that has not moved in a month.

**Smallest useful slice:** import a dated sales/consumption file (or expose a simple sales-entry endpoint), compute a rolling daily velocity and days of cover, and show it beside the existing low-stock list. Do not auto-create purchase orders until the numbers have been reviewed for a full cycle.

**Why it is below alerts:** it requires a data source and a trust-building period. Shipping a wrong forecast is worse than shipping no forecast.

## Explicitly not proposed now

- A public customer storefront, payments or checkout: a different product with a different threat model.
- Multi-warehouse routing optimisation or automated purchasing: high complexity, low confidence without clean demand data.
- A full BI warehouse: the operational database and bounded reports still answer the current questions.
- Rewriting the audit model: the recent durability work should be operated for a while before adding a hash chain.

## Suggested sequence

1. Ship **#1** and **#2** as the next operational slice; both reuse existing data and close daily visibility gaps.
2. Run **#4** (cycle count) before **#3**, because demand advice is only trustworthy when the on-hand quantity is trustworthy.
3. Add **#6** and **#5** together once POs carry lead-time/MOQ data.
4. Treat **#8** and **#11** as larger, separately approved projects with their own threat models.

No item above was implemented in this change.

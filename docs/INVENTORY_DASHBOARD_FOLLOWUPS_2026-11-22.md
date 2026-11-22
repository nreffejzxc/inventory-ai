# Inventory and Dashboard follow-ups — 2026-11-22

**Status:** planning only. Nothing in this document has been implemented beyond the changes listed
under “Shipped in this review”. No API, data model, mobile screen or deployment change is implied by
the ranking.

**Scope.** The mobile Inventory screen and Dashboard, reviewed at a 1080 × 2400 capture (about
360 × 800 dp). The review used the existing CPH1969 screenshots in
[`evidence/ui-review-2026-11-22/`](evidence/ui-review-2026-11-22/README.md) plus the current code.
The combined row filter was added after those screenshots, so the four-chip layout itself was not
re-captured on a device.

## Shipped in this review

| Area | Change |
| --- | --- |
| API | `GET /api/inventory` accepts `needsAttention=true`, the row-level union of low and out. Each product/location row is evaluated on its own availability and the product’s minimum; tenant scope and pagination totals are unchanged. |
| Inventory | Added the **Needs attention** chip, mutually exclusive with **Low stock** and **Out of stock**, with the server’s filtered row total, **All**/**Clear** reset and a dedicated empty state. |
| Accessibility | Section titles are exposed as headings; status chips have spoken hints; the combined count is a polite live region. |
| Dashboard | The Overview tile hint now names the destination it actually opens (`/inventory` for total on-hand, product lists for the other four). |
| Nearby fix | The named-location deep link is derived from the loaded location list instead of writing state inside an effect, so choosing “All locations” after a deep link is not overridden. |

## What the small-screen review found

| Finding | Decision |
| --- | --- |
| Four filter chips do not fit on one 360 dp row. | Accepted: they wrap rather than shrink labels or hide a choice. A filter sheet is a candidate below, not a fix now. |
| The two Shortcut rows sit above the first inventory row. | Retained: STAFF use Inventory as home and cannot open the Dashboard, so removing them would strand Restock and Purchase orders. A more compact treatment is ranked below. |
| Section titles were plain text. | Fixed with `accessibilityRole="header"`; screen-reader users can jump between Overview, Needs attention, Procurement and Quick actions. |
| The total-on-hand tile said it opened a “product list”. | Fixed: it opens the inventory-row list. The other four tiles still open product lists. |
| Low, Out and combined chips had no spoken explanation. | Fixed with hints that distinguish “at or below minimum” from “no available stock” and explain the union. |
| No unnecessary control was found to remove. | The previous review already removed the separate Scan/Purchase Orders button row. No further simplification was made. |
| Row counts and product counts can differ. | Kept explicit in the labels (“stock rows” versus product-level Dashboard counts). Per-chip counts would make the distinction even clearer; ranked first below. |

## Ranking method

Value is the expected day-to-day benefit (1–5). Effort is implementation and verification cost
(1–5, lower is better). Risk covers data-model, permission, performance or UX-regression exposure
(1–5, lower is better). **Score = 2 × Value − Effort − Risk**; ties are ordered by confidence and
dependency order. Scores are relative, not estimates of calendar time.

| Rank | Improvement | Value | Effort | Risk | Score | Why it is worth doing |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 1 | **Per-chip result counts.** Return counts for All, Needs attention, Low and Out in one response (or one bounded aggregate), and render them on or beside each chip. | 5 | 2 | 1 | 7 | Users can see an empty filter before tapping it, and the difference between row counts and Dashboard product counts becomes visible. Needs a count design that does not issue four list requests. |
| 2 | **Dashboard “Needs attention” → filtered stock rows.** Add a clearly labelled secondary action, such as “View stock rows”, opening `/inventory?needsAttention=true` (optionally with the Dashboard’s selected location). | 4 | 1 | 1 | 6 | The Dashboard currently opens only the product-level Restock list. This gives the new row filter a discoverable entry point without changing that list’s meaning. Label must say “rows”, not “products”. |
| 3 | **Remember the last location and status filter per user.** Restore it on the next Inventory visit, with route parameters taking precedence and an explicit reset. | 4 | 2 | 1 | 5 | Multi-location staff repeat the same location choice constantly. Store only a location id and a status token; never cache stock quantities or another user’s state. |
| 4 | **Freshness and loading states.** Show “Updated just now”, a skeleton for the first load, and a visible retry when refresh fails; keep the previous rows during a refresh. | 3 | 1 | 1 | 4 | Small screens hide the difference between “no rows” and “not loaded yet”. The existing fetcher already retains prior data, so this is mostly presentation. |
| 5 | **Act from an attention row.** Add “Stock in” (and, where permitted, “Add to draft PO”) pre-filled with the product and location. | 5 | 3 | 3 | 4 | The list identifies a problem but still requires a trip through search to fix it. The risk is duplicate submission and stale quantities; reuse the existing movement idempotency and permission checks. |
| 6 | **Per-location breakdown on Dashboard attention rows.** Show “Low at 1 of 3 locations” or the worst location instead of only the aggregate. | 4 | 3 | 2 | 3 | A product can be healthy in total and low at one shop. The current Dashboard row can hide that. This is additive to the product-level count, not a replacement. |
| 7 | **Compact small-screen filters and shortcuts.** Collapse Shortcuts into a two-across compact row or a disclosure, and consider a “Filters” sheet when more choices arrive. | 3 | 2 | 1 | 3 | Recovers vertical space above the first stock row without removing STAFF routes. Keep 44 px targets and visible labels; do not rely on icon-only controls. |
| 8 | **Sort attention rows by severity.** Offer “Most urgent” (out before low, then largest shortfall), “Recently changed” and “Name”. | 3 | 2 | 1 | 3 | The current order is most-recently-updated. Severity order makes a long list start with the rows that need action first. Must be server-side so pagination stays correct. |
| 9 | **Screen-reader and large-text pass.** Test the filter group with TalkBack and the largest supported font; group the chips with a label, announce “showing X of Y”, and check row badges and truncation. | 3 | 2 | 1 | 3 | The hints added now are a first step. A real device pass catches focus order, double announcements and clipped labels that unit tests cannot. |
| 10 | **Edit minimum stock where it is explained.** Make the “minimum N” text on an attention row open the permitted product edit for that threshold, with audit history. | 4 | 3 | 2 | 3 | “Why is this low?” is often answered by a stale minimum. This is safer than changing the low/out definitions and keeps the action close to the explanation. |
| 11 | **Stock-health trend.** Seven- and thirty-day low/out counts and a small trend line on the Dashboard. | 4 | 4 | 3 | 1 | Useful for owners, but needs durable daily snapshots, timezone rules and a retention policy. Do not derive history from the movement ledger without proving it answers the same question. |
| 12 | **Stocktake from the attention list.** Start a cycle count for the filtered product/location rows once FW-03 is implemented. | 5 | 5 | 4 | 1 | Potentially the largest workflow win, but it depends on the stocktake design, variance approval and posting rules. It should not be bolted onto the filter before FW-03 lands. |
| 13 | **Per-location minimum thresholds.** Let a product have a different minimum at each location instead of one business-wide value. | 4 | 5 | 4 | -1 | Would model some businesses better, but changes the product schema, every low-stock query, imports and the Dashboard’s product-level classification. It needs a separate design and migration, not a filter change. |

## Recommended next three

1. **Per-chip counts** — the clearest immediate usability gain, and it exposes the row-versus-product
   distinction that the current labels can only explain in words.
2. **Dashboard row link** — a one-line route and label change that makes the combined filter reachable
   from where “needs attention” is already shown.
3. **Persist the location filter** — the highest repeated-effort saving for multi-location users, with
   no change to stock calculations.

## Considered and not ranked

| Idea | Why it is not in the list |
| --- | --- |
| A combined product-level attention tile on the Dashboard | Low and Out already partition the active catalogue; a third total would add a number that is derivable from the other two and could be read as a fourth status. |
| Scan and New PO buttons inside Overview | Repeats Quick actions and Procurement, and crowds the counts; the 2026-11-22 review already kept them out. |
| More filter chips for every status | The current row statuses are low and out; additional chips would compete with the location selector and search. Revisit only with a filter sheet. |
| An attention digest or push notification | Valuable later, but it needs delivery, quiet hours, recipient rules and a durable outbox. It is a separate notification project, not a screen improvement. |
| Client-side filtering of the loaded page | Breaks pagination and totals, and cannot see rows on later pages. Any new filter stays server-side. |

## Acceptance checks for any future implementation

- Row filters remain per product/location and never sum across locations.
- Every count equals the total of the list it opens, including after search, location and pagination.
- Another tenant’s rows are never returned or counted.
- Status choices remain mutually exclusive; **All** and **Clear** remove every status flag.
- A 360 dp screen keeps 44 px targets, visible labels and no horizontal scrolling.
- Server-side filtering is required for any new sort or count so page totals cannot disagree.

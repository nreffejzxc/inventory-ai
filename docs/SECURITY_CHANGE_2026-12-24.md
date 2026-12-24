# Security change note — 2026-12-24

Per the project's security-change rule, every security configuration change gets a dated note: what
changed, which account or service, when and how it was verified. No credential value, API key, token
or password appears here, by design.

## 1. MongoDB Atlas — dedicated integrity runner identity

- **Service:** MongoDB Atlas, project `inventoryaidb`, cluster `inventoryaidbcluster`.
- **Custom role created:** `integrityAuditRunner` (project-scoped), with collection-level grants only:
  - `find` on `inventoryai_prod_db`: `inventory_transactions`, `inventory`, `purchase_orders`,
    `businesses`, `products`, `locations`, `integrity_audit_state`;
  - `insert` and `update` on `inventoryai_prod_db.integrity_monitor_heartbeats` and
    `inventoryai_prod_db.integrity_audit_state`.
  - No `remove`, no `createCollection`/`createIndex`/`drop*`, no database/admin roles, no other
    collection or database access.
- **Database user created:** `inventoryai_integrity_runner` (SCRAM, `integrityAuditRunner@admin` only).
  No built-in broad role was granted.
- **Created through the authenticated Atlas dashboard** in the controlled Chrome session. The
  generated password was kept out of the transcript and stored only in the owner-controlled local
  secrets folder for secret upload; the full connection string was stored as the GitHub Actions
  secret below.
- **Collection pre-created:** `inventoryai_prod_db.integrity_audit_state` with the initial
  `_id: "production"` document (`schemaVersion: 1`, `revision: 0`). The runner cannot create
  collections.
- **Verified empirically with the runner credential:**
  - authenticated as `inventoryai_integrity_runner` with role `integrityAuditRunner@admin`;
  - read the six audit collections and ran the real audit aggregations: 4,905 `STOCK_IN` rows,
    2,516 orphan findings, 0 unreceipted PO findings;
  - read/updated the state document (no-op update) and proved insert permission via duplicate-key
    on the existing `_id`;
  - proved heartbeat `update` permission with `$setOnInsert` (no document change) and insert
    permission via duplicate-key;
  - denied: reading `users` and `sessions`, updating `inventory`, removing state, creating a
    collection, reading `inventoryai_dev_db` or `inventoryai_test_db`.
- **Not changed:** existing `jefferndullamalinaozxc_db_user`, `backup-reader`, `backup-reader-v2`,
  `inventoryai_test_runner`, backup roles, Atlas IP access list, cluster tier and existing data.

## 2. GitHub Actions — dedicated integrity secret and workflow

- **Repository:** `nreffejzxc/inventory-ai`.
- **Secret added:** `INTEGRITY_MONGODB_URI` (dedicated runner connection string). The existing
  `MONGODB_URI` (backup credential) and `TEST_MONGODB_URI` secrets were not changed.
- **Workflow added:** `.github/workflows/integrity-audit.yml` — `main` only, daily 02:30 UTC
  schedule plus manual dispatch, `contents: read` + `issues: write`, pinned actions, concurrency
  `integrity-audit` with `cancel-in-progress: false`, 15-minute timeout. The GitHub token is passed
  only to the monitor step; the MongoDB credential is passed only to state/audit/heartbeat steps.
- **Verified:** secret name and update timestamp read back via `gh secret list`; workflow invariant
  guard passes (9 workflows, pinned actions, job timeouts); secret guard passes (1,669 files).
- **Controlled validation (2026-12-24):** restored initial state, ran the read-only monitor/audit
  with the dedicated runner, persisted state (revision 1) and wrote the guarded heartbeat with
  `source: github-actions`. Result `UNCHANGED`, 4,905 scanned, 2,516 current, 0 new, 1 resolved.
  `/api/health/integrity` returned 200 fresh immediately afterward. No GitHub issue was created.

## 3. What was deliberately not changed

- No Production application records, inventory, ledger, PO, product, business, location or user
  data were modified. The only Production writes were the pre-created `integrity_audit_state`
  document and the authorized `integrity_monitor_heartbeats` validation update.
- No change to the backup pipeline, R2, GPG, SHA-256, retention, backup credentials, Cloudflare
  Worker, Render environment, UptimeRobot monitors, or the existing Windows Scheduled Task schedule
  or enabled state. The Windows task remains enabled as the fallback.
- The separate Console Detailed Findings phase was not implemented.

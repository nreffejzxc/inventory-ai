# Restore drill — second full pass, 2026-12-13

**Scope.** A real restore of the newest production archive into a disposable scratch database. No
production database was written to or overwritten, no production server or deployment was touched,
and the archive was read from the read-only R2 credential. No existing backup was deleted.

## What ran

```
cd server
DRILL_SCRATCH_URI='mongodb://127.0.0.1:27017/inventoryai_test_db?directConnection=true' \
CONFIRM=restore-db node scripts/restore-drill.mjs --scratch-uri-env=DRILL_SCRATCH_URI
```

Archive selection, sidecar check, GPG decryption, `restore:db`, collection/document/index comparison
against the archive manifest, then scratch cleanup. Exit code **0**. Wall time **10.9 s**.

- **Archive:** `inventoryai_prod_db-20261213T124222Z.tar.gz.gpg` — the newest object in
  `r2:inventoryai-backups/backups`, 5.2 hours old at drill time.
- **SHA-256:** `918ad034ff4471cb1d5341507f928f90f3031b73a03a7947179b3be9eada5187`, equal to the
  `.sha256` sidecar and to the digest `/api/health/backup` served for that archive.
- **Decryption:** the archive's recipient is the cv25519 subkey `81439C6B25DA07BD`, fingerprint
  `57AD4933D3504DC8FEFDD28281439C6B25DA07BD`, which belongs to the configured key
  `E8990DA9908758B5898CA80EC73A87C7B922757C`. Decryption completed without an interactive prompt.
- **Scratch target:** a disposable MongoDB instance started for this drill only, listening on
  `127.0.0.1:27017`, database `inventoryai_test_db`. `DRILL_MONGODB_URI` names a credentialled local
  URI, and this disposable instance has no users, so the drill was pointed at the same host and
  database through `--scratch-uri-env` with a credential-free URI. Every drill guard still applied:
  the host was in `DRILL_ALLOWED_HOSTS`, the target was exactly `inventoryai_test_db`, and the
  production host was refused.

## The report

[`drill-report.json`](drill-report.json) is the drill's own saved output, not a transcription:

```json
{
  "tool": "inventory-ai-restore-drill",
  "runId": "inventory-ai-drill-EV2eHM",
  "archive": "inventoryai_prod_db-20261213T124222Z.tar.gz.gpg",
  "archiveAgeHours": 5.2,
  "format": "inventory-ai-backup/2",
  "collections": 37,
  "documents": 47401,
  "indexes": 145,
  "options": 0,
  "result": "pass",
  "problems": [],
  "durationMs": 10900
}
```

The local copy the drill wrote is
`C:\Users\jeffe\.inventory-ai\drill-reports\20261213T175515Z-inventory-ai-drill-EV2eHM.json`.

## Per-collection result

Every collection's restored count matched the manifest. The larger collections, as the drill printed
them: `products` 10 129/10 129, `purchase_orders` 902/902, `platform_audit_events` 575/575,
`suppliers` 185/185, `platform_deployments` 52/52, `users` 12/12, `stock_movement_operations` 7/7,
`sessions` 2/2, `platform_admins` 1/1, `platform_support_tickets` 1/1, `ops_feature_usage` 96
restored. Empty collections with no documents, indexes or options (`platform_admin_guards` among
them) were measured as empty rather than created as namespaces.

## What it establishes

- The newest archive in R2 is restorable: 37 collections and 47 401 documents verified one by one
  against the manifest, with `problems: []`.
- 145 indexes were recreated, so the archive carries a working index set, not only data.
- The GPG key currently configured can decrypt the archives the runner is producing.
- The 7-day retention policy had not removed anything the drill needed: the archive was still present
  and inside the freshness window.

## What it does not establish

- It does not run the application against the restored data. No API was pointed at the scratch
  database.
- Index **names** are compared, not full index definitions, so a changed key pattern on an identically
  named index would not be caught.
- It proves this one archive restores. It is not evidence about any other object in the bucket.
- `options: 0` means the archive recorded no collection options to compare; it is not a claim that
  every collection's options were checked.

## Compared with the 2026-12-07 baseline

| Field | 2026-12-07 | 2026-12-13 |
| --- | --- | --- |
| Archive | `…20261207T071950Z` | `…20261213T124222Z` |
| Collections | 37 | 37 |
| Documents | 47 230 | 47 401 (+171) |
| Indexes | 145 | 145 |
| Result | pass | pass |
| Duration | 10 092 ms | 10 900 ms |

The same collection count and the same index count, with 171 more documents, is the expected shape:
data grew, the schema did not change.

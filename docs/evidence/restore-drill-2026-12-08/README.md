# Restore drill — December 8 archive, verification only — 2026-12-09

**Scope.** A `--dry-run-only` pass over `inventoryai_prod_db-20261208T014002Z.tar.gz.gpg`, the archive
the December 9 audit flagged as roughly 22% smaller than the other twelve in the bucket. The archive
was downloaded from R2 with the read-only credential, decrypted with the owner's key, and validated
against the manifest that travels inside it. Nothing was restored, no database was written, and no
production resource was touched.

## What ran

```bash
# read-only credential, from server/.env
rclone copyto r2:inventoryai-backups/backups/inventoryai_prod_db-20261208T014002Z.tar.gz.gpg .
rclone copyto r2:inventoryai-backups/backups/inventoryai_prod_db-20261208T014002Z.tar.gz.gpg.sha256 .

cd server && npm run backup:drill -- --dry-run-only \
  --archive=/tmp/drill-dec8/inventoryai_prod_db-20261208T014002Z.tar.gz.gpg
```

The GPG passphrase prompt was answered by the owner; the drill stores no passphrase and this record
contains none. Everything the drill decrypted lived in one `inventory-ai-drill-*` directory under the
OS temp directory and was removed when the run ended.

## The archive

| Property | Value |
| --- | --- |
| Name | `inventoryai_prod_db-20261208T014002Z.tar.gz.gpg` |
| Size | 1,753,488 bytes |
| SHA-256 (sidecar) | `4207087eea96dedf42c9125ff09f5cee6a81fb418228656bd344ed14b7b02127` |
| SHA-256 (bytes downloaded) | the same digest — computed independently with `sha256sum` |
| Captured | 2026-12-08T01:40:04.816Z → 01:40:30.499Z (25.7 s) |

## Result

| Check | Result |
| --- | --- |
| SHA-256 against the sidecar | **pass** — the digests are identical |
| Decryption (GPG) | **pass** |
| Archive listing validated | **pass** |
| Files matched against the manifest | **pass — 37 of 37** |
| Format | `inventory-ai-backup/2` |
| Collections | **37** |
| Documents | **47,230** |
| Indexes | **145** |
| Uncompressed | 26,502,031 bytes (25.3 MB) |

Largest collections, as the manifest records them: `inventory` 20,191 · `inventory_transactions`
13,639 · `products` 10,129 · `purchase_orders` 902 · `ai_messages` 734 · `platform_audit_events` 441.
Fourteen collections hold no documents (`audit_*`, `invitations`, `password_reset_*`,
`platform_admin_*`, `product_imports`, `stock_transfer_operations`); they still carry indexes, which
is why the index total is not zero.

## Against the December 7 baseline

| Metric | Dec 7 (`…20261207T071950Z`, restored and verified) | Dec 8 (`…20261208T014002Z`, verified here) | Delta |
| --- | --- | --- | --- |
| Collections | 37 | 37 | 0 |
| Documents | 47,230 | 47,230 | 0 |
| Indexes | 145 | 145 | 0 |
| Format | `inventory-ai-backup/2` | `inventory-ai-backup/2` | — |
| Archive size | ≈2.23 MB (the other twelve measure 2,234,137–2,239,691 B) | 1,753,488 bytes | ≈ −481 KB (−21.5%) |

The numbers are identical to the archive that was actually restored on 2026-12-07, so the smaller
file is **not** a partial export: no collection and no document recorded in the manifest is missing.
The size difference is a property of the content and of the double compression (each collection is
stored as `.bson.gz`, then the container is tarred and gzipped again), not of missing data.

## Why the drill exited 1

`restore:db --dry-run` opens the scratch target before it reports what it would write. No MongoDB was
listening on `127.0.0.1:27017`, so it answered:

```text
[restore:db] connect ECONNREFUSED 127.0.0.1:27017
[restore:drill] node.exe …\restore-db.mjs failed with exit 1
```

The run stopped there, and the drill's exit status is 1 because of it. **No database was written and
no restore was attempted** — the failure is the local environment, not the archive, and every
archive-level check above had already passed before that step was reached.

## What this does not establish

- **No restore was performed**, so per-collection counts were not re-measured from a restored copy.
  The counts above are the archive's own records, and the drill proved every file matches them byte
  for byte.
- **Index names and options were not compared.** That comparison runs only after a real restore; this
  run counted the indexes the manifest records.
- **The 22% size difference is not explained per collection.** A byte-by-byte comparison against an
  older archive would show where the difference sits; it was not done, and the manifests of earlier
  archives are not stored here.
- **This page is a transcription, not tool output.** The drill writes its JSON report only when a run
  completes, and this one exited before that point, so there is no `drill-report.json` beside this
  file. Every figure above comes from the run's stdout and from the archive manifest, which is why the
  numbers were also summed independently from the per-collection entries (37 collections, 47,230
  documents, 145 indexes) rather than copied from the manifest's `totals` field alone.

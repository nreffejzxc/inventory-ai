# Restore drill — first full pass, baseline report — 2026-12-07

**Scope.** A real restore of the newest production archive into the designated scratch database
`inventoryai_test_db`. No production database was written to or overwritten, no production server or
deployment was touched, and the archive was read from the read-only R2 credential. The scratch user
holds `readWrite` on that one database, which is why the drill empties it collection by collection
rather than with `dropDatabase`.

## What ran

`CONFIRM=restore-db npm run backup:drill` — archive selection and sidecar check, GPG decryption,
`restore:db`, collection/document/index/option comparison against the archive manifest, then scratch
cleanup. Exit code **0**.

The archive restored was `inventoryai_prod_db-20261207T071950Z.tar.gz.gpg`, SHA-256
`e8fa760b356319c4008f4038429a68eb74ae239548519691a8d1a11986386470` — the same digest the 06:05Z
`backup-daily` run logged and the same one `/api/health/backup` served afterwards.

## The report

[`drill-report.json`](drill-report.json) is the drill's own output, not a transcription of the
terminal. A run prints one JSON line (`[restore:drill] report: {…}`) and saves the same object;
`--report=<path>` writes it straight into an evidence directory like this one. The file below is that
run's saved report, verbatim:

```json
{
  "tool": "inventory-ai-restore-drill",
  "runId": "inventory-ai-drill-ZucPEq",
  "archive": "inventoryai_prod_db-20261207T071950Z.tar.gz.gpg",
  "archiveAgeHours": 10.7,
  "format": "inventory-ai-backup/2",
  "collections": 37,
  "documents": 47230,
  "indexes": 145,
  "options": 0,
  "result": "pass",
  "problems": [],
  "durationMs": 10092
}
```

Because the report names the archive it restored, the digest above is a cross-check rather than the
only link between this record and the bytes that were restored.

## What it establishes

- 37 collections restored and verified one by one against the manifest — no missing collection, no
  collection present that the manifest did not record.
- 47 230 documents in total, each collection's count equal to the manifest's.
- 145 indexes recreated; for a v2 archive the index name sets matched exactly and the count was not
  zero.
- `options: 0` — the archive recorded no collection options to compare (it is not a claim that every
  collection's options were checked).
- `problems: []` — no verification problem was raised, so the run was a pass and not a pass with
  notes.
- The scratch database was emptied afterwards and the durable marker cleared; the drill refuses to run
  unless the target resolves to `inventoryai_test_db` and the live connection name matches it.

## What it does not establish

- It does not exercise the application against the restored data. No API, read-only or otherwise, was
  pointed at the scratch database; that would need a separate app instance and is not part of this
  drill.
- Index **names**, not full index definitions, are compared — the drill checks name sets, so a changed
  key pattern or option on an identically named index would not be caught.
- It proves this one archive restores. It is not evidence about any other archive in the bucket.
- The run was taken with the 30-hour freshness window in place, which selects an archive the backup
  health check still calls fresh.

## Using this as a baseline

The next full drill should be compared against the values above, not against the previous run's prose:
the same collection and document totals mean the source database did not change in a way the archive
reflects, a different `indexes` count means indexes were added or dropped, and any non-empty
`problems` is a failure regardless of `result`. `durationMs` is a rough guide only — it varies with
the machine and the network.

A pass is only trustworthy with the freshness window in force: `DRILL_MAX_AGE_HOURS` is pinned to the
health service's `DEFAULT_BACKUP_MAX_AGE_HOURS` (30), and a unit test fails if the two drift apart.

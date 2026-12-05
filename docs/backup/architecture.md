# Backup architecture and complete flow

This document describes what the repository actually implements. Every section
names the file that is responsible.

---

## 1. Architecture diagram

```text
                         ┌──────────────────────────────────────────┐
                         │        MongoDB Atlas (production)        │
                         │        inventoryai_prod_db               │
                         └───────────────────┬──────────────────────┘
                                             │ read-only driver connection
                                             │ (MONGODB_URI)
                         ┌───────────────────▼──────────────────────┐
                         │  backup:db                               │
                         │  server/scripts/backup-db.mjs            │
                         │  server/scripts/backup/lib.mjs           │
                         │  → one .jsonl.gz per collection          │
                         │  → manifest.json with SHA-256 per file   │
                         └───────────────────┬──────────────────────┘
                                             │ plaintext staging (temp, outside repo)
                         ┌───────────────────▼──────────────────────┐
                         │  backup:db:encrypted                     │
                         │  server/scripts/backup-db-encrypted.mjs  │
                         │  1. verify plaintext vs manifest         │
                         │  2. tar -czf                             │
                         │  3. gpg --encrypt (PUBLIC KEY ONLY)      │
                         │  4. write <archive>.sha256 sidecar       │
                         └───────────────────┬──────────────────────┘
                                             │ ciphertext + sidecar
             ┌───────────────────────────────┼───────────────────────────────┐
             │                               │                               │
   ┌─────────▼─────────┐          ┌──────────▼──────────┐          ┌─────────▼─────────┐
   │  Local archive    │          │  Google Drive       │          │  Cloudflare R2    │
   │  (laptop task)    │          │  gdrive:Inventory-  │          │  r2:inventoryai-  │
   │                   │          │  AI-Backups         │          │  backups/backups  │
   └─────────┬─────────┘          └──────────┬──────────┘          └─────────┬─────────┘
             │                               │                               │
   ┌─────────▼─────────┐          ┌──────────▼──────────┐          ┌─────────▼─────────┐
   │  OneDrive copy    │          │  rclone copyto      │          │  rclone copyto    │
   │  + SHA-256 check  │          │  + read back        │          │  + read back      │
   └───────────────────┘          │  + SHA-256 compare  │          │  + SHA-256 compare│
                                  └──────────┬──────────┘          └─────────┬─────────┘
                                             └───────────────┬───────────────┘
                                                             │
                                          ┌──────────────────▼───────────────────┐
                                          │  backup_runs (MongoDB collection)    │
                                          │  outcome, archive, sha256, offsite,  │
                                          │  destinations[], pruned[], detail    │
                                          └──────────────────┬───────────────────┘
                                                             │
                        ┌────────────────────────────────────┼────────────────────────────┐
                        │                                    │                            │
             ┌──────────▼──────────┐              ┌──────────▼──────────┐      ┌──────────▼───────────┐
             │ GET /api/health/    │              │ Failure email       │      │ healthchecks.io ping │
             │ backup  200 / 503   │              │ (Brevo, one per run)│      │ success or /fail     │
             └─────────────────────┘              └─────────────────────┘      └──────────────────────┘
```

Two facts the diagram is meant to make obvious:

1. **The backup path is one-way.** The runner creates and encrypts; it never has
   the private key and never decrypts.
2. **R2 is the only destination since 2026-11-30.** The Google Drive column in
   the diagram is retired, and the laptop makes no offsite copy at all. When a
   second remote is configured the rule still holds: every configured destination
   must verify or the run fails.

---

## 2. Component roles

| Component | Actual role | Source |
| --- | --- | --- |
| **MongoDB Atlas** | Holds `inventoryai_prod_db`. The current M0 tier has **no Atlas snapshots and no point-in-time recovery**. It is read by the exporter and written only for the `backup_runs` record. | Atlas plan; `docs/BACKUP_AND_RECOVERY_OPTIONS.md` |
| **GitHub Actions** | Runs the unattended cloud backup on a fresh Ubuntu runner. Triggered by its own cron and by manual dispatch. | `.github/workflows/backup-daily.yml` |
| **GitHub runner** | Installs `gnupg`, `tar`, `rclone`; imports the **public** key from a secret; runs the Node commands; is destroyed afterwards. | same workflow, steps 1–6 |
| **Node.js 24** | Runs the exporter, the encryption wrapper, the runner, the record writer and the restore tools. | `.nvmrc`, `server/package.json` `engines` |
| **`backup:db`** | The database exporter. Reads every non-`system.*` collection and writes gzipped canonical Extended JSON, one document per line, plus a v2 manifest. **This is not `mongodump`.** | `server/scripts/backup-db.mjs`, `backup/lib.mjs` |
| **`backup:db:encrypted`** | Verifies the plaintext against the manifest, tars it, encrypts it to the GPG recipient, writes the sidecar, optionally decrypts and re-verifies. | `server/scripts/backup-db-encrypted.mjs` |
| **`backup:daily`** | Orchestrates one unattended run: same-day guard → encrypted backup → every offsite destination → local copy → retention → run record → alerts → heartbeat. | `server/scripts/backup-daily.mjs` |
| **GPG** | Encrypts to the public key. Decryption happens only in a deliberate verification/restore, using the private key and passphrase. | `backup-db-encrypted.mjs`, `backup/decrypt.mjs` |
| **Public key** | Safe to hold anywhere, including GitHub Actions. It can encrypt but cannot decrypt. | secret `BACKUP_GPG_PUBLIC_KEY` |
| **Private key** | Required to decrypt. **Never present on the GitHub runner** and not stored in any repository secret. | this laptop's keyring — `private-keys-v1.d\A361C627…` (primary) and `05F35C09…` (subkey); armoured export in `~/inventory-ai-backups/gpg-keys` |
| **Passphrase** | Unlocks the private key through `gpg-agent`/pinentry. Not passed to the backup runner. | the owner's custody — no stored copy on this laptop |
| **SHA-256 checksum** | One sidecar per encrypted archive. It is the only statement of what the ciphertext should hash to. | `<archive>.sha256` |
| **Rclone** | The only program that talks to R2. Remotes are supplied through environment variables; no config file is written on the runner. | `backup/cloudSync.mjs` |
| **Google Drive** | **Retired 2026-11-30.** No longer uploaded to; the workflow carries no Drive credential. | — |
| **Cloudflare R2** | **The only offsite destination** (owner decision, 2026-11-30), reached through rclone's S3 backend with the Cloudflare provider. | `BACKUP_CLOUD_REMOTE`, default `r2:inventoryai-backups/backups`; `RCLONE_CONFIG_R2_*` |
| **`backup_runs`** | Durable per-execution history: `runId`, trigger, timestamps, outcome, archive, digest, per-destination status, pruned names, failure text, provenance. | `server/src/models/backupRun.model.ts` |
| **`/api/health/backup`** | Public freshness signal. 200 only when a recent archive is **verified** and the alert channel is believed; 503 otherwise. | `server/src/routes/health.routes.ts`, `backupFreshness.service.ts` |
| **healthchecks.io** | Dead-man switch. The runner pings only after the archive and its record exist; the service alerts on absence. | `backup/heartbeat.mjs` |
| **Brevo mail** | Sends one failure/interrupted email per run when configured. | `backupAlerts.service.ts`, `backup/alerts.mjs` |
| **Windows Task Scheduler** | The laptop's **local archive** at 03:00 Asia/Manila — the restore drill's source, not an offsite copy. Depends on the user being signed in. | `scripts/register-db-backup-scheduler.ps1`, `scripts/run-db-backup.ps1` |
| **`restore:db`** | The only shipped restore command. Refuses production; verifies every file before dropping anything. | `server/scripts/restore-db.mjs` |
| **`drill:restore`** | Restores the newest archive into a generated scratch database, compares it with the manifest, drops it and sends a heartbeat. | `server/scripts/drill-restore.mjs`, `backup/drill.mjs` |

---

## 3. What triggers a backup

There are three independent entry points.

| Trigger | What starts it | Notes |
| --- | --- | --- |
| **GitHub schedule** | `on.schedule.cron: '5 */6 * * *'` in `backup-daily.yml` | Four runs a day (00:05, 06:05, 12:05, 18:05 UTC). Only runs when `github.ref == 'refs/heads/main'`. GitHub fires schedules late (the workflow comments record 9.5–12 h on this account), which the 30-hour freshness window tolerates. |
| **Manual GitHub dispatch** | Actions → `backup-daily` → Run workflow | Input `force` defaults to `false`. With `force: false` the interval guard still applies; `force: true` skips it for a recovery re-run or a heartbeat check. A dispatch is recorded as `MANUAL`, not `SCHEDULED`. |
| **Windows Scheduled Task** | Daily 03:00 Asia/Manila while the user is signed in | Calls `scripts/run-db-backup.ps1`, which runs `backup-daily.mjs` and records the run as `MANUAL`. |
| **By hand** | `npm run backup:daily -- ...` or the two lower-level commands | Same code path; no special status. |

`concurrency: group: backup-daily, cancel-in-progress: false` means a second
delivery queues rather than overlapping.

---

## 4. The cloud run, step by step

### Step 1 — Runner starts

`.github/workflows/backup-daily.yml`:

- `runs-on: ubuntu-latest`, `timeout-minutes: 30`
- `permissions: contents: read`
- checks out the repository with `persist-credentials: false`
- installs Node from `.nvmrc`
- `npm ci` in `server/`

### Step 2 — GPG becomes available

```bash
sudo apt-get update -qq
sudo apt-get install -y -qq gnupg tar rclone
```

So the cloud runner uses **Ubuntu's GnuPG**, not the Windows Gpg4win build. That
is why the Windows-specific path handling in `backup/decrypt.mjs` does not affect
the cloud job.

### Step 3 — The public key is imported

```bash
printf '%s' "$BACKUP_GPG_PUBLIC_KEY" | gpg --batch --import
gpg --batch --list-keys --with-colons "$BACKUP_GPG_RECIPIENT" > /dev/null
```

- `BACKUP_GPG_PUBLIC_KEY` is a repository secret containing the **armoured
  public key only**.
- `BACKUP_GPG_RECIPIENT` is the 40-character fingerprint.
- The second command proves the fingerprint is present before any dump starts.
- There is **no secret name for the private key or passphrase** in this file.

### Step 4 — The database dump is generated

`backup-daily.mjs` spawns `backup-db-encrypted.mjs`, which runs `backup-db.mjs`.

`backup-db.mjs`:

1. loads `server/.env` (or the runner's environment),
2. resolves the database name through `config/env.ts`,
3. connects with Mongoose using `{ dbName }`,
4. refuses if the live connection name differs from the resolved name,
5. calls `createBackup()`.

`createBackup()` in `backup/lib.mjs`:

- lists collections, skips `system.*`, sorts the names;
- for each collection, `dumpCollection()`:
  - reads with `db.collection(name).find({})` (read-only),
  - serialises each document with canonical Extended JSON
    (`EJSON.stringify(doc, { relaxed: false })`),
  - writes one document per line, gzip level 9, to `<collection>.jsonl.gz`
    with flags `wx` (never overwrite);
- reads the collection's **options** and **index definitions** into the v2
  manifest (`readCollectionShape`);
- writes `manifest.json` **last**, with per-file `count`, `bytes`,
  `uncompressedBytes`, `sha256`, plus `options` and `indexes`.

If the database has no collections, the command refuses: an empty dump is not a
restore point. On failure it deletes the half-written directory.

### Step 5 — The archive is created

`backup-db-encrypted.mjs`:

- runs `backup:db` into a fresh OS temp directory (`inventory-ai-encrypted-*`);
- requires exactly one backup directory;
- reads `manifest.json` and calls `verifyBackup()`, which hashes **every**
  plaintext file and compares it with the manifest;
- builds `<backup-dir>.tar.gz` with `tar -czf`;
- deletes the plaintext tar after encryption.

### Step 6 — The archive is encrypted

```text
gpg --batch --yes --trust-model always --encrypt \
    --recipient <40-hex-fingerprint> \
    --output <archive>.tar.gz.gpg <archive>.tar.gz
```

- `--trust-model always` is deliberate: the runner has only the public key and
  no local trust path. The **fingerprint itself** is the trust decision.
- Only public-key material is needed. No passphrase, no private key.
- The result is `<database>-<UTC stamp>.tar.gz.gpg`.

### Step 7 — The SHA-256 sidecar is written

`writeArchiveChecksum()` hashes the encrypted archive and writes
`<archive>.sha256` with flags `wx`:

```text
<64-hex-digest>  <archive-file-name>
```

It then reads the sidecar back and recomputes the digest before reporting
success. This is public-key-only work.

### Step 8 — Rclone uploads the archive and sidecar

`backup-daily.mjs` calls `syncDestinations()` with every configured remote.
For each remote, `syncOffsite()`:

1. reads the expected digest from the sidecar;
2. `uploadArchive()`:
   - `rclone copyto --checksum <archive> <remote>/<name>`
   - `rclone copyto --checksum <archive>.sha256 <remote>/<name>.sha256`
3. `verifyRemoteArchive()`:
   - downloads the archive back to a temp file with `rclone copyto`;
   - hashes the downloaded bytes;
   - compares with the sidecar digest;
   - removes the temp file in a `finally`.
4. `pruneRemote()` applies retention only after verification succeeds.

The workflow supplies Drive through environment variables:

- `RCLONE_CONFIG_GDRIVE_TYPE=drive`
- `RCLONE_CONFIG_GDRIVE_SCOPE=drive.file`
- `RCLONE_CONFIG_GDRIVE_TOKEN` from `RCLONE_DRIVE_TOKEN_DEDICATED`
- `RCLONE_DRIVE_CLIENT_ID`, `RCLONE_DRIVE_CLIENT_SECRET`

It supplies R2 only when **all three** of `BACKUP_R2_ACCESS_KEY_ID`,
`BACKUP_R2_SECRET_ACCESS_KEY`, `BACKUP_R2_ENDPOINT` are present. A partial set
fails the job before the dump.

### Step 9 — Destination statuses are determined

`syncDestinations()` runs every destination even if an earlier one failed, and
records one result per remote:

```js
{ name: 'gdrive', remote: 'gdrive:InventoryAI-Backups', status: 'verified', detail: null }
{ name: 'r2',     remote: 'r2:inventoryai-backups/backups', status: 'failed', detail: '...' }
```

`allVerified` is `true` only when there is at least one destination, every
destination is `verified`, and none failed.

`backup-daily.mjs` writes:

- `offsite: 'verified'` only when `allVerified`;
- otherwise `copied` (local copy succeeded) or `present`;
- on failure, `offsite: 'unknown'` and the per-destination entries collected so
  far.

### Step 10 — Retention and pruning

`planRetention(names, { daily: 14, weekly: 4, monthly: 3, protect })` in
`backup/retention.mjs`:

- parses names of the exact form
  `<database>-<YYYYMMDD>T<HHMMSS>Z.tar.gz.gpg`;
- keeps the newest archive in each of the **14 most recent UTC days**, the **4
  most recent ISO weeks**, and the **3 most recent calendar months**;
- the keep set is the **union**, so one bucket never deletes another's archive;
- always keeps the newest archive and anything passed in `protect` (the archive
  just created);
- never deletes an unrecognised file;
- deletes an archive and its sidecar together, archive first.

Retention runs independently in the local archive directory, the local copy
directory, and each verified remote.

### Step 11 — The run is recorded

`runStore.mjs` connects lazily and calls
`startBackupRunRecord()` / `finishBackupRunRecord()` from
`server/src/services/backupRuns.service.ts`.

- The row is keyed by `runId` and written with `updateOne` + `upsert`, so a
  retry updates the same row.
- Best-effort: if MongoDB is unreachable, the archive work still succeeds and the
  record is skipped with a warning.
- A `RUNNING` row older than **2 hours** is read as `INTERRUPTED`.

### Step 12 — Monitoring and alerts

- `sendHeartbeat()` posts to `BACKUP_HEARTBEAT_URL` **only after the run record
  write reports success**. Failure runs post to `<url>/fail`.
- A `FAILED` run calls `notifyRunFailure()`, which sends at most one email per run
  through the configured mail provider to `BACKUP_ALERT_EMAIL`.
- The next run calls `notifyInterruptedRuns()` to alert on stale `RUNNING` rows.
- `/api/health/backup` reads the newest 20 rows and reports `fresh` only when a
  `SUCCESS` row has `offsite: 'verified'`, a 64-hex `sha256`, an archive name and
  a parseable `finishedAt`, and that finish is within `BACKUP_MAX_AGE_HOURS`
  (default 30).
- `scheduledAttested` is a separate question: it is true only when the newest
  `SCHEDULED` claim carries GitHub provenance for this workflow file on
  `refs/heads/main`, a numeric run id, a 40-hex SHA and a Linux platform.
- `lastAlertError` explains a silent alert: the **newest run that needed one** (the
  newest non-`SUCCESS` row) had its alert rejected, with the provider's own answer
  clipped to 300 characters. An older rejection stops counting as soon as a later

- The same field also records an alert that could not be **attempted** at all: no
  `BACKUP_ALERT_EMAIL`, no configured mail provider, or a relay key missing or refused on either
  side. Those used to leave the row untouched and the endpoint green, which is the one
  failure that never clears by itself.
  failure's alert goes out, so a repaired channel clears the field.
- `alertingHealthy` is that same fact as a verdict: `/api/health/backup` answers
  **503** while it is false — even when `fresh` is true — so a monitor escalates a
  channel that would not report the next failure. `fresh` is never affected, and
  both verdicts are published so a reader can tell which half failed.

### Step 13 — What happens when a destination fails

| Situation | Result |
| --- | --- |
| One of two destinations fails | The other is still attempted. The run **fails** after both are tried; `destinations[]` records which failed; `offsite` stays `unknown`; `/api/health/backup` returns 503. |
| Both destinations fail | Both entries are recorded as failed; run fails. |
| Drive is unreachable during the same-day pre-check | The pre-check throws, a `FAILED` row is written, one alert is sent, and **no dump is made**. A pre-check that cannot run is treated as a failed run, not as "nothing there". |
| A destination verifies but retention fails on it | The destination is treated as failed; the run fails. The archive is not deleted. |
| R2 partially configured on the runner | The job exits before the dump, naming the three required secrets. |
| R2 malformed on a local run | `assertRemote()` rejects it before any upload; the run fails. |
| Mail or heartbeat is not configured | Backup proceeds; only the record and log exist. |
| Run record cannot be written | Backup proceeds; heartbeat is skipped deliberately because the evidence was not stored. |

---

## 5. The idempotency guards

Two guards in `backup/cloudSync.mjs`, one per cadence. Both list **every configured
remote** the same way — `assertRemote`, then `rclone mkdir` (idempotent, creates the
folder on the first ever run), then `rclone lsf --files-only --max-depth 1` — and
both throw when a destination cannot be listed, so the caller opens a run record,
writes `FAILED`, and alerts.

| Guard | Flag | Skips when | Used by |
| --- | --- | --- | --- |
| `precheckSameDay()` | `--skip-if-today` | every destination holds an archive whose stamped date is the current UTC day | local runs, manual scripts |
| `precheckRecent()` | `--skip-if-recent=<hours>` | every destination's **newest** archive is younger than the window | the six-hourly GitHub schedule (`5`) |

**Why two.** "Has today been backed up?" is the right question for one run a day and
the wrong one for four: the day-based answer would suppress three of the four runs.
The workflow therefore passes `--skip-if-recent=5` unless its `force` input is true.
A duplicate delivery inside the window is still a clean no-op — no second archive, no
second run row, no second email.

**Retention had to follow.** `planRetention()` keeps one name per bucket period, so
a 14-slot daily bucket holds one archive per UTC day. With four runs a day the 06:05
run would have pruned the 00:05 archive it replaced. `--recent=8` (/`BACKUP_RETENTION_RECENT`)
adds the eight newest archives to the keep set unconditionally — two days of intraday
recovery points on top of the 14/4/3 union. The default is `0`, which is exactly the
old daily policy.

> The older owner guide still says the guard checks only the primary remote.
> That is no longer true; see [`security-and-limitations.md`](security-and-limitations.md) §7.

---

## 6. GitHub runner versus your Windows laptop

| Question | GitHub Actions runner | Your Windows laptop |
| --- | --- | --- |
| Who runs it | GitHub's Ubuntu VM | Windows Task Scheduler, as your user |
| Depends on your laptop being on? | **No** | **Yes** — the task does not run while the account is signed out |
| GPG installation | Ubuntu `gnupg` from apt | Two installs: Gpg4win (default `%APPDATA%\gnupg`) and Git for Windows' MSYS GnuPG (`~/.gnupg` keyring) |
| Keyring | Temporary; public key imported from a secret | Your persistent keyring, which holds the private key |
| Private key present? | **No** | **Yes** |
| Passphrase present? | **No** | Not stored on the machine — it lives in the owner's custody |
| Destinations | Cloudflare R2 only | Local archive folder; nothing is uploaded |
| Run record | Writes `backup_runs` in production | Writes `backup_runs` in production |
| What it proves | The database can be dumped, encrypted and placed offsite without a human | A local archive exists for the restore drill; it is **not** an offsite copy |

**The cloud backup does not depend on the laptop.** The *recovery* currently
does: decryption needs the private key and the passphrase, and both are only
reachable through this laptop — the key in the keyring, the passphrase in the
owner's memory with no stored copy. That is the central limitation in
[`security-and-limitations.md`](security-and-limitations.md).

---

## 7. Restore architecture

```text
encrypted archive + sidecar
        │
        ├─ sha256 check of the ciphertext      (no key)
        │
        ├─ gpg --decrypt                        (private key + passphrase)
        │
        ├─ tar listing safety check             (no links, no traversal, one root)
        │
        ├─ tar -xzf into a temp directory
        │
        ├─ manifest.json read
        ├─ every file hashed vs manifest
        │
        └─ restore:db  ── only inventoryai_test_db / inventoryai_dev_db
                        ── CONFIRM=restore-db required
                        ── verifies every file BEFORE the first drop
                        ── drops each collection, recreates options,
                           inserts documents, recreates indexes last
                        ── refuses if installed count != manifest count
```

Two shipped restore paths:

- **`restore:db`** — restores into a disposable database. Use `--dry-run` to
  verify without writing.
- **`drill:restore`** — restores into `inventoryai_drill_<stamp>`, compares
  collections, document counts and index names with the manifest, cleans up its
  plaintext, drops the scratch database and sends a heartbeat. TTL collections
  are compared structurally, not by count, because MongoDB expires them on its
  own schedule.

There is **no supported production restore**. `assertRestoreTarget()` refuses
production-like names and anything outside the two-value allowlist before a
connection is opened.

---

## 8. Status classification

### Implemented and operational

- Driver-based, read-only exporter with a v2 manifest.
- GPG encryption to the public key.
- SHA-256 sidecar for the encrypted archive.
- rclone upload, read-back and digest verification.
- Google Drive and Cloudflare R2 destinations.
- Same-day guard across all configured destinations.
- 14/4/3 retention in every destination.
- `backup_runs` history, freshness endpoint, failure alerts, heartbeat.
- `--verify`, `restore:db`, `drill:restore`.
- Windows local archive task scripts (no offsite copy since 2026-11-30).

### Implemented but not fully verified in this documentation pass

- Restore **from the R2 copy** (the code supports `--cloud=r2:...`; no recorded
  run).
- Recovery on a **separate machine** (not tested; the export was only imported
  into a throwaway keyring on this laptop).
- The attestation monitor's current Scheduled Task registration (the script
  exists; the registration was not re-checked).

### Planned or proposed

- A supported production restore path.
- Paid Atlas tier with snapshots/PITR.
- An independent escrow copy of the private key and a second-machine drill.
- A second recipient key (mentioned as an option, not implemented).

### Legacy or unused

- **`mongodump`** — never invoked. The exporter is the project's own Node code.
- **R2 has no remote on this laptop** — `rclone listremotes` answered only
  `gdrive:` and `gdrive2:` on 2026-11-30. A manual download needs an `r2` remote
  added first, or the Cloudflare dashboard. The workflow uses its own R2
  credential, which this laptop does not have
  definition from the laptop's.
- **`BACKUP_TRIGGER=SCHEDULED` on a local run** — refused; a local run is
  recorded as `MANUAL`. Only a GitHub `schedule` event can claim `SCHEDULED`.

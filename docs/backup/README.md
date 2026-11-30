# Inventory AI backups — owner documentation

This folder explains how Inventory AI backs up its production database, how the
pieces fit together, and how you can verify and restore a backup yourself on
Windows. It was written after reading the actual scripts, workflow, service code
and keyring — not from memory.

**Read this page first.** It gives you the five-minute version and tells you which
page to open next.

---

## The five-minute version

1. **A GitHub Actions job** runs every six hours (**00:05, 06:05, 12:05, 18:05 UTC**
   — four times a day) on GitHub's own
   Linux runner. It does **not** need your laptop to be on.
2. It reads the production database **read-only** with the project's own Node.js
   exporter. It does **not** use `mongodump`; it writes one gzipped
   line-per-document file per collection plus a `manifest.json` of SHA-256
   hashes.
3. It checks every plaintext file against the manifest, packs the files into a
   `tar.gz`, and **encrypts the archive with GPG using the public key only**.
   The private key and passphrase are not on GitHub.
4. It writes a **SHA-256 sidecar** next to the archive, uploads both files with
   **rclone** to **Cloudflare R2**, then
   **downloads each copy again and compares its SHA-256** before calling the run
   verified.
5. It records the run in the `backup_runs` MongoDB collection. The public
   endpoint `GET /api/health/backup` answers **200** only when the newest
   verified archive is fresh (default maximum age **18 hours**).
6. A separate Windows Scheduled Task on your laptop writes a **local archive**
   at **03:00 Asia/Manila** in `C:\Users\jeffe\inventory-ai-backups\archives`. It is
   the **restore drill's source**, not an offsite copy: nothing is uploaded and no
   OneDrive copy is made. It depends on your laptop being signed in; the GitHub
   copy does not.
7. **Restoring is a manual, deliberate operation.** The shipped restore command
   refuses production and will only write to `inventoryai_test_db` or
   `inventoryai_dev_db`.

The one sentence to remember:

> An archive is only a backup once it is off the machine **and** something has
> restored it. GitHub provides the off-machine copy; the restore drill provides
> the proof.

---

## Status at a glance

Legend:

- **Operational** — implemented in the repository and supported by recorded
  evidence.
- **Implemented, not fully verified here** — the code exists, but this
  documentation pass did not re-run the live proof.
- **Not implemented** — do not expect it to work.
- **Legacy / unused** — present in the tree or in old notes but not part of the
  current path.

| Thing | Status | Where it lives |
| --- | --- | --- |
| Cloud daily backup | **Operational** (configured; live firing recorded in the working tree, not re-triggered for this document) | `.github/workflows/backup-daily.yml` |
| Database exporter | **Operational** | `server/scripts/backup-db.mjs`, `server/scripts/backup/lib.mjs` |
| GPG encryption wrapper | **Operational** | `server/scripts/backup-db-encrypted.mjs` |
| SHA-256 sidecar | **Operational** | written by `backup-db-encrypted.mjs` |
| Google Drive upload + read-back | **Retired 2026-11-30** — R2 is the only offsite destination; the code path is kept but unused | `server/scripts/backup/cloudSync.mjs` |
| Cloudflare R2 upload + read-back | **Operational — the only offsite destination**; live proof recorded 2026-11-29 in `docs/guides/21-backup-and-restore.md` §9 | same module, enabled by workflow env |
| Retention: a 7-day age window at four runs a day, with 14/4/3 as the fallback | **Operational** — the schedule sets `--max-age-days=7` | `server/scripts/backup/retention.mjs` |
| GPG key expiry check + notification | **Operational** in the workflow; the console shows the same verdict | `server/scripts/check-backup-key.mjs`, `server/src/services/backupKeyStatus.service.ts` |
| Run history in MongoDB | **Operational** | `backup_runs`, `server/src/services/backupRuns.service.ts` |
| Freshness endpoint | **Operational** | `GET /api/health/backup` |
| Dead-man heartbeat | **Operational when the secret is set** | `server/scripts/backup/heartbeat.mjs` |
| Failure email | **Operational when mail and recipient are set** | `server/src/services/backupAlerts.service.ts` |
| Windows local archive (restore-drill source) | **Disabled 2026-11-30** — the task is kept but not running; last run 2026-11-30 14:17, result 0 | `scripts/run-db-backup.ps1`, `scripts/register-db-backup-scheduler.ps1` |
| Encrypted archive verify | **Operational** | `backup-db-encrypted.mjs --verify` |
| Restore to test/dev | **Operational** | `server/scripts/restore-db.mjs` |
| Full restore drill to a scratch database | **Operational**; a 47,158-document drill is recorded in `docs/DEVELOPMENT_LOG.md` (2026-11-28) | `server/scripts/drill-restore.mjs` |
| Restore **from the R2 copy** | **Implemented, not verified** | `--cloud=r2:...` path exists; no recorded R2-source restore |
| Restore of production | **Not implemented** | `restore:db` refuses production by design |
| Atlas automatic snapshots / PITR | **Not available on the current M0 tier** | Atlas plan limitation |
| Separate-machine recovery | **Not verified** | see `security-and-limitations.md` |
| `mongodump` | **Legacy / unused** | the project never calls it |

---

## What to read next

| If you want to… | Read |
| --- | --- |
| Understand the whole architecture and every step, with source references | [`architecture.md`](architecture.md) |
| Understand GPG keys, the keyring, the passphrase, and why the private key never goes to GitHub | [`gpg-key-management.md`](gpg-key-management.md) |
| Rotate a key on its two-year cycle, or immediately after a compromise | [`gpg-key-rotation.md`](gpg-key-rotation.md) |
| Understand the 7-day retention policy and why R2 Bucket Lock stays off | [`retention-and-bucket-locks.md`](retention-and-bucket-locks.md) |
| Know where the private key and passphrase are kept, and how to restore with them | [`key-custody.md`](key-custody.md) |
| Run safe GPG commands in PowerShell on this laptop | [`windows-powershell-runbook.md`](windows-powershell-runbook.md) |
| Recover a database: find, download, checksum, decrypt, restore | [`recovery-runbook.md`](recovery-runbook.md) |
| Know exactly what is protected, what is not, and what would happen if the laptop died | [`security-and-limitations.md`](security-and-limitations.md) |

Deeper, older documents still exist and are not replaced by this folder:

- [`../guides/21-backup-and-restore.md`](../guides/21-backup-and-restore.md) —
  the long owner guide, including the incident playbook.
- [`../BACKUP_ENCRYPTED_RUNBOOK.md`](../BACKUP_ENCRYPTED_RUNBOOK.md) — the
  encryption wrapper's contract and GPG host notes.
- [`../BACKUP_AND_RECOVERY_OPTIONS.md`](../BACKUP_AND_RECOVERY_OPTIONS.md) —
  what paid Atlas tiers would add.

Where they disagree with this folder, **the code wins**, and the discrepancy is
listed in [`security-and-limitations.md`](security-and-limitations.md) §7.

---

## The important facts, in one place

| Fact | Value |
| --- | --- |
| GPG fingerprint | `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` |
| Long key ID | `DAA4DB67BAC14E26` |
| Key identity | `Inventory AI DB Backup <backup@inventory-ai.local>` |
| Key algorithm / size | RSA 4096 |
| Key created | 2026-11-27 |
| Archive name | `<database>-<YYYYMMDD>T<HHMMSS>Z.tar.gz.gpg` |
| Sidecar name | `<archive>.sha256` |
| Archive contents | one gzipped Extended-JSON file per collection + `manifest.json` |
| Retention | a 7-day age window (`--max-age-days=7`): every archive inside it is kept — about 28 at four runs a day — and everything older is deleted. Without the window the count policy is 14 daily / 4 weekly / 3 monthly plus the 8 newest kept whole |
| GitHub schedule | `5 */6 * * *` (00:05, 06:05, 12:05, 18:05 UTC — four runs a day) |
| Laptop schedule | daily 03:00 Asia/Manila (UTC+8) |
| Offsite destination | `r2:inventoryai-backups/backups` — the only one |
| Manual download | needs an rclone `r2` remote; this laptop has only `gdrive:` and `gdrive2:` configured |
| R2 remote | `r2:inventoryai-backups/backups` |
| Approved restore targets | `inventoryai_test_db`, `inventoryai_dev_db` |
| Allowed archive age for `fresh` | 18 hours (`BACKUP_MAX_AGE_HOURS`): three six-hour periods |
| Key expiry check | `node scripts/check-backup-key.mjs` (public key only); warns at 60 days and 14 days |

**Do not treat a file's existence as proof that recovery works.** The private
key, the passphrase and a successful decrypt are three different things. §6 of
[`security-and-limitations.md`](security-and-limitations.md) separates what was
verified from what is only assumed.

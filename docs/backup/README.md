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
   verified archive is fresh (default maximum age **30 hours**).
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
| Cloud daily backup | **Encrypts to the current key; no archive has been proven restorable yet.** Both secrets were updated to `E8990DA9908758B5898CA80EC73A87C7B922757C` at 2026-12-05T11:01Z. Archives made before that — including 2026-12-04T09:34Z, which imported `B78D898889ACE007` — stay unreadable. Run the workflow once and decrypt the new archive to close the loop | `.github/workflows/backup-daily.yml` |
| Database exporter | **Operational** | `server/scripts/backup-db.mjs`, `server/scripts/backup/lib.mjs` |
| GPG encryption wrapper | **Operational** | `server/scripts/backup-db-encrypted.mjs` |
| SHA-256 sidecar | **Operational** | written by `backup-db-encrypted.mjs` |
| Google Drive upload + read-back | **Retired 2026-11-30** — R2 is the only offsite destination; the code path is kept but unused | `server/scripts/backup/cloudSync.mjs` |
| Cloudflare R2 upload + read-back | **Operational — the only offsite destination**; live proof recorded 2026-11-29 in `docs/guides/21-backup-and-restore.md` §9 | same module, enabled by workflow env |
| Retention 14 / 4 / 3 | **Operational** | `server/scripts/backup/retention.mjs` |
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
| Know where the private key and passphrase are kept, and how to restore with them | [`key-custody.md`](key-custody.md) |
| Follow GPG step by step in Git Bash — the only GPG guide: install, keys, passphrase, expiry, revoke, recovery | [`gpg-key-management-guide.md`](gpg-key-management-guide.md) |
| Look up a command instead of reading the whole guide | [`gpg-command-reference.md`](gpg-command-reference.md) |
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

**Key state, measured 2026-12-05 — one key exists.** It was created on 2026-12-04,
after both earlier keys were deleted:

```text
pub   ed25519/C73A87C7B922757C 2026-12-04 [SC] [expires: 2028-12-03]
      E8990DA9908758B5898CA80EC73A87C7B922757C
uid                 [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
sub   cv25519/81439C6B25DA07BD 2026-12-04 [E] [expires: 2028-12-03]
```

An armoured private-key export (886 bytes) and a revocation certificate (288
bytes) were created in `~/inventory-ai-backups/gpg-keys` on 2026-12-05, and the
export was proved importable in a throwaway keyring. The two deleted keys
(`4262CC9D…89ACE007`, `48EFE85D…DD357118`) have no private key left, so the
archives encrypted to them can never be read again.

| Fact | Value |
| --- | --- |
| GPG key | one key, created 2026-12-04 |
| GPG fingerprint | `E8990DA9908758B5898CA80EC73A87C7B922757C` |
| Long key ID | `C73A87C7B922757C` |
| Key identity | `jaffy <jeffernmalinaoqwe@gmail.com>` |
| Key algorithm / size | ed25519 (certify/sign) + cv25519 (encrypt) |
| Expiry | **2028-12-03** |
| Keyring | `C:\Users\jeffe\.gnupg` → `Desktop\Inventory-AI-Backup-Keys\gnupg` |
| Private-key export | `~/inventory-ai-backups/gpg-keys/inventory-ai-private-E8990DA9.asc`, 886 bytes, passphrase-protected |
| Revocation certificate | `~/inventory-ai-backups/gpg-keys/E8990DA9-revoke.asc`, 288 bytes |
| Off-machine custody | **not yet** — no copy of the export or the passphrase is off this laptop |
| GitHub secrets | updated 2026-12-05T11:01Z — both name the current key |
| Archive name | `<database>-<YYYYMMDD>T<HHMMSS>Z.tar.gz.gpg` |
| Sidecar name | `<archive>.sha256` |
| Archive contents | one gzipped Extended-JSON file per collection + `manifest.json` |
| Retention | 14 daily, 4 weekly, 3 monthly (union of buckets), plus the 8 newest archives kept whole (`--recent=8`) |
| GitHub schedule | `5 */6 * * *` (00:05, 06:05, 12:05, 18:05 UTC — four runs a day) |
| Laptop schedule | daily 03:00 Asia/Manila (UTC+8) |
| Offsite destination | `r2:inventoryai-backups/backups` — the only one |
| Manual download | needs an rclone `r2` remote; this laptop has only `gdrive:` and `gdrive2:` configured |
| R2 remote | `r2:inventoryai-backups/backups` |
| Approved restore targets | `inventoryai_test_db`, `inventoryai_dev_db` |
| Allowed archive age for `fresh` | 30 hours (`BACKUP_MAX_AGE_HOURS`) |

**Do not treat a file's existence as proof that recovery works.** The private
key, the passphrase and a successful decrypt are three different things. §6 of
[`security-and-limitations.md`](security-and-limitations.md) separates what was
verified from what is only assumed.

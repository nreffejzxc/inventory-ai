# Security model, recovery risks and limitations

This page separates what is **verified**, what is **recorded but not re-proven**,
and what is **assumed**. Do not read a file's existence as proof that recovery
works.

---

## 1. What the archives contain

A backup is a full copy of the production database. That includes:

- `users` — password hashes and account records;
- `sessions` — live session rows;
- `platform_admins`, `platform_admin_sessions` — the platform operator plane;
- every product, stock movement, transaction, purchase order, supplier, location,
  category, AI conversation and audit record.

Treat an archive exactly like the production database. Encryption is what makes
it safe to store offsite; it is not a reason to loosen handling.

The `backup_runs` collection holds no credential, no passphrase and no private
key — only archive names, digests, statuses and failure text.

---

## 2. Where the key material actually is

Verified by read-only listing on 2026-11-30:

| Item | Location | Size | Status |
| --- | --- | --- | --- |
| Private key | `C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg\private-keys-v1.d\E3D7678CF84C0B844F8B59FD1F52688FAB449ECB.key` | 4,022 bytes | Present, in GnuPG agent format, not read |
| Public key export | `...\Inventory-AI-Backup-Keys\backup-public-key.asc` | 1,668 bytes | Present |
| Revocation certificate | `...\gnupg\openpgp-revocs.d\24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev` | 1,804 bytes | Present |
| Passphrase | `...\Inventory-AI-Backup-Keys\secrets\gpg-passphrase.dpapi` | 620 bytes | Present, DPAPI-protected |
| Heartbeat URLs | `...\secrets\healthchecks-ping-url`, `restore-drill-ping-url` | 57 bytes each | Present (secret) |
| rclone client material | `...\secrets\rclone-client.json` | 413 bytes | Present (secret) |

The keyring and secret folder are reached through junctions:

```text
C:\Users\jeffe\.gnupg          → Desktop\Inventory-AI-Backup-Keys\gnupg
C:\Users\jeffe\.backup-secrets → Desktop\Inventory-AI-Backup-Keys\secrets
```

The junction target was verified with `Get-Item`: `LinkType: Junction`.

### Is the private key protected by a passphrase?

**Recorded: yes. Re-proved in this documentation pass: no.**

The 2026-11-28 development log records a drill that decrypted an archive after
all `gpg-agent` processes were killed, which is evidence the passphrase works.
Proving protection requires the negative control: clear the agent cache and
confirm a decrypt **fails** without the passphrase. That was not run here because
it would exercise the real key and archive.

### Is the passphrase portable?

**No.** The passphrase is stored as a Windows DPAPI (current-user) blob. It can
be read only by the same Windows account on the same machine. Copying the blob
to another computer or another profile yields nothing.

The documented retrieval snippet decrypts it in memory for the current user.
That snippet was **not** executed in this pass, because it would print the
passphrase to a terminal.

### Is there an independent copy of the private key?

**No, not in the escrow folder.** The folder contains:

- `backup-public-key.asc` (public only);
- the keyring's agent-format `.key` file;
- the revocation certificate.

There is **no armoured secret-key export** (`-----BEGIN PGP PRIVATE KEY BLOCK-----`)
anywhere in that folder. The only private key is the one in the live keyring.

### Has separate-machine recovery been tested?

**No.** Separate-machine recovery was not tested in this documentation pass. The
procedure in [`recovery-runbook.md`](recovery-runbook.md) §9 is therefore a plan,
not a verified capability.

---

## 3. What would happen if the laptop or profile were lost

| Event | Private key | Passphrase | Result |
| --- | --- | --- | --- |
| Windows profile corrupted, disk intact | Keyring folder still on disk | DPAPI blob may be unreadable without the profile | Key survives; passphrase may not. Recovery depends on a password-manager copy. |
| Laptop lost, stolen or destroyed | Key gone unless the Bitwarden / paper copy is used | Blob gone | **Every archive is unreadable** from this machine. R2 holds ciphertext that only the Bitwarden or paper key plus passphrase can open. |
| Laptop replaced, old disk cloned | Key may be present | DPAPI usually tied to the account/machine | Do not assume the blob still works; test a decrypt before deleting the old machine. |
| Key deleted accidentally | Gone unless exported | Still present | Archives unreadable; passphrase alone is useless. |

The public key is **not** the risk. It can be re-exported from any keyring that
has the private key, and it is already stored as `backup-public-key.asc`. The
private key and passphrase are the single points of failure.

---

## 4. What is still required for reliable independent recovery

These are owner actions. None of them is performed by this documentation.

1. **Put the passphrase in a password manager.** This is the highest-value,
   lowest-effort action. Without it, the DPAPI blob is the only copy and it dies
   with the Windows profile.
2. **Create an armoured private-key export on offline media.** Use
   `gpg --export-secret-keys` (see
   [`windows-powershell-runbook.md`](windows-powershell-runbook.md) §3). Store it
   somewhere other than the laptop, not in Drive/R2, not in the repository.
3. **Store the revocation certificate separately** from the private key, so a
   compromised key can be revoked without also exposing the key.
4. **Run the recovery procedure on a second machine** — import the private key,
   use the password-manager passphrase, verify an archive, and restore into a
   disposable database. Record the date and result.
5. **Record the result** in `docs/DEVELOPMENT_LOG.md` (a new dated entry), not by
   rewriting an old one.
6. Optional: use a **second recipient key** so one lost key does not strand every
   archive. This is a design change, not a documentation step.

Until steps 1–4 are done, the system has **one machine** of recovery depth.

---

## 5. What the security controls do and do not prove

| Control | Proves | Does not prove |
| --- | --- | --- |
| SHA-256 sidecar | The ciphertext is the file that was written | That the archive decrypts, or that the data restores |
| `--verify` | Sidecar matches; archive decrypts; every file matches the manifest | That MongoDB accepts the documents |
| `restore:db --dry-run` | Every file verifies; the restore path accepts the target | That a real restore completes |
| Real restore / `drill:restore` | Documents, counts and (v2) indexes come back | That production can be restored — no supported path exists |
| GitHub run record `offsite: verified` | The archive was re-downloaded from **every configured destination** and matched its sidecar | That the archive was decrypted or restored |
| `scheduledAttested` | The newest `SCHEDULED` claim came from this workflow file on `main`, via a GitHub `schedule` event on Linux | That the backup content is good |
| `lastAlertError` / `alertingHealthy` | The newest run that needed an alert had it rejected by the mail provider, and with what answer, clipped to 300 characters; the route answers 503 while that is true | That any alert reached the operator, or anything about the archive |
| Healthchecks.io ping | A run reached the point after a verified archive and a written record | That the archive is restorable |

### Trust boundary

The sidecar is not a signature. It states what the archive should hash to, and
it travels with the archive. Someone who can replace both can replace the pair.
Verify only copies from controlled storage, and do not open an archive from an
untrusted party.

The tar listing guard rejects absolute paths, `..`, backslashes, links and
special files before extraction, but it is not a general-purpose sandbox for
hostile tar archives.

---

## 6. Verified facts versus assumptions

### Verified in this audit (read-only)

- The public key, key ID, fingerprint, user ID and creation date in
  `gpg-key-management.md` match the live keyring.
- The private-key file exists in the keyring, and no armoured secret export
  exists in the escrow folder.
- `.gnupg` is a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`.
- The passphrase blob exists (620 bytes); it is DPAPI-format and not portable.
- The exporter is Node/Mongoose-based and does **not** invoke `mongodump`.
- The workflow imports only a public key; no private-key or passphrase secret
  name appears in it.
- Retention is a **7-day age window** on the scheduled path (`--max-age-days=7`): every archive
  inside the window is kept — about **28** at four runs a day — and everything older is deleted.
  Without the window the count policy is 14 daily / 4 weekly / 3 monthly as a union, plus the eight
  newest kept whole (`--recent=8`). The newest archive, the archive the run just verified and any
  unparseable name are never removed by either policy.
- Both skip guards check **every configured destination**: `--skip-if-today` (the
  day's archive) and `--skip-if-recent=<hours>` (the newest archive's age).
- Restore targets are exactly `inventoryai_test_db` and `inventoryai_dev_db`.
- `/api/health/backup` requires a verified offsite archive within **18 hours**.

### Recorded in the repository, not re-run here

- A 2026-11-28 drill restored **47,158 documents** after a cold agent
  (`docs/DEVELOPMENT_LOG.md`).
- Cloudflare R2 live proofs, including a GitHub manual run (`46242559543`),
  are recorded in `docs/guides/21-backup-and-restore.md` §9. That run verified
  Drive and R2 together; the Drive leg was retired on 2026-11-30.
- The workflow has fired on its schedule; dates appear in the working tree's
  backup documentation and workflow comments.

### Assumed or unverified

- That a restore **from the R2 copy** works (the code path exists; no recorded
  run).
- That the current Windows Scheduled Task is registered and enabled (the scripts
  exist; the registration was not queried in this pass).
- That the attestation monitor's Scheduled Task is registered and running (the
  wrapper script exists; no registration script or live query was found here).
- That the private key is still passphrase-protected (recorded, not re-proved).
- That a second machine can import the key and restore (not tested).
- That the workflow's schedule will keep firing on time (GitHub schedules are
  best-effort and have been measured 9.5–12 hours late). The schedule is
  `5 */6 * * *` since 2026-11-30 (four deliveries a day); no run on that cadence
  had executed when this line was written, so four-archives-a-day is configuration
  and unit-test evidence, not history.
- That this laptop can reach R2 at all: `rclone listremotes` answered
  `gdrive:` and `gdrive2:` only on 2026-11-30, so a manual download from R2
  needs an `r2` remote configured first.

---

## 7. Inaccurate or outdated statements found in existing documentation

These were **not edited** in this documentation-only pass. They are listed so the
owner can decide.

| Location | Statement | What the code/record shows |
| --- | --- | --- |
| `docs/guides/21-backup-and-restore.md` §7B | "The only measured drill was 16 documents / 7 collections." | `docs/DEVELOPMENT_LOG.md` (2026-11-28) records a drill that restored **47,158 documents** from the newest archive after a cold agent. The 16-document figure is an older measurement. |
| `docs/guides/21-backup-and-restore.md` §9, "Two limitations" | "The same-day guard still asks only the primary remote… an R2-only run has no same-day guard." | `backup-daily.mjs` passes `[cloud, secondary].filter(Boolean)` to whichever pre-check runs, which skips only when **every** destination qualifies and fails if any cannot be listed. **Corrected 2026-11-30** in the guide itself; the guide now states the remaining, accurate limit (the interval is a time window, not a scheduled-slot ledger). |
| `docs/guides/21-backup-and-restore.md` §2 | "**no authenticated R2 upload has been proven yet**." | Contradicted the guide's own §9, which records a verified R2 upload and read-back on 2026-11-29. **Corrected 2026-11-30**, when R2 also became the only offsite destination. |
| `docs/guides/21-backup-and-restore.md` §9 | "the weekly drill" / implied schedule. | No weekly drill scheduler was found in the repository. `drill:restore` exists, but its cadence is not established by any script inspected here. |
| `.github/workflows/production-health-watch-v2.yml` comment vs `.github/workflows/backup-daily.yml` comment | The health-watch comment says this repository has never received a GitHub `schedule` event and `backup-daily` shows zero scheduled runs; the backup workflow comment says schedules do fire here. | The two comments disagree. The working tree's guide records a successful scheduled run on 2026-11-28; that live fact was not re-verified in this pass. |
| `docs/BACKUP_ENCRYPTED_RUNBOOK.md` | Records GnuPG 2.4.9 as the verified version. | The owner's PowerShell session uses Gpg4win **2.5.24**; Git Bash uses 2.4.9. Both exist; the document is accurate for the Git-for-Windows path but not for the native one. |
| `docs/README.md` | No entry for this `docs/backup/` set. | This pass adds one. |

---

## 8. Verification performed for this documentation pass

| Check | Result |
| --- | --- |
| `node scripts/check-docs.mjs` | Exit **0**; 49 active documents indexed, all living references within cadence |
| Relative-link check across this folder and `docs/README.md` | **0 broken links** |
| `gpg --list-keys` / `--with-colons --fingerprint` against `$HOME\.gnupg` | Public key, key ID, fingerprint, user ID and creation date match §2 |
| `Get-Item "$HOME\.gnupg"` in PowerShell | `LinkType: Junction`, target `C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg` |
| Folder listing of the escrow directory (names/sizes only) | Private-key file, public export, revocation certificate and passphrase blob present; no armoured secret export |
| `Test-Path` on the revocation certificate | `True` |
| Read of the workflow, exporter, wrapper, cloud sync, retention, run store, alerts, health route and restore scripts | Statements in `architecture.md` traced to those files |

Not performed, deliberately: any decrypt, export, import, restore, upload,
deletion or keyring change; any query of the production database; any GitHub or
cloud mutation.

## 9. Residual risks

| Risk | Impact | Current mitigation |
| --- | --- | --- |
| One private key, one machine | Total loss of recoverability if the laptop dies | None yet — owner action required |
| DPAPI passphrase | Not portable; profile loss is fatal | None yet — password-manager copy required |
| No production restore path | Production data loss cannot be repaired with shipped tools | Deliberate safety choice; paid Atlas tier or a future approved import path |
| M0 Atlas tier | No snapshots, no PITR | Daily logical backups are the only recovery point |
| Restore from R2 unproven | A Drive outage plus a broken local copy leaves an unproven path | Drive + local + R2 redundancy; run an R2-source drill |
| R2 has no hard spend cap | Usage above the free allowance is billed automatically | Small data volume; owner monitors billing |
| GitHub schedule delay | A run can land 9.5–12 h late | 30-hour freshness window; local second copy |
| Laptop task requires sign-in | Days when the laptop is off have no local backup | GitHub copy is independent |
| Archive is a credential copy | A decrypted archive is as sensitive as production | Encryption at rest; plaintext staging removed; restore dry-runs into disposable targets |

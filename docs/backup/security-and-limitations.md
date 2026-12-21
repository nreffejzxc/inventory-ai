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

Measured read-only on **2026-12-05**.

| Item | Location | Status |
| --- | --- | --- |
| Private key | `...\gnupg\private-keys-v1.d` | **Present** — two `.key` files: `A361C627…` (primary) and `05F35C09…` (encryption subkey) |
| Public key | `...\gnupg\public-keys.d\pubring.db` (keyboxd) | **Present** — `E8990DA9908758B5898CA80EC73A87C7B922757C` |
| Armoured private-key export | `~/inventory-ai-backups/gpg-keys/inventory-ai-private-E8990DA9.asc` | **Present**, 886 bytes, passphrase-protected |
| Revocation certificate | `...\gnupg\openpgp-revocs.d\E8990DA9…757C.rev` and `~/inventory-ai-backups/gpg-keys/E8990DA9-revoke.asc` | **Present** |
| Passphrase | the owner's custody | **No stored copy on this laptop** — no DPAPI blob |
| Heartbeat URLs | `...\secrets\healthchecks-ping-url`, `restore-drill-ping-url` | Present (secret) |
| rclone client material | `...\secrets\rclone-client.json` | Present (secret) |

The keyring and secret folder are reached through links:

```text
C:\Users\jeffe\.gnupg          → Desktop\Inventory-AI-Backup-Keys\gnupg
C:\Users\jeffe\.backup-secrets → Desktop\Inventory-AI-Backup-Keys\secrets
```

Git Bash reports the first one as a symlink; Windows reports a junction for the
second. Both resolve into the Desktop folder, so a profile wipe still takes the
key with it unless the export exists somewhere else.

### Is the private key protected by a passphrase?

**Yes.** The armoured export carries `iter+salt S2K` AES-256 protection on both
the primary key and the encryption subkey (`gpg --list-packets`). The passphrase
itself is not stored on this machine.

### Is the passphrase portable?

**Yes, once it is recorded somewhere.** A passphrase is not tied to a machine or a
Windows profile; the DPAPI blob that used to hold a copy was, and it was removed
with the previous key. Today the passphrase exists only in the owner's memory, so
it outlives a dead laptop only if the owner writes it into a password manager and
onto paper.

### Is there an independent copy of the private key?

**Not yet.** There is exactly one armoured export, in
`~/inventory-ai-backups/gpg-keys` on this machine. It was proved importable in a
throwaway keyring and an encrypt→decrypt round trip printed `test`, but it has not
been copied to any second location.

### Has separate-machine recovery been tested?

**No.** The export was imported into a throwaway `GNUPGHOME` on this laptop, not
on a second computer. The procedure in
[`recovery-runbook.md`](recovery-runbook.md) §9 is therefore still a plan, not a
verified capability.

---

## 3. What would happen if the laptop or profile were lost

| Event | Private key | Passphrase | Result |
| --- | --- | --- | --- |
| Windows profile corrupted, disk intact | The keyring folder survives on disk | Held in the owner's memory, so it does not depend on the profile | Key survives; recovery still needs the recorded passphrase |
| Laptop lost, stolen or destroyed | Key gone — the only export is on the same disk | Owner's memory only | **Every archive is unreadable**, because nothing was copied off the machine. R2 holds ciphertext nobody can open |
| Laptop replaced, old disk cloned | Key may be present | Unaffected | Test a decrypt before deleting the old machine |
| Key deleted accidentally | Gone unless the armoured export exists | Still present | Archives unreadable; the passphrase alone is useless |

The public key is **not** the risk: it can be re-exported from any keyring that
has the private key. The private key is the single point of failure — and on
2026-12-05 its only copy is on this laptop.

---

## 4. What is still required for reliable independent recovery

These are owner actions. None of them is performed by this documentation.

1. **Copy the existing armoured export off this machine** — a password-manager
   item and one offline medium. The key and the export already exist
   (2026-12-05); the copies do not.
2. **Record the passphrase in a password manager and on paper.** No stored copy
   exists on this laptop, so a forgotten passphrase cannot be recovered here.
3. **Store the revocation certificate separately** from the private key, so a
   compromised key can be revoked without also exposing the key.
4. **Run the recovery procedure on a second machine** — import the private key,
   use the password-manager passphrase, verify an archive, and restore into a
   disposable database. Record the date and result.
5. **Record the result** in `docs/DEVELOPMENT_LOG.md` (a new dated entry), not by
   rewriting an old one.
6. Optional: use a **second recipient key** so one lost key does not strand every
   archive. This is a design change, not a documentation step.

Until steps 1–4 are done, the system has **no recovery depth**: the key exists,
but a lost or wiped laptop still takes the only copy of it.

---

## 5. What the security controls do and do not prove

| Control | Proves | Does not prove |
| --- | --- | --- |
| SHA-256 sidecar | The ciphertext is the file that was written | That the archive decrypts, or that the data restores |
| `--verify` | Sidecar matches; archive decrypts; every file matches the manifest | That MongoDB accepts the documents |
| `restore:db --dry-run` | Every file verifies; the restore path accepts the target | That a real restore completes |
| Real restore / `backup:drill` | Documents, counts and (v2) indexes come back | That production can be restored — no supported path exists |
| GitHub run record `offsite: verified` | The archive was re-downloaded from **every configured destination** and matched its sidecar | That the archive was decrypted or restored |
| `scheduledAttested` | The newest `SCHEDULED` claim came from this workflow file on `main`, via a GitHub `schedule` event on Linux | That the backup content is good |
| `dispatchedAttested` | The newest `DISPATCHED` claim came from this workflow file on `main`, via a `workflow_dispatch` marked `dispatch_source: cloudflare-worker` on Linux | That the Worker really made the call (the marker is a dispatch input; the GitHub event and workflow reference are checked) or that the backup content is good |
| `lastAlertError` / `alertingHealthy` | The newest run that needed an alert had it rejected by the mail provider, and with what answer, clipped to 300 characters; the route answers 503 while that is true | That any alert reached the operator, or anything about the archive |
| `GET /api/health/backup-cadence` | The newest verified automated delivery's age against the 12-hour warning and 18-hour overdue thresholds, plus verified automated counts and a verdict; no tenant data, credential or run-record detail | That the archive is restorable, or that a scheduled delivery actually ran while the history is stale |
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

- **One key exists (2026-12-05):** `gpg --list-keys` and `gpg --list-secret-keys`
  print `C73A87C7B922757C` / `E8990DA9908758B5898CA80EC73A87C7B922757C`,
  `private-keys-v1.d` holds two `.key` files, and the export folder holds the
  armoured private key (886 bytes) and a revocation certificate (288 bytes).
- `.gnupg` is a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`.
- The exporter is Node/Mongoose-based and does **not** invoke `mongodump`.
- The workflow imports only a public key; no private-key or passphrase secret
  name appears in it.
- Retention is a strict **7-day maximum age** (`--max-age-days=7`): every archive
  older than seven days is deleted from R2 with its `.sha256` sidecar, and every
  archive younger than seven days is kept, including the four runs a day. The
  newest archive and anything the current run protects are never deleted, and a
  cleanup runs only after the new upload's read-back SHA-256 has matched.
- Both skip guards check **every configured destination**: `--skip-if-today` (the
  day's archive) and `--skip-if-recent=<hours>` (the newest archive's age).
- Restore targets are exactly `inventoryai_test_db` and `inventoryai_dev_db`.
- `/api/health/backup` requires a verified offsite archive within 30 hours and a healthy alert channel.
- `/api/health/backup-cadence` requires a verified automated delivery within 18 hours (`overdue`
  at 18 h, non-paging `warning` from 12 h) and answers 503 for `missing` or `unreadable`.

### Recorded in the repository, not re-run here

- A 2026-11-28 drill restored **47,158 documents** after a cold agent
  (`docs/DEVELOPMENT_LOG.md`).
- A 2026-12-13 full restore drill downloaded the newest R2 archive
  (`inventoryai_prod_db-20261213T124222Z.tar.gz.gpg`) with the read-only R2
  credential and restored it into a disposable scratch database: 37 collections,
  47,401 documents and 145 indexes matched the manifest, with `problems: []`
  ([`docs/evidence/restore-drill-2026-12-13/README.md`](../evidence/restore-drill-2026-12-13/README.md)).
- Cloudflare R2 live proofs, including a GitHub manual run (`46242559543`),
  are recorded in `docs/guides/21-backup-and-restore.md` §9. That run verified
  Drive and R2 together; the Drive leg was retired on 2026-11-30.
- The workflow has fired on its schedule; dates appear in the working tree's
  backup documentation and workflow comments.

### Assumed or unverified

- That a restore **from the R2 copy** works beyond the 2026-12-13 archive, or
  on a separate machine: the 2026-12-13 drill restored that one archive into a
  local disposable scratch database, did not run the application against it, and
  compared index names rather than full index definitions.
- That the current Windows Scheduled Task is registered and enabled (the scripts
  exist; the registration was not queried in this pass).
- That anything watches `scheduledAttested`. The backup-attestation monitor was
  removed on 2026-12-11: its wrapper lived only on an unmerged branch, the module
  it called is in no commit, and the hourly task had failed since 2026-12-05. The
  fields are still published by `/api/health/backup`; the uptime monitor watches
  the endpoint's status and freshness, not this field.
- That the private key is still passphrase-protected (recorded, not re-proved).
- That a second machine can import the key and restore (not tested).
- That the workflow's schedule will keep firing on time (GitHub schedules are
  best-effort and have been measured 9.5–12 hours late). The schedule is
  `5 */6 * * *` since 2026-11-30 (four deliveries a day); no run on that cadence
  had executed when this line was written, so four-archives-a-day is configuration
  and unit-test evidence, not history.
- That a bare `rclone` command works without configuration: `rclone listremotes`
  answered `gdrive:` and `gdrive2:` only on 2026-11-30; the restore drill reads
  R2 through the read-only R2 credential supplied as `RCLONE_CONFIG_R2_*`.

---

## 7. Inaccurate or outdated statements found in existing documentation

These were **not edited** in this documentation-only pass. They are listed so the
owner can decide.

| Location | Statement | What the code/record shows |
| --- | --- | --- |
| `docs/guides/21-backup-and-restore.md` §7B | "The only measured drill was 16 documents / 7 collections." | `docs/DEVELOPMENT_LOG.md` (2026-11-28) records a drill that restored **47,158 documents** from the newest archive after a cold agent. The 16-document figure is an older measurement. |
| `docs/guides/21-backup-and-restore.md` §9, "Two limitations" | "The same-day guard still asks only the primary remote… an R2-only run has no same-day guard." | `backup-daily.mjs` passes `[cloud, secondary].filter(Boolean)` to whichever pre-check runs, which skips only when **every** destination qualifies and fails if any cannot be listed. **Corrected 2026-11-30** in the guide itself; the guide now states the remaining, accurate limit (the interval is a time window, not a scheduled-slot ledger). |
| `docs/guides/21-backup-and-restore.md` §2 | "**no authenticated R2 upload has been proven yet**." | Contradicted the guide's own §9, which records a verified R2 upload and read-back on 2026-11-29. **Corrected 2026-11-30**, when R2 also became the only offsite destination. |
| `docs/guides/21-backup-and-restore.md` §9 | "the weekly drill" / implied schedule. | No weekly drill scheduler was found in the repository. `backup:drill` exists, but its cadence is not established by any script inspected here. |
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
| Folder listing of `~/inventory-ai-backups/gpg-keys` (names/sizes only) | Armoured private-key export (886 bytes) and revocation certificate (288 bytes) present; `private.asc` and `public.asc` are 0-byte leftovers |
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
| Restore-from-R2 coverage is limited | The 2026-12-13 full drill restored one R2 archive into a local scratch database; another R2 object, application-level recovery, full index definitions and separate-machine recovery remain unproven | R2 + local redundancy; the 2026-12-13 drill passed for that archive; rerun drills against newer archives |
| R2 has no hard spend cap | Usage above the free allowance is billed automatically | Small data volume; owner monitors billing |
| GitHub schedule delay | A run can land 9.5–12 h late | 30-hour freshness window; local second copy |
| Laptop task requires sign-in | Days when the laptop is off have no local backup | GitHub copy is independent |
| Archive is a credential copy | A decrypted archive is as sensitive as production | Encryption at rest; plaintext staging removed; restore dry-runs into disposable targets |

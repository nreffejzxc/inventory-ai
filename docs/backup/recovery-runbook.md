# Recovery runbook — find, verify, decrypt and restore

This is the procedure to use when you need data back. Read it before an
incident, and rehearse the dry-run steps while nothing is wrong.

**The hard limits, stated first:**

- The shipped restore command **cannot restore production**. It only writes to
  `inventoryai_test_db` or `inventoryai_dev_db`.
- A restore **drops and rewrites every collection in the backup**, in the target
  database.
- Recovery needs the **private key** and the **passphrase**. Both are currently
  only on this laptop. If the laptop is gone, see
  [`security-and-limitations.md`](security-and-limitations.md) before starting.

---

## 1. What you need before you start

| Item | Where it is | Check |
| --- | --- | --- |
| GPG software | Gpg4win / Git for Windows | `gpg --version` |
| The correct keyring | `C:\Users\jeffe\.gnupg` (junction) | §4 below |
| The private key | **not on this machine since 2026-12-01** — import your export (`private.asc`) as [`gpg-key-management-guide.md`](gpg-key-management-guide.md) step 11 shows | `--list-secret-keys` shows the key after import |
| The passphrase | your password manager and your paper copy | you can unlock the key |
| Encrypted archive | Cloudflare R2 (offsite), or the laptop's local archive folder | `.tar.gz.gpg` |
| SHA-256 sidecar | beside the archive | `.tar.gz.gpg.sha256` |
| Node.js 24 and the repository | this laptop, or another machine | `node --version` |
| A disposable database and its URI | `server/.env` (`MONGODB_URI`) | the target must be `inventoryai_test_db` or `inventoryai_dev_db` |
| Restore scripts | `server/scripts/restore-db.mjs`, `server/scripts/backup-db-encrypted.mjs` | present in the repo |

You do **not** need the MongoDB Atlas website to restore into a disposable
database. The scripts connect with `MONGODB_URI` from `server/.env` (or the
process environment).

---

## 2. Locate and download the backup

### Cloudflare R2 — the only offsite copy

- Bucket: `inventoryai-backups`
- Folder: `backups/`
- Use the Cloudflare dashboard, or `rclone` if your machine has an `r2` remote:

```powershell
rclone lsf r2:inventoryai-backups/backups
```

**This laptop has no `r2` remote configured.** On 2026-11-30 `rclone listremotes`
answered `gdrive:` and `gdrive2:` only. A manual download from here therefore
needs either an `r2` remote added first, or the Cloudflare dashboard.

> **Google Drive was retired on 2026-11-30.** The old
> `gdrive2:InventoryAI-Backups` folder still holds every archive written before
> that date and remains readable, which makes it a valid recovery source for
> those archives. Nothing new is written to it.

Do not change R2 configuration or credentials as part of a recovery.

### Download both files

Download the archive **and** its `.sha256` sidecar into a new, empty folder
outside the repository:

```powershell
$work = Join-Path $env:USERPROFILE "Documents\inventory-ai-recovery\2026-11-30"
New-Item -ItemType Directory -Force -Path $work | Out-Null
$work
```

With rclone:

```powershell
rclone copy "r2:inventoryai-backups/backups/<ARCHIVE>" $work
rclone copy "r2:inventoryai-backups/backups/<ARCHIVE>.sha256" $work
```

A `.gpg` without its sidecar is not trusted. If the sidecar is missing, fetch it
again or choose another archive.

**Never rename, re-encrypt, edit or "repair" an archive.** If it does not verify,
use a different one.

---

## 3. Verify the SHA-256 checksum

```powershell
$archive = Join-Path $work "<ARCHIVE>"
$sidecar = "$archive.sha256"

$expected = ((Get-Content -LiteralPath $sidecar -Raw) -split '\s+')[0].ToLower()
$actual   = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLower()

"expected: $expected"
"actual  : $actual"
$actual -eq $expected
```

**Stop if the last line is `False`.** The bytes are not the bytes that were
written. Do not decrypt or restore that file.

The sidecar format is:

```text
<64-hex-digest>  <archive-file-name>
```

---

## 4. Confirm the correct private key is available

```powershell
gpg --homedir "$HOME\.gnupg" --list-secret-keys --keyid-format long
gpg --homedir "$HOME\.gnupg" --fingerprint <YOUR-FINGERPRINT>
```

Expected: a `sec` line and the exact fingerprint you wrote down in guide step 5.

If only the public key appears, **stop**. The archive cannot be decrypted on
this machine without the private key. Do not regenerate or replace the key while
these archives still exist.

### If you will use the repository's scripts

The scripts call `gpg` without `--homedir`, so point GPG at the right keyring
through the environment for that PowerShell session:

```powershell
$env:GNUPGHOME = "$HOME\.gnupg"
```

This is required in a normal PowerShell window because the default Gpg4win home
is `%APPDATA%\gnupg`, which does not contain the backup key.

---

## 5. Decrypt and verify the archive

### Preferred: the wrapper's verify mode (no database)

From the repository's `server` folder:

```powershell
cd C:\Users\jeffe\inventory-ai\server
$env:GNUPGHOME = "$HOME\.gnupg"

node scripts/backup-db-encrypted.mjs --verify="C:\Users\jeffe\Documents\inventory-ai-recovery\2026-11-30\<ARCHIVE>"
```

What it does, in order:

1. reads and checks the `.sha256` sidecar against the archive bytes;
2. decrypts into a temporary directory (pinentry asks for the passphrase);
3. lists the tar members and refuses absolute paths, `..`, backslashes, links
   and special files;
4. extracts into the temporary directory;
5. reads `manifest.json` and hashes **every** file against it;
6. prints the manifest database, collection and document totals;
7. removes the temporary directory.

Success ends with:

```text
[backup:db:encrypted] OK — archive, checksum and manifest all verified.
```

This proves the archive is readable and internally consistent. It does not
prove the data restores into MongoDB — §7 does that.

### Manual route (needed if you want to keep the extracted files for a restore)

```powershell
$work = Join-Path $env:USERPROFILE "Documents\inventory-ai-recovery\2026-11-30"
$archive = Join-Path $work "<ARCHIVE>"

gpg --homedir "$HOME\.gnupg" --yes `
  --output "$work\backup.tar.gz" `
  --decrypt "$archive"
```

Enter the passphrase in pinentry. Then list before extracting:

```powershell
tar -tzf "$work\backup.tar.gz" | Select-Object -First 20
```

The listing must contain exactly one top-level folder and no `..`, absolute
paths, links or device entries. Extract:

```powershell
New-Item -ItemType Directory -Force -Path "$work\extracted" | Out-Null
tar -xzf "$work\backup.tar.gz" -C "$work\extracted"
Get-ChildItem "$work\extracted"
```

You should see one folder named `<database>-<UTC stamp>` containing
`manifest.json` and one `.jsonl.gz` per collection.

> This folder is a **decrypted copy of production data**, including password
> hashes and live session rows. Keep it only as long as the restore needs, then
> delete it (`Remove-Item -Recurse -Force`). Never put it in the repository or a
> cloud folder.

---

## 6. Read the manifest before restoring

```powershell
$backupDir = Get-ChildItem "$work\extracted" -Directory | Select-Object -First 1
Get-Content (Join-Path $backupDir.FullName "manifest.json") -TotalCount 40
```

Check:

- `format` — `inventory-ai-backup/2` (documents + options + indexes) or
  `inventory-ai-backup/1` (documents only);
- `database` — usually `inventoryai_prod_db`;
- `totals.collections`, `totals.documents`, `totals.uncompressedBytes`.

A v1 archive restores documents only. The restore command prints a `WARNING`
and `structure: NOT restored` for it. Do not mistake that for a full rebuild.

---

## 7. Restore into an approved disposable database

### The safeguards, exactly

`server/scripts/restore-db.mjs` refuses to run unless **all** of these hold:

1. `MONGODB_DB_NAME` is exactly **`inventoryai_test_db`** or
   **`inventoryai_dev_db`** (case-sensitive exact match).
2. The name does not contain `prod` or `live`.
3. `CONFIRM=restore-db` is set exactly.
4. `MONGODB_URI` is set and does **not** name a different database in its path.
5. Every file's SHA-256 matches the manifest **before the first collection is
   dropped**.
6. The live connection's database name matches the chosen target before any
   write.

Production is refused **before a connection is opened**.

### Point the shell at the target

```powershell
cd C:\Users\jeffe\inventory-ai\server
$env:MONGODB_DB_NAME = "inventoryai_test_db"
$env:CONFIRM = "restore-db"
```

Prefer `inventoryai_test_db`. Restoring into `inventoryai_dev_db` destroys the
development data in every collection the archive lists.

If the shell also has `NODE_ENV=production` set, clear it for this restore
(`Remove-Item Env:NODE_ENV`). The configuration layer refuses a test database in
a production posture, and that refusal is correct.

### Dry run first — verifies everything, writes nothing

```powershell
node scripts/restore-db.mjs --from="$($backupDir.FullName)" --dry-run
```

Expected ending:

```text
[restore:db] OK — verified N file(s) against the manifest; nothing was written.
```

### Then the real restore

Only after the dry run passes:

```powershell
node scripts/restore-db.mjs --from="$($backupDir.FullName)"
```

What it does:

- drops each collection (a missing collection is the normal first-restore case);
- recreates collection options (validators, capped settings, collation) for a v2
  archive;
- inserts documents in batches (2,000 per batch, up to 4 in flight);
- recreates indexes **last**, so a unique index proves the restored data;
- refuses if the inserted count differs from the manifest count;
- reports `structure: N index(es) recreated, M collection option set(s) applied`.

If it stops with an incomplete-state message, restore again from a verified copy.
Do not try to continue a half-finished restore by hand.

### A safer full proof: the drill

`backup:drill` restores the newest provable archive into the disposable scratch
database it names itself, compares collections, counts and index names with the
manifest, removes its plaintext, drops its scratch data and sends a heartbeat.
It reads its connection string only from `DRILL_MONGODB_URI` and never falls
back to `MONGODB_URI`; it refuses a production host and any target that is not
the disposable database.

```powershell
cd C:\Users\jeffe\inventory-ai\server
$env:GNUPGHOME = "$HOME\.gnupg"
$env:DRILL_MONGODB_URI = "<isolated inventoryai_test_db connection string>"
$env:CONFIRM = "restore-drill"

npm run backup:drill -- --dry-run-only   # download and verify, restore --dry-run only
npm run backup:drill                      # restore into the disposable database
```

It never reads or writes an application database. Use `--keep-scratch` only for
debugging; otherwise it clears the scratch data when it finishes.

---

## 8. Verify the restored database

The restore itself checks the most important facts:

- every collection in the manifest exists;
- each collection's inserted count equals the manifest count;
- every recorded index was recreated (v2 archives).

Read the final lines:

```text
[restore:db] OK — N collection(s), M document(s) restored into inventoryai_test_db.
[restore:db] structure: X index(es) recreated, Y collection option set(s) applied.
```

Match `N` and `M` against the manifest totals you read in §6. A zero index count
on a v2 archive is a defect, not a nuance.

Optional, read-only schema audit against the restored database (same shell, so
`MONGODB_DB_NAME` still points at `inventoryai_test_db`):

```powershell
npm run audit:indexes
```

Treat its output as evidence about the target database, not about production.

---

## 9. Recovering on a completely separate computer

This is the case the current setup does **not** fully support. The steps below
describe what would be required; they have **not** been performed or verified.

You would need:

1. **GPG software** on the new machine (GnuPG 2.x or Gpg4win).
2. **The private key**, exported from the original laptop as an armoured file
   (`gpg --export-secret-keys`) and stored offline. The `.key` file inside
   `private-keys-v1.d` is not a portable export.
3. **The passphrase**, from a password manager or another copy. The DPAPI blob
   on the old laptop will **not** decrypt on another machine or Windows profile.
4. **The archive and its sidecar**, from R2 or from the laptop's local archive folder.
5. **Node.js 24 and this repository**, plus `server/.env` containing a
   `MONGODB_URI` that points at a disposable database.
6. **The same restore commands** in §7.

On the new machine:

```powershell
# 1. Import the private key (SENSITIVE — you are handling key material)
gpg --homedir "$HOME\.gnupg" --import "E:\inventory-ai-backup-private.asc"

# 2. Prove the fingerprint and the secret key
gpg --homedir "$HOME\.gnupg" --fingerprint <YOUR-FINGERPRINT>
gpg --homedir "$HOME\.gnupg" --list-secret-keys --keyid-format long

# 3. Verify and restore exactly as in §3–§7
```

What is different from the original laptop:

| On the original laptop | On a separate machine |
| --- | --- |
| Private key was already in the keyring (none there since 2026-12-01) | Must be imported from an export |
| Passphrase came from the DPAPI blob (removed 2026-12-01) | Use the password-manager or paper copy |
| an `r2` rclone remote is configured | Download from the Cloudflare dashboard, or configure an `r2` remote first |
| `.env` and dependencies are present | Clone the repo, `npm ci`, create `server/.env` |
| Windows path/junction assumptions hold | Native GnuPG on Windows accepts `C:/...`; test before relying on it |

**Until this has actually been done once, separate-machine recovery is an
assumption, not a capability.** See
[`security-and-limitations.md`](security-and-limitations.md).

---

## 10. Stop conditions

Stop and do not continue if:

- the sidecar is missing or the checksum does not match;
- the secret key is missing or the fingerprint is wrong;
- pinentry rejects the passphrase after one careful retry;
- the tar listing contains links, `..`, absolute paths or multiple top-level
  folders;
- the manifest is missing, invalid, or names no collections;
- `restore:db` refuses the target — do not edit the guard to get past it;
- a restore reports a count mismatch or a missing index.

Use another verified archive, or restore the environment that produced the
backup. Never "fix" an archive or a guard to make a recovery proceed.

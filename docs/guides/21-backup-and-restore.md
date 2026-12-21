# 21. Backups — find, create, verify, decrypt and restore

This is the owner's own copy of the backup procedure. It is written so you can work alone, including
during an incident. Every command here was run against this machine and this database; anything that
is **not** working is marked as such rather than described as if it were.

Two deeper documents sit behind this one and still win if they disagree:
[`BACKUP_ENCRYPTED_RUNBOOK.md`](../BACKUP_ENCRYPTED_RUNBOOK.md) (the wrapper's contract) and
[`BACKUP_AND_RECOVERY_OPTIONS.md`](../BACKUP_AND_RECOVERY_OPTIONS.md) (what the paid Atlas tiers buy).
The dated record of the work is in [`SECURITY_CHANGE_2026-11-27.md`](../SECURITY_CHANGE_2026-11-27.md) §6–§7.

## What exists right now — status at a glance

| Thing | State |
| --- | --- |
| Backup program | **Implemented and working** — `server/scripts/backup-db.mjs` plus the encrypting wrapper `backup-db-encrypted.mjs` |
| Encryption | **Working** — GPG, one key pair, archive encrypted to the public key |
| Automatic schedule (cloud) | **Running, and needs no laptop** — GitHub Actions `backup-daily.yml`, four times a day since 2026-11-30; hourly tick with a five-hour skip since 2026-12-14 (`5 * * * *`: 00:05, 06:05, 12:05, 18:05 UTC), driven by its own schedule. Only the daily cadence has run history (a scheduled run succeeded on 2026-11-28 at 10:49Z); the six-hourly one has not executed yet |
| Automatic schedule (laptop) | **Disabled 2026-11-30** — Windows task `InventoryAI Daily Encrypted Database Backup` is registered but not running (§9). It wrote a local archive only and never copied to OneDrive |
| Off-machine copy | **Automatic, cloud-only** — the GitHub job uploads to Cloudflare R2 and re-checks the SHA-256 there. The laptop makes no off-machine copy |
| Offsite destination (GitHub job) | **Cloudflare R2 — live and proven** (§9). It is the only destination; Google Drive was retired 2026-11-30 |
| Atlas's own backups | **Unavailable on this plan.** M0 has no snapshots and no point-in-time recovery |
| Restore of production | **Not supported by the shipped tools.** `restore:db` refuses any production target by design |
| Restore of a disposable database | **Working and drilled** — verified on 2026-11-23 with a 16-document synthetic database |

**The one sentence to remember:** an archive is only a backup once it is off this laptop and something
has restored it — the GitHub job provides the off-laptop copy four times a day (an hourly tick that
skips when an archive younger than five hours exists), and the weekly drill provides
the proof that it still restores.

---

## 1. What is inside a backup

`backup:db` reads **the whole database** and writes **one gzipped file per collection**, plus a
`manifest.json` that records each file's document count and SHA-256. Then the wrapper packs those
files into one archive and encrypts it.

- **Which database:** whatever `MONGODB_DB_NAME` resolves to. Both archives on disk are
  **`inventoryai_prod_db`**. Nothing backs up the development database unless you ask for it.
- **How much:** every document of every collection, with no filter, no sample and no exclusion. Only
  MongoDB's own `system.*` collections are skipped — the application has none.
- **Last verified backup (2026-11-28 15:10 UTC):** 37 collections, 47,156 documents, 2.2 MB gzipped,
  26.4 MB when restored, from MongoDB `8.0.39`. These are reference figures for that one snapshot,
  not fixed expectations: they move every time the application writes.

The collection breakdown below is from the 2026-11-27 05:45 UTC snapshot, which held 36 collections.
The 2026-11-28 verified backup held 37, the extra one being `backup_runs`: the per-collection counts
here are that older snapshot's, and they are reference numbers, not targets.

| Collection | Docs | Collection | Docs | Collection | Docs |
| --- | --- | --- | --- | --- | --- |
| `ai_conversations` | 224 | `integrity_monitor_heartbeats` | 1 | `platform_admins` | 1 |
| `ai_feedback` | 6 | `integrity_recovery_leases` | 0 | `platform_audit_events` | 363 |
| `ai_messages` | 728 | `inventory` | 20,191 | `platform_deployments` | 27 |
| `ai_turn_metrics` | 214 | `inventory_transactions` | 13,639 | `platform_support_tickets` | 1 |
| `audit_alert_deliveries` | 0 | `invitations` | 0 | `product_imports` | 0 |
| `audit_failures` | 0 | `locations` | 15 | `products` | 10,129 |
| `audit_logs` | 298 | `ops_error_events` | 0 | `purchase_orders` | 902 |
| `audit_outbox` | 0 | `ops_feature_usage` | 62 | `sessions` | 34 |
| `businesses` | 7 | `password_reset_challenges` | 0 | `stock_movement_operations` | 7 |
| `categories` | 43 | `password_reset_tokens` | 0 | `stock_transfer_operations` | 0 |
| `email_verification_challenges` | 0 | `platform_admin_guards` | 0 | `suppliers` | 185 |
| `idempotency_records` | 0 | `platform_admin_sessions` | 0 | `users` | 12 |

So yes: products, stock, transactions, purchase orders, suppliers, users, locations, categories, AI
conversations, audit history and the platform tables are all in there — everything the application
writes, in one archive.

**A v2 backup carries the structure as well as the documents.** Since 2026-11-27 the manifest is
`inventory-ai-backup/2`: each collection entry also records

- its **collection options** — `validator`, `validationLevel`, `validationAction`, `capped`, `size`,
  `max`, `collation`, `changeStreamPreAndPostImages`, `timeseries` (only these, from a fixed
  whitelist, so a future MongoDB option cannot be captured by accident); and
- its **index definitions** — key, name, `unique`, `sparse`, `expireAfterSeconds`
  (the TTL indexes), `partialFilterExpression`, `collation`, text-index weights/language, geo and
  wildcard options. `_id_` is excluded: every collection has it and it cannot be created.

A restore then reapplies both: options first (a validator is a creation-time property and applies to
the inserts that follow), documents next, indexes **last**, so a unique index is built over the
restored data and therefore proves it rather than being bypassed by it.

**v1 archives are still readable, but they never captured any of this.** An archive written before
2026-11-27 restores documents only; `restore:db` prints a `WARNING` block saying exactly that, and its
final `structure:` line reads `NOT restored` instead of a count. Do not read a successful v1 restore
as proof that indexes or validators came back.

**What a backup still cannot contain:** anything written after it. It is a *snapshot of one moment*.
A backup whose shape could not be read records the reason in that collection's `shapeError`, and the
restore prints it as a `WARNING` rather than quietly rebuilding nothing.

> **A backup is a full copy of your credentials.** `users` holds password hashes, `sessions` holds
> live session rows, `platform_admins` holds the platform operator record. That is exactly why the
> archive is encrypted and why the passphrase must never sit next to it. Never share an archive,
> never put one in the repository, and never upload a *decrypted* copy anywhere.

---

## 2. Where the files are

```text
C:\Users\jeffe\inventory-ai-backups\
├── archives\                                  ← encrypted backups; empty here because the
│                                                laptop task is disabled — R2 holds them
├── keys\                                      ← empty (the passphrase was moved out)
└── gpg-keys\                                  ← the current key's exports (2026-12-05)

C:\Users\jeffe\OneDrive\Inventory-AI-Backups\  ← historical only; nothing written here since 2026-11-30

C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\secrets\   ← heartbeat URLs and rclone client only;
                                                             no passphrase blob (removed 2026-12-01)
C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg\     ← the keyring, holding the key created
                                                             2026-12-04: primary and subkey

`C:\Users\jeffe\.backup-secrets` and `C:\Users\jeffe\.gnupg` are **junctions** into that folder
(2026-11-28), so the scripts keep their old paths.
The folder carries its own recovery guide: `Inventory-AI-Backup-Keys\README.md`.
```

In Git Bash those are `/c/Users/jeffe/inventory-ai-backups/...` and so on.

**How to identify an archive:** the name is
`<database>-<YYYYMMDD>T<HHMMSS>Z.tar.gz.gpg`, where the timestamp is **UTC**. `20261127T054513Z` is
27 November 2026, 05:45:13 UTC — about 13:45 in Manila. **The newest timestamp is the newest backup.**
Every archive must have its `.sha256` file beside it; a `.gpg` without its sidecar is treated as
untrustworthy.

To see what you have, newest last:

```bash
ls -lh /c/Users/jeffe/inventory-ai-backups/archives/
ls -lh /c/Users/jeffe/OneDrive/Inventory-AI-Backups/   # historical only
```

**Local archive folder only (since 2026-11-30):** the laptop task writes the archive and its sidecar
to `archives\`, applies the 7-day age policy there, and **copies them nowhere
else**. It runs `backup:daily --local-only` for that reason: the archive is the restore drill's
source, not an offsite copy. The old OneDrive folder still holds whatever it held on 2026-11-30 and
is no longer updated.

**Cloudflare R2 (the only offsite destination, GitHub job only):** bucket `inventoryai-backups`, folder `backups`,
holding the same `.gpg` + `.sha256` pairs under the same 7-day age policy. Nothing on this laptop
uploads there, and the upload was re-downloaded and its SHA-256 matched on 2026-11-29 (§9).

---

## 3. Create a backup (manual — this is the only way today)

You do **not** need the MongoDB Atlas website. The script connects with the connection string already
in `server/.env` (`MONGODB_URI`) and reads whatever database the environment names. You need: this
laptop, internet, and the commands below in **Git Bash**. The read of the production database took about
7 seconds for 47,089 documents on 2026-11-27 (05:45:14 → 05:45:21 UTC); the verified 2026-11-28
backup held 47,156 documents, so expect the same few seconds either way, plus a second or two of
encryption. The document count follows the database — treat it as a reference figure, not a target.

### Production backup (the one you actually want)

```bash
cd /c/Users/jeffe/inventory-ai/server

CONFIRM=backup-db NODE_ENV=production MONGODB_DB_NAME=inventoryai_prod_db \
  node scripts/backup-db-encrypted.mjs \
  --out="C:\Users\jeffe\inventory-ai-backups\archives" \
  --recipient=<YOUR-FINGERPRINT>
```

Why each part is there:

- `CONFIRM=backup-db` — the script refuses to run without the exact phrase. It is a speed bump, not
  a security control.
- `NODE_ENV=production` + `MONGODB_DB_NAME=inventoryai_prod_db` — the configuration layer **refuses
  to open the production database from a non-production process**. Both are required; without them
  you would silently back up the development database.
- `--recipient=<40 hex characters>` — the public key fingerprint. Encryption needs **only** this;
  the private key and the passphrase are not needed to create a backup.
- `--out=...` — must be outside the repository; the script refuses a path inside it.

### Development backup (rehearsal, or if you ever need it)

```bash
cd /c/Users/jeffe/inventory-ai/server
CONFIRM=backup-db node scripts/backup-db-encrypted.mjs \
  --out="C:\Users\jeffe\inventory-ai-backups\archives" \
  --recipient=<YOUR-FINGERPRINT>
```

### What success looks like

The last lines must be:

```text
[backup:db:encrypted] checksums: 37 file(s) matched the manifest before encryption
[backup:db:encrypted] archive  : ...\archives\inventoryai_prod_db-<UTC stamp>.tar.gz.gpg
[backup:db:encrypted] sha256   : 753b978f...
[backup:db:encrypted] OK — encrypted backup is ready.
```

The `checksums` count is one file per collection — the manifest is not counted — so it tracks the
database: 37 at the 2026-11-28 verified backup. That block is a sample of a real run, not a fixed
number to expect.

If the run fails, it **deletes its own half-written output** — a surviving archive is a complete one.
No plaintext `.json`/`.jsonl.gz` should ever be left in `archives\`.

> **Do not interrupt it once encryption starts**, and do not copy the `.gpg` file while it is still
> being written. Wait for `OK — encrypted backup is ready.`

### Then copy it off the machine (30 seconds, and it is your real protection)

```bash
cd /c/Users/jeffe/inventory-ai-backups/archives
cp -p inventoryai_prod_db-<UTC stamp>.tar.gz.gpg \
      inventoryai_prod_db-<UTC stamp>.tar.gz.gpg.sha256 \
      /c/Users/jeffe/inventory-ai-backups/archives/
cd /c/Users/jeffe/inventory-ai-backups/archives
sha256sum -c inventoryai_prod_db-<UTC stamp>.tar.gz.gpg.sha256
```

The last command must print `... OK`. Do not delete the local copy afterwards.

---

## 4. Check that a backup is good — three levels

| Level | Command | What it proves | Needs private key? |
| --- | --- | --- | --- |
| 1. File integrity | `sha256sum -c <archive>.sha256` | The file is exactly the file that was written (no corruption in transit or on disk) | No |
| 2. Contents | `--verify=<archive>` | The archive decrypts, and every file inside matches the SHA-256 recorded in its manifest | **Yes** |
| 3. Restore rehearsal | `--verify=<archive> --dry-run-restore` | All of the above, plus the restore path accepts the contents without writing anything | **Yes** |

Level 2 is the one that matters, because level 1 cannot tell you the archive is readable:

```bash
cd /c/Users/jeffe/inventory-ai/server
```

Run this **in an interactive Git Bash window** so the pinentry dialog can ask for the passphrase. The
final line must be:

```text
[backup:db:encrypted] OK — archive, checksum and manifest all verified.
```

and it prints the manifest totals above it (`36 collection(s), 47089 document(s)`, `36 file(s) inside
the archive`). That is your proof the archive contains all 36 collections and the expected records.

**A run without a terminal cannot ask for a passphrase.** If you start `--verify` from a script, a
scheduled job or a pipe, it fails in under a second with `No pinentry` — that is the designed
behaviour, not a broken backup. For a non-interactive check, read the passphrase out of its protected
store and feed it to gpg on **stdin** with `gpg --pinentry-mode loopback --passphrase-fd 0`; the
exact commands are in the runbook’s **Verification on this Windows host** section. The
`PRESET_PASSPHRASE` route does not work on this host (gpg-agent answers
`ERR 67108933 Not implemented`).

If a check ever fails — wrong digest, `Backup is corrupt`, `Backup is incomplete`, a missing sidecar —
**stop**. Do not restore that copy, do not "fix" its hash, and do not overwrite it. Use the previous
archive and make a fresh backup.

---

## 5. Keys and the passphrase

**The keyring holds one key, created 2026-12-04 (measured 2026-12-05).**
`E8990DA9908758B5898CA80EC73A87C7B922757C` is an ed25519 primary with a cv25519 encryption subkey
(`81439C6B25DA07BD`); both expire 2028-12-03. Every archive written since 2026-12-05 is encrypted to
it, and one of them has been decrypted and checked against its manifest. The pair that made the
archives before that date — together with those archives — was removed; the old fingerprint
`24BBDA0C…BAC14E26` is history and nothing encrypted to it can be read.

The current key was made with
[`../backup/gpg-key-management-guide.md`](../backup/gpg-key-management-guide.md) steps 4–7. What it
printed:

| | Value / location |
| --- | --- |
| Fingerprint | `E8990DA9908758B5898CA80EC73A87C7B922757C` |
| Identity | `jaffy <jeffernmalinaoqwe@gmail.com>` |
| Public key | the armored export held by the `BACKUP_GPG_PUBLIC_KEY` secret — **encrypts** |
| Private key | `~/inventory-ai-backups/gpg-keys/inventory-ai-private-E8990DA9.asc` (886 B) — **decrypts**. Password manager plus offline copy, never in this repository |
| Revocation certificate | `~/inventory-ai-backups/gpg-keys/E8990DA9-revoke.asc` (288 B) |
| Passphrase | password manager plus paper — **never** a file in the repository or a GitHub secret. Both copies are still outstanding |

- **Public key** = the padlock. The backup command uses it. Keep it on any machine that creates
  backups. It is safe to share.
- **Private key** = the key to the padlock. Only decryption and restore use it. If it is lost, every
  archive ever made becomes unreadable. If it leaks *and* the passphrase leaks, someone can read your
  customer data.
- **Passphrase** = what unlocks the private key. **No copy is stored on this machine.** The Windows
  (DPAPI) blob that held the previous key's passphrase was removed on 2026-12-01, and this key's
  passphrase has never been written to a file. Where the copies belong is
  [`../backup/key-custody.md`](../backup/key-custody.md).

### Getting the passphrase when a restore needs it

Read it from your password manager, or from the paper copy. There is no blob to decode on this
machine any more: the DPAPI file was removed with the key, and even when it existed it was bound to
this Windows account on this machine, so it was never a recovery copy.

### Using it, rule by rule

- Type it **only** into the pinentry window that gpg opens. Never into a command, an environment
  variable, a `.env` file, a chat, a screenshot or a document.
- Creating a backup never needs it. Only `--verify`, `--dry-run-restore` and decryption do.
- Do **not** create a second, unprotected key to make unattended verification easier. The passphrase
  is what makes the archive useless to a thief.

### Two gaps you should fix

1. **The key exists, but only here.** The keyring on this laptop is the only copy of the private key,
   and no passphrase or export copy exists outside it yet, so losing this machine loses every
   archive. Export `private.asc` to the password manager and an offline medium, and keep the
   revocation certificate with it.
2. **Keep the passphrase and the export outside the laptop.** Password manager plus paper, and
   `private.asc` in the vault plus an offline copy. A second backup machine needs
   `gpg --armor --export <YOUR-FINGERPRINT> > inventory-ai-backup-pubkey.asc` first; that file is safe
   to store and safe to share.

---

## 6. Decrypt and look inside a backup (by hand)

Only needed if you want to inspect an archive, or if the wrapper's `--verify` is unavailable. Do this
in a temporary folder **outside** the repository and delete it afterwards.

```bash
# 1. Pick the newest archive and prove its bytes before opening it.
#    The checksum line must end in "OK"; if it does not, stop (§4).
cd /c/Users/jeffe/inventory-ai-backups/archives
ARCHIVE=$(ls -1t inventoryai_prod_db-*.tar.gz.gpg | head -1)
echo "decrypting: $ARCHIVE"
sha256sum -c "$ARCHIVE.sha256"

# 2. Make a temporary folder outside the repository and decrypt into it.
#    gpg prompts for the passphrase in its pinentry window; the archive itself
#    is only read, never modified.
mkdir -p /c/Users/jeffe/AppData/Local/Temp/inv-open
gpg --decrypt \
  --output "C:/Users/jeffe/AppData/Local/Temp/inv-open/backup.tar.gz" \
  "$ARCHIVE"

# 3. Extract there and look at what came out.
cd /c/Users/jeffe/AppData/Local/Temp/inv-open
tar -xzf backup.tar.gz
ls
```

This is the same sequence the wrapper uses: `gpg --decrypt` into a file, then `tar -xzf` it. The
archive holds exactly one top-level folder, so extraction creates that one folder. `backup.tar.gz` —
the decrypted archive gpg wrote — stays beside it, so `ls` shows both. Delete the temporary folder
when you are done: that removes the decrypted archive and the extracted copy together.

Enter the passphrase in the pinentry window when it appears. You should get a folder named
`inventoryai_prod_db-<UTC stamp>` containing:

```text
manifest.json            ← database name, collection list, document counts, SHA-256 of every file
products.jsonl.gz        ← one gzipped line-per-document file per collection
inventory.jsonl.gz
inventory_transactions.jsonl.gz
... (36 in total)
```

`manifest.json` is the authoritative statement of what the archive holds — open it in any editor and
read `totals.collections`, `totals.documents` and the `collections` list. One record looks like:

```json
{ "name": "products", "file": "products.jsonl.gz", "count": 10129,
  "bytes": 1694580, "sha256": "…" }
```

Each record also carries `uncompressedBytes` — the space that collection will occupy once restored —
because a restore that does not fit is the failure this repository has actually hit. A v2 record adds
`options` and `indexes` (the structures described in §1), and `manifest.totals.indexes` is their total
across the archive. A v1 record has neither field, and that absence is the difference the restore
warns about.

To read a collection without any tooling, the file is gzip-compressed text with one Extended JSON
document per line:

```bash
gunzip -c products.jsonl.gz | head -3
```

> **Delete the temporary folder when you are done**, with the plaintext inside it:
> `rm -rf /c/Users/jeffe/AppData/Local/Temp/inv-open`. A decrypted copy of the database on a desktop
> is precisely what the encryption existed to prevent.

**Never `tar -x` an archive from someone else.** These archives come from a process you control; the
wrapper guards its own extraction, but tar itself is not a sandbox for hostile files.

---

## 7. Restore — what is possible, and the hard limit

There are two very different situations.

### A. Rehearsal / inspecting a restore (supported, safe, do this monthly)

`restore:db` will only ever touch **`inventoryai_test_db`** or **`inventoryai_dev_db`**. It refuses
production *before it even connects*. Every file is verified against the manifest **before** the
first collection is dropped, and it drops and rewrites **every collection the backup lists**.

⚠️ **Restoring into `inventoryai_dev_db` destroys the development data in those 36 collections.** Do
rehearsals into `inventoryai_test_db`.

```bash
cd /c/Users/jeffe/inventory-ai/server
export MONGODB_DB_NAME=inventoryai_test_db

# 1. Prove it first — verifies every file, writes nothing.
CONFIRM=restore-db node scripts/restore-db.mjs \
  --dry-run
```

Expected last line: `[restore:db] OK — verified N file(s) against the manifest; nothing was written.`

```bash
# 2. Only after the dry run passes: the real restore into the disposable database.
CONFIRM=restore-db node scripts/restore-db.mjs \
```

Success prints a per-collection `inserted` count and ends with `OK — … restored …`, followed by a
`structure:` line. For a v2 archive that line is
`structure: N index(es) recreated, M collection option set(s) applied.`; for v1 it is
`structure: NOT restored — this v1 archive predates structure capture; no index or collection option
was available to rebuild.` If the run says `inserted N document(s) but the manifest recorded M`, or
names an index it could not recreate, the restore stopped in an incomplete state — restore again from
a verified copy.

**A v2 archive rebuilds its indexes and collection options.** The indexes are created after the
documents, so a duplicate row or an unsupported option fails the restore loudly instead of being
skipped; the message names the collection and the index. `_id_` is not recreated (MongoDB owns it).

**A v1 archive cannot.** It predates structure capture, so it restores documents only, and the CLI
says so before the first drop and again in its final `structure:` line. On a disposable database that
is harmless for a rehearsal, but it is not a faithful reconstruction. A database you intend to *use*
afterwards needs its indexes created some other way — `npm run migrate:required-indexes` covers the six
required guards, but it has **not** been exercised as part of a restore drill, so treat it as
unverified until someone does. For a collection whose shape the backup could not read, the restore
prints a `WARNING` naming `shapeError`; that archive has no proof of that collection's structure.

The easier route for a rehearsal is the wrapper's own dry run, which decrypts, verifies and calls
`restore:db --dry-run` in one step:

```bash
cd /c/Users/jeffe/inventory-ai/server
export MONGODB_DB_NAME=inventoryai_test_db
node scripts/backup-db-encrypted.mjs \
  --dry-run-restore
```

It must print `DRY RUN — nothing will be written`.

### Index names when a backup crosses environments

Index names are **per collection** and a restore **drops each collection before rebuilding it**, so
a name recorded in a manifest can never collide with whatever the target database held. Manifests
therefore need no normalisation: the restore is name-faithful, and a cross-environment run restores
the names the archive recorded. Verified 2026-11-28 by restoring a 35-collection, 144-index archive
into a second database: the canonical index came back with its `unique` and partial filter intact,
and re-declaring it produced no error.

One divergence was real, though, and worth knowing about. `purchase_orders` carries the DRAFT-replay
guard on `(businessId, requestKey)`; development and test had it as `businessId_1_requestKey_1`
(MongoDB's generated name) while production had `uniq_purchase_order_request_key`. The key, the
`unique` flag and the partial filter were identical — the difference was **naming only**. The cause
was a split declaration: `PURCHASE_ORDER_REQUEST_KEY_INDEX` named the index, but `schema.index()` did
not pass that name on, so a boot created the generated name while `migrate:required-indexes` created
the explicit one. `evaluateRequiredIndex` matches on keys, so both environments reported *ready*
while MongoDB refuses to create the second name over the same key (`IndexOptionsConflict`, code 85) —
which is what a boot or a restore-then-boot would hit.

It is corrected at the source: the model now declares `name`, development and test were rebuilt under
`uniq_purchase_order_request_key`, and production already had it. `npm run audit:indexes` reports
**0 declaration/database disagreements** over 144 declared indexes.

⚠️ An archive written **before 2026-11-28** from development or test records the old generated name,
so restoring it reproduces that name. Rebuild the index afterwards (drop the generated one, create
`uniq_purchase_order_request_key` with the same key, `unique` and partial filter) before the API
boots against the restored database; otherwise the boot logs `IndexOptionsConflict` for that index.

### B. Production lost data — the honest answer

**There is no button, script or command that restores production.** The restore tool refuses a
production target on purpose, so it cannot be misused, and Atlas M0 gives you no snapshots and no
point-in-time recovery to fall back on. Getting production data back currently means a developer
writing a one-off import (the files are gzipped Extended JSON, which `mongorestore` cannot read) —
that is a manual, unverified-until-done operation.

What that means in practice:

- **Recovery point:** the newest backup. If backups are daily, up to 24 hours of work is gone. If the
  last backup is a week old, up to a week is gone.
- **Recovery time:** unknown for production size. The only measured drill was 16 documents / 7
  collections: **16/16 documents in 3.0 s**, 5.1 s end-to-end. That proves the code path and that
  Decimal128/Date/ObjectId survive — it does not prove a 47,089-document production restore.
- **The only real fix** is either an automated daily backup you actually keep, or a paid Atlas tier
  with snapshots (§[`BACKUP_AND_RECOVERY_OPTIONS.md`](../BACKUP_AND_RECOVERY_OPTIONS.md)). Until one
  of those exists, this is a best-effort copy, not a disaster-recovery plan.

---

## 8. Emergency playbook — production data lost or damaged

Read this **before** you need it.

**First: stop the damage, and do not improvise.**

1. **Stop writes.** Ask a developer to pause the Render service (or take the app out of use). Every
   extra write makes the gap between the backup and now bigger.
2. **Do not run `cleanup`, `seed`, `restore:db` or any script with `CONFIRM=` against production.**
   `restore:db` cannot target production; the cleanup and seeding tools can, and they delete data.
3. **Do not overwrite or delete the newest archive or its `.sha256`.** It is your only recovery point.
   Do not re-encrypt, rename or edit it.
4. **Write down what happened and when** (time, what was run, what disappeared). This is what decides
   which backup is the right one to use.

**Then, in this order:**

5. **Check what you have.** `ls -lh /c/Users/jeffe/inventory-ai-backups/archives/` — note the newest
   timestamp. That folder is the only local copy; there is no second local folder to confirm.
6. **Verify the newest archive** (§4, level 2). If it fails, step back to the previous one. Never
   restore an archive that failed verification.
7. **Contact a developer with three facts:** the archive filename (with its UTC timestamp), the result
   of the verification, and the time window of lost data. Production recovery needs a custom import —
   this is the step that cannot be done alone today.
8. **Meanwhile, rehearse the restore** into `inventoryai_test_db` (§7 A) so the outcome is known
   before anyone touches production, and so the data is proven readable.
9. **After recovery:** take a fresh backup immediately, then establish why it happened and whether the
   backup cadence was the limiting factor.

**If the machine itself dies:** you still need (a) the archives — they are in Cloudflare R2, so they
survive; (b) the **passphrase** — *only* in the DPAPI store on this laptop, which is precisely why it
must also be in your password manager; (c) the **private key** — only in `C:\Users\jeffe\.gnupg`,
which is **not** backed up anywhere. Without the private key, the archives cannot be opened even with
the passphrase. Export it to offline storage (`gpg --armor --export-secret-keys <fingerprint>`,
protected by the same passphrase) and keep it somewhere other than this laptop.

---

## 9. Schedule and retention — installed

A Windows task named **`InventoryAI Daily Encrypted Database Backup`** runs the whole cycle daily at
**03:00 Asia/Manila** (this machine is `Singapore Standard Time`, UTC+8). It is registered by
`scripts/register-db-backup-scheduler.ps1` and runs `scripts/run-db-backup.ps1`, which calls
`server/scripts/backup-daily.mjs`.

Each run, in order:

1. creates the encrypted archive exactly as §3 describes — public key only, no passphrase;
2. applies the 7-day age policy in `C:\Users\jeffe\inventory-ai-backups\archives`; it
   copies nothing anywhere else (`--local-only`), so there is no second local folder and no OneDrive;
3. has no offsite step — the R2 upload is the GitHub job's;
4. records the run as **`MANUAL`**, not `SCHEDULED` (`scripts/run-db-backup.ps1`). `SCHEDULED` means the
   GitHub Actions schedule, the only execution the server can attest. Until 2026-11-28 this wrapper
   said `SCHEDULED`, which produced rows the attestation reader could not prove *and* masked the
   genuine GitHub run, because the newest `SCHEDULED` claim is the one judged. The backup itself is
   unchanged by the label.

**Retention — 7-day maximum age** deletes every encrypted archive older than seven days, together
with its `.sha256` sidecar, and keeps everything younger. It is an age policy, not a count: four runs
a day means four recovery points a day inside the window. The newest archive and the archive the run
just created are always protected, unrecognised files are never touched, and cleanup runs only after
the new upload has been read back and its SHA-256 matched — so a failed upload never deletes the
older copy that is still the newest good one. Each pass records what it expired, what it deleted and
what the object store refused in `backup_runs`, and the Internal Operations console shows that
evidence beside the policy.

What the schedule does **not** do:

- it does not verify archive *contents* — that needs the private key and the passphrase, so it stays
  manual (weekly `--verify`, §4 and §5);
- it does not run while this Windows account is signed out. A missed run happens at the next sign-in
  (`-StartWhenAvailable`), so a laptop that is off for days has no backups for those days;
- it is not point-in-time recovery: the newest copy can be up to 24 hours old.

Check it, or run a day by hand:

```bash
cd /c/Users/jeffe/inventory-ai
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-db-backup.ps1
powershell -NoProfile -Command 'Get-ScheduledTaskInfo -TaskName "InventoryAI Daily Encrypted Database Backup" | Format-List LastRunTime,LastTaskResult,NextRunTime'
tail -30 "$LOCALAPPDATA/InventoryAI/db-backup-scheduler.log"
```

`LastTaskResult : 0` plus a final `SUCCESS` line means the day’s copy exists in both places.

At ~2.2 MB per archive, the retained set is a few tens of megabytes — storage is not the constraint,
recovery options are.

### When a run fails, you get an email

A `FAILED` run — and a run still marked `RUNNING` after two hours, which the console shows as
`INTERRUPTED` — sends one alert to `BACKUP_ALERT_EMAIL` through the existing mail provider. The
message names the run id, what triggered it, when it started and finished, which archive (if any) it
produced, and the runner's own failure text, so the console row and the email describe the same
execution.

It contains no passphrase, no key and no archive content. It is sent *after* the durable row is
written, and one alert per run is enforced in the database, so a retried or repeated check cannot
mail the same failure twice. With `BACKUP_ALERT_EMAIL` empty nothing is sent: the run record and the
scheduler log are the only record, and the alarm line is written at error level instead.

An `INTERRUPTED` alert is raised by the **next** run — the process that would have reported the
result is gone — so if this machine stops running backups entirely, the email cannot say so. The
offsite schedule below, `GET /api/health/backup` (freshness) and `GET /api/health/backup-cadence`
(verified automated delivery cadence) are the watchers for that case.

### When a delivery arrives late: the cadence gap email

After a successful verified automated delivery, the runner compares that run's `finishedAt` with
the previous verified automated delivery's `finishedAt` (the same verified-delivery predicate used
by `/api/health/backup-cadence`). A gap below **12 hours** sends no email. A gap of at least
**12 hours** sends one completed-gap email on the run's existing `CADENCE` alert claim; a gap of at
least **18 hours** uses overdue wording. A first-ever verified delivery has no previous row and
sends no gap email. An unverified successful run keeps the existing offsite-not-verified email, and
an unreadable run history keeps the existing `cadence-unreadable` behavior without fabricating a
gap. The email states that live overdue monitoring is `/api/health/backup-cadence`; it no longer
claims that `/api/health/backup` answers `503` for a cadence shortfall. The per-run claim and
deduplication are unchanged.

To see the state of the alert for a run, open Backups & Restore in the platform console; the run row
keeps its claim, its sent time and the last delivery error.

### The offsite schedule — GitHub Actions and Cloudflare R2

The Windows task above only runs while this account is signed in. The **offsite** schedule is the
copy that does not depend on this machine: `.github/workflows/backup-daily.yml` runs the same
`server/scripts/backup-daily.mjs` about every six hours on GitHub's own runners and uploads the encrypted archive to
Cloudflare R2, the only offsite destination since 2026-11-30.

| What | How |
| --- | --- |
| When | **Cloudflare Worker** (`.github/backup-trigger/`, Cron Trigger `5 */6 * * *` — 00:05, 06:05, 12:05, 18:05 UTC) calls `workflow_dispatch` with the `dispatch_source: cloudflare-worker` marker → a `DISPATCHED` run. **GitHub `schedule: '5 * * * *'`** is the hourly fallback → a `SCHEDULED` run. A hand-started `workflow_dispatch` has no marker → `MANUAL`. The Worker section below names the owner-only token step |
| Trigger delay | GitHub fires scheduled workflows late — measured **9.5–12 h** on this repository's own `typescript-7-watch`. A 30-hour freshness alarm tolerates that; a strict 03:00 promise would not. The lateness does not collapse the cadence, because the guard is an interval (below), not a day |
| Dump | the existing `backup:db` (driver-based, no `mongodump`), verified against its manifest before encryption |
| Encryption | `backup:db:encrypted`, public key only, to whatever fingerprint `BACKUP_GPG_RECIPIENT` holds |
| Upload | `rclone` to `BACKUP_CLOUD_REMOTE`, whose default is now `r2:inventoryai-backups/backups`. R2 credentials arrive as `RCLONE_CONFIG_R2_*` from repository secrets; a missing one fails the job before the dump. `BACKUP_CLOUD_REMOTE_SECONDARY` stays supported but is unset |
| Proof | the archive is **re-downloaded from R2** and its SHA-256 compared with the `.sha256` sidecar before the run may report `offsite: 'verified'`; with more than one destination configured, every one must match |
| Retention | a strict 7-day age ceiling on the remote (`--max-age-days=7`): archives older than seven days are deleted with their `.sha256` sidecar, everything younger is kept, and the newest archive is always protected. Cleanup runs only after the read-back digest matches |
| Idempotency | `--skip-if-recent=5`: a delivery is skipped only when every destination already holds an archive younger than five hours, read from the timestamp in the archive's own name. A second run inside the window exits 0 without a second archive, run row or email, and the next six-hourly delivery is past the window so it always runs. A manual dispatch can opt out with `force: true`, which is what a recovery re-run or a heartbeat check needs; the schedule never sets it |
| Alarm | `GET /api/health/backup` answers **200** only when the newest `SUCCESS` run carries a verified offsite archive no older than `BACKUP_MAX_AGE_HOURS` (default 30) **and** the alert channel is healthy; otherwise **503**. A cadence shortfall no longer changes this status. `GET /api/health/backup-cadence` separately answers **200** for `ok` (age below 12 h) and non-paging `warning` (12–18 h), and **503** for `overdue` (18 h or more), `missing` or `unreadable` |

> **Where the archives are now.** `rclone lsf r2:inventoryai-backups/backups` lists the R2 copies.
> A hand download from this laptop needs an `r2` remote configured first — on 2026-11-30
> `rclone listremotes` answered only `gdrive:` and `gdrive2:` — or the Cloudflare dashboard.
> The old `gdrive2:InventoryAI-Backups` folder still holds every archive written before 2026-11-30
> and remains readable for those; nothing new is written to it.

#### The Cloudflare Worker scheduler — `DISPATCHED` runs

GitHub's `schedule` event is best effort: the hourly tick delivered 7 runs in the 48 hours measured
2026-12-16 → 2026-12-18 against 8 expected, and the trailing-24-hour count fell below the floor
between deliveries. A `workflow_dispatch` starts immediately, so `.github/backup-trigger/` holds a
Cloudflare Worker with a Cron Trigger at `5 */6 * * *` that dispatches `backup-daily.yml` on `main`
every six hours. The GitHub hourly cron stays in place as the fallback, and `--skip-if-recent=5`
keeps the two from producing duplicate archives.

| Piece | Value |
| --- | --- |
| `worker.js` | `POST /repos/nreffejzxc/inventory-ai/actions/workflows/backup-daily.yml/dispatches` with `{ref: 'main', inputs: {dispatch_source: 'cloudflare-worker'}}` |
| `wrangler.toml` | `crons = ["5 */6 * * *"]` (UTC: 00:05, 06:05, 12:05, 18:05), the repository, workflow and ref as plain vars, and **no token** |
| The only secret | `GITHUB_TOKEN` — a fine-grained token scoped to the single repository `nreffejzxc/inventory-ai` with **Actions: write** and no other permission, with an expiry date. Stored as a Worker secret (`wrangler secret put GITHUB_TOKEN`), never in a file, a commit, a repo secret or a log line |
| Status | `GET /` answers `{"configured":true,"configured":…,"dispatchSource":"cloudflare-worker",…}`, or **503** when the token is not set. It reports configuration only, never the token |
| Provenance | the workflow copies `github.event.inputs.dispatch_source` into `BACKUP_DISPATCH_SOURCE`; the runner derives `DISPATCHED` only when the event is `workflow_dispatch` and the marker is `cloudflare-worker`; `scheduledAttested` stays SCHEDULED-only, and `dispatchedAttested` proves the dispatched claim from the GitHub event, workflow reference on `main`, run id, SHA and Linux platform |

**Activation needs owner-only steps** (a production credential is not the agent's to issue):

0. **Owner only:** create a fine-grained token for `nreffejzxc/inventory-ai` with **Actions: write**
   only and no other repository permission, with an expiry date. Authenticate Wrangler once as well:
   `npx wrangler login`, or export a `CLOUDFLARE_API_TOKEN` holding **Workers Scripts: Edit**.
1. **Deploy the Worker first** (the secret can only attach to an existing script):

   ```sh
   cd .github/backup-trigger && npx wrangler deploy
   ```

2. **Then store the token as a Worker secret** (the value is read from the prompt, never from a file
   in the repository):

   ```sh
   npx wrangler secret put GITHUB_TOKEN
   ```

Between step 1 and step 2 the status endpoint answers HTTP 503 with `"configured": false` and the
note `GITHUB_TOKEN is not set, so the Cron Trigger cannot dispatch.` The cron is registered, and
each attempt logs `GITHUB_TOKEN is not set on this Worker`. The first `200` from `GET /` is the
proof that the secret is in place. `npx wrangler tail` shows one `backup-trigger OK 204 dispatched
main` line per delivery; the next `backup_runs` row carries `trigger: "DISPATCHED"` and
`provenance.dispatchSource: "cloudflare-worker"`. **Until the token exists the Worker is deployed
but not dispatching, and the cadence stays at whatever GitHub delivers.**

#### What Backups & Restore shows

Every figure on that page is read, not typed in. The cards come from the record the runner writes,
and the workflow panel comes from GitHub itself.

| Card or panel | What it reads |
| --- | --- |
| Schedule (GitHub) and Next GitHub cron (UTC) | the hourly fallback cron in `.github/workflows/backup-daily.yml`, the next minute it fires (shown in UTC), and the Worker's six-hourly dispatch beside it. This is the **intent**: GitHub cron deliveries arrive late or are skipped, so read it next to **Delivered (7d)** and **Automated runs (24h)** |
| Delivered (7d) | the `SCHEDULED` and `DISPATCHED` rows in `backup_runs` for the last seven days, as a rate per day with the two trigger types stated, beside the four a day the workflow asks for |
| Verified deliveries (24h) | the verified automated deliveries in the trailing 24 hours (`SCHEDULED + DISPATCHED`) against the four-a-day target, with the two counts stated and the independent cadence state shown beside them. The count is informational; the separate Cadence card carries the alarm state |
| Destination, Freshness, Cadence, Alerts | the recorded R2 remote, the same freshness verdict `/api/health/backup` answers, the independent verified-delivery cadence state (`OK`/`WARNING`/`OVERDUE`/`MISSING`/`UNREADABLE`) from the `cadence` object, and whether the last alert was delivered |
| Key expiry | the public key's own expiration date, read through a throwaway GnuPG home — never key material |
| Restore drill | the newest `drill-report.json` in `docs/evidence`, with its archive, counts and duration |
| GitHub Actions workflow | the public run list of this workflow: queued or running, the last conclusion, and a link to each run. `NOT VERIFIED` means GitHub could not be read (the public allowance is 60 reads an hour), and says nothing about the archives |
| Archives, Retention cleanup, Cleanup history | what the runner listed and deleted in R2, never a made-up inventory. A host that cannot see the object store says so instead of showing zero |

Automatic refresh pauses while the tab is in the background and refreshes once when you return, so
an open console does not keep reading the API.

#### R2 is the only destination since 2026-11-30

The GitHub job uploads to **Cloudflare R2 only**. Google Drive was retired by owner decision on
2026-11-30: the workflow carries no Drive credential, and the laptop no longer copies to OneDrive.
The runner still supports a second remote (`BACKUP_CLOUD_REMOTE_SECONDARY`), and if one is ever
configured again every configured destination must verify.

**There is no R2 code of its own.** R2 speaks the S3 API, and `rclone` — already required for the
Drive leg — has an `s3` backend with a Cloudflare provider. The secondary is therefore a second
rclone remote, and the same upload → read back → SHA-256 → prune path in
`server/scripts/backup/cloudSync.mjs` runs against it unchanged.

| | |
| --- | --- |
| Primary | `BACKUP_CLOUD_REMOTE`, default `r2:inventoryai-backups/backups` |
| Secondary | `BACKUP_CLOUD_REMOTE_SECONDARY` — unset; setting it would add a second provider |
| Both attempted? | **Yes.** A failure on the first destination is recorded and the second is still uploaded — that is the point of having a second one |
| Both required for `verified`? | **Yes.** `offsite: 'verified'` needs every configured destination to have been re-downloaded and matched |
| Run outcome | Any failed destination fails the run, before the local copy and before any retention pass in any destination |
| Retention | The 7-day age policy runs per destination, always protects the archive the run just uploaded, and only after that upload verified |

**The exact environment variables that enable R2** (rclone's `s3` backend, configured entirely
through the environment — no configuration file is written):

| Variable | Value |
| --- | --- |
| `BACKUP_CLOUD_REMOTE` | `r2:inventoryai-backups/backups` — remote name `r2`, then the folder |
| `RCLONE_CONFIG_R2_TYPE` | `s3` |
| `RCLONE_CONFIG_R2_PROVIDER` | `Cloudflare` (selects R2's endpoint rules) |
| `RCLONE_CONFIG_R2_ACCESS_KEY_ID` | the R2 API token's Access Key ID |
| `RCLONE_CONFIG_R2_SECRET_ACCESS_KEY` | the same token's Secret Access Key (shown once, at creation) |
| `RCLONE_CONFIG_R2_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `RCLONE_CONFIG_R2_REGION` | `auto` |
| `RCLONE_CONFIG_R2_NO_CHECK_BUCKET` | `true` — **required.** A token scoped to one bucket is refused rclone's pre-upload bucket probe, and rclone then tries to create the bucket; without this the first upload fails with `AccessDenied` on `CreateBucket` |

In GitHub Actions those values come from repository secrets **`BACKUP_R2_ACCESS_KEY_ID`**,
**`BACKUP_R2_SECRET_ACCESS_KEY`** and **`BACKUP_R2_ENDPOINT`**; the remote name comes from the
repository variable **`BACKUP_CLOUD_REMOTE_SECONDARY`** (default
`r2:inventoryai-backups/backups`). The step exports the real `RCLONE_CONFIG_R2_*` names only when all
three values are present, so an empty secret cannot define a credential-less remote.

**When R2 configuration is absent or incomplete:**

- **Absent** — no `BACKUP_CLOUD_REMOTE_SECONDARY`, or no `RCLONE_CONFIG_R2_*` values: R2 is simply
  not a destination. The run has one destination, `destinations[]` holds one entry, and Drive behaves
  exactly as it did before the option existed.
- **Incomplete on this laptop** — the remote is named but rclone has no usable `r2` section, or only
  some of the values are set: R2 does **not** silently disappear. `assertRemote` rejects a malformed
  remote before anything is uploaded; an unusable remote fails inside `rclone` (`didn't find section`,
  `no credentials found`, or Cloudflare's `401`). That destination is recorded as `failed` and the run
  fails. A backup that quietly lost a destination would be worse than one that says so.
- **Incomplete in Actions** — some but not all three secrets set: the job fails immediately, before
  the dump, naming the three secrets. It never produces a single-destination run that looks like a
  dual-destination one.

**What each run records.** `backup_runs` carries the aggregate `offsite` **and** a `destinations`
array, one entry per attempted destination:

```json
"offsite": "verified",
"destinations": [
  { "name": "r2", "remote": "r2:inventoryai-backups/backups", "status": "verified", "detail": null },
  { "name": "r2", "remote": "r2:inventoryai-backups/backups", "status": "verified", "detail": null }
]
```

`name` is the rclone remote's name, `remote` the remote path, `status` is `verified` or `failed`, and
`detail` is the runner's own failure text (never a credential). A run that fails still writes the
entries it collected, so "Drive verified, R2 failed" is visible per provider; its aggregate `offsite`
stays `unknown`, because a failed run has not verified an offsite copy. `/api/health/backup` reads
only `offsite`, so it answers **503** for such a run.

**Stated rather than hidden.** The guard's old limitation — asking only the primary remote — is fixed:
both `--skip-if-today` and `--skip-if-recent` require **every** configured destination to hold the
qualifying archive before a run is skipped, and an R2-only run is guarded like any other. What remains
true is that the interval is a time window, not a scheduled-slot ledger: if GitHub delivers two
runs more than five hours apart on one day, both make an archive, which is the intended behaviour.

**Cost.** R2's free allowance (10 GB-month, 1 M Class A and 10 M Class B operations, free egress) is
roughly 200× this project's usage — about 0.06 GB-month for the **28** archives a four-runs-a-day
schedule retains inside a 7-day window (four a day × seven days; roughly 2.1 MiB each), and roughly
600 Class A / 125 Class B operations a
month. Operations, not bytes, are what the cadence multiplies: four deliveries and four delete pairs
a day instead of one, about 4× the earlier ~124 / ~31 estimate, still under 0.1% of the Class A
allowance. That is an estimate, not a ceiling: **R2 has no hard spend cap**, so usage above the
allowance is billed to the card on file automatically. The bucket
`inventoryai-backups` is Standard class, public access disabled, with one lifecycle rule that only
aborts incomplete multipart uploads after 7 days.

> **R2 is verified, within a stated scope.** On 2026-11-29 the authenticated path was exercised
> against the real bucket with a token scoped to `inventoryai-backups` alone: a 4 MiB archive was
> uploaded, the runner re-downloaded it and matched the `.sha256` sidecar, and a separate `rclone`
> download hashed to the same digest; a seeded 43-archive year was then pruned to exactly the 14/4/3
> union that was the policy on that date (it has since been replaced by the 7-day age policy), every
> surviving archive kept its sidecar, and the just-uploaded archive was protected; a
> deliberately wrong secret failed that destination with Cloudflare `403` without touching the
> objects already present, and `syncDestinations` recorded `verified` for the healthy destination and
> `failed` for the broken one, leaving `allVerified` false. What that does **not** cover: those archives were synthetic and lived under throwaway `verify-…` prefixes, deleted afterwards.
> Separately, the genuine encrypted archive from the 2026-11-29 scheduled task (2.1 MiB) was copied to
> `r2:inventoryai-backups/backups` through this same code path, re-downloaded by the runner and then
> again by an independent `rclone` call, both hashes matching its sidecar: it is the first real R2
> recovery point. The workflow step itself was then exercised in GitHub Actions: manual run
> `46242559543` on 2026-11-29 uploaded an encrypted archive to Google Drive **and** Cloudflare R2,
> re-downloaded it from both and matched each copy to its sidecar, recorded `verified` for the
> the `r2` destination (plus any second remote, if one is ever configured) with the aggregate
> `offsite: 'verified'`, and
> `GET /api/health/backup` answered 200 with `state: fresh`. A restore performed **from the R2
> copy itself** was verified on 2026-12-13: the newest R2 archive
> (`inventoryai_prod_db-20261213T124222Z.tar.gz.gpg`) was downloaded with the read-only R2
> credential and restored into a disposable scratch database, with 37 collections, 47,401 documents
> and 145 indexes matching the manifest (`problems: []`; see
> [`docs/evidence/restore-drill-2026-12-13/README.md`](../evidence/restore-drill-2026-12-13/README.md)).
> That proves that archive restores; it did not run the application against the restored data,
> compare full index definitions, cover other R2 objects or prove separate-machine recovery.

The GPG **private** key and its passphrase are not in Actions, in Drive, or in any secret: the job
holds only the public key, so it can encrypt but never decrypt. A decryption still happens on this
machine, with the offline key (§5).

`offsite: 'verified'` therefore means something specific and narrow: *the bytes were read back from
every configured destination and matched*. With one destination configured that is Drive; with two
it is Drive **and** R2. It does not mean the archive was decrypted and restored — that is the manual
rehearsal in §4 and §7A, and it remains the only proof of a **restorable** backup.

Keep the existing UptimeRobot monitor `804833140` pointed at
`https://ai-inventory-l1mi.onrender.com/api/health/backup`. After Phase 2 its responsibility is
**freshness and alert-delivery health only**; it no longer pages on a cadence shortfall.

Add the second free UptimeRobot **HTTP** monitor for verified automated delivery cadence:

- Name: `Inventory AI backup cadence` (monitor id `805103696`, created 2026-12-21)
- URL: `https://ai-inventory-l1mi.onrender.com/api/health/backup-cadence`
- Expected healthy HTTP status: `200` (`ok` or non-paging `warning`)
- Interval: 5 minutes
- Alert contact: the existing approved UptimeRobot email contact
- No plan upgrade (the free plan covers this)

A `503` (`overdue`, `missing` or `unreadable`) alerts DOWN; the next `200` recovers. The external
cadence monitor is the live overdue detector when no new backup runs complete at all, while the
completed-gap email reports a late delivery after it completes.

### What `/api/health/backup` publishes about the *schedule*

`fresh` answers "is there a restorable recent archive". It does not answer "did the automated pipeline
make it" — a legitimate manual recovery run satisfies `fresh` too. Two fields answer the second
question, and they are judged on the newest run that **claims** `SCHEDULED`, not on the newest run
overall:

| Field | Meaning |
| --- | --- |
| `scheduledAttested` | `true` only when that claim is proved: `source: github-actions`, `event: schedule`, a numeric run id, a 40-character SHA, `workflowRef` naming `.github/workflows/backup-daily.yml` on `refs/heads/main`, and `platform: linux` |
| `attestationReason` | Why it is `false` — no claim yet, no provenance recorded, not from GitHub Actions, the event was `workflow_dispatch`, a malformed run id or SHA, a different workflow file or branch, or a non-Linux platform. `null` when attested |
| `scheduledRunId`, `attestedAt` | Which run was judged, and when it finished |
| `dispatchedAttested` | The same proof for the newest run that claims `DISPATCHED` (a Cloudflare Worker `workflow_dispatch`): `source: github-actions`, `event: workflow_dispatch`, `provenance.dispatchSource: cloudflare-worker`, a numeric run id, a 40-character SHA, `workflowRef` naming `.github/workflows/backup-daily.yml` on `refs/heads/main`, and `platform: linux`. A `schedule` event can never satisfy it |
| `dispatchedAttestationReason`, `dispatchedRunId`, `dispatchedAttestedAt` | Why the dispatched claim is not attested (or `null`), which run was judged, and when it finished |
| `scheduledRunsLast24h`, `dispatchedRunsLast24h`, `automatedRunsLast24h`, `scheduledRunsRequired24h`, `missedScheduledRuns`, `scheduledCadenceDetail` | Verified automated delivery counts: `SCHEDULED + DISPATCHED` runs in the trailing 24 hours against the four-a-day target. These fields are informational only and do not control `/api/health/backup`'s HTTP status. `MANUAL` runs never count |
| `cadence` | The independent verified-delivery cadence verdict (`state`, `warning`, `overdue`, `lastVerifiedAt`, `ageHours`, `warningAfterHours`, `overdueAfterHours`, the 24-hour verified automated counts and `detail`). Identical in shape to the body of `GET /api/health/backup-cadence` without `timestamp`; see `docs/MONITORING.md` |

### The cadence endpoint — `GET /api/health/backup-cadence`

This public, read-only probe answers "when did the newest verified automated delivery finish?" and
uses the same predicate as the 24-hour counts: `trigger` exactly `SCHEDULED` or `DISPATCHED`,
`outcome: "SUCCESS"`, `offsite: "verified"`, a non-empty archive name, a 64-character lowercase
hexadecimal SHA-256 and a parseable `finishedAt`. Manual, failed, running, interrupted, unverified
and malformed rows never reset the cadence age. The age is measured from the newest qualifying
`finishedAt` in raw milliseconds; `ageHours` is rounded only for display.

| State | Condition | HTTP |
| --- | --- | --- |
| `ok` | Age below 12 hours | `200` |
| `warning` | Age at least 12 h and below 18 h | `200` (non-paging) |
| `overdue` | Age at least 18 hours | `503` |
| `missing` | No verified automated delivery exists | `503` |
| `unreadable` | The run history cannot be read | `503` |

Exact boundaries: 11.999 h → `ok`, 12.000 h → `warning`, 17.999 h → `warning`, 18.000 h →
`overdue`. The thresholds are exported constants `DEFAULT_BACKUP_CADENCE_WARNING_HOURS = 12` and
`DEFAULT_BACKUP_CADENCE_OVERDUE_HOURS = 18`; no environment variable configures them. The 30-hour
freshness ceiling is unchanged and independent: a fresh archive with only three verified deliveries
in 24 h answers freshness `200` and cadence `200 ok`; a fresh archive whose newest verified
automated delivery is 19 h old answers freshness `200` and cadence `503 overdue`.

Every older row has `attestationReason: "no provenance was recorded for this run …"` and cannot
become attested retroactively. The laptop task deliberately records `MANUAL` for that reason;
`scheduledAttested` stays reserved for the GitHub schedule; `DISPATCHED` is reserved for the
Cloudflare Worker's marked dispatch, and a local run that claimed either would also shadow the
genuine automated row, because the newest claim is the one judged.

### Healthchecks.io — the dead-man switch

The freshness endpoint is still a proxy: it reads a row the runner writes, so a broken row write, a
paused monitor or a deleted monitor all look like silence. The heartbeat inverts that — the runner
pings an outside service **after** the archive exists and its record is written, and the service alerts
on the *absence* of the ping.

| What | How |
| --- | --- |
| Service | healthchecks.io, free plan, account `jeffernmalinaoqwe@gmail.com` |
| Check | one check named for the backup, period **24 hours**, grace **6 hours**, email notifications enabled |
| Success signal | `POST` to the check's ping URL, sent only after `closeRunRecord` reports the record was written |
| Failure signal | `POST <ping-url>/fail` when a run that already knows it failed ends |
| Where the URL lives | GitHub Actions secret **`BACKUP_HEARTBEAT_URL`**; read from the environment by `server/scripts/backup/heartbeat.mjs`, never logged, never in a run record |
| If unset | the runner prints `heartbeat: NOT delivered (not-configured)` and carries on — no ping, no failure, and **no monitoring** |

A 24-hour period with 6-hour grace alarms about 30 hours after the last ping, which is the same
window `BACKUP_MAX_AGE_HOURS` (30) uses, so the two signals do not disagree about what "late" means.

**`BACKUP_HEARTBEAT_URL` is set (2026-11-28) and the pipeline sends it.** A laptop run through `scripts/run-db-backup.ps1` logged `heartbeat: heartbeat delivered (HTTP 200)`, and a `backup-daily` dispatch from `main` logged the same line from the runner: its ping flipped the check `down ➔ up` from the runner's own address, after a deliberate `/fail` ping had turned it `down`. With the secret absent the pipeline
still backs up and still records runs; there is simply no out-of-band alarm if it stops. Check it with
`gh secret list --repo nreffejzxc/inventory-ai`, which prints names and update times only — never a
value. Set or rotate it from a **file**, so the URL never enters a shell history, a chat or a log:

```bash
gh secret set BACKUP_HEARTBEAT_URL --repo nreffejzxc/inventory-ai \
  < C:/Users/jeffe/.backup-secrets/healthchecks-ping-url
```

The ping URL is a write capability: anyone holding it can report a backup that never happened. Keep it
in that file, not in the repository, not in `server/.env`. An ordinary laptop run stays silent because
the workflow supplies the variable from that secret; only a deliberate local export satisfies the monitor.

Secrets the workflow needs are listed at the top of the workflow file. Set them in
**Settings → Secrets and variables → Actions**; the Drive token comes from `rclone authorize "drive"`
on a machine with a browser, and it is the only credential in this design that can act on your Drive.

## 10. Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| `Refusing to back up: no output directory was given` | `--out`/`BACKUP_DIR` missing | Pass `--out=` with a path outside the repository |
| `Refusing to back up: "…" is inside the repository` | Dump path inside the project | Use `C:\Users\jeffe\inventory-ai-backups\archives` |
| `Refusing to configure the database: … production database … while NODE_ENV=development` | Missing `NODE_ENV=production` for a production backup | Add both `NODE_ENV=production` and `MONGODB_DB_NAME=inventoryai_prod_db` |
| `confirmation phrase did not match` | `CONFIRM=` missing or wrong | Use the exact phrase (`backup-db` / `restore-db`) |
| `Refusing to encrypt: the recipient must be a full 40-character GPG fingerprint` | Short key id used | Use the full 40-character fingerprint from guide step 5 |
| `No pinentry` / `public key decryption failed` | No terminal for the passphrase prompt, or the agent has no cached passphrase | Re-run in an interactive Git Bash window; or read the passphrase per §5 |
| `ERR 67108933 Not implemented` from `gpg-connect-agent` | The host's agent rejects `PRESET_PASSPHRASE` even with `allow-preset-passphrase` | Use the loopback method in §5; do not fight the agent |
| `no manifest.json in "…" — this is not a backup directory` | Pointed `--from` at the extracted folder's parent | Pass the folder that contains `manifest.json` |
| `Backup is corrupt: "<file>" has SHA-256 …` | Archive damaged or tampered with | Do not restore it; use an older verified archive |
| `Refusing to restore: "inventoryai_prod_db" looks like a production database` | You asked for a production restore | Expected. Production restore is not supported (§7 B) |
| `MONGODB_URI names the database "…", but this run targets "…"` | Connection string and target disagree | Fix the URI or the target; nothing was written |
| `R2 is partially configured` in an Actions log | Some — but not all — of `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY`, `BACKUP_R2_ENDPOINT` are set | Set all three, or none. The job refuses to run a half-configured second destination |
| An `r2` destination recorded `failed` with `didn't find section`, `no credentials found` or `401` | `RCLONE_CONFIG_R2_*` is missing, incomplete or rejected | Fix the R2 token, or unset `BACKUP_CLOUD_REMOTE_SECONDARY`. Drive may still have verified, but the run is not a verified dual-destination backup |
| An `r2` destination recorded `failed` with `AccessDenied` on `CreateBucket` | `RCLONE_CONFIG_R2_NO_CHECK_BUCKET` is not `true`. A bucket-scoped token is refused rclone's pre-upload bucket probe, and rclone responds by trying to create the bucket | Set `RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true` (the workflow and `.env.example` already do). Granting the token account-admin rights would be the wrong fix |
| Restore stops: `over your space quota` | The Atlas free tier is full | Free space or restore into a smaller target; the backup is fine |

---

## 11. Rules that keep this safe

1. **Never** put an archive, a decrypted dump or the passphrase inside the repository.
2. **Never** create an unprotected GPG key to make automation easier.
3. **Never** delete the private key while any archive encrypted to it still exists.
4. **Never** delete the last archive, or a `.gpg` without also deleting its `.sha256` (they travel
   together).
5. **Never** restore into `inventoryai_dev_db` or production by hand-editing a guard.
6. **Always** verify before restoring, and always rehearse before trusting.
7. Password hashes, session rows and the platform admin record are inside these archives — treat an
   archive exactly like the production database itself.

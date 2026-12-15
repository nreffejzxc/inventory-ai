# Automated restore drill — plan

**Status: implemented 2026-12-06; first dry drill passed 2026-12-07.** A local MongoDB Community
8.0.20 instance on `127.0.0.1:27017` (per-user, authentication enabled, user `drill` with
`readWrite` on `inventoryai_test_db` only) ran `npm run backup:drill -- --dry-run-only`: it selected
`inventoryai_prod_db-20261207T071950Z.tar.gz.gpg` (2.1 MB), matched its sidecar, decrypted it with the
owner's key, verified 37 files and passed `restore:db --dry-run` (37 collections, 47,230 documents,
format `inventory-ai-backup/2`). Nothing was written to a database; the scratch database held 0
collections afterwards. A full restore has **not** been run. Scratch cleanup empties
`inventoryai_test_db` collection by collection — the approved `readWrite` user may not `dropDatabase` —
and a durable marker can now be recovered explicitly (§5).

**Why it exists.** A backup nobody has restored is a hypothesis. The schedule writes an encrypted
archive to Cloudflare R2 every six hours and prunes anything older than seven days
(`.github/workflows/backup-daily.yml`). The only restore evidence in the repository today comes from
`--dry-run-restore`, which decrypts and verifies the manifest but writes nothing. This plan adds the
missing proof: an archive is decrypted and actually restored into a disposable database, then compared
against the counts and indexes the archive recorded.

## 1. What the drill proves

| Claim | How the drill proves it (as implemented) |
| --- | --- |
| the newest archive is readable | its `.sha256` sidecar matches, and the GPG private key decrypts it |
| the archive is complete | every file matches the manifest inside the archive |
| the data restores | `restore:db` reports one line per collection with the document count |
| indexes and validators return | `restore:db` reports `N index(es) recreated, M collection option set(s) applied` |
| the restored set matches the backup | per-collection restored counts equal the manifest, and `N`/`M` are non-zero for a v2 archive |

What it does **not** prove: that the application serves correctly from the restored data. That is a
separate step (`restore:db`'s own header calls for `npm test` against the restored database), and it is
opt-in for the operator, not part of the automated pass/fail.

## 2. Inputs

- **Archive**: the newest `inventoryai_prod_db-YYYYMMDDTHHMMSSZ.tar.gz.gpg` under
  `r2:inventoryai-backups/backups`, plus its `.sha256` sidecar. Read with the read-only inventory
  credential (`RCLONE_CONFIG_R2_*`, token `inventoryai-inventory-ro`) — the drill never needs the
  writer token and must never use it. An archive for any other database is ignored even when it is
  newer: a test or dev dump proves nothing about production.
- **Key**: the current backup key's private half, passphrase-protected. The passphrase is entered by the
  owner in pinentry; it has no flag, environment variable or file (`BACKUP_ENCRYPTED_RUNBOOK.md`).
- **Scratch target**: a disposable MongoDB database named exactly `inventoryai_test_db` (the guard also
  allows `inventoryai_dev_db`; the drill pins `inventoryai_test_db`).

## 3. Production isolation

The drill is designed so that every path to production is closed by a guard that already exists, plus
one the drill script must add:

1. **Separate cluster, not a second database on the production cluster.** The 2026-10-18 incident filled
   the free Atlas quota during a restore ("over your space quota"). A scratch database on the production
   cluster would both consume production quota and put the drill's credentials inside the production
   blast radius. The drill must run against its own MongoDB deployment — a local `mongod` container or a
   separate Atlas project — reached by a URI that is **never** the production `MONGODB_URI`.
2. **Allowed names only.** `assertRestoreTarget` (`server/scripts/backup/lib.mjs`) refuses anything that
   is not exactly `inventoryai_test_db` or `inventoryai_dev_db`, and refuses a name that looks like
   production before a connection is opened.
3. **URI and target must agree.** The same guard rejects a `MONGODB_URI` whose database path names a
   different database than `MONGODB_DB_NAME`, so a production URI cannot be paired with a test name.
4. **Live connection re-check.** `restore:db` refuses to continue when `mongoose.connection.name` is not
   the target it validated.
5. **Confirmation phrase.** `CONFIRM=restore-db` is required and is checked last, after the target and
   path guards.
6. **The drill adds a host check.** Before running, the script must parse the resolved scratch URI and
   refuse when its host equals the production host (from a configured allowlist, never inferred from the
   URI being "the one that works"), or when the resolved database name is not `inventoryai_test_db`.
7. **Read-only on the archive side.** The drill downloads copies to a temporary directory outside the
   repository. It never decrypts in place, never writes to the bucket, and never touches retention,
   bucket settings, cadence or the archives themselves.

## 4. Procedure

Each step fails closed; a non-zero exit stops the drill.

1. **Resolve the archive.** `rclone lsf R2:inventoryai-backups/backups` with the read-only credential,
   newest first; take the first `inventoryai_prod_db-*.tar.gz.gpg` that has a `.sha256` sidecar.
2. **Download to a temporary directory** outside the repository (`rclone copy`), plus the sidecar.
3. **Match the sidecar.** Recompute the archive's SHA-256 and compare it with the sidecar. A mismatch
   stops here — a corrupt archive is never decrypted.
4. **Decrypt and verify the manifest.** `npm run backup:db:encrypted -- --verify=<archive>` in a terminal
   so pinentry can unlock the key, then decrypt and extract to the temporary directory. The extraction
   is the same guarded path the wrapper uses (hostile archive members are rejected).
5. **Confirm the scratch target.** Run `--dry-run` first:
   `MONGODB_DB_NAME=inventoryai_test_db MONGODB_URI=<scratch> npm run restore:db -- --from=<dir> --dry-run`.
   It must print `DRY RUN — nothing was written` and the per-collection would-restore counts.
6. **Restore.** `MONGODB_DB_NAME=inventoryai_test_db MONGODB_URI=<scratch> CONFIRM=restore-db npm run
   restore:db -- --from=<dir>`.
7. **Verify counts.** Parse the per-collection lines and the totals and compare them with the manifest:
   every collection's restored count equals its manifest count; the document total equals
   `manifest.totals.documents`.
8. **Verify structure.** Require `structure: N index(es) recreated, M collection option set(s) applied`
   with `N > 0` for a `inventory-ai-backup/2` archive. A zero is a defect, not a nuance. A v1 archive
   prints `structure: NOT restored` and is reported as a finding, not a pass.
9. **Clean up.** Empty the scratch database collection by collection (the drill's own disposable data),
   remove the temporary plaintext, and record the result.

## 5. What the wrapper does (implemented)

`server/scripts/restore-drill.mjs` behind `npm run backup:drill` is dependency-free and reuses
`backup/lib.mjs`, `backup/archive.mjs` and `backup/tools.mjs` rather than re-implementing
verification. The pure decisions live in `server/scripts/backup/drill.mjs` and are covered by
`server/test/RESTORE-DRILL.test.mjs` (no database, no key, no network).

| Flag | Effect |
| --- | --- |
| `--from-cloud[=<remote>]` | `rclone lsf` the remote (default `R2:inventoryai-backups/backups`), take the newest archive **that has a sidecar**, download archive and sidecar with the read-only credential |
| `--archive=<path>` | Use an already-downloaded copy; its `.sha256` must sit beside it and its name must be parseable so its age can be checked |
| `--dry-run-only` | Stop after `restore:db --dry-run` — nothing is written to any database |
| `--scratch-uri-env=<name>` | Read the scratch URI from this variable (default `DRILL_MONGODB_URI`). There is no fallback to `MONGODB_URI` |
| `--max-age-hours=<n>` | Refuse an archive older than the window (default `BACKUP_MAX_AGE_HOURS`, else 30 — the backup health check's stale threshold) |
| `--keep-scratch` | Leave `inventoryai_test_db` in place after verification |
| `--cleanup-remnants` | Remove drill temporary directories left by an interrupted run — **only** those whose `drill-state.json` names this tool and this run |
| `--recover-state` | Clear a durable marker left by a run that stopped **before** any restore phase. Refuses a marker recording a later phase (pointing at `--abandon-previous`) and never touches one it cannot prove it wrote |
| `--abandon-previous` | Empty every collection of `inventoryai_test_db` on the scratch host, then clear the durable marker (requires `CONFIRM=restore-db`) |

**Freshness is judged against the six-hourly cadence, not the 7-day retention ceiling.**
`DRILL_MAX_AGE_HOURS` is the same 30 hours `DEFAULT_BACKUP_MAX_AGE_HOURS` uses, and a test pins the two
together. When `BACKUP_MAX_AGE_HOURS` is set, the drill's default follows it through the same
positive-number rule the health endpoint applies — a changed threshold moves both decisions, so a
drill cannot certify an archive the health check has already called dead. Retention answers "what may still exist"; a six-day-old archive is inside retention and would
restore, but `/api/health/backup` already reports the backup dead at 30 hours — so a drill that accepted
it would certify a schedule that had stopped producing restorable copies. `--max-age-hours` overrides
the window for one run; the old `--max-age-days` is refused by name rather than silently ignored.

Guards, in order, each failing closed:

1. `DRILL_MONGODB_URI` must be set — the drill never falls back to `MONGODB_URI`.
2. The scratch host must not be the production host (`MONGODB_URI`'s host plus `DRILL_FORBIDDEN_HOSTS`),
   and when `DRILL_ALLOWED_HOSTS` is set it must be in that list.
3. The target must be exactly `inventoryai_test_db`, and the URI's database path (if it names one) must
   agree with it.
4. The archive name must parse, must name `inventoryai_prod_db`, its age must be inside the 30-hour
   freshness window (the cadence threshold, not retention), and its `.sha256` sidecar must match the
   bytes **before** decryption.
5. After decryption, the manifest's own finish time must also be inside the same 30-hour window: a
   renamed old archive is refused even when its filename looks fresh.
6. The decrypted tar is listed and validated (no absolute paths, traversal, links or special files)
   before extraction; the manifest and every file are verified before `restore:db` is invoked.
7. `restore:db --dry-run` must pass.
8. `CONFIRM=restore-db` is required before the scratch database is dropped and the restore begins.
9. `restore:db` re-runs its own allowlist, production-name, URI-mismatch, live-connection and
   confirmation checks in the child process.

Verification is independent of the child's stdout: the drill connects to the scratch database and
compares per-collection document counts, the document total, the index **name sets** and every recorded
collection option against the manifest. A v2 archive with zero recreated indexes is a failure. A v1
archive is reported as `legacy-v1` with exit 1 — a finding, not a pass. One JSON report line is printed
(archive name, age, collection count, document total, indexes, options, duration, result) with no URI,
passphrase, key or archive content.

Before the restore the drill empties `inventoryai_test_db` on the scratch host — dropping each
collection, never the database — so a previous interrupted run cannot leave collections the manifest
does not list. `clearScratchDatabase` (`backup/drill.mjs`) drops every non-system collection, tolerates
a collection another client already removed, and then lists the database again: if any non-system
collection remains, the drill stops instead of restoring into a dirty target. The same clear runs after
a successful verification (unless `--keep-scratch`), followed by removal of the plaintext copy. The
verification measures collections the manifest does not list as well, so a leftover from an earlier
run would be reported as an extra collection rather than passing unseen. A collection the manifest
records as empty — no documents, no indexes and no options — has no namespace for MongoDB to create,
so it is measured as empty and printed as a note; any other error from the measurement (a permission
or connection failure) still stops the drill.

Crash handling: the decrypted copy lives in one `inventory-ai-drill-*` directory under the OS temp
directory, with `drill-state.json` written before any plaintext exists. A later run reports any such
directory; it is deleted only by `--cleanup-remnants`, only when the marker proves the drill created it,
and only after each file's bytes are overwritten. A directory whose name matches but whose marker is
missing or foreign is reported and left untouched. A second, **durable** marker
(`restore-drill-state.json`, under `DRILL_STATE_DIR` or `~/.inventory-ai/`) records the run id, phase
and work directory outside the temp tree, so an interrupted restore stays visible after temp cleanup or
a reboot. A later run reports it, and `restoring`/`verifying` means a partial scratch restore may exist;
the marker is removed when a run completes, by `--abandon-previous` (which empties the scratch
database first) and by `--recover-state`. Both marker writes are atomic (`.tmp` + rename), so a killed
run leaves a complete marker or none, and an abandoned `.tmp` is never read as evidence.

Durable marker recovery is explicit, because a marker this drill cannot prove it wrote is the one file
it must never touch. `classifyDurableState` sorts the file into **owned** (this tool's id, a run id and a
phase), **unowned** (another tool's file, invalid JSON, unreadable) and **absent**:

- *owned, pre-restore phase* (`selected`, `downloading`, `decrypted`, `verified-manifest`, `dry-run`) —
  nothing was written to a database, so `--recover-state` clears it.
- *owned, later phase* (`restoring`, `verifying`, `cleaning`) — the scratch database may be partial, so
  `--recover-state` refuses and names `--abandon-previous`, which empties the database and then clears
  the marker. Removing the evidence before the data would hide the one thing the marker exists for.
- *unowned* — `--recover-state` and every state write refuse, leaving the file byte-for-byte untouched.
  A drill run stops **before** it downloads anything or creates a work directory, reporting the path,
  the reason and the two safe options (move the file aside yourself, or point `DRILL_STATE_DIR` at a
  new directory). `--abandon-previous` still empties the scratch database, so a corrupt marker never
  blocks recovery of the scratch side; it just cannot be deleted by the drill.

Exit codes: `0` decrypt, manifest, counts and structure all pass; `1` any check fails or a v1 archive is
found; `2` the drill is not configured (no scratch URI, no R2 credential, no archive).

Scheduling is deliberately left out: the passphrase must be typed by the owner, so an unattended nightly
job would either cache the passphrase in the agent (the runbook forbids relying on that) or fail. The
first drill is owner-triggered; automation of the trigger follows only after the procedure is proven
twice by hand.

## 6. Permissions the drill needs

| Holder | Permission | Why |
| --- | --- | --- |
| local `RCLONE_CONFIG_R2_*` | Object Read on `inventoryai-backups` | download the archive and sidecar; already installed and proven by `access:check` |
| scratch MongoDB user | `readWrite` on `inventoryai_test_db` only | create, rewrite and drop **collections**; nothing on any other database. `readWrite` does not include `dropDatabase` (see §8) |
| scratch MongoDB user | **no** `atlasAdmin`, `dbAdminAnyDatabase` or cluster-wide role | a restore drops collections; the drill must not be able to reach a database it was not given |
| GPG private key | owner-held, passphrase-protected | decrypt; never copied to a runner or a file |
| GitHub Actions | **none** | the drill does not belong in the backup workflow and must not gain the writer token |

## 7. Owner approval required

Items 1–4 were approved by the owner on 2026-12-07 and carried out for the local scratch instance and
the first dry drill; item 5 is the drill's own disposable data under the standing delegation. A full
restore still needs its own approval:

1. **Creating the scratch target** — this host has no `mongod` and no container runtime, so a local
   database must be installed or a separate (free) Atlas project created. Both are the owner's decision.
2. **Granting the scratch database user** `readWrite` on `inventoryai_test_db` only — no `atlasAdmin`,
   no `dbAdminAnyDatabase`, no cluster-wide role.
3. **Running the first drill**, with the archive and window named in advance. This is the step that
   downloads a production archive, and it is the owner's call even though the download is read-only.
4. **Entering the GPG passphrase** in pinentry during the drill. The agent never handles it, never stores
   it, and stops if pinentry is unavailable rather than working around it.
5. **Emptying the scratch database afterwards** — disposable test data the drill itself created, so the
   standing delegation covers it once the drill is approved.

## 8. Blockers and open questions

- **`dropDatabase` is unavailable to the approved user — resolved 2026-12-07 with Option B.** The
  `drill` user holds only `readWrite` on `inventoryai_test_db`, and MongoDB still refuses
  `dropDatabase` with `not authorized ... { dropDatabase: 1 }` (re-probed while making this change).
  Cleanup now drops **each collection** through `clearScratchDatabase`, then lists the database again
  and fails if any non-system collection is left. `readWrite` permits `dropCollection`, so no role was
  added and the user stays `readWrite`-only. Verified on the local instance: two seeded collections were
  cleared by `CONFIRM=restore-db npm run backup:drill -- --abandon-previous` (exit 0, 0 collections
  afterwards), while the `dropDatabase` probe still answers `not authorized` and `usersInfo` is
  unchanged.
- **Scratch deployment (resolved 2026-12-07).** MongoDB Community 8.0.20 is installed per-user under
  `%LOCALAPPDATA%\inventory-ai-mongodb`, bound to `127.0.0.1:27017`, authentication enabled, with one
  user `drill` holding `readWrite` on `inventoryai_test_db` only. `usersInfo` reports exactly that
  role, a write/read in `inventoryai_test_db` succeeds, and writes to `inventoryai_prod_db` and any
  other database answer `Unauthorized`. A full restore is still unrun; the dry run writes nothing.
- The passphrase-protected key means unattended scheduling is not possible without a policy decision
  about the agent cache; the plan therefore starts owner-triggered.
- The production host is read from `MONGODB_URI` as a **forbidden** value only, and the drill never uses
  that variable as a connection string. `DRILL_FORBIDDEN_HOSTS` / `DRILL_ALLOWED_HOSTS` pin the rule
  without storing a URI. The production database name is `inventoryai_prod_db`.
- Evidence storage for the JSON report is undecided (a dated note under `docs/evidence/` would follow the
  existing convention). The first real run should record its one-line report there.

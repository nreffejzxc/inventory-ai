# Backup remediation — 2026-12-09

**Scope.** The eleven findings of the 2026-12-09 audit, plus what the remediation itself found. Every
figure below is from a command that ran; nothing here is a plan.

## 1. The first real seven-day cleanup

Run `48366601415`, `workflow_dispatch` with `force=true` on `6703b21`, 2026-12-09T17:51Z. Outcome
**success**.

```text
[backup:daily] created  : inventoryai_prod_db-20261209T175118Z.tar.gz.gpg (2.1 MB)
[backup:daily] uploaded : inventoryai_prod_db-20261209T175118Z.tar.gz.gpg (2.1 MB)
[backup:daily] verified : ...re-downloaded from r2:inventoryai-backups/backups and matched its SHA-256
[backup:daily] prune    : removed inventoryai_prod_db-20261202T103136Z.tar.gz.gpg (+ sidecar) from the remote
[backup:daily] prune    : removed inventoryai_prod_db-20261201T082753Z.tar.gz.gpg (+ sidecar) from the remote
[backup:daily] prune    : removed inventoryai_prod_db-20261130T211124Z.tar.gz.gpg (+ sidecar) from the remote
[backup:daily] prune    : removed inventoryai_prod_db-20261129T082613Z.tar.gz.gpg (+ sidecar) from the remote
[backup:daily] retain   : 11 archive(s) kept on the remote (max age 7d, 4 expired)
[backup:daily] OK — ...created, placed on r2:inventoryai-backups/backups and read back verified.
[backup:daily] heartbeat: heartbeat delivered (HTTP 200)
```

The planner, run immediately before the dispatch with the live clock (cutoff `2026-12-02T17:50Z`),
selected exactly those four objects and no others. The youngest deletion was 7.3 days old; the oldest
kept archive outside the newest-eight window was 6.1 days old.

**Independent listing after the run** (`rclone lsf`, read-only credential): 11 archives, 11 sidecars,
22 objects, 0 orphan sidecars.

**Run record** (`backup_runs`, read with the read-only backup credential):
`outcome SUCCESS`, `trigger MANUAL`, `offsite verified`, `archivesBefore 15`, `archivesAfter 11`,
`expired 4`, `deleted 4`, `failed []`, and eight `deletions` rows — four archives and four sidecars,
all `deleted`.

## 2. The six unreadable archives

| Archive | Key ID | State |
| --- | --- | --- |
| `…20261129T082613Z` | `DAA4DB67BAC14E26` | deleted by the cleanup above; key destroyed 2026-12-04 |
| `…20261130T211124Z` | `AC1A9C013E389151` | deleted by the cleanup above; key destroyed 2026-12-04 |
| `…20261201T082753Z` | `AC1A9C013E389151` | deleted by the cleanup above; key destroyed 2026-12-04 |
| `…20261202T103136Z` | `AC1A9C013E389151` | deleted by the cleanup above; key destroyed 2026-12-04 |
| `…20261203T151024Z` | `7B577AF42ED535D6` | still in R2, still unreadable |
| `…20261204T203408Z` | `7B577AF42ED535D6` | still in R2, still unreadable |

No recovery path exists for any of them: the private halves were deleted in the 2026-12-04 rotation,
no export of them exists in `~/inventory-ai-backups/gpg-keys`, and the owner-confirmed custody covers
`E8990DA9…` only. The two that remain will be deleted by the age policy on 2026-12-10 and 2026-12-11.

## 3. The encryption key

```text
[check:backup-key] Backup encryption key E8990DA9908758B5898CA80EC73A87C7B922757C
expires on 2028-12-03T03:20:45.000Z (724 day(s), ok).
[check:backup-key] identity: jaffy <jeffernmalinaoqwe@gmail.com> · created 2026-12-04T03:20:45.000Z
```

The run log for the same day says `encrypt : e8990da9908758b5898ca80ec73a87c7b922757c`, and the
archive header names its encryption subkey `81439C6B25DA07BD`, whose primary is `E8990DA9…`.

## 4. The second keyring

`%APPDATA%\gnupg\private-keys-v1.d` holds `A361C627…` and `05F35C09…` — the same two keygrips as
`~/.gnupg` (the junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`). Both files are
`protected-private-key` with the same creation stamp `20261204T032045`; the copies are 9 bytes larger,
so the protection encoding differs. It is the same key pair, not a second key. See
[`../../backup/key-custody.md`](../../backup/key-custody.md) §7.

## 5. Dependencies

| Package | Was | Now | Where |
| --- | --- | --- | --- |
| `websocket-driver` | 0.7.5 | **0.8.3** | server and mobile |
| `cross-spawn` | 7.0.6 | **7.1.2** | server and mobile |
| `glob` | 14.0.2 | **14.0.9** | server and mobile |
| `minimatch` | 11.0.5 | **11.0.12** | server and mobile |
| `node-forge` | 1.4.3 | **1.4.4** | mobile |

`ws` stays at 8.22.0: the advisory covers `>=8.0.0 <8.23.0`, and the 7.5.13 copies under Metro are a
different range. Forcing 8.23.0 across both would move a 7.x consumer to a new major version, so that
one waits for the Dependabot branch that bumps each range in place.

Server unit suite after the bumps: **2488 tests, 2402 pass, 0 fail, 86 skipped** (the DB-required
suites). Mobile `tsc --noEmit`: clean.

# Security change note — 2026-12-07

Per the project's security-change rule (`CLAUDE.md` §6.10), every security configuration change gets
a dated note: what changed, which account or service was affected, when it happened, and how it was
verified. No credential value, token, client secret or refresh token appears here, by design.

> **This note closes the Drive fallback recorded in
> [`SECURITY_CHANGE_2026-11-27.md`](SECURITY_CHANGE_2026-11-27.md) §9.** That section kept the old
> `gdrive` remote and its token "as the fallback until the owner revokes the old grant as a separate,
> confirmed action". The owner asked for that removal on 2026-12-07.

## 1. What was still live

Google Drive stopped being a backup destination on **2026-11-30**; R2 has been the only destination
since. The credentials were never removed, so two OAuth grants were still live on the owner's machine:

| Where | Credential | State before |
| --- | --- | --- |
| `%APPDATA%\rclone\rclone.conf`, remote `[gdrive]` | refresh token for **rclone's shared Google client** (no client id or secret stored locally) | live, scope `drive.file` |
| `%APPDATA%\rclone\rclone.conf`, remote `[gdrive2]` | refresh token plus its own client id/secret for the `rclone backup` Desktop client in project `inventoryai-backup-drive` | live, scope `drive.file` |
| `C:\Users\jeffe\.backup-secrets\rclone-client.json` | the `gdrive2` client id/secret | present |

Nothing else held Drive material. `server/.env` and `server/.env.example` define no `RCLONE_DRIVE_*`
variable, `.github/workflows/backup-daily.yml` references no Drive remote, and `gh secret list` shows
no Drive secret — `RCLONE_DRIVE_TOKEN` was already gone before this change.

## 2. What was done

1. **Both refresh tokens revoked** at `https://oauth2.googleapis.com/revoke`, HTTP 200 for each.
2. **Verified after revocation:** the `[gdrive2]` refresh attempt returns `invalid_grant`, and
   `rclone lsd gdrive:` and `rclone lsd gdrive2:` both fail with `invalid_grant` / "couldn't fetch
   token". A 200 from the revoke endpoint alone was not accepted as proof.
3. **Both remotes deleted** (`rclone config delete gdrive`, then `gdrive2`); `rclone listremotes` is
   now empty and `rclone.conf` has no sections.
4. **`C:\Users\jeffe\.backup-secrets\rclone-client.json` deleted.** The other two files in that folder
   (`healthchecks-ping-url`, `restore-drill-ping-url`) are untouched.

## 3. What remains, and whose step it is

The OAuth client `rclone backup` (Desktop app) still exists in project `inventoryai-backup-drive`.
That project was created under **Backup 1** (`watermelonfreebuff98171@gmail.com`), and the Primary —
the only account signed in to this machine's browser — is denied access to it ("You need additional
access", `resourcemanager.projects.get` missing, observed 2026-12-07). Deleting the client therefore
needs a Backup 1 sign-in, which is an owner step, so it is left pending rather than attempted.

With both refresh tokens revoked, the client cannot reach Drive without a fresh consent from a signed-in
user, so the residual exposure is a client id/secret pair that grants nothing on its own. Deleting the
client, or retiring the project with it, is the remaining tidy-up.

Revocation removes access, not files. The two `InventoryAI-Backups` folders — the old empty one created
by rclone's shared client, and the one `gdrive2` used — stay in the Drive account until deleted there.

## 4. Rollback

None is wanted. Drive is retired, nothing in the repo, `.env`, CI or the scheduled workflow carries a
Drive credential, and the drill and daily backup both write to R2. Restoring the destination would mean
a new OAuth consent — exactly what this change removed.

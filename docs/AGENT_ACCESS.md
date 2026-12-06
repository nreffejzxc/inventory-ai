# Agent service access

What the agent can check on its own, where each credential lives, and the one command that proves it.
This is the permanent record of the service authentications below; when a credential moves or is
rotated, this file and the matrix date change with it.

**The rule, in three lines.** Credentials never enter chat, a commit, a log or a shell argument. The
server keys live in `server/.env` (untracked) and the CLIs keep their own sessions in the operating
system keyring; the agent uses them, never copies them. MFA codes and backup codes are entered by the
owner only, and are never handled by the agent.

## 1. The one command

```bash
cd server
npm run access:check
```

It makes one read-only call per service and prints a status line — never a key, token, password,
connection string or account email. It is safe to paste its output into an issue.

| Exit | Meaning |
| --- | --- |
| `0` | every configured service answered and the two environments agree on variable names |
| `1` | a configured service failed, or the local and Render variable **names** differ |
| `2` | nothing was configured to check |

The script is `scripts/check-agent-access.mjs`. Each check is deliberately the cheapest read the
service offers: OpenRouter reads the key's own metadata (spends nothing), Brevo reads the account
(sends nothing), Firebase asks Google for a token (no Firebase user, no quota), MongoDB pings the
database.

## 2. The matrix

Status recorded **2026-12-06**. Every service with a credential answers; healthchecks.io is recorded
through `gh secret list` and Gmail stays presence-only (§4). The Render env-name row was re-verified
read-only on this date — 40 variable names, values never read.

| Service | Used for | Credential lives in | Verification | Status |
| --- | --- | --- | --- | --- |
| GitHub | Repository, pull requests, Actions, releases | `gh` CLI session (OS keyring) | `gh auth status` | OK — `nreffejzxc` |
| Render | Production API, deploy status, logs, environment | `render` CLI session (OS keyring); `RENDER_API_KEY` for the variable-name comparison | `render whoami` | OK |
| Render env names | Name drift between `server/.env` and the production service | `RENDER_API_KEY` in `server/.env` (the CLI has no env-var command) | `GET /v1/services/{id}/env-vars`, names only | OK — read-only key answers; 40 names read 2026-12-06, no value read |
| Cloudflare / R2 | Backup archive storage, offsite retention, bucket inventory | `RCLONE_CONFIG_R2_*` in `server/.env` — token **`inventoryai-inventory-ro`** (Object Read only, bucket `inventoryai-backups`) for local inventory and backup-tool reads; GitHub Actions secrets **`BACKUP_R2_*`** — separate token **`inventoryai-backup-r2-v2`** (Object Read & Write) for the scheduled writer, never mounted on or exposed to the public API service | `rclone lsf <remote>:inventoryai-backups/backups` (listing only); `rclone cat` of a `.sha256` sidecar | OK — both tokens verified in the Cloudflare dashboard 2026-12-06; the read-only token listed 24 objects and read a 114-byte sidecar; Actions secrets last updated 2026-11-29 08:16; Render carries no R2 credential |
| Expo / EAS | Android builds, OTA update channels | `eas` CLI session (OS keyring) | `eas whoami` | OK — `jeffernqwe` |
| MongoDB Atlas | Database reads, index and readiness checks | `MONGODB_URI`, `MONGODB_DB_NAME` in `server/.env` | read-only `ping` | OK |
| OpenRouter | AI assistant provider, model catalogue, spend | `OPENROUTER_API_KEY` in `server/.env` | `GET /api/v1/key` | OK — paid credits |
| Brevo | Transactional mail, deliverability | `BREVO_API_KEY` in `server/.env` | `GET /v3/account` | OK — free plan |
| Firebase | Sign-in, identities, email verification | `FIREBASE_SERVICE_ACCOUNT_JSON` in `server/.env` | RS256 token exchange; also `npm run verify:firebase` | OK — `inventoryai-d0d20` |
| UptimeRobot | Uptime monitors and alert contacts | `UPTIMEROBOT_API_KEY` in `server/.env` | `getMonitors` (get methods only) | OK — read-only key, 3 monitors |
| healthchecks.io | Backup dead-man switch — the runner pings it after a verified archive | GitHub Actions secret **`BACKUP_HEARTBEAT_URL`**; no local credential and no API key | `gh secret list` (name and update time only) | Check configured — `Inventory AI — daily encrypted DB backup`, 24 h period, 6 h grace, email to the Gmail account; both notifications reported `Delivered` on 2026-11-28. Secret **set 2026-11-28** from `C:/Users/jeffe/.backup-secrets/healthchecks-ping-url`; a real wrapper run then logged `heartbeat: heartbeat delivered (HTTP 200)` and the check read `up`. A `backup-daily` dispatch from `main` (2026-11-28) logged `heartbeat: heartbeat delivered (HTTP 200)` from the runner, and its ping flipped the check `down ➔ up` from the runner's address after a deliberate `/fail`; the schedule inherits the same configuration |
| Gmail (monitoring) | Reading alert and audit mailboxes | `GMAIL_*` variables in `server/.env` | presence only — see §4 | **Not configured** |

### The Render environment-variable name comparison

The command also compares the **names** configured on the production Render service with the names in
`server/.env`, because a name set in one place and not the other is how a deployment quietly runs on a
default. It prints one extra line:

```text
Render env names    OK    32 names match between server/.env and ai-inventory
Render env names    DRIFT 34 local / 30 on ai-inventory — local-only: JWT_EXPIRES_IN, ROLE_TEST_PASSWORD; Render-only: NODE_VERSION
Render env names    SKIP  RENDER_API_KEY is not set — add a Render API key to server/.env to compare variable names
```

`DRIFT` exits 1, like a failed check, so a script notices. `SKIP` is not a pass: it means the comparison
did not run. The Render CLI (v2.28) has no environment-variable command, so this uses
`GET /v1/services/{id}/env-vars` with `RENDER_API_KEY`; the service is `RENDER_SERVICE_ID` when set,
otherwise the CLI's own list narrowed to this repository. **Values never enter the program**: the names
are parsed at the `=` locally, and the API response is mapped to `envVar.key` on the line it is read, so
no later line can print or compare a value. A refused key reports its HTTP status and nothing else.

## 3. Adding a credential

Every key goes into `server/.env` on this machine, never into a message. A value pasted into chat is
treated as compromised and must be rotated.

| Service | What to do | What to use |
| --- | --- | --- |
| GitHub | `gh auth login` (already done) | Scopes `repo`, `workflow`, `read:org` |
| Render | `render login` (already done) | — |
| Render env names | Add `RENDER_API_KEY=<read access key>` to `server/.env` | Account Settings → API Keys on Render. The key is read-only in effect here: the check only lists names and never reads a value. `RENDER_SERVICE_ID` optionally pins the service instead of resolving it from the CLI's service list |
| Expo / EAS | `eas login` (already done) | — |
| MongoDB Atlas | Already in `server/.env` | Prefer a database user with `read` on the project's databases; the app's own user stays for application writes |
| OpenRouter | Already in `server/.env` | A key named for this purpose with a credit limit at `openrouter.ai/keys` |
| Brevo | Already in `server/.env` | Brevo v3 keys are account-wide, so treat it as full access |
| Firebase | Already in `server/.env`; see `FIREBASE_CREDENTIAL_RUNBOOK.md` | The existing Admin service account |
| UptimeRobot | Add `UPTIMEROBOT_API_KEY=<read-only monitor key>` to `server/.env` | A **read-only** API key from the UptimeRobot account's API settings. A read-only key may call only the `get*` methods: `getMonitors` answers `stat: ok`, while `getAccountDetails` answers `not_authorized` for the same valid key. A `not_authorized` reply therefore means the method is wrong, not the credential. |
| Gmail | Add one pair per mailbox (below) to `server/.env` | An app password, which requires 2-step verification and IMAP enabled |

Gmail variables, one numbered pair per monitoring mailbox:

```
GMAIL_MONITOR_1_USER=<address>
GMAIL_MONITOR_1_APP_PASSWORD=<app password>
```

An app password grants full mailbox access to any local process, so add these only for mailboxes that
exist for monitoring — not for the owner's personal mail. The agent reads them to check that an alert
arrived; it never sends from them.

## 4. What each service authorizes

Within a task the owner has already requested, an `OK` line above means the agent may inspect status,
logs, configuration, indexes, deploys, monitors and quota directly instead of asking the owner to look.
It does not authorize the two things §6.9 keeps with the owner:

- **MFA and credential custody** — enrollment, codes, and the decision to rotate or revoke. A rotation
  is performed by the owner; afterwards the agent re-runs the check to prove the new value works.
- **Destructive or irreversible actions** — deleting a database, bucket, account or mailbox, changing
  billing, force-pushing, or deploying to production. These are stated with their exact target and
  confirmed immediately beforehand, whatever the credential allows.

Gmail's `SKIP`/presence-only line is intentional: a mailbox has no read-only credential, so the check
can record that one exists but must not sign in, fetch a message or print the address.

## 5. Standing workflow

**The dashboard is the default route, not the API.** Settings — environment variables, permissions,
plans, domains, alert contacts — are inspected and changed through the service's own authenticated
dashboard in the local browser, and an API or CLI call is the instrument for verification, history or
where no UI exists. A read-only API key (Render's answers `403` on write) is a reason to open the
dashboard, never a reason to stop or to ask for another credential. The binding rule, including the
secret-handling and sign-in limits, is `../CLAUDE.md` §6.12.

1. **After any credential change** — a rotation, a new project, a revoked key — run
   `cd server && npm run access:check`. A service that fails there is the cause, not a guess.
2. **Before blaming a service** for a failing check or deploy, run the same command; on `OK`, the
   problem is in the project, not the credential.
3. **This document is reviewed every 90 days** (row in `docs/README.md` §2). A review re-runs the
   command, updates the matrix date and status column, and records any service whose credential moved.

Related: `FIREBASE_CREDENTIAL_RUNBOOK.md` (the one credential with its own runbook),
`MONITORING.md` (health endpoints and alerting), `../CLAUDE.md` §6.9 (the delegation itself).

## 6. Google account structure — binding (established 2026-11-28)

The owner fixed exactly one authorized Google identity for Inventory AI sign-in and browser
authentication: `jeffernmalinaoqwe@gmail.com`. The binding rule — the sign-in picker, the prohibitions
and the owner-only steps — is `../CLAUDE.md` §6.11; this section records only which account each
service uses.

### 6.1 The identities

| Identity | Address | What it is for |
| --- | --- | --- |
| **Primary (sign-in)** | `jeffernmalinaoqwe@gmail.com` | Every Google sign-in, every **Continue with Google**, every account-picker choice, and the default owner of the Google Cloud projects behind the services below |
| Inventory AI Owner | `cucumberfreebuff17286@gmail.com` | Google-side ownership and recovery identity |
| Inventory AI Backup 1 | `watermelonfreebuff98171@gmail.com` | Owner/recovery identity, second |
| Inventory AI Backup 2 | `potatofreebuff23976@gmail.com` | Owner/recovery identity, third |

### 6.2 Which account is used for what

| Service / integration | Google account | State |
| --- | --- | --- |
| Google Drive offsite archives — rclone OAuth client (`RCLONE_DRIVE_CLIENT_ID` / `_SECRET` / `RCLONE_DRIVE_TOKEN_DEDICATED`) | **Primary** | configured; the owning Google account has **not** been audited yet |
| Firebase project `inventoryai-d0d20` (sign-in, identities) | **Primary** | configured |
| Gmail monitoring mailboxes (`GMAIL_MONITOR_*`) | **Primary** | **not configured** — see §4 |
| healthchecks.io dead-man switch (recipient email) | **Primary** | configured, notifications delivered 2026-11-28 |
| Google Cloud projects behind the Drive client and Firebase | **Primary** as owner; the three project identities as additional owners for recovery | to be recorded as each project is created |
| Cloudflare (if a Google login is used for it) | **Primary** | not configured |
| GitHub · Render · MongoDB Atlas · OpenRouter · Brevo · Expo · UptimeRobot | not Google — their own accounts, listed in §2 | see §2 |

### 6.3 Rules

Authentication itself — the picker, the prohibitions and the owner-only steps — is
`../CLAUDE.md` §6.11. This section keeps only what the per-service table must add:

1. **The three project identities own and recover; they never sign in.** Add one as an owner, a
   shared recipient or a recovery contact where a distinct identity is genuinely useful, and name it
   in the report.
2. **Backup key material is never linked to a Google account.** The backup private key and passphrase
   stay on the owner's machine (`Desktop\Inventory-AI-Backup-Keys`); no Drive share, mailbox or Cloud
   project may hold them, and no project identity may be given access to them.
3. **One known discrepancy to resolve, not to paper over:** the Expo/EAS CLI session authenticates as
   `jeffernqwe` (§2), which is not the authorized address. The owner decides whether that identity is
   renamed, invited or replaced; the agent does not create a second Expo account.

### 6.4 What has actually been verified

The primary address was observed signed in to the browser on this machine on **2026-11-28**
(`myaccount.google.com`, account picker reading `Jeffern Malinao (jeffernmalinaoqwe@gmail.com)`).
The three project identities are recorded as the owner declared them; the agent has not signed in to
them, has not verified that they exist, and holds no credential for any of them.

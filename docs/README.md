# The `docs/` folder

This is the whole documentation set, and it is deliberately small. Five kinds of writing live here:

- **Guides** — written to be *followed*. They say what to type and what you should see.
- **Reference** — written to be *consulted*. They state what the system is and must stay true.
- **Open work** — one register of what is not built yet. Not a queue, not an authority.
- **Records** — written *once*, dated, with evidence. They say what happened. **You never need to read
  them to use or change the project.**
- **Status** — written to be *current*: what was finished, what is blocked, what comes next.

**Style:** short and task-first. State the purpose, the commands, the result and the limits; link to a
roadmap record instead of repeating its history.

---

## 1. Start here — the plain-English guides

[`guides/`](guides/README.md) is a self-contained set for readers with limited technical background.
Terms are explained where they appear, and nothing there contradicts the reference documents.

| Guide | For |
| --- | --- |
| [guides/README.md](guides/README.md) | Which guide do I need? |
| [1-run-on-your-laptop.md](guides/1-run-on-your-laptop.md) | Starting the backend and the app, and proving they work |
| [2-run-on-your-phone.md](guides/2-run-on-your-phone.md) | Getting the app onto a real Android phone and mirroring it over USB |
| [4-test-accounts-and-mock-data.md](guides/4-test-accounts-and-mock-data.md) | Which accounts exist, what data each holds, what the sample data contains |
| [5-words-explained.md](guides/5-words-explained.md) | Glossary, A–Z |
| [6-scripts-and-commands.md](guides/6-scripts-and-commands.md) | Every command that is not about data: start, check, measure, maintain |
| [7-over-the-air-updates.md](guides/7-over-the-air-updates.md) | Publishing an update without a rebuild, and rolling one back |
| [8-play-store-submission.md](guides/8-play-store-submission.md) | Building and submitting the Android release |
| [9-seeding-development.md](guides/9-seeding-development.md) | Putting data into the development database: commands, the database rule, the two phrases, verification |
| [10-seeding-production.md](guides/10-seeding-production.md) | Putting data into the production database: the three phrases, the named tenants, what is refused |
| [11-deleting-development.md](guides/11-deleting-development.md) | Taking data out of the development database: wipes and tenant cleanups |
| [12-deleting-production.md](guides/12-deleting-production.md) | Taking data out of the production database: the same rules, and the space a delete does not free |
| [13-firebase-identities.md](guides/13-firebase-identities.md) | Which commands create logins, and how to delete one without locking an account out |
| [15-wireless-phone-session.md](guides/15-wireless-phone-session.md) | Starting the app and mirroring it over Wi-Fi, including the one-command helper |
| [16-openrouter-models.md](guides/16-openrouter-models.md) | Choosing a free or paid OpenRouter model, setting its reasoning, and proving it works |
| [17-web-search-and-fetch.md](guides/17-web-search-and-fetch.md) | Enabling or disabling OpenRouter web search and web fetch independently |
| [18-ai-assistant-limits.md](guides/18-ai-assistant-limits.md) | Every AI limit, timeout, safeguard, and the verified production values |
| [19-ai-assistant-error-codes.md](guides/19-ai-assistant-error-codes.md) | Every AI error code and the exact Android sentence shown for it |
| [20-local-mongodb-with-docker.md](guides/20-local-mongodb-with-docker.md) | Optional local MongoDB 7 container for database tests and the browser E2E |
| [21-backup-and-restore.md](guides/21-backup-and-restore.md) | The owner's backup guide: what an archive contains, where it lives, how to create, verify, decrypt and restore one, and what to do when production data is lost |

The numbered filenames are stable links. Guides 3 and 14 were consolidated into Guide 2; Guides 9–13
and Guide 6 own the data commands.

### Backup and recovery — owner-facing set

Start at [`backup/README.md`](backup/README.md). It is written for the application owner and separates
what is implemented and verified from what is assumed.

| Document | Answers |
| --- | --- |
| [`backup/README.md`](backup/README.md) | The five-minute overview, status at a glance, important facts and reading order |
| [`backup/architecture.md`](backup/architecture.md) | The complete architecture, every backup step, source references, failure behaviour, and the cloud-runner versus laptop distinction |
| [`backup/gpg-key-management-guide.md`](backup/gpg-key-management-guide.md) | **The only GPG guide**: install, create, key ID and fingerprint, public and private key export, passphrase, encrypt and decrypt, expiry, revoke, recovery on a new machine, and the two GitHub Actions secrets |
| [`backup/gpg-key-rotation.md`](backup/gpg-key-rotation.md) | When the archive key expires, how the console reports it, and the rotation procedure that replaces a key without losing the archives encrypted to it |
| [`backup/gpg-command-reference.md`](backup/gpg-command-reference.md) | The short command reference: key inspection, passphrase checks, encrypt and decrypt probes, and updating the two GitHub secrets with `gh` instead of the web UI |
| [`backup/key-custody.md`](backup/key-custody.md) | Where the private key and passphrase are kept (Bitwarden plus an offline copy), how to create and store the armoured export, and how to prove the copies work |
| [`backup/recovery-runbook.md`](backup/recovery-runbook.md) | Find, download, checksum, decrypt, verify and restore a backup, including the restore guards and the separate-machine requirements |
| [`backup/security-and-limitations.md`](backup/security-and-limitations.md) | Verified facts versus assumptions, DPAPI portability, escrow gaps, owner actions, and outdated statements found elsewhere |

## 2. What the system is — reference

| Document | Answers |
| --- | --- |
| [`../CLAUDE.md`](../CLAUDE.md) | The working contract: architecture rules, security rules, owner authorization, delivery workflow |
| [`SYSTEM_SPECIFICATION.md`](SYSTEM_SPECIFICATION.md) | **The primary source of truth** for behaviour — data, rules, roles, APIs |
| [`AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md`](AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md) | How identity, sessions, verification and recovery are meant to work |
| [`AUTH_SECURITY_MASTER_CHECKLIST.md`](AUTH_SECURITY_MASTER_CHECKLIST.md) | The security invariants (the one invariant register), control status, open decisions and gates |
| [`SECURITY_DEPENDENCY_DECISIONS.md`](SECURITY_DEPENDENCY_DECISIONS.md) | Advisories accepted rather than patched, and when that ends |
| [`SECURITY_CHANGE_2026-11-27.md`](SECURITY_CHANGE_2026-11-27.md) | The dated note for the Atlas database-role reduction, the verified AI paid-spend guard (not yet active in production), the CodeQL triage of 22 alerts, and the first verified encrypted production backup |
| [`SECURITY_CHANGE_2026-12-04.md`](SECURITY_CHANGE_2026-12-04.md) | The dated note for the backup-key rotation: the new fingerprint, the secrets update, the verified decrypt, and the keys that were deleted |
| [`SECURITY_CHANGE_2026-12-24.md`](SECURITY_CHANGE_2026-12-24.md) | The dated note for the dedicated `inventoryai_integrity_runner` Atlas user/custom role, the GitHub `INTEGRITY_MONGODB_URI` secret, and the hosted integrity-audit workflow validation |
| [`SECURITY_CHANGE_2026-12-07.md`](SECURITY_CHANGE_2026-12-07.md) | The dated note for the retired Google Drive credential: the two rclone grants that were still live, their revocation and verification, the local remotes and client file removed, and the OAuth client still owned by Backup 1 |
| [`BACKUP_AND_RECOVERY_OPTIONS.md`](BACKUP_AND_RECOVERY_OPTIONS.md) | Free backup options evaluated, the paid tiers priced, and why M10 is the first tier that actually recovers |
| [`SOURCE_PROTECTION.md`](SOURCE_PROTECTION.md) | What protects the source, what does not, and the public-window caveat |
| [`ACCOUNT_MIGRATION_RUNBOOK.md`](ACCOUNT_MIGRATION_RUNBOOK.md) | The current owner and repository, the paused migration decision, provider anchors, read-only checks and approval gates |
| [`FIREBASE_CREDENTIAL_RUNBOOK.md`](FIREBASE_CREDENTIAL_RUNBOOK.md) | The Firebase Admin credential: where it comes from, how it is stored, verified and rotated |
| [`AGENT_ACCESS.md`](AGENT_ACCESS.md) | Which services the agent can verify alone, where each credential lives, and the one status-only command that proves it |
| [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) | The mobile visual language: tokens, type, primitives, accessibility rules |
| [`DEVELOPING_ON_A_PHYSICAL_DEVICE.md`](DEVELOPING_ON_A_PHYSICAL_DEVICE.md) | The deep phone reference: verified commands, log reading, failure → fix |
| [`INVENTORY_INTEGRITY.md`](INVENTORY_INTEGRITY.md) | The read-only orphan STOCK_IN / unreceipted-PO audit, its scheduled monitor, exit codes and what to do with a finding |
| [`INTEGRITY_RECOVERY.md`](INTEGRITY_RECOVERY.md) | Durable transfer journals and recovery, the unique ledger guard, the recovery lease, PO receive keys, audit-gap monitoring, replay deduplication, the operational runner and remaining risks |
| [`BACKUP_ENCRYPTED_RUNBOOK.md`](BACKUP_ENCRYPTED_RUNBOOK.md) | The encrypted backup: the wrapper around `backup:db`, the GPG host prerequisite, archive/manifest verification, the read-only dry-run and what a checksum does not prove |
| [`RESTORE_DRILL_PLAN.md`](RESTORE_DRILL_PLAN.md) | The automated restore drill (`npm run backup:drill`): archive selection and sidecar check, decryption, restoration into a disposable database, count/index/option verification, production-isolation guards, crash cleanup and the owner approvals it still needs |
| [`AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md`](AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md) | The replayable-audit inventory, the shared `recordAuditOnce` design, key rules and the outbox retention policy |
| [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) | The ISO 4217 contract, read-only legacy audit, human-approved evidence file, bulk resolution, dated ECB rate cache and conversion monitoring |
| [`MONITORING.md`](MONITORING.md) | Health endpoints, the response pulse, AI turn records, alert rules and the incident procedure |
| [`FW_01_BULK_IMPORT_IMPLEMENTATION.md`](FW_01_BULK_IMPORT_IMPLEMENTATION.md) | The CSV catalogue import: API, bounds, receipt-first resume, Discard/expiry/orphan cleanup, opening stock, status route and audit |
| [`BACKLOG.md`](BACKLOG.md) | **The one open-work register** — every unshipped item, grouped, with effort and its original identifier |
| [`../README.md`](../README.md) | The front door: stack, layout, how to run each half, deployment |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md) | The delivery loop: branch, checks, pull request, merge, close-out |
| [`../SECURITY.md`](../SECURITY.md) | Private vulnerability reporting, supported versions, scope and response expectations |

### Platform Operations console

| Document | Answers |
| --- | --- |
| [`platform-console/README.md`](platform-console/README.md) | The console documentation index, reading order, boundaries and maintenance rules |
| [`00 — User guide`](platform-console/00-user-guide.md) | Access, MFA and recovery, administrator accounts, daily operations and security |
| [`01 — Status and accounts`](platform-console/01-status-and-accounts.md) | Feature status, the dated production snapshot, AI monitoring, 5xx semantics and account creation |
| [`02 — Accounts and credentials`](platform-console/02-accounts-and-credentials.md) | Platform and tenant roles, account lifecycle, every credential, storage, rotation, login and recovery |
| [`04 — Production readiness`](platform-console/04-production-readiness.md) | The pre-exposure gates: HTTPS, network isolation, credentials, cookies/CORS, MFA, audit and sign-off |

Console improvements and the remaining security work now live in [`BACKLOG.md`](BACKLOG.md) §6.

### Review cadence

Reference documents are consulted rather than read once, so they are reviewed on a clock.
`node scripts/check-docs.mjs` fails when one is overdue; this table is the only place its date lives.

| Document | Cadence | Last reviewed |
| --- | --- | --- |
| [`../CLAUDE.md`](../CLAUDE.md) | 90 days | 2026-11-26 |
| [`SYSTEM_SPECIFICATION.md`](SYSTEM_SPECIFICATION.md) | 90 days | 2026-11-23 |
| [`AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md`](AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md) | 90 days | 2026-11-07 |
| [`AUTH_SECURITY_MASTER_CHECKLIST.md`](AUTH_SECURITY_MASTER_CHECKLIST.md) | 90 days | 2026-11-07 |
| [`SECURITY_DEPENDENCY_DECISIONS.md`](SECURITY_DEPENDENCY_DECISIONS.md) | 30 days | 2026-12-13 |
| [`SECURITY_CHANGE_2026-11-27.md`](SECURITY_CHANGE_2026-11-27.md) | 90 days | 2026-11-27 |
| [`SECURITY_CHANGE_2026-12-04.md`](SECURITY_CHANGE_2026-12-04.md) | 90 days | 2026-12-04 |
| [`SECURITY_CHANGE_2026-12-24.md`](SECURITY_CHANGE_2026-12-24.md) | 90 days | 2026-12-24 |
| [`SECURITY_CHANGE_2026-12-07.md`](SECURITY_CHANGE_2026-12-07.md) | 90 days | 2026-12-07 |
| [`BACKUP_AND_RECOVERY_OPTIONS.md`](BACKUP_AND_RECOVERY_OPTIONS.md) | 90 days | 2026-11-27 |
| [`SOURCE_PROTECTION.md`](SOURCE_PROTECTION.md) | 90 days | 2026-11-07 |
| [`ACCOUNT_MIGRATION_RUNBOOK.md`](ACCOUNT_MIGRATION_RUNBOOK.md) | 90 days | 2026-11-11 |
| [`FIREBASE_CREDENTIAL_RUNBOOK.md`](FIREBASE_CREDENTIAL_RUNBOOK.md) | 90 days | 2026-11-07 |
| [`AGENT_ACCESS.md`](AGENT_ACCESS.md) | 90 days | 2026-11-26 |
| [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) | 90 days | 2026-11-07 |
| [`DEVELOPING_ON_A_PHYSICAL_DEVICE.md`](DEVELOPING_ON_A_PHYSICAL_DEVICE.md) | 90 days | 2026-11-07 |
| [`INVENTORY_INTEGRITY.md`](INVENTORY_INTEGRITY.md) | 90 days | 2026-11-15 |
| [`INTEGRITY_RECOVERY.md`](INTEGRITY_RECOVERY.md) | 90 days | 2026-11-23 |
| [`BACKUP_ENCRYPTED_RUNBOOK.md`](BACKUP_ENCRYPTED_RUNBOOK.md) | 90 days | 2026-11-26 |
| [`RESTORE_DRILL_PLAN.md`](RESTORE_DRILL_PLAN.md) | 90 days | 2026-12-06 |
| [`AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md`](AUDIT_DEDUPLICATION_DESIGN_2026-11-23.md) | 90 days | 2026-11-23 |
| [`PRODUCT_CURRENCY.md`](PRODUCT_CURRENCY.md) | 90 days | 2026-11-20 |
| [`MONITORING.md`](MONITORING.md) | 90 days | 2026-11-19 |
| [`FW_01_BULK_IMPORT_IMPLEMENTATION.md`](FW_01_BULK_IMPORT_IMPLEMENTATION.md) | 90 days | 2026-11-23 |
| [`BACKLOG.md`](BACKLOG.md) | 90 days | 2026-11-26 |
| [`platform-console/README.md`](platform-console/README.md) | 90 days | 2026-11-19 |
| [`00 — User guide`](platform-console/00-user-guide.md) | 90 days | 2026-11-19 |
| [`01 — Status and accounts`](platform-console/01-status-and-accounts.md) | 90 days | 2026-11-19 |
| [`02 — Accounts and credentials`](platform-console/02-accounts-and-credentials.md) | 90 days | 2026-11-18 |
| [`04 — Production readiness`](platform-console/04-production-readiness.md) | 90 days | 2026-11-19 |
| [`../README.md`](../README.md) | 90 days | 2026-11-09 |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md) | 90 days | 2026-11-19 |
| [`../SECURITY.md`](../SECURITY.md) | 90 days | 2026-11-19 |

A review updates the date; a change that materially rewrites a document counts as its review.
`SECURITY_DEPENDENCY_DECISIONS.md` is the one tighter row because advisories move weekly.

## 3. What happened — records

Written once and then left alone, because their value is that they still say what was true on the
date they were written. **Read them for an audit, not for orientation.**

| Document | Records |
| --- | --- |
| [`DEVELOPMENT_ROADMAP.md`](DEVELOPMENT_ROADMAP.md) | Every increment in order, each named `§27…`, with its evidence and measurements. Find one by number; `CLAUDE.md` §7 indexes the identifiers |
| [`AI_ASSISTANT_AUDIT_2026-11-20.md`](AI_ASSISTANT_AUDIT_2026-11-20.md) | The dated assistant audit: every read-only tool, the feature matrix, the defects fixed, the live selection result and the remaining boundaries |
| [`superpowers/specs/2026-09-18-firebase-auth-design.md`](superpowers/specs/2026-09-18-firebase-auth-design.md) | The Firebase identity design authority (§14 / §14A / §14B) |
| [`superpowers/specs/2026-10-20-password-reset-otp-design.md`](superpowers/specs/2026-10-20-password-reset-otp-design.md) | The decided password-recovery design: an in-app six-digit code, and why the Firebase email template could not be used |
| [`superpowers/specs/2026-11-16-platform-admin-architecture.md`](superpowers/specs/2026-11-16-platform-admin-architecture.md) | The Platform Operations architecture: separate administrator identity, console, MFA and audit plane |
| [`superpowers/plans/`](superpowers/plans/2026-09-11-phase-18c-core-list-screens.md) | Three dated plans: two kept as provenance by the security checklist §8 (protected paths) and the Platform Operations security plan |
| [`evidence/`](evidence/) | Device runs, scale measurements and captured output still referenced by a record |

## 4. Where we are now — status

| Document | Answers |
| --- | --- |
| [`DEVELOPMENT_LOG.md`](DEVELOPMENT_LOG.md) | What the latest sessions finished and verified, what is blocked, what is next, and the resource budgets (EAS builds, OTA, CI minutes) |
| [`AI_ASSISTANT_IMPROVEMENT_ROADMAP.md`](AI_ASSISTANT_IMPROVEMENT_ROADMAP.md) | The permanent eight-item assistant roadmap: what exists, what is missing, the delivery order and the release gates |

The log is newest-first and is updated at the end of a development session. It does not replace the
roadmap: the roadmap records what shipped, with measurements; the log records what is true today. When
they disagree, the roadmap's newest record is the evidence and the log is corrected in a new entry.

---

## Keeping this map true

A change should update the document that owns the question, not every document that mentions it:

| You changed | Update |
| --- | --- |
| A rule, API, data shape or user-visible behaviour | `SYSTEM_SPECIFICATION.md`, and the guide a reader follows for that task |
| A command, script or CI job | Guide 6, plus the task guide that uses it |
| The phone workflow | Guides 2 and 15; `DEVELOPING_ON_A_PHYSICAL_DEVICE.md` only for depth they do not carry |
| Authentication design, a session or recovery rule | `AUTHENTICATION_AND_USER_VERIFICATION_TARGET_ARCHITECTURE.md` |
| A security invariant, control status, decision or gate | `AUTH_SECURITY_MASTER_CHECKLIST.md` |
| A credential, key or provider secret | `FIREBASE_CREDENTIAL_RUNBOOK.md` |
| A release, OTA or store step | Guides 7 and 8 |
| A decision with a trade-off | a dated `DEVELOPMENT_ROADMAP.md` record; `CLAUDE.md` only if it binds future work |
| Anything finished, blocked or next | `DEVELOPMENT_LOG.md`, in the same session |
| Work that is planned but not built | `BACKLOG.md` — add a row, never a new document |

The test for an edit: could a reader acting on this document be misled? If yes, fix it now. Delete a
section when another document answers its question better; keep the **why** even when the code makes
the **how** obvious.

## Two rules before you edit here

1. **Five paths are protected and must not be edited**: `mobile/eas.json`,
   `server/src/services/ai/providers/http.ts`, `server/test/phase06-ai-wire.test.mjs` and two dated
   plans under `superpowers/plans/`. The list, with its git blob hashes, is in
   [`AUTH_SECURITY_MASTER_CHECKLIST.md`](AUTH_SECURITY_MASTER_CHECKLIST.md) §8. **The check is
   manual** — no script verifies them — so re-check them yourself before and after meaningful work.
2. **Dated records are append-only.** When reality changes, add a new entry; do not rewrite an old
   measurement. A later entry saying "superseded, see §27X" preserves the history; editing the
   earlier text destroys it. The guides, the reference documents and this map are ordinary prose and
   should be reworded whenever they stop being clear.

## The maintenance loop

`node scripts/check-docs.mjs` is the map guard. It fails when a top-level `docs/*.md` page, a guide or
a console page is not linked here, when a map link points at a missing file, when an invariant row is
declared outside the one register, or when a living reference document is past its cadence. It runs in
the required `server` CI job before dependencies are installed. `node scripts/check-repo-state.mjs`
and the branch/check/merge loop are in [`../CONTRIBUTING.md`](../CONTRIBUTING.md).

## Reading rule

Start with [`../README.md`](../README.md) for the shape of the system and the guides for a task. When a
record and the code disagree, the code and the specification win, and the old record is corrected by a
new entry rather than by editing it.

# Monitoring and alerting follow-ups — 2026-11-24

**Status:** Brainstorm and ranking only. Nothing below was implemented in this pass. The clean
branch carries the audit-alert slice, the seven-index readiness gate and the read-only monitoring
commands; these are the next decisions that would make that work trustworthy in production.

**Ranking rule.** Value is risk reduced or operator time saved; effort is the smallest honest
implementation slice; gate names the approval or external dependency that must exist first.

## Ranked list

| # | Improvement | Why it matters | Effort | Gate |
| --- | --- | --- | --- | --- |
| 1 | **Controlled live alert drill** | The dispatcher, state and ledger are tested with a fake transport, but no evidence yet shows a real Brevo acceptance reaching an inbox. A single owner-approved drill closes the last confidence gap. | Small: existing `test-audit-alert.mjs --send --confirm=...` against one owner address; record acceptance, not inbox delivery. | Owner approval to send one test email. |
| 2 | **Security-alert evaluator** | Platform audit events exist, but no delivery path evaluates break-glass resets, administrator changes, failed logins or MFA bursts. The plan is written; the risk is unaddressed. | Medium: one read-only evaluator, one template, reuse the tested state/ledger; no new vendor. | Approve recipients, thresholds and minimum severity. |
| 3 | **Deploy-order and rollback proof** | Production still serves `fe646c1`; the repository has the seven-index gate. Deploying code before indexes (or vice versa) is the exact failure the readiness gate now detects. A documented canary + `/ready` + SHA check makes the order repeatable. | Small: runbook and one staged deploy with the existing verifier; no new code. | Commit/push/deploy approval and a maintenance window. |
| 4 | **Alert-fatigue review after real traffic** | Six-hour repeats and P3 email fan-out are reasonable defaults, but there is no measured alert volume. Without a review, the first noisy week teaches operators to ignore the channel. | Small: read `audit_alert_deliveries` and `audit_alert_state` after two weeks; tune repeat/min severity. | Production alert traffic. |
| 5 | **Low-credit notification** | `check:brevo` is read-only and now has an unregistered daily wrapper, but a failure only reaches a local log and Task Scheduler result. A zero balance is exactly when email alerts cannot be sent. | Medium: route the check result through the existing alert dispatcher or a GitHub issue fallback. | Decide channel and approve one controlled failure test. |
| 6 | **UptimeRobot account audit and second contact** | The repository documents three monitors, but their contact list, current state and second independent contact are external and unverified. A monitor with one unreachable contact is not a watch. | Small: account review, screenshot/export evidence, test notification. | Owner access to the UptimeRobot account. |
| 7 | **Scheduled restore verification** | Backup and restore commands and a disposable drill exist, but no freshness signal proves the last backup restores. This is the highest-consequence unmonitored failure after availability. | Medium: scheduled `backup:db`, restore into a disposable database, compare counts/ledger, record a heartbeat. | Backup storage and a maintenance window; no production restore. |
| 8 | **CI gate for the clean branch** | The alert slice now has focused tests, but a future refactor can drop the scheduler call or the seven-index spec without a PR check. A clean-branch CI job (typecheck, focused tests, `check:extensions`, `check:specifiers`) makes the slice reviewable. | Small: one workflow job using the existing commands; no deployment. | CI change approval. |
| 9 | **Platform-audit retention and export** | `platform_audit_events` is append-only and has no TTL, but no retention policy or export proof exists. Compliance and incident review need one. | Medium: documented retention, export command, restore/readback check. | Records-retention decision. |
| 10 | **Alert acknowledgement ledger** | Email cannot observe acknowledgement; the current fan-out is deliberately redundant. A small operator acknowledgement route (console or signed link) would distinguish “sent” from “seen” without pretending email is a pager. | Medium: new state/route, audit event, no change to delivery semantics. | Product decision; security review of the link. |
| 11 | **Split audit-intent and import-recovery work from the alert slice** | The clean slice still needs audit-health support models; the broader uncommitted audit-intent/import work is the main reason the branch is hard to review. One focused branch per concern keeps the alert path deployable. | Small: branch/PR separation and a dependency diagram; no code behavior change. | Engineering workflow decision. |
| 12 | **AI spend anomaly alert** | `check:monitoring` reports provider cost, but no threshold or delivery exists. A coding error or loop can spend without an operator seeing it until the next manual read. | Small: daily budget env + evaluator on existing metrics; delivery via the alert path. | Budget value and recipient approval. |
| 13 | **Mobile crash/error telemetry** | The server can be healthy while the Android/iOS client crashes; there is no crash signal. This is a larger product investment, but it closes a real blind spot. | Large: SDK choice, privacy review, consent, backend intake. | Mobile release plan and privacy decision. |
| 14 | **Secret-rotation calendar** | Brevo, Render, Firebase and GitHub credentials have documented ownership but no scheduled rotation proof. The Brevo authorized-IP result is explicitly “not proven.” | Small: calendar + read-only verification commands; no secret in the repository. | Owner schedule. |

## New ideas from the project history

These are not repeats of the existing roadmap; each comes from a failure mode this repository has
already seen.

1. **Deployment-drift alarm, not just a deploy verifier.** The project has served an older commit
   while the repository looked healthy. The existing post-deploy verifier is push/manual; make the
   expected SHA a scheduled read-only comparison and alert on drift, not only on a merge.
2. **Scheduler-heartbeat metric.** Two serving instances and a five-minute timer can both look
   healthy while no alert pass runs. Publish the last successful `runAuditAlertPass` time and
   `action` in `/api/health` (aggregate only) so “no alert” is distinguishable from “no evaluation.”
3. **Alert ledger reconciliation canary.** A crash between provider acceptance and ledger write is
   the documented at-least-once boundary. A canary that compares provider message ids with the
   ledger on a schedule would quantify duplicates instead of leaving the boundary theoretical.
4. **Index-name drift check.** Readiness accepts key/shape, but a database with a conflicting
   same-name/different-key index can still confuse an operator. A read-only report that names
   conflicts separately from missing indexes would make rollout failures self-explanatory.
5. **Brevo IP-proof procedure.** The check says `NOT PROVEN`; a documented temporary
   allowlist/deny test (with a controlled key) would turn that into evidence without weakening the
   production key.
6. **Triage-to-owner handoff.** `triage:audit-outbox` and `triage:integrity` are read-only, but the
   owner still has to run them. A weekly digest of counts and oldest ages (no tenant ids) would make
   the existing evidence actionable without a new pager.

## Recommended next three

1. Controlled live alert drill (small, closes the delivery-evidence gap).
2. Security-alert evaluator (medium, closes the platform-security delivery gap).
3. Deploy-order and rollback proof (small, unlocks the already-built readiness and alert work).

Do not implement any of these without the gate named above. In particular, no test email, no
scheduled task, no deployment and no production change is authorized by this document.

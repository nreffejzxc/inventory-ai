# Follow-up roadmap — beyond the monitoring list

**Status:** Planning only. Nothing in this document is implemented, deployed, scheduled or enabled.

**Relationship to the previous list.** `docs/MONITORING_ALERT_FOLLOWUPS_2026-11-24.md` already ranks
14 monitoring/alerting items and six additional ideas. This document does **not** repeat them. It
adds improvements drawn from the rest of the project history: recovery, deployment, test
reproducibility, backup, email deliverability and supply-chain work.

**Ranking rule.** Priority is the recommended order, not a severity label. Impact is the risk or
operator time reduced. Effort is the smallest honest slice (S = days, M = one to two weeks, L =
multi-week or cross-team).

## Ranked additions

| # | Improvement | Priority | Impact | Effort | Why it belongs here | First step |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Recovery-pass watchdog and per-job deadline** | P0 | High | M | Alerts are now independent, but a stuck transfer/claim/movement recovery can still hold the integrity lease indefinitely and leave work unprocessed. The scheduler renews its ten-minute lease every ~3 min, so “lease held” can look healthy forever. | Add a deadline around each reaper, record duration/outcome, and abort/flag a pass that exceeds it. Test with a never-resolving reaper and a slow one. |
| 2 | **Alert-ledger retention and privacy cleanup** | P1 | High | S | `audit_alert_deliveries` has no TTL; every event and recipient persists. It contains hashed recipient keys, roles, provider ids and error codes, not addresses, but it is still unbounded operational data. | Define a retention period, add a bounded cleanup command/index, and prove it never deletes a PENDING/SENDING/FAILED row that is still actionable. |
| 3 | **Brevo delivery-event webhook** | P1 | High | M | `ACCEPTED` is provider acceptance, not inbox delivery; `confirmedAt` is never set. Bounces, blocks and spam complaints are invisible. | Decide whether Brevo webhooks are available on the current plan; if yes, add a signed, bounded event endpoint that only updates the existing ledger. |
| 4 | **Email authentication and deliverability proof** | P1 | High | S | Alerting is only as good as the mailbox path. SPF, DKIM and DMARC for the sending domain, plus a real inbox test, are not part of the repository evidence. | Read-only DNS/provider audit; record the exact records and one approved delivery test. No credential in the repository. |
| 5 | **One-command disposable DB test harness** | P1 | Medium | S | This review found the full suite cannot run from a clean checkout without an external MongoDB and the CI `JWT_SECRET`. That is an environment-contract gap, not a code failure. | Add a documented, dependency-isolated local runner (or Compose profile) and a preflight that names every required test variable before the suite starts. |
| 6 | **Cache-control hardening for health probes** | P1 | Medium | S | `/ready` and `/live` are gates; a proxy or browser cache returning an old `200` would hide a current failure. `/integrity` already sends `no-store`. | Add explicit `Cache-Control: no-store` to the health responses and pin it in the route tests. |
| 7 | **Deployment configuration fingerprint** | P2 | Medium | M | The commit SHA is observable, but the effective non-secret configuration (provider names, alert roles present, test/production posture) is not. A deploy can serve the right SHA with the wrong alert routing. | Publish a sanitized config fingerprint/version at boot or on an authenticated operator surface; never publish values or addresses. |
| 8 | **Index-build observability and lock guard** | P2 | Medium | M | `createIndex` can be slow or blocked; the rollout reports only before/after. An operator cannot tell “still building” from “failed” during a maintenance window. | Record start/end/duration and the named index in the rollout output; add a bounded progress/timeout message and a test for a stalled build. |
| 9 | **Old-code compatibility check for additive indexes** | P2 | Medium | S | The rollback runbook says additive indexes are safe for the old code; that is reasoned, not proven against the previous SHA. | Run the previous server image/code against a disposable database with all seven indexes and exercise the critical reads/writes. |
| 10 | **Runbook command contract test** | P2 | Medium | S | Runbooks drift silently. This review already found a missing production confirmation phrase and an imprecise output string. | A docs/CLI test that checks every command and expected phrase against `--help`, the scripts’ output constants and the health route. |
| 11 | **Backup encryption and key custody review** | P2 | High | M | Restore drills prove recoverability, but not who can read the backup at rest or how the key is rotated. | Inventory the backup path, encryption-at-rest and key owner; add a read-only check that a restore requires the approved key. |
| 12 | **SBOM and supply-chain artifact** | P2 | High | M | Dependency review covers PRs, but there is no per-release inventory of server/mobile packages or build provenance. | Generate an SBOM in CI for each release, retain it with the deploy record, and document the verification step. |
| 13 | **Mobile OTA/runtime compatibility monitor** | P3 | Medium | M | The project has already shipped OTA updates and hit runtime/version mismatches; the server can be healthy while an old binary cannot load the current bundle. | Emit the runtime/app version in release evidence and add a read-only check that the published bundle targets the declared runtime. |
| 14 | **Full-suite sharding/runtime budget** | P3 | Low | M | The suite is now ~3.5 minutes locally with a disposable DB, but DB-backed CI still has a wide wall-clock and cancellation surface. | Measure per-file duration, split the slowest DB files, and set an explicit budget before changing concurrency. |

## Top five, in order

1. **Recovery-pass watchdog** — the remaining “looks alive but is stuck” failure in the new
   independent-scheduler design.
2. **Alert-ledger retention** — the alert path now has durable history, and it needs a lifecycle.
3. **Brevo webhook** — turns “accepted” into observable delivery/bounce state.
4. **Email authentication proof** — a mail alert that lands in spam is not an alert.
5. **Disposable DB harness** — makes the evidence in this branch reproducible by the next operator.

## Deliberately not added

- No new pager/SaaS dependency; the existing email plus optional GitHub fallback is the boundary.
- No auto-remediation, auto-disable, tenant-data access or AI write path.
- No second alert database or new recipient list; reuse the existing roles and ledger.
- No production data deletion in any retention or cleanup design; retention applies to operational
  alert rows only and needs its own approval.

## Dependencies and gates

| Item | Gate |
| --- | --- |
| Recovery watchdog | Approve a deadline policy and whether a timed-out reaper may be retried in the same pass. |
| Alert-ledger retention | Confirm retention period and that FAILED rows are never removed while actionable. |
| Brevo webhook | Confirm Brevo plan/feature and approve a signed endpoint. |
| Email authentication | Owner access to DNS/provider settings; no secret in the repository. |
| Test harness | Decide whether the runner is Compose, a documented external Mongo, or an optional dev dependency. |
| Health cache headers | Low-risk code change; still needs the normal branch/review gate. |
| Config fingerprint | Security review of exactly which non-secret fields are published. |
| Index observability | Approval to change rollout output and any timeout behavior. |
| Old-code compatibility | A previous SHA/image and a disposable database. |
| Runbook contract | Docs/CI ownership. |
| Backup key review | Owner confirmation of the backup provider and key custody. |
| SBOM | CI/release owner and artifact retention location. |
| OTA monitor | Mobile release owner. |
| Suite budget | CI owner. |

## Recommended sequence

**Now:** recovery watchdog (#1), ledger retention (#2), health cache headers (#6), disposable DB
harness (#5).

**After the first alert deployment:** Brevo webhook (#3), email authentication (#4), runbook
contract (#10), old-code compatibility (#9).

**Quarterly:** config fingerprint (#7), index observability (#8), backup key review (#11), SBOM
(#12), OTA monitor (#13), suite budget (#14).

Do not start any item without its gate. This document authorizes no deployment, email, production
configuration change or data deletion.

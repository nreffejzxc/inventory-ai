# Audit recovery and operations — ranked follow-up work (2026-11-25)

**Status:** LR-01 (schema-derived coverage) and LR-02 (repair-backlog observability/alerting) were
implemented on 2026-11-25 and recorded in §27LO; LR-03 and LR-04 remain unimplemented, as do LR-05
through LR-12. The earlier planning session and the ledger repair scan are recorded in §27LM. The
five current items are rechecked with code references and test methods in
[`AUDIT_RECOVERY_FOLLOWUPS_2026-11-25.md`](AUDIT_RECOVERY_FOLLOWUPS_2026-11-25.md); that document is
planning only. No production read, deployment, account or credential change is included.

**How this ranking was made.** The candidates come from the audit-recovery review, the durability
follow-ups, the current outbox/lease code, the development index result and the failure modes found
while implementing the direct-ledger repair. They are ordered by expected risk reduction per unit of
effort, with free/local verification preferred. A lower rank is not a rejection; it is later work.

| Rank | ID | Follow-up | Why it matters now | Effort | Depends on |
| --- | --- | --- | --- | --- | --- |
| 1 | LR-01 | **Schema-derived audit coverage matrix** | The repair scan closed one known gap, but a future mutation can still ship with no expected audit or wrong dedupe key. A model/action matrix plus a must-fail guard finds that before production. | M | None |
| 2 | LR-02 | **Repair backlog observability and alerting** | The scan now repairs direct audits, but a permanently failing row only appears in a log. Expose scanned/repaired/confirmed/failed counts, oldest marked row age and a threshold alert through the existing audit-health snapshot. | S/M | §27LM counters |
| 3 | LR-03 | **Direct-ledger crash-injection boundaries** | The crash harness covers import, movement hand-off, PO receipt and audit-in-flight. Add direct-ledger boundaries: before insert, after insert before confirmation, after confirmation before the marker write; prove exactly one audit in each case. | M | Existing harness |
| 4 | LR-04 | **Read-only index preflight in the deployment path** | The development apply proved the command works, but a deploy can still start against a missing or wrong index until `/ready` fails. Run the read-only preflight before release and block on a non-ready result; never auto-apply. | S/M | `migrate:required-indexes` |
| 5 | LR-05 | **Orphan-index audit and reviewed cleanup** | The test database retained the removed `ledger_audit_repair` shape under its old name, which forced the new index to be named `ledger_direct_audit_repair`. Report non-required/orphan indexes with their keys and let an operator drop only reviewed ones. | S | None |
| 6 | LR-06 | **Outbox delivery SLO and paging policy** | Current health is counts/oldest age per process. Add a durable P95/P99 delivery-latency signal, duplicate-key rate, FAILED backlog owner and a named escalation path so a slow dependency is visible before a day of retries. | M | AUDIT-HEALTH / §27LM |
| 7 | LR-07 | **Unified audit hand-off contract** | Most producers use `enqueueAndDeliverAudit`, but direct, intent and repair paths still differ. One documented contract (producer, key, marker, repair function) makes new mutations harder to get wrong and simplifies the coverage guard in LR-01. | M/L | LR-01 |
| 8 | LR-08 | **Owner-approved safe replay command** | `triage:audit-outbox` is read-only. A separate dry-run-first command could retry one FAILED row or one reviewed repair batch with an operator reason and audit trail, instead of requiring ad-hoc scripts. | M | Runbook, LR-02 |
| 9 | LR-09 | **Recovery scheduler metrics and lease timeline** | Per-reaper `completed`/`timed_out`/`failed`, lease owner changes and pass duration are currently log lines. Persist a bounded timeline so a slow or repeatedly timed-out reaper is measurable, not inferred. | M | §27LK/§27LM |
| 10 | LR-10 | **Two-host lease and fencing drill** | The lease and guarded writes are unit-tested, but a real two-process run with a forced takeover, a stale heartbeat and a reaper that wakes after losing the lease would prove the operational claim end to end. | M | Local two-process harness |
| 11 | LR-11 | **Audit retention and tamper evidence** | `AuditLog` is append-only in code but mutable at the database level, and the outbox has a 30-day TTL. Decide whether V1 needs an export/hash-chain or a documented accepted risk before a compliance request arrives. | L | Owner decision |
| 12 | LR-12 | **Backup/restore coverage for the new audit surfaces** | The disposable restore drill already rebuilds core documents; add `audit_outbox`, `audit_alert_deliveries` and the ledger repair markers to its expected counts and index verification. | S/M | Restore harness |

**Recommended sequence.** LR-01 and LR-02 first (they make the new repair path observable and keep it
from silently regressing), then LR-03 and LR-04 (proof and deployment safety), then LR-05 and LR-06
(operational hygiene). LR-07 through LR-12 need an owner decision or a larger slice and should not be
bundled into the audit-recovery close-out.

**Explicitly not recommended now.** Replacing the outbox with a managed queue, adding multi-document
transactions at the movement boundary, or introducing change-stream consumers. The review in
`AUDIT_RECOVERY_REVIEW_2026-11-25.md` §7 records why the current durable-outbox/confirmation design
remains the better fit for this single-replica deployment.

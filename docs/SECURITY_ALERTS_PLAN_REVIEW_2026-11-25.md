# Security-alert plan challenge — 2026-11-25

**Verdict: ADJUST.** Keep the architecture; fix the threshold ladder and the bounded query before
implementation. Nothing in this review was implemented, enabled, deployed or emailed.

Reviewed document: `docs/SECURITY_ALERTS_PLAN_2026-11-24.md` (implementation-ready plan, §1–§10).
Reviewed code: `server/src/services/auditAlert.service.ts`, `auditAlertState.service.ts`,
`auditAlertScheduler.service.ts`, `server/src/constants/platformAudit.ts`,
`server/src/models/platformAuditLog.model.ts`.

## What is right and should be kept

1. **A separate timer, not a step inside integrity recovery.** Recovery and alerts have different
   failure modes. A pass that holds the integrity lease must never delay a P1 notification. KEEP.
2. **The durable dispatcher lease is the cross-instance boundary.** The security pass reuses it with
   a separate state document (`_id: "security-alert"`), so two instances cannot both email and the
   audit state is untouched. KEEP.
3. **The existing recipient roles and Brevo boundary.** No second list, no new vendor, shared-inbox
   dedupe by recipient key. KEEP.
4. **The 15-minute read-only window.** A read-only evaluator over `platform_audit_events` is the
   right shape, and `{ action: 1, createdAt: -1 }` already exists. KEEP.
5. **Fail-closed on an unreadable window.** Returning `severity: null` plus `notChecked` rather than
   under-counting is correct. KEEP the principle; see the cap finding below for the mechanism.
6. **Disabled-first rollout.** Deploy disabled, log-only, controlled P2, then enable. KEEP.
7. **The random transition event key, not a 15-minute bucket.** Bucketing the key would defeat the
   six-hour repeat. The plan already says this; KEEP and pin it with a test.

## Findings that require an adjustment

### 1. The 5,000-row cap can blind the detector exactly during a flood — ADJUST

§3.1 reads the newest `SECURITY_EVENT_MAX + 1` rows and returns `NOT CHECKED` when the window holds
more than 5,000 events. A password-spray, MFA flood or denial burst is precisely the traffic that
exceeds 5,000 rows in 15 minutes, so the highest-volume attack produces no email at all. The cap is
fail-closed but it is also an attacker-controlled mute switch.

Use a grouped count instead of moving rows:

```ts
PlatformAuditLog.aggregate([
  { $match: { action: { $in: SECURITY_EVENT_ACTIONS }, createdAt: { $gte: windowStart, $lte: now } } },
  { $group: { _id: { action: '$action', outcome: '$outcome' }, count: { $sum: 1 } } },
])
  .option({ maxTimeMS: 2_000 })
```

The output is at most one row per action/outcome pair (tens of rows), so no cap is needed to bound
memory. Keep a short `maxTimeMS` and return `notChecked` on a timeout. If the row-fetch design is
kept, replace the cap with a per-condition `countDocuments` at threshold + 1; never let volume alone
suppress the alert.

### 2. P2 denies every `platform.access.denied`, so the P3 ladder is unreachable — ADJUST

§3.2 lists `platform.access.denied` under P2 with no count, then lists the same action under P3 at
`>= 1`. The P2 rule wins, so one denial is P2 and the P3 rule can only ever apply to
`gate_denied` 3–19. Make the ladder monotonic:

| Action | P3 | P2 |
| --- | --- | --- |
| `platform.access.denied` | ≥ 1 | ≥ 20 |
| `platform.access.gate_denied` | ≥ 3 | ≥ 20 |

P1 stays reserved for the three lifecycle actions. This also matches the existing
`check:monitoring` thresholds (5 login failures, 5 MFA failures, 20 denials) instead of inventing a
second, contradictory scale.

### 3. MFA failures have no count threshold — ADJUST

§3.2 gives login failures `>= 10` and WebAuthn failures `>= 5`, but lists `platform.mfa.failed` and
`platform.mfa.recovery_code_failed` with no count. A single mistyped TOTP therefore emails P2. That
is the most common user error in the console and would train the owner to ignore the channel. Require
`>= 5` in the window for the MFA group, consistent with WebAuthn and with the read-only monitoring
command.

### 4. `platform.webauthn.key_removed` at P1 is too broad — ADJUST

Removing a key is a normal lifecycle action (lost phone, replacement device). It is high-risk only
when it is unexpected, for example followed by a login from a new factor or combined with an admin
change. Keep `platform.admin.break_glass_reset` and `platform.admin.deleted` at P1. Move
`platform.webauthn.key_removed` to P2, and let a future correlation rule promote it.

### 5. The shared dispatcher extraction is feasible, but it must be a byte-compatible refactor — KEEP

`dispatchAuditAlert` is a single ~300-line state machine, and `createMongoAuditAlertStore` hardcodes
`AUDIT_ALERT_STATE_ID`. The plan's extraction is the right one: parameterize `stateId`, keep the
`(eventKey, recipientKey)` ledger key, and leave the audit wrapper behaviour unchanged. The risk is
not design, it is regression: extract it in its own commit, run the full audit-alert and scheduler
suites before adding security code, and add a before/after dispatch matrix for the actions:
disabled, test-process, busy, none, below-minimum, suppressed, no-recipients, sent, recovery-sent,
failed, state-error.

### 6. The timer factory should be generic, not a second copy — KEEP with one adjustment

`startAuditAlertScheduler` currently hardcodes the audit return type and the boot line. Extract a
generic `startAlertScheduler<T>({ label, runPass, intervalMs, initialDelayMs, logger })` and keep
two thin wrappers. Preserve the unref'd timers, the single-flight guard and the stop path. A second
copy of the scheduler would be the likeliest place for the security timer to drift.

### 7. Configuration validation needs one more refusal — ADJUST

`SECURITY_ALERT_ENABLED=true` with no usable recipient is not "log-only"; it is a misconfiguration
that silently disables the channel. Refuse it by name at boot (naming the variable, never an
address), and keep `SECURITY_ALERT_MIN_SEVERITY` limited to `P1|P2|P3` with `P2` as the default.
P1 must always pass the minimum filter.

## What would make this SCRAP

Only two outcomes justify discarding the plan: (a) `platform_audit_events` cannot answer the grouped
count within the 2 s budget at production volume, or (b) the owner does not want platform-plane
security email as a channel at all. Neither is established today: the index exists, the collection is
small, and the existing alert path already proves Brevo delivery to the configured roles.

## Recommended amendments before implementation

1. Replace the 5,001-row read with the grouped count and a 2 s `maxTimeMS`.
2. Make the denial ladder monotonic (table above).
3. Require `>= 5` MFA failures.
4. Move `webauthn.key_removed` to P2.
5. Add the enabled-with-no-recipient configuration refusal.
6. Add tests for: 5,000+ events still alert; one denial is P3 not P2; 20 denials are P2; four MFA
   failures are quiet and five alert; `key_removed` is P2; a severity escalation sends immediately
   while an unchanged condition stays suppressed.

Until these are amended, the plan is **not** implementation-ready. No code, configuration, email,
deployment or production state was changed by this review.

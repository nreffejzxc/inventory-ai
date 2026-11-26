# Security-alert implementation plan — 2026-11-25

**Status:** Implementation-ready plan only. No evaluator, dispatcher, configuration, test email,
scheduled task, deployment or production change was made in this pass. The 2026-11-24 proposal is
superseded by this revision.

**Scope:** the platform plane only — administrator lifecycle, platform login/MFA/WebAuthn failures,
and platform access denials recorded in `platform_audit_events`. Tenant authentication failures are
**out of scope** because they are not stored in a durable security aggregate.

## 1. Decision

Implement a read-only security evaluator on a **separate five-minute timer**, independent of both
integrity recovery and the audit-outbox alert pass. Reuse:

- the existing Brevo mail boundary;
- the existing recipient roles (`AUDIT_ALERT_OWNER_EMAIL`, `AUDIT_ALERT_BACKUP_1_EMAIL`,
  `AUDIT_ALERT_BACKUP_2_EMAIL`);
- the tested durable lease/retry/ledger primitives, with a **separate state document**
  (`_id: "security-alert"`) and `security-` event-key prefix;
- the same independent timer factory used by the audit-alert pass, with a distinct label and pass.

Start **disabled** (`SECURITY_ALERT_ENABLED=false`) and log-only. Email only after the rollout gates
in §9.

## 2. Prerequisites and non-goals

Prerequisites:

- the clean alert/monitoring slice is deployed or its code is the base for this work;
- the audit-alert tests remain green after the generic dispatcher extraction in §5;
- owner approval of thresholds, recipient roles, minimum severity and whether GitHub is wanted.

Non-goals: no correlation engine, no auto-disable/auto-block, no tenant data, no IP/address/body
delivery, no GitHub token in the Render service, no new mail provider.

### 2.1 Implementation surface

| File | Change |
| --- | --- |
| `server/src/services/securityAlert.service.ts` | New bounded query, closed action set, group counts and pure evaluator. |
| `server/src/services/securityAlertDelivery.service.ts` | New wrapper over the extracted transition; builds the security body and passes the security state/store. |
| `server/src/services/mail/templates/securityAlert.ts` | New subject/body template with the closed-field contract. |
| `server/src/services/auditAlert.service.ts` | Extract the transition; audit wrapper behavior unchanged. |
| `server/src/services/auditAlertState.service.ts` | Add the `stateId` option, defaulting to `audit-alert`; no schema migration. |
| `server/src/models/auditAlertState.model.ts` | No new collection; the existing singleton document accepts `_id: "security-alert"`. |
| `server/src/services/auditAlertScheduler.service.ts` | Extract the shared timer factory; keep the audit wrapper and add a security wrapper. |
| `server/src/config/startup.ts` | Start and stop the second timer with the existing lifecycle. |
| `server/src/config` / `.env.example` | Add the three `SECURITY_ALERT_*` settings; no new recipient list. |
| `server/test/SECURITY-ALERTS*.test.mjs` | Pure, DB, dispatcher and scheduler tests below. |

The `{ action: 1, createdAt: -1 }` index already exists, so this plan needs no new production
index. The state document is created lazily on the first claimed pass.

## 3. Event query

### 3.1 Bounded read

One read per pass, no writes:

```ts
const windowStart = new Date(now.getTime() - 15 * 60_000);
const rows = await PlatformAuditLog.find({
  action: { $in: SECURITY_EVENT_ACTIONS },
  createdAt: { $gte: windowStart, $lte: now },
})
  .select({ _id: 0, action: 1, outcome: 1, createdAt: 1 })
  .sort({ createdAt: -1 })
  .limit(SECURITY_EVENT_MAX + 1)
  .lean();
if (rows.length > SECURITY_EVENT_MAX) {
  // NOT CHECKED: do not under-count and do not email.
}
```

- `SECURITY_EVENT_MAX = 5000`.
- The `{ action: 1, createdAt: -1 }` index serves the filter.
- No `actorEmail`, `actorAdminId`, `ip`, `userAgent`, `metadata`, `route` or `requestId` is selected.
- No `update*`, `delete*`, `findOneAndUpdate` or aggregation `$out`/`$merge` is allowed. The model
  already rejects those operations; the service must not use raw collection access.

### 3.2 Closed action set

```text
P1: platform.admin.break_glass_reset
    platform.admin.deleted
    platform.webauthn.key_removed

P2 lifecycle: platform.admin.created
              platform.admin.status_changed
P2 login:     platform.login.failed          >= 10 in 15m
P2 MFA:       platform.mfa.failed
              platform.mfa.recovery_code_failed
              platform.webauthn.login_failed >= 5 in 15m
P2 denial:    platform.access.denied
              platform.access.gate_denied    >= 20 in 15m

P3 denial:    platform.access.gate_denied    >= 3 in 15m
              platform.access.denied          >= 1 with outcome DENIED in 15m
```

Counts are summed within each listed group; they are not per-actor and do not require distinct
actors. One actor repeating a failure still crosses the threshold. Normal login, successful MFA,
successful WebAuthn, audit reads, console reads, support-ticket reads and deployment reads never
raise a condition. A successful break-glass reset is still P1: the exceptional action is the point.
Step-up failures (`platform.auth.step_up_failed`) are deliberately outside the initial thresholds;
they are recorded but would add noise until their volume is measured.

### 3.3 Evaluation output

```ts
type SecurityAlertEvaluation = {
  severity: 'P1' | 'P2' | 'P3' | null;
  reasons: string[];
  primaryAction: string | null;
  counts: Record<string, number>;
  window: { from: string; to: string; ms: number };
  notChecked?: { reason: string };
};
```

Only the highest crossed severity is reported, with every reason that supports it. `counts` contains
only action names and integers. `primaryAction` is chosen by a fixed priority (P1 actions first, then
lifecycle, login, MFA, denials) for the subject line.

If the cap is exceeded, return `severity:null` plus `notChecked`; the pass logs one bounded
`[security-alert] NOT CHECKED` line and sends nothing. Do not silently report a lower count.

## 4. Timer and lifecycle

Extract the timer currently in `auditAlertScheduler.service.ts` into a small shared factory:

```ts
startAlertScheduler({
  label: 'Security alerts',
  runPass: runSecurityAlertPass,
  intervalMs: 5 * 60_000,
  initialDelayMs: 30_000,
  logger,
})
```

Requirements:

- separate `AuditAlertSchedulerHandle` for audit and security;
- both timers are unref'd, single-flight and stopped during `startup` shutdown;
- a security evaluator failure cannot prevent the audit pass, and vice versa;
- both start only after a successful database connection and never in a test process;
- boot lines are distinct:
  - `Audit alerts scheduled every 5m; first pass in 30s.`
  - `Security alerts scheduled every 5m; first pass in 30s.`
- no alerts run inside `runIntegrityRecoveryPass()`; recovery timing must not gate notifications.

Do not add a third timer or a cron dependency.

## 5. Shared delivery plumbing

The current audit dispatcher is tightly coupled to `AuditAlertHealthSnapshot` and audit-outbox text.
Make the smallest reusable extraction:

1. `createMongoAuditAlertStore({ stateId = 'audit-alert' })`: parameterize every state query; the
   delivery-ledger key remains `(eventKey, recipientKey)`.
2. Extract `dispatchAlertTransition({ evaluation, config, buildBody, store, eventPrefix, ... })`
   from `dispatchAuditAlert`. Audit keeps its current behavior through a wrapper; security calls the
   same transition with its own config/body.
3. `newEventKey` accepts a validated prefix. Security uses `security-alert:` and
   `security-recovery:`; audit keeps `alert:`/`recovery:`.
4. Keep the provider acceptance/retry/ledger semantics unchanged. Both alert kinds share the
   delivery ledger but have separate state documents.
5. Reset/retry behavior, six-attempt ladder and per-recipient partial retry are inherited, not
   reimplemented.

Do **not** put the 15-minute bucket in the ledger event key. A bucket would create a new event every
15 minutes and defeat the six-hour repeat. The bucket is diagnostic text only; the transition's
random event key remains the idempotency key.

## 6. Configuration and recipients

| Variable | Default | Meaning |
| --- | --- | --- |
| `SECURITY_ALERT_ENABLED` | `false` | Master switch. False = evaluate/log only, no email. |
| `SECURITY_ALERT_MIN_SEVERITY` | `P2` | P1/P2/P3; P1 always passes. |
| `SECURITY_ALERT_REPEAT_MS` | `21600000` | Six-hour unchanged-condition repeat. |
| `AUDIT_ALERT_OWNER_EMAIL` | — | Existing accountable owner. |
| `AUDIT_ALERT_BACKUP_1_EMAIL` | — | Existing primary backup. |
| `AUDIT_ALERT_BACKUP_2_EMAIL` | — | Existing secondary backup. |

- Validate every address with the existing `validate.ts` helper; name a malformed variable, never
  its value.
- One message per unique inbox; shared inboxes receive one copy.
- No new secret and no hardcoded address.
- `securityAlertConfigurationLine()` names roles and settings only.

## 7. Message contract

Subject:

```text
[Inventory AI][P1] Security alert — platform.admin.break_glass_reset
```

Body may contain: severity, UTC window, action names, counts, outcome, primary action, condition
key, and a fixed instruction to open the Platform Audit view.

Must not contain: email addresses, actor ids, tenant ids, IP addresses, user agents, request ids,
tokens, TOTP/WebAuthn material, request bodies, stack traces or provider responses. A source guard
must prove the template and evaluator do not include the forbidden fields.

## 8. Tests

### Pure/unit

- Threshold matrix at every boundary: 9/10 failed logins, 4/5 MFA failures, 19/20 denials, 2/3 gate
  denials, one denied access, and every P1 action.
- A normal login, successful MFA, successful WebAuthn, audit/console read and deployment read never
  alert.
- Highest-severity-only and reason aggregation.
- 5,000 events evaluated; 5,001 returns `NOT CHECKED` and sends nothing.
- Query projection source guard: no `actorEmail`, `ip`, `metadata`, `userAgent`, `requestId`.
- Source guard: no update/delete/`$out`/`$merge` in the evaluator.
- Template: no address/IP/tenant/token; subject uses only a closed action.
- Config: disabled default, invalid values fall back safely, no address in the config line.

### Dispatcher

- One message per unique recipient, shared inbox deduplicated.
- First condition sends; unchanged pass suppresses; six-hour repeat sends.
- Severity change sends immediately; retry ladder and partial-recipient retry inherited.
- Recovery sends once on the first quiet pass, then stays quiet.
- Audit and security state IDs are isolated; concurrent passes use separate leases.
- Disabled, no-recipient, test-process and transport-failure paths send nothing unexpectedly.

### Database/integration

- Seed real `PlatformAuditLog` rows and assert exact counts; the append-only hooks still reject
  update/delete.
- Verify a read performs no writes.
- Verify the security state document is `security-alert` and the audit state is untouched.
- Verify the two timer handles start/stop independently and the audit suite remains unchanged.

## 9. Rollout and rollback

1. **Implement and review.** Keep the audit wrapper behavior byte-compatible; run focused alert
   tests, security tests, full DB suite, typecheck and lint. Do not deploy yet.
2. **Deploy disabled.** `SECURITY_ALERT_ENABLED=false`. Verify both timer lines, one bounded
   `[security-alert]` pass log, and zero email.
3. **Controlled P2.** With owner approval, use a synthetic snapshot/test script to send one P2 to the
   owner only. Do not insert fake events into `platform_audit_events`. Record provider acceptance,
   not inbox delivery.
4. **Enable.** Set `SECURITY_ALERT_MIN_SEVERITY=P2` and `SECURITY_ALERT_ENABLED=true`. Record the
   first live delivery. Review volume after one week.
5. **Rollback.** Set `SECURITY_ALERT_ENABLED=false` and restart the configuration. No state or
   ledger rows are deleted. If the generic refactor caused an audit-alert regression, roll back the
   code to the previous deploy; the additive state document is harmless.

Do not use the controlled P2 to test arbitrary recipients. Do not enable P3 email until the owner
has reviewed the P2 volume.

## 10. Approval gates

1. Approve this threshold/recipient/minimum-severity plan.
2. Approve the generic dispatcher extraction and separate timer after code review.
3. Approve the disabled deployment.
4. Approve the controlled P2 send and its recipient.
5. Approve enabling production email.
6. Decide whether the optional P1 GitHub fallback is wanted. If yes, it is a separate scheduling-host
   CLI, not a Render credential.

Until each gate is explicitly approved, no code is deployed, no email is sent and no security state
is enabled.

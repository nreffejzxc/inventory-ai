# Brevo credit-check schedule — 2026-11-24

**Status:** Prepared, **not activated**. The wrapper and registration script exist; no scheduled task
was registered, no check was run by a schedule, and no email was sent. Activation needs the owner's
explicit approval in section 5.

**Purpose.** Catch a zero or near-zero Brevo email-credit balance before an audit or security alert
cannot be delivered. The check is read-only: two `GET` requests (account and senders), no send, no
write, no key or address printed.

## 1. What runs

```text
server/scripts/check-brevo.mjs
  GET /v3/account   -> authentication + email credit plan
  GET /v3/senders   -> MAIL_FROM exists and is ACTIVE
  exit 0            -> OK: auth, active sender and positive credits
  exit 1            -> FAILED: rejected key, missing/inactive sender, or zero credits
  exit 2            -> NOT VERIFIED: missing config, unreachable, or unusable response
```

The command never sends mail, never creates a sender, never rotates a key and never prints the key,
sender address or upstream body. A `200` does **not** prove the host's public IP is on Brevo's
authorized list while IP blocking is inactive; the output says `NOT PROVEN` for that reason.

## 2. Schedule

**Recommended: daily at 08:00 local**, after the existing 07:30 inventory-integrity audit. Daily is
appropriate because a zero balance blocks every alert channel that uses Brevo. A weekly run leaves
up to seven days of blindness.

| Setting | Value |
| --- | --- |
| Task name | `InventoryAI Brevo Credit Check` |
| Trigger | Daily, 08:00 local |
| Run while user signed in | Yes (current-user task, same limitation as the existing monitors) |
| Laptop awake and online | Required |
| Execution limit | 10 minutes |
| Multiple instances | `IgnoreNew` |
| Missed start | `StartWhenAvailable` |
| History | `%LOCALAPPDATA%\InventoryAI\brevo-check\history.log` |

The task runs only while this Windows user is signed in. It is a local check, not a hosted pager. If
the laptop is asleep at 08:00, `StartWhenAvailable` runs it when the machine wakes, but a day with no
run has no result.

## 3. Wrapper

`scripts/run-brevo-check.ps1`:

- changes to `server/` so the normal `.env` loading applies;
- runs `node scripts/check-brevo.mjs` (no `npm` shim, so PowerShell execution policy cannot block it);
- appends one ISO timestamp, the exit code and the already-safe output to the history log;
- prints the same output and exits with the check's code;
- never reads, prints or copies an environment value itself.

`scripts/register-brevo-check-scheduler.ps1` registers only the task above; it does not start it,
run the check, or change any Brevo setting.

## 4. What a result means

| Exit | Meaning | Operator action |
| --- | --- | --- |
| `0` | Authentication, active sender and positive credits verified. | None. |
| `1` | Brevo rejected the key, `MAIL_FROM` is missing/inactive, or email credits are zero. | Open Brevo, fix the named condition, then run the check by hand. |
| `2` | Configuration is missing, Brevo/network was unreachable, or the response was unusable. | Treat as **not checked**, not as healthy; inspect the connection/configuration. |

A `403` is reported as an API-key **or** authorized-IP refusal. It is not proof that the key is
wrong and not proof that the IP is blocked. The check deliberately does not claim either.

## 5. Activation (requires owner approval)

**Do not run this yet.** The exact activation step is:

```powershell
cd C:\Users\jeffe\inventory-ai
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-brevo-check-scheduler.ps1
```

That command registers the task and prints its first/next run and state. It does not run the check
immediately. After approval, verify without waiting for 08:00:

```powershell
Get-ScheduledTask -TaskName 'InventoryAI Brevo Credit Check' | Format-List State
Get-ScheduledTaskInfo -TaskName 'InventoryAI Brevo Credit Check'
Start-ScheduledTask -TaskName 'InventoryAI Brevo Credit Check'
Get-Content "$env:LOCALAPPDATA\InventoryAI\brevo-check\history.log" -Tail 20
```

`Start-ScheduledTask` is a manual run and is also an activation-time action; it is included for the
approval window, not for this preparation pass.

## 6. What this schedule does not do

- It does not email the owner when credits are low. It records the exit code and log line locally.
  Delivering that failure needs the security/operations alert path in
  `docs/SECURITY_ALERTS_PLAN_2026-11-24.md` or a separate `--notify` change; both need approval.
- It does not prove the authorized-IP list. Only a Brevo account review or a deliberately blocked
  source can do that.
- It does not check whether a message reaches an inbox. Acceptance is not confirmation.
- It does not replace `check:monitoring -- --brevo`, which reports the same Brevo state alongside the
  rest of the production posture.

## 7. Approval record

| Decision | State |
| --- | --- |
| Daily 08:00 schedule | Proposed |
| Wrapper and registration script | Prepared, not run |
| Task registration | **Not performed** |
| First manual run | **Not performed** |
| Low-credit delivery channel | Undecided; separate approval needed |

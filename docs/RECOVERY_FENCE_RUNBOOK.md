# Recovery fence runbook

**Status:** operating runbook, 2026-11-25. Applies to the scheduled integrity-recovery pass
(transfers, PO claims, movement receipts and the six audit-repair/outbox stages) and its single
Mongo-backed lease.

## What a fence is

A recovery pass has two bounded phases:

1. The three recovery reapers run one at a time, each under
   `DEFAULT_RECOVERY_REAPER_TIMEOUT_MS` (default **60 s**).
2. The six audit-repair/outbox stages (movement audits, ledger audits, PO-receive audits, import
   audits, mutation audits and the audit outbox) run under **one shared absolute deadline**,
   `DEFAULT_RECOVERY_AUDIT_REPAIR_TIMEOUT_MS` (default **60 s**), not one timeout each.

On expiry the pass aborts the callback and waits up to `REAPER_ABORT_DRAIN_MS` (**2 seconds**) for
it to settle:

- **`timed_out`** — the callback settled during the drain. Later reapers continue; for an audit
  stage, the remaining audit stages are skipped until the next pass and the lease is released.
- **`abandoned`** — the callback did not settle. The pass **retains the lease**, skips every later
  reaper and audit stage, and returns `skipped: 'reaper-abandoned'` or
  `skipped: 'audit-repair-abandoned'`. This is the fence: the abandoned callback may still write,
  so a later pass must not overlap it.

The default lease TTL is **10 minutes**. A retained lease is not an outage by itself; it is a
deliberate pause for the remaining lease lifetime. It does **not** prove the abandoned callback has
stopped — only that no later pass may start before the lease expires. After expiry a later pass can
take over even if the callback has not stopped; the guarded writes, not the lease, remain the
correctness boundary.

### Two kinds of evidence, one mutex

The lease in `integrity_recovery_leases` is the **durable mutex**. The fence record in
`integrity_recovery_fences` is **explanatory evidence**, not a second lock. A pass writes the fence
record when it retains the lease and includes:

- the abandoned stage name (a reaper name, or one of `movement-audits`, `ledger-audits`,
  `po-receive-audits`, `import-audits`, `mutation-audits`, `audit-outbox`);
- the abandonment timestamp and measured drain duration;
- the lease owner, token and expiry that were retained.

The record survives a process restart and is readable by another serving instance. Audit health
reads the durable record first, so an instance that did **not** own the abandoned pass can report
why recovery is paused. If the durable write failed, the owning process still has process-local
evidence; health reports the source so an operator can tell the two apart.

The record is reconciled before it is trusted. If its copied expiry has already passed it is
historical evidence; otherwise it is compared with the **current** lease:

- **`fenced`** — the same lease token and owner are current, and the lease expiry is in the future.
  Later passes are paused now.
- **`expired`** — the recorded lease expiry has passed. Recovery is no longer blocked; the evidence
  remains until a later pass takes over. This is not an alert. If the same lease is still current and
  has been renewed past the copied expiry, the current lease expiry wins and the state remains
  `fenced`; a different lease does not revive expired evidence.
- **`stale`** — the record still looks unexpired, but a different lease token or owner is now
  current. The record is historical evidence, not a live pause, and must not be read as `clear` or
  as an active fence.
- **`clear`** — no fence evidence is recorded (or a later pass has cleared it after acquiring the
  lease).

A later pass that successfully acquires the lease clears the old record. Clearing and persistence are
both best-effort and bounded by `DEFAULT_RECOVERY_FENCE_WRITE_TIMEOUT_MS` (**2 s**): the operation
gets `maxTimeMS` and the caller races it against the same deadline. A timeout leaves local evidence
(and, for persistence, the retained lease) in place; the scheduler can return, and the next pass sees
the retained lease until it expires. Clearing is scoped to evidence that existed when the pass
started, and persistence refuses to replace newer evidence, so a delayed write cannot erase or move
a fence backwards.

If the delete fails or times out, token reconciliation reports the record as `stale`, not active.

## Recognize it

### Audit health

`readAuditHealth()` and `monitorAuditHealth()` expose `recoveryFence`, plus
`recoveryFenceSource: 'durable' | 'process' | 'none'`:

```json
{
  "state": "fenced",
  "active": true,
  "abandonedReaper": "ledger-audits",
  "abandonedAt": "2026-11-25T12:00:00.000Z",
  "drainMs": 2005,
  "leaseOwner": "<instance id>",
  "leaseExpiresAt": "2026-11-25T12:10:00.000Z",
  "leaseRemainingMs": 594000
}
```

- `state: "fenced"` and `active: true` mean later passes are paused now.
- `state: "expired"` and `active: false` mean the lease no longer blocks a new pass; the evidence
  remains until that pass takes over. It is not an alert.
- `state: "stale"` means another lease is current; the historical record is not a pause. Health
  reports a warning so it is not silently mistaken for `clear`.
- `state: "clear"` means no fence evidence is recorded.
- `abandonedReaper` is the stage name even though the field keeps its historical name.
- `drainMs` is the measured abort-to-fence wait, not the configured constant.
- `leaseOwner` identifies the serving instance, never a tenant or a member.
- `recoveryFenceSource: "durable"` means another instance or a restart can see this evidence.
  `"process"` means only the owning process has it (typically the durable write failed);
  `"none"` means there is no evidence to read.

The health snapshot adds one alert while the fence is active:

```text
Recovery is paused: the ledger-audits reaper was abandoned and its lease is retained by <instance>
until <expiry> (<remaining>ms remaining). No later recovery pass can start until the lease expires.
```

A stale record produces a separate warning that says a different lease is current and recovery is
not paused. An expired record is not alerted.

### Logs

An abandoned reaper logs:

```text
[integrity-recovery] FENCED abandonedReaper=claims drainMs=2005 leaseOwner=<instance>
leaseExpiresAt=2026-11-25T12:10:00.000Z leaseRemainingMs=594000;
no later pass may overlap the abandoned reaper until the lease expires
```

An abandoned audit stage logs the same FENCED line with the stage name, for example
`abandonedReaper=ledger-audits`. A stage that settled after its shared deadline logs
`audit repair batch exhausted its 60000ms shared deadline at <stage>; later audit-repair stages will
run on the next pass` and does **not** retain the lease.

The `[audit-health]` line carries `recoveryFence`, `recoveryFenceSource`, `abandonedReaper`,
`drainMs`, `leaseExpiresAt` and `leaseRemainingMs`, so a monitor can parse the state without relying
on the FENCED line alone.

## What to do

1. **Do not start a second recovery pass and do not delete the lease.** The pause is the safety
   mechanism. A manual `recover:integrity` will report `lease-held` and do nothing.
2. **Read the outcome.** Confirm the stage name, `drainMs`, `leaseOwner`, the expiry and
   `recoveryFenceSource`. A `timed_out` stage releases the lease and does not produce this state.
   Durable evidence is authoritative; if the source is `process`, read it before restarting or
   replacing that instance.
3. **Check the process.** If the owner instance is still running, let the lease expire normally.
   If it was terminated, still wait for expiry; the expired lease is taken over immediately by the
   next pass (the TTL monitor is not required). Do not shorten or delete the lease as an emergency
   action.
4. **Check the work, not just the clock.** Once expiry has passed and a later pass has taken over,
   confirm the abandoned operation's row reached a terminal or attention state and that audit repair
   is converging. Preserve any `REQUIRES_ATTENTION` row as evidence; do not hand-edit stock or the
   ledger.
5. **Escalate** if the fence is still active unexpectedly, the same stage repeatedly abandons,
   durable evidence remains `stale` while recovery looks blocked, or recovery remains paused after
   the expiry plus one scheduled interval. Include only the fields above, the stage name and the
   pass timestamps; do not include tenant ids, ledger ids or audit payloads.

The fence is not a reason to disable recovery or to run a second scheduler. It is the visible,
bounded wait that prevents two processes from writing the same recovery work.

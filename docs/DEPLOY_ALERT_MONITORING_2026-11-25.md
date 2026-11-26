# Deploy and rollback — alert and monitoring slice

**Status:** Prepared procedure only. Nothing in this document was executed against production by the
authoring session. Deployment, index application, configuration changes and test emails each need
explicit owner approval.

**Scope:** the clean `fix/alert-monitoring-clean` slice, including the nine required indexes, the
read-only monitoring commands, and the audit-alert dispatcher plus its independent five-minute timer.
It does not include the broader audit-intent or import-recovery work.

## 0. Preconditions

Record these before changing anything:

| Item | Value to record |
| --- | --- |
| Approved commit | `<new-sha>` |
| Current production commit | `GET /api/health` → `commit` |
| Render deploy ID | `<deploy-id>` |
| Maintenance/change window | `<start–end>` |
| Rollback owner | `<name>` |
| Backup reference | latest `backup:db` artifact or Atlas snapshot |
| Alert recipients approved | owner / backup1 / backup2 (names only in the record) |

Do not continue if:

- the worktree has uncommitted changes outside the approved commit;
- `npm test` has not been run on that commit with a disposable MongoDB;
- the production index report is not `READY` and index application is not separately approved;
- the rollback commit or deploy ID is unknown.

## 1. Verify the disposable test database and suite

Use only a loopback disposable MongoDB. Never point this step at Atlas or production.

```bash
cd server
MONGODB_URI='mongodb://127.0.0.1:<port>/inventoryai_test_db' \
JWT_SECRET='ci-only-test-secret-not-a-real-credential-0123456789' \
npm test
npm run typecheck
npm run lint
```

The `JWT_SECRET` above is the fixed CI test value, not a production credential. It is required
because the suite exercises real auth routes; using a real secret is neither necessary nor allowed.

Required evidence:

- full suite has **0 failed** tests; record total/pass/skip;
- typecheck and lint exit `0`;
- `MONGODB_URI` host is `127.0.0.1`/`localhost`, not a production host.

## 2. Verify indexes before code

This is read-only. It prints the nine targets and exits `0` only when every target is `READY`;
`attention=0` is required. Both commands below need the approved production `MONGODB_URI` in the
shell; do not paste its value into the change record.

```bash
cd server
npm run migrate:required-indexes -- --with-production
```

Expected: `ready=yes changed=0 attention=0`.

On the first run after this change, `businessId_1_dedupeKey_1` (the audit-outbox unique guard) or
`ledger_audit_repair` may be reported `MISSING`. That is the expected pre-apply stop, not a reason
to deploy code; apply them with the approved command below and require a fully ready rerun.

If any index is missing or the wrong shape:

1. Stop the code deployment.
2. Obtain separate approval to apply indexes.
3. Run the duplicate-aware apply. Production apply **also requires the confirmation phrase**:

   ```bash
   REQUIRED_INDEXES_CONFIRM=ENSURE-REQUIRED-INDEXES \
   npm run migrate:required-indexes -- --with-production --apply
   ```

4. Re-run the read-only command and require `ready=yes changed=0 attention=0`.
5. Never delete documents to satisfy a unique index. A duplicate-preflight failure is a stop
   condition, not a reason to bypass the guard.

The old code does not read these additive indexes, so **indexes go before code**; the new
`/api/health/ready` gate fails closed when any of the nine is missing. In particular, do not deploy
the durable audit-recovery code until both `businessId_1_dedupeKey_1` (the unique audit-outbox
guard) and `ledger_audit_repair` are `READY`. If either is missing or wrong-shaped, stop: Mongoose
auto-index is not a deployment gate and a process must not create them after taking traffic.
Compatibility is still verified before relying on a code rollback (see the separate old-code
compatibility follow-up).

## 3. Deploy code

Deploy the approved commit through the normal Render path. Do not run a database migration as part
of this step; the index step above is the only schema-adjacent action, and it was already verified.

Record the resulting deploy ID and commit. If Render reports a failed or unknown deploy, stop and
inspect the deploy receipt/log; do not blindly redeploy a second commit.

## 4. Verify production health

Poll until the new SHA is serving (bounded, for example 10 minutes):

```bash
curl -fsS https://ai-inventory-l1mi.onrender.com/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://ai-inventory-l1mi.onrender.com/api/health/ready
curl -fsS -o /dev/null -w '%{http_code}\n' https://ai-inventory-l1mi.onrender.com/api/health/live
curl -fsS -o /dev/null -w '%{http_code}\n' https://ai-inventory-l1mi.onrender.com/api/health/integrity
```

Required:

- `/api/health` returns `commit=<new-sha>` and `db=connected`;
- `/api/health/ready` returns `200`; it must not be a cached old response;
- `/api/health/live` returns `200`;
- `/api/health/integrity` returns `200` with `fresh: true` (not a stale or `NOT CHECKED` heartbeat);
- no new sustained 5xx burst.

If `/ready` is `503`, read the named index reason. Do **not** roll back the code first if the reason
is a missing index; apply the verified index only with the approval from step 2. If the reason is a
code/boot failure, go to rollback.

Optional read-only monitoring confirmation:

```bash
npm run check:monitoring -- --with-db --with-production
```

This command needs the approved read-only production `MONGODB_URI` in the shell. It must report `indexes : READY` and no unexpected findings. The command can exit `1` for a
finding or `2` for a failure unrelated to indexes (for example no configured mail recipient), so
read the whole report rather than treating a nonzero exit as an index failure. It sends no email, opens no issue and writes nothing.

## 5. Verify the alert scheduler boot

The timer starts only when the process is connected to MongoDB and is not a test process. Verify the
Render boot log contains this line **exactly once per serving instance**:

```text
Audit alerts scheduled every 5m; first pass in 30s.
```

After the first pass (about 30 seconds after boot), a **healthy, connected** pass should contain a
bounded result line:

```text
[audit-alert] scheduled pass action=<none|no-recipients|suppressed|sent|...> severity=<...> accepted=<n> failed=<n>
```

If the health read is unavailable, the pass returns `health-unavailable` and logs the
`[audit-health] could not read ...` error instead of the result line. If the timer was stopped or
the database disconnected, no pass line is expected.

Also verify:

- `[config] audit alerts ...` names roles and settings, never an address;
- the alert timer line is independent of `Integrity recovery scheduled ...`;
- if recovery is slow, the alert result line can still appear; this is the reason for the separate
  timer;
- `GET /api/health` exposes the process-local `auditEmail` counters without an address;
- no test email is sent as part of this verification.

If the timer line is absent:

1. Confirm the process is connected and `NODE_ENV=production`.
2. Check the boot log for `[audit-alert] could not schedule evaluation:`.
3. Roll back the code if it cannot be restored with a configuration-only fix.

If the line appears more than once in one instance, stop and inspect for duplicate boot invocation;
do not send an alert until the duplication is explained.

## 6. Post-deploy watch

For at least 15 minutes:

- watch `/api/health/ready`, `/api/health/live` and `/api/health/integrity`;
- watch the 5xx counter and Render error log;
- confirm no unexpected audit-alert email was sent;
- confirm no duplicate scheduler boot line on a single instance;
- record the new SHA, deploy ID, `/ready` timestamp and scheduler log timestamp.

Then run the controlled alert drill only if separately approved. It is not part of this deployment.

## 7. Rollback

### Trigger

Roll back if any of these persists after a bounded investigation:

- `/ready` is `503` for a code/boot reason, not a named missing index;
- the API cannot boot or the new SHA never becomes healthy;
- sustained 5xx or a broken critical route;
- duplicate alert passes or an unexpected alert storm.

### Order

1. **Stop alert delivery first if it is the problem.** With separate approval, set
   `AUDIT_ALERT_ENABLED=false` in Render and redeploy/restart the configuration. This keeps the
   scheduler running but makes the dispatcher log-only. It does not remove data.
2. **Roll back the code** to the recorded previous deploy/commit. Do not drop indexes.
3. Verify the previous `/api/health`, `/api/health/ready`, `/api/health/live` and
   `/api/health/integrity` behavior.
4. If the old code cannot read an additive index, do not drop it in a hurry: additive indexes are
   compatible with the old code; investigate the actual error.
5. Re-enable alerts only after the rollback is stable and the cause is understood.

### Index rollback

There is no automatic index rollback. The nine indexes are additive and must be applied before this
code. Dropping one is a separate destructive decision requiring explicit approval, a duplicate/data
review and a new migration plan. Never delete production documents to make a rollback easier.

### Data rollback

This slice does not migrate or delete business data. If a data incident occurs, stop and use the
approved backup/restore procedure; do not improvise a restore from this runbook.

## 8. Close-out record

Record all of the following in the deployment log:

- approved commit and deploy ID;
- index report before and after (`ready`, `changed`, `attention`);
- full-suite total/pass/fail/skip and the disposable Mongo host;
- `/api/health` SHA and `db` state;
- `/ready`, `/live` and `/integrity` status codes with timestamps;
- alert scheduler boot line and first-pass result;
- any rollback step, configuration change or incident;
- remaining decision: whether to run the controlled live alert drill.

**Do not mark this deployment complete until the checks above were actually run and their output
recorded.**

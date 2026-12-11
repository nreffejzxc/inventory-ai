# Render deploy filter — why `f24da3d` was skipped, and the fix — 2026-12-11

**Scope.** The docs-only merge `f24da3d` produced no Render deploy, so the deployed API kept serving
`461ff84` and the console's restore card had no drill record to read. This note records what was
measured, the cause, and the configuration change that makes the runtime inputs eligible again.

## What happened

| Evidence | Value |
| --- | --- |
| Merge commit | `f24da3d` — "Docs: put the restore drill records on main (#439)", 2026-12-11T06:49:58Z |
| Files in the commit | `docs/evidence/restore-drill-2026-12-07/*`, `docs/evidence/restore-drill-2026-12-08/*` |
| Newest Render deploy before the fix | `dep-dccpqp6417fc73cne7sg` for `461ff84`, 2026-12-09T18:26:44Z |
| Newest Render event before the fix | `deploy_ended` at 2026-12-09T18:27:46Z |
| Events on 2026-12-11 | none — no `build_started`, no `commit_ignored` |
| Service state | `autoDeploy: yes`, `autoDeployTrigger: commit`, branch `main`, rootDir `server`, not suspended, no build filter |

The previous merge `461ff84` (which changed `server/`) built **13 s** after the merge event, so the
integration and the auto-deploy switch were working. Nothing about the 12-11 push reached a build.

## The cause

Render's monorepo rule, quoted from <https://render.com/docs/monorepo-support>:

> By default, Render automatically deploys your service whenever you push any changes to its linked
> Git branch. If you set a *root directory* for your service, Render only triggers an autodeploy if
> your changes affect files anywhere under that directory.

This service sets rootDir `server`, and `f24da3d` changed only `docs/evidence/**`. No file under
`server/` changed, so Render never created a deploy. That is configured behaviour, not a lost webhook:
the service was not suspended, auto-deploy stayed on, and the filter for "which commits are eligible"
was the root directory alone.

## Why it matters for this application

The deployed API reads two repository paths **outside** `server/` at request time:

| Path | Reader | Console card |
| --- | --- | --- |
| `.github/workflows/backup-daily.yml` | `readWorkflowSchedule()` in `backupSchedule.service.ts` | Schedule (GitHub) |
| `docs/evidence/restore-drill-*/drill-report.json` | `readRestoreEvidence()` in `platformBackups.service.ts` | Restore test |

A docs-only change to either path is therefore a change to what the production console reports, but
the root-directory rule classed it as ineligible.

## The correction

Applied 2026-12-11T07:24:01Z with the authenticated Render CLI:

```bash
render services update srv-dalr6n740ujc73f05kmg \
  --build-filter-path "server/**" \
  --build-filter-path "docs/evidence/**" \
  --build-filter-path ".github/workflows/backup-daily.yml" \
  --confirm
```

Read back from `GET /v1/services/srv-dalr6n740ujc73f05kmg`:

```json
{
  "autoDeploy": "yes",
  "trigger": "commit",
  "branch": "main",
  "rootDir": "server",
  "buildFilter": {
    "ignoredPaths": [],
    "paths": ["server/**", "docs/evidence/**", ".github/workflows/backup-daily.yml"]
  },
  "buildCommand": "npm ci",
  "startCommand": "npm start",
  "healthCheck": "/api/health/ready"
}
```

Every other setting is unchanged. With included paths set, Render deploys only when a changed file
matches one of them, so a `mobile/`-only commit still does not deploy.

## Confirmation

This note is itself the eligible change: the commit that adds it changes a file under
`docs/evidence/`, which now matches the filter. Its Render deploy is the proof that an eligible
docs-only commit triggers a build. The deploy ID, the served commit and the console values are
recorded in the session report.

# R2 retention and why Bucket Lock stays off

This page records the owner-approved retention behaviour and the decision not to enable
Cloudflare R2 Bucket Lock. It is the technical justification the approval asked for, not a
policy proposal.

---

## 1. The retention policy

| Property | Value |
| --- | --- |
| Destination | Cloudflare R2, `inventoryai-backups/backups` — the only automated backup destination |
| Policy | **age**, not a count: everything inside a **7-day window** is kept, everything older is deleted |
| Expected retained set | about **28** archives (four runs a day × seven days) |
| Configured by | `--max-age-days=7` in `.github/workflows/backup-daily.yml` (`BACKUP_RETENTION_MAX_AGE_DAYS` in the environment) |
| Fallback | with no window configured, the count policy 14 daily / 4 weekly / 3 monthly plus the 8 newest (`--recent=8`) applies |
| Reference point | the **newest archive's own timestamp**, not the runner's clock, unless a caller supplies `now` |

Four protections survive every policy:

1. the newest archive is never deleted;
2. the archive this run just created is passed as `protect` and never deleted;
3. a name the planner cannot parse is never deleted (it is reported in `unknown`, not treated
   as safe to remove);
4. if the archive list is empty, or every name is unparseable, nothing is removed.

**Deletion runs last, after proof.** A run uploads the archive, re-downloads it from R2,
compares the SHA-256 with the `.sha256` sidecar, records `offsite: "verified"` — and only then
runs the retention pass. A run that cannot prove the upload fails before any cleanup, so a
broken upload cannot delete the last good copy.

**Every removal attempt is recorded.** `pruneRemote` writes `deletions[]` on the run row
(`{name, status: 'deleted' | 'failed', detail}`), reports only confirmed removals in `removed`
and `pruned`, and a provider refusal is recorded instead of aborting the remaining cleanup.
That evidence is what an investigation reads when a cleanup did not do what it planned.

**Verified where.** The planner, the protections and the remote path are covered by
`server/test/BACKUP-CLOUD.test.mjs`: a 28-archive week is kept whole; one archive outside the
window is the only one removed; an old name that a count bucket still names is removed by the
window; the newest, protected and unparseable names survive; and the remote pass records the
deletion. Those tests ran locally against a temporary directory. **No live R2 deletion has
been observed yet** — the next scheduled run is the first that will exercise it against the
real bucket, and its `deletions[]` list is the proof to read.

No additional service, tier or fee is involved: this is the same bucket and the same rclone
token the backup already uses.

---

## 2. Bucket Lock: assessed, left disabled

**What Bucket Lock does.** R2 bucket lock rules prevent the **deletion and overwriting** of
matching objects for a duration, until a date, or indefinitely. A delete blocked by a lock
fails with HTTP 409 `ObjectLockedByBucketPolicy`, and Cloudflare states that lock rules also
block removal by lifecycle rules. Rules apply to objects already in the bucket when the rule
is enabled, and the strictest matching rule wins.

**Why it conflicts with the approved retention.**

| Lock retention | Effect on the 7-day policy |
| --- | --- |
| longer than 7 days (e.g. 30 or 90) | the run's prune is **refused** for every archive still locked. Retention no longer runs, storage grows with every upload, and the bucket lock quietly becomes the policy instead of the owner's decision |
| exactly 7 days | no protection beyond the retention policy itself, and it turns every boundary case — clock skew, a late delivery, an archive a few minutes inside the window — into a failed delete that must be retried after the lock lapses |
| shorter than 7 days | protects nothing the age window does not already protect; the archive is unlocked long before retention would delete it |
| indefinite | deletion never happens; the opposite of the approved policy |

There is no lock duration that adds protection to a seven-day age policy without also
risking the deletion the owner prioritised. The lock would either duplicate the retention
boundary or block it.

**Decision: Bucket Lock remains disabled.** No lock rule is configured on
`inventoryai-backups`, and none is added by this change. The backup token is bucket-scoped
"Object Read & Write", which does not carry permission to edit bucket configuration; enabling
a lock would require a separate, broader credential — another reason it is not a silent
side-effect of the backup.

**What would change the decision.** A requirement to keep an **immutable** copy (for
compliance or ransomware resistance) for longer than seven days. That is a different retention
budget, not a free addition: it needs storage for the longer period, a separate bucket or
prefix so the seven-day working set can still be pruned, and an explicit owner decision about
the extra cost. Until then, the automatic deletion policy wins.

**Read-only check, if a reader wants to confirm the state:**

```sh
npx wrangler r2 bucket lock list inventoryai-backups
```

This only reads; it changes nothing.

---

## 3. What the owner still controls

- Changing the window: `--max-age-days` in the workflow, or `BACKUP_RETENTION_MAX_AGE_DAYS` in
  the environment. The value must be positive; a typo fails the run instead of silently
  disabling the window.
- Turning the window off restores the count policy (14/4/3 plus `--recent=8`), not unlimited
  retention.
- Any Bucket Lock decision, which needs a broader R2 credential and a retention budget above
  seven days.

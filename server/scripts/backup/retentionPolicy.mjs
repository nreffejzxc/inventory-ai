// The retention policy, in one place.
//
// WHY THIS FILE EXISTS. The age ceiling used to be written in three places: the workflow's
// `--max-age-days=7`, a `RETENTION` constant in the platform service, and a `retention` block in
// the console's own config file that the code silently ignored. Three numbers that must agree and
// nothing that checks them is a policy that drifts. The runner and the console now import this
// module, so the number the console shows is the number the schedule enforces.
//
// WHAT THE POLICY IS. After a verified upload, every archive older than `maxAgeDays` is deleted
// from the destination with its `.sha256` sidecar. Two protections outrank age: the archive the
// run just created, and the newest `recent` archives. The second one is why an archive can outlive
// the window when the schedule stalls — the newest recovery points are never deleted, even when
// they are older than the ceiling.
//
// THE WORKFLOW STILL PASSES THE FLAG. `--max-age-days=7` stays in `.github/workflows/backup-daily.yml`
// on purpose: a scheduled run should state its policy in the file a reader opens first, and the
// runner refuses a bad value rather than reading it as "off". This module is the default and the
// single source the console reports.

/** Archives older than this many days are deleted after a verified upload. */
export const RETENTION_MAX_AGE_DAYS = 7;

/** The newest archives that are kept whatever their age. */
export const RETENTION_RECENT = 8;

/**
 * The policy in one sentence, for the console and the docs.
 *
 * It states the exception as well as the rule: a page that says "7 days" while the newest eight
 * survive at any age is the kind of half-truth this file exists to remove.
 */
export const RETENTION_NOTE =
  `Archives older than ${RETENTION_MAX_AGE_DAYS} days are deleted from the destination after a ` +
  `verified upload. The newest ${RETENTION_RECENT} archives are always kept, even when they are ` +
  'older than the window, so a stalled schedule never deletes the last recovery points.';

export default { RETENTION_MAX_AGE_DAYS, RETENTION_RECENT, RETENTION_NOTE };

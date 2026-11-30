// Which encrypted archives to keep — 14 daily, 4 weekly, 3 monthly.
//
// WHY THIS IS A SEPARATE, PURE MODULE. Retention deletes the only copy of a
// recovery point, so the decision has to be provable without a database, a
// clock or a filesystem: `planRetention` takes archive names and returns
// keep/remove lists. The caller does the deleting. That also means the policy
// can be checked against a synthetic year of names (see the verification in
// docs/BACKUP_ENCRYPTED_RUNBOOK.md) instead of being trusted.
//
// THE BUCKETS UNION, THEY DO NOT SLICE. Each rule independently names the newest
// archive in each of its periods — 14 most recent days, 4 most recent ISO weeks,
// 3 most recent calendar months — and the keep set is their union. A bucket
// therefore never deletes an archive another bucket protects, which is the
// failure that matters here (a weekly copy removed because the daily window had
// moved past it).
//
// THREE THINGS ARE ALWAYS KEPT: the newest archive (even if it fell outside
// every bucket, e.g. a clock jump), anything the caller explicitly protects
// (the archive this run just created), and any name this module cannot parse —
// an unrecognised file is not evidence that it is safe to delete.
//
// AN OPTIONAL AGE WINDOW IS A CEILING, NOT A FOURTH BUCKET. Counts bound how many
// copies each period keeps; they do not bound how OLD a copy may be, so a quiet month
// keeps its monthly bucket indefinitely and a busy one keeps fourteen days. `maxAgeDays`
// says "nothing older than this", and it wins over a bucket: an archive past the window
// is removed even when the monthly rule named it. The three protections above still win
// over the window. It is OFF unless the caller asks for it, so a caller that never
// passes it keeps exactly the policy this module has always applied.

/** Defaults match SECURITY_CHANGE_2026-11-27.md §7. */
export const RETENTION_DEFAULTS = Object.freeze({ daily: 14, weekly: 4, monthly: 3 });

/** `inventoryai_prod_db-20261127T054513Z.tar.gz.gpg` */
const ARCHIVE_NAME = /^(.+)-(\d{8}T\d{6}Z)\.tar\.gz\.gpg$/;

/**
 * Parse an encrypted archive name into its database and UTC timestamp.
 * Returns null for anything that is not exactly this shape — including the
 * `.sha256` sidecar, which travels with its archive rather than being a copy.
 */
export function parseArchiveName(name) {
  const match = ARCHIVE_NAME.exec(String(name ?? ''));
  if (!match) return null;
  const stamp = match[2];
  const iso =
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}` +
    `T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  if (at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z') !== stamp) return null;
  return { name: match[1] + '-' + stamp + '.tar.gz.gpg', database: match[1], stamp, at };
}

function dayKey(date) {
  return date.toISOString().slice(0, 10);
}

function monthKey(date) {
  return date.toISOString().slice(0, 7);
}

/** ISO-8601 week (`2026-W48`), computed on the UTC calendar. */
function weekKey(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function positiveCount(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`retention ${label} must be a positive integer, got ${value}`);
  }
  return value;
}

/** A window in days. Zero is refused rather than read as "off": omit the option instead. */
function positiveAge(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new TypeError(`retention maxAgeDays must be a positive number of days, got ${value}`);
  }
  return parsed;
}

/**
 * The instant an age window is measured from.
 *
 * `now` when the caller supplies one, otherwise the newest archive's own timestamp, so
 * the planner stays a pure function of its names and a test needs no clock. Null when
 * there is neither: an empty directory has nothing to age out.
 */
function referenceDate(now, newest) {
  if (now === undefined && !newest) return null;
  const value = now === undefined ? newest.at : now instanceof Date ? now : new Date(now);
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`retention now must be a parsable date, got ${now}`);
  }
  return value;
}

/**
 * @param {string[]} names archive file names in ONE directory (sidecars are ignored)
 * @param {{daily?: number, weekly?: number, monthly?: number, recent?: number, protect?: string[], maxAgeDays?: number, now?: Date|string|number}} [options]
 * @returns {{keep: string[], remove: string[], buckets: {daily: string[], weekly: string[], monthly: string[]}, unknown: string[], expired: string[]}}
 */
export function planRetention(names, options = {}) {
  const counts = {
    daily: positiveCount(options.daily ?? RETENTION_DEFAULTS.daily, 'daily'),
    weekly: positiveCount(options.weekly ?? RETENTION_DEFAULTS.weekly, 'weekly'),
    monthly: positiveCount(options.monthly ?? RETENTION_DEFAULTS.monthly, 'monthly'),
  };

  const parsed = [];
  const unknown = [];
  for (const name of names ?? []) {
    const entry = parseArchiveName(name);
    if (entry) parsed.push(entry);
    else unknown.push(String(name));
  }

  // Newest first. The timestamp is inside the name, so this does not depend on
  // mtime, which a copy or a sync client rewrites.
  parsed.sort((a, b) => b.at.getTime() - a.at.getTime() || (a.name < b.name ? 1 : -1));

  const buckets = { daily: [], weekly: [], monthly: [] };
  const rules = [
    ['daily', counts.daily, dayKey],
    ['weekly', counts.weekly, weekKey],
    ['monthly', counts.monthly, monthKey],
  ];
  for (const [bucket, limit, keyOf] of rules) {
    const seen = new Set();
    for (const entry of parsed) {
      const key = keyOf(entry.at);
      if (seen.has(key)) continue;
      if (buckets[bucket].length >= limit) break;
      seen.add(key);
      buckets[bucket].push(entry.name);
    }
  }

  // THE NEWEST `recent` ARCHIVES ARE KEPT WHOLE. A six-hourly schedule writes four
  // archives per UTC day, and each bucket keeps only ONE name per day — so without
  // this the 00:00 copy would be deleted by the 06:00 run the moment a newer
  // same-day archive exists. `recent` is the caller saying how many of the newest
  // archives are recovery points in their own right; 0 (the default) is exactly
  // the daily policy this module has always applied.
  const recent = options.recent === undefined ? 0 : Number(options.recent);
  if (!Number.isInteger(recent) || recent < 0) {
    throw new TypeError(`retention recent must be a non-negative integer, got ${options.recent}`);
  }

  // The age window, resolved once: nothing is aged when the caller did not ask for it.
  const maxAgeDays = options.maxAgeDays === undefined ? null : positiveAge(options.maxAgeDays);
  const reference = maxAgeDays === null ? null : referenceDate(options.now, parsed[0] ?? null);

  const protectedNames = new Set(options.protect ?? []);
  // THE THREE PROTECTIONS, KEPT APART FROM THE BUCKETS. The age ceiling has to be able to
  // take a name back out of a bucket, so what it may never remove is collected on its own.
  const alwaysKept = new Set(protectedNames);
  for (const entry of parsed.slice(0, recent)) alwaysKept.add(entry.name);
  if (parsed.length > 0) alwaysKept.add(parsed[0].name);

  const keep = new Set([...Object.values(buckets).flat(), ...alwaysKept]);

  // Applied after the buckets, so a window removes an archive a bucket had named: the
  // ceiling is the point, and a protected name is the only thing that may exceed it.
  const cutoff = reference === null ? null : reference.getTime() - maxAgeDays * 86_400_000;
  const expired =
    cutoff === null
      ? []
      : parsed
          .filter((entry) => entry.at.getTime() < cutoff && !alwaysKept.has(entry.name))
          .map((entry) => entry.name);
  for (const name of expired) keep.delete(name);

  const keepList = parsed.filter((entry) => keep.has(entry.name)).map((entry) => entry.name);
  const remove = parsed.filter((entry) => !keep.has(entry.name)).map((entry) => entry.name);
  // Caller-protected names that are not in this directory are kept by the caller,
  // not reported here; the list above is only what exists on disk. `expired` names what
  // the window itself removed, so a caller can report that reason without re-deriving it;
  // it is empty whenever no window was requested.
  return { keep: keepList, remove, buckets, unknown, expired };
}

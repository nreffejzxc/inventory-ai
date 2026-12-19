/**
 * The GitHub Actions workflow that produces the backups, live.
 *
 * WHY THIS EXISTS. Every other backup figure in the console comes from a record the runner wrote
 * after it finished: the newest archive, the observed cadence, the cleanup deletions. None of them
 * can answer "is a run happening right now, and did the last delivery fail?" — a delivery that
 * GitHub queued and has not started yet leaves no record at all, and a run that failed before it
 * wrote anything looks exactly like a run GitHub never delivered.
 *
 * WHAT IT READS. The public run list of `.github/workflows/backup-daily.yml`. The repository is
 * public, so this read needs no credential: there is no token on the API host, and adding one
 * would put a write-capable secret on the public runtime to answer a read-only question.
 *
 * WHAT IT DOES NOT DO. It never claims the backup state. A green run here means the JOB exited 0,
 * not that `/api/health/backup` is healthy; the freshness verdict stays the authority, and the
 * card says so. Unauthenticated GitHub allows 60 requests an hour per source address, which a
 * shared Render egress can exhaust — so a refusal is reported as `available: false` with the
 * reason, never as an empty list that reads like "no runs".
 *
 * IT NEVER THROWS. A console page must not fail because GitHub was slow, rate-limited or renamed.
 */
/** One workflow run, as the console shows it. A field GitHub omitted stays null. */
export type BackupActionsRun = {
  id: number;
  createdAt: string | null;
  /** `schedule` is the only event that satisfies the cadence requirement. */
  event: string;
  /** `queued`, `in_progress` or `completed`. */
  status: string;
  /** `success`, `failure`, `cancelled`, … once completed; null before that. */
  conclusion: string | null;
  headSha: string | null;
  url: string | null;
  durationSeconds: number | null;
};

export type BackupActionsStatus = {
  /** False when GitHub could not be read; `reason` then says why, and no figures are claimed. */
  available: boolean;
  source: 'github';
  repository: string;
  workflow: string;
  fetchedAt: string;
  /** True when this answer came from the one-minute cache rather than a fresh read. */
  cached: boolean;
  /** True when a run is queued or in progress right now; null when unknown. */
  running: boolean | null;
  /** The newest `schedule` delivery, which is what the cadence requirement counts. */
  latestScheduledAt: string | null;
  latestConclusion: string | null;
  runs: BackupActionsRun[];
  reason: string | null;
  note: string;
  /**
   * When the last SUCCESSFUL read of the workflow run list happened (the newest answer that
   * actually carried data). Null until the first successful read in this process; it stays set
   * while a later read is refused, so an operator can tell "cached" from "never read".
   */
  lastSuccessAt: string | null;
};

/** The repository whose workflow produces the archives. Public, so the read needs no token. */
export const BACKUP_REPOSITORY = 'nreffejzxc/inventory-ai';
/** The workflow file, relative to `.github/workflows/`. */
export const BACKUP_WORKFLOW_FILE = 'backup-daily.yml';
/** One cache window, shared by every console reader, well inside GitHub's hourly allowance. */
export const DEFAULT_CACHE_MS = 60_000;
/**
 * A REFUSED READ IS CACHED LONGER. 403/429 means GitHub's unauthenticated hourly allowance
 * (60 requests/hour per source address, shared by Render's egress) is spent: retrying 60 s
 * later only spends another request against a quota that has not reset. The refusal is kept
 * for ten minutes so the panel stops hammering the API; a 404 or another status is not a
 * quota and keeps the normal window.
 */
export const DEFAULT_REFUSAL_CACHE_MS = 10 * 60_000;
/** How long to wait for GitHub before reporting it as unreachable. */
export const DEFAULT_TIMEOUT_MS = 8_000;

type CacheEntry = { at: number; value: BackupActionsStatus; ttlMs: number };

let cache: CacheEntry | null = null;
/** The newest successful read in this process; survives a later refusal so the panel can say when. */
let lastSuccessAt: number | null = null;

/** Drop the cache. Only the tests need this; a console read never calls it. */
export function resetBackupActionsCache(): void {
  cache = null;
  lastSuccessAt = null;
}

/** The fields of one run row that the console shows. A missing field stays null, never a guess. */
function toRun(row: Record<string, unknown>): BackupActionsRun | null {
  const id = typeof row.id === 'number' ? row.id : Number(row.id);
  if (!Number.isFinite(id)) return null;
  const string = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
  const startedAt = string(row.run_started_at) ?? string(row.created_at);
  const finishedAt = string(row.updated_at);
  const durationSeconds =
    startedAt && finishedAt && row.status === 'completed'
      ? Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000))
      : null;
  return {
    id,
    createdAt: string(row.created_at),
    event: string(row.event) ?? 'unknown',
    status: string(row.status) ?? 'unknown',
    conclusion: string(row.conclusion),
    headSha: string(row.head_sha),
    url: string(row.html_url),
    durationSeconds: Number.isFinite(durationSeconds as number) ? durationSeconds : null,
  };
}

function unavailable(repository: string, workflow: string, now: Date, reason: string): BackupActionsStatus {
  return {
    available: false,
    source: 'github',
    repository,
    workflow,
    fetchedAt: now.toISOString(),
    cached: false,
    running: null,
    latestScheduledAt: null,
    latestConclusion: null,
    runs: [],
    reason,
    note:
      'The live workflow run list could not be read, so this panel reports NOT VERIFIED. ' +
      'The record-based figures around it are unaffected.',
    lastSuccessAt: lastSuccessAt === null ? null : new Date(lastSuccessAt).toISOString(),
  };
}

/**
 * The public workflow run list, cached for a minute.
 *
 * `cacheMs: 0` disables the cache, which the tests use; every other caller takes the default so a
 * console left on auto refresh cannot spend the hourly allowance on one open tab.
 */
export async function readBackupActionsStatus(
  options: {
    fetchImpl?: typeof fetch;
    now?: Date;
    cacheMs?: number;
    repository?: string;
    workflow?: string;
    timeoutMs?: number;
    refusalCacheMs?: number;
  } = {},
): Promise<BackupActionsStatus> {
  const now = options.now ?? new Date();
  const repository = options.repository ?? BACKUP_REPOSITORY;
  const workflow = options.workflow ?? BACKUP_WORKFLOW_FILE;
  const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS;
  const refusalCacheMs = options.refusalCacheMs ?? (cacheMs > 0 ? DEFAULT_REFUSAL_CACHE_MS : 0);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (cache && cacheMs > 0 && now.getTime() - cache.at < cache.ttlMs) {
    // A cached value keeps the successful-read time it was produced with; a cached refusal
    // carries the newest successful read from when it was refused.
    return {
      ...cache.value,
      cached: true,
      lastSuccessAt: lastSuccessAt === null ? cache.value.lastSuccessAt : new Date(lastSuccessAt).toISOString(),
    };
  }

  const url =
    `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/runs` +
    '?per_page=10&exclude_pull_requests=true';

  let body: unknown;
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'inventory-ai-platform-console',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const status = response.status;
      // 403 and 429 are the rate-limit answers; 404 is a renamed workflow or repository. Saying
      // which one keeps an operator from reading a refused read as "the workflow has no runs".
      const reason =
        status === 403 || status === 429
          ? `GitHub refused the unauthenticated read (${status}); the hourly public allowance is spent.`
          : status === 404
            ? `GitHub has no workflow "${workflow}" in ${repository} (404).`
            : `GitHub answered ${status}.`;
      const value = unavailable(repository, workflow, now, reason);
      // A quota refusal is cached for the longer refusal window; other failures keep the
      // normal window.
      if (cacheMs > 0) cache = { at: now.getTime(), value, ttlMs: status === 403 || status === 429 ? refusalCacheMs : cacheMs };
      return value;
    }
    body = await response.json();
  } catch (error) {
    const message = (error as Error)?.name === 'TimeoutError' ? 'GitHub did not answer in time.' : 'GitHub could not be reached.';
    const value = unavailable(repository, workflow, now, message);
    if (cacheMs > 0) cache = { at: now.getTime(), value, ttlMs: cacheMs };
    return value;
  }

  const rows = Array.isArray((body as { workflow_runs?: unknown })?.workflow_runs)
    ? ((body as { workflow_runs: Record<string, unknown>[] }).workflow_runs)
    : null;
  if (!rows) {
    const value = unavailable(repository, workflow, now, 'GitHub returned an unexpected body.');
    if (cacheMs > 0) cache = { at: now.getTime(), value, ttlMs: cacheMs };
    return value;
  }

  const runs = rows
    .map((row) => toRun(row))
    .filter((run): run is BackupActionsRun => run !== null)
    .sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0));

  // A scheduled delivery is the only event that can satisfy the cadence requirement, so the newest
  // one is named on its own: a manual dispatch in between must not stand in for it.
  const latestScheduled = runs.find((run) => run.event === 'schedule') ?? null;
  const value: BackupActionsStatus = {
    available: true,
    source: 'github',
    repository,
    workflow,
    fetchedAt: now.toISOString(),
    cached: false,
    running: runs.some((run) => run.status === 'in_progress' || run.status === 'queued'),
    latestScheduledAt: latestScheduled?.createdAt ?? null,
    latestConclusion: runs[0]?.conclusion ?? null,
    runs,
    reason: null,
    note:
      'Read at ' +
      now.toISOString() +
      '. A green run means the job exited 0 — it does not replace the freshness verdict above, ' +
      'which reads the record the runner wrote after its R2 read-back matched.',
    lastSuccessAt: now.toISOString(),
  };
  // A successful read always replaces the cache, even when a refusal was cached before it.
  lastSuccessAt = now.getTime();
  if (cacheMs > 0) cache = { at: now.getTime(), value, ttlMs: cacheMs };
  return value;
}

export default { readBackupActionsStatus, resetBackupActionsCache };

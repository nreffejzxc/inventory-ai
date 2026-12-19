/**
 * The reliable six-hourly trigger for the encrypted backup.
 *
 * WHY THIS EXISTS. GitHub's `schedule` event is best effort: measured over 2026-12-06 →
 * 2026-12-13, eleven deliveries landed in eight days (about 1.4 a day instead of four), and a
 * 48-hour observation of the hourly tick on 2026-12-16 → 2026-12-18 saw 7 runs against 8
 * expected, with the trailing-24-hour count dropping below the floor between deliveries. The
 * same delay was measured on this repository's weekly watch workflow, which arrived 9.5–12.9
 * hours late on four consecutive Mondays. A `workflow_dispatch` is not — it starts a run
 * immediately. So a clock we control calls `workflow_dispatch` four times a day, and the
 * GitHub cron stays in place as a fallback. `--skip-if-recent=5` makes a delivery that arrives
 * while a five-hour-old archive already exists a clean no-op, so the two triggers cannot
 * produce duplicate archives.
 *
 * THE PROVENANCE MARKER. Each dispatch sends the input `dispatch_source: 'cloudflare-worker'`.
 * The workflow copies it into `BACKUP_DISPATCH_SOURCE`, the runner records it in provenance,
 * and the backend attests that dispatch as the distinct trigger `DISPATCHED` (event
 * `workflow_dispatch`, this workflow file on `main`, Linux runner). A hand-started dispatch
 * sends no marker and stays `MANUAL`; GitHub's own `schedule` event stays `SCHEDULED`.
 *
 * WHY CLOUDFLARE WORKERS. The R2 bucket already lives here, this account already exists, and a
 * Cron Trigger is included in the Workers Free plan: 100,000 requests a day against four
 * dispatches a day is three orders of magnitude of headroom, and no request is billed while the
 * account stays inside the plan. No new platform, no new subscription, no laptop that must be
 * awake.
 *
 * WHAT IT HOLDS. One secret — `GITHUB_TOKEN`, a fine-grained token with `Actions: write` on this
 * single repository and nothing else. It is a Worker secret, never a repository file, never a
 * log line, and it is never returned in a response. The repository is public, so if the token is
 * absent the Worker reports that plainly instead of guessing.
 *
 * WHAT IT DOES NOT DO. It does not read the backups, does not touch R2, does not decide whether
 * a backup is needed (the runner's five-hour guard does that), and cannot delete anything.
 */

const DEFAULT_TIMEOUT_MS = 10_000;

/** The `dispatch_source` input sent with every dispatch; must equal DISPATCH_SOURCE_WORKER in the backend. */
export const DISPATCH_SOURCE = 'cloudflare-worker';

/** The GitHub API path for a workflow dispatch, from the values the Worker is configured with. */
export function dispatchUrl(env) {
  const repo = String(env.GITHUB_REPO || '').trim();
  const workflow = String(env.GITHUB_WORKFLOW || 'backup-daily.yml').trim();
  if (!repo.includes('/')) throw new Error('GITHUB_REPO must be "owner/name"');
  return `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
}

/**
 * One dispatch. Returns a plain result object so the log line can never carry the token, the
 * request body or the response body.
 */
export async function dispatchBackup({ env, fetchImpl = fetch, now = new Date() }) {
  const token = env.GITHUB_TOKEN;
  if (!token) {
    return { ok: false, status: 0, reason: 'GITHUB_TOKEN is not set on this Worker', at: now.toISOString() };
  }
  let url;
  try {
    url = dispatchUrl(env);
  } catch (error) {
    return { ok: false, status: 0, reason: error.message, at: now.toISOString() };
  }
  const ref = String(env.GITHUB_REF || 'main').trim();
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'inventoryai-backup-trigger',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ ref, inputs: { dispatch_source: DISPATCH_SOURCE } }),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (response.status === 204) {
      return { ok: true, status: 204, reason: `dispatched ${ref}`, at: now.toISOString() };
    }
    // 401/403: the token is missing a scope or is revoked. 404: the workflow or repository name
    // is wrong. 422: the ref does not exist. Each is a different thing to fix, so the status is
    // reported rather than flattened into "failed".
    return {
      ok: false,
      status: response.status,
      reason:
        response.status === 401 || response.status === 403
          ? `GitHub refused the token (${response.status})`
          : response.status === 404
            ? `GitHub has no workflow "${env.GITHUB_WORKFLOW || 'backup-daily.yml'}" in ${env.GITHUB_REPO}`
            : response.status === 422
              ? `GitHub refused the ref "${ref}" (422)`
              : `GitHub answered ${response.status}`,
      at: now.toISOString(),
    };
  } catch (error) {
    const reason = (error && error.name) === 'TimeoutError' ? 'GitHub did not answer in time' : 'GitHub could not be reached';
    return { ok: false, status: 0, reason, at: now.toISOString() };
  }
}

export default {
  /** The Cron Trigger. Cloudflare runs this at 00:05, 06:05, 12:05 and 18:05 UTC. */
  async scheduled(_event, env, ctx) {
    const run = async () => {
      const result = await dispatchBackup({ env });
      console.log(`backup-trigger ${result.ok ? 'OK' : 'FAILED'} ${result.status} ${result.reason} at ${result.at}`);
    };
    // `waitUntil` keeps the Worker alive until the dispatch finishes, so a slow GitHub response
    // cannot be cut off after the handler returns.
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(run());
    else await run();
  },

  /**
   * A status endpoint, for a manual check or an uptime monitor. It reports only whether the
   * configuration is present — never the token, never its length, never a prefix.
   */
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const configured = Boolean(env.GITHUB_TOKEN) && String(env.GITHUB_REPO || '').includes('/');
    const body = JSON.stringify({
      ok: configured,
      configured,
      repository: env.GITHUB_REPO || null,
      workflow: env.GITHUB_WORKFLOW || 'backup-daily.yml',
      ref: env.GITHUB_REF || 'main',
      dispatchSource: DISPATCH_SOURCE,
      note: configured
        ? 'Configured. This endpoint does not dispatch; the Cron Trigger does.'
        : 'GITHUB_TOKEN is not set, so the Cron Trigger cannot dispatch.',
    });
    return new Response(body, {
      status: configured ? 200 : 503,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  },
};

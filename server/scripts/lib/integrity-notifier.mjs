// GitHub-Issue delivery for the inventory-integrity monitor.
//
// The monitor never connects to MongoDB. This module runs the trusted GitHub CLI
// for issue lookup, safe alert creation, recovery comments and issue closure.
// Every failure is returned as a durable pending record; nothing is marked as
// delivered until GitHub confirms it. Markers make retries idempotent.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  MONITOR_ISSUE_TITLE,
  activeAlertOf,
  desiredAlertFor,
  formatMonitorIssueMarkdownSafe,
  issueAlertMarker,
  issueHasMarker,
  issueRecoveryMarker,
  shouldNotify,
} from './inventory-integrity-monitor.mjs';
import { sanitizeIntegrityDetail } from './integrity-security.mjs';

function parseJsonArray(value, label) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label} was not readable JSON`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${label} was not an array`);
  return parsed;
}

/**
 * Resolve the owner/repository from the Actions environment or the local gh
 * session. A local test can inject `repo` explicitly.
 */
export function resolveRepository({ gh, env = process.env, repo = null }) {
  const explicit = String(repo ?? '').trim();
  if (explicit) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(explicit)) throw new Error('repository override is invalid');
    return explicit;
  }
  const fromEnv = String(env.GITHUB_REPOSITORY ?? '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(fromEnv)) return fromEnv;
  const out = String(gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']) ?? '').trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(out)) throw new Error('could not determine the GitHub repository');
  return out;
}

/**
 * Complete paginated lookup of open issues whose title begins with the fixed
 * integrity prefix. Never relies on a single 100-row page. Pull requests are
 * excluded from the repository issues endpoint.
 */
export function findOpenIntegrityIssue({
  gh,
  repo = null,
  env = process.env,
  titlePrefix = MONITOR_ISSUE_TITLE,
  perPage = 100,
  maxPages = 50,
} = {}) {
  if (typeof gh !== 'function') throw new Error('gh command is required');
  const slug = resolveRepository({ gh, env, repo });
  for (let page = 1; page <= maxPages; page += 1) {
    const out = gh(['api', `repos/${slug}/issues?state=open&per_page=${perPage}&page=${page}`]);
    const rows = parseJsonArray(out, 'gh issue lookup');
    for (const row of rows) {
      if (row?.pull_request) continue;
      if (String(row?.title ?? '').startsWith(titlePrefix)) {
        return {
          number: Number(row.number),
          title: String(row.title),
          url: row.html_url ? String(row.html_url) : null,
        };
      }
    }
    if (rows.length < perPage) return null;
  }
  throw new Error('issue lookup exceeded its pagination bound');
}

export function readIssueView(number, gh, repo = null) {
  const args = ['issue', 'view', String(number), '--json', 'body,comments,state'];
  if (repo) args.push('--repo', repo);
  const out = gh(args);
  let view;
  try {
    view = JSON.parse(out);
  } catch {
    throw new Error('gh returned an unreadable issue view');
  }
  if (!view || typeof view !== 'object') throw new Error('gh returned an unreadable issue view');
  return view;
}

function deliveredNotification({ action, issueNumber = null, now }) {
  return {
    requested: true,
    action,
    issueNumber,
    error: null,
    undelivered: false,
    intent: null,
    stage: null,
    attemptedAt: now().toISOString(),
  };
}

/**
 * Deliver the notification decision. On failure the previous delivered alert is
 * left intact and a notificationPending record is returned so the next run
 * retries safely.
 */
export function notifyIntegrityIssue({
  summary,
  previous = null,
  historyDir,
  gh,
  now = () => new Date(),
  repo = null,
  env = process.env,
  title = MONITOR_ISSUE_TITLE,
} = {}) {
  if (typeof gh !== 'function') throw new Error('gh command is required');
  if (!historyDir) throw new Error('historyDir is required for issue body creation');

  const decision = shouldNotify(previous, summary);
  const prior = activeAlertOf(previous);
  const desired = desiredAlertFor(summary);

  if (decision.action === 'none') {
    return {
      notification: deliveredNotification({ action: 'none', issueNumber: prior?.issueNumber ?? null, now }),
      activeAlert: prior,
      notificationPending: null,
    };
  }

  let stage = 'lookup';
  let issueNumber = prior?.issueNumber ?? null;
  let slug = null;
  try {
    slug = resolveRepository({ gh, env, repo });
    const existing = findOpenIntegrityIssue({ gh, repo: slug, env, titlePrefix: title });
    if (existing) issueNumber = existing.number;

    if (decision.action === 'recovery') {
      if (!existing) {
        return {
          notification: deliveredNotification({ action: 'none', issueNumber: null, now }),
          activeAlert: null,
          notificationPending: null,
        };
      }
      const marker = issueRecoveryMarker(prior);
      stage = 'comment';
      const view = readIssueView(existing.number, gh, slug);
      if (!issueHasMarker(view, marker)) {
        gh([
          'issue',
          'comment',
          String(existing.number),
          '--repo',
          slug,
          '--body',
          'The previously reported inventory-integrity condition is no longer reported. ' +
            `The accepted baseline remains; no inventory was modified.\n\n${marker}`,
        ]);
      }
      stage = 'close';
      if (String(view.state ?? '').toUpperCase() !== 'CLOSED') {
        gh(['issue', 'close', String(existing.number), '--repo', slug]);
      }
      return {
        notification: deliveredNotification({ action: 'recovered', issueNumber: existing.number, now }),
        activeAlert: null,
        notificationPending: null,
      };
    }

    const marker = issueAlertMarker(desired);
    const bodyFile = path.join(historyDir, 'issue-body.md');
    mkdirSync(path.dirname(bodyFile), { recursive: true });
    writeFileSync(bodyFile, `${formatMonitorIssueMarkdownSafe(summary)}\n\n${marker}\n`);

    if (existing) {
      stage = 'comment';
      const view = readIssueView(existing.number, gh, slug);
      if (!issueHasMarker(view, marker)) {
        gh([
          'issue',
          'comment',
          String(existing.number),
          '--repo',
          slug,
          '--body-file',
          bodyFile,
        ]);
      }
      return {
        notification: deliveredNotification({ action: 'updated', issueNumber: existing.number, now }),
        activeAlert: desired,
        notificationPending: null,
      };
    }

    stage = 'create';
    const out = String(
      gh(['issue', 'create', '--repo', slug, '--title', title, '--body-file', bodyFile]) ?? ''
    );
    const match = out.match(/\/issues\/(\d+)/);
    return {
      notification: deliveredNotification({
        action: 'created',
        issueNumber: match ? Number(match[1]) : null,
        now,
      }),
      activeAlert: desired,
      notificationPending: null,
    };
  } catch (err) {
    const safeError = sanitizeIntegrityDetail(err?.message ?? err);
    const attemptedAt = now().toISOString();
    const pending = {
      intent: decision.action,
      stage,
      issueNumber,
      error: safeError,
      attemptedAt,
    };
    return {
      notification: {
        requested: true,
        action: 'failed',
        issueNumber,
        error: safeError,
        undelivered: true,
        intent: decision.action,
        stage,
        attemptedAt,
      },
      activeAlert: prior,
      notificationPending: pending,
    };
  }
}

// Read-only Brevo health check: authentication, active sender, credits and output hygiene.
//
// Every request is stubbed. This suite never contacts Brevo and cannot send mail.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { unitSuite } from './testEnv.mjs';
import {
  assessSenderMatch,
  emailPlanCredits,
  parseMailFrom,
  runBrevoCheck,
} from '../scripts/check-brevo.mjs';

const API_KEY = 'xkeysib-brevo-check-test-key-000111222333'; // secret-guard:allow (deliberate fixture)
const FROM_EMAIL = 'no-reply@inventory-ai.test';
const FROM_HEADER = `Inventory AI <${FROM_EMAIL}>`;
const ACCOUNT_EMAIL = 'account-owner@inventory-ai.test';
const SENDER_EMAIL = 'sender-owner@inventory-ai.test';
const ACCOUNT_URL = 'https://api.brevo.com/v3/account';
const SENDERS_URL = 'https://api.brevo.com/v3/senders';

const ENV = {
  MAIL_PROVIDER: 'brevo',
  BREVO_API_KEY: API_KEY,
  MAIL_FROM: FROM_HEADER,
};

function response(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function stubFetch(...responses) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      const next = responses.shift();
      if (!next) throw new Error('unexpected extra request');
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

function accountBody(credits = 287) {
  return {
    email: ACCOUNT_EMAIL,
    companyName: 'Do not print this company',
    plan: [
      { credits, creditsType: 'sendLimit', type: 'free' },
      { credits: 15, creditsType: 'sendLimit', type: 'sms' },
    ],
  };
}

function sendersBody(active = true) {
  return {
    senders: [
      { active, email: FROM_EMAIL, id: 1, name: 'Inventory AI', ips: [] },
      { active: true, email: SENDER_EMAIL, id: 2, name: 'Other sender', ips: [] },
    ],
  };
}

function assertNoSecrets(result, extra = []) {
  const text = result.lines.join('\n');
  for (const value of [API_KEY, FROM_EMAIL, ACCOUNT_EMAIL, SENDER_EMAIL, ...extra]) {
    assert.equal(text.includes(value), false, `output must not contain ${value}`);
  }
  assert.equal(text.includes('Do not print this company'), false);
}

async function run(env = ENV, responses = []) {
  const stub = stubFetch(...responses);
  const result = await runBrevoCheck({ env, fetchImpl: stub.fetchImpl, timeoutMs: 1000 });
  return { result, calls: stub.calls };
}

unitSuite('Brevo read-only health check', () => {
  describe('parsing and assessment', () => {
    it('parses a display-name sender, a bare sender and rejects an unusable value', () => {
      assert.equal(parseMailFrom(FROM_HEADER), FROM_EMAIL);
      assert.equal(parseMailFrom(`  ${FROM_EMAIL.toUpperCase()}  `), FROM_EMAIL);
      assert.equal(parseMailFrom('not-an-address'), '');
      assert.equal(parseMailFrom(''), '');
    });

    it('sums only email send-limit plans, accepts string credits and excludes SMS', () => {
      assert.deepEqual(emailPlanCredits(accountBody(287)), {
        known: true,
        credits: 287,
        plans: 1,
      });
      assert.deepEqual(
        emailPlanCredits({
          plan: [
            { credits: '10', creditsType: 'sendLimit', type: 'free' },
            { credits: '2.5', creditsType: 'sendLimit', type: 'subscription' },
            { credits: 999, creditsType: 'sendLimit', type: 'sms' },
          ],
        }),
        { known: true, credits: 12.5, plans: 2 },
      );
      assert.deepEqual(emailPlanCredits({ plan: [] }), { known: false, credits: null, plans: 0 });
      assert.deepEqual(emailPlanCredits({ plan: null }), {
        known: false,
        credits: null,
        plans: 0,
      });
    });

    it('matches MAIL_FROM case-insensitively and requires an active sender', () => {
      assert.deepEqual(assessSenderMatch(sendersBody(true), FROM_HEADER), { state: 'active' });
      assert.deepEqual(assessSenderMatch(sendersBody(false), FROM_HEADER), { state: 'inactive' });
      assert.deepEqual(
        assessSenderMatch({ senders: [{ active: true, email: SENDER_EMAIL }] }, FROM_HEADER),
        { state: 'missing' },
      );
      assert.deepEqual(assessSenderMatch({ senders: [] }, 'bad'), { state: 'invalid' });
      assert.deepEqual(assessSenderMatch({}, FROM_HEADER), { state: 'malformed' });
    });
  });

  describe('checks', () => {
    it('reports OK when auth, active sender and positive credits all pass', async () => {
      const { result, calls } = await run(ENV, [
        response(200, accountBody()),
        response(200, sendersBody(true)),
      ]);

      assert.equal(result.exitCode, 0);
      assert.equal(result.status, 'ok');
      assert.deepEqual(
        calls.map((call) => call.url),
        [ACCOUNT_URL, SENDERS_URL],
      );
      for (const call of calls) {
        assert.equal(call.options.method, 'GET');
        assert.deepEqual(Object.keys(call.options.headers).sort(), [
          'accept',
          'api-key',
          'user-agent',
        ]);
        assert.equal(call.options.headers['api-key'], API_KEY);
        assert.equal(call.options.headers.accept, 'application/json');
        assert.match(call.options.headers['user-agent'], /^InventoryAI-brevo-check\//);
      }

      const text = result.lines.join('\n');
      assert.match(text, /auth\s+: OK/);
      assert.match(text, /ip\s+: NOT PROVEN/);
      assert.match(text, /sender\s+: ACTIVE/);
      assert.match(text, /credits\s+: 287 remaining/);
      assert.match(text, /result\s+: OK/);
      assertNoSecrets(result);
    });

    it('reports FAILED and stops after a rejected API key', async () => {
      const { result, calls } = await run(ENV, [
        response(401, {
          code: 'unauthorized',
          message: `bad key ${API_KEY} for ${ACCOUNT_EMAIL}`,
        }),
      ]);

      assert.equal(result.exitCode, 1);
      assert.equal(result.status, 'failed');
      assert.equal(calls.length, 1);
      assert.match(result.lines.join('\n'), /401 \(unauthorized\)/);
      assert.match(result.lines.join('\n'), /FAILED/);
      assertNoSecrets(result);
    });

    it('identifies a 403 as an API-key or authorized-IP refusal', async () => {
      const { result, calls } = await run(ENV, [
        response(403, { code: 'unauthorized', message: `blocked ${ACCOUNT_EMAIL}` }),
      ]);

      assert.equal(result.exitCode, 1);
      assert.equal(calls.length, 1);
      const text = result.lines.join('\n');
      assert.match(text, /ip\s+: FAILED/);
      assert.match(text, /IP is not authorized|source IP is not authorized/);
      assert.match(text, /does not expose the authorized-IP list/);
      assertNoSecrets(result);
    });

    it('does not claim an allowlist proof from a successful request', async () => {
      const { result } = await run(ENV, [
        response(200, accountBody()),
        response(200, sendersBody(true)),
      ]);
      const text = result.lines.join('\n');
      assert.equal(result.exitCode, 0);
      assert.match(text, /ip\s+: NOT PROVEN/);
      assert.match(text, /does not prove allowlisting/);
      assertNoSecrets(result);
    });

    it('reports FAILED when MAIL_FROM is missing from the sender list', async () => {
      const { result } = await run(ENV, [
        response(200, accountBody()),
        response(200, { senders: [{ active: true, email: SENDER_EMAIL }] }),
      ]);

      assert.equal(result.exitCode, 1);
      assert.match(result.lines.join('\n'), /not a configured sender/);
      assertNoSecrets(result);
    });

    it('reports FAILED when MAIL_FROM is configured but inactive', async () => {
      const { result } = await run(ENV, [
        response(200, accountBody()),
        response(200, sendersBody(false)),
      ]);

      assert.equal(result.exitCode, 1);
      assert.match(result.lines.join('\n'), /configured but not active/);
      assertNoSecrets(result);
    });

    it('reports FAILED when the email credit balance is zero', async () => {
      const { result } = await run(ENV, [
        response(200, accountBody(0)),
        response(200, sendersBody(true)),
      ]);

      assert.equal(result.exitCode, 1);
      assert.match(result.lines.join('\n'), /0 remaining/);
      assert.match(result.lines.join('\n'), /no email credits remain/);
      assertNoSecrets(result);
    });

    it('reports NOT VERIFIED when the account response has no usable email plan', async () => {
      const { result } = await run(ENV, [
        response(200, { email: ACCOUNT_EMAIL, plan: [{ credits: 1, creditsType: 'sendLimit', type: 'sms' }] }),
        response(200, sendersBody(true)),
      ]);

      assert.equal(result.exitCode, 2);
      assert.equal(result.status, 'not-verified');
      assert.match(result.lines.join('\n'), /credits\s+: UNKNOWN/);
      assertNoSecrets(result);
    });

    it('reports NOT VERIFIED without making a request when configuration is incomplete', async () => {
      for (const env of [
        {},
        { ...ENV, MAIL_PROVIDER: '' },
        { ...ENV, MAIL_PROVIDER: 'sendgrid' },
        { ...ENV, BREVO_API_KEY: '   ' },
        { ...ENV, MAIL_FROM: '' },
        { ...ENV, MAIL_FROM: 'not-an-address' },
      ]) {
        const { result, calls } = await run(env);
        assert.equal(result.exitCode, 2);
        assert.equal(result.status, 'not-verified');
        assert.equal(calls.length, 0);
        assertNoSecrets(result);
      }
    });

    it('reports NOT VERIFIED when Brevo cannot be reached', async () => {
      const { result, calls } = await run(ENV, [new TypeError('fetch failed')]);

      assert.equal(result.exitCode, 2);
      assert.equal(calls.length, 1);
      assert.match(result.lines.join('\n'), /could not be reached/);
      assertNoSecrets(result);
    });

    it('reports NOT VERIFIED for a malformed sender response', async () => {
      const { result } = await run(ENV, [
        response(200, accountBody()),
        response(200, { senders: 'not-a-list' }),
      ]);

      assert.equal(result.exitCode, 2);
      assert.match(result.lines.join('\n'), /unusable sender list/);
      assertNoSecrets(result);
    });

    it('does not relay a raw HTTP body or a non-JSON parse error', async () => {
      const { result } = await run(ENV, [
        {
          ok: false,
          status: 400,
          json: async () => {
            throw new SyntaxError(`cannot parse ${API_KEY}`);
          },
        },
      ]);

      assert.equal(result.exitCode, 1);
      assert.match(result.lines.join('\n'), /HTTP 400/);
      assert.doesNotMatch(result.lines.join('\n'), /cannot parse/);
      assertNoSecrets(result);
    });
  });
});

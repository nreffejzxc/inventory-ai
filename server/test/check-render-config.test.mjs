// The Render environment-name guard: names only, all three sources, both failure directions.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PLATFORM_RENDER_ENV,
  REQUIRED_RENDER_ENV,
  assessRenderConfig,
  collectServerSourceText,
  extractRenderNames,
  parseExampleNames,
  parseNamesFile,
} from '../scripts/check-render-config.mjs';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function completeExample(names) {
  return names.map((name) => `${name}=`).join('\n');
}

describe('check-render-config', () => {
  it('accepts a complete names-only list, including Render platform names', () => {
    const report = assessRenderConfig({
      renderNames: [...REQUIRED_RENDER_ENV, ...PLATFORM_RENDER_ENV],
      sourceText: REQUIRED_RENDER_ENV.join('\n'),
      exampleText: completeExample(REQUIRED_RENDER_ENV),
    });

    assert.equal(report.ok, true);
    assert.deepEqual(report.missingOnRender, []);
    assert.deepEqual(report.missingFromSource, []);
    assert.deepEqual(report.missingFromExample, []);
    assert.deepEqual(report.staleOnRender, []);
  });

  it('reports a missing Render name and an outdated Render name in both directions', () => {
    const present = REQUIRED_RENDER_ENV.filter((name) => name !== 'JWT_SECRET');
    const report = assessRenderConfig({
      renderNames: [...present, 'RENAMED_OLD_NAME'],
      sourceText: REQUIRED_RENDER_ENV.join('\n'),
      exampleText: completeExample(REQUIRED_RENDER_ENV),
    });

    assert.equal(report.ok, false);
    assert.deepEqual(report.missingOnRender, ['JWT_SECRET']);
    assert.deepEqual(report.staleOnRender, ['RENAMED_OLD_NAME']);
  });

  it('reports a contract name the source no longer references or the example no longer documents', () => {
    const report = assessRenderConfig({
      renderNames: REQUIRED_RENDER_ENV,
      sourceText: REQUIRED_RENDER_ENV.filter((name) => name !== 'BREVO_API_KEY').join('\n'),
      exampleText: completeExample(
        REQUIRED_RENDER_ENV.filter((name) => name !== 'MAIL_FROM'),
      ),
    });

    assert.deepEqual(report.missingFromSource, ['BREVO_API_KEY']);
    assert.deepEqual(report.missingFromExample, ['MAIL_FROM']);
    assert.equal(report.ok, false);
  });

  it('reads active and commented names from .env.example but never values', () => {
    const names = parseExampleNames([
      'NODE_ENV=development',
      '# AUDIT_ALERT_ENABLED=true',
      '#   PLATFORM_ACCESS_KEY=',
      '# prose only',
    ].join('\n'));
    assert.deepEqual(names, ['NODE_ENV', 'AUDIT_ALERT_ENABLED', 'PLATFORM_ACCESS_KEY']);
  });

  it('refuses a names file that carries a value', () => {
    assert.throws(() => parseNamesFile('JWT_SECRET=do-not-read-me'), /names only/i);
    assert.throws(() => parseNamesFile('JWT_SECRET: value'), /names only/i);
    assert.deepEqual(parseNamesFile('# names\nNODE_ENV\nJWT_SECRET\n'), ['NODE_ENV', 'JWT_SECRET']);
  });

  it('extracts only keys from a Render payload, ignoring and discarding values', () => {
    const names = extractRenderNames([
      { envVar: { key: 'MONGODB_URI', value: 'not-retained' } },
      { key: 'JWT_SECRET', value: 'not-retained' },
      { envVar: { key: 'lowercase-is-not-a-name', value: 'ignored' } },
    ]);
    assert.deepEqual(names, ['MONGODB_URI', 'JWT_SECRET']);
  });

  it('matches the real source tree and .env.example', () => {
    const report = assessRenderConfig({
      renderNames: [...REQUIRED_RENDER_ENV, ...PLATFORM_RENDER_ENV],
      sourceText: collectServerSourceText(),
      exampleText: fs.readFileSync(path.join(serverRoot, '.env.example'), 'utf8'),
    });

    assert.equal(
      report.ok,
      true,
      [
        `missingOnRender=${report.missingOnRender.join(',')}`,
        `missingFromSource=${report.missingFromSource.join(',')}`,
        `missingFromExample=${report.missingFromExample.join(',')}`,
        `staleOnRender=${report.staleOnRender.join(',')}`,
      ].join(' '),
    );
  });
});

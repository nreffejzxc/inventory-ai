import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  KEY_URGENT_DAYS,
  KEY_WARN_DAYS,
  describeKeyStatus,
  parsePublicKeys,
  readConfiguredKeyStatus,
  readKeyStatus,
} from '../src/services/backupKeyStatus.service.ts';

// The key's own expiry is the only thing standing between a healthy-looking schedule and a
// run that stops encrypting, so the parser and the verdict are tested on their own: no GPG,
// no keyring, no passphrase, no key material.
const CREATED = Math.floor(Date.parse('2026-11-27T00:00:00Z') / 1000);
const NOW = new Date('2026-11-30T00:00:00Z');
const FINGERPRINT = '24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26';

function colonOutput({ expiresInDays = null, created = CREATED } = {}) {
  const expiry = expiresInDays === null ? '' : Math.floor(Date.parse('2026-11-30T00:00:00Z') / 1000 + expiresInDays * 86_400);
  return [
    'tru::1:1795756642:0:3:1:5',
    `pub:u:4096:1:DAA4DB67BAC14E26:${created}:${expiry}::u:::ecEC::::::23::0:`,
    `fpr:::::::::${FINGERPRINT}:`,
    'uid:u::::1795756639::CD4A6973EE9C07A69BFEABB2F2CDA41E99706D86::Inventory AI DB Backup <backup@inventory-ai.local>::::::::::0:',
  ].join('\n');
}

describe('backup key expiry', () => {
  it('reads the primary key and ignores a secret-key line', () => {
    const output = [
      colonOutput(),
      // A secret-key record is never attributed to the primary public key, and none of its
      // fields reach the parsed result.
      'sec:u:4096:1:AAAABBBBCCCCDDDD:1700000000:1800000000::u:::cSC::::::23::0:',
      'ssb:u:4096:1:1111222233334444:1700000000:::u:::e::::::23::0:',
    ].join('\n');
    const keys = parsePublicKeys(output);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].fingerprint, FINGERPRINT);
    assert.equal(keys[0].uid, 'Inventory AI DB Backup <backup@inventory-ai.local>');
    assert.equal(keys[0].algorithm, 'RSA 4096');
    assert.equal(keys[0].createdAt, '2026-11-27T00:00:00.000Z');
    assert.equal(keys[0].expiresAt, null);
  });

  it('reports a key with no expiry as no-expiry, never as ok', () => {
    const view = readKeyStatus(colonOutput(), { now: NOW });
    assert.equal(view.available, true);
    assert.equal(view.status, 'no-expiry');
    assert.equal(view.expiresAt, null);
    assert.match(view.note ?? '', /no expiration date/i);
  });

  it('classifies far, near, urgent and expired dates', () => {
    const far = readKeyStatus(colonOutput({ expiresInDays: 365 }), { now: NOW });
    assert.equal(far.status, 'ok');
    assert.equal(far.daysRemaining, 365);

    const near = readKeyStatus(colonOutput({ expiresInDays: KEY_WARN_DAYS - 1 }), { now: NOW });
    assert.equal(near.status, 'warning');

    const urgent = readKeyStatus(colonOutput({ expiresInDays: KEY_URGENT_DAYS - 1 }), { now: NOW });
    assert.equal(urgent.status, 'urgent');

    const expired = readKeyStatus(colonOutput({ expiresInDays: -1 }), { now: NOW });
    assert.equal(expired.status, 'expired');
    assert.ok((expired.daysRemaining ?? 0) < 0);
  });

  it('matches the configured recipient by fingerprint, and says when it is absent', () => {
    const matched = readKeyStatus(colonOutput(), { now: NOW, recipient: FINGERPRINT.toLowerCase() });
    assert.equal(matched.fingerprint, FINGERPRINT);
    assert.equal(matched.available, true);

    const missing = readKeyStatus(colonOutput(), { now: NOW, recipient: 'DEADBEEF'.repeat(5) });
    assert.equal(missing.available, false);
    assert.match(missing.reason ?? '', /does not contain/);

    const nothing = readKeyStatus('', { now: NOW });
    assert.equal(nothing.available, false);
    assert.match(nothing.reason ?? '', /no public key/);
  });

  it('describes the status without key material or a passphrase', () => {
    const okLine = describeKeyStatus(readKeyStatus(colonOutput({ expiresInDays: 400 }), { now: NOW }));
    assert.match(okLine, /expires on/);
    assert.equal(okLine.includes('PRIVATE'), false);
    const missing = describeKeyStatus({
      available: false,
      status: 'unknown',
      fingerprint: null,
      keyId: null,
      uid: null,
      algorithm: null,
      createdAt: null,
      expiresAt: null,
      daysRemaining: null,
      note: null,
      reason: 'no public key is configured on this host',
    });
    assert.match(missing, /status unavailable/);
  });
});

describe('configured key status', () => {
  it('falls back to the repository public key when the host configures none', () => {
    const saved = {
      inline: process.env.BACKUP_GPG_PUBLIC_KEY,
      file: process.env.BACKUP_GPG_KEY_FILE,
    };
    delete process.env.BACKUP_GPG_PUBLIC_KEY;
    delete process.env.BACKUP_GPG_KEY_FILE;
    try {
      const view = readConfiguredKeyStatus();
      // The public key is published in the tree, so a host with no configuration still reports the
      // key the workflow encrypts to — or says why it could not read it. It must never answer
      // "no key configured" when a usable copy ships with the repository.
      assert.ok(!(view.reason ?? '').includes('No public key is configured'));
      if (view.available) {
        assert.match(view.fingerprint ?? '', /^[0-9A-F]{40}$/);
      } else {
        assert.match(view.reason ?? '', /repository public key|GnuPG could not be run/);
      }
    } finally {
      if (saved.inline !== undefined) process.env.BACKUP_GPG_PUBLIC_KEY = saved.inline;
      if (saved.file !== undefined) process.env.BACKUP_GPG_KEY_FILE = saved.file;
    }
  });

  it('reports an unreadable key file by name, without reading it as a key', () => {
    const saved = {
      inline: process.env.BACKUP_GPG_PUBLIC_KEY,
      file: process.env.BACKUP_GPG_KEY_FILE,
    };
    delete process.env.BACKUP_GPG_PUBLIC_KEY;
    process.env.BACKUP_GPG_KEY_FILE = 'this-file-does-not-exist.asc';
    try {
      const view = readConfiguredKeyStatus();
      assert.equal(view.available, false);
      assert.match(view.reason ?? '', /could not be read/);
      assert.equal(view.reason?.includes('this-file-does-not-exist.asc'), true);
    } finally {
      if (saved.inline !== undefined) process.env.BACKUP_GPG_PUBLIC_KEY = saved.inline;
      else delete process.env.BACKUP_GPG_PUBLIC_KEY;
      if (saved.file !== undefined) process.env.BACKUP_GPG_KEY_FILE = saved.file;
      else delete process.env.BACKUP_GPG_KEY_FILE;
    }
  });
});

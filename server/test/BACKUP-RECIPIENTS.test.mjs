// `npm run backup:recipients` — the two parsing halves of the check, with no gpg and
// no bucket. The check compares the key ids an archive is encrypted to (read out of
// `gpg --list-packets`) against the key ids this machine holds a secret for (read out
// of `gpg --list-secret-keys --with-colons`). These tests pin both halves so a drift
// in gpg's colon or packet output is caught here rather than silently changing the
// verdict on real archives. The fixtures are copied from this machine's real output.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseSecretKeyIds,
  parseRecipientKeyIds,
} from '../scripts/check-archive-recipients.mjs';

const SEC = 'sec:u:255:22:C73A87C7B922757C:1796354445:1859426445::u:::scESC:::+::ed25519:::0:';
const SSB = 'ssb:u:255:18:81439C6B25DA07BD:1796354445:1859426445:::::e:::+::cv25519::';
const FPR = 'fpr:::::::::E8990DA9908758B5898CA80EC73A87C7B922757C:';
const UID = 'uid:u::::1796354445::C90E4D7FBC7A5C5CB9830A9867E9522D863E9DFE::jaffy <jeffernmalinaoqwe@gmail.com>::::::::::0:';
const GRP = 'grp:::::::::A361C627BE0BD5C978630F0996228762435A85ED:';
const PUB = 'pub:u:255:22:0123456789ABCDEF:1796354445:1859426445::u:::scESC:::+::ed25519:::0:';

describe('backup:recipients — parseSecretKeyIds (held secret keys)', () => {
  it('returns an empty set for empty input', () => {
    assert.deepEqual(parseSecretKeyIds(''), new Set());
  });

  it('reads the primary key id from a sec line', () => {
    assert.deepEqual(parseSecretKeyIds(SEC), new Set(['C73A87C7B922757C']));
  });

  it('reads both a primary and its encryption subkey', () => {
    assert.deepEqual(parseSecretKeyIds([SEC, FPR, UID, SSB].join('\n')), new Set([
      'C73A87C7B922757C',
      '81439C6B25DA07BD',
    ]));
  });

  it('accepts the sub line shape as well', () => {
    const sub = SSB.replace(/^ssb/, 'sub');
    assert.deepEqual(parseSecretKeyIds(sub), new Set(['81439C6B25DA07BD']));
  });

  it('ignores uid, fpr, grp and pub lines', () => {
    assert.deepEqual(parseSecretKeyIds([PUB, UID, FPR, GRP, SSB].join('\n')), new Set([
      '81439C6B25DA07BD',
    ]));
  });

  it('normalises lowercase ids to upper case', () => {
    const lower = SEC.replace('C73A87C7B922757C', 'c73a87c7b922757c');
    assert.deepEqual(parseSecretKeyIds(lower), new Set(['C73A87C7B922757C']));
  });

  it('deduplicates an id that appears on more than one line', () => {
    const alsoPrimary = SSB.replace('81439C6B25DA07BD', 'C73A87C7B922757C');
    assert.equal(parseSecretKeyIds([SEC, alsoPrimary].join('\n')).size, 1);
  });

  it('ignores a line whose id is not exactly 16 hex characters', () => {
    const short = SEC.replace('C73A87C7B922757C', 'SHORT');
    const nonHex = SEC.replace('C73A87C7B922757C', 'ZZZZZZZZZZZZZZZZ');
    assert.deepEqual(parseSecretKeyIds([short, nonHex, SSB].join('\n')), new Set([
      '81439C6B25DA07BD',
    ]));
  });

  it('tolerates CRLF line endings and trailing whitespace', () => {
    assert.deepEqual(parseSecretKeyIds(`${SEC}  \r\n`), new Set(['C73A87C7B922757C']));
  });

  it('ignores a line with too few fields', () => {
    assert.deepEqual(parseSecretKeyIds('sec\nssb::'), new Set());
  });
});

describe('backup:recipients — parseRecipientKeyIds (archive recipients)', () => {
  it('returns an empty array for empty input', () => {
    assert.deepEqual(parseRecipientKeyIds(''), []);
  });

  it('reads one recipient from a pubkey enc packet line', () => {
    assert.deepEqual(
      parseRecipientKeyIds(':pubkey enc packet: version 3, algo 18, keyid 7B577AF42ED535D6'),
      ['7B577AF42ED535D6'],
    );
  });

  it('reads every recipient when an archive has more than one', () => {
    const listing = [
      ':pubkey enc packet: version 3, algo 18, keyid 7B577AF42ED535D6',
      ':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD',
    ].join('\n');
    assert.deepEqual(parseRecipientKeyIds(listing), ['7B577AF42ED535D6', '81439C6B25DA07BD']);
  });

  it('ignores lines that are not pubkey enc packets', () => {
    const listing = [
      ':encrypted data packet:',
      'literal data packet',
      ':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD',
      'gpg: no valid OpenPGP data found.',
    ].join('\n');
    assert.deepEqual(parseRecipientKeyIds(listing), ['81439C6B25DA07BD']);
  });

  it('normalises lowercase key ids to upper case', () => {
    assert.deepEqual(
      parseRecipientKeyIds(':pubkey enc packet: version 3, algo 18, keyid 81439c6b25da07bd'),
      ['81439C6B25DA07BD'],
    );
  });

  it('deduplicates repeated recipient ids', () => {
    const line = ':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD';
    assert.deepEqual(parseRecipientKeyIds([line, line].join('\n')), ['81439C6B25DA07BD']);
  });

  it('ignores a keyid that is not exactly 16 hex characters', () => {
    const listing = [
      ':pubkey enc packet: version 3, algo 18, keyid 123',
      ':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD',
    ].join('\n');
    assert.deepEqual(parseRecipientKeyIds(listing), ['81439C6B25DA07BD']);
  });

  it('matches the keyid as a whole word, not a longer hex run', () => {
    assert.deepEqual(
      parseRecipientKeyIds(':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD0000'),
      [],
    );
  });

  it('tolerates CRLF line endings', () => {
    assert.deepEqual(
      parseRecipientKeyIds(':pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD\r\n'),
      ['81439C6B25DA07BD'],
    );
  });

  it('does not match a pubkey enc packet mentioned mid-line without the leading colon', () => {
    assert.deepEqual(
      parseRecipientKeyIds('note: pubkey enc packet: version 3, algo 18, keyid 81439C6B25DA07BD'),
      [],
    );
  });
});

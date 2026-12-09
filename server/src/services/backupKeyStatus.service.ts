/**
 * The backup encryption key's own expiry, as the key states it.
 *
 * WHY THIS IS SERVER-SIDE. Two different readers ask the same question. The platform console
 * shows the operator whether the key that encrypts every archive is about to lapse, and the
 * backup workflow asks before it encrypts so the warning arrives while there is still time to
 * rotate. Both must read the SAME answer from the SAME parser, or the console and the
 * notification can disagree about the same key.
 *
 * WHAT IT READS, AND WHAT IT NEVER READS. Only a PUBLIC key: the armoured block in
 * `BACKUP_GPG_PUBLIC_KEY`, or the file named by `BACKUP_GPG_KEY_FILE`. GnuPG is pointed at a
 * throwaway home directory, so the owner's keyring is not opened, and no command here can
 * touch a private key or ask for a passphrase. The output is a fingerprint, a date and a
 * verdict — never key material.
 *
 * IT NEVER THROWS. A host without GPG, a malformed armoured block and an unreadable file are
 * all reported as `available: false` with a reason, because a missing key check must not take
 * down the console page or fail a backup that could otherwise run.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Warn the owner this long before expiry: two scheduled backups and a rotation window. */
export const KEY_WARN_DAYS = 60;
/** The point at which the rotation is urgent, not merely scheduled. */
export const KEY_URGENT_DAYS = 14;

export type BackupKeyStatus =
  | 'ok'
  | 'no-expiry'
  | 'warning'
  | 'urgent'
  | 'expired'
  | 'unknown';

export type BackupKeyView = {
  /** False when no public key could be read at all; `reason` then says why. */
  available: boolean;
  status: BackupKeyStatus;
  fingerprint: string | null;
  keyId: string | null;
  uid: string | null;
  /** e.g. `RSA 4096`; never a key or a passphrase. */
  algorithm: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  note: string | null;
  reason: string | null;
};

export type ReadKeyStatusOptions = {
  now?: Date;
  /** A 40-character fingerprint or a long key id; absent means "the first public key". */
  recipient?: string;
  warnDays?: number;
  urgentDays?: number;
};

const ALGORITHMS: Record<number, string> = {
  1: 'RSA',
  2: 'RSA',
  3: 'RSA',
  16: 'ElGamal',
  17: 'DSA',
  18: 'ECDH',
  19: 'ECDSA',
  22: 'EdDSA',
};

const EMPTY: BackupKeyView = {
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
  reason: null,
};

/** One `--with-colons` field, by the 1-based position GnuPG documents. */
function field(line: string, position: number): string {
  return line.split(':')[position - 1] ?? '';
}

function iso(epoch: string): string | null {
  const seconds = Number(epoch);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const at = new Date(seconds * 1000);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export type PublicKeyRecord = {
  keyId: string;
  algorithm: string | null;
  fingerprint: string | null;
  uid: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  capabilities: string | null;
};

/**
 * The public key records in `gpg --with-colons --show-keys` output.
 *
 * Only `pub`, `fpr` and `uid` lines are read. A `sec`, `ssb` or `sub` line ends the current
 * record, so a subkey's fingerprint or a (never expected) secret-key line can never be
 * attributed to the primary key this function reports on.
 */
export function parsePublicKeys(colonOutput: string): PublicKeyRecord[] {
  const keys: PublicKeyRecord[] = [];
  let current: PublicKeyRecord | null = null;
  for (const raw of String(colonOutput ?? '').split(/\r?\n/)) {
    if (!raw.includes(':')) continue;
    const type = raw.slice(0, raw.indexOf(':'));
    if (type === 'pub') {
      const bits = Number(field(raw, 3));
      const label = ALGORITHMS[Number(field(raw, 4))] ?? `algorithm ${field(raw, 4)}`;
      current = {
        keyId: field(raw, 5),
        algorithm: Number.isFinite(bits) && bits > 0 ? `${label} ${bits}` : label,
        fingerprint: null,
        uid: null,
        createdAt: iso(field(raw, 6)),
        expiresAt: iso(field(raw, 7)),
        capabilities: field(raw, 12) || null,
      };
      keys.push(current);
      continue;
    }
    if (type === 'sec' || type === 'ssb' || type === 'sub') {
      current = null;
      continue;
    }
    if (!current) continue;
    if (type === 'fpr') {
      const fingerprint = field(raw, 10);
      if (fingerprint) current.fingerprint = fingerprint;
    } else if (type === 'uid') {
      const uid = field(raw, 10);
      if (uid) current.uid = uid;
    }
  }
  return keys;
}

/** Days until `expiresAt`, floored, relative to `now`. Negative once it has passed. */
function daysBetween(now: Date, expiry: Date): number {
  return Math.floor((expiry.getTime() - now.getTime()) / 86_400_000);
}

/**
 * The verdict for one key.
 *
 * `no-expiry` is a real answer, not a missing one: the current key was generated without an
 * expiration date, which the rotation policy in `docs/backup/gpg-key-rotation.md` replaces
 * with a two-year lifecycle. It is reported as its own status so a reader is never told
 * "ok" about a key that will never expire on its own.
 */
export function readKeyStatus(
  colonOutput: string,
  {
    now = new Date(),
    recipient = '',
    warnDays = KEY_WARN_DAYS,
    urgentDays = KEY_URGENT_DAYS,
  }: ReadKeyStatusOptions = {},
): BackupKeyView {
  const keys = parsePublicKeys(colonOutput);
  if (keys.length === 0) {
    return { ...EMPTY, reason: 'no public key was found in the key material' };
  }
  const wanted = String(recipient ?? '').trim().toUpperCase();
  const key = wanted
    ? keys.find(
        (candidate) =>
          (candidate.fingerprint ?? '').toUpperCase() === wanted ||
          (candidate.keyId ?? '').toUpperCase() === wanted,
      )
    : keys[0];
  if (!key) {
    return { ...EMPTY, reason: `the key material does not contain ${recipient}` };
  }

  const base = {
    ...EMPTY,
    available: true,
    fingerprint: key.fingerprint,
    keyId: key.keyId || null,
    uid: key.uid,
    algorithm: key.algorithm,
    createdAt: key.createdAt,
  };

  if (!key.expiresAt) {
    return {
      ...base,
      status: 'no-expiry',
      note:
        'This key carries no expiration date. The rotation policy requires a two-year expiry, ' +
        'so it can never become due by itself; rotate it deliberately.',
    };
  }
  const expiry = new Date(key.expiresAt);
  if (Number.isNaN(expiry.getTime())) {
    return { ...base, status: 'unknown', note: 'The key records an expiration date that does not parse.' };
  }
  const daysRemaining = daysBetween(now, expiry);
  if (daysRemaining <= 0) {
    return {
      ...base,
      status: 'expired',
      expiresAt: key.expiresAt,
      daysRemaining,
      note: 'This key has expired. Archives encrypted to it still need its private key to be read, but it must not encrypt new ones.',
    };
  }
  const status: BackupKeyStatus =
    daysRemaining <= urgentDays ? 'urgent' : daysRemaining <= warnDays ? 'warning' : 'ok';
  return {
    ...base,
    status,
    expiresAt: key.expiresAt,
    daysRemaining,
    note:
      status === 'ok'
        ? null
        : `This key expires in ${daysRemaining} day(s); start the rotation before it does.`,
  };
}

/**
 * The public key to report on.
 *
 * THE REPOSITORY COPY IS THE FALLBACK, AND IT IS NOT A SECRET. A public key is meant to be
 * published — it is what every archive is encrypted to. Keeping it in the tree means the console
 * can report the key's identity and expiry on a host that holds no configuration at all, and the
 * value it reports is the key the workflow encrypts to. A configured file that cannot be read is
 * still an error: falling back there would hide a misconfiguration behind a plausible answer.
 */
function keyMaterial(): { armored: string | null; reason: string | null } {
  const inline = (process.env.BACKUP_GPG_PUBLIC_KEY ?? '').trim();
  if (inline) return { armored: inline, reason: null };
  const configured = (process.env.BACKUP_GPG_KEY_FILE ?? '').trim();
  const file = configured || path.resolve(import.meta.dirname, '../../assets/backup-public-key.asc');
  try {
    return { armored: readFileSync(file, 'utf8'), reason: null };
  } catch (error) {
    const detail = (error as Error).message;
    return {
      armored: null,
      reason: configured
        ? `The configured public key file could not be read (${detail}).`
        : `The repository public key could not be read (${detail}).`,
    };
  }
}

/**
 * A Windows path in the form the MSYS GnuPG that Git Bash installs understands.
 *
 * `C:\Users\...` and `C:/Users/...` are both read as RELATIVE by that build (it looks for the
 * keybox under the current directory), while `/c/Users/...` is absolute to it. The native
 * Windows build and Linux accept the first form, so this is only ever tried second.
 */
function msysPath(value: string): string | null {
  const forward = value.replace(/\\/g, '/');
  const match = /^([A-Za-z]):\//.exec(forward);
  return match ? `/${match[1]!.toLowerCase()}/${forward.slice(3)}` : null;
}

/**
 * `gpg --show-keys` against a throwaway home directory, tolerating both Windows path forms.
 *
 * The first attempt is the plain temp path, which is correct on Linux and for the native
 * Windows build. On a Windows host where that build is not the one on PATH, the MSYS form is
 * retried once; a genuine key problem fails both attempts and is reported from the last one.
 */
function showKeys(gpgBinary: string, home: string, armored: string) {
  const attempts = [home];
  if (process.platform === 'win32') {
    const alternative = msysPath(home);
    if (alternative) attempts.push(alternative);
  }
  let last;
  for (const homedir of attempts) {
    last = spawnSync(gpgBinary, ['--homedir', homedir, '--batch', '--with-colons', '--show-keys'], {
      input: armored,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    if (last.status === 0 || last.error) return last;
  }
  return last!;
}

/**
 * The configured key's status, read through GnuPG in a throwaway home directory.
 *
 * A separate home directory is the point: `--show-keys` does not need the owner's keyring, so
 * this can neither read a private key nor disturb an agent. The directory is removed before
 * returning, on every path.
 */
export function readConfiguredKeyStatus(
  options: ReadKeyStatusOptions = {},
  gpgBinary = process.env.GPG_BIN || 'gpg',
): BackupKeyView {
  const { armored, reason } = keyMaterial();
  if (!armored) return { ...EMPTY, reason };
  let home: string | null = null;
  try {
    home = mkdtempSync(path.join(os.tmpdir(), 'inventory-ai-key-'));
    const result = showKeys(gpgBinary, home, armored);
    if (result.error) {
      return { ...EMPTY, reason: `GnuPG could not be run on this host (${result.error.message}).` };
    }
    if (result.status !== 0) {
      const detail = String(result.stderr ?? '').trim().split('\n')[0] || `exit ${result.status}`;
      return { ...EMPTY, reason: `GnuPG could not read the public key (${detail}).` };
    }
    return readKeyStatus(String(result.stdout ?? ''), options);
  } catch (error) {
    return { ...EMPTY, reason: `The key status could not be read (${(error as Error).message}).` };
  } finally {
    if (home) rmSync(home, { recursive: true, force: true });
  }
}

/** One sentence for a log line or an email body; never key material. */
export function describeKeyStatus(view: BackupKeyView): string {
  if (!view.available) return `Backup encryption key: status unavailable — ${view.reason ?? 'unknown reason'}`;
  const identity = view.fingerprint ?? view.keyId ?? 'unknown fingerprint';
  if (view.status === 'no-expiry') {
    return `Backup encryption key ${identity} has no expiration date; it cannot become due on its own.`;
  }
  if (view.status === 'expired') {
    return `Backup encryption key ${identity} EXPIRED on ${view.expiresAt}.`;
  }
  return `Backup encryption key ${identity} expires on ${view.expiresAt} (${view.daysRemaining} day(s), ${view.status}).`;
}

export default { KEY_URGENT_DAYS, KEY_WARN_DAYS, describeKeyStatus, parsePublicKeys, readConfiguredKeyStatus, readKeyStatus };

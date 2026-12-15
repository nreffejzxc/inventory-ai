// `npm run backup:recipients` — every archive in R2 must name a key we still hold.
//
// WHY. An archive encrypted to a key nobody has is a file, not a backup, and it fails
// silently: the object is present, the sidecar matches, the manifest inside is perfect,
// and the loss shows up only on the day someone needs the archive. Proving an archive is
// readable costs the passphrase and a real decrypt (`backup:db:encrypted --verify`, then
// the drill). This command proves the necessary half cheaply — an OpenPGP message names
// its recipient key id in the clear in its first packet, so `gpg --list-packets` reads it
// with no private key, no passphrase and no agent, and only the first kilobyte of each
// object has to be fetched.
//
// WHAT IT DOES NOT PROVE. That the key can decrypt the archive. A key that is held but
// whose passphrase is lost, or an encryption subkey that has expired, still reads OK
// here. `--verify` and the drill are what turn "the right key" into "the right bytes".
//
// THE COMPARISON IS AGAINST SECRET KEYS. A keyid present in `gpg --list-secret-keys` is
// one this machine can actually decrypt with; a public key alone unlocks nothing, so it
// is not counted as custody.
//
// Usage:
//   npm run backup:recipients
//   npm run backup:recipients -- --remote=R2:inventoryai-backups/backups
//
// Exit codes: 0 every archive names a key we hold; 1 an archive names a key we do not
// hold, or its recipient cannot be read; 2 not configured (no rclone, no credential, no
// archives in the bucket).
import 'dotenv/config';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REMOTE = 'R2:inventoryai-backups/backups';
const ARCHIVE_NAME = /\.tar\.gz\.gpg$/i;
/** Enough for the first packet of any message this project writes; one ranged read per object. */
const PREFIX_BYTES = 4096;

function usage() {
  console.log(`Usage:
  npm run backup:recipients                       inspect every archive in ${DEFAULT_REMOTE}
  npm run backup:recipients -- --remote=<path>    inspect another rclone path

Each archive is judged by the key id it is encrypted to, read with \`gpg --list-packets\`
and no passphrase, and compared with the secret keys in this machine's keyring.

Exit codes: 0 every archive names a held key; 1 an unknown recipient or an unreadable
archive; 2 not configured.`);
}

function fail(message, code = 1) {
  console.error(`[recipients] ${message}`);
  process.exit(code);
}

function info(message) {
  console.log(`[recipients] ${message}`);
}

function parseArgs(argv) {
  const options = { remote: DEFAULT_REMOTE, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--remote=')) options.remote = arg.slice('--remote='.length);
    else fail(`unknown argument "${arg}". Run with --help.`, 2);
  }
  return options;
}

/** Run a command, capturing both streams; resolves with the exit code instead of throwing on it. */
async function capture(command, args, { stdin } = {}) {
  const child = spawn(command, args, {
    cwd: serverRoot,
    env: process.env,
    stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  const out = [];
  const err = [];
  child.stdout?.on('data', (chunk) => out.push(chunk));
  child.stderr?.on('data', (chunk) => err.push(chunk));
  if (stdin) {
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdin);
  }
  const code = await new Promise((resolve, reject) => {
    child.on('error', (error) => {
      if (error.code !== 'ENOENT') {
        reject(error);
        return;
      }
      // A missing binary is the "not configured" case, so it must exit 2 (see Exit codes).
      const missing = new Error(
        `"${command}" could not be run (ENOENT). Install ${command} and ensure it is on PATH.`,
      );
      missing.exitCode = 2;
      reject(missing);
    });
    child.on('close', (value) => resolve(value));
  });
  return {
    code,
    stdout: Buffer.concat(out),
    stderr: Buffer.concat(err).toString('utf8').trim(),
  };
}

/** Key ids this machine holds a secret for, upper-case hex, from `gpg --list-secret-keys`. */
export function parseSecretKeyIds(colonListing) {
  const ids = new Set();
  for (const line of colonListing.split(/\r?\n/)) {
    const fields = line.split(':');
    // sec/ssb (a full fingerprint is present) and sub/ssb (a subkey without one); field 5 is the id.
    if (!/^(sec|ssb|sub)$/.test(fields[0])) continue;
    const id = (fields[4] ?? '').trim().toUpperCase();
    if (/^[0-9A-F]{16}$/.test(id)) ids.add(id);
  }
  return ids;
}

/** Recipient key ids named by an OpenPGP message, from `gpg --list-packets` output. */
export function parseRecipientKeyIds(packetListing) {
  const ids = new Set();
  for (const line of packetListing.split(/\r?\n/)) {
    if (!line.startsWith(':pubkey enc packet:')) continue;
    const match = /\bkeyid ([0-9A-Fa-f]{16})\b/.exec(line);
    if (match) ids.add(match[1].toUpperCase());
  }
  return [...ids];
}

async function listArchives(remote) {
  const listing = await capture('rclone', ['lsf', remote, '--files-only']);
  if (listing.code !== 0) {
    fail(
      `could not list "${remote}" (rclone exit ${listing.code})` +
        `${listing.stderr ? `: ${listing.stderr.split('\n')[0]}` : ''}. Is the read-only R2 credential in server/.env?`,
      2,
    );
  }
  return listing.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((name) => name && ARCHIVE_NAME.test(name))
    .sort();
}

/** The recipient key ids of one archive, read from its first bytes. */
async function recipientKeyIds(remote, name) {
  const head = await capture('rclone', ['cat', '--count', String(PREFIX_BYTES), `${remote}/${name}`]);
  if (head.code !== 0 || head.stdout.length === 0) {
    return { error: `rclone could not read the object (exit ${head.code})` };
  }
  // A truncated stream is expected and makes gpg exit non-zero; the packets it parsed
  // before the end are the answer, so the exit code is deliberately not checked.
  const packets = await capture('gpg', ['--batch', '--no-tty', '--list-packets'], {
    stdin: head.stdout,
  });
  const text = packets.stdout.toString('utf8');
  const ids = parseRecipientKeyIds(text);
  if (ids.length === 0) {
    return { error: `no recipient packet found${packets.stderr ? ` — ${packets.stderr.split('\n')[0]}` : ''}` };
  }
  return { ids };
}

async function secretKeyIds() {
  const listing = await capture('gpg', ['--batch', '--no-tty', '--with-colons', '--list-secret-keys']);
  if (listing.code !== 0) {
    fail(
      `gpg --list-secret-keys failed (exit ${listing.code})` +
        `${listing.stderr ? `: ${listing.stderr.split('\n')[0]}` : ''}`,
      2,
    );
  }
  return parseSecretKeyIds(listing.stdout.toString('utf8'));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const remote = options.remote.replace(/\/+$/, '');
  const held = await secretKeyIds();
  if (held.size === 0) {
    fail('this keyring holds no secret key, so no archive can be decrypted here. Nothing checked.', 2);
  }

  const archives = await listArchives(remote);
  if (archives.length === 0) {
    fail(`no "*.tar.gz.gpg" archive under "${remote}". Nothing checked.`, 2);
  }

  info(`${archives.length} archive(s) under ${remote}`);
  info(`held secret key id(s): ${[...held].sort().join(', ')}`);
  console.log('');

  const unknown = [];
  const unreadable = [];
  for (const name of archives) {
    const result = await recipientKeyIds(remote, name);
    if (result.error) {
      unreadable.push(name);
      console.log(`${name}  UNREADABLE  ${result.error}`);
      continue;
    }
    const missing = result.ids.filter((id) => !held.has(id));
    if (missing.length > 0) {
      unknown.push(name);
      console.log(`${name}  UNKNOWN KEY ${result.ids.join(', ')}  (not in this keyring)`);
    } else {
      console.log(`${name}  OK          ${result.ids.join(', ')}`);
    }
  }

  console.log('');
  info(
    `${archives.length} checked: ${archives.length - unknown.length - unreadable.length} encrypted to a held key, ` +
      `${unknown.length} to a key this machine does not have, ${unreadable.length} unreadable.`,
  );
  if (unknown.length > 0 || unreadable.length > 0) {
    info('A key we do not hold means those archives cannot be restored from this machine.');
    process.exit(1);
  }
  info('Every archive names a key this machine holds. That is not proof it decrypts: run the drill.');
}

// Only run when executed directly, so the parsers above can be imported by the test suite.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error) => {
    fail(error instanceof Error ? error.message : String(error), error?.exitCode ?? 1);
  });
}

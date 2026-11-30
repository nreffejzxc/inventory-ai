// `node scripts/check-backup-key.mjs` — is the archive encryption key still valid?
//
// WHY THIS IS ITS OWN COMMAND. The backup workflow encrypts to a PUBLIC key and never needs
// the expiry date to succeed, so an expiring key produces healthy-looking runs right up to
// the moment `gpg --encrypt` starts refusing. The owner asked for the key to be checked,
// warned about and rotated before that happens, and the schedule has to answer "when does
// this key expire" on its own — once, in one place — rather than in a wiki paragraph.
//
// WHAT IT READS. Only `BACKUP_GPG_PUBLIC_KEY` (armoured, the same secret the backup step
// imports) or `BACKUP_GPG_KEY_FILE`. GnuPG runs in a temporary home directory, so this can
// never read the private key or ask for the passphrase, and it prints no key material.
//
// `--notify` sends the owner one email when the key is inside the warning window or has
// expired. Notification is best-effort and never changes the exit status: a mail outage must
// not make a key look healthier or unhealthier than it is.
//
// EXIT STATUS. 0 when the key is fine, inside its warning window, or carries no expiry (that
// last one is reported loudly but is not an outage); 1 when the key has expired or no key
// could be read. A workflow step that runs this with `continue-on-error` still sees the code
// in its log without letting a key problem suppress the backup itself.
import 'dotenv/config';

import { describeKeyStatus, readConfiguredKeyStatus } from '../src/services/backupKeyStatus.service.ts';
import { isMailConfigured, sendOperationalAlertEmail } from '../src/services/mail/index.ts';

const COMMAND = 'check:backup-key';

function argValue(name) {
  const prefix = `${name}=`;
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

function warn(message) {
  console.warn(`[${COMMAND}] ${message}`);
}

/** The mail that has to arrive BEFORE the key lapses. No key material, no passphrase. */
function notification(view) {
  const identity = view.fingerprint ?? view.keyId ?? 'unknown fingerprint';
  const expired = view.status === 'expired';
  const subject = expired
    ? 'Inventory AI backup key has EXPIRED'
    : `Inventory AI backup key expires in ${view.daysRemaining} day(s)`;
  const lines = [
    expired
      ? 'The key that encrypts Inventory AI database backups has expired.'
      : 'The key that encrypts Inventory AI database backups is close to expiry.',
    '',
    `Fingerprint : ${identity}`,
    `Created     : ${view.createdAt ?? 'unknown'}`,
    `Expires     : ${view.expiresAt ?? 'no expiry recorded'}`,
    `Days left   : ${view.daysRemaining === null ? 'unknown' : view.daysRemaining}`,
    '',
    expired
      ? 'Runs that already produced archives are unaffected, but new archives must be encrypted to a replacement key. Existing archives still need this key’s private key to be read.'
      : 'Rotate the key before it expires. The procedure is docs/backup/gpg-key-rotation.md: generate the replacement with a two-year expiry, update BACKUP_GPG_PUBLIC_KEY and BACKUP_GPG_RECIPIENT, verify one new archive, and keep the old private key until the last archive it encrypted has left retention.',
    '',
    'No private key and no passphrase are included in this message, and this command never reads them.',
  ];
  return { subject, text: lines.join('\n') };
}

async function main() {
  const view = readConfiguredKeyStatus({
    recipient: argValue('--recipient') || process.env.BACKUP_GPG_RECIPIENT || '',
  });

  console.log(`[${COMMAND}] ${describeKeyStatus(view)}`);
  if (view.available) {
    console.log(
      `[${COMMAND}] identity: ${view.uid ?? 'unknown'} · created ${view.createdAt ?? 'unknown'} · ` +
        `expires ${view.expiresAt ?? 'never'}`,
    );
  }
  if (view.note) console.log(`[${COMMAND}] note: ${view.note}`);

  const shouldNotify = process.argv.slice(2).includes('--notify');
  const needsAttention = ['warning', 'urgent', 'expired'].includes(view.status);
  if (shouldNotify && needsAttention) {
    const to = (process.env.BACKUP_ALERT_EMAIL || '').trim();
    if (!to) {
      warn('nothing to notify: BACKUP_ALERT_EMAIL is not set.');
    } else if (!isMailConfigured()) {
      warn('nothing to notify: the mail provider is not configured.');
    } else {
      try {
        await sendOperationalAlertEmail({ to, ...notification(view) });
        console.log(`[${COMMAND}] notification sent to the configured backup-alert address.`);
      } catch (error) {
        // Deliberately not fatal: the key's status is the finding, the email is the courier.
        warn(`the notification could not be sent (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
  } else if (shouldNotify) {
    console.log(`[${COMMAND}] no notification needed for status "${view.status}".`);
  }

  if (!view.available || view.status === 'expired') {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[${COMMAND}] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

# GPG key rotation policy

This page is the owner-approved lifecycle for the key that encrypts Inventory AI database
backups. It covers the normal two-year cycle, the emergency procedure, and the automation
that warns before a key lapses. It never asks for, prints or stores a private key or a
passphrase, and no step here puts either one on GitHub, Render, a runner log or this
repository.

Related pages: [`gpg-key-management-guide.md`](gpg-key-management-guide.md) explains what the pieces
are; [`key-custody.md`](key-custody.md) records where the private key and passphrase are
kept; [`recovery-runbook.md`](recovery-runbook.md) uses them to restore an archive.

---

## 1. The policy

| Rule | Value |
| --- | --- |
| Normal key expiry | **2 years** from generation |
| Renewal | **before** the existing key expires — by default when 60 days remain, and urgently at 14 |
| Emergency rotation | immediately on suspected or confirmed compromise |
| Old private keys | kept until **every archive encrypted to them has left retention** (7 days, plus a margin) |
| Where keys live | private key + passphrase in **Bitwarden** and on paper held offline; public key in GitHub secrets and the repository |
| Never | private key or passphrase in GitHub, Render environment variables, source, logs, reports, chat or screenshots |

**The current key has no expiration date.** It was generated on 2026-11-27 without one, so it
cannot become due by itself. That is exactly the state this policy replaces: the next
rotation (normal or emergency) must create a key with a two-year expiry. Until then the
console reports the key as `no-expiry` rather than healthy, and the scheduled check warns in
the job log.

**Rotation is not retroactive protection.** A new key encrypts new archives only. Archives
already written with an older key stay readable only with that older key, and rotating a key
does not undo any exposure of an archive that was already leaked. Only re-encrypting an
archive with a new key changes what it takes to read it, and this project does not do that.

---

## 2. Expiration monitoring, and what is automated

Three readers answer "when does this key expire", all from the same parser
(`server/src/services/backupKeyStatus.service.ts`), so they cannot disagree:

| Reader | When it runs | What it does |
| --- | --- | --- |
| The backup workflow | every scheduled run, before the backup step | runs `node scripts/check-backup-key.mjs --notify`; logs the fingerprint, creation date, expiry and days remaining, and emails `BACKUP_ALERT_EMAIL` when the key is inside 60 days or has expired. `continue-on-error` keeps a key warning from suppressing a backup that is still possible |
| The platform console | whenever **Backups & restore** is opened | shows a `GPG key` card and one line with the identity, fingerprint, expiry and status (`ok`, `warning`, `urgent`, `expired`, `no-expiry`), or the reason the status is unavailable |
| A person | any time | `cd server && node scripts/check-backup-key.mjs` (add `--notify` to email the same warning) |

`check-backup-key.mjs` reads **only** the public key: `BACKUP_GPG_PUBLIC_KEY` (armoured, the
same secret the workflow imports) or `BACKUP_GPG_KEY_FILE`. GnuPG runs in a temporary home
directory, so the command cannot open the owner's keyring, cannot reach a private key and
cannot ask for a passphrase. Its exit status is `0` for `ok`, `warning`, `urgent` and
`no-expiry`, and `1` for `expired` or an unreadable key. A mail outage never changes that
status — the key's state is the finding, the email is only the courier.

Thresholds are constants in the service: `KEY_WARN_DAYS = 60` and `KEY_URGENT_DAYS = 14`.

---

## 3. Normal rotation, before expiry

The owner performs the steps that touch secret material. Nothing below prints a key or a
passphrase, and no step requires either one to be pasted anywhere except into Bitwarden.

1. **Confirm the current state.** Run the check above. It prints the fingerprint, creation
   date and expiry. On this machine, use the native GnuPG build with the backup keyring:
   `& "C:\Program Files\GnuPG\bin\gpg.exe" --homedir "C:\Users\jeffe\.gnupg" --list-secret-keys --with-colons`
   (Git Bash's own `gpg` cannot start an agent here; see `gpg-key-management-guide.md` §2).
2. **Generate the replacement** with a two-year expiry, on the owner's machine, with a
   passphrase typed into pinentry — never on a command line:
   `gpg --homedir "$HOME\.gnupg" --quick-generate-key "Inventory AI DB Backup <backup@inventory-ai.local>" rsa4096 encr 2y`
   Confirm the result with `--list-keys --with-colons` (it shows the new expiry).
3. **Record the new fingerprint** (40 hex characters). Ignore short key IDs and the email
   address; the fingerprint is the identity.
4. **Export only the public key** (`gpg --armor --export <new-fingerprint>`) and update
   the `BACKUP_GPG_PUBLIC_KEY` secret in GitHub. Update the `BACKUP_GPG_RECIPIENT` secret to
   the new fingerprint. Do not touch the private key material in either place — it never goes
   there.
5. **Update the local environment** (`server/.env`, git-ignored) with the new
   `BACKUP_GPG_RECIPIENT`, and keep `BACKUP_GPG_PUBLIC_KEY`/`BACKUP_GPG_KEY_FILE` pointing at
   the new public key so the console and the check report the new key.
6. **Verify one real backup end to end.** Dispatch the workflow manually (`force` is not
   needed if the interval guard would skip): the run must encrypt, upload to R2, read the
   archive back, match its SHA-256, record `offsite: "verified"` and then prune. A run that
   cannot encrypt to the new key fails loudly at the first step.
7. **Store the new private key and passphrase** in Bitwarden and on the offline paper copy,
   still separate from each other. Keep the old key's entries.
8. **Keep the old private key** until the last archive it encrypted has left retention. With
   the seven-day window, that is at least seven days after the last archive encrypted to it —
   wait for the retention pass to delete it, then one more full day as margin, before removing
   the old private key from Bitwarden.
9. **Retire the old key.** Only then: delete the old private key and passphrase from
   Bitwarden, and keep the old public key and its revocation certificate. Do not import the
   revocation certificate; keep it, as `gpg-key-management-guide.md` §5 explains.

**Do not delete the old private key at step 8.** A deleted private key cannot be recovered,
and an archive inside retention that was encrypted to it becomes unreadable.

---

## 4. Emergency rotation (suspected or confirmed compromise)

1. **Treat the affected key as compromised** and stop using it to encrypt: replace
   `BACKUP_GPG_PUBLIC_KEY` and `BACKUP_GPG_RECIPIENT` with the replacement as soon as it
   exists.
2. **Generate the replacement immediately** with the same command as normal rotation
   (two-year expiry) on the owner's machine. Do not reuse the compromised key's keyring.
3. **Replace the workflow's public key** (GitHub secrets) and the local `server/.env`
   recipient, exactly as in normal rotation.
4. **Verify a new encrypted backup** the same way: dispatch the workflow and confirm the run
   records `offsite: "verified"` with the new fingerprint in the job log.
5. **Assess the archives that may have been exposed.** List the archives encrypted to the
   compromised key (`rclone lsf r2:inventoryai-backups/backups`), and record which ones fall
   inside the seven-day window and which are already gone. Rotating a key does not make an
   exposed archive unreadable; assume it can be read and decide whether the data in it needs
   to be treated as exposed.
6. **Preserve or retire the compromised key according to what recovery still needs.** If any
   archive inside retention must still be restorable, keep the compromised private key (in
   Bitwarden) until that archive has left retention; then retire it. If the archives are no
   longer needed, retire it immediately and keep its revocation certificate.
7. **Record the incident** — date, the two fingerprints, what was rotated, which archives were
   considered exposed — without any key material, passphrase or archive contents.

If the compromise includes the passphrase, treat the private key as exposed too: a copied key
file plus a known passphrase is a usable key. The same steps apply.

---

## 5. What must not change

- The private key and passphrase never enter GitHub, Render environment variables, the
  repository, a runner, a log, a report or a chat. The workflow only ever imports the public
  key.
- No unprotected key is created "for automation".
- The recipient is verified by fingerprint, not by email or short key ID.
- The revocation certificate stays separate from the private key.
- Rotation does not rewrite history: old archives remain encrypted to old keys, and the
  retention window decides when the old private key may be retired.

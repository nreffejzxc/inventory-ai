# Security change note — 2026-12-04

Per the project's security-change rule (`CLAUDE.md` §6.10), every security configuration change gets
a dated note: what changed, which account or service was affected, when it happened, and how it was
verified. No credential value, private key, passphrase, API key, token or MFA code appears here, by
design. A GPG fingerprint is a public identifier rather than a secret, and is quoted so the change
can be checked against the key that is actually in use.

> **This note supersedes the GPG keys recorded in
> [`SECURITY_CHANGE_2026-11-27.md`](SECURITY_CHANGE_2026-11-27.md).** That note now carries a banner
> saying so and pointing here; its dated record below the banner is unchanged. The keys it names —
> `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` and the `34C51F2EF7AC0FDD0EBB2258AC1A9C013E389151` that
> replaced it on 2026-11-30 — no longer exist.

## 1. The backup encryption key was replaced

- **Service:** the GnuPG keyring on the owner's Windows machine (`~/.gnupg`, a junction into
  `C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg`), the `backup-daily` GitHub Actions workflow,
  and the archives in Cloudflare R2 (`r2:inventoryai-backups/backups`).
- **What changed:** the keyring now holds **one** key, generated on 2026-12-04:

  | | Value |
  | --- | --- |
  | Fingerprint | `E8990DA9908758B5898CA80EC73A87C7B922757C` |
  | Primary | `ed25519`, `[SC]`, created 2026-12-04, expires **2028-12-03** |
  | Encryption subkey | `cv25519`, `81439C6B25DA07BD`, fingerprint `57AD4933D3504DC8FEFDD28281439C6B25DA07BD` |
  | User ID | `jaffy <jeffernmalinaoqwe@gmail.com>` |
  | Protection | passphrase-protected (AES-256, iterated and salted S2K); no copy of the passphrase is stored on disk |

- **Keys that were removed, and stay removed:** `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26`,
  `34C51F2EF7AC0FDD0EBB2258AC1A9C013E389151`, `D5A1F71EFD97A3C7D444AB79EEEEACF562DBBDB9`,
  `983027810D0E0EF916EFFA5A6B3DE9F700C7CB58`, `4262CC9D834954CDDCC02756B78D898889ACE007` and
  `48EFE85DBE4F09B677231027A07C5544DD357118`. Their private halves are gone, so **every archive
  encrypted to one of them is permanently unreadable**. They are listed here so a reader who finds
  one of those fingerprints in an older document, log or archive header knows what it is.
- **Why the change:** after 2026-12-01 the keyring held no usable key at all — the passphrase escrow
  and the pair before it had been deleted — so the six-hourly workflow had nothing to encrypt to.
  The replacement restores encryption without reintroducing a stored passphrase.
- **Where the exports are** (the files, not their contents): the armored private-key export
  `~/inventory-ai-backups/gpg-keys/inventory-ai-private-E8990DA9.asc` (886 bytes) and the exported
  revocation certificate `~/inventory-ai-backups/gpg-keys/E8990DA9-revoke.asc` (288 bytes, reason
  `0x02` — key material compromised). Both are outside the repository and are not committed.

## 2. The two repository secrets were updated

- **Service:** GitHub Actions secrets on `nreffejzxc/inventory-ai`.
- **What changed:** `BACKUP_GPG_PUBLIC_KEY` and `BACKUP_GPG_RECIPIENT` were rewritten to the new key
  on **2026-12-05**, at `11:01:08Z` and `11:01:10Z` (`gh secret list` shows those timestamps; the
  values are not recorded here or anywhere in the repository). The recipient secret holds the
  40-character fingerprint above; the public-key secret holds its armored public half.
- **Why both:** the workflow imports the public key and then checks the recipient against that
  keyring, so a mismatch between the two fails the import step before the dump runs.

## 3. The new key was proven by decrypting a real archive

Encryption succeeding proves nothing on its own — `gpg` encrypts to a public key it cannot open. The
proof is a decryption with the private half:

1. The workflow was dispatched on `main` (`gh workflow run backup-daily.yml -f force=true`), run
   **47513536326**, and finished successfully at `2026-12-05T11:16:41Z`. Its import step printed
   `gpg: key C73A87C7B922757C: public key "jaffy <jeffernmalinaoqwe@gmail.com>" imported`, and the
   run recorded `offsite: verified` after re-downloading the object from R2 and matching its SHA-256.
2. The archive it produced is `inventoryai_prod_db-20261205T111605Z.tar.gz.gpg`, 2.1 MB, SHA-256
   `f1f97fafc6760cc84c35207c4b972bda113a686208c21787caca9ffa16d6cefa`.
3. `gpg --list-packets` on that object reports `encrypted with cv25519 key, ID 81439C6B25DA07BD` —
   the new key's encryption subkey, not a deleted one.
4. The object was decrypted on the owner's machine. The result is a 2.1 MB tar holding 38 compressed
   collection files plus `manifest.json`; all **37 manifest hashes matched**, covering 47,227
   documents across 37 collections. `users.jsonl.gz` holds 12 rows, matching the run's own log.
5. The passphrase is real: importing the exported private key into an empty `GNUPGHOME` and
   decrypting with an empty passphrase fails with `No passphrase given`. The successful decryption in
   step 4 did not prompt because `gpg-agent` held the passphrase cached at that moment; `gpgconf
   --kill gpg-agent` would force the prompt back.

## 4. What this change does not claim

- **No independent copy exists yet.** The keyring on this laptop is the only place the private key
  lives, and the passphrase has not been written into the password manager or on paper. Until that is
  done, losing this machine loses every archive ever made. The target state, with a status column, is
  [`backup/key-custody.md`](backup/key-custody.md) §2.
- **The deleted keys were not circumvented.** No attempt was made to recover archives encrypted to
  them; there is no private half to try.
- **Nothing else was rotated.** The MongoDB user and its password, the R2 API token, the Render
  environment, the Brevo key and the Firebase credential are unchanged, and no MFA material was
  created, copied or moved.
- **No secret was printed, pasted or stored** while verifying any of the above; the passphrase never
  left the pinentry prompt.

## 5. Where the current facts live

| Question | Document |
| --- | --- |
| How to create, export, verify, extend or revoke this key | [`backup/gpg-key-management-guide.md`](backup/gpg-key-management-guide.md) |
| What is stored where, and what is still missing | [`backup/key-custody.md`](backup/key-custody.md) |
| Which command does what, by fingerprint | [`backup/gpg-command-reference.md`](backup/gpg-command-reference.md) |
| Whether the backup pipeline runs and is restorable | [`backup/README.md`](backup/README.md) |
| What the controls do and do not prove | [`backup/security-and-limitations.md`](backup/security-and-limitations.md) |

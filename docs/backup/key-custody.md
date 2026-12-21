# Key custody — where the private key and passphrase are kept

This page is the owner's instruction sheet for the two things that make every
archive readable. It exists because **four copies of the data were backed up and
one copy of the key was not**: a backup you cannot decrypt is not a backup.

Read [`gpg-key-management-guide.md`](gpg-key-management-guide.md) for what the key and
passphrase *are*. This page is only about **where they live**.

---

## 1. The two secrets

| Secret | What it opens | If it is lost |
| --- | --- | --- |
| **Private key** — the one you create in step 4 of [`gpg-key-management-guide.md`](gpg-key-management-guide.md) | Every archive encrypted to its fingerprint | Those archives can never be read. There is no reset, no recovery, no support line |
| **Passphrase** (the one that unlocks that key) | The private key itself | The key file is present but unusable — effectively the same loss |

**State on 2026-12-05.** A key exists — fingerprint
`E8990DA9908758B5898CA80EC73A87C7B922757C`, created 2026-12-04, expires
2028-12-03 — and an armoured private-key export and a revocation certificate were
created in `~/inventory-ai-backups/gpg-keys` on 2026-12-05. What is **not** done
yet is the off-machine custody: the export has not been copied to a password
manager or to offline media, and the passphrase has no vault or paper copy. §3
and §4 are therefore still owner actions, not a description of a finished state.

Neither one may be stored with the archives. R2 holds ciphertext; the two things
that turn ciphertext back into a database must live somewhere else, in at least
two places that fail independently.

---

## 2. The owner's custody (decided 2026-11-30, not yet carried out)

| Place | What it is for | Status on 2026-12-05 |
| --- | --- | --- |
| **Bitwarden** | The armoured private-key export, as its own item | **Not stored yet** |
| **Bitwarden** (separate item) | The passphrase, kept apart from the key so one vault item does not expose both | **Not stored yet** |
| **Paper, held by the owner** | The passphrase, handwritten | **Not stored yet** |
| **Paper or offline media, held by the owner** | The armoured private-key export | **Not stored yet** |

Why these places: a password manager is off-machine, encrypted, and reachable
from any browser or phone; paper needs no power, no account and no provider, so
it survives a dead laptop, a dead vault and a forgotten password. The export and
the passphrase are deliberately kept apart, so one lost bag does not lose both.

Two rules that make this custody real rather than nominal:

1. **The two copies must not fail together.** If the paper lives in the same bag
   as the laptop, it is not a second copy.
2. **A copy that has never been read back is a hope, not a copy.** See §5.

---

## 3. Creating the armoured private-key export

**The export exists.** Created 2026-12-05 with:

```bash
gpg --export-secret-keys --armor E8990DA9908758B5898CA80EC73A87C7B922757C > \
  ~/inventory-ai-backups/gpg-keys/inventory-ai-private-E8990DA9.asc
```

| Property | Value |
| --- | --- |
| Path | `C:\Users\jeffe\inventory-ai-backups\gpg-keys\inventory-ai-private-E8990DA9.asc` |
| Size | 886 bytes, `-----BEGIN PGP PRIVATE KEY BLOCK-----` |
| Contents | primary key `C73A87C7B922757C` and encryption subkey `81439C6B25DA07BD` |
| Protection | passphrase — AES-256 `iter+salt S2K`, on both halves |
| Verified | imported into an empty throwaway `GNUPGHOME`; the same two keygrips appeared (`A361C627…`, `05F35C09…`) |
| Round trip | encrypted to the key and decrypted again with the passphrase; output matched |

A raw file in `private-keys-v1.d` is GPG-agent format and is **not** a portable
export. The `.asc` above is the portable copy; treat it as the key itself,
because anyone holding it and the passphrase can read every archive.

**Still to do:** copy that file off this machine — a password-manager item or a
secure note, plus one offline medium (USB or paper). Keeping the working copy in
the folder is fine; it is simply not an off-machine copy. Do **not** put it in
OneDrive, Drive, R2 or the repository: those are where the archives live.

## 4. Storing the passphrase

- Type it into the Bitwarden item by hand. Do not copy it through the clipboard
  if you can avoid it, and never paste it into a chat, a document, a ticket or a
  commit.
- Write it on paper **yourself**, in your own hand, and keep that paper where
  only you can reach it.
- Record only **that** the copy exists and **where** — never the value — in
  `docs/backup/SECURITY-CHANGE-2026-11-30.md` if a dated note is written.

The DPAPI blob at `secrets\gpg-passphrase.dpapi` is **gone with the previous
key**. Even when it existed it was a convenience copy bound to this Windows
account on this machine, **not** a recovery copy, and it could not be read from
another machine or another Windows profile. The current key's passphrase has no
stored copy anywhere yet; that is the gap §4 above closes.

---

## 5. Proving the copies work

A copy is proven only when it is read back and used. Do this once, then on any
date you change the vault or the paper:

1. **Bitwarden → the passphrase item.** Read it and confirm it is the passphrase,
   not a placeholder.
2. **Bitwarden → the key item.** Download the attachment.
3. **Import it into a throwaway keyring**, never the working one:

   ```bash
   export GNUPGHOME=$(mktemp -d)
   gpg --import private.asc
   gpg --list-secret-keys --with-colons <YOUR-FINGERPRINT>
   ```

4. **Decrypt one real archive with that keyring and the passphrase from the
   paper copy.** The shipped command is:

   ```powershell
   $env:PATH = "C:\Program Files\Git\usr\bin;$env:PATH"
   node server\scripts\backup-db-encrypted.mjs --verify="<path to one archive>.tar.gz.gpg"
   ```

   It checks the sidecar, decrypts, lists, extracts and compares the plaintext
   with `manifest.json`. Then delete the plaintext it extracted.
5. **Delete the probe keyring** (`rm -rf "$GNUPGHOME"`) so a throwaway copy of the
   private key does not become a permanent one.

If step 4 succeeds, the custody is real: a machine that is not this laptop, using
a key from Bitwarden and a passphrase from paper, opened an archive.

---

## 6. What this does **not** fix

| Still true after this custody | Why |
| --- | --- |
| Bitwarden account compromise exposes the key **and** the passphrase | Both are in the vault; that is the trade for having them off-machine. Use a strong master password and 2FA |
| The paper copy can be lost, photographed or thrown away | Physical custody is only as good as the place it is kept |
| R2 remains a single offsite destination | One provider, one token, one failure mode. The workflow fails loudly, and `GET /api/health/backup` answers 503 when no fresh verified archive exists; `GET /api/health/backup-cadence` answers 503 when verified automated delivery is overdue |
| Restoring **production** is still unsupported | `restore:db` refuses production by design; only `inventoryai_test_db` and `inventoryai_dev_db` are accepted |
| No stored passphrase any more | The DPAPI blob was removed with the key; the password manager and the paper copy are now the only sources |

Once the export and the passphrase live off this machine, losing the laptop costs
you the machine, not the data. That is the whole point of this page — and it is
not true until those copies exist. On 2026-12-05 the key and the export exist;
the off-machine copies do not.

## 7. The second keyring under `%APPDATA%` (found 2026-12-09)

There are **two** GnuPG home directories on this laptop, and this page described only one.

| | Documented | Second copy |
| --- | --- | --- |
| Path | `C:\Users\jeffe\.gnupg` → junction to `Desktop\Inventory-AI-Backup-Keys\gnupg` | `%APPDATA%\gnupg` |
| Keygrips | `A361C627…` (primary), `05F35C09…` (encryption subkey) | the same two |
| File sizes | 422 B, 429 B | 554 B, 563 B |
| Written | 2026-12-04 11:20 | 2026-12-05 18:26 |
| Header | `(protected-private-key …)`, `Created: 20261204T032045` | identical |

**It is the same key pair, not a second key.** `gpg --list-keys --with-keygrip` maps `A361C627…` to
primary `E8990DA9…` and `05F35C09…` to subkey `57AD4933…81439C6B`, and `%APPDATA%\gnupg` holds exactly
those two files. Both are passphrase-protected. The copies are 9 bytes larger, so the protection
encoding differs — most likely a different passphrase or a different S2K setting.

**Which one GnuPG uses.** `gpg --version` reports `Home: C:\Users\jeffe\.gnupg`, and `GNUPGHOME` is
unset, so the live keyring is the junction to the Desktop folder. `%APPDATA%\gnupg` is a stray homedir
that something created the next day, most likely a GnuPG run that resolved the Windows default home
instead of the junction.

**What it means.** Key material sits outside the custody this page describes, so the page understated
where copies exist. If the two passphrases differ, a recovery attempt from the wrong copy fails with a
"bad passphrase" error that looks like key damage.

**What to do, in this order.**

1. Open the Desktop copy and confirm the working passphrase opens it. Do not touch `%APPDATA%` first.
2. Then either delete `%APPDATA%\gnupg` (owner approval required) or record it here as a known second
   copy. Deleting it before step 1 could destroy the only copy a passphrase opens.
3. Keep the USB export as the off-machine custody; a second folder on the same laptop is not one.

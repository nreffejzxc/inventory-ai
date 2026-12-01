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

**Nothing is stored yet.** On 2026-12-01 the keyring holds no key and this folder
holds no export, no revocation certificate and no passphrase blob; the previous
key and every archive it opened were removed. §3 and §4 therefore describe what
to do **once the guide's step 4 has created a key**, not a state that exists now.

Neither one may be stored with the archives. R2 holds ciphertext; the two things
that turn ciphertext back into a database must live somewhere else, in at least
two places that fail independently.

---

## 2. The owner's custody (decided 2026-11-30)

| Place | What it holds | Why it is there |
| --- | --- | --- |
| **Bitwarden** | The armoured private-key export, as its own item | Off-machine, encrypted, reachable from any browser or phone |
| **Bitwarden** (separate item) | The passphrase | Kept apart from the key so one shared vault item does not expose both at once |
| **Paper, held by the owner** | The passphrase, handwritten | No power, no account, no provider. Survives a dead laptop, a dead vault and a forgotten password |
| **Paper or offline media, held by the owner** | The armoured private-key export | Physical custody the owner controls personally |

Two rules that make this custody real rather than nominal:

1. **The two copies must not fail together.** If the paper lives in the same bag
   as the laptop, it is not a second copy.
2. **A copy that has never been read back is a hope, not a copy.** See §5.

---

## 3. Creating the armoured private-key export

**There is no export in the key folder.** The listing on 2026-12-01 shows no
`.asc`, no `.key`, no `.rev` and no `.dpapi` file at all — the key itself was
removed. A raw file in `private-keys-v1.d` is GPG-agent format and is **not** a
portable export anyway.

An export must be created before it can be stored anywhere. It is a deliberate,
sensitive action — it writes the unencrypted-by-anything-but-the-passphrase key
to a file — so it is the owner's step, not an automatic one.

Run it in **Git Bash**, as the guide's step 7 shows. This machine has two GPG
installations, and Git Bash's `gpg` (`/usr/bin/gpg`) is the one whose keyring is
`C:\Users\jeffe\.gnupg`:

```bash
mkdir -p ~/inventory-ai-backups/gpg-keys
gpg --armor --export-secret-keys <YOUR-FINGERPRINT> > ~/inventory-ai-backups/gpg-keys/private.asc
```

Then:

- **Upload that file to Bitwarden** as a file attachment on a new secure note
  (or paste the armoured text into the note body). Delete the Desktop copy
  afterwards, and empty the Recycle Bin.
- **Do not** put it in OneDrive, Drive, R2 or the repository. Those are the
  places the archives live; the key must not travel with them.
- Treat the `.asc` as the key itself: anyone holding it and the passphrase can
  read every archive.

> A file attachment needs a paid Bitwarden plan. On the free plan, paste the
> armoured text into a secure note — it is plain ASCII by design.

---

## 4. Storing the passphrase

- Type it into the Bitwarden item by hand. Do not copy it through the clipboard
  if you can avoid it, and never paste it into a chat, a document, a ticket or a
  commit.
- Write it on paper **yourself**, in your own hand, and keep that paper where
  only you can reach it.
- Record only **that** the copy exists and **where** — never the value — in
  `docs/backup/SECURITY-CHANGE-2026-11-30.md` if a dated note is written.

The DPAPI blob at `secrets\gpg-passphrase.dpapi` is **gone with the key** (checked
2026-12-01: the `secrets` folder holds only the two heartbeat URLs and
`rclone-client.json`). Even when it existed it was a convenience copy bound to
this Windows account on this machine, **not** a recovery copy, and it could not
be read from another machine or another Windows profile.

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
| R2 remains a single offsite destination | One provider, one token, one failure mode. The workflow fails loudly, and `GET /api/health/backup` answers 503 |
| Restoring **production** is still unsupported | `restore:db` refuses production by design; only `inventoryai_test_db` and `inventoryai_dev_db` are accepted |
| No stored passphrase any more | The DPAPI blob was removed with the key; the password manager and the paper copy are now the only sources |

Once the key exists and its export plus passphrase live off this machine, losing
the laptop costs you the machine, not the data. That is the whole point of this
page — and it is not true until those copies exist.

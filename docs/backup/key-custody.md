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
| **Private key** `E3D7678CF84C0B844F8B59FD1F52688FAB449ECB.key` | Every archive ever encrypted to fingerprint `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` | Those archives can never be read. There is no reset, no recovery, no support line |
| **Passphrase** (the one that unlocks that key) | The private key itself | The key is present but unusable — effectively the same loss |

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

**There is no export in the key folder.** The folder listing on 2026-11-30 shows
`backup-public-key.asc` and the raw key file only; the raw file in
`private-keys-v1.d` is GPG-agent format and is **not** a portable export.

An export must be created before it can be stored anywhere. It is a deliberate,
sensitive action — it writes the unencrypted-by-anything-but-the-passphrase key
to a file — so it is the owner's step, not an automatic one.

Run it in **Git Bash or PowerShell with the MSYS GnuPG pinned**, because this
machine has two installations and only `C:\Users\jeffe\.gnupg` holds the key:

```powershell
$env:PATH = "C:\Program Files\Git\usr\bin;$env:PATH"
gpg --homedir "$HOME\.gnupg" --armor --export-secret-keys 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26 > "$HOME\Desktop\inventory-ai-backup-private.asc"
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

The DPAPI blob at `secrets\gpg-passphrase.dpapi` stays where it is: it is what
lets the scheduled restore drill run unattended. It is a convenience copy bound
to `EWQ\jeffe` on this machine, **not** a recovery copy. It cannot be read from
another machine or another Windows profile.

---

## 5. Proving the copies work

A copy is proven only when it is read back and used. Do this once, then on any
date you change the vault or the paper:

1. **Bitwarden → the passphrase item.** Read it and confirm it is the passphrase,
   not a placeholder.
2. **Bitwarden → the key item.** Download the attachment.
3. **Import it into a throwaway keyring**, never the working one:

   ```powershell
   $env:PATH = "C:\Program Files\Git\usr\bin;$env:PATH"
   $probe = Join-Path $env:TEMP "gpg-probe"
   gpg --homedir $probe --batch --import "$env:USERPROFILE\Downloads\inventory-ai-backup-private.asc"
   gpg --homedir $probe --list-secret-keys --with-colons 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
   ```

4. **Decrypt one real archive with that keyring and the passphrase from the
   paper copy.** The shipped command is:

   ```powershell
   $env:PATH = "C:\Program Files\Git\usr\bin;$env:PATH"
   node server\scripts\backup-db-encrypted.mjs --verify="<path to one archive>.tar.gz.gpg"
   ```

   It checks the sidecar, decrypts, lists, extracts and compares the plaintext
   with `manifest.json`. Then delete the plaintext it extracted.
5. **Delete the probe keyring** (`Remove-Item -Recurse $probe`) so a throwaway
   copy of the private key does not become a permanent one.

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
| DPAPI blob portability | Bound to `EWQ\jeffe`; it is not a recovery artefact and is not counted as one |

Losing the laptop now costs you the machine, not the data. That is the whole
point of this page.

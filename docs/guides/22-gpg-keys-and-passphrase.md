# GPG keys and passphrase

Standalone. Keys and passphrase only — nothing about backups, cloud or deployment.

## 1. Keyring — where the keys are

| Binary | Keyring |
|---|---|
| `C:\Program Files\Git\usr\bin\gpg.exe` (2.4.9) | `C:\Users\jeffe\.gnupg` — **use this one** |
| `C:\Program Files\GnuPG\bin\gpg.exe` (2.5.24) | `%APPDATA%\gnupg` |

`.gnupg` is a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`.

```powershell
$GPG     = "C:\Program Files\Git\usr\bin\gpg.exe"
$GPGCONF = "C:\Program Files\Git\usr\bin\gpgconf.exe"

& $GPGCONF --list-dirs homedir      # C:/Users/jeffe/.gnupg
```

Always use the full path: a bare `gpg` resolves to the other installation.

## 2. What a key is

- **Public** = padlock. **Private** = key.
- **Primary** `[SC]` = identity. **Subkey** `[E]` = encryption.
- **Fingerprint** = 40 hex digits = identity. **Key ID** = last 16. Never use the 8-digit form.
- **UID** = name/email — a label only.
- **Expiry** = last date for encryption; old data still decrypts.
- **Passphrase** = encrypts the private-key file. It is not stored in the key.

```
.gnupg\
├── pubring.db               public keys
├── private-keys-v1.d\*.key  private keys (keygrip is the filename)
├── openpgp-revocs.d\*.rev   revocation certificates
├── trustdb.gpg              trust
└── gpg-agent.conf           pinentry + cache
```

## 3. Create a key

**Passphrase:** 6 words (`word-word-word-word-word-word-7`). Write it on paper, 2 copies, different places.

```powershell
& $GPG --full-generate-key
```

| Prompt | Answer |
|---|---|
| kind | `1` |
| keysize | `4096` |
| valid for | `2y` |
| correct | `y` |
| Real name | `Inventory AI DB Backup 2027` |
| Email | `backup@inventory-ai.local` |
| Comment | Enter |
| Okay | `O` |
| pinentry | passphrase ×2 |

Output: `pub … [SC]`, `sub … [E]`, `revocation certificate stored as …`

## 4. Verify

```powershell
& $GPG --list-keys --keyid-format long --with-fingerprint
& $GPG --list-secret-keys --keyid-format long --with-fingerprint
```

Expect `pub` **and** `sec`, the same fingerprint, and `[expires: …]`.
Empty `--list-secret-keys` means the wrong keyring — see §1.

## 5. Passphrase

Asked on every use of the private key: decrypt, export, change.

```powershell
& $GPGCONF --kill gpg-agent     # clear the 10-minute cache
& $GPG --edit-key <FPR>         # passwd → save
```

Forgotten passphrase = no recovery.

## 6. Export and import

```powershell
& $GPG --armor --export <FPR> > .\public.asc
& $GPG --armor --export-secret-keys <FPR> > .\private.asc   # asks for the passphrase
& $GPG --show-keys --with-fingerprint .\public.asc           # verify
Get-FileHash .\private.asc -Algorithm SHA256                 # checksum

& $GPG --import .\public.asc
& $GPG --import .\private.asc
```

Private export: 2 copies, offline, never in cloud storage or chat.

## 7. Expiry, revoke, delete

```powershell
& $GPG --edit-key <FPR>        # expire → 2y → save
& $GPG --output .\revoke.asc --gen-revoke <FPR>
& $GPG --import .\revoke.asc
& $GPG --delete-secret-and-public-keys <FPR>
```

⚠️ Delete is permanent. Never delete a key while data encrypted to it still exists.

## 8. Commands

```powershell
# check
& $GPGCONF --list-dirs homedir
& $GPG --list-keys --keyid-format long --with-fingerprint
& $GPG --list-secret-keys --keyid-format long --with-fingerprint
& $GPG --fingerprint <FPR>
& $GPG --with-colons --list-keys
& $GPG --list-packets .\file.gpg

# make
& $GPG --full-generate-key

# move
& $GPG --armor --export <FPR> > .\public.asc
& $GPG --armor --export-secret-keys <FPR> > .\private.asc
& $GPG --import .\file.asc

# use
& $GPG --encrypt --recipient <FPR> --output .\out.gpg .\in.txt
& $GPG --decrypt .\out.gpg

# edit
& $GPG --edit-key <FPR>          # passwd / expire / save
& $GPG --quick-set-expire <FPR> 2y

# revoke / delete
& $GPG --output .\revoke.asc --gen-revoke <FPR>
& $GPG --import .\revoke.asc
& $GPG --delete-secret-and-public-keys <FPR>

# agent
& $GPGCONF --kill gpg-agent
& $GPGCONF --kill all
```

## 9. Glossary

| Term | Meaning |
|---|---|
| keyboxd | manages `pubring.db` |
| revocation | permanently retiring a key |
| armor | text format (`-----BEGIN…`) |
| packet | one OpenPGP data unit |
| keygrip | hash of the private key — the `.key` filename |

# GPG keys and passphrase

Standalone and self-contained. Every path, command, variable and secret name it
uses is stated here in full; it depends on no other document in this repository and
links to none.

Three things are at stake: the **public key**, the **private key** and the
**passphrase**. The Reference section after Step 4 says where each one goes.

Every step below is read-only until Step 5.

## Step 1 — Check whether GPG is installed

Three read-only commands. They change nothing; they only report.

```powershell
where.exe gpg          # every gpg.exe on PATH — there may be more than one
Get-Command gpg        # which one this shell would actually run
& "C:\Program Files\Git\usr\bin\gpg.exe" --version   # version of the binary this guide uses
```

| Result | Meaning | Do |
|---|---|---|
| One or more paths | GnuPG is installed | Step 3 |
| `INFO: Could not find files…` | nothing named `gpg` on `PATH` | Step 2 |
| `'gpg' is not recognized…` | same: not installed | Step 2 |
| First line `GnuPG 1.x` | too old: no `gpgconf`, no agent, no `--pinentry-mode` | Step 2 |
| `gpg` works but `gpgconf` is not found | the 2.x tools are incomplete | Step 2 |

`where.exe` may list the copy bundled with the Freebuff Desktop app
(`…\@codebufffreebuff-desktop\resources\git\usr\bin\gpg.exe`) first. That is not the
binary this guide pins — use the full path from Step 3.

## Step 2 — Install it when Step 1 finds nothing

### Step 2.1 — Install Git for Windows (recommended)

The pinned binary (`C:\Program Files\Git\usr\bin\gpg.exe`, GnuPG 2.4.9) ships with
Git for Windows, so this is the install that matches the rest of the guide:

```powershell
winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
```

- `winget install` — Windows' built-in package manager; no download hunting.
- `--id Git.Git` — the exact package identifier.
- `-e` — exact match only, so a similar name is never installed by accident.
- `--accept-…` — answers the licence and source prompts, so it can run unattended.

### Step 2.2 — Alternative: the native GnuPG build

Gpg4win installs `C:\Program Files\GnuPG\bin\gpg.exe` (2.5.24) and keeps its keyring
in `%APPDATA%\gnupg` — a **different keyring** from Step 3. Its package also brings
Kleopatra, which this guide does not use.

```powershell
winget install --id GnuPG.Gpg4win -e --accept-package-agreements --accept-source-agreements
```

Command-line tools only, without the GUI:

```powershell
winget install --id GnuPG.GnuPG -e --accept-package-agreements --accept-source-agreements
```

### Step 2.3 — Linux and macOS

```bash
sudo apt install gnupg      # Debian / Ubuntu
brew install gnupg          # macOS (Homebrew)
```

### Step 2.4 — Prove the install

Close and reopen the shell first: `PATH` is read once at start, so a new install is
invisible to an already-open window. Then repeat Step 1.

```powershell
& "C:\Program Files\Git\usr\bin\gpg.exe" --version     # must say gpg (GnuPG) 2.4.9 or newer
& "C:\Program Files\Git\usr\bin\gpgconf.exe" --version # must answer, not "not found"
```

A `gpg` without `gpgconf` cannot manage the agent, so no passphrase prompt will ever
appear. Both lines must work before Step 3.

## Step 3 — Keyring: where the keys live

| Binary | Keyring |
|---|---|
| `C:\Program Files\Git\usr\bin\gpg.exe` (2.4.9) | `C:\Users\jeffe\.gnupg` — **use this one** |
| `C:\Program Files\GnuPG\bin\gpg.exe` (2.5.24) | `%APPDATA%\gnupg` |

`.gnupg` is a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`.

```powershell
$GPG     = "C:\Program Files\Git\usr\bin\gpg.exe"     # the one binary this guide uses
$GPGCONF = "C:\Program Files\Git\usr\bin\gpgconf.exe" # the tool that manages the agent

& $GPGCONF --list-dirs homedir      # prints the keyring folder: C:/Users/jeffe/.gnupg
```

`&` calls the program named by a variable or a quoted path — needed because the path
contains spaces. Always use the full path: a bare `gpg` resolves to the other
installation and the other keyring.

## Step 4 — What a key is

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

## Reference — where each piece goes

| Piece | Comes from | Goes to | Never |
|---|---|---|---|
| **Public key** (`public.asc`, armored) | Step 8 export | GitHub secret **`BACKUP_GPG_PUBLIC_KEY`** — the daily workflow imports it | encrypts only, never decrypts |
| **Fingerprint** (40 hex) | Step 6 verify | GitHub secret **`BACKUP_GPG_RECIPIENT`**; `--recipient` on the backup command | not a secret, but must match the key exactly |
| **Private key** (`private.asc`) | Step 8 export | offline media only; import on a new machine to decrypt | never GitHub, the repository, chat or cloud |
| **Passphrase** | you, Step 5 | unlocks the private key: decrypt, export, change | never GitHub — the workflow has no passphrase variable |

Why: encryption needs only the public key, so
`.github/workflows/backup-daily.yml` imports `BACKUP_GPG_PUBLIC_KEY`, proves
`BACKUP_GPG_RECIPIENT` is in that keyring, and encrypts — it never holds a private
key or a passphrase. Decryption needs the private key **and** its passphrase, and
happens offline (Step 8 restores the key first).

That is the whole contract — two secret names and one workflow file, all named above.
Nothing in this guide needs another document opened beside it.

## Step 5 — Create a key

**Passphrase:** 6 words (`word-word-word-word-word-word-7`). Write it on paper, 2 copies, different places.

```powershell
& $GPG --full-generate-key   # interactive wizard: kind → size → expiry → name → passphrase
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

Output means: `pub … [SC]` is the primary key, `sub … [E]` the encryption subkey,
and `revocation certificate stored as …` names the file written into
`openpgp-revocs.d` — that file retires the key later (Step 9).

## Step 6 — Verify the key exists

```powershell
& $GPG --list-keys --keyid-format long --with-fingerprint         # public half present?
& $GPG --list-secret-keys --keyid-format long --with-fingerprint  # private half present?
```

- `--list-keys` — public keys only; `--list-secret-keys` — the private halves.
- `--keyid-format long` — print the 16-digit key ID instead of the old 8.
- `--with-fingerprint` — print the full 40-digit fingerprint, the actual identity.

Expect `pub` **and** `sec`, the same fingerprint, and `[expires: …]`.
An empty `--list-secret-keys` means the wrong keyring — see Step 3.

## Step 7 — Passphrase and the agent

The agent caches the passphrase for about 10 minutes; it is asked again on every use
of the private key (decrypt, export, change).

```powershell
& $GPGCONF --kill gpg-agent     # drop the cache, so the next use must ask again
& $GPG --edit-key <FPR>         # menu: passwd → new passphrase ×2 → save → quit
```

Forgotten passphrase = no recovery. There is no reset and no support path.

## Step 8 — Export and import

```powershell
& $GPG --armor --export <FPR> > .\public.asc               # public key as text (shareable)
& $GPG --armor --export-secret-keys <FPR> > .\private.asc  # private key; asks for the passphrase
& $GPG --show-keys --with-fingerprint .\public.asc         # prove the export is the right key
Get-FileHash .\private.asc -Algorithm SHA256               # checksum to detect a corrupt copy

& $GPG --import .\public.asc     # add a public key to this keyring
& $GPG --import .\private.asc    # restore a private key (needs its passphrase)
```

- `--armor` — write text (`-----BEGIN PGP…`) instead of binary, so it survives copy/paste.
- `--export` — public only; `--export-secret-keys` — the private half.
- `>` — PowerShell writes the output to a file.

Private export: 2 copies, offline, never in cloud storage or chat.

## Step 9 — Expiry, revoke, delete

```powershell
& $GPG --edit-key <FPR>        # expire → new date → save: pushes the expiry later
& $GPG --output .\revoke.asc --gen-revoke <FPR>   # build the revocation certificate
& $GPG --import .\revoke.asc                      # publish it: the key is now retired
& $GPG --delete-secret-and-public-keys <FPR>      # remove both halves from this keyring
```

- `--edit-key` — the menu for one key: `expire`, `passwd`, `save`, `quit`.
- `--gen-revoke` — creates the certificate; `--import` of it is what makes the key dead.
- `--delete-secret-and-public-keys` — removes the private half **before** the public one.

⚠️ Delete is permanent. Never delete a key while data encrypted to it still exists.
An expired key still decrypts old files; only a revocation retires it.

## Step 10 — Command reference

```powershell
# check — read-only
& $GPGCONF --list-dirs homedir                       # which keyring is in use
& $GPG --list-keys --keyid-format long --with-fingerprint        # public keys
& $GPG --list-secret-keys --keyid-format long --with-fingerprint # private keys
& $GPG --fingerprint <FPR>                           # one key's fingerprint
& $GPG --with-colons --list-keys                     # machine-readable listing
& $GPG --list-packets .\file.gpg                     # who a .gpg file is encrypted to

# make
& $GPG --full-generate-key                           # create a key pair

# move
& $GPG --armor --export <FPR> > .\public.asc         # export public
& $GPG --armor --export-secret-keys <FPR> > .\private.asc  # export private
& $GPG --import .\file.asc                           # import either half

# use
& $GPG --encrypt --recipient <FPR> --output .\out.gpg .\in.txt   # encrypt to the public key
& $GPG --decrypt .\out.gpg                           # decrypt (asks for the passphrase)

# edit
& $GPG --edit-key <FPR>                              # passwd / expire / save
& $GPG --quick-set-expire <FPR> 2y                   # same, one line

# revoke / delete
& $GPG --output .\revoke.asc --gen-revoke <FPR>      # create the revocation certificate
& $GPG --import .\revoke.asc                         # apply it
& $GPG --delete-secret-and-public-keys <FPR>         # remove the key pair

# agent
& $GPGCONF --kill gpg-agent                          # clear the passphrase cache
& $GPGCONF --kill all                                # restart every gpg component
```

## Step 11 — Glossary

| Term | Meaning |
|---|---|
| keyboxd | manages `pubring.db` |
| revocation | permanently retiring a key |
| armor | text format (`-----BEGIN…`) |
| packet | one OpenPGP data unit |
| keygrip | hash of the private key — the `.key` filename |

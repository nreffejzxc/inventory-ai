# GPG user guide — every output labelled

This guide is written so that, at any moment, you know **what you are looking at**.
Every command has a heading naming the information it retrieves, the exact command,
an example of a successful result, and a line-by-line explanation of that result.

**The five things you will be able to recognise immediately:**

| You want to say | Where it is shown |
| --- | --- |
| "THIS IS MY KEY ID" | Section 3.2 — also printed as section **2** of the helper |
| "THIS IS MY FINGERPRINT" | Section 3.3 — helper section **3** |
| "THIS IS MY PUBLIC KEY" | Section 4.2 — helper section **7** |
| "THIS IS MY PRIVATE KEY" | Section 4.4 — helper section **8** |
| "THIS IS MY PASSPHRASE" | Section 5 — it is the phrase **you** typed; GPG never prints it |

### The state of your keyring right now — checked, not assumed

On **2026-12-01** this laptop's keyring (`/c/Users/jeffe/.gnupg`) was checked with
read-only commands:

```text
gpg --list-keys        -> no output   (no public key)
gpg --list-secret-keys -> no output   (no private key)
private-keys-v1.d      -> 0 files     (no private key file on disk)
```

**Your old keys were removed, and no new key exists yet.** That is why this guide
contains **no real fingerprint, no real key ID and no passphrase**. Nothing here
invents values and calls them yours. The moment you finish Section 2, every command
below starts printing **your own** key, and the helper script in Section 0 labels
each part for you.

---

## How every command in this guide is written

Each command is presented with the same seven points, in the same order:

1. **A heading** naming the information you are about to see.
2. **The exact command**, ready to copy.
3. **What the command retrieves**, in one line.
4. **An example of a successful result.**
5. **How to read that result** — every number, letter and identifier explained.
6. **What to copy**, if anything.
7. **Where to save or paste it.**

A filled example, using the first command of Section 1:

> ### 1.1 WHICH GPG IS INSTALLED, AND WHICH VERSION
>
> **The command:**
> ```bash
> gpg --version
> ```
> **What it retrieves:** the program name, its version, and the folder holding your keys.
> **A successful result looks like:**
> ```text
> gpg (GnuPG) 2.4.9
> ...
> Home: /c/Users/jeffe/.gnupg
> ```
> **How to read it:**
> - `GnuPG 2.4.9` — the version. `2.4` or newer is what this guide expects.
> - `Home:` — the keyring folder. This is where your keys will live.
> **What to copy:** nothing.
> **Where it goes:** nowhere; it is a check.

---

## Section 0 — the one command that shows everything

This is the fastest way to answer "what am I looking at?". It is a small script
that prints your GPG facts in **labelled sections**, so no output is unexplained.

### 0.1 Save the helper script (one copy-paste)

```bash
mkdir -p ~/inventory-ai-backups/gpg-keys
cat > ~/inventory-ai-backups/gpg-keys/show-my-gpg.sh <<'SHOWMYGPG'
#!/usr/bin/env bash
# show-my-gpg.sh — print YOUR GPG information in labelled sections.
#
# Read-only by default. It never prints or stores a passphrase.
#
#   ./show-my-gpg.sh                    information + YOUR PUBLIC KEY
#   ./show-my-gpg.sh --private          also export and show YOUR PRIVATE KEY
#   ./show-my-gpg.sh --test-passphrase  test the passphrase (prints OK / WRONG only)

set -u

SHOW_PRIVATE=0
TEST_PASS=0
for arg in "$@"; do
  case "$arg" in
    --private) SHOW_PRIVATE=1 ;;
    --test-passphrase) TEST_PASS=1 ;;
    *) echo "Unknown option: $arg"; echo "Use: --private or --test-passphrase"; exit 2 ;;
  esac
done

GPGBIN=$(command -v gpg || true)
if [ -z "$GPGBIN" ]; then
  echo "GPG IS NOT INSTALLED. See Section 1 of the guide, then run this again."
  exit 1
fi
GPGCONF=$(command -v gpgconf || true)
KEYS_DIR="${KEYS_DIR:-$HOME/inventory-ai-backups/gpg-keys}"

line() { printf '=%.0s' $(seq 1 64); echo; }
title() { echo; line; echo "  $1"; line; }

HOMEDIR=$("$GPGBIN" --version | awk '/^Home:/{print $2}')
VERSION=$("$GPGBIN" --version | head -1)

FPR=$("$GPGBIN" --with-colons --fingerprint 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')

title "1. THE GPG I AM RUNNING"
echo "  Program      : $GPGBIN"
echo "  Version      : $VERSION"
echo "  Keyring      : $HOMEDIR"
echo "  (Keys made in another shell, or by Gpg4win, are NOT here.)"

if [ -z "$FPR" ]; then
  title "NO KEY FOUND IN THIS KEYRING"
  echo "  There is no public key here yet, so there is nothing to display."
  echo "  Next step: Section 2 of the guide — run  gpg --full-generate-key"
  exit 0
fi

PUB=$("$GPGBIN" --with-colons --list-keys "$FPR" 2>/dev/null | awk -F: '/^pub/{print; exit}')
SIZE=$(echo "$PUB" | cut -d: -f3)
ALGO=$(echo "$PUB" | cut -d: -f4)
KEYID=$(echo "$PUB" | cut -d: -f5)
CREATED=$(echo "$PUB" | cut -d: -f6)
EXPIRES=$(echo "$PUB" | cut -d: -f7)
CAPS=$(echo "$PUB" | cut -d: -f12)
UIDLINE=$("$GPGBIN" --with-colons --list-keys "$FPR" 2>/dev/null | awk -F: '/^uid/{print $10; exit}')
NAME=$(echo "$UIDLINE" | sed 's/[[:space:]]*<.*//')
EMAIL=$(echo "$UIDLINE" | sed -n 's/.*<\(.*\)>.*/\1/p')

case "$ALGO" in
  1|2|3) ALGONAME="RSA" ;;
  16) ALGONAME="ElGamal" ;;
  17) ALGONAME="DSA" ;;
  18) ALGONAME="ECDH (elliptic curve)" ;;
  19) ALGONAME="ECDSA (elliptic curve)" ;;
  22) ALGONAME="EdDSA (elliptic curve)" ;;
  *) ALGONAME="algorithm number $ALGO" ;;
esac

USAGE=""
case "$CAPS" in *[sS]*) USAGE="$USAGE sign" ;; esac
case "$CAPS" in *[cC]*) USAGE="$USAGE certify" ;; esac
case "$CAPS" in *[eE]*) USAGE="$USAGE encrypt" ;; esac
case "$CAPS" in *[aA]*) USAGE="$USAGE authenticate" ;; esac
USAGE=$(echo "$USAGE" | sed 's/^ //')

if [ -z "$EXPIRES" ] || [ "$EXPIRES" = "0" ]; then
  EXPIRES_HUMAN="never (no expiry date)"
else
  EXPIRES_HUMAN=$(date -d "@$EXPIRES" '+%Y-%m-%d  (%A, %d %B %Y)')
fi
CREATED_HUMAN=$(date -d "@$CREATED" '+%Y-%m-%d  (%A, %d %B %Y)')

title "2. THIS IS MY KEY ID"
echo "  $KEYID"
echo "  It is 16 characters: the last 16 of the fingerprint below."
echo "  GitHub does NOT use this value. It is for reading only."

title "3. THIS IS MY FINGERPRINT"
echo "  $FPR"
echo "  It is 40 characters, no spaces."
echo "  THIS is what goes into the GitHub secret BACKUP_GPG_RECIPIENT."

title "4. THIS IS MY KEY INFORMATION"
printf '  %-18s %s\n' "Name"            "$NAME"
printf '  %-18s %s\n' "Email"           "$EMAIL"
printf '  %-18s %s\n' "Key ID"          "$KEYID"
printf '  %-18s %s\n' "Fingerprint"     "$FPR"
printf '  %-18s %s\n' "Algorithm"       "$ALGONAME"
printf '  %-18s %s bits\n' "Key size"   "$SIZE"
printf '  %-18s %s\n' "Created"         "$CREATED_HUMAN"
printf '  %-18s %s\n' "Expires"         "$EXPIRES_HUMAN"
printf '  %-18s %s\n' "Can be used to"  "$USAGE"

if "$GPGBIN" --list-keys "$FPR" >/dev/null 2>&1; then
  title "5. IS MY PUBLIC KEY AVAILABLE?   YES"
  echo "  The public key is in this keyring."
  echo "  It is the padlock: it encrypts to you and cannot decrypt."
else
  title "5. IS MY PUBLIC KEY AVAILABLE?   NO"
fi

if "$GPGBIN" --list-secret-keys "$FPR" >/dev/null 2>&1; then
  GRIP=$("$GPGBIN" --with-keygrip --list-secret-keys "$FPR" 2>/dev/null | awk -F' = ' '/Keygrip/{print $2; exit}')
  title "6. IS MY PRIVATE KEY AVAILABLE?   YES"
  echo "  The private key is in this keyring and is protected by your passphrase."
  echo "  Keygrip       : ${GRIP:-unknown}"
  if [ -n "${GRIP:-}" ] && [ -f "$HOMEDIR/private-keys-v1.d/$GRIP.key" ]; then
    echo "  Key file      : private-keys-v1.d/$GRIP.key   (exists)"
  fi
else
  title "6. IS MY PRIVATE KEY AVAILABLE?   NO"
  echo "  This keyring has no private key, so it cannot decrypt anything."
  echo "  Import it with:  gpg --import backup-private-key-<KEYID>.asc"
fi

if [ "$TEST_PASS" = "1" ]; then
  title "TESTING MY PASSPHRASE (it is never printed)"
  [ -n "${GPGCONF:-}" ] && "$GPGCONF" --kill gpg-agent >/dev/null 2>&1
  if "$GPGBIN" --armor --export-secret-keys "$FPR" >/dev/null 2>&1; then
    echo "  PASSPHRASE CORRECT — the private key opened."
  else
    echo "  WRONG PASSPHRASE, or the private key is missing."
    echo "  Try again carefully from your paper copy."
  fi
fi

PUBFILE="$KEYS_DIR/backup-public-key-$KEYID.asc"
mkdir -p "$KEYS_DIR"
"$GPGBIN" --armor --export "$FPR" > "$PUBFILE" 2>/dev/null

title "7. THIS IS MY PUBLIC KEY   (safe to share)"
echo "  Copy from the BEGIN line to the END line — nothing before, nothing after."
echo "  Paste it into the GitHub secret  BACKUP_GPG_PUBLIC_KEY."
echo "  Saved for you at: $PUBFILE"
echo "  Lines: $(wc -l < "$PUBFILE")    Size: $(wc -c < "$PUBFILE") bytes"
echo
echo "  ----- BEGIN OF YOUR PUBLIC KEY -----"
cat "$PUBFILE"
echo "  ----- END OF YOUR PUBLIC KEY -----"

if [ "$SHOW_PRIVATE" = "1" ]; then
  PRIVFILE="$KEYS_DIR/backup-private-key-$KEYID.asc"
  umask 077
  title "8. THIS IS MY PRIVATE KEY   (NEVER share, NEVER commit)"
  echo "  Saving it to: $PRIVFILE"
  if "$GPGBIN" --armor --export-secret-keys "$FPR" > "$PRIVFILE" 2>/dev/null; then
    chmod 600 "$PRIVFILE"
    echo "  Lines: $(wc -l < "$PRIVFILE")    Size: $(wc -c < "$PRIVFILE") bytes"
    echo "  It starts with PRIVATE KEY BLOCK — that is how you tell it apart."
    echo
    echo "  ----- BEGIN OF YOUR PRIVATE KEY -----"
    cat "$PRIVFILE"
    echo "  ----- END OF YOUR PRIVATE KEY -----"
    echo
    echo "  Clear this screen when you are done:  clear"
  else
    echo "  Export FAILED. Either the passphrase was wrong, or there is no private key."
  fi
fi

echo
SHOWMYGPG
chmod +x ~/inventory-ai-backups/gpg-keys/show-my-gpg.sh
```

**What it does:** writes the script to your keys folder and makes it executable.
It does not read, change or export anything yet.

**Where it lives:** `C:\Users\jeffe\inventory-ai-backups\gpg-keys\show-my-gpg.sh`
— outside the repository on purpose.

### 0.2 Run it

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh
```

**What it retrieves:** everything about your key, in labelled sections, plus your
public key written to a file.

**What you see today** (your keyring is empty — this is the exact real output):

```text

================================================================
  1. THE GPG I AM RUNNING
================================================================
  Program      : /usr/bin/gpg
  Version      : gpg (GnuPG) 2.4.9
  Keyring      : /c/Users/jeffe/.gnupg
  (Keys made in another shell, or by Gpg4win, are NOT here.)

================================================================
  NO KEY FOUND IN THIS KEYRING
================================================================
  There is no public key here yet, so there is nothing to display.
  Next step: Section 2 of the guide — run  gpg --full-generate-key
```

That is not an error. It is the honest state **before** Section 2.

**What you will see after Section 2** — eight labelled sections:

```text
  1. THE GPG I AM RUNNING                          program, version, keyring folder
  2. THIS IS MY KEY ID                             16 characters
  3. THIS IS MY FINGERPRINT                        40 characters
  4. THIS IS MY KEY INFORMATION                    name, email, algorithm, size, dates, usage
  5. IS MY PUBLIC KEY AVAILABLE?                   YES / NO
  6. IS MY PRIVATE KEY AVAILABLE?                  YES / NO, plus the key file name
  7. THIS IS MY PUBLIC KEY                         the full text, between two visible markers
  8. THIS IS MY PRIVATE KEY                        only with --private
```

The key values inside sections 2, 3, 4 and 7 will be **your own** values. This
guide deliberately shows them as `<YOUR-KEY-ID>` and `<YOUR-FINGERPRINT>` rather
than inventing example fingerprints that could be mistaken for yours.

### 0.3 What each labelled section means, and where it is used

| Label the script prints | What it is | Where it is used |
| --- | --- | --- |
| `1. THE GPG I AM RUNNING` | which binary, which version, which keyring folder | If a key "disappears", this line explains why (two installations) |
| `2. THIS IS MY KEY ID` | 16 characters, the last 16 of the fingerprint | **Reading only.** GitHub does not use it |
| `3. THIS IS MY FINGERPRINT` | 40 characters, no spaces | **`BACKUP_GPG_RECIPIENT`** on GitHub (Section 6) |
| `4. THIS IS MY KEY INFORMATION` | name, email, algorithm, size, created, expiry, usage | Checking the key is the one you meant to make |
| `5. IS MY PUBLIC KEY AVAILABLE?` | YES/NO | If NO, nothing can encrypt to you |
| `6. IS MY PRIVATE KEY AVAILABLE?` | YES/NO + the key file on disk | If NO, nothing can decrypt |
| `7. THIS IS MY PUBLIC KEY` | the full armored text | **`BACKUP_GPG_PUBLIC_KEY`** on GitHub (Section 6) |
| `8. THIS IS MY PRIVATE KEY` | the full armored text (with `--private`) | Offline copy only. Never GitHub, never chat, never the repository |

### 0.4 Show the private key too

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh --private
```

**What it retrieves:** sections 1–7 again, plus section **8**, the complete
private key. The pinentry window asks for your passphrase, because exporting a
private key is exactly the operation a passphrase protects.

**You should see** section 8 with two clear markers:

```text
================================================================
  8. THIS IS MY PRIVATE KEY   (NEVER share, NEVER commit)
================================================================
  Saving it to: /c/Users/jeffe/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
  Lines: 32    Size: 1841 bytes
  It starts with PRIVATE KEY BLOCK — that is how you tell it apart.

  ----- BEGIN OF YOUR PRIVATE KEY -----
-----BEGIN PGP PRIVATE KEY BLOCK-----
...
-----END PGP PRIVATE KEY BLOCK-----
  ----- END OF YOUR PRIVATE KEY -----
```

**How to tell the two keys apart, at a glance:**

| | Public key | Private key |
| --- | --- | --- |
| First line | `-----BEGIN PGP PUBLIC KEY BLOCK-----` | `-----BEGIN PGP PRIVATE KEY BLOCK-----` |
| Middle | ~25–30 lines of letters and numbers | ~28–35 lines of letters and numbers |
| Size | ~1.5–3 KB | ~3.5–4.5 KB |
| Needs passphrase to export | no | **yes** |
| Safe to paste in chat or GitHub | yes | **never** |

Run `clear` after looking at section 8.

### 0.5 Test the passphrase without ever showing it

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh --test-passphrase
```

**What it retrieves:** nothing secret. It clears the cached unlock, asks you for the
passphrase once, and reports only whether it worked.

**You should see:**

```text
================================================================
  TESTING MY PASSPHRASE (it is never printed)
================================================================
  PASSPHRASE CORRECT — the private key opened.
```

or

```text
  WRONG PASSPHRASE, or the private key is missing.
  Try again carefully from your paper copy.
```

The script never captures, echoes or stores what you type — the passphrase goes
straight into GPG's pinentry window, not into the shell.

---

## 1. GPG installation

### 1.1 WHICH GPG IS INSTALLED, AND WHICH VERSION

**The command:**

```bash
gpg --version | head -1
```

**What it retrieves:** only the version line — one line, easy to compare.

**A successful result looks like:**

```text
gpg (GnuPG) 2.4.9
```

**How to read it:** `GnuPG` is the program; `2.4.9` is the version. Section of the
number: `2` = major, `4` = minor, `9` = patch. `2.4` or newer is what this guide
uses.

**What to copy:** nothing. **Where it goes:** nowhere.

### 1.2 WHICH `gpg` RUNS WHEN YOU TYPE `gpg`

**The command:**

```bash
type -a gpg
```

**What it retrieves:** every `gpg` on your PATH, in the order the shell will use
them. The **first line wins**.

**A successful result looks like:**

```text
gpg is /usr/bin/gpg
gpg is /c/Program Files/GnuPG/bin/gpg
```

**How to read it:**

- `/usr/bin/gpg` — Git for Windows' own GnuPG. It reads `C:\Users\jeffe\.gnupg`.
  **This is the one this guide uses.**
- `/c/Program Files/GnuPG/bin/gpg` — Gpg4win, if installed. It reads
  `%APPDATA%\gnupg`, a **different** keyring with different keys.
- The paths are written the Git Bash way: `/c/...` is `C:\...`.

**What to copy:** nothing. **Where it goes:** nowhere — but if the Gpg4win line
comes first, your keys are in the other keyring, which is the single most common
confusion in Section 3.

### 1.3 WHICH FOLDER HOLDS MY KEYS

**The command:**

```bash
gpgconf --list-dirs homedir
```

**What it retrieves:** the keyring folder for the `gpg` that runs in this shell.

**A successful result looks like:**

```text
/c/Users/jeffe/.gnupg
```

**How to read it:** this is `C:\Users\jeffe\.gnupg`. Public keys, private keys,
the trust database and the revocation certificates all live here. `~` in Git Bash
means the same folder (`~/.gnupg`).

**What to copy:** nothing. **Where it goes:** nowhere.

### 1.4 INSTALL GPG IF IT IS MISSING

You only need this if 1.1 printed `bash: gpg: command not found`.

**The command:**

```bash
winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
```

**What it retrieves:** it installs Git for Windows, which contains
`/usr/bin/gpg`, `gpgconf` and `tar`.

**A successful result looks like:**

```text
Successfully installed
```

**How to read it:** `--id Git.Git` is the exact package; `-e` means exact match
only; the two `--accept-*` flags stop the installer from waiting for a prompt.

**Then:** close Git Bash **completely** and open it again — the PATH is read at
startup — and repeat 1.1. Expected: the version prints.

**Alternative, CLI-only GnuPG:**

```bash
winget install --id GnuPG.GnuPG -e --accept-package-agreements --accept-source-agreements
```

It installs `C:\Program Files\GnuPG\bin\gpg.exe` with keys in `%APPDATA%\gnupg`.
If you use it, add `--homedir "$HOME/.gnupg"` to every command, or just stay in
Git Bash where `/usr/bin/gpg` is first.

---

## 2. Generate your keys

### 2.1 THE THREE VALUES TO DECIDE FIRST

| Value | Use | Example |
| --- | --- | --- |
| Name | something you recognise later | `Inventory AI DB Backup 2027` |
| Email | a label, not a real mailbox | `backup@inventory-ai.local` |
| Expiry | `2y` (two years) | renew later without changing the fingerprint |

Write them down before you start, so the wizard does not catch you halfway.

### 2.2 CREATE THE PUBLIC AND PRIVATE KEY PAIR

**The command:**

```bash
gpg --full-generate-key
```

**What it retrieves:** a brand-new public key, a matching private key, and a
passphrase you choose. Nothing is created until you finish the prompts.

**Answer the prompts like this:**

| Prompt on screen | Type | Meaning |
| --- | --- | --- |
| Please select what kind of key you want | `1` | RSA — the widest compatibility |
| What keysize do you want? | `4096` | 4096-bit RSA |
| Please specify how long the key should be valid | `2y` | two years |
| Key is valid for? (0) | **Enter** | accepts `2y` |
| Is this correct? (y/N) | `y` | |
| Real name | your chosen name | becomes part of the key |
| Email address | your chosen email | becomes part of the key |
| Comment | **Enter** | leave empty |
| Change (N)ame, (C)omment, (E)mail or (O)kay/(Q)uit? | `O` | continue |
| Passphrase / Repeat passphrase (pinentry) | **your new passphrase, twice** | Section 5 |
| Passphrase quality | **Enter** | it only warns |

**A successful result looks like:**

```text
gpg: revocation certificate stored as '/c/Users/jeffe/.gnupg/openpgp-revocs.d/<YOUR-FINGERPRINT>.rev'
public and secret key created and signed.

pub   rsa4096 2026-12-01 [SC]
      <YOUR-FINGERPRINT>
uid           Inventory AI DB Backup 2027 <backup@inventory-ai.local>
sub   rsa4096 2026-12-01 [E]
```

**How to read it:**

- `revocation certificate stored as …` — a file that can cancel the key later
  (Section 2.3). **Copy nothing here.**
- `pub` — the **public** key record. `rsa4096` = RSA, 4096 bits.
  `2026-12-01` = creation date. `[SC]` = it can **sign** and **certify**.
- `<YOUR-FINGERPRINT>` — 40 hex characters. **This is your identity.** Copy it into
  your notes; it is `BACKUP_GPG_RECIPIENT` on GitHub.
- `uid` — the name and email you typed. It is a label; GPG does not email it.
- `sub` — the **subkey**, and `[E]` means this is the part that **encrypts**.

**What to copy:** the 40-character fingerprint, into a text note.
**Where it goes:** GitHub secret `BACKUP_GPG_RECIPIENT` in Section 6.

### 2.3 CREATE A REVOCATION CERTIFICATE

**The command:**

```bash
gpg --output ~/inventory-ai-backups/gpg-keys/revocation-<YOUR-KEY-ID>.asc --gen-revoke <YOUR-FINGERPRINT>
```

**What it retrieves:** a pre-signed "this key is revoked" statement, written
straight into the file. **Running this revokes nothing** — only importing the file
does.

**Answer the prompts:** `y` → `0` (no reason given) → **Enter** → `y`

**A successful result looks like:** the questions, then no error, and a file that
starts with:

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----
Comment: This is a revocation certificate
```

**How to read it:**

- It is armoured (text), like a public key, but the `Comment:` line says it is a
  revocation certificate — **not** a key.
- It is **not** protected by your passphrase. The file itself is sensitive.

Confirm the file exists:

```bash
wc -l ~/inventory-ai-backups/gpg-keys/revocation-<YOUR-KEY-ID>.asc
```

**A successful result looks like:** `27 /c/Users/jeffe/.../revocation-<YOUR-KEY-ID>.asc`
(any number above 20 is fine).

**Where to save it:** `C:\Users\jeffe\inventory-ai-backups\gpg-keys\revocation-<YOUR-KEY-ID>.asc`,
kept **separately** from the private key.

### 2.4 CONFIRM THE NEW KEY

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh
```

**What it retrieves:** every labelled section from Section 0 — key ID, fingerprint,
name, email, algorithm, size, dates, and the public key itself.

**A successful result looks like:**

```text
  2. THIS IS MY KEY ID
  <YOUR-KEY-ID>

  3. THIS IS MY FINGERPRINT
  <YOUR-FINGERPRINT>

  4. THIS IS MY KEY INFORMATION
  Name               Inventory AI DB Backup 2027
  Email              backup@inventory-ai.local
  Algorithm          RSA
  Key size           4096 bits
  Created            2026-12-01  (Tuesday, 01 December 2026)
  Expires            2028-11-30  (Thursday, 30 November 2028)
  Can be used to     sign certify
```

**How to read it:** the label above each value tells you exactly what it is. The
algorithm, size and dates come from the key itself, not from your memory.

---

## 3. Check and verify your keys

### 3.1 DISPLAY MY PUBLIC KEYS

**The command:**

```bash
gpg --list-keys --keyid-format long
```

**What it retrieves:** every public key in the keyring, with long (16-character)
key IDs.

**A successful result looks like:**

```text
pub   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
      <YOUR-FINGERPRINT>
uid           [ultimate] Inventory AI DB Backup 2027 <backup@inventory-ai.local>
sub   rsa4096/<YOUR-SUBKEY-ID> 2026-12-01 [E]
```

**How to read it, left to right:**

| Piece | Meaning |
| --- | --- |
| `pub` | a public key record |
| `rsa4096` | algorithm RSA, 4096 bits |
| `<YOUR-KEY-ID>` | the 16-character long key ID |
| `2026-12-01` | creation date |
| `[SC]` | usage: **S**ign + **C**ertify (the main key) |
| `[ultimate]` | your own key, trusted fully by you |
| `[expires: …]` | shown when the key has an expiry date |
| `sub` / `[E]` | the subkey, used to **E**ncrypt |

**What to copy:** nothing here — Section 3.2 gives you the fingerprint alone.

### 3.2 THIS IS MY KEY ID

**The command:**

```bash
gpg --list-keys --keyid-format long | grep -E '^(pub|sec)'
```

**What it retrieves:** only the key line, so the ID is impossible to miss.

**A successful result looks like:**

```text
pub   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
```

**How to read it:** `<YOUR-KEY-ID>` sits between `rsa4096/` and the space — exactly
**16 characters**. It is the **last 16** characters of the fingerprint.

**What to copy:** nothing. The key ID is for reading, and for some tools' display;
**GitHub does not use it**.

### 3.3 THIS IS MY FINGERPRINT

**The command:**

```bash
gpg --with-colons --fingerprint | grep '^fpr' | head -1 | cut -d: -f10
```

**What it retrieves:** only the fingerprint string — 40 characters, no spaces, no
labels.

**A successful result looks like:**

```text
<YOUR-FINGERPRINT>
```

**How to read it:**

- `--with-colons` — machine-readable output (`:` separates fields).
- `grep '^fpr'` — keep only the fingerprint record.
- `head -1` — the **main key** comes first; subkey fingerprints come after it.
- `cut -d: -f10` — take field 10, which is the fingerprint itself.

Check the length is exactly right:

```bash
gpg --with-colons --fingerprint | grep '^fpr' | head -1 | cut -d: -f10 | wc -c
```

**A successful result looks like:** `41` — 40 characters plus the newline.

**What to copy:** the 40 characters.
**Where it goes:** GitHub secret **`BACKUP_GPG_RECIPIENT`** (Section 6.4).

The spaced, human-readable version is:

```bash
gpg --fingerprint
```

**A successful result looks like:**

```text
pub   rsa4096 2026-12-01 [SC]
      XXXX XXXX XXXX XXXX XXXX  XXXX XXXX XXXX XXXX XXXX
uid           [ultimate] Inventory AI DB Backup 2027 <backup@inventory-ai.local>
```

The spaces are only for reading. **GitHub needs it without spaces.**

### 3.4 DISPLAY MY PRIVATE KEYS

**The command:**

```bash
gpg --list-secret-keys --keyid-format long
```

**What it retrieves:** the keys you can actually **use** — the ones whose private
part is here.

**A successful result looks like:**

```text
sec   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
      <YOUR-FINGERPRINT>
uid           [ultimate] Inventory AI DB Backup 2027 <backup@inventory-ai.local>
ssb   rsa4096/<YOUR-SUBKEY-ID> 2026-12-01 [E]
```

**How to read it:** `sec` = **sec**ret key, `ssb` = **s**ecret **s**u**b**key.
Everything else means the same as Section 3.1.

**Empty output means:** this keyring has no private key. Nothing can decrypt here.
You are either in the wrong shell (Section 1.2) or on a machine where the private
key was never imported (Section 7.2).

### 3.5 THIS IS MY KEY INFORMATION — all ten facts, labelled

**The command — the helper does the labelling for you:**

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh
```

Look at section **4**:

```text
  4. THIS IS MY KEY INFORMATION
  Name               Inventory AI DB Backup 2027
  Email              backup@inventory-ai.local
  Key ID             <YOUR-KEY-ID>
  Fingerprint        <YOUR-FINGERPRINT>
  Algorithm          RSA
  Key size           4096 bits
  Created            2026-12-01  (Tuesday, 01 December 2026)
  Expires            2028-11-30  (Thursday, 30 November 2028)
  Can be used to     sign certify
```

plus sections **5** and **6**:

```text
  5. IS MY PUBLIC KEY AVAILABLE?   YES
  6. IS MY PRIVATE KEY AVAILABLE?   YES
  Keygrip       : <YOUR-KEYGRIP>
  Key file      : private-keys-v1.d/<YOUR-KEYGRIP>.key   (exists)
```

**What each labelled fact is, and what it is for:**

| Label | Meaning | Used for |
| --- | --- | --- |
| `Name` | the name you typed at generation | recognising the key |
| `Email` | the email label you typed | recognising the key (not a mailbox) |
| `Key ID` | 16 hex characters | reading, some tools — **not** GitHub |
| `Fingerprint` | 40 hex characters | **`BACKUP_GPG_RECIPIENT`** |
| `Algorithm` | `RSA` | compatibility |
| `Key size` | `4096 bits` | strength |
| `Created` | the day the key was made | records |
| `Expires` | the day encryption to it stops working | renew before this date |
| `Can be used to` | `sign`, `certify`, `encrypt`, `authenticate` | what the key may do |
| `IS MY PUBLIC KEY AVAILABLE` | YES/NO | NO = nothing can encrypt to you |
| `IS MY PRIVATE KEY AVAILABLE` | YES/NO + keygrip file | NO = nothing can decrypt |
| `Keygrip` | GPG's internal name for the private key file | proof the private key is on disk |

**What to copy:** `Fingerprint`. **Where it goes:** `BACKUP_GPG_RECIPIENT`.

### 3.6 THE SAME FACTS WITHOUT THE HELPER

**The command:**

```bash
gpg --with-colons --list-keys | grep '^pub'
```

**What it retrieves:** one line of `:`-separated fields.

**A successful result looks like:**

```text
pub:u:4096:1:<YOUR-KEY-ID>:1796083200:1859155200::u:::scESC::::::23::0:
```

**How to read it — field by field:**

| Field | Example | Meaning |
| --- | --- | --- |
| 1 | `pub` | record type: public key |
| 2 | `u` | validity: ultimately trusted |
| 3 | `4096` | key size in bits |
| 4 | `1` | algorithm: 1 = RSA |
| 5 | `<YOUR-KEY-ID>` | long key ID |
| 6 | `1796083200` | creation time, seconds since 1970 |
| 7 | `1859155200` | expiry time, seconds since 1970 (`0` = never) |
| 12 | `scESC` | capabilities: certify, sign, encrypt, certify-subkey |

Turn field 7 into a date:

```bash
gpg --with-colons --list-keys | awk -F: '/^pub/{print $7}' | while read -r e; do
  if [ -z "$e" ] || [ "$e" = "0" ]; then echo "expires: never"; else echo "expires: $(date -d "@$e" +%Y-%m-%d)"; fi
done
```

**A successful result looks like:** `expires: 2028-11-30`

### 3.7 VERIFY THAT MY PUBLIC AND PRIVATE KEYS MATCH

Three independent checks.

**Check 1 — the same fingerprint in both lists:**

```bash
gpg --with-colons --fingerprint | grep '^fpr' | head -1 | cut -d: -f10
gpg --with-colons --list-secret-keys --fingerprint | grep '^fpr' | head -1 | cut -d: -f10
```

**A successful result looks like:** `<YOUR-FINGERPRINT>` printed twice, identical.

**How to read it:** different values, or an empty second line, means the private
key for that public key is not here.

**Check 2 — the private-key file exists on disk:**

```bash
gpg --with-keygrip --list-secret-keys | grep Keygrip
ls -1 ~/.gnupg/private-keys-v1.d/
```

**A successful result looks like:**

```text
      Keygrip = <YOUR-KEYGRIP>
<YOUR-KEYGRIP>.key
```

**How to read it:** the `Keygrip` value printed first appears as a **filename**
ending in `.key` in the listing. That file is the private key, encrypted by your
passphrase.

**Check 3 — real use, public key in, private key out:**

```bash
mkdir -p ~/inventory-ai-backups/gpg-test && cd ~/inventory-ai-backups/gpg-test
echo "match test" > match.txt
gpg --armor --encrypt --recipient <YOUR-FINGERPRINT> --output match.txt.asc match.txt
gpg --decrypt --output match.out match.txt.asc
diff match.txt match.out && echo "PUBLIC AND PRIVATE KEYS MATCH"
```

**A successful result looks like:**

```text
gpg: encrypted with 4096-bit RSA key, ID <YOUR-SUBKEY-ID>, created 2026-12-01
      "Inventory AI DB Backup 2027 <backup@inventory-ai.local>"
PUBLIC AND PRIVATE KEYS MATCH
```

**How to read it:**

- `encrypted with … ID <YOUR-SUBKEY-ID>` — encryption used the **subkey** (the
  `[E]` part), which is why its ID is the one shown, not the main key's.
- The quoted name is the key's `uid`.
- `PUBLIC AND PRIVATE KEYS MATCH` — the two files are byte-identical after the
  round trip, so the pair works.

### 3.8 WHICH KEY IS ACTUALLY BEING USED

Three different questions, three different answers.

**a) Which key does my shell have?**

```bash
type -a gpg | head -1 && gpg --list-secret-keys --keyid-format long | grep '^sec'
```

**A successful result looks like:**

```text
gpg is /usr/bin/gpg
sec   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
```

**How to read it:** line 1 names the program (and therefore the keyring); line 2
names the key inside it.

**b) Which key does an encryption command use?** Whatever you pass to
`--recipient`. GPG does not guess. The repository's backup command refuses to run
without a full 40-character fingerprint, which is why the next check matters.

**c) Which fingerprint does the backup pipeline use?**

```bash
grep -n "Recipient" scripts/run-db-backup.ps1
```

**What it retrieves:** the default fingerprint the Windows scheduled task passes to
the backup command. It is a repository file, not a secret.

**A successful result looks like:**

```text
23:    [string]$Recipient = '<A-40-CHARACTER-FINGERPRINT>',
```

**How to read it:** compare that value with Section 3.3. If it is **not** your
fingerprint, the scheduled task will look for a key you do not have and refuse with
`public key … is not present in the keyring gpg resolves to`. Note it; this guide
does not change it.

```bash
gh secret list
```

**What it retrieves:** the **names** of the GitHub Actions secrets and when each was
last updated. It never shows a value.

**A successful result looks like:**

```text
BACKUP_GPG_PUBLIC_KEY    Updated 2026-12-01
BACKUP_GPG_RECIPIENT     Updated 2026-12-01
MONGODB_URI              Updated 2026-11-30
```

**How to read it:** `Updated` proves *when*, not *which*. The value itself is proved
in Section 6.6.

---

## 4. Display, export and copy your actual keys

### 4.1 THIS IS MY PUBLIC KEY — displayed in Git Bash

**The command:**

```bash
gpg --armor --export <YOUR-FINGERPRINT>
```

**What it retrieves:** your public key as text (`--armor` = text instead of binary).

**A successful result looks like:**

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----

(your key text — about 25–30 lines of letters and numbers)
-----END PGP PUBLIC KEY BLOCK-----
```

**How to read it:**

- `-----BEGIN PGP PUBLIC KEY BLOCK-----` — **start** of your public key.
- `-----END PGP PUBLIC KEY BLOCK-----` — **end** of your public key.
- Everything between those two lines **is** the key. Nothing before, nothing after.
- `PUBLIC` in the line is what makes it safe to share: it encrypts to you and
  cannot decrypt.

**What to copy:** the whole block, both `-----` lines included.
**Where it goes:** the GitHub secret `BACKUP_GPG_PUBLIC_KEY` (Section 6.2).

### 4.2 SAVE MY PUBLIC KEY AS AN `.asc` FILE

**The command:**

```bash
gpg --armor --export <YOUR-FINGERPRINT> > ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
```

**What it retrieves:** the same text, written into a file instead of the screen.

**A successful result looks like:** no output at all (that is success), then:

```bash
ls -l ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
head -1 ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
```

```text
-rw-r--r-- 1 jeffe 197609 1773 Dec  1 10:00 backup-public-key-<YOUR-KEY-ID>.asc
-----BEGIN PGP PUBLIC KEY BLOCK-----
```

**How to read it:** `1773` is the size in bytes — a public key is normally
**1.5–3 KB**. `head -1` proves the first line is the armor header, so the file is
not empty or truncated.

**Where to save it:** `C:\Users\jeffe\inventory-ai-backups\gpg-keys\`
— outside the repository.

### 4.3 THIS IS MY PRIVATE KEY — displayed locally

**The command:**

```bash
gpg --armor --export-secret-keys <YOUR-FINGERPRINT> > ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
chmod 600 ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
cat ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
```

**What it retrieves:** your private key, as text, into a file; `chmod 600` makes it
readable by your Windows account only; `cat` shows it on your own screen.

The pinentry window asks for your passphrase before the export — that is GPG
proving you may take the private key out.

**A successful result looks like:**

```text
-----BEGIN PGP PRIVATE KEY BLOCK-----

(your key text — about 28–35 lines of letters and numbers)
-----END PGP PRIVATE KEY BLOCK-----
```

**How to read it — and how it differs from the public key:**

| | Public | Private |
| --- | --- | --- |
| BEGIN line says | `PGP PUBLIC KEY BLOCK` | `PGP PRIVATE KEY BLOCK` |
| Lines | ~25–30 | ~28–35 |
| Bytes | ~1.5–3 KB | ~3.5–4.5 KB |
| Passphrase needed | no | **yes** |
| Share it? | yes | **never** |

**What is inside:** the key material, encrypted with your passphrase. If someone
gets this file **and** the passphrase, they can read every backup.

**What to copy:** the whole block, from `-----BEGIN PGP PRIVATE KEY BLOCK-----` to
`-----END PGP PRIVATE KEY BLOCK-----`.
**Where it goes:** offline media only. Never GitHub, never chat, never the
repository — the repository's `secret-guard` CI job fails if it appears there.

**Then clear your screen:**

```bash
clear
```

### 4.4 THE LABELLED VERSION OF BOTH

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh --private
```

**What it retrieves:** sections **7** and **8** with visible markers around each
key, so you can see exactly where each one starts and ends:

```text
  ----- BEGIN OF YOUR PUBLIC KEY -----
-----BEGIN PGP PUBLIC KEY BLOCK-----
...
  ----- END OF YOUR PUBLIC KEY -----

  ----- BEGIN OF YOUR PRIVATE KEY -----
-----BEGIN PGP PRIVATE KEY BLOCK-----
...
  ----- END OF YOUR PRIVATE KEY -----
```

**How to read it:** the indented `----- BEGIN OF YOUR … KEY -----` lines are added
by the script and are **not** part of the key. Copy only the text between the real
`-----BEGIN PGP … KEY BLOCK-----` and `-----END …-----` lines.

### 4.5 VERIFY BOTH EXPORTED FILES

**a) Read the fingerprint out of the public file:**

```bash
gpg --show-keys --with-colons ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc | grep '^fpr'
```

**What it retrieves:** the fingerprint the file actually contains, parsed without
importing it.

**A successful result looks like:**

```text
fpr:::::::::<YOUR-FINGERPRINT>:
```

**How to read it:** the 40 characters between the colons must equal Section 3.3.
`gpg --show-keys` prints a warning to stderr about keys not imported — that is
expected and harmless.

**b) The private file contains the same key:**

```bash
gpg --show-keys --with-colons ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc | grep '^fpr' | head -1
```

**A successful result looks like:** the same `fpr:::::::::<YOUR-FINGERPRINT>:`
line. Reading a private file's headers does not need the passphrase.

**c) Prove both files import** — into a throwaway keyring:

```bash
S=$(mktemp -d); chmod 700 "$S"
GNUPGHOME="$S" gpg --batch --import ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
GNUPGHOME="$S" gpg --batch --import ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
GNUPGHOME="$S" gpg --list-secret-keys --keyid-format long
rm -rf "$S"
```

**What it retrieves:** a temporary keyring holding only your two files, then proof
that both import and that the private key is recognised.

**A successful result looks like:**

```text
gpg: key <YOUR-KEY-ID>: public key "…" imported
gpg: key <YOUR-KEY-ID>: secret key imported
sec   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
```

**How to read it:** `public key … imported` then `secret key imported`, then a
`sec` line. `rm -rf "$S"` deletes the throwaway keyring.

**d) Record checksums so you can prove the copies later:**

```bash
cd ~/inventory-ai-backups/gpg-keys
sha256sum backup-public-key-<YOUR-KEY-ID>.asc backup-private-key-<YOUR-KEY-ID>.asc | tee checksums-<YOUR-KEY-ID>.txt
```

**A successful result looks like:**

```text
9f2c1a…  backup-public-key-<YOUR-KEY-ID>.asc
4ab19e…  backup-private-key-<YOUR-KEY-ID>.asc
```

**How to read it:** each line is `<hash>  <filename>`. The hash changes if even one
character of the file changes. `tee` writes the same text to
`checksums-<YOUR-KEY-ID>.txt`.

Prove a copy later, on another machine or USB stick:

```bash
sha256sum -c checksums-<YOUR-KEY-ID>.txt
```

**A successful result looks like:** `backup-private-key-<YOUR-KEY-ID>.asc: OK`

### 4.6 COPY AND PRESERVE THE FILES

| File | Sensitivity | Where copies go |
| --- | --- | --- |
| `backup-public-key-<YOUR-KEY-ID>.asc` | safe to share | GitHub secret, USB stick, a colleague |
| `backup-private-key-<YOUR-KEY-ID>.asc` | **secret** | one offline USB kept elsewhere **+** one encrypted location. Never the repository, Drive, R2, email or chat |
| `revocation-<YOUR-KEY-ID>.asc` | sensitive | offline media, stored **separately** from the private key |
| `checksums-<YOUR-KEY-ID>.txt` | harmless | next to the copies |

Copy them like ordinary files (Windows Explorer), or from Git Bash:

```bash
cp -a ~/inventory-ai-backups/gpg-keys /c/Users/jeffe/Desktop/gpg-keys-copy
```

**What it does:** makes a second copy on the Desktop to drag onto a USB stick.
**Delete the Desktop copy once the USB copy exists** — a private key in a synced
Desktop folder is not offline.

Then verify the copy with `sha256sum -c checksums-<YOUR-KEY-ID>.txt` (Section 4.5d).

---

## 5. THIS IS MY PASSPHRASE — the one thing GPG can never show you

### 5.1 What the passphrase actually is

The passphrase **is the exact text you personally type into the pinentry window**
when you run `gpg --full-generate-key` (Section 2.2). It is not generated by GPG,
not stored in a file, and not derivable from anything. You create it; you own it.

Use **six random words joined by hyphens**, for example:

```text
copper-otter-basket-lantern-walnut-seven
```

That example is only a pattern — do not use those words. Type your own six.

### 5.2 Why no command can display it

GPG does not store the passphrase; it uses it to **encrypt your private key**. There
is nothing on disk to print. Therefore:

- There is **no** "show my passphrase" command, and this guide will never claim one.
- A passphrase cannot be recovered or reset — only **replaced** with a new one
  (5.4), and only if you already know the old one.
- Do not put it on a command line (`--passphrase …`): it would land in your shell
  history. Always let the pinentry window ask.

### 5.3 Test whether my passphrase works

**The command (labelled, prints only OK or WRONG):**

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh --test-passphrase
```

**What it retrieves:** nothing secret. It clears GPG's cached unlock, asks once, and
reports the result.

**A successful result looks like:**

```text
================================================================
  TESTING MY PASSPHRASE (it is never printed)
================================================================
  PASSPHRASE CORRECT — the private key opened.
```

**The same test without the helper:**

```bash
gpgconf --kill gpg-agent
gpg --armor --export-secret-keys <YOUR-FINGERPRINT> > /dev/null && echo "PASSPHRASE CORRECT"
```

**How to read it:**

- `gpgconf --kill gpg-agent` — forgets a cached unlock, so the next command really
  asks.
- `--export-secret-keys … > /dev/null` — an operation that requires the passphrase;
  the output is discarded.
- `&& echo …` — prints the marker only when the export succeeded.

**A wrong passphrase looks like:**

```text
gpg: public key decryption failed: Bad passphrase
gpg: error reading key: Bad passphrase
```

That means **you typed it wrong**, not that the key is broken. All three lines of
GPG output above are safe: none of them contains your passphrase.

### 5.4 Change my passphrase

**The command:**

```bash
gpg --edit-key <YOUR-FINGERPRINT>
```

At the `gpg>` prompt type:

```text
passwd
```

Then the pinentry window asks for the **current** passphrase, then the **new** one
twice. Finish with:

```text
save
```

**A successful result looks like:** back at a normal shell prompt, with no error
lines.

**How to read it:** `passwd` re-encrypts the private key with the new passphrase;
`save` writes it to disk. Nothing is written until `save`.

Write the new passphrase on paper **before** you start.

### 5.5 Record and preserve it

1. Write it on **paper**, twice, in your own handwriting.
2. Store the two copies in **two different physical places**.
3. Keep it **away from the private-key copy**, so one loss cannot take both.
4. Never in the repository, a workflow, a chat, a screenshot, a shell command, or
   the same folder as the archives it protects.
5. **Re-test after a reboot** with 5.3 — a passphrase you have not typed since
   writing it down is a guess, not a fact.

### 5.6 What happens if I forget it

| Situation | Result |
| --- | --- |
| Key file present, passphrase forgotten | The key cannot be unlocked; every archive encrypted to it is unreadable |
| Passphrase remembered, key file lost | The key cannot be rebuilt from the public key; same result |
| Both lost | The archives stay ciphertext |

The only path forward is a **new key** (Section 2), a new export (Section 4) and
the GitHub secrets updated (Section 6). Keep the old key in the keyring only while
archives encrypted to it still exist.

---

## 6. GitHub Actions — where your public key goes

### 6.1 WHAT THE WORKFLOW EXPECTS — read from the actual file

`.github/workflows/backup-daily.yml` is the only place these two secrets are read:

| Secret | Exact content it must hold | The line in the workflow that proves it |
| --- | --- | --- |
| `BACKUP_GPG_PUBLIC_KEY` | the **whole armored public key**, from `-----BEGIN PGP PUBLIC KEY BLOCK-----` to `-----END PGP PUBLIC KEY BLOCK-----` | `printf '%s' "$BACKUP_GPG_PUBLIC_KEY" \| gpg --batch --import` |
| `BACKUP_GPG_RECIPIENT` | the **40-character fingerprint**, no spaces, no `0x` | `gpg --batch --list-keys --with-colons "$BACKUP_GPG_RECIPIENT"`, then passed as `--recipient` |

That is the entire contract: the job imports the public key, proves the fingerprint
is in the keyring it just built, then encrypts. The private key and the passphrase
have **no** secret name there — the runner only encrypts.

### 6.2 OBTAIN MY PUBLIC KEY AND COPY IT

**Step 1 — write it to a file and check it:**

```bash
~/inventory-ai-backups/gpg-keys/show-my-gpg.sh
```

Look at section **7**. It prints the file path, the line count, the byte size, and
the key between two markers. A successful section 7 looks like:

```text
  Saved for you at: /c/Users/jeffe/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
  Lines: 34    Size: 1773 bytes

  ----- BEGIN OF YOUR PUBLIC KEY -----
-----BEGIN PGP PUBLIC KEY BLOCK-----
...
-----END PGP PUBLIC KEY BLOCK-----
  ----- END OF YOUR PUBLIC KEY -----
```

**Step 2 — put exactly that block on the clipboard:**

```bash
cat ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc | clip
```

**What it retrieves:** nothing to read; it copies the file's contents to the Windows
clipboard. `clip` is the standard Windows clipboard tool and is present in Git Bash.

**A successful result looks like:** no output at all.

**Step 3 — check what you copied before pasting:**

```bash
head -1 ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
tail -1 ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
```

**A successful result looks like:**

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----
-----END PGP PUBLIC KEY BLOCK-----
```

**What to copy:** everything from the `BEGIN` line to the `END` line.
**Where it goes:** GitHub secret `BACKUP_GPG_PUBLIC_KEY`.

### 6.3 UPDATE `BACKUP_GPG_PUBLIC_KEY` — exactly where to paste it

**On the GitHub website:**

1. Open `https://github.com/nreffejzxc/inventory-ai`.
2. Click **Settings** (top of the repository, not your account settings).
3. In the left sidebar click **Secrets and variables**, then **Actions**.
4. Stay on the **Secrets** tab. (`Variables` is a different tab and is not used here.)
5. Find the row **`BACKUP_GPG_PUBLIC_KEY`** and click the **pencil** icon at its right
   edge to update it.
6. Click inside the **Value** box, select everything (`Ctrl+A`) and delete it.
7. Paste the copied block. It must begin with `-----BEGIN PGP PUBLIC KEY BLOCK-----`
   and end with `-----END PGP PUBLIC KEY BLOCK-----`.
8. Click **Update secret**.

**A successful result looks like:** the list shows `BACKUP_GPG_PUBLIC_KEY` with
`Updated just now`.

**Or do it in one command, with no clipboard and no pasting** (this is the safer
route, because nothing can be mangled by copy-paste):

```bash
gh secret set BACKUP_GPG_PUBLIC_KEY < ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
```

**A successful result looks like:**

```text
✓ Set Actions secret BACKUP_GPG_PUBLIC_KEY for nreffejzxc/inventory-ai
```

### 6.4 OBTAIN THE FINGERPRINT FOR `BACKUP_GPG_RECIPIENT`

**The command:**

```bash
gpg --with-colons --fingerprint <YOUR-FINGERPRINT> | grep '^fpr' | head -1 | cut -d: -f10
```

**What it retrieves:** the fingerprint alone — 40 characters, no spaces.

**A successful result looks like:**

```text
<YOUR-FINGERPRINT>
```

**How to read it:** nothing else on the line — no `fpr:`, no spaces, no
`-----BEGIN`. That is exactly what the secret expects.

Confirm the length:

```bash
gpg --with-colons --fingerprint <YOUR-FINGERPRINT> | grep '^fpr' | head -1 | cut -d: -f10 | wc -c
```

**A successful result looks like:** `41` (40 characters + newline).

**What to copy:** those 40 characters.
**Where it goes:** GitHub secret `BACKUP_GPG_RECIPIENT`.

### 6.5 UPDATE `BACKUP_GPG_RECIPIENT`

**On the website:** same page as 6.3, click **Update** on
**`BACKUP_GPG_RECIPIENT`**, select all in the **Value** box, delete, paste the 40
characters, **Update secret**.

**A successful result looks like:** `BACKUP_GPG_RECIPIENT` with `Updated just now`.

**Or by command** (it prompts, so the fingerprint stays out of your history):

```bash
gh secret set BACKUP_GPG_RECIPIENT
```

**A successful result looks like:**

```text
Paste your secret:  <you paste the 40 characters, then press Enter>
✓ Set Actions secret BACKUP_GPG_RECIPIENT for nreffejzxc/inventory-ai
```

### 6.6 VERIFY THAT GITHUB ACTIONS USES THE CORRECT NEW KEY

**Check 1 — both secrets were updated:**

```bash
gh secret list
```

**A successful result looks like:**

```text
BACKUP_GPG_PUBLIC_KEY    Updated 2026-12-01
BACKUP_GPG_RECIPIENT     Updated 2026-12-01
```

**How to read it:** names and dates only. This proves *when*, never *which* — the
next two checks prove *which*.

**Check 2 — the job imports your key:**

```bash
gh workflow run backup-daily.yml --ref main
sleep 20
RID=$(gh run list --workflow backup-daily.yml --limit 1 --json databaseId -q '.[0].databaseId')
gh run view "$RID" --log | grep -A3 "Import the PUBLIC encryption key"
```

**A successful result looks like:**

```text
gpg: key <YOUR-KEY-ID>: public key "Inventory AI DB Backup 2027 <backup@inventory-ai.local>" imported
gpg: Total number processed: 1
```

**How to read it:**

- `key <YOUR-KEY-ID>` — the last 16 characters of **your** fingerprint. A different
  ID here means the secret holds a different public key: redo 6.2–6.3.
- `Total number processed: 1` — exactly one key was imported, so the secret holds
  one key, not several.
- The step then runs `gpg --batch --list-keys --with-colons "$BACKUP_GPG_RECIPIENT"`.
  If the fingerprint does not belong to that key, the job stops with
  `gpg: error reading key: No public key` — the workflow's own cross-check.

**Check 3 — the newest archive is encrypted to your key:**

```bash
gpg --list-packets /path/to/<archive>.tar.gz.gpg | grep -E 'keyid|pubkey'
```

**What it retrieves:** the encryption header of the archive. No private key needed.

**A successful result looks like:**

```text
:pubkey enc packet: version 3, algo 1, keyid <YOUR-KEY-ID>
```

**How to read it:**

- `pubkey enc packet` — "public-key encrypted packet": this is the line that says
  which key can open the archive.
- `algo 1` — RSA.
- `keyid <YOUR-KEY-ID>` — must equal Section 3.2.

**Check 4 — the same key locally:**

```bash
gpg --list-keys --keyid-format long <YOUR-FINGERPRINT>
```

**A successful result looks like:** the `pub` block from Section 3.1. When both
sides show the same ID, GitHub and your laptop agree.

---

## 7. Use GPG

### 7.1 IMPORT A PUBLIC KEY

**The command:**

```bash
gpg --import ~/inventory-ai-backups/gpg-keys/backup-public-key-<YOUR-KEY-ID>.asc
```

**What it retrieves:** adds the public key to this keyring.

**A successful result looks like:**

```text
gpg: key <YOUR-KEY-ID>: public key "Inventory AI DB Backup 2027 <backup@inventory-ai.local>" imported
gpg: Total number processed: 1
```

**How to read it:** `public key … imported` = added. `not changed` = you already
had it (also fine). `Total number processed` = how many keys the file contained.

### 7.2 IMPORT THE PRIVATE KEY (new machine, or after a reinstall)

**The command:**

```bash
gpg --import ~/inventory-ai-backups/gpg-keys/backup-private-key-<YOUR-KEY-ID>.asc
gpg --list-secret-keys --keyid-format long
```

**A successful result looks like:**

```text
gpg: key <YOUR-KEY-ID>: secret key imported
sec   rsa4096/<YOUR-KEY-ID> 2026-12-01 [SC]
```

**How to read it:** `secret key imported` then a `sec` line. Importing does **not**
ask for the passphrase; only *using* the key does.

If no pinentry window appears in Git Bash, run once per shell:

```bash
export GPG_TTY=$(tty)
```

### 7.3 ENCRYPT A TEST FILE

**The command:**

```bash
cd ~/inventory-ai-backups/gpg-test
echo "inventory test $(date -u +%FT%TZ)" > secret.txt
gpg --armor --encrypt --recipient <YOUR-FINGERPRINT> --output secret.txt.asc secret.txt
```

**What it retrieves:** an encrypted copy of `secret.txt`, named `secret.txt.asc`.

**A successful result looks like:** no output at all, and:

```bash
ls -l secret.txt secret.txt.asc
```

```text
-rw-r--r-- 1 jeffe 197609  44 Dec  1 10:20 secret.txt
-rw-r--r-- 1 jeffe 197609 564 Dec  1 10:20 secret.txt.asc
```

**How to read it:** the `.asc` file is bigger than the plaintext — that is normal
(it holds the ciphertext plus the public-key header). `--armor` made it text;
without `--armor` the output would be binary and unreadable.

**Note:** encryption needs **no** passphrase. Anyone holding the public key could do
this step.

### 7.4 DECRYPT A TEST FILE

**The command:**

```bash
gpg --decrypt --output secret-roundtrip.txt secret.txt.asc
cat secret-roundtrip.txt
```

**What it retrieves:** the plaintext, using your private key. The pinentry window
asks for the passphrase.

**A successful result looks like:**

```text
gpg: encrypted with 4096-bit RSA key, ID <YOUR-SUBKEY-ID>, created 2026-12-01
      "Inventory AI DB Backup 2027 <backup@inventory-ai.local>"
inventory test 2026-12-01T10:20:31Z
```

**How to read it:**

- `encrypted with … key, ID <YOUR-SUBKEY-ID>` — which key the file was encrypted to.
  It is the **subkey** (`[E]`) ID, which is why it differs from your main key ID.
- `"Inventory AI DB Backup 2027 <…>"` — the `uid` of that key.
- The second line is your decrypted text.

### 7.5 TEST MY PRIVATE KEY AND PASSPHRASE TOGETHER

**The command:**

```bash
gpgconf --kill gpg-agent
gpg --decrypt --output secret-roundtrip.txt secret.txt.asc && echo "KEY + PASSPHRASE OK"
```

**A successful result looks like:**

```text
gpg: encrypted with 4096-bit RSA key, ID <YOUR-SUBKEY-ID>, created 2026-12-01
      "Inventory AI DB Backup 2027 <backup@inventory-ai.local>"
KEY + PASSPHRASE OK
```

**How to read it:** `KEY + PASSPHRASE OK` appears only when the cache was cleared
**and** the decrypt succeeded, so both are proved at once.

| Message instead | Meaning |
| --- | --- |
| `gpg: public key decryption failed: Bad passphrase` | wrong passphrase |
| `gpg: decryption failed: No secret key` | private key not in this keyring |
| `gpg: no valid OpenPGP data found` | the file is not an encrypted file |

### 7.6 VERIFY THE DECRYPTED FILE

**The command:**

```bash
diff secret.txt secret-roundtrip.txt && echo "IDENTICAL"
sha256sum secret.txt secret-roundtrip.txt
```

**What it retrieves:** a byte-for-byte comparison, then a checksum for each file.

**A successful result looks like:**

```text
IDENTICAL
9f2c1a…  secret.txt
9f2c1a…  secret-roundtrip.txt
```

**How to read it:** `diff` prints nothing when the files match, so `IDENTICAL` is
the proof. The two checksums must be **identical** — same hash means same bytes.

For a real archive, the equivalent is its sidecar:

```bash
sha256sum -c <archive>.tar.gz.gpg.sha256
```

**A successful result looks like:** `<archive>.tar.gz.gpg: OK`

### 7.7 USE MY PRIVATE KEY TO DECRYPT AN INVENTORY AI DATABASE BACKUP

**Option A — the repository's command (checksum + decrypt + manifest check):**

```bash
cd /c/Users/jeffe/inventory-ai/server
npm run backup:db:encrypted -- --verify="/path/to/<archive>.tar.gz.gpg"
```

**A successful result looks like:**

```text
[backup:db:encrypted] checksum : 9f2c1a…
[backup:db:encrypted] manifest : inventoryai_prod_db, 42 collection(s), 47000 document(s)
[backup:db:encrypted] verified : 43 file(s) inside the archive
[backup:db:encrypted] OK — archive, checksum and manifest all verified.
```

**How to read it:**

- `checksum` — the SHA-256 from the `.sha256` sidecar; it proves the file was not
  altered.
- `manifest` — the database name, and how many collections/documents the archive
  holds.
- `verified : 43 file(s)` — 43 files were decrypted and matched their recorded
  hashes.
- `OK` — the archive can be opened **and** its contents are intact.

**Option B — by hand, with plain `gpg` and `tar`:**

```bash
cd ~/inventory-ai-backups/gpg-test
gpg --decrypt --output backup.tar.gz /path/to/<archive>.tar.gz.gpg
tar -tzf backup.tar.gz | head
```

**A successful result looks like:**

```text
gpg: encrypted with 4096-bit RSA key, ID <YOUR-SUBKEY-ID>, created 2026-12-01
inventoryai_prod_db-20261201T000500Z/
inventoryai_prod_db-20261201T000500Z/manifest.json
inventoryai_prod_db-20261201T000500Z/products.json.gz
...
```

**How to read it:** `tar -tzf` **t**ests/**l**ists a g**z**ipped**f**ile without
extracting it. Each `.json.gz` is one collection; `manifest.json` holds the hashes.

```bash
mkdir -p extracted && tar -xzf backup.tar.gz -C extracted
ls extracted
```

**How to read it:** `-x` extracts. Those files are **real production records in
plaintext** — delete `extracted/` as soon as you have finished, and never copy it
into the repository.

To load a backup into a **disposable** database (the command refuses production):

```bash
cd /c/Users/jeffe/inventory-ai/server
CONFIRM=restore-db npm run restore:db -- --from="$HOME/inventory-ai-backups/gpg-test/extracted/<backup-folder>" --dry-run
```

**A successful result looks like:** a report of what it *would* write, and no
writes. Remove `--dry-run` only with a disposable database and a deliberate decision.

---

## 8. Quick command reference

`<FPR>` = your 40-character fingerprint. `<KEYID>` = its last 16 characters.
Run everything in **Git Bash**.

| What I want | Command | Successful result |
| --- | --- | --- |
| Everything, labelled | `~/inventory-ai-backups/gpg-keys/show-my-gpg.sh` | sections 1–7 with your values |
| …plus my private key | `… --private` | sections 1–8, section 8 between markers |
| …and test my passphrase | `… --test-passphrase` | `PASSPHRASE CORRECT` |
| Which GPG is installed | `gpg --version \| head -1` | `gpg (GnuPG) 2.4.9` |
| Which binary runs | `type -a gpg` | first line `gpg is /usr/bin/gpg` |
| Where my keys live | `gpgconf --list-dirs homedir` | `/c/Users/jeffe/.gnupg` |
| Install GPG | `winget install --id Git.Git -e` | `Successfully installed` |
| Create my keys | `gpg --full-generate-key` | `public and secret key created and signed.` |
| My public keys | `gpg --list-keys --keyid-format long` | a `pub` block with `<KEYID>` |
| My private keys | `gpg --list-secret-keys --keyid-format long` | a `sec` block with `<KEYID>` |
| MY KEY ID | `gpg --list-keys --keyid-format long \| grep '^pub'` | `pub rsa4096/<KEYID> …` |
| MY FINGERPRINT | `gpg --with-colons --fingerprint \| grep '^fpr' \| head -1 \| cut -d: -f10` | 40 characters alone on a line |
| Fingerprint length | … `\| wc -c` | `41` |
| Expiry as a date | `gpg --list-keys --keyid-format long` | `[expires: 2028-11-30]` |
| Do my keys match? | `diff match.txt match.out && echo MATCH` | `MATCH` |
| Private key on disk | `gpg --with-keygrip --list-secret-keys` | a `Keygrip = …` line |
| MY PUBLIC KEY | `gpg --armor --export <FPR>` | `-----BEGIN PGP PUBLIC KEY BLOCK-----` |
| Save my public key | `gpg --armor --export <FPR> > backup-public-key-<KEYID>.asc` | a 1.5–3 KB file |
| MY PRIVATE KEY | `gpg --armor --export-secret-keys <FPR>` | `-----BEGIN PGP PRIVATE KEY BLOCK-----` |
| Save my private key | `… > backup-private-key-<KEYID>.asc` + `chmod 600` | a 3.5–4.5 KB file |
| Verify an exported file | `gpg --show-keys --with-colons <file>.asc \| grep '^fpr'` | `fpr:::::::::<FPR>:` |
| Checksum files | `sha256sum <file>.asc` | one hash line per file |
| Prove a copy | `sha256sum -c checksums-<KEYID>.txt` | `…: OK` |
| Revocation certificate | `gpg --output revocation-<KEYID>.asc --gen-revoke <FPR>` | a file with `Comment: This is a revocation certificate` |
| Change my passphrase | `gpg --edit-key <FPR>` then `passwd`, `save` | no error, back at the shell |
| Test my passphrase | `gpgconf --kill gpg-agent` + `gpg --armor --export-secret-keys <FPR> > /dev/null` | `PASSPHRASE CORRECT` |
| Encrypt a file | `gpg --armor --encrypt --recipient <FPR> --output f.asc f` | a `.asc` file, no output |
| Decrypt a file | `gpg --decrypt --output f.out f.asc` | `gpg: encrypted with 4096-bit RSA key` |
| Import a key | `gpg --import <file>.asc` | `gpg: key <KEYID>: … imported` |
| Copy my public key | `cat backup-public-key-<KEYID>.asc \| clip` | no output |
| Update a secret | `gh secret set BACKUP_GPG_PUBLIC_KEY < backup-public-key-<KEYID>.asc` | `✓ Set Actions secret …` |
| Update the fingerprint | `gh secret set BACKUP_GPG_RECIPIENT` | prompts, then `✓ Set Actions secret …` |
| List secrets | `gh secret list` | names with `Updated` dates |
| Run the backup job | `gh workflow run backup-daily.yml --ref main` | `✓ Created workflow_dispatch event` |
| Watch that job | `gh run list --workflow backup-daily.yml --limit 1` | one run, `completed success` |
| Which key an archive used | `gpg --list-packets <archive>.tar.gz.gpg \| grep keyid` | `keyid <KEYID>` |
| Use a backup | `npm run backup:db:encrypted -- --verify="<archive>"` | `OK — archive, checksum and manifest all verified.` |
| Clear passphrase cache | `gpgconf --kill gpg-agent` | no output |
| Fix "no pinentry" | `export GPG_TTY=$(tty)` | no output; the prompt appears next time |

---

## Common errors, translated

| What you see | What it means | What to do |
| --- | --- | --- |
| `bash: gpg: command not found` | Git Bash missing, or opened before installing | Section 1.4, reopen the shell |
| `gpg: decryption failed: No secret key` | Private key not in **this** keyring | `gpg --list-secret-keys`; import it (7.2) |
| Works in Git Bash, not in PowerShell | Two installations, two keyrings | Stay in Git Bash (1.2) |
| `gpg: public key decryption failed: Bad passphrase` | Wrong passphrase, or a cached old one | `gpgconf --kill gpg-agent`, retry (5.3) |
| No pinentry window appears | The agent cannot find the terminal | `export GPG_TTY=$(tty)` |
| `gpg: skipped "<FPR>": No public key` | Public key not in this keyring | 7.1 |
| `gpg: no valid OpenPGP data found` | Not a key file (a `.rev`, binary `.key`, or mangled text) | Re-export with `--armor` (4.2) |
| `gpg: WARNING: unsafe permissions on homedir` | `~/.gnupg` readable by others | `chmod 700 ~/.gnupg` |
| `Refusing to encrypt: the recipient must be a full 40-character GPG fingerprint.` | A key ID, email or `0x…` was passed | Use the fingerprint from 6.4 |
| `Refusing to encrypt: the GPG fingerprint "…" is not present in this keyring.` | The key is not in the keyring this `gpg` reads | Import it, or use Git Bash |
| Workflow: `BACKUP_GPG_PUBLIC_KEY is not set` | Secret missing or empty | 6.3 |
| Workflow: stops right after `public key … imported` | `BACKUP_GPG_RECIPIENT` is not this key's fingerprint | Redo 6.4–6.5 |
| Workflow: `gpg: error reading key: No public key` | Fingerprint has a typo, a space, or `0x` | Use the output of 6.4 exactly |
| Task: `public key … is not present in the keyring gpg resolves to` | `scripts/run-db-backup.ps1` passes a fingerprint you no longer have | Check 3.8c |

---

## The five rules to remember

1. **Public key out, private key never out.** Only the public key goes to GitHub.
2. **Verify the fingerprint, not the email or the key ID.**
3. **The passphrase is the text you typed — GPG cannot show or recover it.** Write
   it on paper twice.
4. **A checksum is not a restore.** Only a decrypt plus a manifest check proves an
   archive.
5. **Renew before expiry; generate a new key only for a real reason.** Renewal keeps
   the fingerprint, so no secret and no document has to change.

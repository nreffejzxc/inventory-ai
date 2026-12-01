# GPG in Git Bash — the simple guide

One page, twelve steps, Git Bash only. **This is the only GPG guide in this repository.**
Each step gives you **the command**, **what you should see**, and **what to copy**. If a
step shows something else, stop at that step.

As of 2026-12-01 this keyring holds **two keys**, both created in step 4 with the same name and
email: fingerprint `D5A1F71EFD97A3C7D444AB79EEEEACF562DBBDB9` and fingerprint
`983027810D0E0EF916EFFA5A6B3DE9F700C7CB58`. Step 3 shows a real listing line by line and says
which line matters; step 4 shows the generation itself. Two keys under one identity is exactly
the confusion the fingerprint exists to remove — every command below names a key by
**fingerprint**, never by name or email.

The steps after that use the made-up key ID **`1A2B3C4D5E6F7A8B`**, so that a worked example is
never mistaken for something you must copy. Replace it with **your** key ID — step 5 shows you
where to read it.

| Step | What it does |
| --- | --- |
| 1 | Check whether GPG is installed |
| 2 | Install it, if step 1 found nothing |
| 3 | See your keys |
| 4 | Create your key pair |
| 5 | Read your key ID and fingerprint |
| 6 | Show and save your **public** key |
| 7 | Show and save your **private** key |
| 8 | The **passphrase** — test it, change it, keep it |
| 9 | Prove it works: encrypt, then decrypt |
| 10 | Put the public key in GitHub Actions |
| 11 | Restore your key on a new machine |
| 12 | Expiry and revoke |

---

## Step 1 — Check whether GPG is installed

```bash
gpg --version
```

**Installed — you should see something like:**

```text
gpg (GnuPG) 2.4.9
libgcrypt 1.12.4-unknown
...
Home: /c/Users/jeffe/.gnupg
```

**What each line means.** Read the output from the top. Only one line asks you to do
something.

| Line | What it is | Do you need it? |
| --- | --- | --- |
| `gpg (GnuPG) 2.4.9` | The program and its version. Anything `2.2` or newer is fine; this guide was written and tested against `2.4.9`. | No — it only proves the install worked. |
| `libgcrypt 1.12.4-unknown` | The library that performs the actual cryptography (RSA, AES, SHA). The `-unknown` is not an error: the Git for Windows build carries no package tag there. | No. |
| `Copyright (C) …` / `License …` | The licence text every GnuPG build prints. | No. |
| `Supported algorithms:` | A list of the algorithms this build can use. Explained below. | No. |
| `Home: /c/Users/jeffe/.gnupg` | **The keyring folder**: where every key, the trust database and the revocation certificates live. In Windows form it is `C:\Users\jeffe\.gnupg`. | **Yes. Write it down.** |

**`gpg --version` never shows your keys.** It describes the program, not your keyring. Whether
you own a key is answered in step 3.

**Why the `Home:` line matters.** GPG looks for keys in that folder and nowhere else. On this
laptop it is a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`, so the keyring and the
backup folder are the same directory. Two consequences:

- A second installation (Gpg4win) can use a different folder, `%APPDATA%\gnupg`. If a command
  suddenly reports that you have no keys, check the `Home:` line first: you are probably reading
  the other keyring.
- Any key you create is stored inside that folder and stays there until you remove it. That is
  the correct place for the real backup key — and the reason a testing key should be removed once
  the test is over.

**The `Supported algorithms:` block.** It lists what this build is capable of, not a setting you
choose here. Four groups:

| Group | What it covers | What it means for you |
| --- | --- | --- |
| `Pubkey` | The kinds of key pair you can create: RSA, ELG, DSA, ECDH, ECDSA, EDDSA | `RSA` is present, so step 4's choice of `1` (RSA) and `4096` bits will work. `DSA` and `ELG` are legacy and unused here. |
| `Cipher` | How file contents are encrypted: `AES256` and others | The default is AES256. Nothing to change. |
| `Hash` | What fingerprints and integrity checks are built from: `SHA256` and others | The default is SHA256. Nothing to change. |
| `Compression` | How the data is squeezed before encryption | Irrelevant for the archives this project makes, because `.tar.gz` is already compressed. |

You do not need to memorise the list. It is useful in one case: if `RSA` or `AES256` were
missing, the build would be crippled, and this is where you would see it.

**Not installed — you will see:**

```text
bash: gpg: command not found
```

That means go to **step 2**.

**Which `gpg` actually runs.** This laptop has two installations, and Git Bash reaches the
first one under more than one name, so the list has four lines:

```bash
type -a gpg
```

```text
gpg is /usr/bin/gpg
gpg is /bin/gpg
gpg is /usr/bin/gpg
gpg is '/c/Program Files/GnuPG/bin/gpg'
```

| Line | What it is |
| --- | --- |
| `/usr/bin/gpg` | GnuPG **2.4.9**, installed with Git for Windows. This is the one that runs. |
| `/bin/gpg` | The **same file** under its other name. In Git Bash, `/bin` and `/usr/bin` are one folder (`C:\Program Files\Git\usr\bin`). Proof: `ls -li /usr/bin/gpg /bin/gpg` prints the same inode, and `sha256sum` prints the same hash. |
| `/usr/bin/gpg`, again | The same folder listed **twice** in `PATH` — a new Git Bash window puts `/usr/bin` there more than once. Harmless. |
| `'/c/Program Files/GnuPG/bin/gpg'` | The **separate GnuPG 2.5.24** installed by Gpg4win. Quoted because the path contains a space. |

**Why the order matters.** Bash runs the **first** match and never looks further. Here that is
GnuPG 2.4.9 from Git for Windows, which is what this guide assumes. The Gpg4win copy is used only
if you type its full path. Both are valid GnuPG; you do not have to remove either one.

**Proof of which one wins:**

```bash
command -v gpg
gpg --version | head -1
```

```text
/usr/bin/gpg
gpg (GnuPG) 2.4.9
```

A shell that does not load the login profile can print only two of those four lines; the answer is
the same.

---

## Step 2 — Install it (only if step 1 said "command not found")

Pick **one**. You do not need both.

### Option A — Git for Windows already contains GPG (recommended)

GPG ships inside Git for Windows. Re-run the Git for Windows installer so the GPG files
are put back:

1. Open <https://git-scm.com/download/win> and download **64-bit Git for Windows Setup**.
2. Run it and keep every default. Click **Next** until **Install**, then **Finish**.
3. **Close Git Bash and open it again** — a new PATH is only read by a new window.
4. Run `gpg --version` again.

### Option B — the GnuPG website (Gpg4win)

1. Open <https://www.gpg4win.org/> and download the installer.
2. Run it, keep the defaults, finish.
3. Close and reopen Git Bash.
4. Run `gpg --version`.

If `gpg --version` still says "command not found" after Option B, the installer's `bin`
folder is not on PATH. Option A is simpler, because Git Bash puts GPG on PATH by itself.

**Proof the install worked:** `gpg --version` prints a version and a `Home:` line.

---

## Step 3 — See your keys

```bash
gpg --list-keys
gpg --list-secret-keys
```

`--list-keys` reads the **public** half of every key; `--list-secret-keys` reads the **secret**
half. Both print the same key, so the output looks like one block repeated with four words
changed. Run them in one line with `&&` if you prefer — that is what produced the output below.

**What you should see** (one key, created 2026-12-01):

```text
[keyboxd]
---------
pub   rsa4096 2026-12-01 [SC] [expires: 2028-11-30]
      D5A1F71EFD97A3C7D444AB79EEEEACF562DBBDB9
uid           [ultimate] jaffy <jeffernalinaoqwe@gmail.com>
sub   rsa4096 2026-12-01 [E] [expires: 2028-11-30]

[keyboxd]
---------
sec   rsa4096 2026-12-01 [SC] [expires: 2028-11-30]
      D5A1F71EFD97A3C7D444AB79EEEEACF562DBBDB9
uid           [ultimate] jaffy <jeffernalinaoqwe@gmail.com>
ssb   rsa4096 2026-12-01 [E] [expires: 2028-11-30]
```

**What each piece means.**

| Piece | Meaning | What it means for you |
| --- | --- | --- |
| `[keyboxd]` | The key lives in the keybox that GnuPG 2.4 manages for you (`pubring.kbx` in the `Home:` folder), not in an old-style `pubring.gpg` file. | Nothing to do. Every GnuPG 2.4 listing starts this way. |
| `---------` | A separator between one key and the next. | Nothing to do; with one key it appears twice. |
| `pub` | A **public** key. | Safe to share — this is the half GitHub Actions gets. |
| `sec` | The **secret** (private) key that goes with it. Shown only by `--list-secret-keys`. | Never share. |
| `rsa4096` | The algorithm and its size: RSA, 4096 bits. | Strong, and the same in both listings. |
| `2026-12-01` | The creation date. | Fixed — it never changes. |
| `[SC]` | The primary key's jobs: **S**ign and **C**ertify (it signs and it can vouch for other keys). | Normal. This half does not encrypt. |
| `[E]` | The subkey's job: **E**ncrypt. | This is the half that actually encrypts a backup archive. |
| `[expires: 2028-11-30]` | The key stops working then: two years after creation, less one day. | The date to watch in step 12. |
| `D5A1F71E…62DBBDB9` | The **fingerprint** — 40 hex characters, the key's full identity. | **This is the line to copy.** |
| `uid [ultimate]` | The user ID (`name <email>`) and the trust GPG assigned. Your own key is trusted automatically, hence `ultimate`. | The name and email you typed in step 4. |
| `sub` | A **public** subkey — the encryption half of `pub`. | Safe to share. |
| `ssb` | A **secret** subkey — the encryption half of `sec`. | Never share. |

**The line that matters** is the fingerprint, `D5A1F71EFD97A3C7D444AB79EEEEACF562DBBDB9`.
That string *is* the key: it is the same in every command, on every machine, and in every
archive's metadata. Everything else on the screen describes it. The short **key ID** is the last
16 characters, `EEEEACF562DBBDB9` — a nickname for typing, not an identity; step 5 reads both.

**If nothing prints at all**, the keyring is empty: no key yet, and step 4 fixes that. "No output"
is not an error.

---

## Step 4 — Create your key pair

```bash
gpg --full-generate-key
```

GPG asks questions. Answer exactly this:

| Question | Type this |
| --- | --- |
| `Please select what kind of key you want` | `1` then Enter — *RSA and RSA* |
| `What keysize do you want? (3072)` | `4096` then Enter |
| `Key is valid for? (0)` | `2y` then Enter — two years |
| `Key expires at … Is this correct? (y/N)` | `y` then Enter |
| `Real name` | your name, e.g. `jaffy` |
| `Email address` | `jeffernmalinaoqwe@gmail.com` |
| `Comment` | press Enter — leave it empty |
| `Change (N)ame, (C)omment, (E)mail or (O)kay/(Q)uit?` | `o` then Enter |
| `Passphrase` (in the pinentry window) | type it **twice** |

The expiry question changes shape depending on the previous answer. With `2y` it asks
`Key expires at … Is this correct?`. Only if you press Enter on `Key is valid for? (0)` —
accepting `0`, never expires — does it ask `Key does not expire at all — is this correct?`.

**About the passphrase box:** while you type, **nothing appears on screen** — no stars, no
dots. That is normal. GPG may open a small pinentry window instead of asking in the
terminal; type it there.

**You should see** (a real run; the entropy paragraph may appear more than once):

```text
gpg (GnuPG) 2.4.9; Copyright (C) 2025 g10 Code GmbH
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Please select what kind of key you want:
   (1) RSA and RSA
   (2) DSA and Elgamal
   (3) DSA (sign only)
   (4) RSA (sign only)
   (9) ECC (sign and encrypt) *default*
  (10) ECC (sign only)
  (14) Existing key from card
Your selection? 1
RSA keys may be between 1024 and 4096 bits long.
What keysize do you want? (3072) 4096
Requested keysize is 4096 bits
Please specify how long the key should be valid.
         0 = key does not expire
      <n>  = key expires in n days
      <n>w = key expires in n weeks
      <n>m = key expires in n months
      <n>y = key expires in n years
Key is valid for? (0) 2y
Key expires at Fri Dec  1 00:36:27 2028 MPST
Is this correct? (y/N) y

GnuPG needs to construct a user ID to identify your key.

Real name: jaffy
Email address: jeffernmalinaoqwe@gmail.com
Comment:
You selected this USER-ID:
    "jaffy <jeffernmalinaoqwe@gmail.com>"

Change (N)ame, (C)omment, (E)mail or (O)kay/(Q)uit? o
We need to generate a lot of random bytes. It is a good idea to perform
some other action (type on the keyboard, move the mouse, utilize the
disks) during the prime generation; this gives the random number
generator a better chance to gain enough entropy.
gpg: revocation certificate stored as '/c/Users/jeffe/.gnupg/openpgp-revocs.d/983027810D0E0EF916EFFA5A6B3DE9F700C7CB58.rev'
public and secret key created and signed.

pub   rsa4096 2026-12-01 [SC] [expires: 2028-11-30]
      983027810D0E0EF916EFFA5A6B3DE9F700C7CB58
uid                      jaffy <jeffernmalinaoqwe@gmail.com>
sub   rsa4096 2026-12-01 [E] [expires: 2028-11-30]
```

**What each part means.**

| Line | What it means |
| --- | --- |
| `gpg (GnuPG) 2.4.9; Copyright …` / `This is free software …` | Banner. Ignore it. |
| The `(1)` … `(14)` menu | The kind of key pair. `1` = RSA for both signing and encrypting, which this guide uses. `9` (ECC) is the modern default and is also fine, but the guide stays on RSA so its examples match. `14` reads an existing key from a smartcard. |
| `RSA keys may be between 1024 and 4096 bits long.` / `What keysize do you want? (3072)` | The number in brackets is the default. A bigger key is slower to generate and much harder to break. |
| `Requested keysize is 4096 bits` | Echo of the answer you just typed. |
| The `0 = key does not expire` … `<n>y` menu | The validity menu: days, weeks, months or years. |
| `Key expires at Fri Dec 1 00:36:27 2028 MPST` | When the key stops working, in **local time** with the local zone (`MPST`, UTC+8). The listing shows the same moment in **UTC** — `2028-11-30 16:36` — which is why the date there looks one day earlier. |
| `Is this correct? (y/N) y` | Confirmation. The default is `N`, so type `y`. |
| `GnuPG needs to construct a user ID …` / `Real name` / `Email address` / `Comment` | The user ID (`uid`) is built from these three answers. An empty comment is normal. |
| `You selected this USER-ID: "jaffy <…>"` | Exactly the string every listing will show as `uid`. |
| `Change (N)ame, (C)omment, (E)mail or (O)kay/(Q)uit? o` | `o` accepts the ID as printed. |
| `We need to generate a lot of random bytes …` (often twice) | It is generating the random primes for a 4096-bit key. Typing, moving the mouse or using the disk feeds it entropy. Both paragraphs are normal. |
| `gpg: revocation certificate stored as '…/983027810D0E0EF916EFFA5A6B3DE9F700C7CB58.rev'` | **The key's kill switch**, saved inside the keyring under `openpgp-revocs.d`. Copy it somewhere that is not this laptop — see [`key-custody.md`](key-custody.md). |
| `public and secret key created and signed.` | Success: both halves exist and the key works. |
| The final `pub` / `uid` / `sub` block | A summary of the new key. It shows no `[ultimate]` here because trust brackets appear in listings, not in the generation summary. |

**The lines that matter:** the 40 characters under `pub` (the **fingerprint**), the `.rev` path
(the **revocation certificate**), and `public and secret key created and signed.` (the proof it
worked). The **key ID** is not printed here; step 5 shows it.

**Running this step twice creates a second key.** A name and email are not an identity: this
command generated a brand-new key with a different fingerprint, not a replacement for the first
one. As of 2026-12-01 the keyring holds both. That is why every later command passes a
**fingerprint** rather than `--recipient jaffy` — with two keys matching that name, such a
recipient is ambiguous.

**That passphrase is now the only thing that unlocks your private key.** If you lose it,
the key cannot be used again — see step 8.6.

---

## Step 5 — Read your key ID and fingerprint

```bash
gpg --list-secret-keys --keyid-format=long
```

**You should see:**

```text
sec   rsa4096/1A2B3C4D5E6F7A8B 2026-12-01 [SC] [expires: 2028-12-01]
      A1B2C3D4E5F60718293A4B5C6D7E8F901A2B3C4D
uid                 [ultimate] nreffejzxc <jeffernmalinaoqwe@gmail.com>
ssb   rsa4096/0F1E2D3C4B5A6978 2026-12-01 [E] [expires: 2028-12-01]
```

- `sec` = **secret** key, the private half. `pub` = public half.
- `rsa4096/`**`1A2B3C4D5E6F7A8B`** — that is your **KEY ID** (16 hex characters).
- The 40 hex characters on the next line are the **FINGERPRINT**.
- `ssb` is the **subkey** that does the encrypting. Do not use its ID for anything.

To print the fingerprint on its own:

```bash
gpg --fingerprint 1A2B3C4D5E6F7A8B
```

```text
pub   rsa4096 2026-12-01 [SC] [expires: 2028-12-01]
      A1B2 C3D4 E5F6 0718 293A  4B5C 6D7E 8F90 1A2B 3C4D
uid           [ultimate] nreffejzxc <jeffernmalinaoqwe@gmail.com>
```

- Same 40 characters, now in groups of four for reading. **Spaces are only for reading** —
  when you paste it anywhere, remove the spaces.
- **The fingerprint is the identity**, not the key ID. The key ID is short and can clash;
  the fingerprint cannot.

**What to copy:** the 40 characters, no spaces.
**Where it goes:** `BACKUP_GPG_RECIPIENT` in step 10.

---

## Step 6 — Show and save your PUBLIC key

```bash
gpg --armor --export 1A2B3C4D5E6F7A8B
```

**You should see a block like this** (a few dozen lines):

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----

mQINBGd... (many lines of letters and numbers) ...
=Ab3d
-----END PGP PUBLIC KEY BLOCK-----
```

- `--armor` means "print it as text", not as a binary file. Text is what you paste into
  GitHub.
- `-----BEGIN PGP PUBLIC KEY BLOCK-----` — **this is your public key** starting.
- `-----END PGP PUBLIC KEY BLOCK-----` — and this is where it ends.
- The public key is safe to share. It cannot decrypt anything.

**Save it as a file:**

```bash
mkdir -p ~/inventory-ai-backups/gpg-keys
gpg --armor --export 1A2B3C4D5E6F7A8B > ~/inventory-ai-backups/gpg-keys/public.asc
```

**Check the file:**

```bash
ls -l ~/inventory-ai-backups/gpg-keys/public.asc
head -1 ~/inventory-ai-backups/gpg-keys/public.asc
```

```text
-rw-r--r-- 1 jeffe 197609 3140 Dec  1 18:00 .../public.asc
-----BEGIN PGP PUBLIC KEY BLOCK-----
```

**Copy it to the clipboard:**

```bash
clip < ~/inventory-ai-backups/gpg-keys/public.asc
```

Nothing is printed — that means it worked. Paste it somewhere to check, then go to step 10.

---

## Step 7 — Show and save your PRIVATE key

This is the one that must never leave your machine.

```bash
gpg --armor --export-secret-keys 1A2B3C4D5E6F7A8B > ~/inventory-ai-backups/gpg-keys/private.asc
```

- GPG asks for your **passphrase** here (or opens the pinentry window). Type it.
- Nothing is printed in the terminal — the key went straight into the file.

**Check the file:**

```bash
ls -l ~/inventory-ai-backups/gpg-keys/private.asc
head -1 ~/inventory-ai-backups/gpg-keys/private.asc
```

```text
-rw-r--r-- 1 jeffe 197609 3400 Dec  1 18:00 .../private.asc
-----BEGIN PGP PRIVATE KEY BLOCK-----
```

- `-----BEGIN PGP PRIVATE KEY BLOCK-----` — **this is your private key**, the file that can
  decrypt your backups.

**Where it goes, and where it must never go:**

| Keep it | Never |
| --- | --- |
| A password manager, as a file attachment | Paste it into GitHub, a chat, an email or a ticket |
| An offline copy (USB stick, kept apart from the laptop) | Commit it to the repository |
| A second encrypted copy on another disk | Leave it in `Downloads` |

**Test that both files match** (public and private belong together):

```bash
gpg --with-colons --list-keys 1A2B3C4D5E6F7A8B | awk -F: '/^fpr:/ {print $10; exit}'
gpg --with-colons --list-secret-keys 1A2B3C4D5E6F7A8B | awk -F: '/^fpr:/ {print $10; exit}'
```

Both commands must print **the same 40 characters**. Different output means the two halves
are not a pair — stop and ask before using them.

---

## Step 8 — The passphrase

### 8.1 What it is

The phrase **you typed twice in step 4**. GPG keeps only a scrambled fingerprint of it, so
there is **no command that prints your passphrase back to you**. Not `--list-keys`, not
`--export-secret-keys`, not `--edit-key`. Only you know it.

### 8.2 Test it

```bash
echo test | gpg --clearsign --local-user 1A2B3C4D5E6F7A8B > /dev/null
```

- GPG asks for the passphrase (or opens the pinentry window).
- **Correct passphrase:** no error, and the command finishes silently.
- **Wrong passphrase:**

```text
gpg: signing failed: Bad passphrase
```

That is the only way to find out: GPG tells you *right or wrong*, never *what it is*.

### 8.3 Change it

```bash
gpg --edit-key 1A2B3C4D5E6F7A8B
```

At the `gpg>` prompt:

```text
gpg> passwd
```

Type the old passphrase, then the new one twice, then:

```text
gpg> save
```

`save` is what writes the change. Without it, nothing changes.

### 8.4 Keep it

Write it in a password manager **and** on a written copy stored somewhere else. The point
is that losing the laptop does not lose the passphrase.

### 8.5 It is not in the repository, ever

The passphrase never goes into a file, a commit, `.env`, a GitHub secret, or a chat. The
private key and its passphrase live in exactly two places: your password manager, and the
offline copy.

### 8.6 If you forget it

The private key becomes unusable. There is no recovery, no reset, no support desk. Backups
encrypted to that key can no longer be decrypted, and the only fix is a new key pair
(steps 4–7 again), a new public key in GitHub, and a fresh backup. This is why 8.4 matters
more than any other step.

---

## Step 9 — Prove it works: encrypt, then decrypt

```bash
cd ~/inventory-ai-backups/gpg-keys
echo "hello" > test.txt
gpg --armor --encrypt --recipient 1A2B3C4D5E6F7A8B test.txt
```

**You should see** the new file:

```bash
ls -l test.txt test.txt.asc
```

```text
-rw-r--r-- 1 jeffe 197609   6 Dec  1 18:05 test.txt
-rw-r--r-- 1 jeffe 197609 480 Dec  1 18:05 test.txt.asc
```

Open `test.txt.asc` — it is a `-----BEGIN PGP MESSAGE-----` block of unreadable text. That
is the whole point: only the private key can turn it back.

**Decrypt it:**

```bash
gpg --decrypt test.txt.asc
```

```text
gpg: encrypted with 4096-bit RSA key, ID 0F1E2D3C4B5A6978, created 2026-12-01
      "nreffejzxc <jeffernmalinaoqwe@gmail.com>"
hello
```

- `hello` is the original text — decryption worked.
- The `ID` on that line is the **subkey** ID, not your key ID. That is expected.

**Clean up the test files:**

```bash
rm test.txt test.txt.asc
```

---

## Step 10 — Put the public key in GitHub Actions

The daily backup workflow needs two repository secrets. The **public** key goes to GitHub;
the **private** key never does.

Open: your repository → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**. Do this twice.

| Name | Value |
| --- | --- |
| `BACKUP_GPG_PUBLIC_KEY` | The **whole** `public.asc` file — from `-----BEGIN PGP PUBLIC KEY BLOCK-----` to `-----END PGP PUBLIC KEY BLOCK-----`, nothing added, nothing removed |
| `BACKUP_GPG_RECIPIENT` | Your **40-character fingerprint**, no spaces, no `0x` prefix |

- The first one: `clip < ~/inventory-ai-backups/gpg-keys/public.asc` (step 6), then paste.
- The second one: copy from `gpg --fingerprint` (step 5) and delete the spaces.
- `BACKUP_CLOUD_REMOTE` is a repository **variable**, not a secret, and it has nothing to
  do with GPG.

**Prove the workflow can use it:** GitHub → **Actions** → *Daily database backup* →
**Run workflow**. In the log, the import step must print `gpg: key 1A2B3C4D5E6F7A8B: public
key imported`, and the encryption step must finish without `No public key`.

---

## Step 11 — Restore your key on a new machine

If the laptop dies, this is the whole recovery. The repository does **not** contain the
key, and GitHub secrets cannot be read back — they can only be overwritten. Two things
must therefore already live outside the laptop:

| Must survive the laptop | Kept in |
| --- | --- |
| `private.asc` | a password manager, plus an offline copy |
| the passphrase | a password manager, plus a handwritten copy |

```bash
gpg --import private.asc
gpg --list-secret-keys --keyid-format=long
gpg --fingerprint <KEY-ID>
```

- The fingerprint must be **the one you wrote down in step 5**. If it is not, you imported
  the wrong file.
- The public key, the key ID and the fingerprint are all **regenerated from the private
  key**: `gpg --armor --export <KEY-ID>`. That is why only `private.asc` needs custody.

Then decrypt one real archive, and prove the bytes first:

```bash
sha256sum -c inventoryai_prod_db-<stamp>.tar.gz.gpg.sha256
gpg --decrypt inventoryai_prod_db-<stamp>.tar.gz.gpg > backup.tar.gz
tar -tzf backup.tar.gz | head
```

Prove the whole thing on a throwaway keyring, so the real one is never touched:

```bash
export GNUPGHOME=$(mktemp -d)
gpg --import private.asc
gpg --list-secret-keys
rm -rf "$GNUPGHOME"
```

If that decrypts an archive, recovery is real. If it has never been done, it is only a
plan — and a key with an unknown passphrase is not a key at all.

---

## Step 12 — Expiry and revoke

**Check when your key expires:**

```bash
gpg --list-keys 1A2B3C4D5E6F7A8B
```

```text
pub   rsa4096 2026-12-01 [SC] [expires: 2028-12-01]
```

**Extend it** (do this before the expiry date, not after):

```bash
gpg --edit-key 1A2B3C4D5E6F7A8B
```

At the `gpg>` prompt: `expire` → `2y` → `save`. After extending, re-export the public key
(step 6) and replace `BACKUP_GPG_PUBLIC_KEY` in GitHub (step 10): the public key block
changes, and the old one in the secret carries the old expiry.

**Revoke it** — only when the private key is lost, stolen or compromised:

```bash
gpg --output revoke.asc --gen-revoke 1A2B3C4D5E6F7A8B
gpg --import revoke.asc
```

A revocation certificate was also created automatically with the key:

```bash
ls ~/.gnupg/openpgp-revocs.d/
```

Store that `.rev` file **separately from the private key**, so a stolen key can be revoked
without also handing over the key itself. Importing it is irreversible: a revoked key
cannot be un-revoked, and everything encrypted to it stays unreadable by it.

---

## Where your keys actually live

```bash
gpgconf --list-dirs homedir
```

```text
/c/Users/jeffe/.gnupg
```

That folder is your keyring. Gpg4win can use a **different** folder
(`%APPDATA%\gnupg`). If a command suddenly says you have no keys, run this line first: you
are probably looking at the other keyring.

---

## Quick reference

| I want to | Command |
| --- | --- |
| Check GPG is installed | `gpg --version` |
| See which program runs | `type -a gpg` |
| Find my keyring folder | `gpgconf --list-dirs homedir` |
| List my public keys | `gpg --list-keys` |
| List my private keys | `gpg --list-secret-keys` |
| See my key ID | `gpg --list-secret-keys --keyid-format=long` |
| See my fingerprint | `gpg --fingerprint <KEY-ID>` |
| Show my public key | `gpg --armor --export <KEY-ID>` |
| Save my public key | `gpg --armor --export <KEY-ID> > public.asc` |
| Copy my public key | `clip < public.asc` |
| Save my private key | `gpg --armor --export-secret-keys <KEY-ID> > private.asc` |
| Test my passphrase | `echo test \| gpg --clearsign --local-user <KEY-ID> > /dev/null` |
| Change my passphrase | `gpg --edit-key <KEY-ID>` then `passwd`, then `save` |
| Encrypt a file | `gpg --armor --encrypt --recipient <KEY-ID> file.txt` |
| Decrypt a file | `gpg --decrypt file.txt.asc` |
| Create a new key | `gpg --full-generate-key` |

---

## Five rules

1. **The public key is shareable. The private key is not.** Public → GitHub. Private →
   password manager and an offline copy, nowhere else.
2. **The passphrase is never written down in the repository, a chat, or a secret.** GPG
   cannot show it, and neither can anyone else.
3. **The fingerprint is the identity.** When two keys look alike, compare all 40
   characters.
4. **A backup you cannot decrypt is not a backup.** Test with step 9, then with a real
   archive before you need it.
5. **Lose the private key or the passphrase and the old backups stay locked forever.** New
   key, new secrets, new backups — that is the only path.

For where the private key and the passphrase are kept, and how to prove those copies work,
read [`key-custody.md`](key-custody.md). For the backup system itself, start at
[`README.md`](README.md).

# GPG in Git Bash — the simple guide

One page, twelve steps, Git Bash only. **This is the only GPG guide in this repository.**
Each step gives you **the command**, **what you should see**, and **what to copy**. If a
step shows something else, stop at that step.

As of 2026-12-05 this keyring holds **one key**, created on 2026-12-04: fingerprint
`E8990DA9908758B5898CA80EC73A87C7B922757C` — an `ed25519` primary with a `cv25519`
encryption subkey, user ID `jaffy <jeffernmalinaoqwe@gmail.com>`, expiry 2028-12-03.
Step 3 shows a real listing line by line and says which line matters; step 4 shows
the generation itself, which is already done — read it as a record rather than
repeating it. Every command below names a key by **fingerprint**, never by name or
email. The current key's facts are in
[`README.md`](README.md) §"The important facts, in one place"; the fingerprints in the older
examples belonged to keys that were deleted, and their archives cannot be read.

The steps after that use the made-up key ID **`1A2B3C4D5E6F7A8B`**, so that a worked example is
never mistaken for something you must copy. Replace it with **your** key ID — step 5 shows you
where to read it. Run the example unchanged and GPG answers
`gpg: error reading key: No public key`: that is the placeholder failing, not your keyring
(step 5 explains it).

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

**The check commands, side by side.** Four commands all answer the same question — *is GPG here?* —
and differ only in how much they tell you. All four are read-only. Pick by what you want to know
next; `gpg --version` is the one this step asks you to run, because it also prints `Home:`.

| Command | What it prints | Shows where `gpg` is? | Shows the keyring folder? | Use it when |
| --- | --- | --- | --- | --- |
| `gpg --version` | Version, library, licence, `Home:`, supported algorithms | No | **Yes** — the `Home:` line | You want the full picture, including which keyring will be used |
| `gpg --version \| head -1` | The version line only (`head -3` adds the library and copyright lines) | No | No | You only need proof that it is installed |
| `type -a gpg` | Every `gpg` on `PATH`, in the order bash will try them | **Yes — all of them** | No | You suspect a second installation, as above |
| `which gpg` | The first `gpg` on `PATH` only | Yes — **one only** | No | A quick one-line answer; not enough to spot a second copy |

Two details worth knowing:

- **`which` sees less than `type`.** `type` is a bash builtin and also reports aliases and
  functions; `which` is a separate program that searches `PATH` only and stops at the first match.
  That is why this guide proves the Gpg4win copy exists with `type -a`, and uses `command -v` in
  the proof above.
- **`&&` after a pipeline tests the wrong command.** In `gpg --version | head -1 && which gpg`,
  bash takes the exit status from `head` — the last command in the pipeline — not from `gpg`. If
  `gpg` were missing, `head` would still succeed on empty input and `which` would still run. Use
  `;` when both halves should run regardless, or `command -v gpg && gpg --version` when the second
  half really depends on the first.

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

**What you should see** (one key, created 2026-12-04):

```text
[keyboxd]
---------
pub   ed25519 2026-12-04 [SC] [expires: 2028-12-03]
      E8990DA9908758B5898CA80EC73A87C7B922757C
uid           [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
sub   cv25519 2026-12-04 [E] [expires: 2028-12-03]

[keyboxd]
---------
sec   ed25519 2026-12-04 [SC] [expires: 2028-12-03]
      E8990DA9908758B5898CA80EC73A87C7B922757C
uid           [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
ssb   cv25519 2026-12-04 [E] [expires: 2028-12-03]
```

**What each piece means.**

| Piece | Meaning | What it means for you |
| --- | --- | --- |
| `[keyboxd]` | The key lives in the keybox that GnuPG 2.4 manages for you (`pubring.kbx` in the `Home:` folder), not in an old-style `pubring.gpg` file. | Nothing to do. Every GnuPG 2.4 listing starts this way. |
| `---------` | A separator between one key and the next. | Nothing to do; with one key it appears twice. |
| `pub` | A **public** key. | Safe to share — this is the half GitHub Actions gets. |
| `sec` | The **secret** (private) key that goes with it. Shown only by `--list-secret-keys`. | Never share. |
| `ed25519` / `cv25519` | The algorithms: Ed25519 for the primary key, Curve25519 for the encryption subkey. | Each half shows its own; both are modern and compact. |
| `2026-12-04` | The creation date. | Fixed — it never changes. |
| `[SC]` | The primary key's jobs: **S**ign and **C**ertify (it signs and it can vouch for other keys). | Normal. This half does not encrypt. |
| `[E]` | The subkey's job: **E**ncrypt. | This is the half that actually encrypts a backup archive. |
| `[expires: 2028-12-03]` | The key stops working then: two years after creation. | The date to watch in step 12. |
| `E899 0DA9 … B922 757C` | The **fingerprint** — 40 hex characters, the key's full identity. | **This is the line to copy.** |
| `uid [ultimate]` | The user ID (`name <email>`) and the trust GPG assigned. Your own key is trusted automatically, hence `ultimate`. | The name and email you typed in step 4. |
| `sub` | A **public** subkey — the encryption half of `pub`. | Safe to share. |
| `ssb` | A **secret** subkey — the encryption half of `sec`. | Never share. |

**The line that matters** is the fingerprint, `E8990DA9908758B5898CA80EC73A87C7B922757C`.
That string *is* the key: it is the same in every command, on every machine, and in every
archive's metadata. Everything else on the screen describes it. The short **key ID** is the last
16 characters, `C73A87C7B922757C` — a nickname for typing, not an identity; step 5 reads both.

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
gpg: revocation certificate stored as '/c/Users/jeffe/.gnupg/openpgp-revocs.d/E8990DA9908758B5898CA80EC73A87C7B922757C.rev'
public and secret key created and signed.

pub   rsa4096 2026-12-01 [SC] [expires: 2028-11-30]
      E8990DA9908758B5898CA80EC73A87C7B922757C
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
| `gpg: revocation certificate stored as '…/E8990DA9908758B5898CA80EC73A87C7B922757C.rev'` | **The key's kill switch**, saved inside the keyring under `openpgp-revocs.d`. Copy it somewhere that is not this laptop — see [`key-custody.md`](key-custody.md). |
| `public and secret key created and signed.` | Success: both halves exist and the key works. |
| The final `pub` / `uid` / `sub` block | A summary of the new key. It shows no `[ultimate]` here because trust brackets appear in listings, not in the generation summary. |

**The lines that matter:** the 40 characters under `pub` (the **fingerprint**), the `.rev` path
(the **revocation certificate**), and `public and secret key created and signed.` (the proof it
worked). The **key ID** is not printed here; step 5 shows it.

**Running this step twice creates a second key.** A name and email are not an identity: the
command generates a brand-new key with a different fingerprint, not a replacement for the first
one. That is why every later command passes a **fingerprint** rather than `--recipient jaffy` —
with two keys sharing a name, such a recipient is ambiguous. The keyring held two keys until
2026-12-01; today it holds **one**, created 2026-12-04. The transcript further down is the
2026-12-01 RSA run, so its listing shows `rsa4096`; the current key was generated with option
`9` (ECC, Curve 25519) and shows `ed25519` / `cv25519` instead. Every prompt and menu is the same.

**That passphrase is now the only thing that unlocks your private key.** If you lose it,
the key cannot be used again — see step 8.6.

---

## Step 5 — Read your key ID and fingerprint

```bash
gpg --list-secret-keys --keyid-format=long
```

**You should see** (a real run, one key). The `gpg:` lines come
from the trust database check, not from the listing itself:

```text
gpg: checking the trustdb
gpg: marginals needed: 3  completes needed: 1  trust model: pgp
gpg: next trustdb check due at 2028-12-03
[keyboxd]
---------
sec   ed25519/C73A87C7B922757C 2026-12-04 [SC] [expires: 2028-12-03]
      E8990DA9908758B5898CA80EC73A87C7B922757C
uid                 [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
ssb   cv25519/81439C6B25DA07BD 2026-12-04 [E] [expires: 2028-12-03]
```

**The four `gpg:` lines** appear when GPG refreshes `trustdb.gpg`, its local trust database. They
are maintenance messages, not errors:

| Line | What it means |
| --- | --- |
| `gpg: checking the trustdb` | GPG is updating `trustdb.gpg` in the keyring folder. |
| `gpg: marginals needed: 3  completes needed: 1  trust model: pgp` | The web-of-trust thresholds for deciding how much to trust **other people's** keys. Your own keys are not judged this way. |
| `gpg: depth: 0  valid: 1  signed: 0  trust: … 1u` | `depth: 0` = your own keys; `valid: 1` = one key is valid; `1u` = it is `ultimate`. It counts keys, not subkeys. |
| `gpg: next trustdb check due at 2028-12-03` | The next automatic check: the key's expiry date. |

**Reading a `sec` line.** `sec` = **secret** key, the private half; `pub` = public half.
`ed25519/`**`C73A87C7B922757C`** — the 16 characters after the slash are the **KEY ID**, and they
are exactly the **last 16 characters of the fingerprint** printed underneath.

| Property | Value |
| --- | --- |
| Fingerprint (primary) | `E8990DA9908758B5898CA80EC73A87C7B922757C` |
| Key ID | `C73A87C7B922757C` |
| Subkey ID | `81439C6B25DA07BD` |
| Subkey fingerprint | `57AD4933D3504DC8FEFDD28281439C6B25DA07BD` |

`ssb` is the **subkey** that does the encrypting. Its fingerprint appears only with
`gpg --list-secret-keys --with-subkey-fingerprint`, and you never type it: **use the primary
fingerprint** everywhere, and GPG finds the subkey from it.

**The same key as steps 3 and 4.** These are the same 40 characters step 3 printed under `sec`,
and the same key the generation in step 4 produced. Step 3 shows the whole listing, step 4 shows
a key being born, and this step shows the short key ID that key answers to.

To print one fingerprint on its own:

```bash
gpg --fingerprint E8990DA9908758B5898CA80EC73A87C7B922757C
```

```text
pub   ed25519 2026-12-04 [SC] [expires: 2028-12-03]
      E899 0DA9 9087 58B5 898C  A80E C73A 87C7 B922 757C
uid           [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
sub   cv25519 2026-12-04 [E] [expires: 2028-12-03]
```

- Same 40 characters, now in groups of four for reading. **Spaces are only for reading** —
  when you paste it anywhere, remove the spaces.
- **The fingerprint is the identity**, not the key ID. The key ID is short and can clash;
  the fingerprint cannot.
- `gpg --fingerprint` reads the **public** keyring, so the subkey shows as `sub`. With
  `--list-secret-keys` the same subkey is `ssb`.

**If you see `gpg: error reading key: No public key`**, GPG looked for the key you named and
found nothing. It prints that same sentence for every cause, so work through these three:

| Cause | How it looks | Fix |
| --- | --- | --- |
| You ran the guide's example ID | `gpg --fingerprint 1A2B3C4D5E6F7A8B` | Use your own key. `1A2B3C4D5E6F7A8B` is made up; it exists in no keyring. |
| The ID is mistyped or cut short | `gpg --fingerprint 6B3DE9F7` | Paste all 40 characters of the fingerprint, or all 16 of the key ID — nothing shortened, no spaces. |
| Correct key, wrong keyring | It works in one Git Bash window but not another, or after `export GNUPGHOME=…` | Compare the `Home:` line from step 1, then run `gpgconf --list-dirs homedir`. |

The check that always tells you what is really there: `gpg --list-secret-keys --keyid-format=long`
with no arguments. Copy from its output rather than typing from memory.

The command also returns **exit code 2** when the key is missing, which is why a script that chains
after it with `&&` stops at that point.

**What to copy:** the 40 characters, no spaces.
**Where it goes:** `BACKUP_GPG_RECIPIENT` in step 10.

### Where the public key, the private key and the passphrase actually are

| | What it is on screen | Where it lives | How you use it |
| --- | --- | --- | --- |
| **Public key** | `pub` and `sub` | Inside the keyring (`pubring.kbx`). Its text form is produced on demand by `gpg --armor --export <FINGERPRINT>`. | Step 6: paste it into the GitHub secret `BACKUP_GPG_PUBLIC_KEY`, and put the same key's **fingerprint** in `BACKUP_GPG_RECIPIENT`. GitHub encrypts each archive to it. |
| **Private key** | `sec` and `ssb` | In the keyring folder: `~/.gnupg/private-keys-v1.d/`, **one file per key part**, named by a keygrip that is *not* the fingerprint (two files per key: primary and subkey). All four files in this keyring are passphrase-protected (checked 2026-12-01). | `gpg --decrypt` uses it automatically. To move it or back it up, export it — step 7's `gpg --armor --export-secret-keys <FINGERPRINT>`. Do not copy the `.key` files by hand. |
| **Passphrase** | **nowhere** — no command prints it | Nowhere on disk in readable form. GPG stores only the *protected* private key; the passphrase is what unlocks it while you use it. | Step 8 tests and changes it. Keep it in your password manager and on paper: if it is lost, the private key is unusable and every archive encrypted to that key is unreadable. |

Three consequences worth remembering:

- The **public key cannot decrypt**. Losing it costs nothing: it can be exported again from the
  private key at any time.
- The **private key is the one that matters.** Its only usable backup form is the export from
  step 7 plus the passphrase from step 8. Apart, the two are useless.
- GPG's agent may keep the passphrase in memory for a while after one successful use, so a second
  `gpg --decrypt` may not ask again. That is a cache, not storage: it disappears when the agent
  restarts, and it is never written to the keyring.

**The keyring holds one key, so there is nothing to choose between.** Both GitHub secrets must
describe **that** key: `BACKUP_GPG_PUBLIC_KEY` gets its exported public key, and
`BACKUP_GPG_RECIPIENT` gets the fingerprint `E8990DA9908758B5898CA80EC73A87C7B922757C`. If the
two describe different keys, GitHub encrypts to a key you are not expecting.

---

## Step 6 — Show and save your PUBLIC key

```bash
gpg --armor --export E8990DA9908758B5898CA80EC73A87C7B922757C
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

**If you see `gpg: WARNING: nothing exported`**, GPG matched no key and printed nothing. That
warning is not a crash: the command's **exit code is still 0**, so a script carries on as if it
worked, and a redirect still creates the file — empty:

```bash
gpg --armor --export 1A2B3C4D5E6F7A8B > public.asc
ls -l public.asc
```

```text
gpg: WARNING: nothing exported
-rw-r--r-- 1 jeffe 197609 0 Dec  2 01:14 public.asc
```

A 0-byte `public.asc` is the failure that surfaces much later, in step 10: the workflow imports
nothing and cannot encrypt an archive. Check the size before copying anything — a real export is a
few thousand bytes, not zero.

The causes are the ones from step 5:

| Cause | How it looks | Fix |
| --- | --- | --- |
| You ran the guide's example ID | `--export 1A2B3C4D5E6F7A8B` | Use your own fingerprint. The example ID is made up and matches nothing. |
| The ID is mistyped or cut short | `--export 6B3DE9F7` | Paste the whole 40-character fingerprint (16 hexadecimal characters also work, but a fingerprint has nothing shortened). |
| Correct key, wrong keyring | It works in one Git Bash window but not another | Compare the `Home:` line from step 1, then run `gpgconf --list-dirs homedir`. |
| The key was deleted | After `gpg --delete-secret-and-public-key` | Nothing left to export — create a key with step 4. |

`gpg --armor --export` with **no key at all** exports every public key in the keyring. That is a
quick way to prove the keyring is not empty; it is not what the backup needs, which is exactly one
key per secret.

**Save it as a file:**

```bash
mkdir -p ~/inventory-ai-backups/gpg-keys
gpg --armor --export E8990DA9908758B5898CA80EC73A87C7B922757C > ~/inventory-ai-backups/gpg-keys/public.asc
```

**Check the file.** `mkdir -p` prints nothing when it succeeds, so silence from it proves nothing
either way — the folder existing is not the same as the file being correct. These three lines are
the proof:

```bash
ls -l ~/inventory-ai-backups/gpg-keys/public.asc
head -1 ~/inventory-ai-backups/gpg-keys/public.asc
tail -1 ~/inventory-ai-backups/gpg-keys/public.asc
```

```text
-rw-r--r-- 1 jeffe 197609 3151 Dec  2 01:20 .../public.asc
-----BEGIN PGP PUBLIC KEY BLOCK-----
-----END PGP PUBLIC KEY BLOCK-----
```

Three things must be true: the size is not `0`, the first line is the `BEGIN` line, and the last
line is the `END` line. If the last line is anything else — a line of base64, or a `=Ab3d`-style
checksum — the file was cut short.

**If the size is `0`:** the export matched no key, and `>` still created the file, empty. That is
the whole failure — the `mkdir -p` above did its job, and the folder is fine. The empty file is the
problem, and nothing has read it yet. Both check lines report it:

```bash
ls -l ~/inventory-ai-backups/gpg-keys/public.asc
head -1 ~/inventory-ai-backups/gpg-keys/public.asc
```

```text
-rw-r--r-- 1 jeffe 197609 0 Dec  2 00:46 /c/Users/jeffe/inventory-ai-backups/gpg-keys/public.asc
```

- The `0` is the **size in bytes**, the fifth field of the `ls -l` line. Everything else there is
  permissions, links, owner, group, date and path. This one number is the whole verdict.
- `head -1` printed **nothing**, on the line right after `ls`. That is not a truncated paste or a
  broken command: an empty file has no first line to print. A correct file answers with
  `-----BEGIN PGP PUBLIC KEY BLOCK-----`.
- Both commands still exit `0`. Neither one fails on an empty file — the size and the missing line
  are the only evidence, so read them instead of looking for an error message.

Fix it by exporting again with **your own** fingerprint. The same redirect overwrites the empty
file, so there is nothing to delete first:

```bash
gpg --armor --export E8990DA9908758B5898CA80EC73A87C7B922757C > ~/inventory-ai-backups/gpg-keys/public.asc
ls -l ~/inventory-ai-backups/gpg-keys/public.asc
```

```text
-rw-r--r-- 1 jeffe 197609 3151 Dec  2 01:20 .../public.asc
```

Two rules while the size is `0`:

- **Do not run `clip <` on it.** The clipboard would be empty, and pasting it into step 10 would
  look like it worked.
- **Remember that `>` truncates.** A later bad export does not sit quietly beside a good file: it
  replaces it with an empty one. Check the size every time you write this file.

**Copy it to the clipboard:**

```bash
clip < ~/inventory-ai-backups/gpg-keys/public.asc
```

Nothing is printed — `clip` copies silently, so this proves only that the file was sent to the
clipboard, not that the file has content. Paste it somewhere to check, then go to step 10.

---

## Step 7 — Show and save your PRIVATE key

This is the one that must never leave your machine.

```bash
gpg --armor --export-secret-keys E8990DA9908758B5898CA80EC73A87C7B922757C > ~/inventory-ai-backups/gpg-keys/private.asc
```

- GPG asks for your **passphrase** here (or opens the pinentry window). Type it.
- Nothing is printed in the terminal — the key went straight into the file.

**Check the file.** Two things must be true: the size is not `0`, and the first line is the
private-key marker:

```bash
ls -l ~/inventory-ai-backups/gpg-keys/private.asc
head -1 ~/inventory-ai-backups/gpg-keys/private.asc
tail -1 ~/inventory-ai-backups/gpg-keys/private.asc
```

```text
-rw-r--r-- 1 jeffe 197609 3400 Dec  2 01:40 .../private.asc
-----BEGIN PGP PRIVATE KEY BLOCK-----
-----END PGP PRIVATE KEY BLOCK-----
```

- `-----BEGIN PGP PRIVATE KEY BLOCK-----` — **this is your private key**, the file that can
  decrypt your backups. Read the word: `PRIVATE`. A file whose first line says `PUBLIC KEY BLOCK`
  is the other half, renamed by mistake.
- The `END` line proves the file was written all the way to the bottom.

**What those three commands are for.** They answer three different questions, and none of them
opens or prints the key:

| Command | Question it answers |
| --- | --- |
| `ls -l` | Is there anything in the file? It prints permissions, links, owner, group, **size in bytes**, date and path — never the contents. This is the only one of the three that catches an empty file. |
| `head -1` | Which kind of file is this? It prints the first line only: the armour header, `PRIVATE` or `PUBLIC`. Silence here means there is no first line at all. |
| `tail -1` | Is it complete? It prints the last line, the `END` marker. Anything else means the file stops in the middle. |

That is why all three are run together: size, first line, last line. It is also safe to look at
the output — no key material is ever printed.

**If you see `gpg: WARNING: nothing exported`**, the export matched no key. It is the same
warning, with the **same exit code `0`**, as the public export in step 6 — so nothing looks
broken:

```bash
gpg --armor --export-secret-keys 1A2B3C4D5E6F7A8B > ~/inventory-ai-backups/gpg-keys/private.asc
ls -l ~/inventory-ai-backups/gpg-keys/private.asc
head -1 ~/inventory-ai-backups/gpg-keys/private.asc
```

```text
gpg: WARNING: nothing exported
-rw-r--r-- 1 jeffe 197609 0 Dec  2 00:50 /c/Users/jeffe/inventory-ai-backups/gpg-keys/private.asc
```

- The `0` is the **size in bytes** — the fifth field of the `ls -l` line. Everything else there is
  permissions, links, owner, group, date and path.
- `head -1` printed **nothing** below the `ls` line. That silence is the answer: an empty file has
  no first line. A real export would have answered
  `-----BEGIN PGP PRIVATE KEY BLOCK-----`.
- Both commands exit `0`. Nothing failed loudly — the size and the missing line are the only
  evidence, so this pair of commands is there to be read, not to produce an error.

This is the worst possible place for an empty file — worse than having no file at all.
`private.asc` is the one thing that survives a dead laptop, so a 0-byte one looks exactly like
coverage you do not have.

| Cause | How it looks | Fix |
| --- | --- | --- |
| The guide's example ID is still in the command | `--export-secret-keys 1A2B3C4D5E6F7A8B` | Use your own fingerprint. The example is made up and matches nothing. |
| The ID is mistyped or cut short | `--export-secret-keys 6B3DE9F7` | Paste the whole 40-character fingerprint. |
| Correct key, wrong keyring | It works in one Git Bash window but not another | Compare the `Home:` line from step 1, then run `gpgconf --list-dirs homedir`. |

One supporting clue: a working export of a passphrase-protected key asks for the passphrase (or
takes it from the agent's cache). An empty file with no prompt at all means GPG found no key to
unlock.

Fix it by exporting again with **your own** fingerprint — the same redirect overwrites the empty
file, so there is nothing to delete first:

```bash
gpg --armor --export-secret-keys E8990DA9908758B5898CA80EC73A87C7B922757C > ~/inventory-ai-backups/gpg-keys/private.asc
ls -l ~/inventory-ai-backups/gpg-keys/private.asc
```

Do not copy this file into a password manager or a USB stick while its size is `0`: an empty
attachment is worse than a missing one, because it is never looked at again.

**Where it goes, and where it must never go:**

| Keep it | Never |
| --- | --- |
| A password manager, as a file attachment | Paste it into GitHub, a chat, an email or a ticket |
| An offline copy (USB stick, kept apart from the laptop) | Commit it to the repository |
| A second encrypted copy on another disk | Leave it in `Downloads` |

**Test that both files match** (public and private belong together):

```bash
gpg --with-colons --list-keys E8990DA9908758B5898CA80EC73A87C7B922757C | awk -F: '/^fpr:/ {print $10; exit}'
gpg --with-colons --list-secret-keys E8990DA9908758B5898CA80EC73A87C7B922757C | awk -F: '/^fpr:/ {print $10; exit}'
```

**You should see** the same 40 characters, once from each command:

```text
E8990DA9908758B5898CA80EC73A87C7B922757C
E8990DA9908758B5898CA80EC73A87C7B922757C
```

That is the whole test: two identical lines. Different output means the two halves are not a
pair — stop before using them.

**What the command is made of**, left to right:

| Piece | Meaning |
| --- | --- |
| `--with-colons` | Ask GPG for machine-readable output: one record per line, fields separated by `:`. Without it the output is the pretty listing from step 5. |
| `--list-keys` / `--list-secret-keys` | Read the **public** keyring, or the **secret** one. |
| `awk -F:` | Split each line on `:`. |
| `/^fpr:/` | Keep only the record that starts with `fpr:` — the fingerprint. |
| `{print $10; exit}` | Print its 10th field (the fingerprint), then stop. |

**If it fails**, you get one of these instead — no fingerprint line at all:

```text
gpg: error reading key: No public key
gpg: error reading key: No secret key
```

- The first message comes from `--list-keys`, the second from `--list-secret-keys`: each names the
  half it was reading. They differ only because the two commands read different keyrings.
- Both mean the same thing: **there is no key with that selector**. Almost always it is the guide's
  example ID `1A2B3C4D5E6F7A8B` still in the command, or a fingerprint typed short. Use
  `gpg --list-secret-keys --keyid-format=long` with no arguments to see what actually exists.
- `awk` prints nothing, because no line matched `^fpr:`. Silence there is the failure.

**The pipe hides the error code.** `gpg` exits `2`, but in a pipeline the shell reports the status
of the **last** command — `awk`, which succeeded — so the pipeline exits `0`:

```bash
gpg --with-colons --list-keys 1A2B3C4D5E6F7A8B | awk -F: '/^fpr:/ {print $10; exit}'
echo $?
```

```text
gpg: error reading key: No public key
0
```

With `set -o pipefail` at the top of the script, the same pipeline exits `2`. Either way, read the
output: **no fingerprint line means it failed**, whatever the exit code says.

---

## Step 8 — The passphrase

### 8.1 What it is

The phrase **you typed twice in step 4**. GPG keeps only a scrambled fingerprint of it, so
there is **no command that prints your passphrase back to you**. Not `--list-keys`, not
`--export-secret-keys`, not `--edit-key`. Only you know it.

### 8.2 Test it

```bash
echo test | gpg --clearsign --local-user E8990DA9908758B5898CA80EC73A87C7B922757C > /dev/null
```

**What each part does:**

| Piece | Meaning |
| --- | --- |
| `echo test` | Feeds one short line, `test`, into GPG. |
| `--clearsign` | Sign it in the clear: the text stays readable and the signature sits under it. Signing needs the **secret** key, which is why this tests the passphrase. |
| `--local-user <fingerprint>` | Which secret key signs. The 40-character fingerprint or the 16-character key ID both work; a name alone can be ambiguous with more than one key. |
| `> /dev/null` | Throws the signed text away, so only the passphrase prompt and any error reach the screen. |

- GPG asks for the passphrase (or opens the pinentry window).
- **Correct passphrase:** no error, and the command finishes silently.
- **Wrong passphrase:**

```text
gpg: signing failed: Bad passphrase
```

That is the only way to find out: GPG tells you *right or wrong*, never *what it is*.

**If you see this instead**, no signing was attempted at all — the key it was told to use does not
exist:

```text
gpg: skipped "1A2B3C4D5E6F7A8B": No secret key
gpg: [stdin]: clear-sign failed: No secret key
```

- The first line names the **signer**: `--local-user` pointed at a key that is not in the secret
  keyring, so GPG skipped it.
- The second line is the **operation** failing, because it had no key left to sign with. Exit code
  `2`, and nothing is written to the output.
- This is not a passphrase problem. A wrong passphrase says `Bad passphrase`; it never says
  `skipped`. Here the key was never found.
- The causes are the ones from step 7: the guide's example ID `1A2B3C4D5E6F7A8B` left in the
  command, a fingerprint typed short, or the wrong keyring (`Home:` in step 1).

**One caveat about this test.** If the agent already holds the passphrase from earlier in the
session, the command finishes without asking — so it proves the key works, not that you can still
recall the passphrase. To force a real prompt, forget the cached one first:

```bash
echo RELOADAGENT | gpg-connect-agent
```

It answers `OK` and nothing else. Run the test after that, and you will be asked for the
passphrase for real.

### 8.3 Change it

```bash
gpg --edit-key E8990DA9908758B5898CA80EC73A87C7B922757C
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

**`gpg>` is the editor's own prompt, not a shell command.** Type `passwd` only *after* the prompt
has changed to `gpg>`. Typed into Git Bash, `gpg> passwd` means something else entirely: the shell
reads `>` as **output redirection**, so it runs `gpg` with no command at all and writes its output
to a new file named `passwd`:

```text
gpg: WARNING: no command supplied.  Trying to guess what you mean ...

gpg: signal Interrupt caught ... exiting
```

- `no command supplied` — that is literal: `gpg` was started with nothing to do, because `passwd`
  became a **file name**, not an argument.
- A 0-byte file called `passwd` now exists in the folder you were in. It is junk; check with
  `ls -l passwd` and remove it.
- `signal Interrupt caught` is your Ctrl+C ending the guessing process.

**How to tell which prompt you are at:**

| You see | You are | Type |
| --- | --- | --- |
| `jeffe@… MINGW64 ~/inventory-ai` followed by `$` | Git Bash | `gpg --edit-key <your fingerprint>` |
| `gpg>` with no folder, no `$`, no date | inside the editor | `passwd`, then `save` |

The order is always: run `--edit-key` first, wait for `gpg>`, then type the editor command.

**If you see this instead**, the key was never opened at all:

```text
gpg (GnuPG) 2.4.9; Copyright (C) 2025 g10 Code GmbH
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

gpg: key "1A2B3C4D5E6F7A8B" not found: No public key
```

- The three banner lines are printed because `--edit-key` is an interactive program. They are
  normal and are not part of the error.
- `gpg: key "<id>" not found: No public key` means the selector matched nothing in the keyring.
  Exit code `2`, and no `gpg>` prompt appears — there is nothing to edit.
- It says **public** key even though you came here to change a *private* key. `--edit-key` looks
  the key up by its public record, and the secret half hangs off that record. No public record,
  nothing to open.
- Same causes as every earlier step: the guide's example ID `1A2B3C4D5E6F7A8B` still in the
  command, a fingerprint typed short, the wrong keyring (`Home:` in step 1), or the key was
  deleted.

**What to do:** run it with your own fingerprint (the one from step 5). If you are not sure which,
ask the keyring instead of typing from memory:

```bash
gpg --list-secret-keys --keyid-format=long
```

If that prints nothing, there is no key to edit yet — create one with step 4. A passphrase belongs
to a key; it cannot be set on a key that does not exist.

**Inside the `gpg>` prompt, only three answers are safe here:**

| Type | What it does |
| --- | --- |
| `passwd` | Change the passphrase of the key it opened. |
| `save` | Write the change and leave. |
| `quit` | Leave without writing anything. |

Everything else (`expire`, `revsig`, `delkey`, `trust`) changes or destroys the key, which is not
what this step is for. Expiry has its own place in step 12.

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
gpg --armor --encrypt --recipient E8990DA9908758B5898CA80EC73A87C7B922757C test.txt
```

**If you see this instead**, nothing was encrypted:

```text
gpg: 1A2B3C4D5E6F7A8B: skipped: No public key
gpg: test.txt: encryption failed: No public key
```

| Line | Meaning |
| --- | --- |
| `gpg: <id>: skipped: No public key` | The **recipient** was not found in the keyring, so GPG skipped it. |
| `gpg: test.txt: encryption failed: No public key` | The **file** was then left without a recipient, so encrypting it failed. |

- Exit code `2`, and **no `test.txt.asc` is written** — the folder still holds only `test.txt`.
- It says *public* key because encryption uses the **public** half: anyone holding it can encrypt to
  you, and only the private key can undo it. This is the mirror of step 8, where signing needed the
  private half.
- Encryption never asks for the passphrase. A passphrase prompt here means the selector is wrong,
  not that the key is unusable.
- The causes are the same as everywhere else: the guide's example ID still in the command, a
  fingerprint typed short, or the wrong keyring. `--recipient` takes the fingerprint from step 5.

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
**Run workflow**. In the log, the import step must print
`gpg: key 6B3DE9F700C7CB58: public key "jaffy <jeffernmalinaoqwe@gmail.com>" imported`,
and the encryption step must finish without `No public key`.

That line carries the **16-character key ID**, not the 40-character fingerprint — the same key,
written shorter. If the log shows `Total number processed: 1` and `imported: 1`, the secret holds a
usable public key; if it shows `imported: 0` or `No public key`, `BACKUP_GPG_PUBLIC_KEY` is empty or
holds the 0-byte file from step 6.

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
gpg --list-keys E8990DA9908758B5898CA80EC73A87C7B922757C
```

```text
pub   ed25519 2026-12-04 [SC] [expires: 2028-12-03]
      E8990DA9908758B5898CA80EC73A87C7B922757C
uid           [ultimate] jaffy <jeffernmalinaoqwe@gmail.com>
sub   cv25519 2026-12-04 [E] [expires: 2028-12-03]
```

- `[expires: 2028-12-03]` is read from the key itself, so this line also tells you whether an
extension worked.
- Both the `pub` and the `sub` line carry that date; extending the primary alone leaves the
  encryption subkey with the old one.

**Extend it** (do this before the expiry date, not after):

```bash
gpg --edit-key E8990DA9908758B5898CA80EC73A87C7B922757C
```

At the `gpg>` prompt: `expire` → `2y` → `save`. After extending, re-export the public key
(step 6) and replace `BACKUP_GPG_PUBLIC_KEY` in GitHub (step 10): the public key block
changes, and the old one in the secret carries the old expiry.

**Revoke it** — only when the private key is lost, stolen or compromised:

```bash
gpg --output revoke.asc --gen-revoke E8990DA9908758B5898CA80EC73A87C7B922757C
gpg --import revoke.asc
```

A revocation certificate was also created automatically with the key:

```bash
ls ~/.gnupg/openpgp-revocs.d/
```

```text
E8990DA9908758B5898CA80EC73A87C7B922757C.rev
```

One `.rev` per key ever created here, named by fingerprint — the current key's is the one above,
and five older certificates for deleted keys sit beside it. The file lives inside the keyring
folder, which is the same laptop a thief would take, so keep a copy somewhere else as well — see
[`key-custody.md`](key-custody.md).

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

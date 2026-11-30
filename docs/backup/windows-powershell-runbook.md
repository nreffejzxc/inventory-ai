# Windows PowerShell GPG runbook

Practical commands for this laptop. Every command is labelled:

| Label | Meaning |
| --- | --- |
| **READ-ONLY** | Inspects state. Creates or changes nothing. |
| **SAFE TEST** | Uses disposable files in `%TEMP%`; does not touch the keyring or backups. |
| **SENSITIVE** | Handles key material or writes a key export. Read the warning first. |
| **DESTRUCTIVE** | Can delete or overwrite data, or revoke a key. Read the warning first. |

Placeholders to replace:

- `<ARCHIVE>` — an archive file name such as
  `inventoryai_prod_db-20261129T082613Z.tar.gz.gpg`
- `<FINGERPRINT>` — always
  `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` for this project
- `<WORKDIR>` — a folder you create for a recovery, outside the repository

Run these in **Windows PowerShell**, not Git Bash, unless a step says otherwise.

---

## 1. Installation and environment

### Check the GPG version — READ-ONLY

```powershell
gpg --version
```

Expected first line: `gpg (GnuPG) 2.5.24` in your normal PowerShell session. If
it says 2.4.x, Git's MSYS GnuPG is first on `PATH`; that is the build the
scheduled task uses.

### Find which executable PowerShell runs — READ-ONLY

```powershell
Get-Command gpg | Format-List Source, Version
where.exe gpg
```

`where.exe` lists every `gpg.exe` on `PATH`. On this laptop you may see:

```text
C:\Program Files\GnuPG\bin\gpg.exe
C:\Program Files\Git\usr\bin\gpg.exe
```

### Check the default GPG home — READ-ONLY

```powershell
gpgconf --list-dirs homedir
```

Your recorded default is `C:/Users/jeffe/AppData/Roaming/gnupg` (Gpg4win's
keyring, which does **not** hold the backup key).

### Check the custom GPG home — READ-ONLY

```powershell
gpgconf --homedir "$HOME\.gnupg" --list-dirs homedir
```

Expected: `C:/Users/jeffe/.gnupg` (GPG may print it with forward slashes).

### Prove `.gnupg` is a junction — READ-ONLY

```powershell
Get-Item "$HOME\.gnupg" | Select-Object FullName, LinkType, Target
```

Expected:

```text
FullName : C:\Users\jeffe\.gnupg
LinkType : Junction
Target   : {C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg}
```

### List the keyring directory safely — READ-ONLY

This lists names and sizes only. It does **not** read key contents.

```powershell
Get-ChildItem "$HOME\.gnupg" -Force |
  Select-Object Name, Length, LastWriteTime

Get-ChildItem "$HOME\.gnupg\private-keys-v1.d" -Force |
  Select-Object Name, Length
```

You should see one `.key` file, 4,022 bytes. Do not open or copy it by hand.

---

## 2. Key inspection

### List public keys — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --list-keys --keyid-format long
```

Expected:

```text
pub   rsa4096/DAA4DB67BAC14E26 2026-11-27 [CE]
      24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
uid                 [ultimate] Inventory AI DB Backup <backup@inventory-ai.local>
```

### List private (secret) keys — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --list-secret-keys --keyid-format long
```

Expected: the same key with a `sec` line instead of `pub`.

> **If this prints nothing**, stop and diagnose before trusting recovery. The
> public key can exist without the private key being readable. Check
> `Get-ChildItem "$HOME\.gnupg\private-keys-v1.d"` and the `gpg-agent` entry in
> §3. A keyring format mismatch (keyboxd vs. classic `pubring.kbx`) can also
> produce this; do not "fix" it by re-importing or regenerating anything.

### Display fingerprints — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --fingerprint 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
```

Use `--fingerprint --fingerprint` to show subkey fingerprints too.

### Check the key's structure in machine-readable form — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --with-colons --fingerprint 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
```

Useful lines:

- `pub:` — algorithm, length, key ID, creation timestamp
- `fpr:` — the full fingerprint
- `uid:` — the identity

### Check the GPG agent — READ-ONLY

```powershell
gpgconf --homedir "$HOME\.gnupg" --list-dirs agent-socket
gpgconf --homedir "$HOME\.gnupg" --list-components
```

To ask the agent for its version:

```powershell
"GETINFO version`n/bye" | gpg-connect-agent --homedir "$HOME\.gnupg"
```

This does not unlock or print the key.

### Inspect where the passphrase store is — READ-ONLY

```powershell
Get-Item "$HOME\.backup-secrets\gpg-passphrase.dpapi" |
  Select-Object FullName, Length, LastWriteTime
```

Do **not** print the file. It is a DPAPI blob, useful only to this Windows
account on this machine.

---

## 3. Key management

> **Before any SENSITIVE command**, read the whole step, choose an output path
> outside the repository, and make sure that path is not synced to OneDrive,
> Drive, R2 or any other cloud folder unless you have decided that is acceptable.

### Export the public key — SAFE (public material)

```powershell
gpg --homedir "$HOME\.gnupg" --armor `
  --output "$HOME\Desktop\inventory-ai-backup-public.asc" `
  --export 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
```

Check it:

```powershell
Get-Content "$HOME\Desktop\inventory-ai-backup-public.asc" -TotalCount 3
```

Expected first line: `-----BEGIN PGP PUBLIC KEY BLOCK-----`.

### Export the private key — SENSITIVE

**What this does:** writes a copy of the private key, protected only by its
passphrase, as an ASCII-armoured file. Anyone who obtains the file **and** the
passphrase can decrypt every archive.

**Precautions:**

- Write it to offline media or a location you control, not to the repository,
  OneDrive, Drive or R2.
- GPG will ask for the passphrase.
- Verify the exported file's fingerprint after import on the target machine.
- Delete any temporary copy you made.

```powershell
gpg --homedir "$HOME\.gnupg" --armor `
  --output "E:\inventory-ai-backup-private.asc" `
  --export-secret-keys 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
```

Replace `E:\` with a real offline/removable path. If the path does not exist,
GPG fails; it does not create directories.

### Import a public key — SAFE

```powershell
gpg --homedir "$HOME\.gnupg" --import "C:\path\to\inventory-ai-backup-public.asc"
```

Then verify the fingerprint (§2).

### Import a private key — SENSITIVE

**What this does:** adds a private key to this keyring. Do this only on a
machine you intend to use for decryption, and only from a copy you trust.

```powershell
gpg --homedir "$HOME\.gnupg" --import "E:\inventory-ai-backup-private.asc"
```

GPG may ask for the passphrase that protects the imported key.

### Verify the imported key — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --fingerprint 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
gpg --homedir "$HOME\.gnupg" --list-secret-keys --keyid-format long
```

The fingerprint must match **exactly**. An email match alone is not enough.

### The revocation certificate — DESTRUCTIVE if imported

Check that it exists:

```powershell
Test-Path "$HOME\.gnupg\openpgp-revocs.d\24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev"
```

**Do not run `gpg --import` on this file unless you intend to revoke the key.**
Importing it is the revocation. There is no undo.

---

## 4. Encryption and decryption with disposable files

These steps use `%TEMP%` and touch neither the keyring nor any real archive.

### Create a disposable sample — SAFE TEST

```powershell
$demo = Join-Path $env:TEMP "inventory-ai-gpg-demo"
New-Item -ItemType Directory -Force -Path $demo | Out-Null
Set-Content -Path "$demo\sample.txt" -Value "Inventory AI GPG test" -Encoding utf8
Get-Content "$demo\sample.txt"
```

### Encrypt it to the Inventory AI public key — SAFE TEST

```powershell
gpg --homedir "$HOME\.gnupg" --batch --yes --trust-model always `
  --encrypt --recipient 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26 `
  --output "$demo\sample.txt.gpg" "$demo\sample.txt"
```

Expected: a new `sample.txt.gpg`. No passphrase is needed — encryption uses the
public key.

### Decrypt it — SAFE TEST (asks for the passphrase)

```powershell
gpg --homedir "$HOME\.gnupg" --yes `
  --output "$demo\sample.out.txt" `
  --decrypt "$demo\sample.txt.gpg"
```

A pinentry dialog appears. Enter the passphrase there — **not** on the command
line, not in an environment variable, not in a file.

### Verify the output — READ-ONLY

```powershell
Get-Content "$demo\sample.out.txt"
Compare-Object (Get-Content "$demo\sample.txt") (Get-Content "$demo\sample.out.txt")
```

`Compare-Object` printing nothing means the files are identical.

### Prove the agent is caching — READ-ONLY / SAFE TEST

Run the decrypt again immediately. If it does not ask for the passphrase, the
agent is caching the unlocked key. That cache is why an unattended verification
can work for a short window after an interactive unlock.

Clear the cache (does not delete the key or any data):

```powershell
gpgconf --homedir "$HOME\.gnupg" --kill gpg-agent
```

Restart it:

```powershell
gpgconf --homedir "$HOME\.gnupg" --launch gpg-agent
```

After clearing, the next decrypt asks for the passphrase again. That is the
negative control: if it **still succeeds without asking**, the private key may be
unprotected — stop and investigate.

### Clean up the sample — DESTRUCTIVE (temp files only)

```powershell
Remove-Item -LiteralPath $demo -Recurse -Force
```

Check the path is the `inventory-ai-gpg-demo` folder before running this.

---

## 5. Working with a real archive (read-only checks)

These do not decrypt or restore, and do not need the passphrase.

### Verify the SHA-256 sidecar — READ-ONLY

```powershell
$archive = "C:\path\to\<ARCHIVE>"
$expected = ((Get-Content -LiteralPath "$archive.sha256" -Raw) -split '\s+')[0].ToLower()
$actual   = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLower()
"expected: $expected"
"actual  : $actual"
$actual -eq $expected
```

The last line must print `True`. If it prints `False`, stop — do not decrypt,
restore or "repair" the file.

### List the key and fingerprint again before decrypting — READ-ONLY

```powershell
gpg --homedir "$HOME\.gnupg" --list-secret-keys --keyid-format long
gpg --homedir "$HOME\.gnupg" --fingerprint 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
```

If the secret key is missing, stop. The archive cannot be opened on this
machine.

---

## 6. Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| `gpg: Fatal: ... directory does not exist` | `--homedir` received a path GPG could not resolve (often a mixed `C:\` and `/c/` path) | Use `"$HOME\.gnupg"` exactly, in PowerShell, with double quotes |
| `gpg: can't connect to the gpg-agent` | The agent is not running or the keyring is locked by another process | `gpgconf --homedir "$HOME\.gnupg" --launch gpg-agent`, then retry |
| `No pinentry` | No terminal/dialog is available to ask for the passphrase | Run in an interactive PowerShell window; or use the non-interactive loopback route in `docs/BACKUP_ENCRYPTED_RUNBOOK.md` |
| `No secret key` / `public key decryption failed` | Wrong keyring, or the private key is absent | Check `--homedir` and `--list-secret-keys`; do not weaken the key |
| `Bad passphrase` | Wrong passphrase, or a wrapper added whitespace/BOM | Type it in pinentry; for scripted use, use the documented normalising path |
| `ERR 67108933 Not implemented` from `gpg-connect-agent` | This host's agent refuses `PRESET_PASSPHRASE` | Use the loopback route; do not keep editing `gpg-agent.conf` |
| `gpg: invalid size of lockfile` | A stale lock in the keyring, often from mixing GPG builds | Close other GPG processes; do not delete key files |
| The listing shows the public key but no `sec` line | The private key is not in the keyring being read | This is the critical failure for recovery; check the junction and the keyring format before doing anything else |

---

## 7. What not to run

Never run these as a casual check:

- `gpg --import ...rev` — revokes the key.
- `gpg --delete-secret-keys` — destroys the only copy.
- `gpg --export-secret-keys` piped into a chat, a log or a repo file.
- Any command with `--passphrase <value>` — the value enters process history.
- Any command that prints the DPAPI blob's decrypted contents into a shared
  terminal, screenshot or document.

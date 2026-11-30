# GPG key management

This page explains the GPG ideas in plain language, then the actual Inventory AI
key configuration, then what happens when a key or passphrase is lost.

Nothing here asks you to export, import, move or regenerate a key. The commands
in [`windows-powershell-runbook.md`](windows-powershell-runbook.md) include those
operations, labelled and warned, for when you deliberately choose to do them.

---

## 1. The pieces, explained

| Term | Plain meaning |
| --- | --- |
| **GPG / GnuPG** | The encryption program. It can create keys, encrypt files and decrypt them. |
| **Keyring** | The folder where GPG keeps your keys. Here it is `C:\Users\jeffe\.gnupg`, a junction to `Desktop\Inventory-AI-Backup-Keys\gnupg`. |
| **Public key** | The padlock. Anyone may have it. It encrypts files **to** the owner of the private key. It cannot decrypt. |
| **Private (secret) key** | The key to the padlock. It decrypts. If it is lost, every archive encrypted to its public key becomes unreadable. |
| **Passphrase** | The password that unlocks the private key. GPG does not store the passphrase next to the key. |
| **GPG agent (`gpg-agent`)** | A background helper that holds an unlocked private key for a while, so you are not asked for the passphrase on every operation. |
| **Pinentry** | The small dialog (or terminal prompt) that asks for the passphrase. The passphrase goes to the agent, not to the backup script. |
| **Key fingerprint** | A 40-hexadecimal-character identity for a key. This is what you verify out of band; a short key ID or an email address is ambiguous. |
| **Key ID** | The last 16 hex characters of the fingerprint. Convenient, less safe to trust. |
| **Revocation certificate** | A pre-generated file that, if imported, marks the key as revoked. It is the "cancel this key" button. Store it separately and do not import it by accident. |
| **Keygrip** | An internal identifier for the private key file stored in `private-keys-v1.d`. |
| **Armoured (`.asc`)** | Text form of a key or encrypted file, safe to paste or store in a text file. |

### Why the public key goes to GitHub but the private key must not

The cloud runner's job is only to **encrypt**. Encryption needs the public key.
If the private key were on the runner, anyone who could read a workflow secret,
a runner log, a forked workflow or a compromised job could decrypt every archive
in Drive and R2. Keeping only the public key there means the cloud pipeline can
produce ciphertext it cannot read.

Decryption happens on a machine you control, with the private key and a
passphrase you supply.

### Why the passphrase matters

The private key file on disk is protected by the passphrase. Without it, a
copied key file is not directly usable. The passphrase therefore protects the
archives even if the key file is copied.

Two things follow:

- Do **not** create an unprotected key to make automation easier.
- The passphrase is now as important as the private key. Losing either makes the
  archives unreadable.

---

## 2. The actual Inventory AI key

Verified against the live keyring on **2026-11-30** with read-only commands:

```text
pub   rsa4096/DAA4DB67BAC14E26 2026-11-27 [CE]
      24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26
uid                 [ultimate] Inventory AI DB Backup <backup@inventory-ai.local>
```

| Property | Value | How it was checked |
| --- | --- | --- |
| Algorithm | RSA 4096 | `gpg --list-keys --keyid-format long` |
| Long key ID | `DAA4DB67BAC14E26` | same |
| Fingerprint | `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` | same, and `--with-colons --fingerprint` |
| User ID | `Inventory AI DB Backup <backup@inventory-ai.local>` | same |
| Created | 2026-11-27 | same |
| Capabilities | `[CE]` — certify + encrypt | same |
| Expiry | none shown in the listing | same; re-check before relying on it |
| Public key export | `Desktop\Inventory-AI-Backup-Keys\backup-public-key.asc`, 1,668 bytes | folder listing |
| Private key file | `gnupg\private-keys-v1.d\E3D7678CF84C0B844F8B59FD1F52688FAB449ECB.key`, 4,022 bytes | folder listing |
| Revocation certificate | `gnupg\openpgp-revocs.d\24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev`, 1,804 bytes | folder listing |
| Passphrase store | `secrets\gpg-passphrase.dpapi`, 620 bytes | folder listing |
| Keyring location | `C:\Users\jeffe\.gnupg` → junction to `Desktop\Inventory-AI-Backup-Keys\gnupg` | `Get-Item` shows `LinkType: Junction` and that target |
| Keyring format | `public-keys.d\pubring.db` (keyboxd) | folder listing; `common.conf` contains `use-keyboxd` |

### What was verified, and what was not

| Statement | Status |
| --- | --- |
| The public key and fingerprint exist and match the values above | **Verified** (read-only listing on 2026-11-30) |
| The private key file exists in the keyring | **Verified** (file listing; not read) |
| The private key **decrypts an archive** | **Recorded, not re-tested here.** The 2026-11-28 development log records a full drill that restored 47,158 documents after a cold agent, which proves the key + passphrase worked then. |
| The private key is passphrase-protected | **Recorded, not independently re-proved in this pass.** Proving it requires an actual decrypt after clearing the agent cache; see the negative control in `docs/BACKUP_ENCRYPTED_RUNBOOK.md`. |
| There is exactly one private-key copy | **Verified by folder listing**: there is no armoured secret-key export in the escrow folder. |
| Separate-machine recovery works | **Not verified.** See [`security-and-limitations.md`](security-and-limitations.md). |

### A Windows-specific wrinkle: two GPG installations

This laptop has two GnuPG installations with **different keyrings**:

| Installation | Version seen | Default home | Has the backup key? |
| --- | --- | --- | --- |
| Git for Windows MSYS GnuPG | 2.4.9 (when run from Git Bash) | `C:\Users\jeffe\.gnupg` | **Yes** |
| Gpg4win (native) | 2.5.24 (the version reported in your PowerShell environment) | `C:\Users\jeffe\AppData\Roaming\gnupg` | **No** by default |

The repository's scheduled Windows wrapper pins `C:\Program Files\Git\usr\bin`
first on `PATH` for exactly this reason. Manual GPG commands **must** pass
`--homedir "$HOME\.gnupg"` so they read the keyring that holds the key,
whichever `gpg.exe` is first on `PATH`.

`scripts/run-db-backup.ps1` also runs `gpg --batch --list-keys` against the
recipient before starting, so a wrong installation fails immediately rather
than halfway through a backup.

---

## 3. What happens if something is lost

| Lost | Effect | Recovery |
| --- | --- | --- |
| **Public key** | You cannot create new backups on that machine until it is re-imported. Existing archives are unaffected. | Restore `backup-public-key.asc` into the keyring, or export it again from a keyring that still has it. |
| **Private key** | Every archive encrypted to that key becomes **permanently unreadable**. There is no "reset" and no server-side recovery. | None, unless you have an independent copy — the Bitwarden copy or the offline paper copy. |
| **Passphrase** | The private key is present but cannot be unlocked. Effectively the same as losing the private key. | None, unless the passphrase is in a password manager or another copy. |
| **Both, but archives survive** | The ciphertext is intact but unusable. | Only a previously exported private key + remembered passphrase can open it. |
| **Revocation certificate** | You cannot cleanly revoke the key if it is compromised. | You can still generate a revocation certificate later with the private key, if you still have it. |
| **Laptop / Windows profile** | DPAPI-bound passphrase is unreadable elsewhere; a private key that existed only on that disk is gone. | Only an escrow private key + password-manager passphrase let you recover. |

### The asymmetry to remember

The public key can be recreated from the private key. The private key cannot be
recreated from the public key. So:

- back up the **private key** and the **passphrase**, separately;
- the public key is convenient, not critical.

### Where the key and passphrase are actually kept

The owner's custody (decided 2026-11-30):

- the **private key** in **Bitwarden**, and on **paper** held personally offline;
- the **passphrase** in **Bitwarden**, and on the same paper;
- neither one in the same place as the archives they open.

The step-by-step is [`key-custody.md`](key-custody.md).

---

## 4. Keyring layout on this machine

```text
C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\
├── README.md                                  the folder's own recovery guide
├── SECURITY-CHANGE-2026-11-28.md              dated note about the move
├── backup-public-key.asc                      public key export (safe to share)
├── gnupg\
│   ├── common.conf                            contains "use-keyboxd"
│   ├── gpg-agent.conf                         agent configuration
│   ├── public-keys.d\pubring.db               public keyring (keyboxd)
│   ├── private-keys-v1.d\
│   │   └── E3D7678CF84C0B844F8B59FD1F52688FAB449ECB.key
│   ├── openpgp-revocs.d\
│   │   └── 24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev
│   ├── trustdb.gpg
│   └── random_seed
└── secrets\
    ├── gpg-passphrase.dpapi                   DPAPI-protected passphrase
    ├── healthchecks-ping-url                  heartbeat URL (secret)
    ├── rclone-client.json                     rclone OAuth client material
    └── restore-drill-ping-url                 drill heartbeat URL (secret)

C:\Users\jeffe\.gnupg          → junction to ...\Inventory-AI-Backup-Keys\gnupg
C:\Users\jeffe\.backup-secrets → junction to ...\Inventory-AI-Backup-Keys\secrets
```

The `.key` file is in GnuPG's **agent** format, not an ASCII-armoured export. It
is not something you can read or copy meaningfully as text; use
`gpg --export-secret-keys` if you deliberately create an escrow copy.

---

## 5. The revocation certificate

GnuPG creates a revocation certificate automatically when a key is generated.
On this machine it is:

```text
C:\Users\jeffe\Desktop\Inventory-AI-Backup-Keys\gnupg\openpgp-revocs.d\24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev
```

What it does:

- It is a pre-signed statement that the key is revoked.
- **Importing it revokes the key.** That is a deliberate, destructive action.
- It is not passphrase-protected in the usual sense; treat the file itself as
  sensitive.
- Keep a copy somewhere separate from the private key. If the key is compromised,
  importing this certificate tells everyone who has the public key to stop using
  it.

Do **not** run `gpg --import` on this file to "check" it. Check only that it
exists:

```powershell
Test-Path "$HOME\.gnupg\openpgp-revocs.d\24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26.rev"
```

---

## 6. How GPG asks for the passphrase

1. A command needs the private key (decrypt, sign, export-secret-keys).
2. GPG asks `gpg-agent` for the key.
3. If the agent does not already hold the unlocked key, it starts **pinentry**.
4. Pinentry shows a dialog (or, in a terminal, a prompt) and returns the
   passphrase to the agent.
5. The agent caches the unlocked key for its configured lifetime.
6. The command proceeds.

Consequences:

- **A command with no terminal can still work** if the agent cache is warm.
- **A command with no terminal and a cold cache fails** rather than waiting
  forever: the repository's decrypt path uses `--pinentry-mode error` when stdin
  is not a TTY.
- **Scheduled jobs never need the passphrase for backup creation**, because
  creation only encrypts.
- **A verification or restore always needs the passphrase** unless the agent
  already holds the key.

The repository's non-interactive path reads the passphrase from stdin with
`GPG_PASSPHRASE_ON_STDIN=1` and `--pinentry-mode loopback --passphrase-fd 0`.
The passphrase is never a command-line argument, an environment value, or a file
the wrapper reads. For manual use, prefer the pinentry dialog.

---

## 7. Rules that keep the key safe

1. Never put the private key, an armoured secret export, or the passphrase in the
   repository, in Drive/R2, in a chat, in a screenshot, or in a shell history.
2. Never create an unprotected key "just for automation".
3. Never delete the private key while any retained archive was encrypted to it.
4. Verify the **fingerprint**, not the email or short key ID, before importing or
   trusting a public key.
5. Keep the revocation certificate separate from the private key.
6. Keep at least one private-key copy and one passphrase copy somewhere other
   than this laptop. Today, neither exists outside it — see
   [`security-and-limitations.md`](security-and-limitations.md).

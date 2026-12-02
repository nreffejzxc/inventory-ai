# GPG and GitHub secrets — command reference

**What this is.** A short, copy-paste reference for the GPG commands this project uses, and for
updating the two backup secrets from a terminal instead of the GitHub web UI. The step-by-step
explanation lives in [`gpg-key-management-guide.md`](gpg-key-management-guide.md); this page is the
cheat sheet beside it.

**What this is not.** Not a tutorial, and not a place for secrets. Only the public fingerprint belongs
in a file; the private key and the passphrase stay in the keyring and the password manager.

---

## 0. Set the two variables once per shell

```bash
FP=48EFE85DBE4F09B677231027A07C5544DD357118
REPO=nreffejzxc/inventory-ai
```

Every command below then reads `$FP` and `$REPO`, so nothing has to be retyped and nothing is stored.

---

## 1. Identifiers

| Name | Looks like | Used for |
| --- | --- | --- |
| Fingerprint | 40 hex, `48EF E85D … DD35 7118` | `-r`, `-u`, `BACKUP_GPG_RECIPIENT`, every script |
| Long key ID | last 16, `A07C5544DD357118` | reading logs and `--list-packets` output |
| Short key ID | last 8, `DD357118` | humans only — never in a script |
| Keygrip | 16 hex | the file name in `private-keys-v1.d/` |

Use the **full fingerprint**. A short key ID is not unique.

---

## 2. Look at the keyring

```bash
gpg --list-secret-keys --keyid-format=long     # sec / ssb / uid, the whole picture
gpg --fingerprint "$FP"                        # the identity behind the fingerprint
gpg --with-colons --list-keys "$FP"            # machine-readable; the form the workflow asserts on
```

`[SC]` is the primary key (sign and certify); `[E]` is the encryption subkey that encrypts backups.

---

## 3. The passphrase

```bash
# Is there one? Metadata only — this never reveals the passphrase.
gpg --export-secret-keys "$FP" | gpg --list-packets | grep -iE 'protect|s2k'

# Does it open? Kill the cache first, or the test proves nothing.
gpgconf --kill gpg-agent
echo test | gpg --clearsign -u "$FP" > /dev/null; echo "exit=$?"

# Change it — needs the old one; there is no reset.
gpg --edit-key "$FP"     # then: passwd, save
```

`iter+salt S2K, algo: 7` means AES-256 with a salted, iterated KDF. Two blocks mean the primary key
**and** the subkey are protected. Silence from the sign test is success: `> /dev/null` discards the
signed text, and only errors reach the terminal.

---

## 4. Export and import

```bash
gpg --export --armor "$FP"                 # public — safe to share, this is the GitHub secret
gpg --export-secret-keys --armor "$FP"     # private — never share, never paste
gpg --import pubkey.asc                    # import a public key
gpg --delete-secret-and-public-key "$FP"   # remove a key pair; irreversible
```

---

## 5. A probe that proves the pair works

```bash
D=$(mktemp -d)
printf 'probe\n' > "$D/p.txt"
gpg --batch --yes --trust-model always -r "$FP" -e -o "$D/p.gpg" "$D/p.txt" \
  && gpg --batch --yes -d -o "$D/p.out" "$D/p.gpg" \
  && cat "$D/p.out"
rm -rf "$D"
```

`--trust-model always` skips the "untrusted key" prompt for your own key; `--batch --yes` keeps it
non-interactive.

---

## 6. Ready-made combinations

| Goal | Command |
| --- | --- |
| Which key was an archive encrypted to? | `gpg --list-packets a.tar.gz.gpg \| grep -iE 'keyid\|pubkey'` |
| Decrypt, then check the sidecar checksum | `gpg --decrypt a.tar.gz.gpg > a.tar.gz && sha256sum -c a.tar.gz.gpg.sha256` |
| Decrypt and unpack in one step | `gpg --decrypt a.tar.gz.gpg \| tar -xzf - -C ./restore` |
| Prove an exported public key is the right one | `gpg --export --armor "$FP" \| gpg --list-packets \| grep -iE 'keyid\|user ID'` |
| Show the keygrip behind each secret key | `gpg --with-keygrip --list-secret-keys \| grep -i keygrip` |

The file names inside `private-keys-v1.d/` are keygrips, not fingerprints.

---

## 7. Update the two backup secrets without the web UI

GitHub secrets are **write-only**: `gh` encrypts the value on this machine with the repository's
public key before sending it, and nothing can read it back. `gh` takes the value from **stdin**, so it
never appears in the shell history or in `ps`.

```bash
# 1. Public key → BACKUP_GPG_PUBLIC_KEY
gpg --export --armor "$FP" | gh secret set BACKUP_GPG_PUBLIC_KEY --repo "$REPO"

# 2. Fingerprint → BACKUP_GPG_RECIPIENT  (printf, not echo: no trailing newline)
printf '%s' "$FP" | gh secret set BACKUP_GPG_RECIPIENT --repo "$REPO"

# 3. Prove the update landed — the timestamp moves to "now".
gh secret list --repo "$REPO"
```

**Why `printf '%s'`.** `echo` appends a newline, so the secret would be 41 characters instead of 40,
and the workflow's `gpg --list-keys --with-colons "$BACKUP_GPG_RECIPIENT"` assertion would fail.

**Both secrets must describe the same key.** Updating one and not the other leaves the runner
importing key A while it encrypts to key B.

Related commands:

```bash
gh secret set NAME --repo "$REPO" < value.txt         # value already in a file
gh secret set NAME --repo "$REPO" -f .env             # one or more values from a dotenv file
gh secret list --repo "$REPO" --json name,updatedAt   # machine-readable
gh secret delete NAME --repo "$REPO"                  # remove one
```

---

## 8. Trigger and watch a backup run

```bash
gh workflow run backup-daily.yml --repo "$REPO" --ref main -f force=true
gh run list --workflow=backup-daily.yml --repo "$REPO" --limit 3
gh run watch "$(gh run list --workflow=backup-daily.yml --repo "$REPO" --limit 1 \
  --json databaseId --jq '.[0].databaseId')" --repo "$REPO"
```

`force=true` bypasses the same-day guard, so a manual run actually does something.

---

## 9. Check the secret pair locally, the way the runner does

```bash
printf '%s' "$BACKUP_GPG_PUBLIC_KEY" | gpg --batch --import
gpg --batch --list-keys --with-colons "$BACKUP_GPG_RECIPIENT" > /dev/null
```

With your local values, a matching result means the pair is consistent and the runner will get past
its import step. A failure here is the same failure the workflow reports.

---

## 10. Rules that keep this safe

- The full fingerprint everywhere; no short key IDs in scripts.
- The public key and fingerprint may be shared. The private key and passphrase never leave the machine
  and the password manager.
- `gpgconf --kill gpg-agent` before any passphrase test, or the cache answers for you.
- No output from `--clearsign > /dev/null` means success; only errors print.
- A secret cannot be read back. Only `updatedAt` proves an update.
- Rotating the key means updating **both** secrets in the same sitting.

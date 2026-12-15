# Archive recipients — seven R2 archives are encrypted to keys nobody holds — 2026-12-09

**Scope.** `npm run backup:recipients` was run once against `R2:inventoryai-backups/backups` on
2026-12-09 (Asia/Manila), with the read-only R2 credential. It reads the first 4 KB of each object,
takes the recipient key id out of the OpenPGP packet header, and compares it with the secret keys in
this laptop's keyring. No passphrase was used, no archive was decrypted, nothing was downloaded in
full, and no object, key or bucket setting was changed.

## What ran

```bash
rclone lsf R2:inventoryai-backups/backups --files-only          # 14 archives
rclone cat --count 4096 R2:inventoryai-backups/backups/<name> | gpg --batch --list-packets
gpg --batch --with-colons --list-secret-keys                     # 81439C6B25DA07BD, C73A87C7B922757C
```

The two held ids are the encryption subkey `81439C6B25DA07BD` and the primary `C73A87C7B922757C` of
`E8990DA9908758B5898CA80EC73A87C7B922757C`, the only key this machine holds
([`../../backup/key-custody.md`](../../backup/key-custody.md) §1).

## Result

| Archive (UTC) | Recipient key id | Verdict |
| --- | --- | --- |
| `…20261129T082613Z` | `DAA4DB67BAC14E26` | **unreadable** — key deleted |
| `…20261130T211124Z` | `AC1A9C013E389151` | **unreadable** — key deleted |
| `…20261201T082753Z` | `AC1A9C013E389151` | **unreadable** — key deleted |
| `…20261202T103136Z` | `AC1A9C013E389151` | **unreadable** — key deleted |
| `…20261203T151024Z` | `7B577AF42ED535D6` | **unreadable** — key not held, not documented |
| `…20261204T203408Z` | `7B577AF42ED535D6` | **unreadable** — key not held, not documented |
| `…20261205T065803Z` | `7B577AF42ED535D6` | **unreadable** — key not held, not documented |
| `…20261205T111605Z` | `81439C6B25DA07BD` | readable |
| `…20261205T200957Z` | `81439C6B25DA07BD` | readable |
| `…20261206T064832Z` | `81439C6B25DA07BD` | readable |
| `…20261206T201031Z` | `81439C6B25DA07BD` | readable |
| `…20261207T071950Z` | `81439C6B25DA07BD` | readable |
| `…20261208T014002Z` | `81439C6B25DA07BD` | readable |
| `…20261208T175826Z` | `81439C6B25DA07BD` | readable |

All names are `inventoryai_prod_db-<timestamp>Z.tar.gz.gpg`. The run reported
`14 checked: 7 encrypted to a held key, 7 to a key this machine does not have, 0 unreadable` and
exited 1.

## The seven archives that are permanently unreadable

These seven can never be restored — not from this laptop, not from anywhere else:

```text
inventoryai_prod_db-20261129T082613Z.tar.gz.gpg   → DAA4DB67BAC14E26
inventoryai_prod_db-20261130T211124Z.tar.gz.gpg   → AC1A9C013E389151
inventoryai_prod_db-20261201T082753Z.tar.gz.gpg   → AC1A9C013E389151
inventoryai_prod_db-20261202T103136Z.tar.gz.gpg   → AC1A9C013E389151
inventoryai_prod_db-20261203T151024Z.tar.gz.gpg   → 7B577AF42ED535D6
inventoryai_prod_db-20261204T203408Z.tar.gz.gpg   → 7B577AF42ED535D6
inventoryai_prod_db-20261205T065803Z.tar.gz.gpg   → 7B577AF42ED535D6
```

"Permanently" is not an inference from a failed decrypt. It follows from the record: the private
halves of those keys were deleted in the 2026-12-04 rotation and stay deleted
(`SECURITY_CHANGE_2026-12-04.md`: "every archive encrypted to one of them is permanently
unreadable"); no export of them exists in `~/inventory-ai-backups/gpg-keys`; and the custody the
owner confirmed on 2026-12-09 covers `E8990DA9…` only. This check adds the one thing the notes did
not state archive by archive: exactly which objects in the bucket are affected.

Two of the three key ids map to documented deletions:

| Key id in the archive | Documented fingerprint | Where |
| --- | --- | --- |
| `DAA4DB67BAC14E26` | `24BBDA0C3A6D6273C9A8C3B1DAA4DB67BAC14E26` | `SECURITY_CHANGE_2026-11-27.md`, `-12-04.md` |
| `AC1A9C013E389151` | `34C51F2EF7AC0FDD0EBB2258AC1A9C013E389151` | `SECURITY_CHANGE_2026-11-27.md`, `-12-04.md` |

## `7B577AF42ED535D6` — a recipient no document in this repository names

Three archives, dated 2026-12-03 to 2026-12-05 06:58, are encrypted to `7B577AF42ED535D6`, and that
id appears **nowhere** in the repository:

- `grep -rn "7B577AF4" --include=*.md .` → no match on 2026-12-09, before the id was added to
  [`SECURITY_CHANGE_2026-12-04.md`](../../SECURITY_CHANGE_2026-12-04.md).
- The six fingerprints the 2026-12-04 note records as removed and staying removed end in
  `DAA4DB67BAC14E26`, `AC1A9C013E389151`, `EEEEACF562DBBDB9`, `6B3DE9F700C7CB58`,
  `B78D898889ACE007` and `A07C5544DD357118`. None of them is `7B577AF42ED535D6`.
- The archive itself cannot resolve it. Its header carries the 8-byte id and nothing else — the dump
  reads `encrypted with ECDH key, ID 7B577AF42ED535D6` with no issuer-fingerprint subpacket, so the
  primary fingerprint is not recoverable from the ciphertext.

So one of two things is true, and this note does not decide which: `7B577AF4…` is an **encryption
subkey** of one of the six deleted primaries (the notes list primary fingerprints only, so a subkey
would not appear there), or it belongs to a key whose creation was never written down. Both readings
end the same way for the data — no held key, no readable archive — but they differ for the record:
if it is a subkey, the deletion list should say so; if it is its own key, its history is missing
from the repository. Resolving it needs a record of that key, which was not found here.

## What this means for retention

Retention is a **7-day maximum age**: after a verified upload, archives older than 7 days are
deleted with their sidecar, and the newest archive is protected
([`../../backup/README.md`](../../backup/README.md); `RETENTION.maxAgeDays = 7` in
`server/src/services/platformBackups.service.ts`).

1. **Deleting the seven costs nothing.** They cannot be restored today, so retention removing them
   loses no recovery option. Keeping them costs storage and, worse, makes the bucket look fuller
   than the recovery it actually offers.
2. **The restorable window is about 3 days 7 hours, not 7 days.** Three of the archives *inside*
   the window — `20261203T151024Z`, `20261204T203408Z`, `20261205T065803Z` — are among the
   unreadable seven. At the time of the run the oldest restorable archive was `20261205T111605Z`
   (2026-12-05T11:16Z) and the newest `20261208T175826Z`, so a retention rule that advertises 7 days
   was really offering 3.3. Any statement of the form "we keep a week of restorable backups"
   overstates coverage by roughly half; a count of objects is not a count of recoverable copies.
3. **The invariant a retention rule needs is per-archive, not per-age.** An archive inside the window
   is only worth keeping if it names a key that is still held. That is the property this check
   measures, and it is the reason to re-run it after any key rotation rather than trust the window.
4. **Open observation, not investigated here:** the bucket held archives older than 7 days on
   2026-12-09 (`20261129T082613Z` is ~10 days old) although retention is documented as operational
   and runs after each verified upload. Either the cleanup is not deleting what the documentation
   says, or it keeps more than 7 days. No workflow log was read for this note, so no cause is
   claimed — only the discrepancy between the listing and the documented rule.

## What this does not establish

- **A held recipient is not a working decryption.** A key whose passphrase is lost, or an expired
  encryption subkey, still reads "readable" here. Only `backup:db:encrypted --verify` and the
  restore drill turn "the right key" into "the right bytes"; the 2026-12-07 archive has been
  restored and the 2026-12-08 archive verified, and those are the two most recent proofs.
- **This is one moment in one bucket.** Four archives a day are added, so the list ages immediately.

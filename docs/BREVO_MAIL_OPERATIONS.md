# Brevo mail operations

**Scope:** the Brevo transport used by verification codes, password-reset codes, invitations and
audit alerts. **Last reviewed:** 2026-11-24. This page documents checks only; it does not change
credentials, IP settings, environment values or production configuration.

Brevo is the only built-in mail provider in this repository. The server reads `MAIL_PROVIDER=brevo`,
`BREVO_API_KEY` and `MAIL_FROM`; the key is server-side only.

## 1. Read-only health check

Run from `server/`:

```bash
npm run check:brevo
```

The check uses only:

| Request | Purpose |
| --- | --- |
| `GET https://api.brevo.com/v3/account` | Prove the API key is accepted and read the remaining email credits. |
| `GET https://api.brevo.com/v3/senders` | Prove `MAIL_FROM` matches an **active** sender. |

It never calls `POST /v3/smtp/email`, never sends a message, and never changes Brevo settings. It
does not accept a key or address as a command-line argument and prints no key, address, account
email, company detail or raw upstream body. Only statuses, HTTP codes and safe snake_case provider
codes are printed.

An `OK` result looks like this (values are illustrative):

```text
[brevo:check] config  : OK — MAIL_PROVIDER=brevo; credential and sender are set.
[brevo:check] auth    : OK — HTTP 200.
[brevo:check] ip      : NOT PROVEN — this source IP reached Brevo, but the authorized-IP list is not exposed here. A 200 does not prove allowlisting while IP blocking is inactive.
[brevo:check] sender  : ACTIVE — MAIL_FROM matches an active sender.
[brevo:check] credits : 287 remaining (1 email plan(s)).
[brevo:check] result  : OK — API authentication, active sender and remaining credits verified.
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Key accepted, `MAIL_FROM` active, and a positive email-credit balance. |
| `1` | Brevo rejected the key, the sender is missing or inactive, or credits are zero. |
| `2` | Configuration is incomplete, Brevo/network could not be checked, or the response did not prove all three checks. |

### Credits

`/v3/account` returns a `plan` array. This project counts entries with
`creditsType: "sendLimit"` and excludes `type: "sms"`; credit values may be numeric or string. A
positive result is the **remaining email allowance**. `0` means Brevo cannot send the next
verification code, reset code, invitation or audit alert. Credit is shared by all mail this account
sends, so a retry storm also consumes it.

### Active sender

`MAIL_FROM` may be a bare address or `Name <address>`; the diagnostic matches the address
case-insensitively. A sender must exist in Brevo and have `active: true`. Creating a sender is not
enough: the address must be verified (Brevo sends a verification email when it is created), and a
newly created but unverified sender is inactive. Domain authentication is separate and is not
proven by this check.

### Authentication and error reading

The API key is sent only in the `api-key` header. The check sets an explicit `User-Agent` and
`Accept: application/json`, because a bare request can be refused by Cloudflare before Brevo sees
it.

| Result | Meaning |
| --- | --- |
| `401` | The key is missing, invalid or revoked. IP authorization is not checked because authentication failed first. |
| `403` | The source IP is not authorized, or the key lacks the required permission. The diagnostic labels this as an IP-or-permission refusal; Brevo does not expose the ordinary account's authorized-IP list through this API. A Cloudflare `Error 1010` page is a request-shape refusal, not a Brevo key/sender verdict. |
| `429` | Brevo rate limit; wait and retry. |

The `ip` line is deliberately **NOT PROVEN** after a `200`. A successful GET proves this source
address can reach Brevo now; it does not prove the address is on the authorized list, especially
while Brevo's API-key learning phase has IP blocking inactive. Authorized-IP membership remains a
Brevo UI check, separated below.

The diagnostic does not prove actual inbox delivery, bounce handling, domain alignment or
suppression status. Those require provider events or a separately approved delivery test.

## 2. Authorized IPs — what must be allowlisted

> **There is no universal Brevo API range to copy into this repository.** Brevo does not require
> every customer to allow the same source ranges. The required entries are **this deployment's
> outbound (egress) IP addresses or CIDRs**.

Brevo's **Settings → Security → Authorized IPs** list is shared by API keys and SMTP keys. It
accepts IPv4, IPv4 CIDR, IPv6 and IPv6 CIDR, and an owner or a user with the
`SMTP & API – Authorized IPs` permission can add up to 1,000 entries at once. Add the egress
addresses used by:

- the production Render service;
- any local operator or CI runner that runs `check:brevo` or sends mail;
- any second application instance that can call Brevo.

An IP/CIDR is environment-specific. Keep the actual list in the owner's operations record, not in
the repository.

### API learning phase and blocking

Brevo documents a two-phase process for API keys:

1. **Learning:** calls from a new IP are automatically authorized. Brevo authorizes the caller's
   **`/24` subnet** — for example, `192.168.1.25` authorizes `192.168.1.0/24`.
2. **Blocking:** if no new IP is detected for **30 days**, Brevo activates blocking of unknown IPs.
   A blocked call produces a Brevo security email naming the blocked IP and the key used; the IP
   also appears in the **Unauthorized IP addresses** list.

An account can instead use automatic authorization or email-notification authorization in the
security settings. Manually authorizing an address also activates blocking of all unauthorized
IPs for API and SMTP calls, so authorize every required address **before** enabling or adding one.
For SMTP keys there is no learning phase; all SMTP client addresses must be authorized before SMTP
blocking is enabled.

References: [Brevo IP security](https://developers.brevo.com/docs/ip-security),
[authorized/blocked IP help](https://help.brevo.com/hc/en-us/articles/5740111683858-Authorize-and-block-IP-addresses-for-API-and-SMTP-security).

For Render: obtain the service's outbound address from the host/Render rather than guessing a
public range. If the plan does not expose a stable outbound range, use the address in Brevo's
blocked-IP notification and authorize that exact host (`/32` for IPv4 or `/128` for IPv6). Do not
widen a CIDR merely to avoid a repeat.

## 3. Exact verification after an IP change

Do this for every source address that sends or checks Brevo mail. It does not require a
credential change.

1. **Record the new egress.** Run from the host that will call Brevo:
   `curl -sS https://api.ipify.org` (or the IPv6 equivalent). If the host has no shell, use the
   blocked-IP email and Unauthorized list as the evidence instead. Record the address privately.
2. **Authorize before cutover.** In Brevo: **Settings → Security → Authorized IPs → Authorize IP
   addresses**. Add the new IPv4/IPv6 address or CIDR, plus the old address while rolling back.
   Confirm the new entry is present and the API-key blocking status is the intended one.
3. **Export the list.** Use Brevo's **Export CSV** and keep the exported list with the change
   record. Never paste the production list into this repository.
4. **Check from the new host.** From `server/` run `npm run check:brevo`. `0` proves the key is
   accepted, `MAIL_FROM` is active and credits are positive from that egress. A `200` on this check
   does **not** prove the IP is on the allowlist when IP blocking is inactive; step 2 is the
   allowlist proof.
5. **Read a failure precisely.** `401` means key/auth; `403` means authorized IP or key permission;
   `2` means configuration/network/unknown. Do not rotate the key first when the code is `403`.
   If a Cloudflare `Error 1010` appears, treat it as request shape and check the client's
   `User-Agent`/headers.
6. **Run a delivery test only with separate approval.** `check:brevo` deliberately sends nothing.
   Actual inbox delivery is a different check; do not send one merely to verify an IP change.
7. **Observe, then remove the old entry.** After the old host is no longer serving traffic and the
   new host has passed the checks, remove the old IP in **Authorized IPs**, export the list again,
   and record the final state.
8. **Repeat for every caller.** A local or CI runner has its own egress address; authorizing the
   Render IP does not authorize a laptop.

### Change checklist

- [ ] New egress address/CIDR recorded privately.
- [ ] New entry visible in Brevo Authorized IPs.
- [ ] Old entry retained for rollback.
- [ ] `npm run check:brevo` exits `0` from the new host.
- [ ] `MAIL_FROM` is active and credits are positive.
- [ ] Exported CSV attached to the change record.
- [ ] Old entry removed only after the observation window.
- [ ] No key, address or CSV content committed.

## 4. API key rotation

Rotate the Brevo key without changing the sender or the authorized-IP list. The list is shared by
API and SMTP keys, so a new key does not bypass an IP refusal; fix a `403` at the IP/permission
layer first, not by rotating.

1. **Create the replacement key.** In Brevo: **Settings → SMTP & API → API keys → Create a new
   API key**. Give it only the permissions this mail path needs. Do not delete the old key yet.
2. **Stage the value outside the repository.** Put the new value in the target environment's
   secret store (Render → **ai-inventory** → **Environment** → `BREVO_API_KEY`). Never paste it into
   this repository, a ticket, a screenshot, a shell history file or a chat message.
3. **Deploy or restart the service** so the process reads the new value. A saved environment
   variable that does not restart the process changes nothing yet.
4. **Verify from every sending egress.** From `server/` run `npm run check:brevo` on each host that
   sends mail or runs the check. A `0` proves the new key is accepted, `MAIL_FROM` is an active
   sender and credits are positive. A `403` still means IP-or-permission; do not rotate again.
5. **Observe one approved message path.** Use the normal application path with the owner's
   approval. Do not send a test alert merely to rotate a key; `check:brevo` already sends nothing.
6. **Revoke the old key.** After the observation window, delete the old key in Brevo. Record the
   rotation time, the operator, the key names (not values), the check results and the revoke time
   in the private operations record.
7. **Rollback.** If the new key fails, restore the old value in the environment and restart. Keep
   the old key active until the new one has passed every egress check; revoking it first removes
   the rollback path.

Do not rotate in response to a `401` and a `403` as though they were the same failure. `401` is a
key problem; `403` is usually an authorized-IP or key-permission problem. The diagnostic prints
only statuses and safe provider codes, never the key, sender address or upstream body.

## 5. What this does not cover

- Bounce, complaint, suppression and delivered-event monitoring.
- SPF, DKIM and DMARC alignment for the sender domain.
- Per-recipient delivery state after a partial send; the audit-alert ledger records provider
  acceptance separately, but it does not receive Brevo delivery events.
- Automatic scheduling of this check or a low-credit alert.

Those are proposed follow-ups; none are implemented by this page.

# 8. Preparing the Google Play submission

The paperwork around the artifact. [Guide 7](7-over-the-air-updates.md) covers builds and updates.
It separates what the bundle **is** (measured), what the console **should say**, and what **blocks**
submission. **Nothing has been uploaded**; there is no Play Console access in this repository.

**Current release gate (measured 2026-11-21).** This is planning only: nothing has been uploaded and
no Play Console app is recorded in this repository. The tree declares **`versionName 1.0.2`**, and
EAS remote `versionCode` is **10**, so the next `production` build auto-increments to **11**.

There are four blockers:

1. **No store artifact.** No AAB exists for 1.0.2. Both earlier AABs were built before the
   account-deletion screen and their EAS records were deleted; they are not uploadable. The latest
   Android EAS build (`820251b4…`, 2026-11-09) is a **`production-apk`**, not an AAB.
2. **Play account and testing.** Play Console access is not recorded here. If the owner's developer
   account is a **personal** account created after 2023-11-13, Play requires a closed test with
   **12 testers opted in continuously for 14 days** before production access. An organization
   account is outside that rule. Confirm the account type before promising a launch date.
3. **Store assets.** The feature graphic is missing and clean screenshots have not been captured; the
   existing icon needs a 512×512 Play export.
4. **Local lint is red.** Mobile `npm run lint` reports six `react-hooks/set-state-in-effect` errors;
   CI does not run that script, so the merge gate alone does not prove a releasable tree. See §8.1.

The `production` profile passes the live build-environment guard; `production-apk` currently reports
missing Firebase/native configuration and must not be treated as a store candidate.

## 1. The artifact

| | |
|---|---|
| Store artifact for 1.0.2 | **None.** No AAB has been built or uploaded for this version. |
| Latest Android EAS build | `820251b4-dc8a-46a3-9b25-0faa0a9c1529`, `production-apk`, **versionCode 10**, commit `67e8dbc7`, created 2026-11-09, internal APK; artifact expires 2026-11-23. **Not an AAB.** |
| Next store build | `production` profile, `versionName 1.0.2`, auto-increment **versionCode 11** (remote is 10). |
| Package | `com.inventoryai.app` |
| SDK levels | new build must be `minSdk 24`, `targetSdk ≥ 36`; the gate enforces both. |
| Signature | EAS-managed production keystore; the AAB must carry a JAR signature. No keystore is in the repo. |
| Permissions | 11 expected; the gate requires `CAMERA` and `INTERNET` and refuses `SYSTEM_ALERT_WINDOW`. |
| Ads / analytics / billing | none in `package.json` |
| Update channel | `production`, runtime **1.0.2** |
| Embedded JavaScript | the gate must find `Delete my account`, `Type DELETE to confirm`, `Continue with Google` and `Create your workspace`. |

`targetSdk 36` meets Play's rule that new apps and updates target Android 16 (API 36) from
31 August 2026.

### 1.1 Pre-upload gate — is this the app we think we built?

Packaging checks pass on a bundle that is still the wrong artifact, so the gate has two layers:

```bash
cd mobile
npm run check:aab -- /path/to/inventory-ai.aab          # the file you are about to upload
npm run check:aab -- --bundle path/to/index.android.bundle   # a bare Metro/Hermes bundle
npm run check:aab -- --self-test                        # the controls on their own
# 0 verified · 1 wrong (each failure named) · 2 not verified (could not read)
```

1. **Packaging**: package `com.inventoryai.app`; `versionName` equal to the embedded config; `minSdk 24`
   / `targetSdk ≥ 36`; a JAR signature; channel `production` on the project's `u.expo.dev` URL; runtime
   version equal to the version; no `SYSTEM_ALERT_WINDOW`; `CAMERA` and `INTERNET` present; the
   production API host in the bundle and no `localhost:4000`; no `expo-dev-menu`, `expo-dev-launcher`
   or `react-native-web`.
2. **Bundle parity**: four user-visible sentences must be in `base/assets/index.android.bundle` —
   `Delete my account`, `Type DELETE to confirm`, `Continue with Google`, `Create your workspace`.
   One control fails if a probe is no longer copy in `app/`/`components/`, so a reworded sentence
   cannot silently disarm it.

CI runs the bundle half by exporting the app's JavaScript with Metro/Hermes and checking the same
four sentences.

| Artifact | versionCode | Packaging | Deletion copy | Verdict |
|---|---|---|---|---|
| `09d77d3d…` | 2 | passes | **0** | WRONG (exit 1) |
| `4b133d62…` | 3 | passes | **0** | WRONG (exit 1) |
| Metro export of `HEAD` | — | — | 4/4 | VERIFIED (exit 0) |

Evidence: [`2026-10-24-release-aab`](../evidence/device-runs/2026-10-24-release-aab/README.md).

> **Both of those build records were deleted from EAS on 2026-10-26** (roadmap §27FN): their ids are
> now dead pointers and their artifacts answer `400`. The table above is the *evidence that the gate
> works*, not a pair of files anyone can download. The authoritative store artifact is the **next**
> build — run §1.1 on it, and record its id only after `eas build:view <id>` resolves.

### 1.2 EAS, signing and account access (measured 2026-11-21)

| Fact | Measurement |
|---|---|
| EAS project | `@jeffernqwes-team/inventory-ai` (`607eca05-1175-43ed-86a0-1829e91c9531`) |
| EAS CLI identity | `jeffernqwe`, owner of the personal account and `jeffernqwes-team`; the project is owned by the team |
| Android signing | EAS-managed production keystore used by the current builds; no keystore or password is in the repository. The AAB gate verifies that a JAR signature is present, not its cryptographic validity |
| Play App Signing | **Not enrolled / never exercised.** The first Play upload will enrol the EAS key as the upload key and let Google generate the app-signing key |
| Remote version | `versionCode 10`; the next `production` build auto-increments to **11** |
| Latest Android build | `820251b4…`, `production-apk`, 1.0.2, versionCode 10, commit `67e8dbc7`, 2026-11-09; internal APK, not an AAB, artifact expires 2026-11-23 |
| Build quota | 7 of 15 Android builds used in the 2026-11-01 → 2026-12-01 cycle; 0 overage |
| Build-environment guard | `production` **passes** `check:build-env -- --live`; `production-apk` reports missing Firebase values and the two native config files, so it must not be promoted to a store candidate |
| Play Console | **No access, credentials or service account is recorded in this repository.** Account type and console access are unverified |

`check:build-env` was run on 2026-11-21 and its self-test passed 17 controls. It reads variable
**names** only; no secret value is printed.

## 2. Store listing

| Field | Value |
|---|---|
| App name (30) | `Inventory AI` |
| Short description (80) | `Track stock, scan barcodes and ask an AI assistant about your inventory.` (77) |
| Category | Business |
| Contact email | the owner's Play account email |
| Privacy policy URL | `https://ai-inventory-l1mi.onrender.com/privacy` — live, measured |
| Account deletion URL | `https://ai-inventory-l1mi.onrender.com/account-deletion` — live, measured |
| Terms URL | `https://ai-inventory-l1mi.onrender.com/terms` — live, measured (no console field; linked from the privacy policy) |

**Full description (draft, 4,000 max).** Adjust tone, keep facts:

> Inventory AI keeps a small business's stock accurate without a spreadsheet.
>
> Record stock in and out, transfer quantities between locations, and see what is running low before
> it runs out. Scan a product barcode to find it instantly, and print a shelf label with its barcode
> as a PDF you can share.
>
> Products, categories, locations, suppliers and purchase orders live in one place, and every
> movement writes a transaction, so the history of a product can be read back rather than guessed.
> An audit trail records who changed what.
>
> The built-in assistant answers questions about your own inventory — what to reorder, what a
> product's stock is at each location, how much stock is tied up — and it is read-only: it can look,
> summarise and explain, and it cannot change your data.
>
> Roles decide what each person can do: an owner or admin manages users and settings, managers run
> stock movements, staff can look things up. Each business sees only its own data.

| Graphic | Status |
|---|---|
| App icon 512×512 | `mobile/assets/icon.png` is 1024×1024 — downscale |
| Feature graphic 1024×500 | **MISSING** |
| Phone screenshots (≥2) | candidates in `docs/evidence/device-runs/2026-10-24-release-build/` show auth flows; capture clean Dashboard / Inventory / Product / Assistant screens |

## 3. App content declarations

| Section | Answer |
|---|---|
| Privacy policy | the `/privacy` URL above; must match §4 |
| Account deletion | in-app **Profile → Delete account**, plus `/account-deletion` |
| App access | all functions need sign-in → provide a review account (§7) |
| Ads | No |
| Content rating | no violence, sexuality, gambling, drugs, profanity or user-to-user chat; expect *Everyone* / PEGI 3 |
| Target audience | 18+ (business tool) |
| News / health / financial / government features | No |
| Advertising ID | not used; no `AD_ID` permission |
| Data safety | §4 — an owner decision, not a guess |

## 4. Data safety — what the app handles

| Data | Collected | Goes to | Purpose |
|---|---|---|---|
| Name, email | yes, at creation | our MongoDB + Firebase | account, sign-in, mail |
| Password | never seen by our code | Firebase only | sign-in |
| Inventory records | yes | our MongoDB | the core function |
| Assistant questions/answers | yes | our MongoDB + **OpenRouter** (question and the inventory data read) | answering |
| Audit trail | yes | our MongoDB, owner/admin visible | governance |
| Device/installation ids | via Firebase / Play services | Google | sign-in |
| Crash logs, analytics, advertising data | **no SDK installed** | — | — |

Recommended conservative answers: collected = name, email, and "other user-generated content"
(inventory records, assistant messages); shared with service providers for app functionality —
Google (Firebase), Brevo (email delivery), OpenRouter (the assistant); encrypted in transit (HTTPS
only; release refuses cleartext); deletion via the in-app flow and the public page.

## 5. Permissions the reviewer sees

| Permission | Why |
|---|---|
| `CAMERA` | barcode scanning while the scan screen is open; no photos stored or uploaded |
| `READ/WRITE_EXTERNAL_STORAGE` | Expo template + `expo-file-system`, **capped at API 32** |
| `INTERNET`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `VIBRATE` | normal, install-time |
| `USE_BIOMETRIC` / `USE_FINGERPRINT` | `androidx.biometric`, a dependency of the token store; not used in V1 |
| `DUMP` | `androidx.profileinstaller`, signature-level |
| `…READ_GSERVICES` | Google Play services |
| `com.inventoryai.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` | the app's own |

No location, SMS, call log, contacts, microphone or all-files access. `SYSTEM_ALERT_WINDOW` was
removed on 2026-10-24 ([evidence](../evidence/device-runs/2026-10-24-permission-trim/README.md)).

## 6. The Play requirements

### 6.1 Privacy policy — live

`GET /privacy` (`server/src/pages/privacyPolicy.ts`), outside `/api`, names the processors (Firebase,
Brevo, OpenRouter, MongoDB Atlas, Render), what is not collected, the camera's barcode-only use,
retention, security, 18+, and how to delete an account and what happens to the data.

Measured 2026-10-24: **200 text/html**, CSP with the stylesheet hash, `no-store`, `no-referrer`,
`frame-ancestors 'none'`, no `X-Powered-By`; `POST /privacy` is 404; no script, so it renders signed out.

Still to do: confirm `CONTACT_EMAIL`; decide whether to add a legal entity/jurisdiction line (the
draft claims neither); paste the URL into the console and open it in a **private window**.

### 6.2 Terms of use — live

`GET /terms` (`server/src/pages/termsOfUse.ts`). Play has no field for it, so it is linked from the
privacy policy, the deletion page and **Profile → Legal** — all asserted by tests. It states that the
assistant is **read-only and can be wrong** (not accounting, tax, legal or safety advice), that a
**sole member's business is deleted with their account**, and that no consumer right is limited.
Measured 2026-10-25: **200**, `no-store`, `no-referrer`, `nosniff`, CSP hash, both links 200, no
placeholder; opened on the phone. Tests: `TERMS-page.test.mjs`, `legal-pages-in-app.test.tsx`.

### 6.3 Account deletion — live and measured on production

Play requires **both** an in-app path and a web URL.

- **In the app:** Profile → **Delete account** (`mobile/app/(app)/delete-account.tsx`) states what is
  deleted and what stays, requires the word `DELETE` and re-authentication (Firebase ID token for a
  linked account, current password for a legacy one), then signs out.
- **On the web:** `GET /account-deletion` (`server/src/pages/accountDeletionPage.ts`), public and
  unauthenticated.
- **On the server:** `DELETE /api/auth/me` (`accountDeletion.service.ts`). The account is always
  `req.user.id` and the operation is a **tombstone**:

| Removed | Kept |
|---|---|
| name, real email, password hash, Firebase identity, all sessions, reset/verification records, AI conversations and messages | the business's stock, movements, purchase orders and audit trail, with the person's `userId` set to `null`; the `User` row survives anonymously |

Ownership decides the rest: if another member remains, records stay, and a sole OWNER is refused
`409 LAST_OWNER_TRANSFER_REQUIRED` until someone else is made owner; if nobody else remains and the
caller is the OWNER, the account **and the whole business** are deleted, which the screen states
before the button. A repeat request converges (`changed: false`).

Measured on production 2026-10-24 with a disposable tenant: 12/12 checks (register 201, sign-in 200,
STAFF 201/200, mistyped word 400, wrong password 400 `INVALID_CURRENT_PASSWORD`, session still valid
after refusals, deletion 200, dead token 403 `ACCOUNT_DISABLED`, deleted login 401, owner unaffected
200, deleted member absent from `GET /api/users`), leftovers 0. Device-tested with a throwaway
account, including the Google Sign-In branch (provider identity answered `auth/user-not-found`; the
same Google account could not get back in). The Google chooser fix and this screen reached the phone
by **OTA**, not a build — neither AAB contains them.

### 6.4 Developer account, target API and testing gate

- **Target API 36** is required for new apps and updates since 2026-08-31. The existing AAB measured
  `targetSdk 36`; the artifact gate enforces at least 36 on the new build.
  [Play target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878)
- **AAB only.** New apps must use an Android App Bundle; Play App Signing is automatic for new apps.
  [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756)
- **Confirm the developer account type before promising a date.** A **personal** account created
  after **2023-11-13** must run a closed test with at least **12 testers opted in continuously for
  14 days** before applying for production access. Internal testers do **not** count toward closed
  testing; the clock is per tester, and opting out and back in restarts it. Organization accounts
  are outside this rule. [Play testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)
- **Access.** The owner signs into Play Console with the Google account that owns the developer
  account; two-factor authentication and developer-identity verification must be current. For this
  manual first upload, do not create a service account or share credentials.
- **Production-access review** follows the closed test for eligible personal accounts (Google says
  usually seven days or less, sometimes longer). Plan roughly three weeks end to end, not two.

## 7. The review account

Give Play reviewers, in "App access", the `OWNER` login on the **fixed demo tenant**:
`demo-preview@example.invalid`, owner **Demo Tester**, and the password you set below. The tenant is
deliberately disposable and every figure is fixed: **14 curated products, 136 units across three
locations, 9 in stock / 5 at or below minimum (1 out of stock), and 30 ledger movements**. It seeds no
supplier or purchase order, so do not send reviewers to those screens expecting sample rows. Never
give a real customer account.

### Seed and verify it

Run from `server/` against production:

```bash
# PREVIEW — names the database, writes nothing
NODE_ENV=production MONGODB_DB_NAME=inventoryai_prod_db \
  SEED_CONFIRM=seed-demo-tenant \
  npm run seed:demo-tenant -- --database=inventoryai_prod_db --dry-run

# EXECUTE — DEMO_ACCOUNT_PASSWORD becomes the reviewer's password
NODE_ENV=production MONGODB_DB_NAME=inventoryai_prod_db \
  DEMO_ACCOUNT_PASSWORD='choose-a-strong-password' SEED_CONFIRM=seed-demo-tenant \
  npm run seed:demo-tenant -- --database=inventoryai_prod_db
```

Proceed only when the real run ends with `OK — … checks match the fixture`; a non-zero exit or any
`FAIL` line means do not give the tenant to a reviewer. The command creates the identity if absent and
refreshes that demo identity's password when
`DEMO_ACCOUNT_PASSWORD` is supplied. It never touches a real account.

Verify independently, without trusting the seeder's own report:

```bash
NODE_ENV=production MONGODB_DB_NAME=inventoryai_prod_db \
  npm run verify:demo -- --database=inventoryai_prod_db \
  --email=demo-preview@example.invalid --expect-products=14
```

Expect exit 0 and `Products : 14 — expected 14`, `Ledger : 30 rows — 0 bad, 0 negative`,
`Integrity: 0 missing references`, `Stock : 5 low, 1 out of stock`, and `Result : SUCCESS`. The
seeder's own checks are what verify the 136 units and the per-location breakdown; `verify:demo` reads
the product count, ledger, references and stock health back from the database.

### Give the reviewer a path

1. Sign in with `demo-preview@example.invalid` and the `DEMO_ACCOUNT_PASSWORD` from the execute step.
2. **Dashboard** — 14 products and 136 units on hand; 9 in stock, 5 at or below minimum (1 out of
   stock).
3. **Inventory** — Demo Warehouse (99 units / 12 products), Demo Shop (30 / 8), and Demo Van (7 / 2).
4. **Product** — ASUS ROG Strix Flare II Animate is out of stock (0 available, minimum 3). The other
   restock items are Keychron K8 Pro (6 vs 6), Logitech MX Master 3S (4 vs 5),
   Dell UltraSharp U2723QE (2 vs 2), and Elgato Stream Deck MK.2 (2 vs 3).
5. **Assistant** — ask "How many units are on hand?" and "Which products need reordering?" The first
   should answer **136**; the second should list those five products, out-of-stock first.

The data is disposable. A re-run resets only this tenant. After review, run the cleanup preview below:

```bash
NODE_ENV=production MONGODB_DB_NAME=inventoryai_prod_db \
  CLEANUP_CONFIRM=cleanup:demo-tenant CLEANUP_DB_CONFIRM=inventoryai_prod_db \
  CLEANUP_PROD_CONFIRM=DELETE-PRODUCTION-DATA \
  npm run cleanup:demo-tenant -- --database=inventoryai_prod_db --dry-run
```

Remove `--dry-run` to delete. `cleanup:demo-tenant` keeps the Firebase identity, so the address can be
reused by a later seed; never delete that identity while its MongoDB user row still exists.

## 8. Pre-build validation and upload checklist

### 8.1 Local pre-build validation (measured 2026-11-21)

| Check | Result |
|---|---|
| Mobile TypeScript | `npm run typecheck` — **PASS** |
| Store-artifact gate controls | `npm run check:aab -- --self-test` — **15/15 controls PASS** |
| Build-environment contract | `check:build-env -- --live` — **production PASS**; `production-apk` reports 2 findings |
| Legal pages | `/privacy`, `/account-deletion`, `/terms` — **200** |
| Mobile ESLint | **FAIL — 6 errors** in `history.tsx`, `inventory.tsx`, `products/index.tsx` (2), `restock.tsx` and `AiChat.tsx` (`react-hooks/set-state-in-effect`) |

The lint failure is a real release blocker, not a warning: CI does not run the mobile lint script, so a
release candidate can pass the current merge gate while `npm run lint` fails locally. Do not upload
until the six findings are fixed or the owner records an explicit, reviewed waiver. The new AAB still
needs the full artifact gate in §1.1; its packaging and embedded JavaScript cannot be verified without
the file.

### 8.2 Upload checklist

0. **Freeze the release commit.** Start from clean `main`; run `check:build-env -- --live`,
   `typecheck`, and resolve or waive the lint failure in §8.1. Build with `eas build --profile
   production` from that commit. The next auto-increment is `versionCode` **11**.
1. **Run the parity gate on the file you upload** (§1.1). Exit 1 means it predates a required feature.
2. **Back up the upload key and password** through approved secret storage. Play App Signing makes an
   upload key recoverable, but the EAS-managed key still signs future builds; never commit it.
3. Create the app with package `com.inventoryai.app` and enrol in **Play App Signing**; the current
   upload key signs the first bundle and Google manages the app-signing key.
4. Complete §2–§5, including both URLs and §6.4's account/testing decision.
5. Upload to **Internal testing** first and install **from Play** on a clean device; run sign-in,
   dashboard, scanner, assistant, offline launch and password reset.
6. If the account is a personal account created after 2023-11-13, start the **closed test** with at
   least **12 testers opted in for 14 continuous days** before applying for production access;
   internal testers do not count. Otherwise confirm the organization-account exemption.
7. Promote to production only after the testing gate and review complete. Every later upload needs a
   higher `versionCode`; `autoIncrement` produces one per build.

**Unproven:** no AAB for 1.0.2 has been built or uploaded, so Play App Signing, the pre-launch report,
a store-installed build and the closed-testing gate have never been exercised. The latest Android
artifact is an internal `production-apk`, and the two older AABs are deleted.

← [Guides index](README.md) · Related: [7. Updating the app](7-over-the-air-updates.md)

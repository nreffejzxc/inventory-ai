# Security Dependency Decisions

**Status:** living decision record · **Advisories re-measured 2026-12-13** at `origin/main` `5c3a565` after the lockfile refresh (D-17). Both trees audit **0**; the 2026-11-18 `picomatch` residual and the earlier `glob`/`minimatch` counts are historical. Production served **`5c3a565`** when measured; verify the current serving commit at `/api/health` rather than treating a dated anchor as live.

An advisory that is not being fixed is **named, evidenced and dispositioned**, never left implied.
This file covers dependency advisories only; application security decisions are in
[`AUTH_SECURITY_MASTER_CHECKLIST.md`](AUTH_SECURITY_MASTER_CHECKLIST.md), and dated measurements in
[`DEVELOPMENT_ROADMAP.md`](DEVELOPMENT_ROADMAP.md) §27AK, §27CA, §27CJ, §27FJ, §27GX.

Four questions stay separate for every item, because collapsing them is how an accepted risk becomes
an unexamined one: does a vulnerable package exist · is it a production dependency · is it reachable
from application runtime code · is the vulnerable API actually called.

---

## 1A. Current result — 2026-12-13 (supersedes §1 and §2)

| Tree | `npm audit --package-lock-only` | Distinct advisories |
| --- | --- | --- |
| `server/` | **0 entries — 0 critical, 0 high, 0 moderate, 0 low** | none |
| `mobile/` | **0 entries — 0 critical, 0 high, 0 moderate, 0 low** | none |

Measured at `origin/main` `5c3a565` before the refresh: server had **3 moderate** (`fast-xml-parser`, `mongodb`, `mongoose`); mobile had **1 high** (`ws`) and **1 moderate** (`terser`). The lockfile refresh (D-17) raised server `fast-xml-parser` to 5.12.1, `mongoose` to 9.13.4 and `mongodb` to 7.9.1; mobile `ws` to 8.23.2 (nested 7.5.15) and `terser` to 5.51.4. Both trees then reported **0**. No dependency range or override changed in this refresh: the patched `glob ^14.0.6`, `minimatch ^11.0.8`, `websocket-driver ^0.8.3`, `cross-spawn ^7.1.0` and mobile `node-forge ^1.4.4` were already present at `5c3a565`. The 2026-11-18 sections below are retained as history, not as the current count.

---

## 1. Historical result — 2026-11-18 (superseded by §1A)

| Tree | `npm audit` | Distinct advisories |
| --- | --- | --- |
| `server/` | **9 entries, 1 advisory — 9 high, 0 moderate, 0 low** | `picomatch` |
| `mobile/` | **74 entries, 1 advisory — 74 high, 0 moderate, 0 low** | `picomatch` |

The server tree was clean on 2026-10-30; the 2026-11-01 measurement was not. The minimatch advisory
was fixed on 2026-11-07 by the reviewed override in D-13, and `glob` is fixed at `main` by the
D-15 override. The remaining `picomatch` advisory reaches the server through ESLint's
`typescript-eslint → tinyglobby → fdir` dev chain, and mobile through Expo CLI/Metro, Jest and
ESLint. `npm audit` counts **dependents, not distinct defects**: all 9 server and 74 mobile entries
are the single `picomatch` advisory seen through its consumers. `glob` is absent from both audits
after the override. Dependabot closed #14/#16 after PR #339 merged; #25 remains mobile-only. The
server's `picomatch` chain is dev-only and no server Dependabot alert is open.

On 2026-10-30 the earlier mobile `node-forge` advisory was fixed in the lockfile by a bump from
`1.4.0` to `1.4.2`, inside its consumer's `^1.4.0` range. On 2026-11-11 the four newer node-forge
advisories (#20–#23, three medium and one low) were fixed by a second lockfile-only bump to
**1.4.3**, again inside `@expo/code-signing-certificates` / `@expo/cli`'s declared `^1.4.0` range.
The four alerts (#20–#23) closed after the lockfile reached the default branch.

On 2026-11-11 the low `fast-xml-parser` advisory (#24, GHSA-474x-hrwr-fgx4) was fixed by a
lockfile-only bump to **5.12.0** under `@google-cloud/storage@8.3.0`, which declares `^5.3.4`.
The nested `@nodable/entities`, `fast-xml-builder`, `is-unsafe` and `strnum` packages were updated
with it; `server/package.json` was not changed.

On 2026-11-02 the **zod** high advisory was cleared by the Expo 58.0.22 patch: `expo@58.0.22` installs `@expo/cli@58.1.18`, whose manifest no longer declares `zod`, and the nested `zod@3.25.76` is gone. The only `zod` in the tree is `4.6.7`, outside the advisory range.

`npm audit` counts **dependents, not distinct defects**. The server's 9 entries and mobile's 74
entries are the same single `picomatch` advisory seen through its consumers; there is no `glob` or
`deepmerge` entry after the D-15 override. The 2026-11-11 Dependabot read grouped eight alerts;
#20–#24 closed after their lockfiles reached `main`, #13 is no longer open, and #14/#16 closed on
2026-11-18. #25 is the remaining mobile `picomatch` alert.

The counts above describe `main` after the merge. Both lockfiles resolve one `glob@14.0.2` and one
`minimatch@11.0.5`; D-13 and D-15 record the accepted overrides and their evidence.

---

## 2. Historical advisories — 2026-11-18 (superseded by §1A where fixed)

| Advisory | Severity | Installed | Pulled in by | Patched / state |
| --- | --- | --- | --- | --- |
| **GHSA-mrhx-c7xc-m3w5** — `zod` exhausts memory validating an oversized array against a length-unconstrained schema (CWE-770) | high, 7.5 | **none** — the nested `3.25.76` was removed | Was `expo@58.0.19 → @expo/cli@58.1.15`; **cleared** by `expo@58.0.22 → @expo/cli@58.1.18`, which declares no `zod` | **CLEARED 2026-11-02** — only `zod@4.6.7` remains, via `eslint-plugin-react-hooks` |
| **GHSA-j8rw-jp99-435v**, **GHSA-6cv4-p8m7-4r25**, **GHSA-w4xr-hqv8-ch44**, **GHSA-6889-vf6x-f3g5** — `node-forge` TLS/HTTP denial-of-service and Ed25519 verification advisories | medium ×3, low ×1 | `1.4.3` (was `1.4.2`) | `@expo/code-signing-certificates@0.0.7` and `@expo/cli@58.1.18`; both declare `node-forge ^1.4.0` | **FIXED IN LOCKFILE 2026-11-11** — Dependabot #20–#23; no `package.json` change |
| **GHSA-474x-hrwr-fgx4** — `fast-xml-parser` quadratic CPU consumption scanning unterminated stop-node tags | low | `5.12.0` (was `5.11.1`) | `@google-cloud/storage@8.3.0`, which declares `fast-xml-parser ^5.3.4` | **FIXED IN LOCKFILE 2026-11-11** — Dependabot #24; no `package.json` change |
| **GHSA-gcqx-w48m-w2h4** — `deepmerge` `mergeObject()` allows prototype poisoning of the returned object (CWE-1321) | low, 5.3 | `4.3.1` | `expo@58.0.22 → @expo/config@58.0.10`, and `jest@30.5.2 → jest-config@30.5.2`; both declare `deepmerge: ^4.2.2` | **none published** — `4.3.1` is both the newest release and inside `>= 4.2.0 <= 4.3.1` |
| **GHSA-3g3m-2fjr-6pw4** — `glob` abort-signal cancellation bypass allows post-timeout filesystem traversal | medium | `14.0.2` (both; was `10.5.0` server, `13.0.6` mobile) | `expo-updates@58.0.20`, `@expo/cli`, `@expo/config`, `@expo/metro-config`, Jest reporters; server `google-gax@5.0.8 → rimraf@5.0.10` | **FIXED 2026-11-18** — D-15 override; #14/#16 closed |
| **GHSA-fc5q-39xc-vjpf** — `picomatch` ReDoS through single-branch repeated extglobs (CVE-2026-112366) | high, 8.7 | `4.0.7` (both) | Expo CLI asset export, Metro/Jest matching and ESLint's `tinyglobby → fdir` path; no application import | **none published** — 4.0.7 is newest; upstream PR #237 is merged but unreleased; D-16 accepted residual |
| **GHSA-g3hv-75wg-m249** — `minimatch` denial of service via globparts amplification | medium | `11.0.5` (both; was `10.2.6`, `9.0.9`, `3.1.5`) | `eslint`, `@eslint/config-array`, `@typescript-eslint/typescript-estree`, `eslint-plugin-import` and `eslint-plugin-react`; every `glob` row above; Jest's `test-exclude` | **FIXED 2026-11-07** — D-13 override to `11.0.5`; alerts #18/#19 closed |

**No remaining advisory is reachable from application code.** Measured on this tree, not assumed:

- No file under `mobile/app`, `mobile/lib`, `mobile/components` or `mobile/hooks` imports or requires
  any of these packages, and no file under `server/src` imports `glob` or `minimatch` (grep,
  2026-11-01).
- `node-forge` was required only by `@expo/code-signing-certificates/build/main.js`. Inside
  `expo-updates` that package is reached from **two CLI scripts** — `cli/build/configureCodeSigningAsync.js`
  and `cli/build/generateCodeSigningAsync.js` — and **not** from `expo-updates/build/index.js`, the
  module the app imports. Code signing is not enabled for this project (§27FN), so neither script runs
  here. The package is now `1.4.2` anyway.
- The vulnerable `zod` is **no longer installed**. `expo@58.0.22` installs `@expo/cli@58.1.18`,
  whose manifest declares no `zod`; the only `zod` in the tree is `4.6.7` at top level, reached through
  `eslint-config-expo → eslint-plugin-react-hooks → zod-validation-error`, outside the advisory's
  `< 4.6.6` range.
- `deepmerge` is imported by `@expo/config/build/Config.js` (the app-config loader, a build-time
  module) and by `jest-config/build/index.js` (the test runner). It is not in the shipped bundle.
- The overridden server `glob@14.0.2` sits under `google-gax → rimraf`, used for library-internal
  temporary-file cleanup; `minimatch` is now `11.0.5` through the D-13 override. No API request, product
  name or other user-supplied pattern reaches them. The async and sync `rimraf` glob paths were smoke-tested
  on 14.0.2.
- `picomatch` is imported only by build/test tooling: Expo CLI's asset export and file transform, Metro and
  Jest file matching, and ESLint's `tinyglobby → fdir` path. No app module imports it. The vulnerable API
  requires a user-supplied glob pattern; this project accepts no user globs, so the advisory is not reachable
  from a request or a shipped bundle.
- On mobile, `glob` and the overridden `minimatch` are used by Expo CLI/config/Metro, Jest and ESLint —
  build and test tooling. Neither is imported by the app, and neither is in the shipped bundle.

---

## 3. Decisions

| ID | Decision | State |
| --- | --- | --- |
| **D-9** | **`node-forge` is FIXED IN THE LOCKFILE** by a bump to `1.4.3` for the four 2026-11-10 advisories (#20–#23). The earlier 1.4.2 fix remains history. Neither change altered `mobile/package.json`; no override, no package added or removed. The consumers (`@expo/code-signing-certificates@0.0.7` and `@expo/cli@58.1.18`) already admit `^1.4.0`, and the mobile checks pass on the new tree. The GitHub alerts #20–#23 closed after this change reached the default branch. | **FIXED IN LOCKFILE 2026-11-11** |
| **D-4** | **The remaining D-4 mobile advisory is ACCEPTED AND DOCUMENTED** as residual risk — the low `deepmerge` advisory. `zod` is closed (D-11); no remediation is applied to `deepmerge`, and `glob` remains under D-10; `minimatch` is fixed by D-13. | **ACCEPTED — deepmerge only** |
| **D-5** | **`npm audit fix` is NOT run.** Its proposal is `expo@51.0.39` — a **downgrade of seven SDK majors** from the installed 58.0.22. That is not a fix; it would replace the whole supported SDK line with an older one. | **REJECTED** |
| **D-6** | **npm `overrides` are NOT used** to force `zod` 4.x into `@expo/cli` or to replace `deepmerge`. Both would install a dependency the parent never declared, against a consumer that has not been tested with it. | **REJECTED** |
| **D-7** | The decision is **watched, not remembered**. `scripts/check-upgrade-watches.mjs` carries `zod (advisory)`, `deepmerge (advisory)`, `node-forge (advisory)` and (from 2026-11-18) `picomatch (advisory)`, reports the gate each one needs, and reports `CLOSED` for a tree already outside the vulnerable range. The `glob` advisory is not in that script: it has several consumers with different ranges, so a single-consumer watch would report `READY` on a fix only one parent admits; its gate is the explicit condition in §4. The `zod` row also reads the **published** `expo@latest` manifest, resolves the newest `@expo/cli` release that manifest admits, and inspects that CLI's zod range — so the pre-upgrade gate is detected before the CLI is installed. `READY` means that admitted CLI declares a range admitting `4.6.6+`; the registry's absolute latest CLI is reported beside it but only the admitted one can decide. On 2026-11-02 the nested `zod@3.25.76` is gone, the installed tree reports `4.6.7`, and the watch reports `CLOSED`; `node-forge` remains `CLOSED`, while `deepmerge` remains `DEFERRED`. | **ACTIVE — zod and node-forge CLOSED** |
| **D-8** | **The zod half is cleared; deepmerge remains.** Checked 2026-11-02: `expo@58.0.22` installs `@expo/cli@58.1.18`, which declares no `zod`; the nested `zod@3.25.76` is gone and the top-level `zod@4.6.7` is outside the advisory range. `deepmerge` 4.3.1 is still the newest release and still inside `>= 4.2.0 <= 4.3.1`, so no patched release exists. | **MEASURED 2026-11-02** |
| **D-10** | **`glob` and `minimatch` are ACCEPTED AND DOCUMENTED; no override, no `npm audit fix`.** The patched releases (`glob >= 14.0.2`, `minimatch >= 11.0.1`) are majors outside every declared range: `glob` consumers declare `^7`, `^10` or `^13`; `minimatch` consumers declare `^3` or `^10`. On `server/`, the non-forced audit fix proposes a `google-gax` downgrade (`5.0.8 → 5.0.4`) and leaves the `glob` advisory in place; `--force` offers `eslint@4.0.0` (mobile) or `expo-updates@0.27.5`. This supersedes D-4's older two-advisory count — the disposition (accepted, documented, not forced) is unchanged. The pre-merge 2026-11-07 re-check found `glob@14.0.4` and `minimatch@11.0.5`, but no installed consumer admitted them; see §5 row 22. **Amended 2026-11-07:** minimatch is fixed by D-13; this decision now covers `glob` only. | **SUPERSEDED BY D-15 2026-11-18 — GLOB OVERRIDDEN** |
| **D-11** | **The `zod` high advisory is FIXED IN THE LOCKFILE** by the Expo 58.0.22 patch. `mobile/package.json` moves `expo` from `~58.0.19` to `~58.0.22`; `npm install` resolves `@expo/cli@58.1.18`, which no longer declares `zod`, and removes the nested `zod@3.25.76`. No override and no `npm audit fix` were used. | **FIXED IN LOCKFILE 2026-11-02** |
| **D-12** | **The minimatch override is UNDER REVIEW, not accepted.** Draft PRs #173 (mobile) and #174 (server) add `overrides.minimatch: "^11.0.1"`; both trees resolve `11.0.5`, and local typecheck/lint plus all four CI checks pass. The override crosses D-6/D-10 and is not merged. Merging requires an explicit owner decision and a dated amendment to D-10 (or a separate acceptance); until then the counts and alert state above are unchanged. | **CLOSED — SUPERSEDED BY D-13 (2026-11-07)** |
| **D-13** | **The minimatch override is ACCEPTED AND MERGED as a narrow exception to D-10.** PR #173 (mobile) and #174 (server) add `overrides.minimatch: "^11.0.1"`; both lockfiles resolve one `11.0.5`. #173 merged as `0eca990`; #174 merged as `8fe6403` after all four checks passed in runs `42355968583` and `42356272906`. Render served `8fe6403` with `status: ok`, `db: connected` and 0 server errors when that override merged; production had advanced to `e15136a` by the 2026-11-11 close-out. Alerts #18/#19 are closed. `glob` was later superseded by D-15; `deepmerge` remains D-4 history. | **FIXED 2026-11-07** |
| **D-14** | **`fast-xml-parser` is FIXED IN THE LOCKFILE** by a bump to `5.12.0` (Dependabot #24). The consumer already declares `^5.3.4`; `server/package.json` was not changed. The package is a transitive dependency of `@google-cloud/storage`, not an application import. The server’s full checks pass on the new tree. Alert #24 closed after the lockfile reached the default branch. | **FIXED IN LOCKFILE 2026-11-11** |
| **D-15** | **The `glob` override is ACCEPTED AND APPLIED as a narrow exception superseding D-10.** Both `server/package.json` and `mobile/package.json` declare `overrides.glob: "14.0.2"`; both lockfiles resolve exactly one `14.0.2`, and the old 10.5.0/13.0.6 copies are gone. This is the patched floor for GHSA-3g3m-2fjr-6pw4. The server path is library-internal `rimraf` cleanup; mobile is Expo/Jest build tooling; no application import exists. The CommonJS `glob`/`globSync`/`sync` exports, a direct glob, `rimraf` with `{ glob: true }`, and `expo config` all pass. Exact pinning prevents an unreviewed 14.x from being adopted. PR #339 squash-merged as `ecbdb87` after CI run `44281607437` passed all five required checks; Render deployed it with health `ok`, readiness 200 and 0 server errors. | **MERGED AND DEPLOYED 2026-11-18** |
| **D-16** | **The mobile `picomatch` #25 is ACCEPTED AS RESIDUAL RISK; no override is applied.** GHSA-fc5q-39xc-vjpf / CVE-2026-112366 affects `<= 4.0.7`; 4.0.7 is the newest npm release and upstream PR #237 is merged but has no published release. The package is confined to Expo CLI asset export, Metro/Jest matching and ESLint's `tinyglobby → fdir` path; no application module imports it, and the vulnerable API requires an attacker-supplied glob pattern, which this project does not accept. Forcing an unreleased commit or an untrusted fork was rejected. Revisit when a release above 4.0.7 is published and admitted by an installed consumer, or if `picomatch` becomes runtime-reachable. A read-only `picomatch (advisory)` row in `scripts/check-upgrade-watches.mjs` now reports `DEFERRED` at 4.0.7; it turns `READY` only when a release above 4.0.7 exists **and** the installed `@expo/cli` range (`^4.0.4`) admits it. It is not a required CI gate. | **ACCEPTED 2026-11-18** |
| **D-17** | **The 2026-12-13 lockfile refresh is ACCEPTED.** `npm audit fix --package-lock-only` moved server `fast-xml-parser` 5.12.0 → 5.12.1, `mongoose` 9.12.2 → 9.13.4 and `mongodb` 7.8.0 → 7.9.1 (with `@mongodb-js/saslprep` 1.6.5 and `whatwg-url` 15.1.0); mobile `ws` 8.22.0 → 8.23.2, nested `ws` 7.5.13 → 7.5.15 and `terser` 5.51.2 → 5.51.4. Every move is inside a range or override already declared at `5c3a565`; no dependency range or override was changed. This supersedes D-5 for this tree: the fix was lockfile-only and stayed inside declared ranges; it did not propose the 2026 Expo downgrade. The deployment runtime is Node 24 (`.nvmrc` and `engines.node`), satisfying the updated transitives' Node >= 20. The manifests at `5c3a565` already declare `glob ^14.0.6`; D-15's 14.0.2 pin is historical. `npm audit --package-lock-only` then reports **0** on both trees. No `picomatch` Dependabot alert is open and the audit reports none; D-16 remains historical. Five open Dependabot alerts matched these packages before the refresh (`fast-xml-parser`, `mongodb`, two `ws`, `terser`). | **FIXED IN LOCKFILE 2026-12-13** |

The reasoning for the remaining advisories is the same: the vulnerable API is never invoked by
application code, the package is confined to build or library-internal tooling, and every available
"fix" trades a non-exploitable advisory for a major that the consumer never declared. **A dependency
upgrade for a non-reachable advisory is a real risk taken to remove a theoretical one.** The upgrades
that were both patched and inside their consumer's ranges — `node-forge` 1.4.3, `fast-xml-parser`
5.12.0, and the `expo` 58.0.22 patch that removed the nested `zod` 3.x — were taken.

---

## 4. When this is revisited

The acceptance ends automatically when any of these becomes true — the watch script reports the first
two:

1. **`@expo/cli` admits `zod >= 4.6.6`** in a published release (then the normal SDK patch train is
   enough, no override). **Met 2026-11-02 by `expo@58.0.22` / `@expo/cli@58.1.18`; the `zod` advisory is now closed.**
2. **A `deepmerge` release is published outside `>= 4.2.0 <= 4.3.1`** *and* `@expo/config` or
   `jest-config` admits it.
3. **Either package becomes runtime-reachable** — any import in app source, or a new consumer that
   loads it in the shipped bundle.
4. **The advisory is raised in severity**, or a new advisory names the same package.
5. **An Expo SDK upgrade is planned for any reason** — re-run the audit as part of that work rather
   than assuming the count is unchanged.
6. **`glob` is re-opened only if a consumer rejects 14.0.2 or a newer advisory names it.**
   **Met 2026-11-18 by D-15** — both manifests override the patched floor, and the exact pin
   prevents an unreviewed 14.x from being adopted. The old range wait is historical: no consumer
   had to widen for the override to apply.
7. **`minimatch` publishes a patched release inside a declared range** (`^3` or `^10`) — none exists;
   the floor is `11.0.1` — or a parent (`eslint`, `@typescript-eslint`, `test-exclude`, the `glob`
   line) widens to admit it. The newest release on 2026-11-07 is `11.0.5`; `eslint@10.14.0`
   still declares `^10.2.6`, `@typescript-eslint/typescript-estree@8.72.1` `^10.2.2`, and
   `test-exclude@8.0.0` `^10.2.2`. On 2026-11-07, D-13 accepted the reviewed override to 11.0.5 and both PRs merged; this gate no longer applies while the override remains in place.
8. **`firebase-admin` or its `google-gax`/`rimraf` chain moves** — that is the server production path,
   and it should be re-audited with the upgrade.
9. **`picomatch` publishes a release above 4.0.7** and an installed consumer admits it, or
   `picomatch` becomes runtime-reachable, or a shipped bundle starts importing it. Until then D-16
   remains the accepted residual.

**2026-12-13:** the current result is §1A (0/0). The counts in this paragraph are the 2026-11-18 measurement.

Watch the gate rather than the number: `npm audit` counts **dependents** as well, so the server's 9
entries are not 9 distinct defects, and mobile's 74 are not 74; both were the one `picomatch` advisory.

---

## 5. Evidence

Read-only commands unless noted; the installs in this section are command 9 (the node-forge lockfile
change), command 17 (the Expo 58.0.22 patch) and the merged override installs in rows 23–24. Rows 4–11 are the
2026-10-30 measurements that remain true. Rows 2, 7, 8 and 17–20 were measured on 2026-11-02; rows 21–22 are the
pre-merge 2026-11-07 measurement; rows 23–24 are merge evidence; rows 25–27 are post-merge verification; the remaining rows are dated in place.

| # | Command | Result |
| --- | --- | --- |
| 1 | `npm audit --json` in `server/` (2026-11-01) | `{low:0, moderate:16, high:0, critical:0, total:16}` — two advisories, `glob` and `minimatch` |
| 2 | `npm audit --json` in `mobile/` (2026-11-02) | `{low:1, moderate:46, high:0, critical:0, total:47}` — three advisories: `deepmerge`, `glob`, `minimatch`; `zod` absent |
| 3 | `npm ls glob minimatch` in both trees (2026-11-01) | server: `glob@10.5.0`, `minimatch@9.0.9` and `10.2.6`; mobile: `glob@13.0.6` and `10.5.0`, `minimatch@10.2.6`, `9.0.9`, `3.1.5` |
| 4 | Source grep of `app/`, `lib/`, `components/`, `hooks/` | no import of `zod`, `node-forge` or `deepmerge` |
| 5 | `grep -rln node-forge node_modules/@expo/code-signing-certificates/build node_modules/expo-updates/build` | one file, `@expo/code-signing-certificates/build/main.js` — a build-time consumer |
| 6 | `grep -rln deepmerge node_modules/@expo/config/build node_modules/jest-config/build` | `Config.js` and `index.js` — build and test tooling only |
| 7 | `node scripts/check-upgrade-watches.mjs` (2026-11-02) | `zod` `CLOSED` — installed `4.6.7` is outside `< 4.6.6`; `node-forge` `CLOSED` at `1.4.2`; `deepmerge` `DEFERRED` at `4.3.1`; `expo` and `jest-expo` `READY`. |
| 8 | `npm view <pkg> version` for `@expo/cli`, `deepmerge`, `zod`, `node-forge` (2026-11-02) | `58.1.18`, `4.3.1`, `4.6.7`, `1.4.2` — `@expo/cli@58.1.18` declares no `zod`; deepmerge has no patched release |
| 9 | `cd mobile && npm install` after `node-forge` 1.4.2 was published | only `mobile/package-lock.json` changed, three lines for `node-forge` |
| 10 | `cd mobile && npm run typecheck` | exit **0** |
| 11 | `cd mobile && npm test -- --runInBand` | **97 suites, 1 172 tests, all pass** |
| 12 | `npm view rimraf@5.0.10 dependencies.glob` · `expo-updates@58.0.20 dependencies.glob` · `test-exclude@7.0.2 dependencies` | `^10.3.7` · `^13.0.0` · `glob ^10.4.1`, `minimatch ^10.2.2` — all below the patched 14.0.2 / 11.0.1 majors |
| 13 | `npm view eslint@10.13.0 dependencies.minimatch` · `@typescript-eslint/typescript-estree@8.72.0 dependencies.minimatch` · `eslint-plugin-import@2.32.0 dependencies.minimatch` | `^10.2.5` · `^10.2.2` · `^3.1.2` — no consumer admits 11.x |
| 14 | `npm view glob version` · `npm view minimatch version` | `14.0.3` · `11.0.3`; the patched floors are `14.0.2` and `11.0.1` |
| 15 | `cd server && npm audit fix --dry-run`; `npm audit fix --dry-run --json` in `mobile/` | server: 14 packages changed including `google-gax 5.0.8 → 5.0.4`, and the `glob` advisory remains; `--force` proposes `eslint@4.0.0` (mobile) or `expo-updates@0.27.5` |
| 16 | `grep` for `glob`/`minimatch` imports in `server/src`, `mobile/app`, `mobile/lib`, `mobile/components`, `mobile/hooks` | no matches — no direct application import on either side |
| 17 | `cd mobile && npm install expo@~58.0.22`; `npx expo install --fix`; three exact pins (`expo-constants`, `expo-font`, `jest-expo`) | `expo@58.0.22`; all 14 managed pins match `expo/bundledNativeModules.json`; no override |
| 18 | `cd mobile && npx expo install --check` (2026-11-02) | “Dependencies are up to date”; exit **0** |
| 19 | `cd mobile && npm ls zod --all`; `npm ls @expo/cli --all` (2026-11-02) | `@expo/cli@58.1.18` under `expo@58.0.22`; nested `zod` absent; only `zod@4.6.7` via `eslint-config-expo → eslint-plugin-react-hooks → zod-validation-error` |
| 20 | `cd mobile && npm run typecheck`; `npm test -- --runInBand` (2026-11-02) | typecheck exit **0**; **101 suites, 1 191 tests, all pass** — the first run exposed 1 suite / 3 pin failures before the 14 pins were aligned |
| 21 | `npm audit --json` in `server/` and `mobile/` (2026-11-07) | server `{low:0, moderate:15, high:0, critical:0, total:15}`; mobile `{low:1, moderate:34, high:0, critical:0, total:35}` — the same three advisories (`deepmerge`, `glob`, `minimatch`), no high or critical; counts are dependents and move with the tree |
| 22 | `npm view glob version` · `npm view minimatch version`; `npm view google-gax@5.0.8 dependencies.rimraf`; `npm view rimraf version dependencies.glob`; `npm view @google-cloud/firestore-api version dependencies`; `npm view test-exclude@8.0.0 dependencies`; `npm view eslint@10.14.0 dependencies.minimatch`; `npm view @typescript-eslint/typescript-estree@8.72.1 dependencies.minimatch`; `npm view expo-updates@58.0.21 dependencies.glob` (2026-11-07) | `glob@14.0.4` and `minimatch@11.0.5` are newest; `google-gax@5.0.8` declares `rimraf ^5.0.1`, so `rimraf@6.1.4` (`glob ^14.0.3`) is not admitted; `@google-cloud/firestore@9.4.0` declares `@google-cloud/firestore-api ^0.2.0`, while the latest API is `0.7.1` (`google-gax ^6.0.0`), so the range cannot reach it; `test-exclude@8.0.0` still declares `glob ^13.0.6` / `minimatch ^10.2.2`; `eslint@10.14.0` `^10.2.6`; `@typescript-eslint/typescript-estree@8.72.1` `^10.2.2`; `expo-updates@58.0.21` no longer declares `glob`, but the other Expo paths remain — no installed-chain consumer admits the patched majors |
| 23 | `cd mobile && npm ls minimatch --all`; `npm run typecheck`; `npm run lint`; `npx jest .`; PR #173 rebased head `e7cc2d3` merged as `0eca990` (2026-11-07) | single `minimatch@11.0.5`; typecheck/lint pass; **101 suites / 1,203 tests**; run `42355968583` all four required checks pass. Merged; `main` resolves 11.0.5. |
| 24 | `cd server && npm ls minimatch --all`; `npm run typecheck`; `npm run lint`; PR #174 rebased head `608d811` merged as `8fe6403` (2026-11-07) | single `minimatch@11.0.5`; typecheck/lint pass; run `42356272906` all four required checks pass, including the full server suite and boot smoke. Merged; `main` resolves 11.0.5. |
| 25 | `npm audit --json` in `server/` and `mobile/` (2026-11-07, post-merge) | server `{low:0, moderate:5, high:0, critical:0, total:5}` — only `glob`; mobile `{low:1, moderate:26, high:0, critical:0, total:27}` — `glob` and `deepmerge`; minimatch absent |
| 26 | `curl -fsS https://ai-inventory-l1mi.onrender.com/api/health` (2026-11-07) | 200; `status: ok`, `db: connected`, `environment: production`, commit `8fe6403`, **0** server errors |
| 27 | `gh api repos/nreffejzxc/inventory-ai/dependabot/alerts` (2026-11-07) | #18/#19 minimatch **closed**; #14/#16 glob and #13 deepmerge open |
| 28 | `npm audit --json` in `server/` and `mobile/`; `gh api repos/nreffejzxc/inventory-ai/dependabot/alerts` (2026-11-09) | server `{low:0, moderate:5, high:0, critical:0, total:5}`; mobile `{low:1, moderate:26, high:0, critical:0, total:27}`; #14/#16 glob and #13 deepmerge open; #18/#19 minimatch closed |
| 29 | `gh api repos/nreffejzxc/inventory-ai/dependabot/alerts` (2026-11-11) | **8 open**: #20–#23 `node-forge` (GHSA-j8rw-jp99-435v, GHSA-6cv4-p8m7-4r25, GHSA-w4xr-hqv8-ch44, GHSA-6889-vf6x-f3g5), #24 `fast-xml-parser` (GHSA-474x-hrwr-fgx4), #14/#16 `glob`, #13 `deepmerge` |
| 30 | `cd mobile && npm ls node-forge`; `cd server && npm ls fast-xml-parser`; `npm audit --json` in both (2026-11-11) | mobile resolves `node-forge@1.4.3` under `@expo/code-signing-certificates@0.0.7` and `@expo/cli@58.1.18`; server resolves `fast-xml-parser@5.12.0` under `@google-cloud/storage@8.3.0`; audits are server `{low:0, moderate:5, high:0, critical:0, total:5}` (only `glob`) and mobile `{low:1, moderate:26, high:0, critical:0, total:27}` (`glob`, `deepmerge`) |
| 31 | `cd server && npm run typecheck && npm run lint && npm run test:unit`; `cd mobile && npm run typecheck && npm run lint && npm test -- --runInBand` (2026-11-11) | server typecheck/lint exit 0; **2,038 unit tests: 1,976 pass, 62 skipped, 0 fail**; mobile typecheck/lint exit 0; **102 suites / 1,208 tests**, all pass |

| 32 | `cd server && npm ls glob --all`; `cd mobile && npm ls glob --all`; `npm audit --json` in both (2026-11-18) | exactly one `glob@14.0.2` in each tree; audits are server `{low:0, moderate:0, high:9, critical:0, total:9}` and mobile `{low:0, moderate:0, high:74, critical:0, total:74}`, all `picomatch` dependents; `glob` absent |
| 33 | `node --input-type=module` direct `glob`/`globSync`/`sync`; `rimraf(path,{glob:true})` async and sync; `npx expo config --type public --json` (2026-11-18) | `glob` 14.0.2 returned the expected files; async and sync rimraf deleted the expected temporary files; Expo config printed the 1.0.2 public config and exited **0** |
| 34 | `cd server && npm run typecheck && npx eslint . --ignore-pattern '.scratch/**' && npm run test:unit && npm ci --dry-run` (2026-11-18) | typecheck **0**, source lint **0**, **2,221 tests / 453 suites: 2,146 pass, 75 skipped, 0 fail**, dry-run **0** |
| 35 | `cd mobile && npm run typecheck && npm test -- --ci --runInBand && npm ci --dry-run` (2026-11-18) | typecheck **0**, **111 suites / 1,273 tests**, dry-run **0**; `npm run lint` reports six pre-existing `react-hooks/set-state-in-effect` findings, not in changed files and not part of mobile CI |
| 36 | `npm view picomatch dist-tags`; `npm view picomatch@next version`; `git ls-remote --tags https://github.com/micromatch/picomatch.git`; `gh api repos/nreffejzxc/inventory-ai/dependabot/alerts?state=open` (2026-11-18, pre-merge) | latest `4.0.7`; no `next`; newest tag `4.0.7`; open alerts were #14/#16 `glob` and #25 mobile `picomatch` — no server `picomatch` alert |
| 37 | `gh pr checks 339`; `gh pr merge 339 --squash`; `curl /api/health`, `/api/health/ready`, `/platform/`, `/api/platform/status`; `gh api .../dependabot/alerts?state=open` (2026-11-18, post-merge) | all five checks pass on run `44281607437`; merged as `ecbdb87`; health `status: ok`, `db: connected`, 0 server errors; readiness 200; platform routes 401; preflight 204; #14/#16 closed, #25 remains |
| 38 | `node scripts/check-upgrade-watches.mjs --self-test`; `node scripts/check-upgrade-watches.mjs --json` (2026-11-18) | **35/35 controls pass**; `picomatch (advisory)` reports `DEFERRED` — newest 4.0.7 is still inside `<= 4.0.7`; the gate turns `READY` only for a release above 4.0.7 admitted by `@expo/cli` `^4.0.4` |

| 39 | `npm ci`; `npm run typecheck`; `npm run lint`; `npm run test:unit` in `server/`; `npm run typecheck`; `npm test -- --runInBand`; `npm audit --json` in `mobile/` (2026-12-13) | server typecheck/lint **0**, **2,500 tests / 511 suites: 2,414 pass, 86 skipped, 0 fail**; mobile typecheck **0**, **126 suites / 1,434 tests, all pass**, audit **0**; mobile `npm run lint` reports one pre-existing `react-hooks/set-state-in-effect` error in `components/AiChat.tsx:379`, not gated by mobile CI and not introduced by this change. Five open Dependabot alerts (`fast-xml-parser`, `mongodb`, two `ws`, `terser`) were measured before the refresh; the updated lockfiles cover their patched versions. |
| 40 | `node scripts/check-docs.mjs` (2026-12-13) | **50** active documents; **30** living reference documents within cadence; exit **0** |

No credential, token or secret value appears in this record.

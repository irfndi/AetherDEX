# LIB Audit — Dev Toolchain & DevDependencies (root + web + api + shared + infra)

- Base: `main@8b1299f94` · Branch: `t3/audit-dev-toolchain-deps` · Date: 2026-12-13
- Ownership split: a sibling agent owns **all** `package.json` / `bun.lock` edits. This PR changes **no manifest** —
  it ships the config fix that is safe without a manifest change (root `vitest.config.ts`, below) plus this audit.
  Every manifest change the deps agent must apply is listed as a numbered action in §4.
- "Latest" = npm registry `latest` dist-tag queried 2026-12-13. Breaking-change notes were checked against
  current docs via Context7 (Vitest 5 migration guide, Happy DOM v21, Biome schema migration, Tailwind v4
  upgrade guide) and, for Happy DOM, the PR #325 release notes. Peer ranges are quoted from registry metadata.

> **Integration addendum (2026-12-14, post-#338):** PR #338 (`bun update --latest -r`) applied most of §4.
> Verified against current manifests — **applied:** vitest 5.1.2 + coverage lockstep (2, 3), Playwright
> ^1.66.0 (5), happy-dom ^21.0.4 (6, #325 closed as superseded), Testing Library patches + jest-dom 8.0.0
> (7, 8), `@types/node` ^26.6.12 unified (10), Tailwind ^4.3.5 pair + postcss ^8.5.35 (12, 13), vite ^8.4.2
> (15), `@types/bun` 1.4.5 (16), wrangler ^4.173.1 unified (17), biome `$schema` migrated to 2.6.11.
> **Still pending:** exact biome pins (1 — currently `^2.6.11` everywhere), declare `vitest` in
> `packages/shared` (2, partial), remove `@vitest/ui` (4) and `autoprefixer` (14), declare
> `@testing-library/dom` ^10.4.2 (9), and the `doctor` script fix `"doctor": "react-doctor"` (11, script
> still `npx react-doctor@latest` though the dep itself was bumped to ^0.9.23). §2/§4 below are the
> original 2026-12-13 audit record, kept for provenance.

## 1. Usage inventory (what actually loads each tool)

| Dep                                                | Loaded by                                                                                             | Evidence                                                                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `@biomejs/biome`                                   | root/web/api/shared `lint`/`format` scripts; single root `biome.json`                                 | `package.json` scripts in all four manifests; infra/alchemy has none                                                |
| `typescript`                                       | every workspace `typecheck`/`build`                                                                   | `tsc` in root, web, api, shared, infra scripts                                                                      |
| `vitest`                                           | root projects (api+web), web, api, shared                                                             | `vitest.config.ts` ×4; shared declares **no** vitest dep but has a `test` script + config (works only via hoisting) |
| `@vitest/coverage-istanbul`                        | web (`--coverage.provider=istanbul` + config), api (config `provider: "istanbul"`)                    | web `package.json:14`, web/api `vitest.config.ts` coverage blocks                                                   |
| `@vitest/ui`                                       | **nothing** — no `--ui` script, no imports; only `bun.lock` peer entries                              | grep across repo: only `apps/web/package.json:62` + lockfile                                                        |
| `@playwright/test`                                 | `apps/web/playwright.config.ts`, 4 e2e specs + fixtures/global-setup                                  | `test/e2e/{navigation,swap,visual,responsive}.spec.ts`; CI installs chromium then `bunx playwright test`            |
| `happy-dom`                                        | web vitest `environment: "happy-dom"`                                                                 | `apps/web/vitest.config.ts:8`; `test/index.test.ts` asserts the env                                                 |
| `@testing-library/react`                           | ~15 web test files (`render`/`renderHook`)                                                            | `apps/web/test/**`                                                                                                  |
| `@testing-library/jest-dom`                        | web test setup only                                                                                   | `apps/web/test/setup.ts:1` (`@testing-library/jest-dom/vitest`)                                                     |
| `@testing-library/user-event`                      | 4 test files                                                                                          | `pools.test.tsx`, `TokenSearch.test.tsx`, `ThemeToggle.test.tsx`, `WalletConnect.test.tsx`                          |
| `@testing-library/dom`                             | **transitive only** — peer of react/jest-dom/user-event, never declared directly                      | `bun.lock` resolves 10.4.1 under web                                                                                |
| `react-doctor`                                     | `apps/web/doctor.config.ts` (`react-doctor/api` import) + `doctor` script                             | **script is `npx react-doctor@latest`** vs pinned devDep `^0.9.11` (see §3)                                         |
| `@types/node`                                      | web/api/shared devDeps (tooling types)                                                                | infra uses `@types/bun` instead (bun-types pulls `@types/node` transitively)                                        |
| `tailwindcss` / `@tailwindcss/postcss` / `postcss` | `apps/web/postcss.config.ts` (only `@tailwindcss/postcss`), `src/index.css` (`@import "tailwindcss"`) | —                                                                                                                   |
| `autoprefixer`                                     | **nothing** — zero references outside `package.json`/`bun.lock`                                       | grep in `apps/web`: only the devDep line                                                                            |

## 2. Unified-latest table

| Dep                                    | Workspaces (current spec → resolved)                            | Latest      | Breaking / notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Verdict                                |
| -------------------------------------- | --------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `@biomejs/biome`                       | root `^2.5.5`, api `^2.5.5`, web `^2.5.7`, shared exact `2.5.5` | **2.6.11**  | Minor bump. Biome's own install docs recommend an **exact** pin; skew already changed formatting surface (web resolves 2.5.7 vs 2.5.5 elsewhere). Our config uses no `recommended` field, so the `preset` deprecation does not apply. `$schema` must match the installed CLI — run `biome migrate --write` after bumping (§3).                                                                                                                                                                                                                                                | **Unify → exact 2.6.11 everywhere**    |
| `typescript`                           | root/web/api/shared/infra `^7.0.2`                              | **7.0.2**   | Already latest and uniform. (react-doctor nests its own TS 5.9.3 — its peer range is `>=5 <6`; expected, not a conflict.)                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Keep                                   |
| `vitest`                               | root/web/api `^4.1.10`; shared **undeclared**                   | **5.1.2**   | **Major.** V5 removes `sequential` suite options (unused here ✓); referenced project configs that declare `projects` now nest (none of ours do ✓); inline projects inherit root config by default (we use path refs ✓). `test.server.deps.inline` and `test.deps.optimizer` (api config) remain documented in v5.                                                                                                                                                                                                                                                             | **Bump → 5.1.2; declare in shared**    |
| `@vitest/coverage-istanbul`            | web/api exact `4.1.10`                                          | **5.1.2**   | Peer is an **exact** vitest version (`5.1.2`), so it must move in lockstep with vitest. Keep exact pins for the whole vitest family (today web mixes vitest caret + coverage exact — a partial refresh can peer-break).                                                                                                                                                                                                                                                                                                                                                       | **Lockstep → exact 5.1.2**             |
| `@vitest/ui`                           | web `^4.1.10`                                                   | 5.1.2       | Unused (§1). Removing it also removes its peer tie to vitest. Re-add at 5.1.2 only if a UI workflow is adopted.                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **Remove**                             |
| `@playwright/test`                     | web `^1.62.1`                                                   | **1.66.0**  | Minor bump; config API used here (`defineConfig`, `devices`, `webServer`, `globalSetup`) is unchanged territory. E2e specs exist and CI runs them.                                                                                                                                                                                                                                                                                                                                                                                                                            | Bump → ^1.66.0, re-run e2e             |
| `happy-dom`                            | web `^20.11.2`                                                  | **21.0.4**  | **Major, security-motivated** (PR #325): v21 disables CSS-file and iframe-page loading by default (SSRF via `<link>`/`<iframe>` in untrusted HTML) + fixes for auth-header forwarding, proxy SSRF, ESM-compiler code injection. Our tests only assert iframe **attributes** (`querySelector("iframe").src`), never load content ✓. Bonus: today v20 actually fetches `dexscreener.com` during unit tests (visible fetch/abort noise in `DexScreenerChart.test.tsx` runs); v21 stops that. Do **not** re-enable via `enableCSSFileLoading`/`enableIframePageLoading` settings. | **Merge PR #325 as-is**                |
| `@testing-library/react`               | web `^16.3.2`                                                   | 16.3.3      | Patch. Peer `@testing-library/dom ^10.0.0` — currently satisfied transitively only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Bump + declare dom (below)             |
| `@testing-library/jest-dom`            | web `^7.0.1`                                                    | **8.0.0**   | **Major with a hard peer: `vitest >=5 <6`** (registry metadata). 8.0.0 is installable **only** together with vitest 5.1.2. If vitest stays on 4.x, 7.0.1 must stay.                                                                                                                                                                                                                                                                                                                                                                                                           | **8.0.0 only sequenced with action 2** |
| `@testing-library/user-event`          | web `^14.6.3`                                                   | 14.6.15     | Patch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Bump → ^14.6.15                        |
| `@testing-library/dom`                 | — (transitive 10.4.1)                                           | 10.4.2      | Peer of react/jest-dom/user-event. Direct declaration prevents hoisting accidents on the next lockfile regen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **Add `^10.4.2`**                      |
| `react-doctor`                         | web `^0.9.11`                                                   | 0.9.23      | Script drift is the real bug (§3). Tool bundles TS 5.9.3 (`bun.lock` nested `react-doctor/typescript`) — expected.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Bump + fix script                      |
| `@types/node`                          | web `^26.2.0`, api/shared `^26.1.1`                             | **26.6.12** | Skew only. Types (26) lead the `engines.node >=24` floor — fine for tooling, but there is no reason for two different 26.x specs. Vitest 5 peer `^22 \|\| >=24` ✓.                                                                                                                                                                                                                                                                                                                                                                                                            | **Unify → ^26.6.12**                   |
| `tailwindcss` + `@tailwindcss/postcss` | web `^4.3.3` (pair)                                             | **4.3.5**   | Patch. Keep the pair in lockstep (postcss plugin peers the framework version).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Bump → ^4.3.5                          |
| `postcss`                              | web `^8.5.26`                                                   | 8.5.35      | Patch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Bump → ^8.5.35                         |
| `autoprefixer`                         | web `^10.5.4`                                                   | 10.7.1      | **Dead dep.** Tailwind v4 upgrade guide: vendor prefixing is built in (LightningCSS) — "remove `postcss-import` and `autoprefixer`". Not referenced in `postcss.config.ts` anyway.                                                                                                                                                                                                                                                                                                                                                                                            | **Remove**                             |
| `vite`                                 | web `^8.2.1`; vitest nests its own `vite@8.1.5`                 | **8.4.2**   | Two vite copies in `bun.lock` today. Bumping web + vitest 5 (which peers `vite ^6.4 \|\| ^7 \|\| ^8`) should collapse to one — verify in lockfile after.                                                                                                                                                                                                                                                                                                                                                                                                                      | Bump → ^8.4.2                          |
| `wrangler`                             | api `^4.113.0`, web `^4.120.1`                                  | 4.173.1     | Observed skew (two wrangler copies in lock) — **owned by the LIB backend-platform agent**, listed here so the skew is on record in one place.                                                                                                                                                                                                                                                                                                                                                                                                                                 | Cross-ref, not this PR                 |
| `@types/bun`                           | infra exact `1.3.14`                                            | 1.4.5       | Infra-only, exact pin tracks bun-types releases. No biome/vitest in infra (`bun test` native) — keep that shape.                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Bump → exact 1.4.5                     |

## 3. Findings that are bugs, not just version drift

1. **`doctor` script bypasses the pinned dep (supply-chain + drift).**
   `apps/web/package.json`: `"doctor": "npx react-doctor@latest"` while devDep pins `^0.9.11` (resolves 0.9.11)
   and `doctor.config.ts` imports `react-doctor/api` from that pinned copy. The script fetches whatever
   `@latest` is that day — unreviewed code execution path, and config/API drift against the pinned copy.
   Fix (manifest action 11): run the local bin: `"doctor": "react-doctor"`.
2. **Root vitest never ran the shared contract tests.** Root `vitest.config.ts` listed only
   `./apps/api` and `./apps/web`; `packages/shared/src/__tests__/contract.test.ts` (6 tests) only ran if a
   human remembered to run vitest inside the package. **Fixed in this PR** (§5).
3. **`packages/shared` has a `test` script but no vitest dependency.** It works today only because bun hoists
   the root vitest. Declare it (action 2) so the package is self-describing.
4. **`@testing-library/dom` is peer-required but undeclared.** It resolves today as a transitive of
   `@testing-library/react`; a lockfile regen that changes hoisting breaks three test deps at once. Declare it (action 9).
5. **Biome `$schema` deliberately not bumped in this PR.** `biome.json` schema `2.5.5` matches the installed
   CLI; setting it to 2.6.11 makes every `biome check` emit a version-mismatch info until the manifest bump
   lands (verified locally: exit 0, info-level). Correct sequence is in action 1: bump pins, then
   `biome migrate --write` rewrites `$schema` to the new CLI version.

## 4. Manifest actions for the deps agent (numbered)

1. **Biome unify:** pin exact `2.6.11` in root, `apps/api`, `apps/web`, `packages/shared` (replacing
   `^2.5.5` / `^2.5.7` / exact `2.5.5`); then run `biome migrate --write` ($schema → 2.6.11) and
   `biome check --write .` to absorb any formatting changes. Re-run root `bun run lint`.
2. **Vitest 5:** bump root/web/api `vitest` `^4.1.10` → `5.1.2` (exact, see action 3 rationale) and **add**
   `vitest: 5.1.2` to `packages/shared` devDependencies. After bump: run web suite (happy-dom env),
   api suite (workers pool config: `server.deps.inline` + `deps.optimizer` are still v5-documented),
   and root `vitest run` (now incl. shared, §5). No `sequential` options exist in the repo to migrate.
3. **Coverage lockstep:** `@vitest/coverage-istanbul` `4.1.10` → exact `5.1.2` in web + api, in the same
   commit as action 2 (exact peer). Keep the vitest family exact-pinned as a set.
4. **Remove `@vitest/ui`** from `apps/web` (unused; re-add at 5.1.2 only with an actual `--ui` workflow).
5. **Playwright:** `@playwright/test` `^1.62.1` → `^1.66.0` in web; re-run `test:e2e` (chromium).
6. **Happy DOM:** merge PR #325 (`happy-dom` 20.x → 21.0.4) rather than bumping in-place; then run the web
   suite. Expected difference: iframe/CSS fetches stop (noisier→quieter). If any test ever needs loaded
   subresources, scope it per-test — do not enable `enableCSSFileLoading`/`enableIframePageLoading` globally.
7. **Testing Library patches:** `@testing-library/react` `^16.3.2` → `^16.3.3`,
   `@testing-library/user-event` `^14.6.3` → `^14.6.15` (web).
8. **jest-dom 8 (sequenced):** `@testing-library/jest-dom` `^7.0.1` → `^8.0.0` **only in the same change as
   action 2** (peer `vitest >=5 <6`). Never land 8.0.0 against vitest 4.x.
9. **Add `@testing-library/dom` `^10.4.2`** to `apps/web` devDependencies (direct peer declaration).
10. **`@types/node` unify:** web `^26.2.0`, api `^26.1.1`, shared `^26.1.1` → all `^26.6.12`.
11. **react-doctor:** `^0.9.11` → `^0.9.23` (web) **and** fix script `"doctor": "react-doctor"` (drop
    `npx react-doctor@latest`). Verify `bun run doctor` executes the local bin against `doctor.config.ts`.
12. **Tailwind patches:** `tailwindcss` + `@tailwindcss/postcss` `^4.3.3` → `^4.3.5` (web, lockstep pair).
13. **PostCSS:** `^8.5.26` → `^8.5.35` (web).
14. **Remove `autoprefixer`** from `apps/web` (dead; TW4 prefixes via LightningCSS).
15. **Vite:** `^8.2.1` → `^8.4.2` (web); confirm `bun.lock` collapses to a single vite (8.4.2) after actions 2+15.
16. **Infra types:** `@types/bun` exact `1.3.14` → exact `1.4.5` (`infra/alchemy`).
17. _(Cross-ref, owned by LIB backend-platform agent)_ wrangler skew api `^4.113.0` / web `^4.120.1` → latest
    `4.173.1`; two wrangler copies in `bun.lock` today. Not counted in this audit's actions.

Explicit non-actions: `typescript` (already latest 7.0.2 everywhere); root `test:coverage` (delegates to
workspaces via `--filter`, root needs no coverage provider); infra biome/vitest (native `bun test` shape kept).

## 5. Config fixes shipped in this PR (no manifest touched)

- **`vitest.config.ts` (root):** added `"./packages/shared"` to `test.projects`. The shared package's own
  config comment (CWD-relative root projects) is unaffected — running inside `packages/shared` still uses
  its local config. Verified: root `vitest run packages/shared/src/__tests__/contract.test.ts` now executes
  via the root config (6/6 pass), same result as the standalone package run.
- **`biome.json`: intentionally unchanged** — see finding 5 in §3. (Temporarily set `$schema` to 2.6.11
  during the audit and reverted: the 2.5.5 CLI reports a mismatch info on every check.)

No other config was wrong: web `vitest.config.ts` (happy-dom env, istanbul thresholds), api
`vitest.config.ts` (`server.deps.inline` / `deps.optimizer` patterns remain valid in Vitest 5),
`playwright.config.ts`, and `postcss.config.ts` (single `@tailwindcss/postcss` plugin) all check out.

## 6. Verification performed for this PR

Environment note: this machine's `bun`/`npm` shims reject the repo's `packageManager: bun@canary`;
commands were run with the real bun 1.4.4 binary (`~/.bun/bin/bun`) and `node_modules/.bin` directly.

- Baseline (pre-edit): shared suite 6/6 pass standalone; web `DexScreenerChart.test.tsx` 6/6 pass
  (with happy-dom v20 iframe-fetch noise — see §2 happy-dom row); `biome check` on touched files clean.
- Post-edit: `biome check vitest.config.ts biome.json` clean (schema reverted, exit 0, no findings);
  root-level `vitest run packages/shared/.../contract.test.ts` passes 6/6 through the root projects config.
- Not run (out of scope / unchanged code paths): full web+api suites, Playwright e2e, `tsc` —
  this PR changes one projects array in a test-runner config and adds docs; the suites above exercise it.

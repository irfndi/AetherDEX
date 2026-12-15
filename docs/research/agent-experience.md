# Agent experience audit — how agents and new devs experience this repo

|                                    |                                                                                                                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base                               | `main` @ `c8f70faa45f573b699ac5c6e8f57783bc8e8063a` (read on main; PR states re-verified via `gh` 2026-12-14)                                                                                                                                |
| Scope lock (recap)                 | Non-custodial autonomous concentrated-liquidity platform on Uniswap v3+v4, Robinhood-Chain-first, flat 0.1% protocol fee to treasury (immutable in Phase 4), off-chain keeper, no token/vaults/perps/etc. (`AGENTS.md:8`, `AGENTS.md:18-26`) |
| Method                             | Read/grep/web only. No builds, installs, or test runs were executed for this audit (research-only constraint); runtime numbers are quoted from in-repo measurements and PR bodies, each cited.                                               |
| Access date for external/PR claims | 2026-12-14 unless a different date is stated                                                                                                                                                                                                 |

## How to read this document

- **[FACT]** — directly verified in code on `main` at the cited `file:line`, in a cited
  CI run log, or in a cited external primary source.
- **[ASSUMPTION]** — inference or swarm-reported experience that was not independently
  re-verified here; the basis is stated.
- **[RECOMMENDATION]** — a proposed change. Recommendations are concentrated in the
  backlog table at the end; inline ones are marked.

## Executive summary — top findings

1. **[FACT] CI is currently red for every code-changing PR, at setup, before any test
   runs.** Bun's `canary` dist-tag now resolves to `1.5.0-canary.1`, which leaves the
   recorded `1.4.x` pin line that `.github/actions/setup` hard-gates
   (`.github/actions/setup/action.yml:59-65`, `tooling/scripts/VERSIONS.md:13-16`).
   CI run 49183600599 (PR #350, 2026-12-14) failed `quality`, `frontend`, and `e2e`
   in the "Setup workspace" step with exactly this error, and run 49183829445
   (PR #352) failed all five setup-dependent jobs the same way
   (<https://github.com/irfndi/AetherDEX/actions/runs/49183600599>, accessed
   2026-12-14). Docs-only PRs (#351, #354, #355, #356) show green in the same window
   only because path filters skip every code job (`ci.yml:104-141`, `ci.yml:688`).
2. **[FACT] `bun@canary` in `packageManager` (`package.json:46`) also breaks local
   agent loops on machines with a vite-plus (`vp`) PATH shim.** The repo already
   documents this: PATH shims "reject this repo's `packageManager: bun@canary`"
   (`docs/perf-baseline.md:195-197`, `tooling/perf/run.sh:48-58`). PR #350 reports
   running vitest "via real node binary due to vp/bun@canary shim issue" and PR #352
   reports "`bun run` shim rejects `bun@canary` locally so tsc/vitest were invoked
   via node directly" (both accessed 2026-12-14). **[ASSUMPTION]** the mechanism is
   that `packageManager` consumers expect a resolvable exact version — `oven-sh/setup-bun`'s
   own README example is `"packageManager": "bun@1.0.25"` and vite-plus shim work
   resolves the `packageManager` version explicitly (External sources below). A
   dist-tag is not a version.
3. **[FACT] Root lint is red on untouched files on `main`, independent of any PR.**
   Biome 2.6 gained a markdown formatter (`biome.json:6` includes `**`; PR #338 body
   lists 14 format-only errors in untouched files and PR #351 body confirms
   `biome check AGENTS.md` "fails identically on HEAD"). Every swarm agent therefore
   either ships a red `quality` job with an explanation, or reformats the whole repo
   and collides with parallel agents. PRs #338, #351, and #352 all document taking
   the first option (accessed 2026-12-14).
4. **[FACT] The full-suite local loop is minutes-long and conflated; the fast scoped
   loop exists but is undocumented.** Root `bun run test` chains all vitest projects
   plus `forge test` (`package.json:10`, `vitest.config.ts:5`). The two slowest test
   files are slow for fixable reasons: `apps/api/test/circuit-breaker.test.ts`
   sleeps 1150 ms four times (`test/circuit-breaker.test.ts:14,84,104,187,203`;
   5.09 s in `docs/perf-baseline.md:159`) and `TokenSearch.test.tsx` polls with
   `waitFor` throughout (4.38 s, `docs/perf-baseline.md:144`). PR #352 reports a
   full-parallel api run crashing 21–24 workerd workers on a loaded machine while
   sequential batches pass — and the repo ships no sequential/batched api test script
   (`apps/api/package.json:17` is a single `vitest run`).
5. **[FACT] A fresh clone cannot reproduce the agent environment the swarm used.**
   `skills-lock.json`, `.agents/`, `.claude/`, and `skills/` are gitignored local
   state (`.gitignore:72-83`), so the skills AGENTS.md lists as mandatory/available
   (`AGENTS.md:289-310`) are absent for a new dev/agent; beads state is likewise
   gitignored (`.gitignore:97-99`) while `ROADMAP.md:3-5` tells the reader to run
   `bd list`. `ROADMAP.md` itself is stale: its PR map still lists #301–#304 as open
   (`ROADMAP.md:36-39`) and its "OWNER ACTION" still says it "Unblocks merging PR #303"
   (`ROADMAP.md:27`).

## On-main reality vs fixed-in-flight (verified 2026-12-14)

| Item                                    | State on `main` @ `c8f70faa4`                                                                                                                                                                                                                                                                                                                                                                                 | In flight                                                                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Positions `500` (ambiguous `is_active`) | **[FACT] Present.** `apps/api/src/services/position.service.ts:97` filters unqualified `is_active = 1` after `LEFT JOIN pools` (`position.service.ts:92`); both tables have `is_active` (`apps/api/migrations/0005_chain_qualified_pool_keys.sql:17,68`).                                                                                                                                                     | [#344](https://github.com/irfndi/AetherDEX/pull/344) qualifies the columns (PR body, accessed 2026-12-14). PR state: OPEN, `DIRTY` merge state.                                                                 |
| SIWE nonce method mismatch              | **[FACT] Present.** Web fetches bare `fetch(.../auth/nonce)` = GET (`apps/web/src/hooks/useSiweAuth.ts:58`); server defines POST-only `auth.post("/nonce", ...)` (`apps/api/src/auth/routes.ts:19`). The web mock matches by URL substring only (`apps/web/test/hooks/useSiweAuth.test.ts:22`).                                                                                                               | [#350](https://github.com/irfndi/AetherDEX/pull/350) switches the fetch to POST and makes the mock method-aware. PR state: OPEN, Actions red at Bun setup (see finding 1), bot checks green.                    |
| AGENTS.md TWAP/CI/bridge prose          | **[FACT] Stale on main.** AGENTS.md still says the hook "samples per-swap execution prices" (`AGENTS.md:19`) and names `@hono/effect` (`AGENTS.md:25,84-85,224`), while main already reads terminal spot tick (`packages/contracts/src/hook/AetherHook.sol:209`) and time-weights it (`AetherHook.sol:369`), and the codebase states `@hono/effect` does not exist (`apps/api/src/lib/effect-bridge.ts:4-8`). | [#351](https://github.com/irfndi/AetherDEX/pull/351) surgically syncs those three areas (13 lines). It does **not** fix every stale line (see §8). PR state: OPEN, `CLEAN`, CI green (docs-only, jobs skipped). |
| Effect beta.100 → GA 4.2.1              | **[FACT] On main:** exact `4.0.0-beta.100` everywhere (`tooling/scripts/VERSIONS.md:52`); 17 files import `effect/unstable/sql` or `effect/unstable/rpc` (e.g. `packages/shared/src/rpc.ts:1`).                                                                                                                                                                                                               | [#352](https://github.com/irfndi/AetherDEX/pull/352) performs the GA bump + import migration. PR state: OPEN, Actions red at Bun setup.                                                                         |
| Keeper TWAP staleness guard (#323)      | **[FACT] On main:** contract substrate landed (above); whether the keeper read path guards staleness is api-code territory and out of this audit's scope.                                                                                                                                                                                                                                                     | [#353](https://github.com/irfndi/AetherDEX/pull/353) adds staleness/chain-qualified-key guards. PR state: OPEN, Actions red at Bun setup.                                                                       |

**[FACT]** Pattern in the table: all three code PRs above (#350, #352, #353) currently
fail CI in the setup step (runs 49183600599, 49183829445, 49195541792; accessed
2026-12-14), while their Socket/GitGuardian/Devin bot checks pass. A reviewer reading
only the bot checks would conclude "green" on red Actions.

## 1. Bun canary, the minor-line gate, and the `vp` shim

- **[FACT]** The repo pins intent, not a build: `packageManager: bun@canary`
  (`package.json:46`), CI input `bun-version: canary`
  (`.github/actions/setup/action.yml:23-26,36-39`), and a hard gate that fails any
  resolved build outside `1.4.*` (`.github/actions/setup/action.yml:59-65`).
  `tooling/scripts/VERSIONS.md:11-18` records this design ("the dist-tag floats by
  design") and the bump procedure. `renovate.json:58-63` explicitly stops Renovate
  from touching the bun value.
- **[FACT]** External primary source: Bun releases "an (untested) canary build on
  every commit to main" (Bun installation docs, Canary Builds section,
  <https://bun.com/docs/installation>, accessed 2026-12-14). A floating per-commit
  tag plus a hard minor-line gate therefore breaks deterministically at the next
  minor bump — which is what happened between the `1.4.4` record on 2026-12-13
  (`tooling/scripts/VERSIONS.md:16`) and the `1.5.0-canary.1` resolution on
  2026-12-14 (CI run 49183600599 log; accessed 2026-12-14).
- **[FACT]** `oven-sh/setup-bun` accepts exact versions, ranges like `1.0.x`, and
  the `canary` tag, and when no version is given it reads `packageManager` expecting
  a value like `bun@1.0.25` (<https://github.com/oven-sh/setup-bun>, accessed
  2026-12-14). **[ASSUMPTION]** exact-pin is the form other `packageManager`
  consumers (vite-plus shims, Corepack-style resolvers) can handle; the observed
  `vp` rejection of `bun@canary` is documented repo-side at
  `docs/perf-baseline.md:195-197` and in PR #350/#352 bodies (accessed 2026-12-14),
  and vite-plus shim work explicitly resolves the `packageManager` version
  (<https://github.com/voidzero-dev/vite-plus/pull/1654>, accessed 2026-12-14).
  The precise internal failure mode of the shim was not re-verified here.
- **[FACT]** The repo already carries the workaround in one place only:
  `tooling/perf/run.sh:48-63` (`pick_binary`) prefers `$HOME/.bun/bin` and
  `/opt/homebrew/bin` over PATH shims and prepends the real node's directory.
  Nothing equivalent exists for the documented root commands in `README.md:24-51`
  or `AGENTS.md:136-166`, so a fresh agent on a `vp`-shimmed machine hits the
  rejection on its first `bun run`.
- **[RECOMMENDATION]** Pin an exact Bun version in `packageManager` and in the
  setup action input, keep the resolved-version recording, and (if canary features
  are wanted) cover canary with a separate non-gating scheduled smoke job. Tradeoff
  analysis is in backlog AX-1.

## 2. CI feedback: what actually runs, and what green means

- **[FACT]** On `main`, `.github/workflows/ci.yml` is green-gated: no
  `continue-on-error: true` anywhere (grep gate at `ci.yml:172-179`), and
  `ci-status` needs every gating job (`ci.yml:665`) and fails closed on
  `cancelled` (`ci.yml:691-693`). This matches the runbook
  (`docs/runbooks/ci-gates-and-hermetic-builds.md:10-36`). AGENTS.md still describes
  this as future work (`AGENTS.md:206-207`) — fixed in flight by #351.
- **[FACT]** Path filters (`ci.yml:97-143`) skip untouched workspaces, and
  `ci-status` treats `skipped` as pass (`ci.yml:688-690`). GitHub's own docs state
  the same semantics: "A job that is skipped will report its status as Success. It
  will not prevent a pull request from merging, even if it is a required check."
  (<https://docs.github.com/en/pull-requests/reference/status-checks>, accessed
  2026-12-14). Consequence observed 2026-12-14: docs-only PRs (#351/#354/#355/#356)
  went green with essentially only `detect-changes` + `ci-status` executing
  (runs 49183679063 et al.; accessed 2026-12-14). That is correct for docs diffs,
  but a casual reader (or agent) can mistake "green" for "tested".
- **[FACT]** Not everything that looks like a check gates anything:
  - Bot/app checks on PRs (CodeRabbit, Sourcery, Devin Review, GitGuardian, Socket)
    appear in PR check lists but are not in `ci-status.needs` (`ci.yml:665`).
  - CodeQL runs on PRs (`.github/workflows/codeql.yml:3-7,18-32`) as a separate
    workflow; it is likewise absent from `ci-status.needs`.
  - The Echidna job transparently skips when no harness exists (`ci.yml:579-586`);
    no harness exists on main (`packages/contracts/test/echidna/` is absent —
    verified by directory listing, 2026-12-14). The job name still shows in the
    check list.
- **[FACT]** Because every code job calls `.github/actions/setup` first
  (e.g. `ci.yml:161-164`, `392-396`, `460-468`), the Bun minor-line gate (§1)
  currently masks all downstream signal: typecheck, lint, tests, coverage, Slither,
  and E2E never start on code PRs. Agents cannot distinguish "my diff broke X" from
  "the toolchain moved" without opening run logs.
- **[FACT]** Staging deploy triggers only on a successful push-to-main CI run
  (`.github/workflows/staging-deploy.yml:3-7,19`), so the setup-gate failure also
  silently stops staging deploys until fixed. (Whether any deploy was expected in
  the window is **[ASSUMPTION]**.)

## 3. Lint/format friction (Biome)

- **[FACT]** Root `lint` is `biome check --error-on-warnings .`
  (`package.json:12`); CI's `quality` job runs it repo-wide (`ci.yml:165-166`).
  Biome 2.6 (installed: `^2.6.11`, `package.json:38`) added markdown formatting,
  ~92% Prettier-compatible, with embed formatting on by default
  (<https://biomejs.dev/blog/biome-v2-6>, accessed 2026-12-14). PR #338 (merged)
  recorded "14 format-only errors remain, all in untouched files" from Biome 2.6's
  markdown handling and deliberately did not reformat; PR #351 (in flight) confirms
  `AGENTS.md` still fails identically on HEAD (both accessed 2026-12-14).
  **[FACT]** Therefore the `quality` job inherits pre-existing failures on files a
  given PR never touched — once the Bun gate (§1) is fixed, this becomes the next
  red wall on every code PR.
- **[FACT]** The `format` script means different things per workspace:
  root `format` is check-only and `format:fix` writes (`package.json:14-15`);
  `apps/web` `format` is `biome check --write .`, identical to its `lint:fix`
  (`apps/web/package.json:20-22`); `apps/api` `format` writes
  (`apps/api/package.json:23`). An agent running `bun run format` in `apps/web` or
  `apps/api` mutates the tree; at root it does not. `AGENTS.md:140` documents
  `bun run format` as the write command, which is wrong at root.
- **[FACT]** Workspace `lint` scripts omit `--error-on-warnings`
  (`apps/web/package.json:19`, `apps/api/package.json:21`,
  `packages/shared/package.json:14`) while root includes it (`package.json:12`), so
  local workspace lint and CI lint disagree on warning severity.
- **[FACT]** Biome excludes the giant tracked audit dumps
  (`biome.json:25` ignores `clawpatch-audit-report.*`) — an implicit acknowledgment
  they are not source. Agent grep still hits them (see §9).

## 4. TypeScript strictness friction

- **[FACT]** Root config is strict-plus: `strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`, etc.
  (`tsconfig.json:10-19`). `apps/web` and `packages/shared` inherit it
  (`apps/web/tsconfig.json:2`, `packages/shared/tsconfig.json:2`).
- **[FACT]** `apps/api` opts out of four of those checks with a documented reason:
  `exactOptionalPropertyTypes: false`, `noUncheckedIndexedAccess: false`,
  `noUnusedLocals/Parameters: false`, pending triage of "4 known findings"
  (`apps/api/tsconfig.json:8-17`). AGENTS.md nevertheless advertises the strict set
  without the api exception (`AGENTS.md:180-184`). **[ASSUMPTION]** agents writing
  api code under the advertised rules produce code CI accepts but reviewers flag —
  or vice versa.
- **[FACT]** Root `typecheck` runs every workspace
  (`tsc --noEmit -p tsconfig.json && bun run --filter '*' typecheck`,
  `package.json:16`). There is no documented scoped typecheck in AGENTS.md/README,
  although per-workspace scripts exist (`apps/web/package.json:18`,
  `apps/api/package.json:20`, `packages/shared/package.json:13`).
- **[FACT]** Two codegen steps hide inside typecheck/test paths:
  web typecheck runs `tsr generate` first (`apps/web/package.json:18`) because
  `src/routeTree.gen.ts` is gitignored (`apps/web/.gitignore:7`) yet imported at
  `apps/web/src/main.tsx:8`; api typecheck runs `wrangler types` first
  (`apps/api/package.json:20`), regenerating `worker-configuration.d.ts` (included
  at `apps/api/tsconfig.json:22`). PR #344's body notes web typecheck appearing
  "blocked … by missing generated `routeTree.gen.ts`" in a bare worktree, and
  PR #352 notes the same for `apps/web` (both accessed 2026-12-14). Agents who run
  bare `tsc` in a workspace get spurious errors that have nothing to do with their diff.
- **[FACT]** `packages/shared` is consumed as raw TypeScript
  (`"main": "src/index.ts"`, `packages/shared/package.json:7-10`), so consumer
  typechecks depend on `moduleResolution: bundler` settings aligning across
  workspaces — another reason the root all-workspace typecheck is the only safe
  documented command today.

## 5. Test runtime and the (undocumented) fast loop

- **[FACT]** Root `test` = all vitest projects + forge contracts test
  (`package.json:10`); root `vitest.config.ts:5` lists api, web, and shared
  projects. Contracts tests additionally require Foundry libs (§6). This is the
  slowest possible loop and the only test command AGENTS.md documents
  (`AGENTS.md:141`).
- **[FACT]** Measured per-file runtimes on the swarm machine (in-repo baseline,
  `docs/perf-baseline.md:133-174`): api suite = 51 files, web = 33 files; slowest
  are `circuit-breaker.test.ts` at 5,091 ms (four real `sleep(1150)` calls,
  `apps/api/test/circuit-breaker.test.ts:14,84,104,187,203`) and
  `TokenSearch.test.tsx` at 4,378 ms (`waitFor` polling throughout,
  `apps/web/test/components/TokenSearch.test.tsx:75-319`). The baseline itself
  flags both as ~10× their runner-ups and hypothesizes real-timer waits
  (`docs/perf-baseline.md:170-174`) — for circuit-breaker that hypothesis is
  **[FACT]** confirmed by the sleeps above.
- **[FACT]** PR #352 (in flight) reports: a single full-parallel api invocation on
  the loaded local machine "crashed 21-24 workerd pool workers with zero test
  failures (253 passed)", while the same files pass in sequential batches; the
  author used scoped/sequential runs locally (accessed 2026-12-14). No
  `test:sequential`-style script exists (`apps/api/package.json:17-19` offers only
  `test`, `test:watch`, `test:coverage`).
- **[FACT]** Scoped single-file runs are the de-facto agent loop in this swarm —
  PR #350 ran `vitest run test/hooks/useSiweAuth.test.ts`, PR #353 ran 5 named
  files (both accessed 2026-12-14) — but no doc states the scoped commands,
  the working directory, or the real-binary caveat (§1/§6).
- **[FACT]** `infra/alchemy` tests run under Bun's own runner, not vitest
  (`infra/alchemy/package.json:7`: `"test": "bun test"`), and its standalone
  `infra/alchemy/bun.lock` is stale relative to the root lock (PR #352 body;
  accessed 2026-12-14). Root `test` (vitest projects) silently excludes it.
- **[FACT]** Machine-load variance is documented in-repo: repeated bench runs
  "differed 3–6× in medians" on the shared 8 GB swarm machine
  (`docs/perf-baseline.md:22-27`). Absolute local timings during the swarm are
  therefore weak evidence; CI timings are the arbiter — which makes the current
  CI setup failure (§2) doubly costly.

## 6. Fresh-clone / fresh-worktree obstacles (golden-path gaps)

- **[FACT]** Contracts libs have two independent population mechanisms:
  (a) git submodules (`.gitmodules:1-11`; pins live in gitlinks), used locally;
  (b) CI `forge install … --no-git` with SHAs pinned in the workflow
  (`ci.yml:246-260`, `tooling/scripts/VERSIONS.md:32-34`), because CI checkout does
  not init submodules. Locally, an uninitialized `lib/v4-core` fails compilation,
  and forge's auto-clone can leave an empty `.git`-only checkout requiring a manual
  pinned checkout (`docs/perf-baseline.md:187-193`, `tooling/perf/README.md:38-40`,
  `tooling/perf/run.sh:148-150`). #351's body likewise notes a pre-existing dirty
  `lib/v4-core` submodule marker in a swarm worktree (accessed 2026-12-14).
- **[FACT]** Web production builds throw without `VITE_API_URL`
  (`apps/web/vite.config.ts:8-12`); CI supplies a placeholder (`ci.yml:474-478`).
  `README.md:24-27` Quick Start (`bun install` + `bun run dev`) mentions neither
  this nor Foundry/submodules/Playwright browsers.
- **[FACT]** E2E needs a browser install: the workspace script installs bare
  chromium (`apps/web/package.json:16`) while CI installs with OS deps
  (`ci.yml:525-526`, `playwright install --with-deps chromium`). On a bare Linux
  box the local script can fail on missing system libraries (**[ASSUMPTION]** —
  standard Playwright behavior; not reproduced here).
- **[FACT]** `apps/web` `doctor` shells out to `npx react-doctor@latest`
  (`apps/web/package.json:23`) — `npx` inside a Bun-canary repo (subject to the
  same shim issues) and a floating `@latest`.
- **[FACT]** `.env.example` documents RPC/Cloudflare/WalletConnect vars only
  (`.env.example:1-16`); the build-time `VITE_*` vars a fresh web build needs are
  discoverable only from `vite.config.ts` and CI.

## 7. Skills and beads: not reproducible from the repo

- **[FACT]** `.gitignore:72-83` ignores `.agents/`, `.claude/`, `skills/`, and
  `skills-lock.json` ("Local agent and skill installation state"). No
  `skills-lock.json` is tracked (verified: no file matches `**/*skill*` in the
  worktree, 2026-12-14), and the only install evidence is prose:
  "Skills (just-installed via npx skills add)" with a source list
  (`AGENTS.md:301-310`). There is no `npx skills add` command anywhere else in the
  repo (grep, 2026-12-14: only `AGENTS.md:301`).
- **[FACT]** AGENTS.md marks `daisyui` "(mandatory)" (`AGENTS.md:290`), yet a fresh
  agent environment installed from the repo alone would not have it. Skill
  availability is thus a property of the machine/image, invisible to the repo —
  the exact opposite of the lockfile principle the repo applies to npm deps
  (`bun.lock` committed; CI uses `--frozen-lockfile`,
  `.github/actions/setup/action.yml:82-84`).
- **[FACT]** Beads: `ROADMAP.md:3-5` directs agents to `bd list`/`bd ready` and
  `bd setup claude`, while `.beads/` is gitignored per-developer cache
  (`.gitignore:97-99`, `ROADMAP.md:4`). On a fresh clone `bd` and its state may
  both be absent; the tracked fallback (`ROADMAP.md`) is stale (§8).

## 8. Stale-documentation inventory (beyond what #351 fixes)

| Claim                                                                                    | Where                                                              | Main reality (`file:line`)                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "pre-migration: `effect@^3`, no `@effect/rpc` dependency"                                | `README.md:13`                                                     | api/web/shared pin `effect@4.0.0-beta.100` (`apps/api/package.json:47`, `apps/web/package.json:40`, `packages/shared/package.json:18`); RPC contract exists (`packages/shared/src/rpc.ts:1`)       |
| PR map: #301–#304 "open"; owner action "Unblocks merging #303"                           | `ROADMAP.md:27,36-39`                                              | Workstream C landed in #303 and was hardened in #330 (per `docs/runbooks/ci-gates-and-hermetic-builds.md:1-6` and git history); the roadmap file itself says "Updated 2026-07-22" (`ROADMAP.md:5`) |
| "Tailwind stays v3" (exception) / v3→v4 "DECISION (open)"                                | `docs/exploration/alps-farm-refactor-plan.md:436`, `ROADMAP.md:29` | Installed stack is Tailwind v4: `tailwindcss ^4.3.5` + `@tailwindcss/postcss ^4.3.5` (`apps/web/package.json:51,68`); AGENTS.md already says Tailwind 4 (`AGENTS.md:72`)                           |
| CI hardening "not yet live on main… Slither never runs; no Echidna job"                  | `AGENTS.md:206-207`                                                | Live: Slither gate (`ci.yml:356-362`), Echidna in `ci-status` (`ci.yml:665`), SHA-pinned actions — fixed in flight by #351                                                                         |
| Hook "samples per-swap execution prices… not yet a true oracle"                          | `AGENTS.md:19`                                                     | Spot-tick time-weighted substrate on main (`AetherHook.sol:209,369`) — fixed in flight by #351                                                                                                     |
| `@hono/effect` named as the bridge (×4)                                                  | `AGENTS.md:25,84-85,224`                                           | Package does not exist; hand-rolled bridge (`apps/api/src/lib/effect-bridge.ts:4-8`) — fixed in flight by #351                                                                                     |
| "`@cloudflare/vitest-pool-workers` for tests"                                            | `AGENTS.md:89`                                                     | Renamed package `@cloudflare/vitest-plugin` (`apps/api/package.json:55`) — **not** fixed by #351                                                                                                   |
| Historical toolchain snapshot values (Biome ^2.5.5, Vitest ^4.1.10) presented as current | `AGENTS.md:267`                                                    | Root pins Biome `^2.6.11`, Vitest `^5.1.2` (`package.json:38-40`) — **not** fixed by #351                                                                                                          |
| Effect "v3 as a documented fallback until GA"                                            | `AGENTS.md:82`                                                     | GA 4.2.1 exists and is the in-flight upgrade (#352; `tooling/scripts/VERSIONS.md:52`)                                                                                                              |

**[FACT]** Root cause pattern: `AGENTS.md:3-4` declares itself "the single source of
truth" and warns that documentation not matching code is an anti-pattern
(`AGENTS.md:329`), yet no mechanism re-verifies AGENTS.md claims against manifests
when deps land (e.g. #338's Biome/Vitest majors). The claims decayed within one
deps cycle.

## 9. PR-swarm experience: bodies good, structure noisy

- **[FACT]** Sampled PR bodies in this swarm (#338 merged; #344/#350/#351/#352/#353
  open) are unusually detailed: exact commands, integration-overlap notes, and
  explicit pre-existing-failure callouts (accessed 2026-12-14). The quality problem
  is structural, not prose:
- **[FACT]** The PR template asks for none of: base SHA, on-main vs in-flight
  dependencies, exact verification commands with tool versions, pre-existing
  failures observed, or the Actions run URL (`.github/PULL_REQUEST_TEMPLATE.md:1-32`).
  Swarm agents improvise these fields unevenly, and reviewers must re-derive them.
- **[FACT]** Several open PRs are stacked integration branches whose diffs mix
  sibling scopes: e.g. #344's commit list contains merges of `integ-332`,
  `integ-339`, `integ-333`, and `integ-349` branches while its title/body describe
  only the byte-reduction scope (accessed 2026-12-14). Snapshot at 2026-12-14:
  18 open PRs, 6 `DIRTY` merge state (#331, #336, #342, #344, #345, #347), several
  with 1,000–5,700 additions spanning other PRs' files (`gh pr list`, accessed
  2026-12-14). **[ASSUMPTION]** this is integration-agent process, not repo-caused —
  but nothing in the repo (template, AGENTS.md guidance, branch naming) steers
  agents toward one-scope PRs rebased on main instead of merged sibling branches.
- **[FACT]** Tracked grep noise: `clawpatch-audit-report.md` (6,882 lines) and
  `clawpatch-audit-report.json` (16,173 lines) plus `test-audit.md` (574 lines) sit
  at the repo root tracked (`git ls-files`, verified 2026-12-14). Routine repo-wide
  greps in this very audit returned hundreds of irrelevant hits from those files
  (e.g. `effect/unstable`, `/nonce` searches). Biome ignores them
  (`biome.json:25`); agent tooling (ripgrep defaults) does not.
- **[FACT]** `AGENTS.md:189` says "No push without explicit request" — which every
  swarm sub-agent brief must explicitly override (this audit's brief does). Minor,
  but it means the standing instruction is wrong for the actual workflow.

## 10. Repo-caused vs harness/provider friction

| Friction                                                                                     | Class                                                                                                              | Repo fix possible?                                                   |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Bun canary floats per-commit upstream; CI gate breaks at minor bumps (§1)                    | Repo design choice interacting with upstream release practice                                                      | Yes — AX-1 (exact pin)                                               |
| `vp` shim rejects `bun@canary`; commands need real binaries (§1)                             | Harness/machine software not installed by the repo; repo's dist-tag value triggers it                              | Partially — exact pin (AX-1) + documented real-binary pattern (AX-4) |
| Biome 2.6 markdown drift makes root lint red on main (§3)                                    | Repo config (formatter enabled repo-wide via `**`) after a deliberate deps bump                                    | Yes — AX-2                                                           |
| Stale AGENTS/README/ROADMAP prose (§8)                                                       | Repo                                                                                                               | Yes — AX-3                                                           |
| No scoped/sequential test scripts; slow real-timer tests (§5)                                | Repo                                                                                                               | Yes — AX-5                                                           |
| Submodule vs forge-install dual source; empty-checkout gotcha (§6)                           | Repo (partially upstream forge behavior)                                                                           | Yes — AX-7 (bootstrap script; long-term vendoring decision)          |
| Skills/beads not reproducible from clone (§7)                                                | Repo (gitignore choices)                                                                                           | Yes — AX-8                                                           |
| Tracked audit dumps pollute grep (§9)                                                        | Repo                                                                                                               | Yes — AX-10                                                          |
| Loaded shared machine: 3–6× timing variance, workerd worker crashes under parallel load (§5) | Harness/machine (8 GB shared box, `docs/perf-baseline.md:22-27`)                                                   | No repo fix; mitigation only (sequential script, AX-5)               |
| Provider rate limits / endpoint outages during the swarm                                     | Harness/provider **[ASSUMPTION]** — reported in swarm briefs; no in-repo evidence artifacts were available to cite | No                                                                   |
| Bot checks (Socket/GitGuardian/Devin/…) green while Actions red (§2)                         | Third-party apps + PR UI presentation                                                                              | Partially — template asks for Actions URL (AX-9); cannot change bots |
| Stacked integration PRs with mixed-scope diffs (§9)                                          | Agent process (harness-orchestrated)                                                                               | Partially — template/AGENTS guidance (AX-9)                          |

## Golden path (fresh machine, as of 2026-12-14)

Derived from CI steps and workspace scripts; **[ASSUMPTION]** these commands match
CI because CI runs the same scripts after `bun install --frozen-lockfile`
(`.github/actions/setup/action.yml:82-84`). They were **not executed** in this
research-only audit. Warning first: until AX-1 lands, `bun@canary` may resolve
outside the recorded `1.4.x` line and red CI at setup (§1), and `bun`/`bunx` may
resolve to a `vp` shim that rejects this repo — prefer real binaries
(`~/.bun/bin/bun`, real `node`) per `tooling/perf/run.sh:48-63`.

```bash
# Prereqs: Node >= 24 (package.json:42-45); record `bun --version` (tooling/scripts/VERSIONS.md:13-18)
git clone <repo> && cd AetherDEX
git submodule update --init packages/contracts/lib/forge-std \
  packages/contracts/lib/openzeppelin-contracts packages/contracts/lib/v4-core
# If lib/v4-core is an empty .git-only checkout (forge auto-clone gotcha):
#   git -C packages/contracts/lib/v4-core checkout d153b048868a60c2403a3ef5b2301bb247884d46
bun install --frozen-lockfile

# Fast scoped loop (per workspace; typecheck scripts include codegen — §4)
bun run --filter @aetherdex/shared typecheck
bun run --filter @aetherdex/web typecheck   # runs tsr generate first
bun run --filter @aetherdex/api typecheck   # runs wrangler types first
cd apps/api && bunx vitest run test/<changed-file>.test.ts   # single-file loop
cd ../web  && bunx vitest run test/<changed-file>.test.tsx

# Workspace suites (not root `bun run test`, which also runs forge — package.json:10)
bun run --filter @aetherdex/api test
bun run --filter @aetherdex/web test
bun run contracts:test   # needs Foundry + submodules above

# Full gate mirroring CI quality/backend/frontend (ci.yml:163-181,395-486)
bun run typecheck && bun run lint && bun run check:static
VITE_API_URL=http://localhost:8080/api/v1 bun run web:build   # build guard: apps/web/vite.config.ts:8-12

# PR: fill .github/PULL_REQUEST_TEMPLATE.md; include exact commands + versions used,
# base SHA, and the Actions run URL (bot checks are not the gate — ci.yml:665)
```

## External sources (accessed 2026-12-14)

- Bun installation/canary docs — canary = untested per-commit build:
  <https://bun.com/docs/installation>
- oven-sh/setup-bun — `bun-version` accepts `canary`/`1.0.x`/exact; default reads
  `packageManager` (example `bun@1.0.25`): <https://github.com/oven-sh/setup-bun>
- vite-plus shim `packageManager` resolution work:
  <https://github.com/voidzero-dev/vite-plus/pull/1654>
- Biome v2.6 release notes — markdown formatter support/defaults:
  <https://biomejs.dev/blog/biome-v2-6>
- GitHub Docs, status checks — skipped job reports Success even when required:
  <https://docs.github.com/en/pull-requests/reference/status-checks>
- CI run evidence (Bun 1.5.0 setup failure; docs-only PRs green):
  <https://github.com/irfndi/AetherDEX/actions/runs/49183600599>,
  <https://github.com/irfndi/AetherDEX/actions/runs/49183829445> (accessed 2026-12-14)

## Prioritized backlog (AX)

Time-saved figures are **[ASSUMPTION]** modeled estimates; inputs are stated per item. "Effort" is relative (XS < 1h, S < half day, M < 2 days) for one agent.

| #     | Item (exact change)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Impact                                                                                                                                                                                                                                                    | Effort | Evidence                                                                                                                                               | First concrete step                                                                                                                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AX-1  | Pin Bun exactly: `packageManager: "bun@<recorded-version>"` in `package.json:46`; same exact value as setup-action default input in `.github/actions/setup/action.yml:23-26`; replace the `1.4.*` case gate (`action.yml:59-65`) with an equality check; update `tooling/scripts/VERSIONS.md:9-18,54` and the Renovate guard (`renovate.json:58-63` stays). Optional separate non-gating nightly canary-smoke workflow. Tradeoff: exact pin = shim-safe + reproducible, loses bleeding-edge canary features and needs deliberate bump PRs; keep-canary + widen gate = stays current but dist-tag keeps breaking `packageManager` consumers and per-commit upstream changes can red CI on unrelated PRs (observed). | Critical. Unblocks all code CI (currently 100% red at setup). Modeled saving: ≥1 false-red diagnosis + rerun cycle per code PR until fixed (inputs: runs 49183600599/49183829445/49195541792 all failed at setup on 2026-12-14; #350/#352/#353 affected). | S      | `package.json:46`; `.github/actions/setup/action.yml:59-65`; `tooling/scripts/VERSIONS.md:13-16`; Bun canary docs; setup-bun README (External sources) | Open one PR touching exactly `package.json`, `.github/actions/setup/action.yml`, `tooling/scripts/VERSIONS.md`; verify a code PR passes setup + quality. |
| AX-2  | Make root lint green on main: add `"markdown": {"formatter": {"enabled": false}}` to `biome.json` (or exclude md from `files.includes`, `biome.json:6-30`), keeping code lint strict; schedule a separate deliberate `biome format --write` docs PR afterwards. Also align workspace `lint` scripts with root `--error-on-warnings` (`package.json:12` vs `apps/web/package.json:19`, `apps/api/package.json:21`).                                                                                                                                                                                                                                                                                                 | High. Stops every PR inheriting 14 unrelated errors; ends the format-vs-explain dilemma all swarm PRs hit. Modeled saving: one whole-repo-format conflict-avoidance per PR touching docs-adjacent code (inputs: #338, #351, #352 bodies).                 | S      | `biome.json:6`; `package.json:12,38`; PR #338 body (14 errors); PR #351 body (AGENTS.md fails on HEAD); Biome v2.6 notes                               | One-line config PR; confirm `bun run lint` exits 0 on clean main with a 1.4.x bun.                                                                       |
| AX-3  | Docs-truth sweep beyond #351: fix `README.md:13` (Effect pre-migration note), `ROADMAP.md` (PR map `36-39`, owner action `:27`, Tailwind decision `:29`, Effect watch `:30`), `AGENTS.md:89` (vitest-plugin rename), `AGENTS.md:267` (current Biome/Vitest versions), and add a "Verified against main @ \<sha\>, \<date\>" line to AGENTS.md. Tailwind exception text in the plan (`alps-farm-refactor-plan.md:436`) should be marked superseded, not rewritten.                                                                                                                                                                                                                                                  | High. Prevents agents coding against phantom packages/pre-migration state. Modeled saving: one rediscovery loop per fresh agent (inputs: this audit's §8 table; #338 body had to re-derive TWAP status from source).                                      | S      | §8 table (all `file:line`)                                                                                                                             | Single docs PR after #351 merges (avoid AGENTS.md conflicts); each changed claim cites the manifest line proving it.                                     |
| AX-4  | Document + script the golden path: add an "Agent loop" section to `AGENTS.md` (Commands, `AGENTS.md:133-166`) and `README.md` Quick Start (`README.md:22-27`) containing: submodule init + empty-checkout repair, `bun install --frozen-lockfile`, per-workspace typecheck/test commands, single-file vitest loops, `VITE_API_URL` build requirement, `tsr generate`/`wrangler types` codegen inside typecheck, Playwright `--with-deps` note, and the real-binary-over-`vp`-shim rule (promote `tooling/perf/run.sh:48-63` pattern). Optionally add `tooling/scripts/agent-env.sh` implementing `pick_binary`.                                                                                                    | High. Fresh-agent time-to-first-green. Modeled saving: 15–45 min per fresh session (inputs: bespoke workarounds re-derived in #350, #352, #353 bodies; undocumented steps scattered across 6 files found in §6).                                          | S      | §4–§6 evidence; `tooling/perf/run.sh:48-63`; `apps/web/vite.config.ts:8-12`; `ci.yml:474-478,525-532`                                                  | Docs PR first (no code risk); verify by having a fresh worktree agent follow only the new section.                                                       |
| AX-5  | Fasten the test loop: (a) replace the four real `sleep(1150)` calls in `apps/api/test/circuit-breaker.test.ts:84,104,187,203` with an injectable clock/fake timers; (b) investigate `TokenSearch.test.tsx` `waitFor` polling (4.38 s file); (c) add `test:sequential` scripts (api + web) running vitest with `maxWorkers=1` (or documented per-file batching) for loaded machines; (d) document scoped single-file commands (with AX-4).                                                                                                                                                                                                                                                                          | Medium-high. Cuts the two slowest files (~9.5 s combined measured) and removes workerd-crash false-reds on loaded boxes. Modeled saving: minutes per full-suite run on a loaded machine (inputs: `docs/perf-baseline.md:144,159`; PR #352 crash report).  | M      | `docs/perf-baseline.md:133-174`; `apps/api/test/circuit-breaker.test.ts:14`; PR #352 body                                                              | Start with (a) alone: one test file, assert wall time drops from ~5.1 s toward <1 s in `tooling/perf` section (d).                                       |
| AX-6  | Normalize script semantics: make `format` check-only and `format:fix` write in every workspace (`package.json:14-15` vs `apps/web/package.json:21`, `apps/api/package.json:23`); add missing root aliases `api:deploy:staging/production` or correct `AGENTS.md:156-157`; change root `dev` to `--if-present` like `build` (`package.json:8-9`); replace `doctor`'s `npx …@latest` (`apps/web/package.json:23`) with a pinned `bunx` invocation or remove it.                                                                                                                                                                                                                                                      | Medium. Prevents accidental tree-wide writes from a "check" command and doc/command mismatches. Modeled saving: one ruined-worktree incident avoided (inputs: current divergent definitions §3).                                                          | S      | §3, §6 evidence (`file:line` in table body)                                                                                                            | Script-only PR across the four `package.json` files + AGENTS.md command block; run each `format` on clean tree and assert no diff.                       |
| AX-7  | Single-source contracts bootstrap: add `tooling/scripts/bootstrap-contracts.sh` (submodule init for the three `.gitmodules` paths + empty-checkout repair at the pinned v4-core gitlink + clear error if `forge` missing, mirroring `ci.yml:246-260` pins); reference it from README/AGENTS contracts sections. Long-term owner decision: vendor `lib/` as regular files (CI already treats it as a forge-install artifact, `ci.yml:234-260`) vs keep submodules.                                                                                                                                                                                                                                                  | Medium. Fresh worktrees currently fail `forge build` out of the box. Modeled saving: one forge-debugging loop per fresh worktree/agent (inputs: `docs/perf-baseline.md:187-193` gotcha hit during measurement; #351 dirty-marker note).                   | M      | `.gitmodules:1-11`; `ci.yml:246-260`; `docs/perf-baseline.md:187-193`; `tooling/perf/run.sh:18-19,148-150`                                             | Script + docs PR; test in a brand-new worktree with empty submodules.                                                                                    |
| AX-8  | Make agent tooling reproducible: commit `skills-lock.json` (remove `.gitignore:76` entry) or add `tooling/scripts/install-skills.sh` encoding the exact `npx skills add …` list from `AGENTS.md:301-310`; decide beads: either commit an exported `.beads` snapshot or delete `bd` instructions from `ROADMAP.md:3-5` and name GitHub Issues/PRs as the tracker.                                                                                                                                                                                                                                                                                                                                                   | Medium. Fresh agents currently lack "mandatory" skills (daisyui, `AGENTS.md:290`) with no repo signal. Modeled saving: skill-availability rediscovery per new environment (inputs: §7; no tracked lockfile exists).                                       | S      | `.gitignore:72-83,97-99`; `AGENTS.md:289-310`; `ROADMAP.md:3-5`                                                                                        | Owner picks lockfile vs install-script; either is a ≤3-file PR.                                                                                          |
| AX-9  | PR signal hygiene: extend `.github/PULL_REQUEST_TEMPLATE.md` with required fields — base SHA; on-main vs in-flight dependencies; exact verification commands + recorded tool versions (`bun --version`, node) + binary used if shim workaround needed; pre-existing failures observed; Actions run URL. Add one AGENTS.md line: bot checks are non-gating, `ci-status` is the gate (`ci.yml:665`). Add one-scope-per-PR guidance (rebase on main; do not merge sibling `integ-*` branches into feature PRs).                                                                                                                                                                                                       | Medium. Reviewers/agents stop mistaking green bots for green CI and stop opening mixed-scope stacked diffs. Modeled saving: one mis-triage round per affected PR (inputs: #350 bots green/Actions red; #344 mixed commit list; 6/18 DIRTY snapshot §9).   | XS     | `.github/PULL_REQUEST_TEMPLATE.md:1-32`; `ci.yml:661-665`; runbook `docs/runbooks/ci-gates-and-hermetic-builds.md:35-36`; §9 snapshot                  | Template-only PR; check next three swarm PRs fill the new fields.                                                                                        |
| AX-10 | De-noise the repo root: move `clawpatch-audit-report.md/.json` and `test-audit.md` (23,629 lines, tracked) to `docs/archive/` or untrack + gitignore (Biome already ignores them, `biome.json:25`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Low-medium. Every future grep/agent scan stops returning hundreds of irrelevant hits. Modeled saving: minutes per investigation (inputs: this audit's greps hit these files on most searches).                                                            | XS     | `git ls-files` (verified 2026-12-14); `biome.json:25`; line counts §9                                                                                  | `git mv` PR with no content changes; re-run a sample grep to confirm noise gone.                                                                         |
| AX-11 | Close the strictness honesty gap: triage the 4 known api findings named at `apps/api/tsconfig.json:10-15` and re-enable `noUnusedLocals/noUnusedParameters` (then `exactOptionalPropertyTypes`/`noUncheckedIndexedAccess` if feasible), or document the per-workspace strictness matrix in AGENTS.md replacing the blanket claim at `AGENTS.md:180-184`.                                                                                                                                                                                                                                                                                                                                                           | Medium-low. Agents stop writing to a stricter spec than CI enforces in api (or being surprised by root checks). Modeled saving: one review round per api-heavy PR (inputs: §4 divergence).                                                                | M      | `apps/api/tsconfig.json:8-17`; `tsconfig.json:10-19`; `AGENTS.md:180-184`                                                                              | Run `tsc --noUnusedLocals --noUnusedParameters` in `apps/api` and publish the finding list as the triage starting point.                                 |
| AX-12 | After #352 merges (Effect GA): sweep the beta-era references — `tooling/scripts/VERSIONS.md:50-54` hold note, `AGENTS.md:81-82` beta/fallback wording, remaining `effect/unstable/*` imports (17 files, §8/AX-3 table), and `ROADMAP.md:30` beta watch. If #352 stalls, keep this item as the decision record instead.                                                                                                                                                                                                                                                                                                                                                                                             | Low (once #352 lands). Prevents the next agent from re-deriving GA status. Modeled saving: one docs-rediscovery loop (inputs: #352 body already contains the full migration map).                                                                         | XS     | `tooling/scripts/VERSIONS.md:52`; PR #352 body (accessed 2026-12-14)                                                                                   | Docs-only PR keyed to #352's merge commit; grep `unstable/` returns zero hits outside `docs/archive`.                                                    |

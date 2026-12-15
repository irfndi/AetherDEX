# AGENTS.md — AetherDEX Agent Context

> **This is the single source of truth for agent context.**
> All other agent entry-point files (CLAUDE.md, GEMINI.md, .claude/AGENTS.md, etc.) MUST symlink to this file. If you find inconsistencies elsewhere, this file wins.

## Project Summary

**AetherDEX** is a non-custodial **autonomous concentrated-liquidity platform** on Uniswap V4 (v3+v4 LP tooling: visual ranges, single-sided zaps, one-click rebalance, and **V4-native TP/SL** via the `AetherHook` oracle — _G2.5 contract substrate landed; keeper read path + staleness (#323) landed in #353; exposure sizing (#324) remains_), **targeting the Cloudflare stack** (**pre-deployment** — deployment bindings are placeholders; the first deployment is validated on **Sepolia** in Phase 0). **Robinhood-Chain-first**, multi-chain (Ethereum + L2s). (Re-positioned from "lean spot DEX" on 2026-07-22 per the exploration plan — PR #301.)

- **Frontend** (`apps/web/`): Vite + React 19 + TanStack Router + Wagmi + DaisyUI
- **Backend** (`apps/api/`): Cloudflare Workers + Hono + Effect TS + D1/R2/KV/DO
- **Contracts** (`packages/contracts/`): Solidity hooks on Uniswap V4-core + Foundry

## Product Scope (Locked)

**AUTONOMOUS CONCENTRATED-LIQUIDITY PLATFORM (Alpine-style)** — the locked direction decided 2026-07-22 (supersedes "lean spot DEX"):

- **Core:** Uniswap v3 + v4 LP automation — spot swap, visual range ("mountain") selection, **single-sided deposits (zap)**, **one-click rebalance** (close → collect → re-mint), pool creation, PnL & history, real-time charts, token search, wallet connect (SIWE), slippage/MEV protection.
- **Differentiator:** **V4-native TP/SL + auto-recenter** — _planned (Phase 2)_. `AetherHook` records a 1024-slot **observation buffer** (the substrate Alps.farm says v4 lacks), and the **Phase-0 G2.5 contract substrate has landed**: it reads the terminal spot tick via `poolManager.getSlot0` (`packages/contracts/src/hook/AetherHook.sol:209`) and accumulates the time-weighted `tickCumulative` (`AetherHook.sol:369`), covered by the G2.5 suite in `packages/contracts/test/unit/AetherHookTwap.t.sol`. The keeper read path + staleness policy (#323) has landed in #353 (freshness guard in `apps/api/src/workers/queue-handler.ts`); exposure sizing (#324) remains open. A TP/SL web panel exists (#368, gated on `VITE_TPSL_ADDRESS`); auto-recenter execution is not implemented yet (`apps/api/src/services/auto-recenter.service.ts:146`).
- **Custody:** **Non-custodial aggregator.** Users keep their position NFTs; we build/sign txs in-browser + run an off-chain keeper + index data. **No ERC4626 vault.**
- **Automation:** **Off-chain keeper** on Cloudflare Workers (Cron + Queues). Principle: **mutable policy off-chain, immutable safety invariants on-chain** — strategy changes never need a redeploy.
- **Chains:** **Robinhood Chain first** (beachhead), then Ethereum + L2s.
- **Revenue:** flat **0.1% protocol fee → treasury multisig** — the _locked rate_, already **immutable in the contract code** (`PROTOCOL_FEE_BPS = 10` constant and immutable `treasury` in `AetherRouter.sol:31,89` and `AetherV3ZapExecutor.sol:65`; no fee setter exists in the router or zap executor). Nothing is deployed yet, so the first deployment bakes these values in. **No native token for now** (zero capital outlay; token deferred).
- **Data:** PnL/history **D1-indexed, server-side via Workers.** The schema must be **chain-qualified** (composite keys carry `chain_id`) **before a second chain is indexed** — token addresses / deterministic V4 pool-ids / tx hashes collide across chains, so multi-chain ingest needs `chain_id` in keys + filters (or a DB per chain).
- **API contract:** shared Effect Schema (`packages/shared/src/schema.ts`) decoded by the `decode*` helpers; the **`@effect/rpc`** contract (`packages/shared/src/rpc.ts`, one `listPools` RPC) is contract-only for now and the live transport is REST (Hono routes via the hand-rolled bridge in `apps/api/src/lib/effect-bridge.ts`). See `docs/research/next-steps.md` A1.
- **Frontend:** full **TanStack Suite** (Router + Query over REST + Form + Table + Virtual as needed), all at latest.

**DROPPED** (do NOT re-introduce):

- Limit orders
- Buy crypto (no fiat)
- Cross-chain UIs
- Vaults (AetherVault system)
- Escrow (Escrow.vy)
- Perpetuals / Perps
- Launchpad / token launches
- Lending markets
- Staking UI
- Bridge UIs
- Custom token lists (use Uniswap default list)
- Standalone analytics pages (link to DexScreener)
- Governance dashboards
- Vyper contracts (Solidity-only now)
- In-house Go backend (replaced by Workers)
- PostgreSQL (replaced by D1)
- Redis (replaced by KV/DO)
- Docker (replaced by Cloudflare)
- Next.js (replaced by Vite)
- Oxlint (replaced by Biome)
- npm/pnpm (replaced by Bun)
- ESLint (replaced by Biome)
- ERC4626 custodial vault / position baskets (rejected — non-custodial aggregator instead)
- Native token / buyback-burn (deferred — flat 0.1% fee to treasury for now)
- TanStack Start — SSR meta-framework (conflicts with our Vite SPA + separate Workers API)

## Tech Stack (Latest, 2026-06-30)

### Runtime

- **Bun**: canary (`bun --canary`; recorded pin line **1.5.x**, CI-gated in `.github/actions/setup/action.yml`) — `packageManager: bun@canary` selects the floating canary dist-tag (not an exact pin); record the resolved `bun --version` in tooling/scripts/VERSIONS.md. CI installs canary via `.github/actions/setup` (oven-sh/setup-bun, `bun-version: canary`). Local loops accept bun >=1.4.0 (`engines`); PATH may resolve `bun` to a shim that rejects `bun@canary`, so prefer the real binary (`~/.bun/bin/bun`) — see `docs/runbooks/agent-golden-path.md`.
- **TypeScript** (**installed**): **7.0.2 stable (native Go compiler — 8–12× faster builds)** via the standard `typescript@^7.0.2` package (`tsc`). The pre-migration `typescript@7.0.1-rc` + `@typescript/native-preview`/`tsgo` toolchain is superseded and not installed; nightlies ship as `typescript@next`.
- **TS 7 config rules**: `rootDir` defaults to `./` (set explicitly per workspace), `types` defaults to `[]` (list needed `@types` explicitly), `baseUrl` removed (relative `paths`), `esModuleInterop`/`allowSyntheticDefaultImports` must stay `true`.
- **Node**: 24+

### Frontend (`apps/web/`)

- Vite + React 19
- **TanStack Suite (leverage the full suite at latest — not just Query):**
  - **TanStack Router** — file-based, type-safe routing (in use).
  - **TanStack Query** — server state over the REST API (the `@effect/rpc` contract in `packages/shared/src/rpc.ts` is contract-only for now; responses decode via the shared-schema `decode*` helpers).
  - **TanStack Form** — swap / range / TP-SL / slippage forms + validation (adopt where the UI needs it).
  - **TanStack Table** — pools, positions, PnL/history tables (sort/filter/paginate).
  - **TanStack Virtual** — virtualize long pool/transaction lists.
- Wagmi v3 + Viem v2 (plain wagmi config in `apps/web/src/wagmi.tsx`: injected connector, plus WalletConnect only when `VITE_REOWN_PROJECT_ID` is set; no AppKit dependency)
- DaisyUI 5 (**Tailwind 4**) — theme: `aetherdex` (dark) + `light`
- Lucide icons
- Vitest + Playwright for tests
- Biome for lint/format
- **Dependency policy: latest, always** — every dep at the latest available; new deps added at latest.

### Backend (`apps/api/`)

- Cloudflare Workers (compatibility_date: 2026-06-29)
- Hono 5 (`^5.0.2` in `apps/api/package.json`) + **Effect TS v4 GA (`4.2.1`, deliberate single-version pin)** — business logic, DI via `Layer`, typed errors (`Data.TaggedError`), structured concurrency
- **Effect v4 rules**: single shared version across all `@effect/*` (`effect@4.2.1` + `@effect/sql-d1@4.2.1` + `@effect/vitest@4.2.1`, …); `@effect/platform`/`@effect/rpc` consolidated into core `effect`; `Effect.Service` → `Context.Service` with explicit `Layer.effect(this, this.make)`; `Effect.catchAll` → `Effect.catch`; Yieldables need `.asEffect()`; `sql`/`rpc` imports are `effect/sql` / `effect/rpc` (GA dropped the `effect/unstable/*` segment).
- @effect/sql-d1 (D1 queries)
- Hand-rolled Hono+Effect bridge in `apps/api/src/lib/effect-bridge.ts` (`runEffect` runs fully-provided Effect programs; the npm package `@hono/effect` does not exist — registry 404, see `effect-bridge.ts:4-8`) — **all HTTP routes go through Effect services** (no raw `c.env.DB.prepare()`)
- **@effect/rpc** — contract-only for now (`packages/shared/src/rpc.ts`: one `listPools` RPC, no server/client wired). Live transport is REST: Hono routes run Effect services via `apps/api/src/lib/effect-bridge.ts`, and the web decodes responses with the shared-schema `decode*` helpers.
- SIWE (Sign-In with Ethereum) for auth — unscoped `siwe@^3.0.0` is frozen at 3.0.0 (`apps/api/package.json`); scoped `@signinwithethereum/siwe` (ERC-1271 `verify`) is the upgrade path, tracked in `docs/lib-audit-api-hono-siwe.md` action 2
- Viem + **@uniswap/v3-sdk / @uniswap/v4-sdk** for on-chain reads + correct CL tick math (quotes/zaps/rebalance)
- **Off-chain keeper** (Cron + Queues) for TP/SL + auto-recenter — mutable policy off-chain
- @cloudflare/vitest-plugin (`cloudflareTest` in `apps/api/vitest.config.ts`) for tests; the api suite runs with `isolate: false` and `test/setup.ts` wipes D1/KV/R2/DO state before each file (see the comment at `vitest.config.ts:50-57`)
- Biome for lint/format

### Smart Contracts (`packages/contracts/`)

- Foundry (forge, cast, anvil)
- Solidity 0.8.36 (no Vyper)
- Uniswap V4-core (vendored at lib/v4-core)
- OpenZeppelin Contracts v5
- forge coverage target: >90%
- Slither + Echidna for static analysis + fuzzing

### Data Layer (Cloudflare-native)

- **D1** (SQLite) for hot data: active pools, orders, users, positions
- **R2** for trade history archives (jsonl.gz per month)
- **Workers KV** for hot cache: prices, sessions, pool metadata
- **Durable Objects** for WebSocket state + per-pair order book
- **Queues + Cron** for background work
- NO Postgres, NO Redis, NO Hyperdrive (Cloudflare-native only)

## Architecture Overview

```
┌─────────────────────────────────────────────────┐
│                  Cloudflare Edge                  │
│                                                   │
│  ┌─────────┐  ┌──────────┐  ┌────────────────┐  │
│  │ Pages   │  │ Workers  │  │  DO WebSocket  │  │
│  │ (web)   │──│ (api)    │──│  (live data)   │  │
│  └────┬────┘  └────┬─────┘  └────────────────┘  │
│       │            │                              │
│  ┌────┴────┐  ┌────┴─────┐  ┌────────────────┐  │
│  │  D1     │  │   KV     │  │  Durable Obj   │  │
│  │ (pools, │  │ (prices, │  │  (order book,  │  │
│  │  users) │  │  cache)  │  │   WebSocket)   │  │
│  └─────────┘  └──────────┘  └────────────────┘  │
│                                                   │
│  ┌─────────┐  ┌──────────┐                       │
│  │  R2     │  │  Queues  │                       │
│  │ (trade  │  │ (jobs,   │                       │
│  │ history)│  │  settle) │                       │
│  └─────────┘  └──────────┘                       │
└─────────────────────────────────────────────────┘
```

## Commands

### Root

```bash
bun install              # Install workspace deps (or: bun run bootstrap, see below)
bun run bootstrap        # toolchain + submodule + install + route-tree codegen check/fix
bun run env:check        # verify-only version of bootstrap (changes nothing)
bun run stack:dev        # apply local D1 migrations, then web :3000 + api :8080
bun run check:fast       # root+shared+web typecheck + biome (api typecheck excluded)
bun run test:fast        # shared + web vitest suites (api suite excluded)
bun run verify           # full typecheck + lint (CI quality gate minus check:static, currently red on main)
bun run typecheck        # tsc --noEmit (TypeScript 7 native compiler), all workspaces
bun run lint             # biome check --error-on-warnings .
bun run format           # biome format . (check only at root; format:fix writes)
bun run test             # vitest run (all workspaces) + forge test
bun run test:coverage    # Coverage for all workspaces
```

Scoped loops: run the workspace typecheck for the workspace you touched
(`bun run --filter @aetherdex/web typecheck` runs `tsr generate` first;
`bun run --filter @aetherdex/api typecheck` runs `wrangler types` first and
rewrites `apps/api/worker-configuration.d.ts`, so check that diff before
committing) and single test files from the workspace directory, for example
`cd apps/api && ./node_modules/.bin/vitest run test/<file>.test.ts`. The full path, the
seeded-local-stack caveats, and the PATH-shim caveat are in
`docs/runbooks/agent-golden-path.md`. Robinhood Chain (4663) config: set
`CHAIN_ID=4663` / `SUPPORTED_CHAIN_IDS` and `ROBINHOOD_RPC_URL` per
`.env.example` and `docs/runbooks/robinhood-chain.md`.

### Frontend (`apps/web/`)

```bash
bun run web:dev          # Vite dev server (port 3000)
bun run web:build        # Production build (dist/)
bun run web:deploy       # wrangler pages deploy
```

### Backend (`apps/api/`)

```bash
bun run api:dev          # wrangler dev (port 8080)
bun run api:deploy       # wrangler deploy
bun run --filter @aetherdex/api deploy:staging     # staging env (no root alias)
bun run --filter @aetherdex/api deploy:production  # production env (no root alias)
```

### Contracts (`packages/contracts/`)

```bash
bun run contracts:build
bun run contracts:test
bun run contracts:coverage
bun run contracts:deploy:sepolia
```

## Conventions

### Code Style (Biome enforced)

- 2 spaces indent, LF line endings
- 120 char line width
- Double quotes for strings
- No semicolons (`semicolons: "asNeeded"`)
- Trailing commas everywhere
- Arrow parens always
- Organize imports enabled
- `import type` for type-only imports

### TypeScript

- Strict mode (strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes)
- ES2025 target, bundler moduleResolution
- @effect/* for backend logic (services, layers, error handling)
- viem/wagmi for on-chain reads/writes on frontend

### Git

- Conventional commits (feat:, fix:, chore:, ci:, docs:)
- Atomic commits
- No push without explicit request
- Husky pre-commit (planned)

### Testing

- Vitest for unit tests
- Playwright for E2E
- Coverage thresholds: 70% backend, 70% frontend, 90% contracts
- TDD: RED → GREEN → SURFACE for every behavior change
- Manual QA: real browser/curl/tmux before claiming "done"

### Dependencies

- Prefer Bun canary + TypeScript 7 native `tsc` over Node + tsc
- **Use the latest available version of every dependency** (no pinning to old versions); **any newly added dependency starts at latest.**
- Deliberate, owner-flagged exceptions: Effect pinned to the chosen v4 build.
- **Dependency automation = Renovate** (open-source, free; self-hosted via `renovatebot/github-action` + `renovate.json` grouping by lockfile). Replaces Dependabot for npm/bun + github-actions — Dependabot's per-app npm updates caused conflicting PR storms against the single root `bun.lock`.

### CI/CD

- CI is **green-gated on `main`** (Workstream C landed in #303, hardened in #330): `ci-status` in `.github/workflows/ci.yml` `needs` every gating job — including `actionlint` and `echidna` (`ci.yml:665`) — and fails closed: only `success`/`skipped` pass, `cancelled` fails (re-run, do not merge unverified; `ci.yml:691-693`). No failure masks: `continue-on-error: true` is banned by a grep gate in the `quality` job (`ci.yml:175-179`). Coverage thresholds are enforced (70% backend / 70% frontend / 90% contracts).
- **Security hardening is live in CI:** Slither 0.11.6 runs in the `contracts` job gated on high/medium (`slither . --fail-medium`, `ci.yml:356-362`); the Echidna job is in `ci-status` and fails on a broken invariant when a harness exists under `packages/contracts/test/echidna/` (transparent skip — never a fake pass — when absent, `ci.yml:579-585`); third-party actions are SHA-pinned and jobs carry least-privilege `permissions`. Runbook: `docs/runbooks/ci-gates-and-hermetic-builds.md`.
- E2E (Playwright) + Cloudflare Pages preview-deploy are wired into CI early; test types + coverage breadth expand across later phases.
- Dependency automation via Renovate (see Dependencies above).

## Architectural Decisions

### Why Cloudflare-first?

- Single platform for compute (Workers), storage (D1/R2/KV/DO), edge (Pages)
- Edge-replicated D1 for <5ms reads globally
- Workers free tier: 100K req/day, 10ms CPU
- Workers paid: 30ms CPU, $0.30/M requests
- Containers GA for heavy compute (not needed for lean spot DEX)

### Why Effect TS?

- Type-safe error handling (`Effect.gen`, `catchTag`)
- Dependency injection via `Layer`
- Structured concurrency for background work
- Plays well with Hono via the hand-rolled bridge in `apps/api/src/lib/effect-bridge.ts` (no `@hono/effect` package exists)
- Workers-compatible patterns via `effect-cf`

### Why a non-custodial aggregator + off-chain keeper?

- Users keep their Uniswap position NFTs; we never hold funds → smallest audit surface + strongest trust (matches Alps.farm's production model).
- No ERC4626 share/NAV accounting, no custody risk, no vault math → far simpler than the custodial-vault approach.
- **Mutable policy off-chain (Workers Cron/Queue), immutable safety invariants on-chain (contracts):** strategy changes iterate without a redeploy; fund-safety (owner-only proceeds, slippage caps, TWAP-guarded triggers) lives in audited, immutable contracts.
- The `AetherHook` **TWAP oracle is the v4 differentiator**: its G2.5 contract substrate has landed (terminal spot tick time-weighted on-chain, `AetherHook.sol:209,369`) and the keeper read path + staleness guard (#323) landed in #353; exposure sizing (#324) is the remaining off-chain work. Auto-recenter execution is still not implemented. This is exactly the substrate Alps.farm says v4 lacks.

### Why Robinhood-Chain-first, then Ethereum + L2s?

- Robinhood Chain launched 2026-07 with Uniswap as its primary AMM; first-mover LP tooling captures new liquidity + volume before competitors.
- The Uniswap v3+v4 stack is chain-agnostic (same SDK + contract pattern), so this is go-to-market sequencing, not lock-in.

### Why a flat 0.1% fee to treasury (no token) for now?

- Zero capital outlay: users pay fees on their own txs; we never fund a token launch, seed liquidity, or execute buybacks.
- Robust + secure: a **locked** 0.1% on-chain fee rate (made **immutable** by removing the admin setter + redeploying in Phase 4) + treasury multisig; no market ops, no buyback logic, no securities exposure.
- A token + buyback-burn is a future option once there is traction and capital appetite.

### Why Uniswap V4 directly (not custom Vyper pool)?

- Less code = less audit surface
- V4 hooks provide extensibility without forking the AMM
- Battle-tested concentrated liquidity math
- Ecosystem compatibility

### Why no Perps / Lending / Launchpad in v1?

- User picked "Lean spot DEX" scope
- Each addition multiplies scope by 2-5x
- Perps: needs oracle + liquidation engine + funding rate
- Lending: needs collateral management + interest rate model
- Launchpad: needs token creation + bonding curve + graduation logic
- Focus = ship usable spot DEX first

### Why drop Go + Postgres + Redis?

- Workers cannot run Go (V8 isolates only)
- Postgres + Redis require containers (extra cost, latency)
- D1 + KV + DO cover same use cases with edge benefits
- Single language (TypeScript) across stack = simpler ops

## Current State

### Done (Wave 1)

- T1: Nuclear reset (preserve contracts as `.archive-contracts-2026/`, wipe rest)
- T2: Monorepo scaffold (apps/web, apps/api, packages/contracts, root tooling)
- T3: Install deps (Bun 1.4.0-canary, TS 7.0.1-rc, tsgo, Biome 1.9.4, Vitest 4.1.9) — historical snapshot; current toolchain versions are in root package.json / bun.lock (TS ^7.0.2, Biome ^2.6.11, Vitest ^5.1.2)
- T4: CI/CD (GitHub Actions: contracts, backend, frontend, ci-status + CodeQL + Dependabot)

### In Progress (Wave 2)

- T5: Foundry contracts scaffold (V4-core + OZ v5)
- T10: Workers API scaffold (Hono + Effect + D1/R2/KV/DO/Queues)
- T20: Vite frontend scaffold (React 19 + TanStack Router + DaisyUI + Wagmi)

### Re-prioritized (exploration plan, PR #301, 2026-07-22)

- The Wave 3+ backlog below is **re-framed** around the autonomous-LP pivot. Active tracks:
  - **Phase 0** — foundation: wire WebSocket Durable Objects, real V4 tick-math quotes, route HTTP through Effect services, deploy bindings.
  - **Workstream P (parallel)** — **P1 toolchain**: Bun canary + TypeScript 7 stable (`tsc`) + all-latest deps + `@uniswap/v3-sdk`+`v4-sdk` + full TanStack Suite at latest on web; **P2 Effect v4**: single-version `@effect/*` upgrade, `Context.Service` migration, HTTP-via-Effect, `@effect/rpc` end-to-end, new services (quote/indexer/keeper) on Effect v4.
  - Then Phase 1 (CL UX — TanStack Form/Table/Virtual) → Phase 2 (V4-native TP/SL + keeper) → Phase 3 (alerts/playground/indexer/MEV) → Phase 4 (monetization). See `docs/exploration/alps-farm-refactor-plan.md`.

### Planned (Wave 3+, original)

- Wave 3 (10 parallel tasks): V4 hook, Router+Factory, D1 schema, R2/KV/DO services, Effect service layer, Queue/Cron, TanStack Router setup, DaisyUI+Layout
- Wave 4 (7 parallel): Contract tests, SIWE auth, Quote/Swap endpoints, Pool/Liquidity endpoints, Wagmi+Reown, Charts, Token search
- Wave 5 (3 tasks): Slither/Echidna, Swap page, Liquidity page
- Wave 6 (3 tasks): E2E + Visual QA, Testnet deploy, Monitoring

## Reference Materials

### Skills (user-installed)

- `daisyui` — Tailwind component library (mandatory)
- `frontend-design` — frontend design polish
- `web-perf` — Core Web Vitals optimization
- `seo` — metadata, structured data
- `wrangler` — Cloudflare Workers CLI
- `cloudflare` — comprehensive CF platform guide
- `durable-objects` — DO patterns
- `workers-best-practices` — production Workers
- `agents-sdk` — Cloudflare Agents SDK (for chat/AI features later)
- `ccxt-typescript` — CEX price feed integration (future)

### Skills (just-installed via npx skills add)

- `uniswap/uniswap-ai@swap-integration` — DEX swap UI patterns
- `uniswap/uniswap-ai@v4-hook-generator` — V4 hook architecture
- `uniswap/uniswap-ai@v4-security-foundations` — V4 security
- `uniswap/uniswap-ai@v4-sdk-integration` — V4 SDK
- `uniswap/uniswap-ai@viem-integration` — Viem patterns
- `wevm/wagmi@wagmi-development` — Wagmi v3 official
- `patricio0312rev/skills@framer-motion-animator` — UI motion
- `obra/superpowers@verification-before-completion` — QA gate
- `secondsky/claude-skills@tanstack-router` — type-safe routing

### Archived Code (for reference, do not modify)

- `.archive-contracts-2026/` — old Foundry project (with v4-core, OZ v4, AetherPool.vy, etc.)

## Anti-Patterns (Avoid)

### From the old codebase (do NOT recreate)

- AI slop: animate-float on every page, glow-pulse, triple-radial-gradient body
- Identical glass-card treatment everywhere
- Dead Next.js code mixed with Vite
- `"use client"` directives in non-Next.js code
- Hardcoded test bypasses in production contracts (`if x == 1001: assert False`)
- `forge-std/console.sol` imports in production contracts
- Unwired hooks, unused repos, scaffolding with no implementation
- Empty placeholder directories (database/, handlers/, middleware/, services/, utils/)
- Duplicate `lib/utils.ts` and conflicting `Token` interfaces
- 0x000...000 router addresses, hardcoded "0.0" balances
- console.log() as the only implementation for a button
- Documentation that doesn't match code (Next.js refs in Vite project, etc.)

### General principles

- TDD: test first, watch fail, watch pass, exercise surface
- Manual QA: real browser/curl/tmux, not just `lsp_diagnostics`
- Evidence-based completion: artifacts captured, no "should work"
- Cleanup as you go: no temp files, no orphan TODOs
- One wave at a time: don't skip plan waves without explicit override

## Security

> CI hardening (Slither/Echidna gates in `ci-status`) is **live on `main`** — see CI/CD above and `docs/runbooks/ci-gates-and-hermetic-builds.md`. Items marked **(target)** below are remaining phased work (Phase 3 MEV / rate-limit / circuit-breaker).

- Test coverage >90% for contracts (Slither gated in CI + Echidna in `ci-status` — live; see CI/CD above)
- Test coverage >70% for backend (Vitest with @cloudflare/vitest-plugin)
- Test coverage >70% for frontend (Vitest + Playwright)
- SIWE auth (Sign-In with Ethereum), no passwords — unscoped `siwe@3.0.0` frozen; scoped `@signinwithethereum/siwe` ERC-1271 verify is the upgrade path (`docs/lib-audit-api-hono-siwe.md` action 2)
- Nonce in Workers KV with 5-minute TTL
- Security headers via Hono middleware (CSP, HSTS, X-Frame-Options)
- Rate limiting on /swap endpoints — **Phase 3 target** (not yet implemented; see plan gap #5)
- Circuit breaker for high-value operations — **Phase 3 target** (not yet implemented; see plan gap #5)
- Audit required before mainnet deployment (post-testnet validation)

## Pre-mainnet Checklist

- [ ] Testnet deployment validated end-to-end
- [ ] Slither: 0 high/medium findings
- [ ] Echidna: fuzz tests pass on all invariants
- [ ] Forge coverage >90%
- [ ] Backend coverage >70%
- [ ] Frontend coverage >70%
- [ ] E2E: all critical user flows pass on testnet
- [ ] Manual QA: real wallet connection, real swap, real liquidity provision
- [ ] External audit completed and findings addressed
- [ ] Bug bounty program launched
- [ ] Monitoring + alerting operational
- [ ] Incident response plan documented

# AetherDEX

A non-custodial autonomous concentrated-liquidity platform on Uniswap v3 and v4: visual-range ("mountain") LP selection, single-sided zaps, one-click rebalance, and V4-native TP/SL. Robinhood Chain first (chain id 4663, testnet 46630), then Ethereum and L2s. The app runs on the Cloudflare stack (Workers, D1, R2, KV, Durable Objects, Queues, Pages) and is **pre-deployment**: the Robinhood chain configuration has landed, but production contract addresses, RPC URLs, and the treasury value in `apps/api/wrangler.jsonc` are still empty. Nothing is charging real fees yet. See `docs/research/next-steps.md` for the go-live blockers.

Status of the automation pieces, so the docs do not overclaim:

- TP/SL: the `AetherHook` TWAP substrate and the keeper read path with a staleness guard (#323, landed in #353) are in code. The web TP/SL panel exists (#368) and is gated on `VITE_TPSL_ADDRESS`. Keeper exposure sizing (#324) remains open, and keeper submission is evaluation-only by default.
- Auto-recenter: the web shows an explicit unavailable card. Execution is not implemented yet (`apps/api/src/services/auto-recenter.service.ts`).

## Architecture

- **Frontend** (`apps/web/`): Vite + React 19 + TanStack Suite (Router, Query, Form, Table, Virtual) + plain wagmi v3 (injected connector, plus WalletConnect only when `VITE_REOWN_PROJECT_ID` is set) + DaisyUI 5 on Tailwind 4.
- **Backend** (`apps/api/`): Cloudflare Workers + Hono 5 + Effect TS (`effect@4.2.1`, a deliberate single-version pin across all `@effect/*` packages) + D1/R2/KV/Durable Objects/Queues. HTTP routes run Effect services through the hand-rolled bridge in `apps/api/src/lib/effect-bridge.ts`.
- **Contracts** (`packages/contracts/`): Solidity hooks and routers on Uniswap V4-core, built with Foundry.
- **API contract:** shared Effect Schemas in `packages/shared/src/schema.ts`, decoded by the `decode*` helpers. The `@effect/rpc` contract (`packages/shared/src/rpc.ts`) currently defines one `listPools` RPC and is contract-only; the live transport is REST.

The protocol fee is a flat 0.1% to a treasury. In the contract code the rate is a constant (`PROTOCOL_FEE_BPS = 10`) and the treasury is immutable, with no fee setter in the router or zap executor. Because nothing is deployed yet, the first deployment is what bakes those values in.

## Stack

- Bun canary (recorded pin line 1.5.x, gated in CI; local loops accept bun >=1.4.0) + Node >=24
- TypeScript 7.0.2 (native `tsc`)
- Biome for lint and format, Vitest for unit tests, Playwright for E2E
- Cloudflare: Workers, D1, R2, KV, Durable Objects, Queues, Pages

## Quick Start

Prerequisites: Node >=24 and Bun. On machines where `bun` resolves to a shim (for example a vite-plus `vp` shim) that rejects this repo's `packageManager: bun@canary`, use the real bun binary (`~/.bun/bin/bun`) first on PATH. The golden-path runbook explains this and the full loop: [`docs/runbooks/agent-golden-path.md`](docs/runbooks/agent-golden-path.md).

```bash
bun run bootstrap    # toolchain check, contracts submodules, install, route-tree codegen
bun run stack:dev    # local D1 migrations, then API on :8080 and web on :3000
```

Then open http://localhost:3000 (web) and http://localhost:8080 (API).

Environment variables: copy the root [`.env.example`](.env.example) for API/Robinhood settings (Robinhood mainnet is chain 4663; set `CHAIN_ID`, `SUPPORTED_CHAIN_IDS`, and `ROBINHOOD_RPC_URL`, preferring an Alchemy endpoint over the rate-limited public RPC; see [`docs/runbooks/robinhood-chain.md`](docs/runbooks/robinhood-chain.md)). Web build-time variables live in [`apps/web/.env.example`](apps/web/.env.example). Production web builds fail without `VITE_API_URL` by design, for example:

```bash
VITE_API_URL=http://localhost:8080/api/v1 bun run web:build
```

Local-stack caveat: `stack:dev` applies the committed D1 migrations locally, which seed tokens but no pools, and the seeded tokens land on `chain_id=1` while the local API defaults to Sepolia (`CHAIN_ID=11155111`). A fresh local stack therefore serves an empty pool list and real quotes can fail until seeded or deployed data exists. The playground falls back to bundled sample pools. Details: [`docs/qa/product-smoke.md`](docs/qa/product-smoke.md) (B6).

## Workspace Commands

```bash
# Dev servers
bun run stack:dev        # local D1 migrations + all dev servers (web :3000, api :8080)
bun run dev              # all dev servers, no migrations
bun run web:dev          # Vite only (port 3000)
bun run api:dev          # wrangler dev only (port 8080)

# Fast local loop (see the golden-path runbook for exactly what each excludes)
bun run env:check        # verify the environment, change nothing
bun run check:fast       # root + shared + web typecheck, plus biome (api typecheck excluded)
bun run test:fast        # shared + web vitest suites (api suite excluded)
bun run verify           # full typecheck + lint

# Full gates
bun run typecheck        # every workspace (web runs tsr generate, api runs wrangler types)
bun run lint             # biome check --error-on-warnings .
bun run format           # check only at root (bun run format:fix writes)
bun run test             # all vitest projects + forge contracts test
bun run test:coverage    # coverage for all workspaces
bun run check:static     # import-boundary / illegal-state / dead-export gates (see runbook note)

# Web
bun run web:build        # tsr generate + tsc + vite build (needs VITE_API_URL, see above)
bun run web:deploy       # wrangler pages deploy

# API (staging/production deploys are workspace scripts, there is no root alias)
bun run api:deploy
bun run --filter @aetherdex/api deploy:staging
bun run --filter @aetherdex/api deploy:production

# Contracts (needs Foundry and the submodules bootstrap initializes)
bun run contracts:build
bun run contracts:test
bun run contracts:coverage
bun run contracts:deploy:sepolia
```

Scoped single-workspace and single-test-file loops are documented in the golden-path runbook.

## CI gates

CI is green-gated on `main`: the `ci-status` job needs every gating job and fails closed on `cancelled`. Skipped jobs report as success, so a green docs-only PR may have run almost nothing; bot checks (Socket, GitGuardian, review bots) are not part of the gate. Slither runs gated on high/medium findings, and the Echidna job transparently skips while no harness exists. Runbook: [`docs/runbooks/ci-gates-and-hermetic-builds.md`](docs/runbooks/ci-gates-and-hermetic-builds.md). One known pre-existing failure at the time of writing: `bun run check:static` reports findings beyond its baseline on `main`, which is why `bun run verify` (typecheck + lint) does not include it yet. See the golden-path runbook.

## Where things live

- Agent and developer golden path: [`docs/runbooks/agent-golden-path.md`](docs/runbooks/agent-golden-path.md)
- Research (product, UX, agent experience, go-live gaps): [`docs/research/`](docs/research/)
- Runbooks: [`docs/runbooks/`](docs/runbooks/) (Robinhood chain, CI gates, keeper replay, logging conventions)
- Product smoke verdicts: [`docs/qa/product-smoke.md`](docs/qa/product-smoke.md)
- Full agent context and locked scope: [`AGENTS.md`](AGENTS.md)

## Dependency automation (Renovate)

Renovate (`.github/workflows/renovate.yml` + `renovate.json`) owns dependency updates for npm/bun packages and GitHub Actions. The workflow authenticates with a fine-grained PAT stored as `RENOVATE_TOKEN`, scoped to this repository with:

- **Contents: read and write**: update dependency files and lockfiles
- **Pull requests: read and write**: open and manage update PRs
- **Workflows: read and write**: required because the `github-actions` manager rewrites `.github/workflows/*.yml`; without it, action SHA bumps silently fail to open PRs

## Scope

Autonomous concentrated-liquidity platform, non-custodial: spot swap, visual-range concentrated liquidity, single-sided zaps, one-click rebalance (intent-only in the web UI today), pool creation (intent-only today), token search, charts, wallet connect (SIWE), and slippage/MEV protection. Pending, in order: keeper exposure sizing (#324), auto-recenter execution, and the deployment/audit work listed in `docs/research/next-steps.md`. See `AGENTS.md` for the locked scope and the dropped-features list.

# Local demo stack (seeded D1, API, web)

A fresh local stack has no market to show: migrations seed no pools, the
`0002_seed_data.sql` tokens land on `chain_id=1` while the local API serves
`CHAIN_ID=11155111`, so `GET /pools` returns `{"pools":[],"count":0}` and
quotes fail with a typed `404 no_pool` (`docs/qa/product-smoke.md`, blocker
B6). This runbook documents the deterministic demo seed that fixes that:
`apps/api/scripts/demo-seed.ts` generates idempotent upsert SQL for tokens,
pools, prices, sample positions/events/swaps, pool observations, and pending
TP/SL orders, consistent with migrations `0001`..`0012`.

Demo data only. Nothing here is deployed, funded, or submitted on-chain.
Seeded users are the public Hardhat/Anvil test accounts 0 and 1.

## Prerequisites

- Bun (record `bun --version`; see `tooling/scripts/VERSIONS.md`) and
  Node >= 24 from `engines` in `apps/api/package.json`.
- On machines where `bun` resolves to a shim that rejects
  `packageManager: bun@canary`, use the real binary
  (`~/.bun/bin/bun`) and run workspace tools via `./node_modules/.bin/*`
  with a clean `PATH` (`/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`).

## 1. Install and migrate local D1

```bash
bun install --frozen-lockfile
cd apps/api
bun run d1:migrate:local   # wrangler d1 migrations apply aetherdex-main --local
```

## 2. Configure local API vars (once)

```bash
cp .env.example .dev.vars  # from apps/api; .dev.vars is gitignored
```

`.env.example` sets `CHAIN_ID=11155111`, aligns SIWE to
`localhost`/`http://localhost:3000` (the `wrangler.jsonc` defaults target the
production domain and cannot verify localhost sign-ins), and provides
**placeholder** `ROUTER_ADDRESS` / `FACTORY_ADDRESS` values. The placeholders
exist only because the `/quote` and `/build` routes refuse requests while
those vars are empty; the local quote path never calls them. Calldata built
against them must never be submitted. Never put a funded keeper key in
`.dev.vars`.

## 3. Seed demo data (idempotent)

```bash
bun run demo:seed        # Sepolia (11155111) rows, applied to local D1
bun run demo:seed:both   # Sepolia + Robinhood (4663) mirror rows
bun run demo:seed:sql    # print the generated SQL instead of applying it
```

Equivalent explicit form from `apps/api`:
`bun scripts/demo-seed.ts --chains both` (also `--file-only` to only write
`.wrangler/demo-seed.sql`). Re-running converges to the same rows: upserts
are keyed on stable natural keys (plus fixed demo ids `91001+` for
positions). What gets inserted per chain: 3 tokens (WETH, USDC, UNI with
static USD prices 3000/1/12), 3 active hookless V4 pools
(USDC/WETH fee 500 and 3000, UNI/WETH fee 3000) with
`sqrtPriceX96`/`current_tick` derived from those prices via TickMath and
pool ids derived as in `@uniswap/v4-sdk` `Pool.getPoolId`, 2 demo users
(chain-agnostic, inserted once), 2 V4 positions, 3 liquidity events,
2 swap transactions, 6 pool observations, and 2 pending TP/SL orders
(TP +953-tick-equivalent up-move and SL down-move on the fee-500 pool,
deadline 2030-01-01, numeric demo onchain ids `9000001`/`9000002`).

Remote staging is possible but deliberately inconvenient:

```bash
bun scripts/demo-seed.ts --remote --env staging --confirm-remote-seed
```

Remote without `--confirm-remote-seed` is refused, as are
`--env production` and any production database name. There is no package
script for the remote form.

## 4. Run the API and web

```bash
# terminal 1 (apps/api, port 8080)
bun run dev

# terminal 2 (repo root, port 3000). VITE_API_URL is required by the web build.
VITE_API_URL=http://localhost:8080/api/v1 bun run web:dev
```

Pool reads are scoped to the API process's `CHAIN_ID` only (there is no
per-request chain override). To demo the Robinhood rows instead, set
`CHAIN_ID=4663` in `apps/api/.dev.vars`, ensure the seed ran with
`demo:seed:both`, and restart the API.

## 5. Smoke-check the seeded stack

```bash
curl -s localhost:8080/api/v1/pools?limit=3
# 200 with count=3 (USDC/WETH 500 first by TVL, then UNI/WETH 3000, USDC/WETH 3000)

curl -s "localhost:8080/api/v1/quote?tokenIn=0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14&tokenOut=0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238&amountIn=1000000000000000000&slippage=0.5"
# 200 with amountOut > 0 and fee=500 (see caveats on the local quote path)

curl -s localhost:8080/api/v1/users/0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266/positions
# 200 with count=1 (the demo user's seeded USDC/WETH position)
```

On an unseeded stack the same quote returns typed `404`
`{ reason: "no_pool" }` (asserted by `apps/api/test/swap-quote-route.test.ts`);
the seeded stack returning `200` is asserted by
`apps/api/test/demo-seed.test.ts`.

## Caveats (read before trusting the demo)

- **Local quotes are approximate.** With no `STATE_VIEW_ADDRESS`/`RPC_URL`
  configured and `QUOTE_ENGINE_MODE=auto`, `swap.service.ts` degrades to its
  legacy constant-product approximation over D1 `liquidity` (equal
  reserves), so the quoted rate is not tick-accurate. Seeded
  `sqrtPriceX96`/`current_tick` drive pool display and range defaults, not
  that legacy math. Strict V4 quoting needs real deployment addresses.
- **`GET /tokens` online vs offline.** Online it serves the canonical
  Uniswap list filtered to `CHAIN_ID` (Sepolia currently lists only UNI and
  WETH in that list), merged case-insensitively with D1-only
  `source = 'token-list'` rows — so the seeded USDC appears exactly once
  beside UNI/WETH whether the upstream fetch succeeds or the D1 fallback
  serves. Single-token reads likewise probe D1 (case-insensitive) when the
  canonical list misses, so seeded tokens resolve in any casing. Returned
  token addresses are EIP-55 checksummed.
- **Lowercase is the canonical D1 storage form for tokens and pools.** The
  quote resolver lowercases its lookup and matches pools exactly, and
  position queries join `tokens.address = pools.token*_address` exactly, so
  both tables store lowercase and token reads normalize the returned
  address to its checksum. The seed deletes case-variant duplicate token
  rows (e.g. checksummed rows an older canonical-list write-through left on
  an existing local D1) before upserting, and the write-through now stores
  lowercase too — re-running `demo:seed` on a polluted local D1 converges
  to one row per token per chain; no manual wipe is needed. Rows written
  by the indexer with other spellings still miss the exact pool lookup;
  reconciling pool-side casing is separate work outside this seed.
- **Fixed timestamps.** Seed rows carry fixed `2026-12-01` timestamps for
  determinism. Seeded pool observations therefore age out of the rolling
  24h aggregates window (computed from `block_timestamp` relative to wall
  clock); the static `pools.tvl_usd`/`volume_24h_usd` columns still display.
  Refreshing the demo dates is a one-line constant change in
  `demo-seed.ts`.
- **No DAI rows.** No canonical Sepolia DAI address could be verified
  during research (Maker docs list mainnet and retired Kovan), so the seed
  uses verified Sepolia tokens only rather than inventing an address.
- **Robinhood rows are a demo mirror.** No canonical Robinhood token list
  exists yet, so the `4663` rows reuse the Sepolia tokens/pools under
  `chain_id = 4663`. They make chain-scoped reads demonstrable; they are
  not real Robinhood deployments.
- **TP/SL rows stay pending.** The two seeded orders use future deadlines
  and numeric demo onchain ids. Locally the keeper has no key/RPC and
  submission is evaluation-only by default, so nothing executes them.
  Auto-recenter `position_policies` are deliberately not seeded because
  auto-recenter execution is not implemented.
- **Resetting the demo.** Delete local D1 state and re-run steps 1 and 3:
  `rm -rf apps/api/.wrangler/state` (from repo root), then migrate + seed.

## Troubleshooting

- Quote returns `500` "Server misconfigured": `.dev.vars` placeholders for
  `ROUTER_ADDRESS`/`FACTORY_ADDRESS` are missing (step 2).
- Quote returns `404 no_pool`: seed not applied (step 3), or the pair's fee
  tier is not among the seeded pools (500/3000), or `CHAIN_ID` in
  `.dev.vars` differs from the seeded chain.
- `/pools` empty: same chain mismatch. Pool reads follow the API process
  `CHAIN_ID` exclusively.
- Sign-in fails locally: confirm `SIWE_DOMAIN=localhost` and
  `SIWE_URI=http://localhost:3000` in `.dev.vars`, then restart the API.

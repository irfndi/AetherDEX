# AetherDEX Unit Economics — Money Model for the 0.1% Entry Fee

|                               |                                                                                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**                    | Research only — no code changes proposed by this document itself                                                                                                                 |
| **Base**                      | `main` @ `c8f70faa4` (PERF contracts gas #334 on top of deps #338 + foundation cluster)                                                                                          |
| **External sources accessed** | 2026-12-14                                                                                                                                                                       |
| **Scope lock**                | Non-custodial autonomous CL platform, Uniswap v3+v4, Robinhood-Chain-first, flat 0.1% entry fee → treasury multisig, off-chain keeper, no token/vaults/perps (`AGENTS.md:18-26`) |

**Evidence rules used throughout.** Every code claim cites `file:line` on main @ `c8f70faa4`.
Every external/market claim cites a URL + accessed date **2026-12-14**.
Statements are labelled **FACT** (verified in code or primary-source pricing),
**ASSUMPTION** (model input — no invented precision), or **RECOMMENDATION**.
All modeled numbers show their inputs so they can be re-run when real telemetry exists.
There is no production telemetry on main yet: deployment bindings are placeholders
(`apps/api/wrangler.jsonc:20,30,133-152`), so every scenario below is a model, not a measurement.

---

## 0. Executive answer

**FACT / modelled conclusion: 0.1% entry-only is viable on Robinhood Chain and L2s at
hobby scale, conditional on three things that are not yet true on main:**

1. **The mainnet quote path must stop burning ~3,416 RPC compute units (CU) per quote**
   (`apps/api/src/services/chain-state-reader.ts:231-271`, `tickScanEachSide: 64` at
   `apps/api/src/routes/swap.ts:113`). At 100k MAU that is ~$3.4k/mo of Alchemy-class RPC
   (model §6); the open PR #349 multicall batching cuts it ~17×. This is the single largest
   variable cost in the whole model — larger than all Cloudflare costs combined at every scale modelled.
2. **The v3 zap path charges no protocol fee at all on main**
   (`packages/contracts/src/router/AetherV3ZapExecutor.sol:77-81,88-150` has no treasury and no
   fee transfer). Every v3 single-sided deposit is currently 100% revenue leakage vs the locked model.
3. **Keeper-subsidized gas must stay off Ethereum L1 (or behind a minimum deposit size).**
   On L1 at 5 gwei / ETH $1,500 (ASSUMPTION §3), one subsidized lifecycle (2 rebalances + 1 TP/SL)
   costs ~$8.63 of gas — break-even needs a ~$8,600 deposit at 0.1%. On Robinhood the same lifecycle
   is ~$0.88 (break-even ~$880); on an Arbitrum-class L2 ~$0.04 (break-even ~$35). §8.

**FACT:** at base-case behaviour (10% of MAU deposit monthly, $2,500 average deposit — ASSUMPTION §6),
infra break-even is roughly **~250 MAU on main's quote path, ~80 MAU after PR #349** — i.e. the fee
covers Cloudflare+RPC infra very early. What 0.1% entry-only does _not_ do is pay salaries:
$10k/mo revenue needs **$10M/mo of deposit flow**; $100k/mo needs **$100M/mo**. Revenue is a
_flow_ tax, not an AUM tax — retained-but-idle positions pay nothing, so the model lives or dies
on deposit flow + rebalance re-mints (which, on main, are charged again — §1.3).

---

## 1. Revenue side — what main actually charges today

### 1.1 The one fee that exists (v4 router deposits)

**FACT.** `AetherRouter` hard-codes the locked rate and charges it on both deposit entry points:

- `PROTOCOL_FEE_BPS = 10` (10 bps = 0.1%), `BPS_DENOMINATOR = 10_000`, immutable `treasury` set in
  constructor, no admin setter — `packages/contracts/src/router/AetherRouter.sol:36-47,118-127`.
- `addLiquidity` pulls both tokens, then `_chargeEntryFee(token0, amount0Max)` /
  `_chargeEntryFee(token1, amount1Max)` before the mint — `AetherRouter.sol:247-258`.
- `addLiquiditySingleSided` charges on the gross single input before swap/mint —
  `AetherRouter.sol:303-308`.
- `_chargeEntryFee`: `fee = amountIn * 10 / 10_000` (integer division, floors), transfers fee
  **directly to treasury**, emits `ProtocolFeeCharged`, returns net — `AetherRouter.sol:594-601`.
  The router never retains a fee balance.
- API mirror is exact: `PROTOCOL_FEE_BPS = 10` at `apps/api/src/lib/protocol-fee.ts:31`, bigint fee
  at `protocol-fee.ts:67`; deposit-estimate endpoint returns the breakdown at
  `apps/api/src/routes/liquidity.ts:84-102` (modes `add_liquidity` / `add_liquidity_single_sided`,
  `liquidity.ts:31`).

**FACT (fee-math edge cases that affect revenue by <0.1%):**

- Fee floors to 0 below 1,000 base units of the input token (`protocol-fee.ts:22-24`) — negligible
  in USD for 18-decimal tokens, material only for low-decimal/high-price tokens.
- Double-sided deposits are charged on **gross `amount0Max/amount1Max` presented**, not on the amount
  actually consumed by the mint; only the _net_ remainder is refunded (`AetherRouter.sol:251-274`).
  Effective fee on deployed liquidity is therefore ≥0.1% whenever `max > used`.
- Native-currency deposits have no fee path (ERC20-only gate) — `AetherRouter.sol:587-590`.

### 1.2 What is explicitly free

**FACT.** Everything except v4 deposits returns the zero-fee breakdown or never calls
`_chargeEntryFee`:

| Operation                                  | Evidence on main                                                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Swaps (`swapExactTokensForTokens[Out]`)    | No fee call in `AetherRouter.sol:137-217`; API returns `ZERO_PROTOCOL_FEE_BREAKDOWN` at `apps/api/src/routes/swap.ts:177,222`                                                         |
| `removeLiquidity`                          | No fee call — `AetherRouter.sol:341-386`                                                                                                                                              |
| TP/SL order create + execute               | API zero-fee at `apps/api/src/routes/tp-sl.ts:252`; `AetherTPSL.executeOrder` moves no fee — `packages/contracts/src/tpsl/AetherTPSL.sol:219-264`                                     |
| v3 quote                                   | Zero-fee at `apps/api/src/routes/v3-quote.ts:96`                                                                                                                                      |
| Pool creation (`AetherFactory.createPool`) | No fee transfer anywhere in `packages/contracts/src/factory/AetherFactory.sol:62-114` — a factory-created pool whose first liquidity arrives by another path pays nothing at creation |
| Hook                                       | Oracle-only since Phase 4: fee accrual/admin removed — `packages/contracts/src/hook/AetherHook.sol:23-27`; `beforeSwap` returns 0 delta/fee — `AetherHook.sol:176-183`                |

Contract docstring states the intent directly: _"Swaps, removeLiquidity, rebalance, and TP/SL
execution remain fee-free"_ — `AetherRouter.sol:25-30`.

### 1.3 Two revenue facts the model must not gloss over

**FACT — rebalance re-mints are charged again (if routed via `addLiquidity`).** A one-click
rebalance is close (`removeLiquidity`, free) + re-mint (`addLiquidity`, charged on the new gross
input). The docstring's "rebalance fee-free" (`AetherRouter.sol:30`) refers to the close leg and to
there being no _extra_ rebalance surcharge. **ASSUMPTION for §6:** each user-signed rebalance that
re-mints through `AetherRouter` generates a second 0.1% event. This is pro-revenue: automation
usage re-triggers the only monetizable event. It must be confirmed when the Phase-1 rebalance
calldata path lands (today the keeper-side auto-recenter only inserts a D1 row — §2.3).

**FACT — the v3 zap executor is fee-free (leakage).** `AetherV3ZapExecutor` constructor takes only
swap-router + position-manager (`AetherV3ZapExecutor.sol:77-81`); `zap()` pulls, swaps, mints and
refunds dust with no treasury transfer (`AetherV3ZapExecutor.sol:88-150`). If v3 single-sided
deposits become a real share of flow, §6 revenue is overstated by that share. Alps charges its 0.1%
on deposits routed through its contracts including pool creation (locked-plan §5.1,
`docs/exploration/alps-farm-refactor-plan.md:101-104`); AetherDEX main currently charges on
**v4-router deposits only**.

### 1.4 Per-deposit revenue (arithmetic, no assumptions)

| Gross deposit | Fee @ 0.1% |
| ------------: | ---------: |
|          $500 |      $0.50 |
|        $2,500 |      $2.50 |
|       $10,000 |     $10.00 |
|       $25,000 |     $25.00 |

---

## 2. Cost inventory — what main runs, and what it costs to run it

### 2.1 Deployment reality on main (today's bill ≈ $0, by being undeployed)

**FACT.**

- All Cloudflare bindings are placeholders: D1 `database_id`, KV `id` (`wrangler.jsonc:16-32`),
  every contract address / `RPC_URL` empty (`wrangler.jsonc:133-152`), `CHAIN_ID` default Sepolia
  `11155111` (`wrangler.jsonc:128`), production env `CHAIN_ID=1` (`wrangler.jsonc:313`).
  Robinhood Chain (4663) is **not wired in `apps/`** — it is an open owner action
  (`ROADMAP.md:28`).
- `INDEXER_ENABLED=false` everywhere (`wrangler.jsonc:155`); keeper public submission off
  (`wrangler.jsonc:165`).
- "Alchemy" on main needs disambiguation: `infra/alchemy/` is **Alchemy.run IaC for Cloudflare**
  (`infra/alchemy/alchemy.run.ts:1-3` imports `@alchemy.run/cloudflare`), _not_ an RPC provider.
  The RPC provider is unnamed: generic `RPC_URL` env (`wrangler.jsonc:152`,
  `infra/alchemy/alchemy.run.ts:35`), with blank `ALCHEMY_API_KEY` / `INFURA_PROJECT_ID` in
  `.env.example:2-3`. **No RPC vendor is selected on main.** §3 prices Alchemy (alchemy.com) as the
  worked example because the brief asks for it and Robinhood's own docs reference an Alchemy endpoint (§3.4).

### 2.2 The always-on machine (per deployed environment)

**FACT.** One Worker (`apps/api/src/index.ts:270-303`) hosting HTTP + Queue consumer + Cron:

- **Cron `*/5 * * * *`** — `wrangler.jsonc:118`, `infra/alchemy/alchemy.run.ts:118` ⇒
  **8,640 ticks/mo/env** (288/day). Each tick fans out six `waitUntil` jobs
  (`apps/api/src/workers/cron-handler.ts:52-89`): pool refresh, price enqueue, v3 indexer,
  Phase-3 indexer, keeper tick, volume alerts. Several no-op cheaply when unconfigured
  (indexer gates at `cron-handler.ts:118-120,150-158`), but pool/price/keeper/volume ticks query D1/KV/Queues every tick.
- **Queues (3 + 3 DLQ):** price-refresh, trade-settlement, keeper-jobs
  (`wrangler.jsonc:88-114`, `alchemy.run.ts:86-103`), batch sizes 10/10/5.
- **Durable Objects (5 classes):** OrderBook, WebSocketHub, SiweNonce, VolumeAlertHub, AtomicCounter
  (`wrangler.jsonc:44-67`). The three WebSocket DOs use the hibernation API (`acceptWebSocket` +
  ping auto-response — `apps/api/src/durable-objects/websocket-hub-do.ts:58-73`,
  `order-book-do.ts:50-65`, `volume-alert-hub-do.ts:48-63`), which is the configuration that avoids
  per-connection duration charges (§3.1).
- **D1 + KV + R2:** D1 hot data (`wrangler.jsonc:16-23`), KV cache (`:27-32`), R2 trade archives
  (`:36-41`; monthly `trades/YYYY/MM/trades.jsonl.gz` write at
  `apps/api/src/workers/queue-handler.ts:786-790` — one Class-A write/month, storage-only cost).
- **Observability:** `head_sampling_rate: 1.0` (100% trace sampling, "low-traffic DEX") —
  `wrangler.jsonc:9-12`; structured per-request JSON log at `apps/api/src/index.ts:112-138`.
  Alert _rules_ exist only as constants (`apps/api/src/monitoring/alerts.ts:1-35`) with no consumer
  found by grep on main ⇒ **monitoring/alerting cash cost today = Cloudflare Observability ingestion
  only (§3.1); there is no external paging service wired.**
- **Pages:** static SPA only (`apps/web/wrangler.toml:13-15`, no Functions) ⇒ static requests are
  free/unlimited (§3.1); there is no Pages bandwidth line-item to model.

### 2.3 Keeper: who pays gas today?

**FACT.** Answer in three parts, because main has three different behaviours:

1. **User-signed flows (deposits, swaps, removes, one-click rebalance when built): the user pays.**
   Router functions pull/settle from `msg.sender` (`AetherRouter.sol:150,248-249,303`) — the wallet
   that submits the tx pays its gas. Protocol cost = $0.
2. **TP/SL execution via keeper: the keeper wallet pays — when submission is enabled at all.**
   The signer loads `KEEPER_PRIVATE_KEY` into a local viem account (`apps/api/src/lib/keeper-signer.ts:374`),
   preflights balance/gas/nonce/delete (`keeper-signer.ts:434-471`: balance floor default **0.05 ETH**
   at `keeper-signer.ts:73,463-465`; optional gas-price ceiling `:466-469`; `estimateGas` `:451-458`),
   then either signs and POSTs raw tx to an https private relay (`keeper-signer.ts:473-559`) or, only if
   `KEEPER_ALLOW_PUBLIC_SUBMISSION="true"`, sends publicly (`keeper-signer.ts:561-603`). Default is
   **evaluation-only — nothing is built or sent** (`keeper-signer.ts:377-382`, `wrangler.jsonc:165`).
   The queue handler calls `signer.sendTransaction({to: TPSL, data: executeOrder})`
   (`queue-handler.ts:465-469`) and merely logs `tp_sl_submission_disabled` when disabled
   (`queue-handler.ts:484-487`). `AetherTPSL.executeOrder` charges **no fee and reimburses no gas** —
   proceeds go to the order owner, gas comes from `msg.sender` = keeper
   (`AetherTPSL.sol:219-264,413-419`). **So: protocol pays keeper gas per TP/SL execution iff an
   operator funds the keeper wallet and enables a channel; users are never charged for it on main.**
3. **Auto-recenter: nobody pays, because nothing executes on-chain.** The handler computes a target
   range and inserts an `auto_recenter_rebalances` row "for keeper execution"
   (`queue-handler.ts:593-610`); no contract call exists. `KeeperService.tick` likewise only counts
   orders and warns that trigger evaluation/queueing is unimplemented
   (`apps/api/src/services/keeper.service.ts:267-303`), and `AutoRecenterService.detectOutOfRangePositions`
   returns `[]` by design (`apps/api/src/services/auto-recenter.service.ts:68-75`).

**FACT (wasted-work driver):** the cron keeper tick re-enqueues **every** pending TP/SL order and
**every** active auto-recenter policy **every 5 minutes** (`cron-handler.ts:219-244,281-298`), and each
evaluation does D1 + 2 KV reads and, on TWAP KV miss, an on-chain `getCurrentTwap` eth_call
(`queue-handler.ts:347-374,172-204`; TWAP KV TTL is 300s at `:195-197` — the same as the cron period,
so the cache is usually expired between ticks). Priced in §5.3.

### 2.4 RPC call sites on main (the real variable cost)

**FACT.** All chain reads go through viem `createPublicClient({transport: http(RPC_URL)})` from Workers:

| Path                                       | Calls per invocation (main)                                                                                                                             | Evidence                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| V4 quote (`ChainStateReader.getPoolState`) | `eth_chainId` + `eth_blockNumber` + `getSlot0` + `getLiquidity` + **129 per-tick `getTickLiquidity` eth_calls** (scan 64/side + anchor, concurrency 20) | `chain-state-reader.ts:218,231-235,248-271`; scan=64 at `swap.ts:113`                                                             |
| Indexer (per source, per tick)             | `eth_blockNumber` + 1× `eth_getLogs` (≤2,000-block window) + 1× `eth_getBlock` **per unique event block** (concurrency 16)                              | `indexer.service.ts:386-402,363-365,168-176`; batch 2,000 at `wrangler.jsonc:156`                                                 |
| Keeper TP/SL evaluate                      | D1 + KV spot + KV/on-chain TWAP (26 CU/call, §5.3)                                                                                                      | `queue-handler.ts:319-374`                                                                                                        |
| Swap/record, TP/SL create verify           | `eth_chainId` + `eth_getTransactionReceipt` (+ 1 readContract) per call                                                                                 | `swap.ts:307-311`, `tp-sl.ts:180-211`                                                                                             |
| V3 quote / position readers                | 1–4 readContracts + blockNumber each                                                                                                                    | `apps/api/src/services/v3-quote.service.ts:84,123`, `v3-position-reader.service.ts:39-50`, `v4-position-reader.service.ts:84-115` |

**FACT (correctness→cost):** on Robinhood (~100ms blocks, §3.4) a 5-minute tick advances ~3,000 blocks,
but `indexBatch` processes **one** ≤2,000-block window per source per tick and then returns
(`indexer.service.ts:392-402`). The cursor therefore falls behind by ~1,000 blocks/tick
(~288k blocks/day) on Robinhood while keeping up easily on Ethereum (~25 blocks/tick). Any
Robinhood indexer deployment must loop batches or tick faster — each fix multiplies the §5.2 RPC estimate.

**FACT (price feeds are an unpriced external dependency):** price refresh fetches CoinGecko
**per token** with no API key header (`queue-handler.ts:687,795-812`; `price.service.ts:64-68`),
enqueues up to 200 verified tokens every tick (`cron-handler.ts:398-412`), and writes KV with a 60s
TTL (`queue-handler.ts:693-697`) that the 300s cron always outlives. At 200 tokens that is
1.728M attempted upstream calls/mo against a keyless public limit of ~5 calls/min (§3.3) — most
calls must be failing silently (`fetchTokenPrice` returns 0 on error, `queue-handler.ts:820-828`).
This is simultaneously a correctness gap and wasted Worker/KV/DO work (§5.4).

---

## 3. External price book (all accessed 2026-12-14)

### 3.1 Cloudflare (primary source: developers.cloudflare.com pricing pages)

One Workers Paid account = **$5/mo minimum**, which includes the allowances below
(https://developers.cloudflare.com/workers/platform/pricing/, accessed 2026-12-14):

| Product                         | Included / mo                                       | Overage                                              | Where AetherDEX uses it                                                             |
| ------------------------------- | --------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Workers requests                | 10M                                                 | $0.30/M                                              | API + cron invocations (8,640/mo/env just for cron)                                 |
| Workers CPU                     | 30M CPU-ms                                          | $0.02/M CPU-ms                                       | Quote math (JSBI tick math), JSON shaping                                           |
| D1 rows read                    | 25 **billion**                                      | $0.001/M                                             | Pools/positions/TP-SL reads — $ cost ≈ $0 until extreme scale                       |
| D1 rows written                 | 50M                                                 | $1.00/M                                              | Indexer writes, position/policy writes                                              |
| D1 storage                      | 5 GB                                                | $0.75/GB-mo                                          | Grows with indexed history                                                          |
| KV reads                        | 10M                                                 | $0.50/M                                              | Prices (60s TTL), poolSpot, TWAP, keeper nonce                                      |
| KV writes                       | 1M                                                  | $5.00/M                                              | **Price refresh: up to ~1.73M/mo → first KV overage that binds (§5.4)**             |
| KV storage                      | 1 GB                                                | $0.50/GB-mo                                          | Token list (~443 KiB payload cited in PR #332) fits                                 |
| R2 storage                      | 10 GB free                                          | $0.015/GB-mo (→$0.0185 from 2027-01-01)              | Monthly trade archives — trivial                                                    |
| R2 Class A / B                  | 1M / 10M free                                       | $4.50/M / $0.36/M                                    | 1 archive write/mo + health-check lists                                             |
| DO requests                     | 1M                                                  | $0.15/M                                              | WS hubs, SIWE nonce, counters (`hub.fetch` per price, §5.4)                         |
| DO duration                     | 400k GB-s                                           | $12.50/M GB-s                                        | Avoided by hibernation config (§2.2); `accept()` without hibernation would incur it |
| DO SQLite storage               | = D1 rates (25B rd / 50M wr incl.)                  | $0.20/GB-mo after 5 GB incl.                         | Order-book/WS state                                                                 |
| Queues ops                      | 1M                                                  | $0.40/M (3 ops per delivered msg: write+read+delete) | Price/settlement/keeper msgs                                                        |
| Pages static                    | Free, unlimited requests                            | — billed as Workers (Functions only)                 | SPA has no Functions ⇒ **$0 bandwidth line**                                        |
| Observability (from 2026-12-01) | 50 GB ingestion, 10 GB-mo storage per billing cycle | $0.25/GB ingested, $0.10/GB-mo stored                | 100% sampling + per-request structured log ⇒ first binds at high request volume     |

URLs: Workers/KV/D1/R2/DO/Queues tables —
https://developers.cloudflare.com/workers/platform/pricing/,
https://developers.cloudflare.com/kv/platform/pricing/,
https://developers.cloudflare.com/d1/platform/pricing/,
https://developers.cloudflare.com/durable-objects/platform/pricing/,
https://developers.cloudflare.com/queues/platform/pricing/,
https://developers.cloudflare.com/pages/functions/pricing/,
https://developers.cloudflare.com/observability/pricing/ — all accessed 2026-12-14.
**FACT:** Workers Paid has **no egress/throughput charge** (same Workers pricing page), so API
response bytes (PR #344's −88% gzip, §9) save CPU/latency/observability-ingestion, not a bandwidth bill.

### 3.2 RPC provider worked example — Alchemy (alchemy.com)

**FACT** (https://www.alchemy.com/pricing + https://www.alchemy.com/docs/reference/compute-units +
…/compute-unit-costs, accessed 2026-12-14):

- **Free:** 30M CU/mo, 300 CU/s throughput, 5 apps.
- **Pay As You Go:** **$0.50/M CU for first 300M CU/mo, then $0.45/M** (pricing page + its calculator:
  "270M CU … $135"); 10,000 CU/s included; extra capacity $160 per 5,000 CU/s block.
- ⚠ **Discrepancy to resolve at signup:** Alchemy's docs FAQ states a flat **$0.525/M CU**
  (https://www.alchemy.com/docs/reference/pay-as-you-go-pricing-faq, accessed 2026-12-14).
  This model uses **$0.50/M** (pricing-page rate); REPLACE with the contracted rate before budgeting (≤5% delta).
- CU cost per JSON-RPC method (EVM standard table): `eth_call` **26**, `eth_blockNumber` **10**,
  `eth_getLogs` **60**, `eth_getBlockByNumber` **20**, `eth_sendRawTransaction` **40**,
  `eth_getTransactionReceipt` **20**, `eth_chainId` **0 CU** (5 throughput CU), `eth_estimateGas` **20**.
  Batch requests cost the sum of their methods. Average ≈25–27 CU/request platform-wide (their FAQ).

**FACT:** the public Robinhood endpoint is **not** production-grade — Robinhood marks its public
RPCs rate-limited/not-for-production (via https://goldsky.com/blog/robinhood-chain-rpc-endpoint,
accessed 2026-12-14, secondary summary of Robinhood docs). A paid provider (or self-hosted Nitro node)
is required for indexer/keeper traffic; Robinhood's own account-abstraction docs reference an Alchemy
endpoint for chain 4663 (`https://robinhood-mainnet.g.alchemy.com/v2/{API_KEY}` —
https://docs.robinhood.com/chain/account-abstraction, accessed 2026-12-14), but Alchemy's published
pricing-page chain list (fetched 2026-12-14) does not name Robinhood — **verify Node-API support for
4663 at signup (RECOMMENDATION, backlog #4).**

### 3.3 Price-data API — CoinGecko (current code's dependency)

**FACT** (https://www.coingecko.com/en/api/pricing, accessed 2026-12-14): Demo (free) = 10,000
calls/mo @ 100/min; paid from **$29/mo** (100k calls/mo; the same page's FAQ text says $35/mo —
another resolve-at-signup discrepancy, ±$6). Keyless public access ≈5 calls/min shared
(https://docs.coingecko.com/docs/keyless-public-api, accessed 2026-12-14).
Main's usage pattern (§2.4: up to 1.728M attempts/mo, keyless, per-token) fits **none** of these tiers
as written — §5.4/§10.3 fix this by batching (PR #349: 100 tokens → 2 fetches).

### 3.4 Chains and gas-price inputs

**FACT (chain facts):** Robinhood Chain mainnet chain ID **4663**, testnet **46630**, native gas token
ETH, ~100ms blocks, Arbitrum Nitro/Orbit L2 settling to Ethereum —
https://docs.robinhood.com/chain/deploy-smart-contracts (network table) and
https://docs.robinhood.com/chain/account-abstraction, accessed 2026-12-14; corroborated by
https://goldsky.com/blog/robinhood-chain-rpc-endpoint and https://blockmachine.io/robinhood-rpc
(accessed 2026-12-14). Uniswap v2/v3/v4 live on Robinhood since its 2026-07-01 mainnet
(https://vote.uniswapfoundation.org/proposals/99, accessed 2026-12-14).

**ASSUMPTION (gas prices — volatile, secondary trackers, re-check before any funding decision):**

| Chain                   | Gas price input                                                                                | Source (accessed 2026-12-14)                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Robinhood               | **0.511 gwei** base case (range 0.02–0.511; "moved from 0.02 to 0.511 when the subsidy ended") | https://rpcfast.com/blog/arbitrage-bot-robinhood-chain-tutorial (secondary, single source — treat as range, not fact)   |
| Arbitrum One (L2 proxy) | **0.02 gwei**                                                                                  | https://chaingate.dev/gas-tracker/arbitrum and https://swiftnodes.io/arbitrum-rpc/gas (Dec 2026 snapshots, secondary)   |
| Base (L2 proxy)         | ~0.006 gwei (one measured tx)                                                                  | via https://startupik.com/gas-sponsorship-cost-pimlico-vs-alchemy-vs-biconomy-vs-coinbase (secondary, 2026-12-09 reads) |
| Ethereum L1             | **1 / 5 / 20 gwei scenarios** (no single price asserted)                                       | ASSUMPTION — model sensitivity, replace with live basefee at decision time                                              |
| ETH/USD                 | **$1,500** (range $1,433–$1,510 in Dec-2026 trackers above)                                    | ASSUMPTION anchored to §3.4 secondary reads; ±2× included in §8 sensitivity                                             |

### 3.5 Gas _units_ per operation (ASSUMPTION ranges — no production measurement exists on main)

**FACT:** the repo's only committed gas measurements are the hook test snapshot
(docs/perf-baseline.md:116-131; `tooling/perf/forge-gas-snapshot.txt`): `afterSwap` observation
paths cost 67k–162k gas _in-test_ (includes harness/swap setup — an upper indication, not a
per-swap delta). No router/TPSL production gas table exists on main.
**ASSUMPTION** (anchored to: v3 mint 272,401 and v4 pool-initialize 35,579 in the community gas
report https://github.com/0xClandestine/uniswap-gas accessed 2026-12-14; v4 singleton savings
https://v4.uniswap.org accessed 2026-12-14; keeper test's `estimateGas` stub of 120,000 is a test
fake at `apps/api/test/keeper-signer.test.ts:41` and is **not** used):

| Operation                                            |        Gas units (ASSUMPTION) | Paid by                             |
| ---------------------------------------------------- | ----------------------------: | ----------------------------------- |
| V4 swap (via router)                                 |          120k–200k (mid 150k) | User                                |
| V4 addLiquidity (mint+settle)                        |          180k–350k (mid 250k) | User                                |
| V4 single-sided zap (swap+mint)                      |          300k–550k (mid 400k) | User                                |
| V4 removeLiquidity (+collect)                        |          150k–300k (mid 200k) | User                                |
| Pool create + initialize                             |             35k–80k (mid 50k) | Creator                             |
| TP/SL `executeOrder` (pull + swap + direct-to-owner) |          180k–320k (mid 250k) | **Keeper wallet** (§2.3)            |
| Rebalance (remove+mint, 2 user txs)                  | 400k–700k combined (mid 450k) | User (or keeper, if ever automated) |

**RECOMMENDATION:** replace every row with measured `receipt.gasUsed` from Sepolia/Robinhood-testnet
runs before launch (backlog #2). Until then, treat §4/§8 USD figures as ±50%.

---

## 4. Gas cost in USD (modelled: units × gwei × ETH $1,500 — §3.4/3.5 inputs)

| Operation (mid units)                  | Robinhood @0.511 gwei | L2 @0.02 gwei | Ethereum @1 gwei | Ethereum @5 gwei | Ethereum @20 gwei |
| -------------------------------------- | --------------------: | ------------: | ---------------: | ---------------: | ----------------: |
| Swap (150k)                            |                 $0.12 |       $0.0045 |            $0.23 |            $1.13 |             $4.50 |
| Add liquidity (250k)                   |                 $0.19 |       $0.0075 |            $0.38 |            $1.88 |             $7.50 |
| Zap (400k)                             |                 $0.31 |        $0.012 |            $0.60 |            $3.00 |            $12.00 |
| Remove (200k)                          |                 $0.15 |        $0.006 |            $0.30 |            $1.50 |             $6.00 |
| Pool create (50k)                      |                 $0.04 |       $0.0015 |            $0.08 |            $0.38 |             $1.50 |
| **TP/SL execute (250k) — keeper-paid** |             **$0.19** |   **$0.0075** |            $0.38 |            $1.88 |             $7.50 |
| Rebalance (450k)                       |                 $0.34 |        $0.014 |            $0.68 |            $3.38 |            $13.50 |

Reading: on Robinhood/L2, _user_ gas is noise next to the fee ($10 on a $10k deposit). On L1 it is
still smaller than the fee for large deposits but dominates for small ones — and for keeper-paid
executions it is a direct protocol cost (§8).

---

## 5. Volume model — turning code paths into monthly units

All multipliers below are **ASSUMPTION** (replace with instrumentation, backlog #8):

- API requests / MAU / mo: **150** (range 50–400) · on-chain quotes / MAU / mo: **20** (5–60) ·
  JS CPU / API request: **5 ms** (Cloudflare cites ~2.2 ms average Workers; quote-heavy DEX mix higher).

### 5.1 Quote RPC (the dominant variable cost on main)

Per quote on main (§2.4): 10 (blockNumber) + 26×2 (slot0+liquidity) + 129×26 (tick probes) =
**≈3,416 CU ⇒ $0.00171/quote at $0.50/M CU** once the 30M-CU free tier is exhausted.
PR #349 (open, §9) batches ticks via Multicall3 + caches `(poolId, blockNumber)` snapshots:
1330→15 RPC calls per 10 reads measured there; modelled here as **~200 CU/quote ⇒ $0.00010** (conservative).

### 5.2 Indexer RPC (fixed-ish, scales with events, not users)

Per tick per source (§2.4): 10 + 60 + 20×(unique event blocks). ASSUMPTION ~50 event-blocks/tick/source
⇒ ~1,070 CU × 3 sources × 8,640 ticks ≈ **27.7M CU/mo ≈ at/above the entire 30M free tier by itself**,
before the separate v3-liquidity indexer (`cron-handler.ts:118-141`, same pattern).
Robinhood's 3,000-blocks-per-tick vs the 2,000-block batch (§2.4) forces either looping (×1.5 CU and
catch-up bursts) or a lagging cursor — budget the loop.

### 5.3 Keeper evaluation churn

Per 100 perpetually-pending orders: 100 × 8,640 = **864k queue msgs/mo** (2.6M queue ops ⇒ ~$0.64/mo
overage), ~864k×2 KV reads (< 10M included), and up to 864k TWAP eth_calls ≈ **22.5M CU ≈ $11.25/mo**
when the 300s KV TTL misses every tick (§2.3). Dollars are small; the waste is latency/CPU and RPC
throughput headroom. Dedupe-by-state (only enqueue on price/TWAP change) removes most of it (backlog #6).

### 5.4 Price-refresh fan-out (fixed 200-token world)

200 tokens × 8,640 ticks = **1.728M upstream attempts + 1.728M KV writes/mo** ⇒ KV-write overage
(1.728−1)M × $5/M ≈ **$3.64/mo**, plus per-token `hub.fetch` DO calls (§2.2; DO overage ~$0.11/mo at
$0.15/M) — and, per §2.4/§3.3, most upstream calls cannot succeed keyless anyway.
PR #349 batches CoinGecko (100 tokens → 2 fetches) and PR #332 batches `getPrices(50)` to 1 fetch +
1 D1 query (§9). Either makes this line ~50× smaller; the 60s-KV-TTL vs 300s-cron mismatch should
be fixed regardless (backlog #5).

### 5.5 Everything else (Cloudflare data plane)

D1 included allowances (25B rows read / 50M written /mo) make D1 a **$0 line** at every modelled scale;
its cost shows up as Worker CPU/latency, not dollars. R2 ≈ $0 (1 write + GBs/mo). Redis/Postgres are
out of scope by lock. Real-terms: **Cloudflare cash cost ≈ $5 subscription + single-digit dollars of
overage until ~100k MAU** (§6), _provided_ observability sampling is revisited before logs exceed
50 GB/mo included ingestion (at 15M requests/mo × ~1–2 KB structured log ≈ 15–30 GB — borderline;
`wrangler.jsonc:11` 100% sampling won’t survive 1M MAU).

---

## 6. Scenarios — break-even deposit volume at 0.1%

### 6.1 Behaviour inputs (ASSUMPTION — the honest core of the model)

| Input                                      |                           Base | Sensitivity used               |
| ------------------------------------------ | -----------------------------: | ------------------------------ |
| MAU who deposit in a month                 |                            10% | 5% / 25%                       |
| Average deposit                            |                         $2,500 | $500 / $10,000                 |
| Re-mint fee events (rebalances via router) | counted in deposit share above | +0.3 re-mints/depositor (§1.3) |
| Deposits/mo = MAU × 10%                    |                              — | —                              |

Revenue/MAU/mo (base) = 0.10 × $2,500 × 0.001 = **$0.25**. Marginal RPC/MAU/mo: main-path quotes
20 × $0.00171 = **$0.034**; post-#349 **$0.002**.

### 6.2 Monthly P&L by scale (modelled, $/mo; RPC at $0.50/M CU beyond 30M free)

Fixed lines: $5 Workers Paid floor (§3.1) + §5.2 indexer baseline + §5.3/5.4 churn at stated sizes.
Indexer CU scaled ASSUMPTION: 37M CU @1k MAU, 111M @10k, 370M @100k (events ∝ activity).

| Line                               |   (a) Testnet / early |          (b1) 1k MAU |  (b2) 10k MAU |            (b3) 100k MAU |
| ---------------------------------- | --------------------: | -------------------: | ------------: | -----------------------: |
| Deposit volume (base inputs)       |          $0 (testnet) |                $250k |         $2.5M |                     $25M |
| **Fee revenue @0.1%**              |                **$0** |             **$250** |    **$2,500** |              **$25,000** |
| RPC — quotes (main path)           | $0 (free tier/public) |                 $34* |         $342* |                  $3,395* |
| RPC — quotes (post-#349)           |                    $0 |                  $2* |          $20* |                    $185* |
| RPC — indexer+keeper+baseline      |                  $0–4 |               ~$4–19 |       ~$41–80 |                ~$170–340 |
| Workers/KV/Queues/DO/R2 overage    |                  $0–5 | ~$4 (KV writes §5.4) |           ~$5 | ~$40 (15M req, KV reads) |
| **Total infra (main path)**        |              **$0–9** |          **≈$45–60** | **≈$390–430** |               **≈$3.6k** |
| **Total infra (post-#349 quotes)** |                  $0–9 |              ≈$15–25 |      ≈$70–110 |                ≈$400–600 |
| Keeper gas subsidized (§2.3, RH)   |         $0 (disabled) |                  <$1 |          ~$10 |                    ~$100 |

\* after applying the shared 30M-CU free tier across quote+indexer CU in aggregate (§3.2); per-100k-MAU
main-path quote CU = 2M quotes × 3,416 = 6.83B CU ⇒ (6,832−30)M × $0.50 ≈ $3,401. Range reflects
free-tier allocation between quote/indexer pools. **All figures modelled — inputs §3/§5/§6.1.**

### 6.3 Break-even volumes (fee revenue = infra cost; volume = cost ÷ 0.001)

|                          Monthly infra cost | Break-even deposit volume/mo | In $2,500 deposits |
| ------------------------------------------: | ---------------------------: | -----------------: |
|                             $5 (floor only) |                       $5,000 |                  2 |
| $555 (1k MAU main-path, low behaviour §6.4) |                      $55,000 |                 22 |
|                  $100 (post-#349 mid-scale) |                     $100,000 |                 40 |
|                                        $500 |                     $500,000 |                200 |
|                 $4,000 (100k MAU main-path) |                   $4,000,000 |              1,600 |
|          $10,000 (just to cover $10k infra) |                  $10,000,000 |              4,000 |

### 6.4 Sensitivity — when it does _not_ break even

**FACT (arithmetic on §6.1 inputs):** revenue/MAU must exceed marginal RPC/MAU ($0.034 main-path).
At 5% depositor share × $500 average deposit, revenue/MAU = **$0.025 < $0.034** ⇒ the main-path quote
engine loses money on every marginal user and **no MAU scale fixes it**; post-#349 marginal RPC is
$0.002/MAU ⇒ the same behaviour breaks even at ~870 MAU. Small-deposit + low-share behaviour is
therefore _only_ viable after RPC batching/caching — or with quote-rate smart caching (§10.1).
At base behaviour, break-even MAU ≈ **~240 (main) / ~80 (post-#349)** including fixed lines.

### 6.5 What "meaningful revenue" requires (fee = 0.1% of flow)

| Target fee revenue | Deposit flow/mo needed | @ $2,500/deposit | @ $10,000/deposit |
| -----------------: | ---------------------: | ---------------: | ----------------: |
|             $1k/mo |                    $1M |           400/mo |            100/mo |
|            $10k/mo |                   $10M |         4,000/mo |          1,000/mo |
|           $100k/mo |                  $100M |        40,000/mo |         10,000/mo |

Context (FACT, accessed 2026-12-14): Uniswap's Robinhood deployments crossed >$6B cumulative swap
volume by 2026-07-10, nine days after launch (https://vote.uniswapfoundation.org/proposals/99).
That is _swap_ flow on Uniswap itself, not LP-deposit flow through AetherDEX — it sizes the beachhead
market, not AetherDEX's capture. Alps monetizes the identical flow point (0.1% once on deposit/pool
creation, everything else free — locked-plan §5.1) and funds a token buyback from it
(`docs/exploration/alps-farm-refactor-plan.md:101-105`); AetherDEX's locked variant sends 100% to the
treasury multisig with no token (`AGENTS.md:23`).

---

## 7. Per-transaction margin — the $10k deposit, end to end

Inputs: §1.4 fee, §4 gas (mid units), §5.1 RPC, §5.5 data-plane at included allowances (≈$0 marginal).

| Line (per $10,000 deposit)                                                         |       Robinhood |   L2 @0.02 gwei | Ethereum @5 gwei |
| ---------------------------------------------------------------------------------- | --------------: | --------------: | ---------------: |
| **Fee collected**                                                                  |      **$10.00** |      **$10.00** |       **$10.00** |
| Infra marginal: deposit-flow quotes (20 × RPC) main-path                           |         −$0.034 |         −$0.034 |          −$0.034 |
| Infra marginal: same, post-#349                                                    |         −$0.002 |         −$0.002 |          −$0.002 |
| Indexer amortized (~100 CU/event)                                                  |        −$0.0001 |        −$0.0001 |         −$0.0001 |
| User-paid gas (addLiq/zap/remove lifecycle ~850k units) — _not_ protocol P&L today | user pays $0.65 | user pays $0.03 |  user pays $6.38 |
| Keeper gas _if_ 1 TP/SL + 2 rebalances subsidized (§8)                             |          −$0.88 |          −$0.04 |           −$8.63 |
| **Protocol margin, gas user-paid (main-path quotes)**                              |      **≈$9.97** |      **≈$9.97** |       **≈$9.97** |
| **Protocol margin, keeper gas subsidized**                                         |      **≈$9.09** |      **≈$9.93** |       **≈$1.34** |

**FACT (the asymmetry that matters):** on main today, gas is user-paid for everything except
keeper-submitted TP/SL (§2.3), so protocol margin per deposit ≈ fee − ~3¢ of infra on _every_ chain —
including L1, where the _user_ bears $6.38 of gas on a $10k position (a demand/UX problem, not a
P&L problem). The moment the protocol subsidizes keeper gas on L1, margin on a $10k deposit collapses
to ~$1.34 and on a $2,500 deposit goes **negative** (§8). On a $500 deposit the fee is $0.50:
Robinhood-subsidized lifecycle gas ($0.88) still exceeds it.

---

## 8. Sensitivity — if keeper gas is subsidized, what fee gross-up is needed?

Lifecycle keeper gas (ASSUMPTION): 1 TP/SL execute (250k) + 2 rebalances (450k each) = 1.15M units
⇒ Robinhood $0.88 · L2 $0.04 · ETH@1gwei $1.72 · ETH@5gwei $8.63 · ETH@20gwei $34.50 (§4, ETH $1,500).
Required gross-up in bps of deposit = lifecycle $ ÷ deposit $ × 10,000 (locked fee = 10 bps):

| Deposit | Robinhood |      L2 | ETH @1 gwei |   ETH @5 gwei | ETH @20 gwei |
| ------: | --------: | ------: | ----------: | ------------: | -----------: |
|    $500 |  17.6 bps | 0.7 bps |    34.5 bps | **172.6 bps** |  **690 bps** |
|  $2,500 |   3.5 bps | 0.1 bps |     6.9 bps |  **34.5 bps** |  **138 bps** |
| $10,000 |   0.9 bps | 0.0 bps |     1.7 bps |       8.6 bps | **34.5 bps** |

Break-even deposit size for full subsidy at 10 bps (lifecycle $ ÷ 0.001):
Robinhood **~$880** · L2 **~$35** · ETH@1gwei **~$1,725** · ETH@5gwei **~$8,625** · ETH@20gwei **~$34,500**.

**RECOMMENDATION (within the locked 0.1%):** subsidize keeper gas only on Robinhood/L2, and/or only
above a minimum position size per chain (e.g. ≥$1,000 RH / ≥$10,000 L1 at 5 gwei); on L1 make
TP/SL execution user-reimbursed or user-submitted. Do **not** raise the headline fee to chase L1 gas —
at $500 deposits even 0.1% already exceeds plausible competitor pricing (Alps parity, §6.5), and the
locked rate is immutable-by-design Phase-4 (`AetherRouter.sol:38-41`).

---

## 9. Fixed in flight — NOT on main (verified via `gh`, accessed 2026-12-14)

| PR                                                                                       | State | What it fixes (cost-relevant content)                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#344](https://github.com/irfndi/AetherDEX/pull/344) BR api byte reduction               | OPEN  | Positions list 500 on main: unqualified `is_active` in a join with `pools` (`apps/api/src/services/position.service.ts:97` on main) → ambiguous column. Also gzip+ETag/304 compact wire format: 86,338 B → 9,988 B (−88.4%) fixture totals. Revenue relevance: `/users/:address/positions` is the retention surface; a permanently-500 portfolio page suppresses repeat deposits (§1.3 fee events). |
| [#350](https://github.com/irfndi/AetherDEX/pull/350) SIWE nonce POST                     | OPEN  | Live sign-in broken on main: web fetches nonce with default GET (`apps/web/src/hooks/useSiweAuth.ts:58`) vs POST-only route (`apps/api/src/auth/routes.ts:19`). Revenue relevance: no auth ⇒ no deposits ⇒ $0 fee flow until merged.                                                                                                                                                                |
| [#332](https://github.com/irfndi/AetherDEX/pull/332) PERF api services                   | OPEN  | Token-list memoize (7.8 ms → 0.2 ms median), `getPrices(50)` 50 fetches+50 D1 lookups → 1 batched fetch + 1 `IN` query, O(1) tick lookup (removes ~33k linear scans/quote). Cuts Worker CPU-ms (§3.1: $0.02/M) and upstream calls (§5.4).                                                                                                                                                           |
| [#339](https://github.com/irfndi/AetherDEX/pull/339) PERF storage read-amplification     | OPEN  | Covering D1 indexes, batch R2 appends, KV fan-out reduction, price-cache prune (diff: `migrations/0011_storage_read_amplification.sql`, `db/prune.ts`, `services/kv.ts`, `services/r2.ts`). ⚠ PR body is stale (describes the merged deps PR #338); characterization here is from its title + diff file list only.                                                                                  |
| [#349](https://github.com/irfndi/AetherDEX/pull/349) PERF indexer/keeper/quote hot paths | OPEN  | **The big one (§5.1):** ChainStateReader 1330→15 RPC calls / 10 reads (Multicall3 batch + snapshot cache), price refresh 100→2 upstream fetches, keeper cron 100 queue sends → 2 `sendBatch`, indexer D1 statements 479→142 per 120-event batch. Modelled RPC saving at 100k MAU: ~$3.4k/mo → ~$0.2k/mo (§6.2).                                                                                     |

Already on main: [#334](https://github.com/irfndi/AetherDEX/pull/334) contracts gas/storage (this base's HEAD) — hook snapshot in §3.5.

---

## 10. Top-3 cost reductions already available (no new architecture)

1. **Merge #349's Multicall3 quote path + snapshot cache** — ~17× RPC CU per quote in this model
   (3,416 → ~200 CU), turning RPC from the #1 cost into a rounding error at every scale (§6.2) and
   making small-deposit behaviour viable (§6.4). Evidence: PR #349 measurements (1330→15 calls,
   1029→15 cold max-scan). Also unblocks the Robinhood indexer batch-loop fix (§2.4) cheaply.
2. **Merge #332 + #339 (CPU + storage read-amplification)** — batched prices (1 fetch + 1 D1 query
   per 50 tokens), token-list index memo, O(1) tick lookup, covering indexes, KV fan-out cuts.
   Together they remove the per-token/per-row round trips that dominate Worker CPU-ms and KV/D1
   rows at 10k+ MAU (§5.4/§5.5), and #344's gzip/ETag (−88% bytes) cuts observability ingestion
   (§3.1: 50 GB/mo included is the first allowance #344 protects).
3. **Config-only fixes (zero code):** (i) align price KV TTL (60s, `queue-handler.ts:696`) with the
   300s cron or lengthen TTL to ≥300s — today every tick refetches everything (§5.4);
   (ii) give the CoinGecko fetcher a Demo key or batch via #349 so attempts ≤ credits (§3.3);
   (iii) drop `head_sampling_rate` below 1.0 before 100k-MAU traffic (§5.5);
   (iv) dedupe keeper re-enqueues by (order, trigger-state) instead of every tick (§5.3).

---

## 11. Verdict — is 0.1% entry-only viable? What volume/retention does it need?

**RECOMMENDATION / modelled conclusion:**

- **Yes on Robinhood/L2, with the quote-RPC fix.** Infra break-even at base behaviour is
  ~80–250 MAU (§6.4); per-deposit protocol margin is ≈ fee − 3¢ (§7) because users pay their own
  gas and Cloudflare's included allowances are enormous relative to a DEX's data-plane (§3.1).
  Meaningful _profit_ (≥$10k/mo) needs ≥$10M/mo deposit flow (§6.5) — a distribution problem,
  not a pricing problem. Alps proves the flow exists on this exact chain (§6.5); capture is the risk.
- **Retention matters through flow, not AUM.** Entry-only fees monetize _new deposits + rebalance
  re-mints_ (§1.3). A user who deposits once and holds 12 months contributes $2.50 (on $2,500) once.
  The model therefore needs either steady new-user inflow or automation-driven rebalance frequency —
  which is precisely the product thesis (auto-recenter/TP-SL ⇒ re-mint events). Instrument
  deposits/user/mo and re-mints/user/mo from day one (backlog #8); if re-mints stay <0.1/user/mo,
  revenue is pure acquisition treadmill.
- **No on L1 with subsidized keeper gas for small deposits** (§8: needs 34.5 bps at $2,500/5gwei,
  172.6 bps at $500 — above the locked 10 bps). L1 works only with user-paid gas (today's default,
  §7) or size-gated subsidies.
- **v3 flow is currently free** (§1.3). Until `AetherV3ZapExecutor` charges treasury parity,
  every point of v3 share is a point off §6 revenue. This is the cheapest revenue fix in the backlog.

---

## 12. Prioritized backlog

|   # | Item                                                                                                    | Impact                                                                      | Effort                    | Evidence                                                                                         | First concrete step                                                                                                            |
| --: | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
|   1 | Merge #349 (Multicall3 quotes, batched prices, sendBatch, indexer persist)                              | **High** — RPC $3.4k→$0.2k/mo @100k MAU; makes small deposits viable (§6.4) | S (review+merge)          | PR #349 measurements; §5.1 CU math; `chain-state-reader.ts:248-271`                              | Re-run `bun perf/bench.ts` budgets on the PR branch; merge behind existing tests                                               |
|   2 | Measure real gasUsed per router/TPSL op on Sepolia + Robinhood testnet; replace §3.5 assumptions        | High — every L1/subsidy decision in §7–8 is ±50% until then                 | S                         | §3.5 (only hook in-test snapshot exists, `docs/perf-baseline.md:116-131`)                        | Add gas-recording to existing router/TPSL tests; publish table in `docs/perf-baseline.md`                                      |
|   3 | Charge protocol fee in `AetherV3ZapExecutor` (treasury parity with v4 router)                           | High — closes 100% leakage on v3 deposits (§1.3)                            | S                         | `AetherV3ZapExecutor.sol:77-81,88-150`; `protocol-fee.ts:31` mirror exists                       | Add immutable treasury + `_chargeEntryFee` mirror; extend `protocol-fee` property tests to v3 path                             |
|   4 | Select + contract RPC provider for 4663 (verify Alchemy Node API; resolve $0.50 vs $0.525/M)            | High — indexer/keeper cannot run on public endpoint (§3.2)                  | S                         | `wrangler.jsonc:152`; Robinhood public RPC not-for-prod (§3.4); Alchemy pricing discrepancy §3.2 | Signup checklist: 4663 support, CU rates for `eth_call/getLogs`, spend cap; set `RPC_URL`/`KEEPER_RPC_URL`                     |
|   5 | Fix price-refresh economics: batching (#349) + Demo key + TTL ≥ cron interval                           | Med — kills 1.728M wasted calls/mo; prices actually refresh (§2.4, §5.4)    | S                         | `queue-handler.ts:681-697,795-812`; CoinGecko tiers §3.3                                         | Land #349 batching; set KV TTL 300s+; add key header in `fetchTokenPrice`                                                      |
|   6 | Dedupe keeper re-evaluation (enqueue on state change, not every 5 min) + align TWAP KV TTL > cron       | Med — −22M CU/mo per 100 idle orders (§5.3)                                 | S–M                       | `cron-handler.ts:219-244`; `queue-handler.ts:195-197` TTL=cron period                            | Track last-enqueued `(orderId, spot, twap)` in KV; skip unchanged                                                              |
|   7 | Robinhood indexer throughput: loop 2,000-block batches per tick (or sub-minute cron)                    | Med — cursor currently lags ~288k blocks/day on RH (§2.4)                   | S                         | `indexer.service.ts:392-402`; RH 100ms blocks §3.4                                               | While-loop `indexBatch` until cursor ≥ head−confirmations, bounded by tick CPU budget                                          |
|   8 | Instrument money telemetry: deposits/mo, re-mints/user, avg deposit, keeper gas spend, RPC CU by method | Med — replaces every ASSUMPTION in §5–6 with data                           | M                         | §6.1 inputs are guesses; D1 is chain-qualified-ready (`chain-id` guards exist)                   | Add counters to deposit-estimate/record paths + keeper execution log (`gasUsed` column exists, `db/schema.ts:63`)              |
|   9 | Keeper subsidy policy per chain (min deposit for subsidized TP/SL; L1 user-pays default)                | Med — prevents negative-margin L1 positions (§8)                            | S (policy) / M (contract) | §8 breakeven sizes; `keeper-signer.ts:73` 0.05 ETH floor is the only guard today                 | Owner decision: subsidy matrix by chain×size; encode min-`amountIn` gate in `canExecuteTpSlOrder` (`keeper-signer.ts:325-340`) |
|  10 | Merge #344 (positions 500 fix) + #350 (SIWE POST)                                                       | Med — unblocks the retention/onboarding surfaces revenue depends on (§9)    | S (review+merge)          | `position.service.ts:97`; `useSiweAuth.ts:58` vs `auth/routes.ts:19`                             | Priority-merge ahead of feature work; they are on the deposit critical path                                                    |
|  11 | Fee on pool-creation first liquidity (Factory) or document as intentional $0                            | Low — creation is rare vs deposit flow (§1.2)                               | S                         | `AetherFactory.sol:62-114` no fee; Alps charges creation (§1.2)                                  | Owner call: either charge via router-first-liquidity UX copy, or record deliberate exemption                                   |
|  12 | Observability sampling + Workers spend caps before scale-out                                            | Low now, High at ≥100k MAU                                                  | S                         | `wrangler.jsonc:11` 100% sampling; §3.1 50 GB/mo incl.; §5.5                                     | Set sampling 0.1–0.25 at launch; enable Workers/DO spending limits (pricing pages §3.1)                                        |

---

## Appendix A — Assumptions register (single place to update with telemetry)

| #   | Assumption                       | Value used                           | Replace with                                                |
| --- | -------------------------------- | ------------------------------------ | ----------------------------------------------------------- |
| A1  | ETH/USD                          | $1,500 (range $1,433–1,510)          | Live price at funding decision                              |
| A2  | Gas price RH / L2 / L1           | 0.511 / 0.02 gwei / 1·5·20 scenarios | `eth_gasPrice` samples from keeper preflight logs           |
| A3  | Gas units per op                 | §3.5 table                           | Measured `receipt.gasUsed` (backlog #2)                     |
| A4  | API req / quotes per MAU/mo      | 150 / 20                             | Worker analytics + route counters (backlog #8)              |
| A5  | Depositor share × avg deposit    | 10% × $2,500                         | D1 deposit records (backlog #8)                             |
| A6  | Indexer event-blocks/tick/source | ~50                                  | Indexer `eventsProcessed` logs (`indexer.service.ts:41-47`) |
| A7  | Alchemy rate                     | $0.50/M CU                           | Contracted rate at signup (§3.2 discrepancy)                |
| A8  | Post-#349 quote CU               | ~200/quote                           | PR #349 bench on production-like RPC                        |

## Appendix B — Sources (accessed 2026-12-14)

Code: `main@c8f70faa4` — file:line citations inline. Gaps verified by `gh` 2026-12-14: PRs #332, #334, #339, #344, #349, #350.

External:

- Cloudflare Workers/KV/D1/R2/DO/Queues/Pages/Observability pricing —
  https://developers.cloudflare.com/workers/platform/pricing/ · /kv/platform/pricing/ · /d1/platform/pricing/ ·
  /durable-objects/platform/pricing/ · /queues/platform/pricing/ · /pages/functions/pricing/ · /observability/pricing/
- Alchemy pricing/CU — https://www.alchemy.com/pricing · https://www.alchemy.com/docs/reference/compute-units ·
  https://www.alchemy.com/docs/reference/compute-unit-costs · https://www.alchemy.com/docs/reference/pay-as-you-go-pricing-faq
- CoinGecko API pricing/limits — https://www.coingecko.com/en/api/pricing · https://docs.coingecko.com/docs/keyless-public-api
- Robinhood Chain docs/network — https://docs.robinhood.com/chain/deploy-smart-contracts ·
  https://docs.robinhood.com/chain/account-abstraction · https://goldsky.com/blog/robinhood-chain-rpc-endpoint ·
  https://blockmachine.io/robinhood-rpc · https://vote.uniswapfoundation.org/proposals/99
- Gas trackers (secondary) — https://rpcfast.com/blog/arbitrage-bot-robinhood-chain-tutorial ·
  https://chaingate.dev/gas-tracker/arbitrum · https://swiftnodes.io/arbitrum-rpc/gas ·
  https://startupik.com/gas-sponsorship-cost-pimlico-vs-alchemy-vs-biconomy-vs-coinbase
- Uniswap v4 gas/structure — https://v4.uniswap.org · https://github.com/0xClandestine/uniswap-gas
- Alps fee model (via locked plan) — `docs/exploration/alps-farm-refactor-plan.md:97-123` (alps.farm/docs/fees unreachable 2026-12-14, HTTP 522; treated as secondary via the in-repo exploration)

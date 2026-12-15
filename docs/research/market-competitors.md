# Market & Competitors: Autonomous Concentrated Liquidity on Robinhood Chain

|                  |                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Date**         | 2026-12-14 (all web sources accessed 2026-12-14 unless a source-internal snapshot date is noted)                                                                                                  |
| **Base**         | `main` @ `c8f70faa4` (deps #338 + foundation cluster merged)                                                                                                                                      |
| **Type**         | Research only — no code changes. Complements `docs/exploration/alps-farm-refactor-plan.md` (2026-07-22) with current (Dec 2026) market evidence                                                   |
| **Locked scope** | Non-custodial autonomous concentrated-liquidity platform on Uniswap v3+v4, Robinhood-Chain-first, flat 0.1% protocol fee to treasury, off-chain keeper, no token/vaults/perps (`AGENTS.md:16-26`) |

**Evidence rules.** Every AetherDEX code claim cites `file:line` on `main` @ `c8f70faa4`. Every external claim cites a URL; §11 records URL + accessed date. Claims are tagged **[FACT]** (directly supported), **[ASSUMPTION]** (inference/model input, labeled), **[RECOMMENDATION]** (judgment).

**Method limit [FACT]:** read/grep/web only — no builds, test runs, or browser installs. PR claims in §5.3 come from PR bodies cross-checked against `main` code, not re-verified by execution.

---

## 1. TL;DR — top findings

1. **[FACT] The beachhead is already crowded and AetherDEX is not wired into it.** Robinhood Chain mainnet launched 2026-07-01 with Uniswap as primary public AMM (chain `4663`) [1][2]. Alps.farm, Gamma V2 vaults, Arrakis private vaults, and Revert (live 2026-07-21) all operate there now. On `main`, the web app has no Robinhood network — wagmi networks are `[mainnet, sepolia, base, baseSepolia]` (`apps/web/src/wagmi.tsx:7`), and configuring id 4663 is still open P1 (`ROADMAP.md:28`).

2. **[FACT] Users demonstrably pay for automation, far above our price.** Gamma: 14–20% of LP trading fees earned per vault [11]. Revert: 0.15% of position assets per Auto-Range/Auto-Exit operation (or 2% of uncollected fees), 2% of compounded fees for auto-compounding [15][16][17]. Arrakis: unpublished per-client B2B fees [21]. Our flat 0.1% one-time entry fee is an order of magnitude cheaper on a like-for-like example (§7).

3. **[FACT] Our v4 differentiator is real on `main`, but only on hooked pools.** `AetherHook` records the terminal spot tick from `PoolManager` slot0, time-weighted (§5.1), and `AetherTPSL` implements dual-trigger TP/SL on it. Alps lists its v4 router as "(zap)" only; TP/SL sits on its v3 router [4][5]. Uniswap v4 core ships no pool oracle — observation storage moved to optional hooks [9]. **Constraint:** hooks attach per-pool, so automation exists only where `AetherHook` is attached — and Alps creates plain no-hook v4 pools [6]. Distribution must come through pool creation.

4. **[FACT] Three load-bearing fixes are built but not on `main`.** Positions endpoint 500s on an ambiguous-column query (`apps/api/src/services/position.service.ts:92,97`); SIWE nonce fetch uses GET against a POST-only route (`apps/web/src/hooks/useSiweAuth.ts:58` vs `apps/api/src/auth/routes.ts:19`); keeper TWAP reads lack a staleness guard and chain-qualified cache keys (`apps/api/src/workers/queue-handler.ts:186-197`). Fixes: open PRs #344, #350, #353 (§5.3).

5. **[FACT] Robinhood Chain is large, cooling, and single-DEX dominated.** DefiLlama Dec 2026 snapshots: ~$0.93–0.95B DeFi TVL; Uniswap $108.06M of $166.14M 24h DEX volume on 2026-12-13 (**65.0%**, arithmetic in §3.3); 7d volume −43% wk/wk into Dec 13 [26][27].

---

## 2. Market map

| Player                           | Type                                              | Custody model                                                                                               | Chains                                                                                 | What they charge                                                                                                                                  | Automation                                                                                          | On Robinhood?                                                 |
| -------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Alps.farm**                    | LP terminal (direct model)                        | Non-custodial; browser-built txs, position minted to user wallet, contracts hold nothing between txs [3][4] | Robinhood only (v3+v4) [3]                                                             | Flat **0.1% once** on deposits + created-pool first liquidity; close/claim/rebalance/TP-SL free; 70% → `$ALPS` buyback-burn [4]                   | Mountain ranges, single-sided zap, guided one-click rebalance, **TP/SL on v3** [3][5][8]            | Native chain                                                  |
| **Uniswap native**               | Underlying AMM + default front door               | Self-custodial [12][13]                                                                                     | 50+ incl. Robinhood [2]                                                                | Pool LP fees; Uniswap protocol fee where enabled (v4 up to 0.1% of swap, additive) [14]; no entry fee found                                       | None: mint/increase/decrease/collect/migrate; fees **not auto-compounded**, collected manually [13] | Yes — v2/v3/v4+X day one [1][2]                               |
| **Gamma Strategies**             | Automated LP vaults (+v4 limit hook, perp vaults) | Self-described non-custodial vaults; user holds vault LP tokens while manager operates position [10][11]    | 38 chains [24]                                                                         | **14–20% of trading fees earned** per vault; no deposit/withdraw fee beyond gas [11]                                                              | Auto-rebalance on triggers, compounding, depeg triggers, dual/multi-position [10]                   | Yes — Gamma V2 live; flagship vault ~$126K TVL at access [23] |
| **Arrakis Finance**              | B2B market maker for issuers                      | Self-custodial vault NFT to issuer multisig; 2-day timelock on core params [21]                             | ETH/Base/Arb/OP/BNB/Unichain/Ink/Hyperliquid/Solana listed [22]; Robinhood live (§4.4) | **Unpublished**, per-client agreement [21]                                                                                                        | Continuous rebalance, dynamic fees, price convergence, TWAP-checked rebalances [21]                 | Yes — private v4 vaults since 2026-07-03 [28]                 |
| **Revert Finance**               | Non-custodial analytics + automation              | Operator approval on user's position; ownership stays with user [16][17]                                    | ETH/Polygon/OP/Arb/BNB/Base/Unichain/Robinhood [18]                                    | Auto-compound **2% of compounded fees** [17]; Auto-Range/Exit **0.15% of position assets/op** or **2% of uncollected fees** + gas budget [15][16] | Auto-compound, Auto-Range, Auto-Exit, backtester, PnL/divergence analytics [15][18]                 | Yes — live 2026-07-21 (v3 announced) [19]                     |
| **Angel Protocol**               | Charity endowments — **not** LP automation (§4.6) | Endowment accounts                                                                                          | Terra-origin                                                                           | Historical secondary figures only [25]                                                                                                            | None relevant                                                                                       | No evidence                                                   |
| **DEX Screener / GeckoTerminal** | Analytics/discovery (adjacent)                    | Read-only indexing                                                                                          | 200+ networks [20]                                                                     | Free browse/list; projects pay for visibility, devs for API limits (§4.7)                                                                         | Trending/charts/alerts; no automation                                                               | Auto-listed                                                   |

**[FACT] Custody ≠ one thing.** Alps = position minted to wallet, nothing held between txs [3][4]. Gamma = user holds vault shares while manager operates [10][11]. Arrakis = issuer holds vault NFT, manager submits instructions [21]. Locked AetherDEX model is Alps-style (`AGENTS.md:20-21`), with a migration caveat in §5.2.

---

## 3. Robinhood Chain specifics

### 3.1 Launch state

- **[FACT]** Public mainnet **2026-07-01**; Arbitrum-stack L2 → Ethereum; ETH gas; chain `4663` [1][2]. Partner_roster by category: Uniswap (Public DEX), Rialto (PropAMM), Morpho (Lending), Lighter/Arcus (Perps), Paxos USDG, Chainlink, Alchemy/BitGo, LayerZero [1].
- **[FACT]** Day-one: Uniswap "dedicated AMM… primary public liquidity protocol"; **Pleiades** proprietary AMM for prop trading; Alchemy/BitGo/Chainlink integrations [1]. Uniswap: v2/v3/v4/UniswapX live day one (Web App, Wallet, API); Stock Tokens via AMM + UniswapX [2].
- **[FACT]** Published v4 deployments on 4663 include PoolManager `0x8366a39c…e40951`, PositionManager `0x58daec31…a04fa7`, StateView `0xf3334192…e673b` [2] — the PoolManager our deploy script still marks `TODO(#314)` to fill (`packages/contracts/script/Deploy.s.sol:27-28,47-48`).

### 3.2 User types

1. **[FACT] Retail via Robinhood Wallet.** Stock Tokens = tokenised debt securities (economic exposure, no rights in underlying shares); in Robinhood Wallet in 120+ countries (jurisdiction-dependent), 24/7 onchain, usable as lending collateral [1][2]. In-app spot access via Uniswap/Rialto/Lighter/Arcus/1inch [1]. **[ASSUMPTION]** Much flow is equity-token/USD G market-making inventory, not classic crypto yield farming.
2. **[FACT] Passive savers set the price anchor.** Robinhood Earn lends USDG via Morpho at estimated ~7% APY at launch [1]. LP APRs must be legible against a one-click ~7% alternative in the same app.
3. **[FACT] Issuers pay retainers for managed depth.** Arrakis B2B vaults [21] and Gamma private vaults [10]; on Robinhood, third-party onchain reads show Arrakis vaults pairing TSLA/NVDA/META/CRCL with USDG [28]. This segment does not pay 0.1% entry fees (§8).

### 3.3 Traction (dated snapshots — volatile)

- **[FACT]** 2026-12-13 snapshot: DeFi TVL $947.24M; stablecoins $927.77M (USDG 70.25%); 24h DEX vol $166.14M; 7d $1.986B (**−42.99% wk/wk**); #5 of 166 chains by DEX volume [27].
- **[FACT]** Same snapshot splits: Uniswap $108.06M / Aero $35.46M / RamsesX $9.8M (24h) [27]. Arithmetic: 108.06÷166.14 = **65.0%**; 30d 10.332÷14.154 = **73.0%**.
- **[FACT]** Secondary synthesis of DefiLlama (2026-12-10): Uniswap 74% of Robinhood 30d spot DEX volume ($11.24B of $15.19B, 44 DEXs) [29]. Consistent.
- **[FACT]** Version mix: Robinhood v3 TVL ~$51.9M, v3 30d vol ~$5.24B [27]; v4 TVL ~$92.3M in an aggregator view [30]. v4 leads TVL; v3 remains material → parity track justified.
- **[ASSUMPTION]** ±40% weekly swings (Dec 11→13 snapshots differ sharply [26][27]) → use 30d figures with volatility caveats, never 24h run-rates, for any TAM claim.

### 3.4 Distribution channels

- **[FACT]** Robinhood Wallet in-app DEX routing [1]; Uniswap Web App/Wallet/API from day one [2] — the default front doors.
- **[FACT]** Indexer discovery (Dexscreener/GeckoTerminal auto-listing + paid visibility, §4.7); Alps Telegram bot + token-gated agent (50,000 `ALPS` gate; previews only, execution in-wallet) [7].
- **[FACT]** Pool creation as listing surface: Alps' Impact page enumerates pools from its creator contract's onchain events [6]. Creator owns the surface — decisive for §6.2.

---

## 4. Competitor deep dives

### 4.1 Alps.farm — direct model, Robinhood-only

- **[FACT] Positioning:** "non-custodial liquidity terminal for Uniswap v3 and v4 on Robinhood Chain… built in your browser, signed in your wallet; server only reads the chain" [3]. Range = liquidity-depth "mountain" with tick snapping + live price pill [3][8].
- **[FACT] Flows:** every deposit starts single-token (auto-swap balancing slice for straddling ranges; Permit2 on v4) [5]; guided one-click rebalance (close→collect→re-mint at live price, fees roll in) [3]; pool creation with onchain opening-price re-check [6]; pools <$2,000 TVL hidden [3].
- **[FACT] Fees:** flat 0.1% on deposits through its contract + first liquidity of created pools; close/claim/rebalance/TP-SL add no platform fee; immutable, no admin raise; 70% → weekly `$ALPS` buyback-burn [4]. Contracts: v3 router (zap+TP/SL) `0xeE147478…`, v4 router (zap) `0x40f6b7ea…`, pool creator `0x229d8db5…` — verified, no owner/upgrade/pause [4].
- **[FACT] TP/SL is v3-only by construction:** deposit flow "On v3 this also marks the position for TP/SL" [5]; safety page: executions need spot **and** TWAP breach, proceeds only to owner, slippage capped 5% [8]. No v4 TP/SL claim found in Alps docs fetched.
- **[FACT] Storage/PnL:** "No database: history and cost basis live in your own browser" [8] — the exact opposite of our locked D1-indexed model (`AGENTS.md:24`): a genuine differentiator on multi-device/history, at a privacy/backend cost.
- **[FACT] Traction:** homepage TVL/volume/pool counters render client-side; no citable totals were extractable from fetched text [3]. Impact page methodology is events-based with only market-priced assets counted (WETH/USDG/ALPS); new-token pools read $0 until priced [6]. **Do not quote an Alps TVL from this pass.**
- **[FACT] Monetization adjacency:** Telegram LP copilot agent gated at 50,000 `ALPS` held; previews zaps/TP-SL, never signs [7]. Evidence that attention/automation can be token-gated — explicitly out of our scope (no token, `AGENTS.md:23`).

### 4.2 Uniswap native (Web App / Wallet / API / LP API)

- **[FACT]** On Robinhood: v2/v3/v4 + UniswapX day one; anyone can swap, provide liquidity, buy Stock Tokens [2].
- **[FACT] LP lifecycle** in official docs: mint → increase/decrease → collect → burn; fees accrue only in-range and are **not auto-compounded** ("Collect them via API `/lp/claim_fees` or decrease-with-zero on PositionManager") [13]. No auto-recenter, TP/SL keeper, or range suggestion appears in the fetched lifecycle docs [13].
- **[FACT] Fees:** swap fees to LPs pro-rata; protocol fees active since Dec 2025 — v4 up to 0.1% of swap amount _additive to swapper_, v3 ~1/6 of swap fee from LP share on enabled pools [14]. Our 0.1% entry fee is a different base (deposited principal, once) — comparisons must state the base.
- **[FACT]** v4 pools: any fee 0–100% in 0.0001% steps; dynamic-fee hooks supported [14]. Hooks optional + per-pool; developers must supply an oracle hook themselves — core has none [9].

### 4.3 Gamma Strategies

- **[FACT]** "Non-custodial, automated rebalancing vaults" on Uniswap v4/v3, Algebra etc.; offchain logic, onchain execution; triggers = price/asset-ratio (not schedule); depeg triggers where an external reference exists; private vaults available [10].
- **[FACT] Charge:** "Gamma charges between 14–20% of earned fees per vault", no deposit/withdraw caps [11]. Incentives (Merkl) pass through to LPs untaxed by Gamma [11]. GAMMA staking skims vault fees to stakers (xGAMMA) [11].
- **[FACT] Automation depth competitors lack in our locked scope:** pooled vaults (shared strategy), multi-position v4 distributions (exponential/order-book/Gaussian/triangle), dual base+limit positions on v3 [10]. This is the vault model AetherDEX has explicitly rejected (`AGENTS.md:20,51`) — a deliberate gap, not an oversight.
- **[FACT] Traction (DefiLlama, dated):** code-name "Gamma" TVL $2.19M on 2026-12-02 (all-time low), ATH $127.84M on 2024-01-03; 30d fees $21,887, protocol revenue $726.65; 38 chains, Ethereum 31.4% largest [24]. App surfaces differ (pooled-vaults page showed $2.99M TVL / $12.34M cumulative fees at access [23]) — quote DefiLlama methodology (TVL excl. staking) when citing.
- **[FACT] Robinhood:** "Gamma V2 available on Robinhood Chain — create permissionless Uniswap V4 vaults" [23]. Largest Robinhood V2 vault listed at access: ETH–SPCX ~$126.38K TVL [23]. Early, small, but live.

### 4.4 Arrakis Finance (B2B)

- **[FACT]** Self-custodial: issuer owns vault NFT (transferred to team multisig); Arrakis MM system monitors price/volatility/inventory and executes continuously; core-param changes under 2-day timelock; owner can pause/reconfigure/withdraw anytime [21].
- **[FACT] v4 hook features:** dynamic fees (raise on volatility/volume/inventory imbalance, asymmetric directional pricing) [21]; price convergence to NAV/external reference for RWAs [21]; Flagship strategy with TWAP-checked rebalances that block spike-chasing [21]; headline metrics self-reported ("4× deeper at price, ~4× lower impact on $10K, 3× fee capture vs full-range; >$5B facilitated volume, 100+ issuers") [21]. Label: vendor claims, inputs are Arrakis' own case-study framing.
- **[FACT] Pricing:** no public price list found; terms = platform/contract-disclosed or individually agreed, ex-VAT. **[ASSUMPTION]** Retainer + fee-share hybrids are typical for this segment; do not model Arrakis ARPU without a sales conversation.
- **[FACT] Robinhood:** Arrakis announced Robinhood+Uniswap enterprise liquidity 2026-07-02 [28]; third-party onchain read (HoodScan, as of 2026-09-30): factory created 16 private v4 vaults since July 2026, ~$1.8M concentrated in one syrupUSDG/USDG vault, six small stock-token/USD G vaults, rest empty, "a few dozen swaps a week" [28]. **[ASSUMPTION]** Issuer-paid depth is real but thin so far — B2B willingness-to-pay is proven globally (§4.4 vendor claims), Robinhood-specific depth is not yet demonstrated.

### 4.5 Revert Finance — closest automation comparator

- **[FACT] Robinhood launch (primary):** 2026-07-21 — "full Uniswap v3 support… positions show up… full metrics, position management, pool discovery"; early-market LP discipline framing (unpriced ranges, thin books) [19]. Homepage chain matrix additionally lists Robinhood under Uniswap v4 and Aero [18]; v4-management scope on Robinhood specifically is **[ASSUMPTION]** — not stated in the launch post.
- **[FACT] Automation + prices (primary docs):**
  - Auto-Range: withdraw + recreate same-width range centered on current price when out-of-range by user %; contract cross-verifies pool TWAP oracle vs manipulation; swaps via 0x with max-price-impact bound [15][16].
  - Auto-Exit: pre-committed withdrawal (+optional swap to one token) at target price; same TWAP cross-check [16]. This is a TP/SL equivalent built on the pool's native (v3) oracle.
  - Fees: position-assets route **0.15%** protocol fee per op + user gas budget above it (action won't fire if budget < gas); or uncollected-fees route **2%** of uncollected fees at execution [15][16]. 2023 launch post quoted 0.25% — superseded by current docs; use current docs figures [15].
  - Auto-compound: collect→swap→re-add, operator-incentivized; **2% of compounded fees** total reward (protocol + executor), reducible never increasable per v1 FAQ [17].
- **[FACT] Analytics moat:** PnL vs HODL/ETH/USD benchmarks, fee APR, divergence loss, backtester on historical data, price simulation, top-positions discovery [18][19]. This — not execution — is Revert's durable surface; automation is operator-approved per position [16].
- **[FACT] Custody nuance:** v1 auto-compounder _transfers_ the position NFT to the Compoundor contract while active (withdraw anytime) [17]; Auto-Range/Exit need `approve`/`setApprovalForAll` operator rights [16]. "Non-custodial" here = revocable operator permission, not Alps-style never-touch. Our copy should claim the narrower, stronger property only where true (§5.2).

### 4.6 "Angel Protocol" — premise correction

- **[FACT]** Angel Protocol (angelprotocol.io / Better Giving) is a **charitable-endowment** platform: donations invested in DeFi yield strategies (historically Anchor on Terra), yield streamed to charities in perpetuity. No concentrated-liquidity automation product was found in fetched sources [25]. The brief's "Angel Protocol/other LP automation" pairing appears to be a name collision. **[RECOMMENDATION]** Drop Angel from the competitor set; Revert (§4.5) is the actual "other automation" comparator. If a different "Angel" was intended, it needs re-briefing — no LP-automation firm of that name surfaced in search.

### 4.7 DEX Screener / GeckoTerminal (adjacent, not direct)

- **[FACT]** GeckoTerminal (CoinGecko): 200+ networks, 1,500+ DEXes, 6M+ tokens; free public API (30 calls/min per FAQ; other surfaces say 10/min keyless — limits shift, verify before building on it); same data sold via CoinGecko paid `/onchain` plans [20].
- **[FACT]** DEX Screener API: keyless endpoints, mostly 60 req/min (pair/search 300/min) per official reference [20].
- **[Secondary]** Project-paid visibility pricing (checked Oct–Nov 2026 by aggregators): Dexscreener Enhanced Token Info ~$299, Boost packs ~$99–$3,999; GeckoTerminal Fast Pass $199 [20]. **[ASSUMPTION]** Treat dollar figures as indicative until confirmed on the vendors' own pricing pages; the structural fact — projects pay for attention, traders browse free — is primary-sourced.
- **[RECOMMENDATION]** Our scope already locks "link to DexScreener, no standalone analytics" (`AGENTS.md:40`). Budget accordingly: discovery hygiene (correct pool creation so indexers list us) is in-scope; building a screener is not.

---

## 5. AetherDEX on `main` vs locked scope (evidence-bounded)

### 5.1 What is actually on `main` @ `c8f70faa4`

| Claim                                                 | Status                                                                           | Evidence                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Immutable flat 0.1% entry fee, no admin setter        | **[FACT] On main** (AGENTS prose still calls it Phase-4/planned — doc drift, §9) | `PROTOCOL_FEE_BPS = 10` constant + `treasury` immutable, no setter: `packages/contracts/src/router/AetherRouter.sol:36-47`; fee transferred direct to treasury `:586-599`; hook oracle-only, fee admin removed: `packages/contracts/src/hook/AetherHook.sol:23-27` |
| Time-weighted TWAP from terminal spot tick (G2.5 fix) | **[FACT] On main**                                                               | Sample = `poolManager.getSlot0` tick in `afterSwap`, not execution price: `AetherHook.sol:204-211`; `tickCumulative += lastTick*elapsed`: `:366-370`; floor-divided `getTwapTick`: `:257-279`; 1024-slot ring `:62-65`                                             |
| V4 TP/SL contract (dual trigger)                      | **[FACT] Code on main**                                                          | Owner-only proceeds, spot+TWAP dual trigger, ≤5% slippage, expiry, no funds held between txs: `packages/contracts/src/tpsl/AetherTPSL.sol:22-37`; caps `:96-100`                                                                                                   |
| Single-sided zap (v4 + v3)                            | **[FACT] Code on main**                                                          | `addLiquiditySingleSided` + dust refund: `AetherRouter.sol:284-329`; v3 atomic executor: `packages/contracts/src/router/AetherV3ZapExecutor.sol:61-88`                                                                                                             |
| Keeper reads TWAP offchain                            | **[FACT] Partial on main**                                                       | `getCurrentTwap` chain read + KV cache: `apps/api/src/workers/queue-handler.ts:184-197`; auto-recenter queue case exists `:235-236`. **But** no staleness guard, non-chain-qualified key `:194` (§5.3/#353)                                                        |
| Verification service enforces TWAP                    | **[FACT] Stub on main**                                                          | `twapPriceX18` hardcoded `null` → fails closed `twap_unavailable`: `apps/api/src/services/verification.service.ts:193-196` (PR #353 leaves this as follow-up remainder)                                                                                            |
| Robinhood Chain (4663) configured                     | **[FACT] Not on main**                                                           | Web networks exclude 4663: `apps/web/src/wagmi.tsx:7`; ROADMAP open P1: `ROADMAP.md:28`; Deploy script TODO: `Deploy.s.sol:27-28,47-48`                                                                                                                            |
| Deployed anywhere                                     | **[FACT] No**                                                                    | AGENTS: pre-deployment, Sepolia validation is Phase 0 (`AGENTS.md:8`). No production addresses in repo evidence fetched                                                                                                                                            |

### 5.2 Custody reality check (wording boundary)

- **[FACT]** Canonical NFT manager exists: ERC721 `AetherPositionManager` mints to recipient (`packages/contracts/src/position/AetherPositionManager.sol:35,64-65`).
- **[FACT]** Legacy router path still carries an internal `positionOwner` ledger (`AetherRouter.sol:61-62`); the exploration plan marks this a compatibility surface pending ownership migration (`docs/exploration/alps-farm-refactor-plan.md:277`).
- **[RECOMMENDATION]** External copy may claim "non-custodial aggregator" per locked scope, but must not claim "you always hold the Uniswap position NFT" until the router→PositionManager migration is the only path. Alps' stronger claim (mint straight to wallet [5]) is the bar.

### 5.3 Fixed in flight — NOT on main (open PRs at access)

| PR   | Title (short)                      | Defect on main (verified in code)                                                                                                                                                                                                                 | Fix in PR body                                                                                     | State at 2026-12-14 |
| ---- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------- |
| #344 | BR: api wire format byte reduction | `listByUser` filters unqualified `is_active` over a `pools` join that also has `is_active` → ambiguous-column 500: `position.service.ts:92,97`                                                                                                    | Qualify columns; +compression/ETag/compact opt-in; claims fixture bytes 86,338→9,988 gzip (−88.4%) | OPEN [31]           |
| #350 | fix(web): SIWE nonce POST          | Web fetches nonce via GET: `useSiweAuth.ts:58`; server is POST-only: `auth/routes.ts:19` → live sign-in fails                                                                                                                                     | One-line POST + method-aware test mock                                                             | OPEN [32]           |
| #353 | keeper TWAP staleness guard (#323) | Cache read ignores `updatedAt`; chain read never checks observation age; hook extrapolates idle-pool ticks (`AetherHook.sol:395-400`); key `twap:${poolId}:${window}` not chain-qualified (`queue-handler.ts:194`); window unvalidated downstream | Freshness rule (newest obs inside window), chain-qualified key, fail-closed skip, structured logs  | OPEN [33]           |

**[FACT]** All three PR bodies were read via `gh` at access; defect lines above were re-verified against `main` files. **[ASSUMPTION]** PR-reported test counts are taken at face value (no builds in this pass).

---

## 6. Gap analysis vs locked scope

### 6.1 What competitors have that users demonstrably pay for, and we lack (on main)

1. **[FACT] Unattended execution that is safe to trust.** Revert bots execute per-op [15][16]; Gamma rebalances 24/7 [10]; Alps keeper executes v3 TP/SL [8]. Ours: contract + queue path exist, but staleness guard is PR #353 and `verification.service.ts` hardcodes TWAP null (`:193-196`). Until #353 merges and verification is wired, "keeper-safe" is a contract property, not a system property.
2. **[FACT] Battle-tested PnL/divergence accounting.** Revert ships PnL vs benchmarks + divergence loss + backtester [18][19]; Alps ships browser-local cost-basis PnL [8]. Ours is locked D1-indexed, but the positions read path 500s on main (§5.3/#344) — the surface competitors monetize is currently broken for us.
3. **[FACT] Robinhood presence.** Every comparator above is live on 4663 (§§4.1–4.5); we have no chain config (above). This is the single largest gap — not a feature gap, a _presence_ gap.
4. **[FACT] Pooled/passive vaults + incentives plumbing.** Gamma vault shares + Merkl incentives [10][11]; Arrakis private vaults [21]. **Explicitly excluded by locked scope** (`AGENTS.md:20,51`) — listed so the gap is a recorded decision, not a discovery. Do not re-litigate in v1.
5. **[FACT] Range intelligence.** Revert backtester/top-positions [18][19]; Alps width presets (10–50% single-sided) + depth mountain [3][5]. Our plan has the mountain (Phase 1) but no backtest/simulation evidence requirement yet — candidate bet §8, not a launch blocker.
6. **[FACT] Issuer-facing market management.** Arrakis price-convergence/dynamic-fees for RWA/equity pools [21] maps directly onto Robinhood Stock-Token pools — a paying segment we currently address only via generic pool creation.

### 6.2 What we have (on main) that they demonstrably don't

1. **[FACT→ASSUMPTION boundary] V4-native TP/SL substrate on hooked pools.** Alps v4 = zap only [4][5]; v4 core has no oracle [9]; Revert's automation docs cross-check the _pool's_ TWAP oracle [15][16] (a v3-native feature [9]) — no primary evidence was found that Revert Auto-Range/Exit executes on v4 pools. Ours: hook records slot0 tick time-weighted (`AetherHook.sol:204-211,366-370`) + dual-trigger module (`AetherTPSL.sol:22-37`). **Inference:** first credible v4-native TP/SL/auto-recenter story — **conditional** on (a) #353 merging, (b) pools actually carrying the hook. Alps' own pool creation defaults to no-hook pools [6], which is precisely the distribution moat to attack: _create hooked pools_.
2. **[FACT] Immutable fee already in code, ahead of our own docs.** Alps parity claim ("immutable, no admin") [4] is met on main by the router constant + immutable treasury (`AetherRouter.sol:41,47`) and an oracle-only hook with no fee admin (`AetherHook.sol:23-27`) — while `AGENTS.md:8,19,23` still describe the fee/TWAP as planned/Phase-4. Code is §5.1; prose lags. (Doc-sync is backlog #9, §9.)
3. **[FACT] Server-side D1 history vs Alps browser-only.** Alps: history/cost-basis in browser, no DB [8]. Ours (locked): D1-indexed server-side (`AGENTS.md:24`). Multi-device continuity + keeper reconciliation read from chain state, never client-supplied rows (plan §9 Phase 2 gate).
4. **[FACT] Fee simplicity vs recurring takes.** One-time 0.1% of principal vs Gamma 14–20% of _earned fees every year_ [11] and Revert per-op charges [15][16]. §7 quantifies: on identical inputs ours is 28–40× cheaper in year 1 than Gamma's take. This is a positioning weapon — if keeper gas economics close (§7 caveat).

### 6.3 Strategic constraints the evidence imposes

- **[FACT] Hook-adoption constraint:** TWAP observations are per-poolId ring buffers (`AetherHook.sol:64-65`); a plain Uniswap v4 pool has none. TP/SL on arbitrary Robinhood v4 pools would need a different trigger source (e.g., offchain TWAP — manipulation/keeper-trust downgrade). **[RECOMMENDATION]** Scope v1 automation marketing to "AetherDEX hooked pools" and make hooked-pool creation the wedge (§8).
- **[FACT] Idle-pool extrapolation risk:** `_observeCumulative` extrapolates past the newest observation (`AetherHook.sol:396-400`); without #353's freshness rule an idle pool's stale tick can satisfy triggers. Never market unattended automation before #353.
- **[FACT] Distribution asymmetry:** Uniswap's own UI/API is the default front door on Robinhood [2]; a standalone terminal wins only automation/analytics users. Pool-creation + indexer hygiene (§4.7) beat ad spend.

---

## 7. Modeled fee economics — labeled estimates, inputs stated

> **[ASSUMPTION] Everything in this section is arithmetic on stated inputs, not a forecast.** No invented market sizes. Competitor rates are the primary-doc figures cited in §4.

### 7.1 Our fee identity (0.1% of deposited principal, once)

| Deposits routed (gross, cumulative) | Fee at 0.1% |
| ----------------------------------- | ----------- |
| $10,000                             | $10         |
| $100,000                            | $100        |
| $1,000,000                          | $1,000      |
| $10,000,000                         | $10,000     |

Identity: revenue = 0.001 × gross deposits. To gross $10,000 in fees requires **$10M cumulative deposits** (e.g., 1,000 users × $10,000, or 100 × $100,000 — user counts are illustrative decompositions, not projections). Swaps, closes, rebalances, TP/SL executions: $0 protocol fee (router charges deposits only, `AetherRouter.sol:25-30`).

### 7.2 Like-for-like worked example (same position, three chargers)

**Inputs:** $10,000 position; 20% fee APR → $2,000/yr LP trading fees (simple, before divergence loss/gas — Revert's own worked-example parameters [17]).

| Charger                | Basis                                          | Year-1 cost on inputs                                    |
| ---------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| AetherDEX / Alps       | 0.1% × $10,000 principal, once                 | **$10**                                                  |
| Gamma                  | 14–20% × $2,000 earned fees, recurring/yr [11] | **$280–$400 / yr**                                       |
| Revert Auto-Range/Exit | 0.15% × $10,000 per operation [15][16]         | **$15 per trigger** (+ user gas budget above fee)        |
| Revert auto-compound   | 2% × compounded fees [17]                      | ≤ **$40/yr** if all $2,000 compounded (identity ceiling) |

**[ASSUMPTION]** Year-1 ratio Gamma:AetherDEX = 28–40× on these inputs. Sensitivity: at 5% fee APR ($500/yr fees) Gamma takes $70–$100/yr — still 7–10× our one-time $10. At 50% fee APR ($5,000) Gamma takes $700–$1,000/yr (70–100×). The cheaper-ours conclusion is robust across plausible APRs; the multiple is not a constant.

### 7.3 The caveat that decides viability: keeper gas

- **[FACT]** Alps also charges $0 for TP/SL/rebalance executions [4] — a keeper funded by entry fees is the proven pattern at probation scale. Revert instead charges per-op partly to pay executor gas [15][16].
- **[ASSUMPTION]** On Robinhood Chain (Arbitrum-stack L2, ETH gas [1]), per-execution gas is the swing input. Break-even form: entry-fee revenue (0.001 × deposits) must cover Σ(executions × gas + infra). **No gas figure is asserted here** — measuring one keeper execution end-to-end is backlog #11 (§9) and gates any "free automation forever" copy.

---

## 8. Positioning recommendation + feature bets

### 8.1 Positioning (RECOMMENDATION)

> **"The LP terminal for Uniswap v3+v4 on Robinhood Chain with v4-native TP/SL and auto-recenter — on pools whose oracle we built. Non-custodial, one immutable 0.1% entry fee, no vault, no token."**

Rationale, evidence-tied:

- Do **not** out-Alps Alps on Robinhood-only zap UX: they are live, same 0.1% entry fee, same non-custodial claim [3][4]. Head-on parity is necessary but not sufficient; the defensible wedge is v4 automation on hooked pools (§6.2.1) + server-side history vs browser-only (§6.2.3).
- Lead distribution with **hooked-pool creation** (Stock-Token/USDG pairs first — the chain's flagship flow [1][2]): whoever creates the pool attaches the oracle and owns the automation surface (§§3.4, 6.3). Arbitrary-pool TP/SL marketing is prohibited by the hook constraint until a second trigger source is designed.
- Price copy must always state bases: "0.1% of what you deposit, once" vs Gamma "% of fees you earn, every year" [11] vs Revert "% per automation operation" [15]. Unbased percentages mislead in both directions.
- Robinhood-first, multi-chain second (locked): Uniswap volume split shows v3 still material on Robinhood [27] — ship v3 parity alongside v4 wedge, per plan Phase-1 parallel track.

### 8.2 Feature bets ranked by willingness-to-pay evidence strength (RECOMMENDATION)

| Rank | Bet                                                             | WTP evidence                                                                                    | Strength                                                      | Note                                                                                           |
| ---- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1    | Auto-Range / auto-recenter (attended → keeper)                  | Revert charges per op [15][16]; Gamma vault auto-rebalance core [10]; Alps guided rebalance [3] | **High** — three paid implementations                         | Our edge: TWAP-guarded v4 version on hooked pools. Needs #353 first                            |
| 2    | TP/SL / Auto-Exit                                               | Revert per-op [16]; Alps v3 keeper free-but-core [8]; Gamma v4 limit hook [10]                  | **High**                                                      | Contract exists on main; verification wiring is the gap                                        |
| 3    | Auto-compound fees                                              | Revert 2% of compounded fees [17]; Gamma compounds in vaults [10]                               | **High** (as paid feature) / Med (under our entry-only model) | Keeper-gas economics (§7.3) decide free vs per-op                                              |
| 4    | PnL + divergence analytics, price simulation/backtester-lite    | Revert core surface + backtester [18][19]; Alps PnL [8]                                         | **Medium** — paid indirectly via retention/conversion         | Our D1 model can beat browser-only [8] once #344 lands                                         |
| 5    | Range intelligence (presets, mountain, suggestions)             | Alps presets/mountain [3][5]; Revert simulation [19]                                            | **Medium** — acquisition, rarely metered                      | Necessary parity; not the wedge                                                                |
| 6    | Alerts (volume spikes, range exit, Telegram)                    | Alps alerts+bot [7][8]; plan Phase 3                                                            | **Low–Med** — bundled, rarely sole purchase reason            | Cheap on existing DO/WS; bundle with #1/#2                                                     |
| 7    | Issuer managed-liquidity (B2B: dynamic fees, price convergence) | Arrakis retainers [21]; Gamma private vaults [10]                                               | **Med–High for issuers, High effort**                         | Scope-adjacent (pool creation is locked-core; managed service is not). Post-v1 option (§9 #12) |
| —    | Vaults/passive pooled strategy                                  | Gamma/Arrakis demand proven [10][21]                                                            | **Excluded**                                                  | Locked scope rejects vaults (`AGENTS.md:20,51`). Recorded decision, not a bet                  |

---

## 9. Prioritized backlog

Effort key **[ASSUMPTION]**: S = days, M = 1–3 weeks, L = multi-week (engineering judgment, not a quote). Impact = user/market consequence if shipped.

| #   | Item                                                                                        | Impact                                              | Effort    | Evidence                                                                                           | First concrete step                                                                                           |
| --- | ------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | Merge fixed-in-flight trio #344 (positions 500), #350 (SIWE POST), #353 (TWAP staleness)    | **High** — unbreaks folio + sign-in + keeper safety | S (built) | §5.3; `position.service.ts:97`, `useSiweAuth.ts:58`, `queue-handler.ts:194`                        | Review + CI-green each PR in order #350 → #344 → #353; merge #353 before any automation copy                  |
| 2   | Configure Robinhood Chain 4663 end-to-end (wagmi/RPC/explorer/SIWE/deploy target)           | **High** — presence on beachhead                    | M         | `wagmi.tsx:7` excludes 4663; `ROADMAP.md:28`; PoolManager published [2]; `Deploy.s.sol:27-28` TODO | Add 4663 network + PoolManager `0x8366…e40951` [2] to env/chain config; smoke quote+pool read on mainnet RPC  |
| 3   | Hooked-pool creation wedge (create pool w/ `AetherHook`, seed Stock/USD G pools)            | **High** — owns automation surface                  | M         | Per-pool ring `AetherHook.sol:64-65`; Alps plain pools [6]; launch flow [1][2]                     | Factory path attaching mined hook; create 1–2 flagship hooked pools on Robinhood; verify observations accrue  |
| 4   | Wire `verification.service` TWAP (remove hardcoded null) + funded-signer/relayer model      | **High** — unattended safety gate                   | M–L       | `verification.service.ts:193-196`; PR #353 remainder [33]; plan Phase-2 gate                       | Implement chain-read verification behind signer seam; fail-closed tests (stale/missing → no execution)        |
| 5   | One-click rebalance + TP/SL creation UX on positions/portfolio                              | **High** — parity with Alps/Revert paid flows       | M–L       | Alps guided rebalance [3]; Revert Auto-Exit [16]; contract `AetherTPSL.sol:22-37`                  | Ship manual (user-signed) rebalance + TP/SL create/cancel first; keeper execution behind #1/#4                |
| 6   | Auto-recenter policy engine (Cron+Queue, TWAP-guarded)                                      | **High** — differentiator                           | L         | Queue case exists `queue-handler.ts:235-236`; Revert/Gamma WTP [10][15]                            | Port 5-policy logic with #353 freshness rule; attended-opt-in per position; per-action onchain reconciliation |
| 7   | Auto-compound (collect→swap→add)                                                            | Med–High                                            | M–L       | Revert 2% model [17]; Uniswap fees not auto-compounded [13]                                        | Prototype on v3 parity path; decide free-vs-per-op from #11 gas measurement                                   |
| 8   | PnL/divergence + price-simulation (backtester-lite)                                         | Medium                                              | M         | Revert surface [18][19]; Alps browser PnL [8]; our D1 lock                                         | Divergence-loss panel on positions (post-#344); target-price simulator on live position                       |
| 9   | Doc-sync: AGENTS/README/wagmi copy vs on-main code                                          | Low                                                 | S         | Fee/TWAP "planned" prose `AGENTS.md:8,19,23` vs §5.1 code; "Lean spot DEX" `wagmi.tsx:42`          | Separate small docs PR (not this research PR): align scope lines to §5.1 evidence                             |
| 10  | Discovery hygiene: indexer listing check (Dexscreener/GeckoTerminal), pool links            | Medium                                              | S–M       | Auto-listing mechanics [20]; lock `AGENTS.md:40`                                                   | After #3 pools trade, verify Dexscreener/GeckoTerminal pair pages; link out, don't rebuild screener           |
| 11  | Keeper gas-economics spike (measure 1 execution; break-even vs 0.1% entry)                  | **High** (decision-gating)                          | S         | §7.3; Revert funds gas per-op [15][16]; Alps free executions [4]                                   | Time+cost one TP/SL + one recenter execution on Robinhood testnet/mainnet fork; publish break-even deposits   |
| 12  | (Post-v1 option) Issuer managed-liquidity pilot (dynamic-fee hooked pools for Stock Tokens) | Med                                                 | L         | Arrakis B2B [21]; Robinhood vault reads [28]                                                       | One design-partner issuer conversation; scope price-convergence via Chainlink feeds [1] before any build      |

---

## 10. Open questions (no evidence found in this pass)

1. **[ASSUMPTION]** Does Revert Auto-Range/Auto-Exit execute on Uniswap **v4** pools (any chain), or v3/Aero only? Docs fetched describe pool-TWAP cross-checks [15][16] and the Robinhood launch post is v3-scoped [19]; homepage matrix lists v4+Robinhood [18]. Needs a primary confirmation before Birch-vs-Revert v4 claims are used externally.
2. **[ASSUMPTION]** Alps' current TVL/volume/users: counters are client-rendered [3]; Impact totals not extractable. Onchain enumeration via creator contract [6] is doable but out of read-only scope here.
3. **[ASSUMPTION]** Arrakis per-client fee levels and Robinhood vault count today (Sept read: 16 vaults, ~$1.8M concentrated [28]). B2B pricing requires direct inquiry.
4. **[ASSUMPTION]** Whether Robinhood Wallet/Uniswap UI route _LP_ flows off-app (deep links) or whether standalone terminals must win 100% of acquisition themselves — no primary source found; affects §8 distribution assumptions.

---

## 11. Sources (accessed 2026-12-14 unless noted)

Code (base `main` @ `c8f70faa4`): `AGENTS.md`, `ROADMAP.md`, `docs/exploration/alps-farm-refactor-plan.md`, `packages/contracts/src/hook/AetherHook.sol`, `.../router/AetherRouter.sol`, `.../router/AetherV3ZapExecutor.sol`, `.../tpsl/AetherTPSL.sol`, `.../position/AetherPositionManager.sol`, `packages/contracts/script/Deploy.s.sol`, `apps/api/src/services/position.service.ts`, `apps/api/src/services/verification.service.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/workers/queue-handler.ts`, `apps/web/src/hooks/useSiweAuth.ts`, `apps/web/src/wagmi.tsx`.

Web:

1. Robinhood launch announcement — https://robinhood.com/newsroom/robinhood-accelerates-global-expansion-robinhood-chain-mainnet-stock-tokens-agentic-trading (2026-07-01); ecosystem docs — https://docs.robinhood.com/chain
2. Uniswap launch post — https://blog.uniswap.org/robinhood-chain-is-live (2026-07-02); v4 deployments (4663) — https://developers.uniswap.org/docs/protocols/v4/deployments
3. Alps home + getting started — https://alps.farm/ ; https://alps.farm/docs/getting-started (chain 4663, <$2K pools hidden)
4. Alps fees — https://alps.farm/docs/fees (0.1% once, immutable, 70% $ALPS buyback-burn, contract addresses)
5. Alps providing liquidity — https://alps.farm/docs/providing-liquidity (single-token, Permit2, v3 TP/SL marking)
6. Alps create-pool + impact — https://alps.farm/docs/create-pool (plain no-hook v4 pools); https://alps.farm/docs/impact (events-based counting)
7. Alps agent — https://alps.farm/agent (50,000 ALPS gate, preview-only)
8. Alps ranges/safety — https://alps.farm/docs/ranges ; https://alps.farm/docs/safety (spot+TWAP, owner-only, 5% cap; browser-local history)
9. Uniswap hooks (optional, per-pool; oracle must be supplied by hook) — https://developers.uniswap.org/docs/protocols/v4/concepts/hooks ; https://developers.uniswap.org/docs/protocols/v4/concepts/architecture
10. Gamma docs — https://docs.gamma.xyz/gamma/lp-vaults/introduction ; https://docs.gamma.xyz/gamma/features/strategies ; https://docs.gamma.xyz/gamma/lp-vaults/strategies/v4-multiposition-strategies
11. Gamma FAQ/fees — https://docs.gamma.xyz/gamma/lp-vaults/faq/using_gamma (14–20% of earned fees, no caps)
12. Uniswap concentrated liquidity — https://docs.uniswap.org/concepts/protocol/concentrated-liquidity
13. Uniswap liquidity lifecycle — https://developers.uniswap.org/docs/liquidity/overview (manual collect, no auto-compound)
14. Uniswap fees — https://developers.uniswap.org/docs/get-started/concepts/fees (protocol fees; v4 ≤0.1% additive)
15. Revert Auto-Range — https://docs.revert.finance/revert/auto-range (0.15% / 2% fee routes, TWAP cross-check)
16. Revert Auto-Exit — https://docs.revert.finance/revert/auto-exit (target-price exit, operator approval)
17. Revert auto-compounder — https://docs.revert.finance/revert/auto-compounder + performance-improvement (2% of compounded fees; $10K/20% worked example)
18. Revert home/intro — https://revert.finance/ ; https://docs.revert.finance/revert (chain matrix incl. Robinhood, automation suite, backtester)
19. Revert Robinhood launch — https://paragraph.com/@revertfinance/revert-is-live-on-robinhood-chain (2026-07-21, v3 scope)
20. GeckoTerminal API — https://apiguide.geckoterminal.com/introduction ; https://www.geckoterminal.com/dex-api ; DEX Screener API — https://docs.dexscreener.com/api/reference ; paid-visibility figures (secondary, checked Oct–Nov 2026): https://jumpbit.io/en/resources/compare/dexscreener-vs-geckoterminal , https://flexe.io/blog/dex-screener-tools/
21. Arrakis docs — https://docs.arrakis.finance/arrakis-pro ; https://docs.arrakis.finance/dynamic-fees ; https://docs.arrakis.finance/flagship ; https://docs.arrakis.finance/supported-dexs ; terms — https://arrakis.finance/terms-of-service
22. Arrakis supported chains — https://docs.arrakis.finance/supported-chains
23. Gamma app surfaces (snapshots at access) — https://app.gamma.xyz/vaults ; https://gamma.xyz/ (Robinhood V2 vaults, ETH–SPCX ~$126K)
24. Gamma DefiLlama (snapshot 2026-12-02) — https://defillama.com/protocol/gamma (TVL $2.19M, ATH $127.84M 2024-01-03, 30d fees $21,887)
25. Angel Protocol — https://ukraine.better.giving/ap-litepaper.pdf ; https://intercom.help/better-giving/en/articles/6656112-the-better-giving-alliance (charity endowments; not LP automation)
26. Robinhood Chain DefiLlama (snapshot 2026-12-11) — https://defillama.com/chain/robinhood-chain (TVL $930.8M, DEX 24h $326.1M)
27. Robinhood Chain DefiLlama (snapshot 2026-12-13) — https://defillama.com/chain/robinhood-chain ; DEX splits — https://defillama.com/dexs/chain/robinhood-chain (Uniswap $108.06M / $166.14M)
28. Arrakis Robinhood (third-party onchain read, as of 2026-09-30) — https://hoodscan.co/project/arrakis ; announcement — https://x.com/ArrakisFinance/status/2072772865871794348 (2026-07-02)
29. DEX rankings synthesis of DefiLlama (2026-12-10) — https://castlelabs.io/research/dex-rankings (Uniswap 74% Robinhood 30d)
30. Robinhood protocol aggregator view (secondary) — https://www.cryptensive.com/dashboards/robinhood-chain-ecosystem-3d (v4 TVL ~$92.3M)
31. PR #344 — https://github.com/irfndi/AetherDEX/pull/344 (OPEN; positions-500 fix + wire reduction)
32. PR #350 — https://github.com/irfndi/AetherDEX/pull/350 (OPEN; SIWE nonce POST)
33. PR #353 — https://github.com/irfndi/AetherDEX/pull/353 (OPEN; keeper TWAP staleness guard, #323)

_End of report._

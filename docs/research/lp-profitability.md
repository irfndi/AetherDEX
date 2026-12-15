# LP Profitability — When Does an AetherDEX Position Actually Make Money?

|                    |                                                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**         | Research only — no code changes                                                                                                                                                               |
| **Base**           | `main` @ `c8f70faa4` (deps #338 + foundation cluster merged)                                                                                                                                  |
| **Date**           | 2026-12-14                                                                                                                                                                                    |
| **Scope**          | Position-level economics: AetherDEX LP vs Uniswap-direct vs holding. Distinct from protocol unit economics (the flat 0.1% entry fee to treasury, locked in AGENTS.md:23).                     |
| **Locked context** | Non-custodial autonomous concentrated-liquidity platform on Uniswap v3+v4, Robinhood-Chain-first (AGENTS.md:18,22), off-chain keeper (AGENTS.md:21), no token/vaults/perps (AGENTS.md:28-53). |

## How to read this document

- **FACT (code)** — a claim about this repo on `main`, cited `file:line`.
- **FACT (external)** — a claim from a cited source, URL + accessed 2026-12-14.
- **ASSUMPTION / MODEL** — an input chosen for arithmetic. No model output is a forecast.
- **RECOMMENDATION** — a proposal; never presented as current behaviour.

**On-main vs in-flight.** Three relevant fixes are open PRs, **not** on main, and are
treated as such throughout: #344 (positions-list 500), #350 (SIWE nonce POST),
#353 (keeper TWAP staleness guard). See §10.

---

## 0. Executive answer

**FACT (external):** An LP position's return decomposes into a market-risk ("beta")
component and a microstructural ("alpha") component: _accrued fees minus losses to
arbitrageurs_ (Milionis et al., arXiv:2208.06046, accessed 2026-12-14 —
https://arxiv.org/abs/2208.06046). The second component is **loss-versus-rebalancing
(LVR)**: the shortfall versus a strategy that copies the pool's trades at market
prices (a16z Frontier summary of the same paper, accessed 2026-12-14 —
https://a16zfrontier.com/posts/article/lvr-quantifying-the-cost-of-providing-liquidity-to-automated-market-makers/).

**RECOMMENDATION (the identity the product should compute and display):**

```
Net PnL vs holding  =  Fees collected + unclaimed fees
                     − |LVH|            (divergence loss vs hold, endpoint-based)
                     − gas (mint/collect/close/re-mint/zaps, all legs)
                     − protocol entry fee (0.1% of gross, per AetherDEX deposit)
                     − zap swap-leg cost (pool fee + price impact on the swapped slice)
                     ± financing/rounding/dust

Net alpha vs hedging = Fees − LVR − (same costs)

Position makes money vs holding  ⇔  Fees > |LVH| + all-in costs
Position makes money vs a hedged book ⇔ Fees > LVR + all-in costs
```

`LVH` (loss-versus-holding, a.k.a. impermanent/divergence loss) depends only on
entry and exit prices; `LVR` depends on the **path**. A chop round-trip
(price leaves and returns) has `LVH = 0` but `LVR > 0` — fees can be entirely
consumed by adverse selection while an LVH-only dashboard shows "no loss"
(FACT (external), a16z summary above). Any profitability feature that shows only
one of the two benchmarks is incomplete.

**Vs Uniswap-direct:** the position math is identical — AetherDEX does not change
pool economics. The deltas are operational, and they cut both ways (§7):
automation raises in-range time `u` and removes manual multi-tx friction, but
adds the 0.1% entry fee (v4 router path), keeper gas/latency, and trigger risk.
**On-main caveat (FACT (code)):** the "users keep their NFTs" model is not yet
universal — router-ledger positions exist (`positionOwner`/`positionLiquidity`
ledger, `packages/contracts/src/router/AetherRouter.sol:61-62,327-328`), and the
exploration plan states router positions remain a compatibility surface until
the ownership migration completes (`docs/exploration/alps-farm-refactor-plan.md:277`).
Profitability copy must not promise a custody/return experience the legacy path
hasn't reached.

**Bottom line (RECOMMENDATION):** There is no width, fee tier, or chain on which
an LP "makes money" in general. There are regimes: high fee volume relative to
active liquidity, low realised volatility per unit of fee turnover, high
in-range fraction, position size large enough that gas is a rounding error, and
enough holding time for fees to exceed divergence + costs. §2–§4 quantify each
leg; §8 gives the verdict on whether today's schema can even measure them
(it mostly cannot yet).

---

## 1. Fee income: APR by range width and volume

### 1.1 Mechanics

**FACT (external):** Concentrating liquidity in a finite interval raises the
position's share of fees for the same capital _while the price is in range_; when
price exits the interval the position's liquidity is inactive and earns nothing;
on re-entry it earns again (Uniswap developer docs, Concentrated Liquidity,
accessed 2026-12-14 — https://developers.uniswap.org/docs/get-started/concepts/liquidity-providers/concentrated-liquidity).

**FACT (external):** One tick = 0.01% price step (`1.0001^tick`); tick spacing is
tied to the pool fee tier — deeper/low-fee pools allow closer ticks (same source;
fee-tier/spacing relation also in Uniswap v3 whitepaper, accessed 2026-12-14 —
https://app.uniswap.org/whitepaper-v3.pdf).

### 1.2 Model (ASSUMPTION-labelled)

Let `f` = pool fee tier (fraction), `Vol_active` = daily volume routed through
ticks where this position is active, `s` = position share of active liquidity,
`V` = position value, `u` = in-range fraction of time, `k` = concentration
multiplier vs putting the same capital full-range (≈ share uplift from narrower
range; depends on the pool's actual tick-liquidity distribution — **not** a
constant of nature).

```
Fees/day            = s · f · Vol_active
Gross fee APR (g)   = 365 · f · (Vol_pool / TVL_active) · k · u
```

The trap: quoting `g` with `u = 1` and a favourable `k` annualises a snapshot.
Narrow range ⇒ high `k`, low `u`, high exit frequency. §3 prices the other side.

**MODEL table — gross fee APR before LVH/LVR, gas, and the 0.1% entry fee.**
Inputs are scenarios, not measurements. Arithmetic executed 2026-12-14.

| Pool fee `f` | Vol/TVL_active per day | Base APR (k=1, u=1) | k=5   | k=20   | k=100   |
| ------------ | ---------------------- | ------------------- | ----- | ------ | ------- |
| 0.05%        | 0.10                   | 1.8%                | 9.1%  | 36.5%  | 182.5%  |
| 0.30%        | 0.10                   | 10.9%               | 54.8% | 219.0% | 1095.0% |
| 0.30%        | 0.01                   | 1.1%                | 5.5%  | 21.9%  | 109.5%  |
| 1.00%        | 0.01                   | 3.6%                | 18.2% | 73.0%  | 365.0%  |
| 0.05%        | 1.00                   | 18.2%               | 91.2% | 365.0% | 1825.0% |

Read the k=100 column correctly: it is _"while in range, today, if volume
persists"_ — multiply by the true `u` (often ≪1 for such ranges) and subtract
§3 losses before calling it a return.

**FACT (code):** AetherDEX's own pool rows carry `fee`, `tvl_usd`,
`volume_24h_usd`, `fees_24h_usd` (`apps/api/src/db/schema.ts:34,40-42`), and the
pools UI displays fee tier + TVL/Vol/Fees 24h (`apps/web/src/routes/pools.tsx:199-204`).
But see §8: on main the indexer never updates those three USD aggregates live, so
any APR derived from them today would be arithmetic on seeded/static values.

---

## 2. Impermanent loss vs LVR for concentrated ranges

### 2.1 Full-range anchor (FACT (external))

For a v2-style full-range position, divergence loss vs holding in terms of price
ratio `r = P1/P0` is `2√r/(1+r) − 1` (Uniswap developer docs, Understanding
Returns, accessed 2026-12-14 —
https://developers.uniswap.org/docs/protocols/v2/concepts/understanding-returns;
the same page tabulates −0.6% at 1.25×, −2.0% at 1.50×, −5.7% at 2×, −13.4% at
3×, −20.0% at 4×, −25.5% at 5×). Recomputed identically 2026-12-14:
1.25× → −0.62%, 1.5× → −2.02%, 2× → −5.72%, 3× → −13.40%, 5× → −25.46%.

### 2.2 Concentrated-range LVH (MODEL — pure interval math, executed)

For range `[Pa,Pb]`, liquidity `L`, price `P` (token1 per token0):
inside the range the position holds `x = L(1/√P − 1/√Pb)`,
`y = L(√P − √Pa)`, value `V_LP(P) = x·P + y`; below `Pa` it is 100% token0,
above `Pb` 100% token1. LVH compares `V_LP(P1)` with holding the entry basket
valued at `P1`. Table: entry `P0 = 1`, log-symmetric ranges `Pa = P0/(1+d)`,
`Pb = P0(1+d)`, no fees, no rebalancing, single price move.

| Range | −50%    | −25%    | −10%   | +10%   | +25%    | +50%    | +100%   |
| ----- | ------- | ------- | ------ | ------ | ------- | ------- | ------- |
| ±1%   | −33.17% | −14.07% | −5.03% | −4.52% | −10.89% | −19.80% | −33.17% |
| ±5%   | −32.51% | −13.23% | −4.09% | −3.59% | −10.01% | −19.01% | −32.51% |
| ±10%  | −31.71% | −12.19% | −2.95% | −2.44% | −8.94%  | −18.05% | −31.71% |
| ±25%  | −29.40% | −9.23%  | −1.31% | −1.07% | −5.87%  | −15.28% | −29.40% |
| ±50%  | −25.84% | −5.59%  | −0.76% | −0.62% | −3.37%  | −11.01% | −25.84% |
| ±100% | −19.53% | −3.50%  | −0.47% | −0.39% | −2.11%  | −6.90%  | −19.53% |

How to read this: (a) once price exits a narrow range, LVH vs hold keeps growing
with the move — the position is a one-way directional bet that already sold its
upside (token1-only above range) or caught a falling asset (token0-only below);
(b) asymmetry between −x% and +x% rows is the log-symmetric range + denomination
choice, not an error; (c) **fees must exceed the cell's |LVH| plus costs for the
position to beat holding over that single move.** A ±10% range hit by a +25%
move needs >8.9% cumulative fees over the position life just to break even vs hold.

### 2.3 LVR: the path-dependent cost (FACT (external))

LVR accumulates trade-by-trade as arbitrageurs trade against stale pool prices;
in the Milionis et al. continuous-time model normalised LVR for a constant-product
pool is `σ²/8` per unit time (`σ` = volatility): at 5% daily vol that is
3.125 bps/day (≈11%/yr), and covering it at a 30 bps fee tier requires daily
volume ≈10.4% of pool assets; at 10% daily vol, 4× that volume
(a16z summary, accessed 2026-12-14 — URL in §0; recomputed: `(0.05²/8)/0.003 =
0.104`, `(0.10²/8)/0.003 = 0.417`).

Three consequences for concentrated ranges, stated at the level the literature
supports:

1. **LVR scales with marginal liquidity per dollar.** Instantaneous LVR is
   linear in the pool's liquidity density at the current price (same source).
   Concentrating raises density per dollar of position value — the same `k` that
   multiplies fees multiplies the adverse-selection rate per dollar. Narrowing
   a range is **not** free fee APR; it scales both sides of the race
   `fees vs LVR`, and the fee tier vs `σ²` decides the winner.
2. **Intra-pool competition matters.** Uniswap's FLAIR research adds that LPs
   compete with each other: positions that stay in-range during high-fee periods
   capture share from passive ones (Uniswap blog, "A Metric to Evaluate LP
   Competitiveness in AMMs", 2023-06-05, accessed 2026-12-14 —
   https://blog.uniswap.org/metric-evaluate-lp-competitiveness-amm). Automation
   is therefore partly _relative_ — if every LP rebalances instantly, nobody's
   fee share rises; the product sells staying-in-range, not magic.
3. **Empirically, most v3 LPs did not profit.** Heimbach, Schertenleib &
   Wattenhofer ("Risks and Returns of Uniswap V3 Liquidity Providers", AFT'22)
   find v3 LP returns "can vary wildly", simple profitable strategies exist only
   in negligible-volatility pools at modest returns, and significant returns
   require active management and added risk (arXiv:2205.08904, accessed
   2026-12-14 — https://arxiv.org/abs/2205.08904). This is the single most
   important external prior for marketing copy: **do not market returns from
   this product category without position-level backtests (§9).**

Gamma's own docs make the narrower operational point: concentrated liquidity
_amplifies_ price-change effects and requires constant monitoring/adjustment
(Gamma docs, Concentrated Liquidity FAQ, accessed 2026-12-14 —
https://docs.gamma.xyz/gamma/lp-vaults/faq/concentrated-liquidity.md).

---

## 3. Gas per rebalance and breakeven time

### 3.1 Cost structure by chain (FACT (external))

- **Robinhood Chain (4663):** fee = L2 execution (gas × L2 gas price,
  "typically very low and stable") + L1 data fee ∝ calldata size, varying with
  Ethereum congestion; both bundled in `eth_estimateGas` (Robinhood Chain docs,
  Gas & Fees, accessed 2026-12-14 — https://docs.robinhood.com/chain/gas-and-fees).
  Robinhood Chain is an Arbitrum Orbit L2 posting to Ethereum with ETH as gas
  token (same docs site, Connecting, accessed 2026-12-14 —
  https://docs.robinhood.com/chain/connecting). Note `ROADMAP.md:28` still lists
  configuring chain 4663 (RPC/explorer/SIWE) as an **open owner action** — the
  beachhead chain is not yet wired in code on main.
- **Arbitrum:** same two-component structure (child-chain execution + parent-chain
  calldata, Brotli-estimated), total fee = basefee × (gas + L1 component)
  (Arbitrum docs, Gas and fees, accessed 2026-12-14 —
  https://docs.arbitrum.io/how-arbitrum-works/deep-dives/gas-and-fees).
- **Ethereum L1:** no L1-data component, but execution gas is priced in a
  congested auction. Historical anchor only: Gamma (2021-07-15) estimated
  ~350,000 gas to set/remove one v3 position, so a rebalance ≈ 2 such txs, with
  USD cost dominated by congestion × ETH price × reset frequency
  (https://medium.com/gamma-strategies/the-costs-of-uniswap-v3-active-management-7dd1c160fdd,
  accessed 2026-12-14). Adams (2024) finds cheaper/faster chains improve
  gas-adjusted execution and LP fee returns for Uniswap v3
  (arXiv:2403.09494, accessed 2026-12-14 — https://arxiv.org/abs/2403.09494).

This document deliberately asserts **no current point gas price for any chain**:
those are live market values, and the breakeven below is parameterised by gas
cost so it stays correct as they move.

### 3.2 Breakeven formula (MODEL)

One rebalance cycle = close + collect + (zap swap if needed) + re-mint.
Let `C` = all-in USD gas for one cycle, `V` = position value, `g` = gross fee
APR while in range (§1.2), `u` = in-range fraction.

```
Fees/day                 = V · g · u / 365
Days to recover one cycle T_be = C / (V · g · u / 365)
Days to recover entry fee      = 0.001 · V / (V · g · u / 365) = 0.365 / (g·u)   [g as fraction]
```

**MODEL table — days to recover one rebalance cycle (`u = 1`; divide g by u in
practice, so halve u ⇒ double every entry).** `C` rows are scenario inputs
spanning L2-cheap to L1-expensive regimes, **not** price claims.

| Position `V` | Gross APR while in-range `g` | C=$0.10 | C=$1  | C=$10  | C=$50   |
| ------------ | ---------------------------- | ------- | ----- | ------ | ------- |
| $1,000       | 10%                          | 0.4 d   | 3.7 d | 36.5 d | 182.5 d |
| $1,000       | 50%                          | 0.1 d   | 0.7 d | 7.3 d  | 36.5 d  |
| $1,000       | 200%                         | 0.0 d   | 0.2 d | 1.8 d  | 9.1 d   |
| $10,000      | 10%                          | 0.0 d   | 0.4 d | 3.7 d  | 18.2 d  |
| $10,000      | 50%                          | 0.1 d*  | 0.1 d | 0.7 d  | 3.6 d   |
| $10,000      | 200%                         | 0.0 d   | 0.0 d | 0.2 d  | 0.9 d   |
| $100,000     | 10%                          | 0.0 d   | 0.0 d | 0.4 d  | 1.8 d   |

\* $10,000/50%/$0.10 rounds to 0.07 d. Entry-fee hurdle alone (0.1% of `V`):
3.6 days of fees at g=10% (u=1), 0.7 d at 50%, 0.2 d at 200% — small next to a
single expensive rebalance cycle, but it is paid on **every** AetherDEX-routed
v4 deposit, so frequent re-mints through the router re-pay it unless the path
is fee-exempt (see §7.1 for exactly which paths charge).

Rule of thumb for the UI (RECOMMENDATION): a rebalance is only worth firing
when _expected incremental fees while re-entered_ exceed `C + re-entry costs +
expected incremental LVR during the re-entry window`. A drift/cooldown policy
that ignores `C` will destroy small positions on expensive chains while looking
"active". **FACT (code):** the keeper already has gas-price ceiling plumbing
(`maxGasPriceGwei`, `apps/api/src/lib/keeper-signer.ts:61-62,122,466-468`) and a
funded-signer preflight estimating gas (`keeper-signer.ts:450-453`) — but no
policy compares expected fees against estimated cycle cost (§8).

---

## 4. Adverse selection and toxic flow around TP/SL triggers

### 4.1 The position-level problem (FACT (external))

LVR _is_ adverse selection: informed arbitrageurs trade against the pool when
its price is stale relative to the market; the LP is systematically the wrong
side (a16z/Milionis, §0). A TP/SL keeper adds a second, _predictable_ flow on
top: everyone can infer that at trigger price `θ`, a keeper will execute a
market-direction swap (close position / sell proceeds) with bounded slippage.
Attackers who can move spot cheaply (low-liquidity pool, short window) get an
option to manufacture or front-run that flow. The standard mitigations — dual
spot+TWAP trigger, minimum observations, conservative windows, liquidity gates
— are exactly what the exploration plan lists for oracle manipulation
(`docs/exploration/alps-farm-refactor-plan.md:393`), and Uniswap's v3 oracle
docs make the general point that long observation history raises manipulation
cost (accessed 2026-12-14 —
https://developers.uniswap.org/docs/protocols/v3/concepts/price-oracles;
note the same page states **Uniswap v4 ships no built-in oracle** — AetherHook
is AetherDEX's substitute substrate).

### 4.2 What main actually does (FACT (code))

**Hook read path extrapolates.** `_observeCumulative` returns, for any target
at/after the newest observation, `last.tickCumulative + last.tick × (target −
last.timestamp)` (`packages/contracts/src/hook/AetherHook.sol:395-399`); the
`observe()` doc comment says so explicitly (`AetherHook.sol:234-235`).
`getTwapTick` then divides the cumulative delta by the window
(`AetherHook.sol:257-278`) and `getCurrentTwap` converts to price
(`AetherHook.sol:285-287`). Consequence: after a long idle gap, the newest
observation is ancient, yet `getCurrentTwap(pool, W)` returns a TWAP dominated
by that stale terminal tick held forward — it does **not** revert. The on-chain
TP/SL gate catches reverts and skips (`packages/contracts/src/tpsl/AetherTPSL.sol:336-343,345-349`),
but an extrapolated stale TWAP does not revert, so the on-chain dual trigger
(`AetherTPSL.sol:352-372`) shares the hole.

**Keeper read path on main has no freshness check.** The queue handler reads a
KV TWAP (`apps/api/src/workers/queue-handler.ts:360-374`), falling back to a
chain read that caches `{price, updatedAt}` under the **unqualified** key
`twap:${poolId}:${window}` with 300s TTL (`queue-handler.ts:193-197`), but the
cache consumer only extracts `price` (`queue-handler.ts:364-366`) — `updatedAt`
is ignored, `getLatestObservation` is never called, the window is unvalidated
downstream, and the key collides across chains (poolIds are deterministic).
Spot likewise comes from a chain-agnostic KV key `poolSpot:${poolId}`
(`queue-handler.ts:344-358`). The evaluation itself is a correct dual trigger
(`queue-handler.ts:643-666`), but both inputs can be stale/cross-chain.

**The formal specs model the fixed design, not main.** `KeeperTriggerSafety.tla`
requires spot **and** TWAP breach **and** `twapFresh` **and** `obsCount ≥ 2`
(`formal/tla/KeeperTriggerSafety.tla:29,61-63`), with persistence standing in
for time-weighting (`:16-18`); fixed mode must pass, legacy must violate
(`formal/tla/README.md:46,76-80`). `TwapBuffer.tla` proves only monotonicity/
cumulative consistency (`formal/tla/TwapBuffer.tla:86-93`) — no freshness.
The Lean fee spec proves only fee arithmetic (`formal/lean/AetherFormal/Fee.lean:44-103`).
Per the TLA README's own limitations, these verify the _models_, not byte-for-byte
code equivalence (`formal/tla/README.md:112-114`). **Do not cite the specs as
evidence the deployed keeper is stale-safe.**

**Underside on main:** `VerificationService.verifyTrigger` still hardcodes
`twapPriceX18 = null` and fails closed with `twap_unavailable`
(`apps/api/src/services/verification.service.ts:189-198`); a grep of
`apps/api/src` finds no caller of `verifyTrigger` outside its own definition
(`verification.service.ts:72,170,263`). And `KeeperService.tick` only counts
orders — trigger evaluation is explicitly not implemented there
(`apps/api/src/services/keeper.service.ts:267-272`), while
`evaluateVolatility` is a permissive stub returning `shouldExecute: true`
(`keeper.service.ts:177-189`). The real evaluation path is cron→queue
(`queue-handler.ts`), which is where §4.2's gaps live.

### 4.3 Window-length trade-off (RECOMMENDATION synthesis)

- **Too short:** TWAP ≈ spot ⇒ dual trigger ≈ single trigger; manipulation
  cost falls; stale-extrapolation risk worst (newest obs may be far outside a
  short window yet still extrapolated over it).
- **Too long:** trigger fires late — a stop-loss exits after the adverse move,
  realising worse prices than the trigger level (the "stop" is a market exit,
  not a guaranteed price); hedging benefit decays.
- **Keeper latency compounds lag:** cron cadence is 5 minutes
  (`keeper.service.ts:11`); queue + RPC + submission add more. Effective
  trigger lag = TWAP window lag + detection lag + execution slippage.
- **Toxic-flow corollary:** a _predictable_ recenter rule (fixed drift bps,
  fixed cooldown — `queue-handler.ts:538-547,588-591`) is sandwichable within
  the user's slippage tolerance; slippage caps bound loss but do not prevent
  extraction (the plan's Tier A/B analysis,
  `docs/exploration/alps-farm-refactor-plan.md:296-300`). Private submission
  must precede unattended automation.

### 4.4 Fixed in flight — PR #353 (not on main)

Per the PR body (accessed 2026-12-14, https://github.com/irfndi/AetherDEX/pull/353):
adds a freshness rule (newest observation inside the window, else refuse),
chain-qualified TWAP keys (`twap:${chainId}:${poolId}:${window}`), fail-closed
window validation (1..3600), structured stale/unavailable logs, order stays
pending. It explicitly leaves `verification.service.ts`'s hardcoded-null TWAP
untouched as a follow-up. Until it merges, §4.2 describes production-code
behaviour on main verbatim.

---

## 5. Single-sided zap costs and slippage

### 5.1 v4 zap (FACT (code))

`addLiquiditySingleSided` pulls the **gross** input, charges the 0.1% entry fee
to treasury **before** swap/mint, and requires the swap leg to fit in the net
(`packages/contracts/src/router/AetherRouter.sol:303-308`; fee constant
`AetherRouter.sol:38-41`, charge at `:595` per
`apps/api/src/lib/protocol-fee.ts:5-9`). Economics of one zap, in order:

1. Protocol fee: `0.1% × gross` (floored; zero if gross < 1000 base units —
   `protocol-fee.ts:22-24,66-68`).
2. Swap leg: pool fee `f` on `swapAmountIn` plus price impact. AetherDEX's
   quote engine computes exact-input output and price impact over tick state
   (`apps/api/src/services/quote-engine.ts:61-75,186-227`), so this leg _is_
   estimable server-side — but the liquidity endpoint on main only returns the
   protocol-fee breakdown, no zap estimate (`apps/api/src/routes/liquidity.ts:84-103`).
3. Slippage bounds: `minSwapAmountOut`, `minAmount0/1`, deadline
   (`AetherRouter.sol:289-295,314-325`). Too tight ⇒ revert (gas spent, no
   position); too loose ⇒ sandwich extraction within tolerance (§4.3).
4. Dust: unused **net** tokens refunded (`AetherRouter.sol:264-274` semantics;
   single-sided dust refund `:329`). Refunds are net of fee
   (`protocol-fee.ts:20-21`) — users must not be shown gross-return numbers.

For an in-range recentering zap the swapped slice is roughly half the deposit
(MODEL), so at `f = 0.30%` the pool-fee drag is ≈0.15% of position value per
zap **before** price impact — i.e. one zap costs ~1.5× the protocol entry fee
in pool fees alone. Repeated zaps at high frequency are a fee bleed.

### 5.2 v3 zap (FACT (code)) — pricing asymmetry to resolve

`AetherV3ZapExecutor.zap` swaps via the canonical v3 router and mints via the
v3 position manager, enforcing `amountOutMinimum`/`amount0Min/1Min`/deadline
and refunding only the delta it introduced
(`packages/contracts/src/router/AetherV3ZapExecutor.sol:88-149,163-182`).
**No protocol-fee charge appears in that contract** — `fee` there is solely the
pool fee tier (`AetherV3ZapExecutor.sol:112,170`). The v4 router charges 0.1%
on deposits; the v3 executor charges 0%. Whether intentional or a gap, UI/copy
must not state a uniform 0.1% "on deposits" across protocols until this is
reconciled.

### 5.3 Rebalance is not automatically a zap (FACT (code))

`AetherPositionManager.rebalancePosition` closes and re-mints atomically in one
unlock (`packages/contracts/src/position/AetherPositionManager.sol:194-220`),
with post-hoc min/max checks that revert the whole tx
(`AetherPositionManager.sol:146-149`) — the atomicity the TLA spec models
(`formal/tla/README.md:48,105-108`). But there is **no swap leg**: closed
proceeds are taken and re-minted (`:204-220`), topped up only by pulling fresh
funds up to caller caps (`:121-133`). An out-of-range position is ~100% one
token (§2.2); recentering it in-range needs both tokens, so unless the user
supplies the missing side (or a separate zap/swap is composed), the re-mint
proportion differs from a fresh two-sided deposit. Marketing "one-click
rebalance, no swap needed" is therefore only true when proceeds composition
already matches the new range within caps. Also note the position manager
explicitly ignores `modifyLiquidity`'s fees-accrued return in these paths
(`AetherPositionManager.sol:173,192,209,224`) — fee accounting for v4 positions
is not reconstructed anywhere on main (§8).

### 5.4 vs Uniswap-direct (RECOMMENDATION framing)

|                        | Uniswap-direct (manual)                                     | AetherDEX path on main                                                         |
| ---------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Entry fee              | pool fee only (on swap leg if zapping via Universal Router) | +0.1% protocol fee on v4-router gross deposits; 0% observed on v3 zap executor |
| Txs per rebalance      | close/collect, swap, mint (+approvals)                      | 1 atomic tx if composition fits caps; else +funds/swap                         |
| Stranded-proceeds risk | real (failed step between txs)                              | none within `rebalancePosition` (atomic revert)                                |
| Slippage control       | wallet/router params                                        | on-chain mins + deadline; keeper path adds trigger predictability              |
| Automation             | none                                                        | keeper exists but TP/SL/auto-recenter are gated/stubbed in places (§4.2, §8)   |

---

## 6. Worked regimes: when each side wins (MODEL synthesis)

| Regime                                                       | vs holding                                                       | vs hedged/rebalanced                       | Why                                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------- |
| Stable pair, ±0.1–1% range, price stays in, low vol          | **keeps fees** (IL≈0)                                            | ≈ fees − small LVR                         | `u≈1`, `σ²` tiny; gas is the only real drag — size must cover §3              |
| Choppy mean-reverting pair, moderate range                   | often wins if turnover high                                      | marginal: LVR accumulates every round-trip | fees from churn vs LVR from churn; fee tier vs σ² (§2.3)                      |
| Trending asset, narrow range, no rebalance                   | **loses** (§2.2 cells)                                           | loses                                      | position exits range, becomes directional single-asset bet; fees stop (`u→0`) |
| Trending asset, narrow range, auto-recenter                  | may win if re-entry fees > cycle gas + LVR per cycle (§3.2 test) | same test                                  | each cycle must repay `C`; trending ⇒ frequent cycles ⇒ gas bleed             |
| Wide/full range, high-vol asset                              | loses slowly vs hold on big moves                                | loses LVR at σ²/8 rate                     | needs Vol/TVL ≥ §2.3 thresholds                                               |
| Any range, tiny position, expensive chain                    | loses                                                            | loses                                      | `C/V` dominates (§3.2: $1k position, $50 cycle, 10% APR ⇒ 182 d/cycle)        |
| Any range, large position, cheap-gas L2, high Vol/TVL_active | the only regime where "LP income" is a robust description        | same                                       | all hurdles simultaneously cleared — still regime-dependent, not a promise    |

---

## 7. What AetherDEX adds vs Uniswap-direct — and what it must prove

**RECOMMENDATION:** Sell AetherDEX as _friction removal + measurement_, not
returns: (1) atomic rebalance (no stranded intermediate state — FACT, §5.3);
(2) zap composition with explicit mins (FACT, §5.1–5.2); (3) keeper automation
_once_ #353-class freshness + verification wiring land (currently partial, §4);
(4) honest net-of-everything PnL (§8 features). The 0.1% entry fee is a certain
cost to the user (FACT, §5.1) — positioning must show it buying measurable
savings (gas/txs avoided, in-range time gained) exceeding 0.1% + zap drag, per
position size. On small positions on cheap chains it may not; say so in-product
via the §3 breakeven calculator rather than hiding it.

---

## 8. Data-availability verdicts for proposed profitability features

Schema/code facts first (all FACT (code), main):

- **Pools:** indexer `Initialize` inserts pool with `tvl/volume24h/fees24h = 0`
  (`apps/api/src/services/indexer.service.ts:223-239`); `Swap` upserts reusing
  existing `tvlUsd/volume24hUsd/fees24hUsd` unchanged (`indexer.service.ts:258-273`).
  `sqrtPriceX96/currentTick/liquidity` are overwritten in place — no history.
- **Swaps:** stored with amounts + block timestamp, `amountUsd: null`
  (`indexer.service.ts:277-286`). The v4 Swap event _decodes_ `sqrtPriceX96`,
  `tick`, `liquidity`, pool `fee` (`apps/api/src/services/indexer-events.ts:48-58,107-121`)
  but persistence keeps only the latest pool row — the time series passes through
  the indexer and is discarded.
- **Gas:** `transactions.gas_used/gas_price` columns exist
  (`apps/api/src/db/schema.ts:63-64`; migration
  `apps/api/migrations/0001_initial_schema.sql:66-67`), but `recordSwap` inserts
  neither (`apps/api/src/db/queries.ts:151-160`). TP/SL execution rows have an
  optional `gasUsed` (`apps/api/src/services/tp-sl.service.ts:144,413-415`).
- **Positions/fees:** schema carries `feesEarnedToken0/1` + cost basis
  (`schema.ts:84-87`). v3 (`apps/api/src/services/v3-position-reducer.ts:47-65`):
  `collect` events add to fees, `increase` adds to cost basis; `decrease` does
  **not** reduce cost basis (no lot accounting), and collect amounts that bundle
  principal after a decrease would be counted as fees. v4 reconcile updates
  **only** owner/ticks/liquidity (`apps/api/src/db/queries.ts:240-260`;
  reader returns no fee fields, `apps/api/src/services/v4-position-reader.service.ts:50-62`),
  and v4 `ModifyLiquidity` events persist `amount0/amount1/tokenId = null`
  (`indexer.service.ts:289-306`). New positions start with fees `'0'`
  (`apps/api/src/services/position.service.ts:104-113`).
- **Prices:** `price_cache` holds one current USD price per (token, chain)
  (`apps/api/migrations/0006_chain_qualified_price_cache.sql:1-7`) — no history
  table. The portfolio UI already admits USD PnL waits for price snapshots
  (`apps/web/src/routes/portfolio.tsx:280-282`).
- **Keeper inputs:** policy rows carry drift/cooldown
  (`apps/api/src/services/keeper.service.ts:19-32`); a deterministic replay
  harness exists for policy evaluation
  (`apps/api/src/observability/keeper-replay.ts:1-20`) — useful for backtesting
  _policies_, not position PnL.

| Proposed feature                                                  | Verdict on main                           | Missing piece (first concrete step in §11)                                                                                                                                                  |
| ----------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fee-vs-IL dashboard (per position: fees vs LVH vs hold line)      | **Blocked for v4; partial for v3**        | v4 fees never populated; no price/tick history; no hold-basket snapshot at entry                                                                                                            |
| Rebalance-threshold simulator (net benefit vs drift/cooldown/gas) | **Buildable as MODEL**                    | needs §3 formula + live gas estimate + vol estimate; keeper already estimates gas at submission (`keeper-signer.ts:450-453`) but no fee-benefit comparator exists                           |
| Net-of-gas PnL                                                    | **Blocked**                               | receipts never enriched into `gas_used/gas_price` for swaps/liquidity txs                                                                                                                   |
| Range-ROI backtest from indexer data                              | **Blocked as-is; raw material exists**    | retain per-swap tick/sqrtPrice/liquidity append-only + token price history; then §9 protocol                                                                                                |
| Pool fee-APR display                                              | **Misleading today**                      | `fees24hUsd` static/seeded (§8 pools); TWAP/volume aggregates must be computed from retained swaps                                                                                          |
| Playground (exists)                                               | **Illustrative only, correctly labelled** | static basket valuation, fee proxy = 1%-move⇔1×turnover (`apps/web/src/lib/playground.ts:195-207,242`), no gas/LVH/LVR; UI discloses (`apps/web/src/routes/playground.tsx:170-176,327-330`) |

---

## 9. Backtest/simulation required before marketing any return (RECOMMENDATION)

1. **Retention first:** append-only per-pool observations (timestamp, tick,
   sqrtPriceX96, liquidity, fee) from the already-decoded Swap event
   (`indexer-events.ts:107-121`); per-position snapshots at mint/rebalance;
   receipt gas per user tx; token USD price history (not just `price_cache`).
2. **Walk-forward only:** choose ranges/thresholds on data strictly before the
   evaluation window; report per-regime (stable/volatile/trending/chop)
   distributions — median net PnL vs hold, % positions net-positive after all
   costs, fees−LVR, in-range fraction `u`, rebalances per month, gas drag %.
   Never a single APR number.
3. **Model the real path:** keeper cron latency (5 min,
   `keeper.service.ts:11`), TWAP windows, slippage mins via the existing quote
   engine (`quote-engine.ts:186-255`), zap legs priced (§5.1), protocol fee per
   actual path (§5.2 asymmetry resolved first), and failed-tx gas.
4. **Benchmarks side by side:** vs hold (LVH), vs continuously rebalanced hedge
   (LVR proxy), vs Uniswap-direct manual simulation of the same ranges.
5. **Gate:** no return/APR marketing until (1)–(4) pass on Robinhood + one
   mature chain with the §10 fixes merged. This follows the external prior
   (§2.3, Heimbach et al.) that sophisticated-player results do not generalise
   to retail defaults.

---

## 10. Fixed in flight (open PRs, NOT on main) + compliance copy audit

### 10.1 In-flight fixes verified via PR bodies (accessed 2026-12-14)

| PR                  | Bug on main (FACT (code))                                                                                                                                              | Fix in flight                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| #344 positions 500  | `listByUser` filters unqualified `is_active` while joining `pools` (also has `is_active`) → ambiguous-column SQLite error (`position.service.ts:79-102`, filter `:97`) | PR #344 body: qualifies columns; also compression/ETag/compact pagination                                                                        |
| #350 SIWE POST      | web fetches nonce with default GET (`apps/web/src/hooks/useSiweAuth.ts:58`) vs POST-only route (`apps/api/src/auth/routes.ts:19`)                                      | PR #350 body: POST + method-aware test mock                                                                                                      |
| #353 TWAP staleness | §4.2 (extrapolation, ignored `updatedAt`, unqualified key)                                                                                                             | PR #353 body: freshness-inside-window refusal, chain-qualified keys, 1..3600 validation; leaves `verification.service.ts` null-TWAP as follow-up |

### 10.2 UI copy audit (FACT (code) — grep of `apps/web/src`, 2026-12-14)

**No** "APR/APY/yield/passive income/profit" return claims were found in the web
UI. Findings are subtler:

| Copy                                                              | Location                                                                                                                                                       | Risk                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Earned fees · raw units" + raw token amounts, no USD/PnL context | `portfolio.tsx:265-268,272-282`                                                                                                                                | Medium: v4 fee fields are never populated (§8) so this can show 0 for earning positions (or v3 collect-as-fees overstates). Label as indexed-collected, add unclaimed-on-chain read, or hide until §8 lands |
| "Protocol fee: Free" on rebalance                                 | `positions.tsx:338-339,356`                                                                                                                                    | Low–medium: true for protocol fee, but gas still applies. Recommended: "No protocol fee; network gas applies"                                                                                               |
| Pool "Fees 24h"/fee-tier badges                                   | `pools.tsx:199-204`, `pools.$poolId.tsx:122-128`                                                                                                               | Low: factual pool aggregates (if live); add "gross pool fees — before impermanent loss, gas, and your share" qualifier before any sorting by "fees" is framed as attractiveness                             |
| Playground "Est. fees" column                                     | `playground.tsx:369-396` (via `playground.ts:242`)                                                                                                             | Low: assumption disclosed at `playground.tsx:327-330`, simulation-only banner `:170-176`, fallback sample pools disclosed `:185-189`. Keep; add gas/LVH lines when §8 simulator lands                       |
| "earn more fees with same capital" style claims                   | docs only (`docs/exploration/alps-farm-refactor-plan.md:241` marketing-grade claim, already scoped there; README carries "planned, gated" at `README.md:5,73`) | Low on web, medium in docs/marketing: keep the gating qualifiers verbatim in any external copy; §2.3's capital-efficiency claim is true only conditional on staying in range                                |

---

## 11. Prioritized backlog

| #   | Item                                                                                                                                                      | Impact                                                                   | Effort            | Evidence                                                                                                 | First concrete step                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | Merge #353-class TWAP freshness (or equivalent) before any unattended TP/SL                                                                               | Critical — stale trigger can fire on extrapolated tick (§4.2)            | S (in flight)     | `AetherHook.sol:395-399`; `queue-handler.ts:360-374`; PR #353                                            | land PR; add idle-pool regression test                                                        |
| 2   | Retain append-only pool tick/swap series + price history                                                                                                  | Critical — unlocks every profitability feature (§8)                      | M                 | indexer discards decoded series (`indexer-events.ts:107-121` → `indexer.service.ts:258-273`)             | new `pool_observations` table; persist from Swap event in `persistV4`                         |
| 3   | Enrich tx receipts (gas_used/gas_price, amount_usd)                                                                                                       | High — net-of-gas PnL impossible without (§8)                            | S–M               | columns exist (`schema.ts:63-64`), `recordSwap` omits (`queries.ts:151-160`)                             | receipt fetch in indexer/settlement path; backfill columns                                    |
| 4   | Populate v4 position amounts/fees/cost-basis (StateView fees + collect events) + fix v3 reducer lot accounting                                            | High — fee-vs-IL dashboard + portfolio correctness                       | M                 | `queries.ts:240-260`; `v3-position-reducer.ts:47-77`; `indexer.service.ts:289-306`                       | extend `V4PositionReader` with fee growth; FIFO lots in reducer                               |
| 5   | In-product breakeven calculator (position size × expected gross APR × gas ⇒ T_be; §3.2) shown before mint/rebalance, incl. "rebalance not worth it" state | High — prevents gas-bleed on small positions                             | S                 | formula §3.2; gas estimate exists (`keeper-signer.ts:450-453`)                                           | pure TS function + UI line in liquidity/rebalance flows; wire live gas estimate               |
| 6   | Fee-vs-LVH/LVR dashboard per position (hold benchmark + fees − costs)                                                                                     | High — the core honesty feature (§0)                                     | M (after 2–4)     | entry snapshot missing today; portfolio UI defers USD PnL (`portfolio.tsx:280-282`)                      | snapshot entry basket at mint; compute LVH from retained series                               |
| 7   | Rebalance policy benefit gate: only fire when expected fees > cycle cost + entry-fee re-pay                                                               | High — keeper currently drift/cooldown only (`queue-handler.ts:538-591`) | M                 | no fee-benefit comparator in keeper/auto-recenter (`auto-recenter.service.ts:68-75` detection gated off) | add expected-fees estimator to policy eval; log skipped-for-economics decisions               |
| 8   | Resolve v3-zap vs v4-router protocol-fee asymmetry; publish per-path fee map in UI                                                                        | Medium — pricing/copy integrity (§5.2)                                   | S (decision) + XS | v4 charges (`AetherRouter.sol:38-41`), v3 executor doesn't (`AetherV3ZapExecutor.sol:88-149`)            | owner decision; mirror in `protocol-fee.ts` semantics + copy                                  |
| 9   | Wire verification.service TWAP (remove hardcoded null) or delete dead surface; add caller                                                                 | Medium — fail-closed dead code invites bypass (§4.2)                     | S                 | `verification.service.ts:189-198`, no src callers                                                        | implement via #353 freshness helper; unit test dual trigger                                   |
| 10  | §9 backtest protocol on retained data; publish methodology (no APR marketing until gate passes)                                                           | Medium (trust) / High (marketing claims)                                 | L                 | Heimbach prior (§2.3); retention items 2–4 prerequisites                                                 | implement walk-forward harness reusing keeper replay (`keeper-replay.ts:1-20`) + quote engine |
| 11  | Copy fixes: "Earned fees" labelling, "Protocol fee: Free" → "+ gas applies", Fees-24h qualifier                                                           | Low–Medium — compliance (§10.2)                                          | XS                | `portfolio.tsx:265`; `positions.tsx:338`; `pools.tsx:204`                                                | copy-only PR after #344/#350 web branches settle                                              |
| 12  | Configure Robinhood (4663) + measure real cycle gas there                                                                                                 | Medium — breakeven inputs become empirical (§3.1)                        | M                 | open item `ROADMAP.md:28`; fee structure docs §3.1                                                       | RPC/explorer wiring; instrument one mint+rebalance cycle, record gas                          |

---

## Sources (external, all accessed 2026-12-14)

1. Uniswap Developer Docs — Concentrated Liquidity. https://developers.uniswap.org/docs/get-started/concepts/liquidity-providers/concentrated-liquidity
2. Uniswap Developer Docs — Understanding Returns (v2 impermanent-loss formula/table). https://developers.uniswap.org/docs/protocols/v2/concepts/understanding-returns
3. Uniswap v3 Whitepaper (fee tiers / tick spacing). https://app.uniswap.org/whitepaper-v3.pdf
4. Uniswap Developer Docs — Price Oracles (v3 observation model; v4 has no built-in oracle). https://developers.uniswap.org/docs/protocols/v3/concepts/price-oracles
5. Milionis, Moallemi, Roughgarden, Zhang — Automated Market Making and Loss-Versus-Rebalancing, arXiv:2208.06046. https://arxiv.org/abs/2208.06046
6. Milionis et al. — LVR: Quantifying the Cost of Providing Liquidity to AMMs, a16z Frontier (2022-09-19, updated 2024-09-09). https://a16zfrontier.com/posts/article/lvr-quantifying-the-cost-of-providing-liquidity-to-automated-market-makers/
7. Milionis, Adams, Wan — A Metric to Evaluate LP Competitiveness in AMMs (FLAIR), Uniswap Blog, 2023-06-05. https://blog.uniswap.org/metric-evaluate-lp-competitiveness-amm
8. Heimbach, Schertenleib, Wattenhofer — Risks and Returns of Uniswap V3 Liquidity Providers, arXiv:2205.08904 (AFT'22). https://arxiv.org/abs/2205.08904
9. Adams — Layer 2 be or Layer not 2 be: Scaling on Uniswap v3, arXiv:2403.09494. https://arxiv.org/abs/2403.09494
10. Gamma Strategies — The Costs of Uniswap v3 Active Management, 2021-07-15 (~350k gas per position set/remove; reset-frequency vs congestion analysis). https://medium.com/gamma-strategies/the-costs-of-uniswap-v3-active-management-7dd1c160fdd
11. Gamma Docs — Concentrated Liquidity FAQ. https://docs.gamma.xyz/gamma/lp-vaults/faq/concentrated-liquidity.md
12. Robinhood Chain Docs — Gas & Fees (L2 execution + L1 data fee). https://docs.robinhood.com/chain/gas-and-fees
13. Robinhood Chain Docs — Connecting (Arbitrum Orbit L2, ETH gas, chain 4663 context). https://docs.robinhood.com/chain/connecting
14. Arbitrum Docs — Gas and fees (two-component fee). https://docs.arbitrum.io/how-arbitrum-works/deep-dives/gas-and-fees
15. Alps.farm homepage/docs referenced via the in-repo exploration catalog (`docs/exploration/alps-farm-refactor-plan.md:47-64,99-110`); direct fetch of alps.farm failed 2026-12-14 (HTTP 522), so no Alps claim in this document relies on live Alps pages.
16. Open PRs (state/bodies accessed 2026-12-14): #344 https://github.com/irfndi/AetherDEX/pull/344 · #350 https://github.com/irfndi/AetherDEX/pull/350 · #353 https://github.com/irfndi/AetherDEX/pull/353

_Modeled tables in §1.2, §2.2, §3.2 were computed by executing the stated formulas
with the stated inputs on 2026-12-14; they are arithmetic, not measurements or
forecasts. Code citations are to `main` @ `c8f70faa4` unless marked in-flight._

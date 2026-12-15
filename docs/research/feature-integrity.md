# Feature Integrity — Locked-Scope Journey Audit (main @ c8f70faa4)

|            |                                                                                                                                                                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status** | Research only — no code changes                                                                                                                                                                                                                                |
| **Base**   | `main` `c8f70faa4` (deps #338 + foundation cluster merged)                                                                                                                                                                                                     |
| **Date**   | 2026-12-14                                                                                                                                                                                                                                                     |
| **Scope**  | Every locked-scope feature in `AGENTS.md:18`: spot swap, visual range, single-sided zap, one-click rebalance, pool creation, PnL/history, real-time charts, token search, wallet connect (SIWE), slippage/MEV, TP/SL + auto-recenter (Phase 2), explorer links |
| **Method** | Full-journey trace per feature: web route/component → API client → API route/service → contract/chain → tests → error/empty states. Code claims cite `file:line` on main. External claims cite URL + access date 2026-12-14.                                   |

**Legend:** **FACT** = verified in code at the cited line or fetched primary source.
**ASSUMPTION** = inference requiring a fork/live test to settle. **RECOMMENDATION** = proposed fix.
Modeled numbers are labeled **MODEL** with their inputs. Nothing here was built or run.

> **ON-MAIN vs OPEN-PR discipline.** On-main reality is the baseline. Three fixes exist only in open PRs and are
> listed under [Fixed in flight](#fixed-in-flight--not-on-main), never credited to main: **#344** positions-500 fix,
> **#350** SIWE POST fix, **#353** keeper TWAP staleness guard.

---

## 0. Executive verdict

**FACT:** The money-moving contracts are substantially real (swap, zap, TP/SL execution, factory, TWAP oracle),
and several API trust boundaries are genuinely strong (swap `/record` on-chain verification, TP/SL creation
verification). The breakage concentrates in **wiring and units**: the deployed configuration defaults to a wrong
quote engine, the backend's spot/trigger prices are in different units than the contracts', three backend
services are dead code with passing tests, and two headline user journeys (sign-in, positions list) are broken
on main by one-line mismatches that unit-test mocks concealed. **Every feature is either broken, gated, or
misconfigured-by-default on main; none is incomplete because its contract is missing.**

| Feature               | Verdict on main                                    | Worst integrity gap                                        | Severity |
| --------------------- | -------------------------------------------------- | ---------------------------------------------------------- | -------- |
| Spot swap             | **BROKEN-BY-DEFAULT** (works only after G5 config) | Legacy 1:1 quote fallback is the default path              | S1       |
| Visual range          | **DEGRADED**                                       | Mountain always renders "Pool depth data unavailable"      | S2       |
| Single-sided zap (V4) | **BROKEN-BY-CONSTRUCTION** (ASSUMPTION: fork test) | Fee-blind sizing + zero-salt position collision            | S1       |
| Single-sided zap (V3) | **GATED** (honest)                                 | Builders exist, UI never calls them                        | S2       |
| One-click rebalance   | **INTENT-ONLY** (honest)                           | Contract rebalance exists; web never submits               | S2       |
| Pool creation         | **INTENT-ONLY** (honest)                           | Never submits; API price-guard exists unused               | S2       |
| PnL / history         | **BROKEN + ABSENT**                                | Positions endpoint 500s; no USD PnL anywhere               | S1       |
| Real-time charts      | **WRONG-CHAIN**                                    | DexScreener always Ethereum; no Robinhood mapping          | S2       |
| Token search          | **WORKS except beachhead**                         | Empty on chain 4663 (no default-list tokens)               | S2       |
| Wallet connect (SIWE) | **BROKEN**                                         | Web GET vs server POST-only nonce; session never hydrated  | S1       |
| Slippage / MEV        | **PARTIAL / MISLABELED**                           | Cap bypassed by web payload; "privately" submits publicly  | S1       |
| TP/SL + auto-recenter | **BACKEND-ONLY, UNIT-BROKEN**                      | No UI; keeper spot in wrong units; recenter never executes | S1       |
| Explorer links        | **ABSENT**                                         | Zero explorer URLs in the web app                          | S2       |

**Severity key:** S1 = money-at-risk (wrong execution, failed protection, custody divergence) or total journey
breakage. S2 = user-facing breakage/degradation without direct fund loss. S3 = cosmetic/doc drift.

### Cross-cutting FACTS (affect every journey)

1. **Nothing is deployed; defaults are the dangerous ones.** All contract addresses empty, D1/KV ids literal
   placeholders: [wrangler.jsonc:20](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/wrangler.jsonc:20),
   [wrangler.jsonc:133-169](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/wrangler.jsonc:133).
   `QUOTE_ENGINE_MODE=auto` + empty `STATE_VIEW_ADDRESS` selects the legacy approximation (see §1);
   `INDEXER_ENABLED=false` (wrangler.jsonc:155) freezes pool/position data at seed values (§6).
2. **Robinhood Chain (4663) appears nowhere in product code.** `grep 4663|robinhood` over `apps/` = 0 matches;
   wagmi networks are `[mainnet, sepolia, base, baseSepolia]`
   ([wagmi.tsx:7](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/wagmi.tsx:7)).
   FACT external: Robinhood Chain is chain **4663**, RPC `https://rpc.mainnet.chain.robinhood.com`, explorer
   `robinhoodchain.blockscout.com` — [Robinhood official support, accessed 2026-12-14](https://robinhood.com/us/en/support/articles/robinhood-chain-mainnet).
   The beachhead chain cannot be selected in the wallet modal, quoted, charted, or linked to.
3. **`@effect/rpc` end-to-end (locked decision 8) is not implemented.** The shared contract is one RPC in
   [rpc.ts:4-9](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/shared/src/rpc.ts:4) (`listPools` only);
   web imports only its Schemas/types and calls REST via `fetch`
   ([api.ts:35-46](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/lib/api.ts:35));
   API has zero RPC-server code (`grep RpcGroup|RpcServer` in `apps/api/src` = 0). The doc comment claiming a
   "TanStack-Query resolver … typed end-to-end" describes schema decoding, not RPC transport
   ([pools-query.ts:7-14](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/lib/pools-query.ts:7)).
   Consequence: every journey hand-rolls fetch + ad-hoc response guards, which is exactly where the
   GET/POST mismatch (§9) hid.
4. **Three Effect services are dead code with green tests.** `VerificationService`, `AutoRecenterService`, and
   `KeeperService.tick` have no production callers — their `Live` layers are referenced only by tests
   (`grep …Live` over `apps/` hits only `test/` files and their own definitions). The live keeper path is
   Cron→Queue in `workers/` (§11). Tests passing on dead code is negative evidence: coverage metrics overstate
   journey coverage.
5. **Chain-qualification is half-done.** D1 keys carry `chain_id` (good), but keeper KV keys do not:
   `twap:${poolId}:${window}` ([queue-handler.ts:194](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:194)),
   `poolSpot:${poolId}` ([cron-handler.ts:377](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/cron-handler.ts:377)).
   V4 pool ids are deterministic and collide across chains — the exact hazard `AGENTS.md:24` warns about.
6. **AGENTS.md is stale in both directions (doc-vs-code drift):**
   - "Read path is not yet a true oracle … samples per-swap execution prices" (`AGENTS.md:19`) — **superseded**:
     the hook records terminal slot0 ticks, time-weighted ([AetherHook.sol:204-211](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/hook/AetherHook.sol:204),
     [:334-370](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/hook/AetherHook.sol:334)).
   - "Fee made immutable … removing the setter (Phase-4 change, until then owner-adjustable)" (`AGENTS.md:23`) —
     **already landed**: `PROTOCOL_FEE_BPS = 10` constant, immutable treasury, no setter
     ([AetherRouter.sol:38-47](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:38));
     hook is oracle-only with admin removed ([AetherHook.sol:23-27](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/hook/AetherHook.sol:23)).
     **RECOMMENDATION:** sync AGENTS.md (sister PR #351 by title does this; still open).

---

## 1. Spot swap

**Journey:** `/swap` ([swap.tsx:14](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:14))
→ raw `fetch GET /quote` debounced ([swap.tsx:84-92](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:84))
→ `POST /build` {quote, recipient} ([swap.tsx:143-147](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:143))
→ wallet `sendTransaction` ([swap.tsx:156-161](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:156))
→ `AetherRouter.swapExactTokensForTokens` (slippage + deadline enforced on-chain,
[AetherRouter.sol:165-168](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:165))
→ receipt wait → `POST /record` with Bearer token ([swap.tsx:181-197](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:181))
→ API re-verifies receipt + sender on-chain before persisting
([swap.ts:303-317](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/swap.ts:303)). Error/empty states exist (quote error alert, record-retry banner swap.tsx:381-389).

**Gaps**

- **S1 — Default quote is fiction.** With `STATE_VIEW_ADDRESS`/`RPC_URL` unset (wrangler defaults), the reader
  reports `not_configured` and `mode=auto` silently degrades to constant-product with **both reserves =
  pool `liquidity`** ([swap.service.ts:246-248,290](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/swap.service.ts:246)).
  **MODEL** (inputs: WETH 18dec/USDC 6dec, spot $3,000): paying 1 WETH (`1e18` raw) quotes ≈`1e18` raw USDC
  out = **$1 trillion displayed** vs $3,000 real; the reverse quotes $3,000 `3000e6` raw in → ≈`3000e6` raw
  WETH = 0.000000003 WETH out. One direction always reverts on `minAmountOut`; the other displays nonsense
  and executes at market within tolerance. The real V4 engine exists (StateView window ±64 ticks/side =
  128 probes/quote, fail-closed `price_out_of_range` beyond it:
  [swap.ts:113](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/swap.ts:113),
  [chain-state-reader.ts:283](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/chain-state-reader.ts:283)) —
  but it is opt-in config, and large swaps crossing the window simply fail.
- **S2 — Dead primary button.** Disconnected state renders `<Button>Connect Wallet</Button>` with **no
  `onClick`** ([swap.tsx:355-358](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/swap.tsx:355);
  `Button` is a plain `<button>` spread, [Button.tsx:30-37](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/ui/Button.tsx:30)).
  The header WalletConnect works; the swap page's own CTA does not.
- **S2 — Hardcoded balance.** `Balance: 0.0` literal on both fields
  ([SwapAmountField.tsx:27](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/swap/SwapAmountField.tsx:27));
  no balance read, no max, no insufficient-balance pre-check (discovered via revert).
- **S3 — `recipient` is decorative.** `/build` validates it, `buildCalldata` drops it; the contract pays
  `msg.sender` ([AetherRouter.sol:171](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:171)).
  Harmless in the web flow (sender = connected wallet), false for direct API callers.
  Also `buildCalldata` trusts client-supplied `amountIn/minAmountOut` with only expiry + pool-exists checks
  ([swap.service.ts:328-350](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/swap.service.ts:328)) —
  self-harm only, but it nullifies the server-side MEV cap (see §10).
- **Tests:** quote-engine differential + swap-service + record suites exist (api `test/services/quote-engine.test.ts`,
  `test/new/quote-differential.test.ts`, `test/swap-record.test.ts`). E2E `swap.spec.ts` asserts only that the
  amount input strips non-numerics ([swap.spec.ts:8-14](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/test/e2e/swap.spec.ts:8)) —
  no quote/sign/record journey is exercised end-to-end anywhere.

## 2. Visual range selection ("mountain")

**Journey:** pool detail → `LiquidityForm` → `RangeSelector` (two range inputs + numeric tick fields,
[LiquidityForm.tsx:306-335](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:306)).
Snapping to `tickSpacing` is implemented ([RangeSelector.tsx:18-22,96-98](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/RangeSelector.tsx:18));
window is ±24 spacing steps around current tick.

**Gaps**

- **S2 — The mountain is always empty.** `liquidityDistribution` is optional and the sole caller never passes
  it ([LiquidityForm.tsx:306-315](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:306)),
  so the fallback text "Pool depth data unavailable" renders unconditionally
  ([RangeSelector.tsx:48-52](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/RangeSelector.tsx:48)).
  No API endpoint serves tick-depth distributions (indexer stores only current tick/liquidity per swap,
  [indexer.service.ts:258-273](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/indexer.service.ts:258)).
  The headline Alpine interaction is two sliders over a blank box. **Tests:** `RangeSelector.test.tsx` covers
  snapping/clamping of the pure component; nothing asserts data reaches it.
- **S3 —** Handles are stacked range inputs, not drag-on-mountain; usable but not the promised UX. Price
  labels absent (ticks only).

## 3. Single-sided zap

**Journey (V4):** `LiquidityForm.submit` ([LiquidityForm.tsx:117-219](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:117))
→ approve exact `amountIn` ([LiquidityForm.tsx:192-206](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:192))
→ binary-search swap split via **12× API `/quote` calls** ([v4-liquidity.ts:154-190](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/lib/v4-liquidity.ts:154))
→ `buildV4SingleSidedCall` (SDK `Position.fromAmounts`, zero salt) → `walletClient.sendTransaction`
([LiquidityForm.tsx:207-212](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:207))
→ `AetherRouter.addLiquiditySingleSided` (fee → treasury, swap, mint, dust refund:
[AetherRouter.sol:284-331](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:284)).
There is **no API build endpoint for zaps** — the API's only liquidity route is a fee estimator
([liquidity.ts:84](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/liquidity.ts:84)); all math is web-side.

**Gaps**

- **S1 — Custody model contradicted.** Locked scope: "Users keep their position NFTs" (`AGENTS.md:20`). The
  web zap mints through **AetherRouter**, where the PoolManager position belongs to the router and ownership
  is an internal ledger (`positionOwner`, [AetherRouter.sol:61,327](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:327)) —
  non-transferable, invisible in Uniswap UIs/wallets. A correct NFT manager exists
  (`AetherPositionManager.mintPosition` ERC721, [AetherPositionManager.sol:39-67](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/position/AetherPositionManager.sol:39),
  deployed by `Deploy.s.sol:167-179`) but **no web code calls it** (`grep AetherPositionManager|mintPosition` in
  `apps/web/src` = 0). Two divergent position systems; the UI uses the custodial-ledger one.
- **S1 — Zero-salt collision (FACT mechanism, ASSUMPTION frequency).** Web always encodes
  `salt = 0x00…00` ([v4-liquidity.ts:132](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/lib/v4-liquidity.ts:132)),
  and `_positionId` hashes only `(poolId, tickLower, tickUpper, salt)` — not user, not amount
  ([AetherRouter.sol:603-609](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:603)).
  Any second zap for the same pool+range (any user) reverts `PositionAlreadyOwned`
  ([AetherRouter.sol:297-298](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:297)),
  and the PoolManager position itself is shared under the router. **RECOMMENDATION:** per-user random salt
  now; migrate zap to `AetherPositionManager` (which salts by tokenId, [:52-54](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/position/AetherPositionManager.sol:52)).
- **S1 — Fee-blind sizing (FACT divergence; revert ASSUMPTION).** Contract charges 0.1% on gross and funds
  the mint from **net** ([AetherRouter.sol:305-308](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:305)).
  Web sizes the split and `liquidityDelta` on **gross** (`remainingInput = amountIn - swapAmountIn`,
  [v4-liquidity.ts:104-115](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/lib/v4-liquidity.ts:104));
  the fee appears only in display estimates ([LiquidityForm.tsx:474-490](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:474)).
  The mint therefore demands ~0.1% more than funded; `_settleLiquidityDeltas` reverts
  `InsufficientCallBalance` when owed > call-scoped balance
  ([AetherRouter.sol:564-573](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/router/AetherRouter.sol:564)).
  **MODEL:** shortfall = 0.001×gross input consumed by the mint; 0.5% default slippage on `minAmount0/1`
  may absorb the _bounds check_ but not the _funding_ check. Fork test required to settle — web
  `v4-liquidity.test.ts` is fee-blind (no `computeProtocolFee` reference). First step: one fork replay of
  `buildV4SingleSidedCall` output against a live PoolManager.
- **S2 — Split search consumes the broken quote.** Each of 12 search iterations calls `/quote` (§1): under
  default config the search optimizes against 1:1 math. It also builds the SDK pool from **D1 snapshot**
  `sqrtPriceX96/liquidity` ([LiquidityForm.tsx:157-169](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:157))
  while the API quote (when configured) uses live StateView state — two divergent state sources for one trade.
- **S2 — Hookless pools unusable.** Submit throws "Pool token metadata is incomplete" when
  `pool.hookAddress` is null ([LiquidityForm.tsx:141-143](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:141)),
  though the router handles hookless pools fine. Seeded/indexed rows with null hooks are bricked in UI only.
- **V3 zap — gated honestly, builders dead.** V3 branch returns a local intent
  ([LiquidityForm.tsx:134-137](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:134));
  `AetherV3ZapExecutor` + `v3-liquidity.ts` builders + `/v3-quote` API all exist and are tested, none reachable
  from UI. No fake success — correct gating, incomplete journey.
- **Trap:** `.env.example` ships `VITE_ROUTER_ADDRESS=0x000…0`
  ([.env.example:9](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/.env.example:9));
  `isAddress` accepts the zero address, so a copy-pasted env approves/sends to address(0) instead of erroring
  "not configured" ([LiquidityForm.tsx:139-140](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:139)).

## 4. One-click rebalance

**Journey:** `/positions` → pick indexed position → ranges/slippage form → `buildRebalanceIntent`
([positions.tsx:147-150,300-308](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/positions.tsx:147)).
The page states plainly: "Values are collected into an intent only. No calldata is created"
([positions.tsx:252-254](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/positions.tsx:252)),
and shows no success state ([positions.tsx:342-347](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/positions.tsx:342)).
Contract capability exists unused: `AetherPositionManager.rebalancePosition` atomic close→collect→remint
([AetherPositionManager.sol:99-120](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/position/AetherPositionManager.sol:99));
v3 rebalance calldata builders exist in `v3-liquidity.ts`. **Verdict: honest stub.** Residual issue: the page
is unreachable in practice because its data source 500s (§6) — users see "Couldn’t load positions" before the
intent form. **Tests:** intent logic covered (`test/routes/positions-selection.test.ts`, `test/lib/rebalance.test.ts`).

## 5. Pool creation

**Journey:** `/pools/new` ([pools.new.tsx:166](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.new.tsx:166))
→ validation (sorted tokens, fee/tickSpacing bounds, sqrt conversion) → "Prepare pool creation intent"
([pools.new.tsx:352-354](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.new.tsx:352)).
Submit handler only sets local state ([pools.new.tsx:184-187](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.new.tsx:184)) —
even with `VITE_POOL_FACTORY_ADDRESS` configured, the copy says "No transaction will be submitted"
([pools.new.tsx:338-342](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.new.tsx:338)). Honest gating.
Contract side is complete: deadline-enforced `createPoolWithDeadline`
([AetherFactory.sol:71-81](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/factory/AetherFactory.sol:71)),
CEI + already-exists guard (re-running at a frontrun price reverts rather than minting — safe by construction).

**Gaps**

- **S2 — Price guard exists, unused.** API `GET /price-guard` compares requested price vs CoinGecko-derived
  expected within deviation bps ([price-guard.ts:36-65,69](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/price-guard.ts:36));
  `grep price-guard` in `apps/web/src` = 0. The UI asks for a checkbox acknowledgement instead of calling it
  ([pools.new.tsx:312-331](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.new.tsx:312)).
  Caveat: the guard's prices come from CoinGecko platforms that lack 4663 (§11), so on the beachhead chain it
  would 422 until the platform map is fixed.
- **S3 — Mislabeled entry point.** Pools header CTA "New Position" links to pool creation
  ([pools.tsx:94-98](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.tsx:94)).
- **Tests:** validation + intent builders covered (`test/routes/pools.new.test.ts(x)`); no submission path to test.

## 6. PnL & history

**Journey:** `/portfolio` + `/positions` → `GET /users/:address/positions`
([portfolio.tsx:98-109](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/portfolio.tsx:98))
→ `PositionService.listByUser` → D1 `liquidity_positions` LEFT JOIN `pools`.

**Gaps**

- **S1 — Endpoint 500s unconditionally on main.** `listByUser` filters unqualified `is_active` while joining
  `pools` (which also has `is_active`) → SQLite ambiguous-column error
  ([position.service.ts:92-99](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/position.service.ts:92)).
  Both portfolio and positions pages surface only their error states. Fix exists in open PR **#344** (see
  Fixed-in-flight) — **not on main**.
- **S1 — Fabrication hole behind it.** `POST /positions` accepts client-supplied poolId/ticks/liquidity with
  format checks only — **no on-chain ownership verification**
  ([positions.ts:96-139](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/positions.ts:96)).
  Any authenticated wallet can mint convincing fake positions that the public GET then serves, and that the
  auto-recenter cron joins on ([cron-handler.ts:258-265](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/cron-handler.ts:258)).
  Contrast `/record` (§1) and the two `/:tokenId/reconcile` endpoints (positions.ts:145-240), which do verify
  on-chain — the unverified POST is the odd one out. **RECOMMENDATION:** delete it or route through reconcile.
- **S2 — No PnL exists.** Portfolio renders raw-unit amounts/fees/cost-basis (labeled as such) and states
  "USD PnL is calculated after price snapshots are available"
  ([portfolio.tsx:272-283](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/portfolio.tsx:272)).
  Cost basis is populated only by the v3 indexer reducer; v4 router-zap positions (the UI's own flow) never
  write `liquidity_positions` rows at all — after a successful zap the user appears in neither portfolio nor
  positions. History: `/record` writes `transactions` (verified), archives to R2 exist
  ([queue-handler.ts:729-793](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:729)),
  but **no web surface shows swap history** and no `GET` transactions-by-user route is wired to UI.
- **S2 — Pool stats are permanently $0.00 on indexed data.** Indexer writes `tvlUsd/volume24hUsd/fees24hUsd = 0`
  at Initialize and carries them forward unchanged on every swap
  ([indexer.service.ts:223-239,258-273](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/indexer.service.ts:223));
  nothing ever computes them. Pools list/detail therefore show $0.00 (or seed values) — placeholder data
  presented as market data. With `INDEXER_ENABLED=false` the tables don't even reach $0 honesty; they keep
  migration seed rows.
- **Tests:** `position.service.test.ts`, `positions-reconcile.test.ts`, `indexer-persistence.test.ts` exist;
  none caught the ambiguous column (test schema evidently lacks the colliding column set) — the exact failure
  class #344's author verified against base `8b1299f94`.

## 7. Real-time charts

**Journey:** `/charts/$tokenAddress` + pool detail → `DexScreenerChart` iframe + `PoolStats` (direct browser
call to DexScreener API, [PoolStats.tsx:42](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/PoolStats.tsx:42))

- `PriceTicker` over `/ws/prices/:tokenAddress`.

**Gaps**

- **S2 — Always Ethereum.** `DexScreenerChart` defaults `chainId=1` and no caller passes one
  ([DexScreenerChart.tsx:9-14,22](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/DexScreenerChart.tsx:9),
  [pools.$poolId.tsx:136](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/pools.$poolId.tsx:136)):
  Sepolia/Base/Robinhood pools chart the Ethereum contract at that address (wrong or empty). `PoolStats`
  repeats the 4-chain map and, when unmapped, picks the highest-liquidity pair **across all chains**
  ([PoolStats.tsx:49-69](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/PoolStats.tsx:49)).
  FACT external: DexScreener already serves chainId `"robinhood"` (e.g.
  `https://api.dexscreener.com/token-pairs/v1/robinhood/0xec26…`, accessed 2026-12-14) — fix is a map entry
  (`4663 → "robinhood"`) plus threading the pool's chain through both components.
- **Works:** WS routes are mounted ([index.ts:198-201](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/index.ts:198),
  Phase-0 G1 landed) and price-refresh broadcasts valid prices to the hub
  ([queue-handler.ts:699-711](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:699));
  `PriceTicker` unwraps envelopes and ignores other tokens' frames
  ([PriceTicker.tsx:76-87](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/PriceTicker.tsx:76)).
  Residual: ticker defaults `chainId=1` in the WS URL ([PriceTicker.tsx:54,65](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/PriceTicker.tsx:54)) —
  harmless today (hub ignores it), wrong once hub filters by chain.
- **Tests:** `DexScreenerChart.test.tsx`, `PriceTicker.test.tsx`, `PoolStats.test.tsx` exist; none assert
  chain selection from pool context.

## 8. Token search

**Journey:** `TokenSearch` → API `/tokens` (Uniswap default list, validated + checksummed + chain-filtered:
[token-list.ts:38-91](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/lib/token-list.ts:38),
[token-list.service.ts:158-187](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/token-list.service.ts:158))
→ KV/D1 write-through cache. This is the cleanest journey in the product: no hardcoded tokens, retry-on-open
semantics ([TokenSearch.tsx:101-120](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/TokenSearch.tsx:101)),
sequence-guarded search.

**Gaps**

- **S2 — Empty on the beachhead chain.** The validated list is filtered to `CHAIN_ID`; the Uniswap repo has
  **no `robinhood.json`** (raw fetch 404, accessed 2026-12-14:
  `https://raw.githubusercontent.com/Uniswap/default-token-list/main/src/tokens/robinhood.json`).
  **ASSUMPTION:** the aggregated `tokens.uniswap.org` list likewise carries no (or negligible) 4663 entries —
  verify by counting `chainId:4663` in the live list before scoping the fix. If confirmed, Robinhood-first
  token search needs a sanctioned source (e.g. Uniswap's Robinhood deployment list if published, else a
  **cache-only bridge-token seed** — which reopens the dropped "custom lists" decision and needs owner sign-off).
  Mitigating FACT: address paste path exists, but `getToken` is authoritative-null on KV hit
  ([token-list.service.ts:246-253](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/token-list.service.ts:246)) —
  a real 4663 token not in the list resolves to "No tokens found".
- **S3 —** Route silently falls back to chain 1 on malformed `CHAIN_ID` ([tokens.ts:37-41](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/tokens.ts:37)),
  unlike strict `parseChainId` elsewhere; `verified` filter is applied post-hoc in the route
  ([tokens.ts:75-78](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/tokens.ts:75)) after limit slicing (limit 500 can shrink).
- **Tests:** `TokenSearch.test.tsx`, `tokens.test.ts`, `token-list.test.ts` — good coverage incl. checksum rejection.

## 9. Wallet connect (SIWE)

**Journey:** header `WalletConnect` (wagmi/Reown, [wagmi.tsx:1-10](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/wagmi.tsx:1))
→ `useSiweAuth.signIn`: fetch nonce → build EIP-4361 message → sign → `POST /verify`
([useSiweAuth.ts:56-107](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/hooks/useSiweAuth.ts:56))
→ server DO nonce (single-use) + domain/URI/chain checks + KV session
([siwe.ts:84-149](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/auth/siwe.ts:84)).

**Gaps**

- **S1 — Sign-in cannot succeed on main.** Web fetches `/auth/nonce` with default **GET**
  ([useSiweAuth.ts:58](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/hooks/useSiweAuth.ts:58));
  server route is **POST-only** ([routes.ts:19](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/auth/routes.ts:19)).
  Every swap-record and TP/SL-create (auth-required) journey dies at step 1. The unit mock matched the URL
  substring without checking method ([useSiweAuth.test.ts:20-24](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/test/hooks/useSiweAuth.test.ts:20)),
  masking it. Fix in open PR **#350** — not on main.
- **S1 — Sessions never hydrate.** Initial state is hard-coded unauthenticated
  ([useSiweAuth.ts:43-46](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/hooks/useSiweAuth.ts:43));
  `readStoredToken()` is called only by `signOut` (:114). After reload the sessionStorage token is orphaned and
  the user must re-sign (every `/swap` visit). Related fix tracked in open PR **#336** (title: "…SIWE session
  hydration"; body not relied upon here).
- **S2 — Robinhood unconnectable.** AppKit networks exclude 4663 (§0.2), and verify rejects any wallet chain ≠
  env `CHAIN_ID` with a generic 401 ([siwe.ts:87](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/auth/siwe.ts:87),
  [routes.ts:57-60](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/auth/routes.ts:57)) surfaced as "Authentication failed".
- **Works:** server side is strong — per-nonce DOs, expiry, strict domain/URI/chain, no detail leaks.
  Swap UI also degrades gracefully (record-retry banner).
- **Tests:** `auth-flow`, `auth-siwe`, `auth-nonce-route`, `siwe-nonce-do` suites server-side; web hook suite
  is the masking mock above.

## 10. Slippage / MEV protection

**What exists:** on-chain slippage+deadline in every router/TPSL entrypoint (real, §1/§3/§11); API
rate-limit + circuit-breaker + `mevProtection` middleware on `/build`
([swap.ts:191-196](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/swap.ts:191));
keeper private-relay signer ([keeper-signer.ts:473-559](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/lib/keeper-signer.ts:473));
web `protected-submission.ts` helper (`eth_sendRawTransaction` to HTTPS private RPC).

**Gaps**

- **S1 — "Privately" is false advertising.** Liquidity CTA reads "Add liquidity privately"
  ([LiquidityForm.tsx:437](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:437))
  but submits via `walletClient.sendTransaction` (public mempool,
  [LiquidityForm.tsx:207-212](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:207)).
  `submitProtectedRawTransaction` has **zero callers** in `apps/web/src`;
  `VITE_PRIVATE_RPC_URL` appears only in `.env.example`. Per the plan's own Tier-B rule (protected submission
  must precede Phase-1 zaps — exploration plan §9 Phase 3 ordering note), Phase-1 user-signed flows are
  currently Tier-A-only: sandwichable within the user's tolerance. FACT external: Flashbots Protect accepts
  `eth_sendRawTransaction` at `rpc.flashbots.net` ([Flashbots docs, accessed 2026-12-14](https://docs.flashbots.net/flashbots-protect/quick-start)) —
  plumbing target exists; **ASSUMPTION:** Robinhood (Arbitrum-style L2) needs its own private endpoint/sequencer
  semantics — verify with Robinhood docs before wiring (public RPC:
  [robinhood.com support](https://robinhood.com/us/en/support/articles/robinhood-chain-mainnet), accessed 2026-12-14).
- **S2 — Server cap is bypassable by omission.** `mevProtection` enforces the bps cap only when the request
  carries `slippageTolerance` ([mev-protection.ts:76-81](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/middleware/mev-protection.ts:76));
  the web `/build` payload sends only `{quote, recipient}` (swap.tsx:146), so the honest UI always reads
  `null` → no cap. Direct callers can also set `minAmountOut=0` (see §1). The header `X-MEV-Protection`
  reports mode but nothing consumes it. `private` mode without relay+signing-key silently degrades to
  `client` (console.warn only, [mev-protection.ts:62-74](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/middleware/mev-protection.ts:62)) —
  safe default, invisible assurance gap.
- **Tests:** `mev-protection.test.ts`, `protected-submission.test.ts`, `circuit-breaker.test.ts` — unit-level;
  no test sends the actual web payload shape through `/build`.

## 11. TP/SL + auto-recenter (Phase 2, keeper)

**Journey (no web UI exists):** `grep -i tp-sl|tpSl` in `apps/web/src` = **0 matches** — no route, component,
or NavLink. The entire feature is API+contract+cron, reachable only by direct API calls:
`POST /api/v1/tp-sl/orders` verifies `OrderCreated` + `getOrder` field-by-field on-chain before persisting
([tp-sl.ts:175-252](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/routes/tp-sl.ts:175)) — genuinely strong.
Cron (every 5 min, [wrangler.jsonc:118](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/wrangler.jsonc:118))
enqueues `tp-sl-evaluate` ([cron-handler.ts:225-240](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/cron-handler.ts:225))
→ queue handler compares KV spot + KV/on-chain TWAP ([queue-handler.ts:347-399](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:347))
→ keeper signer calls `AetherTPSL.executeOrder`, which **re-verifies spot(slot0)+TWAP on-chain**, pulls input,
`take()`s proceeds directly to owner ([AetherTPSL.sol:219-264,330-350](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/tpsl/AetherTPSL.sol:219)).
Contract guarantees are real. Everything around them is broken:

- **S1 — Keeper "spot" is in different units than the trigger.** `poolSpot` = CoinGecko USD ratio
  `price0USD/price1USD × 1e18` ([cron-handler.ts:368-380](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/cron-handler.ts:368)),
  decimal-blind (both legs scaled 1e6). On-chain spot/TWAP/trigger are **raw-ratio** X18
  (`_tickToPriceX18`, no decimal adjustment, [AetherTPSL.sol:434-438](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/tpsl/AetherTPSL.sol:434)).
  **MODEL** (inputs: token0=WETH 18dec, token1=USDC 6dec, human price $3,000): keeper spot = `3e21`;
  on-chain spot = `3e9`; discrepancy factor **10¹²** (=10^(dec0−dec1)). For equal-decimal pairs they coincide —
  which is why tests pass. Effect: keeper fires (or never fires) off-chain, then on-chain
  `_validateTrigger` reverts `TriggerNotBreached` or returns skip-false; stop-losses silently never protect
  (18/6-decimal pairs are the common case). On-chain recheck prevents wrongful _execution_ — the failure mode
  is non-execution + gas burn, not theft.
- **S1 — No staleness guard on main.** KV TWAP is read ignoring `updatedAt`
  ([queue-handler.ts:361-374](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:361));
  chain read never calls `getLatestObservation`, and `_observeCumulative` extrapolates the newest tick
  indefinitely ([AetherHook.sol:395-400](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/hook/AetherHook.sol:395)) —
  an idle pool's ancient tick poses as a fresh TWAP (mitigated only by the on-chain spot leg). Fix in open
  PR **#353** — not on main. Keys also unqualified by chain (§0.5) and `twapWindow` unvalidated downstream.
- **S1 — Beachhead chain = permanent no-op.** `COINGECKO_PLATFORMS` lacks 4663 → `fetchTokenPrice` returns 0 →
  `refreshTopPools` never writes `poolSpot` → every TP/SL evaluation skips "No spot price available"
  ([queue-handler.ts:349-352](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:349)).
  FACT external: CoinGecko now has a `robinhood` platform (asset_platform_id `"robinhood"`, e.g.
  `https://api.coingecko.com/api/v3/coins/pons`, accessed 2026-12-14) — the map entry is the fix, but it
  doesn't fix the unit bug above.
- **S2 — Retry/gas loop.** Deterministic on-chain reverts (`TriggerNotBreached`) are logged, order stays
  pending, next 5-min cron re-enqueues (LIMIT 50/tick). **MODEL:** ≤288 executions/day/order × gas-per-revert
  (input-dependent, not estimated here) from the funded keeper key; oracle-unavailable skips
  (`executed=false`, no `OrderExecuted` log) take the `confirmed≠true` path and also retry
  ([queue-handler.ts:489-499](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:489)).
  No backoff, no terminal "undeliverable" state.
- **S2 — `slippageBps` is a dead field.** Validated ≤500 at creation, stored, compared in API verification —
  never read by `executeOrder`; only `minAmountOut` guards execution
  ([AetherTPSL.sol:149,174,257](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/packages/contracts/src/tpsl/AetherTPSL.sol:149)).
  Docs/UI copy claiming a "5% slippage cap" overstates protection.
- **S2 — Auto-recenter never executes.** Handler inserts `queued` rows
  ([queue-handler.ts:603-610](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/queue-handler.ts:603));
  `AutoRecenterService.getPendingRebalances` always fails "not implemented"
  ([auto-recenter.service.ts:138-146](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/auto-recenter.service.ts:138));
  no code reads `status='queued'`. Tick source is D1 `current_tick` via `poolSpot.tick`
  ([cron-handler.ts:374-379](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/workers/cron-handler.ts:374)) —
  no on-chain reconciliation at evaluation, contradicting the plan's verification gate. And policies cannot be
  created: `position_policies` has **no INSERT anywhere in `apps/api/src`** (SELECT/UPDATE only) and no API/UI —
  the feature is unreachable even for honest users.
- **S2 — Duplicate keeper brains.** `KeeperService.tick` ([keeper.service.ts:267-302](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/keeper.service.ts:267))
  logs "trigger evaluation not implemented yet" — but nothing calls it; Cron calls `runKeeperTick` instead.
  Operators reading service logs see a stub; the real path is `workers/`. `evaluateVolatility`/
  `evaluateCapPressure` return permissive defaults (TODO #323/#324, [keeper.service.ts:181-234](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/keeper.service.ts:181)).
  `VerificationService.verifyTrigger` hardcodes `twap=null` → always `twap_unavailable` fail
  ([verification.service.ts:189-198](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/api/src/services/verification.service.ts:189)) and has no callers.
- **S2 — Deploy gap.** `Deploy.s.sol` deploys Hook/Factory/Router/PositionManager but **no AetherTPSL**
  (`grep TPSL` in `packages/contracts/script` = 0). Phase-2's core contract has no canonical deployment path.
- **Tests:** `keeper-tpsl-evaluate.test.ts` (fake-signer seam), `AetherTPSL*.t.sol` + trigger fuzz — strong at
  component level; the unit-mismatch (§11 bullet 1) is invisible to all of them because fixtures use
  equal-decimal pairs and hand-set KV values.

## 12. Explorer links

**FACT:** `grep explorer|blockscout|etherscan` in `apps/web/src` = 0 matches (DexScreener URLs aside).
Submitted tx hashes render as plain text ([LiquidityForm.tsx:411-419](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/components/liquidity/LiquidityForm.tsx:411));
swap success shows no hash link at all; poolIds/addresses are unlinked mono text. Against the Robinhood
Blockscout (`robinhoodchain.blockscout.com`, §0.2) this is a one-map fix (`chainId → explorerTx`/`explorerAddr`)
threaded through the 4 surfaces that display hashes/ids. Severity S2 (trust/verification friction on every
money journey; users currently cannot cheaply verify any AetherDEX claim on-chain).

## 13. Playground (not locked-scope, noted for completeness)

Honest simulation labeling, real allocator math (`lib/playground.ts`). Integrity flaw: when the API is empty
_or_ erroring, it substitutes three **fabricated pools with invented TVL/volume**
([playground.tsx:29-81,111-112](/Users/irfandi/.t3/worktrees/AetherDEX/t3-38ee3984-5d4d439e92161102/apps/web/src/routes/playground.tsx:29))
— disclosed by a warning alert (:185-189) but still $ figures with no basis; an empty-but-healthy DB is
treated as failure (:111). Paper prices assume equal decimals (:86-91, documented). S3.

---

## Fixed in flight — NOT on main

| PR                                                                                        | Fix                                                                                                       | On-main defect it repairs                              | State |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----- |
| [#344](https://github.com/irfndi/AetherDEX/pull/344) `t3/br-api-byte-reduction`           | Qualifies `is_active` in `PositionService.listByUser`; adds compression/ETag/compact wire format          | §6 positions 500 (author verified on base `8b1299f94`) | OPEN  |
| [#350](https://github.com/irfndi/AetherDEX/pull/350) `t3/siwe-nonce-fetch-post`           | Web nonce fetch → POST; test mock now 404s non-POST and asserts method                                    | §9 SIWE GET/POST break                                 | OPEN  |
| [#353](https://github.com/irfndi/AetherDEX/pull/353) `t3/keeper-twap-323`                 | TWAP freshness (`getLatestObservation` inside window), chain-qualified KV keys, window bounds fail-closed | §11 staleness/unqualified-key gaps                     | OPEN  |
| [#336](https://github.com/irfndi/AetherDEX/pull/336) `t3/audit-wagmi-viem-wallet-clients` | Title includes "SIWE session hydration" (body not relied on for any claim here)                           | §9 hydration gap (presumed)                            | OPEN  |

Verified via `gh pr view` bodies 2026-12-14. #344/#350 claims above are the PR authors' own verified reports,
cross-checked against the on-main lines cited in §6/§9. **None of the four should be counted as mainline
capability until merged.**

---

## Prioritized backlog

Effort: XS ≤½d · S 1–2d · M 3–5d · L 1–2w. Impact = money-at-risk × users affected.

| #   | Item                                                                                                                                                                           | Impact                                                                    | Effort       | Evidence                                                        | First concrete step                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Flip quote default to fail-closed: `QUOTE_ENGINE_MODE=v4` (or refuse `auto`+`not_configured` when `STATE_VIEW_ADDRESS` unset in non-dev envs)                                  | S1                                                                        | XS           | §1; swap.service.ts:246-290; wrangler.jsonc:169                 | Env-guard in `swapServiceLayer`: `auto`+unconfigured → 503 `quote_unavailable`, never legacy numbers; add route test                              |
| 2   | Fix keeper price units: derive spot from pool slot0 tick (or convert CoinGecko ratio by `10^(dec0−dec1)`), one canonical `priceX18` definition shared API↔contract             | S1                                                                        | M            | §11 bullet 1; cron-handler.ts:368-373; AetherTPSL.sol:434-438   | Write failing equal-decimal-blind test (18/6 pair) against `refreshTopPools`→evaluate seam, then fix conversion + document units in `IAetherHook` |
| 3   | Merge/land #344 + #350; add method-asserting contract test (web fetch ↔ Hono route table) and real-schema positions test                                                       | S1                                                                        | XS           | §6, §9; position.service.ts:97; useSiweAuth.ts:58               | Land both PRs; add `auth-nonce-method` e2e asserting POST; run listByUser against production migrations                                           |
| 4   | Hydrate SIWE session on load (init from `readStoredToken`, verify via `GET /auth/me`)                                                                                          | S1                                                                        | S            | §9; useSiweAuth.ts:43-46,114                                    | Initialize state lazily from storage + `/me` check; cover reload in hook test                                                                     |
| 5   | Zap custody + salt: random per-user salt immediately; migrate web zap to `AetherPositionManager` NFT mint (add zap entrypoint there reusing router swap logic)                 | S1                                                                        | L            | §3; v4-liquidity.ts:132; AetherRouter.sol:603-609               | Salt from `keccak256(user,pool,range,nonce)`; fork-test two users same range                                                                      |
| 6   | Fee-aware zap sizing: subtract 10bps in `findV4SwapAmount`/`buildV4SingleSidedCall` (search over net)                                                                          | S1                                                                        | S            | §3; v4/liquidity.ts:104-115 vs AetherRouter.sol:305-308         | Fork replay harness: encode web call → anvil PoolManager → assert no `InsufficientCallBalance`                                                    |
| 7   | Wire protected submission for user-signed zaps/swaps (sign locally → private `eth_sendRawTransaction`); fix "privately" label until then                                       | S1                                                                        | M            | §10; protected-submission.ts (0 callers); LiquidityForm.tsx:437 | Route LiquidityForm V4 send through `submitProtectedRawTransaction` behind `VITE_PRIVATE_RPC_URL`; verify Robinhood private endpoint first        |
| 8   | Enforce MEV cap server-side regardless of payload: derive slippage from `quote.minAmountOut/amountOut` in `/build`; reject `minAmountOut==0` in `buildCalldata`                | S1                                                                        | S            | §10, §1; mev-protection.ts:76-81; swap.service.ts:328-350       | Compute implied bps in route; 400 above cap; test with actual web payload                                                                         |
| 9   | Robinhood chain config end-to-end: wagmi `defineChain(4663)`, wrangler `CHAIN_ID=4663` envs, CoinGecko `4663:"robinhood"`, DexScreener `4663:"robinhood"`, explorer map        | S1                                                                        | S            | §0.2, §7, §11; wagmi.tsx:7; queue-handler.ts:32-42              | Add chain def + env vars; assert CoinGecko platform via asset-platforms API in test                                                               |
| 10  | Chain-qualify keeper KV keys (`poolSpot:`, `twap:`) — subset of #353; land #353                                                                                                | S2                                                                        | XS           | §0.5, §11; cron-handler.ts:377; queue-handler.ts:194            | Land #353 (already implements)                                                                                                                    |
| 11  | TP/SL web UI: create (approve+`createOrder`+API register with `creationTxHash`), list, cancel; compute `minAmountOut` from slippageBps at creation                             | S2                                                                        | L            | §11 (0 web matches); tp-sl.ts:99-256; AetherTPSL.sol:146-193    | Positions-page tab reusing `validate…` patterns; calldata builder + tests                                                                         |
| 12  | Auto-recenter execution path or explicit removal: executor reading `queued` rows with on-chain reconcile (`StateView` tick + NFT owner) before close/remint; policy-create API | S2                                                                        | L            | §11; queue-handler.ts:603-610; auto-recenter.service.ts:138-146 | Implement `getPendingRebalances` + worker consumer gated on reconcile; add `POST /policies`                                                       |
| 13  | Delete (or verify) `POST /positions`; serve portfolio from reconcile/indexer only                                                                                              | S2                                                                        | S            | §6; positions.ts:72-143                                         | Remove route + test that fabricated insert 404s; keep reconcile endpoints                                                                         |
| 14  | Range mountain data: indexer tick-depth aggregation endpoint (`GET /pools/:id/depth`) + pass distribution in LiquidityForm                                                     | S2                                                                        | M            | §2; RangeSelector.tsx:48-52                                     | Aggregate `ModifyLiquidity` events per pool into depth buckets in cron; wire prop                                                                 |
| 15  | Real balances: `useBalance`/ERC20 reads in `SwapAmountField`, max button, insufficient-balance guard                                                                           | S2                                                                        | S            | §1; SwapAmountField.tsx:27                                      | wagmi `useReadContract balanceOf` per selected token                                                                                              |
| 16  | Explorer links everywhere hashes/addresses/poolIds render (chain-aware map incl. 4663 Blockscout)                                                                              | S2                                                                        | S            | §12 (0 matches)                                                 | `lib/explorer.ts` + link the 4 surfaces                                                                                                           |
| 17  | Indexer TVL/volume/fees computation (or hide $ stats until computed); stop $0.00 presentation                                                                                  | S2                                                                        | M            | §6; indexer.service.ts:223-239                                  | Compute from liquidity+prices in cron tick; UI shows "—" when unknown                                                                             |
| 18  | Token source for 4663: count live `chainId:4663` in tokens.uniswap.org; owner decision on bridge-token seed vs Uniswap Robinhood list                                          | S2                                                                        | S (decision) | §8; token-list.ts:58                                            | Run count query; bring decision to owner with numbers                                                                                             |
| 19  | Pool-create: call `/price-guard` before enabling submit; keep intent-only until factory+funding path live                                                                      | S2                                                                        | S            | §5; price-guard.ts:69; pools.new.tsx:312-331                    | Wire guard query into `canPrepare`                                                                                                                |
| 20  | Kill dead services or wire them: delete `VerificationService`/`KeeperService.tick`/`evaluateVolatility                                                                         | CapPressure`stubs, or make Cron use them; add`AetherTPSL`to`Deploy.s.sol` | S3           | S                                                               | §0.4, §11; verification.service.ts:189-198; Deploy.s.sol (0 TPSL)                                                                                 | Delete + adjust tests, or wire `VerificationService.verifyPosition` into queue evaluate; add TPSL deploy step |
| 21  | Docs sync: AGENTS.md TWAP/fee-status lines; footer "bps on-chain" vagueness (`__root.tsx:66`)                                                                                  | S3                                                                        | XS           | §0.6; AGENTS.md:19,23                                           | Edit lines to match landed G2.5 + Phase-4-removed-setter reality                                                                                  |

**Top-3 risk concentrations (RECOMMENDATION):** (1) defaults that lie — legacy quote, $0 stats, "privately",
"Balance: 0.0" — fix by making absence-configured fail closed and label unknown as unknown; (2) unitful prices
crossing process boundaries (web↔API↔keeper↔contract) — one typed `PriceX18` convention + decimal-aware
fixtures everywhere; (3) custody divergence — route the UI through the NFT `AetherPositionManager` and retire
router-ledger positions for new flows, or explicitly re-scope the non-custodial claim.

---

_Sources accessed 2026-12-14: Robinhood Chain official support (robinhood.com); Flashbots Protect docs
(docs.flashbots.net); DexScreener API robinhood endpoints (api.dexscreener.com); CoinGecko API robinhood
platform records (api.coingecko.com); Uniswap default-token-list repo (github.com/Uniswap/default-token-list).
alps.farm/docs returned HTTP 522 on access attempt — no Alps claims rest on it here; competitor facts above
restate the repo's own catalogued research in docs/exploration/alps-farm-refactor-plan.md §3/§15._

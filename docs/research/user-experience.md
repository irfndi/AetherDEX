# User Experience Audit — AetherDEX on `main`

| | |
|---|---|
| **Status** | Research only — no code changed by this report |
| **Base audited** | `main` @ `c8f70faa45f573b699ac5c6e8f57783bc8e8063a` (“PERF: contracts gas + storage for AetherHook swap path (#334)”) |
| **Date / sources accessed** | 2026-12-14 (all external URLs below accessed on this date) |
| **Method** | Static code reading of `apps/web/src/**`, `apps/api/src/auth/**`, `apps/api/src/services/position.service.ts`, e2e specs, plus PR bodies/diffs via `gh` for open fixes. No browser, no build, no wallet exercised — every behavioral claim is therefore a code-path claim, not an observed-session claim. |
| **Scope lock** | Non-custodial autonomous concentrated-liquidity platform on Uniswap v3+v4, Robinhood-Chain-first, flat 0.1% protocol fee to treasury (immutable in Phase 4), off-chain keeper, no token/vaults/perps (`AGENTS.md:16-26`) |

**Label legend (used throughout, deliberately explicit):**

- **FACT** — directly readable in the cited code on `main`, or in the cited external source.
- **ASSUMPTION** — a severity × frequency guess, a modeled estimate, or an inference about user behavior. Inputs are stated; no invented measurements.
- **RECOMMENDATION** — a proposed fix sketch, costed only as relative effort (S/M/L).

---

## 1. Executive summary

**FACT:** On `main` the product’s headline journeys are present as connectable surfaces — swap (`apps/web/src/routes/swap.tsx:44-395`), pool detail with an add-liquidity form (`apps/web/src/routes/pools.$poolId.tsx:141-143`), a paper playground (`apps/web/src/routes/playground.tsx:109-344`), positions/rebalance-intent (`apps/web/src/routes/positions.tsx:79-368`), portfolio (`apps/web/src/routes/portfolio.tsx:73-296`), and pool creation (`apps/web/src/routes/pools.new.tsx:166-359`) — but four load-bearing frictions sit *before* any of that value is reachable:

1. **FACT:** SIWE sign-in cannot complete on `main`. The client fetches the nonce with the default GET (`apps/web/src/hooks/useSiweAuth.ts:58`) while the server only registers POST (`apps/api/src/auth/routes.ts:19`). Fixed in open PR #350 (see §3).
2. **FACT:** Even a successful sign-in does not survive reload. State initializes unauthenticated (`apps/web/src/hooks/useSiweAuth.ts:43-46`), the stored token is only read on sign-out (`apps/web/src/hooks/useSiweAuth.ts:113-114`), and it lives in `sessionStorage`, which dies with the tab (`apps/web/src/hooks/useSiweAuth.ts:9-13`). Fixed in open PR #336.
3. **FACT:** The “mountain” range visual never renders depth on `main`: `LiquidityForm` mounts `RangeSelector` without `liquidityDistribution` (`apps/web/src/components/liquidity/LiquidityForm.tsx:306-315`), so the fallback text “Pool depth data unavailable” is what users see (`apps/web/src/components/RangeSelector.tsx:48-52`).
4. **FACT:** Positions/portfolio both return HTTP 500 on `main` for a connected user, because `PositionService.listByUser` filters on unqualified `is_active` while joining `pools`, which also has that column (`apps/api/src/services/position.service.ts:91-97`). Fixed in open PR #344.

**FACT:** Fee transparency is the strongest area and is already consistent: the 0.1% entry fee is labeled and estimated on the deposit form (`apps/web/src/components/liquidity/LiquidityForm.tsx:374-391`), shown as “Free · 0%” on swaps (`apps/web/src/components/swap/QuoteDetails.tsx:28-31`), on rebalance (`apps/web/src/routes/positions.tsx:337-341`), and on pool creation (`apps/web/src/routes/pools.new.tsx:291-300`). The gap is not the deposit surface; it is the unlabeled pool-fee percentages elsewhere (§8).

**ASSUMPTION (modeled, inputs stated):** Ordering the backlog by “users blocked from completing a first transaction” × “how often the path is walked” puts the SIWE method bug, the reload-hydration bug, the dead Connect button on swap, the hardcoded balances, and the guaranteed-500 positions fetch ahead of every polish item — because each one zeroes the journey rather than degrading it. Effort inputs for that ordering are the fix sketches in §11; no conversion rates are claimed.

---

## 2. External benchmarks (FACT, accessed 2026-12-14)

| Claim used in this audit | Source (accessed 2026-12-14) |
|---|---|
| Concentrated liquidity means allocating capital within a custom price range; ticks are discrete 0.01% price steps and position bounds must be chosen as ticks — i.e. raw tick numbers are *protocol* vocabulary, not user vocabulary | Uniswap Developers, “Concentrated Liquidity” — https://developers.uniswap.org/docs/get-started/concepts/liquidity-providers/concentrated-liquidity |
| A SIWE message must bind domain, address, version, chain-id, URI, nonce and issued-at; wallets should present domain/address/statement before signing, and replay protection depends on a per-session nonce | SIWE / EIP-4361 docs — https://docs.login.xyz/general-information/siwe-overview/eip-4361 |
| Wagmi’s default storage is `localStorage`; cookie storage exists for SSR, and without server-rendered initial state users see a flash of “disconnected” until hydration | Wagmi SSR guide — https://wagmi.sh/react/guides/ssr (via search result, accessed 2026-12-14) |
| Normal text needs ≥4.5:1 contrast (large text ≥3:1); focus must be visible; pointer targets need ≥24×24 CSS px (WCAG 2.2 SC 2.5.8); dragging-only controls need a non-dragging alternative (SC 2.5.7) | WCAG 2.2 (W3C Recommendation, 12 Dec 2024) — https://www.w3.org/TR/WCAG22/ |
| TanStack Query polling is configured per-query (`refetchInterval`) and is independent of `staleTime`; retry/mutation defaults are opt-ins the app must set explicitly | TanStack Query polling docs — https://tanstack.com/query/latest/docs/framework/react/guides/polling |

**FACT (negative finding):** `alps.farm` itself returned HTTP 522 to the fetcher on 2026-12-14, so no Alps homepage claim is re-verified here; Alps behavior is cited only through the already-committed exploration plan (`docs/exploration/alps-farm-refactor-plan.md:47-65`), which describes the mountain range selector with live-price pill and tick snapping, single-sided zap, one-click rebalance, and v3-only TP/SL.

---

## 3. ON-MAIN reality vs FIXED IN FLIGHT (verified via `gh`, 2026-12-14)

| PR | State at audit | What it fixes (per PR body) | Still true on `main` until merge |
|---|---|---|---|
| #344 “BR: api wire format byte reduction” | OPEN | Qualifies the ambiguous `is_active` column in `listByUser`; PR body states `GET /users/:address/positions` “returned 500 unconditionally on main (verified on base 8b1299f94)” | Positions + portfolio error states (`apps/web/src/routes/positions.tsx:183-199`, `apps/web/src/routes/portfolio.tsx:205-219`) are the *normal* path for connected users |
| #350 “fix(web): SIWE nonce fetch uses POST” | OPEN | Changes the nonce fetch to POST to match `auth.post("/nonce", …)`; PR body notes the web test mock previously matched URL substring without checking method | Swap’s “Sign In to Aether” button (`apps/web/src/routes/swap.tsx:359-362`) can never complete sign-in |
| #336 “wallet/query audit … SIWE session hydration” | OPEN | Hydrates SIWE session from stored token on mount; drops wagmi `cookieStorage` override for default localStorage with migration; sets `mutations.retry: false` and capped query retries; disables chain-switch/disconnect while pending; shows chain name instead of raw id | Every reload forces a fresh signature; query defaults are the library defaults (`apps/web/src/query-client.ts:3-10` sets only `staleTime`/`refetchOnWindowFocus`) |
| #342 “BR: web bundle/wire byte reduction” | OPEN | Replaces Reown AppKit (818 KiB initial chunk per PR body) with plain wagmi `createConfig` (`injected()` + optional `walletConnect()`); injected wallets work without a Reown project id; removes `effect` and `framer-motion` from the web bundle | Without `VITE_REOWN_PROJECT_ID` the *entire app* is replaced by a config error (`apps/web/src/wagmi.tsx:65-74`); AppKit modal is the only connect path (`apps/web/src/components/WalletConnect.tsx:14-19`) |
| #345 “perf(web): cut hot-path re-renders…” | OPEN | Adds an `accept` predicate to `useWebSocket` so irrelevant price frames cost zero renders; buckets `RangeSelector` depth bars to ≤120 and replaces spread-max; shares one default-token-list fetch across pickers | Every WS frame re-renders every ticker consumer (`apps/web/src/hooks/useWebSocket.ts:92-97` → `apps/web/src/components/PriceTicker.tsx:76-87`); depth bars are unbounded (`apps/web/src/components/RangeSelector.tsx:25,40-46`) |

**RECOMMENDATION:** Treat #344 + #350 + #336 as the UX critical path — they are bug fixes, not improvements. §11 orders the remaining work assuming those three land.

---

## 4. Journey maps

### 4.1 Persona A — First-time LP (arrives with a wallet, no position, no Aether knowledge)

| Step | What must happen | FACT: what `main` does | Friction |
|---|---|---|---|
| 1. Land | Understand what this is | `/` redirects straight to `/swap` (`apps/web/src/routes/index.tsx:3-7`); nav offers Swap/Pools/Positions/Portfolio/Playground (`apps/web/src/routes/__root.tsx:23-29`) | No landing, no one-line value prop, no “try the playground first” path from the swap card itself |
| 2. Connect | Connect wallet | Header “Connect Wallet” opens the AppKit modal (`apps/web/src/components/WalletConnect.tsx:14-19`); if `VITE_REOWN_PROJECT_ID` is unset the whole app is an error (`apps/web/src/wagmi.tsx:65-74`) | Environment-dependent total block; AppKit metadata still says “Lean spot DEX on Uniswap V4” (`apps/web/src/wagmi.tsx:42`), contradicting the locked autonomous-LP positioning (`AGENTS.md:16-18`) |
| 3. Pick tokens | Choose a pair | Both fields start empty (`apps/web/src/routes/swap.tsx:48-49`); button reads “Swap ? → ?” (`apps/web/src/routes/swap.tsx:266`); each picker loads the API default list on first open (`apps/web/src/components/TokenSearch.tsx:105-120`) | No sensible defaults, no balances (hardcoded “Balance: 0.0”, `apps/web/src/components/swap/SwapAmountField.tsx:27`), no recent tokens |
| 4. Enter amount | Type an amount | Input strips non `[0-9.]` characters (`apps/web/src/components/swap/SwapAmountField.tsx:37`) but allows multiple dots; quote fires after 400 ms debounce (`apps/web/src/routes/swap.tsx:84-108`) | “1.2.3” passes the filter and fails opaquely at quote time |
| 5. Sign in | SIWE before swap | Swap button becomes “Sign In to Aether” (`apps/web/src/routes/swap.tsx:359-362`); nonce fetch uses GET (`apps/web/src/hooks/useSiweAuth.ts:58`) against a POST-only route (`apps/api/src/auth/routes.ts:19`) | **Journey zeroed** until #350; failure sets hook error state that the swap page never renders (§6.3) |
| 6. Swap | Sign tx | Build → wallet sign → receipt wait (`apps/web/src/routes/swap.tsx:140-168,206-247`); quote details show rate, price impact, pool fee, “Protocol fee: Free”, min received (`apps/web/src/components/swap/QuoteDetails.tsx:13-41`) | Good fee/rate surface; but no insufficient-balance pre-check, generic `String(err)` on failure (`apps/web/src/routes/swap.tsx:164-167`) |
| 7. Provide liquidity | Set range on mountain | Pool detail mounts the form (`apps/web/src/routes/pools.$poolId.tsx:141-143`); form defaults to ticks −600/+600 regardless of current tick (`apps/web/src/components/liquidity/LiquidityForm.tsx:93-94`); mountain shows “Pool depth data unavailable” (`apps/web/src/components/RangeSelector.tsx:48-52`) | The signature visual is an empty box; ticks are protocol vocabulary (Uniswap benchmark, §2) with no price equivalents beside them |
| 8. Zap / deposit | Single-sided deposit | Form computes fee gross/net (`apps/web/src/components/liquidity/LiquidityForm.tsx:374-391`), approves, then submits (`apps/web/src/components/liquidity/LiquidityForm.tsx:192-213`) | “Other side calculated at execution” (`:371-373`) — amount unknown before signing; v3 path fills the form then dead-ends (§7.3) |

### 4.2 Persona B — Active LP (already has positions, checks, rebalances)

| Step | FACT: what `main` does | Friction |
|---|---|---|
| Open positions | Fetches `GET /users/:address/positions` (`apps/web/src/routes/positions.tsx:110`); on `main` this 500s (§3, #344) and the page shows “Couldn’t load positions / The positions index returned HTTP 500” (`apps/web/src/routes/positions.tsx:189-193`) | The guaranteed path is the error card; raw HTTP status is user-facing copy |
| Read a position | Pair is literally “Token 0 / Token 1”, liquidity is the raw integer string (`apps/web/src/routes/positions.tsx:58-70,237-244`); portfolio shows raw-unit amounts and “Token 0 amount · raw units” (`apps/web/src/routes/portfolio.tsx:257-270`) | No symbols, no decimals formatting, no USD value, no in-range/out-of-range status — the three questions an LP opens this page to answer |
| Rebalance | Enters raw tick numbers + slippage + deadline (`apps/web/src/routes/positions.tsx:255-309`); submit only prepares a local intent, execution explicitly unavailable (`apps/web/src/routes/positions.tsx:252-254,303-308,342-347`) | Honest gating, but no `RangeSelector` reuse, no price equivalents, dead-end after full form effort |
| TP/SL | **No web surface exists.** Search for TP/SL in `apps/web/src` finds only fee-explainer sentences (`apps/web/src/components/liquidity/LiquidityForm.tsx:389`, `apps/web/src/routes/pools.new.tsx:299`) | Phase-2 differentiator (§9) has zero creation/monitoring UI on `main`; the API layer exists (`apps/api/src/routes/tp-sl.ts`) but is unreachable from the web app |
| Collect fees / close | No buttons anywhere in positions or portfolio routes (full-file read: `apps/web/src/routes/positions.tsx:201-363`, `apps/web/src/routes/portfolio.tsx:234-296`) | Active LP cannot act on a position from the web app at all on `main` |

### 4.3 Persona C — Returning user after reload (the hydration-bug class)

| Step | FACT: what `main` does | Friction |
|---|---|---|
| Reload page | Wallet reconnects via wagmi, but `useSiweAuth` state starts `{isAuthenticated:false}` (`apps/web/src/hooks/useSiweAuth.ts:43-46`) and never reads the stored token except on sign-out (`:113-114`) | Swap demands a fresh SIWE signature after *every* reload — the exact class fixed by #336 |
| New tab | Token is in `sessionStorage`, which does not survive the tab (`apps/web/src/hooks/useSiweAuth.ts:9-13,102-105`) | Even with hydration, a new tab re-signs; combined with the GET bug, sign-in is both impossible and ephemeral on `main` |
| Account switch mid-sign-in | `signIn` captures `address` in closure (`apps/web/src/hooks/useSiweAuth.ts:48-111`) with no post-await account check before storing the token (`:104-107`) | A signature resolved after switching accounts can be stored as the new account’s session (also addressed by #336 per its body) |
| Session expiry | Expired stored tokens are treated as unauthenticated (`apps/web/src/hooks/useSiweAuth.ts:17-22`) | Correct fail-closed behavior — the one hydration-adjacent behavior that is already right |

---

## 5. First-run and empty states

- **FACT:** `/` is a redirect to `/swap` (`apps/web/src/routes/index.tsx:3-7`), asserted by e2e (`apps/web/test/e2e/navigation.spec.ts:4-7`). There is no first-run explainer, onboarding checklist, or link from the swap card to the no-wallet playground (`apps/web/src/routes/playground.tsx:162-176`), which is the only surface a wallet-less visitor can learn from.
- **FACT:** Empty states are consistently *present but passive*: pools (“No pools found.”, `apps/web/src/routes/pools.tsx:168-176` — no clear-filter action), positions (“Provide liquidity first, then return here”, `apps/web/src/routes/positions.tsx:191-193`), portfolio (`apps/web/src/routes/portfolio.tsx:221-232` — no CTA button at all in the empty branch). **ASSUMPTION (S×F: medium × high):** first-time users hitting an empty portfolio get no next action; frequency is high because every new wallet starts empty.
- **FACT:** Loading states split into three patterns: spinner-only cards (`apps/web/src/routes/positions.tsx:170-181`), spinner + text (`apps/web/src/routes/portfolio.tsx:194-203`), and `role="status"` labeled spinners (`apps/web/src/routes/pools.tsx:141-148`). **RECOMMENDATION:** standardize on the labeled pattern; it is the only one assistive tech can announce.

## 6. Wallet onboarding and SIWE friction

### 6.1 AppKit-era connect (on `main`)

- **FACT:** Connect is AppKit-modal-only in the header (`apps/web/src/components/WalletConnect.tsx:14-19`), in positions/portfolio empty states (`apps/web/src/routes/positions.tsx:161-163`), and in the liquidity form (`apps/web/src/components/liquidity/LiquidityForm.tsx:240-242`). **FACT:** The swap page’s own “Connect Wallet” button has *no* `onClick` (`apps/web/src/routes/swap.tsx:355-358`) — a dead primary CTA on the default landing route. **ASSUMPTION (S×F: high × high):** this is the single most-hit dead button in the app; fix is one handler (open AppKit / dispatch the connect event #342 introduces).
- **FACT:** Networks are `[mainnet, sepolia, base, baseSepolia]` (`apps/web/src/wagmi.tsx:7`); “4663”/“robinhood” has zero matches in `apps/web/src`. **FACT:** `AGENTS.md:22-24` locks Robinhood Chain (id 4663 per `ROADMAP.md:28`) as beachhead. The beachhead chain is not selectable in the wallet layer on `main`.
- **FACT:** `cookieStorage` is configured with `ssr:false` (`apps/web/src/wagmi.tsx:24-25`) — wagmi’s SSR mechanism in a Vite SPA (see §2 benchmark; #336 removes the override).
- **FACT:** The chain badge renders the raw numeric id (`apps/web/src/components/WalletConnect.tsx:28`), and switch/disconnect remain clickable while an action is pending (`apps/web/src/components/WalletConnect.tsx:34-62` — only the spinner row is gated, `:46-51`).

### 6.2 SIWE sign-in friction

- **FACT (blocker):** GET-vs-POST nonce mismatch (§3, #350). **ASSUMPTION (S×F: blocking × every swap attempt):** 100% of swap sign-ins fail on `main`.
- **FACT:** Sign-in is a separate mandatory tap before the swap tap: `handleSwap` calls `signIn()` and returns (`apps/web/src/routes/swap.tsx:135-138`), so even after #350 a successful sign-in still requires a second click on “Swap”.
- **FACT:** Rejected signatures are invisible on the swap page. `useSiweAuth` stores `error: String(err)` (`apps/web/src/hooks/useSiweAuth.ts:108-110`), but `SwapPage` destructures only `isAuthenticated, signIn, token, loading` (`apps/web/src/routes/swap.tsx:46`) and renders only `quoteError` (`:348-353`). Positions and portfolio never call SIWE at all — they key off wallet address alone (`apps/web/src/routes/positions.tsx:100-110`, `apps/web/src/routes/portfolio.tsx:83-98`), so auth is simultaneously mandatory (swap) and absent (read surfaces), with a `/record` call that depends on the token (`apps/web/src/routes/swap.tsx:181-198`).
- **FACT:** The SIWE message itself is well-formed against EIP-4361 fields — domain host, address, statement, URI, version, chain id, nonce, issued-at (`apps/web/src/hooks/useSiweAuth.ts:63-74`) — matching the §2 benchmark. The friction is plumbing (method, hydration, error surfacing), not message content.

## 7. Core flows

### 7.1 Swap

- **FACT:** Quote lifecycle is handled thoughtfully: 400 ms debounce + abort (`apps/web/src/routes/swap.tsx:70-115`), expiry check with auto-refresh (`:127-131`), slippage presets 0.1/0.5/1.0 (`:32,282-289`), receipt-driven index recording with a retry banner (`:174-204,381-389`).
- **FACT:** Balances are hardcoded “0.0” (`apps/web/src/components/swap/SwapAmountField.tsx:27`) and there is no `useBalance`/`balanceOf` anywhere in `apps/web/src` (grep: no matches). There is therefore no insufficient-funds pre-check; the failure surfaces only as a wallet rejection or revert, rendered as generic `err.message` (`apps/web/src/routes/swap.tsx:164-167`). No rejected-signature (code 4001) special-casing exists anywhere in `apps/web/src`.
- **FACT:** Price impact above 5% only recolors the number coral (`apps/web/src/components/swap/QuoteDetails.tsx:22`) — no warning copy, no confirm gate. **ASSUMPTION (S×F: high × medium):** a first-time user can sign a >5%-impact swap having received a color change as the only signal.
- **FACT:** On success the card auto-resets after 3 s and clears the amount (`apps/web/src/routes/swap.tsx:240-247`), and no explorer link exists anywhere in the web app (grep: no `explorer`/`etherscan`/`blockscout` matches) — the tx hash is shown as raw text only in the liquidity flow (`apps/web/src/components/liquidity/LiquidityForm.tsx:414-415`), never linked.
- **FACT:** Token pickers are mouse-first: click-outside close via `mousedown` only, no Escape handling, no `aria-expanded`/listbox semantics, search input labeled by placeholder only (`apps/web/src/components/TokenSearch.tsx:91-99,174-206`). Search failures collapse to the same “No tokens found” as a genuine empty result (`apps/web/src/components/TokenSearch.tsx:146-147,218-222`).

### 7.2 Add liquidity, range selection, zap

- **FACT:** The depth mountain never renders (missing `liquidityDistribution`, §1). The selector window is fixed at ±24 spacings around the current tick (`apps/web/src/components/RangeSelector.tsx:18-22`) with two stacked full-width range inputs (`:62-85`), no current-price marker line or pill, and tick readouts only (`:87-91`). The numeric tick inputs beside it (`apps/web/src/components/liquidity/LiquidityForm.tsx:316-335`) are the *only* precise path — and they speak ticks, not prices.
- **FACT:** Defaults (−600/+600) are independent of the pool’s current tick (`apps/web/src/components/liquidity/LiquidityForm.tsx:93-94`); presets exist only in the playground (±5/10/25/50%, `apps/web/src/routes/playground.tsx:17-22`), not in the real form.
- **FACT:** Zap transparency is asymmetric: protocol fee gross/net is explicit (`apps/web/src/components/liquidity/LiquidityForm.tsx:376-391`, bigint-exact via `apps/web/src/lib/protocol-fee.ts:58-62`), but the swapped portion and resulting other-side amount are “calculated at execution” (`:371-373`) — the user signs an approval + zap without seeing the split.
- **FACT:** The v3 option is a dead end after full form effort: submit short-circuits to a gated warning (`apps/web/src/components/liquidity/LiquidityForm.tsx:134-137,411-418`). The button label “Add liquidity privately” (`:437`) promises a protected-submission property the form copy elsewhere says is “execution-gated” (`:263-266`) — contradictory labeling.
- **FACT:** Wrong-chain is handled well (blocking alert + switch button, `apps/web/src/components/liquidity/LiquidityForm.tsx:394-409`); approval and deposit are sequential wallet prompts with no step indicator (`:198-212`), and after submission the button disables permanently until any field changes (`:426-439` + reset in `:111-115`).

### 7.3 Rebalance, TP/SL, pool creation

- **FACT:** Rebalance on `main` is intent-only with honest unavailable badges (`apps/web/src/routes/positions.tsx:317,342-347`) but re-asks for raw ticks with no visual selector and no price equivalents (`:255-309`).
- **FACT:** TP/SL creation UI: **absent** (§4.2). Given `AGENTS.md:19` gates TP/SL on the Phase-0 G2.5 TWAP fix, absence is *planned* — but nothing on `main` tells a user TP/SL is coming, explains auto-recenter, or shows existing API-side orders. **RECOMMENDATION:** an inert-but-explained surface (what TP/SL will do, trigger semantics) beats discoverability-by-absence.
- **FACT:** Pool creation is the most carefully gated form: validation incl. token ordering and uint160 bounds (`apps/web/src/routes/pools.new.tsx:42-102`), price-recheck acknowledgement (`:312-331`), fee-free explainer (`:291-300`). Friction: “Fee (hundredths of a bip)” (`:233`) is jargon even by DeFi standards, and the pools index labels its link to this page “New Position” (`apps/web/src/routes/pools.tsx:94-98`), misnaming pool creation as position creation.

### 7.4 Positions / PnL comprehension

- **FACT:** Portfolio honestly labels raw units (`apps/web/src/routes/portfolio.tsx:260-265`) and defers USD PnL (`:280-282`), but comprehension cost is maximal: truncated `poolId` as the card title (`:249-252`), tick range as integers (`:258`), raw liquidity string (`:259`), no symbols (pool tokens are never fetched on this page), no value, no fee APY, no in/out-of-range badge. Positions page is the same class: “Token 0 / Token 1” pair (`apps/web/src/routes/positions.tsx:62-64`).
- **FACT:** No journal/history list exists on either page despite `costBasisToken0/1` fields being typed (`apps/web/src/routes/portfolio.tsx:25-27,272-279`).
- **ASSUMPTION (S×F: high × high):** an LP cannot answer “am I in range, what is it worth, what have I earned?” from either page today; this is the comprehension core of the Alpine pivot and currently the weakest surface.

## 8. Fee transparency (verified per surface)

| Surface | FACT: what is shown | Verdict |
|---|---|---|
| `QuoteDetails` (swap) | Pool fee “(to LPs)” + protocol fee “Free · 0%” (`apps/web/src/components/swap/QuoteDetails.tsx:24-31`) | Correct and exemplary |
| Liquidity form | 0.1% gross/net estimate + treasury explainer (`apps/web/src/components/liquidity/LiquidityForm.tsx:374-391`) | Correct; strongest surface |
| Rebalance card | “Protocol fee: Free … 0% on rebalance” (`apps/web/src/routes/positions.tsx:337-341,356`) | Correct |
| Pool creation | “Free” badge + explainer (`apps/web/src/routes/pools.new.tsx:291-300`) | Correct |
| Pools list/detail pool-fee badges | Bare `%` with no label (`apps/web/src/routes/pools.tsx:199`, `apps/web/src/routes/pools.$poolId.tsx:122`) | **ASSUMPTION (medium × high):** unlabeled percentages next to a brand whose one fee rule is “0.1% on entry” invite misreading pool LP fee as protocol fee |
| Playground | Pool fee shown (`apps/web/src/routes/playground.tsx:310-312`); paper entry does not deduct the 0.1% real entry fee | Acceptable for paper, but the learning transfer (“your real deposit will be 99.9% of input”) is never stated |
| Footer | “bps on-chain · no token” (`apps/web/src/routes/__root.tsx:66`) | Vague; the one place a global fee sentence could live says “bps” without a number |

**FACT:** The fee *math* is not the problem: `computeProtocolFee` mirrors the router’s floored bigint division (`apps/web/src/lib/protocol-fee.ts:58-62`) and the label constant is single-sourced (`:27-33`).

## 9. Error recovery

- **FACT (good):** Swap record-failure retry banner (`apps/web/src/routes/swap.tsx:381-389`), quote-expiry refresh (`:127-131`), portfolio/positions retry buttons (`apps/web/src/routes/portfolio.tsx:213-215`), pool-detail retry + back link (`apps/web/src/routes/pools.$poolId.tsx:69-87`).
- **FACT (bad):** Error copy leaks transport detail as user copy — “The positions index returned HTTP 500” (`apps/web/src/routes/positions.tsx:191-193`, `apps/web/src/routes/portfolio.tsx:210-212`), “Failed to load pool: HTTP {status}” (`apps/web/src/routes/pools.$poolId.tsx:19`). Rejected signatures, insufficient funds, and revert reasons share one generic rendering path (`String(err)`, e.g. `apps/web/src/routes/swap.tsx:166`, `apps/web/src/components/liquidity/LiquidityForm.tsx:215`). No error anywhere links to a block explorer (grep: none).
- **FACT:** The liquidity form’s post-submit state is terminal-looking: request set → button permanently “Transaction submitted” disabled (`apps/web/src/components/liquidity/LiquidityForm.tsx:426-439`) with no receipt wait, no success confirmation, no explorer link — a submitted-but-reverted tx and a confirmed tx look identical.

## 10. Mobile, accessibility, performance perception

### Mobile / responsive

- **FACT:** The responsive e2e checks only horizontal overflow at 375×667 across five routes (`apps/web/test/e2e/responsive.spec.ts:3-19`) — pool detail, playground, and charts are excluded, and overflow is the only property asserted. Header wraps nav to a second row on small screens (`apps/web/src/routes/__root.tsx:41`), swap is single-column `max-w-md` (`apps/web/src/routes/swap.tsx:270`).
- **ASSUMPTION (medium × high):** the two stacked range sliders (`apps/web/src/components/RangeSelector.tsx:62-85`, 9 px apart at `top-1`/`top-10`) and the fixed 500 px DexScreener iframe (`apps/web/src/components/DexScreenerChart.tsx:48`) are the top mobile risks; neither is covered by the existing spec.

### Accessibility

- **FACT (strengths):** `Input` wires `label htmlFor` + `aria-invalid` + `aria-describedby` (`apps/web/src/components/ui/Input.tsx:15-31`); `:focus-visible` 2 px primary outline globally (`apps/web/src/index.css:124-127`); `aria-busy` on loading buttons (`apps/web/src/components/ui/Button.tsx:35`); slider `aria-label`s (`apps/web/src/components/RangeSelector.tsx:63,75`); `aria-pressed` toggles (`apps/web/src/components/liquidity/LiquidityForm.tsx:256,279`); `MotionConfig reducedMotion="user"` (`apps/web/src/main.tsx:29`); theme applied pre-mount to avoid flash (`apps/web/src/main.tsx:12-14`).
- **FACT (gaps):** No skip link (header/nav/main at `apps/web/src/routes/__root.tsx:38-60`); `TokenSearch` has no keyboard model (no Escape/arrows/listbox, §7.1); dropdown menus are DaisyUI CSS-only (`apps/web/src/routes/__root.tsx:41-51`, `apps/web/src/components/WalletConnect.tsx:25-30`) with no focus management; the DexScreener iframe injects third-party content whose accessibility is unaudited and whose `theme` is hardcoded dark (`apps/web/src/components/DexScreenerChart.tsx:23,41`) even in light mode.
- **ASSUMPTION (needs measurement, inputs stated):** Muted text at `text-base-content/40|50|60` pervades footers/eyebrows/meta (`apps/web/src/routes/__root.tsx:62`, `apps/web/src/routes/pools.$poolId.tsx:112`) over `--color-base-100: oklch(16% 0.028 288)` (`apps/web/src/index.css:27,30`). Opacity-mixed foregrounds cannot be certified against the 4.5:1 benchmark (§2) from token values alone — a rendered contrast audit is required before claiming AA. Severity guess: medium × high (affects every page’s secondary text).

### Performance perception

- **FACT:** No `refetchInterval` exists anywhere in `apps/web/src` (grep: no matches); freshness relies on `staleTime` 60 s default (`apps/web/src/query-client.ts:6`), 30 s on pool detail (`apps/web/src/routes/pools.$poolId.tsx:37`), and the WebSocket ticker. `refetchOnWindowFocus` is off globally (`apps/web/src/query-client.ts:7`), so returning to a tab shows stale pools until remounted or manually refreshed (portfolio’s manual Refresh is the exception, `apps/web/src/routes/portfolio.tsx:134-139`).
- **FACT (on `main`, fixed by #345):** WS fan-out double-render (§3); unbounded depth bars with spread-max per render (`apps/web/src/components/RangeSelector.tsx:25,40-46`); duplicate default-list fetches per picker (`apps/web/src/components/TokenSearch.tsx:105-120`).
- **FACT (on `main`, fixed by #342):** AppKit ships an 818 KiB initial chunk and `framer-motion` is imported at the root (`apps/web/src/main.tsx:3`) — perceived-performance cost paid before first interaction (PR #342 body, §3).
- **FACT:** Chart redraw cost is outsourced: DexScreener iframe is `loading="lazy"` (`apps/web/src/components/DexScreenerChart.tsx:49`) — good for initial paint, but chart theme/size cannot adapt to app state (`:41,48`).

---

## 11. Prioritized backlog — top UX fixes (impact/effort ordered)

Effort: **S** = ≤1 day surface change, **M** = one focused PR, **L** = multi-PR. Impact: **blocker/high/med**. “Flag” marks work already in flight — do not duplicate.

| # | Item | Impact | Effort | Evidence (FACT on `main`) | First concrete step |
|---|---|---|---|---|---|
| 1 | **Fix SIWE nonce method + surface auth errors** — FLAG: #350 in flight | blocker | S | GET vs POST (`useSiweAuth.ts:58` vs `auth/routes.ts:19`); hook error never rendered (`swap.tsx:46,348-353`) | Merge #350; add `error` to swap destructure and render beside the Sign-In button |
| 2 | **Make Connect Wallet on swap actually connect** | blocker | S | Dead button, no handler (`swap.tsx:355-358`) | Wire `onClick` to AppKit `open()` today; #342’s `aether:connect-wallet` event after it lands |
| 3 | **Hydrate SIWE session across reload** — FLAG: #336 in flight | blocker | S | State starts unauthenticated; token read only on sign-out (`useSiweAuth.ts:43-46,113-114`) | Merge #336; keep `sessionStorage` only if product accepts per-tab re-sign, else move with #336’s storage change |
| 4 | **Fix positions 500** — FLAG: #344 in flight | blocker | S | Unqualified `is_active` (`position.service.ts:97`) | Merge #344; replace “returned HTTP 500” copy with human error + Retry (§9) |
| 5 | **Real balances + insufficient-funds pre-check** | high | M | Hardcoded “Balance: 0.0” (`SwapAmountField.tsx:27`); no `useBalance` in app | `useBalance` per selected token; disable swap with “Insufficient {symbol}” state; MAX button |
| 6 | **Render the mountain: depth data + current-price marker + price readouts** | high | M | No distribution passed (`LiquidityForm.tsx:306-315`); fallback text (`RangeSelector.tsx:48-52`); ticks-only labels (`:87-91`) | Pass bucketed distribution (bound ≤120 per #345); add price equivalents (tick→price) under handles; current-tick marker line |
| 7 | **Positions/portfolio comprehension pass: symbols, USD value, in-range badge** | high | M | “Token 0 / Token 1” (`positions.tsx:62-64`); raw units (`portfolio.tsx:260-270`) | Join token metadata (already fetched on pool detail, `pools.$poolId.tsx:42-57`); format with decimals; in-range/out-of-range from current tick |
| 8 | **Add Robinhood Chain (4663) to wallet networks** | high | S | Networks omit it (`wagmi.tsx:7`); zero matches in `apps/web/src`; locked beachhead (`AGENTS.md:22`) | Define chain in wagmi config via AppKit `networks` (#342 plain-config makes this trivial post-merge) |
| 9 | **Human error taxonomy: rejected signature / insufficient funds / revert + explorer links** | high | M | Generic `String(err)` everywhere (§9); zero explorer links | Map viem error codes (4001) to copy; link every txHash to the chain explorer |
| 10 | **Range presets + price-first inputs on the real liquidity form** | med | M | Tick defaults −600/+600 (`LiquidityForm.tsx:93-94`); presets only in playground (`playground.tsx:17-22`) | Port playground presets; default range centered on `pool.currentTick`; show ±% beside ticks |
| 11 | Keyboard-operable token search + dropdown semantics | med | M | Mouse-only close, no listbox (`TokenSearch.tsx:91-99,208-244`) | Escape/arrows/Enter, `aria-expanded`, focus return to trigger |
| 12 | Polling freshness policy (pools/positions) + focus refetch | med | S | No `refetchInterval`; focus refetch off (`query-client.ts:7`) | `refetchInterval` 30 s on pools query; re-enable focus refetch for positions |
| 13 | A11y sweep: skip link, muted-text contrast audit, RangeSelector target spacing | med | M | No skip link (`__root.tsx:38-60`); `/40` text (§10 assumption) | Rendered contrast audit vs 4.5:1 (§2); separate sliders or enlarge hit areas (≥24 px, §2) |
| 14 | TP/SL + auto-recenter inert explainer surface | med | M | No web surface (§7.3); Phase-2 gated on G2.5 (`AGENTS.md:19`) | “Coming with keeper” card on positions explaining trigger semantics; no fake controls |
| 15 | Swap success persistence: keep confirmation + hash after reset | low | S | 3 s auto-reset clears amount (`swap.tsx:240-247`) | Persistent success row with explorer link until next amount entry |

**Quick wins (S effort, do regardless of #342/#345/#336 sequencing):** #2, #5-partial (balance display), #8, #9 (4001 copy), #15, pool-fee badge labels (§8), “New Position” → “New Pool” rename (`pools.tsx:95-97`), footer fee sentence with the actual 0.1% number (`__root.tsx:66`).

**Sequencing note (RECOMMENDATION):** land #344/#350/#336 first (they unblock measurement of everything else), then #342 (wallet layer churn makes #8 and TokenSearch work cheaper after it), with #345’s `RangeSelector` bucketing as the base for #6.

---

## 12. Method & limitations

- **FACT:** This audit is static code reading at `c8f70faa4`; no browser session, wallet, or deployed environment was exercised, per the research-only brief. Claims like “the mountain never renders” follow from a missing prop at the single mount site — they are code-path certainties, not screenshots.
- **ASSUMPTION:** Severity × frequency guesses are labeled per finding. No analytics, session recordings, or user interviews informed them; the first instrumented build should replace them with observed funnel data (connect → sign-in → quote → sign → confirmed).
- Open PR states (#336/#342/#344/#345/#350) were verified via `gh pr view` on 2026-12-14; bodies are cited as claims of those PRs, not re-run verification.

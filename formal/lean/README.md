# Formal specs/proofs — CL tick + fee math (Lean, with Bend mirror)

Pure-math specifications for the parts of AetherDEX that must never be
wrong: Uniswap v3/v4 tick ↔ `sqrtPriceX96` bounds, liquidity amounts
derived from a liquidity delta, the flat 0.1% protocol entry fee, and
the rounding direction of every quoted amount. Each Lean definition
mirrors an exact Solidity/TypeScript formula and cites it; each proven
lemma is about that mirror, so a reviewer can open the cited line and
compare, symbol for symbol.

**Sync commit:** this spec describes the code at base `main`
`8b1299f94` (`feat(web): migrate to Tailwind 4…`). If any file cited
below changes, re-run the checks in §6 and update the fixture table
before moving the sync commit forward. No product code is changed by
this directory.

## 1. Tooling research (verified on this machine, macOS arm64)

No Java is needed for either tool — both ship native arm64 binaries
via their official installers, and both were already installed here:

| Tool                  | Version found                                                  | Check run                              | Install (fresh machine)                                                                                                                                      |
| --------------------- | -------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lean 4 (elan-managed) | 4.34.0, `arm64-apple-darwin24.6.0`; elan 4.2.4; Lake 5.0.0-src | `lean --version`, `lake build`         | `curl https://elan.lean-lang.org/elan-init.sh -sSf \| sh`, then `elan default leanprover/lean4:stable` (aarch64 macOS is a Tier-1 platform at lean-lang.org) |
| Bend 2                | 2.0.40 (update nag offers 2.0.41)                              | `bend version`, `bend Bend/PROOF.bend` | `curl -fsSL https://bend-lang.com/install.sh \| sh` (supports macOS/Linux arm64+x64; installs to `~/.bend/bin/bend`)                                         |

Notes from the research, with consequences for this repo:

- **Lean builds here use core Lean only — no Mathlib dependency.**
  `ring`/`norm_num`/`positivity`/`linarith` are Mathlib tactics and are
  _not_ available; the proofs below use `omega`, `Nat.div_add_mod`,
  `Nat.mod_lt`, `Nat.div_le_div_right` and explicit `Nat.mul_comm`
  rewrites instead. This is deliberate: Mathlib is a large
  dependency tree to pull into a repo whose policy is
  latest-always (AGENTS.md, Dependencies) and whose CI does not run
  Lean yet. Cost: the ∀-tick monotonicity/ideal-approximation proofs
  that need real logarithm/exponential monotonicity stay skeletons
  (§5). Adding Mathlib later is the documented unblock path.
- **Bend 2** (bend-lang.com): single `bend` command, Python-shaped
  syntax, Lean-like dependent proofs (`LAWS.bend` states laws,
  `PROOF.bend` proves them; `bend PROOF.bend --verdict` rechecks with
  a small kernel that itself has a Lean proof). Its `Nat` is a unary
  `Succ` chain (visible via `bend base Nat`), so Bend is used here as
  a concrete-fixture mirror for small amounts, not as the ∀-proof
  vehicle — the ∀-proofs are in Lean.
- **pstack**: the installed `setup-pstack` skill is a _model-routing_
  configuration skill (it writes `~/.cursor/rules/pstack-models.mdc`
  mapping pstack roles to model slugs); it contains no proof tooling.
  Its step 8 offers to generate a formal-verification skill, and the
  companion `create-formal-verification-skill` skill's rules were
  followed here: spec must be true to the code (every definition
  cites the line it mirrors), able to fail (§7 shows both checkers
  failing on mutations), findings stay findings, honest scope (§5),
  one cheap rerun command (§6), and a recorded sync commit (above).

## 2. What is modelled, where (source map)

Vendored v4-core lives at `packages/contracts/lib/v4-core/src/libraries/`
(referred to below as `TickMath.sol:NN` etc.). AetherDEX's own
contracts are under `packages/contracts/src/`; web mirrors under
`apps/web/src/lib/`.

| Concept                                | Solidity source                                                                                                | TS source                                                                                              | Lean definition                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Tick bounds ±887272                    | `TickMath.sol:20,23`; revert `:70`                                                                             | — (SDK)                                                                                                | `minTick`, `maxTick`, `ValidTick` (`Tick.lean`)               |
| Sqrt-price bounds                      | `TickMath.sol:31,33`; inverse domain `:121-129`                                                                | —                                                                                                      | `minSqrtPrice`, `maxSqrtPrice`, `ValidSqrtPrice`              |
| Q96 = 2^96                             | `FixedPoint96.sol:8-9`                                                                                         | `playground.ts:268` (float)                                                                            | `q96`                                                         |
| `getSqrtPriceAtTick` concrete function | `TickMath.sol:57-114` (factors `:80-100`, invert-up `:104`, round-up shift `:106-111`)                         | `priceFromTick` float `playground.ts:274-276` (display only)                                           | `tickMagPrice`, `getSqrtPriceAtTick?`                         |
| Strict-interior swap limits            | `AetherRouter.sol:580-582`, `AetherTPSL.sol:426-432`                                                           | —                                                                                                      | `sqrtPriceLimitZeroForOne/OneForZero`                         |
| Usable ticks (spacing)                 | `TickMath.sol:39-50`                                                                                           | `snapV3Tick` SDK `v3-liquidity.ts:135-140`; validation `liquidity.ts:76-80`, `v4-liquidity.ts:211-217` | `maxUsableTick`, `minUsableTick`                              |
| Direct/inverse price ×1e18             | `AetherHook.sol:429-453` (`:434-437` direct, `:441-452` full-precision inverse), twin `AetherTPSL.sol:434-438` | float `playground.ts:267-276`                                                                          | `priceX18`, `inversePriceX18`                                 |
| `amount1Delta` L·\|Δ√P\|/Q96           | `SqrtPriceMath.sol:234-254` (`absDiff :214-225`, floor `:250`, ceil `:251-253`)                                | SDK `Position.fromAmounts(useFullPrecision)` `v4-liquidity.ts:107-115`, `v3-liquidity.ts:153-160`      | `amount1DeltaDown/Up`                                         |
| `amount0Delta` two-step                | `SqrtPriceMath.sol:188-211` (sort `:194`, nested ceil `:208`, nested floor `:209`, `InvalidPrice :197-202`)    | same SDK calls                                                                                         | `amount0DeltaDown/Up`                                         |
| Signed mint/burn rounding              | `SqrtPriceMath.sol:261-288` (mint↑ `:267-269,:284-286`, burn↓)                                                 | same                                                                                                   | `signedAmount0Mag`, `signedAmount1Mag`                        |
| Swap amountOut ↓ / amountIn ↑ / fee ↑  | `SwapMath.sol:51-107` (`:67-68,:84-90,:100-104`; fee-less remainder floor `:64-65`)                            | quote is server/API data; formatting only `swap.ts:19-54`                                              | direction theorems in `Liquidity.lean` (calls cited above)    |
| Next-price rounding                    | `SqrtPriceMath.sol:20-52` (amount0-add ↑ `:47`), `:76-100` (amount1-add ↓ `:94-100`)                           | —                                                                                                      | `nextSqrtFromAmount0Add`, `nextSqrtFromAmount1Add`            |
| Protocol fee 10/10000 floor            | `AetherRouter.sol:41,44,589-596` (charge `:595-596`; deposits only `:253-254,:307`)                            | `protocol-fee.ts:27,38-40,58-62` bigint exact; `:73-81` number path is display-only per `:19-21`       | `protocolFee`, `amountAfterFee` (`Fee.lean`); Bend `Fee.bend` |
| Slippage minimum floor                 | —                                                                                                              | `v4-liquidity.ts:138-139` (`:224-226` bps ≤ 500), `v3-liquidity.ts:332-337`                            | `minAfterSlippageBps`                                         |

Conventions: Lean `Nat` mirrors Solidity `uint256`/TS `bigint` for
non-negative base-unit amounts (all fee/amount inputs are
non-negative on-chain). `Option` `none` models a Solidity revert.
Where Solidity has overflow-fallback branches, the Lean mirror takes
the primary branch and the README/§5 lists the excluded precondition.

## 3. Proven properties (Lean, no `sorry` anywhere in `AetherFormal/`)

Rounding (`Rounding.lean`, mirroring `FullMath.sol:8,14,104-116` and
`UnsafeMath.sol:12-16`):

- `mulDiv_mul_le`: floored `a*b/d` never exceeds the exact rational.
- `le_mulDivRoundingUp_mul` (d>0): ceiled `a*b/d` never undershoots it.
- `ceilDiv_mul_lt`: ceiling overshoots by less than one unit.
- `nested_floor_cross` / `nested_ceil_cross`: the two-step
  `amount0` divisions keep the same direction against the exact
  single rational `(L<<96)·gap/(hi·lo)`.

Fee (`Fee.lean`):

- `protocolFee_eq_div_1000`: `gross·10/10000 = gross/1000` (floor).
- `protocolFee_add_amountAfterFee`: fee + net = gross exactly.
- `protocolFee_eq_zero_iff`: fee = 0 ↔ gross < 1000 base units.
- `protocolFee_le_ideal_cross`: `fee·10000 ≤ gross·10` (never > 0.1%).
- `protocolFee_mono`, `amountAfterFee_mono`: both sides monotone.
- Aggregate over charge lists (added 2026-12-15):
  `totalProtocolFee_add_totalAmountAfterFee` — Σfee + Σnet = Σgross over
  any number of per-token charges (the treasury-balance statement; router
  double-sided charges are two list elements, `AetherRouter.sol:253-254`),
  `totalProtocolFee_le_sum`, `totalProtocolFee_eq_zero_of_all_lt`, and the
  two-token specialisations `doubleSided_conservation`,
  `doubleSided_fee_le`, `doubleSided_no_fee_below_1000`. The intended v3 zap
  would be a one-element list through the same `protocolFee`; today's
  `AetherV3ZapExecutor` charges nothing — see
  `formal/tla/EntryFeeConservation.tla` for that gap, modelled not hidden.

Tick (`Tick.lean`):

- `constants_ordered`, `q96_between_bounds` (tick 0 inside bounds).
- `sqrtPriceLimits_valid`: `MIN+1` and `MAX−1` are strictly inside
  the `getTickAtSqrtPrice` domain (the V4 acceptance condition).
- `maxUsableTick_le/dvd/maximal`, `minUsableTick_valid`: usable
  ticks are spacing multiples, in-bounds, and maximal.

Liquidity (`Liquidity.lean`):

- Symmetry under price-order swap (the `SqrtPriceMath.sol:194` sort)
  and zero-liquidity → zero amounts, both roundings, both currencies.
- `amount1DeltaDown_mul_q96_le` / `le_amount1DeltaUp_mul_q96`:
  currency1 amountOut ≤ exact ≤ amountIn.
- `amount0DeltaDown_mul_le` / `le_amount0DeltaUp_mul` (prices > 0):
  currency0 amountOut ≤ exact ≤ amountIn, nested-division forms.
- `signedAmount1Mag_mint_ge/burn_le`, `signedAmount0Mag_mint_ge`:
  minting charges ≥ exact, burning pays ≤ exact.
- `nextSqrtFromAmount0Add_ge_cross`: amount0-add next price ≥ exact
  (rounds up); `nextSqrtFromAmount1Add_sub_le`: amount1-add
  displacement ≤ exact (rounds down).
- `amount*DeltaDown_mono_liquidity`: round-down amounts monotone in L.
- `minAfterSlippageBps_zero/le`: tolerant minimum ≤ expectation,
  equal at 0 bps.

## 4. Fixture table (generated, cross-checked three ways)

Generated by `tools/fixtures.py` (stdlib Python transliteration of
the same formulas; it _asserts_ the transliteration reproduces
`MIN/MAX_SQRT_PRICE` and tick 0 = Q96 before printing). The same
values are `by decide` examples in `AetherFormal/Fixtures.lean`, so
Python, Lean, and the Solidity constants must all agree to build.

Tick → sqrtPriceX96 / priceX18 / inverseX18 (`AetherHook.sol:434-452`):

| tick    | sqrtPriceX96                                      | priceX18                                                  | inverseX18                                                |
| ------- | ------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| −887272 | 4295128739                                        | 0                                                         | 340256786698763678858396856460488307819979090561317864144 |
| −1000   | 75364347830767020784054125655                     | 904841941932768878                                        | 1105165392603232697                                       |
| −1      | 79224201403219477170569942574                     | 999900009999000099                                        | 1000099999999999999                                       |
| 0       | 79228162514264337593543950336                     | 1000000000000000000                                       | 1000000000000000000                                       |
| 1       | 79232123823359799118286999568                     | 1000100000000000000                                       | 999900009999000099                                        |
| 1000    | 83290069058676223003182343270                     | 1105165392603232697                                       | 904841941932768878                                        |
| 887272  | 1461446703485210103287273052203988822378723970342 | 340256786836388094070642339899681172762184831912720469415 | 0                                                         |

Fee (`gross → fee, net`): 0→0,0 · 999→0,999 · 1000→1,999 ·
1999→1,1998 · 123456789→123456,123333333 ·
10¹⁸→1000000000000000,999000000000000000.
Aggregate (`grosses → total fee, total net`, added 2026-12-15):
[1000, 999]→1,1998 · [1999, 2000]→3,3996 (both `by decide` in Fixtures).

Liquidity deltas, L=1,000,000, tick 0→1000 sqrt prices
(exact amount0 ≈ 48768.198, amount1 ≈ 51268.468):
amount0 down 48768 / up 48769; amount1 down 51268 / up 51269 —
the pool-favouring direction differs by exactly 1 wei per side.

Misc: `mulDiv(7,3,2)=10`, ceil 11;
`mulDivRoundingUp(10³⁰,10³⁰,7)=…142858` (floor …142857);
`minAfterSlippageBps(1000003, 50)=995002`;
`maxUsableTick`: spacing 1→887272, 10→887270, 60→887220, 200→887200.

## 5. Skeletons and exact blockers (honest scope)

Stated as propositions/definitions only — **not** proven, and no
`⊢ sorry` is used to fake them:

1. **∀-tick monotonicity & bounds of `getSqrtPriceAtTick?`**
   (`TickSqrtPriceMonotoneProp`, `TickSqrtPriceBoundsProp` in
   `Tick.lean`). Blocker: relating the 20-factor floor-rounded
   magic-constant product (`TickMath.sol:78-100`) to the ideal
   `1.0001^tick` for all ticks needs real log/exp monotonicity —
   i.e. Mathlib, deliberately not depended on (§1). Finite-sample
   evidence: the 7-point strict chain in `Fixtures.lean` + the
   Python sample assert. Unblock: add Mathlib and prove per-factor
   interval bounds, or import an existing verified TickMath.
2. **Bend ∀-conservation law** `fee_net_conserve_all`
   (`Bend/LAWS.bend`, intentionally open; gate output in §6).
   Blocker: Bend `Base` ships `Nat.divmod.go` with no spec lemmas;
   the ∀-proof needs a divmod invariant proof over unary recursion,
   and Bend has no tactics. The ∀-statement _is_ proven in Lean
   (`protocolFee_add_amountAfterFee`).
3. **SDK liquidity selection**: `Position.fromAmounts` (used at
   `v4-liquidity.ts:107-115`, `v3-liquidity.ts:153-160`) picks
   liquidity as the min of the two currency-derived candidates
   internally in `@uniswap/v4-sdk`/`v3-sdk`, which are **not
   vendored in this repo** (no `node_modules` in the worktree), so
   that formula could not be mirrored line-by-line. The repo-side
   facts _are_ modelled: `useFullPrecision: true` at both call
   sites, and the resulting `liquidityDelta` range check
   (`0 < Δ ≤ 2^127−1`, `v4-liquidity.ts:116`).
4. **`getTickAtSqrtPrice` as a function** is not implemented —
   only its domain (`ValidSqrtPrice`) is modelled. Its log
   approximation (`TickMath.sol:121-237`) is the other half of
   blocker 1. Note the domain asymmetry is spec-relevant already:
   `MAX_SQRT_PRICE` (image of MAX_TICK) is _excluded_ (`:124`).
5. **Overflow preconditions** excluded by unbounded `Nat`:
   protocol fee `gross·10` must fit uint256 (`AetherRouter.sol:595`
   plain `*`); `getNextSqrtPriceFromAmount0RoundingUp` fallback
   (`SqrtPriceMath.sol:50-52`) and amount1 `mulDiv` branch
   (`:94-98`, same floor value — noted at the definition);
   `FullMath` result-fits-uint256 (`FullMath.sol:30`).
   Callers must discharge these; they are listed at each definition.

Findings while mirroring (no product-code change made, per scope):
the inverse-price full-precision construction
(`AetherHook.sol:441-452`) is load-bearing — at MIN_TICK the direct
priceX18 is exactly 0 while the reciprocal is huge (fixture table);
and the `number` fee path (`protocol-fee.ts:73-81`) and float price
helpers (`playground.ts:267-276`) are display-only and must never
size on-chain amounts (their own headers say so).

## 6. How to run (exact commands, expected output)

```sh
cd formal/lean
lake build
# → "Build completed successfully (8 jobs)."  (no warnings, no sorry)

python3 tools/fixtures.py
# → asserts endpoints, prints the §4 tables

bend Bend/PROOF.bend
# → prints "SOME PROOFS FAIL / Error: 1 TODO found." and exits 1.
#   That is EXPECTED: every concrete law in Bend/LAWS.bend checks by
#   computation; the single open ∀-skeleton law (§5.2) is the 1 TODO.
#   (With that one law stripped in a scratch copy, the same command
#   prints `12n` and exits 0 — verified, §7.)
bend Bend/PROOF.bend --verdict   # same gate, rechecked by Bend's proven kernel
```

`lake build` takes ~30s cold on this machine (mostly the `decide`
fixtures evaluating the concrete TickMath port in-kernel).

## 7. Able-to-fail evidence (mutations run in scratch copies)

- **Lean**: in a copy of this project, fixture expectation mutated
  `protocolFee 1000 = 1` → `= 2` ⇒ build fails:
  ``Tactic `decide` proved that the proposition … is false``
  at `Fixtures.lean:69`, exit 1. Unmutated: exit 0.
- **Bend**: in a copy of `Bend/`, divisor mutated `1000n → 999n`
  (skeleton law stripped so the failure is mutation-attributable) ⇒
  `SOME PROOFS FAIL … expected: 1n / observed: 0n …
  Location: Laws.fee_sub_bps`, exit 1. Unmutated (skeleton stripped):
  prints `12n`, exit 0.

## 8. Layout

```
formal/lean/
  lean-toolchain            leanprover/lean4:v4.34.0
  lakefile.lean             no external dependencies
  AetherFormal.lean         library root
  AetherFormal/Rounding.lean  mulDiv floor/ceil + direction lemmas
  AetherFormal/Fee.lean       0.1% protocol fee mirror + proofs
  AetherFormal/Tick.lean      tick/sqrtPrice bounds, concrete TickMath port, skeletons
  AetherFormal/Liquidity.lean amount0/1 deltas, signed rounding, next-price, slippage min
  AetherFormal/Fixtures.lean  decide-checked fixture equalities (§4)
  Bend/Fee.bend             Bend Nat mirror of the fee
  Bend/LAWS.bend            concrete fixture laws + 1 open ∀ skeleton
  Bend/PROOF.bend           computation proofs of the concrete laws
  tools/fixtures.py         independent Python cross-check generator
```

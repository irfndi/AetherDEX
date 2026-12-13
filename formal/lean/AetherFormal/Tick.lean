/-
  Concentrated-liquidity tick ↔ sqrtPriceX96 bounds.

  Source of truth (vendored `packages/contracts/lib/v4-core`):
  * `TickMath.MIN_TICK = -887272`, `MAX_TICK = 887272`
    (TickMath.sol:20,23) — "computed from log base 1.0001 of 2**-128 / 2**128".
  * `TickMath.MIN_SQRT_PRICE = 4295128739` (TickMath.sol:31),
    `MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342`
    (TickMath.sol:33) — the images of MIN/MAX_TICK.
  * `getSqrtPriceAtTick` reverts for `|tick| > MAX_TICK` (TickMath.sol:70);
    price definition `sqrt(1.0001^tick) * 2^96` (TickMath.sol:52-56).
  * `getTickAtSqrtPrice` reverts outside `[MIN_SQRT_PRICE, MAX_SQRT_PRICE)`
    (TickMath.sol:121-129). Note the asymmetry: `MAX_SQRT_PRICE` is the
    image of `MAX_TICK` but is *not* in the inverse function's domain
    (TickMath.sol:124 "the price can never reach the price at the max tick").
  * `FixedPoint96.Q96 = 2^96` (FixedPoint96.sol:9, RESOLUTION=96 :8).
  * Strict-interior swap limits used by AetherDEX itself:
    `MIN_SQRT_PRICE + 1` / `MAX_SQRT_PRICE - 1` (AetherRouter.sol:580-582,
    AetherTPSL.sol:430-432; rationale AetherTPSL.sol:426-429).
  * `maxUsableTick/minUsableTick` (TickMath.sol:39-50): truncating
    division toward zero, symmetric because MIN_TICK = -MAX_TICK.
  * King price conversion `_tickToPriceX18` (AetherHook.sol:429-453,
    twin at AetherTPSL.sol:434-438): `priceX18 = mulDiv(mulDiv(s,s,Q96),1e18,Q96)`;
    the inverse is computed at full precision from `s`, never as
    `1/priceX18` (AetherHook.sol:441-452), which is why the inverse at
    MIN_TICK is representable even though the direct price rounds to 0.

  TypeScript mirrors (display/validation only, never sizes txs):
  `priceFromTick = 1.0001 ** tick` (apps/web/src/lib/playground.ts:274-276),
  `priceFromSqrtPriceX96 = (s/Q96)^2` in float (playground.ts:267-271),
  tick-multiple/ordering validation (liquidity.ts:76-80,
  v4-liquidity.ts:211-217, v3-liquidity.ts:339-349).
-/

import AetherFormal.Rounding

namespace AetherFormal

/-- `FixedPoint96.Q96 = 2^96` (FixedPoint96.sol:9). -/
def q96 : Nat := 2 ^ 96

/-- `TickMath.MIN_TICK` (TickMath.sol:20). -/
def minTick : Int := -887272

/-- `TickMath.MAX_TICK` (TickMath.sol:23). -/
def maxTick : Int := 887272

/-- `TickMath.MIN_SQRT_PRICE` (TickMath.sol:31) = `getSqrtPriceAtTick(MIN_TICK)`. -/
def minSqrtPrice : Nat := 4295128739

/-- `TickMath.MAX_SQRT_PRICE` (TickMath.sol:33) = `getSqrtPriceAtTick(MAX_TICK)`. -/
def maxSqrtPrice : Nat :=
  1461446703485210103287273052203988822378723970342

/-- Domain of `getSqrtPriceAtTick` (TickMath.sol:70).
    `abbrev` so the `Decidable` instance is reachable in
    `getSqrtPriceAtTick?`'s `if`. -/
abbrev ValidTick (t : Int) : Prop :=
  minTick ≤ t ∧ t ≤ maxTick

/-- Domain of `getTickAtSqrtPrice` (TickMath.sol:123-129):
    `[MIN_SQRT_PRICE, MAX_SQRT_PRICE)` — upper bound exclusive. -/
abbrev ValidSqrtPrice (s : Nat) : Prop :=
  minSqrtPrice ≤ s ∧ s < maxSqrtPrice

/-- Swap limit zeroForOne (AetherRouter.sol:581; AetherTPSL.sol:431). -/
def sqrtPriceLimitZeroForOne : Nat := minSqrtPrice + 1

/-- Swap limit oneForZero (AetherRouter.sol:581; AetherTPSL.sol:431). -/
def sqrtPriceLimitOneForZero : Nat := maxSqrtPrice - 1

theorem constants_ordered : minSqrtPrice < maxSqrtPrice := by
  unfold minSqrtPrice maxSqrtPrice
  decide

/-- Tick 0 maps to `Q96` between the bounds: `1.0001^0 = 1`. -/
theorem q96_between_bounds : minSqrtPrice < q96 ∧ q96 < maxSqrtPrice := by
  unfold minSqrtPrice maxSqrtPrice q96
  decide

/-- The router/TPSL limits lie strictly inside `ValidSqrtPrice`, i.e.
    they pass V4's `PriceLimitOutOfBounds` check
    (`≤ MIN_SQRT_PRICE` / `≥ MAX_SQRT_PRICE` revert, AetherTPSL.sol:426-429). -/
theorem sqrtPriceLimits_valid :
    ValidSqrtPrice sqrtPriceLimitZeroForOne ∧
      ValidSqrtPrice sqrtPriceLimitOneForZero := by
  have h1 : minSqrtPrice + 1 < maxSqrtPrice := by
    unfold minSqrtPrice maxSqrtPrice; decide
  have h2 : minSqrtPrice < maxSqrtPrice - 1 := by
    unfold minSqrtPrice maxSqrtPrice; decide
  unfold ValidSqrtPrice sqrtPriceLimitZeroForOne sqrtPriceLimitOneForZero
  omega

/-- `TickMath.maxUsableTick` (TickMath.sol:39-43) on `Nat` spacing.
    Solidity `int24` division truncates toward zero; for the positive
    `MAX_TICK` this equals `Nat` division. Precondition `spacing > 0`
    (a zero spacing reverts on-chain; `Nat` division by 0 is 0 here). -/
def maxUsableTick (spacing : Nat) : Nat :=
  (887272 / spacing) * spacing

/-- `TickMath.minUsableTick` (TickMath.sol:46-50); symmetric since
    `MIN_TICK = -MAX_TICK` and Solidity division truncates toward zero. -/
def minUsableTick (spacing : Nat) : Int :=
  -(maxUsableTick spacing : Int)

theorem maxUsableTick_le {spacing : Nat} (_hs : 0 < spacing) :
    maxUsableTick spacing ≤ 887272 := by
  unfold maxUsableTick
  exact div_mul_le 887272 spacing

theorem maxUsableTick_dvd (spacing : Nat) :
    spacing ∣ maxUsableTick spacing := by
  unfold maxUsableTick
  exact ⟨887272 / spacing, Nat.mul_comm _ _⟩

theorem maxUsableTick_maximal {spacing : Nat} (hs : 0 < spacing) :
    887272 < maxUsableTick spacing + spacing := by
  have h := Nat.div_add_mod 887272 spacing
  have hr := Nat.mod_lt 887272 hs
  unfold maxUsableTick
  rw [Nat.mul_comm (887272 / spacing) spacing]
  omega

theorem minUsableTick_valid {spacing : Nat} (hs : 0 < spacing) :
    ValidTick (minUsableTick spacing) := by
  have h := maxUsableTick_le hs
  unfold ValidTick minUsableTick minTick maxTick
  omega

/-- Magic Q128.128 factors per set bit of `|tick|`, in Solidity
    evaluation order (TickMath.sol:82-100, bits 0x2 … 0x80000). -/
def tickMagicFactors : List (Nat × Nat) :=
  [ (0x2,     0xfff97272373d413259a46990580e213a)
  , (0x4,     0xfff2e50f5f656932ef12357cf3c7fdcc)
  , (0x8,     0xffe5caca7e10e4e61c3624eaa0941cd0)
  , (0x10,    0xffcb9843d60f6159c9db58835c926644)
  , (0x20,    0xff973b41fa98c081472e6896dfb254c0)
  , (0x40,    0xff2ea16466c96a3843ec78b326b52861)
  , (0x80,    0xfe5dee046a99a2a811c461f1969c3053)
  , (0x100,   0xfcbe86c7900a88aedcffc83b479aa3a4)
  , (0x200,   0xf987a7253ac413176f2b074cf7815e54)
  , (0x400,   0xf3392b0822b70005940c7a398e4b70f3)
  , (0x800,   0xe7159475a2c29b7443b29c7fa6e889d9)
  , (0x1000,  0xd097f3bdfd2022b8845ad8f792aa5825)
  , (0x2000,  0xa9f746462d870fdf8a65dc1f90e061e5)
  , (0x4000,  0x70d869a156d2a1b890bb3df62baf32f7)
  , (0x8000,  0x31be135f97d08fd981231505542fcfa6)
  , (0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9)
  , (0x20000, 0x5d6af8dedb81196699c329225ee604)
  , (0x40000, 0x2216e584f5fa1ea926041bedfe98)
  , (0x80000, 0x48a170391f7dc42444e8fa2)
  ]

/-- `|tick|` magnitude product (TickMath.sol:78-100):
    starts at `2^128` (or the bit-0 constant `0xfffcb933…`, :80),
    multiplies by each set bit's constant, shifting right 128
    (floor) after each multiplication. -/
def tickMagPrice (absTick : Nat) : Nat :=
  tickMagicFactors.foldl
    (fun p bf => if (absTick &&& bf.1) != 0 then (p * bf.2) >>> 128 else p)
    (if absTick % 2 = 1 then 0xfffcb933bd6fad37aa2d162d1a594001 else 1 <<< 128)

/-- Concrete `TickMath.getSqrtPriceAtTick` (TickMath.sol:57-114) as an
    `Option`: `none` mirrors the `InvalidTick` revert (:70) for
    `|tick| > 887272`. Positive ticks invert via `(2^256-1)/price`
    floor division (:104); the Q128.128→Q64.96 step rounds **up**
    by adding `2^32-1` before the shift (:106-111, comment :108
    "we round up … so getTickAtSqrtPrice of the output price is
    always consistent"). `Nat` arithmetic is unbounded, so the
    Solidity `uint160` downcast (:107) needs no model. -/
def getSqrtPriceAtTick? (t : Int) : Option Nat :=
  if ValidTick t then
    let raw := tickMagPrice t.natAbs
    let price := if 0 < t then (2 ^ 256 - 1) / raw else raw
    some ((price + (2 ^ 32 - 1)) >>> 32)
  else
    none

/-- Direct price at 1e18 scale, `_tickToPriceX18` (AetherHook.sol:434-437;
    AetherTPSL.sol:436-437): two floored `mulDiv`s, in that order. -/
def priceX18 (s : Nat) : Nat :=
  mulDiv (mulDiv s s q96) (10 ^ 18) q96

/-- Reciprocal price at full precision (AetherHook.sol:451-452):
    `mulDiv(mulDiv(Q96,Q96,s),1e18,s)`, equal to `1e18/price` without
    routing through the already-floored direct quote (:441-450). -/
def inversePriceX18 (s : Nat) : Nat :=
  mulDiv (mulDiv q96 q96 s) (10 ^ 18) s

/-- Ideal (real-valued) price `1.0001^tick` as an exact rational;
    TypeScript float mirror `priceFromTick` (playground.ts:275).
    Used only to *state* the skeleton below. -/
def idealPrice (tick : Int) : Rat :=
  (10001 / 10000 : Rat) ^ tick

/-- SKELETON (statement only, not proven here): the concrete
    `getSqrtPriceAtTick?` is monotone over `ValidTick`.
    Blocker: a ∀-proof must relate the 20-factor floor-rounded
    magic-constant product (TickMath.sol:78-100) to the ideal
    exponential `idealPrice`; with core Lean only (deliberately no
    Mathlib dependency — see README "Tooling") there is no
    logarithm/exponential monotonicity library to carry it.
    Finite-sample strict monotonicity is checked in `Fixtures`. -/
def TickSqrtPriceMonotoneProp : Prop :=
  ∀ a b : Int, ValidTick a → ValidTick b → a ≤ b →
    ∀ sa sb : Nat, getSqrtPriceAtTick? a = some sa →
      getSqrtPriceAtTick? b = some sb → sa ≤ sb

/-- SKELETON (statement only, not proven here): every concrete
    output at a valid tick lies in `[MIN_SQRT_PRICE, MAX_SQRT_PRICE]`.
    Endpoint/shift arguments per-bit are the missing proof. -/
def TickSqrtPriceBoundsProp : Prop :=
  ∀ t : Int, ValidTick t → ∀ s : Nat,
    getSqrtPriceAtTick? t = some s → minSqrtPrice ≤ s ∧ s ≤ maxSqrtPrice

end AetherFormal

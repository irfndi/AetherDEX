/-
  Liquidity amounts from a liquidity delta, and swap amount rounding.

  Source of truth (vendored `packages/contracts/lib/v4-core`):
  * `SqrtPriceMath.getAmount1Delta` (SqrtPriceMath.sol:234-254):
    `L * |sqrtB - sqrtA| / Q96`, floored (`FullMath.mulDiv`, :250)
    or ceiled (`mulDivRoundingUp` indicator, :251-253) per `roundUp`.
    `|·|` is `absDiff` (SqrtPriceMath.sol:214-225), i.e. order-free (:239).
  * `SqrtPriceMath.getAmount0Delta` unsigned (SqrtPriceMath.sol:188-211):
    sorts the prices (`if (sqrtPriceAX96 > sqrtPriceBX96) swap`, :194),
    then `numerator1 = L << 96` (:204), `numerator2 = sqrtB - sqrtA` (:205).
    Round-up is the *nested* ceiling
    `divRoundingUp(mulDivRoundingUp(numerator1, numerator2, sqrtB), sqrtA)` (:208);
    round-down is the nested floor `mulDiv(numerator1, numerator2, sqrtB) / sqrtA`
    (:209). Precondition `sqrtA != 0` (`InvalidPrice`, :197-202).
  * Signed deltas (SqrtPriceMath.sol:261-288): minting (`liquidity ≥ 0`)
    rounds the magnitude **up** (pool receives ≥ exact), burning
    (`liquidity < 0`) rounds **down** (pool pays ≤ exact) — :267-269, :284-286.
  * Swap step (SwapMath.sol:51-107): `amountOut` always uses
    `getAmount*Delta(..., false)` (:84-86 exact-in, :88-90 exact-out),
    `amountIn` always `getAmount*Delta(..., true)` (:67-68, :100-102),
    and the swap fee `mulDivRoundingUp` (:74, :104). Net effect: every
    division favours the pool/LPs, never the user.
  * Next-price rounding: amount0-add always rounds **up**
    (SqrtPriceMath.sol:20-24,47), amount1-add always rounds **down**
    (SqrtPriceMath.sol:76-80,86-100). Overflow fallback branches
    (:50-52, :94-106) are *precondition-excluded* here: the modelled
    primary forms assume the uint256 products do not overflow.

  TypeScript mirrors (repo code, rates calldata):
  * Liquidity is derived with the Uniswap SDKs at full precision
    (`Position.fromAmounts({…, useFullPrecision: true})`,
    apps/web/src/lib/v4-liquidity.ts:107-115, v3-liquidity.ts:153-160);
    `useFullPrecision` avoids the SDK's fraction-truncation path.
    The SDK-internal `min(amount0-derived, amount1-derived)` liquidity
    selection lives in `@uniswap/v4-sdk`/`v3-sdk` (not vendored in this
    repo), so it is a stated skeleton in the README, not modelled here.
  * Slippage minimums floor: `minAmount = expected * (10_000-bps) / 10_000`
    (v4-liquidity.ts:138-139), bps validated to `0..500` (:224-226;
    v3 `Percent(bps, 10_000)` at v3-liquidity.ts:332-337).
-/

import AetherFormal.Rounding
import AetherFormal.Tick

namespace AetherFormal

/-- `absDiff` (SqrtPriceMath.sol:214-225) as a plain `Nat` gap. -/
def gap (a b : Nat) : Nat :=
  if a ≤ b then b - a else a - b

theorem gap_comm (a b : Nat) : gap a b = gap b a := by
  unfold gap
  split <;> split <;> omega

/-- `getAmount1Delta(..., roundUp := false)` (SqrtPriceMath.sol:250). -/
def amount1DeltaDown (sa sb l : Nat) : Nat :=
  mulDiv l (gap sa sb) q96

/-- `getAmount1Delta(..., roundUp := true)` (SqrtPriceMath.sol:250-253). -/
def amount1DeltaUp (sa sb l : Nat) : Nat :=
  mulDivRoundingUp l (gap sa sb) q96

/-- `getAmount0Delta(..., roundUp := false)` after the sort at
    SqrtPriceMath.sol:194: `floor(floor((L<<96)*(hi-lo)/hi)/lo)` (:209).
    Precondition (callers): `0 < min sa sb` (`InvalidPrice`, :197-202). -/
def amount0DeltaDown (sa sb l : Nat) : Nat :=
  mulDiv (l <<< 96) (gap sa sb) (max sa sb) / min sa sb

/-- `getAmount0Delta(..., roundUp := true)`: nested ceiling (:208). -/
def amount0DeltaUp (sa sb l : Nat) : Nat :=
  ceilDiv (mulDivRoundingUp (l <<< 96) (gap sa sb) (max sa sb)) (min sa sb)

theorem amount1DeltaDown_comm (sa sb l : Nat) :
    amount1DeltaDown sa sb l = amount1DeltaDown sb sa l := by
  unfold amount1DeltaDown
  rw [gap_comm]

theorem amount1DeltaUp_comm (sa sb l : Nat) :
    amount1DeltaUp sa sb l = amount1DeltaUp sb sa l := by
  unfold amount1DeltaUp
  rw [gap_comm]

theorem amount0DeltaDown_comm (sa sb l : Nat) :
    amount0DeltaDown sa sb l = amount0DeltaDown sb sa l := by
  unfold amount0DeltaDown
  rw [gap_comm, Nat.max_comm sb sa, Nat.min_comm sb sa]

theorem amount0DeltaUp_comm (sa sb l : Nat) :
    amount0DeltaUp sa sb l = amount0DeltaUp sb sa l := by
  unfold amount0DeltaUp
  rw [gap_comm, Nat.max_comm sb sa, Nat.min_comm sb sa]

/-- Zero liquidity needs zero of both currencies (either rounding). -/
theorem amount1DeltaDown_zero_liquidity (sa sb : Nat) :
    amount1DeltaDown sa sb 0 = 0 := by
  unfold amount1DeltaDown mulDiv
  simp

theorem amount1DeltaUp_zero_liquidity (sa sb : Nat) :
    amount1DeltaUp sa sb 0 = 0 := by
  unfold amount1DeltaUp mulDivRoundingUp
  simp [ceilDiv_zero]

theorem amount0DeltaDown_zero_liquidity (sa sb : Nat) :
    amount0DeltaDown sa sb 0 = 0 := by
  unfold amount0DeltaDown mulDiv
  simp

theorem amount0DeltaUp_zero_liquidity (sa sb : Nat) :
    amount0DeltaUp sa sb 0 = 0 := by
  unfold amount0DeltaUp mulDivRoundingUp
  simp [ceilDiv_zero]

/-- `amountOut` direction for currency1 (SwapMath.sol:85,89):
    the credited amount never exceeds the exact rational
    `L * gap / Q96` (cross-multiplied). -/
theorem amount1DeltaDown_mul_q96_le (sa sb l : Nat) :
    amount1DeltaDown sa sb l * q96 ≤ l * gap sa sb :=
  div_mul_le (l * gap sa sb) q96

/-- `amountIn` direction for currency1 (SwapMath.sol:68,102):
    the charged amount is never less than the exact rational. -/
theorem le_amount1DeltaUp_mul_q96 (sa sb l : Nat) :
    l * gap sa sb ≤ amount1DeltaUp sa sb l * q96 := by
  unfold amount1DeltaUp
  apply ceilDiv_mul_ge
  unfold q96
  decide

/-- `amountOut` direction for currency0 (SwapMath.sol:86,90):
    nested floor never exceeds `(L<<96) * gap / (hi * lo)` exact. -/
theorem amount0DeltaDown_mul_le (sa sb l : Nat) :
    amount0DeltaDown sa sb l * (max sa sb * min sa sb) ≤
      (l <<< 96) * gap sa sb := by
  unfold amount0DeltaDown mulDiv
  exact nested_floor_cross ((l <<< 96) * gap sa sb) (min sa sb) (max sa sb)

/-- `amountIn` direction for currency0 (SwapMath.sol:67,101):
    nested ceiling never falls below the exact rational.
    Precondition: both sqrt prices positive (`min sa sb > 0`). -/
theorem le_amount0DeltaUp_mul (sa sb l : Nat)
    (hmin : 0 < min sa sb) (hmax : 0 < max sa sb) :
    (l <<< 96) * gap sa sb ≤
      amount0DeltaUp sa sb l * (max sa sb * min sa sb) := by
  unfold amount0DeltaUp mulDivRoundingUp
  exact nested_ceil_cross ((l <<< 96) * gap sa sb) (min sa sb) (max sa sb) hmin hmax

/-- Round-down deltas are monotone in liquidity (floor of a
    non-decreasing numerator; nested floor for amount0). -/
theorem amount1DeltaDown_mono_liquidity {sa sb : Nat} {a b : Nat} (h : a ≤ b) :
    amount1DeltaDown sa sb a ≤ amount1DeltaDown sa sb b := by
  unfold amount1DeltaDown mulDiv
  exact Nat.div_le_div_right (Nat.mul_le_mul_right _ h)

theorem amount0DeltaDown_mono_liquidity {sa sb : Nat} {a b : Nat} (h : a ≤ b) :
    amount0DeltaDown sa sb a ≤ amount0DeltaDown sa sb b := by
  unfold amount0DeltaDown mulDiv
  rw [Nat.shiftLeft_eq, Nat.shiftLeft_eq]
  apply Nat.div_le_div_right
  apply Nat.div_le_div_right
  exact Nat.mul_le_mul_right _ (Nat.mul_le_mul_right _ h)

/-- Signed currency1 magnitude (SqrtPriceMath.sol:284-286):
    burn (`liquidity < 0`) rounds down, mint rounds up. -/
def signedAmount1Mag (liquidity : Int) (sa sb : Nat) : Nat :=
  if liquidity < 0 then amount1DeltaDown sa sb liquidity.natAbs
  else amount1DeltaUp sa sb liquidity.natAbs

/-- Signed currency0 magnitude (SqrtPriceMath.sol:267-269). -/
def signedAmount0Mag (liquidity : Int) (sa sb : Nat) : Nat :=
  if liquidity < 0 then amount0DeltaDown sa sb liquidity.natAbs
  else amount0DeltaUp sa sb liquidity.natAbs

/-- Minting charges at least the exact amount (pool-favouring). -/
theorem signedAmount1Mag_mint_ge {liquidity : Int} (h : 0 ≤ liquidity)
    (sa sb : Nat) :
    liquidity.natAbs * gap sa sb ≤ signedAmount1Mag liquidity sa sb * q96 := by
  unfold signedAmount1Mag
  rw [ite_eq_right (by omega : ¬ liquidity < 0)]
  exact le_amount1DeltaUp_mul_q96 sa sb liquidity.natAbs

/-- Burning pays at most the exact amount (pool-favouring). -/
theorem signedAmount1Mag_burn_le {liquidity : Int} (h : liquidity < 0)
    (sa sb : Nat) :
    signedAmount1Mag liquidity sa sb * q96 ≤
      liquidity.natAbs * gap sa sb := by
  unfold signedAmount1Mag
  rw [ite_eq_left h]
  exact amount1DeltaDown_mul_q96_le sa sb liquidity.natAbs

theorem signedAmount0Mag_mint_ge {liquidity : Int} (h : 0 ≤ liquidity)
    (sa sb : Nat) (hmin : 0 < min sa sb) :
    (liquidity.natAbs <<< 96) * gap sa sb ≤
      signedAmount0Mag liquidity sa sb * (max sa sb * min sa sb) := by
  unfold signedAmount0Mag
  rw [ite_eq_right (by omega : ¬ liquidity < 0)]
  exact le_amount0DeltaUp_mul sa sb liquidity.natAbs hmin (by omega)

/-- Next sqrt price from adding currency0, primary branch
    (SqrtPriceMath.sol:40-48): `ceil((L<<96)*sqrtP / ((L<<96)+amount*sqrtP))`.
    Precondition: no `amount * sqrtP` uint256 overflow (fallback :52). -/
def nextSqrtFromAmount0Add (sqrtP l amount : Nat) : Nat :=
  mulDivRoundingUp (l <<< 96) sqrtP ((l <<< 96) + amount * sqrtP)

/-- Amount0-add rounds the next price **up** past the exact rational
    (SqrtPriceMath.sol:20-24 "Always rounds up"). -/
theorem nextSqrtFromAmount0Add_ge_cross {sqrtP l amount : Nat} (hl : 0 < l) :
    (l <<< 96) * sqrtP ≤
      nextSqrtFromAmount0Add sqrtP l amount * ((l <<< 96) + amount * sqrtP) := by
  unfold nextSqrtFromAmount0Add
  apply ceilDiv_mul_ge
  have hpos : 0 < l <<< 96 := by
    rw [Nat.shiftLeft_eq]
    exact Nat.mul_pos hl (by decide)
  omega

/-- Next sqrt price from adding currency1, primary branch
    (SqrtPriceMath.sol:93-100): `sqrtP + (amount<<96)/L` floored.
    (The `amount > uint160.max` branch at :95-98 is the same floor
    value via `mulDiv`; the quotient here is exact-floor either way.) -/
def nextSqrtFromAmount1Add (sqrtP l amount : Nat) : Nat :=
  sqrtP + (amount <<< 96) / l

/-- Amount1-add rounds the displacement **down**:
    `(next - sqrtP) * L ≤ amount << 96` (SqrtPriceMath.sol:76-80). -/
theorem nextSqrtFromAmount1Add_sub_le (sqrtP l amount : Nat) :
    (nextSqrtFromAmount1Add sqrtP l amount - sqrtP) * l ≤ amount <<< 96 := by
  unfold nextSqrtFromAmount1Add
  rw [Nat.add_sub_cancel_left]
  exact div_mul_le (amount <<< 96) l

/-- Slippage minimum (v4-liquidity.ts:138-139), floored bigint division:
    `expected * (10_000 - bps) / 10_000`. -/
def minAfterSlippageBps (expected bps : Nat) : Nat :=
  expected * (10000 - bps) / 10000

/-- At zero slippage tolerance the minimum is the full expectation. -/
theorem minAfterSlippageBps_zero (expected : Nat) :
    minAfterSlippageBps expected 0 = expected := by
  unfold minAfterSlippageBps
  omega

/-- The tolerated minimum never exceeds the expectation. -/
theorem minAfterSlippageBps_le (expected bps : Nat) (h : bps ≤ 10000) :
    minAfterSlippageBps expected bps ≤ expected := by
  unfold minAfterSlippageBps
  have h1 : expected * (10000 - bps) ≤ expected * 10000 :=
    Nat.mul_le_mul_left expected (by omega)
  have h2 := Nat.div_le_div_right h1 (c := 10000)
  have h3 : expected * 10000 / 10000 = expected := by omega
  omega

end AetherFormal

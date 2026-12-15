/-
  Concrete fixture equalities, cross-checked against
  `tools/fixtures.py` (stdlib Python transliteration of the same
  Solidity formulas) and the constants in TickMath.sol itself.
  `by decide` evaluates the Lean definitions in the kernel, so a
  wrong constant or a wrong rounding direction fails the build.
  These are finite-sample checks, NOT the ∀-proofs (see the
  skeleton propositions in Tick.lean).
-/

import AetherFormal.Tick
import AetherFormal.Fee
import AetherFormal.Liquidity

namespace AetherFormal

-- Tick endpoints reproduce the TickMath.sol constants exactly
-- (TickMath.sol:31 MIN_SQRT_PRICE, :33 MAX_SQRT_PRICE).
example : getSqrtPriceAtTick? (-887272) = some 4295128739 := by decide
example : getSqrtPriceAtTick? 887272 =
    some 1461446703485210103287273052203988822378723970342 := by decide

-- Tick 0 is exactly Q96 (AetherHook price 1.0 at tick 0).
example : getSqrtPriceAtTick? 0 = some 79228162514264337593543950336 := by
  decide

-- Sampled sqrt prices around 0 and at ±1000.
example : getSqrtPriceAtTick? (-1000) = some 75364347830767020784054125655 := by
  decide
example : getSqrtPriceAtTick? (-1) = some 79224201403219477170569942574 := by
  decide
example : getSqrtPriceAtTick? 1 = some 79232123823359799118286999568 := by
  decide
example : getSqrtPriceAtTick? 1000 = some 83290069058676223003182343270 := by
  decide

-- Finite-sample strict monotonicity (skeleton instance, 7 points).
example : getSqrtPriceAtTick? (-887272) = some 4295128739 ∧
    (4295128739 : Nat) < 75364347830767020784054125655 ∧
    (75364347830767020784054125655 : Nat) < 79224201403219477170569942574 ∧
    (79224201403219477170569942574 : Nat) < 79228162514264337593543950336 ∧
    (79228162514264337593543950336 : Nat) < 79232123823359799118286999568 ∧
    (79232123823359799118286999568 : Nat) < 83290069058676223003182343270 ∧
    (83290069058676223003182343270 : Nat) <
      1461446703485210103287273052203988822378723970342 := by
  decide

-- Out-of-domain ticks are `none` (InvalidTick revert, TickMath.sol:70).
example : getSqrtPriceAtTick? (-887273) = none := by decide
example : getSqrtPriceAtTick? 887273 = none := by decide

-- priceX18 / inversePriceX18 (AetherHook.sol:434-452).
-- At MIN_TICK the direct price floors to 0 while the full-precision
-- reciprocal is representable — the exact case AetherHook.sol:441-445
-- calls out.
example : priceX18 4295128739 = 0 := by decide
example : inversePriceX18 4295128739 =
    340256786698763678858396856460488307819979090561317864144 := by decide
example : priceX18 79228162514264337593543950336 = 1000000000000000000 := by
  decide
example : priceX18 83290069058676223003182343270 = 1105165392603232697 := by
  decide
example : inversePriceX18 83290069058676223003182343270 =
    904841941932768878 := by decide

-- Protocol fee fixtures (AetherRouter.sol:595-596; protocol-fee.ts:60-61).
example : protocolFee 0 = 0 ∧ amountAfterFee 0 = 0 := by decide
example : protocolFee 999 = 0 ∧ amountAfterFee 999 = 999 := by decide
example : protocolFee 1000 = 1 ∧ amountAfterFee 1000 = 999 := by decide
example : protocolFee 1999 = 1 ∧ amountAfterFee 1999 = 1998 := by decide
example : protocolFee 123456789 = 123456 ∧
    amountAfterFee 123456789 = 123333333 := by decide
example : protocolFee 1000000000000000000 = 1000000000000000 ∧
    amountAfterFee 1000000000000000000 = 999000000000000000 := by decide
-- Aggregate / double-sided fixtures (AetherRouter.sol:253-254):
-- [1000, 999] charges 1 + 0 = 1 total, nets 999 + 999 = 1998.
example : totalProtocolFee [1000, 999] = 1 ∧
    totalAmountAfterFee [1000, 999] = 1998 := by decide
-- [1999, 2000] charges 1 + 2 = 3 total, nets 1998 + 1998 = 3996.
example : totalProtocolFee [1999, 2000] = 3 ∧
    totalAmountAfterFee [1999, 2000] = 3996 := by decide

-- Liquidity delta fixtures: L = 1_000_000 between tick 0 and tick 1000
-- sqrt prices; exact rationals are 48768.19… (amount0) and
-- 51268.46… (amount1), so down/up differ by exactly 1 wei each.
example : amount0DeltaDown 79228162514264337593543950336
      83290069058676223003182343270 1000000 = 48768 := by decide
example : amount0DeltaUp 79228162514264337593543950336
      83290069058676223003182343270 1000000 = 48769 := by decide
example : amount1DeltaDown 79228162514264337593543950336
      83290069058676223003182343270 1000000 = 51268 := by decide
example : amount1DeltaUp 79228162514264337593543950336
      83290069058676223003182343270 1000000 = 51269 := by decide

-- maxUsableTick fixtures (TickMath.sol:39-43).
example : maxUsableTick 1 = 887272 ∧ maxUsableTick 10 = 887270 ∧
    maxUsableTick 60 = 887220 ∧ maxUsableTick 200 = 887200 := by decide

-- mulDiv floor/ceil fixtures (FullMath.sol:8,104).
example : mulDiv 7 3 2 = 10 ∧ mulDivRoundingUp 7 3 2 = 11 := by decide
example : mulDivRoundingUp 1000000000000000000000000000000
      1000000000000000000000000000000 7 =
    142857142857142857142857142857142857142857142857142857142858 := by decide

-- Slippage minimum fixture (v4-liquidity.ts:138-139).
example : minAfterSlippageBps 1000003 50 = 995002 := by decide

end AetherFormal

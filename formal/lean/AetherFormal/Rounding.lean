/-
  Rounding primitives mirroring Uniswap v4-core integer division.

  Source of truth (vendored `packages/contracts/lib/v4-core`):
  * `FullMath.mulDiv` — `floor(a*b/d)`, FullMath.sol:8,14
    ("Calculates floor(a×b÷denominator) with full precision", line 8).
  * `FullMath.mulDivRoundingUp` — `ceil(a*b/d)`, FullMath.sol:104,109-116
    (adds 1 iff `mulmod(a,b,d) != 0`).
  * `UnsafeMath.divRoundingUp` — `ceil(x/y)`, UnsafeMath.sol:7,12-16
    (`z := add(div(x, y), gt(mod(x, y), 0))`, line 14).

  Lean `Nat` is unbounded, so these mirror the *mathematical* functions
  without the uint256 overflow preconditions of the Solidity versions
  (`denominator > prod1` at FullMath.sol:30, result fits uint256).
  Callers must discharge those preconditions separately; see README.
-/

namespace AetherFormal

/-- `UnsafeMath.divRoundingUp` (UnsafeMath.sol:12-16): `ceil(a / b)` for `b > 0`;
    `a / 0 = 0` in both Solidity (`div(x,0)=0`) and Lean `Nat` (`Nat.div_zero`). -/
def ceilDiv (a b : Nat) : Nat :=
  a / b + (if 0 < a % b then 1 else 0)

/-- `FullMath.mulDiv` (FullMath.sol:14): `floor(a * b / d)`. -/
def mulDiv (a b d : Nat) : Nat :=
  a * b / d

/-- `FullMath.mulDivRoundingUp` (FullMath.sol:109-116): `ceil(a * b / d)`. -/
def mulDivRoundingUp (a b d : Nat) : Nat :=
  ceilDiv (a * b) d

theorem div_mul_le (a c : Nat) : a / c * c ≤ a := by
  have h := Nat.div_add_mod a c
  rw [Nat.mul_comm (a / c) c]
  omega

theorem lt_div_add_one_mul (a c : Nat) (hc : 0 < c) : a < (a / c + 1) * c := by
  have h := Nat.div_add_mod a c
  have hr := Nat.mod_lt a hc
  rw [Nat.add_mul, Nat.one_mul, Nat.mul_comm (a / c) c]
  omega

/-- Ceiling covers the exact rational: `a ≤ ceilDiv a c * c`. -/
theorem ceilDiv_mul_ge (a c : Nat) (hc : 0 < c) : a ≤ ceilDiv a c * c := by
  have h := Nat.div_add_mod a c
  have hr := Nat.mod_lt a hc
  unfold ceilDiv
  split
  · rw [Nat.add_mul, Nat.one_mul, Nat.mul_comm (a / c) c]; omega
  · next hh =>
    rw [Nat.add_zero, Nat.mul_comm (a / c) c]
    omega

/-- Ceiling overshoots by less than one denominator unit. -/
theorem ceilDiv_mul_lt (a c : Nat) (hc : 0 < c) : ceilDiv a c * c < a + c := by
  have h := Nat.div_add_mod a c
  have hr := Nat.mod_lt a hc
  unfold ceilDiv
  split
  · rw [Nat.add_mul, Nat.one_mul, Nat.mul_comm (a / c) c]; omega
  · next hh =>
    rw [Nat.add_zero, Nat.mul_comm (a / c) c]
    omega

theorem ceilDiv_zero (c : Nat) : ceilDiv 0 c = 0 := by
  unfold ceilDiv
  simp

theorem div_le_ceilDiv (a c : Nat) : a / c ≤ ceilDiv a c := by
  unfold ceilDiv
  split <;> omega

theorem ceilDiv_le_div_add_one (a c : Nat) : ceilDiv a c ≤ a / c + 1 := by
  unfold ceilDiv
  split <;> omega

/-- Floor direction (favours the receiver of `amountOut` in SwapMath): -/
theorem mulDiv_mul_le (a b d : Nat) : mulDiv a b d * d ≤ a * b :=
  div_mul_le (a * b) d

/-- Ceiling direction (favours the pool on `amountIn`/fees in SwapMath): -/
theorem le_mulDivRoundingUp_mul (a b d : Nat) (hd : 0 < d) :
    a * b ≤ mulDivRoundingUp a b d * d :=
  ceilDiv_mul_ge (a * b) d hd

theorem mulDiv_le_mulDivRoundingUp (a b d : Nat) :
    mulDiv a b d ≤ mulDivRoundingUp a b d :=
  div_le_ceilDiv (a * b) d

/-- Two-step floor equals one-step floor cross-multiplied (used by
    `SqrtPriceMath.getAmount0Delta` round-down, SqrtPriceMath.sol:209):
    `floor(floor(x/sb)/sa)` never credits more than the exact rational. -/
theorem nested_floor_cross (x sa sb : Nat) : (x / sb / sa) * (sb * sa) ≤ x := by
  rw [Nat.div_div_eq_div_mul]
  exact div_mul_le x (sb * sa)

/-- Two-step ceiling (used by `getAmount0Delta` round-up,
    SqrtPriceMath.sol:208) never charges less than the exact rational. -/
theorem nested_ceil_cross (x sa sb : Nat) (ha : 0 < sa) (hb : 0 < sb) :
    x ≤ ceilDiv (ceilDiv x sb) sa * (sb * sa) := by
  have h1 := ceilDiv_mul_ge x sb hb
  have h2 := ceilDiv_mul_ge (ceilDiv x sb) sa ha
  calc x ≤ ceilDiv x sb * sb := h1
    _ ≤ (ceilDiv (ceilDiv x sb) sa * sa) * sb := Nat.mul_le_mul_right sb h2
    _ = ceilDiv (ceilDiv x sb) sa * (sb * sa) := by
        rw [Nat.mul_assoc, Nat.mul_comm sa sb]

end AetherFormal

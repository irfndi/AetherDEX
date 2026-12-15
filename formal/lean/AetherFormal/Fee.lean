/-
  Flat 0.1% protocol entry fee (locked rate, AGENTS.md "Revenue").

  Source of truth, all three copies must agree:
  * Solidity: `AetherRouter.PROTOCOL_FEE_BPS = 10` (AetherRouter.sol:41),
    `BPS_DENOMINATOR = 10_000` (AetherRouter.sol:44), charge
    `fee = (amountIn * PROTOCOL_FEE_BPS) / BPS_DENOMINATOR;
     amountAfterFee = amountIn - fee` (AetherRouter.sol:595-596).
    Charged on liquidity deposits only, on the gross pulled input
    (AetherRouter.sol:253-254 double-sided, :307 single-sided;
    semantics documented at apps/web/src/lib/protocol-fee.ts:4-16).
  * TypeScript bigint: `computeProtocolFee` (protocol-fee.ts:58-62),
    same floor division, `PROTOCOL_FEE_BPS = 10` (protocol-fee.ts:27).

  The `number` display path (protocol-fee.ts:73-81) is explicitly
  NOT on-chain exact (protocol-fee.ts:19-21) and is out of scope.
  Solidity precondition not modelled in unbounded `Nat`:
  `amountIn * 10` must not overflow uint256 (AetherRouter.sol:595
  uses plain `*`, not `FullMath.mulDiv`).
-/

namespace AetherFormal

/-- `PROTOCOL_FEE_BPS = 10` (AetherRouter.sol:41; protocol-fee.ts:27). -/
def protocolFeeBps : Nat := 10

/-- `BPS_DENOMINATOR = 10_000` (AetherRouter.sol:44; protocol-fee.ts:38). -/
def bpsDenominator : Nat := 10_000

/-- Gross deposit in (non-negative) base units in,
    fee = `gross * 10 / 10_000` floored (AetherRouter.sol:595;
    protocol-fee.ts:60). -/
def protocolFee (gross : Nat) : Nat :=
  gross * protocolFeeBps / bpsDenominator

/-- Net amount available to the deposit (AetherRouter.sol:596;
    protocol-fee.ts:45-46,61). -/
def amountAfterFee (gross : Nat) : Nat :=
  gross - protocolFee gross

/-- `gross * 10 / 10_000 = gross / 1000` for integer `gross ≥ 0`
    (the `/1000` form is what `tools/fixtures.py` and the Bend
    mirror `Bend/Fee.bend` compute). -/
theorem protocolFee_eq_div_1000 (gross : Nat) :
    protocolFee gross = gross / 1000 := by
  unfold protocolFee protocolFeeBps bpsDenominator
  omega

/-- Floor characterisation at the reduced divisor. -/
theorem protocolFee_mul_1000_le (gross : Nat) :
    protocolFee gross * 1000 ≤ gross := by
  rw [protocolFee_eq_div_1000]
  omega

/-- Fee is the greatest multiple-of-0.1% slice not exceeding gross. -/
theorem lt_succ_mul_protocolFee (gross : Nat) :
    gross < (protocolFee gross + 1) * 1000 := by
  rw [protocolFee_eq_div_1000]
  omega

/-- The fee never exceeds the gross input (10 bps ≤ 100%). -/
theorem protocolFee_le (gross : Nat) : protocolFee gross ≤ gross := by
  rw [protocolFee_eq_div_1000]
  omega

/-- Conservation: fee + net = gross, exactly, no dust created or lost. -/
theorem protocolFee_add_amountAfterFee (gross : Nat) :
    protocolFee gross + amountAfterFee gross = gross := by
  unfold amountAfterFee
  have h := protocolFee_le gross
  omega

/-- Sub-bps deposits pay no fee: `fee = 0 ↔ gross < 1000` base units
    (AetherRouter.sol:589-590 "No-op (zero fee) when `amountIn` is too
    small for a full basis-point slice"; protocol-fee.ts:52). -/
theorem protocolFee_eq_zero_iff (gross : Nat) :
    protocolFee gross = 0 ↔ gross < 1000 := by
  rw [protocolFee_eq_div_1000]
  omega

/-- Fee is monotone non-decreasing in the gross deposit. -/
theorem protocolFee_mono {a b : Nat} (h : a ≤ b) :
    protocolFee a ≤ protocolFee b := by
  rw [protocolFee_eq_div_1000, protocolFee_eq_div_1000]
  exact Nat.div_le_div_right h

/-- Net is monotone non-decreasing: depositing more never leaves
    the user with less after the fee. -/
theorem amountAfterFee_mono {a b : Nat} (h : a ≤ b) :
    amountAfterFee a ≤ amountAfterFee b := by
  unfold amountAfterFee
  rw [protocolFee_eq_div_1000, protocolFee_eq_div_1000]
  omega

/-- The charged fee (cross-multiplied, denominator form):
    `fee * 10_000 ≤ gross * 10`, i.e. never more than the exact 0.1%. -/
theorem protocolFee_le_ideal_cross (gross : Nat) :
    protocolFee gross * 10000 ≤ gross * 10 := by
  have h := Nat.mul_le_mul_right 10 (protocolFee_mul_1000_le gross)
  have heq : protocolFee gross * 10000 = (protocolFee gross * 1000) * 10 := by
    rw [Nat.mul_assoc]
  rw [heq]
  exact h

/- Aggregate (multi-charge) conservation. One deposit can charge more
   than once: a double-sided router deposit charges each pulled token
   separately (AetherRouter.sol:253-254 `_chargeEntryFee(token0,
   amount0Max)` and `_chargeEntryFee(token1, amount1Max)`), a
   single-sided deposit charges its one gross (:307). The treasury
   receives the SUM of the per-charge fees (each `_chargeEntryFee`
   transfers its fee directly, :598), so the conservation statement
   that matters for the treasury balance is over the whole list of
   charge events, not per event. The intended v3 zap would be a
   one-element list through this same `protocolFee`; as written today
   `AetherV3ZapExecutor.zap` (AetherV3ZapExecutor.sol:88-150) charges
   nothing, so the v3 element is absent in practice -- that gap is
   modelled in formal/tla/EntryFeeConservation.tla, not hidden here. -/

/-- Total fee over a list of per-charge gross amounts: what the
    treasury receives across those charges. -/
def totalProtocolFee : List Nat → Nat
  | [] => 0
  | g :: gs => protocolFee g + totalProtocolFee gs

/-- Total net over a list of per-charge gross amounts. -/
def totalAmountAfterFee : List Nat → Nat
  | [] => 0
  | g :: gs => amountAfterFee g + totalAmountAfterFee gs

/-- Aggregate conservation: total fee + total net = total gross
    exactly. No dust is created or lost across any number of charges. -/
theorem totalProtocolFee_add_totalAmountAfterFee (gs : List Nat) :
    totalProtocolFee gs + totalAmountAfterFee gs = gs.sum := by
  induction gs with
  | nil => rfl
  | cons g gs ih =>
      have h := protocolFee_add_amountAfterFee g
      show (protocolFee g + totalProtocolFee gs) +
            (amountAfterFee g + totalAmountAfterFee gs) = (g :: gs).sum
      rw [List.sum_cons]
      omega

/-- Aggregate fee never exceeds aggregate gross. -/
theorem totalProtocolFee_le_sum (gs : List Nat) :
    totalProtocolFee gs ≤ gs.sum := by
  have h := totalProtocolFee_add_totalAmountAfterFee gs
  omega

/-- If every charge is sub-bps (`gross < 1000`), the total fee is 0:
    a deposit split into small charges cannot manufacture a fee. -/
theorem totalProtocolFee_eq_zero_of_all_lt {gs : List Nat}
    (h : ∀ g ∈ gs, g < 1000) : totalProtocolFee gs = 0 := by
  induction gs with
  | nil => rfl
  | cons g gs ih =>
      have hg : g < 1000 := h g (by simp)
      have hgs : ∀ x ∈ gs, x < 1000 := fun x hx => h x (by simp [hx])
      show protocolFee g + totalProtocolFee gs = 0
      rw [ih hgs, (protocolFee_eq_zero_iff g).mpr hg, Nat.add_zero]

/-- Double-sided deposit (AetherRouter.sol:253-254): the two token
    charges conserve jointly. -/
theorem doubleSided_conservation (g0 g1 : Nat) :
    (protocolFee g0 + protocolFee g1) +
      (amountAfterFee g0 + amountAfterFee g1) = g0 + g1 := by
  have h0 := protocolFee_add_amountAfterFee g0
  have h1 := protocolFee_add_amountAfterFee g1
  omega

/-- Double-sided total fee ≤ total gross. -/
theorem doubleSided_fee_le (g0 g1 : Nat) :
    protocolFee g0 + protocolFee g1 ≤ g0 + g1 := by
  have h := doubleSided_conservation g0 g1
  omega

/-- Double-sided deposits with both grosses < 1000 pay no fee at all. -/
theorem doubleSided_no_fee_below_1000 {g0 g1 : Nat}
    (h0 : g0 < 1000) (h1 : g1 < 1000) :
    protocolFee g0 + protocolFee g1 = 0 := by
  rw [(protocolFee_eq_zero_iff g0).mpr h0, (protocolFee_eq_zero_iff g1).mpr h1,
    Nat.add_zero]

end AetherFormal

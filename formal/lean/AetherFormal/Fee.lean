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

end AetherFormal

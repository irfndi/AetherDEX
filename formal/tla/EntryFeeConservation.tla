---- MODULE EntryFeeConservation ----
\* (a) Entry-fee conservation across deposit paths: every charged deposit
\* pays exactly floor(gross / 1000) (0.1%, 10 bps) to the treasury, the
\* fee never exceeds the gross, sub-1000 gross pays no fee, fee + net =
\* gross exactly, and the treasury recipient cannot change.
\*
\* Grounding (read-only references, not modified by this directory):
\*   packages/contracts/src/router/AetherRouter.sol
\*     PROTOCOL_FEE_BPS = 10 (:41), BPS_DENOMINATOR = 10_000 (:44),
\*     `address public immutable treasury` (:47), no admin surface to
\*     mutate fee or treasury (:25-30). _chargeEntryFee (:594-600):
\*     fee = (amountIn * 10) / 10_000 (floor), safeTransfer(treasury, fee),
\*     return amountIn - fee. Charged per pulled token on double-sided
\*     deposits (:253-254) and on the single-sided gross (:307); swaps
\*     take no fee call (:137-217) and the header keeps removeLiquidity /
\*     rebalance / TP-SL fee-free (:30) -- modelled here as the "swap"
\*     non-deposit action, which must charge 0.
\*   apps/api/src/lib/protocol-fee.ts:30-31,58-62 and
\*     apps/web/src/lib/protocol-fee.ts:27: same 10 bps floor, bigint.
\*
\* DISCREPANCY THIS SPEC IS DESIGNED TO EXPOSE: the v3 zap path does not
\* currently charge. AetherV3ZapExecutor.zap (AetherV3ZapExecutor.sol:
\* 88-150) pulls amountIn, swaps, mints and refunds dust with no fee
\* transfer and no treasury at all (constructor :77-81 takes only the
\* v3 swap router + position manager). docs/research/revenue-trust.md
\* (Part A table) and unit-economics.md §1.3 record the same 0% on v3.
\* So FixedMode=TRUE below models the LOCKED design (flat 0.1% on every
\* deposit path, AGENTS.md "Revenue"), not current v3 HEAD behaviour,
\* and FixedMode=FALSE models current HEAD: v3 charges 0, and the
\* router rounds the fee UP (ceil) instead of flooring. A passing
\* fixed run therefore proves the intended invariant of the design
\* model; it is NOT evidence the v3 executor satisfies it today.
\*
\* Buggy-mode treasury mutation models a hypothetical fee/treasury
\* setter -- the class of surface Phase 4 removed from the hook
\* (AetherHook.sol:23-26: setProtocolFee / setTreasury / withdrawFees
\* deleted) and that the router never had (:29). Invariant
\* TreasuryImmutable catches any reintroduction.
\*
\* Abstractions: one charge event at a time (a double-sided deposit is
\* two charge events, one per token, per :253-254); gross values are
\* the boundary-relevant set {0,1,999,1000,1999,2000,5000}; fee is
\* gross \div 1000 (10/10_000 == 1/1000 after floor, see Lean
\* protocolFee_eq_div_1000); treasuryBal/sumFees are capped (a charge
\* is disabled once the balance is near the cap) so the state space is
\* finite. uint256 overflow of gross*10 (AetherRouter.sol:595 plain
\* multiplication) is out of scope, as in formal/lean Fee.lean.
EXTENDS Naturals
CONSTANT FixedMode
VARIABLES treasury, lastPath, lastGross, lastFee, lastNet, lastToTreasury,
          chargedHere, treasuryBal, sumFees

DepositPaths == {"router", "v3zap"}
NonDepositPaths == {"swap"}
Paths == {"none"} \cup DepositPaths \cup NonDepositPaths
GrossValues == {0, 1, 999, 1000, 1999, 2000, 5000}
MAXBAL == 12

TREASURY == "TREASURY"
ALT == "ALT_TREASURY"

FloorFee(g) == g \div 1000
CeilFee(g) == (g + 999) \div 1000

Init ==
    /\ treasury = TREASURY
    /\ lastPath = "none"
    /\ lastGross = 0
    /\ lastFee = 0
    /\ lastNet = 0
    /\ lastToTreasury = 0
    /\ chargedHere = FALSE
    /\ treasuryBal = 0
    /\ sumFees = 0

\* One deposit charge event on one path. Fixed: both paths floor-fee.
\* Buggy: v3zap (current AetherV3ZapExecutor) charges 0; router ceils.
Charge ==
    \E p \in DepositPaths, g \in GrossValues:
        LET fee == IF FixedMode THEN FloorFee(g)
                   ELSE IF p = "v3zap" THEN 0 ELSE CeilFee(g)
        IN
        /\ treasuryBal <= 7
        /\ lastPath' = p
        /\ lastGross' = g
        /\ lastFee' = fee
        /\ lastNet' = g - fee
        /\ lastToTreasury' = fee
        /\ chargedHere' = TRUE
        /\ treasuryBal' = treasuryBal + fee
        /\ sumFees' = sumFees + fee
        /\ UNCHANGED treasury

\* Swaps (and the other fee-free entry points) never charge.
NonDeposit ==
    \E g \in GrossValues:
        /\ lastPath' = "swap"
        /\ lastGross' = g
        /\ lastFee' = 0
        /\ lastNet' = g
        /\ lastToTreasury' = 0
        /\ chargedHere' = FALSE
        /\ UNCHANGED <<treasury, treasuryBal, sumFees>>

\* Hypothetical setter: only reachable in buggy mode.
MutateTreasury ==
    /\ ~FixedMode
    /\ treasury' = ALT
    /\ UNCHANGED <<lastPath, lastGross, lastFee, lastNet, lastToTreasury,
                   chargedHere, treasuryBal, sumFees>>

Next == Charge \/ NonDeposit \/ MutateTreasury
Spec == Init /\ [][Next]_<<treasury, lastPath, lastGross, lastFee, lastNet,
                         lastToTreasury, chargedHere, treasuryBal, sumFees>>

TypeOK ==
    /\ treasury \in {TREASURY, ALT}
    /\ lastPath \in Paths
    /\ lastGross \in GrossValues
    /\ lastFee \in 0..5
    /\ lastNet \in 0..5000
    /\ lastToTreasury \in 0..5
    /\ chargedHere \in BOOLEAN
    /\ treasuryBal \in 0..MAXBAL
    /\ sumFees \in 0..MAXBAL

\* The safety promises. Fixed mode must satisfy all of them.
FeeLeGross == lastFee <= lastGross

FeePlusNetEqualsGross == lastFee + lastNet = lastGross

NoFeeBelow1000 == (lastGross < 1000) => lastFee = 0

RouterFloorFee ==
    (chargedHere /\ lastPath = "router") => lastFee = lastGross \div 1000

V3ParityFee ==
    (chargedHere /\ lastPath = "v3zap") => lastFee = lastGross \div 1000

OnlyDepositsCharged == chargedHere \/ lastFee = 0

FeeGoesToTreasury == lastToTreasury = lastFee

TreasuryBalEqualsFees == treasuryBal = sumFees

TreasuryImmutable == treasury = TREASURY

\* Reachability probe only: used by EntryFeeConservationReachability.cfg
\* where violating it proves a positive fee charge is reachable.
NeverFeeCharged == treasuryBal = 0
====

import Base
import ./Fee.bend as F

# Concrete fixture laws (proven in PROOF.bend by computation).
# Values mirror AetherRouter.sol:595-596 / protocol-fee.ts:60-61:
# gross 999 pays no fee (sub-bps), 1000 pays 1, 1999 pays 1.

# LAW: "fee(0) = 0"
law fee_zero:
  {F.protocolFee(0n) == 0n : Nat}

# LAW: "fee(999) = 0 (sub-bps deposit pays nothing)"
law fee_sub_bps:
  {F.protocolFee(999n) == 0n : Nat}

# LAW: "fee(1000) = 1"
law fee_1000:
  {F.protocolFee(1000n) == 1n : Nat}

# LAW: "fee(1999) = 1 and net(1999) = 1998"
law fee_1999:
  {F.protocolFee(1999n) == 1n : Nat}

law net_1999:
  {F.protocolNet(1999n) == 1998n : Nat}

# LAW: "fee(12345) = 12"
law fee_12345:
  {F.protocolFee(12345n) == 12n : Nat}

# LAW: "fee + net conserves gross at 12345"
law fee_net_conserve_12345:
  {Nat.add(F.protocolFee(12345n), F.protocolNet(12345n)) == 12345n : Nat}

# LAW (OPEN SKELETON — intentionally unproven, see README "Skeletons"):
# "for every gross, fee + net = gross".
# Blocker: proving this in Bend needs a divmod.go invariant
# (Nat.div in Base is Pair.fst(Nat.divmod); Base ships no divmod spec
# lemmas, and Bend has no tactics — the invariant proof over the
# unary-Succ recursion is the missing work). The for-all statement
# IS proven in Lean: AetherFormal/Fee.lean
# `protocolFee_add_amountAfterFee`.
law fee_net_conserve_all:
  for +g: Nat
  {Nat.add(F.protocolFee(g), F.protocolNet(g)) == g : Nat}

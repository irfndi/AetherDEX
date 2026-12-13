import Base

# Mirror of AetherRouter._chargeEntryFee (packages/contracts/src/router/
# AetherRouter.sol:595-596):
#   fee = (amountIn * PROTOCOL_FEE_BPS) / BPS_DENOMINATOR   -- 10 / 10_000
#   amountAfterFee = amountIn - fee
# rewritten with the identity gross*10/10000 == gross/1000, proven for
# all Nat in ../AetherFormal/Fee.lean (protocolFee_eq_div_1000) and
# mirrored in TypeScript at apps/web/src/lib/protocol-fee.ts:60-61.
# Bend's Nat is a unary Succ chain (see `bend base Nat`), so this file
# is a *fixture* mirror for small concrete amounts only; the
# for-all-gross conservation proof lives in Lean, not here.
def protocolFee(+g: Nat) -> Nat:
  Nat.div(g, 1000n)

def protocolNet(+g: Nat) -> Nat:
  Nat.sub(g, protocolFee(g))

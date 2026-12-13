import Base
import ./LAWS.bend as Laws
import ./Fee.bend as F

def Laws.fee_zero():
  {==}

def Laws.fee_sub_bps():
  {==}

def Laws.fee_1000():
  {==}

def Laws.fee_1999():
  {==}

def Laws.net_1999():
  {==}

def Laws.fee_12345():
  {==}

def Laws.fee_net_conserve_12345():
  {==}

# fee_net_conserve_all deliberately has no def: it is an open claim
# (see LAWS.bend). `bend PROOF.bend` therefore prints
# "SOME PROOFS FAIL / 1 TODO found" — that is the expected gate
# output; every concrete law above checks by computation.

def main() -> Nat:
  F.protocolFee(12345n)

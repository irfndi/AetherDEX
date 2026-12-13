---- MODULE RebalanceAtomicity ----
\* (c) Rebalance close -> collect -> re-mint atomicity: no stranded position.
\*
\* Grounding: packages/contracts/src/position/AetherPositionManager.sol
\*   rebalancePosition performs close (modifyLiquidity -liquidity),
\*   take of the closed principal, and re-mint in ONE PoolManager
\*   unlock callback; the slippage (amount0Min/amount1Min) and maximum
\*   (amount0Max/amount1Max) checks run after the unlock returns, so a
\*   failure reverts the whole transaction and unwinds the close with
\*   it. There is no externally observable intermediate state in which
\*   the old position is gone but the new one is not yet minted.
\*   AtomicMode=TRUE models exactly that. AtomicMode=FALSE is the
\*   buggy multi-transaction variant (close, collect, and re-mint as
\*   separate keeper transactions): a failure between collect and
\*   re-mint then strands the proceeds with no live position.
EXTENDS Naturals
CONSTANT AtomicMode
VARIABLES phase, oldAlive, proceedsHeld, newAlive, stranded

Phases == {"Idle", "Closed", "Collected", "Reminted", "Failed"}

Init ==
    /\ phase = "Idle"
    /\ oldAlive = TRUE
    /\ proceedsHeld = FALSE
    /\ newAlive = FALSE
    /\ stranded = FALSE

\* The contract's shape: one atomic step, intermediate steps unobservable.
AtomicRebalance ==
    /\ AtomicMode
    /\ phase = "Idle"
    /\ phase' = "Reminted"
    /\ oldAlive' = FALSE
    /\ proceedsHeld' = FALSE
    /\ newAlive' = TRUE
    /\ UNCHANGED stranded

Close ==
    /\ ~AtomicMode
    /\ phase = "Idle"
    /\ phase' = "Closed"
    /\ oldAlive' = FALSE
    /\ UNCHANGED <<proceedsHeld, newAlive, stranded>>

Collect ==
    /\ ~AtomicMode
    /\ phase = "Closed"
    /\ phase' = "Collected"
    /\ proceedsHeld' = TRUE
    /\ UNCHANGED <<oldAlive, newAlive, stranded>>

Remint ==
    /\ ~AtomicMode
    /\ phase = "Collected"
    /\ phase' = "Reminted"
    /\ proceedsHeld' = FALSE
    /\ newAlive' = TRUE
    /\ UNCHANGED <<oldAlive, stranded>>

\* Anything can fail between the separate transactions of the buggy
\* variant (RPC drop, revert, keeper crash) leaving taken proceeds
\* held by the manager with no position minted from them.
Fail ==
    /\ ~AtomicMode
    /\ phase \in {"Closed", "Collected"}
    /\ phase' = "Failed"
    /\ stranded' = TRUE
    /\ UNCHANGED <<oldAlive, proceedsHeld, newAlive>>

Next == AtomicRebalance \/ Close \/ Collect \/ Remint \/ Fail
Spec == Init /\ [][Next]_<<phase, oldAlive, proceedsHeld, newAlive, stranded>>

TypeOK ==
    /\ phase \in Phases
    /\ oldAlive \in BOOLEAN
    /\ proceedsHeld \in BOOLEAN
    /\ newAlive \in BOOLEAN
    /\ stranded \in BOOLEAN

\* The safety promise: proceeds are never stranded without a position.
NoStranded == ~stranded

NotBothAlive == ~(oldAlive /\ newAlive)

RemintedHasNewPosition ==
    phase = "Reminted" => (newAlive /\ ~oldAlive /\ ~proceedsHeld)

\* Reachability probe only: used by RebalanceAtomicityReachability.cfg
\* where violating it proves the re-minted end state is reachable.
NeverReminted == phase /= "Reminted"
====

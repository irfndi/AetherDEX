---- MODULE KeeperTriggerSafety ----
\* (a) Keeper TP/SL trigger safety: never execute on a stale or spoofed price.
\*
\* Grounding (read-only references, not modified by this directory):
\*   packages/contracts/src/tpsl/AetherTPSL.sol
\*     _validateTrigger re-reads spot + AetherHook TWAP at execution time,
\*     requires BOTH to breach (anti-flash-loan dual trigger), and returns
\*     "skip" (false) when the oracle read reverts -- never spot-alone.
\*   apps/api/src/services/verification.service.ts
\*     verifyTrigger fails loudly ("twap_unavailable") instead of trusting
\*     spot alone when no TWAP source is wired in.
\*
\* Abstractions (deliberately small so the state space enumerates):
\*   prices are 0..3, breach is >= 2, one trigger direction is folded in
\*   (the other direction is symmetric in _evaluateTrigger).
\*   "Persistence" stands in for time-weighting: in fixed mode a breaching
\*   spot only enters the TWAP after 2 consecutive observations at/after
\*   the trigger, so one transient (spoofed) swap cannot move the TWAP.
\*   In legacy mode the recorded sample is the swap's own execution price
\*   (AGENTS.md G2.5 caveat / plan section 9 G2.5), so a single spoofed swap
\*   moves the "TWAP" instantly, and the keeper has no freshness or
\*   minimum-observation gate. FixedMode=FALSE selects that pre-fix variant.
EXTENDS Naturals
CONSTANT FixedMode
VARIABLES spot, twap, twapFresh, obsCount, breachStreak, executed, unsafeExec

Prices == 0..3
Breach(p) == p >= 2
SafeAtExec == Breach(spot) /\ Breach(twap) /\ twapFresh /\ obsCount >= 2

Init ==
    /\ spot = 1
    /\ twap = 1
    /\ twapFresh = FALSE
    /\ obsCount = 0
    /\ breachStreak = 0
    /\ executed = FALSE
    /\ unsafeExec = FALSE

\* Honest and attacker-driven spot moves are indistinguishable in value;
\* what differs is persistence, captured by RecordObs below.
MoveSpot ==
    /\ spot' \in Prices
    /\ UNCHANGED <<twap, twapFresh, obsCount, breachStreak, executed, unsafeExec>>

RecordObs ==
    LET ns == IF Breach(spot) THEN (IF breachStreak < 2 THEN breachStreak + 1 ELSE 2) ELSE 0
    IN
    /\ obsCount' = (IF obsCount < 3 THEN obsCount + 1 ELSE 3)
    /\ breachStreak' = ns
    /\ twapFresh' = TRUE
    /\ twap' = IF FixedMode THEN (IF ns >= 2 THEN spot ELSE twap) ELSE spot
    /\ UNCHANGED <<spot, executed, unsafeExec>>

\* Time passes with no new observation: the last TWAP reading goes stale.
AgeOracle ==
    /\ twapFresh' = FALSE
    /\ UNCHANGED <<spot, twap, obsCount, breachStreak, executed, unsafeExec>>

KeeperExecute ==
    LET guard == IF FixedMode
                 THEN Breach(spot) /\ Breach(twap) /\ twapFresh /\ obsCount >= 2
                 ELSE Breach(spot) /\ Breach(twap)
    IN
    /\ ~executed
    /\ guard
    /\ executed' = TRUE
    /\ unsafeExec' = ~SafeAtExec
    /\ UNCHANGED <<spot, twap, twapFresh, obsCount, breachStreak>>

Next == MoveSpot \/ RecordObs \/ AgeOracle \/ KeeperExecute
Spec == Init /\ [][Next]_<<spot, twap, twapFresh, obsCount, breachStreak, executed, unsafeExec>>

TypeOK ==
    /\ spot \in Prices
    /\ twap \in Prices
    /\ twapFresh \in BOOLEAN
    /\ obsCount \in 0..3
    /\ breachStreak \in 0..2
    /\ executed \in BOOLEAN
    /\ unsafeExec \in BOOLEAN

\* The safety promise: the keeper never executes unless, at execution
\* time, spot breaches AND timeliness-checked TWAP breaches AND at
\* least 2 observations back the TWAP. Fixed mode must satisfy this;
\* legacy mode (FixedMode=FALSE) is expected to violate it.
NoUnsafeExecution == ~unsafeExec

\* Reachability probe only: used by KeeperTriggerSafetyReachability.cfg
\* where violating it proves a legitimate execution is reachable.
NeverExecuted == ~executed
====

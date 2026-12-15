---- MODULE HookBufferWraparound ----
\* (c) Hook observation-buffer wraparound: the int56 tickCumulative
\* wraps modulo 2^56, the 1024-slot ring overwrites its oldest slot,
\* and a keeper read must refuse a stale (extrapolated) TWAP or a
\* target older than the retained buffer.
\*
\* Grounding (read-only references, not modified by this directory):
\*   packages/contracts/src/hook/AetherHook.sol
\*     Observation packs uint32 timestamp + int56 tickCumulative +
\*     int24 tick + bool initialized (:49-58); int56 is two's-complement
\*     wraparound "exactly like Uniswap v3's int56 accumulator" (:46-48).
\*     Buffer size 1024 (:62), ring mask (:72). _recordObservation
\*     (:342-382) accumulates in `unchecked { cumulative =
\*     last.tickCumulative + lastTick * elapsed }` (:368-370) -- i.e.
\*     WRAP modulo 2^56, never saturate -- folds same-timestamp
\*     samples in place (:360-364), advances `(index + 1) & MASK`
\*     overwriting the oldest slot once full (:374-379, count capped).
\*     getTwapTick requires >= 2 observations (:260) and computes the
\*     average from the int56 subtraction cumulativeNow -
\*     cumulativeThen (:268-277), which recovers the true delta iff
\*     that delta fits the int56 signed range.
\*     _observeCumulative extrapolates past the newest observation
\*     with its terminal tick (:395-399) and reverts
\*     InsufficientElapsedTime for targets strictly older than the
\*     oldest retained slot (:402-407).
\*   apps/api/src/services/keeper-twap.ts
\*     evaluateTwapFreshness (:60-81): fresh iff the newest
\*     observation's age lies in [0, window]; stale or future-dated
\*     readings are REFUSED (fail closed, order stays pending), never
\*     extrapolated. This is the only defence against the contract's
\*     extrapolation tail, so ReadTwap below models it exactly.
\*
\* FixedMode=TRUE models the contract as written (wrap) plus the
\* keeper freshness gate. FixedMode=FALSE enables three plausible
\* regressions, each isolated by its own buggy cfg/invariant:
\*   (i)  saturating cumulative instead of wrapping -- the classic
\*        "fix the overflow" mistake; breaks congruence with the true
\*        unwrapped total the moment |total| exceeds the int range
\*        (CumCongruentMod);
\*   (ii) keeper reads the extrapolated tail past the freshness
\*        window (NoStaleUse, keeper-twap.ts:73-79 refused reading);
\*   (iii) a read for a target older than the oldest retained slot is
\*        served from an overwritten slot instead of reverting
\*        (NoServedOverwritten, AetherHook.sol:406).
\* Sticky flags below use IF-form (`x' = IF x THEN TRUE ELSE e`)
\* rather than `x' = x \/ e`: everystate 0.4.11 fails successor
\* generation for the disjunction form (exit 75, "not completely
\* specified", reproduced on a 30-line mini-spec); the IF forms are
\* semantically identical.
\* `tot` in each observation is a GHOST field: the unwrapped true
\* cumulative the int56 accumulator represents. The contract does not
\* store it; the model carries it only to state "stored == Wrap(tot)".
\*
\* Abstractions (small analogues, same algebra): MOD = 16 stands in
\* for 2^56 (signed range -8..7 for int56's -2^55..2^55-1); CAP = 3
\* slots for 1024; ticks -2..2 for int24 (negative ticks included --
\* TwapBuffer.tla excludes them); MAXTIME = 7 bounds the search and
\* is large enough that both wraparounds (cumulative past the signed
\* range AND ring overwrite) are reachable in one trace, which the
\* NeverBothWrapped reachability probe asserts. Window = 3 seconds
\* stands in for the keeper's 1..3600s twap window
\* (keeper-twap.ts:29-32,40-44). uint32 timestamp wrap (year 2106)
\* is out of scope, as before.
EXTENDS Naturals, Integers, Sequences
CONSTANT FixedMode
VARIABLES now, obs, head, cumWrapped, ringWrapped, staleUsed, servedOverwritten

CAP == 3
MOD == 16
HALF == MOD \div 2
MINC == -HALF
MAXC == HALF - 1
MAXTIME == 7
TICKS == -2..2
WINDOW == 3

WrapSigned(x) ==
    LET r == x % MOD
    IN IF r >= HALF THEN r - MOD ELSE r

Saturate(x) ==
    IF x > MAXC THEN MAXC ELSE IF x < MINC THEN MINC ELSE x

DeltaOf(op, at) == op.tick * (at - op.ts)

StepCum(c, d) == IF FixedMode THEN WrapSigned(c + d) ELSE Saturate(c + d)

MakeRec(last, t, at) ==
    [ts |-> at,
     cum |-> StepCum(last.cum, DeltaOf(last, at)),
     tot |-> last.tot + DeltaOf(last, at),
     tick |-> t]

AppendObsRec(o, r) ==
    IF Len(o) < CAP THEN Append(o, r) ELSE Tail(o) \o <<r>>

TotOutOfRange(last, at) ==
    (last.tot + last.tick * (at - last.ts) < MINC)
        \/ (last.tot + last.tick * (at - last.ts) > MAXC)

Init ==
    /\ now = 0
    /\ obs = <<>>
    /\ head = 0
    /\ cumWrapped = FALSE
    /\ ringWrapped = FALSE
    /\ staleUsed = FALSE
    /\ servedOverwritten = FALSE

AdvanceTime ==
    /\ now < MAXTIME
    /\ now' = now + 1
    /\ UNCHANGED <<obs, head, cumWrapped, ringWrapped, staleUsed,
                   servedOverwritten>>

RecordFirst ==
    \E t \in TICKS:
        /\ Len(obs) = 0
        /\ obs' = <<[ts |-> now, cum |-> 0, tot |-> 0, tick |-> t]>>
        /\ head' = 0
        /\ UNCHANGED <<now, cumWrapped, ringWrapped, staleUsed,
                       servedOverwritten>>

\* Same-timestamp fold (AetherHook.sol:360-364): refresh the terminal
\* tick in place, accumulate nothing, store no zero-elapsed obs.
RecordFold ==
    \E t \in TICKS:
        /\ Len(obs) > 0
        /\ obs[Len(obs)].ts = now
        /\ obs' = [obs EXCEPT ![Len(obs)].tick = t]
        /\ UNCHANGED <<now, head, cumWrapped, ringWrapped, staleUsed,
                       servedOverwritten>>

RecordAppend ==
    \E t \in TICKS:
        /\ Len(obs) > 0
        /\ obs[Len(obs)].ts < now
        /\ obs' = AppendObsRec(obs, MakeRec(obs[Len(obs)], t, now))
        /\ head' = (head + 1) % CAP
        /\ ringWrapped' = IF ringWrapped THEN TRUE ELSE Len(obs) = CAP
        /\ cumWrapped' = IF cumWrapped THEN TRUE
                         ELSE TotOutOfRange(obs[Len(obs)], now)
        /\ UNCHANGED <<now, staleUsed, servedOverwritten>>

RecordObs == RecordFirst \/ RecordFold \/ RecordAppend

\* Keeper TWAP read (keeper-twap.ts:60-81 + AetherHook.sol:260).
\* Fixed requires >= 2 observations and age <= WINDOW; the buggy
\* variant uses the extrapolated tail anyway and flags staleUsed.
ReadTwap ==
    /\ Len(obs) >= 2
    /\ (FixedMode => (now - obs[Len(obs)].ts <= WINDOW))
    /\ staleUsed' = IF staleUsed THEN TRUE
                    ELSE (~FixedMode /\ (now - obs[Len(obs)].ts > WINDOW))
    /\ UNCHANGED <<now, obs, head, cumWrapped, ringWrapped,
                   servedOverwritten>>

\* Read for a target time. Fixed refuses targets older than the
\* oldest retained slot (AetherHook.sol:406 reverts); the buggy
\* variant serves the (overwritten) retained window anyway.
QueryOldTarget ==
    /\ Len(obs) = CAP
    /\ ringWrapped
    /\ \E target \in 0..(obs[1].ts - 1):
           /\ servedOverwritten' = IF servedOverwritten THEN TRUE
                                   ELSE ~FixedMode
           /\ UNCHANGED <<now, obs, head, cumWrapped, ringWrapped,
                          staleUsed>>

Next == AdvanceTime \/ RecordObs \/ ReadTwap \/ QueryOldTarget
Spec == Init /\ [][Next]_<<now, obs, head, cumWrapped, ringWrapped,
                       staleUsed, servedOverwritten>>

TypeOK ==
    /\ now \in 0..MAXTIME
    /\ head \in 0..(CAP - 1)
    /\ Len(obs) <= CAP
    /\ cumWrapped \in BOOLEAN
    /\ ringWrapped \in BOOLEAN
    /\ staleUsed \in BOOLEAN
    /\ servedOverwritten \in BOOLEAN
    /\ \A i \in DOMAIN obs:
           /\ obs[i].ts \in 0..MAXTIME
           /\ obs[i].tick \in TICKS
           /\ obs[i].cum \in MINC..MAXC
           /\ obs[i].tot \in -30..30

CountBounded == Len(obs) <= CAP
HeadBounded == head < CAP

\* Logical ring order (oldest -> newest) keeps strictly increasing
\* timestamps even after overwrites drop the previous oldest.
StrictlyIncreasingTs ==
    \A i, j \in DOMAIN obs: i < j => obs[i].ts < obs[j].ts

\* THE wraparound promise: every stored cumulative is the true
\* unwrapped total reduced mod 2^56 (here mod MOD) into the signed
\* range -- wrapping never loses the total's residue.
CumCongruentMod ==
    \A i \in DOMAIN obs: obs[i].cum = WrapSigned(obs[i].tot)

\* Consecutive stored cumulatives differ (mod 2^56) by exactly
\* prevTick * elapsed -- the step the contract charges (:369).
DeltaConsistentMod ==
    \A i \in DOMAIN obs:
        i > 1 => WrapSigned(obs[i].cum - obs[i - 1].cum)
                 = WrapSigned(obs[i - 1].tick * (obs[i].ts - obs[i - 1].ts))

\* The keeper's average is recoverable: whenever the true delta over
\* a retained window fits the signed range, the int56 subtraction
\* (AetherHook.sol:269) returns it exactly, wraparound notwithstanding.
RecoverableDeltaCorrect ==
    \A i, j \in DOMAIN obs:
        i < j =>
            LET d == obs[j].tot - obs[i].tot
            IN (d >= MINC /\ d <= MAXC) =>
                   WrapSigned(obs[j].cum - obs[i].cum) = d

\* Freshness promise (keeper-twap.ts:73-79): never evaluate on a
\* stale extrapolated tail.
NoStaleUse == ~staleUsed

\* Targets older than the retained buffer revert, never serve an
\* overwritten slot (AetherHook.sol:406-407).
NoServedOverwritten == ~servedOverwritten

\* Reachability probe only: violating it proves a single trace
\* reaches BOTH wraparounds -- cumulative past the signed range and
\* a ring overwrite -- so neither invariant above is vacuous.
NeverBothWrapped == ~(cumWrapped /\ ringWrapped)
====

---- MODULE TwapBuffer ----
\* (b) AetherHook TWAP observation buffer: monotonicity and bounds.
\*
\* Grounding: packages/contracts/src/hook/AetherHook.sol
\*   _recordObservation keeps a 1024-slot circular buffer. The first
\*   observation seeds slot 0 with cumulative 0; a sample in the same
\*   block.timestamp as the newest observation folds in place (refreshes
\*   the terminal tick, stores no zero-elapsed observation); otherwise
\*   tickCumulative += lastTick * (now - lastTimestamp) and the ring
\*   advances, overwriting the oldest slot once full. getTwapTick
\*   requires >= 2 observations and floors negative divisions.
\*   This model checks the safety core of that logic: stored timestamps
\*   strictly increase along the logical (oldest -> newest) order, the
\*   buffer never exceeds capacity, the head index stays in bounds, and
\*   each cumulative delta equals prevTick * elapsedSeconds.
\*
\* Abstractions: CAP = 4 stands in for 1024 slots; ticks are 0..2
\* (negative ticks are valid on-chain int24 values -- the timestamp and
\* cumulative-delta invariants checked here hold for them too, they are
\* excluded only to keep cumulative values inside a small finite domain;
\* int56 wraparound is likewise out of scope, see README limitations);
\* time is bounded by MAXTIME so the search terminates. `obs` is the
\* sequence of live observations in logical ring order; `head` tracks
\* the newest raw slot index modulo CAP.
\*
\* FixedMode=FALSE selects the buggy variant: a same-timestamp sample
\* appends a zero-elapsed observation instead of folding in place,
\* which breaks strict timestamp monotonicity (and would make a
\* time-weighted read divide by a zero-length interval).
EXTENDS Naturals, Sequences
CONSTANT FixedMode
VARIABLES now, obs, head

CAP == 4
MAXTIME == 6
TICKS == 0..2

Init ==
    /\ now = 0
    /\ obs = <<>>
    /\ head = 0

AdvanceTime ==
    /\ now < MAXTIME
    /\ now' = now + 1
    /\ UNCHANGED <<obs, head>>

AppendObs(o, r) == IF Len(o) < CAP THEN Append(o, r) ELSE Tail(o) \o <<r>>

RecordObs ==
    \E t \in TICKS:
        /\ (IF Len(obs) = 0
        THEN
            /\ obs' = <<[ts |-> now, cum |-> 0, tick |-> t]>>
            /\ head' = 0
        ELSE IF FixedMode /\ obs[Len(obs)].ts = now
        THEN
            \* Same-timestamp fold: refresh terminal tick in place,
            \* store no zero-elapsed observation (the contract's path).
            /\ obs' = [obs EXCEPT ![Len(obs)].tick = t]
            /\ head' = head
        ELSE
            LET last == obs[Len(obs)]
                newCum == last.cum + last.tick * (now - last.ts)
            IN
            /\ obs' = AppendObs(obs, [ts |-> now, cum |-> newCum, tick |-> t])
            /\ head' = (head + 1) % CAP)
        /\ now' = now

Next == AdvanceTime \/ RecordObs
Spec == Init /\ [][Next]_<<now, obs, head>>

TypeOK ==
    /\ now \in 0..MAXTIME
    /\ head \in 0..(CAP - 1)
    /\ \A i \in DOMAIN obs:
           /\ obs[i].ts \in 0..MAXTIME
           /\ obs[i].tick \in TICKS
           /\ obs[i].cum \in 0..100

CountBounded == Len(obs) <= CAP
HeadBounded == head < CAP

\* Logical ring order must have strictly increasing timestamps: no
\* duplicate (zero-elapsed) observations are ever stored.
StrictlyIncreasingTs ==
    \A i, j \in DOMAIN obs: i < j => obs[i].ts < obs[j].ts

\* Time-weighting: each cumulative step charges the PREVIOUS terminal
\* tick for exactly the elapsed seconds -- independent of trade size.
CumulativeConsistent ==
    \A i \in DOMAIN obs:
        i > 1 => obs[i].cum = obs[i - 1].cum + obs[i - 1].tick * (obs[i].ts - obs[i - 1].ts)

\* Reachability probe only: used by TwapBufferReachability.cfg where
\* violating it proves a wrapped (full) buffer is reachable.
NeverFull == Len(obs) < CAP
====

---- MODULE MultiChainIsolation ----
\* (b) Multi-chain isolation: the same address / poolId / txHash on two
\* chains must never alias. Keys are chain-qualified, so a write or
\* query on chain A can neither overwrite nor read back chain B's row.
\*
\* Grounding (read-only references, not modified by this directory):
\*   D1 (qualified at HEAD):
\*     tokens  PRIMARY KEY (chain_id, address)
\*       (apps/api/migrations/0003_chain_scoped_tokens.sql:128);
\*     pools   PRIMARY KEY (chain_id, pool_id)
\*       (apps/api/migrations/0005_chain_qualified_pool_keys.sql:20);
\*     transactions UNIQUE (chain_id, tx_hash) (:45), inserts
\*       ON CONFLICT(chain_id, tx_hash) DO NOTHING
\*       (apps/api/src/db/queries.ts:127).
\*     Queries filter chain_id: token by (chain_id, address)
\*       (queries.ts:35), pool by (chain_id, pool_id) (:73),
\*       transactions by user (:117). Same-address-same-chain and
\*     same-poolId-different-chain rows coexist by construction.
\*   KV (qualified at HEAD):
\*     price keys `price:${chainId}:${address}`
\*       (apps/api/src/services/price.service.ts:253), TWAP keys
\*       `twap:${chainId}:${poolId}:${window}`
\*       (apps/api/src/services/keeper-twap.ts:88-89, used at
\*       workers/queue-handler.ts:461).
\*   KV (NOT qualified at HEAD -- the residual bug this spec targets):
\*     `poolSpot:${poolId}` is written with no chain component
\*       (apps/api/src/workers/cron-handler.ts:435) and read back by
\*       poolId alone for trigger evaluation
\*       (apps/api/src/workers/queue-handler.ts:424,676). V4 pool ids
\*       are deterministic (keccak of the PoolKey,
\*       AetherHook.sol:330-332), so the same poolId legitimately
\*       exists on every chain and a spot payload written for one
\*       chain overwrites -- and is then read as -- another chain's.
\*       (docs/research/feature-integrity.md §0.5 flagged the same
\*       class for keeper KV keys; the twap/price keys have since
\*       been qualified, poolSpot has not.)
\*
\* FixedMode=TRUE models the qualified design (key = <<chain, ident>>):
\* writes land in disjoint slots, queries only ever return the payload
\* written for their own chain. FixedMode=FALSE models the poolSpot
\* design (key = ident alone, modelled as the single canonical slot
\* <<1, ident>>): a write from chain 2 lands in chain 1's slot tagged
\* with chain 2's payload, breaking StoredTagMatchesKey in one step,
\* and a subsequent chain-1 query returns chain 2's payload, breaking
\* NoCrossChainLeak.
\*
\* Abstractions: two chains {1, 2} (stand-ins for e.g. 4663 Robinhood
\* and 1 Ethereum) and two identifiers {"A", "B"}; each slot holds the
\* chain tag of the payload last written there (0 = empty), which is
\* all a leak/overwrite needs to be visible. One store stands for all
\* namespaced key families (D1 tables above, price/twap/poolSpot KV):
\* the invariant is per-key-family in production, and the model
\* checks the shared mechanism -- chain in the key -- once.
EXTENDS Naturals
CONSTANT FixedMode
VARIABLES store, lastQueryChain, lastResult, leaked

Chains == {1, 2}
Idents == {"A", "B"}
Slots == Chains \X Idents

KeyFor(c, i) == IF FixedMode THEN <<c, i>> ELSE <<1, i>>

Init ==
    /\ store = [k \in Slots |-> 0]
    /\ lastQueryChain = 0
    /\ lastResult = 0
    /\ leaked = FALSE

Write ==
    \E c \in Chains, i \in Idents:
        /\ store' = [store EXCEPT ![KeyFor(c, i)] = c]
        /\ UNCHANGED <<lastQueryChain, lastResult, leaked>>

Query ==
    \E c \in Chains, i \in Idents:
        LET r == store[KeyFor(c, i)]
        IN
        /\ lastQueryChain' = c
        /\ lastResult' = r
        /\ leaked' = (r /= 0 /\ r /= c)
        /\ UNCHANGED store

Next == Write \/ Query
Spec == Init /\ [][Next]_<<store, lastQueryChain, lastResult, leaked>>

TypeOK ==
    /\ \A k \in Slots: store[k] \in 0..2
    /\ lastQueryChain \in 0..2
    /\ lastResult \in 0..2
    /\ leaked \in BOOLEAN

\* Every stored payload sits in the slot of the chain that wrote it:
\* no write ever lands in another chain's slot.
StoredTagMatchesKey ==
    \A k \in Slots: store[k] = 0 \/ store[k] = k[1]

\* If both chains have a row for the same identifier, each slot holds
\* its own chain's payload -- the rows are disjoint, not merged.
DisjointPayloads ==
    \A i \in Idents:
        (store[<<1, i>>] /= 0 /\ store[<<2, i>>] /= 0)
            => (store[<<1, i>>] = 1 /\ store[<<2, i>>] = 2)

\* The safety promise: a query never returns another chain's payload.
NoCrossChainLeak == ~leaked

\* Reachability probe only: used by MultiChainIsolationReachability.cfg
\* where violating it proves both chains' rows for one ident coexist.
NeverCoexist ==
    ~(\E i \in Idents: store[<<1, i>>] /= 0 /\ store[<<2, i>>] /= 0)
====

# Keeper deterministic record/replay — design note

Status: harness stub implemented (`apps/api/src/observability/keeper-replay.ts`,
tests in `apps/api/test/keeper-replay.test.ts`); production recording is
**not** wired into the keeper tick. This note is the design the wiring
should follow, grounded in the current keeper code.

## Why: FoundationDB-style simulation, scoped to evaluation

FoundationDB's lesson: a decision is debuggable after the fact iff every
input that influenced it — including time and randomness — was captured.
A keeper rebalance/TP-SL decision is exactly such a decision: "why did
it fire at 03:12?" must be answerable by re-running the evaluator, not
by archaeology.

Scope here is deliberately the **evaluation layer only**
(`KeeperService.evaluateRangeDrift` / `evaluateAntiWhipsaw` in
`apps/api/src/services/keeper.service.ts`), not the whole tick
(DB reads, queueing, signing). Replay proves "same inputs → same
decision"; live-execution equivalence is a later, larger seam.

## What a record is

```ts
interface KeeperReplayRecord {
  version: 1
  recordedAtMs: number          // the logical clock — replaces Date.now()
  chainId: number               // chain-qualified, per AGENTS.md data rules
  input: {
    position: PositionPolicy    // full policy-row snapshot at capture
    currentTick: number
    tickLower: number
    tickUpper: number
  }
  expected: { rangeDrift: PolicyEvaluation; antiWhipsaw: PolicyEvaluation }
}
```

- `expected` is frozen at capture; replay diffs **every field**
  (`shouldExecute`, `policy`, `reason`, `confidence`) and reports
  mismatches by policy+field.
- Identity: SHA-256 over canonical JSON (sorted keys, bigint→string) —
  `keeperRecordHash()`. Same decision inputs ⇒ same id; corpus dedupe
  and storage keys come free.
- Records contain **inputs only**: no private keys, signer material, or
  credentialed RPC URLs. Policy rows and ticks are public/config data.

## The one non-determinism that matters today

`evaluateRangeDrift(position, currentTick, tickLower, tickUpper)` is
pure. `evaluateAntiWhipsaw(position)` reads `Date.now()` internally —
replaying it tomorrow gives a different answer, so it is **not**
replayable against the live service as written.

The harness deals with this honestly:

- The evaluator interface takes an explicit clock:
  `evaluateAntiWhipsawAt(position, nowMs)`.
- `createKeeperServiceEvaluator()` delegates range-drift to the real
  service and anti-whipsaw to `referenceAntiWhipsaw(position, nowMs)`, a
  pure mirror of the service logic.
- The test-suite cross-checks the mirror against the real service at
  frozen system time (`vi.setSystemTime`) for both cooldown branches,
  so mirror drift fails CI instead of silently diverging.

**Required seam (keeper-service owner):** give `evaluateAntiWhipsaw` an
injectable clock (Effect `Clock` service is the natural fit) with
`Date.now()` as the live default. Then `createKeeperServiceEvaluator`
drops the reference and replay runs the one true implementation. Until
that lands, the cross-check test is the guardrail.

## Capture→replay flow (target wiring)

1. On each tick evaluation (keeper service / queue handler), build a
   record from the policy snapshot + tick inputs + `recordedAtMs`,
   run the evaluator, append `{hash, record}` as one JSON line.
2. Store append-only per AGENTS.md's data layer: R2 `jsonl.gz` per
   month alongside trade-history archives (never D1 hot tables).
3. Replay = pure function over records (no DB/network/wall-clock):
   `replayKeeperRecord(record, evaluator)` → `{ok, mismatches}`.
   A mismatch after a service change is a *behaviour change to review*,
   not automatically a bug — the diff is the review artifact.

Out of scope for the stub, named so nobody over-claims:

- `tick()`'s D1 reads (`tp_sl_orders`, `position_policies`): capture
  must snapshot rows into the record (as above) — replay never queries.
- TP/SL trigger evaluation and rebalance queueing are not implemented
  in the tick yet (see the `ponytail:` comments in keeper.service.ts);
  when they land, their inputs (spot tick, TWAP read, reserves,
  exposure) join the record and get the same treatment.
- `evaluateVolatility` / `evaluateCapPressure` are stubs returning
  defaults (TODOs #323/#324): record their explicit inputs when real,
  don't replay constants as if they were decisions.
- Signing/execution (`keeper-signer.ts`) is never replayed — replay
  reproduces decisions, execution stays in the live path behind its
  existing guards (chain match, deadline, balance).

## Running the stub

```bash
bunx vitest run test/keeper-replay.test.ts   # from apps/api
```

Covers: record-through-real-service + identical replay at recorded
time, reference-vs-real anti-whipsaw at frozen time, tamper detection
field-by-field, hash stability under key reordering, in-range branch.

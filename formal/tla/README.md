# formal/tla — TLA+ specs for keeper / TWAP / rebalance invariants

Formal models of AetherDEX's highest-risk automation invariants, checked with
[everystate](https://github.com/mattzcarey/everystate) — a Rust TLA+ model checker
(TLC-compatible `.tla`/`.cfg` input, no Java needed). This directory is
documentation/tooling only: no product code is changed here, and the specs model
the contracts/services named below rather than modifying them.

## Run

```sh
formal/tla/run.sh
```

`run.sh` resolves an `everystate` binary (`$EVERYSTATE_BIN`, then `PATH`, then
`~/.cargo/bin/everystate`, then `cargo install --locked everystate@${EVERYSTATE_VERSION:-0.4.11}`),
runs all nine checks below with `-json`, and exits nonzero if any expectation
mismatches. Fixed variants must pass; buggy variants must fail (exit 12) with
the named invariant; reachability probes must fail with their `Never*`
invariant, proving the passing checks are not vacuous.

Single check by hand:

```sh
everystate -config formal/tla/TwapBufferBuggy.cfg formal/tla/TwapBuffer.tla
```

CI-ready form (sketch — pin actions per the repo's SHA-pinning policy when
wiring the real workflow):

```yaml
- run: cargo install --locked everystate@0.4.11
- run: formal/tla/run.sh
```

Verified locally on 2026-12-13: everystate 0.4.11 installed via
`cargo install --locked everystate@0.4.11` (cargo 1.99.1, macOS arm64). At
research time Context7 returned no everystate entry, so install/CLI facts were
verified against the upstream README and crates.io instead. Exit codes:
0 = ok, 12 = invariant violated (same as TLC).

## Specs

| Spec                      | Invariant (promise)                                                                                                                                                                              | Fixed variant must | Buggy variant must             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | ------------------------------ |
| `KeeperTriggerSafety.tla` | `NoUnsafeExecution`: keeper executes only when spot **and** TWAP breach, the TWAP reading is fresh, and ≥2 observations back it                                                                  | pass               | violate `NoUnsafeExecution`    |
| `TwapBuffer.tla`          | `StrictlyIncreasingTs`, `CumulativeConsistent`, `CountBounded`, `HeadBounded`: stored timestamps strictly increase, each cumulative delta is `prevTick * elapsed`, ≤ CAP entries, head in bounds | pass               | violate `StrictlyIncreasingTs` |
| `RebalanceAtomicity.tla`  | `NoStranded`, `NotBothAlive`, `RemintedHasNewPosition`: proceeds never stranded without a live position                                                                                          | pass               | violate `NoStranded`           |

Each spec takes one Boolean `.cfg` constant selecting fixed vs buggy behavior
(`FixedMode` / `AtomicMode`), so the fixed/buggy difference is a small,
reviewable delta in the same module instead of a copied file.

## Fixed vs legacy (G2.5) — and a discrepancy to sync

The brief for this directory (and `AGENTS.md` line 19 / plan §9 G2.5) describes
the current oracle as sampling per-swap _execution_ prices, which is unsafe.
At HEAD (`8b1299f94`) that is no longer what the code does:
`packages/contracts/src/hook/AetherHook.sol` already samples the pool's
terminal spot tick from `slot0` (lines 29–36, 192–198), time-weights it in
`_recordObservation` (lines 329–368), and floors negative divisions in
`getTwapTick` (lines 244–265) — landed in `f6477671e` (#306). The exploration
plan text still describes the pre-fix defect, so the docs are stale relative
to the code.

Accordingly: the **legacy/buggy** variants here model the pre-G2.5 behavior as
described in AGENTS.md/plan (execution-price sample, no freshness/count gate,
zero-elapsed observations stored, multi-transaction rebalance), and the
**fixed** variants model the design the current code implements. This
directory does not sync the stale prose — that is an owner docs decision
outside this scope — but reviewers should not read "legacy" as a claim about
HEAD's `AetherHook.sol`.

## Expected counterexamples (observed 2026-12-13, everystate 0.4.11)

- **Keeper, legacy** — `NoUnsafeExecution` violated in 4 steps: `MoveSpot`
  (spot 1→2, at/after trigger) → `RecordObs` (execution-price sample makes
  twap = 2 instantly, `obsCount = 1`, `breachStreak = 1`) → `KeeperExecute`
  with `unsafeExec = TRUE` (only one observation backs the "TWAP"). In fixed
  mode the same prefix is harmless: twap stays 1 until the streak reaches 2.
- **TWAP buffer, buggy** — `StrictlyIncreasingTs` violated in 3 steps: two
  `RecordObs` at `now = 0` store two observations both stamped `ts = 0`.
  Fixed mode folds the second sample into the newest slot instead.
- **Rebalance, buggy** — `NoStranded` violated in 3 steps: `Close`
  (old position gone) → `Fail` (`phase = "Failed"`, `stranded = TRUE`, no
  position minted). Fixed mode has no observable intermediate state: the
  single `AtomicRebalance` step ends `Reminted` with the new position alive.

Full traces: rerun any buggy config without `-json` (see hint printed by
`run.sh`). Distinct-state counts from the same runs: keeper fixed 180,
twap-buffer fixed 15,931, rebalance fixed 2 (atomicity collapses the model to
Idle → Reminted; the buggy variant is where the behavior lives).

## Mapping to code

- (a) `NoUnsafeExecution` ↔ `_validateTrigger`/`_evaluateTrigger` in
  `packages/contracts/src/tpsl/AetherTPSL.sol` (dual spot+TWAP breach;
  oracle revert ⇒ skip, never execute spot-alone) and the
  `twap_unavailable` fail-loud path in
  `apps/api/src/services/verification.service.ts` (`verifyTrigger`).
- (b) `StrictlyIncreasingTs` / `CumulativeConsistent` / bounds ↔
  `_recordObservation` in `packages/contracts/src/hook/AetherHook.sol`
  (same-timestamp fold, `(index + 1) % 1024` ring advance,
  `count` capped at 1024, `tickCumulative += lastTick * elapsed`).
- (c) `NoStranded` ↔ `rebalancePosition` in
  `packages/contracts/src/position/AetherPositionManager.sol` (close, take,
  and re-mint inside one `unlock` callback; post-unlock min/max checks revert
  and unwind the whole transaction).

## Limitations (what these models do not prove)

- They verify the _models_, not byte-for-byte equivalence with the Solidity/
  TypeScript. Conformance of a real execution trace against a spec
  (`everystate conform`) is possible future work, not done here.
- Scale abstractions: buffer CAP = 4 (on-chain 1024), prices 0..3, streak ≥ 2
  stands in for time-weighted persistence (window/liquidity sizing stays an
  economic decision), nonnegative ticks only, no int56 wraparound, no uint32
  timestamp wrap, one trigger direction folded in, single pool/position, and
  a single-threaded keeper (concurrent keeper races are not modeled).
- `CHECK_DEADLOCK FALSE` everywhere: these bounded models have legitimate
  terminal states, so deadlock is not a failure signal here.
- Liveness/fairness ("a legitimately triggered order eventually executes")
  is represented only by the reachability probes, not temporal properties.

# Echidna invariant harness

Stateful Echidna property harness for the three highest-value contract surfaces:
`AetherHook` (TWAP oracle), `AetherRouter` (immutable 0.1% entry fee) and
`AetherTPSL` (dual-trigger execution safety). It mirrors the ghost models of the
Foundry fuzz suites in `test/fuzz/` under coverage-guided exploration, which
reaches multi-transaction sequences (create → price move → execute) that
single-call fuzz tests cannot.

## Files

| File                          | Purpose                                                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AetherDEXEchidnaHarness.sol` | Target contract `AetherDEXEchidnaHarness` (+ in-file mocks). Constructor (no args, Echidna requirement) deploys all mocks/systems; `act*` functions are the fuzzed actor model; `echidna_*` functions are the properties. |
| `echidna.yaml`                | Campaign config (test-mode, limits, time-delay bounds, seed, crytic args). Keys are limited to what the CI-pinned Echidna v2.3.2 accepts.                                                                                 |

## Invariants

| Property                         | Statement                                                                                                                                                                                                                                                                                                                                                                                                                                        | Foundry counterpart                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `echidna_hookOracleMatchesModel` | Stored `tickCumulative`/timestamp/tick, ring count and index equal an independent time-weighted ghost model recomputed from each action's actual `block.timestamp`; per-step cumulative monotonicity in the previous tick's sign (guarded to no-wraparound steps); observation timestamps strictly increase on append; TWAP over the retained window lies within the observed tick range; `observe()` matches model interpolation/extrapolation. | `AetherHookInvariants.t.sol`, `AetherHookSwapDeltaFuzz.t.sol` |
| `echidna_hookRingBounded`        | `observationCount <= 1024` and `observationIndex < 1024` on direct reads.                                                                                                                                                                                                                                                                                                                                                                        | same                                                          |
| `echidna_routerFeeExact`         | Cumulative treasury balances equal the sum of `floor(gross * 10 / 10000)` over every deposit (double-sided and single-sided), i.e. fee ≤ gross with exact floor rounding; no action-time fee check ever failed.                                                                                                                                                                                                                                  | `AetherRouterFeeFuzz.t.sol`                                   |
| `echidna_routerHoldsNothing`     | Router token balances are zero between transactions.                                                                                                                                                                                                                                                                                                                                                                                             | same                                                          |
| `echidna_tpslOrdersValid`        | `nextOrderId` equals the ghost order count (rejected creations consume no id) and no validation/storage/trigger check ever failed. Valid creations are stored verbatim with `amountIn != 0`, `slippageBps <= 500`, `1 <= twapWindow <= 3600`, `triggerPriceX18 > 0`.                                                                                                                                                                             | `AetherTPSLTriggerFuzz.t.sol`                                 |
| `echidna_tpslTriggerModel`       | Live `isTriggered`/`checkTrigger` for the latest order equal an independently written dual-trigger table (spot **and** TWAP must breach; TP/SL × direction mirrored correctly).                                                                                                                                                                                                                                                                  | same                                                          |
| `echidna_tpslNoWrongExecution`   | `executeOrder` never succeeded when unbreached/dead/expired, never moved tokens on revert, and on success pulls exactly `amountIn` of the input token from the owner and delivers exactly the modelled output of the other token to the owner.                                                                                                                                                                                                   | `AetherTPSL.execution.t.sol` (unit)                           |

Out of scope, deliberately:

- **AetherV3ZapExecutor fee.** Now charges the same 0.1% entry fee (PR #365, shared
  `ProtocolFee`); its exact/fuzz coverage lives in
  `test/unit/AetherV3ZapExecutorFee.t.sol`. This harness anchors the fee invariant on
  `AetherRouter.addLiquiditySingleSided` (see `actRouterSingleSided`, including the
  must-revert `(net, gross]` band) to keep the campaign focused.
- **1024-slot ring overflow / wraparound.** A 60-transaction campaign cannot
  fill the ring; the Foundry invariant handler owns overflow behaviour. Echidna
  bounds below keep its campaigns provably inside int56/uint32 range.
- **PoolManager settlement accounting** against a real Uniswap V4 PoolManager.
  The mock settles by token transfer; strict delta-accounting mocks live in the
  Foundry suites.

## Actor model and bounds (why there are no false positives)

- Echidna advances `block.timestamp` by a random delay in `[0, maxTimeDelay]`
  and `block.number` between transactions. `vm.warp` cheatcodes are **not**
  honoured by Echidna, so the hook ghost model never assumes a clock: each
  action reads the real `block.timestamp` and folds `prevTick * elapsed` into
  its model before calling the hook (same-timestamp samples fold in place,
  matching `_recordObservation`).
- With `seqLen: 60` and `maxTimeDelay: 604800` (Echidna defaults, pinned in
  `echidna.yaml`), one sequence elapses at most ~3.6e7 s starting from
  Echidna's `initialTimestamp` 1524785992 — no uint32 wrap. Fuzzed ticks are
  bounded to ±200_000, so `|tickCumulative| ≤ 60 × 604800 × 200_000 ≈ 7.3e12`,
  far inside int56 (±3.6e16): no wraparound inside a campaign. The model also
  tracks an unwrapped int256 cumulative and only asserts sign-monotonicity /
  TWAP-range on steps where unwrapped == int56, so loosening the bounds later
  degrades those two checks to vacuous instead of false-positive.
- All fuzzed amounts are reduced by modulo into the ranges the Foundry suites
  use (gross deposits, ticks, TWAP/trigger prices), so actions do not waste
  the campaign on guaranteed-revert inputs — except `actTPSLCreateInvalid`
  and the `(net, gross]` zap band, where a revert _is_ the assertion.
- The hook cannot be deployed by plain CREATE (its constructor validates the
  `BEFORE_SWAP | AFTER_SWAP` bits of its own address). The harness mines a
  CREATE2 salt with `AetherHookAddressMiner.findSalt` for itself as deployer —
  the same pattern as `script/Deploy.s.sol` — inside the constructor.

## Running locally

Prereqs: Foundry (`forge`) and Echidna on `PATH`, plus `crytic-compile`
(Echidna shells out to it). From `packages/contracts/`:

```bash
# Equivalent to CI (uses the pinned seed/limits from echidna.yaml):
echidna . --config test/echidna/echidna.yaml --contract AetherDEXEchidnaHarness \
  --corpus-dir /tmp/echidna-corpus

# Quicker smoke run:
echidna . --config test/echidna/echidna.yaml --contract AetherDEXEchidnaHarness \
  --corpus-dir /tmp/echidna-corpus --test-limit 3000
```

Notes:

- `--foundry-compile-all` in `cryticArgs` is required: crytic-compile skips
  `test/` in Foundry projects by default, which would exclude this harness
  from the `.` compilation entirely.
- The campaign is seeded (`seed: 20261215` in the yaml) for reproducibility;
  override with `--seed <n>` to explore other sequence spaces. Multi-worker
  scheduling can still vary coverage/corpus effects between runs.
- Runtime is dominated by compilation (~30–40 s: crytic-compile re-runs
  `forge build`); the fuzzing phase itself completes in seconds-to-minutes.

Expected passing tail (Echidna v2.3.2, `--test-limit 3000` smoke run):

```
echidna_hookOracleMatchesModel: passing
echidna_tpslNoWrongExecution: passing
echidna_tpslTriggerModel: passing
echidna_tpslOrdersValid: passing
echidna_hookRingBounded: passing
echidna_routerFeeExact: passing
echidna_routerHoldsNothing: passing
```

## CI activation

The `echidna` job in `.github/workflows/ci.yml` installs the pinned Echidna v2.3.2 binary plus
`crytic-compile==0.4.2` and runs the harness explicitly:

```
echidna . --config test/echidna/echidna.yaml --contract AetherDEXEchidnaHarness --corpus-dir /tmp/echidna-corpus
```

`--contract AetherDEXEchidnaHarness` is required: Echidna 2.3.2 has no yaml key for contract
selection (an unknown `contract:` key is reported as `Warning: unused option: contract`), so with
target `.` it would analyze the first crytic-exported contract (a lib contract with no bytecode)
regardless of `cryticArgs`. `crytic-compile` is a runtime dependency of Echidna and is installed in
the same step.

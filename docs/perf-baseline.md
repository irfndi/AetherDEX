# PERF Baseline — measured hot paths (2026-12-13, base `8b1299f94`)

This is the yardstick sibling PERF agents quote before/after numbers against.
It measures four hot paths with realistic workloads derived from limits in the
code. It does **not** claim whole-app speedups — each number is per-path, and
absolute timings carry a large machine-noise caveat (below). Gas numbers are
exact and reproducible; wall-clock numbers are not.

**Runnable harness:** `tooling/perf/` — see [tooling/perf/README.md](../tooling/perf/README.md).

```bash
# from repo root, once per clone: bun install --frozen-lockfile
#   + git submodule update --init packages/contracts/lib/v4-core \
#       packages/contracts/lib/openzeppelin-contracts  (see gotchas)
bash tooling/perf/run.sh                  # (a) api bench (b) web build (c) forge gas (d) vitest top-10
bash tooling/perf/run.sh --check          # + budgets.json smoke guard + forge gas --check
bun tooling/perf/bench.ts --only=quote    # (a) only
```

## Machine caveat (read before quoting any number)

Measured on a shared, heavily loaded swarm machine: Apple M1 (8 cores, 8 GB
RAM), Bun 1.4.5, Node v26.3.0, Forge 1.7.1. Repeated identical bench runs
minutes apart differed **3–6× in medians, across every scenario at once**
(e.g. `quote_no_ticks_fee3000` median 74 ms/batch in the quiet run vs 217 ms
in the next run; `token_validate_10000` medians 911 / 1152 / 1441 ms across
three runs). Consequences:

- Trust **within-run ratios** and **min-of-reps** over absolute medians.
- Re-run `run.sh` on a quiet machine before publishing a before/after delta;
  quote the same scenario name, batch size, and `--reps` from `bench.ts`.
- `budgets.json` is therefore a coarse smoke guard (~6–8× quiet medians), not
  a tight gate. Tighten toward 2× only with quiet-machine medians.
- Forge gas is exempt from this caveat: it is deterministic (verified by
  running `--check` twice with exit 0).

In this worktree only, `node_modules` was symlinked from a sibling worktree's
existing install (no downloads); no committed file depends on that symlink.

## (a) API hot-function microbench — `tooling/perf/bench.ts`

Imports real production code (no copies). Each scenario first probes known
vectors from `apps/api/test/services/quote-engine.test.ts` and aborts if the
harness disagrees with production behavior. Timing: warmup batches untimed,
then 5 timed batches; median reported (min in table).

| Scenario                            | Workload (source of size)                                                                                        | Batch | Median ms/batch | Min ms | µs/op   | ops/s |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----- | --------------- | ------ | ------- | ----- |
| `quote_no_ticks_fee3000`            | 0 initialized ticks, fee 3000, amountIn 1e18, L=1e18 @ tick 0 (`quote-engine.test.ts:72`)                        | 200   | 74.09           | 57.37  | 370     | 2,699 |
| `quote_cross1_4ticks_fee0`          | 4 ticks, fee 0, amountIn 8e15 crosses exactly 1 tick (`quote-engine.test.ts:143`)                                | 200   | 49.93           | 44.14  | 250     | 4,005 |
| `quote_wide_256ticks`               | 256 ticks @60-spacing below 0, fee 3000, amountIn 5e15, L0=1e17, crosses 15                                      | 100   | 46.12           | 41.11  | 461     | 2,168 |
| `quote_wide_1024ticks`              | 1024 ticks (512/side scan cap, `chain-state-reader.ts` `MAX_SCAN_EACH_SIDE=512`), same amount/crossings as above | 100   | 340.22          | 127.72 | 3,402   | 294   |
| `token_validate_10000`              | 10,000 valid chainId=1 entries = `MAX_TOKENS` cap (`lib/token-list.ts:27`)                                       | 5     | 910.76          | 853.22 | 182,153 | 5.5   |
| `token_validate_mixed_chains_10000` | 10,000 entries, half chainId=137 (filtered)                                                                      | 5     | 255.05          | 196.94 | 51,010  | 19.6  |
| `reducer_10k_events_100_positions`  | 10,000 events / 100 tokenIds (position page default limit=100, `position.service.ts:75`), shuffled               | 5     | 25.86           | 18.18  | 5,172   | 193   |

Observations for sibling PERF agents (measured, not fixed here — out of scope):

- **Quote floor:** a no-tick quote costs ~250–370 µs/op on M1 (Pool
  construction + JSBI `SwapMath` per `simulateExactInputSwap` call,
  `quote-engine.ts:164,209`). That is the per-quote baseline every tick
  scenario adds to.
- **Tick-table size dominates crossings:** 256 vs 1024 ticks with identical
  amount-out and identical 15 crossings cost 461 µs vs 3,402 µs/op (7.4× in
  the quiet run, 4.7× in a loaded run). Per `simulateExactInputSwap` call,
  `InMemoryTickDataProvider` re-sorts and re-maps **all** ticks
  (`quote-engine.ts:108-119`) and `getTick` is a linear `find`
  (`quote-engine.ts:121-127`). Caching the provider per pool-state snapshot
  and/or binary-searching `getTick` is the obvious target; this bench is the
  regression guard for it.
- **Token validation is ~18 µs/entry** when all entries pass the chain filter
  (strict EIP-55 `isAddress` + `getAddress` keccak per entry,
  `lib/token-list.ts:63,75`): 182 ms per 10k-list. With half filtered by
  chainId first it drops to 51 ms — the chain check runs before checksumming.
  This runs on token-list refresh (KV-cached), so refresh frequency matters
  more than unit cost.
- **Reducer is cheap at this scale:** 5.2 ms to rebuild 100 positions from
  10k shuffled events (~0.5 µs/event) — `reduceV3PositionEvents` sort+fold
  (`v3-position-reducer.ts:16-21`) is not a hotspot at realistic sizes.

## (b) Web build — time and dist bytes

Official `apps/web` build script (`tsr generate && tsc --noEmit && vite build`),
deps cache **warm** (`node_modules/.vite` present). `VITE_API_URL` was set to
`http://localhost:8080` for measurement only because `vite.config.ts:8-12`
refuses production builds without it — never deploy that dist.

| Run                     | Wall (tsr+tsc+vite) | Vite alone             | dist total      | JS/CSS/HTML | Sourcemaps        | JS/CSS gzip |
| ----------------------- | ------------------- | ---------------------- | --------------- | ----------- | ----------------- | ----------- |
| First                   | 16.66 s             | 9.15 s (7,447 modules) | 11,092 KB       | 2,025,061 B | 8,962,719 B (81%) | 598,906 B   |
| Second (warm tsc cache) | 8.67 s              | —                      | identical bytes | identical   | identical         | identical   |

Largest shipped JS: `react-*.js` 818,267 B raw, `index-*.js` 249,242 B raw.
`sourcemap: true` (`vite.config.ts:34`) makes maps 4.4× the asset bytes —
the single biggest dist/bandwidth item if maps are deployed. Cache state
matters more than run-to-run code changes at this scale: quote the cache
state (`run.sh` prints it) alongside any build-time delta.

## (c) Forge gas snapshot — hook swap path

`forge test --match-contract AetherHookTest --gas-report` printed **no gas
table** under Forge 1.7.1 (non-TTY), so the harness uses `forge snapshot`
(per-test gas, excludes `setUp`), which is diffable and checkable:

```bash
cd packages/contracts
forge snapshot --match-contract AetherHookTest --fuzz-runs 16 --fuzz-seed 42 \
  --snap ../../tooling/perf/results/forge-gas-current.txt
forge snapshot --match-contract AetherHookTest --fuzz-runs 16 --fuzz-seed 42 \
  --check ../../tooling/perf/forge-gas-snapshot.txt   # exit 1 on any gas drift
```

Committed snapshot: `tooling/perf/forge-gas-snapshot.txt` (36 tests, all pass).
Key rows (swap/observation path):

| Test                                                  | Gas             |
| ----------------------------------------------------- | --------------- |
| `test_afterSwap_recordsObservationFromPoolState`      | 81,245          |
| `test_afterSwap_emitsObservationRecorded`             | 79,073          |
| `test_afterSwap_returnsCorrectSelector`               | 67,253          |
| `test_afterSwap_identicalTimestamp_foldsInPlace`      | 89,442          |
| `test_afterSwap_multipleSwaps_accumulateObservations` | 161,956         |
| `test_afterSwap_recordsTickNotExecutionPrice`         | 139,248         |
| `test_afterSwap_noObservationWhenZeroAmountIn/Out`    | 18,471 / 18,455 |
| `test_beforeSwap_succeedsFromPoolManager`             | 12,724          |
| `testFuzz_twoTickTimeWeighting` (μ, 16 runs, seed 42) | 146,966         |
| `test_getCurrentTwap_circularBufferOverflow`          | 34,593,988      |

The last row is a test-loop cost (drives the 1024-slot buffer around), not a
single-call cost — do not quote it as per-call TWAP gas. Note the zero-amount
afterSwap paths still cost ~18.5k gas in-test (call + guards).

## (d) Vitest per-file runtime top-10

`vitest run --reporter=json`, ranked by per-file wall time (`endTime -
startTime`, includes module load; files run in parallel workers so wall times
overlap — relative ranking only). Both suites fully pass (web 33 files, api
51 files). Summarizer: `tooling/perf/summarize-vitest.ts`.

Web top-10 (`apps/web`):

| #   | File                                     | Wall ms | Test ms | Tests |
| --- | ---------------------------------------- | ------- | ------- | ----- |
| 1   | `test/components/TokenSearch.test.tsx`   | 4,378.2 | 4,378.1 | 19    |
| 2   | `test/components/PoolStats.test.tsx`     | 435.9   | 434.3   | 7     |
| 3   | `test/hooks/useWebSocket.test.ts`        | 435.6   | 434.5   | 13    |
| 4   | `test/components/components.test.tsx`    | 407.2   | 406.6   | 22    |
| 5   | `test/components/ThemeToggle.test.tsx`   | 301.2   | 300.8   | 11    |
| 6   | `test/components/PriceTicker.test.tsx`   | 274.4   | 272.9   | 13    |
| 7   | `test/components/ui.test.tsx`            | 271.7   | 269.3   | 40    |
| 8   | `test/components/WalletConnect.test.tsx` | 261.4   | 260.8   | 6     |
| 9   | `test/components/RangeSelector.test.tsx` | 220.8   | 219.7   | 5     |
| 10  | `test/hooks/useSiweAuth.test.ts`         | 198.7   | 197.9   | 3     |

API top-10 (`apps/api`, Cloudflare workers pool):

| #   | File                                      | Wall ms | Test ms | Tests |
| --- | ----------------------------------------- | ------- | ------- | ----- |
| 1   | `test/circuit-breaker.test.ts`            | 5,091.0 | 5,091.0 | 9     |
| 2   | `test/positions-reconcile.test.ts`        | 2,220.0 | 2,220.0 | 7     |
| 3   | `test/rate-limit.test.ts`                 | 2,126.0 | 2,126.0 | 10    |
| 4   | `test/auth-flow.test.ts`                  | 2,099.0 | 2,098.0 | 8     |
| 5   | `test/v3-quote.test.ts`                   | 1,479.0 | 1,479.0 | 11    |
| 6   | `test/volume-alerts.test.ts`              | 1,134.0 | 1,134.0 | 16    |
| 7   | `test/positions-route-validation.test.ts` | 894.0   | 894.0   | 9     |
| 8   | `test/swap-record.test.ts`                | 852.0   | 850.0   | 9     |
| 9   | `test/price-guard.test.ts`                | 788.0   | 787.0   | 7     |
| 10  | `test/siwe-nonce-do.test.ts`              | 662.0   | 661.0   | 4     |

Two files are ~10× their runner-up, with test time ≈ wall time (assertions
themselves slow, not imports): `TokenSearch.test.tsx` (4.38 s) and
`circuit-breaker.test.ts` (5.09 s). Hypothesis — unproven here, for the
owning agents to confirm: real-timer waits/polling in those tests. They are
the obvious CI-wall-time targets.

## Regression guards shipped with this baseline

- `bun tooling/perf/bench.ts --check` — exits 1 if any scenario median exceeds
  `tooling/perf/budgets.json` (values = quiet medians above × ~6–8, rounded).
- `forge snapshot --check tooling/perf/forge-gas-snapshot.txt` — exits 1 on
  any gas drift for `AetherHookTest` (exact, machine-independent).
- No bundle-size gate yet: dist bytes above are the reference; add a budget
  to `run.sh` section (b) once a sibling agent changes bundle composition.

## Fresh-clone gotchas hit while measuring (2026-12-13)

1. `packages/contracts/lib/v4-core` and `lib/openzeppelin-contracts` start
   uninitialized. Forge's auto-clone fetched v4-core objects but left only a
   `.git` dir (no checkout), failing compilation with source-not-found.
   Fix: `git submodule update --init ...` then
   `git -C packages/contracts/lib/v4-core checkout d153b048868a60c2403a3ef5b2301bb247884d46`
   (the pinned gitlink). `run.sh` section (c) skips with instructions if
   `IPoolManager.sol` is absent.
2. Production web builds throw without `VITE_API_URL` (`vite.config.ts:8`).
3. PATH shims (e.g. vite-plus `vp`) reject this repo's
   `packageManager: bun@canary`; `run.sh` prefers real bun/node binaries and
   prepends the real node's directory for `env node` shebangs.

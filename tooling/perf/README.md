# tooling/perf — AetherDEX perf yardstick

One runnable harness for the four measured hot paths. Baseline numbers, workload
derivations, and caveats live in [docs/perf-baseline.md](../../docs/perf-baseline.md);
this file is only how to run it.

## Run everything (from repo root)

```bash
bash tooling/perf/run.sh
```

| Section | What                                                                                                                              | Output                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| (a)     | API microbench: `bench.ts` imports real production code (`simulateExactInputSwap`, `validateTokenList`, `reduceV3PositionEvents`) | `results/api-bench.json`                                                      |
| (b)     | Web build: official `bun run build` in `apps/web` (tsr + tsc + vite), timed, dist bytes (+ gzip, + sourcemap split)               | `results/web-build.log`                                                       |
| (c)     | Forge gas snapshot for `AetherHookTest` (hook swap path), fuzz-runs=16, fuzz-seed=42                                              | `results/forge-gas-current.txt`, diffed vs committed `forge-gas-snapshot.txt` |
| (d)     | Vitest per-file top-10 for web + api (`--reporter=json` → `summarize-vitest.ts`)                                                  | `results/vitest-{web,api}.json`                                               |

Flags: `--skip-api|--skip-web|--skip-forge|--skip-vitest`, `--reps=N` (microbench
replicates, default 5), `--check` (enforce `budgets.json` + committed gas snapshot,
exit 1 on drift). Results land in `tooling/perf/results/` (gitignored).

## Run one section

```bash
bun tooling/perf/bench.ts                       # (a) all scenarios, median of 5 batches
bun tooling/perf/bench.ts --only=quote          # (a) subset by name substring
bun tooling/perf/bench.ts --check               # (a) + budgets.json smoke guard
bun tooling/perf/summarize-vitest.ts tooling/perf/results/vitest-web.json --top=10
```

## Prerequisites (once per clone)

```bash
bun install --frozen-lockfile
git submodule update --init packages/contracts/lib/v4-core packages/contracts/lib/openzeppelin-contracts
# Fresh-worktree gotcha observed 2026-12-13: forge's auto-clone can leave
# lib/v4-core with only a .git dir (no checkout). Materialize the pinned tree:
git -C packages/contracts/lib/v4-core checkout d153b048868a60c2403a3ef5b2301bb247884d46
```

Notes:

- `run.sh` prefers a real `bun`/`node` over PATH shims that reject this repo's
  `packageManager: bun@canary`, and exports that node's directory first so
  `env node` shebangs in vite/vitest resolve correctly.
- Section (b) exports `VITE_API_URL=http://localhost:8080` by default because
  `apps/web/vite.config.ts` refuses production builds without it. That build is
  for measurement only — never deploy it.
- `budgets.json` values are ~6–8× the quiet-machine baseline medians in
  `docs/perf-baseline.md`: a coarse smoke guard against catastrophic regressions,
  not a tight gate. Re-baseline on a quiet machine, then tighten toward 2×.

## Comparable-workload contract for sibling PERF agents

Quote before/after from the **same scenario name** in `bench.ts` (same batch size,
same `--reps`, medians), the same `forge snapshot` command/seed, or the same
`run.sh` section. A scenario whose probe asserts changed has changed workload —
call that out instead of quoting a speedup.

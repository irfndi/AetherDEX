/**
 * AetherDEX API hot-path microbenchmarks (PERF yardstick, section (a)).
 *
 * Imports the REAL production code — no copies:
 *  - `simulateExactInputSwap`      apps/api/src/services/quote-engine.ts (V4 CL quote math)
 *  - `validateTokenList`           apps/api/src/lib/token-list.ts (Uniswap token-list validation)
 *  - `reduceV3PositionEvents`      apps/api/src/services/v3-position-reducer.ts (position rebuild)
 *
 * Workload sizes are taken from limits in the code (see docs/perf-baseline.md for citations):
 *  - initialized ticks: chain-state-reader scans at most 512 ticks per side (MAX_SCAN_EACH_SIDE)
 *  - token list: MAX_TOKENS = 10_000 accepted entries (lib/token-list.ts)
 *  - reducer: 100 positions = position.service default page limit; 10k events = 100 events/position
 *
 * Method: each scenario first runs a correctness probe against known vectors (from
 * apps/api/test/services/quote-engine.test.ts) and aborts if the harness disagrees with
 * production behavior. Timing = warmup batches (untimed), then `--reps` timed batches;
 * the median batch wall time is reported (min also kept). Run: `bun tooling/perf/bench.ts`.
 *
 * Options: --only=<substr>  --reps=<n>  --out=<path.json>  --check (enforce budgets.json)
 */

import { readFile, writeFile } from "node:fs/promises"
import { arch, cpus, platform, totalmem } from "node:os"
import { performance } from "node:perf_hooks"
import process from "node:process"
import { validateTokenList } from "../../apps/api/src/lib/token-list"
import {
  type InitializedTick,
  type PoolChainState,
  type PoolKeyParams,
  simulateExactInputSwap,
  ZERO_HOOK_ADDRESS,
} from "../../apps/api/src/services/quote-engine"
import type { V3LiquidityEvent } from "../../apps/api/src/services/v3-liquidity-events"
import { reduceV3PositionEvents } from "../../apps/api/src/services/v3-position-reducer"

const Q96 = 2n ** 96n
const TOKEN_A = "0x0000000000000000000000000000000000000001"
const TOKEN_B = "0x0000000000000000000000000000000000000002"
const CHAIN_ID = 1

const keyOf = (fee: number): PoolKeyParams => ({
  token0: TOKEN_A,
  token1: TOKEN_B,
  fee,
  tickSpacing: 60,
  hooks: ZERO_HOOK_ADDRESS,
})

interface ScenarioResult {
  readonly name: string
  readonly workload: string
  readonly batch: number
  readonly reps: number
  readonly medianMs: number
  readonly minMs: number
  readonly nsPerOp: number
  readonly opsPerSec: number
  readonly detail: string
}

interface Scenario {
  readonly name: string
  readonly workload: string
  readonly batch: number
  readonly warmup: number
  readonly probe: () => Promise<string>
  readonly run: (iterations: number) => Promise<number>
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

async function timeScenario(scenario: Scenario, reps: number): Promise<ScenarioResult> {
  const detail = await scenario.probe()
  for (let i = 0; i < scenario.warmup; i++) {
    await scenario.run(scenario.batch)
  }
  const times: number[] = []
  let sink = 0
  for (let r = 0; r < reps; r++) {
    const start = performance.now()
    sink += await scenario.run(scenario.batch)
    times.push(performance.now() - start)
  }
  const medianMs = median(times)
  const minMs = Math.min(...times)
  return {
    name: scenario.name,
    workload: scenario.workload,
    batch: scenario.batch,
    reps,
    medianMs,
    minMs,
    nsPerOp: (medianMs * 1_000_000) / scenario.batch,
    opsPerSec: scenario.batch / (medianMs / 1000),
    detail: `${detail} sink=${sink}`,
  }
}

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(`probe failed (${label}): expected ${String(expected)}, got ${String(actual)}`)
  }
}

// ─── Quote scenarios (sizes/vectors from apps/api/test/services/quote-engine.test.ts) ───

const NO_TICK_STATE: PoolChainState = {
  sqrtPriceX96: Q96,
  tick: 0,
  liquidity: 10n ** 18n,
  initializedTicks: [],
}

const CROSS_TICKS: readonly InitializedTick[] = [
  { tick: -600, liquidityNet: 15n * 10n ** 17n, liquidityGross: 15n * 10n ** 17n },
  { tick: -360, liquidityNet: -(5n * 10n ** 17n), liquidityGross: 25n * 10n ** 17n },
  { tick: -120, liquidityNet: -(5n * 10n ** 17n), liquidityGross: 15n * 10n ** 17n },
  { tick: 60, liquidityNet: -(5n * 10n ** 17n), liquidityGross: 5n * 10n ** 17n },
]

const CROSS_STATE: PoolChainState = {
  sqrtPriceX96: Q96,
  tick: 0,
  liquidity: 5n * 10n ** 17n,
  initializedTicks: CROSS_TICKS,
}

/** Ticks every 60 below tick 0; each crossing downward adds 1e15 liquidity (net = -1e15). */
function wideState(tickCount: number): PoolChainState {
  const ticks: InitializedTick[] = []
  for (let i = 1; i <= tickCount; i++) {
    ticks.push({ tick: -60 * i, liquidityNet: -(10n ** 15n), liquidityGross: 10n ** 15n })
  }
  return { sqrtPriceX96: Q96, tick: 0, liquidity: 10n ** 17n, initializedTicks: ticks }
}

function quoteRun(state: PoolChainState, fee: number, amountIn: bigint): (iterations: number) => Promise<number> {
  return async (iterations) => {
    let sink = 0
    for (let i = 0; i < iterations; i++) {
      const result = await simulateExactInputSwap({
        chainId: CHAIN_ID,
        key: keyOf(fee),
        state,
        zeroForOne: true,
        amountIn,
      })
      sink += Number(result.amountOut % 1_000_003n)
    }
    return sink
  }
}

const WIDE_256_STATE = wideState(256)
const WIDE_1024_STATE = wideState(1024)
const WIDE_AMOUNT = 5_000_000_000_000_000n

const scenarios: Scenario[] = [
  {
    name: "quote_no_ticks_fee3000",
    workload: "0 initialized ticks, fee=3000, amountIn=1e18, L=1e18 @ tick 0 (quote-engine.test.ts vector)",
    batch: 200,
    warmup: 2,
    probe: async () => {
      const result = await simulateExactInputSwap({
        chainId: CHAIN_ID,
        key: keyOf(3000),
        state: NO_TICK_STATE,
        zeroForOne: true,
        amountIn: 10n ** 18n,
      })
      assertEqual(result.amountOut, 499_248_873_309_964_947n, "no-ticks amountOut")
      assertEqual(result.crossedTicks, 0, "no-ticks crossedTicks")
      return `amountOut=${result.amountOut} crossed=${result.crossedTicks}`
    },
    run: quoteRun(NO_TICK_STATE, 3000, 10n ** 18n),
  },
  {
    name: "quote_cross1_4ticks_fee0",
    workload: "4 initialized ticks, fee=0, amountIn=8e15 crossing exactly 1 tick (quote-engine.test.ts vector)",
    batch: 200,
    warmup: 2,
    probe: async () => {
      const result = await simulateExactInputSwap({
        chainId: CHAIN_ID,
        key: keyOf(0),
        state: CROSS_STATE,
        zeroForOne: true,
        amountIn: 8_000_000_000_000_000n,
      })
      assertEqual(result.amountOut, 7_898_122_791_610_992n, "cross1 amountOut")
      assertEqual(result.crossedTicks, 1, "cross1 crossedTicks")
      return `amountOut=${result.amountOut} crossed=${result.crossedTicks}`
    },
    run: quoteRun(CROSS_STATE, 0, 8_000_000_000_000_000n),
  },
  {
    name: "quote_wide_256ticks",
    workload: "256 initialized ticks (60-spacing below 0), fee=3000, amountIn=5e15, L0=1e17",
    batch: 100,
    warmup: 2,
    probe: async () => {
      const result = await simulateExactInputSwap({
        chainId: CHAIN_ID,
        key: keyOf(3000),
        state: WIDE_256_STATE,
        zeroForOne: true,
        amountIn: WIDE_AMOUNT,
      })
      if (result.amountOut <= 0n) throw new Error("probe failed (wide256): amountOut must be positive")
      return `amountOut=${result.amountOut} crossed=${result.crossedTicks} tickAfter=${result.tickAfter}`
    },
    run: quoteRun(WIDE_256_STATE, 3000, WIDE_AMOUNT),
  },
  {
    name: "quote_wide_1024ticks",
    workload:
      "1024 initialized ticks (512/side scan cap: chain-state-reader MAX_SCAN_EACH_SIDE=512), fee=3000, amountIn=5e15, L0=1e17; same crossing size as wide_256",
    batch: 100,
    warmup: 2,
    probe: async () => {
      const result = await simulateExactInputSwap({
        chainId: CHAIN_ID,
        key: keyOf(3000),
        state: WIDE_1024_STATE,
        zeroForOne: true,
        amountIn: WIDE_AMOUNT,
      })
      if (result.amountOut <= 0n) throw new Error("probe failed (wide1024): amountOut must be positive")
      return `amountOut=${result.amountOut} crossed=${result.crossedTicks} tickAfter=${result.tickAfter}`
    },
    run: quoteRun(WIDE_1024_STATE, 3000, WIDE_AMOUNT),
  },
  {
    name: "token_validate_10000",
    workload:
      "10,000 valid chainId=1 entries = MAX_TOKENS cap (lib/token-list.ts:27); lowercase addrs pass strict EIP-55",
    batch: 5,
    warmup: 1,
    probe: async () => {
      const tokens = validateTokenList(tokenListAllValid(10_000), CHAIN_ID)
      assertEqual(tokens.length, 10_000, "token_validate_10000 count")
      return `validated=${tokens.length}`
    },
    run: async (iterations) => {
      const doc = tokenListAllValid(10_000)
      let sink = 0
      for (let i = 0; i < iterations; i++) {
        sink += validateTokenList(doc, CHAIN_ID).length
      }
      return sink
    },
  },
  {
    name: "token_validate_mixed_chains_10000",
    workload: "10,000 entries, half chainId=137 (filtered out), half chainId=1; same MAX_TOKENS input size",
    batch: 5,
    warmup: 1,
    probe: async () => {
      const tokens = validateTokenList(tokenListMixedChains(10_000), CHAIN_ID)
      assertEqual(tokens.length, 5_000, "token_validate_mixed count")
      return `validated=${tokens.length}`
    },
    run: async (iterations) => {
      const doc = tokenListMixedChains(10_000)
      let sink = 0
      for (let i = 0; i < iterations; i++) {
        sink += validateTokenList(doc, CHAIN_ID).length
      }
      return sink
    },
  },
  {
    name: "reducer_10k_events_100_positions",
    workload: "10,000 events / 100 tokenIds (position.service default limit=100), shuffled input; increase+collect mix",
    batch: 5,
    warmup: 1,
    probe: async () => {
      const states = reduceV3PositionEvents(reducerEvents())
      assertEqual(states.size, 100, "reducer state count")
      return `states=${states.size}`
    },
    run: async (iterations) => {
      const events = reducerEvents()
      let sink = 0
      for (let i = 0; i < iterations; i++) {
        sink += reduceV3PositionEvents(events).size
      }
      return sink
    },
  },
]

function tokenListAllValid(total: number): unknown {
  const tokens: Record<string, unknown>[] = []
  for (let i = 1; i <= total; i++) {
    tokens.push({
      chainId: CHAIN_ID,
      address: `0x${i.toString(16).padStart(40, "0")}`,
      symbol: `T${i}`,
      name: `Token ${i}`,
      decimals: 18,
      logoURI: `https://example.invalid/${i}.png`,
    })
  }
  return { tokens }
}

/** Alternating chainIds 1/137: 5,000 entries survive the chainId=1 filter. */
function tokenListMixedChains(total: number): unknown {
  const tokens: Record<string, unknown>[] = []
  for (let i = 1; i <= total; i++) {
    tokens.push({
      chainId: i % 2 === 0 ? CHAIN_ID : 137,
      address: `0x${i.toString(16).padStart(40, "0")}`,
      symbol: `T${i}`,
      name: `Token ${i}`,
      decimals: 18,
      logoURI: `https://example.invalid/${i}.png`,
    })
  }
  return { tokens }
}

/** Deterministic PRNG (mulberry32) so the shuffled reducer workload is identical every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function reducerEvents(): readonly V3LiquidityEvent[] {
  const rand = mulberry32(42)
  const events: V3LiquidityEvent[] = []
  const positions = 100
  const perPosition = 100
  for (let p = 0; p < positions; p++) {
    const tokenId = String(1000 + p)
    for (let e = 0; e < perPosition; e++) {
      const isCollect = e % 10 === 9
      events.push({
        protocol: "v3",
        eventType: isCollect ? "collect" : "increase",
        txHash: `0x${(p * perPosition + e).toString(16).padStart(64, "0")}`,
        logIndex: e,
        blockNumber: 1_000_000 + e,
        poolId: null,
        tokenId,
        ownerAddress: "0x0000000000000000000000000000000000000001",
        tickLower: null,
        tickUpper: null,
        liquidityDelta: isCollect ? null : "1000000000000",
        amount0: isCollect ? "500" : "1000",
        amount1: isCollect ? "500" : "1000",
      })
    }
  }
  // Shuffle (Fisher-Yates, seeded): the reducer sorts by (blockNumber, logIndex) internally.
  for (let i = events.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const a = events[i]
    const b = events[j]
    if (a !== undefined && b !== undefined) {
      events[i] = b
      events[j] = a
    }
  }
  return events
}

interface Opts {
  readonly only: string | null
  readonly reps: number
  readonly out: string | null
  readonly check: boolean
}

function parseOpts(argv: readonly string[]): Opts {
  let only: string | null = null
  let reps = 5
  let out: string | null = null
  let check = false
  for (const arg of argv) {
    if (arg.startsWith("--only=")) only = arg.slice("--only=".length)
    else if (arg.startsWith("--reps=")) reps = Number.parseInt(arg.slice("--reps=".length), 10)
    else if (arg.startsWith("--out=")) out = arg.slice("--out=".length)
    else if (arg === "--check") check = true
  }
  return { only, reps: Number.isFinite(reps) && reps > 0 ? reps : 5, out, check }
}

const opts = parseOpts(process.argv.slice(2))
const selected = opts.only === null ? scenarios : scenarios.filter((s) => s.name.includes(opts.only as string))
if (selected.length === 0) {
  console.error(`no scenarios match --only=${opts.only ?? ""}`)
  process.exit(2)
}

const results: ScenarioResult[] = []
for (const scenario of selected) {
  const result = await timeScenario(scenario, opts.reps)
  results.push(result)
  console.log(
    `${result.name.padEnd(36)} median=${result.medianMs.toFixed(2)}ms/batch  min=${result.minMs.toFixed(2)}ms  ` +
      `${result.nsPerOp.toFixed(0)}ns/op  ${result.opsPerSec.toFixed(1)}op/s  batch=${result.batch}  ${result.detail}`,
  )
}

const machine = {
  platform: `${platform()}/${arch()}`,
  cpus: cpus().length,
  cpuModel: cpus()[0]?.model ?? "unknown",
  totalMemGB: (totalmem() / 1024 ** 3).toFixed(1),
  bun: process.versions.bun ?? "n/a",
  node: process.version,
}

if (opts.out !== null) {
  const payload = { generatedAt: new Date().toISOString(), machine, results }
  await writeFile(opts.out, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  console.log(`wrote ${opts.out}`)
}

if (opts.check) {
  const budgetsPath = new URL("./budgets.json", import.meta.url)
  const budgets: Record<string, number> = JSON.parse(await readFile(budgetsPath, "utf8")) as Record<string, number>
  let violations = 0
  for (const result of results) {
    const budget = budgets[result.name]
    if (budget === undefined) {
      console.log(`BUDGET ${result.name}: no budget entry (skipped)`)
      continue
    }
    const ok = result.medianMs <= budget
    if (!ok) violations++
    console.log(
      `BUDGET ${result.name}: median=${result.medianMs.toFixed(2)}ms budget=${budget}ms ${ok ? "OK" : "EXCEEDED"}`,
    )
  }
  if (violations > 0) {
    console.error(`perf budget exceeded: ${violations} scenario(s) over budget`)
    process.exit(1)
  }
}

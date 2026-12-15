/**
 * AetherDEX Chain State Reader — Phase 0 G2
 *
 * Abstracts the on-chain pool-state read behind an Effect service so the V4
 * quote engine's math is unit-testable without an RPC endpoint or deployed
 * contracts. The full indexer lands in Phase 3; until then the live
 * implementation reads a window of initialized ticks around the active price
 * from Uniswap V4's `StateView` contract (getSlot0 + getLiquidity +
 * getTickLiquidity), exactly what the quote engine needs for tick crossings.
 *
 * Contract addresses are deployment config (Phase-0 G5) — read from env,
 * never hardcoded. When `STATE_VIEW_ADDRESS` / `RPC_URL` are unset the
 * unconfigured layer fails with `reason: "not_configured"`. Callers must
 * fail closed on that error: the legacy D1 constant-product approximation
 * (two equal reserves = a silent 1:1 quote, wrong by orders of magnitude
 * on unequal-decimal pairs) may only ever run behind an explicit
 * deployment opt-in (`QUOTE_ENGINE_MODE=legacy`), never as the default
 * fallback for an unconfigured deployment (#360).
 */

import { Token } from "@uniswap/sdk-core"
import { Pool } from "@uniswap/v4-sdk"
import { Context, Effect, Layer } from "effect"
import { createPublicClient, getAddress, http, isAddress } from "viem"
import type { InitializedTick, PoolChainState, PoolKeyParams } from "./quote-engine"

// ─── Service interface ──────────────────────────────────────────────────────

export class OnChainReadError {
  readonly _tag = "OnChainReadError"
  constructor(
    readonly reason:
      | "not_configured"
      | "rpc_error"
      | "rpc_chain_mismatch"
      | "pool_not_initialized"
      | "invalid_pool_key",
    readonly message: string,
  ) {}
}

export interface ChainStateReader {
  readonly getPoolState: (key: PoolKeyParams) => Effect.Effect<PoolChainState, OnChainReadError>
}

export const ChainStateReader = Context.Service<ChainStateReader>("@aetherdex/ChainStateReader")

// ─── StateView ABI (only what we read) ──────────────────────────────────────

const STATE_VIEW_ABI = [
  {
    name: "getSlot0",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "protocolFee", type: "uint24" },
      { name: "lpFee", type: "uint24" },
    ],
  },
  {
    name: "getLiquidity",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [{ name: "liquidity", type: "uint128" }],
  },
  {
    name: "getTickLiquidity",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "poolId", type: "bytes32" },
      { name: "tick", type: "int24" },
    ],
    outputs: [
      { name: "liquidityGross", type: "uint128" },
      { name: "liquidityNet", type: "int128" },
    ],
  },
] as const

// ─── Config ─────────────────────────────────────────────────────────────────

export interface StateViewReaderConfig {
  /** JSON-RPC endpoint URL (env: RPC_URL). */
  readonly rpcUrl: string
  /** Deployed Uniswap V4 StateView address (env: STATE_VIEW_ADDRESS). */
  readonly stateViewAddress: `0x${string}`
  /** Chain id used to derive PoolIds (env: CHAIN_ID). */
  readonly chainId: number
  /**
   * How many tick-spacing steps to scan in EACH direction from the active
   * tick for initialized ticks. Windowed scan until the Phase-3 indexer.
   */
  readonly tickScanEachSide: number
  /**
   * Multicall3 deployment used to batch tick probes into single eth_calls.
   * Defaults to the canonical Multicall3 address; override per deployment.
   */
  readonly multicall3Address?: `0x${string}`
  /** Ticks per batched Multicall3 probe (default 100). */
  readonly tickProbeBatchSize?: number
}

/** Canonical Multicall3 deployment present on virtually every EVM chain. */
const DEFAULT_MULTICALL3_ADDRESS = "0xca11bde05977b3631167028862be2a173976ca11" as `0x${string}`
const DEFAULT_TICK_PROBE_BATCH_SIZE = 100

export interface StateViewClient {
  readonly getChainId: () => Promise<number>
  readonly getBlockNumber: () => Promise<bigint>
  readonly getSlot0: (poolId: `0x${string}`, blockNumber: bigint) => Promise<readonly [bigint, number]>
  readonly getLiquidity: (poolId: `0x${string}`, blockNumber: bigint) => Promise<bigint>
  readonly getTickLiquidity: (
    poolId: `0x${string}`,
    tick: number,
    blockNumber: bigint,
  ) => Promise<readonly [bigint, bigint]>
  /**
   * Optional bulk probe: resolve many ticks in ONE RPC round trip (Multicall3
   * `aggregate3` in the default factory). When absent — or when the bulk call
   * fails (e.g. Multicall3 not deployed on the chain) — the reader falls back
   * to the bounded per-tick probe loop, so injected test doubles that only
   * implement `getTickLiquidity` keep working unchanged.
   */
  readonly getTickLiquidityBatch?: (
    poolId: `0x${string}`,
    ticks: readonly number[],
    blockNumber: bigint,
  ) => Promise<readonly (readonly [bigint, bigint])[]>
}

export type StateViewClientFactory = (config: StateViewReaderConfig) => StateViewClient

// ─── Mock (unit tests) ──────────────────────────────────────────────────────

/**
 * Reader that resolves pool state from an in-memory map keyed by
 * `poolIdOf(key)`. Tests use this to drive exact single-tick / cross-tick cases.
 */
export const mockChainStateReaderLayer = (
  states: ReadonlyMap<string, PoolChainState>,
  keyToId: (key: PoolKeyParams) => string,
): Layer.Layer<ChainStateReader> =>
  Layer.succeed(ChainStateReader, {
    getPoolState: (key) => {
      const state = states.get(keyToId(key))
      if (!state) {
        return Effect.fail(new OnChainReadError("pool_not_initialized", `No mock state for ${keyToId(key)}`))
      }
      return Effect.succeed(state)
    },
  })

/** A reader that always fails `not_configured` — used when env lacks RPC/deployment config. */
export const unconfiguredChainStateReaderLayer: Layer.Layer<ChainStateReader> = Layer.succeed(ChainStateReader, {
  getPoolState: () =>
    Effect.fail(
      new OnChainReadError(
        "not_configured",
        "On-chain reads are not configured (missing STATE_VIEW_ADDRESS / RPC_URL) — refusing to quote from fallback data",
      ),
    ),
})

// ─── Live (viem + StateView) ────────────────────────────────────────────────

/** Deterministic pool id used to key mock state and to query the StateView. */
export function poolIdOf(chainId: number, key: PoolKeyParams): string {
  // Validate + EIP-55-normalize BEFORE the Uniswap `Token` constructor, which throws
  // (or rejects non-checksummed input) on malformed addresses. Callers that run this
  // inside Effect.try map the rejection to OnChainReadError("invalid_pool_key") instead
  // of letting it escape as an uncaught constructor exception.
  if (!isAddress(key.token0)) throw new Error(`token0 is not a valid address: ${key.token0}`)
  if (!isAddress(key.token1)) throw new Error(`token1 is not a valid address: ${key.token1}`)
  const token0 = new Token(chainId, getAddress(key.token0), 18)
  const token1 = new Token(chainId, getAddress(key.token1), 18)
  return Pool.getPoolId(token0, token1, key.fee, key.tickSpacing, key.hooks)
}

const MAX_SCAN_EACH_SIDE = 512

const defaultStateViewClientFactory: StateViewClientFactory = (config) => {
  const client = createPublicClient({ transport: http(config.rpcUrl) })
  return {
    getChainId: () => client.getChainId(),
    getBlockNumber: () => client.getBlockNumber(),
    getSlot0: async (poolId, blockNumber) => {
      const [sqrtPriceX96, tick] = await client.readContract({
        address: config.stateViewAddress,
        abi: STATE_VIEW_ABI,
        functionName: "getSlot0",
        args: [poolId],
        blockNumber,
      })
      return [sqrtPriceX96, Number(tick)]
    },
    getLiquidity: (poolId, blockNumber) =>
      client.readContract({
        address: config.stateViewAddress,
        abi: STATE_VIEW_ABI,
        functionName: "getLiquidity",
        args: [poolId],
        blockNumber,
      }),
    getTickLiquidity: async (poolId, tick, blockNumber) => {
      const result = await client.readContract({
        address: config.stateViewAddress,
        abi: STATE_VIEW_ABI,
        functionName: "getTickLiquidity",
        args: [poolId, tick],
        blockNumber,
      })
      return [result[0], result[1]]
    },
    getTickLiquidityBatch: async (poolId, ticks, blockNumber) => {
      // One eth_call to Multicall3 for the whole chunk instead of one
      // eth_call per tick. allowFailure maps a reverting sub-call to a
      // zero result for that tick (getTickLiquidity does not revert on
      // uninitialized ticks — it returns zeros — so a failure here means
      // the tick carries no liquidity either way).
      const results = await client.multicall({
        allowFailure: true,
        blockNumber,
        multicallAddress: config.multicall3Address ?? DEFAULT_MULTICALL3_ADDRESS,
        contracts: ticks.map((tick) => ({
          address: config.stateViewAddress,
          abi: STATE_VIEW_ABI,
          functionName: "getTickLiquidity" as const,
          args: [poolId, tick] as const,
        })),
      })
      return results.map((r) => (r.status === "success" ? ([r.result[0], r.result[1]] as const) : ([0n, 0n] as const)))
    },
  }
}

export const makeStateViewReaderLayer = (
  config: StateViewReaderConfig,
  clientFactory: StateViewClientFactory = defaultStateViewClientFactory,
): Layer.Layer<ChainStateReader> =>
  Layer.effect(
    ChainStateReader,
    Effect.sync((): ChainStateReader => {
      const client = clientFactory(config)
      const scan = Math.min(Math.max(config.tickScanEachSide, 1), MAX_SCAN_EACH_SIDE)
      const probeBatchSize = Math.max(1, Math.min(config.tickProbeBatchSize ?? DEFAULT_TICK_PROBE_BATCH_SIZE, 500))
      // An RPC endpoint's chain id is immutable for the life of the client, so
      // the mismatch check needs ONE eth_chainId call per reader instead of
      // one per quote. Concurrent first calls may both probe — benign.
      let verifiedChainId: number | null = null
      // Pool state is a pure function of (pool, block): repeated reads within
      // the same block (quote + simulation, retries) reuse the snapshot
      // instead of re-probing every tick. Bounded FIFO; entries go stale
      // only with the block number itself, which is re-fetched per call.
      const MAX_CACHED_SNAPSHOTS = 64
      const snapshotCache = new Map<string, PoolChainState>()

      const getPoolState = (key: PoolKeyParams): Effect.Effect<PoolChainState, OnChainReadError> =>
        Effect.gen(function* () {
          const poolId = (yield* Effect.try({
            try: () => poolIdOf(config.chainId, key),
            catch: (e) =>
              new OnChainReadError(
                "invalid_pool_key",
                `Invalid pool key: ${e instanceof Error ? e.message : String(e)}`,
              ),
          })) as `0x${string}`

          // 1. Pin every StateView read to one verified chain and block.
          //    Chain verification is memoized (see above); the block number is
          //    still fetched per call so every read pins to a fresh block.
          const rpcChainId =
            verifiedChainId ??
            (yield* Effect.tryPromise({
              try: () => client.getChainId(),
              catch: (e) =>
                new OnChainReadError("rpc_error", `RPC snapshot failed: ${e instanceof Error ? e.message : String(e)}`),
            }))
          if (rpcChainId !== config.chainId) {
            return yield* Effect.fail(
              new OnChainReadError(
                "rpc_chain_mismatch",
                `RPC chain ${rpcChainId} does not match configured chain ${config.chainId}`,
              ),
            )
          }
          verifiedChainId = rpcChainId

          const blockNumber = yield* Effect.tryPromise({
            try: () => client.getBlockNumber(),
            catch: (e) =>
              new OnChainReadError("rpc_error", `RPC snapshot failed: ${e instanceof Error ? e.message : String(e)}`),
          })

          const cacheKey = `${poolId}:${blockNumber}`
          const cached = snapshotCache.get(cacheKey)
          if (cached) return cached

          const [slot0, liquidity] = yield* Effect.tryPromise({
            try: () => Promise.all([client.getSlot0(poolId, blockNumber), client.getLiquidity(poolId, blockNumber)]),
            catch: (e) =>
              new OnChainReadError("rpc_error", `StateView read failed: ${e instanceof Error ? e.message : String(e)}`),
          })

          const sqrtPriceX96 = slot0[0]
          const tick = Number(slot0[1])
          if (sqrtPriceX96 === 0n) {
            return yield* Effect.fail(new OnChainReadError("pool_not_initialized", `Pool ${poolId} is not initialized`))
          }

          // 2. Initialized-tick window around the active tick (Phase-3 indexer replaces this scan).
          //    Anchored to tick-spacing BOUNDARIES: initialized ticks are always multiples of
          //    tickSpacing, but the active tick usually is NOT — scanning `tick ± k·spacing`
          //    would probe invalid ticks (same remainder as `tick`) and miss every crossing.
          //    Anchor to the boundary at/below the active tick and include it.
          const spacing = key.tickSpacing
          const anchor = Math.floor(tick / spacing) * spacing
          const candidates: number[] = [anchor]
          for (let k = 1; k <= scan; k += 1) {
            candidates.push(anchor - k * spacing)
            candidates.push(anchor + k * spacing)
          }

          // Windowed tick probes (Phase-3 indexer replaces this scan). Preferred
          // path batches probes through Multicall3 — one eth_call per chunk of
          // `probeBatchSize` ticks, a bounded number in flight — instead of one
          // eth_call per candidate tick (1025 at the max scan). If the batch
          // surface is absent or fails (Multicall3 undeployed), fall back to the
          // bounded per-tick loop: concurrency capped at 20 so a 1025-candidate
          // scan cannot trip public RPC rate limits all at once.
          let tickResults: (readonly [bigint, bigint])[] | null = null
          if (client.getTickLiquidityBatch) {
            const batch = client.getTickLiquidityBatch
            const chunks: number[][] = []
            for (let i = 0; i < candidates.length; i += probeBatchSize) {
              chunks.push(candidates.slice(i, i + probeBatchSize))
            }
            const batched = yield* Effect.result(
              Effect.forEach(
                chunks,
                (chunk) =>
                  Effect.tryPromise({
                    try: () => batch(poolId, chunk, blockNumber),
                    catch: (e) => new OnChainReadError("rpc_error", String(e)),
                  }),
                { concurrency: 8 },
              ),
            )
            if (batched._tag === "Success") {
              tickResults = batched.success.flat()
            }
          }
          if (tickResults === null) {
            const TICK_SCAN_CONCURRENCY = 20
            tickResults = []
            for (let i = 0; i < candidates.length; i += TICK_SCAN_CONCURRENCY) {
              const chunk = candidates.slice(i, i + TICK_SCAN_CONCURRENCY)
              const chunkResults = yield* Effect.tryPromise({
                try: () => Promise.all(chunk.map((t) => client.getTickLiquidity(poolId, t, blockNumber))),
                catch: (e) =>
                  new OnChainReadError("rpc_error", `Tick scan failed: ${e instanceof Error ? e.message : String(e)}`),
              })
              tickResults.push(...chunkResults)
            }
          }

          const initializedTicks: InitializedTick[] = candidates
            .map((t, i) => {
              const result = tickResults[i]
              return { tick: t, liquidityGross: result?.[0] ?? 0n, liquidityNet: result?.[1] ?? 0n }
            })
            .filter((t) => t.liquidityNet !== 0n)
            .sort((a, b) => a.tick - b.tick)

          // The exact tick range this snapshot verified. Simulations that exit it are
          // rejected by the quote engine (ticks outside are unverified, not "uninitialized").
          const verifiedTickWindow: readonly [number, number] = [anchor - scan * spacing, anchor + scan * spacing]

          const snapshot: PoolChainState = { sqrtPriceX96, tick, liquidity, initializedTicks, verifiedTickWindow }
          snapshotCache.set(cacheKey, snapshot)
          if (snapshotCache.size > MAX_CACHED_SNAPSHOTS) {
            const oldest = snapshotCache.keys().next().value
            if (oldest !== undefined) snapshotCache.delete(oldest)
          }
          return snapshot
        })

      return { getPoolState }
    }),
  )

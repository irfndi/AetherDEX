import { Context, Data, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { createPublicClient, http, type PublicClient } from "viem"
import {
  getPoolById,
  insertLiquidityEvent,
  insertPoolObservations,
  type RecordSwapInput,
  recordSwap,
  setIndexerCursor,
  upsertPool,
  upsertUser,
} from "../db/queries"
import type { LiquidityEvent, Pool, PoolObservation } from "../db/schema"
import {
  loadReceiptGas,
  parseV3PoolSwapLog,
  parseV4PoolManagerLog,
  type ReceiptGas,
  toRawLog,
  type V3PoolSwapEvent,
  type V4PoolManagerEvent,
  type V4SwapEvent,
} from "./indexer-events"
import type { RawLog, V3LiquidityEvent } from "./v3-liquidity-events"
import { parseV3LiquidityLog } from "./v3-liquidity-events"

export class IndexerError extends Data.TaggedError("IndexerError")<{
  readonly reason: string
  readonly chainId: number
}> {}

export type IndexerSource = "v3_position_manager" | "v3_pool" | "v4_pool_manager"

export interface IndexerCursor {
  readonly chainId: number
  readonly source: IndexerSource
  readonly nextBlock: bigint
  readonly updatedAt: number
}

export interface IndexerChainConfig {
  readonly chainId: number
  readonly rpcUrl: string
  readonly batchSize?: number
  readonly contracts: {
    readonly v3PositionManager?: `0x${string}`
    readonly v3Pools?: readonly `0x${string}`[]
    readonly v4PoolManager?: `0x${string}`
  }
  readonly genesisBlock?: bigint
  /**
   * Optional override for the viem PublicClient. Production builds the default
   * HTTP client from `rpcUrl`; tests inject a deterministic fake.
   */
  readonly clientFactory?: (rpcUrl: string) => PublicClient
}

export interface IndexResult {
  readonly source: IndexerSource
  readonly fromBlock: bigint
  readonly toBlock: bigint
  readonly eventsProcessed: number
  readonly cursorAdvanced: boolean
}

export interface IndexerService {
  readonly indexBatch: (chainId: number, source: IndexerSource) => Effect.Effect<IndexResult, IndexerError>
  readonly indexChain: (chainId: number) => Effect.Effect<readonly IndexResult[], IndexerError>
  /** Backfill a fixed [fromBlock, toBlock] range; never advances the global cursor. */
  readonly indexRange: (
    chainId: number,
    source: IndexerSource,
    fromBlock: bigint,
    toBlock: bigint,
  ) => Effect.Effect<IndexResult, IndexerError>
  readonly getCursor: (chainId: number, source: IndexerSource) => Effect.Effect<IndexerCursor | null, IndexerError>
}

export const IndexerService = Context.Service<IndexerService>("@aetherdex/IndexerService")

const defaultClientFactory = (rpcUrl: string): PublicClient => createPublicClient({ transport: http(rpcUrl) })

/** A decoded event that maps to one or more idempotent D1 writes. */
type ParsedIndexerEvent =
  | { readonly kind: "v3"; readonly event: V3LiquidityEvent; readonly block: number }
  | { readonly kind: "v3_swap"; readonly event: V3PoolSwapEvent; readonly block: number }
  | { readonly kind: "v4"; readonly event: V4PoolManagerEvent; readonly block: number }

const makeIndexerService = (chains: readonly IndexerChainConfig[]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const clients = new Map<number, PublicClient>()
    const configByChain = new Map<number, IndexerChainConfig>()

    for (const chain of chains) {
      const factory = chain.clientFactory ?? defaultClientFactory
      clients.set(chain.chainId, factory(chain.rpcUrl))
      configByChain.set(chain.chainId, chain)
    }

    const getClient = (chainId: number): Effect.Effect<PublicClient, IndexerError> => {
      const client = clients.get(chainId)
      if (!client) {
        return Effect.fail(new IndexerError({ reason: `No RPC configured for chain ${chainId}`, chainId }))
      }
      return Effect.succeed(client)
    }

    const getCursor = (chainId: number, source: IndexerSource) =>
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT chain_id, indexer, next_block, updated_at
          FROM indexer_cursors
          WHERE chain_id = ${chainId} AND indexer = ${source}
        `
        if (rows.length === 0) return null
        const row = rows[0] as Record<string, unknown>
        return {
          chainId: Number(row.chain_id),
          source: String(row.indexer) as IndexerSource,
          nextBlock: BigInt(row.next_block as string),
          updatedAt: Number(row.updated_at),
        } satisfies IndexerCursor
      }).pipe(Effect.mapError((e) => new IndexerError({ reason: `Cursor read failed: ${String(e)}`, chainId })))

    const saveCursor = (chainId: number, source: IndexerSource, nextBlock: bigint) =>
      setIndexerCursor(chainId, source, nextBlock).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((e) => new IndexerError({ reason: `Cursor write failed: ${String(e)}`, chainId })),
      )

    const sourceAddresses = (config: IndexerChainConfig, source: IndexerSource): `0x${string}`[] => {
      switch (source) {
        case "v3_position_manager":
          return config.contracts.v3PositionManager ? [config.contracts.v3PositionManager] : []
        case "v3_pool":
          return [...(config.contracts.v3Pools ?? [])]
        case "v4_pool_manager":
          return config.contracts.v4PoolManager ? [config.contracts.v4PoolManager] : []
      }
    }

    const resolveStartBlock = (chainId: number, source: IndexerSource, head: bigint) =>
      Effect.gen(function* () {
        const cursor = yield* getCursor(chainId, source)
        if (cursor) return cursor.nextBlock
        const config = configByChain.get(chainId)
        if (config?.genesisBlock !== undefined) return config.genesisBlock
        return head > 10_000n ? head - 10_000n : 0n
      })

    /** Parse a raw log for the given source, or `null` when it is not relevant. */
    const parseForSource = (
      config: IndexerChainConfig,
      source: IndexerSource,
      raw: RawLog,
    ): ParsedIndexerEvent | null => {
      const block = Number(raw.blockNumber)
      switch (source) {
        case "v3_position_manager": {
          const event = parseV3LiquidityLog(raw, { positionManager: config.contracts.v3PositionManager })
          return event ? { kind: "v3", event, block } : null
        }
        case "v3_pool": {
          // The indexer config carries addresses only, so the (chain-unique) pool
          // address doubles as the identifying poolId.
          const event = parseV3LiquidityLog(raw, {
            poolAddress: raw.address,
            poolId: raw.address.toLowerCase(),
          })
          if (event) return { kind: "v3", event, block }
          // Pool Swap events carry the tick/liquidity series profitability
          // retention needs (0012); they are not liquidity events.
          const swap = parseV3PoolSwapLog(raw)
          return swap ? { kind: "v3_swap", event: swap, block } : null
        }
        case "v4_pool_manager": {
          const event = parseV4PoolManagerLog(raw)
          return event ? { kind: "v4", event, block } : null
        }
      }
    }

    /** blockNumber -> unix seconds, fetched once per block per batch, in parallel. */
    const loadTimestamps = (chainId: number, client: PublicClient, blocks: readonly number[]) =>
      Effect.gen(function* () {
        // Bounded concurrency: a 2000-block batch must not serialize 2000 RPC
        // round-trips, but unbounded parallelism would hammer the RPC provider.
        const fetched = yield* Effect.forEach(
          blocks,
          (blockNumber) =>
            Effect.tryPromise({
              try: () => client.getBlock({ blockNumber: BigInt(blockNumber) }),
              catch: (e) => new IndexerError({ reason: `RPC getBlock: ${String(e)}`, chainId }),
            }).pipe(Effect.map((block) => [blockNumber, Number(block.timestamp)] as const)),
          { concurrency: 16 },
        )
        return new Map(fetched)
      })

    type PoolUpsertInput = Omit<Pool, "createdAt" | "updatedAt">
    type LiquidityInsertInput = Omit<LiquidityEvent, "id" | "createdAt">

    const v3LiquidityInsert = (
      chainId: number,
      event: V3LiquidityEvent,
      blockTimestamp: number,
      gas: ReceiptGas | undefined,
    ): LiquidityInsertInput => ({
      chainId,
      protocol: event.protocol,
      eventType: event.eventType,
      txHash: event.txHash,
      logIndex: event.logIndex,
      blockNumber: event.blockNumber,
      blockTimestamp,
      poolId: event.poolId,
      tokenId: event.tokenId,
      ownerAddress: event.ownerAddress,
      tickLower: event.tickLower,
      tickUpper: event.tickUpper,
      liquidityDelta: event.liquidityDelta,
      amount0: event.amount0,
      amount1: event.amount1,
      gasUsed: gas?.gasUsed ?? null,
      gasPrice: gas?.gasPrice ?? null,
      gasCostWei: gas?.gasCostWei ?? null,
    })

    const swapSides = (event: V4SwapEvent, pool: Pool | null) => {
      // amount0 > 0 => currency0 flows INTO the pool: trader spends currency0.
      if (event.amount0 > 0n) {
        return {
          tokenIn: pool?.token0Address ?? null,
          tokenOut: pool?.token1Address ?? null,
          amountIn: event.amount0.toString(),
          amountOut: (-event.amount1).toString(),
        }
      }
      if (event.amount0 < 0n) {
        return {
          tokenIn: pool?.token1Address ?? null,
          tokenOut: pool?.token0Address ?? null,
          amountIn: event.amount1.toString(),
          amountOut: (-event.amount0).toString(),
        }
      }
      return { tokenIn: null, tokenOut: null, amountIn: null, amountOut: null }
    }

    /**
     * Decode every relevant log in the batch and write it to D1 using the
     * conflict-guarded queries (ON CONFLICT ... DO NOTHING / DO UPDATE), so a
     * batch that overlaps a previously indexed range never duplicates rows.
     *
     * Writes are planned in log order, then executed in two phases:
     * 1. Resolve in memory — pool rows are SELECTed once per distinct pool
     *    (pools initialized in this batch synthesize their row), pool upserts
     *    coalesce to the LAST state per pool, user upserts dedupe per sender.
     *    A swap-heavy batch therefore costs ~1 pool SELECT + 1 pool upsert +
     *    1 user upsert per sender + 1 insert per swap, instead of 4 statements
     *    per swap (SELECT + pool upsert + user upsert + insert). Nothing is
     *    written in this phase, so an unknown-pool swap fails the batch before
     *    any row lands.
     * 2. Execute with bounded concurrency: pools + users first (FK targets),
     *    then swap/liquidity rows — all independent, all idempotent, so a
     *    failure leaves the cursor unadvanced and the retry converges.
     */
    const persistBatch = (
      chainId: number,
      source: IndexerSource,
      config: IndexerChainConfig,
      logs: readonly RawLog[],
    ) =>
      Effect.gen(function* () {
        const parsed: ParsedIndexerEvent[] = []
        for (const raw of logs) {
          const item = parseForSource(config, source, raw)
          if (item) parsed.push(item)
        }
        if (parsed.length === 0) return 0

        const uniqueBlocks = [...new Set(parsed.map((item) => item.block))]
        const client = yield* getClient(chainId)
        const timestampByBlock = yield* loadTimestamps(chainId, client, uniqueBlocks)
        // Best-effort receipt gas per unique tx (0012): deduped across every
        // event in the batch; unavailable receipts leave NULL columns.
        const gasByTxHash = yield* Effect.tryPromise({
          try: () =>
            loadReceiptGas(
              client,
              parsed.map((item) => item.event.txHash),
            ),
          catch: () => new IndexerError({ reason: "RPC getTransactionReceipt failed", chainId }),
        }).pipe(Effect.catch(() => Effect.succeed(new Map<string, ReceiptGas>())))

        const poolById = new Map<string, Pool | null>()
        const pendingPools = new Map<string, PoolUpsertInput>()
        const pendingUsers = new Set<string>()
        const swaps: RecordSwapInput[] = []
        const liquidityInserts: LiquidityInsertInput[] = []
        const observations: PoolObservation[] = []

        for (const item of parsed) {
          const blockTimestamp = timestampByBlock.get(item.block) ?? 0
          if (item.kind === "v3") {
            liquidityInserts.push(
              v3LiquidityInsert(chainId, item.event, blockTimestamp, gasByTxHash.get(item.event.txHash)),
            )
            continue
          }
          if (item.kind === "v3_swap") {
            // Observation only: v3 pool addresses have no pools row, so a
            // transactions row would reference a missing FK target. The tick
            // series (with signed amounts) is what profitability needs.
            observations.push({
              chainId,
              protocol: "v3",
              poolId: item.event.poolId,
              blockNumber: item.event.blockNumber,
              blockTimestamp,
              logIndex: item.event.logIndex,
              txHash: item.event.txHash,
              sourceEvent: "swap",
              tick: item.event.tick,
              sqrtPriceX96: item.event.sqrtPriceX96,
              liquidity: item.event.liquidity,
              fee: null,
              amount0: item.event.amount0.toString(),
              amount1: item.event.amount1.toString(),
            })
            continue
          }
          const event = item.event
          switch (event.kind) {
            case "initialize": {
              const input: PoolUpsertInput = {
                chainId,
                poolId: event.poolId,
                token0Address: event.currency0,
                token1Address: event.currency1,
                fee: event.fee,
                tickSpacing: event.tickSpacing,
                hookAddress: event.hooks,
                sqrtPriceX96: event.sqrtPriceX96,
                currentTick: event.tick,
                liquidity: "0",
                tvlUsd: 0,
                volume24hUsd: 0,
                fees24hUsd: 0,
                isActive: true,
              }
              pendingPools.set(event.poolId, input)
              poolById.set(event.poolId, { ...input, createdAt: 0, updatedAt: 0 })
              observations.push({
                chainId,
                protocol: "v4",
                poolId: event.poolId,
                blockNumber: event.blockNumber,
                blockTimestamp,
                logIndex: event.logIndex,
                txHash: event.txHash,
                sourceEvent: "initialize",
                tick: event.tick,
                sqrtPriceX96: event.sqrtPriceX96,
                liquidity: "0",
                fee: event.fee,
                amount0: null,
                amount1: null,
              })
              break
            }
            case "swap": {
              let pool = poolById.get(event.poolId)
              if (pool === undefined) {
                pool = yield* getPoolById(event.poolId, chainId)
                poolById.set(event.poolId, pool)
              }
              if (pool === null) {
                // The pool row only exists if its Initialize was indexed. A missing row
                // means the Initialize predates this index window; the Swap event carries
                // no currency addresses, so the pool cannot be reconstructed and silently
                // persisting poolId = null records unlinkable, unrecoverable rows (a
                // later backfill cannot repair them because the swaps are conflict-guarded
                // once written). Fail loudly so the operator backfills the deployment
                // range (indexRange / genesisBlock) and the cursor stays put to retry.
                return yield* Effect.fail(
                  new IndexerError({
                    reason: `Swap references unknown pool ${event.poolId} (its Initialize predates the index window) — set genesisBlock before pool deployment or indexRange the deployment block range so the pool row exists before swaps are recorded`,
                    chainId,
                  }),
                )
              }
              pendingPools.set(event.poolId, {
                chainId: pool.chainId,
                poolId: pool.poolId,
                token0Address: pool.token0Address,
                token1Address: pool.token1Address,
                fee: pool.fee,
                tickSpacing: pool.tickSpacing,
                hookAddress: pool.hookAddress,
                sqrtPriceX96: event.sqrtPriceX96,
                currentTick: event.tick,
                liquidity: event.liquidity,
                tvlUsd: pool.tvlUsd,
                volume24hUsd: pool.volume24hUsd,
                fees24hUsd: pool.fees24hUsd,
                isActive: pool.isActive,
              })
              // D1 enforces FKs: the swap's user must exist, and pool_id may only
              // reference a persisted pool (a swap indexed before its Initialize).
              pendingUsers.add(event.sender)
              observations.push({
                chainId,
                protocol: "v4",
                poolId: event.poolId,
                blockNumber: event.blockNumber,
                blockTimestamp,
                logIndex: event.logIndex,
                txHash: event.txHash,
                sourceEvent: "swap",
                tick: event.tick,
                sqrtPriceX96: event.sqrtPriceX96,
                liquidity: event.liquidity,
                fee: event.fee,
                amount0: event.amount0.toString(),
                amount1: event.amount1.toString(),
              })
              const swapGas = gasByTxHash.get(event.txHash)
              swaps.push({
                chainId,
                txHash: event.txHash,
                userAddress: event.sender,
                poolId: event.poolId,
                ...swapSides(event, pool),
                amountUsd: null,
                blockNumber: event.blockNumber,
                blockTimestamp,
                gasUsed: swapGas?.gasUsed ?? null,
                gasPrice: swapGas?.gasPrice ?? null,
                gasCostWei: swapGas?.gasCostWei ?? null,
              })
              break
            }
            case "modify_liquidity": {
              const mlGas = gasByTxHash.get(event.txHash)
              liquidityInserts.push({
                chainId,
                protocol: "v4",
                eventType: event.liquidityDelta >= 0n ? "increase" : "decrease",
                txHash: event.txHash,
                logIndex: event.logIndex,
                blockNumber: event.blockNumber,
                blockTimestamp,
                poolId: event.poolId,
                tokenId: null,
                ownerAddress: event.sender,
                tickLower: event.tickLower,
                tickUpper: event.tickUpper,
                liquidityDelta: event.liquidityDelta.toString(),
                // The v4 ModifyLiquidity event carries no token amounts and
                // no fees paid — left NULL, never estimated (see migration 0012).
                amount0: null,
                amount1: null,
                gasUsed: mlGas?.gasUsed ?? null,
                gasPrice: mlGas?.gasPrice ?? null,
                gasCostWei: mlGas?.gasCostWei ?? null,
              })
              break
            }
            case "donate": {
              const donateGas = gasByTxHash.get(event.txHash)
              liquidityInserts.push({
                chainId,
                protocol: "v4",
                eventType: "donate",
                txHash: event.txHash,
                logIndex: event.logIndex,
                blockNumber: event.blockNumber,
                blockTimestamp,
                poolId: event.poolId,
                tokenId: null,
                ownerAddress: event.sender,
                tickLower: null,
                tickUpper: null,
                liquidityDelta: null,
                amount0: event.amount0.toString(),
                amount1: event.amount1.toString(),
                gasUsed: donateGas?.gasUsed ?? null,
                gasPrice: donateGas?.gasPrice ?? null,
                gasCostWei: donateGas?.gasCostWei ?? null,
              })
              break
            }
          }
        }

        yield* Effect.forEach([...pendingPools.values()], (pool) => upsertPool(pool), {
          concurrency: 8,
          discard: true,
        })
        yield* Effect.forEach([...pendingUsers], (address) => upsertUser(address), {
          concurrency: 8,
          discard: true,
        })
        yield* Effect.forEach(swaps, (swap) => recordSwap(swap), { concurrency: 8, discard: true })
        yield* Effect.forEach(liquidityInserts, (insert) => insertLiquidityEvent(insert), {
          concurrency: 8,
          discard: true,
        })
        // Batched multi-row insert (6 rows/statement, D1's 100-parameter
        // limit) keeps swap-heavy batches near the statement budget; rows
        // are FK-free (v3 keyed by address).
        yield* insertPoolObservations(observations)
        return parsed.length
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((e) => new IndexerError({ reason: `Persist failed: ${String(e)}`, chainId })),
      )

    /** Fetch + decode + idempotently persist one block range; no cursor writes. */
    const indexWindow = (
      chainId: number,
      source: IndexerSource,
      config: IndexerChainConfig,
      fromBlock: bigint,
      toBlock: bigint,
    ) =>
      Effect.gen(function* () {
        const client = yield* getClient(chainId)
        const addresses = sourceAddresses(config, source)
        const fetched =
          addresses.length > 0
            ? yield* Effect.tryPromise({
                try: () => client.getLogs({ address: addresses, fromBlock, toBlock }),
                catch: (e) => new IndexerError({ reason: `RPC getLogs: ${String(e)}`, chainId }),
              })
            : []

        const logs: RawLog[] = []
        for (const log of fetched) {
          const raw = toRawLog(log)
          if (raw) logs.push(raw)
        }

        return yield* persistBatch(chainId, source, config, logs)
      })

    const indexBatch = (chainId: number, source: IndexerSource): Effect.Effect<IndexResult, IndexerError> =>
      Effect.gen(function* () {
        const config = configByChain.get(chainId)
        if (!config) {
          return yield* Effect.fail(new IndexerError({ reason: `No config for chain ${chainId}`, chainId }))
        }

        const client = yield* getClient(chainId)
        const head = yield* Effect.tryPromise({
          try: () => client.getBlockNumber(),
          catch: (e) => new IndexerError({ reason: `RPC getBlockNumber: ${String(e)}`, chainId }),
        })

        const fromBlock = yield* resolveStartBlock(chainId, source, head)
        const batchSize = BigInt(config.batchSize ?? 2000)
        const toBlock = fromBlock + batchSize > head ? head : fromBlock + batchSize

        if (fromBlock > head) {
          return { source, fromBlock, toBlock: head, eventsProcessed: 0, cursorAdvanced: false }
        }

        // Persist BEFORE advancing the cursor so a persist failure leaves the
        // range to be retried instead of silently skipped.
        const eventsProcessed = yield* indexWindow(chainId, source, config, fromBlock, toBlock)
        yield* saveCursor(chainId, source, toBlock + 1n)

        return { source, fromBlock, toBlock, eventsProcessed, cursorAdvanced: true }
      })

    const indexRange = (
      chainId: number,
      source: IndexerSource,
      fromBlock: bigint,
      toBlock: bigint,
    ): Effect.Effect<IndexResult, IndexerError> =>
      Effect.gen(function* () {
        if (toBlock < fromBlock) {
          return yield* Effect.fail(
            new IndexerError({ reason: `Invalid range ${fromBlock}..${toBlock} (toBlock < fromBlock)`, chainId }),
          )
        }
        const config = configByChain.get(chainId)
        if (!config) {
          return yield* Effect.fail(new IndexerError({ reason: `No config for chain ${chainId}`, chainId }))
        }

        const eventsProcessed = yield* indexWindow(chainId, source, config, fromBlock, toBlock)
        // Backfill deliberately leaves the global cursor untouched: the live
        // tick (indexBatch) owns cursor advancement.
        return { source, fromBlock, toBlock, eventsProcessed, cursorAdvanced: false }
      })

    const indexChain = (chainId: number) =>
      // Sources are independent (own cursor + contract set): run their RPC
      // scans and D1 writes concurrently instead of serializing three ticks.
      // Per-source cursors keep a partial failure retry-safe exactly as before.
      Effect.gen(function* () {
        const sources: readonly IndexerSource[] = ["v3_position_manager", "v3_pool", "v4_pool_manager"]
        const results = yield* Effect.all(
          sources.map((source) => indexBatch(chainId, source)),
          { concurrency: sources.length },
        )
        return [...results] as readonly IndexResult[]
      })

    return { indexBatch, indexChain, indexRange, getCursor }
  })

export const IndexerServiceLive = (chains: readonly IndexerChainConfig[]) =>
  Layer.effect(IndexerService, makeIndexerService(chains))

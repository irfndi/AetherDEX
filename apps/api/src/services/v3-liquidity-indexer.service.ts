import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { createPublicClient, http, type PublicClient } from "viem"
import { insertLiquidityEvent } from "../db/queries"
import { loadReceiptGas, type ReceiptGas } from "./indexer-events"
import type { RawLog } from "./v3-liquidity-events"
import { parseV3LiquidityLog } from "./v3-liquidity-events"

export type V3PoolIndexConfig = {
  readonly address: `0x${string}`
  readonly poolId: string
}

export type V3LiquidityIndexerConfig = {
  readonly chainId: number
  readonly rpcUrl: string
  readonly positionManager: `0x${string}`
  readonly pools: readonly V3PoolIndexConfig[]
  /**
   * Optional override for the viem PublicClient (mirrors IndexerChainConfig).
   * Production builds the default HTTP client from `rpcUrl`; tests inject a fake.
   */
  readonly clientFactory?: (rpcUrl: string) => PublicClient
}

export class V3LiquidityIndexerError {
  readonly _tag = "V3LiquidityIndexerError"
  constructor(readonly message: string) {}
}

export function assertIndexerChainId(configuredChainId: number, rpcChainId: number): void {
  if (rpcChainId !== configuredChainId) {
    throw new V3LiquidityIndexerError(`RPC chain ${rpcChainId} does not match configured chain ${configuredChainId}`)
  }
}

export interface V3LiquidityIndexer {
  readonly indexRange: (fromBlock: bigint, toBlock: bigint) => Effect.Effect<number, V3LiquidityIndexerError>
  readonly latestBlock: Effect.Effect<bigint, V3LiquidityIndexerError>
}

export const V3LiquidityIndexer = Context.Service<V3LiquidityIndexer>("@aetherdex/V3LiquidityIndexer")

const makeV3LiquidityIndexer = (config: V3LiquidityIndexerConfig) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const client = (config.clientFactory ?? ((url: string) => createPublicClient({ transport: http(url) })))(
      config.rpcUrl,
    )

    // eth_chainId round trip once per service instance instead of once per
    // latestBlock/indexRange call (the cron tick calls both): the chain an
    // endpoint serves cannot change under a live client.
    let chainVerified = false
    const verifyRpcChain = Effect.gen(function* () {
      if (chainVerified) return
      const rpcChainId = yield* Effect.tryPromise({
        try: () => client.getChainId(),
        catch: (error) =>
          new V3LiquidityIndexerError(
            `Unable to read the v3 RPC chain: ${error instanceof Error ? error.message : String(error)}`,
          ),
      })
      yield* Effect.try({
        try: () => assertIndexerChainId(config.chainId, rpcChainId),
        catch: (error) =>
          error instanceof V3LiquidityIndexerError ? error : new V3LiquidityIndexerError(String(error)),
      })
      chainVerified = true
    })

    const latestBlock = Effect.gen(function* () {
      yield* verifyRpcChain
      return yield* Effect.tryPromise({
        try: () => client.getBlockNumber(),
        catch: (error) =>
          new V3LiquidityIndexerError(
            `Unable to read the latest v3 block: ${error instanceof Error ? error.message : String(error)}`,
          ),
      })
    })

    const indexRange = (fromBlock: bigint, toBlock: bigint) =>
      Effect.gen(function* () {
        yield* verifyRpcChain
        if (fromBlock < 0n || toBlock < fromBlock) {
          return yield* Effect.fail(new V3LiquidityIndexerError("Invalid v3 indexer block range"))
        }
        const logs = yield* Effect.tryPromise({
          try: async () => {
            const addresses = [config.positionManager, ...config.pools.map((pool) => pool.address)]
            return Promise.all(addresses.map((address) => client.getLogs({ address, fromBlock, toBlock })))
          },
          catch: (error) =>
            new V3LiquidityIndexerError(
              `Unable to read v3 logs: ${error instanceof Error ? error.message : String(error)}`,
            ),
        })
        const poolByAddress = new Map(config.pools.map((pool) => [pool.address.toLowerCase(), pool]))
        const parsed = logs.flatMap((addressLogs) =>
          addressLogs.flatMap((log) => {
            const raw = toRawLog(log)
            if (!raw) return []
            const pool = poolByAddress.get(raw.address.toLowerCase())
            const event = parseV3LiquidityLog(raw, {
              positionManager: config.positionManager,
              poolAddress: pool?.address,
              poolId: pool?.poolId,
            })
            return event ? [{ event, blockNumber: raw.blockNumber }] : []
          }),
        )
        const timestampByBlock = new Map<bigint, number>()
        const uniqueBlocks = [...new Set(parsed.map((item) => item.blockNumber))]
        // One getBlock per unique block, fetched concurrently with a bounded
        // limit instead of a serial round-trip per block (rate-limit safe).
        const timestamps = yield* Effect.all(
          uniqueBlocks.map((blockNumber) =>
            Effect.tryPromise({
              try: () => client.getBlock({ blockNumber }),
              catch: (error) =>
                new V3LiquidityIndexerError(
                  `Unable to read block timestamp: ${error instanceof Error ? error.message : String(error)}`,
                ),
            }),
          ),
          { concurrency: 20 },
        )
        for (let i = 0; i < uniqueBlocks.length; i += 1) {
          timestampByBlock.set(uniqueBlocks[i], Number(timestamps[i].timestamp))
        }
        // Best-effort receipt gas per unique tx (0012); failures leave NULLs.
        const gasByTxHash: ReadonlyMap<string, ReceiptGas> = yield* Effect.tryPromise({
          try: () =>
            loadReceiptGas(
              client,
              parsed.map((item) => item.event.txHash),
            ),
          catch: (error) =>
            new V3LiquidityIndexerError(
              `Unable to read v3 receipts: ${error instanceof Error ? error.message : String(error)}`,
            ),
        }).pipe(Effect.catch(() => Effect.succeed(new Map<string, ReceiptGas>())))
        // Idempotent inserts (ON CONFLICT DO NOTHING) are independent of each
        // other — persist with bounded concurrency instead of one sequential
        // D1 round trip per event.
        yield* Effect.forEach(
          parsed,
          (item) => {
            const event = item.event
            const gas = gasByTxHash.get(event.txHash)
            return insertLiquidityEvent({
              chainId: config.chainId,
              protocol: event.protocol,
              eventType: event.eventType,
              txHash: event.txHash,
              logIndex: event.logIndex,
              blockNumber: event.blockNumber,
              blockTimestamp: timestampByBlock.get(item.blockNumber) ?? 0,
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
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
          },
          { concurrency: 8, discard: true },
        )
        return parsed.length
      }).pipe(
        Effect.catch((error) =>
          error instanceof V3LiquidityIndexerError
            ? Effect.fail(error)
            : Effect.fail(new V3LiquidityIndexerError(String(error))),
        ),
      )

    return { indexRange, latestBlock }
  })

export const V3LiquidityIndexerLive = (config: V3LiquidityIndexerConfig) =>
  Layer.effect(V3LiquidityIndexer, makeV3LiquidityIndexer(config))

function toRawLog(log: {
  readonly address: `0x${string}`
  readonly data: `0x${string}`
  readonly topics: readonly `0x${string}`[]
  readonly transactionHash: `0x${string}` | null
  readonly logIndex: bigint | number | null
  readonly blockNumber: bigint | number | null
}): (RawLog & { readonly blockNumber: bigint }) | null {
  if (log.transactionHash === null || log.logIndex === null || log.blockNumber === null) return null
  return {
    address: log.address,
    data: log.data,
    topics: log.topics,
    transactionHash: log.transactionHash,
    logIndex: BigInt(log.logIndex),
    blockNumber: BigInt(log.blockNumber),
  }
}

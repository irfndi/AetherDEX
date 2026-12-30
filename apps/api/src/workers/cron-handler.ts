import { Data, Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import type { PublicClient } from "viem"
import { makeDbLayer } from "../db/client"
import { getIndexerCursor, setIndexerCursor } from "../db/queries"
import { parseChainId } from "../lib/chain-id"
import { runEffect } from "../lib/effect-bridge"
import { parsePositiveInt } from "../lib/safety-config"
import { IndexerService, IndexerServiceLive } from "../services/indexer.service"
import { KVCacheService } from "../services/kv"
import { V3LiquidityIndexer, V3LiquidityIndexerLive } from "../services/v3-liquidity-indexer.service"
import { readVolumeAlertConfig, runVolumeAlertsTick, type VolumeAlertSink } from "../services/volume-alerts.service"
import { buildIndexerChainConfig, isIndexerEnabled } from "./indexer-config"
import { finalizedV3Head, nextV3IndexerRange, V3_INDEXER_NAME } from "./v3-indexer-cursor"

/** Cloudflare Queues caps one sendBatch call at 100 messages. */
const QUEUE_BATCH_SIZE = 100

/**
 * Enqueue many messages with the fewest queue operations: one sendBatch per
 * 100 messages when the binding supports it (production), falling back to
 * sequential send for bindings/doubles without it. A failed chunk is logged
 * once and skipped — the next cron tick re-derives it from D1 state.
 */
async function sendQueueMessages(queue: Queue, bodies: readonly unknown[]): Promise<void> {
  const sendBatch = (queue as unknown as { sendBatch?: (messages: readonly { body: unknown }[]) => Promise<unknown> })
    .sendBatch
  for (let i = 0; i < bodies.length; i += QUEUE_BATCH_SIZE) {
    const chunk = bodies.slice(i, i + QUEUE_BATCH_SIZE)
    try {
      if (typeof sendBatch === "function") {
        await sendBatch.call(
          queue,
          chunk.map((body) => ({ body })),
        )
      } else {
        for (const body of chunk) await queue.send(body)
      }
    } catch (error) {
      console.error(`[Queue] Failed to enqueue ${chunk.length} message(s):`, error)
    }
  }
}

/** Typed failure for a cron job that reached the scheduler boundary. */
export class CronJobError extends Data.TaggedError("CronJobError")<{
  readonly message: string
  readonly cause: unknown
}> {}

function toScaledBigInt(value: number, decimals: number): bigint {
  const negative = value < 0
  const abs = Math.abs(value)
  const str = abs.toFixed(decimals)
  const [whole, frac] = str.split(".")
  const fracPadded = (frac ?? "").padEnd(decimals, "0").slice(0, decimals)
  const result = BigInt(whole) * 10n ** BigInt(decimals) + (fracPadded ? BigInt(fracPadded) : 0n)
  return negative ? -result : result
}

export interface CronEnv {
  DB: D1Database
  CACHE: KVNamespace
  STORAGE: R2Bucket
  PRICE_QUEUE: Queue
  SETTLE_QUEUE: Queue
  KEEPER_QUEUE: Queue
  CHAIN_ID: string
  RPC_URL?: string
  V3_POSITION_MANAGER_ADDRESS?: string
  V3_POSITION_MANAGER_DEPLOYMENT_BLOCK?: string
  INDEXER_ENABLED?: string
  INDEXER_BATCH_SIZE?: string
  V3_INDEXED_POOL_ADDRESSES?: string
  V4_POOL_MANAGER_ADDRESS?: string
  /** Minutes between price-refresh queue enqueues (must divide the 5-minute cron). */
  PRICE_REFRESH_INTERVAL_MINUTES?: string
  // Phase 3 volume-spike alerts — optional; absent hub keeps detection-only,
  // absent Telegram credentials keep notifications off (safe defaults).
  VOLUME_ALERT_HUB?: DurableObjectNamespace
  VOLUME_ALERT_WINDOW_SECONDS?: string
  VOLUME_ALERT_THRESHOLD_USD?: string
  VOLUME_ALERT_COOLDOWN_SECONDS?: string
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_CHAT_ID?: string
}

/**
 * Run one cron job in the background, logging (never rethrowing) failures so a
 * single broken tick can't wedge the scheduler. The job body itself runs as a
 * fully-provided Effect program inside its exported wrapper.
 */
const scheduleCronJob = (ctx: ExecutionContext, logPrefix: string, job: () => Promise<void>): void => {
  ctx.waitUntil(
    runEffect(
      Effect.tryPromise({
        try: job,
        catch: (cause) => new CronJobError({ message: `${logPrefix} ${String(cause)}`, cause }),
      }).pipe(Effect.catch((error) => Effect.sync(() => console.error(logPrefix, error)))),
    ),
  )
}

/** Default price-refresh cadence; 15 min keeps Free-plan KV writes under 1k/day. */
const DEFAULT_PRICE_REFRESH_INTERVAL_MINUTES = 15

/**
 * True when the price refresh is due for this scheduled tick. The cron fires
 * every 5 minutes, so an interval of 15 runs at minutes 0/15/30/45 instead of
 * every tick (cutting queue-driven KV writes 3x).
 */
export function priceRefreshDue(scheduledTime: number, intervalMinutes: number): boolean {
  if (intervalMinutes <= 5) return true
  return new Date(scheduledTime).getUTCMinutes() % intervalMinutes === 0
}

export const handleScheduled = async (event: ScheduledEvent, env: CronEnv, ctx: ExecutionContext): Promise<void> => {
  const cron = event.cron
  console.log(`Cron triggered: ${cron} at ${new Date(event.scheduledTime).toISOString()}`)

  scheduleCronJob(ctx, "Cron error:", () => refreshTopPools(env))
  const priceInterval = parsePositiveInt(env.PRICE_REFRESH_INTERVAL_MINUTES, DEFAULT_PRICE_REFRESH_INTERVAL_MINUTES)
  if (priceRefreshDue(event.scheduledTime, priceInterval)) {
    scheduleCronJob(ctx, "Cron price enqueue error:", () => enqueuePriceRefresh(env))
  }
  // Skip the Effect/Layer boot entirely when the indexers are disabled — on the
  // 10 ms Free-plan CPU budget every scheduled job's startup cost counts.
  if (env.RPC_URL && env.V3_POSITION_MANAGER_ADDRESS) {
    scheduleCronJob(ctx, "Cron v3 indexer error:", () => runV3LiquidityIndexer(env))
  }
  if (isIndexerEnabled(env)) {
    scheduleCronJob(ctx, "Cron Phase 3 indexer error:", () => runPhase3Indexer(env))
  }
  scheduleCronJob(ctx, "Cron keeper tick error:", () => runKeeperTick(env))
  scheduleCronJob(ctx, "Cron volume alerts error:", () => runVolumeAlerts(env))
}

/**
 * Phase 3 volume-spike alert tick. No-ops (never throws) unless the chain id is
 * valid; broadcasts only when the VOLUME_ALERT_HUB binding is present and only
 * notifies Telegram when its credentials are configured.
 */
export async function runVolumeAlerts(env: CronEnv): Promise<void> {
  const config = readVolumeAlertConfig(env)
  if (config === null) {
    console.log("[VolumeAlerts] invalid CHAIN_ID — skipping volume alert tick")
    return
  }

  const sink: VolumeAlertSink = {
    ...(env.VOLUME_ALERT_HUB !== undefined ? { hub: env.VOLUME_ALERT_HUB } : {}),
    telegram: { TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID: env.TELEGRAM_CHAT_ID },
  }
  if (env.VOLUME_ALERT_HUB === undefined) {
    console.log("[VolumeAlerts] VOLUME_ALERT_HUB binding missing — detection only, no broadcast")
  }

  const emitted = await runVolumeAlertsTick(env.DB, env.CACHE, config, sink)
  if (emitted.length > 0) {
    console.log(`[VolumeAlerts] emitted ${emitted.length} volume alert(s) on chain ${config.chainId}`)
  }
}

async function runV3LiquidityIndexer(env: CronEnv): Promise<void> {
  const chainId = parseChainId(env.CHAIN_ID)
  if (chainId === null || !env.RPC_URL || !env.V3_POSITION_MANAGER_ADDRESS) return

  const indexerLayer = V3LiquidityIndexerLive({
    chainId,
    rpcUrl: env.RPC_URL,
    positionManager: env.V3_POSITION_MANAGER_ADDRESS as `0x${string}`,
    pools: [],
  })

  await runEffect(
    Effect.gen(function* () {
      const indexer = yield* V3LiquidityIndexer
      const latestBlock = finalizedV3Head(yield* indexer.latestBlock)
      const cursor = yield* getIndexerCursor(chainId, V3_INDEXER_NAME)
      const deploymentBlock = BigInt(env.V3_POSITION_MANAGER_DEPLOYMENT_BLOCK ?? "0")
      const range = nextV3IndexerRange(cursor, latestBlock, deploymentBlock)
      if (!range) return
      yield* indexer.indexRange(range.fromBlock, range.toBlock)
      yield* setIndexerCursor(chainId, V3_INDEXER_NAME, range.toBlock + 1n)
    }).pipe(Effect.provide(indexerLayer), Effect.provide(makeDbLayer(env.DB))),
  )
}

/**
 * Phase 3 indexer tick: advances every configured source from its persisted
 * cursor toward the chain head. No-ops unless INDEXER_ENABLED=true and the
 * chain config (RPC + at least one contract address) is complete. `clientFactory`
 * is a test seam; production omits it for the default viem HTTP client.
 */
export async function runPhase3Indexer(env: CronEnv, clientFactory?: (rpcUrl: string) => PublicClient): Promise<void> {
  if (!isIndexerEnabled(env)) {
    console.log("[Indexer] INDEXER_ENABLED != true — skipping Phase 3 indexer tick")
    return
  }
  const chainConfig = buildIndexerChainConfig(env, clientFactory)
  if (chainConfig === null) {
    console.log("[Indexer] RPC/contract addresses not configured — skipping Phase 3 indexer tick")
    return
  }

  await runEffect(
    Effect.gen(function* () {
      const indexer = yield* IndexerService
      const results = yield* indexer.indexChain(chainConfig.chainId)
      for (const result of results) {
        console.log(
          `[Indexer] ${result.source} ${result.fromBlock}..${result.toBlock} events=${result.eventsProcessed} cursorAdvanced=${result.cursorAdvanced}`,
        )
      }
    }).pipe(
      Effect.provide(IndexerServiceLive([chainConfig]).pipe(Layer.provide(makeDbLayer(env.DB)))),
      Effect.catch((error) => Effect.sync(() => console.error(`[Indexer] tick failed: ${String(error)}`))),
    ),
  )
}

interface PendingOrderRow {
  id: number
  onchain_order_id: string | null
  pool_id: string
  order_type: string
  zero_for_one: number
  amount_in: string
  min_amount_out: string
  trigger_price_x18: string
  twap_window: number
  slippage_bps: number
  deadline: number
  user_address: string
}

interface AutoRecenterPolicyRow {
  id: number
  position_id: string
  pool_id: string
  user_address: string
  min_drift_bps: number
  tick_lower: number
  tick_upper: number
  liquidity: string
}

const runKeeperTickEffect = (env: CronEnv, chainId: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const now = Date.now()

    console.log(`[Keeper] Tick started for chain ${chainId}`)

    const pendingOrders = (yield* sql`
      SELECT id, onchain_order_id, pool_id, order_type, zero_for_one, amount_in, min_amount_out,
             trigger_price_x18, twap_window, slippage_bps, deadline, user_address
      FROM tp_sl_orders
      WHERE chain_id = ${chainId} AND status = 'pending' AND deadline > ${now}
      ORDER BY created_at ASC
      LIMIT 50
    `) as unknown as readonly PendingOrderRow[]

    if (pendingOrders.length === 0) {
      console.log("[Keeper] No pending orders to evaluate")
      return
    }

    console.log(`[Keeper] Evaluating ${pendingOrders.length} pending orders`)

    const orderMessages: unknown[] = []
    for (const order of pendingOrders) {
      if (typeof order.onchain_order_id !== "string" || !/^[0-9]+$/.test(order.onchain_order_id)) {
        console.warn(`[Keeper] Order ${order.id} has no valid on-chain order ID, skipping enqueue`)
        continue
      }
      orderMessages.push({
        type: "tp-sl-evaluate",
        orderId: order.id,
        onchainOrderId: order.onchain_order_id,
        poolId: order.pool_id,
        orderType: order.order_type,
        zeroForOne: Boolean(order.zero_for_one),
        amountIn: order.amount_in,
        minAmountOut: order.min_amount_out,
        triggerPriceX18: order.trigger_price_x18,
        twapWindow: order.twap_window,
        slippageBps: order.slippage_bps,
        deadline: order.deadline,
        userAddress: order.user_address,
        chainId,
      })
    }
    // One sendBatch per 100 messages; a failed chunk is logged once and
    // skipped (the next tick re-derives it from D1 state).
    yield* Effect.promise(() => sendQueueMessages(env.KEEPER_QUEUE, orderMessages))

    const expiredRows = (yield* sql`
      SELECT COUNT(*) AS changes FROM tp_sl_orders
      WHERE chain_id = ${chainId} AND status = 'pending' AND deadline <= ${now}
    `) as unknown as readonly { changes: number }[]
    const expiredCount = expiredRows[0]?.changes ?? 0

    yield* sql`
      UPDATE tp_sl_orders
      SET status = 'expired'
      WHERE chain_id = ${chainId} AND status = 'pending' AND deadline <= ${now}
    `

    if (expiredCount > 0) {
      console.log(`[Keeper] Expired ${expiredCount} orders`)
    }

    const outOfRangePositions = (yield* sql`
      SELECT pp.id, pp.position_id, pp.pool_id, pp.user_address, pp.min_drift_bps,
             lp.tick_lower, lp.tick_upper, lp.liquidity
      FROM position_policies pp
      JOIN liquidity_positions lp ON pp.position_id = CAST(lp.id AS TEXT) AND lp.chain_id = pp.chain_id
      WHERE pp.chain_id = ${chainId} AND pp.is_active = 1 AND pp.policy_type = 'auto_recenter'
        AND lp.is_active = 1
    `) as unknown as readonly AutoRecenterPolicyRow[]

    if (outOfRangePositions.length > 0) {
      console.log(`[Keeper] Checking ${outOfRangePositions.length} positions for auto-recenter`)

      yield* Effect.promise(() =>
        sendQueueMessages(
          env.KEEPER_QUEUE,
          outOfRangePositions.map((pos) => ({
            type: "auto-recenter-check",
            policyId: pos.id,
            positionId: pos.position_id,
            poolId: pos.pool_id,
            userAddress: pos.user_address,
            tickLower: pos.tick_lower,
            tickUpper: pos.tick_upper,
            minDriftBps: pos.min_drift_bps,
            chainId,
          })),
        ),
      )
    }

    console.log("[Keeper] Tick completed")
  })

export async function runKeeperTick(env: CronEnv): Promise<void> {
  // No silent chain fallback: an invalid CHAIN_ID skips the tick entirely
  // (no queries, no enqueues) instead of acting on a guessed chain.
  const chainId = parseChainId(env.CHAIN_ID)
  if (chainId === null) {
    console.warn(`[Keeper] invalid CHAIN_ID '${env.CHAIN_ID}' — skipping keeper tick`)
    return
  }

  await runEffect(runKeeperTickEffect(env, chainId).pipe(Effect.provide(makeDbLayer(env.DB))))
}

interface PoolRefreshRow {
  pool_id: string
  token0_address: string
  token1_address: string
  current_tick: number
}

interface CachedPricePayload {
  priceUsd?: number
}

interface CachedPoolSpotPayload {
  price?: unknown
  tick?: unknown
}

/** Rewriting unchanged spot payloads every tick burned the KV write budget. */
function parsePoolSpotPayload(raw: string): { price: string; tick: number } | null {
  try {
    const parsed = JSON.parse(raw) as CachedPoolSpotPayload
    if (typeof parsed.price === "string" && typeof parsed.tick === "number") {
      return { price: parsed.price, tick: parsed.tick }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Keep the original 120s TTL: keeper handlers trust poolSpot without their own
 * freshness check, so longer retention could feed a stale tick into TP/SL or
 * auto-recenter decisions. The skip-unchanged guard below still avoids
 * duplicate writes within the TTL window (retries / overlapping ticks).
 */
const POOL_SPOT_TTL_SECONDS = 120

const refreshTopPoolsEffect = (env: CronEnv, chainId: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const kvSvc = yield* KVCacheService

    console.log("Refreshing pool spot cache")

    // poolSpot is the only spot-price source for the keeper evaluate handlers,
    // so refresh ONLY the pools that actually have a pending TP/SL order or an
    // active auto-recenter policy. The previous top-50-by-TVL sweep rewrote up
    // to 50 keys every 5 minutes (~14k KV writes/day) with no consumer.
    const pools = (yield* sql`
      SELECT pool_id, token0_address, token1_address, current_tick FROM pools
      WHERE is_active = 1 AND chain_id = ${chainId} AND pool_id IN (
        SELECT pool_id FROM tp_sl_orders WHERE chain_id = ${chainId} AND status = 'pending'
        UNION
        SELECT pool_id FROM position_policies WHERE chain_id = ${chainId} AND is_active = 1 AND policy_type = 'auto_recenter'
      )
    `) as unknown as readonly PoolRefreshRow[]

    const tokenAddresses = new Set<string>()
    for (const pool of pools) {
      tokenAddresses.add(pool.token0_address)
      tokenAddresses.add(pool.token1_address)
    }

    if (tokenAddresses.size > 0) {
      yield* Effect.tryPromise({
        try: async () => {
          await env.PRICE_QUEUE.send({
            type: "price-refresh",
            tokens: Array.from(tokenAddresses),
          })
        },
        catch: (cause) => new CronJobError({ message: `Price queue send failed: ${String(cause)}`, cause }),
      })
    }

    const readPricePayload = (
      address: string,
    ): Effect.Effect<readonly [string, CachedPricePayload | null], Error, KVCacheService> =>
      Effect.gen(function* () {
        const raw = yield* kvSvc.getRaw(env.CACHE, `price:${chainId}:${address}`)
        if (Option.isNone(raw)) return [address, null] as const
        // One corrupt KV entry must not abort the whole pool refresh.
        const parsed = yield* Effect.try({
          try: () => JSON.parse(raw.value) as CachedPricePayload,
          catch: (cause) => cause,
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() =>
              console.warn(`[Pools] Corrupt price cache payload for ${address}, treating as missing`),
            ).pipe(Effect.as(null as CachedPricePayload | null)),
          ),
        )
        return [address, parsed] as const
      })

    const priceEntries = yield* Effect.forEach(Array.from(tokenAddresses), readPricePayload, { concurrency: 10 })
    const prices = new Map<string, CachedPricePayload | null>(priceEntries)

    const existingEntries = yield* Effect.forEach(
      pools,
      (pool) =>
        Effect.gen(function* () {
          const raw = yield* kvSvc.getRaw(env.CACHE, `poolSpot:${pool.pool_id}`)
          return [pool.pool_id, Option.isNone(raw) ? null : parsePoolSpotPayload(raw.value)] as const
        }),
      { concurrency: 10 },
    )
    const existingSpots = new Map(existingEntries)

    const poolSpotWrites: { poolId: string; payload: string }[] = []
    for (const pool of pools) {
      try {
        const t0 = prices.get(pool.token0_address) ?? null
        const t1 = prices.get(pool.token1_address) ?? null

        if (t0?.priceUsd && t1?.priceUsd && t0.priceUsd > 0 && t1.priceUsd > 0) {
          const PRICE_DECIMALS = 6
          const numerator = toScaledBigInt(t0.priceUsd, PRICE_DECIMALS)
          const denominator = toScaledBigInt(t1.priceUsd, PRICE_DECIMALS)
          if (denominator === 0n) continue
          const spotPriceX18 = String((numerator * 10n ** 18n) / denominator)
          // Include the pool's current on-chain tick: the auto-recenter handler
          // derives its position/range decision from poolSpot.tick.
          const existing = existingSpots.get(pool.pool_id) ?? null
          if (existing && existing.price === spotPriceX18 && existing.tick === pool.current_tick) continue
          poolSpotWrites.push({
            poolId: pool.pool_id,
            payload: JSON.stringify({ price: spotPriceX18, tick: pool.current_tick, updatedAt: Date.now() }),
          })
        }
      } catch (error) {
        console.error(`Failed to write poolSpot for ${pool.pool_id}:`, error)
      }
    }

    // KV writes are independent — issue them in bounded parallel batches
    // instead of one sequential round trip per pool.
    yield* Effect.forEach(
      poolSpotWrites,
      (write) =>
        kvSvc
          .putRaw(env.CACHE, `poolSpot:${write.poolId}`, write.payload, POOL_SPOT_TTL_SECONDS)
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() => console.error(`Failed to write poolSpot for ${write.poolId}:`, error)),
            ),
          ),
      { concurrency: 20 },
    )

    console.log(
      `Refreshed ${pools.length} pool(s): ${poolSpotWrites.length} written, ${tokenAddresses.size} tokens queued`,
    )
  })

export async function refreshTopPools(env: CronEnv): Promise<void> {
  // No silent chain fallback: an invalid CHAIN_ID skips the refresh entirely,
  // matching the price-key namespace (price:${chainId}:${address}) below.
  const chainId = parseChainId(env.CHAIN_ID)
  if (chainId === null) {
    console.warn(`[Pools] invalid CHAIN_ID '${env.CHAIN_ID}' — skipping pool refresh`)
    return
  }

  await runEffect(
    refreshTopPoolsEffect(env, chainId).pipe(Effect.provide(makeDbLayer(env.DB)), Effect.provide(KVCacheService.layer)),
  )
}

interface VerifiedTokenRow {
  address: string
}

const enqueuePriceRefreshEffect = (env: CronEnv, chainId: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const tokens = (yield* sql`
      SELECT address FROM tokens WHERE is_verified = 1 AND chain_id = ${chainId} LIMIT 200
    `) as unknown as readonly VerifiedTokenRow[]

    if (tokens.length === 0) return

    const batches: unknown[] = []
    for (let i = 0; i < tokens.length; i += 50) {
      batches.push({
        type: "price-refresh",
        tokens: tokens.slice(i, i + 50).map((t) => t.address),
      })
    }
    yield* Effect.promise(() => sendQueueMessages(env.PRICE_QUEUE, batches))

    console.log(`Enqueued price refresh for ${tokens.length} tokens`)
  })

export async function enqueuePriceRefresh(env: CronEnv): Promise<void> {
  // No silent chain fallback: an invalid CHAIN_ID skips the enqueue entirely
  // instead of querying chain 1 with the configured chain's tokens.
  const chainId = parseChainId(env.CHAIN_ID)
  if (chainId === null) {
    console.warn(`[Pools] invalid CHAIN_ID '${env.CHAIN_ID}' — skipping price enqueue`)
    return
  }

  await runEffect(enqueuePriceRefreshEffect(env, chainId).pipe(Effect.provide(makeDbLayer(env.DB))))
}

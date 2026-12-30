/**
 * AetherDEX Queue Handlers — Phase 2 Extended
 * Processes messages from Cloudflare Queues:
 * - price-refresh: refresh token prices from external sources
 * - trade-settlement: archive completed trades to R2
 * - **NEW: tp-sl-evaluate: evaluate and execute TP/SL orders**
 * - **NEW: auto-recenter-check: check and queue position rebalances**
 */

import { Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import { createPublicClient, http, type PublicClient } from "viem"
import { makeDbLayer } from "../db/client"
import { parseChainId } from "../lib/chain-id"
import { runEffect } from "../lib/effect-bridge"
import {
  canExecuteTpSlOrder,
  createKeeperSigner,
  encodeExecuteOrder,
  isTransientKeeperError,
  type KeeperSigner,
  readKeeperSignerConfig,
  resolveTpslAddress,
  type SubmissionResult,
} from "../lib/keeper-signer"
import { IndexerService, IndexerServiceLive, type IndexerSource } from "../services/indexer.service"
import {
  evaluateTwapFreshness,
  parseTwapCacheEntry,
  resolveTwapWindowSeconds,
  twapCacheKey,
} from "../services/keeper-twap"
import { KVCacheService } from "../services/kv"
import { R2StorageService, type TradeRecord } from "../services/r2"
import { MAX_TICK, MIN_TICK } from "../services/tick-bounds"
import { buildIndexerChainConfig, isIndexerEnabled } from "./indexer-config"

// CoinGecko "platform" ids keyed by chain id (https://api.coingecko.com/api/v3/asset_platforms).
// Chains without a CoinGecko platform fail closed (no price) instead of silently
// querying the Ethereum endpoint with the wrong chain's token addresses.
const COINGECKO_PLATFORMS: Readonly<Record<number, string>> = {
  1: "ethereum",
  10: "optimism",
  56: "bsc",
  137: "polygon-pos",
  250: "fantom",
  100: "gnosis",
  8453: "base",
  42161: "arbitrum-one",
  43114: "avalanche",
}

// Each upstream price fetch gets its own timeout, and a price-refresh message is
// processed in bounded batches so one slow upstream can't serialize the queue.
const PRICE_FETCH_TIMEOUT_MS = 10_000
const PRICE_REFRESH_CONCURRENCY = 10
/** Addresses per batched CoinGecko token_price request (comma-joined). */
const PRICE_BATCH_SIZE = 50

const AETHER_HOOK_ABI = [
  {
    name: "getCurrentTwap",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "poolId", type: "bytes32" },
      { name: "secondsAgo", type: "uint32" },
    ],
    outputs: [{ name: "priceX18", type: "uint256" }],
  },
  {
    // Staleness check for the TWAP read: getCurrentTwap extrapolates past the
    // newest observation, so the latest observation timestamp must be checked
    // first (see services/keeper-twap.ts).
    name: "getLatestObservation",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "timestamp", type: "uint32" },
      { name: "tickCumulative", type: "int56" },
      { name: "tick", type: "int24" },
    ],
  },
] as const

export interface PriceRefreshMessage {
  type: "price-refresh"
  tokens: string[]
}

export interface TradeSettlementMessage {
  type: "trade-settlement"
  txHash: string
}

export interface TradeArchiveMessage {
  type: "trade-archive"
  year: number
  month: number
}

export interface TpSlEvaluateMessage {
  type: "tp-sl-evaluate"
  orderId: number
  onchainOrderId: string
  poolId: string
  orderType: string
  zeroForOne: boolean
  amountIn: string
  minAmountOut: string
  triggerPriceX18: string
  twapWindow: number
  slippageBps: number
  deadline: number
  userAddress: string
  chainId: number
}

export interface AutoRecenterCheckMessage {
  type: "auto-recenter-check"
  policyId: number
  positionId: string
  poolId: string
  userAddress: string
  tickLower: number
  tickUpper: number
  minDriftBps: number
  chainId: number
}

export interface IndexerBackfillMessage {
  type: "indexer-backfill"
  chainId: number
  source: "v3_position_manager" | "v3_pool" | "v4_pool_manager"
  fromBlock: string
  toBlock: string
}

export type QueueMessage =
  | PriceRefreshMessage
  | TradeSettlementMessage
  | TradeArchiveMessage
  | TpSlEvaluateMessage
  | AutoRecenterCheckMessage
  | IndexerBackfillMessage

export interface QueueEnv {
  DB: D1Database
  CACHE: KVNamespace
  STORAGE: R2Bucket
  WEBSOCKET_HUB: DurableObjectNamespace
  CHAIN_ID: string
  RPC_URL?: string
  AETHER_HOOK_ADDRESS?: string
  INDEXER_ENABLED?: string
  INDEXER_BATCH_SIZE?: string
  V3_POSITION_MANAGER_ADDRESS?: string
  V3_INDEXED_POOL_ADDRESSES?: string
  V4_POOL_MANAGER_ADDRESS?: string
  // Phase 2/3 keeper relayer — secrets (KEEPER_PRIVATE_KEY, KEEPER_RPC_URL) via
  // `wrangler secret put`; the rest are non-secret knobs parsed with safe
  // defaults in src/lib/keeper-signer.ts. Absent config = evaluation-only.
  TPSL_ADDRESS?: string
  AETHER_TPSL_ADDRESS?: string
  KEEPER_PRIVATE_KEY?: string
  KEEPER_RPC_URL?: string
  KEEPER_MAX_GAS_PRICE_GWEI?: string
  KEEPER_MIN_BALANCE_ETH?: string
  KEEPER_ALLOW_PUBLIC_SUBMISSION?: string
  PRIVATE_TX_RELAY_URL?: string
}

/**
 * Test seam for the keeper relayer. Production omits it for the env-derived
 * viem signer; tests inject a fake to verify execution orchestration offline.
 */
export type KeeperSignerFactory = (env: QueueEnv) => KeeperSigner

const INDEXER_SOURCES: readonly IndexerSource[] = ["v3_position_manager", "v3_pool", "v4_pool_manager"]

const readIntegerCacheValue = (payload: string, field: string): string | null => {
  try {
    const value = (JSON.parse(payload) as Record<string, unknown>)[field]
    if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return null
    BigInt(value)
    return value
  } catch {
    return null
  }
}

/**
 * Read the TWAP from the on-chain AetherHook oracle and cache it in KV.
 * Returns the price as a decimal string, or null when unconfigured, the
 * window is out of bounds, the newest observation is stale/missing, or on
 * error — every null path fails closed (no trigger evaluation downstream).
 *
 * The latest-observation check runs BEFORE `getCurrentTwap`: the contract
 * extrapolates its cumulative past the newest observation, so without it an
 * idle pool's ancient terminal tick would be returned as a fresh TWAP.
 */
async function readTwapFromChain(
  env: Pick<QueueEnv, "CACHE" | "RPC_URL" | "AETHER_HOOK_ADDRESS">,
  chainId: number,
  poolId: string,
  twapWindow: number,
): Promise<string | null> {
  const rpcUrl = env.RPC_URL
  const hookAddress = env.AETHER_HOOK_ADDRESS
  if (!rpcUrl || !hookAddress) {
    console.warn("[Keeper] RPC_URL or AETHER_HOOK_ADDRESS not configured — skipping on-chain TWAP read")
    return null
  }

  const windowSeconds = resolveTwapWindowSeconds(twapWindow)
  if (windowSeconds === null) {
    console.log(
      JSON.stringify({
        event: "tp_sl_twap_window_invalid",
        source: "chain",
        chainId,
        poolId,
        twapWindow,
        reason: "twap window out of bounds [1, 3600] — refusing TWAP read",
      }),
    )
    return null
  }

  try {
    const client = createPublicClient({ transport: http(rpcUrl) })
    const [latestTimestamp] = await client.readContract({
      address: hookAddress as `0x${string}`,
      abi: AETHER_HOOK_ABI,
      functionName: "getLatestObservation",
      args: [poolId as `0x${string}`],
    })
    const freshness = evaluateTwapFreshness({
      observedAtMs: latestTimestamp * 1000,
      nowMs: Date.now(),
      twapWindowSeconds: windowSeconds,
    })
    if (!freshness.fresh) {
      console.log(
        JSON.stringify({
          event: "tp_sl_twap_stale",
          source: "chain",
          chainId,
          poolId,
          twapWindow: windowSeconds,
          latestObservationAtMs: latestTimestamp * 1000,
          ageMs: freshness.ageMs,
          reason: freshness.reason,
        }),
      )
      return null
    }

    const priceX18 = await client.readContract({
      address: hookAddress as `0x${string}`,
      abi: AETHER_HOOK_ABI,
      functionName: "getCurrentTwap",
      args: [poolId as `0x${string}`, windowSeconds],
    })

    const priceStr = priceX18.toString()
    await env.CACHE.put(
      twapCacheKey(chainId, poolId, windowSeconds),
      JSON.stringify({ price: priceStr, updatedAt: Date.now() }),
      {
        expirationTtl: 300,
      },
    )

    return priceStr
  } catch (error) {
    console.error(`[Keeper] On-chain TWAP read failed for pool ${poolId}:`, error)
    return null
  }
}

/**
 * Process a batch of queue messages. `clientFactory` is a test seam forwarded
 * to the indexer backfill handler; `signerFactory` is a test seam for the
 * keeper relayer. Production omits both for the default viem clients.
 */
export const processQueueBatch = async (
  batch: MessageBatch<unknown>,
  env: QueueEnv,
  clientFactory?: (rpcUrl: string) => PublicClient,
  signerFactory?: KeeperSignerFactory,
): Promise<void> => {
  console.log(`Processing ${batch.messages.length} queue messages`)

  for (const message of batch.messages) {
    const msg = message.body as QueueMessage
    try {
      switch (msg.type) {
        case "price-refresh":
          await handlePriceRefresh(msg, env)
          break
        case "trade-settlement":
          await handleTradeSettlement(msg, env)
          break
        case "trade-archive":
          await handleTradeArchive(msg, env)
          break
        case "tp-sl-evaluate":
          await handleTpSlEvaluate(msg, env, signerFactory)
          break
        case "auto-recenter-check":
          await handleAutoRecenterCheck(msg, env)
          break
        case "indexer-backfill":
          await handleIndexerBackfill(msg, env, clientFactory)
          break
        default: {
          const _never: never = msg
          console.warn(`Unknown queue message type: ${JSON.stringify(_never)}`)
        }
      }
      message.ack()
    } catch (error) {
      console.error(`Queue message failed: ${JSON.stringify(msg)}`, error)
      message.retry()
    }
  }
}

// ─── Indexer Backfill Handler ───────────────────────────────────────────────

async function handleIndexerBackfill(
  msg: IndexerBackfillMessage,
  env: QueueEnv,
  clientFactory?: (rpcUrl: string) => PublicClient,
): Promise<void> {
  if (!isIndexerEnabled(env)) {
    console.log("[Indexer] Backfill skipped: INDEXER_ENABLED != true")
    return
  }

  const source = INDEXER_SOURCES.find((candidate) => candidate === msg.source)
  const isDecimalString = (value: string): boolean => /^\d+$/.test(value)
  if (
    source === undefined ||
    !Number.isSafeInteger(msg.chainId) ||
    msg.chainId <= 0 ||
    !isDecimalString(msg.fromBlock) ||
    !isDecimalString(msg.toBlock) ||
    BigInt(msg.toBlock) < BigInt(msg.fromBlock)
  ) {
    console.warn(`[Indexer] Invalid backfill message — acking without retry: ${JSON.stringify(msg)}`)
    return
  }

  const chainConfig = buildIndexerChainConfig(env, clientFactory)
  if (chainConfig === null) {
    console.log("[Indexer] Backfill skipped: RPC/contract addresses not configured")
    return
  }
  if (msg.chainId !== chainConfig.chainId) {
    console.warn(
      `[Indexer] Backfill chain ${msg.chainId} does not match configured chain ${chainConfig.chainId} — acking`,
    )
    return
  }

  const fromBlock = BigInt(msg.fromBlock)
  const toBlock = BigInt(msg.toBlock)

  await runEffect(
    Effect.gen(function* () {
      const indexer = yield* IndexerService
      const result = yield* indexer.indexRange(msg.chainId, source, fromBlock, toBlock)
      console.log(
        `[Indexer] Backfill ${result.source} ${result.fromBlock}..${result.toBlock} events=${result.eventsProcessed} (cursor untouched)`,
      )
    }).pipe(
      Effect.provide(IndexerServiceLive([chainConfig]).pipe(Layer.provide(makeDbLayer(env.DB)))),
      Effect.catch((error) => Effect.sync(() => console.error(`[Indexer] Backfill failed (acked): ${String(error)}`))),
    ),
  )
}

// ─── TP/SL Evaluation Handler ───────────────────────────────────────────────

async function handleTpSlEvaluate(
  msg: TpSlEvaluateMessage,
  env: QueueEnv,
  signerFactory?: KeeperSignerFactory,
): Promise<void> {
  console.log(`[Keeper] Evaluating TP/SL order ${msg.orderId} for pool ${msg.poolId}`)

  // 1. Verify order is still pending
  const order = await env.DB.prepare(
    "SELECT id, onchain_order_id, status, deadline FROM tp_sl_orders WHERE id = ? AND chain_id = ? AND status = 'pending'",
  )
    .bind(msg.orderId, msg.chainId)
    .first<{ id: number; onchain_order_id: string | null; status: string; deadline: number }>()

  if (!order) {
    console.log(`[Keeper] Order ${msg.orderId} no longer pending, skipping`)
    return
  }

  // 2. Check if order has expired
  if (Date.now() > msg.deadline) {
    await env.DB.prepare("UPDATE tp_sl_orders SET status = 'expired' WHERE id = ? AND chain_id = ?")
      .bind(msg.orderId, msg.chainId)
      .run()
    console.log(`[Keeper] Order ${msg.orderId} expired`)
    return
  }

  if (typeof order.onchain_order_id !== "string" || !/^[0-9]+$/.test(order.onchain_order_id)) {
    console.warn(`[Keeper] Order ${msg.orderId} has no valid on-chain order ID, skipping submission`)
    return
  }

  // 3. Read current spot price from pool state (via KV cache or on-chain).
  // poolSpot is chain-agnostic by pool id (written per-pool by refreshTopPools
  // as poolSpot:${poolId} with a price + tick payload).
  const spotPriceKey = `poolSpot:${msg.poolId}`
  const spotPriceData = await env.CACHE.get(spotPriceKey)
  if (!spotPriceData) {
    console.log(`[Keeper] No spot price available for pool ${msg.poolId}, skipping`)
    return
  }

  const spotPriceX18 = readIntegerCacheValue(spotPriceData, "price")
  if (spotPriceX18 === null) {
    console.warn(`[Keeper] Invalid spot price payload for pool ${msg.poolId}, skipping`)
    return
  }

  // 4. Read TWAP — fresh KV entry first, then the on-chain AetherHook oracle.
  // Chain-qualified key + staleness guard (#323): a cache entry is trusted
  // only when its write time lies inside the order's averaging window;
  // legacy entries without `updatedAt` are never trusted. When no fresh TWAP
  // is available the evaluation is refused and the order stays pending —
  // the only behavioural change vs. the previous path is that stale/missing
  // TWAPs no longer satisfy the dual trigger; downstream evaluation of a
  // fresh TWAP is unchanged.
  const twapWindow = resolveTwapWindowSeconds(msg.twapWindow)
  if (twapWindow === null) {
    console.log(
      JSON.stringify({
        event: "tp_sl_twap_window_invalid",
        orderId: msg.orderId,
        chainId: msg.chainId,
        poolId: msg.poolId,
        twapWindow: msg.twapWindow,
        reason: "twap window out of bounds [1, 3600] — refusing trigger evaluation",
      }),
    )
    return
  }

  let twapPriceX18: string | null = null
  const twapData = await env.CACHE.get(twapCacheKey(msg.chainId, msg.poolId, twapWindow))
  if (twapData !== null) {
    const cached = parseTwapCacheEntry(twapData)
    if (cached !== null) {
      const freshness = evaluateTwapFreshness({
        observedAtMs: cached.updatedAtMs,
        nowMs: Date.now(),
        twapWindowSeconds: twapWindow,
      })
      if (freshness.fresh) {
        twapPriceX18 = cached.priceX18
      } else {
        console.log(
          JSON.stringify({
            event: "tp_sl_twap_stale",
            source: "cache",
            orderId: msg.orderId,
            chainId: msg.chainId,
            poolId: msg.poolId,
            twapWindow,
            ageMs: freshness.ageMs,
            reason: freshness.reason,
          }),
        )
      }
    }
  }

  if (twapPriceX18 === null) {
    twapPriceX18 = await readTwapFromChain(env, msg.chainId, msg.poolId, twapWindow)
  }

  if (twapPriceX18 === null) {
    console.log(
      JSON.stringify({
        event: "tp_sl_twap_unavailable",
        orderId: msg.orderId,
        chainId: msg.chainId,
        poolId: msg.poolId,
        twapWindow,
        reason: "no fresh TWAP available — skipping evaluation, order stays pending",
      }),
    )
    return
  }

  // 5. Evaluate dual trigger condition
  const triggerPrice = BigInt(msg.triggerPriceX18)
  const spotPrice = BigInt(spotPriceX18)
  const twapPrice = BigInt(twapPriceX18)

  const isTriggered = evaluateTpSlTrigger({
    orderType: msg.orderType,
    zeroForOne: msg.zeroForOne,
    spotPrice,
    twapPrice,
    triggerPrice,
  })

  if (!isTriggered) {
    console.log(
      `[Keeper] Order ${msg.orderId} trigger not breached (spot: ${spotPriceX18}, twap: ${twapPriceX18}, trigger: ${msg.triggerPriceX18})`,
    )
    return
  }

  // 6. Trigger is breached — run the authorization gate before spending gas.
  const expectedChainId = parseChainId(env.CHAIN_ID)
  if (expectedChainId === null) {
    console.warn(`[Keeper] CHAIN_ID '${env.CHAIN_ID}' is invalid — cannot authorize execution, keeping order pending`)
    return
  }

  const executionContext = {
    orderId: msg.orderId,
    poolId: msg.poolId,
    orderType: msg.orderType,
    chainId: msg.chainId,
    userAddress: msg.userAddress,
    amountIn: msg.amountIn,
  }

  if (
    !canExecuteTpSlOrder(
      { status: order.status, deadline: msg.deadline, chainId: msg.chainId, amountIn: msg.amountIn },
      { expectedChainId },
      Date.now(),
    )
  ) {
    console.log(
      JSON.stringify({
        event: "tp_sl_execution_unauthorized",
        ...executionContext,
        reason: "authorization gate rejected (status, deadline, or chain mismatch)",
      }),
    )
    return
  }

  const tpslAddress = resolveTpslAddress(env)
  if (tpslAddress === null) {
    console.warn("[Keeper] TPSL_ADDRESS not configured — TP/SL execution stays evaluation-only, keeping order pending")
    return
  }

  console.log(`[Keeper] Order ${msg.orderId} trigger BREACHED — submitting execution`)

  // 7. Submit the on-chain execution via the keeper relayer. The AetherTPSL
  // contract re-verifies the dual trigger itself before moving funds, so a
  // duplicate submission at worst reverts on-chain — never double-executes.
  const signer =
    signerFactory !== undefined
      ? signerFactory(env)
      : createKeeperSigner(readKeeperSignerConfig(env), {
          // Durable nonce (KV, keyed by keeper address): a relay-accepted tx is
          // invisible to the public RPC's pending-nonce read, so a queue retry
          // with a fresh signer instance must recover the consumed nonce from
          // here or it would reuse it and the relay would reject the retry.
          nonceStore: {
            read: async (address) => {
              const raw = await env.CACHE.get(`keeper:nonce:${address.toLowerCase()}`)
              return raw === null ? null : Number(raw)
            },
            write: async (address, nonce) => {
              await env.CACHE.put(`keeper:nonce:${address.toLowerCase()}`, String(nonce))
            },
          },
        })
  let submission: SubmissionResult
  try {
    submission = await signer.sendTransaction({
      to: tpslAddress,
      data: encodeExecuteOrder(order.onchain_order_id),
      chainId: msg.chainId,
    })
  } catch (error) {
    // Transient failures (RPC / relay 5xx) re-throw so the queue retries;
    // deterministic failures are logged and the order stays pending.
    if (isTransientKeeperError(error)) throw error
    console.error(
      JSON.stringify({
        event: "tp_sl_execution_failed",
        ...executionContext,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    return
  }

  if (submission.kind === "submission-disabled") {
    console.log(JSON.stringify({ event: "tp_sl_submission_disabled", ...executionContext, reason: submission.reason }))
    return
  }

  if (submission.confirmed !== true) {
    await env.DB.prepare(
      "UPDATE tp_sl_orders SET execution_tx_hash = ?, updated_at = ? WHERE id = ? AND chain_id = ? AND status = 'pending'",
    )
      .bind(submission.txHash, Date.now(), msg.orderId, msg.chainId)
      .run()
    console.log(
      JSON.stringify({ event: "tp_sl_execution_unconfirmed", ...executionContext, txHash: submission.txHash }),
    )
    return
  }

  const confirmedAt = Date.now()
  await env.DB.prepare(
    "UPDATE tp_sl_orders SET status = 'executed', execution_tx_hash = ?, executed_at = ?, updated_at = ? WHERE id = ? AND chain_id = ? AND status = 'pending'",
  )
    .bind(submission.txHash, confirmedAt, confirmedAt, msg.orderId, msg.chainId)
    .run()

  console.log(
    JSON.stringify({
      event: "tp_sl_triggered",
      ...executionContext,
      txHash: submission.txHash,
      channel: submission.channel,
      spotPriceX18,
      twapPriceX18,
      triggerPriceX18: msg.triggerPriceX18,
    }),
  )
}

// ─── Auto-Recenter Check Handler ────────────────────────────────────────────

async function handleAutoRecenterCheck(msg: AutoRecenterCheckMessage, env: QueueEnv): Promise<void> {
  console.log(`[Keeper] Checking auto-recenter for position ${msg.positionId}`)

  // 1. Verify policy is still active
  const policy = await env.DB.prepare(
    "SELECT id, is_active, last_rebalance_at, cooldown_seconds FROM position_policies WHERE id = ? AND chain_id = ? AND is_active = 1",
  )
    .bind(msg.policyId, msg.chainId)
    .first<{ id: number; is_active: number; last_rebalance_at: number | null; cooldown_seconds: number }>()

  if (!policy) {
    console.log(`[Keeper] Policy ${msg.policyId} no longer active, skipping`)
    return
  }

  // 2. Check cooldown (anti-whipsaw)
  const now = Date.now()
  const lastRebalance = policy.last_rebalance_at ?? 0
  const elapsed = now - lastRebalance

  if (elapsed < policy.cooldown_seconds * 1000) {
    const remaining = policy.cooldown_seconds - Math.floor(elapsed / 1000)
    console.log(`[Keeper] Position ${msg.positionId}: cooldown active, ${Math.ceil(remaining)}s remaining`)
    return
  }

  // 3. Read current tick from pool state (use same key as tp-sl-evaluate)
  const spotPriceKey = `poolSpot:${msg.poolId}`
  const spotPriceData = await env.CACHE.get(spotPriceKey)
  if (!spotPriceData) {
    console.log(`[Keeper] No spot price for pool ${msg.poolId}, skipping`)
    return
  }

  // Pool spot data stores price (1e18-scaled ratio). Derive tick from price.
  let spotParsed: { tick?: unknown }
  try {
    spotParsed = JSON.parse(spotPriceData) as { tick?: unknown }
  } catch {
    console.warn(`[Keeper] Invalid pool state payload for pool ${msg.poolId}, skipping`)
    return
  }
  const currentTick =
    typeof spotParsed.tick === "number" && Number.isInteger(spotParsed.tick) ? spotParsed.tick : undefined

  if (currentTick === undefined) {
    console.log(`[Keeper] No tick/price data for pool ${msg.poolId}, skipping`)
    return
  }

  // 4. Check if position is out of range
  const isInRange = currentTick >= msg.tickLower && currentTick <= msg.tickUpper

  if (isInRange) {
    console.log(
      `[Keeper] Position ${msg.positionId} is in range [${msg.tickLower}, ${msg.tickUpper}], no rebalance needed`,
    )
    return
  }

  // 5. Compute drift
  const driftTicks = currentTick < msg.tickLower ? msg.tickLower - currentTick : currentTick - msg.tickUpper
  const rangeSize = msg.tickUpper - msg.tickLower
  const driftBps = rangeSize > 0 ? Math.floor((driftTicks * 10_000) / rangeSize) : 10_000

  if (driftBps < msg.minDriftBps) {
    console.log(`[Keeper] Position ${msg.positionId} drift ${driftBps} bps < threshold ${msg.minDriftBps} bps`)
    return
  }

  // 6. Position is out of range and drift exceeds threshold — queue a rebalance.
  // Target range is the current range re-centered on the current tick (same
  // width), clamped to the V4 tick bounds; a keeper picks it up from the
  // auto_recenter_rebalances table for execution.
  const rangeWidth = msg.tickUpper - msg.tickLower
  const halfWidth = Math.max(1, Math.floor(rangeWidth / 2))
  const targetTickLower = Math.max(MIN_TICK, currentTick - halfWidth)
  const targetTickUpper = Math.min(MAX_TICK, currentTick + halfWidth)
  const requestId = `rebal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

  await env.DB.prepare(`
    INSERT INTO auto_recenter_rebalances
      (request_id, chain_id, position_id, user_address, pool_id,
       target_tick_lower, target_tick_upper, reason, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'auto_recenter', 'queued')
  `)
    .bind(requestId, msg.chainId, msg.positionId, msg.userAddress, msg.poolId, targetTickLower, targetTickUpper)
    .run()

  console.log(
    JSON.stringify({
      event: "auto_recenter_triggered",
      requestId,
      positionId: msg.positionId,
      poolId: msg.poolId,
      currentTick,
      targetTickLower,
      targetTickUpper,
      tickLower: msg.tickLower,
      tickUpper: msg.tickUpper,
      driftBps,
      userAddress: msg.userAddress,
    }),
  )

  // Update last_rebalance_at
  await env.DB.prepare(`
    UPDATE position_policies
    SET last_rebalance_at = ?, rebalance_count = rebalance_count + 1
    WHERE id = ? AND chain_id = ?
  `)
    .bind(now, msg.policyId, msg.chainId)
    .run()
}

/**
 * Evaluate the TP/SL dual-trigger condition (spot AND twap must both breach).
 * Extracted as a pure function so the four branch combinations (order type ×
 * zero-for-one direction) are unit-testable without a queue/DB/KV environment.
 */
export function evaluateTpSlTrigger(input: {
  readonly orderType: string
  readonly zeroForOne: boolean
  readonly spotPrice: bigint
  readonly twapPrice: bigint
  readonly triggerPrice: bigint
}): boolean {
  const { orderType, zeroForOne, spotPrice, twapPrice, triggerPrice } = input
  if (orderType === "take_profit") {
    if (zeroForOne) {
      // TP: price must go DOWN
      return spotPrice <= triggerPrice && twapPrice <= triggerPrice
    }
    // TP: price must go UP
    return spotPrice >= triggerPrice && twapPrice >= triggerPrice
  }
  // STOP_LOSS
  if (zeroForOne) {
    // SL: price must go UP
    return spotPrice >= triggerPrice && twapPrice >= triggerPrice
  }
  // SL: price must go DOWN
  return spotPrice <= triggerPrice && twapPrice <= triggerPrice
}

// ─── Existing Handlers ──────────────────────────────────────────────────────

type PriceRefreshEnv = { CACHE: KVNamespace; WEBSOCKET_HUB: DurableObjectNamespace; CHAIN_ID: string }

function readCachedPriceUsd(raw: string): number | null {
  try {
    const parsed = JSON.parse(raw) as { priceUsd?: unknown }
    return typeof parsed.priceUsd === "number" && Number.isFinite(parsed.priceUsd) ? parsed.priceUsd : null
  } catch {
    return null
  }
}

const refreshOnePriceEffect = (
  token: string,
  env: PriceRefreshEnv,
  hub: DurableObjectStub,
  prices: ReadonlyMap<string, number>,
) =>
  Effect.gen(function* () {
    const kvSvc = yield* KVCacheService

    // Price comes from the batched upstream fetch (fetchTokenPrices); a token
    // missing from the map failed its lookup — 0 fails closed like before.
    const priceUsd = prices.get(token) ?? 0
    const updatedAt = Date.now()

    // Publish the refresh to the WebSocket hub so connected clients (PriceTicker)
    // actually receive live updates — without this the /ws/prices route is only a
    // handshake and subscribers never get a price. Only broadcast VALID prices:
    // a failed lookup yields no entry (priceUsd 0), and replacing a ticker's
    // last good value with $0 would be worse than no update at all.
    if (priceUsd > 0) {
      // Store in KV with 60s TTL. Chain-scoped key (price:${chainId}:${token})
      // matches the read/write paths in price.service.ts — an unprefixed key
      // would collide across chains in the shared CACHE namespace. Failed
      // lookups (priceUsd 0) are not cached, and an unchanged price skips the
      // write so duplicate/retried messages don't burn the Free KV write quota.
      const key = `price:${env.CHAIN_ID}:${token}`
      const cached = yield* kvSvc.getRaw(env.CACHE, key)
      const cachedPrice = Option.isNone(cached) ? null : readCachedPriceUsd(cached.value)
      if (cachedPrice !== priceUsd) {
        yield* kvSvc.putRaw(env.CACHE, key, JSON.stringify({ tokenAddress: token, priceUsd, updatedAt }), 60)
      }

      yield* Effect.tryPromise({
        try: () =>
          hub.fetch(
            new Request("http://price-hub/price", {
              method: "POST",
              body: JSON.stringify({ tokenAddress: token, price: priceUsd, updatedAt }),
            }),
          ),
        catch: (cause) => cause,
      })
    }
  }).pipe(Effect.catch((error) => Effect.sync(() => console.error(`Failed to refresh price for ${token}:`, error))))

async function handlePriceRefresh(msg: PriceRefreshMessage, env: PriceRefreshEnv): Promise<void> {
  // Dedupe first: a duplicated address previously cost a fetch + KV put +
  // hub broadcast per occurrence.
  const tokens = [...new Set(msg.tokens)]
  console.log(`Refreshing prices for ${tokens.length} tokens`)

  const hub = env.WEBSOCKET_HUB.get(env.WEBSOCKET_HUB.idFromName("price-hub"))

  // One batched upstream request per PRICE_BATCH_SIZE tokens instead of one
  // HTTP call per token; per-token fallback inside fetchTokenPrices keeps
  // failure isolation.
  const prices = await fetchTokenPrices(tokens, env.CHAIN_ID)

  // Process tokens with bounded concurrency so KV/hub fan-out can't pile up
  // unbounded in-flight requests. Per-token failures never abort the batch.
  await runEffect(
    Effect.forEach(tokens, (token) => refreshOnePriceEffect(token, env, hub, prices), {
      concurrency: PRICE_REFRESH_CONCURRENCY,
    }).pipe(Effect.provide(KVCacheService.layer)),
  )
}

async function handleTradeSettlement(msg: TradeSettlementMessage, env: { DB: D1Database }): Promise<void> {
  console.log(`Settling trade ${msg.txHash}`)

  // Update transaction status in D1
  await runEffect(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE transactions SET status = 'confirmed', updated_at = ${Date.now()} WHERE tx_hash = ${msg.txHash}`
    }).pipe(Effect.provide(makeDbLayer(env.DB))),
  )
}

interface ArchiveTradeRow {
  tx_hash: string
  user_address: string
  pool_id: string
  tx_type: string
  token_in: string
  token_out: string
  amount_in: string
  amount_out: string
  amount_usd: number
  block_number: number
  block_timestamp: number
  chain_id: number
}

async function handleTradeArchive(msg: TradeArchiveMessage, env: { DB: D1Database; STORAGE: R2Bucket }): Promise<void> {
  console.log(`Archiving trades for ${msg.year}-${msg.month}`)

  // Query D1 for trades in this month
  const startOfMonth = new Date(msg.year, msg.month - 1, 1).getTime() / 1000
  const endOfMonth = new Date(msg.year, msg.month, 1).getTime() / 1000

  await runEffect(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const svc = yield* R2StorageService

      const rows = (yield* sql`
        SELECT tx_hash, user_address, pool_id, tx_type, token_in, token_out,
               amount_in, amount_out, amount_usd, block_number, block_timestamp, chain_id
        FROM transactions
        WHERE block_timestamp >= ${startOfMonth} AND block_timestamp < ${endOfMonth} AND tx_type = 'swap'
        ORDER BY block_timestamp ASC
      `) as unknown as readonly ArchiveTradeRow[]

      if (rows.length === 0) {
        console.log(`No trades to archive for ${msg.year}-${msg.month}`)
        return
      }

      const trades: TradeRecord[] = rows.map((row) => ({
        txHash: row.tx_hash,
        userAddress: row.user_address,
        poolId: row.pool_id,
        txType: row.tx_type as TradeRecord["txType"],
        tokenIn: row.token_in,
        tokenOut: row.token_out,
        amountIn: row.amount_in,
        amountOut: row.amount_out,
        amountUsd: row.amount_usd,
        blockNumber: row.block_number,
        blockTimestamp: row.block_timestamp,
        chainId: row.chain_id,
      }))

      // Compress and upload to R2 via the storage service.
      const result = yield* svc.writeMonthlyArchive(env.STORAGE, { year: msg.year, month: msg.month }, trades)

      console.log(`Archived ${rows.length} trades to ${result.key}`)
    }).pipe(Effect.provide(makeDbLayer(env.DB)), Effect.provide(R2StorageService.layer)),
  )
}

/**
 * Batched price lookup: one CoinGecko request per PRICE_BATCH_SIZE addresses
 * (comma-joined `contract_addresses`) instead of one HTTP call per token.
 * Returns only tokens with a valid positive price; unknown chains fail closed
 * (empty map) exactly like fetchTokenPrice. A failed batch request falls back
 * to per-token fetches for that chunk so one bad address can't lose the rest.
 */
export async function fetchTokenPrices(
  tokenAddresses: readonly string[],
  chainId: string,
  timeoutMs: number = PRICE_FETCH_TIMEOUT_MS,
): Promise<ReadonlyMap<string, number>> {
  const prices = new Map<string, number>()
  const platform = COINGECKO_PLATFORMS[Number(chainId)]
  if (platform === undefined) {
    console.error(`CoinGecko has no platform for chain ${chainId} (${tokenAddresses.length} tokens)`)
    return prices
  }
  const unique = [...new Set(tokenAddresses)]
  for (let i = 0; i < unique.length; i += PRICE_BATCH_SIZE) {
    const chunk = unique.slice(i, i + PRICE_BATCH_SIZE)
    try {
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${chunk.join(",")}&vs_currencies=usd`,
        { signal: AbortSignal.timeout(timeoutMs) },
      )
      if (!res.ok) throw new Error(`CoinGecko returned ${res.status}`)
      const data = (await res.json()) as Record<string, { usd?: number }>
      for (const token of chunk) {
        const price = data[token.toLowerCase()]?.usd
        if (typeof price === "number" && price > 0) prices.set(token, price)
      }
    } catch (err) {
      console.error(`fetchTokenPrices batch failed for ${chunk.length} tokens, falling back per-token:`, err)
      for (let j = 0; j < chunk.length; j += PRICE_REFRESH_CONCURRENCY) {
        await Promise.all(
          chunk.slice(j, j + PRICE_REFRESH_CONCURRENCY).map(async (token) => {
            const price = await fetchTokenPrice(token, chainId, timeoutMs)
            if (price > 0) prices.set(token, price)
          }),
        )
      }
    }
  }
  return prices
}

const fetchTokenPriceEffect = (
  tokenAddress: string,
  chainId: string,
  timeoutMs: number = PRICE_FETCH_TIMEOUT_MS,
): Effect.Effect<number, never> =>
  Effect.gen(function* () {
    // Resolve the CoinGecko platform for the chain. Unknown chains fail closed
    // (return 0) rather than silently hitting the Ethereum endpoint with a
    // token that belongs to a different chain.
    const platform = COINGECKO_PLATFORMS[Number(chainId)]
    if (platform === undefined) {
      console.error(`CoinGecko has no platform for chain ${chainId} (token ${tokenAddress})`)
      return 0
    }
    const res = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(
          `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${tokenAddress}&vs_currencies=usd`,
          { signal: AbortSignal.timeout(timeoutMs) },
        )
        if (!response.ok) {
          console.error(`CoinGecko returned ${response.status} for ${tokenAddress}`)
          return null
        }
        return response
      },
      catch: (cause) => cause,
    })
    if (res === null) return 0
    const data = (yield* Effect.tryPromise({
      try: () => res.json() as Promise<Record<string, { usd?: number }>>,
      catch: (cause) => cause,
    })) as Record<string, { usd?: number }>
    const entry = data[tokenAddress.toLowerCase()]
    const price = entry?.usd
    if (typeof price !== "number" || price <= 0) {
      console.error(`No valid price from CoinGecko for ${tokenAddress}`)
      return 0
    }
    return price
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => console.error(`fetchTokenPrice failed for ${tokenAddress}:`, error)).pipe(Effect.as(0)),
    ),
  )

export async function fetchTokenPrice(
  tokenAddress: string,
  chainId: string,
  timeoutMs: number = PRICE_FETCH_TIMEOUT_MS,
): Promise<number> {
  return runEffect(fetchTokenPriceEffect(tokenAddress, chainId, timeoutMs))
}

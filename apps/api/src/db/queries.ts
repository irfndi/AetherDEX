/**
 * AetherDEX typed query helpers
 */

import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { getAddress } from "viem"
import {
  type LiquidityEvent,
  type Pool,
  type PoolObservation,
  rowToLiquidityEvent,
  rowToLiquidityPosition,
  rowToPool,
  rowToPoolObservation,
  rowToToken,
  rowToTransaction,
  rowToUser,
  type Token,
  type Transaction,
} from "./schema"

/**
 * Read queries below use explicit column lists matching the rowTo* converters
 * (written out literally in each SELECT) — `SELECT *` ships unused columns
 * (e.g. tokens.source) on every row of every hot read.
 */

/** SQLite treats a negative LIMIT as unbounded and NaN errors — always emit a sane bounded limit. */
const clampLimit = (limit: number, fallback: number, max = 500): number =>
  Number.isFinite(limit) && limit >= 0 ? Math.min(Math.floor(limit), max) : fallback

/* ============ TOKENS ============ */

// D1 canonical storage form is lowercase; API-facing token addresses are
// EIP-55 checksummed. Lookups match case-insensitively (idx_tokens_lower_address
// from 0011 serves the LOWER() probe) and lists dedupe by lowercase address so
// case-variant duplicate rows serve each token once.
const toChecksummedAddress = (address: string): string => {
  try {
    return getAddress(address)
  } catch {
    return address
  }
}

const normalizeTokenRow = (row: Record<string, unknown>): Token => {
  const token = rowToToken(row)
  return { ...token, address: toChecksummedAddress(token.address) }
}

export const getTokenByAddress = (address: string, chainId = 1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows =
      yield* sql`SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens WHERE chain_id = ${chainId} AND LOWER(address) = LOWER(${address})`
    if (rows.length === 0) return null
    return normalizeTokenRow(rows[0] as Record<string, unknown>)
  })

export const listVerifiedTokens = (limit = 100, chainId = 1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    // Chain-qualified: without chain_id the (chain_id, is_verified, symbol)
    // index cannot seek and other chains' tokens leak into the result.
    const rows =
      yield* sql`SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens WHERE chain_id = ${chainId} AND is_verified = 1 ORDER BY symbol LIMIT ${clampLimit(limit, 100)}`
    const seen = new Set<string>()
    const tokens: Token[] = []
    for (const row of rows) {
      const token = normalizeTokenRow(row as Record<string, unknown>)
      const key = token.address.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      tokens.push(token)
    }
    return tokens
  })

export const upsertToken = (token: Omit<Token, "createdAt" | "updatedAt">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const canonical = token.address.toLowerCase()
    yield* sql`DELETE FROM tokens WHERE chain_id = ${token.chainId} AND LOWER(address) = LOWER(${canonical}) AND address <> ${canonical}`
    yield* sql`
      INSERT INTO tokens (chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at)
      VALUES (${token.chainId}, ${canonical}, ${token.symbol}, ${token.name}, ${token.decimals}, ${token.logoUrl}, ${token.isVerified ? 1 : 0}, ${token.isNative ? 1 : 0}, ${token.totalSupply}, ${Date.now()}, ${Date.now()})
      ON CONFLICT(chain_id, address) DO UPDATE SET
        symbol = excluded.symbol,
        name = excluded.name,
        decimals = excluded.decimals,
        logo_url = excluded.logo_url,
        is_verified = excluded.is_verified,
        total_supply = excluded.total_supply,
        updated_at = excluded.updated_at
    `
  })

/* ============ POOLS ============ */

export const getPoolById = (poolId: string, chainId = 1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows =
      yield* sql`SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools WHERE chain_id = ${chainId} AND pool_id = ${poolId}`
    if (rows.length === 0) return null
    return rowToPool(rows[0] as Record<string, unknown>)
  })

export const listActivePools = (limit = 50, chainId = 1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools
      WHERE chain_id = ${chainId} AND is_active = 1
      ORDER BY tvl_usd DESC
      LIMIT ${clampLimit(limit, 50)}
    `
    return rows.map((r) => rowToPool(r as Record<string, unknown>))
  })

export const upsertPool = (pool: Omit<Pool, "createdAt" | "updatedAt">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO pools (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
      VALUES (${pool.chainId}, ${pool.poolId}, ${pool.token0Address}, ${pool.token1Address}, ${pool.fee}, ${pool.tickSpacing}, ${pool.hookAddress}, ${pool.sqrtPriceX96}, ${pool.currentTick}, ${pool.liquidity}, ${pool.tvlUsd}, ${pool.volume24hUsd}, ${pool.fees24hUsd}, ${pool.isActive ? 1 : 0}, ${Date.now()}, ${Date.now()})
      ON CONFLICT(chain_id, pool_id) DO UPDATE SET
        sqrt_price_x96 = excluded.sqrt_price_x96,
        current_tick = excluded.current_tick,
        liquidity = excluded.liquidity,
        tvl_usd = excluded.tvl_usd,
        volume_24h_usd = excluded.volume_24h_usd,
        fees_24h_usd = excluded.fees_24h_usd,
        is_active = excluded.is_active,
        updated_at = excluded.updated_at
    `
  })

/* ============ TRANSACTIONS ============ */

export const getTransactionsByUser = (userAddress: string, limit = 50, chainId = 1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    // Chain-qualified: without chain_id the planner skip-scans
    // idx_tx_chain_user per chain and temp-sorts; with it, the index seek
    // already yields block_timestamp DESC order (measured 5x on fixture).
    const rows =
      yield* sql`SELECT id, chain_id, tx_hash, user_address, pool_id, tx_type, token_in, token_out, amount_in, amount_out, amount_usd, gas_used, gas_price, block_number, block_timestamp, status, created_at FROM transactions WHERE chain_id = ${chainId} AND user_address = ${userAddress} ORDER BY block_timestamp DESC LIMIT ${clampLimit(limit, 50)}`
    return rows.map((r) => rowToTransaction(r as Record<string, unknown>))
  })

export const insertTransaction = (tx: Omit<Transaction, "id" | "createdAt">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO transactions (chain_id, tx_hash, user_address, pool_id, tx_type, token_in, token_out, amount_in, amount_out, amount_usd, gas_used, gas_price, gas_cost_wei, block_number, block_timestamp, status, created_at)
      VALUES (${tx.chainId}, ${tx.txHash}, ${tx.userAddress}, ${tx.poolId}, ${tx.txType}, ${tx.tokenIn}, ${tx.tokenOut}, ${tx.amountIn}, ${tx.amountOut}, ${tx.amountUsd}, ${tx.gasUsed}, ${tx.gasPrice}, ${tx.gasCostWei ?? null}, ${tx.blockNumber}, ${tx.blockTimestamp}, ${tx.status}, ${Date.now()})
      ON CONFLICT(chain_id, tx_hash) DO NOTHING
    `
  })

/**
 * Backfill receipt gas on an already-recorded transaction (0012).
 * `gasCostWei` is derived here (gasUsed * gasPrice) so callers cannot store
 * an inconsistent triple. Returns whether a row matched.
 */
export const recordTransactionGas = (
  chainId: number,
  txHash: string,
  gas: { readonly gasUsed: number; readonly gasPrice: string },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const gasCostWei = (BigInt(gas.gasUsed) * BigInt(gas.gasPrice)).toString()
    const rows = yield* sql`
      UPDATE transactions
      SET gas_used = ${gas.gasUsed}, gas_price = ${gas.gasPrice}, gas_cost_wei = ${gasCostWei}
      WHERE chain_id = ${chainId} AND tx_hash = ${txHash}
      RETURNING id
    `
    return rows.length > 0
  })

/* ============ USERS ============ */

export const upsertUser = (address: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const nonce = crypto.randomUUID()
    yield* sql`
      INSERT INTO users (address, nonce, first_seen_at, last_active_at, tx_count, total_volume_usd)
      VALUES (${address}, ${nonce}, ${Date.now()}, ${Date.now()}, 0, 0)
      ON CONFLICT(address) DO UPDATE SET nonce = excluded.nonce, last_active_at = excluded.last_active_at
    `
    return nonce
  })

export const getUser = (address: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows =
      yield* sql`SELECT address, nonce, first_seen_at, last_active_at, tx_count, total_volume_usd FROM users WHERE address = ${address}`
    if (rows.length === 0) return null
    return rowToUser(rows[0] as Record<string, unknown>)
  })

/* ============ SWAP RECORD ============ */

export interface RecordSwapInput {
  chainId: number
  txHash: string
  userAddress: string
  poolId: string | null
  tokenIn: string | null
  tokenOut: string | null
  amountIn: string | null
  amountOut: string | null
  amountUsd: number | null
  blockNumber: number
  blockTimestamp: number
  /** Receipt enrichment from the indexer (0012); NULL when no receipt was available. */
  readonly gasUsed?: number | null
  readonly gasPrice?: string | null
  readonly gasCostWei?: string | null
}

export const recordSwap = (tx: RecordSwapInput) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO transactions
        (chain_id, tx_hash, user_address, pool_id, tx_type, token_in, token_out, amount_in, amount_out, amount_usd, gas_used, gas_price, gas_cost_wei, block_number, block_timestamp, status, created_at)
      VALUES (${tx.chainId}, ${tx.txHash}, ${tx.userAddress}, ${tx.poolId}, 'swap', ${tx.tokenIn}, ${tx.tokenOut}, ${tx.amountIn}, ${tx.amountOut}, ${tx.amountUsd}, ${tx.gasUsed ?? null}, ${tx.gasPrice ?? null}, ${tx.gasCostWei ?? null}, ${tx.blockNumber}, ${tx.blockTimestamp}, 'pending', ${Date.now()})
      ON CONFLICT(chain_id, tx_hash) DO NOTHING
    `
  })

export const insertLiquidityEvent = (event: Omit<LiquidityEvent, "id" | "createdAt">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO liquidity_events
        (chain_id, protocol, event_type, tx_hash, log_index, block_number, block_timestamp, pool_id, token_id,
         owner_address, tick_lower, tick_upper, liquidity_delta, amount0, amount1, gas_used, gas_price, gas_cost_wei, created_at)
      VALUES (${event.chainId}, ${event.protocol}, ${event.eventType}, ${event.txHash}, ${event.logIndex},
        ${event.blockNumber}, ${event.blockTimestamp}, ${event.poolId}, ${event.tokenId}, ${event.ownerAddress},
        ${event.tickLower}, ${event.tickUpper}, ${event.liquidityDelta}, ${event.amount0}, ${event.amount1},
        ${event.gasUsed ?? null}, ${event.gasPrice ?? null}, ${event.gasCostWei ?? null}, ${Date.now()})
      ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING
    `
  })

export const getIndexerCursor = (chainId: number, indexer: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT next_block FROM indexer_cursors
      WHERE chain_id = ${chainId} AND indexer = ${indexer}
    `
    return rows.length === 0 ? null : BigInt(String((rows[0] as { next_block: number | string }).next_block))
  })

export const setIndexerCursor = (chainId: number, indexer: string, nextBlock: bigint) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO indexer_cursors (chain_id, indexer, next_block, updated_at)
      VALUES (${chainId}, ${indexer}, ${nextBlock.toString()}, ${Date.now()})
      ON CONFLICT(chain_id, indexer) DO UPDATE SET
        next_block = MAX(next_block, excluded.next_block),
        updated_at = excluded.updated_at
    `
  })

export const listLiquidityEvents = (chainId: number, protocol: "v3" | "v4", tokenId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    // No LIMIT by design: position.service reduces the FULL event history to
    // rebuild position state, so truncating would corrupt reconciliation.
    // Boundedness comes from the (chain_id, protocol, token_id) scope — one
    // position's events, not the table.
    const rows = yield* sql`
      SELECT id, chain_id, protocol, event_type, tx_hash, log_index, block_number, block_timestamp,
             pool_id, token_id, owner_address, tick_lower, tick_upper, liquidity_delta, amount0, amount1,
             gas_used, gas_price, gas_cost_wei, created_at
      FROM liquidity_events
      WHERE chain_id = ${chainId} AND protocol = ${protocol} AND token_id = ${tokenId}
      ORDER BY block_number ASC, log_index ASC
    `
    return rows.map((row) => rowToLiquidityEvent(row as Record<string, unknown>))
  })

export type PositionUpdateResult = { readonly updated: true; readonly id: number } | { readonly updated: false }

export const updateLiquidityPosition = (input: {
  chainId: number
  tokenId: string
  ownerAddress: string
  liquidity: string
  amount0: string
  amount1: string
  fees0: string
  fees1: string
  costBasis0: string
  costBasis1: string
  isActive: boolean
  /** 0012 inputs; omitted/null keeps the stored value (COALESCE) so partial reconciles never wipe them. */
  readonly deposited0?: string | null
  readonly deposited1?: string | null
  readonly feesCollected0?: string | null
  readonly feesCollected1?: string | null
  readonly entryBlockNumber?: number | null
  readonly entryTick?: number | null
  readonly entrySqrtPriceX96?: string | null
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      UPDATE liquidity_positions
      SET user_address = ${input.ownerAddress}, liquidity = ${input.liquidity}, amount0 = ${input.amount0},
          amount1 = ${input.amount1}, fees_earned_token0 = ${input.fees0}, fees_earned_token1 = ${input.fees1},
          cost_basis_token0 = ${input.costBasis0}, cost_basis_token1 = ${input.costBasis1},
          deposited_amount0 = COALESCE(${input.deposited0 ?? null}, deposited_amount0),
          deposited_amount1 = COALESCE(${input.deposited1 ?? null}, deposited_amount1),
          fees_collected_token0 = COALESCE(${input.feesCollected0 ?? null}, fees_collected_token0),
          fees_collected_token1 = COALESCE(${input.feesCollected1 ?? null}, fees_collected_token1),
          entry_block_number = COALESCE(${input.entryBlockNumber ?? null}, entry_block_number),
          entry_tick = COALESCE(${input.entryTick ?? null}, entry_tick),
          entry_sqrt_price_x96 = COALESCE(${input.entrySqrtPriceX96 ?? null}, entry_sqrt_price_x96),
          is_active = ${input.isActive ? 1 : 0}, updated_at = ${Date.now()}
      WHERE chain_id = ${input.chainId} AND protocol = 'v3' AND token_id = ${input.tokenId}
      RETURNING id
    `
    const id = rows[0]?.id
    const result: PositionUpdateResult = typeof id === "number" ? { updated: true, id } : { updated: false }
    return result
  })

export const updateV4LiquidityPosition = (input: {
  chainId: number
  tokenId: string
  ownerAddress: string
  tickLower: number
  tickUpper: number
  liquidity: string
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      UPDATE liquidity_positions
      SET user_address = ${input.ownerAddress}, tick_lower = ${input.tickLower}, tick_upper = ${input.tickUpper},
          liquidity = ${input.liquidity}, is_active = 1, updated_at = ${Date.now()}
      WHERE chain_id = ${input.chainId} AND protocol = 'v4' AND token_id = ${input.tokenId}
      RETURNING id
    `
    const id = rows[0]?.id
    const result: PositionUpdateResult = typeof id === "number" ? { updated: true, id } : { updated: false }
    return result
  })

/* ============ POOL OBSERVATIONS (0012 profitability retention) ============ */

const OBSERVATION_COLUMNS =
  "id, chain_id, protocol, pool_id, block_number, block_timestamp, log_index, tx_hash, source_event, tick, sqrt_price_x96, liquidity, fee, amount0, amount1"

/**
 * Insert observations in batched multi-row statements so a swap-heavy
 * indexer batch stays within its D1 statement budget. Chunk size is capped
 * by D1's 100-bound-parameter-per-statement limit: 15 columns x 6 rows = 90
 * parameters (7 rows = 105 fails with "too many SQL variables"). Idempotent
 * via UNIQUE(chain_id, protocol, tx_hash, log_index) — re-indexing a range
 * (backfill) never duplicates rows.
 */
export const insertPoolObservations = (observations: readonly PoolObservation[]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const BATCH = 6
    for (let start = 0; start < observations.length; start += BATCH) {
      const chunk = observations.slice(start, start + BATCH).map((o) => ({
        chain_id: o.chainId,
        protocol: o.protocol,
        pool_id: o.poolId,
        block_number: o.blockNumber,
        block_timestamp: o.blockTimestamp,
        log_index: o.logIndex,
        tx_hash: o.txHash,
        source_event: o.sourceEvent,
        tick: o.tick,
        sqrt_price_x96: o.sqrtPriceX96,
        liquidity: o.liquidity,
        fee: o.fee,
        amount0: o.amount0,
        amount1: o.amount1,
        created_at: Date.now(),
      }))
      yield* sql`INSERT INTO pool_observations ${sql.insert(chunk as unknown as [Record<string, unknown>, ...Record<string, unknown>[]])} ON CONFLICT(chain_id, protocol, tx_hash, log_index) DO NOTHING`
    }
  })

/** Retained tick series for one (chain, protocol, pool), oldest first. Bounded by clampLimit. */
export const getPoolObservations = (
  chainId: number,
  protocol: "v3" | "v4",
  poolId: string,
  opts: { readonly fromBlock?: number; readonly toBlock?: number; readonly limit?: number } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const fromBlock = opts.fromBlock ?? 0
    const toBlock = opts.toBlock ?? Number.MAX_SAFE_INTEGER
    const rows = yield* sql`
      SELECT ${sql.unsafe(OBSERVATION_COLUMNS)} FROM pool_observations
      WHERE chain_id = ${chainId} AND protocol = ${protocol} AND pool_id = ${poolId}
        AND block_number >= ${fromBlock} AND block_number <= ${toBlock}
      ORDER BY block_number ASC, log_index ASC
      LIMIT ${clampLimit(opts.limit ?? 500, 500)}
    `
    return rows.map((r) => rowToPoolObservation(r as Record<string, unknown>))
  })

/** Latest observation at or before `blockNumber` (entry-tick snapshot source), or null. */
export const getPoolObservationAtOrBefore = (
  chainId: number,
  protocol: "v3" | "v4",
  poolId: string,
  blockNumber: number,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT ${sql.unsafe(OBSERVATION_COLUMNS)} FROM pool_observations
      WHERE chain_id = ${chainId} AND protocol = ${protocol} AND pool_id = ${poolId} AND block_number <= ${blockNumber}
      ORDER BY block_number DESC, log_index DESC
      LIMIT 1
    `
    return rows.length === 0 ? null : rowToPoolObservation(rows[0] as Record<string, unknown>)
  })

export interface Pool24hAggregates {
  readonly chainId: number
  readonly protocol: "v3" | "v4"
  readonly poolId: string
  readonly windowStartSeconds: number
  readonly windowEndSeconds: number
  readonly swapCount24h: number
  readonly observationCount24h: number
  /** Exact sums of |amount| over swap observations (bigints as strings). NOT USD. */
  readonly volumeToken0_24h: string
  readonly volumeToken1_24h: string
  /**
   * Estimated pool fees per token: |amountIn| * feePips / 1e6 summed per swap
   * (floor per swap). An estimate, not fee-growth accounting — the exact
   * per-swap fee split is not in the Swap event. Swaps with no known fee
   * tier (v3 rows without a pools.fee) are excluded and counted separately.
   */
  readonly estimatedFeesToken0_24h: string
  readonly estimatedFeesToken1_24h: string
  readonly unknownFeeSwapCount: number
  readonly firstTickInWindow: number | null
  readonly lastTickInWindow: number | null
  readonly lastSqrtPriceX96: string | null
  readonly lastBlockTimestamp: number | null
}

/**
 * Computed 24h aggregates from retained observations — the replacement for
 * the static pools.volume_24h_usd/fees_24h_usd columns (there is no retained
 * USD price series to value amounts with; see migration 0012).
 * Sums are BigInt-exact in TS (amounts can exceed SQLite's 64-bit INTEGER).
 */
export const getPool24hAggregates = (chainId: number, protocol: "v3" | "v4", poolId: string, nowSeconds: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const windowStart = nowSeconds - 86_400
    const rows = yield* sql`
      SELECT o.source_event, o.tick, o.sqrt_price_x96, o.block_timestamp, o.fee AS obs_fee, o.amount0, o.amount1,
             pools.fee AS pool_fee
      FROM pool_observations o
      LEFT JOIN pools ON pools.chain_id = o.chain_id AND pools.pool_id = o.pool_id
      WHERE o.chain_id = ${chainId} AND o.protocol = ${protocol} AND o.pool_id = ${poolId}
        AND o.block_timestamp >= ${windowStart} AND o.block_timestamp <= ${nowSeconds}
      ORDER BY o.block_number ASC, o.log_index ASC
    `
    let swapCount = 0
    let volume0 = 0n
    let volume1 = 0n
    let fees0 = 0n
    let fees1 = 0n
    let unknownFeeSwapCount = 0
    let firstTick: number | null = null
    let lastTick: number | null = null
    let lastSqrt: string | null = null
    let lastTs: number | null = null
    for (const raw of rows) {
      const row = raw as Record<string, unknown>
      const tick = row.tick as number
      if (firstTick === null) firstTick = tick
      lastTick = tick
      lastSqrt = row.sqrt_price_x96 as string
      lastTs = row.block_timestamp as number
      if (row.source_event !== "swap" || row.amount0 === null || row.amount1 === null) continue
      swapCount += 1
      const amount0 = BigInt(row.amount0 as string)
      const amount1 = BigInt(row.amount1 as string)
      volume0 += amount0 < 0n ? -amount0 : amount0
      volume1 += amount1 < 0n ? -amount1 : amount1
      const feePips = (row.obs_fee as number | null) ?? (row.pool_fee as number | null)
      // amount0 > 0n => token0 flowed INTO the pool: token0 is the fee-paying side.
      const inAmount = amount0 > 0n ? amount0 : amount1 > 0n ? amount1 : null
      if (inAmount === null) continue
      if (feePips === null) {
        unknownFeeSwapCount += 1
        continue
      }
      const feeAmount = (inAmount * BigInt(feePips)) / 1_000_000n
      if (amount0 > 0n) fees0 += feeAmount
      else fees1 += feeAmount
    }
    return {
      chainId,
      protocol,
      poolId,
      windowStartSeconds: windowStart,
      windowEndSeconds: nowSeconds,
      swapCount24h: swapCount,
      observationCount24h: rows.length,
      volumeToken0_24h: volume0.toString(),
      volumeToken1_24h: volume1.toString(),
      estimatedFeesToken0_24h: fees0.toString(),
      estimatedFeesToken1_24h: fees1.toString(),
      unknownFeeSwapCount,
      firstTickInWindow: firstTick,
      lastTickInWindow: lastTick,
      lastSqrtPriceX96: lastSqrt,
      lastBlockTimestamp: lastTs,
    } satisfies Pool24hAggregates
  })

export interface PositionProfitabilityInputs {
  readonly chainId: number
  readonly protocol: "v3" | "v4"
  readonly tokenId: string
  readonly poolId: string
  readonly ownerAddress: string
  readonly isActive: boolean
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
  /** Current holdings (v3 reducer amounts; v4 rows carry amounts only via recordPosition). */
  readonly amount0: string
  readonly amount1: string
  readonly depositedAmount0: string | null
  readonly depositedAmount1: string | null
  /** Remaining cost basis (v3: proportionally reduced on decrease). */
  readonly costBasisToken0: string
  readonly costBasisToken1: string
  readonly feesEarnedToken0: string
  readonly feesEarnedToken1: string
  readonly feesCollectedToken0: string | null
  readonly feesCollectedToken1: string | null
  readonly feesUsd: number | null
  readonly costBasisUsd: number | null
  readonly entryBlockNumber: number | null
  readonly entryTick: number | null
  readonly entrySqrtPriceX96: string | null
  /**
   * Net-of-gas input: sum of gas_cost_wei over this position's liquidity
   * events (v3 tokenId-keyed). NULL when no event has known gas — v4 events
   * carry no tokenId, so v4 gas is not position-attributable from logs.
   */
  readonly gasCostWeiTotal: string | null
  readonly gasKnownEventCount: number
  readonly gasEventCount: number
}

/** Fee/IL inputs + net-of-gas summary for one position, or null when no row exists. */
export const getPositionProfitabilityInputs = (chainId: number, protocol: "v3" | "v4", tokenId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT id, chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper,
             liquidity, amount0, amount1, fees_earned_token0, fees_earned_token1,
             cost_basis_token0, cost_basis_token1, deposited_amount0, deposited_amount1,
             fees_collected_token0, fees_collected_token1, entry_block_number, entry_tick, entry_sqrt_price_x96,
             fees_usd, cost_basis_usd, is_active, created_at, updated_at
      FROM liquidity_positions
      WHERE chain_id = ${chainId} AND protocol = ${protocol} AND token_id = ${tokenId}
    `
    if (rows.length === 0) return null
    const position = rowToLiquidityPosition(rows[0] as Record<string, unknown>)
    const gasRows = yield* sql`
      SELECT gas_cost_wei FROM liquidity_events
      WHERE chain_id = ${chainId} AND protocol = ${protocol} AND token_id = ${tokenId}
    `
    let gasTotal: bigint | null = null
    let gasKnown = 0
    for (const raw of gasRows) {
      const cost = (raw as Record<string, unknown>).gas_cost_wei as string | null
      if (cost === null) continue
      gasKnown += 1
      gasTotal = (gasTotal ?? 0n) + BigInt(cost)
    }
    const inputs: PositionProfitabilityInputs = {
      chainId: position.chainId,
      protocol: position.protocol,
      tokenId: position.tokenId ?? tokenId,
      poolId: position.poolId,
      ownerAddress: position.userAddress,
      isActive: position.isActive,
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity,
      amount0: position.amount0,
      amount1: position.amount1,
      depositedAmount0: position.depositedAmount0 ?? null,
      depositedAmount1: position.depositedAmount1 ?? null,
      costBasisToken0: position.costBasisToken0,
      costBasisToken1: position.costBasisToken1,
      feesEarnedToken0: position.feesEarnedToken0,
      feesEarnedToken1: position.feesEarnedToken1,
      feesCollectedToken0: position.feesCollectedToken0 ?? null,
      feesCollectedToken1: position.feesCollectedToken1 ?? null,
      feesUsd: position.feesUsd ?? null,
      costBasisUsd: position.costBasisUsd ?? null,
      entryBlockNumber: position.entryBlockNumber ?? null,
      entryTick: position.entryTick ?? null,
      entrySqrtPriceX96: position.entrySqrtPriceX96 ?? null,
      gasCostWeiTotal: gasTotal === null ? null : gasTotal.toString(),
      gasKnownEventCount: gasKnown,
      gasEventCount: gasRows.length,
    }
    return inputs
  })

/* ============ POSITION POLICIES (auto-recenter, 0005) ============ */

/**
 * One `position_policies` row (policy_type 'auto_recenter'). `positionId` is
 * the liquidity_positions row id as text — the cron keeper joins on
 * `CAST(lp.id AS TEXT) = pp.position_id` (workers/cron-handler.ts), so token
 * ids must never be substituted here.
 */
export interface PositionPolicy {
  readonly id: number
  readonly userAddress: string
  readonly positionId: string
  readonly poolId: string
  readonly policyType: string
  readonly isActive: boolean
  readonly lastRebalanceAt: number | null
  readonly rebalanceCount: number
  readonly minDriftBps: number
  readonly cooldownSeconds: number
  readonly createdAt: number
  readonly chainId: number
}

const POSITION_POLICY_COLUMNS =
  "id, user_address, position_id, pool_id, policy_type, is_active, last_rebalance_at, rebalance_count, min_drift_bps, cooldown_seconds, created_at, chain_id"

function rowToPositionPolicy(row: Record<string, unknown>): PositionPolicy {
  return {
    id: row.id as number,
    userAddress: row.user_address as string,
    positionId: row.position_id as string,
    poolId: row.pool_id as string,
    policyType: row.policy_type as string,
    isActive: Boolean(row.is_active),
    lastRebalanceAt: (row.last_rebalance_at as number | null) ?? null,
    rebalanceCount: (row.rebalance_count as number) ?? 0,
    minDriftBps: (row.min_drift_bps as number) ?? 500,
    cooldownSeconds: (row.cooldown_seconds as number) ?? 3600,
    createdAt: row.created_at as number,
    chainId: (row.chain_id as number) ?? 11155111,
  }
}

/**
 * The owned, active, chain-qualified position record a policy may attach to.
 * Ownership is case-insensitive on the address (SIWE sessions are checksummed,
 * indexed rows may not be); a missing row, another owner's row, an inactive
 * row, and a row on another chain are indistinguishable (null) so the API
 * never oracles which positions exist.
 */
export const getOwnedActivePosition = (chainId: number, positionRowId: number, userAddress: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT id, pool_id FROM liquidity_positions
      WHERE chain_id = ${chainId} AND id = ${positionRowId}
        AND LOWER(user_address) = LOWER(${userAddress}) AND is_active = 1
      LIMIT 1
    `
    if (rows.length === 0) return null
    const row = rows[0] as Record<string, unknown>
    return { id: row.id as number, poolId: row.pool_id as string }
  })

/** Owner-scoped policy lookup; another user's row reads as missing (null). */
export const getOwnedPositionPolicy = (chainId: number, policyId: number, userAddress: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT ${sql.unsafe(POSITION_POLICY_COLUMNS)} FROM position_policies
      WHERE chain_id = ${chainId} AND id = ${policyId} AND LOWER(user_address) = LOWER(${userAddress})
      LIMIT 1
    `
    return rows.length === 0 ? null : rowToPositionPolicy(rows[0] as Record<string, unknown>)
  })

export const listPositionPoliciesByUser = (chainId: number, userAddress: string, positionId?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows =
      positionId === undefined
        ? yield* sql`
            SELECT ${sql.unsafe(POSITION_POLICY_COLUMNS)} FROM position_policies
            WHERE chain_id = ${chainId} AND LOWER(user_address) = LOWER(${userAddress})
              AND policy_type = 'auto_recenter'
            ORDER BY created_at DESC
            LIMIT 100
          `
        : yield* sql`
            SELECT ${sql.unsafe(POSITION_POLICY_COLUMNS)} FROM position_policies
            WHERE chain_id = ${chainId} AND LOWER(user_address) = LOWER(${userAddress})
              AND policy_type = 'auto_recenter' AND position_id = ${positionId}
            ORDER BY created_at DESC
            LIMIT 100
          `
    return rows.map((r) => rowToPositionPolicy(r as Record<string, unknown>))
  })

/** Any existing auto-recenter policy for the position (active or not) — one policy per position. */
export const getPositionPolicyByPosition = (chainId: number, positionId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      SELECT ${sql.unsafe(POSITION_POLICY_COLUMNS)} FROM position_policies
      WHERE chain_id = ${chainId} AND position_id = ${positionId} AND policy_type = 'auto_recenter'
      LIMIT 1
    `
    return rows.length === 0 ? null : rowToPositionPolicy(rows[0] as Record<string, unknown>)
  })

export const insertPositionPolicy = (input: {
  readonly chainId: number
  readonly userAddress: string
  readonly positionId: string
  readonly poolId: string
  readonly minDriftBps: number
  readonly cooldownSeconds: number
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      INSERT INTO position_policies
        (user_address, position_id, pool_id, policy_type, is_active, last_rebalance_at,
         rebalance_count, min_drift_bps, cooldown_seconds, created_at, chain_id)
      VALUES (${input.userAddress}, ${input.positionId}, ${input.poolId}, 'auto_recenter', 1, NULL,
              0, ${input.minDriftBps}, ${input.cooldownSeconds}, ${Date.now()}, ${input.chainId})
      RETURNING ${sql.unsafe(POSITION_POLICY_COLUMNS)}
    `
    return rows.length === 0 ? null : rowToPositionPolicy(rows[0] as Record<string, unknown>)
  })

/**
 * Set drift/cooldown/active in one owner+chain-scoped UPDATE. Callers pass the
 * fully merged values (read-then-write in the service) so partial patches
 * never zero an untouched field.
 */
export const updatePositionPolicyValues = (
  chainId: number,
  policyId: number,
  userAddress: string,
  values: { readonly minDriftBps: number; readonly cooldownSeconds: number; readonly isActive: boolean },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      UPDATE position_policies
      SET min_drift_bps = ${values.minDriftBps}, cooldown_seconds = ${values.cooldownSeconds},
          is_active = ${values.isActive ? 1 : 0}
      WHERE chain_id = ${chainId} AND id = ${policyId} AND LOWER(user_address) = LOWER(${userAddress})
      RETURNING ${sql.unsafe(POSITION_POLICY_COLUMNS)}
    `
    return rows.length === 0 ? null : rowToPositionPolicy(rows[0] as Record<string, unknown>)
  })

/** Hard-delete one owned policy. Returns whether a row matched (RETURNING, not `changes` — the sql-d1 driver does not surface it). */
export const deletePositionPolicy = (chainId: number, policyId: number, userAddress: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql`
      DELETE FROM position_policies
      WHERE chain_id = ${chainId} AND id = ${policyId} AND LOWER(user_address) = LOWER(${userAddress})
      RETURNING id
    `
    return rows.length > 0
  })

export interface UserPositionProfitabilityInput {
  readonly chainId: number
  readonly protocol: "v3" | "v4"
  readonly tokenId: string | null
  readonly poolId: string
  readonly ownerAddress: string
  readonly isActive: boolean
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
  readonly amount0: string
  readonly amount1: string
  readonly depositedAmount0: string | null
  readonly depositedAmount1: string | null
  readonly costBasisToken0: string
  readonly costBasisToken1: string
  readonly feesEarnedToken0: string
  readonly feesEarnedToken1: string
  readonly feesCollectedToken0: string | null
  readonly feesCollectedToken1: string | null
  readonly feesUsd: number | null
  readonly costBasisUsd: number | null
  readonly entryBlockNumber: number | null
  readonly entryTick: number | null
  readonly entrySqrtPriceX96: string | null
  readonly poolToken0Address: string | null
  readonly poolToken1Address: string | null
  readonly poolToken0Symbol: string | null
  readonly poolToken1Symbol: string | null
  readonly poolFee: number | null
  readonly poolCurrentTick: number | null
  readonly poolCurrentSqrtPriceX96: string | null
  readonly gasCostWeiTotal: string | null
  readonly gasKnownEventCount: number
  readonly gasEventCount: number
}

/**
 * Bounded by-user profitability inputs in two queries total (positions +
 * their gas events), instead of one profitability query per position.
 * Active positions only, chain-qualified, newest first. NULL 0012 fields
 * stay NULL so callers can surface data gaps instead of inventing values.
 */
export const listUserPositionProfitabilityInputs = (chainId: number, ownerAddress: string, limit = 100) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const bounded = clampLimit(limit, 100, 200)
    const rows = yield* sql`
      SELECT liquidity_positions.token_id AS token_id, liquidity_positions.chain_id AS chain_id,
             liquidity_positions.protocol AS protocol, liquidity_positions.user_address AS user_address,
             liquidity_positions.pool_id AS pool_id, liquidity_positions.tick_lower AS tick_lower,
             liquidity_positions.tick_upper AS tick_upper, liquidity_positions.liquidity AS liquidity,
             liquidity_positions.amount0 AS amount0, liquidity_positions.amount1 AS amount1,
             liquidity_positions.fees_earned_token0 AS fees_earned_token0,
             liquidity_positions.fees_earned_token1 AS fees_earned_token1,
             liquidity_positions.cost_basis_token0 AS cost_basis_token0,
             liquidity_positions.cost_basis_token1 AS cost_basis_token1,
             liquidity_positions.deposited_amount0 AS deposited_amount0,
             liquidity_positions.deposited_amount1 AS deposited_amount1,
             liquidity_positions.fees_collected_token0 AS fees_collected_token0,
             liquidity_positions.fees_collected_token1 AS fees_collected_token1,
             liquidity_positions.entry_block_number AS entry_block_number,
             liquidity_positions.entry_tick AS entry_tick,
             liquidity_positions.entry_sqrt_price_x96 AS entry_sqrt_price_x96,
             liquidity_positions.fees_usd AS fees_usd, liquidity_positions.cost_basis_usd AS cost_basis_usd,
             liquidity_positions.is_active AS is_active,
             pools.token0_address AS pool_token0_address, pools.token1_address AS pool_token1_address,
             pools.fee AS pool_fee, pools.current_tick AS pool_current_tick,
             pools.sqrt_price_x96 AS pool_current_sqrt_price_x96,
             token0.symbol AS pool_token0_symbol, token1.symbol AS pool_token1_symbol
      FROM liquidity_positions
      LEFT JOIN pools ON pools.chain_id = liquidity_positions.chain_id AND pools.pool_id = liquidity_positions.pool_id
      LEFT JOIN tokens token0 ON token0.chain_id = liquidity_positions.chain_id
        AND token0.address = pools.token0_address
      LEFT JOIN tokens token1 ON token1.chain_id = liquidity_positions.chain_id
        AND token1.address = pools.token1_address
      WHERE liquidity_positions.chain_id = ${chainId}
        AND LOWER(liquidity_positions.user_address) = LOWER(${ownerAddress})
        AND liquidity_positions.is_active = 1
      ORDER BY liquidity_positions.created_at DESC
      LIMIT ${bounded}
    `
    const gasRows = yield* sql`
      SELECT liquidity_positions.protocol AS protocol, liquidity_positions.token_id AS token_id,
             liquidity_events.gas_cost_wei AS gas_cost_wei
      FROM liquidity_positions
      JOIN liquidity_events ON liquidity_events.chain_id = liquidity_positions.chain_id
        AND liquidity_events.protocol = liquidity_positions.protocol
        AND liquidity_events.token_id = liquidity_positions.token_id
      WHERE liquidity_positions.chain_id = ${chainId}
        AND LOWER(liquidity_positions.user_address) = LOWER(${ownerAddress})
        AND liquidity_positions.is_active = 1
        AND liquidity_positions.token_id IS NOT NULL
    `
    const gasByKey = new Map<string, { total: bigint | null; known: number; count: number }>()
    for (const raw of gasRows) {
      const row = raw as Record<string, unknown>
      const key = `${row.protocol as string}:${row.token_id as string}`
      const entry = gasByKey.get(key) ?? { total: null, known: 0, count: 0 }
      entry.count += 1
      const cost = row.gas_cost_wei as string | null
      if (cost !== null) {
        entry.known += 1
        entry.total = (entry.total ?? 0n) + BigInt(cost)
      }
      gasByKey.set(key, entry)
    }
    return rows.map((raw) => {
      const row = raw as Record<string, unknown>
      const position = rowToLiquidityPosition(row)
      const tokenId = position.tokenId ?? null
      const gas = tokenId === null ? undefined : gasByKey.get(`${position.protocol}:${tokenId}`)
      return {
        chainId: position.chainId,
        protocol: position.protocol,
        tokenId,
        poolId: position.poolId,
        ownerAddress: position.userAddress,
        isActive: position.isActive,
        tickLower: position.tickLower,
        tickUpper: position.tickUpper,
        liquidity: position.liquidity,
        amount0: position.amount0,
        amount1: position.amount1,
        depositedAmount0: position.depositedAmount0 ?? null,
        depositedAmount1: position.depositedAmount1 ?? null,
        costBasisToken0: position.costBasisToken0,
        costBasisToken1: position.costBasisToken1,
        feesEarnedToken0: position.feesEarnedToken0,
        feesEarnedToken1: position.feesEarnedToken1,
        feesCollectedToken0: position.feesCollectedToken0 ?? null,
        feesCollectedToken1: position.feesCollectedToken1 ?? null,
        feesUsd: position.feesUsd ?? null,
        costBasisUsd: position.costBasisUsd ?? null,
        entryBlockNumber: position.entryBlockNumber ?? null,
        entryTick: position.entryTick ?? null,
        entrySqrtPriceX96: position.entrySqrtPriceX96 ?? null,
        poolToken0Address: (row.pool_token0_address as string | null) ?? null,
        poolToken1Address: (row.pool_token1_address as string | null) ?? null,
        poolToken0Symbol: (row.pool_token0_symbol as string | null) ?? null,
        poolToken1Symbol: (row.pool_token1_symbol as string | null) ?? null,
        poolFee: (row.pool_fee as number | null) ?? null,
        poolCurrentTick: (row.pool_current_tick as number | null) ?? null,
        poolCurrentSqrtPriceX96: (row.pool_current_sqrt_price_x96 as string | null) ?? null,
        gasCostWeiTotal: gas?.total === null || gas === undefined ? null : gas.total.toString(),
        gasKnownEventCount: gas?.known ?? 0,
        gasEventCount: gas?.count ?? 0,
      } satisfies UserPositionProfitabilityInput
    })
  })

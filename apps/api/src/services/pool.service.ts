/**
 * AetherDEX Pool Service
 * Reads from D1 for indexed pool data + composes with on-chain V4 reads
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { getPool24hAggregates, type Pool24hAggregates } from "../db/queries"
import { rowToPool } from "../db/schema"

export type { Pool24hAggregates }

// --- Types ---

export interface PoolInfo {
  poolId: string
  token0Address: string
  token1Address: string
  fee: number
  tickSpacing: number
  hookAddress: string | null
  sqrtPriceX96: string
  currentTick: number
  liquidity: string
  tvlUsd: number
  volume24hUsd: number
  fees24hUsd: number
  isActive: boolean
  createdAt: number
  updatedAt: number
}

export interface PoolQueryOptions {
  chainId: number
  limit?: number
  offset?: number
  sortBy?: "tvl" | "volume" | "fees" | "created"
  sortDirection?: "asc" | "desc"
  filterByToken?: string
}

// --- Errors ---

/** Raised when a pool list read from D1 fails, so HTTP callers return 500 instead of 200 `[]`. */
export class PoolListError {
  readonly _tag = "PoolListError"
  constructor(readonly cause: string) {}
}

/** Raised when a single-pool read from D1 fails, so HTTP callers return 500 instead of 404 for a valid id. */
export class PoolReadError {
  readonly _tag = "PoolReadError"
  constructor(readonly cause: string) {}
}

// --- Service interface ---

export interface PoolService {
  readonly getPool: (poolId: string, chainId: number) => Effect.Effect<PoolInfo | null, PoolReadError>
  readonly listPools: (options: PoolQueryOptions) => Effect.Effect<PoolInfo[], PoolListError>
  readonly getPoolByTokens: (
    token0: string,
    token1: string,
    fee: number,
    chainId: number,
  ) => Effect.Effect<PoolInfo | null>
  readonly refreshPool: (poolId: string, chainId: number) => Effect.Effect<PoolInfo>
  /**
   * Computed 24h aggregates from retained pool observations (0012) --
   * exact token volumes + estimated fees. Replaces the static
   * pools.volume_24h_usd/fees_24h_usd columns (no USD price series exists).
   * `nowSeconds` defaults to the current unix time.
   */
  readonly getPool24hAggregates: (
    poolId: string,
    chainId: number,
    protocol: "v3" | "v4",
    nowSeconds?: number,
  ) => Effect.Effect<Pool24hAggregates, PoolReadError>
}

// --- Tag ---

export const PoolService = Context.Service<PoolService>("@aetherdex/PoolService")

// --- D1-backed implementation ---

const makePoolService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const getPool = (poolId: string, chainId: number): Effect.Effect<PoolInfo | null, PoolReadError, never> =>
    Effect.gen(function* () {
      const rows =
        (yield* sql`SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools WHERE chain_id = ${chainId} AND pool_id = ${poolId}`) as unknown as readonly Record<
          string,
          unknown
        >[]
      if (rows.length === 0) return null
      return rowToPool(rows[0] as Record<string, unknown>)
    }).pipe(Effect.catch((error) => Effect.fail(new PoolReadError(String(error)))))

  const listPools = (options: PoolQueryOptions): Effect.Effect<PoolInfo[], PoolListError, never> =>
    Effect.gen(function* () {
      // Clamp defensively: SQLite treats LIMIT -1 as "no limit" and LIMIT NaN errors;
      // the HTTP route validates already, but the service must never emit an unbounded query.
      const rawLimit = options.limit
      const limit =
        rawLimit === undefined || !Number.isFinite(rawLimit) || rawLimit < 0 ? 50 : Math.min(Math.floor(rawLimit), 200)
      const rawOffset = options.offset ?? 0
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0
      const sortBy = options.sortBy ?? "tvl"
      const sortDirection = options.sortDirection ?? "desc"
      const filterByToken = options.filterByToken
      const chainId = options.chainId

      const sortColumn: Record<string, string> = {
        tvl: "tvl_usd",
        volume: "volume_24h_usd",
        fees: "fees_24h_usd",
        created: "created_at",
      }
      const column = sortColumn[sortBy] ?? sortColumn.tvl
      const dir = sortDirection === "asc" ? "ASC" : "DESC"
      const col = column as string
      const direction = dir as string

      const rows = (yield* filterByToken
        ? sql`
          SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools
          WHERE chain_id = ${chainId} AND is_active = 1 AND (token0_address = ${filterByToken} OR token1_address = ${filterByToken})
          ORDER BY ${sql.unsafe(col)} ${sql.unsafe(direction)}
          LIMIT ${limit} OFFSET ${offset}
        `
        : sql`
          SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools
          WHERE chain_id = ${chainId} AND is_active = 1
          ORDER BY ${sql.unsafe(col)} ${sql.unsafe(direction)}
          LIMIT ${limit} OFFSET ${offset}
        `) as unknown as readonly Record<string, unknown>[]

      return rows.map((r: Record<string, unknown>) => rowToPool(r))
    }).pipe(Effect.catch((error) => Effect.fail(new PoolListError(String(error)))))

  const getPoolByTokens = (
    token0: string,
    token1: string,
    fee: number,
    chainId: number,
  ): Effect.Effect<PoolInfo | null, never, never> =>
    Effect.gen(function* () {
      const rows = (yield* sql`
        SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools
        WHERE chain_id = ${chainId} AND token0_address = ${token0} AND token1_address = ${token1} AND fee = ${fee}
        LIMIT 1
      `) as unknown as readonly Record<string, unknown>[]
      if (rows.length === 0) return null
      return rowToPool(rows[0] as Record<string, unknown>)
    }).pipe(Effect.catch(() => Effect.succeed(null as PoolInfo | null)))

  const refreshPool = (poolId: string, chainId: number): Effect.Effect<PoolInfo, never, never> =>
    Effect.gen(function* () {
      const rows =
        (yield* sql`SELECT chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at FROM pools WHERE chain_id = ${chainId} AND pool_id = ${poolId}`) as unknown as readonly Record<
          string,
          unknown
        >[]
      if (rows.length === 0) return yield* Effect.die(new Error(`Pool ${poolId} not found`))
      return rowToPool(rows[0] as Record<string, unknown>)
    }).pipe(Effect.catch(() => Effect.die(new Error("D1 query failed"))))

  const getPool24hAggregatesMethod = (
    poolId: string,
    chainId: number,
    protocol: "v3" | "v4",
    nowSeconds?: number,
  ): Effect.Effect<Pool24hAggregates, PoolReadError, never> =>
    getPool24hAggregates(chainId, protocol, poolId, nowSeconds ?? Math.floor(Date.now() / 1000)).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catch((error) => Effect.fail(new PoolReadError(String(error)))),
    )

  return {
    getPool,
    listPools,
    getPoolByTokens,
    refreshPool,
    getPool24hAggregates: getPool24hAggregatesMethod,
  }
})

// --- Live layer (requires SqlClient.SqlClient from D1) ---

export const PoolServiceLive = Layer.effect(PoolService, makePoolService)

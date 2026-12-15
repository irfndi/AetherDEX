/**
 * AetherDEX Position Service — Phase 0 G3
 * Liquidity-position reads/writes as an Effect service (Context.Service +
 * Layer.effect + SqlClient), so /positions HTTP handlers never touch raw D1.
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import {
  getPool24hAggregates as getPool24hAggregatesQuery,
  getPoolObservationAtOrBefore,
  getPositionProfitabilityInputs,
  listLiquidityEvents,
  listUserPositionProfitabilityInputs,
  type Pool24hAggregates,
  type PositionProfitabilityInputs,
  updateLiquidityPosition,
  updateV4LiquidityPosition,
} from "../db/queries"

export type { Pool24hAggregates, PositionProfitabilityInputs }

import { type LiquidityPosition, rowToLiquidityPosition } from "../db/schema"
import type { V3LiquidityEvent } from "./v3-liquidity-events"
import { reduceV3PositionEvents } from "./v3-position-reducer"
import type { V4PositionState } from "./v4-position-reader.service"

// --- Types ---

export interface RecordPositionInput {
  chainId?: number
  protocol?: "v3" | "v4"
  tokenId?: string
  userAddress: string
  poolId: string
  tickLower: number
  tickUpper: number
  liquidity: string
  amount0: string
  amount1: string
}

export type ProfitabilityDataStatus = "ready" | "partial" | "insufficient"
export type GasCoverage = "complete" | "partial" | "unknown"

export interface ProfitabilityPosition {
  readonly protocol: "v3" | "v4"
  readonly tokenId: string | null
  readonly poolId: string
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
  readonly inRange: boolean | null
  readonly tickMoveFromEntry: number | null
  readonly gasCostWeiTotal: string | null
  readonly gasKnownEventCount: number
  readonly gasEventCount: number
  readonly gasCoverage: GasCoverage
  readonly dataStatus: ProfitabilityDataStatus
  readonly dataGaps: readonly string[]
  readonly pool24h: Pool24hAggregates
}

export interface ProfitabilityTokenTotal {
  readonly tokenAddress: string | null
  readonly symbol: string | null
  readonly depositedTotal: string | null
  readonly depositedKnownCount: number
  readonly feesCollectedTotal: string | null
  readonly feesCollectedKnownCount: number
  readonly positionCount: number
}

export interface UserProfitability {
  readonly chainId: number
  readonly address: string
  readonly limit: number
  readonly truncated: boolean
  readonly generatedAtSeconds: number
  readonly positions: readonly ProfitabilityPosition[]
  readonly portfolio: {
    readonly positionCount: number
    readonly readyCount: number
    readonly partialCount: number
    readonly insufficientCount: number
    readonly gasCostWeiKnownTotal: string | null
    readonly gasKnownPositionCount: number
    readonly feesUsdKnownTotal: number | null
    readonly feesUsdKnownCount: number
    readonly costBasisUsdKnownTotal: number | null
    readonly costBasisUsdKnownCount: number
    readonly tokenTotals: readonly ProfitabilityTokenTotal[]
  }
  readonly pools24h: readonly Pool24hAggregates[]
}

// --- Errors ---

export class PositionListError {
  readonly _tag = "PositionListError"
  constructor(readonly cause: string) {}
}

export class RecordPositionError {
  readonly _tag = "RecordPositionError"
  constructor(readonly message: string) {}
}

// --- Service interface ---

export interface PositionService {
  readonly listByUser: (
    userAddress: string,
    limit?: number,
    chainId?: number,
    offset?: number,
  ) => Effect.Effect<LiquidityPosition[], PositionListError>
  readonly recordPosition: (input: RecordPositionInput) => Effect.Effect<number, RecordPositionError>
  readonly reconcileV3Position: (
    userAddress: string,
    tokenId: string,
    chainId: number,
  ) => Effect.Effect<LiquidityPosition | null, RecordPositionError>
  readonly reconcileV4Position: (
    userAddress: string,
    tokenId: string,
    chainId: number,
    state: V4PositionState,
  ) => Effect.Effect<number | null, RecordPositionError>
  /** Fee/IL inputs + net-of-gas summary for one position (0012), or null when unindexed. */
  readonly getProfitabilityInputs: (
    chainId: number,
    protocol: "v3" | "v4",
    tokenId: string,
  ) => Effect.Effect<PositionProfitabilityInputs | null, RecordPositionError>
  /**
   * By-user profitability over retained 0012 inputs: two bulk queries for
   * positions/gas, then one 24h aggregate per distinct pool. Raw token
   * amounts stay per-token; USD totals sum only rows whose reserved USD
   * fields are non-null (null when none are known).
   */
  readonly getProfitabilityByUser: (
    userAddress: string,
    chainId: number,
    limit?: number,
    nowSeconds?: number,
  ) => Effect.Effect<UserProfitability, RecordPositionError>
}

// --- Tag ---

export const PositionService = Context.Service<PositionService>("@aetherdex/PositionService")

// --- D1-backed implementation ---

const makePositionService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const listByUser = (
    userAddress: string,
    limit = 100,
    chainId = 1,
    offset = 0,
  ): Effect.Effect<LiquidityPosition[], PositionListError, never> =>
    Effect.gen(function* () {
      const rows = (yield* sql`
        SELECT liquidity_positions.*,
          pools.tick_spacing,
          pools.token0_address AS pool_token0_address,
          pools.token1_address AS pool_token1_address,
          pools.fee AS pool_fee,
          pools.hook_address AS pool_hook_address,
          pools.sqrt_price_x96 AS pool_sqrt_price_x96,
          pools.current_tick AS pool_current_tick,
          pools.liquidity AS pool_liquidity,
          token0.decimals AS pool_token0_decimals,
          token1.decimals AS pool_token1_decimals
        FROM liquidity_positions
        LEFT JOIN pools ON pools.chain_id = liquidity_positions.chain_id AND pools.pool_id = liquidity_positions.pool_id
        LEFT JOIN tokens token0 ON token0.chain_id = liquidity_positions.chain_id
          AND token0.address = pools.token0_address
        LEFT JOIN tokens token1 ON token1.chain_id = liquidity_positions.chain_id
          AND token1.address = pools.token1_address
        WHERE liquidity_positions.chain_id = ${chainId} AND user_address = ${userAddress} AND liquidity_positions.is_active = 1
        ORDER BY liquidity_positions.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `) as unknown as readonly Record<string, unknown>[]
      return rows.map((r: Record<string, unknown>) => rowToLiquidityPosition(r))
    }).pipe(Effect.catch((error) => Effect.fail(new PositionListError(String(error)))))

  const recordPosition = (input: RecordPositionInput): Effect.Effect<number, RecordPositionError, never> =>
    Effect.gen(function* () {
      const now = Date.now()
      const rows = (yield* sql`
        INSERT INTO liquidity_positions
          (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity, amount0, amount1,
           fees_earned_token0, fees_earned_token1, cost_basis_token0, cost_basis_token1,
           deposited_amount0, deposited_amount1, fees_collected_token0, fees_collected_token1,
           is_active, created_at, updated_at)
        VALUES (${input.chainId ?? 1}, ${input.protocol ?? "v4"}, ${input.tokenId ?? null}, ${input.userAddress}, ${input.poolId}, ${input.tickLower}, ${input.tickUpper}, ${input.liquidity}, ${input.amount0}, ${input.amount1}, '0', '0', ${input.amount0}, ${input.amount1}, ${input.amount0}, ${input.amount1}, '0', '0', 1, ${now}, ${now})
        RETURNING id
      `) as unknown as readonly Record<string, unknown>[]
      const id = rows[0]?.id
      if (typeof id !== "number") {
        return yield* Effect.fail(
          new RecordPositionError("INSERT INTO liquidity_positions returned no id — insert failed"),
        )
      }
      return id
    }).pipe(
      Effect.catch((error) =>
        error instanceof RecordPositionError ? Effect.fail(error) : Effect.fail(new RecordPositionError(String(error))),
      ),
    )

  const reconcileV3Position = (
    userAddress: string,
    tokenId: string,
    chainId: number,
  ): Effect.Effect<LiquidityPosition | null, RecordPositionError, never> =>
    Effect.gen(function* () {
      const events = yield* listLiquidityEvents(chainId, "v3", tokenId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      )
      const normalized: V3LiquidityEvent[] = events.map((event) => ({
        protocol: "v3",
        // v3 rows never carry 'donate' (v4-only, 0012); the cast narrows the DB union.
        eventType: event.eventType as V3LiquidityEvent["eventType"],
        txHash: event.txHash as `0x${string}`,
        logIndex: event.logIndex,
        blockNumber: event.blockNumber,
        poolId: event.poolId,
        tokenId: event.tokenId,
        ownerAddress: event.ownerAddress as `0x${string}` | null,
        tickLower: event.tickLower,
        tickUpper: event.tickUpper,
        liquidityDelta: event.liquidityDelta,
        amount0: event.amount0,
        amount1: event.amount1,
      }))
      const state = reduceV3PositionEvents(normalized).get(tokenId)
      if (!state || state.ownerAddress?.toLowerCase() !== userAddress.toLowerCase()) return null
      // Entry-tick snapshot (0012): nearest retained pool observation at or
      // before the first increase. Missing observation => tick fields stay
      // NULL (COALESCE in updateLiquidityPosition preserves prior values).
      let entryTick: number | null = null
      let entrySqrtPriceX96: string | null = null
      if (state.entryBlockNumber !== null) {
        const poolRows = (yield* sql`
          SELECT pool_id FROM liquidity_positions
          WHERE chain_id = ${chainId} AND protocol = 'v3' AND token_id = ${tokenId}
        `) as unknown as readonly Record<string, unknown>[]
        const poolId = poolRows[0]?.pool_id as string | undefined
        if (poolId) {
          const observation = yield* getPoolObservationAtOrBefore(chainId, "v3", poolId, state.entryBlockNumber).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          )
          entryTick = observation?.tick ?? null
          entrySqrtPriceX96 = observation?.sqrtPriceX96 ?? null
        }
      }
      const positionId = yield* updateLiquidityPosition({
        chainId,
        tokenId,
        ownerAddress: userAddress,
        liquidity: state.liquidity.toString(),
        amount0: state.amount0.toString(),
        amount1: state.amount1.toString(),
        fees0: state.fees0.toString(),
        fees1: state.fees1.toString(),
        costBasis0: state.costBasis0.toString(),
        costBasis1: state.costBasis1.toString(),
        isActive: state.isActive,
        deposited0: state.deposited0.toString(),
        deposited1: state.deposited1.toString(),
        feesCollected0: state.fees0.toString(),
        feesCollected1: state.fees1.toString(),
        entryBlockNumber: state.entryBlockNumber,
        entryTick,
        entrySqrtPriceX96,
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
      if (!positionId.updated) return null
      const rows = yield* sql`
        SELECT liquidity_positions.*, pools.tick_spacing
        FROM liquidity_positions LEFT JOIN pools ON pools.chain_id = liquidity_positions.chain_id AND pools.pool_id = liquidity_positions.pool_id
        WHERE liquidity_positions.id = ${positionId.id}
      `
      const row = rows[0]
      return row ? rowToLiquidityPosition(row as Record<string, unknown>) : null
    }).pipe(
      Effect.catch((error) =>
        error instanceof RecordPositionError ? Effect.fail(error) : Effect.fail(new RecordPositionError(String(error))),
      ),
    )

  const reconcileV4Position = (
    userAddress: string,
    tokenId: string,
    chainId: number,
    state: V4PositionState,
  ): Effect.Effect<number | null, RecordPositionError, never> =>
    state.owner.toLowerCase() !== userAddress.toLowerCase()
      ? Effect.succeed(null)
      : updateV4LiquidityPosition({
          chainId,
          tokenId,
          ownerAddress: userAddress,
          tickLower: state.tickLower,
          tickUpper: state.tickUpper,
          liquidity: state.liquidity.toString(),
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.map((result) => (result.updated ? result.id : null)),
          Effect.catch((error) =>
            Effect.fail(error instanceof RecordPositionError ? error : new RecordPositionError(String(error))),
          ),
        )

  const getProfitabilityInputs = (
    chainId: number,
    protocol: "v3" | "v4",
    tokenId: string,
  ): Effect.Effect<PositionProfitabilityInputs | null, RecordPositionError, never> =>
    getPositionProfitabilityInputs(chainId, protocol, tokenId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catch((error) =>
        Effect.fail(error instanceof RecordPositionError ? error : new RecordPositionError(String(error))),
      ),
    )

  const getProfitabilityByUser = (
    userAddress: string,
    chainId: number,
    limit = 100,
    nowSeconds?: number,
  ): Effect.Effect<UserProfitability, RecordPositionError, never> =>
    Effect.gen(function* () {
      const boundedLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(Math.floor(limit), 200) : 100
      const generatedAtSeconds = nowSeconds ?? Math.floor(Date.now() / 1000)
      const rowsPlusOne = yield* listUserPositionProfitabilityInputs(chainId, userAddress, boundedLimit + 1).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      )
      const truncated = rowsPlusOne.length > boundedLimit
      const rows = rowsPlusOne.slice(0, boundedLimit)

      const poolAggregates = new Map<string, Pool24hAggregates>()
      for (const row of rows) {
        const key = `${row.protocol}:${row.poolId}`
        if (poolAggregates.has(key)) continue
        const agg = yield* getPool24hAggregatesQuery(chainId, row.protocol, row.poolId, generatedAtSeconds).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        )
        poolAggregates.set(key, agg)
      }

      const positions: ProfitabilityPosition[] = rows.map((row) => {
        const gasCoverage: GasCoverage =
          row.gasEventCount === 0 ? "unknown" : row.gasKnownEventCount >= row.gasEventCount ? "complete" : "partial"
        const gaps: string[] = []
        if (row.tokenId === null) gaps.push("token_id_not_indexed")
        if (row.depositedAmount0 === null || row.depositedAmount1 === null) gaps.push("deposited_amounts_not_indexed")
        if (row.feesCollectedToken0 === null || row.feesCollectedToken1 === null) {
          gaps.push("fees_collected_not_indexed")
        }
        if (row.entryTick === null) gaps.push("entry_tick_not_indexed")
        if (row.poolCurrentTick === null) gaps.push("current_tick_not_indexed")
        if (gasCoverage === "unknown") gaps.push("gas_not_indexed")
        if (gasCoverage === "partial") gaps.push("gas_partially_indexed")
        if (row.feesUsd === null || row.costBasisUsd === null) gaps.push("usd_values_not_indexed")
        const coreMissing =
          row.depositedAmount0 === null ||
          row.depositedAmount1 === null ||
          row.feesCollectedToken0 === null ||
          row.feesCollectedToken1 === null
        const dataStatus: ProfitabilityDataStatus =
          row.tokenId === null || (coreMissing && row.depositedAmount0 === null && row.feesCollectedToken0 === null)
            ? "insufficient"
            : gaps.some((gap) => gap !== "usd_values_not_indexed")
              ? "partial"
              : "ready"
        return {
          protocol: row.protocol,
          tokenId: row.tokenId,
          poolId: row.poolId,
          tickLower: row.tickLower,
          tickUpper: row.tickUpper,
          liquidity: row.liquidity,
          amount0: row.amount0,
          amount1: row.amount1,
          depositedAmount0: row.depositedAmount0,
          depositedAmount1: row.depositedAmount1,
          costBasisToken0: row.costBasisToken0,
          costBasisToken1: row.costBasisToken1,
          feesEarnedToken0: row.feesEarnedToken0,
          feesEarnedToken1: row.feesEarnedToken1,
          feesCollectedToken0: row.feesCollectedToken0,
          feesCollectedToken1: row.feesCollectedToken1,
          feesUsd: row.feesUsd,
          costBasisUsd: row.costBasisUsd,
          entryBlockNumber: row.entryBlockNumber,
          entryTick: row.entryTick,
          entrySqrtPriceX96: row.entrySqrtPriceX96,
          poolToken0Address: row.poolToken0Address,
          poolToken1Address: row.poolToken1Address,
          poolToken0Symbol: row.poolToken0Symbol,
          poolToken1Symbol: row.poolToken1Symbol,
          poolFee: row.poolFee,
          poolCurrentTick: row.poolCurrentTick,
          poolCurrentSqrtPriceX96: row.poolCurrentSqrtPriceX96,
          inRange:
            row.poolCurrentTick === null
              ? null
              : row.poolCurrentTick >= row.tickLower && row.poolCurrentTick <= row.tickUpper,
          tickMoveFromEntry:
            row.entryTick === null || row.poolCurrentTick === null ? null : row.poolCurrentTick - row.entryTick,
          gasCostWeiTotal: row.gasCostWeiTotal,
          gasKnownEventCount: row.gasKnownEventCount,
          gasEventCount: row.gasEventCount,
          gasCoverage,
          dataStatus,
          dataGaps: gaps,
          pool24h: poolAggregates.get(`${row.protocol}:${row.poolId}`) as Pool24hAggregates,
        }
      })

      const tokenTotalMap = new Map<
        string,
        {
          tokenAddress: string | null
          symbol: string | null
          deposited: bigint | null
          depositedKnownCount: number
          feesCollected: bigint | null
          feesCollectedKnownCount: number
          positionCount: number
        }
      >()
      const addTokenLeg = (
        tokenAddress: string | null,
        symbol: string | null,
        deposited: string | null,
        feesCollected: string | null,
      ) => {
        const key = tokenAddress?.toLowerCase() ?? ""
        const entry =
          tokenTotalMap.get(key) ??
          ({
            tokenAddress,
            symbol,
            deposited: null,
            depositedKnownCount: 0,
            feesCollected: null,
            feesCollectedKnownCount: 0,
            positionCount: 0,
          } as {
            tokenAddress: string | null
            symbol: string | null
            deposited: bigint | null
            depositedKnownCount: number
            feesCollected: bigint | null
            feesCollectedKnownCount: number
            positionCount: number
          })
        entry.positionCount += 1
        if (entry.symbol === null && symbol !== null) entry.symbol = symbol
        if (deposited !== null) {
          entry.deposited = (entry.deposited ?? 0n) + BigInt(deposited)
          entry.depositedKnownCount += 1
        }
        if (feesCollected !== null) {
          entry.feesCollected = (entry.feesCollected ?? 0n) + BigInt(feesCollected)
          entry.feesCollectedKnownCount += 1
        }
        tokenTotalMap.set(key, entry)
      }
      let gasTotal: bigint | null = null
      let gasKnownPositionCount = 0
      let feesUsdTotal: number | null = null
      let feesUsdKnownCount = 0
      let costBasisUsdTotal: number | null = null
      let costBasisUsdKnownCount = 0
      for (const p of positions) {
        addTokenLeg(p.poolToken0Address, p.poolToken0Symbol, p.depositedAmount0, p.feesCollectedToken0)
        addTokenLeg(p.poolToken1Address, p.poolToken1Symbol, p.depositedAmount1, p.feesCollectedToken1)
        if (p.gasCostWeiTotal !== null) {
          gasTotal = (gasTotal ?? 0n) + BigInt(p.gasCostWeiTotal)
          gasKnownPositionCount += 1
        }
        if (p.feesUsd !== null) {
          feesUsdTotal = (feesUsdTotal ?? 0) + p.feesUsd
          feesUsdKnownCount += 1
        }
        if (p.costBasisUsd !== null) {
          costBasisUsdTotal = (costBasisUsdTotal ?? 0) + p.costBasisUsd
          costBasisUsdKnownCount += 1
        }
      }

      return {
        chainId,
        address: userAddress,
        limit: boundedLimit,
        truncated,
        generatedAtSeconds,
        positions,
        portfolio: {
          positionCount: positions.length,
          readyCount: positions.filter((p) => p.dataStatus === "ready").length,
          partialCount: positions.filter((p) => p.dataStatus === "partial").length,
          insufficientCount: positions.filter((p) => p.dataStatus === "insufficient").length,
          gasCostWeiKnownTotal: gasTotal === null ? null : gasTotal.toString(),
          gasKnownPositionCount,
          feesUsdKnownTotal: feesUsdTotal,
          feesUsdKnownCount,
          costBasisUsdKnownTotal: costBasisUsdTotal,
          costBasisUsdKnownCount,
          tokenTotals: [...tokenTotalMap.values()].map((entry) => ({
            tokenAddress: entry.tokenAddress,
            symbol: entry.symbol,
            depositedTotal: entry.deposited === null ? null : entry.deposited.toString(),
            depositedKnownCount: entry.depositedKnownCount,
            feesCollectedTotal: entry.feesCollected === null ? null : entry.feesCollected.toString(),
            feesCollectedKnownCount: entry.feesCollectedKnownCount,
            positionCount: entry.positionCount,
          })),
        },
        pools24h: [...poolAggregates.values()],
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.fail(error instanceof RecordPositionError ? error : new RecordPositionError(String(error))),
      ),
    )

  return {
    listByUser,
    recordPosition,
    reconcileV3Position,
    reconcileV4Position,
    getProfitabilityInputs,
    getProfitabilityByUser,
  }
})

// --- Live layer (requires SqlClient.SqlClient from D1) ---

export const PositionServiceLive = Layer.effect(PositionService, makePositionService)

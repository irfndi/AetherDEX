/**
 * BR compact wire format v1 — additive companion to schema.ts.
 *
 * The default representations (PoolListResponseSchema / TokenListResponseSchema
 * over HTTP+RPC) are unchanged. A client may negotiate `?compact=1` (or
 * `Accept: application/vnd.aetherdex.compact+json`) on the list endpoints; the
 * server then replies with the versioned shapes below and these decoders
 * reconstruct the full objects losslessly (docs/br-api.md has the byte counts
 * and the omission rules the API shaper in apps/api/src/lib/compact.ts uses).
 *
 * Tuple layouts (positional; JSON keys are not repeated per row):
 *   pool:  [poolId, token0Address, token1Address, fee, tickSpacing, hookAddress|null,
 *           sqrtPriceX96, currentTick, liquidity, tvlUsd, volume24hUsd, fees24hUsd,
 *           isActive, createdAt, updatedAt]            envelope: { v:1, chainId, pools }
 *   token: [address, symbol, name, decimals, logoUrl|null, isVerified, isNative,
 *           totalSupply|null] (+ [createdAt, updatedAt] when no envelope asOf)
 *                                                      envelope: { v:1, chainId, asOf?, tokens }
 *   order: [id, onchainOrderId|null, userAddress, poolId|null, orderType, zeroForOne,
 *           amountIn, minAmountOut, triggerPriceX18, twapWindow, slippageBps, deadline,
 *           status, createdAt, executedAt|null, executionTxHash|null, executionAmountOut|null]
 *                                                      envelope: { v:1, chainId, poolId?, orders }
 *   positions stay objects with the joined pool block deduped into
 *   `pools: { [poolId]: { token0Address?, token1Address?, token0Decimals?,
 *   token1Decimals?, fee?, hookAddress?, sqrtPriceX96?, currentTick?, liquidity?,
 *   tickSpacing? } }` and per-position defaults applied on decode
 *   (tokenId=null, fees/costBasis="0", isActive=true, updatedAt=createdAt).
 *           envelope: { v:1, chainId, user, pools, positions }
 */

import type { Pool, Token } from "./schema"

export type CompactPoolTuple = readonly [
  poolId: string,
  token0Address: string,
  token1Address: string,
  fee: number,
  tickSpacing: number,
  hookAddress: string | null,
  sqrtPriceX96: string,
  currentTick: number,
  liquidity: string,
  tvlUsd: number,
  volume24hUsd: number,
  fees24hUsd: number,
  isActive: boolean,
  createdAt: number,
  updatedAt: number,
]

export type CompactTokenTuple =
  | readonly [
      address: string,
      symbol: string,
      name: string,
      decimals: number,
      logoUrl: string | null,
      isVerified: boolean,
      isNative: boolean,
      totalSupply: string | null,
    ]
  | readonly [
      address: string,
      symbol: string,
      name: string,
      decimals: number,
      logoUrl: string | null,
      isVerified: boolean,
      isNative: boolean,
      totalSupply: string | null,
      createdAt: number,
      updatedAt: number,
    ]

export type CompactOrderTuple = readonly [
  id: number,
  onchainOrderId: string | null,
  userAddress: string,
  poolId: string | null,
  orderType: string,
  zeroForOne: boolean,
  amountIn: string,
  minAmountOut: string,
  triggerPriceX18: string,
  twapWindow: number,
  slippageBps: number,
  deadline: number,
  status: string,
  createdAt: number,
  executedAt: number | null,
  executionTxHash: string | null,
  executionAmountOut: string | null,
]

export interface CompactPositionPool {
  readonly token0Address?: string
  readonly token1Address?: string
  readonly token0Decimals?: number
  readonly token1Decimals?: number
  readonly fee?: number
  readonly hookAddress?: string
  readonly sqrtPriceX96?: string
  readonly currentTick?: number
  readonly liquidity?: string
  readonly tickSpacing?: number
}

export interface CompactPosition {
  readonly id: number
  readonly protocol: "v3" | "v4"
  readonly tokenId?: string
  readonly poolId: string
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
  readonly amount0: string
  readonly amount1: string
  readonly feesEarnedToken0?: string
  readonly feesEarnedToken1?: string
  readonly costBasisToken0?: string
  readonly costBasisToken1?: string
  readonly isActive?: boolean
  readonly createdAt: number
  readonly updatedAt?: number
}

/** Full position shape reconstructed by decodeCompactPositions (mirrors the API's LiquidityPosition). */
export interface DecodedPosition {
  readonly id: number
  readonly chainId: number
  readonly protocol: "v3" | "v4"
  readonly tokenId: string | null
  readonly userAddress: string
  readonly poolId: string
  readonly tickSpacing: number
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
  readonly amount0: string
  readonly amount1: string
  readonly feesEarnedToken0: string
  readonly feesEarnedToken1: string
  readonly costBasisToken0: string
  readonly costBasisToken1: string
  readonly isActive: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly poolToken0Address?: string | undefined
  readonly poolToken1Address?: string | undefined
  readonly poolToken0Decimals?: number | undefined
  readonly poolToken1Decimals?: number | undefined
  readonly poolFee?: number | undefined
  readonly poolHookAddress: string | null
  readonly poolSqrtPriceX96?: string | undefined
  readonly poolCurrentTick?: number | undefined
  readonly poolLiquidity?: string | undefined
}

/** Full tp-sl order shape reconstructed by decodeCompactOrders. */
export interface DecodedOrder {
  readonly id: number
  readonly onchainOrderId: string | null
  readonly userAddress: string
  readonly poolId: string
  readonly orderType: string
  readonly zeroForOne: boolean
  readonly amountIn: string
  readonly minAmountOut: string
  readonly triggerPriceX18: string
  readonly twapWindow: number
  readonly slippageBps: number
  readonly deadline: number
  readonly status: string
  readonly createdAt: number
  readonly executedAt: number | null
  readonly executionTxHash: string | null
  readonly executionAmountOut: string | null
  readonly chainId: number
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

function reqRecord(v: unknown, what: string): Record<string, unknown> {
  if (!isRecord(v) || v.v !== 1) throw new TypeError(`Invalid compact payload (${what}): expected { v: 1, ... }`)
  return v
}

function reqArray(v: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(v)) throw new TypeError(`Invalid compact payload (${what}): expected an array`)
  return v
}

/** Decode compact pools -> the shared Pool shape (`count` is re-derived from length; per-pool chainId lives in the envelope). */
export function decodeCompactPoolList(json: unknown): { pools: Pool[]; count: number } {
  const env = reqRecord(json, "pools")
  const pools = reqArray(env.pools, "pools").map((row) => {
    const t = row as CompactPoolTuple
    if (!Array.isArray(t) || t.length !== 15) throw new TypeError("Invalid compact pool tuple (expected 15 fields)")
    return {
      poolId: t[0],
      token0Address: t[1],
      token1Address: t[2],
      fee: t[3],
      tickSpacing: t[4],
      hookAddress: t[5],
      sqrtPriceX96: t[6],
      currentTick: t[7],
      liquidity: t[8],
      tvlUsd: t[9],
      volume24hUsd: t[10],
      fees24hUsd: t[11],
      isActive: t[12],
      createdAt: t[13],
      updatedAt: t[14],
    } satisfies Pool
  })
  return { pools, count: pools.length }
}

/** Decode compact tokens -> the shared Token shape (chainId/asOf come from the envelope). */
export function decodeCompactTokenList(json: unknown): { tokens: Token[]; count: number } {
  const env = reqRecord(json, "tokens")
  if (typeof env.chainId !== "number") throw new TypeError("Invalid compact tokens: envelope chainId required")
  const asOf = typeof env.asOf === "number" ? env.asOf : undefined
  const tokens = reqArray(env.tokens, "tokens").map((row) => {
    const t = row as CompactTokenTuple
    if (!Array.isArray(t) || (t.length !== 8 && t.length !== 10)) {
      throw new TypeError("Invalid compact token tuple (expected 8 or 10 fields)")
    }
    return {
      chainId: env.chainId as number,
      address: t[0],
      symbol: t[1],
      name: t[2],
      decimals: t[3],
      logoUrl: t[4],
      isVerified: t[5],
      isNative: t[6],
      totalSupply: t[7],
      createdAt: asOf ?? (t[8] as number),
      updatedAt: asOf ?? (t[9] as number),
    } satisfies Token
  })
  return { tokens, count: tokens.length }
}

/** Decode compact positions -> full position objects (envelope user/chainId + pools map re-expanded). */
export function decodeCompactPositions(json: unknown): { positions: DecodedPosition[]; count: number } {
  const env = reqRecord(json, "positions")
  if (typeof env.chainId !== "number" || typeof env.user !== "string" || !isRecord(env.pools)) {
    throw new TypeError("Invalid compact positions: envelope chainId/user/pools required")
  }
  const pools = env.pools as Record<string, CompactPositionPool>
  const positions = reqArray(env.positions, "positions").map((row) => {
    const p = row as CompactPosition
    const pool = pools[p.poolId]
    return {
      id: p.id,
      chainId: env.chainId as number,
      protocol: p.protocol,
      tokenId: p.tokenId ?? null,
      userAddress: env.user as string,
      poolId: p.poolId,
      tickSpacing: pool?.tickSpacing ?? 0,
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      liquidity: p.liquidity,
      amount0: p.amount0,
      amount1: p.amount1,
      feesEarnedToken0: p.feesEarnedToken0 ?? "0",
      feesEarnedToken1: p.feesEarnedToken1 ?? "0",
      costBasisToken0: p.costBasisToken0 ?? "0",
      costBasisToken1: p.costBasisToken1 ?? "0",
      isActive: p.isActive ?? true,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt ?? p.createdAt,
      poolToken0Address: pool?.token0Address,
      poolToken1Address: pool?.token1Address,
      poolToken0Decimals: pool?.token0Decimals,
      poolToken1Decimals: pool?.token1Decimals,
      poolFee: pool?.fee,
      poolHookAddress: pool?.hookAddress ?? null,
      poolSqrtPriceX96: pool?.sqrtPriceX96,
      poolCurrentTick: pool?.currentTick,
      poolLiquidity: pool?.liquidity,
    } satisfies DecodedPosition
  })
  return { positions, count: positions.length }
}

/** Decode compact orders -> full order objects (poolId slot falls back to the envelope; chainId from envelope). */
export function decodeCompactOrders(json: unknown): { orders: DecodedOrder[]; count: number } {
  const env = reqRecord(json, "orders")
  if (typeof env.chainId !== "number") throw new TypeError("Invalid compact orders: envelope chainId required")
  const orders = reqArray(env.orders, "orders").map((row) => {
    const t = row as CompactOrderTuple
    if (!Array.isArray(t) || t.length !== 17) throw new TypeError("Invalid compact order tuple (expected 17 fields)")
    const poolId = t[3] ?? (typeof env.poolId === "string" ? env.poolId : null)
    if (poolId === null) throw new TypeError("Invalid compact order: poolId missing from tuple and envelope")
    return {
      id: t[0],
      onchainOrderId: t[1],
      userAddress: t[2],
      poolId,
      orderType: t[4],
      zeroForOne: t[5],
      amountIn: t[6],
      minAmountOut: t[7],
      triggerPriceX18: t[8],
      twapWindow: t[9],
      slippageBps: t[10],
      deadline: t[11],
      status: t[12],
      createdAt: t[13],
      executedAt: t[14],
      executionTxHash: t[15],
      executionAmountOut: t[16],
      chainId: env.chainId as number,
    } satisfies DecodedOrder
  })
  return { orders, count: orders.length }
}

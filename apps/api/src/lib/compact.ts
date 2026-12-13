/**
 * BR: opt-in compact wire shaping for list/quote responses.
 *
 * Negotiated per request (`?compact=1` or `Accept: ...vnd.aetherdex.compact...`);
 * the default representation is unchanged, so the @effect/rpc typed contract
 * (packages/shared PoolListResponseSchema / TokenListResponseSchema) is untouched.
 * Compact payloads are versioned (`v: 1`) and lossless: `@aetherdex/shared`
 * `compact.ts` decoders reconstruct the full objects (see docs/br-api.md).
 *
 * Encoding (v1):
 *   - pools/tokens/orders rows are positional tuples (JSON keys are ~40-50% of
 *     a legacy row and repeat verbatim); positions keep objects (their win is
 *     deduping the joined pool block into a map, not key removal).
 *   - single-chain list routes hoist chainId into the envelope (the SQL already
 *     filters `chain_id = <env chain>`); the token list additionally hoists its
 *     shared cache stamp as `asOf` when every row carries it (canonical-list
 *     path: createdAt == updatedAt == refresh time for all rows).
 *   - positions hoist the requested userAddress and dedupe pool join fields
 *     into `pools: { [poolId]: {...} }`; fields equal to their decoder default
 *     are omitted (isActive=true, tokenId=null, fees/costBasis="0",
 *     updatedAt==createdAt).
 *   - orders carry `null` in the poolId slot when the envelope hoists it
 *     (by-pool route); execution fields and onchainOrderId stay explicit nulls.
 *   - the immutable ZERO protocolFee breakdown is dropped from quote bodies
 *     (absent ⇒ the zero breakdown in src/lib/protocol-fee.ts).
 */

export interface CompactPoolInput {
  readonly chainId?: number
  readonly poolId: string
  readonly token0Address: string
  readonly token1Address: string
  readonly fee: number
  readonly tickSpacing: number
  readonly hookAddress: string | null
  readonly sqrtPriceX96: string
  readonly currentTick: number
  readonly liquidity: string
  readonly tvlUsd: number
  readonly volume24hUsd: number
  readonly fees24hUsd: number
  readonly isActive: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CompactTokenInput {
  readonly chainId: number
  readonly address: string
  readonly symbol: string
  readonly name: string
  readonly decimals: number
  readonly logoUrl: string | null
  readonly isVerified: boolean
  readonly isNative: boolean
  readonly totalSupply: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CompactPositionInput {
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
  readonly poolToken0Address?: string
  readonly poolToken1Address?: string
  readonly poolToken0Decimals?: number
  readonly poolToken1Decimals?: number
  readonly poolFee?: number
  readonly poolHookAddress?: string | null
  readonly poolSqrtPriceX96?: string
  readonly poolCurrentTick?: number
  readonly poolLiquidity?: string
}

export interface CompactOrderInput {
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

/** Minimal structural view of the Hono context the negotiation reads. */
export interface CompactRequestLike {
  readonly req: {
    readonly query: (name: string) => string | undefined
    readonly header: (name: string) => string | undefined
  }
}

/** True when the client asked for the compact representation (?compact=1 or the vnd Accept type). */
export function wantsCompact(c: CompactRequestLike): boolean {
  const q = c.req.query("compact")
  if (q === "1" || q === "true") return true
  return (c.req.header("accept") ?? "").includes("vnd.aetherdex.compact")
}

/** Pool tuple: [poolId, token0, token1, fee, tickSpacing, hook|null, sqrtPriceX96, currentTick, liquidity, tvlUsd, volume24hUsd, fees24hUsd, isActive, createdAt, updatedAt] */
export function compactPoolList(pools: readonly CompactPoolInput[], chainId: number) {
  return {
    v: 1 as const,
    chainId,
    pools: pools.map(
      (p) =>
        [
          p.poolId,
          p.token0Address,
          p.token1Address,
          p.fee,
          p.tickSpacing,
          p.hookAddress,
          p.sqrtPriceX96,
          p.currentTick,
          p.liquidity,
          p.tvlUsd,
          p.volume24hUsd,
          p.fees24hUsd,
          p.isActive,
          p.createdAt,
          p.updatedAt,
        ] as const,
    ),
  }
}

/**
 * Token tuple base: [address, symbol, name, decimals, logoUrl|null, isVerified, isNative, totalSupply|null].
 * When every row shares a createdAt==updatedAt stamp it is hoisted as envelope
 * `asOf` and tuples stay at base length; otherwise [createdAt, updatedAt] is appended.
 */
export function compactTokenList(tokens: readonly CompactTokenInput[], chainId: number) {
  const first = tokens[0]
  const asOf =
    first !== undefined && tokens.every((t) => t.createdAt === t.updatedAt && t.createdAt === first.createdAt)
      ? first.createdAt
      : undefined
  return {
    v: 1 as const,
    chainId,
    ...(asOf === undefined ? {} : { asOf }),
    tokens: tokens.map((t) => {
      const base = [
        t.address,
        t.symbol,
        t.name,
        t.decimals,
        t.logoUrl,
        t.isVerified,
        t.isNative,
        t.totalSupply,
      ] as const
      return asOf === undefined ? [...base, t.createdAt, t.updatedAt] : base
    }),
  }
}

export function compactPositions(
  positions: readonly CompactPositionInput[],
  opts: { readonly chainId: number; readonly user: string },
) {
  const pools: Record<string, Record<string, unknown>> = {}
  for (const p of positions) {
    if (pools[p.poolId]) continue
    const entry: Record<string, unknown> = {}
    if (p.poolToken0Address !== undefined) entry.token0Address = p.poolToken0Address
    if (p.poolToken1Address !== undefined) entry.token1Address = p.poolToken1Address
    if (p.poolToken0Decimals !== undefined) entry.token0Decimals = p.poolToken0Decimals
    if (p.poolToken1Decimals !== undefined) entry.token1Decimals = p.poolToken1Decimals
    if (p.poolFee !== undefined) entry.fee = p.poolFee
    if (p.poolHookAddress != null) entry.hookAddress = p.poolHookAddress
    if (p.poolSqrtPriceX96 !== undefined) entry.sqrtPriceX96 = p.poolSqrtPriceX96
    if (p.poolCurrentTick !== undefined) entry.currentTick = p.poolCurrentTick
    if (p.poolLiquidity !== undefined) entry.liquidity = p.poolLiquidity
    if (p.tickSpacing !== 0) entry.tickSpacing = p.tickSpacing
    if (Object.keys(entry).length > 0) pools[p.poolId] = entry
  }
  return {
    v: 1 as const,
    chainId: opts.chainId,
    user: opts.user,
    pools,
    positions: positions.map((p) => ({
      id: p.id,
      protocol: p.protocol,
      ...(p.tokenId === null ? {} : { tokenId: p.tokenId }),
      poolId: p.poolId,
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      liquidity: p.liquidity,
      amount0: p.amount0,
      amount1: p.amount1,
      ...(p.feesEarnedToken0 === "0" ? {} : { feesEarnedToken0: p.feesEarnedToken0 }),
      ...(p.feesEarnedToken1 === "0" ? {} : { feesEarnedToken1: p.feesEarnedToken1 }),
      ...(p.costBasisToken0 === "0" ? {} : { costBasisToken0: p.costBasisToken0 }),
      ...(p.costBasisToken1 === "0" ? {} : { costBasisToken1: p.costBasisToken1 }),
      ...(p.isActive ? {} : { isActive: p.isActive }),
      createdAt: p.createdAt,
      ...(p.updatedAt === p.createdAt ? {} : { updatedAt: p.updatedAt }),
    })),
  }
}

/**
 * Order tuple: [id, onchainOrderId|null, userAddress, poolId|null, orderType, zeroForOne,
 * amountIn, minAmountOut, triggerPriceX18, twapWindow, slippageBps, deadline, status,
 * createdAt, executedAt|null, executionTxHash|null, executionAmountOut|null].
 * poolId slot is null when the envelope hoists it (by-pool route passes opts.poolId).
 */
export function compactOrders(
  orders: readonly CompactOrderInput[],
  opts: { readonly chainId: number; readonly poolId?: string },
) {
  return {
    v: 1 as const,
    chainId: opts.chainId,
    ...(opts.poolId === undefined ? {} : { poolId: opts.poolId }),
    orders: orders.map(
      (o) =>
        [
          o.id,
          o.onchainOrderId,
          o.userAddress,
          opts.poolId === undefined ? o.poolId : null,
          o.orderType,
          o.zeroForOne,
          o.amountIn,
          o.minAmountOut,
          o.triggerPriceX18,
          o.twapWindow,
          o.slippageBps,
          o.deadline,
          o.status,
          o.createdAt,
          o.executedAt,
          o.executionTxHash,
          o.executionAmountOut,
        ] as const,
    ),
  }
}

/**
 * Drop the immutable ZERO protocolFee breakdown from a quote/build body.
 * Absent `protocolFee` in compact mode means the zero breakdown
 * (ZERO_PROTOCOL_FEE_BREAKDOWN in src/lib/protocol-fee.ts) — the rate fields
 * cannot change (immutable on-chain), so restating them per quote is pure waste.
 */
export function stripZeroProtocolFee<T extends { readonly protocolFee?: unknown }>(body: T): T {
  const fee = body.protocolFee as { chargedHere?: unknown; amounts?: unknown } | undefined
  if (fee && fee.chargedHere === false && Array.isArray(fee.amounts) && fee.amounts.length === 0) {
    const { protocolFee: _dropped, ...rest } = body
    return rest as T
  }
  return body
}

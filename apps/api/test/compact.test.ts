/**
 * BR compact shapers (src/lib/compact.ts) round-tripped through the shared
 * decoders (packages/shared compact.ts) — shaper and decoder must agree
 * field-for-field, and compact JSON must actually be smaller.
 */
import {
  decodeCompactOrders,
  decodeCompactPoolList,
  decodeCompactPositions,
  decodeCompactTokenList,
} from "@aetherdex/shared"
import { describe, expect, it } from "vitest"
import {
  compactOrders,
  compactPoolList,
  compactPositions,
  compactTokenList,
  stripZeroProtocolFee,
  wantsCompact,
} from "../src/lib/compact"
import { ZERO_PROTOCOL_FEE_BREAKDOWN } from "../src/lib/protocol-fee"

const POOL_ID = `0x${"ab".repeat(32)}`
const TOKEN_A = `0x${"a1".repeat(20)}`
const TOKEN_B = `0x${"b2".repeat(20)}`
const USER = `0x${"c3".repeat(20)}`
const CHAIN = 11155111

const pool = {
  chainId: CHAIN,
  poolId: POOL_ID,
  token0Address: TOKEN_A,
  token1Address: TOKEN_B,
  fee: 3000,
  tickSpacing: 60,
  hookAddress: null,
  sqrtPriceX96: "340282366920938463463374607431768211456",
  currentTick: -42,
  liquidity: "12345",
  tvlUsd: 1000.5,
  volume24hUsd: 200.25,
  fees24hUsd: 3.5,
  isActive: true,
  createdAt: 1710000000000,
  updatedAt: 1710000003600000,
}

const token = {
  chainId: 1,
  address: TOKEN_A,
  symbol: "WETH",
  name: "Wrapped Ether",
  decimals: 18,
  logoUrl: "https://x.test/weth.png",
  isVerified: true,
  isNative: false,
  totalSupply: null,
  createdAt: 1710000000000,
  updatedAt: 1710000000000,
}

describe("compactPoolList", () => {
  it("round-trips through the shared decoder (shared Pool shape drops per-row chainId)", () => {
    const { chainId: _c, ...sharedPool } = pool
    const compact = compactPoolList([pool], CHAIN)
    expect(decodeCompactPoolList(compact)).toEqual({ pools: [sharedPool], count: 1 })
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify({ pools: [pool], count: 1 }).length)
  })
})

describe("compactTokenList", () => {
  it("hoists the shared asOf stamp and round-trips", () => {
    const compact = compactTokenList([token], 1)
    expect(compact).toMatchObject({ v: 1, chainId: 1, asOf: 1710000000000 })
    expect(decodeCompactTokenList(compact)).toEqual({ tokens: [token], count: 1 })
  })

  it("appends per-token timestamps when rows do not share one stamp", () => {
    const other = { ...token, createdAt: 1710000001000, updatedAt: 1710000002000 }
    const compact = compactTokenList([token, other], 1)
    expect(compact.asOf).toBeUndefined()
    expect(decodeCompactTokenList(compact).tokens).toEqual([token, other])
  })
})

describe("compactPositions", () => {
  const position = {
    id: 7,
    chainId: CHAIN,
    protocol: "v4" as const,
    tokenId: null,
    userAddress: USER,
    poolId: POOL_ID,
    tickSpacing: 60,
    tickLower: -60,
    tickUpper: 120,
    liquidity: "999",
    amount0: "1",
    amount1: "2",
    feesEarnedToken0: "0",
    feesEarnedToken1: "5",
    costBasisToken0: "0",
    costBasisToken1: "0",
    isActive: true,
    createdAt: 1710000000000,
    updatedAt: 1710000000000,
    poolToken0Address: TOKEN_A,
    poolToken1Address: TOKEN_B,
    poolToken0Decimals: 18,
    poolToken1Decimals: 6,
    poolFee: 3000,
    poolHookAddress: null,
    poolSqrtPriceX96: "777",
    poolCurrentTick: 10,
    poolLiquidity: "888",
  }

  it("round-trips through the shared decoder and dedupes the pool block", () => {
    const compact = compactPositions([position, { ...position, id: 8 }], { chainId: CHAIN, user: USER })
    expect(Object.keys(compact.pools)).toEqual([POOL_ID])
    expect(decodeCompactPositions(compact).positions).toEqual([position, { ...position, id: 8 }])
  })
})

describe("compactOrders", () => {
  const order = {
    id: 1,
    onchainOrderId: "9",
    userAddress: USER,
    poolId: POOL_ID,
    orderType: "take_profit",
    zeroForOne: true,
    amountIn: "100",
    minAmountOut: "90",
    triggerPriceX18: "200",
    twapWindow: 300,
    slippageBps: 50,
    deadline: 999,
    status: "pending",
    createdAt: 1710000000000,
    executedAt: null,
    executionTxHash: null,
    executionAmountOut: null,
    chainId: CHAIN,
  }

  it("round-trips with envelope-hoisted poolId (by-pool route)", () => {
    const compact = compactOrders([order], { chainId: CHAIN, poolId: POOL_ID })
    expect(decodeCompactOrders(compact).orders).toEqual([order])
  })

  it("round-trips with per-tuple poolId (by-user route)", () => {
    const compact = compactOrders([order], { chainId: CHAIN })
    expect(decodeCompactOrders(compact).orders).toEqual([order])
  })
})

describe("stripZeroProtocolFee", () => {
  it("drops only the zero breakdown, keeps charged breakdowns untouched", () => {
    const quote = { amountOut: "1", protocolFee: ZERO_PROTOCOL_FEE_BREAKDOWN }
    expect(stripZeroProtocolFee(quote)).toEqual({ amountOut: "1" })
    const charged = { amountOut: "1", protocolFee: { chargedHere: true, amounts: [{ token: null }] } }
    expect(stripZeroProtocolFee(charged)).toBe(charged)
    const noFee = { amountOut: "1" }
    expect(stripZeroProtocolFee(noFee)).toBe(noFee)
  })
})

describe("wantsCompact", () => {
  const ctx = (query: string | undefined, accept?: string) => ({
    req: {
      query: (name: string) => (name === "compact" ? query : undefined),
      header: (name: string) => (name === "accept" ? accept : undefined),
    },
  })

  it("accepts ?compact=1/true and the vnd Accept type only", () => {
    expect(wantsCompact(ctx("1"))).toBe(true)
    expect(wantsCompact(ctx("true"))).toBe(true)
    expect(wantsCompact(ctx(undefined, "application/vnd.aetherdex.compact+json"))).toBe(true)
    expect(wantsCompact(ctx("0"))).toBe(false)
    expect(wantsCompact(ctx(undefined, "application/json"))).toBe(false)
    expect(wantsCompact(ctx(undefined))).toBe(false)
  })
})

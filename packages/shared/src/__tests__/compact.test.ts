import { describe, expect, it } from "vitest"
import { decodeCompactOrders, decodeCompactPoolList, decodeCompactPositions, decodeCompactTokenList } from "../compact"

const POOL_ID = `0x${"ab".repeat(32)}`
const TOKEN_A = `0x${"a1".repeat(20)}`
const TOKEN_B = `0x${"b2".repeat(20)}`
const USER = `0x${"c3".repeat(20)}`

describe("decodeCompactPoolList", () => {
  it("expands tuples into the shared Pool shape and re-derives count", () => {
    const decoded = decodeCompactPoolList({
      v: 1,
      chainId: 11155111,
      pools: [
        [
          POOL_ID,
          TOKEN_A,
          TOKEN_B,
          3000,
          60,
          null,
          "340282366920938463463374607431768211456",
          -42,
          "12345",
          1000.5,
          200.25,
          3.5,
          true,
          1710000000000,
          1710000003600000,
        ],
      ],
    })
    expect(decoded.count).toBe(1)
    expect(decoded.pools[0]).toEqual({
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
    })
  })

  it("rejects wrong version and malformed tuples", () => {
    expect(() => decodeCompactPoolList({ v: 2, chainId: 1, pools: [] })).toThrow()
    expect(() => decodeCompactPoolList({ v: 1, chainId: 1, pools: [[POOL_ID]] })).toThrow()
  })
})

describe("decodeCompactTokenList", () => {
  it("fills chainId/timestamps from the envelope asOf stamp", () => {
    const decoded = decodeCompactTokenList({
      v: 1,
      chainId: 1,
      asOf: 1710000000000,
      tokens: [[TOKEN_A, "WETH", "Wrapped Ether", 18, null, true, false, null]],
    })
    expect(decoded.tokens[0]).toEqual({
      chainId: 1,
      address: TOKEN_A,
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
      logoUrl: null,
      isVerified: true,
      isNative: false,
      totalSupply: null,
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
    })
  })

  it("reads appended per-token timestamps when no asOf is hoisted", () => {
    const decoded = decodeCompactTokenList({
      v: 1,
      chainId: 11155111,
      tokens: [
        [TOKEN_A, "DAI", "Dai", 18, "https://x.test/dai.png", true, false, "1000", 1710000000000, 1710000001000],
      ],
    })
    expect(decoded.tokens[0]?.createdAt).toBe(1710000000000)
    expect(decoded.tokens[0]?.updatedAt).toBe(1710000001000)
    expect(decoded.tokens[0]?.chainId).toBe(11155111)
  })
})

describe("decodeCompactPositions", () => {
  it("re-expands the pools map and applies documented defaults", () => {
    const decoded = decodeCompactPositions({
      v: 1,
      chainId: 11155111,
      user: USER,
      pools: {
        [POOL_ID]: { token0Address: TOKEN_A, token1Address: TOKEN_B, token0Decimals: 18, fee: 3000, tickSpacing: 60 },
      },
      positions: [
        {
          id: 7,
          protocol: "v4",
          poolId: POOL_ID,
          tickLower: -60,
          tickUpper: 120,
          liquidity: "999",
          amount0: "1",
          amount1: "2",
          createdAt: 1710000000000,
        },
      ],
    })
    expect(decoded.positions[0]).toEqual({
      id: 7,
      chainId: 11155111,
      protocol: "v4",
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
      feesEarnedToken1: "0",
      costBasisToken0: "0",
      costBasisToken1: "0",
      isActive: true,
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      poolToken0Address: TOKEN_A,
      poolToken1Address: TOKEN_B,
      poolToken0Decimals: 18,
      poolToken1Decimals: undefined,
      poolFee: 3000,
      poolHookAddress: null,
      poolSqrtPriceX96: undefined,
      poolCurrentTick: undefined,
      poolLiquidity: undefined,
    })
  })
})

describe("decodeCompactOrders", () => {
  const row = [
    1,
    "9",
    USER,
    null,
    "take_profit",
    true,
    "100",
    "90",
    "200",
    300,
    50,
    999,
    "pending",
    1710000000000,
    null,
    null,
    null,
  ]

  it("fills poolId from the envelope when the tuple slot is null", () => {
    const decoded = decodeCompactOrders({ v: 1, chainId: 11155111, poolId: POOL_ID, orders: [row] })
    expect(decoded.orders[0]?.poolId).toBe(POOL_ID)
    expect(decoded.orders[0]?.chainId).toBe(11155111)
    expect(decoded.count).toBe(1)
  })

  it("uses the tuple poolId when no envelope poolId is hoisted", () => {
    const withPool = [...row]
    withPool[3] = POOL_ID
    const decoded = decodeCompactOrders({ v: 1, chainId: 1, orders: [withPool] })
    expect(decoded.orders[0]?.poolId).toBe(POOL_ID)
  })

  it("rejects tuples with no poolId anywhere", () => {
    expect(() => decodeCompactOrders({ v: 1, chainId: 1, orders: [row] })).toThrow()
  })
})

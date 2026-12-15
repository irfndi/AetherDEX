import { describe, expect, it } from "vitest"
import {
  decodeUserProfitability,
  formatRawAmount,
  formatUsd,
  formatWeiAsNative,
  gapLabel,
} from "../../src/lib/profitability"

describe("profitability formatters", () => {
  it("keeps missing raw amounts missing instead of inventing zero", () => {
    expect(formatRawAmount(null)).toBe("Not indexed yet")
    expect(formatRawAmount("0")).toBe("0")
    expect(formatRawAmount("12345")).toBe("12345")
  })

  it("converts wei to native-token units without any price conversion", () => {
    expect(formatWeiAsNative(null)).toBeNull()
    expect(formatWeiAsNative("0")).toBe("0")
    expect(formatWeiAsNative("300")).toBe("0.0000000000000003")
    expect(formatWeiAsNative("1000000000000000000")).toBe("1")
    expect(formatWeiAsNative("1500000000000000000")).toBe("1.5")
    expect(formatWeiAsNative("1230000000000000000")).toBe("1.23")
  })

  it("labels missing USD values as not indexed", () => {
    expect(formatUsd(null)).toBe("Not indexed yet")
    expect(formatUsd(1234.5)).toBe("$1,234.5")
  })

  it("humanises known gap codes and passes unknown codes through", () => {
    expect(gapLabel("deposited_amounts_not_indexed")).toContain("Deposited amounts")
    expect(gapLabel("gas_partially_indexed")).toContain("only some")
    expect(gapLabel("some_future_gap")).toBe("some_future_gap")
  })
})

const validPosition = {
  protocol: "v4",
  tokenId: "202",
  poolId: "0xpool",
  tickLower: -60,
  tickUpper: 120,
  liquidity: "777",
  amount0: "5",
  amount1: "6",
  depositedAmount0: null,
  depositedAmount1: null,
  costBasisToken0: "0",
  costBasisToken1: "0",
  feesEarnedToken0: "0",
  feesEarnedToken1: "0",
  feesCollectedToken0: null,
  feesCollectedToken1: null,
  feesUsd: null,
  costBasisUsd: null,
  entryBlockNumber: null,
  entryTick: null,
  entrySqrtPriceX96: null,
  poolToken0Address: "0xt0",
  poolToken1Address: "0xt1",
  poolToken0Symbol: "TKA",
  poolToken1Symbol: "TKB",
  poolFee: 3000,
  poolCurrentTick: 50,
  poolCurrentSqrtPriceX96: "79228162514264337593543950336",
  inRange: true,
  tickMoveFromEntry: null,
  gasCostWeiTotal: null,
  gasKnownEventCount: 0,
  gasEventCount: 0,
  gasCoverage: "unknown",
  dataStatus: "insufficient",
  dataGaps: ["deposited_amounts_not_indexed"],
  pool24h: {
    swapCount24h: 1,
    observationCount24h: 1,
    volumeToken0_24h: "1000000",
    volumeToken1_24h: "500000",
    estimatedFeesToken0_24h: "3000",
    estimatedFeesToken1_24h: "0",
    unknownFeeSwapCount: 0,
    firstTickInWindow: 50,
    lastTickInWindow: 50,
  },
}

const validResponse = {
  chainId: 11155111,
  address: "0xuser",
  limit: 100,
  truncated: false,
  generatedAtSeconds: 1800000000,
  positions: [validPosition],
  portfolio: {
    positionCount: 1,
    readyCount: 0,
    partialCount: 0,
    insufficientCount: 1,
    gasCostWeiKnownTotal: null,
    gasKnownPositionCount: 0,
    feesUsdKnownTotal: null,
    feesUsdKnownCount: 0,
    costBasisUsdKnownTotal: null,
    costBasisUsdKnownCount: 0,
    tokenTotals: [
      {
        tokenAddress: "0xt0",
        symbol: "TKA",
        depositedTotal: null,
        depositedKnownCount: 0,
        feesCollectedTotal: null,
        feesCollectedKnownCount: 0,
        positionCount: 1,
      },
    ],
  },
  pools24h: [],
}

describe("decodeUserProfitability", () => {
  it("accepts a well-formed response including null gaps", () => {
    const decoded = decodeUserProfitability(validResponse)
    expect(decoded.positions[0]?.depositedAmount0).toBeNull()
    expect(decoded.portfolio.tokenTotals[0]?.symbol).toBe("TKA")
  })

  it("rejects malformed shapes instead of rendering guessed numbers", () => {
    expect(() => decodeUserProfitability({ positions: "nope" })).toThrow("Unexpected profitability response")
    expect(() =>
      decodeUserProfitability({
        ...validResponse,
        positions: [{ ...validPosition, gasCoverage: "mostly" }],
      }),
    ).toThrow("Unexpected profitability response")
    expect(() =>
      decodeUserProfitability({
        ...validResponse,
        portfolio: { ...validResponse.portfolio, gasCostWeiKnownTotal: 42 },
      }),
    ).toThrow("Unexpected profitability response")
  })
})

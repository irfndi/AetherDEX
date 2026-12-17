import { describe, expect, it } from "vitest"
import type { V3LiquidityEvent } from "../../src/services/v3-liquidity-events"
import { reduceV3PositionEvents } from "../../src/services/v3-position-reducer"

const owner = "0x0000000000000000000000000000000000000007" as const
const event = (overrides: Partial<V3LiquidityEvent>): V3LiquidityEvent => ({
  protocol: "v3",
  eventType: "increase",
  txHash: `0x${"11".repeat(32)}`,
  logIndex: 0,
  blockNumber: 1,
  poolId: null,
  tokenId: "7",
  ownerAddress: owner,
  tickLower: null,
  tickUpper: null,
  liquidityDelta: "100",
  amount0: "10",
  amount1: "20",
  ...overrides,
})

describe("reduceV3PositionEvents", () => {
  it("reconciles transfer, liquidity, and fee events in chain order", () => {
    const positions = reduceV3PositionEvents([
      event({ eventType: "transfer", blockNumber: 3, ownerAddress: owner }),
      event({ eventType: "increase", blockNumber: 2 }),
      event({ eventType: "collect", blockNumber: 4, amount0: "2", amount1: "3" }),
      event({ eventType: "decrease", blockNumber: 5, liquidityDelta: "40", amount0: "4", amount1: "8" }),
    ])
    expect(positions.get("7")).toMatchObject({
      ownerAddress: owner,
      isActive: true,
      liquidity: 60n,
      amount0: 6n,
      amount1: 12n,
      fees0: 2n,
      fees1: 3n,
      // Decrease of 40/100 liquidity scales remaining cost basis to 60%.
      costBasis0: 6n,
      costBasis1: 12n,
      deposited0: 10n,
      deposited1: 20n,
      owed0: 4n,
      owed1: 8n,
      entryBlockNumber: 2,
    })
  })

  it("offsets decrease principal owed before counting collect as fees", () => {
    const positions = reduceV3PositionEvents([
      event({ eventType: "increase", blockNumber: 1 }),
      event({ eventType: "decrease", blockNumber: 2, liquidityDelta: "40", amount0: "4", amount1: "8" }),
      // Collect pays the 4/8 principal already credited by the decrease plus
      // 2/2 of true fees — only the excess is fee income.
      event({ eventType: "collect", blockNumber: 3, amount0: "6", amount1: "10" }),
    ])
    expect(positions.get("7")).toMatchObject({
      fees0: 2n,
      fees1: 2n,
      owed0: 0n,
      owed1: 0n,
      deposited0: 10n,
      deposited1: 20n,
    })
  })

  it("zeroes remaining cost basis on full exit", () => {
    const positions = reduceV3PositionEvents([
      event({ eventType: "increase", blockNumber: 1 }),
      event({ eventType: "decrease", blockNumber: 2, liquidityDelta: "100", amount0: "10", amount1: "20" }),
    ])
    expect(positions.get("7")).toMatchObject({
      isActive: false,
      liquidity: 0n,
      costBasis0: 0n,
      costBasis1: 0n,
      deposited0: 10n,
      deposited1: 20n,
    })
  })

  it("reactivates a position that is re-increased after a full exit", () => {
    const positions = reduceV3PositionEvents([
      event({ eventType: "increase", blockNumber: 1 }),
      event({ eventType: "decrease", blockNumber: 2, liquidityDelta: "100", amount0: "10", amount1: "20" }),
      event({ eventType: "increase", blockNumber: 3, liquidityDelta: "5", amount0: "1", amount1: "2" }),
    ])
    expect(positions.get("7")).toMatchObject({
      liquidity: 5n,
      amount0: 1n,
      amount1: 2n,
      isActive: true,
    })
  })

  it("does not publish an invalid underflowed state", () => {
    const positions = reduceV3PositionEvents([event({ eventType: "decrease", liquidityDelta: "101" })])
    expect(positions.has("7")).toBe(false)
  })
})

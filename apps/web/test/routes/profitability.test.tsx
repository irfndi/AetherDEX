import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { ProfitabilityPosition, UserProfitability } from "../../src/lib/profitability"
import { getProfitabilityStatus, ProfitabilityResults } from "../../src/routes/profitability"

const pool24h = {
  swapCount24h: 2,
  observationCount24h: 2,
  volumeToken0_24h: "3000000",
  volumeToken1_24h: "1400000",
  estimatedFeesToken0_24h: "3000",
  estimatedFeesToken1_24h: "450",
  unknownFeeSwapCount: 0,
  firstTickInWindow: 10,
  lastTickInWindow: 50,
}

const readyPosition: ProfitabilityPosition = {
  protocol: "v3",
  tokenId: "201",
  poolId: "0xready-pool",
  tickLower: -60,
  tickUpper: 120,
  liquidity: "777",
  amount0: "900",
  amount1: "1900",
  depositedAmount0: "1000",
  depositedAmount1: "2000",
  costBasisToken0: "900",
  costBasisToken1: "1900",
  feesEarnedToken0: "35",
  feesEarnedToken1: "45",
  feesCollectedToken0: "30",
  feesCollectedToken1: "40",
  feesUsd: null,
  costBasisUsd: null,
  entryBlockNumber: 90,
  entryTick: 10,
  entrySqrtPriceX96: "79328000000000000000000000000",
  poolToken0Address: "0xt0",
  poolToken1Address: "0xt1",
  poolToken0Symbol: "TKA",
  poolToken1Symbol: "TKB",
  poolFee: 3000,
  poolCurrentTick: 50,
  poolCurrentSqrtPriceX96: "79228162514264337593543950336",
  inRange: true,
  tickMoveFromEntry: 40,
  gasCostWeiTotal: "300",
  gasKnownEventCount: 2,
  gasEventCount: 2,
  gasCoverage: "complete",
  dataStatus: "ready",
  dataGaps: ["usd_values_not_indexed"],
  pool24h,
}

const insufficientPosition: ProfitabilityPosition = {
  ...readyPosition,
  protocol: "v4",
  tokenId: "202",
  poolId: "0xv4-pool",
  depositedAmount0: null,
  depositedAmount1: null,
  feesCollectedToken0: null,
  feesCollectedToken1: null,
  entryTick: null,
  tickMoveFromEntry: null,
  gasCostWeiTotal: null,
  gasKnownEventCount: 0,
  gasEventCount: 0,
  gasCoverage: "unknown",
  dataStatus: "insufficient",
  dataGaps: [
    "deposited_amounts_not_indexed",
    "fees_collected_not_indexed",
    "entry_tick_not_indexed",
    "gas_not_indexed",
    "usd_values_not_indexed",
  ],
}

const data: UserProfitability = {
  chainId: 11155111,
  address: "0xuser",
  limit: 100,
  truncated: false,
  generatedAtSeconds: 1800000000,
  positions: [readyPosition, insufficientPosition],
  portfolio: {
    positionCount: 2,
    readyCount: 1,
    partialCount: 0,
    insufficientCount: 1,
    gasCostWeiKnownTotal: "300",
    gasKnownPositionCount: 1,
    feesUsdKnownTotal: null,
    feesUsdKnownCount: 0,
    costBasisUsdKnownTotal: null,
    costBasisUsdKnownCount: 0,
    tokenTotals: [
      {
        tokenAddress: "0xt0",
        symbol: "TKA",
        depositedTotal: "1000",
        depositedKnownCount: 1,
        feesCollectedTotal: "30",
        feesCollectedKnownCount: 1,
        positionCount: 2,
      },
      {
        tokenAddress: "0xt1",
        symbol: "TKB",
        depositedTotal: "2000",
        depositedKnownCount: 1,
        feesCollectedTotal: "40",
        feesCollectedKnownCount: 1,
        positionCount: 2,
      },
    ],
  },
  pools24h: [],
}

const baseProps = {
  errorMessage: null,
  isConnected: true,
  isError: false,
  isPending: false,
  onConnect: vi.fn(),
  onRetry: vi.fn(),
  data: null as UserProfitability | null,
}

describe("getProfitabilityStatus", () => {
  it("prioritises wallet and request status before empty or ready", () => {
    expect(getProfitabilityStatus({ isConnected: false, isPending: true, isError: true, positionCount: 2 })).toBe(
      "disconnected",
    )
    expect(getProfitabilityStatus({ isConnected: true, isPending: true, isError: true, positionCount: 0 })).toBe(
      "loading",
    )
    expect(getProfitabilityStatus({ isConnected: true, isPending: false, isError: true, positionCount: 0 })).toBe(
      "error",
    )
    expect(getProfitabilityStatus({ isConnected: true, isPending: false, isError: false, positionCount: 0 })).toBe(
      "empty",
    )
    expect(getProfitabilityStatus({ isConnected: true, isPending: false, isError: false, positionCount: 1 })).toBe(
      "ready",
    )
  })
})

describe("ProfitabilityResults", () => {
  it("renders the summary, per-position inputs, missing-data labels and caveats", () => {
    render(<ProfitabilityResults {...baseProps} data={data} />)

    expect(screen.getByText("Portfolio summary")).toBeDefined()
    expect(screen.getByText("0xready-pool")).toBeDefined()
    expect(screen.getByText("0xv4-pool")).toBeDefined()
    expect(screen.getByText("Indexed data complete")).toBeDefined()
    expect(screen.getByText("Not enough indexed data yet")).toBeDefined()
    expect(screen.getAllByText("Not indexed yet").length).toBeGreaterThan(0)
    expect(screen.getByText(/Deposited amounts are not indexed/)).toBeDefined()
    expect(screen.getAllByText(/300 wei/)).toHaveLength(2)
    expect(screen.getByText(/worth paying for only when/)).toBeDefined()
    expect(screen.getByText(/no annualised return is shown/i)).toBeDefined()
    expect(screen.queryByText(/estimated profit/i)).toBeNull()
  })

  it("shows the disconnected state and its button opens the wallet flow", () => {
    const onConnect = vi.fn()
    render(<ProfitabilityResults {...baseProps} isConnected={false} onConnect={onConnect} />)
    expect(screen.getByText("Connect your wallet")).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: "Open wallet" }))
    expect(onConnect).toHaveBeenCalledOnce()
  })

  it("shows loading without rendering positions", () => {
    render(<ProfitabilityResults {...baseProps} isPending data={data} />)
    expect(screen.getByText(/Loading indexed profitability/)).toBeDefined()
    expect(screen.queryByText("0xready-pool")).toBeNull()
  })

  it("shows an error with a working retry", () => {
    const onRetry = vi.fn()
    render(<ProfitabilityResults {...baseProps} isError errorMessage="HTTP 500" onRetry={onRetry} />)
    expect(screen.getByText(/The index returned HTTP 500/)).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it("shows an honest empty state when the index has no positions for the wallet", () => {
    render(<ProfitabilityResults {...baseProps} data={{ ...data, positions: [] }} />)
    expect(screen.getByText("No active indexed positions yet")).toBeDefined()
    expect(screen.queryByText("Portfolio summary")).toBeNull()
  })
})

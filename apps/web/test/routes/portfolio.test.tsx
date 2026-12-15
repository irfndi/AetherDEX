import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import {
  filterSortPortfolioPositions,
  formatPositionValue,
  getPortfolioStatus,
  type PortfolioPosition,
  PortfolioResults,
} from "../../src/routes/portfolio"

const position: PortfolioPosition = {
  id: 7,
  poolId: "0xpool-id",
  tickLower: -120,
  tickUpper: 120,
  liquidity: "1000000000000",
  amount0: "2500000",
  amount1: "3500000",
  feesEarnedToken0: "1250",
  feesEarnedToken1: "875",
}

const decimalPosition: PortfolioPosition = {
  ...position,
  id: 8,
  poolId: "0xother-pool",
  tickLower: -600,
  tickUpper: 600,
  liquidity: "500",
  amount0: "1500000",
  amount1: "2000000000000000000",
  feesEarnedToken0: "250000",
  feesEarnedToken1: "500000000000000000",
  costBasisToken0: "1000000",
  costBasisToken1: "1000000000000000000",
  protocol: "v4",
  poolFee: 3000,
  poolCurrentTick: 900,
  poolToken0Decimals: 6,
  poolToken1Decimals: 18,
}

describe("portfolio helpers", () => {
  it("formats reported values without inventing a fallback amount", () => {
    expect(formatPositionValue("2500000")).toBe("2500000")
    expect(formatPositionValue("  ")).toBe("Not reported")
  })

  it("prioritizes wallet and request status before empty or ready", () => {
    expect(getPortfolioStatus({ isConnected: false, isPending: true, isError: true, positionCount: 2 })).toBe(
      "disconnected",
    )
    expect(getPortfolioStatus({ isConnected: true, isPending: true, isError: false, positionCount: 0 })).toBe("loading")
    expect(getPortfolioStatus({ isConnected: true, isPending: false, isError: true, positionCount: 0 })).toBe("error")
    expect(getPortfolioStatus({ isConnected: true, isPending: false, isError: false, positionCount: 0 })).toBe("empty")
    expect(getPortfolioStatus({ isConnected: true, isPending: false, isError: false, positionCount: 1 })).toBe("ready")
  })

  it("filters by pool id and range status, then sorts without mutating the input", () => {
    const input = [position, decimalPosition]
    expect(filterSortPortfolioPositions(input, { query: "other", status: "all", sort: "index" })).toEqual([
      decimalPosition,
    ])
    // decimalPosition current tick 900 is above its 600 upper bound.
    expect(filterSortPortfolioPositions(input, { query: "", status: "above_range", sort: "index" })).toEqual([
      decimalPosition,
    ])
    // No poolCurrentTick on the first fixture: unknown, never guessed in range.
    expect(filterSortPortfolioPositions(input, { query: "", status: "in_range", sort: "index" })).toEqual([])
    expect(filterSortPortfolioPositions(input, { query: "", status: "all", sort: "liquidity_desc" })).toEqual([
      position,
      decimalPosition,
    ])
    expect(input).toEqual([position, decimalPosition])
  })
})

describe("PortfolioResults", () => {
  it("renders raw-unit details and labels PnL as unavailable without decimals", () => {
    render(
      <PortfolioResults
        isConnected
        isError={false}
        isPending={false}
        onConnect={vi.fn()}
        onRetry={vi.fn()}
        positions={[position]}
      />,
    )

    expect(screen.getByText("0xpool-id")).toBeDefined()
    expect(screen.getByText("-120 to 120")).toBeDefined()
    expect(screen.getByText("Token 0 amount · raw units")).toBeDefined()
    expect(screen.getByText("Range status unknown")).toBeDefined()
    expect(screen.getAllByText(/Not reported/)).toHaveLength(2)
    expect(screen.getByText(/USD PnL is calculated after price snapshots/)).toBeDefined()
  })

  it("formats amounts with index decimals and shows fee tier and out-of-range status", () => {
    render(
      <PortfolioResults
        isConnected
        isError={false}
        isPending={false}
        onConnect={vi.fn()}
        onRetry={vi.fn()}
        positions={[decimalPosition]}
      />,
    )

    expect(screen.getAllByText("Above range").length).toBeGreaterThan(0)
    expect(screen.getByText("0.30% pool fee (to LPs)")).toBeDefined()
    expect(screen.getByText("Uniswap v4")).toBeDefined()
    // 1,500,000 base units at 6 decimals is 1.5 token0; fees show formatted too.
    expect(screen.getByText("1.5")).toBeDefined()
    expect(screen.queryByText("Token 0 amount · raw units")).toBeNull()
    expect(screen.getByText(/not a USD valuation/)).toBeDefined()
  })

  it("clears filters when no position matches the search", () => {
    render(
      <PortfolioResults
        isConnected
        isError={false}
        isPending={false}
        onConnect={vi.fn()}
        onRetry={vi.fn()}
        positions={[position]}
      />,
    )
    fireEvent.change(screen.getByLabelText("Search positions"), { target: { value: "no-such-pool" } })
    expect(screen.getByText("No positions match these filters.")).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }))
    expect(screen.getByText("0xpool-id")).toBeDefined()
  })

  it("offers a browse-pools action in the empty state when provided", () => {
    const onBrowsePools = vi.fn()
    render(
      <PortfolioResults
        isConnected
        isError={false}
        isPending={false}
        onBrowsePools={onBrowsePools}
        onConnect={vi.fn()}
        onRetry={vi.fn()}
        positions={[]}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Browse pools" }))
    expect(onBrowsePools).toHaveBeenCalledTimes(1)
  })

  it("shows the disconnected state", () => {
    render(
      <PortfolioResults
        isConnected={false}
        isError={false}
        isPending={false}
        onConnect={vi.fn()}
        onRetry={vi.fn()}
        positions={[]}
      />,
    )

    expect(screen.getByText("Connect your wallet")).toBeDefined()
    expect(screen.getByRole("button", { name: "Open wallet" })).toBeDefined()
    expect(screen.queryByText("No active positions yet")).toBeNull()
  })
})

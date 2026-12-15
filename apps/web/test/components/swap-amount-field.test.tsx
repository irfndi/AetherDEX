import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { SwapAmountField } from "../../src/components/swap/SwapAmountField"

const TOKEN = { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", name: "USD Coin", decimals: 6 }

describe("SwapAmountField balance display (B3: hardcoded Balance: 0.0)", () => {
  it("shows the real fetched balance when one is provided", () => {
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balance="1.50"
        balanceState="ready"
      />,
    )
    expect(screen.getByText("Balance: 1.50")).toBeDefined()
  })

  it("shows an honest unavailable state instead of Balance: 0.0 when no balance was fetched", () => {
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balanceState="unavailable"
      />,
    )
    expect(screen.getByText("Balance unavailable")).toBeDefined()
    expect(screen.queryByText("Balance: 0.0")).toBeNull()
  })

  it("shows a loading state instead of Balance: 0.0 while the balance is fetching", () => {
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balanceState="loading"
      />,
    )
    expect(screen.queryByText("Balance: 0.0")).toBeNull()
    expect(screen.getByText(/Balance/)).toBeDefined()
  })

  it("shows an honest unavailable state when the balance read failed", () => {
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balanceState="error"
      />,
    )
    expect(screen.getByText("Balance unavailable")).toBeDefined()
    expect(screen.queryByText("Balance: 0.0")).toBeNull()
  })
})

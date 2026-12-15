import { fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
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

  it("offers MAX only with a ready balance and fills via onMax", async () => {
    const user = userEvent.setup()
    const onMax = vi.fn()
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balance="1.50"
        balanceState="ready"
        onMax={onMax}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Use full USDC balance" }))
    expect(onMax).toHaveBeenCalledTimes(1)
  })

  it("does not offer MAX for the read-only receive field", () => {
    render(
      <SwapAmountField
        label="You receive"
        value="1.50"
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balance="1.50"
        balanceState="ready"
        readOnly
        onMax={vi.fn()}
      />,
    )
    expect(screen.queryByRole("button", { name: "Use full USDC balance" })).toBeNull()
  })

  it("offers a balance retry only when the read failed", async () => {
    const user = userEvent.setup()
    const onBalanceRetry = vi.fn()
    render(
      <SwapAmountField
        label="You pay"
        value=""
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        balanceState="error"
        onBalanceRetry={onBalanceRetry}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(onBalanceRetry).toHaveBeenCalledTimes(1)
  })

  it("sanitises a second decimal point instead of passing 1.2.3 to the quote", () => {
    const onChange = vi.fn()
    render(<SwapAmountField label="You pay" value="" onChange={onChange} token={TOKEN} onTokenChange={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("You pay"), { target: { value: "1.2.3 coins" } })
    expect(onChange).toHaveBeenCalledWith("1.23")
  })

  it("ties field validation copy to the input with aria-invalid", () => {
    render(
      <SwapAmountField
        label="You pay"
        value="9"
        onChange={vi.fn()}
        token={TOKEN}
        onTokenChange={vi.fn()}
        error="Insufficient USDC balance"
      />,
    )
    expect(screen.getByText("Insufficient USDC balance")).toBeDefined()
    expect(screen.getByLabelText("You pay").getAttribute("aria-invalid")).toBe("true")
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

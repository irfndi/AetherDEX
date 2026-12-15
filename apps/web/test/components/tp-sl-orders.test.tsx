import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { AutoRecenterUnavailableCard } from "../../src/components/tpsl/AutoRecenterUnavailable"
import { TpSlOrdersList } from "../../src/components/tpsl/TpSlOrdersList"
import type { TpSlOrder } from "../../src/lib/tp-sl"

const POOL_ID = `0x${"cd".repeat(32)}`
const NOW = 1_700_000_000_000

function order(overrides: Partial<TpSlOrder> = {}): TpSlOrder {
  return {
    id: 3,
    onchainOrderId: "7",
    userAddress: "0x1111111111111111111111111111111111111111",
    poolId: POOL_ID,
    orderType: "take_profit",
    zeroForOne: true,
    amountIn: "1500000000000000000",
    minAmountOut: "4000250000",
    triggerPriceX18: "3000000000",
    twapWindow: 300,
    slippageBps: 50,
    deadline: NOW + 86_400_000,
    status: "pending",
    createdAt: NOW,
    executedAt: null,
    executionTxHash: null,
    executionAmountOut: null,
    chainId: 11155111,
    ...overrides,
  }
}

const poolTokens = {
  token0: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 },
  token1: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 },
}

function renderList(overrides: Partial<Parameters<typeof TpSlOrdersList>[0]> = {}) {
  const props = {
    orders: [order()],
    isPending: false,
    errorMessage: null,
    onRetry: vi.fn(),
    onCancelOrder: vi.fn(async () => undefined),
    cancelBlockedReason: null as string | null,
    onChainCancelUnavailable: false,
    selectedPoolId: POOL_ID,
    poolTokens,
    nowMs: NOW,
    ...overrides,
  }
  render(<TpSlOrdersList {...props} />)
  return props
}

describe("TpSlOrdersList", () => {
  it("renders open orders with contract-true status and decimal-formatted amounts for the selected pool", () => {
    renderList()
    expect(screen.getByText(/Take profit/)).toBeDefined()
    expect(screen.getByText(/Pending/)).toBeDefined()
    // 1.5 WETH in, trigger 3000 USDC per WETH (decimal-aware, not raw X18)
    expect(screen.getByText(/1\.5 WETH/)).toBeDefined()
    expect(screen.getByText(/3000/)).toBeDefined()
    expect(screen.getByRole("button", { name: /Cancel order #3/ })).toBeDefined()
  })

  it("requires an explicit confirmation before cancelling (accidental-cancel bug)", async () => {
    const props = renderList()
    fireEvent.click(screen.getByRole("button", { name: /Cancel order #3/ }))
    expect(props.onCancelOrder).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: /Confirm cancel/ }))
    await waitFor(() => expect(props.onCancelOrder).toHaveBeenCalledWith(expect.objectContaining({ id: 3 })))
  })

  it("warns during confirmation when only index-level cancellation is possible (DB/chain divergence honesty)", () => {
    renderList({ onChainCancelUnavailable: true })
    fireEvent.click(screen.getByRole("button", { name: /Cancel order #3/ }))
    expect(screen.getByText(/on-chain order stays pending/i)).toBeDefined()
  })

  it("offers no cancel action for executed or deadline-expired orders", () => {
    renderList({
      orders: [order({ id: 4, status: "executed", executedAt: NOW }), order({ id: 5, deadline: NOW - 1 })],
    })
    expect(screen.getAllByText(/Executed/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Expired/)).toBeDefined()
    expect(screen.queryByRole("button", { name: /Cancel order #4/ })).toBeNull()
    expect(screen.queryByRole("button", { name: /Cancel order #5/ })).toBeNull()
  })

  it("blocks cancellation with a reason when unauthenticated instead of firing a doomed DELETE", () => {
    renderList({ cancelBlockedReason: "Sign in to cancel orders." })
    const cancel = screen.getByRole("button", { name: /Cancel order #3/ }) as HTMLButtonElement
    expect(cancel.disabled).toBe(true)
    expect(screen.getByText(/Sign in to cancel orders/)).toBeDefined()
  })

  it("shows empty, loading, and error states distinctly", () => {
    const { unmount } = render(<TpSlOrdersList {...renderListProps({ orders: [] })} />)
    expect(screen.getByText(/No TP\/SL orders yet/)).toBeDefined()
    unmount()

    render(<TpSlOrdersList {...renderListProps({ isPending: true, orders: null })} />)
    expect(screen.getByRole("status")).toBeDefined()
    expect(screen.getByText(/Loading TP\/SL orders/)).toBeDefined()
  })

  it("shows execution output for executed orders with symbol direction", () => {
    renderList({
      orders: [
        order({
          id: 6,
          status: "executed",
          executedAt: NOW,
          executionTxHash: `0x${"ef".repeat(32)}`,
          executionAmountOut: "4500000000",
        }),
      ],
    })
    expect(screen.getByText(/WETH → USDC/)).toBeDefined()
    expect(screen.getByText(/4500 USDC/)).toBeDefined()
    expect(screen.getByText(/Executed 2023-11-14/)).toBeDefined()
  })

  it("shows the API error with a retry action", () => {
    const onRetry = vi.fn()
    renderList({ errorMessage: "Invalid chain configuration", orders: null, onRetry })
    expect(screen.getByText(/Invalid chain configuration/)).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

function renderListProps(overrides: Partial<Parameters<typeof TpSlOrdersList>[0]> = {}) {
  return {
    orders: [order()],
    isPending: false,
    errorMessage: null,
    onRetry: vi.fn(),
    onCancelOrder: vi.fn(async () => undefined),
    cancelBlockedReason: null as string | null,
    onChainCancelUnavailable: false,
    selectedPoolId: POOL_ID,
    poolTokens,
    nowMs: NOW,
    ...overrides,
  }
}

describe("AutoRecenterUnavailableCard", () => {
  it("explains the missing policy API and never presents an enabled fake toggle (recenter executes nothing)", () => {
    render(<AutoRecenterUnavailableCard />)
    expect(screen.getByText(/Auto-recenter is unavailable/)).toBeDefined()
    expect(screen.getAllByText(/no policy API/i).length).toBeGreaterThan(0)
    const toggle = screen.getByRole("switch") as HTMLInputElement
    expect(toggle.disabled).toBe(true)
    expect(toggle.checked).toBe(false)
  })
})

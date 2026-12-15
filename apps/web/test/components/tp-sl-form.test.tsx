import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TpSlCreateForm } from "../../src/components/tpsl/TpSlCreateForm"
import { useTokenBalance } from "../../src/hooks/useTokenBalance"
import type { TpSlFormValues } from "../../src/lib/tp-sl"

vi.mock("../../src/hooks/useTokenBalance", () => ({
  useTokenBalance: vi.fn(() => ({ status: "unavailable" })),
}))

const WETH = { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 }
const USDC = { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 }
const TPSL = "0x2222222222222222222222222222222222222222" as const
// sqrtPriceX96 for raw price 3000 (18/6 pair): sqrt(3e9/1e18)=sqrt(3e-9)... use Q96 * sqrt(3e-9) is irrational;
// instead use sqrt = Q96 (raw price 1) - human price = 10^(18-6) = 1e12 USDC per WETH. Only asserting it renders.
const Q96 = (1n << 96n).toString()

const pool = {
  poolId: `0x${"cd".repeat(32)}`,
  token0Address: WETH.address,
  token1Address: USDC.address,
  fee: 500,
  tickSpacing: 10,
  hookAddress: null,
  sqrtPriceX96: Q96,
}

function renderForm(overrides: Partial<Parameters<typeof TpSlCreateForm>[0]> = {}) {
  const onCreate = vi.fn(async (values: TpSlFormValues) => {
    void values
    return { orderId: 11, creationTxHash: `0x${"ab".repeat(32)}` }
  })
  const props = {
    pool,
    token0: WETH,
    token1: USDC,
    tpslAddress: TPSL,
    isAuthenticated: true,
    authLoading: false,
    onSignIn: vi.fn(),
    onCreate,
    ...overrides,
  }
  render(<TpSlCreateForm {...props} />)
  return { onCreate, props }
}

function fillValidForm() {
  fireEvent.change(screen.getByLabelText(/Trigger price/), { target: { value: "3000" } })
  fireEvent.change(screen.getByLabelText(/Amount in/), { target: { value: "1.5" } })
  fireEvent.change(screen.getByLabelText(/Minimum amount out/), { target: { value: "4000.25" } })
}

beforeEach(() => {
  vi.mocked(useTokenBalance).mockReturnValue({ status: "unavailable" })
})

describe("TpSlCreateForm", () => {
  it("blocks creation and explains why when the TPSL contract is not configured (zero-address env trap)", () => {
    renderForm({ tpslAddress: null })
    expect(screen.getByText(/VITE_TPSL_ADDRESS/)).toBeDefined()
    const submit = screen.getByRole("button", { name: /Create TP\/SL order/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
  })

  it("requires SIWE sign-in before an order can be created", () => {
    renderForm({ isAuthenticated: false })
    expect(screen.getByRole("button", { name: /Sign in to create orders/ })).toBeDefined()
    expect((screen.getByRole("button", { name: /Create TP\/SL order/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("shows validation errors on submit and does not call onCreate with invalid values", async () => {
    const { onCreate } = renderForm()
    fireEvent.click(screen.getByRole("button", { name: /Create TP\/SL order/ }))
    expect(await screen.findByText(/Enter a trigger price/)).toBeDefined()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it("submits typed values once valid entries are provided", async () => {
    const { onCreate } = renderForm()
    fillValidForm()
    fireEvent.click(screen.getByRole("button", { name: /Create TP\/SL order/ }))
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ triggerPrice: "3000", amountIn: "1.5", twapWindow: "300" })
    expect(await screen.findByText(/Order #11 created/)).toBeDefined()
  })

  it("keeps the submit button disabled while creation is pending (double-submit / double-sign bug)", async () => {
    const onCreate = vi.fn(() => new Promise<{ orderId: number; creationTxHash: string }>(() => undefined))
    renderForm({ onCreate })
    fillValidForm()
    fireEvent.click(screen.getByRole("button", { name: /Create TP\/SL order/ }))
    const submit = await screen.findByRole("button", { name: /Creating order/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
  })

  it("switches amount token labels and trigger wording with direction (direction/decimals bug)", () => {
    renderForm()
    expect(screen.getByLabelText(/Amount in \(WETH\)/)).toBeDefined()
    fireEvent.change(screen.getByLabelText(/Direction/), { target: { value: "oneForZero" } })
    expect(screen.getByLabelText(/Amount in \(USDC\)/)).toBeDefined()
    expect(screen.getByLabelText(/Minimum amount out \(WETH\)/)).toBeDefined()
  })

  it("surfaces creation failures instead of showing a success state", async () => {
    const onCreate = vi.fn(async () => {
      throw new Error("User rejected the transaction")
    })
    renderForm({ onCreate })
    fillValidForm()
    fireEvent.click(screen.getByRole("button", { name: /Create TP\/SL order/ }))
    expect(await screen.findByText(/User rejected the transaction/)).toBeDefined()
    expect(screen.queryByText(/Order #\d+ created/)).toBeNull()
  })

  it("names the sign-in blocker next to the disabled submit button", () => {
    renderForm({ isAuthenticated: false })
    expect(screen.getByText("Sign in before creating an order.")).toBeDefined()
  })

  it("warns when the amount exceeds the wallet balance the keeper will pull", () => {
    vi.mocked(useTokenBalance).mockReturnValue({
      status: "ready",
      formatted: "1",
      rawValue: 1_000_000_000_000_000_000n,
      decimals: 18,
    })
    renderForm()
    fillValidForm()
    expect(screen.getByText(/Wallet balance: 1 WETH/)).toBeDefined()
    expect(screen.getByText(/Amount in exceeds your current WETH balance/)).toBeDefined()
  })

  it("offers registration retry when given a stranded on-chain creation", async () => {
    const onRetryRegistration = vi.fn(async () => undefined)
    renderForm({
      registrationRetry: { creationTxHash: `0x${"ab".repeat(32)}`, onRetry: onRetryRegistration },
    })
    fireEvent.click(screen.getByRole("button", { name: /Retry registration/ }))
    await waitFor(() => expect(onRetryRegistration).toHaveBeenCalledTimes(1))
  })
})

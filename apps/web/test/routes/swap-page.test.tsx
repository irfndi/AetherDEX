import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetDefaultTokenListCache } from "../../src/components/TokenSearch"
import { SwapPage } from "../../src/routes/swap"

const USDC = {
  chainId: 1,
  address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
  logoUrl: null,
  isVerified: true,
  isNative: false,
  totalSupply: null,
  createdAt: 1719715200,
  updatedAt: 1719715200,
}
const WETH = {
  chainId: 1,
  address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  symbol: "WETH",
  name: "Wrapped Ether",
  decimals: 18,
  logoUrl: null,
  isVerified: true,
  isNative: false,
  totalSupply: null,
  createdAt: 1719715200,
  updatedAt: 1719715200,
}
const LIST = [USDC, WETH]

const state = vi.hoisted(() => ({
  account: { isConnected: false, address: undefined as string | undefined },
  auth: {
    isAuthenticated: false,
    token: undefined as string | undefined,
    loading: false,
    error: undefined as string | undefined,
    signIn: vi.fn(async () => {}),
  },
  requestWalletConnectMock: vi.fn(),
}))

vi.mock("wagmi", () => ({
  useAccount: () => state.account,
  useBalance: () => ({
    data: { value: 10n ** 18n, decimals: 18, symbol: "ETH" },
    isPending: false,
    isLoading: false,
    isError: false,
  }),
  useReadContract: (args: { address?: string }) => {
    // WETH balanceOf = 1.0 token; everything else is comfortably funded.
    if (args.address?.toLowerCase() === WETH.address.toLowerCase()) {
      return { data: 10n ** 18n, isPending: false, isLoading: false, isError: false }
    }
    return { data: 100_000_000n, isPending: false, isLoading: false, isError: false }
  },
  usePublicClient: () => undefined,
  useWalletClient: () => ({ data: undefined }),
  useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false, data: undefined }),
}))

vi.mock("../../src/hooks/useSiweAuth", () => ({
  useSiweAuth: () => state.auth,
}))

vi.mock("../../src/components/WalletConnect", () => ({
  CONNECT_WALLET_EVENT: "aether:connect-wallet",
  requestWalletConnect: () => state.requestWalletConnectMock(),
}))

function mockFetchWithQuote(status: number, body: unknown) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes("/quote")) {
      return { ok: status >= 200 && status < 300, status, json: async () => body }
    }
    if (url.includes("/tokens")) {
      return { ok: true, status: 200, json: async () => ({ tokens: LIST, count: LIST.length }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
}

describe("SwapPage product-smoke blockers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetDefaultTokenListCache()
    state.account = { isConnected: false, address: undefined }
    state.auth = {
      isAuthenticated: false,
      token: undefined,
      loading: false,
      error: undefined,
      signIn: vi.fn(async () => {}),
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("B1: the disconnected Connect Wallet CTA opens the wallet connect flow", async () => {
    const user = userEvent.setup()
    render(<SwapPage />)
    await user.click(screen.getByRole("button", { name: "Connect Wallet" }))
    expect(state.requestWalletConnectMock).toHaveBeenCalledTimes(1)
  })

  it("B2: a SIWE sign-in failure is visible to the user, not swallowed", () => {
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.error = "Signature rejected in wallet — sign-in cancelled"
    render(<SwapPage />)
    expect(screen.getByRole("button", { name: "Sign In to Aether" })).toBeDefined()
    expect(screen.getByRole("alert")).toHaveTextContent("Signature rejected in wallet")
  })

  it("B3: the swap fields never show a hardcoded Balance: 0.0", () => {
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    render(<SwapPage />)
    expect(screen.queryByText("Balance: 0.0")).toBeNull()
    expect(screen.getAllByText("Balance unavailable")).toHaveLength(2)
  })

  it("B6: a typed no_pool quote error shows a clear no-liquidity message and keeps submit disabled", async () => {
    const user = userEvent.setup()
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    state.auth.token = "tok-123"
    vi.stubGlobal("fetch", mockFetchWithQuote(404, { error: "No pool found for 0xC02a/0xA0b8", reason: "no_pool" }))
    render(<SwapPage />)

    await user.click(screen.getAllByText("Select token")[0] as HTMLElement)
    await waitFor(() => expect(screen.getByText("WETH")).toBeDefined())
    await user.click(screen.getByText("WETH"))

    await user.click(screen.getByText("Select token"))
    await waitFor(() => expect(screen.getByText("USDC")).toBeDefined())
    await user.click(screen.getByText("USDC"))

    await user.type(screen.getByLabelText("You pay"), "0.5")

    await waitFor(
      () => {
        expect(screen.getByRole("alert")).toHaveTextContent(/No pool\/liquidity/)
      },
      { timeout: 4000 },
    )
    const submit = screen.getByRole("button", { name: /Swap WETH/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
  })

  it("B3: entering more than the real balance shows an insufficient-balance guard and disables submit", async () => {
    const user = userEvent.setup()
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    state.auth.token = "tok-123"
    vi.stubGlobal("fetch", mockFetchWithQuote(404, { error: "No pool found", reason: "no_pool" }))
    render(<SwapPage />)

    await user.click(screen.getAllByText("Select token")[0] as HTMLElement)
    await waitFor(() => expect(screen.getByText("WETH")).toBeDefined())
    await user.click(screen.getByText("WETH"))

    await user.click(screen.getByText("Select token"))
    await waitFor(() => expect(screen.getByText("USDC")).toBeDefined())
    await user.click(screen.getByText("USDC"))

    // Real WETH balance (mocked useBalance) is 1.00; asking to pay 2 must be blocked.
    await user.type(screen.getByLabelText("You pay"), "2")
    await waitFor(() => {
      expect(screen.getByText(/Insufficient WETH balance/)).toBeDefined()
    })
    await waitFor(() => {
      const submit = screen.getByRole("button", { name: /Swap WETH/ })
      expect((submit as HTMLButtonElement).disabled).toBe(true)
    })
  })

  async function pickPair(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getAllByText("Select token")[0] as HTMLElement)
    await waitFor(() => expect(screen.getByText("WETH")).toBeDefined())
    await user.click(screen.getByText("WETH"))
    await user.click(screen.getByText("Select token"))
    await waitFor(() => expect(screen.getByText("USDC")).toBeDefined())
    await user.click(screen.getByText("USDC"))
  }

  function quoteBody(overrides: Record<string, unknown>) {
    return {
      poolId: "0x0000000000000000000000000000000000000000000000000000000000000001",
      tokenIn: WETH.address,
      tokenOut: USDC.address,
      amountIn: "500000000000000000",
      amountOut: "1500000000",
      minAmountOut: "1490000000",
      priceImpact: 0.001,
      fee: 3000,
      gasEstimate: "150000",
      expiresAt: Date.now() + 180_000,
      ...overrides,
    }
  }

  it("MAX fills the exact fetched balance and clears the insufficient-balance guard", async () => {
    const user = userEvent.setup()
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    state.auth.token = "tok-123"
    vi.stubGlobal("fetch", mockFetchWithQuote(404, { error: "No pool found", reason: "no_pool" }))
    render(<SwapPage />)

    await pickPair(user)
    await user.click(screen.getByRole("button", { name: "Use full WETH balance" }))

    await waitFor(() => {
      expect((screen.getByLabelText("You pay") as HTMLInputElement).value).toBe("1")
    })
    expect(screen.queryByText(/Insufficient WETH balance/)).toBeNull()
  })

  it("shows a live quote expiry countdown on a valid quote", async () => {
    const user = userEvent.setup()
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    state.auth.token = "tok-123"
    vi.stubGlobal("fetch", mockFetchWithQuote(200, quoteBody({ expiresAt: Date.now() + 45_000 })))
    render(<SwapPage />)

    await pickPair(user)
    await user.type(screen.getByLabelText("You pay"), "0.5")

    await waitFor(() => expect(screen.getByText("Quote expires in")).toBeDefined())
    expect(screen.getByText(/0:4\d/)).toBeDefined()
  })

  it("gates a high-price-impact quote behind an explicit acknowledgement", async () => {
    const user = userEvent.setup()
    state.account = { isConnected: true, address: "0x1234567890123456789012345678901234567890" }
    state.auth.isAuthenticated = true
    state.auth.token = "tok-123"
    vi.stubGlobal("fetch", mockFetchWithQuote(200, quoteBody({ priceImpact: 0.12 })))
    render(<SwapPage />)

    await pickPair(user)
    await user.type(screen.getByLabelText("You pay"), "0.5")

    await waitFor(() => {
      expect(screen.getByText(/High price impact: this swap may execute/)).toBeDefined()
    })
    const submit = screen.getByRole("button", { name: /Swap WETH/ })
    expect((submit as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByRole("checkbox"))
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /Swap WETH/ }) as HTMLButtonElement).disabled).toBe(false)
    })
  })
})

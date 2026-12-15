import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useTokenBalance } from "../../src/hooks/useTokenBalance"

const ACCOUNT = "0x1234567890123456789012345678901234567890"
const USDC = { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 }
const NATIVE = { address: "0x0000000000000000000000000000000000000000", symbol: "ETH", decimals: 18 }

const { useBalanceMock, useReadContractMock, accountState } = vi.hoisted(() => ({
  useBalanceMock: vi.fn(),
  useReadContractMock: vi.fn(),
  accountState: { address: "0x1234567890123456789012345678901234567890" as string | undefined, isConnected: true },
}))

vi.mock("wagmi", () => ({
  useAccount: () => accountState,
  useBalance: useBalanceMock,
  useReadContract: useReadContractMock,
}))

const idle = { isPending: false, isLoading: false, isError: false }

describe("useTokenBalance (B3: hardcoded Balance: 0.0)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    accountState.address = ACCOUNT
    accountState.isConnected = true
    useBalanceMock.mockReturnValue({ data: undefined, ...idle })
    useReadContractMock.mockReturnValue({ data: 1_500_000n, ...idle })
  })

  it("returns the real ERC20 balanceOf for a connected wallet and token", () => {
    const { result } = renderHook(() => useTokenBalance(USDC))
    expect(result.current.status).toBe("ready")
    expect(result.current.formatted).toBe("1.5")
    expect(result.current.rawValue).toBe(1_500_000n)
    expect(result.current.decimals).toBe(6)
    expect(useReadContractMock).toHaveBeenCalledWith(
      expect.objectContaining({
        address: USDC.address,
        functionName: "balanceOf",
        args: [ACCOUNT],
        query: expect.objectContaining({ enabled: true }),
      }),
    )
    // The native read stays disabled for an ERC20 token.
    expect(useBalanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
    )
  })

  it("queries the native balance via useBalance for the zero-address token", () => {
    useBalanceMock.mockReturnValue({
      data: { value: 1_500_000_000_000_000_000n, decimals: 18, symbol: "ETH" },
      ...idle,
    })
    const { result } = renderHook(() => useTokenBalance(NATIVE))
    expect(result.current.status).toBe("ready")
    expect(result.current.formatted).toBe("1.5")
    expect(result.current.rawValue).toBe(1_500_000_000_000_000_000n)
    expect(useBalanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ address: ACCOUNT, query: expect.objectContaining({ enabled: true }) }),
    )
    expect(useReadContractMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
    )
  })

  it("reports loading instead of a fabricated zero while the balance query is pending", () => {
    useReadContractMock.mockReturnValue({ data: undefined, isPending: true, isLoading: true, isError: false })
    const { result } = renderHook(() => useTokenBalance(USDC))
    expect(result.current.status).toBe("loading")
    expect(result.current.formatted).toBeUndefined()
  })

  it("reports an error state instead of 0.0 when the balance read fails", () => {
    useReadContractMock.mockReturnValue({ data: undefined, isPending: false, isLoading: false, isError: true })
    const { result } = renderHook(() => useTokenBalance(USDC))
    expect(result.current.status).toBe("error")
    expect(result.current.formatted).toBeUndefined()
  })

  it("is unavailable (queries disabled) when no wallet is connected", () => {
    accountState.isConnected = false
    accountState.address = undefined
    const { result } = renderHook(() => useTokenBalance(USDC))
    expect(result.current.status).toBe("unavailable")
    expect(useReadContractMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
    )
    expect(useBalanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
    )
  })

  it("is unavailable (queries disabled) when no token is selected or the address is malformed", () => {
    const noToken = renderHook(() => useTokenBalance(null))
    expect(noToken.result.current.status).toBe("unavailable")
    const bad = renderHook(() => useTokenBalance({ address: "not-an-address", decimals: 18 }))
    expect(bad.result.current.status).toBe("unavailable")
    expect(useReadContractMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ enabled: false }) }),
    )
  })
})

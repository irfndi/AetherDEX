import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAccount, useChainId, usePublicClient, useSwitchChain, useWalletClient } from "wagmi"
import { LiquidityForm, type Pool, type Token } from "../../src/components/liquidity/LiquidityForm"

const { balanceRead } = vi.hoisted(() => ({
  balanceRead: vi.fn(() => ({ isPending: true, isLoading: false, isError: false, data: undefined })),
}))

vi.mock("wagmi", () => ({
  useAccount: vi.fn(),
  useBalance: balanceRead,
  useChainId: vi.fn(),
  usePublicClient: vi.fn(),
  useReadContract: balanceRead,
  useSwitchChain: vi.fn(),
  useWalletClient: vi.fn(),
}))

vi.mock("../../src/components/WalletConnect", () => ({
  requestWalletConnect: vi.fn(),
}))

const token0: Token = {
  address: "0x1111111111111111111111111111111111111111",
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
}
const token1: Token = {
  address: "0x2222222222222222222222222222222222222222",
  symbol: "WETH",
  name: "Wrapped Ether",
  decimals: 18,
}

// Positions behind the mocked StateView: P1 [-120, 120) L=500k, P2 [0, 240)
// L=500k → active liquidity at tick 0 is 1_000_000 (pool.liquidity below).
const NETS = new Map<number, bigint>([
  [-120, 500_000n],
  [0, 500_000n],
  [120, -500_000n],
  [240, -500_000n],
])

const readContract = vi.fn(async ({ args }: { args: readonly [string, number] }) => {
  const net = NETS.get(args[1]) ?? 0n
  return [net < 0n ? -net : net, net] as const
})

function poolFixture(overrides: Partial<Pool> = {}): Pool {
  return {
    poolId: `0x${"ab".repeat(32)}`,
    token0Address: token0.address,
    token1Address: token1.address,
    hookAddress: "0x3333333333333333333333333333333333333333",
    fee: 3000,
    tickSpacing: 60,
    sqrtPriceX96: "79228162514264337593543950336",
    currentTick: 0,
    liquidity: "1000000",
    tvlUsd: 0,
    volume24hUsd: 0,
    fees24hUsd: 0,
    isActive: true,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("VITE_STATE_VIEW_ADDRESS", "0x4444444444444444444444444444444444444444")
  vi.mocked(useAccount).mockReturnValue({ address: undefined, isConnected: false } as never)
  vi.mocked(useChainId).mockReturnValue(11155111)
  vi.mocked(usePublicClient).mockReturnValue({ readContract } as never)
  vi.mocked(useSwitchChain).mockReturnValue({ mutate: vi.fn(), isPending: false } as never)
  vi.mocked(useWalletClient).mockReturnValue({ data: undefined } as never)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("LiquidityForm mountain depth", () => {
  it("renders real StateView depth bars instead of the unavailable fallback", async () => {
    const { container } = render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)

    // Regression: the form never passed liquidityDistribution, so the
    // "Pool depth data unavailable" fallback was the only thing users saw.
    await screen.findByLabelText("Pool liquidity depth")
    expect(screen.queryByText("Pool depth data unavailable")).toBeNull()
    const bars = container.querySelectorAll('[aria-label="Pool liquidity depth"] > span')
    expect(bars).toHaveLength(49)
    // Window [−1440, 1440) step 60: [0,60) and [60,120) carry P1+P2 = 1e6
    // (the maximum → 100%); [120,180) carries P2 only (50%).
    expect(bars[24]?.getAttribute("style")).toContain("height: 100%")
    expect(bars[25]?.getAttribute("style")).toContain("height: 100%")
    expect(bars[26]?.getAttribute("style")).toContain("height: 50%")
    expect(bars[0]?.getAttribute("style")).toContain("height: 0%")
    expect(container.querySelector("[data-current-tick-marker]")).not.toBeNull()
    // Every window tick was probed on-chain exactly once.
    expect(readContract).toHaveBeenCalledTimes(49)
  })

  it("keeps the honest fallback when no StateView address is configured", async () => {
    vi.stubEnv("VITE_STATE_VIEW_ADDRESS", "")
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)
    expect(await screen.findByText("Pool depth data unavailable")).toBeDefined()
    expect(readContract).not.toHaveBeenCalled()
  })

  it("centers the default range on the pool's current tick", () => {
    const { container } = render(
      <LiquidityForm pool={poolFixture({ currentTick: 3050 })} token0={token0} token1={token1} />,
    )
    // Anchor = 3000; defaults span ±10 spacings like the old −600/+600 width.
    expect((container.querySelector("#liquidity-lower-tick") as HTMLInputElement | null)?.value).toBe("2400")
    expect((container.querySelector("#liquidity-upper-tick") as HTMLInputElement | null)?.value).toBe("3600")
  })
})

describe("LiquidityForm fee surface", () => {
  it("shows the exact 0.1% fee and net deposit for the v4 router path", async () => {
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)
    await userEvent.type(screen.getByLabelText(/Amount \(USDC\)/), "10000")
    // 10 bps of 10,000 USDC = 10 USDC (regression: formatter rendered "1").
    expect(screen.getByText("10 USDC")).toBeDefined()
    expect(screen.getByText("9990 USDC")).toBeDefined()
  })

  it("charges the same 0.1% entry fee on the v3 zap path (no zero-fee promise)", async () => {
    const user = userEvent.setup()
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)
    await user.type(screen.getByLabelText(/Amount \(USDC\)/), "10000")
    await user.click(screen.getByRole("button", { name: "Uniswap v3" }))

    // AetherV3ZapExecutor charges the same immutable 10 bps as AetherRouter
    // (#365, shared ProtocolFee library): 10 USDC fee, 9,990 USDC net — the
    // v3 panel must not promise a fee-free full-amount deposit.
    expect(screen.queryByText(/no entry fee taken/i)).toBeNull()
    expect(screen.getByText("10 USDC")).toBeDefined()
    expect(screen.getByText("9990 USDC")).toBeDefined()
    expect(screen.queryByText("10000 USDC")).toBeNull()
  })

  it("shows the floored zero fee for sub-bps v3 deposits without promising a fee-free path", async () => {
    const user = userEvent.setup()
    const { container } = render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)
    await user.type(screen.getByLabelText(/Amount \(USDC\)/), "0.000999")
    await user.click(screen.getByRole("button", { name: "Uniswap v3" }))

    // floor(999 * 10 / 10_000) = 0 base units: the fee legitimately floors to
    // zero for sub-bps dust and net = gross — but larger v3 deposits still
    // pay 0.1%, so the copy must not claim the v3 path is fee-free.
    expect(screen.getByText("0 USDC")).toBeDefined()
    expect(screen.getByText("0.000999 USDC")).toBeDefined()
    expect(screen.queryByText(/no entry fee taken/i)).toBeNull()
    expect(container.textContent).toContain("same fee on the v4 router and the v3 zap")
  })

  it("labels the pool fee as LP fee and avoids the misleading privately CTA", () => {
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)
    expect(screen.getByText("Pool fee (to LPs)")).toBeDefined()
    expect(screen.queryByRole("button", { name: /privately/i })).toBeNull()
  })
})

describe("LiquidityForm balance and validation surfacing", () => {
  function connectWithBalance(rawValue: bigint, formatted: string) {
    vi.mocked(useAccount).mockReturnValue({
      address: "0x5555555555555555555555555555555555555555",
      isConnected: true,
    } as never)
    balanceRead.mockReturnValue({
      isPending: false,
      isLoading: false,
      isError: false,
      data: rawValue,
      value: rawValue,
      decimals: 6,
      formatted,
    } as never)
  }

  it("shows the real balance, MAX fills it, and an excess amount warns before signing", async () => {
    const user = userEvent.setup()
    connectWithBalance(5_000_000n, "5")
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)

    expect(screen.getByText(/Balance: 5 USDC/)).toBeDefined()
    await user.click(screen.getByRole("button", { name: /Use full USDC balance/ }))
    expect(screen.getByLabelText(/Amount \(USDC\)/)).toHaveValue("5")

    await user.clear(screen.getByLabelText(/Amount \(USDC\)/))
    await user.type(screen.getByLabelText(/Amount \(USDC\)/), "6")
    expect(screen.getByText(/exceeds your USDC balance/)).toBeDefined()
  })

  it("keeps the connected submit enabled so invalid input surfaces field errors", async () => {
    const user = userEvent.setup()
    connectWithBalance(5_000_000n, "5")
    render(<LiquidityForm pool={poolFixture()} token0={token0} token1={token1} />)

    const submit = screen.getByRole("button", { name: "Add liquidity" })
    expect((submit as HTMLButtonElement).disabled).toBe(false)
    await user.click(submit)
    expect(await screen.findByText("Enter an amount greater than zero.")).toBeDefined()
    expect(screen.getByText(/Fix the highlighted fields/)).toBeDefined()
  })
})

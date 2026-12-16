import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { CONNECT_WALLET_EVENT } from "../../src/components/WalletConnect"
import { HomePage } from "../../src/routes/index"

const accountState = vi.hoisted(() => ({ connected: false }))

vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: accountState.connected ? "0x1111111111111111111111111111111111111111" : undefined,
    isConnected: accountState.connected,
    isReconnecting: false,
  }),
  useChainId: () => 1,
  useChains: () => [],
  useConnect: () => ({ connect: vi.fn(), connectors: [], isPending: false, error: null }),
  useDisconnect: () => ({ disconnect: vi.fn(), error: null, isPending: false }),
  useEnsName: () => ({ data: null }),
  useSwitchChain: () => ({ mutate: vi.fn(), error: null, isPending: false }),
}))

function renderHome() {
  const rootRoute = createRootRoute()
  const child = (path: string) => createRoute({ getParentRoute: () => rootRoute, path })
  const routeTree = rootRoute.addChildren([child("/"), child("swap"), child("pools"), child("playground")])
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) })
  return render(
    <RouterContextProvider router={router}>
      <HomePage />
    </RouterContextProvider>,
  )
}

describe("HomePage", () => {
  beforeEach(() => {
    accountState.connected = false
  })

  it("leads with the value proposition and wallet-free paths when disconnected", () => {
    renderHome()
    expect(screen.getByRole("heading", { name: /Provide liquidity within a price range/ })).toBeDefined()
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeDefined()
    expect(screen.getByRole("link", { name: "Browse pools" }).getAttribute("href")).toContain("/pools")
    expect(screen.getByRole("link", { name: "playground" })).toHaveAttribute("href", "/playground")
  })

  it("asks the header wallet menu to open from the primary CTA", async () => {
    const user = userEvent.setup()
    const onConnectRequest = vi.fn()
    window.addEventListener(CONNECT_WALLET_EVENT, onConnectRequest)
    renderHome()

    await user.click(screen.getByRole("button", { name: "Connect wallet" }))
    expect(onConnectRequest).toHaveBeenCalledTimes(1)
    window.removeEventListener(CONNECT_WALLET_EVENT, onConnectRequest)
  })

  it("renders the range illustration labels as separate columns, with bars and caption", () => {
    renderHome()
    const labels = ["Lower price", "Current price", "Upper price"].map((name) => screen.getByText(name))
    expect(new Set(labels).size).toBe(3)
    for (const label of labels) {
      expect(label.tagName).toBe("LI")
      expect(label.closest("figure")).not.toBeNull()
      expect(label.closest('[aria-hidden="true"]')).toBeNull()
      expect(label.className).toContain("min-w-0")
    }
    const list = labels[0]?.closest("ul")
    expect(list?.className).toContain("grid-cols-3")
    const figure = labels[0]?.closest("figure")
    expect(figure?.querySelector('[aria-hidden="true"]')?.children).toHaveLength(10)
    expect(screen.getByText(/Illustration of a range, not live data/)).toBeDefined()
  })

  it("states the protocol fee plainly, with no invented numbers", () => {
    renderHome()
    expect(screen.getByText(/0\.1% entry fee to the treasury/)).toBeDefined()
    expect(screen.getByText(/Swaps pay no protocol fee/)).toBeDefined()
  })

  it("offers swap and liquidity destinations when connected", () => {
    accountState.connected = true
    renderHome()
    expect(screen.getByRole("link", { name: "Swap tokens" })).toHaveAttribute("href", "/swap")
    expect(screen.getByRole("link", { name: "Browse pools to add liquidity" }).getAttribute("href")).toContain("/pools")
    expect(screen.queryByRole("button", { name: "Connect wallet" })).toBeNull()
    expect(screen.getByText(/Connected as/)).toBeDefined()
  })
})

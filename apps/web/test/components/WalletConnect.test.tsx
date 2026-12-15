import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useAccount, useChainId, useChains, useConnect, useDisconnect, useEnsName, useSwitchChain } from "wagmi"
import { CONNECT_WALLET_EVENT, WalletConnect } from "../../src/components/WalletConnect"

vi.mock("wagmi", () => ({
  useAccount: vi.fn(),
  useChainId: vi.fn(),
  useChains: vi.fn(),
  useConnect: vi.fn(),
  useDisconnect: vi.fn(),
  useEnsName: vi.fn(),
  useSwitchChain: vi.fn(),
}))

const connect = vi.fn()
const switchChain = vi.fn()
const disconnect = vi.fn()
const injectedConnector = { uid: "injected-1", name: "Injected" }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useConnect).mockReturnValue({
    connect,
    connectors: [injectedConnector],
    isPending: false,
    error: null,
  } as never)
  vi.mocked(useAccount).mockReturnValue({ address: undefined, isConnected: false } as never)
  vi.mocked(useChainId).mockReturnValue(1)
  vi.mocked(useChains).mockReturnValue([
    { id: 1, name: "Ethereum" },
    { id: 137, name: "Polygon" },
  ] as never)
  vi.mocked(useDisconnect).mockReturnValue({ disconnect, error: null, isPending: false } as never)
  vi.mocked(useEnsName).mockReturnValue({ data: null } as never)
  vi.mocked(useSwitchChain).mockReturnValue({ mutate: switchChain, error: null, isPending: false } as never)
})

function renderConnected() {
  vi.mocked(useAccount).mockReturnValue({ address: "0xabc", isConnected: true } as never)
  render(<WalletConnect />)
}

describe("WalletConnect", () => {
  it("lists connectors when disconnected and connects the picked wallet", async () => {
    const user = userEvent.setup()
    render(<WalletConnect />)

    await user.click(screen.getByText("Injected"))

    expect(connect).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledWith({ connector: injectedConnector })
  })

  it("opens the menu when another part of the app requests wallet connection", () => {
    render(<WalletConnect />)

    // The menu is always in the DOM (CSS hides it); the request event adds the
    // open class that forces it visible even without focus in the dropdown.
    act(() => {
      window.dispatchEvent(new Event(CONNECT_WALLET_EVENT))
    })

    expect(screen.getByText("Injected").closest("ul")?.parentElement?.className).toContain("dropdown-open")
  })

  it("closes on Escape and returns focus to the trigger", async () => {
    const user = userEvent.setup()
    render(<WalletConnect />)
    const trigger = screen.getByRole("button", { name: "Connect Wallet" })

    await user.click(trigger)
    expect(trigger).toHaveAttribute("aria-expanded", "true")

    await user.keyboard("{Escape}")
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(document.activeElement).toBe(trigger)
  })

  it("renders the address and network list when connected", () => {
    renderConnected()

    expect(screen.getByText("0xabc")).toBeDefined()
    expect(screen.getAllByText("Ethereum").length).toBeGreaterThan(0)
    expect(screen.getByText("Polygon")).toBeDefined()
  })

  it("shows the chain name in the badge instead of the raw chain id", () => {
    renderConnected()

    expect(screen.queryByText("1")).toBeNull()
    expect(screen.getAllByText("Ethereum").length).toBeGreaterThan(0)
  })

  it("disables chain switch and disconnect actions while an action is pending", () => {
    vi.mocked(useSwitchChain).mockReturnValue({ mutate: switchChain, error: null, isPending: true } as never)
    renderConnected()

    expect(screen.getByText("Polygon").closest("button")?.disabled).toBe(true)
    expect(screen.getByText("Disconnect").closest("button")?.disabled).toBe(true)
  })

  it("switches only to non-active chains", async () => {
    const user = userEvent.setup()
    renderConnected()

    const active = screen.getByRole("button", { name: "Ethereum" })
    expect(active.closest("button")?.disabled).toBe(true)
    await user.click(active)
    expect(switchChain).not.toHaveBeenCalled()

    await user.click(screen.getByText("Polygon"))
    expect(switchChain).toHaveBeenCalledTimes(1)
    expect(switchChain).toHaveBeenCalledWith({ chainId: 137 })
  })

  it("shows an inline error when switching chains fails", () => {
    vi.mocked(useSwitchChain).mockReturnValue({
      mutate: switchChain,
      error: new Error("User rejected request"),
      isPending: false,
    } as never)
    renderConnected()

    expect(screen.getByRole("alert")).toHaveTextContent("User rejected request")
  })

  it("shows a pending state while switching", () => {
    vi.mocked(useSwitchChain).mockReturnValue({ mutate: switchChain, error: null, isPending: true } as never)
    renderConnected()

    expect(screen.getByText("Switching…")).toBeDefined()
  })

  it("disconnects the wallet", async () => {
    const user = userEvent.setup()
    renderConnected()

    await user.click(screen.getByText("Disconnect"))

    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})

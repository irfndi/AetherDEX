import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { Address } from "../../src/components/Address"
import { TokenChip } from "../../src/components/TokenChip"

describe("Address", () => {
  it("truncates a long address", () => {
    render(<Address address="0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" />)
    const el = screen.getByText("0xA0b8\u2026eB48")
    expect(el).toBeDefined()
    expect(el.title).toBe("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")
  })

  it("renders short address as-is", () => {
    render(<Address address="0x12" />)
    expect(screen.getByText("0x12")).toBeDefined()
  })

  it("renders empty address as-is", () => {
    const { container } = render(<Address address="" />)
    const spans = container.querySelectorAll("span")
    expect(spans.length).toBeGreaterThan(0)
    expect(spans[0]?.textContent).toBe("")
  })

  it("honors a custom length", () => {
    render(<Address address="0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" length={6} />)
    expect(screen.getByText("0xA0b869\u202606eB48")).toBeDefined()
  })

  it("clamps degenerate length values instead of expanding output", () => {
    const full = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
    for (const length of [0, -1, 2.5]) {
      const { container, unmount } = render(<Address address={full} length={length} />)
      const text = (container.firstChild as HTMLElement).textContent ?? ""
      expect(text).not.toBe("0x\u2026")
      expect(text.length).toBeLessThanOrEqual(full.length)
      expect(text).toContain("\u2026")
      unmount()
    }
  })
})

describe("TokenChip", () => {
  const mockToken = {
    address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
  }

  it("renders token symbol and shortened address", () => {
    render(<TokenChip token={mockToken} />)
    expect(screen.getByText("USDC")).toBeDefined()
    expect(screen.getByText("0xA0b...B48")).toBeDefined()
  })

  it("renders logo when logoURI provided", () => {
    const tokenWithLogo = { ...mockToken, logoURI: "https://example.com/logo.png" }
    render(<TokenChip token={tokenWithLogo} />)
    const img = screen.getByRole("img", { name: "USDC" }) as HTMLImageElement
    expect(img.src).toBe("https://example.com/logo.png")
  })

  it("renders remove button when onRemove provided", () => {
    const onRemove = vi.fn()
    render(<TokenChip token={mockToken} onRemove={onRemove} />)
    const removeBtn = screen.getByRole("button", { name: "Remove USDC" })
    removeBtn.click()
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it("rejects non-https logo URLs", () => {
    render(<TokenChip token={{ ...mockToken, logoURI: "http://example.com/logo.png" }} />)
    expect(screen.queryByRole("img")).toBeNull()
  })

  it("adds referrerPolicy to allowed logo images", () => {
    render(<TokenChip token={{ ...mockToken, logoURI: "https://example.com/logo.png" }} />)
    expect(screen.getByRole("img", { name: "USDC" }).getAttribute("referrerpolicy")).toBe("no-referrer")
  })

  it("falls back to a monogram when the logo fails to load", () => {
    const { container } = render(<TokenChip token={{ ...mockToken, logoURI: "https://example.com/logo.png" }} />)
    fireEvent.error(screen.getByRole("img", { name: "USDC" }))
    expect(screen.queryByRole("img")).toBeNull()
    expect(container.querySelector(".bg-base-300")?.textContent).toBe("U")
  })
})

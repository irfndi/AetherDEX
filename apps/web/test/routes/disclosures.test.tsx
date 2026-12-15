import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { PrivacyPage } from "../../src/routes/privacy"
import { RiskPage } from "../../src/routes/risk"
import { TermsPage } from "../../src/routes/terms"

const TEMPLATE_MARKER = /counsel review required/i

describe("disclosure pages", () => {
  it("marks every page as a template requiring counsel review", () => {
    render(<TermsPage />)
    expect(screen.getByText(TEMPLATE_MARKER)).toBeDefined()
    expect(screen.getByRole("heading", { level: 1, name: "Terms of use" })).toBeDefined()
  })

  it("privacy page carries the same template marker and on-chain deletion limit", () => {
    render(<PrivacyPage />)
    expect(screen.getByText(TEMPLATE_MARKER)).toBeDefined()
    expect(screen.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeDefined()
    expect(document.body.textContent).toContain("cannot be deleted")
    expect(document.body.textContent).toContain("session storage")
  })

  it("risk page carries the same template marker", () => {
    render(<RiskPage />)
    expect(screen.getByText(TEMPLATE_MARKER)).toBeDefined()
    expect(screen.getByRole("heading", { level: 1, name: "Risk disclosures" })).toBeDefined()
  })

  it("terms state the 0.1% entry fee paths and the swap fee split", () => {
    render(<TermsPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("0.1%")
    expect(text).toContain("AetherDEX router")
    expect(text).toContain("v3 zap")
    expect(text).toContain("no protocol fee on swaps")
    expect(text).toContain("accrue to liquidity providers")
  })

  it("terms describe path-dependent custody instead of a blanket claim", () => {
    render(<TermsPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("ledger")
    expect(text).toContain("not a transferable Uniswap position NFT")
    expect(text).toContain("minted through Uniswap's canonical v3 position manager")
  })

  it("terms cover automation and TWAP limits", () => {
    render(<TermsPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("evaluation-only")
    expect(text).toContain("TWAP")
    expect(text).toContain("cannot redirect TP/SL proceeds")
  })

  it("terms refuse investment advice and return promises", () => {
    render(<TermsPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("is investment, financial, tax, or legal advice")
    expect(text).not.toContain("guaranteed APR")
    expect(text).toContain("unaudited")
  })

  it("risk page quantifies repeated entry fees as an illustration", () => {
    render(<RiskPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("Illustration only, not a forecast")
    expect(text).toContain("1.2% of principal per year")
    expect(text).toContain("impermanent loss")
    expect(text).toContain("no AetherDEX protocol fee")
  })

  it("risk page warns that evaluation-only keepers submit nothing", () => {
    render(<RiskPage />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("does not submit transactions at all")
    expect(text).toContain("not a guaranteed price")
  })

  it("every disclosure page cross-links the other two pages", () => {
    render(<TermsPage />)
    expect(screen.getByRole("link", { name: "Privacy policy" }).getAttribute("href")).toBe("/privacy")
    expect(screen.getByRole("link", { name: "Risk disclosures" }).getAttribute("href")).toBe("/risk")
    expect(screen.getByRole("link", { name: "Terms of use" }).getAttribute("href")).toBe("/terms")
  })
})

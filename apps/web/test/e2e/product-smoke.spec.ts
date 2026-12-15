import type { Page } from "@playwright/test"
import { installDexScreenerMock, installMockApi, POOL_ID, trackPageErrors, USDC, WETH } from "./mock-api"
import { expect, test } from "./mocked"

/**
 * Real-browser product journeys against a route-mocked API (see mock-api.ts
 * for why the API edge is doubled and what is still genuinely exercised).
 * Assertions are on visible data, URLs, and recorded requests — no snapshots.
 */

async function pickToken(page: Page, symbol: string): Promise<void> {
  await page.getByRole("button", { name: "Select token" }).first().click()
  await page.locator("ul.menu li button", { hasText: symbol }).first().click()
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
  }))
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewportWidth)
}

test.describe("app load", () => {
  test("/ shows the landing page, its swap destination works, and it mounts clean: no page errors, no console errors, no failed API requests", async ({
    page,
  }) => {
    const errors = trackPageErrors(page)
    const api = await installMockApi(page)

    await page.goto("/")
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole("heading", { name: /Provide liquidity within a price range/ })).toBeVisible()
    await expect(page.locator("main").getByRole("button", { name: "Connect wallet" })).toBeVisible()
    for (const link of ["Swap", "Pools", "Positions", "Portfolio", "Playground"]) {
      await expect(page.getByRole("link", { name: link, exact: true })).toBeVisible()
    }

    await page
      .locator("main")
      .getByRole("link", { name: /Swap tokens/ })
      .first()
      .click()
    await expect(page).toHaveURL(/\/swap$/)
    await expect(page.getByRole("heading", { name: "Swap" })).toBeVisible()

    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
    expect(api.requests.map((r) => r.status).filter((s) => s >= 400)).toEqual([])
  })

  test("mobile menu opens from its labelled button, marks the current page, and closes on navigation", async ({
    page,
  }) => {
    await installMockApi(page)
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto("/")

    const menuButton = page.getByRole("button", { name: /Menu/ })
    await expect(menuButton).toBeVisible()
    await menuButton.click()
    await expect(menuButton).toHaveAttribute("aria-expanded", "true")

    const poolsLink = page.getByRole("link", { name: "Pools", exact: true })
    await expect(poolsLink).toBeVisible()
    await poolsLink.click()
    await expect(page).toHaveURL(/\/pools/)
    await expect(menuButton).toHaveAttribute("aria-expanded", "false")
  })
})

test.describe("pools list -> pool detail -> add liquidity form", () => {
  test("lists mocked pools with symbols/stats; detail renders range form + fee estimate; disconnected submit opens wallet menu", async ({
    page,
  }) => {
    const errors = trackPageErrors(page)
    const api = await installMockApi(page)

    await page.goto("/pools")
    await expect(page.getByRole("heading", { name: "Pools" })).toBeVisible()
    await expect(page.getByText("$4.21M").first()).toBeVisible()
    await expect(page.getByText("0.30%").first()).toBeVisible()
    expect(api.requests.some((r) => r.pathname === "/api/v1/pools" && r.method === "GET")).toBe(true)

    await page.getByRole("link", { name: /WETH/ }).first().click()
    await expect(page).toHaveURL(new RegExp(`/pools/${POOL_ID}\\?`))
    await expect(page.getByRole("heading", { name: "Add liquidity" })).toBeVisible()

    // Characterization of the known S2 gap (docs/research/feature-integrity.md
    // §2): LiquidityForm never passes liquidityDistribution, so the mountain
    // renders its fallback. When depth data is wired this assertion must flip.
    await expect(page.getByText("Pool depth data unavailable")).toBeVisible()

    await expect(page.getByLabel("Amount (WETH)")).toBeVisible()
    await expect(page.getByRole("spinbutton", { name: "Lower tick", exact: true })).toHaveValue("-600")
    await expect(page.getByRole("spinbutton", { name: "Upper tick", exact: true })).toHaveValue("600")

    // 0.1% entry-fee estimate is bigint-exact on a 10 WETH deposit.
    await page.getByLabel("Amount (WETH)").fill("10")
    await expect(page.getByText("0.01 WETH")).toBeVisible()
    await expect(page.getByText("9.99 WETH")).toBeVisible()

    // Disconnected submit must route to wallet connect (header menu opens via
    // the aether:connect-wallet event), not silently no-op.
    await page.getByRole("button", { name: "Connect wallet to continue" }).click()
    await expect(page.getByRole("button", { name: "Injected" })).toBeVisible()

    expect(errors.pageErrors).toEqual([])
    expect(api.requests.map((r) => r.status).filter((s) => s >= 400)).toEqual([])
  })

  test("empty pool list renders the honest empty state", async ({ page }) => {
    await installMockApi(page, { pools: [] })
    await page.goto("/pools")
    await expect(page.getByText("No pools found.")).toBeVisible()
  })
})

test.describe("swap quote UI", () => {
  test("selecting tokens + amount fires a real quote request and renders quote details", async ({ page }) => {
    const errors = trackPageErrors(page)
    const api = await installMockApi(page)

    await page.goto("/swap")
    await pickToken(page, "WETH")
    await pickToken(page, "USDC")
    await page.getByLabel("You pay").fill("1.5")

    // QuoteDetails from the mocked SwapQuote at a fixture 3000 USDC/WETH rate.
    await expect(page.getByText("1 WETH = 3000.000000 USDC")).toBeVisible()
    await expect(page.getByText("Free · 0%")).toBeVisible()
    await expect(page.getByText("4477.50 USDC")).toBeVisible()
    await expect(page.getByLabel("You receive")).toHaveValue("4500.00")

    const quoteUrls = api.requests.filter((r) => r.pathname === "/api/v1/quote").map((r) => new URL(r.url))
    expect(quoteUrls.length).toBeGreaterThanOrEqual(1)
    expect(quoteUrls[0]?.searchParams.get("tokenIn")).toBe(WETH.address)
    expect(quoteUrls[0]?.searchParams.get("tokenOut")).toBe(USDC.address)
    expect(quoteUrls[0]?.searchParams.get("amountIn")).toBe("1.5")

    // Slippage preset re-quotes with the new tolerance.
    await page.getByRole("button", { name: "Settings" }).click()
    await page.getByRole("button", { name: "1.0%" }).click()
    await expect
      .poll(() =>
        api.requests.some((r) => r.pathname === "/api/v1/quote" && new URL(r.url).searchParams.get("slippage") === "1"),
      )
      .toBe(true)

    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })
})

test.describe("playground with live (mocked) pools", () => {
  test("uses API pools instead of the bundled fallback and seeds the ±25% range", async ({ page }) => {
    await installMockApi(page)
    await page.goto("/playground")

    await expect(page.getByRole("heading", { name: "LP Playground" })).toBeVisible()
    await expect(page.getByText(/bundled sample pools/i)).toBeHidden()
    await expect(page.locator("#playground-pool option")).toHaveCount(2)
    // Mocked pool tick is 0 (price 1), so the default seed is 0.75 / 1.25.
    await expect(page.getByLabel("Lower price")).toHaveValue("0.75")
    await expect(page.getByLabel("Upper price")).toHaveValue("1.25")
    await expect(page.getByText("Paper allocation")).toBeVisible()
  })
})

test.describe("positions/portfolio auth gating (disconnected)", () => {
  test("both pages show the wallet-required state, fire no positions request, and their connect buttons open the header menu", async ({
    page,
  }) => {
    const api = await installMockApi(page)

    await page.goto("/positions")
    await expect(page.getByText("Wallet required")).toBeVisible()
    await expect(page.getByText("Connect your wallet")).toBeVisible()
    await page.locator("main").getByRole("button", { name: "Connect wallet" }).click()
    await expect(page.getByRole("button", { name: "Injected" })).toBeVisible()

    await page.goto("/portfolio")
    await expect(page.getByText("Wallet required")).toBeVisible()
    await expect(page.getByText("Connect your wallet")).toBeVisible()
    await page.getByRole("button", { name: "Open wallet" }).click()
    await expect(page.getByRole("button", { name: "Injected" })).toBeVisible()

    // Gating is real: without a connected wallet the index is never queried.
    expect(api.requests.filter((r) => r.pathname.includes("/users/"))).toEqual([])
  })
})

test.describe("pool creation gating (disconnected)", () => {
  test("factory-not-configured copy shows and the intent button stays disabled even with valid input + ack", async ({
    page,
  }) => {
    await page.goto("/pools/new")

    await expect(page.getByRole("heading", { name: "Create a new pool" })).toBeVisible()
    await expect(page.getByText(/Pool factory deployment is not configured/)).toBeVisible()
    await expect(page.getByText("Free", { exact: true })).toBeVisible()

    await page.getByLabel("Token0 address").fill(USDC.address)
    await page.getByLabel("Token1 address").fill(WETH.address)
    await page.getByLabel("Transaction deadline").fill("2099-12-31T00:00")
    await page.getByRole("checkbox").click()

    await expect(page.getByRole("button", { name: "Prepare pool creation intent" })).toBeDisabled()
  })
})

test.describe("mobile responsive (mocked API)", () => {
  test.use({ viewport: { width: 375, height: 667 } })

  test("playground fits a narrow viewport", async ({ page }) => {
    await installMockApi(page)
    await page.goto("/playground")
    await expect(page.getByRole("heading", { name: "LP Playground" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test("pool detail fits a narrow viewport", async ({ page }) => {
    await installMockApi(page)
    await page.goto(`/pools/${POOL_ID}`)
    await expect(page.getByRole("heading", { name: "Add liquidity" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test("charts fits a narrow viewport", async ({ page }) => {
    await installDexScreenerMock(page)
    await page.routeWebSocket("ws://localhost:8080/ws/prices/**", () => {})
    await page.goto(`/charts/${WETH.address}`)
    await expect(page.getByRole("heading", { name: "Token chart" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
})

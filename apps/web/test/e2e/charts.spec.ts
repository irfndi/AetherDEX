import type { WebSocketRoute } from "@playwright/test"
import { installDexScreenerMock, trackPageErrors, USDC, WETH } from "./mock-api"
import { expect, test } from "./mocked"

/**
 * Token chart page: DexScreener embeds/API and the price-ticker WebSocket are
 * doubled at the network edge (Playwright routeWebSocket), so the test drives
 * the real PriceTicker envelope handling — including its accept-predicate
 * filtering of other tokens' frames — without a live hub.
 */

const WS_PATTERN = "ws://localhost:8080/ws/prices/**"

test.describe("token chart + price ticker", () => {
  test("ignores other-token WS frames, then renders this token's price envelope; DexScreener stats card renders", async ({
    page,
  }) => {
    const errors = trackPageErrors(page)
    let serverWs: WebSocketRoute | undefined
    await page.routeWebSocket(WS_PATTERN, (ws) => {
      serverWs = ws
      ws.onMessage(() => {})
    })
    await installDexScreenerMock(page)

    await page.goto(`/charts/${WETH.address}`)
    await expect(page.getByRole("heading", { name: "Token chart" })).toBeVisible()
    await expect.poll(() => serverWs !== undefined).toBe(true)
    const socket = serverWs
    if (!socket) throw new Error("price-ticker WebSocket was not opened")

    // Graceful pre-frame state: placeholder price, page fully rendered.
    await expect(page.getByText("—", { exact: true }).first()).toBeVisible()

    // A frame for another token must be dropped by the accept predicate.
    socket.send(
      JSON.stringify({ type: "price", data: { tokenAddress: USDC.address, price: 1, change24h: 9, volume24h: 1 } }),
    )
    // Negative assertion needs a beat for the frame to be processed (and dropped).
    await page.waitForTimeout(300)
    await expect(page.getByText("—", { exact: true }).first()).toBeVisible()
    await expect(page.getByText("$3,000.50")).toBeHidden()

    // This token's envelope (lowercased address, as the hub broadcasts) renders.
    socket.send(
      JSON.stringify({
        type: "price",
        data: { tokenAddress: WETH.address.toLowerCase(), price: 3000.5, change24h: 2.5, volume24h: 1_250_000 },
      }),
    )
    await expect(page.getByText("$3,000.50")).toBeVisible()
    // Both the ticker and the PoolStats card render the +2.50% change.
    await expect(page.getByText("+2.50%").first()).toBeVisible()
    await expect(page.getByText(/Vol \$1\.25M/)).toBeVisible()

    // PoolStats from the mocked DexScreener API.
    await expect(page.getByText("WETH / USDC")).toBeVisible()
    await expect(page.getByText("$4.21M")).toBeVisible()

    // Chart iframe targets the default chain (1 = ethereum). Characterization:
    // pool/chart chain threading for Robinhood (4663) does not exist yet.
    const src = await page.locator('iframe[title^="DexScreener chart"]').getAttribute("src")
    expect(src).toContain(`dexscreener.com/ethereum/${WETH.address}`)

    expect(errors.pageErrors).toEqual([])
  })

  test("degrades cleanly when DexScreener API fails and no WS frame arrives: stats unavailable card + ticker placeholder, no page errors", async ({
    page,
  }) => {
    const errors = trackPageErrors(page)
    await page.routeWebSocket(WS_PATTERN, () => {})
    await installDexScreenerMock(page, 500)

    await page.goto(`/charts/${WETH.address}`)
    await expect(page.getByRole("heading", { name: "Token chart" })).toBeVisible()
    await expect(page.getByText("Pool stats could not be loaded.")).toBeVisible()
    await expect(page.getByText("The market data request failed. Your pool data is not affected.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible()
    await expect(page.getByText("—", { exact: true }).first()).toBeVisible()

    expect(errors.pageErrors).toEqual([])
  })
})

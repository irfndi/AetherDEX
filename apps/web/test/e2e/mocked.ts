import { test as base } from "@playwright/test"

/**
 * Fixture for the route-mocked product journeys (see mock-api.ts).
 *
 * Unlike fixtures.ts (which aborts localhost:8080 so UI tests run with no API
 * at all), this fixture only silences third-party wallet-cloud chatter
 * (WalletConnect/Reown relay + config calls made with the placeholder project
 * id) and the DexScreener embed document (lazy iframe, would otherwise pull
 * real third-party JS into the page). The app's own API on localhost:8080 is
 * left alone for installMockApi to double deterministically.
 */
const BLOCKED_PATTERNS: RegExp[] = [/walletconnect\.(com|org)/, /web3modal\.com/, /reown\.com/]

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route(
      (url) => url.hostname === "dexscreener.com" || BLOCKED_PATTERNS.some((pattern) => pattern.test(url.href)),
      (route) => route.abort(),
    )
    await use(page)
  },
})

export { expect } from "@playwright/test"

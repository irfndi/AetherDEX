import {
  connectFakeWallet,
  installFakeWallet,
  installMockApi,
  POOL_ID,
  TEST_ADDRESS,
  TEST_NONCE,
  TEST_TOKEN,
  trackPageErrors,
  USDC,
  WETH,
} from "./mock-api"
import { expect, test } from "./mocked"

/**
 * Journeys that need a connected wallet, driven through a fake EIP-1193
 * injected provider (see installFakeWallet in mock-api.ts). The API stays
 * route-mocked; the wallet boundary, wagmi state, and SIWE message flow are
 * the real app code.
 */

test.describe("SIWE sign-in", () => {
  test("reaches nonce POST + verify, stores the session, and survives reload (hydration)", async ({ page }) => {
    const errors = trackPageErrors(page)
    const api = await installMockApi(page)
    await installFakeWallet(page)

    await page.goto("/swap")
    await connectFakeWallet(page)

    await page.getByRole("button", { name: "Sign In to Aether" }).click()
    // Successful sign-in flips the CTA from "Sign In to Aether" to the swap action.
    await expect(page.getByRole("button", { name: "Swap ? → ?" })).toBeVisible()

    // Regression guard for #350: the nonce MUST be fetched with POST (the
    // server route is POST-only; the mock 404s GET exactly like the server).
    const nonceRequests = api.requests.filter((r) => r.pathname === "/api/v1/auth/nonce")
    expect(nonceRequests).toHaveLength(1)
    expect(nonceRequests[0]?.method).toBe("POST")
    expect(api.requests.some((r) => r.pathname === "/api/v1/auth/nonce" && r.method === "GET")).toBe(false)

    expect(api.verifyBodies).toHaveLength(1)
    const verify = JSON.parse(api.verifyBodies[0] ?? "{}") as { message: string; signature: string }
    expect(verify.message).toContain(TEST_ADDRESS)
    expect(verify.message).toContain(`Nonce: ${TEST_NONCE}`)
    expect(verify.signature).toMatch(/^0x(ab){65}$/)

    const stored = await page.evaluate(() => sessionStorage.getItem("aetherdex-auth-token"))
    expect(stored).toBe(TEST_TOKEN)

    // Hydration (#336): a reload must not demand a fresh signature.
    await page.reload()
    await expect(page.getByRole("button", { name: "Swap ? → ?" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Sign In to Aether" })).toBeHidden()
    await expect(page.locator("main").getByRole("button", { name: "Connect Wallet" })).toBeHidden()

    expect(errors.pageErrors).toEqual([])
  })
})

test.describe("connected positions", () => {
  test("indexed position renders and the rebalance intent submits locally (no transaction)", async ({ page }) => {
    const errors = trackPageErrors(page)
    const api = await installMockApi(page)
    await installFakeWallet(page)

    await page.goto("/swap")
    await connectFakeWallet(page)
    await page.goto("/positions")

    await expect(page.getByText("Token 0 / Token 1")).toBeVisible()
    await expect(page.getByText("-1200 to 1200").first()).toBeVisible()
    await expect(page.getByLabel("New lower tick")).toHaveValue("-1200")
    await expect(page.getByLabel("New upper tick")).toHaveValue("1200")

    const positionsRequest = api.requests.find(
      (r) => r.pathname.includes("/users/") && r.pathname.endsWith("/positions"),
    )
    expect(positionsRequest?.pathname).toContain(TEST_ADDRESS)
    expect(positionsRequest?.status).toBe(200)

    await page.getByRole("button", { name: "Prepare rebalance intent" }).click()
    await expect(page.getByText(/Intent prepared locally/)).toBeVisible()
    await expect(page.getByText("Execution sequence")).toBeVisible()
    await expect(
      page.getByText("Execution sequence").locator("..").getByText("Unavailable", { exact: true }),
    ).toBeVisible()

    expect(errors.pageErrors).toEqual([])
  })
})

test.describe("connected portfolio", () => {
  test("position card renders raw-unit metrics and Refresh re-queries the index", async ({ page }) => {
    const api = await installMockApi(page)
    await installFakeWallet(page)

    await page.goto("/swap")
    await connectFakeWallet(page)
    await page.goto("/portfolio")

    await expect(page.getByText(POOL_ID)).toBeVisible()
    await expect(page.getByText("Active", { exact: true })).toBeVisible()
    await expect(page.getByText("-1200 to 1200")).toBeVisible()
    await expect(page.getByText("Token 0 amount · raw units")).toBeVisible()
    await expect(page.getByText("USD PnL is calculated after price snapshots are available")).toBeVisible()

    await page.getByRole("button", { name: "Refresh positions" }).click()
    await expect
      .poll(() =>
        api.requests.filter(
          (r) => r.pathname.includes("/users/") && new URL(r.url).searchParams.get("refresh") === "1",
        ),
      )
      .toHaveLength(1)
  })
})

test.describe("pool creation intent (connected)", () => {
  test("valid sorted pair + future deadline + ack prepares a local intent and states no transaction was submitted", async ({
    page,
  }) => {
    const errors = trackPageErrors(page)
    await installMockApi(page)
    await installFakeWallet(page)

    await page.goto("/swap")
    await connectFakeWallet(page)
    await page.goto("/pools/new")

    // USDC (0xA0b8…) sorts before WETH (0xC02a…): token0 must be the lower address.
    await page.getByLabel("Token0 address").fill(USDC.address)
    await page.getByLabel("Token1 address").fill(WETH.address)
    await page.getByLabel("Transaction deadline").fill("2099-12-31T00:00")
    await page.getByRole("checkbox").click()

    const prepare = page.getByRole("button", { name: "Prepare pool creation intent" })
    await expect(prepare).toBeEnabled()
    await prepare.click()

    await expect(page.getByText(/Pool creation intent prepared locally/)).toBeVisible()
    await expect(page.getByText(/No transaction was submitted/)).toBeVisible()
    expect(errors.pageErrors).toEqual([])
  })
})

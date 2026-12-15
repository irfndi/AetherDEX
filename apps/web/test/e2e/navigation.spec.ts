import { expect, test } from "./fixtures"

test.describe("Navigation", () => {
  test("home shows the landing page and its destinations lead to swap", async ({ page }) => {
    await page.goto("/")
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole("heading", { name: /Provide liquidity within a price range/ })).toBeVisible()

    await page
      .getByRole("link", { name: /Swap tokens/ })
      .first()
      .click()
    await expect(page).toHaveURL(/\/swap$/)
  })

  test("navbar links navigate between pages", async ({ page }) => {
    await page.goto("/swap")

    await page.getByRole("link", { name: "Pools" }).click()
    await expect(page).toHaveURL(/\/pools/)

    await page.getByRole("link", { name: "Portfolio" }).click()
    await expect(page).toHaveURL(/\/portfolio$/)
  })
})

import { expect, test } from "./fixtures"

test.describe("Swap page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/swap")
  })

  test("amount input accepts numbers and strips non-numeric characters", async ({ page }) => {
    const amountInput = page.getByPlaceholder("0.0").first()
    await amountInput.fill("abc")
    await expect(amountInput).toHaveValue("")
    await amountInput.fill("1.5")
    await expect(amountInput).toHaveValue("1.5")
  })
})

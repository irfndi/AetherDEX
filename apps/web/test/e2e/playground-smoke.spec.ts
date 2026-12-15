import { expect, test } from "./fixtures"

/**
 * Smoke path: LP Playground paper simulator (no wallet, no secrets, no API).
 *
 * The shared fixture aborts localhost:8080, so the pools query falls back to
 * the bundled sample pools — the page must still render a usable simulator.
 * Bugs this catches:
 * - The playground crashing or rendering blank when the API is unreachable
 *   (fallback-pool path), instead of degrading to sample data.
 * - Range preset buttons not re-seeding lower/upper prices around the pool
 *   price (stale bounds would misallocate the paper position).
 * - Invalid ranges (lower >= upper) still rendering allocation/scenario
 *   numbers instead of the validation state.
 *
 * The third fallback pool (tick 0, price exactly 1) is selected explicitly so
 * seeded bounds are plain decimals ("0.75"/"1.25") in number inputs.
 */
const PRICE_ONE_POOL_ID = "0xc300000000000000000000000000000000000000000000000000000000000003"

test.describe("LP Playground smoke", () => {
  test("fallback pools render allocation and scenarios; presets and validation behave", async ({ page }) => {
    await page.goto("/playground")

    await expect(page.getByRole("heading", { name: "LP Playground" })).toBeVisible()
    await expect(page.getByText(/showing bundled sample pools/i)).toBeVisible()

    const poolSelect = page.locator("#playground-pool")
    await expect(poolSelect).toBeVisible()
    await poolSelect.selectOption(PRICE_ONE_POOL_ID)

    // Default ±25% seed around price 1: allocation card + 9 scenario rows render.
    const lowerInput = page.getByLabel("Lower price")
    const upperInput = page.getByLabel("Upper price")
    await expect(lowerInput).toHaveValue("0.75")
    await expect(upperInput).toHaveValue("1.25")
    await expect(page.getByText("Paper allocation")).toBeVisible()
    const scenarioTable = page.getByRole("table", { name: "Simulated price move scenarios" })
    await expect(scenarioTable).toBeVisible()
    await expect(scenarioTable.getByRole("row")).toHaveCount(10) // header + 9 moves

    // ±5% preset re-seeds bounds around the current price.
    await page.getByRole("button", { name: "Set range ±5% around current price" }).click()
    await expect(lowerInput).toHaveValue("0.95")
    await expect(upperInput).toHaveValue("1.05")
    await expect(page.getByText("Paper allocation")).toBeVisible()

    // Inverted range: validation error, no allocation, scenarios replaced by guidance.
    await lowerInput.fill("2")
    // The message renders twice (field error + page-level range error); either proves validation fired.
    await expect(page.getByText("Upper price must be greater than lower price.").first()).toBeVisible()
    await expect(page.getByText("Fix the highlighted fields to generate scenarios.")).toBeVisible()
    // Invalid range: the allocation card stays visible with guidance instead of disappearing.
    await expect(
      page.getByText(
        "Enter a valid position size and price range to see how the paper position splits between token0 and token1.",
      ),
    ).toBeVisible()

    // A preset repairs the range and the simulator comes back.
    await page.getByRole("button", { name: "Set range ±25% around current price" }).click()
    await expect(lowerInput).toHaveValue("0.75")
    await expect(upperInput).toHaveValue("1.25")
    await expect(page.getByText("Paper allocation")).toBeVisible()
    await expect(
      page.getByText(
        "Enter a valid position size and price range to see how the paper position splits between token0 and token1.",
      ),
    ).toBeHidden()
    await expect(scenarioTable).toBeVisible()
  })
})

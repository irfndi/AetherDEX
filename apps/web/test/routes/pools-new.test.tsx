import { describe, expect, it } from "vitest"
import { type PoolCreationFormValues, validatePoolCreationForm } from "../../src/routes/pools.new"

const validValues: PoolCreationFormValues = {
  token0: "0x1111111111111111111111111111111111111111",
  token1: "0x2222222222222222222222222222222222222222",
  fee: "3000",
  tickSpacing: "60",
  priceInput: { kind: "price", value: "1.25" },
  deadline: "2030-01-01T12:00",
}

describe("pool creation validation", () => {
  it("rejects a decimal price whose converted sqrt price exceeds uint160", () => {
    const result = validatePoolCreationForm({
      ...validValues,
      priceInput: { kind: "price", value: "999999999999999999999999999999999999999" },
    })

    expect(result.request).toBeNull()
    expect(result.errors.priceInput).toBe("Initial price is outside the uint160 sqrt-price range.")
  })
})

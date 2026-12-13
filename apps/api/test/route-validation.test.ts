import { describe, expect, it } from "vitest"
import { parseChainId, parseNonNegativeInteger } from "../src/lib/chain-id"
import { priceGuard } from "../src/routes/price-guard"
import { swap } from "../src/routes/swap"

describe("route validation", () => {
  it("requires fully numeric, safe chain configuration and pagination values", () => {
    expect(parseChainId("1-prod")).toBeNull()
    expect(parseChainId("0")).toBeNull()
    expect(parseChainId("11155111")).toBe(11155111)
    expect(parseNonNegativeInteger("-1")).toBeNull()
    expect(parseNonNegativeInteger("10-preview")).toBeNull()
    expect(parseNonNegativeInteger("10")).toBe(10)
  })

  it("rejects an incomplete price guard request", async () => {
    const response = await priceGuard.request("/price-guard")

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "token0, token1, and price are required" })
  })

  it("rejects an unsorted price guard pair", async () => {
    const response = await priceGuard.request(
      "/price-guard?token0=0xB000000000000000000000000000000000000001&token1=0xA000000000000000000000000000000000000001&price=1",
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Tokens must be distinct, valid, and sorted" })
  })

  it("rejects an invalid price guard tolerance", async () => {
    const response = await priceGuard.request(
      "/price-guard?token0=0xA000000000000000000000000000000000000001&token1=0xB000000000000000000000000000000000000001&price=1&maxDeviationBps=2001",
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "maxDeviationBps must be an integer from 1 to 2000" })
  })

  it("rejects an incomplete swap quote request", async () => {
    const response = await swap.request("/quote")

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Missing required query params: tokenIn, tokenOut, amountIn" })
  })

  it("rejects an invalid swap recipient", async () => {
    const response = await swap.request("/build", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quote: {}, recipient: "not-an-address" }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Invalid recipient address" })
  })
})

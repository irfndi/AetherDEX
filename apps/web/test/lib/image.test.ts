import { describe, expect, it } from "vitest"
import { isSafeImageUrl } from "../../src/lib/image"

describe("isSafeImageUrl", () => {
  it("allows https and data:image URLs", () => {
    expect(isSafeImageUrl("https://assets.coingecko.com/coins/images/279/eth.png")).toBe(true)
    expect(isSafeImageUrl("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==")).toBe(true)
  })

  it("rejects cleartext, script, and non-image data URLs from untrusted token lists", () => {
    expect(isSafeImageUrl("http://example.com/logo.png")).toBe(false)
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false)
    expect(isSafeImageUrl("data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==")).toBe(false)
    expect(isSafeImageUrl("ipfs://bafy/logo.png")).toBe(false)
    expect(isSafeImageUrl("/relative/logo.png")).toBe(false)
  })
})

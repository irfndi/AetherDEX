/**
 * BR http-cache + compress middleware (mounted in index.ts order:
 * compress outermost, httpCache inside it).
 */
import { Hono } from "hono"
import { compress } from "hono/compress"
import { describe, expect, it } from "vitest"
import { httpCache } from "../src/middleware/http-cache"

function makeApp() {
  const app = new Hono()
  app.use("*", compress({ threshold: 512 }))
  app.use("*", httpCache())
  const big = { items: Array.from({ length: 60 }, (_, i) => ({ id: i, name: `item-${i}`, value: "x".repeat(40) })) }
  app.get("/api/v1/pools", (c) => c.json(big))
  app.get("/api/v1/tokens", (c) => c.json(big))
  app.get("/api/v1/quote", (c) => c.json({ amountOut: "123", protocolFee: { chargedHere: false } }))
  app.get("/api/v1/users/0xabc/positions", (c) => c.json(big))
  app.get("/health", (c) => c.json({ status: "ok" }))
  app.post("/api/v1/pools", (c) => c.json(big))
  return app
}

describe("httpCache + compress", () => {
  it("gzips large JSON when Accept-Encoding allows, with Cache-Control + ETag", async () => {
    const res = await makeApp().request("/api/v1/pools", { headers: { "Accept-Encoding": "gzip" } })
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Encoding")).toBe("gzip")
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=30")
    expect(res.headers.get("ETag")).toMatch(/^W\/"[0-9a-f]{64}"$/)
    // Body is real gzip: decompressing yields the original JSON.
    const decoded = new Response(res.body?.pipeThrough(new DecompressionStream("gzip")))
    const body = (await decoded.json()) as { items: unknown[] }
    expect(body.items).toHaveLength(60)
  })

  it("serves identity body + strong ETag without Accept-Encoding", async () => {
    const res = await makeApp().request("/api/v1/pools")
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Encoding")).toBeNull()
    expect(res.headers.get("ETag")).toMatch(/^"[0-9a-f]{64}"$/)
    const body = (await res.json()) as { items: unknown[] }
    expect(body.items).toHaveLength(60)
  })

  it("answers matching If-None-Match with a bodyless 304 (polling pays 0 bytes)", async () => {
    const app = makeApp()
    const first = await app.request("/api/v1/users/0xabc/positions")
    const etag = first.headers.get("ETag")
    expect(etag).not.toBeNull()
    expect(first.headers.get("Cache-Control")).toBe("private, no-cache")

    const second = await app.request("/api/v1/users/0xabc/positions", {
      headers: { "If-None-Match": etag as string },
    })
    expect(second.status).toBe(304)
    expect(await second.text()).toBe("")
    expect(second.headers.get("ETag")).toBe(etag)
  })

  it("matches weak-form tags sent back after compression", async () => {
    const app = makeApp()
    const first = await app.request("/api/v1/tokens", { headers: { "Accept-Encoding": "gzip" } })
    const etag = first.headers.get("ETag")
    expect(etag).toMatch(/^W\//)
    const second = await app.request("/api/v1/tokens", {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": etag as string },
    })
    expect(second.status).toBe(304)
  })

  it("marks quotes no-store without an ETag and leaves unlisted paths untouched", async () => {
    const app = makeApp()
    const quote = await app.request("/api/v1/quote")
    expect(quote.headers.get("Cache-Control")).toBe("no-store")
    expect(quote.headers.get("ETag")).toBeNull()

    const health = await app.request("/health")
    expect(health.headers.get("Cache-Control")).toBeNull()
    expect(health.headers.get("ETag")).toBeNull()
  })

  it("never caches or 304s non-GET requests", async () => {
    const res = await makeApp().request("/api/v1/pools", {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-None-Match": "*" },
      body: "{}",
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBeNull()
  })

  it("never compresses 304 responses (no body to encode)", async () => {
    const app = makeApp()
    const first = await app.request("/api/v1/tokens", { headers: { "Accept-Encoding": "gzip" } })
    const etag = first.headers.get("ETag")
    const second = await app.request("/api/v1/tokens", {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": etag as string },
    })
    expect(second.status).toBe(304)
    expect(second.headers.get("Content-Encoding")).toBeNull()
  })
})

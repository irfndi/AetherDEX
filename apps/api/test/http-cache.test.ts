/**
 * BR http-cache middleware (mounted in index.ts under secureHeaders).
 *
 * There is deliberately no app-level compression middleware anymore: the
 * runtime's automatic encodeBody negotiates gzip/brotli at HTTP
 * serialization and labels Content-Encoding. Pre-encoding the body in the
 * app (the old hono `compress`, whose Response lacked encodeBody:"manual")
 * made the runtime encode a second time — gzip-twice on the wire, which
 * in-process app.request tests cannot see. The wire-level regression guard
 * is scripts/check-content-encoding.ts against a real `wrangler dev` stack;
 * the tests here pin the app-layer contract that makes double-encoding
 * impossible: the app never emits Content-Encoding and always serves the
 * identity body with a strong ETag.
 */
import { Hono } from "hono"
import { describe, expect, it } from "vitest"
import { httpCache } from "../src/middleware/http-cache"

function makeApp() {
  const app = new Hono()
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

const GZIP_MAGIC = [0x1f, 0x8b]

describe("httpCache", () => {
  it("serves identity JSON with Cache-Control, strong ETag and Vary for gzip-accepting clients", async () => {
    const res = await makeApp().request("/api/v1/pools", { headers: { "Accept-Encoding": "gzip" } })
    expect(res.status).toBe(200)
    // App layer must never pre-encode: a Content-Encoding body here gets
    // encoded AGAIN by the runtime at serialization (the double-gzip bug).
    expect(res.headers.get("Content-Encoding")).toBeNull()
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=30")
    expect(res.headers.get("ETag")).toMatch(/^"[0-9a-f]{64}"$/)
    expect(res.headers.get("Vary")).toContain("Accept-Encoding")
    const raw = new Uint8Array(await res.arrayBuffer())
    expect([raw[0], raw[1]]).not.toEqual(GZIP_MAGIC)
    const body = JSON.parse(new TextDecoder().decode(raw)) as { items: unknown[] }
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

  it("still matches legacy weak-form tags from the old app-level compressor", async () => {
    const app = makeApp()
    const first = await app.request("/api/v1/tokens", { headers: { "Accept-Encoding": "gzip" } })
    const etag = first.headers.get("ETag")
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/)
    const second = await app.request("/api/v1/tokens", {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": `W/${etag}` },
    })
    expect(second.status).toBe(304)
    // 304 re-emits the strong form the client stores from now on.
    expect(second.headers.get("ETag")).toBe(etag)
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

  it("304 responses are bodyless and carry no Content-Encoding", async () => {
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

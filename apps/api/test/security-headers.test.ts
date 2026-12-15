/**
 * Security headers + middleware ordering (LIB audit: AGENTS.md claimed
 * secureHeaders() but it was never mounted; tp-sl writes had no
 * rate-limit/circuit protection at all).
 *
 * Each test names the bypass it catches:
 *  - headers missing on 2xx / 404 / 503 / CORS-preflight / WS-forward
 *  - headers stripped from httpCache 304s (304 replaces c.res wholesale,
 *    so secureHeaders must wrap httpCache, not sit inside it)
 *  - headers missing on middleware short-circuits (429 / circuit 503)
 *  - POST/DELETE /tp-sl/orders unlimited (expensive on-chain verification
 *    per request, previously requireAuth-only)
 *  - guard accidentally throttling public GET reads (polling + ETag)
 */
import { env } from "cloudflare:test"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005 from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import { app } from "../src/index"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005, m0006, m0007]

const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    for (const statement of splitStatements(script)) {
      await env.DB.prepare(statement).run()
    }
  }
  await env.DB.prepare("PRAGMA foreign_keys = OFF").run()
})

const baseEnv = { ...env, ENVIRONMENT: "development", CHAIN_ID: "11155111" }

function expectSecurityHeaders(res: Response): void {
  const csp = res.headers.get("content-security-policy")
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("object-src 'none'")
  expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000")
  expect(res.headers.get("strict-transport-security")).toContain("includeSubDomains")
  expect(res.headers.get("x-frame-options")).toBe("DENY")
  expect(res.headers.get("referrer-policy")).toBe("no-referrer")
  expect(res.headers.get("x-content-type-options")).toBe("nosniff")
  expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin")
  expect(res.headers.get("x-powered-by")).toBeNull()
}

describe("secureHeaders mounted in the main app", () => {
  it("stamps security headers on a plain 2xx JSON response", async () => {
    const res = await app.request("/api/v1/ping", {}, baseEnv)
    expect(res.status).toBe(200)
    expectSecurityHeaders(res)
  })

  it("stamps security headers on the 404 handler (mount must be app-global, not per-route)", async () => {
    const res = await app.request("/nope", {}, baseEnv)
    expect(res.status).toBe(404)
    expectSecurityHeaders(res)
  })

  it("stamps security headers on a 503 error response (degraded health)", async () => {
    const brokenDb = {
      prepare: () => {
        throw new Error("D1 down")
      },
    } as unknown as D1Database
    const res = await app.request("/health", {}, { ...baseEnv, DB: brokenDb })
    expect(res.status).toBe(503)
    expectSecurityHeaders(res)
  })

  it("stamps security headers on CORS preflight short-circuits", async () => {
    const res = await app.request(
      "/api/v1/ping",
      {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:3000", "Access-Control-Request-Method": "GET" },
      },
      baseEnv,
    )
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000")
    expectSecurityHeaders(res)
  })

  it("does not break websocket upgrade forwarding (headers on the DO response)", async () => {
    const orderBookStub = {
      idFromName: () => ({ fetch: async () => new Response("ws-ok") }),
      get: () => ({ fetch: async () => new Response("ws-ok") }),
    } as unknown as DurableObjectNamespace
    const res = await app.request(
      "/ws/orderbook/0xABCDEF1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234567890",
      {},
      { ...baseEnv, ORDER_BOOK: orderBookStub },
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("ws-ok")
    expectSecurityHeaders(res)
  })

  it("stamps security headers on auth routes alongside their existing rate limit", async () => {
    const res = await app.request("/api/v1/auth/nonce", { method: "POST" }, baseEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get("x-ratelimit-limit")).not.toBeNull()
    expectSecurityHeaders(res)
  })
})

describe("secureHeaders coexist with httpCache ETag/304", () => {
  const LIST_URL = "https://tokens.aetherdex.test/list.json"
  const tokenEnv = { ...baseEnv, CHAIN_ID: "1", TOKEN_LIST_URL: LIST_URL }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("keeps security headers on the 304 that httpCache synthesizes by replacing c.res", async () => {
    await env.CACHE.delete("token-list:v1:chain:1").catch(() => undefined)
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === LIST_URL) {
          return Response.json({
            name: "Test List",
            tokens: [
              {
                chainId: 1,
                address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
                name: "Dai Stablecoin",
                symbol: "DAI",
                decimals: 18,
                logoURI: "https://example.test/dai.png",
              },
            ],
          })
        }
        return Response.json({ error: "not found" }, { status: 404 })
      }),
    )

    const first = await app.request("/api/v1/tokens", {}, tokenEnv)
    expect(first.status).toBe(200)
    const etag = first.headers.get("etag")
    expect(etag).not.toBeNull()
    expect(first.headers.get("cache-control")).toContain("s-maxage=3600")
    expectSecurityHeaders(first)

    const second = await app.request("/api/v1/tokens", { headers: { "If-None-Match": etag as string } }, tokenEnv)
    expect(second.status).toBe(304)
    expect(await second.text()).toBe("")
    expect(second.headers.get("etag")).toBe(etag)
    // The bug this catches: httpCache builds the 304 from a fresh Headers
    // object (ETag/Cache-Control/Vary only), discarding headers set inside it.
    expectSecurityHeaders(second)
  })
})

describe("tp-sl write guard (rate-limit + circuit-breaker on money writes)", () => {
  const TEST_IP = "198.51.100.23"

  async function resetGuardState(): Promise<void> {
    await env.CACHE.delete(`rl:ip:${TEST_IP}`).catch(() => undefined)
    await env.CACHE.delete("cb:tp-sl_state").catch(() => undefined)
    await env.CACHE.delete("cb:tp-sl_failures").catch(() => undefined)
    try {
      await env.COUNTER.get(env.COUNTER.idFromName(`rl:ip:${TEST_IP}`)).fetch("https://counter/reset", {
        method: "POST",
      })
    } catch {
      // KV-fallback environments have no counter DO entry to reset.
    }
  }

  afterEach(resetGuardState)

  it("rate-limits POST /tp-sl/orders instead of leaving it requireAuth-only", async () => {
    const testEnv = { ...baseEnv, RATE_LIMIT_MAX: "1" }
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": TEST_IP },
      body: "{}",
    }

    const first = await app.request("/api/v1/tp-sl/orders", init, testEnv)
    // Unauthenticated reaches requireAuth (401) — but only after consuming
    // the single slot in the window.
    expect(first.status).toBe(401)
    expect(first.headers.get("x-ratelimit-limit")).toBe("1")
    expect(first.headers.get("x-ratelimit-remaining")).toBe("0")

    const blocked = await app.request("/api/v1/tp-sl/orders", init, testEnv)
    expect(blocked.status).toBe(429)
    expectSecurityHeaders(blocked)
  })

  it("fast-rejects tp-sl writes with 503 while the tp-sl circuit is open, headers included", async () => {
    await env.CACHE.put("cb:tp-sl_state", JSON.stringify({ status: "open", openedAt: Date.now() }), {
      expirationTtl: 300,
    })

    const res = await app.request(
      "/api/v1/tp-sl/orders",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": TEST_IP },
        body: "{}",
      },
      baseEnv,
    )
    expect(res.status).toBe(503)
    expect(res.headers.get("x-circuit-breaker")).toBe("open")
    expectSecurityHeaders(res)
  })

  it("does not throttle or circuit-reject public tp-sl GET reads (polling stays free)", async () => {
    await env.CACHE.put("cb:tp-sl_state", JSON.stringify({ status: "open", openedAt: Date.now() }), {
      expirationTtl: 300,
    })

    const res = await app.request("/api/v1/tp-sl/orders/123", {}, baseEnv)
    // Reaching the handler at all (even its pre-existing DB-error 500) proves
    // the write guard let the read through; a guarded GET would be 503/429.
    expect(res.status).not.toBe(503)
    expect(res.headers.get("x-circuit-breaker")).toBeNull()
    expect(res.headers.get("x-ratelimit-limit")).toBeNull()
    expectSecurityHeaders(res)
  })
})

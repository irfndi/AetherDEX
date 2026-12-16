/**
 * Regression coverage for the real-stack token casing bugs (browser smoke on
 * the seeded local stack):
 *   - the demo seed + canonical-list write-through left case-variant duplicate
 *     token rows (the (chain_id, address) key is case-sensitive), so
 *     GET /tokens showed UNI/WETH twice and seeded USDC not at all;
 *   - GET /tokens/:address 404'd the seeded lowercase USDC row because the
 *     canonical-list lookup was authoritative and USDC is not on that list.
 *
 * Canonical D1 storage is lowercase (pools/price joins match exactly);
 * reads normalize to EIP-55 and dedupe case-insensitively. These tests run
 * against the real migrated D1 + demo seed, online (stubbed canonical list)
 * and offline (fetch failing -> D1 fallback).
 */

import { env } from "cloudflare:test"
import { Effect, Layer } from "effect"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005 from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0005TpSl from "../migrations/0005_tp_sl_orders.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import m0008 from "../migrations/0008_tp_sl_onchain_order_id.sql?raw"
import m0009 from "../migrations/0009_unique_tp_sl_onchain_order_id.sql?raw"
import m0010 from "../migrations/0010_token_list_source.sql?raw"
import m0011 from "../migrations/0011_storage_read_amplification.sql?raw"
import m0012 from "../migrations/0012_profitability_retention.sql?raw"
import { buildDemoSeedSql } from "../scripts/demo-seed"
import { makeDbLayer } from "../src/db/client"
import { getTokenByAddress, listVerifiedTokens } from "../src/db/queries"
import { tokens } from "../src/routes/tokens"
import { TokenService, TokenServiceDeps, TokenServiceLive } from "../src/services/token.service"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005, m0005TpSl, m0006, m0007, m0008, m0009, m0010, m0011, m0012]

const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

const applyScript = async (script: string): Promise<void> => {
  for (const statement of splitStatements(script)) {
    await env.DB.prepare(statement).run()
  }
}

const SEPOLIA = 11155111
const WETH_CHECK = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"
const USDC_CHECK = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
const UNI_CHECK = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"
const SEEDED = [
  { symbol: "WETH", check: WETH_CHECK },
  { symbol: "USDC", check: USDC_CHECK },
  { symbol: "UNI", check: UNI_CHECK },
]

const seedSepolia = async (): Promise<void> => {
  await applyScript(buildDemoSeedSql({ chains: [SEPOLIA] }))
}

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    await applyScript(script)
  }
  await env.DB.prepare("PRAGMA foreign_keys = ON").run()
})

beforeEach(async () => {
  // Reset to the canonical seeded state (also drops the KV token-list cache
  // so each test picks its own online/offline path deterministically).
  await env.CACHE.delete(`token-list:v1:chain:${SEPOLIA}`).catch(() => undefined)
  await seedSepolia()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const insertTokenRow = async (address: string, symbol: string): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO tokens (chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, source, created_at, updated_at) VALUES (?, ?, ?, ?, 18, NULL, 1, 0, NULL, 'token-list', 1796083200000, 1796083200000)",
  )
    .bind(SEPOLIA, address, symbol, symbol)
    .run()
}

const LIST_URL = "https://tokens.aetherdex.test/list.json"
const routeEnv = { ...env, CHAIN_ID: String(SEPOLIA), TOKEN_LIST_URL: LIST_URL } as unknown as Env

// Mirrors the live canonical list for Sepolia: UNI + WETH only (no USDC).
const canonicalSepoliaDoc = {
  name: "Test List",
  tokens: [
    { chainId: SEPOLIA, address: UNI_CHECK, name: "Uniswap", symbol: "UNI", decimals: 18 },
    { chainId: SEPOLIA, address: WETH_CHECK, name: "Wrapped Ether", symbol: "WETH", decimals: 18 },
  ],
}

const stubCanonicalOnline = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(canonicalSepoliaDoc)),
  )

const stubOffline = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("network down")
    }),
  )

describe("demo seed token casing", () => {
  it("deletes case-variant duplicates before upserting each seeded token", () => {
    const sql = buildDemoSeedSql({ chains: [SEPOLIA] })
    for (const { check } of SEEDED) {
      const lower = check.toLowerCase()
      expect(sql).toContain(
        `DELETE FROM tokens WHERE chain_id = ${SEPOLIA} AND LOWER(address) = '${lower}' AND address <> '${lower}';`,
      )
    }
  })

  it("converges a polluted D1 to exactly one lowercase row per seeded token", async () => {
    // Simulate the old write-through pollution: checksummed duplicates beside
    // the seeded lowercase rows.
    await insertTokenRow(USDC_CHECK, "USDC")
    await insertTokenRow(WETH_CHECK, "WETH")

    await seedSepolia()

    const { results } = await env.DB.prepare(
      "SELECT address, LOWER(address) AS lower_address, COUNT(*) AS n FROM tokens WHERE chain_id = ? GROUP BY LOWER(address)",
    )
      .bind(SEPOLIA)
      .all<{ address: string; lower_address: string; n: number }>()
    expect(results).toHaveLength(3)
    for (const row of results) {
      expect(row.n).toBe(1)
      expect(row.address).toBe(row.lower_address)
    }
  })
})

describe("GET /tokens casing (route)", () => {
  it("online: lists seeded USDC exactly once beside canonical UNI/WETH, checksummed", async () => {
    stubCanonicalOnline()
    const response = await tokens.request("/?limit=10", undefined, routeEnv)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      tokens: { address: string; symbol: string; chainId: number }[]
      count: number
    }
    expect(body.count).toBe(3)
    expect(body.tokens.map((t) => t.symbol).sort()).toEqual(["UNI", "USDC", "WETH"])
    expect(body.tokens.map((t) => t.address).sort()).toEqual(SEEDED.map((t) => t.check).sort())
    expect(body.tokens.every((t) => t.chainId === SEPOLIA)).toBe(true)
  })

  it("offline: D1 fallback lists each seeded token exactly once, checksummed", async () => {
    stubOffline()
    const response = await tokens.request("/?limit=10", undefined, routeEnv)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { tokens: { address: string; symbol: string }[]; count: number }
    expect(body.count).toBe(3)
    expect(body.tokens.map((t) => t.symbol).sort()).toEqual(["UNI", "USDC", "WETH"])
    expect(body.tokens.map((t) => t.address).sort()).toEqual(SEEDED.map((t) => t.check).sort())
  })

  it("resolves the seeded USDC in lowercase and checksummed form (canonical list online)", async () => {
    stubCanonicalOnline()
    for (const address of [USDC_CHECK.toLowerCase(), USDC_CHECK]) {
      const response = await tokens.request(`/${address}`, undefined, routeEnv)
      expect(response.status).toBe(200)
      const body = (await response.json()) as { token: { address: string; symbol: string } }
      expect(body.token.address).toBe(USDC_CHECK)
      expect(body.token.symbol).toBe("USDC")
    }
    const uni = await tokens.request(`/${UNI_CHECK.toLowerCase()}`, undefined, routeEnv)
    expect(uni.status).toBe(200)
    const uniBody = (await uni.json()) as { token: { address: string } }
    expect(uniBody.token.address).toBe(UNI_CHECK)
  })

  it("still 404s an address that is neither canonical nor seeded", async () => {
    stubCanonicalOnline()
    const response = await tokens.request("/0x1111111111111111111111111111111111111111", undefined, routeEnv)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: "Token not found" })
  })
})

describe("TokenService / queries casing (D1)", () => {
  const tokenServiceLayer = TokenServiceLive.pipe(
    Layer.provide(makeDbLayer(env.DB)),
    Layer.provide(Layer.succeed(TokenServiceDeps, { chainId: SEPOLIA })),
  )

  it("getToken resolves any casing and returns the checksummed address", async () => {
    const program = Effect.gen(function* () {
      const svc = yield* TokenService
      return {
        lower: yield* svc.getToken(USDC_CHECK.toLowerCase()),
        check: yield* svc.getToken(USDC_CHECK),
      }
    })
    const { lower, check } = await Effect.runPromise(program.pipe(Effect.provide(tokenServiceLayer)))
    expect(lower?.address).toBe(USDC_CHECK)
    expect(check?.address).toBe(USDC_CHECK)
  })

  it("listTokens dedupes case-variant rows and returns checksummed addresses", async () => {
    await insertTokenRow(USDC_CHECK, "USDC")
    const list = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* TokenService
        return yield* svc.listTokens({ limit: 10 })
      }).pipe(Effect.provide(tokenServiceLayer)),
    )
    expect(list.map((t) => t.symbol).sort()).toEqual(["UNI", "USDC", "WETH"])
    expect(list.map((t) => t.address).sort()).toEqual(SEEDED.map((t) => t.check).sort())
  })

  it("queries.getTokenByAddress is case-insensitive; listVerifiedTokens shows seeded USDC once", async () => {
    const byLower = await Effect.runPromise(
      getTokenByAddress(USDC_CHECK.toLowerCase(), SEPOLIA).pipe(Effect.provide(makeDbLayer(env.DB))),
    )
    expect(byLower?.address).toBe(USDC_CHECK)

    const verified = await Effect.runPromise(listVerifiedTokens(100, SEPOLIA).pipe(Effect.provide(makeDbLayer(env.DB))))
    expect(verified.filter((t) => t.symbol === "USDC")).toHaveLength(1)
    expect(verified.map((t) => t.symbol).sort()).toEqual(["UNI", "USDC", "WETH"])
  })
})

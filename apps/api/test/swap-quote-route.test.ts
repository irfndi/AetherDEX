import { env } from "cloudflare:test"
import { beforeAll, describe, expect, it } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005 from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import { swap } from "../src/routes/swap"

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

const TOKEN_IN = "0xA000000000000000000000000000000000000001"
const TOKEN_OUT = "0xB000000000000000000000000000000000000002"

// Fresh-stack env: router/factory configured, but NO pools seeded (the
// product-smoke B6 probe). A quote for an unindexed pair must be a typed
// client error, never HTTP 500.
const testEnv = {
  ...env,
  ROUTER_ADDRESS: "0x00000000000000000000000000000000000000aa",
  FACTORY_ADDRESS: "0x00000000000000000000000000000000000000bb",
  CHAIN_ID: "11155111",
  STATE_VIEW_ADDRESS: undefined,
  RPC_URL: undefined,
} as unknown as Env

const quotePath = (amountIn: string) =>
  `/quote?tokenIn=${TOKEN_IN}&tokenOut=${TOKEN_OUT}&amountIn=${amountIn}&slippage=0.5`

describe("GET /quote against a fresh stack with no seeded pools (B6)", () => {
  it("returns typed 404 no_pool instead of HTTP 500 when no pool exists for the pair", async () => {
    const response = await swap.request(quotePath("1000000"), undefined, testEnv)
    expect(response.status).toBe(404)
    const body = (await response.json()) as { error?: string; reason?: string }
    expect(body.reason).toBe("no_pool")
    expect(body.error).toContain("No pool found")
  })

  it("returns typed 400 invalid_amount instead of HTTP 500 for a non-integer amount", async () => {
    const response = await swap.request(quotePath("1.5"), undefined, testEnv)
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error?: string; reason?: string }
    expect(body.reason).toBe("invalid_amount")
  })
})

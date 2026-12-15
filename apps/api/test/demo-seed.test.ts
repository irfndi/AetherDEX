import { env } from "cloudflare:test"
import { TickMath } from "@uniswap/v3-sdk"
import { beforeAll, describe, expect, it } from "vitest"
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
import { buildDemoSeedSql, parseDemoSeedArgs } from "../scripts/demo-seed"
import { pools } from "../src/routes/pools"
import { swap } from "../src/routes/swap"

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

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    await applyScript(script)
  }
  // Unlike pools.test.ts (which relaxes FK checks for its error-path cases),
  // the demo seed must satisfy the real foreign keys, so keep them on.
  await env.DB.prepare("PRAGMA foreign_keys = ON").run()
})

const SEPOLIA = 11155111
const ROBINHOOD = 4663

const WETH_CHECKSUMMED = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"
const USDC_CHECKSUMMED = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
const WETH_LOWER = WETH_CHECKSUMMED.toLowerCase()
const USDC_LOWER = USDC_CHECKSUMMED.toLowerCase()

const countWhere = async (table: string, where: string, ...binds: unknown[]): Promise<number> => {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>()
  return row?.n ?? -1
}

const seedSepolia = async (): Promise<void> => {
  await applyScript(buildDemoSeedSql({ chains: [SEPOLIA] }))
}

const routeEnv = {
  ...env,
  ROUTER_ADDRESS: "0x00000000000000000000000000000000000000aa",
  FACTORY_ADDRESS: "0x00000000000000000000000000000000000000bb",
  CHAIN_ID: "11155111",
  STATE_VIEW_ADDRESS: undefined,
  RPC_URL: undefined,
} as unknown as Env

describe("demo seed SQL shape", () => {
  it("is deterministic and stores token/pool addresses lowercase", () => {
    const first = buildDemoSeedSql()
    const second = buildDemoSeedSql({ chains: [SEPOLIA] })
    expect(second).toBe(first)
    // Quote resolution and the position pool/token joins match exact
    // lowercase spellings, so the checksummed spellings must not appear.
    expect(first).not.toContain(WETH_CHECKSUMMED)
    expect(first).not.toContain(USDC_CHECKSUMMED)
    expect(first).toContain(WETH_LOWER)
    expect(first).toContain(USDC_LOWER)
  })

  it("defaults to Sepolia-local and refuses unconfirmed or production targets", () => {
    expect(parseDemoSeedArgs([])).toEqual({
      chains: [SEPOLIA],
      mode: "local",
      staging: false,
      database: "aetherdex-main",
      printOnly: false,
      fileOnly: false,
    })
    expect(() => parseDemoSeedArgs(["--remote"])).toThrow(/confirm-remote-seed/)
    expect(() => parseDemoSeedArgs(["--remote", "--env", "production", "--confirm-remote-seed"])).toThrow(/production/)
    expect(() => parseDemoSeedArgs(["--database", "aetherdex-main-production"])).toThrow(/production/)
    expect(() => parseDemoSeedArgs(["--chains", "1"])).toThrow(/--chains/)
    expect(parseDemoSeedArgs(["--chains", "both"]).chains).toEqual([SEPOLIA, ROBINHOOD])
  })
})

describe("demo seed applied to the migrated schema", () => {
  it("populates tokens, pools, prices, positions, events, swaps, observations, and TP/SL orders", async () => {
    await seedSepolia()

    expect(await countWhere("tokens", "chain_id = ? AND is_verified = 1", SEPOLIA)).toBeGreaterThanOrEqual(3)
    expect(await countWhere("pools", "chain_id = ? AND is_active = 1", SEPOLIA)).toBe(3)
    expect(await countWhere("price_cache", "chain_id = ?", SEPOLIA)).toBe(3)
    expect(await countWhere("liquidity_positions", "chain_id = ?", SEPOLIA)).toBe(2)
    expect(await countWhere("transactions", "chain_id = ?", SEPOLIA)).toBe(2)
    expect(await countWhere("liquidity_events", "chain_id = ?", SEPOLIA)).toBe(3)
    expect(await countWhere("pool_observations", "chain_id = ?", SEPOLIA)).toBe(6)
    expect(await countWhere("tp_sl_orders", "chain_id = ? AND status = 'pending'", SEPOLIA)).toBe(2)
    expect(await countWhere("users", "address = ?", "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266")).toBe(1)
  })

  it("keeps every seeded pool internally consistent for V4 readers", async () => {
    const { results } = await env.DB.prepare(
      "SELECT pool_id, fee, tick_spacing, sqrt_price_x96, current_tick FROM pools WHERE chain_id = ? AND is_active = 1",
    )
      .bind(SEPOLIA)
      .all<{ pool_id: string; fee: number; tick_spacing: number; sqrt_price_x96: string; current_tick: number }>()
    expect(results.length).toBe(3)
    for (const pool of results) {
      expect(pool.pool_id).toMatch(/^0x[0-9a-f]{64}$/)
      expect([100, 500, 3000, 10000]).toContain(pool.fee)
      expect(pool.sqrt_price_x96).toBe(TickMath.getSqrtRatioAtTick(pool.current_tick).toString())
    }
  })

  it("serves the seeded pools over GET /pools and resolves the quote the fresh stack 404s", async () => {
    const listResponse = await pools.request("/", undefined, routeEnv)
    expect(listResponse.status).toBe(200)
    const listBody = (await listResponse.json()) as { pools: unknown[]; count: number }
    expect(listBody.count).toBe(3)

    // Same pair and shape swap-quote-route.test.ts asserts returns typed
    // 404 no_pool on an unseeded stack. The checksummed spellings exercise
    // the resolver's lowercase lookup against the seeded lowercase rows.
    const quoteResponse = await swap.request(
      `/quote?tokenIn=${WETH_CHECKSUMMED}&tokenOut=${USDC_CHECKSUMMED}&amountIn=1000000000000000000&slippage=0.5`,
      undefined,
      routeEnv,
    )
    expect(quoteResponse.status).toBe(200)
    const quoteBody = (await quoteResponse.json()) as { amountOut?: string; fee?: number }
    expect(BigInt(quoteBody.amountOut ?? "0")).toBeGreaterThan(0n)
    expect(quoteBody.fee).toBe(500)
  })

  it("is idempotent: a second application changes no row counts", async () => {
    const tables: readonly [string, string, unknown[]][] = [
      ["tokens", "chain_id = ?", [SEPOLIA]],
      ["pools", "chain_id = ?", [SEPOLIA]],
      ["price_cache", "chain_id = ?", [SEPOLIA]],
      ["liquidity_positions", "chain_id = ?", [SEPOLIA]],
      ["transactions", "chain_id = ?", [SEPOLIA]],
      ["liquidity_events", "chain_id = ?", [SEPOLIA]],
      ["pool_observations", "chain_id = ?", [SEPOLIA]],
      ["tp_sl_orders", "chain_id = ?", [SEPOLIA]],
      ["users", "nonce = 'aetherdex-demo-seed' AND address LIKE '0x%'", []],
    ]
    const before: number[] = []
    for (const [table, where, binds] of tables) {
      before.push(await countWhere(table, where, ...binds))
    }

    await seedSepolia()

    for (const [index, [table, where, binds]] of tables.entries()) {
      expect(await countWhere(table, where, ...binds)).toBe(before[index])
    }
  })

  it("mirrors the same demo rows onto Robinhood (4663) when requested", async () => {
    await applyScript(buildDemoSeedSql({ chains: [ROBINHOOD] }))

    expect(await countWhere("pools", "chain_id = ? AND is_active = 1", ROBINHOOD)).toBe(3)
    expect(await countWhere("tokens", "chain_id = ? AND source = 'token-list'", ROBINHOOD)).toBeGreaterThanOrEqual(3)
    expect(await countWhere("tp_sl_orders", "chain_id = ? AND status = 'pending'", ROBINHOOD)).toBe(2)
    // Chain-qualified rows must not leak into the Sepolia counts.
    expect(await countWhere("pools", "chain_id = ? AND is_active = 1", SEPOLIA)).toBe(3)
  })
})

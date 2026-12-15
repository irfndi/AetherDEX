/**
 * BR compact route wiring: ?compact=1 responses decode (via @aetherdex/shared)
 * to exactly what the default representation returns; pagination params on
 * positions/tp-sl lists are additive (defaults preserved).
 */
import { env } from "cloudflare:test"
import { decodeCompactOrders, decodeCompactPositions } from "@aetherdex/shared"
import { beforeAll, describe, expect, it } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005 from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0005tpSl from "../migrations/0005_tp_sl_orders.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import m0008 from "../migrations/0008_tp_sl_onchain_order_id.sql?raw"
import m0009 from "../migrations/0009_unique_tp_sl_onchain_order_id.sql?raw"
import m0010 from "../migrations/0010_token_list_source.sql?raw"
import { positions } from "../src/routes/positions"
import { tpSl } from "../src/routes/tp-sl"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005, m0005tpSl, m0006, m0007, m0008, m0009, m0010]
const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

const CHAIN = 11155111
const USER = `0x${"d4".repeat(20)}`
const POOL_ID = `0x${"ef".repeat(32)}`
const NOW = 1_755_000_000_000

const testEnv = { ...env, CHAIN_ID: String(CHAIN) } as unknown as Env

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    for (const statement of splitStatements(script)) {
      await env.DB.prepare(statement).run()
    }
  }
  await env.DB.prepare("PRAGMA foreign_keys = OFF").run()

  await env.DB.prepare(
    `INSERT OR IGNORE INTO pools
       (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 3000, 60, NULL, '562288204212123', 10, '1000', 1000, 500, 100, 1, 0, 0)`,
  )
    .bind(CHAIN, POOL_ID, `0x${"a1".repeat(20)}`, `0x${"b2".repeat(20)}`)
    .run()

  // liquidity_positions FKs to users(address) + pools(pool_id): seed the user first.
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at) VALUES (?, '0', 0, 0)",
  )
    .bind(USER)
    .run()

  for (let i = 0; i < 3; i++) {
    await env.DB.prepare(
      `INSERT INTO liquidity_positions
         (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity, amount0, amount1,
          fees_earned_token0, fees_earned_token1, is_active, created_at, updated_at)
       VALUES (?, 'v4', ?, ?, ?, ?, ?, '750000000000000000000', '100', '200', '0', '0', 1, ?, ?)`,
    )
      .bind(CHAIN, `${7000 + i}`, USER, POOL_ID, -1200 + i, 2400 + i, NOW - i * 3_600_000, NOW - i * 3_600_000)
      .run()
    await env.DB.prepare(
      `INSERT INTO tp_sl_orders
         (user_address, pool_id, order_type, zero_for_one, amount_in, min_amount_out,
          trigger_price_x18, twap_window, slippage_bps, deadline, status, created_at, chain_id, onchain_order_id)
       VALUES (?, ?, 'take_profit', 1, '1000', '900', '2000', 300, 50, ?, 'pending', ?, ?, ?)`,
    )
      .bind(USER, POOL_ID, NOW + 86_400_000, NOW - i * 3_600_000, CHAIN, `${8000 + i}`)
      .run()
  }
})

describe("BR compact: positions", () => {
  it("decodes to the default representation", async () => {
    const def = await positions.request(`/users/${USER}/positions`, undefined, testEnv)
    expect(def.status).toBe(200)
    const defBody = (await def.json()) as { positions: unknown[]; count: number }
    expect(defBody.count).toBe(3)

    const res = await positions.request(`/users/${USER}/positions?compact=1`, undefined, testEnv)
    expect(res.status).toBe(200)
    const decoded = decodeCompactPositions(await res.json())
    expect(decoded.positions).toEqual(defBody.positions)
    expect(decoded.count).toBe(3)
  })

  it("paginates with limit/offset, defaults unchanged", async () => {
    const page = await positions.request(`/users/${USER}/positions?limit=1&offset=1`, undefined, testEnv)
    const body = (await page.json()) as { positions: { id: number }[] }
    expect(body.positions).toHaveLength(1)

    const bad = await positions.request(`/users/${USER}/positions?limit=0`, undefined, testEnv)
    expect(bad.status).toBe(400)
    const badOffset = await positions.request(`/users/${USER}/positions?offset=-1`, undefined, testEnv)
    expect(badOffset.status).toBe(400)
  })
})

describe("BR compact: tp-sl orders", () => {
  it("by-pool decodes to the default representation (envelope poolId)", async () => {
    const def = await tpSl.request(`/pools/${POOL_ID}`, undefined, testEnv)
    const defBody = (await def.json()) as { orders: unknown[]; count: number }
    expect(defBody.count).toBe(3)

    const res = await tpSl.request(`/pools/${POOL_ID}?compact=1`, undefined, testEnv)
    const decoded = decodeCompactOrders(await res.json())
    expect(decoded.orders).toEqual(defBody.orders)
  })

  it("by-user decodes to the default representation (tuple poolId)", async () => {
    const def = await tpSl.request(`/users/${USER}`, undefined, testEnv)
    const defBody = (await def.json()) as { orders: unknown[] }

    const res = await tpSl.request(`/users/${USER}?compact=1`, undefined, testEnv)
    const decoded = decodeCompactOrders(await res.json())
    expect(decoded.orders).toEqual(defBody.orders)
  })

  it("paginates by-pool lists and rejects bad limit/offset", async () => {
    const page = await tpSl.request(`/pools/${POOL_ID}?limit=2&offset=2`, undefined, testEnv)
    const body = (await page.json()) as { orders: unknown[] }
    expect(body.orders).toHaveLength(1)

    expect((await tpSl.request(`/pools/${POOL_ID}?limit=0`, undefined, testEnv)).status).toBe(400)
    expect((await tpSl.request(`/pools/${POOL_ID}?limit=9999`, undefined, testEnv)).status).toBe(400)
    expect((await tpSl.request(`/users/${USER}?offset=-3`, undefined, testEnv)).status).toBe(400)
  })
})

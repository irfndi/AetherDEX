/**
 * GET /api/v1/users/:address/positions through the full app (SELF +
 * httpCache mounted in src/index.ts).
 *
 * Regression guards for the #344 cross-cutting changes, which the existing
 * suites only exercised in pieces (compact-routes drives the route directly
 * without the index middleware stack; http-cache.test drives the middleware
 * on a synthetic app):
 * - listByUser joins `pools`, which also has `is_active`/`created_at`
 *   columns — unqualified references made SQLite fail with an ambiguous
 *   column error and GET positions returned 500. Seeding a pool row makes
 *   the join real, so a regression to unqualified columns fails here.
 * - The positions polling contract on the real route: private no-cache +
 *   strong ETag, bodyless 304 on If-None-Match, and a body that decodes to
 *   JSON with exactly ONE decoding step (the double-gzip regression: app
 *   pre-compression lacked encodeBody:"manual", so the runtime encoded the
 *   already-gzipped body again — wire-level guard is
 *   scripts/check-content-encoding.ts).
 */
import { env, SELF } from "cloudflare:test"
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
const USER = `0x${"c3".repeat(20)}`
const POOL_ID = `0x${"f1".repeat(32)}`
const NOW = 1_755_000_000_000
const POSITION_COUNT = 6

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
    .bind(CHAIN, POOL_ID, `0x${"d5".repeat(20)}`, `0x${"e6".repeat(20)}`)
    .run()

  // liquidity_positions FKs to users(address) + pools(pool_id): seed the user first.
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at) VALUES (?, '0', 0, 0)",
  )
    .bind(USER)
    .run()

  for (let i = 0; i < POSITION_COUNT; i++) {
    await env.DB.prepare(
      `INSERT INTO liquidity_positions
         (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity, amount0, amount1,
          fees_earned_token0, fees_earned_token1, is_active, created_at, updated_at)
       VALUES (?, 'v4', ?, ?, ?, ?, ?, '750000000000000000000', '100', '200', '0', '0', 1, ?, ?)`,
    )
      .bind(CHAIN, `${9100 + i}`, USER, POOL_ID, -1200 + i, 2400 + i, NOW - i * 3_600_000, NOW - i * 3_600_000)
      .run()
  }
})

const positionsUrl = `http://fake-host/api/v1/users/${USER}/positions`

describe("GET /api/v1/users/:address/positions (full app)", () => {
  it("returns 200 with the joined positions, not the #344 ambiguous-column 500", async () => {
    const res = await SELF.fetch(positionsUrl)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { positions: unknown[]; count: number }
    expect(body.count).toBe(POSITION_COUNT)
    expect(body.positions).toHaveLength(POSITION_COUNT)
    expect(res.headers.get("Cache-Control")).toBe("private, no-cache")
    expect(res.headers.get("ETag")).toMatch(/^"[0-9a-f]{64}"$/)
  })

  it("answers If-None-Match with a bodyless 304 on the real route", async () => {
    const first = await SELF.fetch(positionsUrl)
    const etag = first.headers.get("ETag")
    expect(etag).not.toBeNull()
    await first.text()

    const second = await SELF.fetch(positionsUrl, { headers: { "If-None-Match": etag as string } })
    expect(second.status).toBe(304)
    expect(await second.text()).toBe("")
    expect(second.headers.get("ETag")).toBe(etag)
  })

  it("serves a body decodable in exactly one step (no double-gzip), strong ETag, 304 on revalidation", async () => {
    const first = await SELF.fetch(positionsUrl, { headers: { "Accept-Encoding": "gzip" } })
    expect(first.status).toBe(200)
    const etag = first.headers.get("ETag")
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/)

    // Decode exactly as a client would: once, per the Content-Encoding label.
    // A second gzip layer (or an unlabeled gzip body) fails the JSON checks.
    const encoding = first.headers.get("Content-Encoding")
    expect(encoding === null || encoding === "gzip").toBe(true)
    const raw = new Uint8Array(await first.arrayBuffer())
    const plain =
      encoding === "gzip"
        ? new Uint8Array(
            await new Response(new Response(raw).body?.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
          )
        : raw
    expect(plain[0]).toBe(0x7b) // "{" — JSON, not another encoded layer
    const body = JSON.parse(new TextDecoder().decode(plain)) as { count: number }
    expect(body.count).toBe(POSITION_COUNT)

    const second = await SELF.fetch(positionsUrl, {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": etag as string },
    })
    expect(second.status).toBe(304)
    expect(second.headers.get("Content-Encoding")).toBeNull()
    expect(second.headers.get("ETag")).toBe(etag)
    expect(await second.text()).toBe("")
  })
})

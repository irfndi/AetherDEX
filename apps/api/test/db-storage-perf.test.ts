/**
 * PERF regression guards for migration 0011 + db/prune.ts.
 *
 * Query-plan assertions fail if a future migration drops one of the
 * indexes the hot paths were measured against (apps/api/perf/storage_bench.py),
 * and the prune test pins the seconds+legacy-milliseconds stale-row contract.
 */

import { env } from "cloudflare:test"
import { Effect } from "effect"
import { beforeAll, describe, expect, it } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005a from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0005b from "../migrations/0005_tp_sl_orders.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import m0008 from "../migrations/0008_tp_sl_onchain_order_id.sql?raw"
import m0009 from "../migrations/0009_unique_tp_sl_onchain_order_id.sql?raw"
import m0010 from "../migrations/0010_token_list_source.sql?raw"
import m0011 from "../migrations/0011_storage_read_amplification.sql?raw"
import m0012 from "../migrations/0012_profitability_retention.sql?raw"
import { makeDbLayer } from "../src/db/client"
import { pruneStalePriceCache } from "../src/db/prune"
import { getTransactionsByUser } from "../src/db/queries"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005a, m0005b, m0006, m0007, m0008, m0009, m0010, m0011, m0012]

const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

const applyMigrations = async (db: D1Database): Promise<void> => {
  for (const script of MIGRATIONS) {
    for (const statement of splitStatements(script)) {
      await db.prepare(statement).run()
    }
  }
  await db.prepare("PRAGMA foreign_keys = OFF").run()
}

const planText = async (sql: string, ...bind: unknown[]): Promise<string> => {
  const result = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...bind)
    .all<Record<string, unknown>>()
  return (result.results ?? []).map((row) => String(row.detail ?? JSON.stringify(row))).join("\n")
}

const DAY_MS = 86_400_000

beforeAll(async () => {
  await applyMigrations(env.DB)
})

describe("storage perf guards (migration 0011)", () => {
  it("volume-alert window uses the covering (chain_id, created_at) index, not a chain scan", async () => {
    const plan = await planText(
      `SELECT pool_id, SUM(amount_usd) FROM transactions
       WHERE chain_id = ? AND created_at >= ? AND pool_id IS NOT NULL AND amount_usd > 0
       GROUP BY pool_id`,
      1,
      Date.now() - 300_000,
    )
    expect(plan).toContain("idx_transactions_chain_created_volume")
    expect(plan).toContain("COVERING")
    expect(plan).not.toContain("SCAN transactions")
  })

  it("case-insensitive token lookup uses the LOWER(address) expression index", async () => {
    const plan = await planText("SELECT * FROM tokens WHERE LOWER(address) = LOWER(?) AND chain_id = ?", "0xABC", 1)
    expect(plan).toContain("idx_tokens_lower_address")
  })

  it("policy-by-position lookup uses the (chain_id, position_id) index", async () => {
    const plan = await planText("SELECT * FROM position_policies WHERE position_id = ? AND chain_id = ?", "42", 1)
    expect(plan).toContain("idx_position_policies_chain_position")
  })

  it("getTransactionsByUser is chain-scoped", async () => {
    const user = "0xperfchainuser000000000000000000000001"
    // transactions FK references users(address); seed the user first.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at, tx_count, total_volume_usd) VALUES (?, 'n', 0, 0, 0, 0)",
    )
      .bind(user)
      .run()
    for (const chainId of [1, 2]) {
      await env.DB.prepare(
        `INSERT INTO transactions (chain_id, tx_hash, user_address, pool_id, tx_type, block_number, block_timestamp, status, created_at)
         VALUES (?, ?, ?, NULL, 'swap', 1, 1000, 'confirmed', 1000)`,
      )
        .bind(chainId, `0xchain${chainId}`, user)
        .run()
    }
    const txs = await Effect.runPromise(getTransactionsByUser(user, 50, 1).pipe(Effect.provide(makeDbLayer(env.DB))))
    expect(txs.map((t) => t.chainId)).toEqual([1])
  })
})

describe("pruneStalePriceCache", () => {
  it("deletes stale rows in both seconds and legacy-millisecond units, keeps fresh ones", async () => {
    const nowMs = Date.now()
    const nowS = Math.floor(nowMs / 1000)
    const rows: Array<[string, number]> = [
      ["0xfresh", nowS],
      ["0xrecent2h", nowS - 7200],
      ["0xstaleseconds", nowS - 90_000],
      ["0xstalems", nowMs - 2 * DAY_MS],
      ["0xancientms", nowMs - 100 * DAY_MS],
    ]
    for (const [token, updatedAt] of rows) {
      await env.DB.prepare(
        "INSERT INTO price_cache (token_address, chain_id, price_usd, updated_at) VALUES (?, 1, 1.0, ?)",
      )
        .bind(token, updatedAt)
        .run()
    }

    const deleted = await pruneStalePriceCache(env.DB, { nowMs })
    expect(deleted).toBe(3)

    const remaining = await env.DB.prepare("SELECT token_address FROM price_cache ORDER BY token_address").all<{
      token_address: string
    }>()
    expect((remaining.results ?? []).map((r) => r.token_address)).toEqual(["0xfresh", "0xrecent2h"])
  })
})

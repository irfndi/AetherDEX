/**
 * PERF guard — IndexerService D1 statement budget for a swap-heavy batch.
 *
 * Workload (from indexer.service defaults): batchSize defaults to 2000 blocks
 * (indexer.service.ts `config.batchSize ?? 2000`); here 1 Initialize + 119
 * Swaps on ONE pool inside 120 blocks, 20 rotating traders — a busy-pool
 * batch well inside one default window.
 *
 * Baseline (sequential per-event writes, pre-coalescing): each swap cost
 * getPoolById SELECT + pool upsert + user upsert + swap insert = 4 statements,
 * i.e. 1 cursor-read + 1 init-upsert + 119*4 + 1 cursor-write = 479 statements.
 *
 * Budget: pool lookups/pool upserts coalesced per pool per batch and user
 * upserts deduplicated per sender per batch, so the same workload must cost
 * <= 165 statements (1 + 1 pool + 20 users + 119 swaps + 20 observation
 * chunks + 1 ≈ 162). Observation chunks are 6 rows per statement because
 * D1 caps bound parameters at 100 per statement (15 columns x 6 = 90);
 * the 20 chunks retain the tick series profitability needs (0012) at
 * ~1 statement per 7 swaps instead of 1 per swap. The test
 * also prints median wall time over 3 runs (fresh chain per run).
 */

import { env } from "cloudflare:test"
import { Effect, Layer } from "effect"
import { encodeAbiParameters, encodeEventTopics, getAddress, type Hex, type PublicClient } from "viem"
import { beforeAll, describe, expect, it } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005 from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import m0012 from "../migrations/0012_profitability_retention.sql?raw"
import { makeDbLayer } from "../src/db/client"
import { type IndexerChainConfig, IndexerService, IndexerServiceLive } from "../src/services/indexer.service"
import { V4_POOL_MANAGER_ABI } from "../src/services/indexer-events"
import { V3LiquidityIndexer, V3LiquidityIndexerLive } from "../src/services/v3-liquidity-indexer.service"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005, m0006, m0007, m0012]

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

beforeAll(async () => {
  await applyMigrations(env.DB)
})

interface FakeLog {
  readonly address: `0x${string}`
  readonly data: Hex
  readonly topics: readonly Hex[]
  readonly transactionHash: `0x${string}`
  readonly logIndex: number
  readonly blockNumber: bigint
}

/** D1 wrapper counting every executed statement (sql-d1 always bind().all()). */
const countingDb = (counter: { statements: number }): D1Database => {
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    ({
      bind: (...args: unknown[]) => wrapStmt(stmt.bind(...(args as never[]))),
      all: async (...args: unknown[]) => {
        counter.statements++
        return (stmt.all as (...a: unknown[]) => Promise<unknown>)(...args)
      },
      run: async (...args: unknown[]) => {
        counter.statements++
        return (stmt.run as (...a: unknown[]) => Promise<unknown>)(...args)
      },
      first: async (...args: unknown[]) => {
        counter.statements++
        return (stmt.first as (...a: unknown[]) => Promise<unknown>)(...args)
      },
      raw: async (...args: unknown[]) => {
        counter.statements++
        return (stmt.raw as (...a: unknown[]) => Promise<unknown>)(...args)
      },
    }) as unknown as D1PreparedStatement
  return {
    prepare: (sql: string) => wrapStmt(env.DB.prepare(sql)),
  } as unknown as D1Database
}

const POOL_MANAGER = "0x0000000000000000000000000000000000099999" as const
const CURRENCY0 = "0x0000000000000000000000000000000000000a01"
const CURRENCY1 = "0x0000000000000000000000000000000000000b02"
const HOOKS = "0x00000000000000000000000000000000000c0de0"
const SWAP_COUNT = 119
const TRADERS = Array.from({ length: 20 }, (_, i) => `0x${(0x1000 + i).toString(16).padStart(40, "0")}`)

const encodeV4 = (
  eventName: "Initialize" | "Swap",
  indexedArgs: Record<string, unknown>,
  params: readonly { readonly type: string }[],
  values: readonly unknown[],
): { data: Hex; topics: readonly Hex[] } => ({
  topics: encodeEventTopics({ abi: V4_POOL_MANAGER_ABI, eventName, args: indexedArgs }),
  data: encodeAbiParameters(params, values),
})

const buildLogs = (run: number): { logs: FakeLog[]; poolId: string; txOf: (i: number) => string } => {
  const poolId = `0x${(0x900 + run).toString(16).padStart(64, "0")}`
  const txOf = (i: number): `0x${string}` => `0x${(0x9000 + run * 1000 + i).toString(16).padStart(64, "0")}`
  const logs: FakeLog[] = [
    {
      address: POOL_MANAGER,
      ...encodeV4(
        "Initialize",
        { id: poolId, currency0: CURRENCY0, currency1: CURRENCY1 },
        [{ type: "uint24" }, { type: "int24" }, { type: "address" }, { type: "uint160" }, { type: "int24" }],
        [3000, 60, HOOKS, 79228162514264337593543950336n, -7],
      ),
      transactionHash: txOf(0),
      logIndex: 0,
      blockNumber: 100n,
    },
  ]
  for (let i = 0; i < SWAP_COUNT; i++) {
    logs.push({
      address: POOL_MANAGER,
      ...encodeV4(
        "Swap",
        { id: poolId, sender: TRADERS[i % TRADERS.length] },
        [
          { type: "int128" },
          { type: "int128" },
          { type: "uint160" },
          { type: "uint128" },
          { type: "int24" },
          { type: "uint24" },
        ],
        [-1000n - BigInt(i), 2500n, 79328000000000000000000000000n, 777000n + BigInt(i), i - 60, 3000],
      ),
      transactionHash: txOf(i + 1),
      logIndex: 0,
      blockNumber: 101n + BigInt(i),
    })
  }
  return { logs, poolId, txOf }
}

describe("PERF IndexerService statement budget", () => {
  // 60s: 3 full-batch runs on a loaded CI machine can exceed the 5s default;
  // the guard is the statement count, never wall time.
  it("coalesces pool/user writes for a swap-heavy batch (median of 3 runs)", async () => {
    const runs: { statements: number; ms: number }[] = []
    for (let run = 0; run < 3; run++) {
      const chainId = 901 + run
      const { logs, poolId } = buildLogs(run)
      const client = {
        getBlockNumber: async () => 300n,
        getLogs: async () => logs,
        getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
          timestamp: 1_700_000_000n + blockNumber * 12n,
        }),
      } as unknown as PublicClient
      const config: IndexerChainConfig = {
        chainId,
        rpcUrl: "http://fake-rpc.invalid",
        batchSize: 2000,
        contracts: { v4PoolManager: POOL_MANAGER },
        genesisBlock: 100n,
        clientFactory: () => client,
      }
      const counter = { statements: 0 }
      const layer = IndexerServiceLive([config]).pipe(Layer.provide(makeDbLayer(countingDb(counter))))
      const started = performance.now()
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const svc = yield* IndexerService
          return yield* svc.indexBatch(chainId, "v4_pool_manager")
        }).pipe(Effect.provide(layer)),
      )
      const ms = performance.now() - started
      runs.push({ statements: counter.statements, ms })
      expect(result.eventsProcessed).toBe(SWAP_COUNT + 1)

      // Correctness: one pool at the LAST swap's state, every swap recorded.
      const pool = await env.DB.prepare("SELECT current_tick, liquidity FROM pools WHERE chain_id = ? AND pool_id = ?")
        .bind(chainId, poolId)
        .first<{ current_tick: number; liquidity: string }>()
      expect(pool).toMatchObject({ current_tick: SWAP_COUNT - 1 - 60, liquidity: String(777000 + SWAP_COUNT - 1) })
      const swapRows = await env.DB.prepare("SELECT COUNT(*) AS c FROM transactions WHERE chain_id = ?")
        .bind(chainId)
        .first<{ c: number }>()
      expect(swapRows?.c).toBe(SWAP_COUNT)
      for (const trader of TRADERS) {
        const user = await env.DB.prepare("SELECT address FROM users WHERE address = ?")
          .bind(getAddress(trader))
          .first()
        expect(user).not.toBeNull()
      }
    }
    const sorted = [...runs].sort((a, b) => a.ms - b.ms)
    console.log(
      JSON.stringify({
        bench: "indexerPersist",
        swaps: SWAP_COUNT,
        traders: TRADERS.length,
        runs: runs.map((r) => ({ statements: r.statements, ms: Math.round(r.ms) })),
        medianMs: Math.round(sorted[1]?.ms ?? 0),
        medianStatements: sorted[1]
          ? Math.round((runs[0].statements + runs[1].statements + runs[2].statements) / 3)
          : 0,
      }),
    )
    for (const r of runs) {
      expect(r.statements).toBeLessThanOrEqual(165)
    }
  }, 60_000)
})

describe("PERF V3LiquidityIndexer chain verification", () => {
  it("verifies the RPC chain once per service instance, not once per call", async () => {
    let chainCalls = 0
    const client = {
      getChainId: async () => {
        chainCalls++
        return 4242
      },
      getBlockNumber: async () => 100n,
      getLogs: async () => [],
      getBlock: async () => ({ timestamp: 1_700_000_000n }),
    } as unknown as PublicClient
    const layer = V3LiquidityIndexerLive({
      chainId: 4242,
      rpcUrl: "http://fake-rpc.invalid",
      positionManager: "0x0000000000000000000000000000000000000100",
      pools: [],
      clientFactory: () => client,
    }).pipe(Layer.provide(makeDbLayer(env.DB)))

    // The cron tick shape: latestBlock, then indexRange (each used to re-verify).
    await Effect.runPromise(
      Effect.gen(function* () {
        const indexer = yield* V3LiquidityIndexer
        yield* indexer.latestBlock
        yield* indexer.indexRange(0n, 10n)
        yield* indexer.latestBlock
      }).pipe(Effect.provide(layer)),
    )

    expect(chainCalls).toBe(1)
  })
})

/**
 * LP profitability dashboard endpoint (0012 retained inputs, by-user).
 *
 * Seeds one fully indexed v3 position (deposited, collected fees, entry
 * tick, complete gas), one v4 position with NULL 0012 fields, plus
 * same-user/other-chain, other-user, and inactive rows that must never
 * leak into the response. Proves raw-unit aggregation per token, honest
 * NULL gaps (no fabricated zeros), and chain isolation.
 */
import { env, SELF } from "cloudflare:test"
import { Effect, Layer } from "effect"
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
import m0011 from "../migrations/0011_storage_read_amplification.sql?raw"
import m0012 from "../migrations/0012_profitability_retention.sql?raw"
import { makeDbLayer } from "../src/db/client"
import { insertLiquidityEvent } from "../src/db/queries"
import { PositionService, PositionServiceLive } from "../src/services/position.service"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005, m0005tpSl, m0006, m0007, m0008, m0009, m0010, m0011, m0012]
const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

const CHAIN = 11155111
const OTHER_CHAIN = 1
const USER = `0x${"c3".repeat(20)}`
const OTHER_USER = `0x${"d4".repeat(20)}`
const TOKEN0 = `0x${"11".repeat(20)}`
const TOKEN1 = `0x${"22".repeat(20)}`
const POOL_V4 = `0x${"aa".repeat(32)}`
const POOL_V3 = `0x${"bb".repeat(20)}`
const NOW_S = Math.floor(Date.now() / 1000)

const raw = (sql: string, ...bind: unknown[]) => env.DB.prepare(sql).bind(...bind)

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    for (const statement of splitStatements(script)) {
      await env.DB.prepare(statement).run()
    }
  }
  await env.DB.prepare("PRAGMA foreign_keys = OFF").run()

  for (const chainId of [CHAIN, OTHER_CHAIN]) {
    await raw(
      `INSERT OR IGNORE INTO tokens (chain_id, address, symbol, name, decimals, is_verified, is_native, created_at, updated_at)
       VALUES (?, ?, 'TKA', 'Token A', 18, 1, 0, 0, 0), (?, ?, 'TKB', 'Token B', 6, 1, 0, 0, 0)`,
      chainId,
      TOKEN0,
      chainId,
      TOKEN1,
    ).run()
    await raw(
      `INSERT OR IGNORE INTO pools
         (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, sqrt_price_x96, current_tick,
          liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 3000, 60, '79228162514264337593543950336', 50, '1000000', 0, 0, 0, 1, 0, 0)`,
      chainId,
      POOL_V4,
      TOKEN0,
      TOKEN1,
    ).run()
    await raw(
      `INSERT OR IGNORE INTO pools
         (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, sqrt_price_x96, current_tick,
          liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 3000, 60, '79228162514264337593543950336', 50, '2000000', 0, 0, 0, 1, 0, 0)`,
      chainId,
      POOL_V3,
      TOKEN0,
      TOKEN1,
    ).run()
  }
  await raw(
    "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at) VALUES (?, '0', 0, 0)",
    USER,
  ).run()
  await raw(
    "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at) VALUES (?, '0', 0, 0)",
    OTHER_USER,
  ).run()

  const insertPosition = async (
    chainId: number,
    protocol: string,
    tokenId: string,
    user: string,
    poolId: string,
    values: {
      deposited0: string | null
      deposited1: string | null
      feesCollected0: string | null
      feesCollected1: string | null
      entryTick: number | null
      amount0: string
      amount1: string
      isActive: number
      createdAt: number
    },
  ) =>
    raw(
      `INSERT INTO liquidity_positions
         (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity,
          amount0, amount1, fees_earned_token0, fees_earned_token1, cost_basis_token0, cost_basis_token1,
          deposited_amount0, deposited_amount1, fees_collected_token0, fees_collected_token1,
          entry_block_number, entry_tick, entry_sqrt_price_x96, fees_usd, cost_basis_usd,
          is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, -60, 120, '777',
          ?, ?, '35', '45', '900', '1900',
          ?, ?, ?, ?,
          ?, ?, NULL, NULL, NULL,
          ?, ?, ?)`,
      chainId,
      protocol,
      tokenId,
      user,
      poolId,
      values.amount0,
      values.amount1,
      values.deposited0,
      values.deposited1,
      values.feesCollected0,
      values.feesCollected1,
      values.entryTick === null ? null : 90,
      values.entryTick,
      values.isActive,
      values.createdAt,
      values.createdAt,
    ).run()

  // Ready v3 position: every raw input populated, gas complete (100 + 200 wei).
  await insertPosition(CHAIN, "v3", "201", USER, POOL_V3, {
    deposited0: "1000",
    deposited1: "2000",
    feesCollected0: "30",
    feesCollected1: "40",
    entryTick: 10,
    amount0: "900",
    amount1: "1900",
    isActive: 1,
    createdAt: 2_000,
  })
  // Insufficient v4 position: 0012 fields NULL (reserved, not zero).
  await insertPosition(CHAIN, "v4", "202", USER, POOL_V4, {
    deposited0: null,
    deposited1: null,
    feesCollected0: null,
    feesCollected1: null,
    entryTick: null,
    amount0: "5",
    amount1: "6",
    isActive: 1,
    createdAt: 1_000,
  })
  // Same user + token on another chain: must stay chain-isolated.
  await insertPosition(OTHER_CHAIN, "v3", "201", USER, POOL_V3, {
    deposited0: "9999",
    deposited1: "9999",
    feesCollected0: "9999",
    feesCollected1: "9999",
    entryTick: 10,
    amount0: "9999",
    amount1: "9999",
    isActive: 1,
    createdAt: 3_000,
  })
  // Other user, same chain: excluded.
  await insertPosition(CHAIN, "v3", "203", OTHER_USER, POOL_V3, {
    deposited0: "7000",
    deposited1: "7000",
    feesCollected0: "7000",
    feesCollected1: "7000",
    entryTick: 10,
    amount0: "7000",
    amount1: "7000",
    isActive: 1,
    createdAt: 4_000,
  })
  // Inactive position for the same user: excluded (active scope).
  await insertPosition(CHAIN, "v3", "204", USER, POOL_V3, {
    deposited0: "8000",
    deposited1: "8000",
    feesCollected0: "8000",
    feesCollected1: "8000",
    entryTick: 10,
    amount0: "8000",
    amount1: "8000",
    isActive: 0,
    createdAt: 5_000,
  })

  const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
    Effect.runPromise(effect.pipe(Effect.provide(makeDbLayer(env.DB))))
  for (const [index, gasCostWei] of ["100", "200"].entries()) {
    await run(
      insertLiquidityEvent({
        chainId: CHAIN,
        protocol: "v3",
        eventType: index === 0 ? "increase" : "collect",
        txHash: `0x${index === 0 ? "31" : "32"}${"0".repeat(62)}`,
        logIndex: index,
        blockNumber: 90 + index,
        blockTimestamp: NOW_S - 3600,
        poolId: POOL_V3,
        tokenId: "201",
        ownerAddress: USER,
        tickLower: -60,
        tickUpper: 120,
        liquidityDelta: "777",
        amount0: "1000",
        amount1: "2000",
        gasUsed: 21_000,
        gasPrice: "1000000",
        gasCostWei,
      }),
    )
  }

  // Retained swap observation inside the HTTP route's real 24h window.
  await raw(
    `INSERT INTO pool_observations
       (chain_id, protocol, pool_id, block_number, block_timestamp, log_index, tx_hash, source_event,
        tick, sqrt_price_x96, liquidity, fee, amount0, amount1, created_at)
     VALUES (?, 'v4', ?, 100, ?, 0, ?, 'swap', 50, '79228162514264337593543950336', '1000000', 3000, '1000000', '-500000', 0)`,
    CHAIN,
    POOL_V4,
    NOW_S - 3600,
    `0x${"41".repeat(32)}`,
  ).run()
})

interface ProfitabilityBody {
  chainId: number
  address: string
  truncated: boolean
  positions: Array<{
    protocol: string
    tokenId: string | null
    poolId: string
    depositedAmount0: string | null
    feesCollectedToken0: string | null
    entryTick: number | null
    poolCurrentTick: number | null
    inRange: boolean | null
    tickMoveFromEntry: number | null
    gasCostWeiTotal: string | null
    gasCoverage: string
    dataStatus: string
    dataGaps: string[]
    pool24h: { swapCount24h: number; estimatedFeesToken0_24h: string }
  }>
  portfolio: {
    positionCount: number
    readyCount: number
    partialCount: number
    insufficientCount: number
    gasCostWeiKnownTotal: string | null
    gasKnownPositionCount: number
    feesUsdKnownTotal: number | null
    feesUsdKnownCount: number
    tokenTotals: Array<{
      tokenAddress: string | null
      symbol: string | null
      depositedTotal: string | null
      depositedKnownCount: number
      feesCollectedTotal: string | null
      feesCollectedKnownCount: number
      positionCount: number
    }>
  }
  pools24h: Array<{ poolId: string; swapCount24h: number }>
}

const fetchProfitability = async (path: string): Promise<{ status: number; body: ProfitabilityBody }> => {
  const res = await SELF.fetch(`http://fake-host/api/v1${path}`)
  return { status: res.status, body: (await res.json()) as ProfitabilityBody }
}

describe("GET /api/v1/users/:address/profitability", () => {
  it("returns per-position raw inputs with honest gaps and a per-token portfolio aggregate", async () => {
    const { status, body } = await fetchProfitability(`/users/${USER}/profitability`)
    expect(status).toBe(200)
    expect(body.chainId).toBe(CHAIN)
    expect(body.address).toBe(USER)
    expect(body.truncated).toBe(false)
    expect(body.positions).toHaveLength(2)

    const [ready, insufficient] = body.positions as [
      ProfitabilityBody["positions"][number],
      ProfitabilityBody["positions"][number],
    ]
    expect(ready.tokenId).toBe("201")
    expect(ready).toMatchObject({
      depositedAmount0: "1000",
      feesCollectedToken0: "30",
      entryTick: 10,
      poolCurrentTick: 50,
      inRange: true,
      tickMoveFromEntry: 40,
      gasCostWeiTotal: "300",
      gasCoverage: "complete",
      dataStatus: "ready",
      dataGaps: ["usd_values_not_indexed"],
    })

    expect(insufficient.tokenId).toBe("202")
    expect(insufficient.depositedAmount0).toBeNull()
    expect(insufficient.feesCollectedToken0).toBeNull()
    expect(insufficient.entryTick).toBeNull()
    expect(insufficient.gasCostWeiTotal).toBeNull()
    expect(insufficient.gasCoverage).toBe("unknown")
    expect(insufficient.dataStatus).toBe("insufficient")
    expect(insufficient.dataGaps).toContain("deposited_amounts_not_indexed")
    expect(insufficient.dataGaps).toContain("fees_collected_not_indexed")
    expect(insufficient.dataGaps).toContain("entry_tick_not_indexed")
    expect(insufficient.dataGaps).toContain("gas_not_indexed")
    expect(insufficient.tickMoveFromEntry).toBeNull()
    expect(insufficient.pool24h.swapCount24h).toBe(1)
    expect(insufficient.pool24h.estimatedFeesToken0_24h).toBe("3000")

    expect(body.portfolio).toMatchObject({
      positionCount: 2,
      readyCount: 1,
      partialCount: 0,
      insufficientCount: 1,
      gasCostWeiKnownTotal: "300",
      gasKnownPositionCount: 1,
      feesUsdKnownTotal: null,
      feesUsdKnownCount: 0,
    })
    const token0 = body.portfolio.tokenTotals.find((t) => t.tokenAddress === TOKEN0)
    const token1 = body.portfolio.tokenTotals.find((t) => t.tokenAddress === TOKEN1)
    expect(token0).toMatchObject({
      symbol: "TKA",
      depositedTotal: "1000",
      depositedKnownCount: 1,
      feesCollectedTotal: "30",
      feesCollectedKnownCount: 1,
      positionCount: 2,
    })
    expect(token1).toMatchObject({
      symbol: "TKB",
      depositedTotal: "2000",
      feesCollectedTotal: "40",
      positionCount: 2,
    })
    expect(body.pools24h).toHaveLength(2)
  })

  it("is chain-isolated at the service layer", async () => {
    const otherChain = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PositionService
        return yield* svc.getProfitabilityByUser(USER, OTHER_CHAIN, 100, NOW_S)
      }).pipe(Effect.provide(PositionServiceLive.pipe(Layer.provide(makeDbLayer(env.DB))))),
    )
    expect(otherChain.positions).toHaveLength(1)
    expect(otherChain.positions[0]?.depositedAmount0).toBe("9999")
    expect(otherChain.portfolio.gasCostWeiKnownTotal).toBeNull()
  })

  it("validates address and limit, and returns an honest empty aggregate for unknown wallets", async () => {
    expect((await fetchProfitability("/users/not-an-address/profitability")).status).toBe(400)
    expect((await fetchProfitability(`/users/${USER}/profitability?limit=0`)).status).toBe(400)
    expect((await fetchProfitability(`/users/${USER}/profitability?limit=201`)).status).toBe(400)
    expect((await fetchProfitability(`/users/${USER}/profitability?limit=abc`)).status).toBe(400)

    const unknown = `0x${"99".repeat(20)}`
    const { status, body } = await fetchProfitability(`/users/${unknown}/profitability`)
    expect(status).toBe(200)
    expect(body.positions).toEqual([])
    expect(body.portfolio).toMatchObject({ positionCount: 0, gasCostWeiKnownTotal: null, feesUsdKnownTotal: null })
    expect(body.portfolio.tokenTotals).toEqual([])
  })

  it("bounds the result set and flags truncation", async () => {
    const { status, body } = await fetchProfitability(`/users/${USER}/profitability?limit=1`)
    expect(status).toBe(200)
    expect(body.positions).toHaveLength(1)
    expect(body.truncated).toBe(true)
    expect(body.portfolio.positionCount).toBe(1)
  })
})

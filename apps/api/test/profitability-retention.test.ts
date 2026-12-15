/**
 * Profitability retention (migration 0012) — pool tick history, position
 * fee/cost-basis inputs, gas enrichment, and computed 24h aggregates.
 *
 * Worker-pool integration tests against the test D1: direct query primitives
 * (insert/query observations, 24h aggregates, profitability inputs, gas
 * backfill) plus IndexerService end-to-end retention from decoded v4
 * Initialize/Swap/ModifyLiquidity/Donate and v3 pool Swap logs, with chain
 * isolation (same tx/log on two chains stays two rows).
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
import {
  getPool24hAggregates,
  getPoolObservationAtOrBefore,
  getPoolObservations,
  getPositionProfitabilityInputs,
  insertLiquidityEvent,
  insertPoolObservations,
  insertTransaction,
  recordTransactionGas,
  updateLiquidityPosition,
  upsertUser,
} from "../src/db/queries"
import type { PoolObservation } from "../src/db/schema"
import { type IndexerChainConfig, IndexerService, IndexerServiceLive } from "../src/services/indexer.service"
import { V3_POOL_SWAP_ABI, V4_POOL_MANAGER_ABI } from "../src/services/indexer-events"
import { PoolService, PoolServiceLive } from "../src/services/pool.service"
import { PositionService, PositionServiceLive } from "../src/services/position.service"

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

const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(makeDbLayer(env.DB))))

const raw = (sql: string, ...bind: unknown[]) => env.DB.prepare(sql).bind(...bind)

beforeAll(async () => {
  await applyMigrations(env.DB)
})

const NOW = 1_800_000_000
const POOL = `0x${"cd".repeat(32)}`

const observation = (overrides: Partial<PoolObservation>): PoolObservation => ({
  chainId: 7001,
  protocol: "v4",
  poolId: POOL,
  blockNumber: 100,
  blockTimestamp: NOW - 3600,
  logIndex: 0,
  txHash: `0x${"11".repeat(32)}`,
  sourceEvent: "swap",
  tick: 10,
  sqrtPriceX96: "79228162514264337593543950336",
  liquidity: "500000",
  fee: 3000,
  amount0: "1000000",
  amount1: "-500000",
  ...overrides,
})

describe("pool_observations retention (direct queries)", () => {
  it("persists the tick series idempotently and chain-isolated", async () => {
    const rows = [
      observation({ blockNumber: 99, blockTimestamp: NOW - 90_000, txHash: `0x${"10".repeat(32)}`, tick: -5 }),
      observation({}),
      observation({
        blockNumber: 101,
        blockTimestamp: NOW - 60,
        txHash: `0x${"12".repeat(32)}`,
        tick: 20,
        amount0: "-2000000",
        amount1: "900000",
        fee: null,
      }),
    ]
    await run(insertPoolObservations(rows))
    // Re-indexing the same range must not duplicate (UNIQUE guard).
    await run(insertPoolObservations(rows))

    const series = await run(getPoolObservations(7001, "v4", POOL))
    expect(series.map((o) => o.tick)).toEqual([-5, 10, 20])
    expect(series[1]).toMatchObject({ amount0: "1000000", amount1: "-500000", fee: 3000, liquidity: "500000" })

    // Same (tx, log) on another chain is a different row.
    await run(insertPoolObservations([observation({ chainId: 7002 })]))
    expect(await run(getPoolObservations(7001, "v4", POOL))).toHaveLength(3)
    expect(await run(getPoolObservations(7002, "v4", POOL))).toHaveLength(1)

    const atOrBefore = await run(getPoolObservationAtOrBefore(7001, "v4", POOL, 100))
    expect(atOrBefore?.tick).toBe(10)
    expect(await run(getPoolObservationAtOrBefore(7001, "v4", POOL, 50))).toBeNull()
  })

  it("computes 24h aggregates: exact volumes, estimated fees, window exclusion", async () => {
    // Pool fee 500 joins in for the fee-less v3-style swap observation above.
    await raw(
      `INSERT INTO pools
        (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, sqrt_price_x96, current_tick,
         liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
       VALUES (7001, ?, '0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002',
         500, 10, '0', 0, '0', 0, 0, 0, 1, 0, 0)`,
      POOL,
    ).run()

    const agg = await run(getPool24hAggregates(7001, "v4", POOL, NOW))
    expect(agg).toMatchObject({
      swapCount24h: 2,
      observationCount24h: 2,
      volumeToken0_24h: "3000000",
      volumeToken1_24h: "1400000",
      // swap1: 1_000_000 * 3000 / 1e6 = 3000 (token0 in); swap2: token1 in = 900_000 * 500 / 1e6 = 450
      estimatedFeesToken0_24h: "3000",
      estimatedFeesToken1_24h: "450",
      unknownFeeSwapCount: 0,
      firstTickInWindow: 10,
      lastTickInWindow: 20,
      lastBlockTimestamp: NOW - 60,
    })

    // No pools.fee and obs fee NULL => fees unknown, counted not faked.
    const UNKNOWN_POOL = `0x${"ef".repeat(32)}`
    await run(
      insertPoolObservations([
        observation({
          poolId: UNKNOWN_POOL,
          fee: null,
          amount0: "1000",
          amount1: "-900",
          txHash: `0x${"13".repeat(32)}`,
        }),
      ]),
    )
    const unknown = await run(getPool24hAggregates(7001, "v4", UNKNOWN_POOL, NOW))
    expect(unknown).toMatchObject({
      swapCount24h: 1,
      estimatedFeesToken0_24h: "0",
      estimatedFeesToken1_24h: "0",
      unknownFeeSwapCount: 1,
    })

    // Empty window: zeros and nulls, chain isolation respected.
    const empty = await run(getPool24hAggregates(7002, "v4", POOL, NOW - 200_000))
    expect(empty.swapCount24h).toBe(0)
    expect(empty.firstTickInWindow).toBeNull()
  })
})

const OWNER = "0x1111111111111111111111111111111111111111"

describe("position profitability inputs + gas", () => {
  it("returns deposited/fees/entry inputs and sums known gas only", async () => {
    await run(upsertUser(OWNER))
    // FK target for the position rows below (chain 7101).
    await raw(
      `INSERT INTO pools
        (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, sqrt_price_x96, current_tick,
         liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
       VALUES (7101, '0xpooladdr', '0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002',
         3000, 60, '0', 0, '0', 0, 0, 0, 1, 0, 0)`,
    ).run()
    await raw(
      `INSERT INTO liquidity_positions
        (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity,
         amount0, amount1, fees_earned_token0, fees_earned_token1, cost_basis_token0, cost_basis_token1,
         deposited_amount0, deposited_amount1, fees_collected_token0, fees_collected_token1,
         entry_block_number, entry_tick, entry_sqrt_price_x96, is_active, created_at, updated_at)
       VALUES (7101, 'v3', '42', ?, '0xpooladdr', -60, 60, '60',
         '6', '12', '2', '3', '6', '12', '10', '20', '2', '3', 55, 7, '79328000000000000000000000000', 1, 0, 0)`,
      OWNER,
    ).run()

    const gasTx = `0x${"21".repeat(32)}`
    await run(
      insertLiquidityEvent({
        chainId: 7101,
        protocol: "v3",
        eventType: "increase",
        txHash: gasTx,
        logIndex: 0,
        blockNumber: 55,
        blockTimestamp: NOW - 3600,
        poolId: "0xpooladdr",
        tokenId: "42",
        ownerAddress: OWNER,
        tickLower: -60,
        tickUpper: 60,
        liquidityDelta: "100",
        amount0: "10",
        amount1: "20",
        gasUsed: 210_000,
        gasPrice: "1000000000",
        gasCostWei: "210000000000000",
      }),
    )
    // A second event with unknown gas (NULL) must not poison the total.
    await run(
      insertLiquidityEvent({
        chainId: 7101,
        protocol: "v3",
        eventType: "collect",
        txHash: `0x${"22".repeat(32)}`,
        logIndex: 1,
        blockNumber: 56,
        blockTimestamp: NOW - 3500,
        poolId: "0xpooladdr",
        tokenId: "42",
        ownerAddress: OWNER,
        tickLower: null,
        tickUpper: null,
        liquidityDelta: null,
        amount0: "2",
        amount1: "3",
        gasUsed: null,
        gasPrice: null,
        gasCostWei: null,
      }),
    )

    const inputs = await run(getPositionProfitabilityInputs(7101, "v3", "42"))
    expect(inputs).toMatchObject({
      poolId: "0xpooladdr",
      depositedAmount0: "10",
      depositedAmount1: "20",
      costBasisToken0: "6",
      feesCollectedToken0: "2",
      feesCollectedToken1: "3",
      entryBlockNumber: 55,
      entryTick: 7,
      feesUsd: null,
      costBasisUsd: null,
      gasCostWeiTotal: "210000000000000",
      gasKnownEventCount: 1,
      gasEventCount: 2,
    })

    // Service-level primitive agrees.
    const viaService = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PositionService
        return yield* svc.getProfitabilityInputs(7101, "v3", "42")
      }).pipe(Effect.provide(PositionServiceLive.pipe(Layer.provide(makeDbLayer(env.DB))))),
    )
    expect(viaService?.gasCostWeiTotal).toBe("210000000000000")

    // Partial update without the new fields keeps deposited/entry (COALESCE).
    const updated = await run(
      updateLiquidityPosition({
        chainId: 7101,
        tokenId: "42",
        ownerAddress: OWNER,
        liquidity: "50",
        amount0: "5",
        amount1: "10",
        fees0: "2",
        fees1: "3",
        costBasis0: "5",
        costBasis1: "10",
        isActive: true,
      }),
    )
    expect(updated.updated).toBe(true)
    const after = await run(getPositionProfitabilityInputs(7101, "v3", "42"))
    expect(after).toMatchObject({ depositedAmount0: "10", entryTick: 7, liquidity: "50" })

    // Unknown position => null, not a fabricated zero row.
    expect(await run(getPositionProfitabilityInputs(7101, "v3", "nope"))).toBeNull()
  })

  it("v4 position without tokenId-keyed events reports unknown gas and null deposits", async () => {
    await raw(
      `INSERT INTO liquidity_positions
        (chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity,
         amount0, amount1, fees_earned_token0, fees_earned_token1, is_active, created_at, updated_at)
       VALUES (7101, 'v4', '7', ?, '0xpooladdr', -120, 120, '99', '1', '1', '0', '0', 1, 0, 0)`,
      OWNER,
    ).run()
    const inputs = await run(getPositionProfitabilityInputs(7101, "v4", "7"))
    expect(inputs).toMatchObject({
      depositedAmount0: null,
      feesCollectedToken0: null,
      entryBlockNumber: null,
      gasCostWeiTotal: null,
      gasKnownEventCount: 0,
      gasEventCount: 0,
    })
  })

  it("recordTransactionGas derives gas_cost_wei and reports misses", async () => {
    const txHash = `0x${"31".repeat(32)}`
    await run(
      insertTransaction({
        chainId: 7101,
        txHash,
        userAddress: OWNER,
        poolId: null,
        txType: "swap",
        tokenIn: null,
        tokenOut: null,
        amountIn: null,
        amountOut: null,
        amountUsd: null,
        gasUsed: null,
        gasPrice: null,
        blockNumber: 1,
        blockTimestamp: NOW,
        status: "confirmed",
      }),
    )
    expect(await run(recordTransactionGas(7101, txHash, { gasUsed: 50_000, gasPrice: "2000000000" }))).toBe(true)
    const row = await raw(
      "SELECT gas_used, gas_price, gas_cost_wei FROM transactions WHERE chain_id = 7101 AND tx_hash = ?",
      txHash,
    ).first<{ gas_used: number; gas_price: string; gas_cost_wei: string }>()
    expect(row).toMatchObject({ gas_used: 50_000, gas_price: "2000000000", gas_cost_wei: "100000000000000" })
    expect(await run(recordTransactionGas(7101, `0x${"99".repeat(32)}`, { gasUsed: 1, gasPrice: "1" }))).toBe(false)
    // Chain isolation: same hash on another chain is untouched.
    expect(await run(recordTransactionGas(7102, txHash, { gasUsed: 1, gasPrice: "1" }))).toBe(false)
  })

  it("PoolService.getPool24hAggregates delegates to the computed query", async () => {
    const agg = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PoolService
        return yield* svc.getPool24hAggregates(POOL, 7001, "v4", NOW)
      }).pipe(Effect.provide(PoolServiceLive.pipe(Layer.provide(makeDbLayer(env.DB))))),
    )
    expect(agg.swapCount24h).toBe(2)
    expect(agg.volumeToken0_24h).toBe("3000000")
  })
})

// ─── Indexer end-to-end retention ─────────────────────────────────────────────

interface FakeLog {
  readonly address: `0x${string}`
  readonly data: Hex
  readonly topics: readonly Hex[]
  readonly transactionHash: `0x${string}`
  readonly logIndex: number
  readonly blockNumber: bigint
}

const makeFakeClient = (logs: readonly FakeLog[], withReceipts: boolean): PublicClient => {
  let head = 200n
  const fake: Record<string, unknown> = {
    getBlockNumber: () => {
      const current = head
      head += 300n
      return Promise.resolve(current)
    },
    getLogs: () => Promise.resolve(logs),
    getBlock: (params: { blockNumber: bigint }) =>
      Promise.resolve({ timestamp: 1_700_000_000n + params.blockNumber * 12n }),
  }
  if (withReceipts) {
    fake.getTransactionReceipt = () => Promise.resolve({ gasUsed: 123_456n, effectiveGasPrice: 2_000_000_000n })
  }
  return fake as unknown as PublicClient
}

const runIndexer = (config: IndexerChainConfig, chainId: number, source: "v4_pool_manager" | "v3_pool") =>
  Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* IndexerService
      return yield* svc.indexBatch(chainId, source)
    }).pipe(Effect.provide(IndexerServiceLive([config]).pipe(Layer.provide(makeDbLayer(env.DB))))),
  )

describe("IndexerService retention: v4 events + receipt gas", () => {
  const PM = "0x0000000000000000000000000000000000044444" as const
  const POOL_ID = `0x${"ab".repeat(32)}`
  const C0 = "0x0000000000000000000000000000000000000a01"
  const C1 = "0x0000000000000000000000000000000000000b02"
  const TRADER = "0x000000000000000000000000000000000000feed"
  const TX_INIT = `0x${"a1".repeat(32)}` as const
  const TX_SWAP = `0x${"a2".repeat(32)}` as const
  const TX_ML = `0x${"a3".repeat(32)}` as const
  const TX_DONATE = `0x${"a4".repeat(32)}` as const
  const GAS_COST = (123_456n * 2_000_000_000n).toString()

  const logs: readonly FakeLog[] = [
    {
      address: PM,
      topics: encodeEventTopics({
        abi: V4_POOL_MANAGER_ABI,
        eventName: "Initialize",
        args: { id: POOL_ID, currency0: C0, currency1: C1 },
      }),
      data: encodeAbiParameters(
        [{ type: "uint24" }, { type: "int24" }, { type: "address" }, { type: "uint160" }, { type: "int24" }],
        [3000, 60, getAddress(C0), 79228162514264337593543950336n, -7],
      ),
      transactionHash: TX_INIT,
      logIndex: 0,
      blockNumber: 105n,
    },
    {
      address: PM,
      topics: encodeEventTopics({ abi: V4_POOL_MANAGER_ABI, eventName: "Swap", args: { id: POOL_ID, sender: TRADER } }),
      data: encodeAbiParameters(
        [
          { type: "int128" },
          { type: "int128" },
          { type: "uint160" },
          { type: "uint128" },
          { type: "int24" },
          { type: "uint24" },
        ],
        [-1000n, 2500n, 79328000000000000000000000000n, 777777n, 5, 3000],
      ),
      transactionHash: TX_SWAP,
      logIndex: 1,
      blockNumber: 106n,
    },
    {
      address: PM,
      topics: encodeEventTopics({
        abi: V4_POOL_MANAGER_ABI,
        eventName: "ModifyLiquidity",
        args: { id: POOL_ID, sender: TRADER },
      }),
      data: encodeAbiParameters(
        [{ type: "int24" }, { type: "int24" }, { type: "int256" }, { type: "bytes32" }],
        [-120, 120, -555n, `0x${"11".repeat(32)}`],
      ),
      transactionHash: TX_ML,
      logIndex: 2,
      blockNumber: 106n,
    },
    {
      address: PM,
      topics: encodeEventTopics({
        abi: V4_POOL_MANAGER_ABI,
        eventName: "Donate",
        args: { id: POOL_ID, sender: TRADER },
      }),
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [111n, 222n]),
      transactionHash: TX_DONATE,
      logIndex: 3,
      blockNumber: 107n,
    },
  ]

  const client = makeFakeClient(logs, true)
  const config: IndexerChainConfig = {
    chainId: 7202,
    rpcUrl: "http://fake-rpc.invalid",
    batchSize: 500,
    contracts: { v4PoolManager: PM },
    genesisBlock: 100n,
    clientFactory: () => client,
  }

  it("retains observations, enriches gas from receipts, persists donate, and stays idempotent", async () => {
    const r1 = await runIndexer(config, 7202, "v4_pool_manager")
    expect(r1.eventsProcessed).toBe(4)

    const obs = await run(getPoolObservations(7202, "v4", POOL_ID))
    expect(obs).toHaveLength(2)
    expect(obs[0]).toMatchObject({ sourceEvent: "initialize", tick: -7, fee: 3000, amount0: null })
    expect(obs[1]).toMatchObject({
      sourceEvent: "swap",
      tick: 5,
      sqrtPriceX96: "79328000000000000000000000000",
      liquidity: "777777",
      amount0: "-1000",
      amount1: "2500",
      blockTimestamp: 1_700_000_000 + 106 * 12,
    })

    const swapTx = await raw(
      "SELECT gas_used, gas_price, gas_cost_wei FROM transactions WHERE chain_id = 7202 AND tx_hash = ?",
      TX_SWAP,
    ).first<Record<string, unknown>>()
    expect(swapTx).toMatchObject({ gas_used: 123456, gas_price: "2000000000", gas_cost_wei: GAS_COST })

    const ml = await raw(
      "SELECT event_type, amount0, gas_used, gas_cost_wei FROM liquidity_events WHERE chain_id = 7202 AND tx_hash = ?",
      TX_ML,
    ).first<Record<string, unknown>>()
    expect(ml).toMatchObject({ event_type: "decrease", amount0: null, gas_used: 123456, gas_cost_wei: GAS_COST })

    const donate = await raw(
      "SELECT event_type, amount0, amount1, token_id FROM liquidity_events WHERE chain_id = 7202 AND tx_hash = ?",
      TX_DONATE,
    ).first<Record<string, unknown>>()
    expect(donate).toMatchObject({ event_type: "donate", amount0: "111", amount1: "222", token_id: null })

    // Second pass over a fresh range: observations/gas rows stay single.
    await runIndexer(config, 7202, "v4_pool_manager")
    expect(await run(getPoolObservations(7202, "v4", POOL_ID))).toHaveLength(2)
    const count = await raw("SELECT COUNT(*) AS c FROM liquidity_events WHERE chain_id = 7202").first<{ c: number }>()
    expect(count?.c).toBe(2)
  })
})

describe("IndexerService retention: v3 pool swaps", () => {
  const POOL_ADDR = "0x000000000000000000000000000000000000d00d" as const
  const logs: readonly FakeLog[] = [
    {
      address: POOL_ADDR,
      topics: encodeEventTopics({
        abi: V3_POOL_SWAP_ABI,
        eventName: "Swap",
        args: {
          sender: "0x000000000000000000000000000000000000beef",
          recipient: "0x000000000000000000000000000000000000beef",
        },
      }),
      data: encodeAbiParameters(
        [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
        [7000n, -6900n, 80000000000000000000000000000n, 424242n, 33],
      ),
      transactionHash: `0x${"c1".repeat(32)}` as const,
      logIndex: 0,
      blockNumber: 55n,
    },
  ]
  const client = makeFakeClient(logs, false)
  const config: IndexerChainConfig = {
    chainId: 7303,
    rpcUrl: "http://fake-rpc.invalid",
    batchSize: 500,
    contracts: { v3Pools: [POOL_ADDR] },
    genesisBlock: 50n,
    clientFactory: () => client,
  }

  it("retains a v3 tick observation (fee NULL) without a transactions row", async () => {
    const r = await runIndexer(config, 7303, "v3_pool")
    expect(r.eventsProcessed).toBe(1)

    const obs = await run(getPoolObservations(7303, "v3", POOL_ADDR.toLowerCase()))
    expect(obs).toHaveLength(1)
    expect(obs[0]).toMatchObject({
      sourceEvent: "swap",
      tick: 33,
      sqrtPriceX96: "80000000000000000000000000000",
      liquidity: "424242",
      amount0: "7000",
      amount1: "-6900",
      fee: null,
      blockTimestamp: 1_700_000_000 + 55 * 12,
    })

    const txCount = await raw("SELECT COUNT(*) AS c FROM transactions WHERE chain_id = 7303").first<{ c: number }>()
    expect(txCount?.c).toBe(0)
  })
})

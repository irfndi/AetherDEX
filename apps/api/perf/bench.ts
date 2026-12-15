/**
 * PERF baseline/after benchmark for the keeper/indexer/queue hot paths.
 *
 * Run: bun perf/bench.ts   (from apps/api)
 *
 * Every workload size is taken from the code under test:
 * - ChainStateReader tick scan: routes/swap.ts configures tickScanEachSide=64
 *   (129 candidate ticks per quote); services/chain-state-reader.ts caps the
 *   scan at 512/side (1025 candidates). 10 sequential reads of the same pool
 *   at the same block model repeated quote/simulate calls within one block.
 * - Price refresh: workers/cron-handler.ts refreshTopPools enqueues up to
 *   50 pools x 2 tokens = 100 addresses in one price-refresh message
 *   (LIMIT 50 at cron-handler.ts pool query); enqueuePriceRefresh caps at
 *   LIMIT 200 verified tokens.
 * - Keeper tick: cron-handler.ts runKeeperTick selects LIMIT 50 pending
 *   TP/SL orders per tick; the auto-recenter join is modelled with 50 rows.
 * - V3 position read: routes/positions.ts reconcile path reads one position
 *   per call; 20 sequential reads model 20 reconciles.
 *
 * Fake RPC/HTTP latency is 10ms per call (a representative public-RPC round
 * trip); wall times are medians of 3 runs. Call counts are exact.
 */
import { Effect } from "effect"
import { keccak256, toHex } from "viem"
import {
  ChainStateReader,
  makeStateViewReaderLayer,
  type StateViewClient,
  type StateViewReaderConfig,
} from "../src/services/chain-state-reader"
import type { PoolKeyParams } from "../src/services/quote-engine"
import { readV3PositionState } from "../src/services/v3-position-reader.service"
import { runKeeperTick } from "../src/workers/cron-handler"
import { processQueueBatch } from "../src/workers/queue-handler"

const RPC_LATENCY_MS = 10
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0

// ─── A. ChainStateReader ─────────────────────────────────────────────────────

const key: PoolKeyParams = {
  token0: "0x0000000000000000000000000000000000000001",
  token1: "0x0000000000000000000000000000000000000002",
  fee: 3000,
  tickSpacing: 60,
  hooks: "0x0000000000000000000000000000000000000000",
}

interface ReaderCounts {
  getChainId: number
  getBlockNumber: number
  getSlot0: number
  getLiquidity: number
  getTickLiquidity: number
  getTickLiquidityBatch: number
  batchTicks: number
}

const makeCountingClient = (counts: ReaderCounts): StateViewClient => {
  const tickValue = (tick: number): readonly [bigint, bigint] => (tick % 420 === 0 ? [1000n, 5n] : [0n, 0n])
  return {
    getChainId: async () => {
      counts.getChainId++
      await delay(RPC_LATENCY_MS)
      return 1
    },
    getBlockNumber: async () => {
      counts.getBlockNumber++
      await delay(RPC_LATENCY_MS)
      return 42n
    },
    getSlot0: async () => {
      counts.getSlot0++
      await delay(RPC_LATENCY_MS)
      return [2n ** 96n, 0] as const
    },
    getLiquidity: async () => {
      counts.getLiquidity++
      await delay(RPC_LATENCY_MS)
      return 1000n
    },
    getTickLiquidity: async (_poolId, tick) => {
      counts.getTickLiquidity++
      await delay(RPC_LATENCY_MS)
      return tickValue(tick)
    },
    // Optional batch surface (multicall in production): one RPC round trip
    // per batch, regardless of how many ticks it carries.
    getTickLiquidityBatch: async (_poolId, ticks) => {
      counts.getTickLiquidityBatch++
      counts.batchTicks += ticks.length
      await delay(RPC_LATENCY_MS)
      return ticks.map(tickValue)
    },
  }
}

async function benchReader(scanEachSide: number, reads: number): Promise<void> {
  const times: number[] = []
  let lastCounts: ReaderCounts | null = null
  for (let run = 0; run < 3; run++) {
    const counts: ReaderCounts = {
      getChainId: 0,
      getBlockNumber: 0,
      getSlot0: 0,
      getLiquidity: 0,
      getTickLiquidity: 0,
      getTickLiquidityBatch: 0,
      batchTicks: 0,
    }
    lastCounts = counts
    const config: StateViewReaderConfig = {
      rpcUrl: "https://rpc.example",
      stateViewAddress: "0x0000000000000000000000000000000000000003",
      chainId: 1,
      tickScanEachSide: scanEachSide,
    }
    const layer = makeStateViewReaderLayer(config, () => makeCountingClient(counts))
    const started = performance.now()
    await Effect.runPromise(
      Effect.gen(function* () {
        const reader = yield* ChainStateReader
        for (let i = 0; i < reads; i++) yield* reader.getPoolState(key)
      }).pipe(Effect.provide(layer)),
    )
    times.push(performance.now() - started)
  }
  console.log(
    JSON.stringify({
      bench: "chainStateReader",
      scanEachSide,
      candidatesPerRead: scanEachSide * 2 + 1,
      reads,
      medianMs: Math.round(median(times)),
      runsMs: times.map((t) => Math.round(t)),
      rpcCallsPerRun: lastCounts,
      totalRpcPerRun: lastCounts
        ? lastCounts.getChainId +
          lastCounts.getBlockNumber +
          lastCounts.getSlot0 +
          lastCounts.getLiquidity +
          lastCounts.getTickLiquidity +
          lastCounts.getTickLiquidityBatch
        : 0,
    }),
  )
}

await benchReader(64, 10)
await benchReader(512, 1)

// ─── B. Price refresh (queue-handler) ────────────────────────────────────────

async function benchPriceRefresh(tokenCount: number): Promise<void> {
  const times: number[] = []
  let lastFetchCalls = 0
  let lastHubCalls = 0
  let lastKvPuts = 0
  const realFetch = globalThis.fetch
  for (let run = 0; run < 3; run++) {
    let fetchCalls = 0
    let hubCalls = 0
    let kvPuts = 0
    const kv = new Map<string, string>()
    globalThis.fetch = (async (url: string | URL | Request) => {
      fetchCalls++
      await delay(RPC_LATENCY_MS)
      const href = String(url)
      const addresses = /contract_addresses=([^&]*)/.exec(href)?.[1]?.split(",") ?? []
      const body: Record<string, { usd: number }> = {}
      for (const a of addresses) body[a.toLowerCase()] = { usd: 2.5 }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as typeof fetch

    const tokens = Array.from({ length: tokenCount }, (_, i) => `0x${i.toString(16).padStart(40, "0")}`)
    const env = {
      DB: {},
      CACHE: {
        get: async (k: string) => kv.get(k) ?? null,
        put: async (k: string, v: string) => {
          kvPuts++
          kv.set(k, v)
        },
      },
      STORAGE: {},
      WEBSOCKET_HUB: {
        idFromName: () => ({}),
        get: () => ({
          fetch: async () => {
            hubCalls++
            return new Response("ok")
          },
        }),
      },
      CHAIN_ID: "1",
    }
    const batch = {
      messages: [{ body: { type: "price-refresh", tokens }, ack: () => {}, retry: () => {} }],
    } as unknown as MessageBatch<unknown>
    const started = performance.now()
    await processQueueBatch(batch, env as never)
    times.push(performance.now() - started)
    lastFetchCalls = fetchCalls
    lastHubCalls = hubCalls
    lastKvPuts = kvPuts
  }
  globalThis.fetch = realFetch
  console.log(
    JSON.stringify({
      bench: "priceRefresh",
      tokens: tokenCount,
      medianMs: Math.round(median(times)),
      runsMs: times.map((t) => Math.round(t)),
      httpFetchCallsPerRun: lastFetchCalls,
      hubFetchCallsPerRun: lastHubCalls,
      kvPutsPerRun: lastKvPuts,
    }),
  )
}

await benchPriceRefresh(100)

// ─── C. Keeper tick queue fan-out (cron-handler) ─────────────────────────────

async function benchKeeperTick(): Promise<void> {
  const POOL = `0x${"ab".repeat(32)}`
  const USER = "0x3333333333333333333333333333333333333333"
  const times: number[] = []
  let lastSend = 0
  let lastSendBatch = 0
  let lastBatchSizes: number[] = []
  for (let run = 0; run < 3; run++) {
    let send = 0
    let sendBatch = 0
    const batchSizes: number[] = []
    const orders = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      onchain_order_id: String(i),
      pool_id: POOL,
      order_type: "take_profit",
      zero_for_one: 0,
      amount_in: "1000",
      min_amount_out: "1",
      trigger_price_x18: "1000",
      twap_window: 300,
      slippage_bps: 500,
      deadline: Date.now() + 600_000,
      user_address: USER,
    }))
    const positions = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      position_id: String(i + 1),
      pool_id: POOL,
      user_address: USER,
      min_drift_bps: 500,
      tick_lower: -100,
      tick_upper: 100,
      liquidity: "1000",
    }))
    const stmt = (rows: unknown[]) => ({
      bind: () => ({
        all: async () => ({ results: rows }),
        run: async () => ({ meta: { changes: 0 } }),
      }),
    })
    const fakeDb = {
      prepare: (sql: string) => {
        if (sql.includes("FROM tp_sl_orders") && sql.includes("deadline >")) return stmt(orders)
        if (sql.includes("position_policies pp")) return stmt(positions)
        return stmt([])
      },
    }
    const fakeQueue = {
      send: async () => {
        send++
        await delay(RPC_LATENCY_MS)
      },
      sendBatch: async (msgs: readonly unknown[]) => {
        sendBatch++
        batchSizes.push(msgs.length)
        await delay(RPC_LATENCY_MS)
      },
    }
    const env = {
      DB: fakeDb,
      CACHE: {},
      STORAGE: {},
      PRICE_QUEUE: fakeQueue,
      SETTLE_QUEUE: fakeQueue,
      KEEPER_QUEUE: fakeQueue,
      CHAIN_ID: "11155111",
    }
    const started = performance.now()
    await runKeeperTick(env as never)
    times.push(performance.now() - started)
    lastSend = send
    lastSendBatch = sendBatch
    lastBatchSizes = batchSizes
  }
  console.log(
    JSON.stringify({
      bench: "keeperTick",
      orders: 50,
      positions: 50,
      medianMs: Math.round(median(times)),
      runsMs: times.map((t) => Math.round(t)),
      queueSendCallsPerRun: lastSend,
      queueSendBatchCallsPerRun: lastSendBatch,
      sendBatchSizes: lastBatchSizes,
    }),
  )
}

await benchKeeperTick()

// ─── D. V3 position reader (local JSON-RPC stub) ─────────────────────────────

async function benchV3Reader(): Promise<void> {
  if (typeof Bun === "undefined") {
    console.log(JSON.stringify({ bench: "v3PositionReader", skipped: "Bun.serve unavailable" }))
    return
  }
  const ownerSelector = keccak256(toHex("ownerOf(uint256)")).slice(0, 10)
  const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`
  const counts: Record<string, number> = {}
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { method: string; params: unknown[]; id: number }
      counts[body.method] = (counts[body.method] ?? 0) + 1
      await delay(RPC_LATENCY_MS)
      let result: string
      if (body.method === "eth_chainId") result = "0x1"
      else if (body.method === "eth_blockNumber") result = "0x2a"
      else if (body.method === "eth_call") {
        const call = (body.params[0] as { data: string }).data
        result = call.startsWith(ownerSelector)
          ? word(0x3333333333333333333333333333333333333333n)
          : // positions(): 12 words, liquidity at index 7
            "0x" +
            [0n, 0n, 1n, 2n, 3000n, 0n, 0n, 1000n, 0n, 0n, 0n, 0n].map((n) => n.toString(16).padStart(64, "0")).join("")
      } else result = "0x0"
      return Response.json({ jsonrpc: "2.0", id: body.id, result })
    },
  })
  const times: number[] = []
  const reads = 20
  try {
    for (let run = 0; run < 3; run++) {
      for (const k of Object.keys(counts)) delete counts[k]
      const started = performance.now()
      for (let i = 0; i < reads; i++) {
        await readV3PositionState({
          rpcUrl: `http://127.0.0.1:${server.port}`,
          managerAddress: "0x0000000000000000000000000000000000000100",
          chainId: 1,
          tokenId: "7",
        })
      }
      times.push(performance.now() - started)
    }
  } finally {
    server.stop(true)
  }
  console.log(
    JSON.stringify({
      bench: "v3PositionReader",
      reads,
      medianMs: Math.round(median(times)),
      runsMs: times.map((t) => Math.round(t)),
      rpcCallsPerRun: { ...counts },
    }),
  )
}

await benchV3Reader()

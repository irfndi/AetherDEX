/**
 * PERF regression bench — hot paths for /pools, /quote, token search, prices.
 *
 * Run: bun apps/api/bench/perf-bench.ts [--report]
 * Exit code 1 if any budget fails (unless --report). Workloads are sized from
 * code limits, not invented:
 *  - quote: chain-state-reader scans up to MAX_SCAN_EACH_SIDE=512 tick-spacing
 *    steps per side (<=1025 candidates); bench uses 513 initialized ticks and
 *    a swap large enough to cross all of them.
 *  - token-list: the canonical Uniswap default list is ~3k tokens for chain 1
 *    (service caps responses at 500); bench uses 3000 validated tokens in KV.
 *  - prices: a /pools page (limit<=200) needs token0+token1 prices; bench
 *    asks for 50 tokens (25 pools) per getPrices call.
 *
 * Timings are warm medians. On a loaded machine treat ms as indicative; the
 * call-count budgets (RPC/D1/fetch round trips) are the deterministic guard.
 */

import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { PriceService, PriceServiceDeps, PriceServiceLive } from "../src/services/price.service"
import { simulateExactInputSwap, ZERO_HOOK_ADDRESS } from "../src/services/quote-engine"
import {
  TokenListFetcher,
  TokenListService,
  TokenListServiceDeps,
  TokenListServiceLive,
} from "../src/services/token-list.service"

const reportOnly = process.argv.includes("--report")
let failures = 0

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] ?? 0
}

async function benchMs(label: string, warmups: number, runs: number, fn: () => Promise<unknown>) {
  for (let i = 0; i < warmups; i++) await fn()
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    await fn()
    samples.push(performance.now() - t0)
  }
  const med = median(samples)
  console.log(`${label}: median ${med.toFixed(2)}ms (runs: ${samples.map((s) => s.toFixed(1)).join(", ")})`)
  return med
}

function budget(label: string, ok: boolean, detail: string) {
  console.log(`  budget ${label}: ${ok ? "PASS" : "FAIL"} (${detail})`)
  if (!ok) failures++
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ─── 1. Quote engine: tick-crossing swap over the max scanned window ────────

async function benchQuote() {
  console.log("\n[quote] simulateExactInputSwap, 513 initialized ticks, swap crosses all")
  const ticks = []
  for (let i = -256; i <= 256; i++) {
    ticks.push({ tick: i * 60, liquidityGross: 10n ** 18n, liquidityNet: 0n })
  }
  const state = {
    sqrtPriceX96: 2n ** 96n,
    tick: 0,
    liquidity: 10n ** 18n,
    initializedTicks: ticks,
  }
  const params = {
    chainId: 1,
    key: {
      token0: "0x0000000000000000000000000000000000000001",
      token1: "0x0000000000000000000000000000000000000002",
      fee: 3000,
      tickSpacing: 60,
      hooks: ZERO_HOOK_ADDRESS,
    },
    state,
    zeroForOne: true,
    amountIn: 30n * 10n ** 18n,
  }
  const probe = await simulateExactInputSwap(params)
  console.log(`  crossedTicks=${probe.crossedTicks} tickAfter=${probe.tickAfter}`)
  const med = await benchMs("  quote", 3, 7, () => simulateExactInputSwap(params))
  // ms budget is a coarse regression guard only — on a loaded dev machine the
  // run-to-run spread exceeds the getTick win; the deterministic quote guard
  // is correctness (quote-engine.test.ts) + crossedTicks above.
  budget("quote median <= 10ms", med <= 10, `${med.toFixed(2)}ms`)
}

// ─── 2. Token list: KV-cached 3000-token list, search + by-address ──────────

async function benchTokenList() {
  console.log("\n[token-list] 3000 tokens in KV, listTokens(query)+getToken per call")
  const tokens = Array.from({ length: 3000 }, (_, i) => ({
    chainId: 1,
    address: `0x${(i + 1).toString(16).padStart(40, "0")}`,
    symbol: `TK${i}`,
    name: `Token ${i}`,
    decimals: 18,
    logoURI: "https://logo/x.png",
  }))
  const raw = JSON.stringify({ asOf: 1750000000000, tokens })
  console.log(`  KV payload ${(raw.length / 1024).toFixed(0)} KiB, tokens=${tokens.length}`)
  let kvGets = 0
  const kv = {
    get: async () => {
      kvGets++
      return raw
    },
    put: async () => undefined,
  } as unknown as KVNamespace
  const sqlFn = Object.assign((..._p: unknown[]) => Effect.succeed([]), { unsafe: (s: string) => s })
  const layer = TokenListServiceLive.pipe(
    Layer.provide(Layer.succeed(TokenListFetcher, { fetchList: () => Effect.die(new Error("must not fetch")) })),
    Layer.provide(Layer.succeed(SqlClient.SqlClient, sqlFn as unknown as SqlClient.SqlClient)),
    Layer.provide(Layer.succeed(TokenListServiceDeps, { kv, chainId: 1, cacheTtlSeconds: 3600 })),
  )
  const program = Effect.gen(function* () {
    const svc = yield* TokenListService
    const found = yield* svc.listTokens({ query: "token 29", limit: 100 })
    const one = yield* svc.getToken("0x0000000000000000000000000000000000000BB8")
    return { found: found.length, one: one?.symbol }
  })
  const probe = await Effect.runPromise(program.pipe(Effect.provide(layer)))
  console.log(`  probe: matched=${probe.found} getToken=${probe.one}`)
  const med = await benchMs("  token-list search+get", 3, 9, () =>
    Effect.runPromise(program.pipe(Effect.provide(layer))),
  )
  budget("token-list median <= 2ms", med <= 2, `${med.toFixed(2)}ms kvGets=${kvGets}`)
}

// ─── 3. Prices: getPrices(50) cold + D1-warm, counting round trips ──────────

function makePriceFakes(d1Warm: boolean) {
  const addrs = Array.from({ length: 50 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`)
  const counts = { kvGet: 0, kvPut: 0, d1First: 0, d1All: 0, d1Run: 0, fetch: 0, fetchCoinGecko: 0, fetchDex: 0 }
  const kvStore = new Map<string, string>()
  const kv = {
    get: async (k: string) => {
      counts.kvGet++
      await sleep(1)
      return kvStore.get(k) ?? null
    },
    put: async (k: string, v: string) => {
      counts.kvPut++
      kvStore.set(k, v)
    },
  } as unknown as KVNamespace
  const fresh = Date.now()
  const db = {
    prepare: (_sqlText: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          counts.d1First++
          await sleep(1)
          if (!d1Warm) return null
          const addr = args[0] as string
          return Math.floor(parseInt(addr.slice(2, 6), 16) / 16) < 50 ? { price_usd: 1.25, updated_at: fresh } : null
        },
        all: async () => {
          counts.d1All++
          await sleep(1)
          if (!d1Warm) return { results: [] }
          // addr bind args after chainId position vary by implementation; return rows for requested hexes found in args
          const wanted = args.filter((a): a is string => typeof a === "string" && a.startsWith("0x"))
          return { results: wanted.map((token_address) => ({ token_address, price_usd: 1.25, updated_at: fresh })) }
        },
        run: async () => {
          counts.d1Run++
          return {}
        },
      }),
    }),
  } as unknown as D1Database
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL) => {
    counts.fetch++
    const u = String(url)
    await sleep(1)
    if (u.includes("coingecko")) {
      counts.fetchCoinGecko++
      const list = new URL(u).searchParams.get("contract_addresses")?.split(",") ?? []
      return new Response(JSON.stringify(Object.fromEntries(list.map((a) => [a.toLowerCase(), { usd: 1.25 }]))), {
        status: 200,
      })
    }
    counts.fetchDex++
    return new Response(JSON.stringify({ pairs: [{ chainId: "ethereum", priceUsd: "1.25" }] }), { status: 200 })
  }) as typeof fetch
  const layer = PriceServiceLive.pipe(Layer.provide(Layer.succeed(PriceServiceDeps, { kv, db })))
  const resetState = () => {
    kvStore.clear()
    for (const k of Object.keys(counts) as Array<keyof typeof counts>) counts[k] = 0
  }
  return {
    addrs,
    counts,
    layer,
    resetState,
    restore: () => {
      globalThis.fetch = realFetch
    },
  }
}

async function benchPrices() {
  for (const warm of [false, true]) {
    const label = warm ? "d1-warm" : "cold"
    console.log(`\n[price] getPrices(50) ${label}: 1ms simulated KV/D1/fetch latency per round trip`)
    const f = makePriceFakes(warm)
    const program = Effect.gen(function* () {
      const svc = yield* PriceService
      return yield* svc.getPrices(f.addrs, 1)
    })
    try {
      const probe = await Effect.runPromise(program.pipe(Effect.provide(f.layer)))
      console.log(`  probe: prices=${probe.length}usdc=${probe[0]?.priceUsd}`)
      // Reset KV/counts before every measured call so counts describe exactly one call.
      const med = await benchMs(`  price ${label}`, 1, 5, async () => {
        f.resetState()
        return Effect.runPromise(program.pipe(Effect.provide(f.layer)))
      })
      const c = f.counts
      console.log(`  last-call counts: ${JSON.stringify(c)}`)
      if (!warm) {
        budget(
          "cold external fetches/call <= 2",
          c.fetchCoinGecko + c.fetchDex <= 2,
          `cg=${c.fetchCoinGecko} dex=${c.fetchDex}`,
        )
        budget("cold d1Queries/call <= 2", c.d1First + c.d1All <= 2, `first=${c.d1First} all=${c.d1All}`)
      } else {
        budget(
          "d1-warm external fetches/call == 0",
          c.fetchCoinGecko + c.fetchDex === 0,
          `cg=${c.fetchCoinGecko} dex=${c.fetchDex}`,
        )
        budget("d1-warm d1Queries/call <= 2", c.d1First + c.d1All <= 2, `first=${c.d1First} all=${c.d1All}`)
      }
      void med
    } finally {
      f.restore()
    }
  }
}

await benchQuote()
await benchTokenList()
await benchPrices()

console.log(failures === 0 ? "\nALL BUDGETS PASS" : `\n${failures} BUDGET(S) FAIL`)
if (failures > 0 && !reportOnly) process.exit(1)

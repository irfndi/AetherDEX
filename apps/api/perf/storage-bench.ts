/**
 * Storage hot-path bench for services/r2.ts + services/kv.ts (run:
 * `bun run perf/storage-bench.ts` from apps/api, or with real bun).
 *
 * R2: seeds a 20,000-trade month (one localhost-scale DEX month at
 * ~14k swaps/chain/month from the D1 fixture's 40k tx/90d), then times
 * appendToArchive batches and counts bytes read/written against a fake
 * bucket. This is where O(month) read-modify-write per append shows up
 * as bytes and CPU.
 *
 * KV: fake KV with 5ms latency per get (a stand-in for a network round
 * trip); getPrices over 100 addresses separates sequential fan-out
 * (~100 x latency) from parallel fan-out (~1 x latency).
 */
import { Effect } from "effect"
import { KVCacheService } from "../src/services/kv"
import { R2StorageService, type TradeRecord } from "../src/services/r2"

const trade = (n: number): TradeRecord => ({
  txHash: `0x${n.toString(16).padStart(64, "0")}`,
  userAddress: `0x${(n % 100000).toString(16).padStart(40, "0")}`,
  poolId: `0x${(n % 5000).toString(16).padStart(64, "0")}`,
  txType: "swap",
  tokenIn: `0x${(100000 + (n % 4000)).toString(16).padStart(40, "0")}`,
  tokenOut: `0x${(100001 + (n % 4000)).toString(16).padStart(40, "0")}`,
  amountIn: "123456789012345678901",
  amountOut: "98765432109876543210",
  amountUsd: 42.5,
  blockNumber: 19000000 + n,
  blockTimestamp: 1794000000 + n * 12,
  chainId: 1,
})

class FakeBucket {
  readonly store = new Map<string, Uint8Array>()
  readonly uploaded = new Map<string, Date>()
  gets = 0
  puts = 0
  bytesRead = 0
  bytesWritten = 0

  resetCounters() {
    this.gets = 0
    this.puts = 0
    this.bytesRead = 0
    this.bytesWritten = 0
  }

  async get(key: string) {
    this.gets++
    const data = this.store.get(key)
    if (!data) return null
    this.bytesRead += data.byteLength
    const copy = data.slice()
    return { arrayBuffer: async () => copy.buffer }
  }

  async put(key: string, value: Uint8Array) {
    this.puts++
    this.bytesWritten += value.byteLength
    this.store.set(key, value)
    const now = new Date()
    this.uploaded.set(key, now)
    return { key, size: value.byteLength, uploaded: now }
  }

  async list(opts?: { prefix?: string }) {
    const prefix = opts?.prefix ?? ""
    const objects = [...this.store.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({
        key,
        size: this.store.get(key)?.byteLength ?? 0,
        uploaded: this.uploaded.get(key) ?? new Date(0),
      }))
    return { objects }
  }

  async delete(key: string | string[]) {
    for (const k of Array.isArray(key) ? key : [key]) {
      this.store.delete(k)
      this.uploaded.delete(k)
    }
  }
}

const asBucket = (b: FakeBucket) => b as unknown as R2Bucket

async function benchR2() {
  const bucket = new FakeBucket()
  const run = <A>(program: (svc: R2StorageService) => Effect.Effect<A, Error>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* R2StorageService
        return yield* program(svc)
      }).pipe(Effect.provide(R2StorageService.layer)),
    )

  const seeded = Array.from({ length: 20000 }, (_, i) => trade(i))
  const t0 = performance.now()
  await run((svc) => svc.writeMonthlyArchive(asBucket(bucket), { year: 2026, month: 8 }, seeded))
  console.log(`seed writeMonthlyArchive(20000): ${(performance.now() - t0).toFixed(1)}ms, objects=${bucket.store.size}`)

  bucket.resetCounters()
  const appendTimes: number[] = []
  for (let b = 0; b < 10; b++) {
    const batch = Array.from({ length: 100 }, (_, i) => trade(20000 + b * 100 + i))
    const t = performance.now()
    await run((svc) => svc.appendToArchive(asBucket(bucket), { year: 2026, month: 8 }, batch))
    appendTimes.push(performance.now() - t)
  }
  const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0
  console.log(
    `appendToArchive x10 (100 trades each) into 20k month: median=${median(appendTimes).toFixed(1)}ms ` +
      `gets=${bucket.gets} puts=${bucket.puts} bytesRead=${bucket.bytesRead} bytesWritten=${bucket.bytesWritten}`,
  )

  bucket.resetCounters()
  const t1 = performance.now()
  await run((svc) => svc.appendToArchive(asBucket(bucket), { year: 2026, month: 8 }, [trade(999999)]))
  console.log(
    `appendToArchive x1 single trade: ${(performance.now() - t1).toFixed(1)}ms ` +
      `bytesRead=${bucket.bytesRead} bytesWritten=${bucket.bytesWritten}`,
  )

  // correctness: full month reads back in order
  const all = await run((svc) => svc.readMonthlyArchive(asBucket(bucket), { year: 2026, month: 8 }))
  const ordered =
    all.length === 21001 &&
    all[0]?.txHash === trade(0).txHash &&
    all[19999]?.txHash === trade(19999).txHash &&
    all[20000]?.txHash === trade(20000).txHash &&
    all[21000]?.txHash === trade(999999).txHash
  console.log(
    `readMonthlyArchive: ${all.length} records, order-preserved=${ordered}, objects in month=${bucket.store.size}`,
  )
}

async function benchKv() {
  const latencyMs = 5
  const kv = {
    get: async (key: string) => {
      await new Promise((r) => setTimeout(r, latencyMs))
      return JSON.stringify({ tokenAddress: key.slice("price:".length), priceUsd: 1.5, updatedAt: 1 })
    },
  } as unknown as KVNamespace
  const addrs = Array.from({ length: 100 }, (_, i) => `0xtoken${i}`)
  const times: number[] = []
  for (let runIdx = 0; runIdx < 3; runIdx++) {
    const t0 = performance.now()
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* KVCacheService
        return yield* svc.getPrices(kv, addrs)
      }).pipe(Effect.provide(KVCacheService.layer)),
    )
    times.push(performance.now() - t0)
    if (runIdx === 0) console.log(`getPrices(100 addrs, 5ms/get): keys=${Object.keys(out).length}`)
  }
  times.sort((a, b) => a - b)
  console.log(`getPrices median of 3: ${(times[1] ?? 0).toFixed(1)}ms`)
}

await benchR2()
await benchKv()

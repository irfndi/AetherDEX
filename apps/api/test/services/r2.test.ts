/**
 * R2 archive appends — immutable batch objects: concurrent appends must
 * never lose a batch (unique keys, no read-modify-write), reads merge the
 * legacy monthly snapshot with batches in upload order, and a snapshot
 * write supersedes (deletes) prior batches.
 */

import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { gzip, R2StorageService, type TradeRecord } from "../../src/services/r2"

const trade = (txHash: string): TradeRecord => ({
  txHash,
  userAddress: "0x0000000000000000000000000000000000000001",
  poolId: "0x0000000000000000000000000000000000000002",
  txType: "swap",
  tokenIn: "0x0000000000000000000000000000000000000003",
  tokenOut: "0x0000000000000000000000000000000000000004",
  amountIn: "100",
  amountOut: "99",
  amountUsd: 1,
  blockNumber: 1,
  blockTimestamp: 1,
  chainId: 1,
})

class FakeBucket {
  readonly store = new Map<string, Uint8Array>()
  readonly uploaded = new Map<string, Date>()
  readonly events: string[] = []

  async get(key: string) {
    this.events.push(`get:${key}`)
    const data = this.store.get(key)
    if (!data) return null
    return {
      arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    }
  }

  async put(key: string, value: Uint8Array) {
    this.events.push(`put:${key}`)
    this.store.set(key, value)
    // Strictly increasing upload times so read ordering is deterministic.
    const now = new Date(Date.now() + this.uploaded.size)
    this.uploaded.set(key, now)
    return { key, size: value.byteLength, uploaded: now }
  }

  async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
    const prefix = opts?.prefix ?? ""
    const objects = [...this.store.keys()]
      .filter((k) => k.startsWith(prefix))
      .sort()
      .map((key) => ({
        key,
        size: this.store.get(key)?.byteLength ?? 0,
        uploaded: this.uploaded.get(key) ?? new Date(0),
      }))
    return { objects, truncated: false, cursor: undefined }
  }

  async delete(key: string | string[]) {
    for (const k of Array.isArray(key) ? key : [key]) {
      this.events.push(`delete:${k}`)
      this.store.delete(k)
      this.uploaded.delete(k)
    }
  }
}

const period = { year: 2026, month: 8 }

const run = <A>(program: (svc: R2StorageService) => Effect.Effect<A, never>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* R2StorageService
      return yield* program(svc)
    }).pipe(Effect.provide(R2StorageService.layer)),
  )

const readArchived = async (bucket: FakeBucket): Promise<string[]> =>
  (await run((svc) => svc.readMonthlyArchive(bucket as unknown as R2Bucket, period))).map((t) => t.txHash)

describe("R2StorageService.appendToArchive", () => {
  it("preserves both batches when two sequential appends target the same period", async () => {
    const bucket = new FakeBucket()
    await run((svc) =>
      Effect.all([
        svc.appendToArchive(bucket as unknown as R2Bucket, period, [trade("0xaa")]),
        svc.appendToArchive(bucket as unknown as R2Bucket, period, [trade("0xbb")]),
      ]),
    )
    const appendEvents = [...bucket.events]
    expect(await readArchived(bucket)).toEqual(["0xaa", "0xbb"])
    // One immutable batch object per append; appends never read the month.
    expect(appendEvents.filter((e) => e.startsWith("put:"))).toHaveLength(2)
    expect(appendEvents.filter((e) => e.startsWith("get:"))).toHaveLength(0)
    expect([...bucket.store.keys()].every((k) => k.startsWith("trades/2026/08/batches/"))).toBe(true)
  })

  it("concurrent appends both survive (unique keys, no read-modify-write race)", async () => {
    const bucket = new FakeBucket()
    await run((svc) =>
      Effect.all(
        [
          svc.appendToArchive(bucket as unknown as R2Bucket, period, [trade("0xaa")]),
          svc.appendToArchive(bucket as unknown as R2Bucket, period, [trade("0xbb")]),
        ],
        { concurrency: "unbounded" },
      ),
    )
    expect((await readArchived(bucket)).sort()).toEqual(["0xaa", "0xbb"])
  })

  it("merges a legacy monthly snapshot with later batch appends exactly once", async () => {
    const bucket = new FakeBucket()
    await run((svc) => svc.writeMonthlyArchive(bucket as unknown as R2Bucket, period, [trade("0xaa")]))
    // Batch containing a duplicate of the snapshot record plus a new one —
    // the exact-line dedupe on read must return the duplicate once.
    const dupeBatch = await gzip(`${JSON.stringify(trade("0xaa"))}\n${JSON.stringify(trade("0xbb"))}\n`)
    await bucket.put("trades/2026/08/batches/1-manual.jsonl.gz", dupeBatch)
    expect(await readArchived(bucket)).toEqual(["0xaa", "0xbb"])
  })

  it("writeMonthlyArchive supersedes prior batches (snapshot is authoritative)", async () => {
    const bucket = new FakeBucket()
    await run((svc) => svc.appendToArchive(bucket as unknown as R2Bucket, period, [trade("0xaa")]))
    await run((svc) => svc.writeMonthlyArchive(bucket as unknown as R2Bucket, period, [trade("0xcc")]))
    expect(await readArchived(bucket)).toEqual(["0xcc"])
    expect([...bucket.store.keys()]).toEqual(["trades/2026/08/trades.jsonl.gz"])
  })
})

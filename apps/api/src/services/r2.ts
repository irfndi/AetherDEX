/**
 * AetherDEX R2 storage service
 * Archives trade history to R2 (monthly JSONL.gz files)
 * R2 is cheaper than D1 for large archival data
 */

import { Context, Data, Effect, Layer } from "effect"

/** Typed R2 failure — the only error channel of R2StorageService operations. */
export class R2Error extends Data.TaggedError("R2Error")<{
  readonly message: string
  readonly cause: unknown
}> {}

const r2Error = (message: string, cause: unknown): R2Error => new R2Error({ message, cause })

export interface TradeRecord {
  txHash: string
  userAddress: string
  poolId: string
  txType: "swap" | "add_liquidity" | "remove_liquidity"
  tokenIn: string
  tokenOut: string
  amountIn: string
  amountOut: string
  amountUsd: number
  blockNumber: number
  blockTimestamp: number
  chainId: number
}

export interface ArchiveKey {
  year: number
  month: number // 1-12
}

export interface ArchiveStats {
  key: string
  sizeBytes: number
  lastModified: Date
  recordCount?: number
}

/**
 * Generate the R2 object key for a given archive period
 */
export const archiveKey = ({ year, month }: ArchiveKey): string =>
  `trades/${year}/${String(month).padStart(2, "0")}/trades.jsonl.gz`

/**
 * Serialize trade records to JSONL format
 */
export const tradesToJsonl = (trades: TradeRecord[]): string =>
  trades.map((t) => JSON.stringify(t)).join("\n") + (trades.length > 0 ? "\n" : "")

/**
 * Compress string to gzipped bytes using CompressionStream
 * Uses Response.body to avoid Blob/BlobPart type dependency
 */
export const gzip = async (data: string): Promise<Uint8Array> => {
  const stream = new Response(data).body?.pipeThrough(new CompressionStream("gzip"))
  const compressed = await new Response(stream).arrayBuffer()
  return new Uint8Array(compressed)
}

/**
 * Decompress gzipped bytes back to string using DecompressionStream
 * Uses Response.body to avoid Blob/BlobPart type dependency
 */
export const gunzip = async (data: Uint8Array): Promise<string> => {
  const stream = new Response(data as unknown as BodyInit).body?.pipeThrough(new DecompressionStream("gzip"))
  return await new Response(stream).text()
}

/**
 * Serialize read-modify-write appends per archive key within this isolate.
 * R2's put has no atomic compare-and-swap, so two concurrent appends to the
 * same key would each read the same base file and the last put would silently
 * drop the other batch. Chaining per key turns concurrent appends into a queue.
 * (Does not span isolates — cross-isolate dedup would need a D1 journal.)
 */
const pendingAppends = new Map<string, Promise<unknown>>()

function serializeAppend<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = pendingAppends.get(key) ?? Promise.resolve()
  const run = prev.then(task, task)
  pendingAppends.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

async function runAppend(
  bucket: R2Bucket,
  key: string,
  newTrades: TradeRecord[],
): Promise<{ key: string; sizeBytes: number; uploaded: Date; recordCount: number }> {
  const existing = await bucket.get(key).catch((e) => {
    throw new Error(`R2 get failed: ${String(e)}`)
  })

  let allTrades: TradeRecord[] = [...newTrades]
  if (existing) {
    const rawBytes = await existing.arrayBuffer()
    const compressed = new Uint8Array(rawBytes)
    const jsonl = await gunzip(compressed)
    const lines = jsonl.split("\n").filter((l) => l.trim().length > 0)
    const existingTrades = lines.map((l) => JSON.parse(l) as TradeRecord)
    allTrades = [...existingTrades, ...newTrades]
  }

  const jsonl = tradesToJsonl(allTrades)
  const newCompressed = await gzip(jsonl)
  const result = await bucket
    .put(key, newCompressed, {
      httpMetadata: { contentType: "application/gzip", contentEncoding: "gzip" },
    })
    .catch((e) => {
      throw new Error(`R2 put failed: ${String(e)}`)
    })
  return {
    key: result.key,
    sizeBytes: result.size,
    uploaded: result.uploaded,
    recordCount: allTrades.length,
  }
}

/**
 * R2 Storage Service — typed wrapper for R2 operations
 * Trade history is archived as monthly JSONL.gz files
 */
export class R2StorageService extends Context.Service<R2StorageService>()("@aetherdex/R2StorageService", {
  make: Effect.gen(function* () {
    return {
      /**
       * Write trade records to a monthly archive (overwrites existing)
       */
      writeMonthlyArchive: (bucket: R2Bucket, period: ArchiveKey, trades: TradeRecord[]) =>
        Effect.gen(function* () {
          const jsonl = tradesToJsonl(trades)
          const compressed = yield* Effect.tryPromise({
            try: () => gzip(jsonl),
            catch: (e) => r2Error(`R2 gzip failed: ${String(e)}`, e),
          })
          const key = archiveKey(period)
          const result = yield* Effect.tryPromise({
            try: () =>
              bucket.put(key, compressed, {
                httpMetadata: { contentType: "application/gzip", contentEncoding: "gzip" },
              }),
            catch: (e) => r2Error(`R2 put failed: ${String(e)}`, e),
          })
          return {
            key: result.key,
            sizeBytes: result.size,
            uploaded: result.uploaded,
            recordCount: trades.length,
          }
        }),

      /**
       * Append trades to an existing archive (downloads, appends, re-uploads).
       * Appends to the same key are serialized within this isolate so concurrent
       * callers cannot lose each other's batches in a read-modify-write race.
       */
      appendToArchive: (bucket: R2Bucket, period: ArchiveKey, newTrades: TradeRecord[]) =>
        Effect.tryPromise({
          try: () => serializeAppend(archiveKey(period), () => runAppend(bucket, archiveKey(period), newTrades)),
          catch: (e) => r2Error(`R2 append failed: ${String(e)}`, e),
        }),

      /**
       * Read all trades from a monthly archive
       */
      readMonthlyArchive: (bucket: R2Bucket, period: ArchiveKey) =>
        Effect.gen(function* () {
          const key = archiveKey(period)
          const obj = yield* Effect.tryPromise({
            try: () => bucket.get(key),
            catch: (e) => r2Error(`R2 get failed: ${String(e)}`, e),
          })
          if (!obj) return []

          const rawBytes = yield* Effect.tryPromise({
            try: () => obj.arrayBuffer(),
            catch: (e) => r2Error(`R2 read failed: ${String(e)}`, e),
          })
          const compressed = new Uint8Array(rawBytes)
          const jsonl = yield* Effect.tryPromise({
            try: () => gunzip(compressed),
            catch: (e) => r2Error(`R2 gunzip failed: ${String(e)}`, e),
          })
          const lines = jsonl.split("\n").filter((l) => l.trim().length > 0)
          return yield* Effect.try({
            try: () => lines.map((l) => JSON.parse(l) as TradeRecord),
            catch: (e) => r2Error(`R2 archive parse failed: ${String(e)}`, e),
          })
        }),

      /**
       * List all monthly archives
       */
      listArchives: (bucket: R2Bucket) =>
        Effect.gen(function* () {
          const listed = yield* Effect.tryPromise({
            try: () => bucket.list({ prefix: "trades/" }),
            catch: (e) => r2Error(`R2 list failed: ${String(e)}`, e),
          })
          return listed.objects.map((o) => ({
            key: o.key,
            sizeBytes: o.size,
            lastModified: o.uploaded,
          }))
        }),

      /**
       * Delete a monthly archive
       */
      deleteArchive: (bucket: R2Bucket, period: ArchiveKey) =>
        Effect.gen(function* () {
          const key = archiveKey(period)
          yield* Effect.tryPromise({
            try: () => bucket.delete(key),
            catch: (e) => r2Error(`R2 delete failed: ${String(e)}`, e),
          })
          return { key, deleted: true }
        }),
    }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make)
}

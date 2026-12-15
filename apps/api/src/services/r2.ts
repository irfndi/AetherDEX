/**
 * AetherDEX R2 storage service
 * Archives trade history to R2 (monthly JSONL.gz files)
 * R2 is cheaper than D1 for large archival data
 *
 * Layout per month (`trades/YYYY/MM/`):
 * - `trades.jsonl.gz` — legacy complete-month snapshot (what the
 *   queue-handler trade-archive job writes; served here as the base).
 * - `batches/<ms>-<uuid>.jsonl.gz` — one immutable object per
 *   appendToArchive call.
 *
 * Appends used to download the whole month, gunzip + JSON-parse every
 * record, append, re-serialize, re-gzip and re-upload it — O(month) bytes
 * and CPU per append, O(n^2) over a month's appends (measured: adding
 * 100 trades to a 20k-trade month moved ~462KB each way in 172ms).
 * Immutable batch objects make an append O(batch): one put, no reads, and
 * concurrent appends cannot lose each other's batches (no shared key to
 * race on). Trade-off: many small objects (one Class-A put per append)
 * and slightly worse gzip ratio than one month-sized stream — both cheap
 * at DEX archive volumes, and readMonthlyArchive paginates the listing.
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

export const monthPrefix = ({ year, month }: ArchiveKey): string => `trades/${year}/${String(month).padStart(2, "0")}/`

const batchesPrefix = (period: ArchiveKey): string => `${monthPrefix(period)}batches/`

/**
 * Immutable per-append object key. The ms timestamp prefix keeps keys
 * roughly chronological (and readable in listings); the UUID makes the
 * key collision-proof for concurrent appends in the same millisecond.
 */
export const archiveBatchKey = (period: ArchiveKey, nowMs: number = Date.now()): string =>
  `${batchesPrefix(period)}${nowMs}-${crypto.randomUUID()}.jsonl.gz`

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

interface ListedObject {
  readonly key: string
  readonly size: number
  readonly uploaded: Date
}

/**
 * List every object under a prefix, following R2 pagination (list caps at
 * 1000 objects/page — a month of batch appends can exceed that).
 */
async function listAllObjects(bucket: R2Bucket, prefix: string): Promise<ListedObject[]> {
  const objects: ListedObject[] = []
  let cursor: string | undefined
  let truncated = true
  while (truncated) {
    const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) })
    for (const o of page.objects) objects.push({ key: o.key, size: o.size, uploaded: o.uploaded })
    truncated = page.truncated
    cursor = page.truncated ? page.cursor : undefined
    if (truncated && !cursor) break
  }
  return objects
}

/** All objects constituting a month archive: legacy snapshot + batch appends. */
async function listMonthObjects(bucket: R2Bucket, period: ArchiveKey): Promise<ListedObject[]> {
  const legacy = archiveKey(period)
  const prefix = monthPrefix(period)
  const objects = (await listAllObjects(bucket, prefix)).filter(
    (o) => o.key === legacy || o.key.startsWith(batchesPrefix(period)),
  )
  // Chronological: uploaded time, then key (batch keys embed their ms).
  return objects.sort((a, b) => a.uploaded.getTime() - b.uploaded.getTime() || a.key.localeCompare(b.key))
}

/**
 * R2 Storage Service — typed wrapper for R2 operations
 * Trade history is archived as monthly JSONL.gz files
 */
export class R2StorageService extends Context.Service<R2StorageService>()("@aetherdex/R2StorageService", {
  make: Effect.gen(function* () {
    return {
      /**
       * Write trade records to a monthly archive (overwrites existing).
       * The snapshot is authoritative: batch-append objects for the month
       * are deleted so reads cannot resurrect superseded appends.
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
          // Best-effort batch cleanup; readMonthlyArchive dedupes exact
          // lines, so a failed delete cannot duplicate records.
          yield* Effect.promise(async () => {
            try {
              const batches = await listAllObjects(bucket, batchesPrefix(period))
              if (batches.length > 0) await bucket.delete(batches.map((b) => b.key))
            } catch {
              // ignore — dedupe on read covers leftovers
            }
          })
          return {
            key: result.key,
            sizeBytes: result.size,
            uploaded: result.uploaded,
            recordCount: trades.length,
          }
        }),

      /**
       * Append trades as one new immutable batch object (O(batch) bytes,
       * no reads). Concurrent appends are safe: unique keys, no shared
       * read-modify-write. `recordCount` is this batch's size (the month
       * total would require listing + reading every batch — use
       * readMonthlyArchive when the total is actually needed).
       */
      appendToArchive: (bucket: R2Bucket, period: ArchiveKey, newTrades: TradeRecord[]) =>
        Effect.tryPromise({
          try: async () => {
            const key = archiveBatchKey(period)
            if (newTrades.length === 0) {
              return { key, sizeBytes: 0, uploaded: new Date(), recordCount: 0 }
            }
            const compressed = await gzip(tradesToJsonl(newTrades))
            const result = await bucket.put(key, compressed, {
              httpMetadata: { contentType: "application/gzip", contentEncoding: "gzip" },
            })
            return {
              key: result.key,
              sizeBytes: result.size,
              uploaded: result.uploaded,
              recordCount: newTrades.length,
            }
          },
          catch: (e) => r2Error(`R2 append failed: ${String(e)}`, e),
        }),

      /**
       * Read all trades from a monthly archive: the legacy snapshot (if
       * any) followed by batch appends in upload order. Exact duplicate
       * lines (trades present in both a snapshot and a batch) are returned
       * once. Sequential per object to bound isolate memory on reads.
       */
      readMonthlyArchive: (bucket: R2Bucket, period: ArchiveKey) =>
        Effect.gen(function* () {
          const objects = yield* Effect.tryPromise({
            try: () => listMonthObjects(bucket, period),
            catch: (e) => r2Error(`R2 list failed: ${String(e)}`, e),
          })
          const seen = new Set<string>()
          const trades: TradeRecord[] = []
          for (const obj of objects) {
            const stored = yield* Effect.tryPromise({
              try: () => bucket.get(obj.key),
              catch: (e) => r2Error(`R2 get failed: ${String(e)}`, e),
            })
            if (!stored) continue
            const rawBytes = yield* Effect.tryPromise({
              try: () => stored.arrayBuffer(),
              catch: (e) => r2Error(`R2 read failed: ${String(e)}`, e),
            })
            const jsonl = yield* Effect.tryPromise({
              try: () => gunzip(new Uint8Array(rawBytes)),
              catch: (e) => r2Error(`R2 gunzip failed: ${String(e)}`, e),
            })
            for (const line of jsonl.split("\n")) {
              if (line.trim().length === 0 || seen.has(line)) continue
              seen.add(line)
              trades.push(
                yield* Effect.try({
                  try: () => JSON.parse(line) as TradeRecord,
                  catch: (e) => r2Error(`R2 archive parse failed: ${String(e)}`, e),
                }),
              )
            }
          }
          return trades
        }),

      /**
       * List monthly archives aggregated per month (a month may now span
       * many batch objects): one entry per `trades/YYYY/MM/` prefix with
       * summed size and latest upload time.
       */
      listArchives: (bucket: R2Bucket) =>
        Effect.gen(function* () {
          const listed = yield* Effect.tryPromise({
            try: () => listAllObjects(bucket, "trades/"),
            catch: (e) => r2Error(`R2 list failed: ${String(e)}`, e),
          })
          const byMonth = new Map<string, { key: string; sizeBytes: number; lastModified: Date }>()
          for (const o of listed) {
            const parts = o.key.split("/")
            if (parts.length < 4) continue
            const monthKey = `${parts[0]}/${parts[1]}/${parts[2]}/`
            const existing = byMonth.get(monthKey)
            if (existing) {
              existing.sizeBytes += o.size
              if (o.uploaded.getTime() > existing.lastModified.getTime()) existing.lastModified = o.uploaded
            } else {
              byMonth.set(monthKey, { key: monthKey, sizeBytes: o.size, lastModified: o.uploaded })
            }
          }
          return [...byMonth.values()].sort((a, b) => a.key.localeCompare(b.key))
        }),

      /**
       * Delete a monthly archive (legacy snapshot and all batch objects).
       */
      deleteArchive: (bucket: R2Bucket, period: ArchiveKey) =>
        Effect.gen(function* () {
          const key = archiveKey(period)
          yield* Effect.tryPromise({
            try: async () => {
              const objects = await listMonthObjects(bucket, period)
              if (objects.length > 0) await bucket.delete(objects.map((o) => o.key))
            },
            catch: (e) => r2Error(`R2 delete failed: ${String(e)}`, e),
          })
          return { key, deleted: true }
        }),
    }
  }),
}) {
  static readonly layer = Layer.effect(this, this.make)
}

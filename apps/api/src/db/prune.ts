/**
 * Storage pruning for unbounded-growth tables.
 *
 * price_cache is write-through forever: price.service upserts one row per
 * (token, chain) on every external fetch and nothing ever deletes. Reads
 * treat rows older than the 5-minute D1 freshness window as misses
 * (price.service D1_FRESHNESS_MS), so any row older than the retention
 * below is already dead weight — pruning it cannot change read behaviour.
 * Retention defaults to 24h (288x the freshness window) to stay far from
 * any conceivable fallback use.
 *
 * Timestamps: price.service writes SECONDS, but legacy rows written before
 * that fix hold MILLISECONDS (readD1Price accepts both). A seconds-only
 * cutoff would never match the ms rows (1.7e12 >> 1.7e9), leaving them
 * forever — measured: seconds-only prune deleted 4,800 of 6,000 stale
 * fixture rows. The predicate covers both units.
 *
 * Deletes are batched (rowid IN (SELECT ... LIMIT ?)) and capped per call
 * so one cron tick cannot monopolize D1.
 */

export const PRICE_CACHE_RETENTION_SECONDS = 86_400

export interface PruneOptions {
  /** Epoch ms "now" (injectable for tests). */
  readonly nowMs?: number
  readonly retentionSeconds?: number
  /** Rows deleted per DELETE statement (clamped 1..1000). */
  readonly batchSize?: number
  /** Hard cap on DELETE statements per call (clamped 1..100). */
  readonly maxBatches?: number
}

const MS_THRESHOLD = 1_000_000_000_000

export async function pruneStalePriceCache(db: D1Database, options: PruneOptions = {}): Promise<number> {
  const nowMs = options.nowMs ?? Date.now()
  const retentionSeconds = Math.max(0, options.retentionSeconds ?? PRICE_CACHE_RETENTION_SECONDS)
  const batchSize = Math.min(1000, Math.max(1, Math.floor(options.batchSize ?? 500)))
  const maxBatches = Math.min(100, Math.max(1, Math.floor(options.maxBatches ?? 10)))

  const cutoffMs = nowMs - retentionSeconds * 1000
  const cutoffSeconds = Math.floor(cutoffMs / 1000)

  let deletedTotal = 0
  for (let batch = 0; batch < maxBatches; batch++) {
    const result = await db
      .prepare(
        `DELETE FROM price_cache WHERE rowid IN (
           SELECT rowid FROM price_cache
           WHERE updated_at < ? OR (updated_at >= ${MS_THRESHOLD} AND updated_at < ?)
           LIMIT ?
         )`,
      )
      .bind(cutoffSeconds, cutoffMs, batchSize)
      .run()
    const changes = result.meta?.changes ?? 0
    deletedTotal += changes
    if (changes < batchSize) break
  }
  return deletedTotal
}

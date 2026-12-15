/**
 * AetherDEX Price Service
 * Multi-source price feed with fallback chain: KV → D1 → CoinGecko → DexScreener
 */

import { Context, Data, Effect, Layer, Option } from "effect"

// --- Types ---

export interface PriceData {
  tokenAddress: string
  priceUsd: number
  source: "kv-cache" | "d1-cache" | "coingecko" | "dexscreener"
  confidence?: number
  updatedAt: number
}

// --- Errors ---

export class PriceFetchError extends Data.TaggedError("PriceFetchError")<{
  readonly tokenAddress: string
  readonly cause: string
  readonly message: string
}> {}

// --- Service interface (unchanged) ---

export interface PriceService {
  readonly getPrice: (tokenAddress: string, chainId: number) => Effect.Effect<PriceData, PriceFetchError>
  readonly getPrices: (tokenAddresses: string[], chainId: number) => Effect.Effect<PriceData[], PriceFetchError>
  readonly refreshPrice: (tokenAddress: string, chainId: number) => Effect.Effect<PriceData, PriceFetchError>
}

// --- Tag ---

export const PriceService = Context.Service<PriceService>("@aetherdex/PriceService")

// --- Dependencies (KV + D1 bindings injected via Layer) ---

export interface PriceServiceDeps {
  kv: KVNamespace
  db: D1Database
}

export const PriceServiceDeps = Context.Service<PriceServiceDeps>("@aetherdex/PriceServiceDeps")

// --- Constants ---

const KV_TTL_SECONDS = 60
const D1_FRESHNESS_MS = 5 * 60 * 1000 // 5 minutes

// --- CoinGecko fetch ---

// 4663 = Robinhood Chain (beachhead): CoinGecko asset platform "robinhood"
// and DexScreener chainId "robinhood" (docs/research/feature-integrity.md
// §7/§11, verified against both APIs 2026-12-14). Without these entries
// every external price lookup on the beachhead chain failed closed to
// "no price" and the keeper's poolSpot was never written.
const COINGECKO_PLATFORMS: Readonly<Record<number, string>> = { 1: "ethereum", 4663: "robinhood" }
const DEXSCREENER_CHAINS: Readonly<Record<number, string>> = {
  1: "ethereum",
  11155111: "sepolia",
  4663: "robinhood",
}

/**
 * A USD price is usable only when finite and strictly positive. Cached
 * values are untrusted input here: a poisoned 0/negative/NaN cache entry
 * must be treated as a miss (then fail closed upstream), never returned
 * as a price for downstream spot/trigger math.
 */
function isUsableUsdPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
}

function fetchFromCoinGecko(tokenAddress: string, chainId: number): Effect.Effect<PriceData, PriceFetchError> {
  return Effect.tryPromise({
    try: async () => {
      const platform = COINGECKO_PLATFORMS[chainId]
      if (!platform) throw new Error(`CoinGecko does not support chain ${chainId}`)
      const url = `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${tokenAddress}&vs_currencies=usd&include_24hr_change=false`
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        throw new Error(`CoinGecko HTTP ${res.status}`)
      }
      const data = (await res.json()) as Record<string, { usd?: number }>
      const entry = data[tokenAddress.toLowerCase()]
      const price = entry?.usd
      if (!isUsableUsdPrice(price)) {
        throw new Error(`CoinGecko returned no price for ${tokenAddress}`)
      }
      return {
        tokenAddress,
        priceUsd: price,
        source: "coingecko" as const,
        updatedAt: Date.now(),
      }
    },
    catch: (e) => {
      const cause = `CoinGecko fetch failed: ${e instanceof Error ? e.message : String(e)}`
      return new PriceFetchError({ tokenAddress, cause, message: cause })
    },
  })
}

// --- DexScreener fetch ---

function fetchFromDexScreener(tokenAddress: string, chainId: number): Effect.Effect<PriceData, PriceFetchError> {
  return Effect.tryPromise({
    try: async () => {
      const url = `https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        throw new Error(`DexScreener HTTP ${res.status}`)
      }
      const data = (await res.json()) as {
        pairs?: Array<{ chainId?: string; priceUsd?: string }>
      }
      const pairs = data.pairs?.filter((pair) => pair.chainId === DEXSCREENER_CHAINS[chainId])
      if (!pairs || pairs.length === 0) {
        throw new Error(`DexScreener has no pair for ${tokenAddress} on chain ${chainId}`)
      }
      const price = Number.parseFloat(pairs[0]?.priceUsd ?? "0")
      if (!isUsableUsdPrice(price)) {
        throw new Error(`DexScreener returned invalid price for ${tokenAddress}`)
      }
      return {
        tokenAddress,
        priceUsd: price,
        source: "dexscreener" as const,
        updatedAt: Date.now(),
      }
    },
    catch: (e) => {
      const cause = `DexScreener fetch failed: ${e instanceof Error ? e.message : String(e)}`
      return new PriceFetchError({ tokenAddress, cause, message: cause })
    },
  })
}

// --- D1 cache read/write ---

function readD1Price(
  db: D1Database,
  tokenAddress: string,
  chainId: number,
): Effect.Effect<Option.Option<PriceData>, never> {
  return Effect.tryPromise({
    try: async () => {
      const row = await db
        .prepare("SELECT price_usd, updated_at FROM price_cache WHERE token_address = ? AND chain_id = ?")
        .bind(tokenAddress, chainId)
        .first<{ price_usd: number; updated_at: number }>()
      if (!row || !isUsableUsdPrice(row.price_usd)) return Option.none<PriceData>()
      const rowUpdatedAtMs = row.updated_at > 1e12 ? row.updated_at : row.updated_at * 1000
      const age = Date.now() - rowUpdatedAtMs
      if (age > D1_FRESHNESS_MS) return Option.none<PriceData>()
      return Option.some({
        tokenAddress,
        priceUsd: row.price_usd,
        source: "d1-cache" as const,
        updatedAt: rowUpdatedAtMs,
      })
    },
    catch: (e) => e,
  }).pipe(Effect.catch(() => Effect.succeed(Option.none<PriceData>())))
}

/**
 * Batched D1 cache read: one `IN (...)` query for all cache misses instead of
 * one point lookup per token. Freshness rules mirror `readD1Price` exactly.
 */
function readD1PricesBatch(
  db: D1Database,
  tokenAddresses: readonly string[],
  chainId: number,
): Effect.Effect<Map<string, PriceData>, never> {
  if (tokenAddresses.length === 0) return Effect.succeed(new Map())
  const placeholders = tokenAddresses.map(() => "?").join(", ")
  return Effect.tryPromise({
    try: async () => {
      const res = await db
        .prepare(
          `SELECT token_address, price_usd, updated_at FROM price_cache WHERE chain_id = ? AND token_address IN (${placeholders})`,
        )
        .bind(chainId, ...tokenAddresses)
        .all<{ token_address: string; price_usd: number; updated_at: number }>()
      const out = new Map<string, PriceData>()
      const now = Date.now()
      for (const row of res.results) {
        const rowUpdatedAtMs = row.updated_at > 1e12 ? row.updated_at : row.updated_at * 1000
        if (now - rowUpdatedAtMs > D1_FRESHNESS_MS) continue
        if (!isUsableUsdPrice(row.price_usd)) continue
        out.set(row.token_address, {
          tokenAddress: row.token_address,
          priceUsd: row.price_usd,
          source: "d1-cache" as const,
          updatedAt: rowUpdatedAtMs,
        })
      }
      return out
    },
    catch: () => new Map<string, PriceData>(),
  }).pipe(Effect.catch(() => Effect.succeed(new Map<string, PriceData>()))) as Effect.Effect<
    Map<string, PriceData>,
    never
  >
}

function writeD1Price(db: D1Database, data: PriceData, chainId: number): Effect.Effect<void, never> {
  return Effect.tryPromise({
    try: async () => {
      const ts = Math.floor(data.updatedAt / 1000)
      await db
        .prepare(
          "INSERT INTO price_cache (token_address, chain_id, price_usd, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(token_address, chain_id) DO UPDATE SET price_usd = excluded.price_usd, updated_at = excluded.updated_at",
        )
        .bind(data.tokenAddress, chainId, data.priceUsd, ts)
        .run()
    },
    catch: (e) => e,
  }).pipe(Effect.ignore) // best-effort — don't fail the caller
}

// --- KV cache read/write ---

function readKvPrice(kv: KVNamespace, tokenAddress: string): Effect.Effect<Option.Option<PriceData>, never> {
  return Effect.tryPromise({
    try: async () => {
      const raw = await kv.get(`price:${tokenAddress}`)
      if (!raw) return Option.none<PriceData>()
      const entry = JSON.parse(raw) as { priceUsd: number; updatedAt: number }
      if (!isUsableUsdPrice(entry.priceUsd)) return Option.none<PriceData>()
      return Option.some({
        tokenAddress,
        priceUsd: entry.priceUsd,
        source: "kv-cache" as const,
        updatedAt: entry.updatedAt,
      })
    },
    catch: (e) => e,
  }).pipe(Effect.catch(() => Effect.succeed(Option.none<PriceData>())))
}

function writeKvPrice(kv: KVNamespace, data: PriceData, cacheKey = data.tokenAddress): Effect.Effect<void, never> {
  return Effect.tryPromise({
    try: async () => {
      await kv.put(`price:${cacheKey}`, JSON.stringify({ priceUsd: data.priceUsd, updatedAt: data.updatedAt }), {
        expirationTtl: KV_TTL_SECONDS,
      })
    },
    catch: (e) => e,
  }).pipe(Effect.ignore) // best-effort
}

// --- Core: fetch from external sources and persist ---

function fetchExternalPrice(
  kv: KVNamespace,
  db: D1Database,
  tokenAddress: string,
  chainId: number,
): Effect.Effect<PriceData, PriceFetchError> {
  // Try CoinGecko first, fall back to DexScreener
  return fetchFromCoinGecko(tokenAddress, chainId).pipe(
    Effect.catch(() => fetchFromDexScreener(tokenAddress, chainId)),
    Effect.tap((data) => writeD1Price(db, data, chainId)),
    Effect.tap((data) => writeKvPrice(kv, data, `${chainId}:${tokenAddress}`)),
  )
}

/**
 * Batched CoinGecko fetch: the simple/token_price endpoint accepts a
 * comma-separated `contract_addresses` list, so N tokens cost 1 HTTP call
 * instead of N. Returns lowercased-address → USD price for tokens with a
 * valid (> 0) price; tokens absent from the response stay unresolved.
 */
function fetchBatchFromCoinGecko(
  tokenAddresses: readonly string[],
  chainId: number,
): Effect.Effect<Map<string, number>, PriceFetchError> {
  const first = tokenAddresses[0] ?? ""
  return Effect.tryPromise({
    try: async () => {
      const platform = COINGECKO_PLATFORMS[chainId]
      if (!platform) throw new Error(`CoinGecko does not support chain ${chainId}`)
      const list = tokenAddresses.map((a) => a.toLowerCase()).join(",")
      const url = `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${list}&vs_currencies=usd&include_24hr_change=false`
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`)
      const data = (await res.json()) as Record<string, { usd?: number }>
      const out = new Map<string, number>()
      for (const [addr, entry] of Object.entries(data)) {
        const price = entry?.usd
        if (isUsableUsdPrice(price)) out.set(addr.toLowerCase(), price)
      }
      return out
    },
    catch: (e) => {
      const cause = `CoinGecko fetch failed: ${e instanceof Error ? e.message : String(e)}`
      return new PriceFetchError({ tokenAddress: first, cause, message: cause })
    },
  })
}

/**
 * External fetch for a batch: one CoinGecko batch call, then per-token
 * DexScreener only for tokens CoinGecko did not price (mirrors the
 * single-token CoinGecko→DexScreener fallback). Persists hits to D1+KV.
 * Resolves to the subset it could price; callers fail if any token remains.
 */
function fetchExternalPricesBatch(
  kv: KVNamespace,
  db: D1Database,
  tokenAddresses: readonly string[],
  chainId: number,
): Effect.Effect<Map<string, PriceData>> {
  return Effect.gen(function* () {
    const resolved = new Map<string, PriceData>()
    const byLower = new Map(tokenAddresses.map((a) => [a.toLowerCase(), a]))

    const cg = yield* fetchBatchFromCoinGecko(tokenAddresses, chainId).pipe(
      Effect.catch(() => Effect.succeed(new Map<string, number>())),
    )
    const fetchedAt = Date.now()
    for (const [lower, priceUsd] of cg) {
      const addr = byLower.get(lower)
      if (addr) resolved.set(addr, { tokenAddress: addr, priceUsd, source: "coingecko", updatedAt: fetchedAt })
    }

    const remaining = tokenAddresses.filter((a) => !resolved.has(a))
    if (remaining.length > 0) {
      const dexResults = yield* Effect.forEach(
        remaining,
        (addr) => Effect.result(fetchFromDexScreener(addr, chainId)),
        {
          concurrency: 10,
        },
      )
      remaining.forEach((addr, i) => {
        const r = dexResults[i]
        if (r && r._tag === "Success") resolved.set(addr, r.success)
      })
    }

    const fresh = [...resolved.values()]
    yield* Effect.forEach(fresh, (data) => writeD1Price(db, data, chainId), { concurrency: 25, discard: true })
    yield* Effect.forEach(fresh, (data) => writeKvPrice(kv, data, `${chainId}:${data.tokenAddress}`), {
      concurrency: 25,
      discard: true,
    })
    return resolved
  })
}

// --- Live implementation ---

const makePriceService = (deps: PriceServiceDeps): PriceService => {
  const { kv, db } = deps

  return {
    getPrice: (tokenAddress: string, chainId: number): Effect.Effect<PriceData, PriceFetchError> =>
      Effect.gen(function* () {
        // 1. Check KV cache (60s TTL)
        const kvHit = yield* readKvPrice(kv, `${chainId}:${tokenAddress}`)
        if (Option.isSome(kvHit)) return kvHit.value

        // 2. Check D1 cache (5min freshness)
        const d1Hit = yield* readD1Price(db, tokenAddress, chainId)
        if (Option.isSome(d1Hit)) {
          // Backfill KV for next time
          yield* writeKvPrice(kv, d1Hit.value, `${chainId}:${tokenAddress}`)
          return d1Hit.value
        }

        // 3. Fetch from external sources
        return yield* fetchExternalPrice(kv, db, tokenAddress, chainId)
      }),

    getPrices: (tokenAddresses: string[], chainId: number): Effect.Effect<PriceData[], PriceFetchError> =>
      Effect.gen(function* () {
        if (tokenAddresses.length === 0) return []
        // Dedupe for the lookups; output still preserves input order and duplicates.
        const unique = [...new Set(tokenAddresses)]
        const resolved = new Map<string, PriceData>()

        // 1. KV (parallel — KV has no multi-get) for every unique token.
        const kvHits = yield* Effect.forEach(unique, (addr) => readKvPrice(kv, `${chainId}:${addr}`), {
          concurrency: 25,
        })
        unique.forEach((addr, i) => {
          const hit = kvHits[i]
          if (hit && Option.isSome(hit)) resolved.set(addr, hit.value)
        })

        // 2. One batched D1 query for all KV misses (was: one point lookup per token).
        let missing = unique.filter((a) => !resolved.has(a))
        if (missing.length > 0) {
          const d1Hits = yield* readD1PricesBatch(db, missing, chainId)
          for (const [addr, data] of d1Hits) resolved.set(addr, data)
          // Backfill KV for the D1 hits.
          yield* Effect.forEach(
            [...d1Hits.values()],
            (data) => writeKvPrice(kv, data, `${chainId}:${data.tokenAddress}`),
            {
              concurrency: 25,
              discard: true,
            },
          )
          missing = unique.filter((a) => !resolved.has(a))
        }

        // 3. External: one batched CoinGecko call (+ DexScreener leftovers).
        if (missing.length > 0) {
          const external = yield* fetchExternalPricesBatch(kv, db, missing, chainId)
          for (const [addr, data] of external) resolved.set(addr, data)
          const unresolved = unique.find((a) => !resolved.has(a))
          if (unresolved !== undefined) {
            return yield* Effect.fail(
              new PriceFetchError({
                tokenAddress: unresolved,
                cause: `No price available for ${unresolved} on chain ${chainId}`,
                message: `No price available for ${unresolved} on chain ${chainId}`,
              }),
            )
          }
        }

        return tokenAddresses.map((addr) => resolved.get(addr) as PriceData)
      }),

    refreshPrice: (tokenAddress: string, chainId: number): Effect.Effect<PriceData, PriceFetchError> =>
      // Bypass all caches — force fresh fetch
      fetchExternalPrice(kv, db, tokenAddress, chainId),
  }
}

// --- Live layer ---

export const PriceServiceLive = Layer.effect(
  PriceService,
  Effect.gen(function* () {
    const deps = yield* PriceServiceDeps
    return makePriceService(deps)
  }),
)

/**
 * AetherDEX KV cache service
 * Hot caching layer for prices, SIWE nonces, and session data
 * Uses KV's built-in TTL via expirationTtl
 */

import { Context, Effect, Layer, Option } from "effect"

export interface PriceEntry {
  tokenAddress: string
  priceUsd: number
  updatedAt: number
}

export interface SiweNonceEntry {
  nonce: string
  issuedAt: number
  expiresAt: number
}

export interface SessionEntry {
  userAddress: string
  issuedAt: number
  expiresAt: number
  /** Optional chain ID the session is bound to */
  chainId?: number
}

const KEY_PREFIXES = {
  price: "price:",
  siweNonce: "siwe-nonce:",
  session: "session:",
} as const

/**
 * Parse a KV value defensively: a corrupt/truncated/old-schema entry must
 * degrade the cache read to `none`, never throw out of the Effect runtime.
 */
function parseEntry<T>(raw: string): Option.Option<T> {
  try {
    return Option.some(JSON.parse(raw) as T)
  } catch {
    return Option.none()
  }
}

/**
 * KV Cache Service — typed wrapper around KVNamespace
 */
export class KVCacheService extends Context.Service<KVCacheService>()("@aetherdex/KVCacheService", {
  make: Effect.succeed({
    /* ============ PRICES ============ */

    /**
     * Cache a price entry with TTL (default 60s)
     */
    putPrice: (kv: KVNamespace, entry: PriceEntry, ttlSeconds = 60) =>
      Effect.tryPromise({
        try: () =>
          kv.put(`${KEY_PREFIXES.price}${entry.tokenAddress}`, JSON.stringify(entry), {
            expirationTtl: ttlSeconds,
          }),
        catch: (e) => new Error(`KV put price failed: ${String(e)}`),
      }).pipe(Effect.asVoid),

    /**
     * Get a cached price
     */
    getPrice: (kv: KVNamespace, tokenAddress: string) =>
      Effect.gen(function* () {
        const raw = yield* Effect.tryPromise({
          try: () => kv.get(`${KEY_PREFIXES.price}${tokenAddress}`),
          catch: (e) => new Error(`KV get price failed: ${String(e)}`),
        })
        if (!raw) return Option.none<PriceEntry>()
        return parseEntry<PriceEntry>(raw)
      }),

    /**
     * Get multiple cached prices at once. Fetches run concurrently (KV gets
     * are independent round trips; sequential awaiting made a 100-token
     * read cost 100x one get's latency) and duplicate addresses are fetched
     * once.
     */
    getPrices: (kv: KVNamespace, tokenAddresses: string[]) =>
      Effect.gen(function* () {
        const unique = [...new Set(tokenAddresses)]
        const entries = yield* Effect.forEach(
          unique,
          (addr) =>
            Effect.gen(function* () {
              const raw = yield* Effect.tryPromise({
                try: () => kv.get(`${KEY_PREFIXES.price}${addr}`),
                catch: (e) => new Error(`KV get price failed: ${String(e)}`),
              })
              if (!raw) return null
              const parsed = parseEntry<PriceEntry>(raw)
              return Option.isSome(parsed) ? ([addr, parsed.value] as const) : null
            }),
          { concurrency: "unbounded" },
        )
        const result: Record<string, PriceEntry> = {}
        for (const entry of entries) {
          if (entry) result[entry[0]] = entry[1]
        }
        return result
      }),

    /* ============ SIWE NONCES ============ */

    /**
     * Store a SIWE nonce (5-minute TTL by default)
     */
    putSiweNonce: (kv: KVNamespace, entry: SiweNonceEntry, ttlSeconds = 300) =>
      Effect.tryPromise({
        try: () =>
          kv.put(`${KEY_PREFIXES.siweNonce}${entry.nonce}`, JSON.stringify(entry), {
            expirationTtl: ttlSeconds,
          }),
        catch: (e) => new Error(`KV put nonce failed: ${String(e)}`),
      }).pipe(Effect.asVoid),

    /**
     * Get a SIWE nonce (returns None if not found or expired)
     */
    getSiweNonce: (kv: KVNamespace, nonce: string) =>
      Effect.gen(function* () {
        const raw = yield* Effect.tryPromise({
          try: () => kv.get(`${KEY_PREFIXES.siweNonce}${nonce}`),
          catch: (e) => new Error(`KV get nonce failed: ${String(e)}`),
        })
        if (!raw) return Option.none<SiweNonceEntry>()
        return parseEntry<SiweNonceEntry>(raw)
      }),

    /**
     * Delete a SIWE nonce (consume it — single-use)
     */
    deleteSiweNonce: (kv: KVNamespace, nonce: string) =>
      Effect.tryPromise({
        try: () => kv.delete(`${KEY_PREFIXES.siweNonce}${nonce}`),
        catch: (e) => new Error(`KV delete nonce failed: ${String(e)}`),
      }).pipe(Effect.asVoid),

    /* ============ SESSIONS ============ */

    /**
     * Store a user session (24-hour TTL by default)
     */
    putSession: (kv: KVNamespace, token: string, entry: SessionEntry, ttlSeconds = 86_400) =>
      Effect.tryPromise({
        try: () =>
          kv.put(`${KEY_PREFIXES.session}${token}`, JSON.stringify(entry), {
            expirationTtl: ttlSeconds,
          }),
        catch: (e) => new Error(`KV put session failed: ${String(e)}`),
      }).pipe(Effect.asVoid),

    /**
     * Get a session by token
     */
    getSession: (kv: KVNamespace, token: string) =>
      Effect.gen(function* () {
        const raw = yield* Effect.tryPromise({
          try: () => kv.get(`${KEY_PREFIXES.session}${token}`),
          catch: (e) => new Error(`KV get session failed: ${String(e)}`),
        })
        if (!raw) return Option.none<SessionEntry>()
        return parseEntry<SessionEntry>(raw)
      }),

    /**
     * Delete a session (logout)
     */
    deleteSession: (kv: KVNamespace, token: string) =>
      Effect.tryPromise({
        try: () => kv.delete(`${KEY_PREFIXES.session}${token}`),
        catch: (e) => new Error(`KV delete session failed: ${String(e)}`),
      }).pipe(Effect.asVoid),
  }),
}) {
  static readonly layer = Layer.effect(this, this.make)
}

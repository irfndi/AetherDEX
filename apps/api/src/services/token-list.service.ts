/**
 * AetherDEX Token List Service — Phase 0 G4
 *
 * Serves the canonical Uniswap default token list (fetched + validated:
 * schema + EIP-55 checksums + chainId filter). The D1 `tokens` table is used
 * strictly as a write-through CACHE of that list (fallback when the upstream
 * fetch fails) — never a separately curated source. Two narrow exceptions,
 * both case-insensitive and deduped: D1-only `source = 'token-list'` rows
 * (demo-seeded tokens the canonical list does not carry, e.g. Sepolia USDC)
 * merge into list reads and answer single-token lookups the canonical list
 * misses. D1 stores addresses lowercase; responses are checksummed.
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { getAddress } from "viem"
import { rowToToken } from "../db/schema"
import { TokenListValidationError, type ValidatedToken, validateTokenList } from "../lib/token-list"
import type { TokenInfo } from "./token.service"

// --- Errors ---

export class TokenListFetchError {
  readonly _tag = "TokenListFetchError"
  constructor(readonly cause: string) {}
}

export class TokenListError {
  readonly _tag = "TokenListError"
  constructor(readonly cause: string) {}
}

// --- Fetcher (HTTP abstracted so tests inject a fixed document) ---

export interface TokenListFetcher {
  readonly fetchList: () => Effect.Effect<unknown, TokenListFetchError>
}

export const TokenListFetcher = Context.Service<TokenListFetcher>("@aetherdex/TokenListFetcher")

export const makeTokenListFetcherLayer = (url: string): Layer.Layer<TokenListFetcher> =>
  Layer.succeed(TokenListFetcher, {
    fetchList: () =>
      Effect.tryPromise({
        try: async () => {
          const res = await fetch(url, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(15_000),
          })
          if (!res.ok) throw new Error(`Token list HTTP ${res.status}`)
          return (await res.json()) as unknown
        },
        catch: (e) => new TokenListFetchError(e instanceof Error ? e.message : String(e)),
      }),
  })

// --- Dependencies ---

export interface TokenListServiceDeps {
  readonly kv: KVNamespace
  readonly chainId: number
  /** KV cache TTL for the validated list (seconds). */
  readonly cacheTtlSeconds: number
}

export const TokenListServiceDeps = Context.Service<TokenListServiceDeps>("@aetherdex/TokenListServiceDeps")

// --- Service interface ---

export interface TokenSearchOptions {
  readonly query?: string
  readonly verified?: boolean
  readonly limit?: number
}

export interface TokenListService {
  readonly listTokens: (options?: TokenSearchOptions) => Effect.Effect<TokenInfo[], TokenListError>
  readonly getToken: (address: string) => Effect.Effect<TokenInfo | null, TokenListError>
  /** Re-fetch the default list, validate, and refresh the KV + D1 caches. */
  readonly refresh: () => Effect.Effect<TokenInfo[], TokenListError>
}

export const TokenListService = Context.Service<TokenListService>("@aetherdex/TokenListService")

// --- Helpers ---

const kvKey = (chainId: number) => `token-list:v1:chain:${chainId}`

/** KV cache payload: tokens + the single refresh-time stamp reused by every cached read. */
interface TokenListCachePayload {
  readonly asOf: number
  readonly tokens: readonly ValidatedToken[]
}

// D1 stores token addresses lowercase (canonical form — see token.service);
// API responses carry the EIP-55 checksum. Normalize D1-sourced rows on read
// and dedupe by lowercase address so a D1 holding case-variant duplicate rows
// (the (chain_id, address) key is case-sensitive) still serves each token once.
const toChecksummedAddress = (address: string): string => {
  try {
    return getAddress(address)
  } catch {
    return address
  }
}

const normalizeToken = (token: TokenInfo): TokenInfo => ({ ...token, address: toChecksummedAddress(token.address) })

const dedupeTokensByAddress = (tokens: readonly TokenInfo[]): TokenInfo[] => {
  const seen = new Set<string>()
  const out: TokenInfo[] = []
  for (const token of tokens) {
    const key = token.address.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(token)
  }
  return out
}

/** Row cap of the D1 fallback read — the merge probe is only complete at or below it. */
const D1_FALLBACK_CAP = 500

function toTokenInfo(token: ValidatedToken, chainId: number, asOf: number): TokenInfo {
  return {
    chainId,
    address: token.address,
    symbol: token.symbol,
    name: token.name,
    decimals: token.decimals,
    logoUrl: token.logoURI,
    isVerified: true,
    isNative: false,
    totalSupply: null,
    createdAt: asOf,
    updatedAt: asOf,
  }
}

/**
 * Pre-indexed view of a token list: search fields lowercased once, plus a
 * by-address map. Route layers are rebuilt per request, so this index lives
 * at module level keyed by the exact KV payload string — a hit skips the
 * JSON.parse + per-token mapping + per-token lowercase allocations that a
 * 3k-token list otherwise pays on every single read.
 */
interface IndexedTokens {
  readonly tokens: readonly TokenInfo[]
  readonly searchSymbol: readonly string[]
  readonly searchName: readonly string[]
  readonly searchAddress: readonly string[]
  readonly byAddress: ReadonlyMap<string, TokenInfo>
}

function indexTokens(tokens: readonly TokenInfo[]): IndexedTokens {
  const searchSymbol: string[] = new Array(tokens.length)
  const searchName: string[] = new Array(tokens.length)
  const searchAddress: string[] = new Array(tokens.length)
  const byAddress = new Map<string, TokenInfo>()
  tokens.forEach((token, i) => {
    searchSymbol[i] = token.symbol.toLowerCase()
    searchName[i] = token.name.toLowerCase()
    searchAddress[i] = token.address.toLowerCase()
    byAddress.set(searchAddress[i] as string, token)
  })
  return { tokens, searchSymbol, searchName, searchAddress, byAddress }
}

const indexedByChain = new Map<number, { readonly raw: string; readonly indexed: IndexedTokens }>()

function memoizeIndexed(chainId: number, raw: string, indexed: IndexedTokens): IndexedTokens {
  indexedByChain.set(chainId, { raw, indexed })
  return indexed
}

// --- Implementation ---

const makeTokenListService = Effect.gen(function* () {
  const deps = yield* TokenListServiceDeps
  const fetcher = yield* TokenListFetcher
  const sql = yield* SqlClient.SqlClient

  const readCache = (): Effect.Effect<IndexedTokens | null, TokenListError> =>
    Effect.tryPromise({
      try: async () => {
        const raw = await deps.kv.get(kvKey(deps.chainId))
        if (!raw) return null
        // Same payload as last parse → reuse the index (no re-parse / re-lowercase).
        const memo = indexedByChain.get(deps.chainId)
        if (memo && memo.raw === raw) return memo.indexed
        const parsed = JSON.parse(raw) as TokenListCachePayload
        // Accept only the versioned envelope; legacy/foreign payloads are treated as a miss.
        if (!parsed || typeof parsed.asOf !== "number" || !Array.isArray(parsed.tokens)) return null
        const indexed = indexTokens(parsed.tokens.map((t) => toTokenInfo(t, deps.chainId, parsed.asOf)))
        return memoizeIndexed(deps.chainId, raw, indexed)
      },
      catch: (e) => new TokenListError(`KV cache read failed: ${String(e)}`),
    })

  const writeThroughD1 = (tokens: readonly ValidatedToken[], asOf: number): Effect.Effect<void, never> =>
    Effect.forEach(
      tokens,
      (token) =>
        // Chain-scoped: tokens are keyed by (chain_id, address) — the same address on two
        // chains is two different tokens and must not overwrite each other's cache rows.
        // Stored LOWERCASE (canonical D1 form): pools/price_cache and the exact
        // pool<->token joins are lowercase, and a checksummed insert beside a
        // seeded lowercase row would duplicate it under the case-sensitive key.
        // Reads normalize back to EIP-55 (see normalizeToken).
        sql`
          INSERT INTO tokens (chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at, source)
          VALUES (${deps.chainId}, ${token.address.toLowerCase()}, ${token.symbol}, ${token.name}, ${token.decimals}, ${token.logoURI}, 1, 0, NULL, ${asOf}, ${asOf}, 'token-list')
          ON CONFLICT(chain_id, address) DO UPDATE SET
            symbol = excluded.symbol,
            name = excluded.name,
            decimals = excluded.decimals,
            logo_url = excluded.logo_url,
            is_verified = 1,
            source = excluded.source,
            updated_at = excluded.updated_at
        `,
      { concurrency: 20 },
    ).pipe(
      Effect.asVoid,
      Effect.catch(() => Effect.void),
    )

  const refreshIndexed = (): Effect.Effect<IndexedTokens, TokenListError> =>
    Effect.gen(function* () {
      const doc = yield* fetcher
        .fetchList()
        .pipe(Effect.mapError((e) => new TokenListError(`Token list fetch failed: ${e.cause}`)))

      let tokens: readonly ValidatedToken[]
      try {
        tokens = validateTokenList(doc, deps.chainId)
      } catch (e) {
        const message = e instanceof TokenListValidationError ? e.message : String(e)
        return yield* Effect.fail(new TokenListError(`Token list validation failed: ${message}`))
      }

      // Stamp the refresh time ONCE: every cached read reuses it, so responses report when
      // the list was actually cached/refreshed — never a fabricated per-request Date.now().
      const asOf = Date.now()
      const raw = JSON.stringify({ asOf, tokens } satisfies TokenListCachePayload)

      yield* Effect.tryPromise({
        try: () =>
          deps.kv.put(kvKey(deps.chainId), raw, {
            expirationTtl: deps.cacheTtlSeconds,
          }),
        catch: () => undefined,
      }).pipe(Effect.catch(() => Effect.void))

      yield* writeThroughD1(tokens, asOf)

      // Seed the memo with the exact payload just written so the next read is a hit.
      return memoizeIndexed(deps.chainId, raw, indexTokens(tokens.map((t) => toTokenInfo(t, deps.chainId, asOf))))
    })

  const refresh = (): Effect.Effect<TokenInfo[], TokenListError> =>
    Effect.gen(function* () {
      const indexed = yield* refreshIndexed()
      return [...indexed.tokens]
    })

  const readD1Cache = (): Effect.Effect<TokenInfo[], never> =>
    // Chain-scoped, source-scoped read: only canonical-list rows (written by
    // writeThroughD1 with source = 'token-list') may serve as fallback content —
    // never user-curated rows upserted via token.service.
    sql`
      SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
      WHERE source = 'token-list' AND is_verified = 1 AND chain_id = ${deps.chainId}
      ORDER BY symbol ASC
      LIMIT 500
    `
      .pipe(
        Effect.map((rows) =>
          dedupeTokensByAddress(rows.map((r) => normalizeToken(rowToToken(r as Record<string, unknown>)))),
        ),
      )
      .pipe(Effect.catch(() => Effect.succeed([] as TokenInfo[])))

  /** Uncapped fallback read of one canonical token by address, for getToken. */
  const readD1Token = (address: string): Effect.Effect<TokenInfo | null, TokenListError> =>
    Effect.gen(function* () {
      const rows = (yield* sql`
        SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
        WHERE source = 'token-list' AND is_verified = 1 AND chain_id = ${deps.chainId} AND LOWER(address) = LOWER(${address})
      `) as unknown as readonly Record<string, unknown>[]
      if (rows.length === 0) return null
      return normalizeToken(rowToToken(rows[0] as Record<string, unknown>))
    }).pipe(Effect.mapError((e) => new TokenListError(`Token list unavailable: ${String(e)}`)))

  const applyOptions = (indexed: IndexedTokens, options?: TokenSearchOptions): TokenInfo[] => {
    // Defensive: a non-finite limit (e.g. NaN from a bad caller) or a negative one must
    // fall back to the default — NaN slices to an empty set (slice(0, NaN) → slice(0, 0))
    // and a negative value silently drops trailing entries (slice(0, -n)).
    const rawLimit = options?.limit
    const limit = Math.min(rawLimit === undefined || !Number.isFinite(rawLimit) || rawLimit < 0 ? 100 : rawLimit, 500)
    const query = options?.query
    if (!query) return indexed.tokens.slice(0, limit)
    const q = query.toLowerCase()
    const out: TokenInfo[] = []
    // Pre-lowercased index: per request this is one lowercase of the query, not 3 per token.
    for (let i = 0; i < indexed.tokens.length && out.length < limit; i++) {
      if (
        (indexed.searchSymbol[i] as string).includes(q) ||
        (indexed.searchName[i] as string).includes(q) ||
        indexed.searchAddress[i] === q
      ) {
        out.push(indexed.tokens[i] as TokenInfo)
      }
    }
    return out
  }

  /** KV cache → fresh fetch (re-caching) → D1 cache; fail only if all miss. */
  const resolveTokens = (): Effect.Effect<IndexedTokens, TokenListError> =>
    Effect.gen(function* () {
      // A cache read failure is a cache miss, not a hard failure.
      const cached = yield* readCache().pipe(Effect.catch(() => Effect.succeed(null)))
      if (cached) return cached

      return yield* refreshIndexed().pipe(
        Effect.catch((fetchErr) =>
          Effect.gen(function* () {
            const d1Cache = yield* readD1Cache()
            if (d1Cache.length > 0) return indexTokens(d1Cache)
            return yield* Effect.fail(new TokenListError(`Token list unavailable: ${fetchErr.cause}`))
          }),
        ),
      )
    })

  const listTokens = (options?: TokenSearchOptions): Effect.Effect<TokenInfo[], TokenListError> =>
    Effect.gen(function* () {
      const indexed = yield* resolveTokens()
      // Merge D1-only token-list rows (e.g. demo-seeded Sepolia USDC, which the
      // canonical Uniswap list does not carry) so they list exactly once beside
      // the canonical entries — deduped case-insensitively, canonical wins.
      // Only when the canonical set fits the D1 fallback cap: above it the
      // capped probe cannot represent the extras reliably, and the canonical
      // list (mainnet-scale) is served as-is without a per-request D1 probe.
      if (indexed.tokens.length > D1_FALLBACK_CAP) return applyOptions(indexed, options)
      const d1Tokens = yield* readD1Cache()
      if (d1Tokens.length === 0) return applyOptions(indexed, options)
      const extras = d1Tokens.filter((token) => !indexed.byAddress.has(token.address.toLowerCase()))
      if (extras.length === 0) return applyOptions(indexed, options)
      return applyOptions(indexTokens(dedupeTokensByAddress([...indexed.tokens, ...extras])), options)
    })

  const getToken = (address: string): Effect.Effect<TokenInfo | null, TokenListError> =>
    Effect.gen(function* () {
      // KV has the complete canonical list, but it is NOT the whole token
      // universe: D1-only rows (demo-seeded tokens such as Sepolia USDC, absent
      // from the canonical list) must still resolve. On a canonical miss, probe
      // D1 case-insensitively; a probe failure only means "no D1 row" here
      // because the canonical list itself answered fine.
      const cached = yield* readCache().pipe(Effect.catch(() => Effect.succeed(null)))
      if (cached) {
        const hit = cached.byAddress.get(address.toLowerCase())
        if (hit) return hit
        return yield* readD1Token(address).pipe(Effect.catch(() => Effect.succeed(null)))
      }
      // KV miss: refresh (fetch + re-cache). On fetch failure fall back to an
      // uncapped direct D1 lookup by address, so a canonical token beyond the
      // listTokens 500-row cap still resolves (and a D1 failure still surfaces
      // as TokenListError — there is no other source left).
      const indexed = yield* refreshIndexed().pipe(
        Effect.catch(() => readD1Token(address).pipe(Effect.map((t) => indexTokens(t ? [t] : [])))),
      )
      const hit = indexed.byAddress.get(address.toLowerCase())
      if (hit) return hit
      // Fetch succeeded but the token is D1-only (seeded): probe D1 as above.
      return yield* readD1Token(address).pipe(Effect.catch(() => Effect.succeed(null)))
    })

  return { listTokens, getToken, refresh }
})

export const TokenListServiceLive = Layer.effect(TokenListService, makeTokenListService)

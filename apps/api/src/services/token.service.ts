/**
 * AetherDEX Token Service
 * Tracks ERC20 tokens, metadata, verification status
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { getAddress } from "viem"
import { rowToToken } from "../db/schema"

// --- Types ---

export interface TokenInfo {
  chainId: number
  address: string
  symbol: string
  name: string
  decimals: number
  logoUrl: string | null
  isVerified: boolean
  isNative: boolean
  totalSupply: string | null
  createdAt: number
  updatedAt: number
}

export interface TokenSearchOptions {
  query?: string
  verified?: boolean
  limit?: number
}

// --- Errors ---

/** Raised when a token list read from D1 fails, so HTTP callers return 500 instead of 200 `[]`. */
export class TokenListError {
  readonly _tag = "TokenListError"
  constructor(readonly cause: string) {}
}

/** Raised when a single-token read from D1 fails, so HTTP callers return 500 instead of 404 for a valid address. */
export class TokenReadError {
  readonly _tag = "TokenReadError"
  constructor(readonly cause: string) {}
}

/** Raised when a token write to D1 fails, so HTTP callers return 500 instead of a silent success. */
export class TokenWriteError {
  readonly _tag = "TokenWriteError"
  constructor(readonly cause: string) {}
}

// --- Service interface ---

export interface TokenService {
  readonly getToken: (address: string) => Effect.Effect<TokenInfo | null, TokenReadError>
  readonly listTokens: (options?: TokenSearchOptions) => Effect.Effect<TokenInfo[], TokenListError>
  readonly searchTokens: (query: string) => Effect.Effect<TokenInfo[], TokenListError>
  readonly getVerifiedTokens: () => Effect.Effect<TokenInfo[], TokenListError>
  readonly upsertToken: (token: Omit<TokenInfo, "createdAt" | "updatedAt">) => Effect.Effect<void, TokenWriteError>
}

// --- Tag ---

export const TokenService = Context.Service<TokenService>("@aetherdex/TokenService")

// --- Dependencies ---

/** The current chain: every tokens-table read must be scoped to it (tokens are keyed by (chain_id, address)). */
export interface TokenServiceDeps {
  readonly chainId: number
}

export const TokenServiceDeps = Context.Service<TokenServiceDeps>("@aetherdex/TokenServiceDeps")

// --- Address casing ---
// D1 stores token addresses in ONE canonical form: lowercase (the form pools,
// price_cache, and the exact pool<->token joins use). Reads normalize back to
// the EIP-55 checksum the API has always returned, and lists dedupe by
// lowercase address so a D1 polluted with case-variant duplicate rows (the
// (chain_id, address) key is case-sensitive) still serves each token once.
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

// --- D1-backed implementation ---

const makeTokenService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const deps = yield* TokenServiceDeps

  const getToken = (address: string): Effect.Effect<TokenInfo | null, TokenReadError, never> =>
    Effect.gen(function* () {
      // Fast path: exact equality against the stored spellings hits the
      // (chain_id, address) unique index. Rows are stored lowercase
      // (canonical form), but pre-existing rows may carry the as-supplied or
      // checksummed spelling, so try all three spellings first and fall back
      // to the case-insensitive probe (idx_tokens_lower_address) on a miss.
      let checksummed: string | null = null
      try {
        checksummed = getAddress(address)
      } catch {
        checksummed = null
      }
      const exactRows = (checksummed
        ? yield* sql`SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens WHERE chain_id = ${deps.chainId} AND (address = ${address} OR address = ${checksummed} OR address = ${address.toLowerCase()})`
        : yield* sql`SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens WHERE chain_id = ${deps.chainId} AND address = ${address}`) as unknown as readonly Record<
        string,
        unknown
      >[]
      if (exactRows.length > 0) return normalizeToken(rowToToken(exactRows[0] as Record<string, unknown>))

      const rows =
        (yield* sql`SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens WHERE LOWER(address) = LOWER(${address}) AND chain_id = ${deps.chainId}`) as unknown as readonly Record<
          string,
          unknown
        >[]
      if (rows.length === 0) return null
      return normalizeToken(rowToToken(rows[0] as Record<string, unknown>))
    }).pipe(Effect.catch((error) => Effect.fail(new TokenReadError(String(error)))))

  const listTokens = (options?: TokenSearchOptions): Effect.Effect<TokenInfo[], TokenListError, never> =>
    Effect.gen(function* () {
      // Defensive: a non-finite limit (e.g. NaN from a malformed query param) or a
      // negative one must fall back to the default — SQLite treats a negative LIMIT
      // as "no limit", and LIMIT NaN errors. Mirrors applyOptions in token-list.service.
      const rawLimit = options?.limit
      const limit = Math.min(rawLimit === undefined || !Number.isFinite(rawLimit) || rawLimit < 0 ? 100 : rawLimit, 500)
      const verified = options?.verified
      const search = options?.query

      let rows: readonly Record<string, unknown>[] = []

      if (verified === true && search && search.length >= 2) {
        const searchPattern = `%${search.toLowerCase()}%`
        rows = (yield* sql`
          SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
          WHERE chain_id = ${deps.chainId} AND is_verified = 1 AND (LOWER(symbol) LIKE ${searchPattern} OR LOWER(name) LIKE ${searchPattern})
          ORDER BY symbol ASC
          LIMIT ${limit}
        `) as unknown as readonly Record<string, unknown>[]
      } else if (verified === true) {
        rows = (yield* sql`
          SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
          WHERE chain_id = ${deps.chainId} AND is_verified = 1
          ORDER BY symbol ASC
          LIMIT ${limit}
        `) as unknown as readonly Record<string, unknown>[]
      } else if (search && search.length >= 2) {
        const searchPattern = `%${search.toLowerCase()}%`
        rows = (yield* sql`
          SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
          WHERE chain_id = ${deps.chainId} AND (LOWER(symbol) LIKE ${searchPattern} OR LOWER(name) LIKE ${searchPattern})
          ORDER BY is_verified DESC, symbol ASC
          LIMIT ${limit}
        `) as unknown as readonly Record<string, unknown>[]
      } else {
        rows = (yield* sql`
          SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
          WHERE chain_id = ${deps.chainId}
          ORDER BY is_verified DESC, symbol ASC
          LIMIT ${limit}
        `) as unknown as readonly Record<string, unknown>[]
      }

      return dedupeTokensByAddress(rows.map((r: Record<string, unknown>) => normalizeToken(rowToToken(r))))
    }).pipe(Effect.catch((error) => Effect.fail(new TokenListError(String(error)))))

  const searchTokens = (query: string): Effect.Effect<TokenInfo[], TokenListError, never> =>
    Effect.gen(function* () {
      if (query.length < 2) return []
      const searchPattern = `%${query.toLowerCase()}%`
      const rows = (yield* sql`
        SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
        WHERE chain_id = ${deps.chainId} AND (LOWER(symbol) LIKE ${searchPattern} OR LOWER(name) LIKE ${searchPattern})
        ORDER BY is_verified DESC, symbol ASC
        LIMIT 50
      `) as unknown as readonly Record<string, unknown>[]
      return dedupeTokensByAddress(rows.map((r: Record<string, unknown>) => normalizeToken(rowToToken(r))))
    }).pipe(Effect.catch((error) => Effect.fail(new TokenListError(String(error)))))

  const getVerifiedTokens = (): Effect.Effect<TokenInfo[], TokenListError, never> =>
    Effect.gen(function* () {
      const rows = (yield* sql`
        SELECT chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at FROM tokens
        WHERE chain_id = ${deps.chainId} AND is_verified = 1
        ORDER BY symbol ASC
        LIMIT 100
      `) as unknown as readonly Record<string, unknown>[]
      return dedupeTokensByAddress(rows.map((r: Record<string, unknown>) => normalizeToken(rowToToken(r))))
    }).pipe(Effect.catch((error) => Effect.fail(new TokenListError(String(error)))))

  const upsertToken = (
    token: Omit<TokenInfo, "createdAt" | "updatedAt">,
  ): Effect.Effect<void, TokenWriteError, never> =>
    Effect.gen(function* () {
      // Store the lowercase canonical form and remove any case-variant row
      // first — the (chain_id, address) key is case-sensitive, so upserting a
      // checksummed spelling beside a stored lowercase one would duplicate.
      const canonical = token.address.toLowerCase()
      yield* sql`DELETE FROM tokens WHERE chain_id = ${token.chainId} AND LOWER(address) = LOWER(${canonical}) AND address <> ${canonical}`
      yield* sql`
        INSERT INTO tokens (chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, created_at, updated_at)
        VALUES (${token.chainId}, ${canonical}, ${token.symbol}, ${token.name}, ${token.decimals}, ${token.logoUrl}, ${token.isVerified ? 1 : 0}, ${token.isNative ? 1 : 0}, ${token.totalSupply}, ${Date.now()}, ${Date.now()})
        ON CONFLICT(chain_id, address) DO UPDATE SET
          symbol = excluded.symbol,
          name = excluded.name,
          decimals = excluded.decimals,
          logo_url = excluded.logo_url,
          is_verified = excluded.is_verified,
          is_native = excluded.is_native,
          total_supply = excluded.total_supply,
          updated_at = excluded.updated_at
      `
    }).pipe(Effect.mapError((error) => new TokenWriteError(String(error))))

  return {
    getToken,
    listTokens,
    searchTokens,
    getVerifiedTokens,
    upsertToken,
  }
})

// --- Live layer (requires SqlClient.SqlClient from D1) ---

export const TokenServiceLive = Layer.effect(TokenService, makeTokenService)

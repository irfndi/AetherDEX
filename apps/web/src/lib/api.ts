import {
  type PoolListResponse,
  PoolListResponseSchema,
  type TokenListResponse,
  TokenListResponseSchema,
  type TokenResponse,
  TokenResponseSchema,
} from "@aetherdex/shared"
import { Effect, Schema } from "effect"

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1"

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/**
 * Abort errors keep their identity: TanStack Query treats a rejected
 * AbortError from a cancelled queryFn as cancellation, not a failure to
 * surface (and retry). Everything else is wrapped with the call-site label.
 */
function fetchError(label: string, cause: unknown): Error | DOMException {
  if (cause instanceof DOMException && cause.name === "AbortError") return cause
  if (cause instanceof Error && cause.name === "AbortError") return cause
  return new Error(`${label}: ${String(cause)}`)
}

export interface ListPoolsOptions {
  sortBy?: "tvl" | "volume" | "fees" | "created"
  sortDirection?: "asc" | "desc"
  filterToken?: string | undefined
  signal?: AbortSignal | undefined
}

export function listPools(limit = 50, offset = 0, options: ListPoolsOptions = {}) {
  return Effect.gen(function* () {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      sortBy: options.sortBy ?? "tvl",
      sortDirection: options.sortDirection ?? "desc",
    })
    if (options.filterToken) {
      params.set("filterToken", options.filterToken)
    }
    const res = yield* Effect.tryPromise({
      try: () => fetch(`${API_URL}/pools?${params.toString()}`, { signal: options.signal ?? null }),
      catch: (e) => fetchError("Pools fetch failed", e),
    })
    if (!res.ok) {
      return yield* Effect.fail(new Error(`Pools fetch failed: HTTP ${res.status}`))
    }
    const json: unknown = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (e) => fetchError("Pools parse failed", e),
    })
    return yield* Schema.decodeUnknownEffect(PoolListResponseSchema)(json)
  })
}

export type { PoolListResponse }

export interface FetchTokensOptions {
  query?: string
  limit?: number
  signal?: AbortSignal | undefined
}

/**
 * Tokens from the canonical Uniswap default token list (server-validated:
 * schema + EIP-55 checksums + chainId filter). No custom lists.
 */
export function fetchTokens(options: FetchTokensOptions = {}) {
  return Effect.gen(function* () {
    const params = new URLSearchParams({ limit: String(options.limit ?? 100) })
    if (options.query) {
      params.set("search", options.query)
    }
    const res = yield* Effect.tryPromise({
      try: () => fetch(`${API_URL}/tokens?${params.toString()}`, { signal: options.signal ?? null }),
      catch: (e) => fetchError("Tokens fetch failed", e),
    })
    if (!res.ok) {
      return yield* Effect.fail(new Error(`Tokens fetch failed: HTTP ${res.status}`))
    }
    const json: unknown = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (e) => fetchError("Tokens parse failed", e),
    })
    return yield* Schema.decodeUnknownEffect(TokenListResponseSchema)(json)
  })
}

export function fetchTokenByAddress(address: string, signal?: AbortSignal) {
  return Effect.gen(function* () {
    const res = yield* Effect.tryPromise({
      try: () => fetch(`${API_URL}/tokens/${address}`, { signal: signal ?? null }),
      catch: (e) => fetchError("Token fetch failed", e),
    })
    if (res.status === 404) {
      return null
    }
    if (!res.ok) {
      return yield* Effect.fail(new Error(`Token fetch failed: HTTP ${res.status}`))
    }
    const json: unknown = yield* Effect.tryPromise({
      try: () => res.json(),
      catch: (e) => new Error(`Token parse failed: ${String(e)}`),
    })
    const decoded = yield* Schema.decodeUnknownEffect(TokenResponseSchema)(json)
    return decoded.token
  })
}

export type { TokenListResponse, TokenResponse }

import type { Pool, PoolListResponse, Token, TokenListResponse, TokenResponse } from "@aetherdex/shared"

// BR: web client no longer imports the Effect runtime (or the shared Effect
// schemas) just to decode three JSON responses — that added a ~74 kB chunk
// (58 Effect sources) to the browser bundle. Types still come from
// `@aetherdex/shared` (type-only, erased at build); the runtime checks below
// mirror packages/shared/src/schema.ts field-for-field. See docs/br-web.md.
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

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value)
}

function isPool(value: unknown): value is Pool {
  return (
    isRecord(value) &&
    typeof value.poolId === "string" &&
    typeof value.token0Address === "string" &&
    typeof value.token1Address === "string" &&
    isInt(value.fee) &&
    isInt(value.tickSpacing) &&
    (typeof value.hookAddress === "string" || value.hookAddress === null) &&
    typeof value.sqrtPriceX96 === "string" &&
    isInt(value.currentTick) &&
    typeof value.liquidity === "string" &&
    typeof value.tvlUsd === "number" &&
    typeof value.volume24hUsd === "number" &&
    typeof value.fees24hUsd === "number" &&
    typeof value.isActive === "boolean" &&
    typeof value.createdAt === "number" &&
    typeof value.updatedAt === "number"
  )
}

function isToken(value: unknown): value is Token {
  return (
    isRecord(value) &&
    isInt(value.chainId) &&
    typeof value.address === "string" &&
    typeof value.symbol === "string" &&
    typeof value.name === "string" &&
    isInt(value.decimals) &&
    (typeof value.logoUrl === "string" || value.logoUrl === null) &&
    typeof value.isVerified === "boolean" &&
    typeof value.isNative === "boolean" &&
    (typeof value.totalSupply === "string" || value.totalSupply === null) &&
    typeof value.createdAt === "number" &&
    typeof value.updatedAt === "number"
  )
}

function decodePoolListResponse(json: unknown): PoolListResponse {
  if (!isRecord(json) || !Array.isArray(json.pools) || !json.pools.every(isPool) || !isInt(json.count)) {
    throw new Error("Pools parse failed: invalid payload")
  }
  return json as unknown as PoolListResponse
}

function decodeTokenListResponse(json: unknown): TokenListResponse {
  if (!isRecord(json) || !Array.isArray(json.tokens) || !json.tokens.every(isToken) || !isInt(json.count)) {
    throw new Error("Tokens parse failed: invalid payload")
  }
  return json as unknown as TokenListResponse
}

function decodeTokenResponse(json: unknown): TokenResponse {
  if (!isRecord(json) || !isToken(json.token)) {
    throw new Error("Token parse failed: invalid payload")
  }
  return json as unknown as TokenResponse
}

async function fetchJson(url: string, signal: AbortSignal | undefined, label: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, { signal: signal ?? null })
  } catch (e) {
    throw fetchError(`${label} fetch failed`, e)
  }
  if (!res.ok) {
    throw new Error(`${label} fetch failed: HTTP ${res.status}`)
  }
  try {
    return await res.json()
  } catch (e) {
    throw fetchError(`${label} parse failed`, e)
  }
}

export interface ListPoolsOptions {
  sortBy?: "tvl" | "volume" | "fees" | "created"
  sortDirection?: "asc" | "desc"
  filterToken?: string | undefined
  signal?: AbortSignal | undefined
}

export async function listPools(limit = 50, offset = 0, options: ListPoolsOptions = {}): Promise<PoolListResponse> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    sortBy: options.sortBy ?? "tvl",
    sortDirection: options.sortDirection ?? "desc",
  })
  if (options.filterToken) {
    params.set("filterToken", options.filterToken)
  }
  const json = await fetchJson(`${API_URL}/pools?${params.toString()}`, options.signal, "Pools")
  return decodePoolListResponse(json)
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
export async function fetchTokens(options: FetchTokensOptions = {}): Promise<TokenListResponse> {
  const params = new URLSearchParams({ limit: String(options.limit ?? 100) })
  if (options.query) {
    params.set("search", options.query)
  }
  const json = await fetchJson(`${API_URL}/tokens?${params.toString()}`, options.signal, "Tokens")
  return decodeTokenListResponse(json)
}

export async function fetchTokenByAddress(address: string, signal?: AbortSignal): Promise<Token | null> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/tokens/${address}`, { signal: signal ?? null })
  } catch (e) {
    throw fetchError("Token fetch failed", e)
  }
  if (res.status === 404) {
    return null
  }
  if (!res.ok) {
    throw new Error(`Token fetch failed: HTTP ${res.status}`)
  }
  let json: unknown
  try {
    json = await res.json()
  } catch (e) {
    throw new Error(`Token parse failed: ${String(e)}`)
  }
  return decodeTokenResponse(json).token
}

export type { TokenListResponse, TokenResponse }

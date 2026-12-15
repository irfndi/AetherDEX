import {
  decodePoolListResponse,
  decodeTokenListResponse,
  decodeTokenResponse,
  type PoolListResponse,
  type TokenListResponse,
  type TokenResponse,
} from "@aetherdex/shared"

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1"

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export interface ListPoolsOptions {
  sortBy?: "tvl" | "volume" | "fees" | "created"
  sortDirection?: "asc" | "desc"
  filterToken?: string | undefined
  signal?: AbortSignal | undefined
}

export async function listPools(limit = 50, offset = 0, options: ListPoolsOptions = {}) {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    sortBy: options.sortBy ?? "tvl",
    sortDirection: options.sortDirection ?? "desc",
  })
  if (options.filterToken) {
    params.set("filterToken", options.filterToken)
  }
  let res: Response
  try {
    res = await fetch(`${API_URL}/pools?${params.toString()}`, { signal: options.signal ?? null })
  } catch (e) {
    throw new Error(`Pools fetch failed: ${String(e)}`)
  }
  if (!res.ok) {
    throw new Error(`Pools fetch failed: HTTP ${res.status}`)
  }
  let json: unknown
  try {
    json = await res.json()
  } catch (e) {
    throw new Error(`Pools parse failed: ${String(e)}`)
  }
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
export async function fetchTokens(options: FetchTokensOptions = {}) {
  const params = new URLSearchParams({ limit: String(options.limit ?? 100) })
  if (options.query) {
    params.set("search", options.query)
  }
  let res: Response
  try {
    res = await fetch(`${API_URL}/tokens?${params.toString()}`, { signal: options.signal ?? null })
  } catch (e) {
    throw new Error(`Tokens fetch failed: ${String(e)}`)
  }
  if (!res.ok) {
    throw new Error(`Tokens fetch failed: HTTP ${res.status}`)
  }
  let json: unknown
  try {
    json = await res.json()
  } catch (e) {
    throw new Error(`Tokens parse failed: ${String(e)}`)
  }
  return decodeTokenListResponse(json)
}

export async function fetchTokenByAddress(address: string, signal?: AbortSignal) {
  let res: Response
  try {
    res = await fetch(`${API_URL}/tokens/${address}`, { signal: signal ?? null })
  } catch (e) {
    throw new Error(`Token fetch failed: ${String(e)}`)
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
  const decoded = decodeTokenResponse(json)
  return decoded.token
}

export type { TokenListResponse, TokenResponse }

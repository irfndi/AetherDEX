import {
  decodeCompactPoolList,
  decodeCompactTokenList,
  decodePoolListResponse,
  decodeTokenListResponse,
  decodeTokenResponse,
  type Pool,
  type PoolListResponse,
  type TokenListResponse,
  type TokenResponse,
} from "@aetherdex/shared"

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

/**
 * BR compact v1 negotiation (server side: `wantsCompact` in
 * apps/api/src/lib/compact.ts): `?compact=1` and/or the vendor Accept type.
 * The query param is the primary signal; the Accept header is also sent so a
 * proxy that strips unknown query params can still negotiate. Compact rows
 * are positional tuples, which cuts list payloads roughly in half raw
 * (docs/br-api.md: pools −40.3%, tokens −49.8% raw JSON).
 */
const COMPACT_ACCEPT_HEADER = "application/vnd.aetherdex.compact+json"

/** Statuses meaning "compact negotiation itself was rejected" -> retry the plain legacy request once. */
const COMPACT_REJECTED_STATUSES: ReadonlySet<number> = new Set([400, 406])

function isCompactEnvelope(value: unknown): boolean {
  return isRecord(value) && !Array.isArray(value) && value.v === 1
}

interface CompactFallbackSpec<T> {
  buildUrl: (compact: boolean) => string
  signal: AbortSignal | undefined
  fetchFailedLabel: string
  parseFailedLabel: string
  httpFailedLabel?: string | undefined
  notFoundValue?: (() => T) | undefined
  decodeCompact: (json: unknown) => T
  decodeLegacy: (json: unknown) => T
}

/**
 * Fetch a list/detail payload, compact-first with legacy fallback:
 *
 * 1. Ask for compact (`?compact=1` + vendor Accept) and decode a `v: 1`
 *    envelope with the shared lossless decoders. Callers re-run the shared
 *    schema decoder on the decoded rows, because the compact decoders cast
 *    tuples positionally without type checks.
 * 2. If the server answers the legacy shape anyway (it ignored negotiation),
 *    decode that in-band — no second request for the same bytes.
 * 3. If a server/proxy rejects the negotiation itself (400/406), retry once
 *    with the plain legacy request.
 *
 * Other HTTP statuses keep the historical `${label}: HTTP <status>` error
 * strings, network/parse failures keep the `${label}: ...` wrapping, and
 * AbortError identity is preserved (never retried, so a cancelled TanStack
 * query stays cancelled).
 */
async function requestWithCompactFallback<T>(spec: CompactFallbackSpec<T>): Promise<T> {
  for (const compact of [true, false] as const) {
    let res: Response
    try {
      res = await fetch(spec.buildUrl(compact), {
        ...(compact ? { headers: { Accept: COMPACT_ACCEPT_HEADER } } : {}),
        signal: spec.signal ?? null,
      })
    } catch (e) {
      throw fetchError(spec.fetchFailedLabel, e)
    }
    if (!res.ok) {
      if (res.status === 404 && spec.notFoundValue !== undefined) {
        return spec.notFoundValue()
      }
      if (compact && COMPACT_REJECTED_STATUSES.has(res.status)) {
        continue
      }
      throw new Error(`${spec.httpFailedLabel ?? spec.fetchFailedLabel}: HTTP ${res.status}`)
    }
    let json: unknown
    try {
      json = await res.json()
    } catch (e) {
      throw fetchError(spec.parseFailedLabel, e)
    }
    if (compact && isCompactEnvelope(json)) {
      return spec.decodeCompact(json)
    }
    return spec.decodeLegacy(json)
  }
  // Unreachable: the legacy attempt above always returns or throws.
  throw new Error(`${spec.fetchFailedLabel}: compact fallback exhausted`)
}

export interface ListPoolsOptions {
  sortBy?: "tvl" | "volume" | "fees" | "created"
  sortDirection?: "asc" | "desc"
  filterToken?: string | undefined
  signal?: AbortSignal | undefined
}

export async function listPools(limit = 50, offset = 0, options: ListPoolsOptions = {}) {
  return requestWithCompactFallback<PoolListResponse>({
    fetchFailedLabel: "Pools fetch failed",
    parseFailedLabel: "Pools parse failed",
    signal: options.signal,
    buildUrl: (compact) => {
      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        sortBy: options.sortBy ?? "tvl",
        sortDirection: options.sortDirection ?? "desc",
      })
      if (options.filterToken) {
        params.set("filterToken", options.filterToken)
      }
      if (compact) {
        params.set("compact", "1")
      }
      return `${API_URL}/pools?${params.toString()}`
    },
    decodeCompact: (json) => decodePoolListResponse(decodeCompactPoolList(json)),
    decodeLegacy: (json) => decodePoolListResponse(json),
  })
}

export type { PoolListResponse }

/**
 * Single pool by id. The detail endpoint has no compact shape on the server
 * today (it returns the legacy `{ pool }` PoolInfo row, chainId included), so
 * today this decodes legacy in-band after negotiating compact. If the server
 * later answers a compact `v: 1` envelope here, the shared list decoder
 * expands it and the first pool is returned. 404 -> null, and the historical
 * `Failed to load pool: HTTP <status>` error string are preserved.
 */
export async function fetchPoolById(poolId: string, signal?: AbortSignal): Promise<Pool | null> {
  return requestWithCompactFallback<Pool | null>({
    fetchFailedLabel: "Pool fetch failed",
    parseFailedLabel: "Pool parse failed",
    httpFailedLabel: "Failed to load pool",
    signal,
    notFoundValue: () => null,
    buildUrl: (compact) => (compact ? `${API_URL}/pools/${poolId}?compact=1` : `${API_URL}/pools/${poolId}`),
    decodeCompact: (json) => decodePoolListResponse(decodeCompactPoolList(json)).pools[0] ?? null,
    decodeLegacy: (json) => {
      if (!isRecord(json) || json.pool === undefined || json.pool === null) {
        return null
      }
      // Validate through the shared Pool schema (via the list decoder) so a
      // malformed row surfaces as a load error instead of crashing the page.
      return decodePoolListResponse({ pools: [json.pool], count: 1 }).pools[0] ?? null
    },
  })
}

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
  return requestWithCompactFallback<TokenListResponse>({
    fetchFailedLabel: "Tokens fetch failed",
    parseFailedLabel: "Tokens parse failed",
    signal: options.signal,
    buildUrl: (compact) => {
      const params = new URLSearchParams({ limit: String(options.limit ?? 100) })
      if (options.query) {
        params.set("search", options.query)
      }
      if (compact) {
        params.set("compact", "1")
      }
      return `${API_URL}/tokens?${params.toString()}`
    },
    decodeCompact: (json) => decodeTokenListResponse(decodeCompactTokenList(json)),
    decodeLegacy: (json) => decodeTokenListResponse(json),
  })
}

/**
 * Single token by address. There is no compact single-token shape on the
 * server (the detail route never negotiates compact, and the shared compact
 * decoders only cover lists), so this endpoint deliberately stays on the
 * legacy request/response with shared-schema validation. 404 -> null.
 */
export async function fetchTokenByAddress(address: string, signal?: AbortSignal) {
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
    throw fetchError("Token parse failed", e)
  }
  const decoded = decodeTokenResponse(json)
  return decoded.token
}

export type { TokenListResponse, TokenResponse }

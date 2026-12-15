import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchPoolById, fetchTokenByAddress, fetchTokens, listPools } from "../../src/lib/api"

/**
 * Compact wire adoption (BR compact v1): the web client must negotiate the
 * compact representation, decode it losslessly with the shared decoders, and
 * fall back to the legacy representation when a server/proxy returns the
 * legacy shape or rejects the negotiation (400/406). Fixtures are built by
 * hand from the tuple layouts in packages/shared/src/compact.ts (not via the
 * API shaper), so a field-order drift on either side fails here.
 */

const POOL_ID_A = `0x${"ab".repeat(32)}`
const POOL_ID_B = `0x${"cd".repeat(32)}`
const TOKEN_A = `0x${"a1".repeat(20)}`
const TOKEN_B = `0x${"b2".repeat(20)}`
const HOOK = `0x${"e5".repeat(20)}`
const CHAIN = 11155111
const NOW = 1_755_000_000_000

const poolA = {
  poolId: POOL_ID_A,
  token0Address: TOKEN_A,
  token1Address: TOKEN_B,
  fee: 3000,
  tickSpacing: 60,
  hookAddress: null,
  sqrtPriceX96: "79228162514264337593543950336",
  currentTick: -1234,
  liquidity: "98765432109876543210",
  tvlUsd: 125000.55,
  volume24hUsd: 4200.5,
  fees24hUsd: 12.34,
  isActive: true,
  createdAt: NOW,
  updatedAt: NOW + 3_600_000,
}

const poolB = {
  poolId: POOL_ID_B,
  token0Address: TOKEN_B,
  token1Address: TOKEN_A,
  fee: 500,
  tickSpacing: 10,
  hookAddress: HOOK,
  sqrtPriceX96: "560227729124702220869496068771",
  currentTick: 42,
  liquidity: "0",
  tvlUsd: 0,
  volume24hUsd: 0,
  fees24hUsd: 0.001,
  isActive: true,
  createdAt: NOW - 86_400_000,
  updatedAt: NOW - 3_600_000,
}

// Positional tuples per packages/shared/src/compact.ts layout.
const compactPoolA = [
  POOL_ID_A,
  TOKEN_A,
  TOKEN_B,
  3000,
  60,
  null,
  "79228162514264337593543950336",
  -1234,
  "98765432109876543210",
  125000.55,
  4200.5,
  12.34,
  true,
  NOW,
  NOW + 3_600_000,
]
const compactPoolB = [
  POOL_ID_B,
  TOKEN_B,
  TOKEN_A,
  500,
  10,
  HOOK,
  "560227729124702220869496068771",
  42,
  "0",
  0,
  0,
  0.001,
  true,
  NOW - 86_400_000,
  NOW - 3_600_000,
]
const compactPoolsBody = { v: 1, chainId: CHAIN, pools: [compactPoolA, compactPoolB] }
// Real legacy rows are PoolInfo objects (they carry chainId); the shared Pool
// schema has no chainId, so decoding must ignore/strip it.
const legacyPoolsBody = {
  pools: [
    { chainId: CHAIN, ...poolA },
    { chainId: CHAIN, ...poolB },
  ],
  count: 2,
}

const tokenA = {
  chainId: CHAIN,
  address: TOKEN_A,
  symbol: "WETH",
  name: "Wrapped Ether",
  decimals: 18,
  logoUrl: null,
  isVerified: true,
  isNative: false,
  totalSupply: null,
  createdAt: NOW,
  updatedAt: NOW,
}
const tokenB = {
  chainId: CHAIN,
  address: TOKEN_B,
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
  logoUrl: "https://x.test/usdc.png",
  isVerified: true,
  isNative: false,
  totalSupply: "1000000",
  createdAt: NOW,
  updatedAt: NOW,
}
// asOf-hoisted form: 8-field tuples, shared stamp in the envelope.
const compactTokensAsOfBody = {
  v: 1,
  chainId: CHAIN,
  asOf: NOW,
  tokens: [
    [TOKEN_A, "WETH", "Wrapped Ether", 18, null, true, false, null],
    [TOKEN_B, "USDC", "USD Coin", 6, "https://x.test/usdc.png", true, false, "1000000"],
  ],
}
// Non-hoisted form: 10-field tuples carrying per-token timestamps.
const tokenStale = { ...tokenA, createdAt: NOW - 1000, updatedAt: NOW - 500 }
const tokenFresh = { ...tokenB, createdAt: NOW, updatedAt: NOW + 500 }
const compactTokensPerRowBody = {
  v: 1,
  chainId: CHAIN,
  tokens: [
    [TOKEN_A, "WETH", "Wrapped Ether", 18, null, true, false, null, NOW - 1000, NOW - 500],
    [TOKEN_B, "USDC", "USD Coin", 6, "https://x.test/usdc.png", true, false, "1000000", NOW, NOW + 500],
  ],
}
const legacyTokensBody = { tokens: [tokenA, tokenB], count: 2 }

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

type FetchMock = ReturnType<typeof vi.fn>

const stubFetch = (...responses: Response[]) => {
  const mock = vi.fn()
  for (const response of responses) {
    mock.mockResolvedValueOnce(response)
  }
  vi.stubGlobal("fetch", mock)
  return mock as FetchMock
}

const fetchCall = (mock: FetchMock, index: number) => {
  const call = mock.mock.calls[index] as [RequestInfo | URL, RequestInit?] | undefined
  return {
    url: String(call?.[0]),
    init: call?.[1] as (RequestInit & { headers?: Record<string, string> }) | undefined,
  }
}

describe("listPools compact adoption", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("requests the compact representation and decodes pool tuples losslessly", async () => {
    const mock = stubFetch(jsonResponse(compactPoolsBody))
    const controller = new AbortController()

    const result = await listPools(50, 0, { signal: controller.signal })

    // Positional tuple order misread would scramble/drop fields here.
    expect(result).toEqual({ pools: [poolA, poolB], count: 2 })
    // The fixture really is the smaller wire shape the server advertises.
    expect(JSON.stringify(compactPoolsBody).length).toBeLessThan(JSON.stringify(legacyPoolsBody).length)
    const { url, init } = fetchCall(mock, 0)
    expect(url).toContain("compact=1")
    expect(init?.headers?.Accept).toContain("vnd.aetherdex.compact")
    expect(init?.signal).toBe(controller.signal)
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("decodes the legacy shape in-band when the server ignores compact negotiation", async () => {
    const mock = stubFetch(jsonResponse(legacyPoolsBody))

    const result = await listPools()

    // A server without compact support answers legacy despite ?compact=1;
    // misreading it as a v1 envelope would break the pools page outright.
    expect(result).toEqual({ pools: [poolA, poolB], count: 2 })
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("retries without compact negotiation when the server rejects it with 406", async () => {
    const mock = stubFetch(new Response("not acceptable", { status: 406 }), jsonResponse(legacyPoolsBody))

    const result = await listPools()

    expect(result.pools).toEqual([poolA, poolB])
    expect(mock).toHaveBeenCalledTimes(2)
    const retry = fetchCall(mock, 1)
    expect(retry.url).not.toContain("compact=1")
    expect(retry.init?.headers?.Accept).toBeUndefined()
  })

  it("retries without compact negotiation when the server rejects the compact query with 400", async () => {
    const mock = stubFetch(new Response("bad request", { status: 400 }), jsonResponse(legacyPoolsBody))

    const result = await listPools()

    expect(result.count).toBe(2)
    expect(mock).toHaveBeenCalledTimes(2)
    expect(fetchCall(mock, 1).url).not.toContain("compact=1")
  })

  it("does not retry on 500 and preserves the HTTP status error string", async () => {
    const mock = stubFetch(new Response("boom", { status: 500 }))

    await expect(listPools()).rejects.toThrowError("Pools fetch failed: HTTP 500")
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("rejects compact tuples that violate shared schema types instead of returning unvalidated rows", async () => {
    // The compact decoder casts tuples positionally without type checks; only
    // the post-decode schema validation catches a stringly-typed fee, which
    // would otherwise feed NaN/garbage into fee/TVL math in the UI.
    const badTuple = [...compactPoolA]
    badTuple[3] = "3000"
    const mock = stubFetch(jsonResponse({ v: 1, chainId: CHAIN, pools: [badTuple] }))

    await expect(listPools()).rejects.toBeTruthy()
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("preserves AbortError identity and does not retry after an abort", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError")
    const mock = vi.fn().mockRejectedValue(abort)
    vi.stubGlobal("fetch", mock)

    let caught: unknown
    try {
      await listPools(50, 0, { signal: new AbortController().signal })
    } catch (e) {
      caught = e
    }

    // Retrying an aborted query would resurrect a cancelled TanStack query.
    expect(caught).toBe(abort)
    expect(mock).toHaveBeenCalledTimes(1)
  })
})

describe("fetchTokens compact adoption", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("decodes asOf-hoisted compact token tuples losslessly (chainId/stamps re-expanded)", async () => {
    const mock = stubFetch(jsonResponse(compactTokensAsOfBody))

    const result = await fetchTokens()

    expect(result).toEqual({ tokens: [tokenA, tokenB], count: 2 })
    const { url, init } = fetchCall(mock, 0)
    expect(url).toContain("compact=1")
    expect(init?.headers?.Accept).toContain("vnd.aetherdex.compact")
  })

  it("decodes per-token timestamps when the envelope carries no asOf", async () => {
    stubFetch(jsonResponse(compactTokensPerRowBody))

    const result = await fetchTokens()

    expect(result.tokens).toEqual([tokenStale, tokenFresh])
  })

  it("decodes the legacy token shape in-band when the server ignores compact negotiation", async () => {
    const mock = stubFetch(jsonResponse(legacyTokensBody))

    const result = await fetchTokens()

    expect(result).toEqual({ tokens: [tokenA, tokenB], count: 2 })
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("retries without compact negotiation when the server rejects it with 406", async () => {
    const mock = stubFetch(new Response("not acceptable", { status: 406 }), jsonResponse(legacyTokensBody))

    const result = await fetchTokens()

    expect(result.tokens).toEqual([tokenA, tokenB])
    expect(mock).toHaveBeenCalledTimes(2)
    expect(fetchCall(mock, 1).url).not.toContain("compact=1")
  })

  it("preserves AbortError identity and does not retry after an abort", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError")
    const mock = vi.fn().mockRejectedValue(abort)
    vi.stubGlobal("fetch", mock)

    let caught: unknown
    try {
      await fetchTokens()
    } catch (e) {
      caught = e
    }

    expect(caught).toBe(abort)
    expect(mock).toHaveBeenCalledTimes(1)
  })
})

describe("fetchTokenByAddress (single-object endpoint has no compact shape)", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("returns null on 404 instead of throwing (missing token must not break pool detail)", async () => {
    const mock = stubFetch(new Response(JSON.stringify({ error: "Token not found" }), { status: 404 }))

    await expect(fetchTokenByAddress(TOKEN_A)).resolves.toBeNull()
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("decodes the legacy single-token response through the shared schema", async () => {
    stubFetch(jsonResponse({ token: tokenA }))

    await expect(fetchTokenByAddress(TOKEN_A)).resolves.toEqual(tokenA)
  })
})

describe("fetchPoolById (pool detail fetch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("decodes the legacy { pool } response (server PoolInfo carries chainId) into the shared Pool shape", async () => {
    const mock = stubFetch(jsonResponse({ pool: { chainId: CHAIN, ...poolA } }))

    const result = await fetchPoolById(POOL_ID_A)

    expect(result).toEqual(poolA)
    expect(fetchCall(mock, 0).url).toContain("compact=1")
  })

  it("decodes a compact envelope pool when the server returns one", async () => {
    stubFetch(jsonResponse({ v: 1, chainId: CHAIN, pools: [compactPoolA] }))

    await expect(fetchPoolById(POOL_ID_A)).resolves.toEqual(poolA)
  })

  it("returns null on 404 without a legacy retry (404 is definitive, not a negotiation failure)", async () => {
    const mock = stubFetch(new Response(JSON.stringify({ error: "Pool not found" }), { status: 404 }))

    await expect(fetchPoolById(POOL_ID_A)).resolves.toBeNull()
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("retries without compact negotiation when the server rejects it with 406", async () => {
    const mock = stubFetch(
      new Response("not acceptable", { status: 406 }),
      jsonResponse({ pool: { chainId: CHAIN, ...poolA } }),
    )

    await expect(fetchPoolById(POOL_ID_A)).resolves.toEqual(poolA)
    expect(mock).toHaveBeenCalledTimes(2)
    expect(fetchCall(mock, 1).url).not.toContain("compact=1")
  })

  it("preserves the 'Failed to load pool: HTTP <status>' error string on 500 without retrying", async () => {
    const mock = stubFetch(new Response("boom", { status: 500 }))

    await expect(fetchPoolById(POOL_ID_A)).rejects.toThrowError("Failed to load pool: HTTP 500")
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it("preserves AbortError identity and does not retry after an abort", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError")
    const mock = vi.fn().mockRejectedValue(abort)
    vi.stubGlobal("fetch", mock)

    let caught: unknown
    try {
      await fetchPoolById(POOL_ID_A, new AbortController().signal)
    } catch (e) {
      caught = e
    }

    expect(caught).toBe(abort)
    expect(mock).toHaveBeenCalledTimes(1)
  })
})

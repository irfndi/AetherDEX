import { afterEach, describe, expect, it, vi } from "vitest"
import {
  cancelTpSlOrderApi,
  createAutoRecenterPolicy,
  deleteAutoRecenterPolicy,
  fetchPoolForTpSl,
  fetchUserPositionsForPolicy,
  listAutoRecenterPolicies,
  listTpSlOrdersByUser,
  registerTpSlOrder,
  updateAutoRecenterPolicy,
} from "../../src/lib/tp-sl-api"

const ADDRESS = "0x1111111111111111111111111111111111111111"
const POOL_ID = `0x${"cd".repeat(32)}`

const orderFixture = {
  id: 3,
  onchainOrderId: "7",
  userAddress: ADDRESS,
  poolId: POOL_ID,
  orderType: "stop_loss",
  zeroForOne: false,
  amountIn: "10500000",
  minAmountOut: "10000000000000000",
  triggerPriceX18: "3000000000",
  twapWindow: 300,
  slippageBps: 50,
  deadline: 1_800_000_000_000,
  status: "pending",
  createdAt: 1_700_000_000_000,
  executedAt: null,
  executionTxHash: null,
  executionAmountOut: null,
  chainId: 11155111,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("listTpSlOrdersByUser", () => {
  it("GETs the user orders endpoint, forwards the abort signal, and decodes the list", async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ orders: [orderFixture], count: 1 }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const orders = await listTpSlOrdersByUser(ADDRESS, controller.signal)
    expect(orders).toHaveLength(1)
    expect(orders[0]?.id).toBe(3)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain(`/tp-sl/users/${ADDRESS}`)
    expect(init.signal).toBe(controller.signal)
  })

  it("surfaces the API error message instead of a bare HTTP status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Invalid chain configuration" }), { status: 500 })),
    )
    await expect(listTpSlOrdersByUser(ADDRESS)).rejects.toThrow("Invalid chain configuration")
  })

  it("rejects malformed order payloads rather than rendering guessed fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ orders: [{ id: "x" }], count: 1 }), { status: 200 })),
    )
    await expect(listTpSlOrdersByUser(ADDRESS)).rejects.toThrow()
  })
})

describe("registerTpSlOrder", () => {
  const payload = {
    poolId: POOL_ID,
    orderType: "take_profit" as const,
    zeroForOne: true,
    amountIn: "1500000000000000000",
    minAmountOut: "4000250000",
    triggerPriceX18: "3000000000",
    twapWindow: 300,
    slippageBps: 50,
    deadline: 1_800_000_000_000,
    creationTxHash: `0x${"ab".repeat(32)}`,
  }

  it("POSTs the verified creation payload with the SIWE bearer token", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, orderId: 9 }), { status: 201 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(registerTpSlOrder("token-123", payload)).resolves.toEqual({ orderId: 9 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain("/tp-sl/orders")
    expect(init.method).toBe("POST")
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-123")
    expect(JSON.parse(String(init.body))).toMatchObject({ poolId: POOL_ID, creationTxHash: payload.creationTxHash })
  })

  it("refuses to call the API without a session token (unauthenticated registration bug)", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 201 }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(registerTpSlOrder("", payload)).rejects.toThrow(/sign in/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("cancelTpSlOrderApi", () => {
  it("DELETEs with auth and surfaces conflict errors (already-terminal order)", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ error: "Order is no longer pending" }), { status: 409 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    await expect(cancelTpSlOrderApi("token-123", 3)).rejects.toThrow("Order is no longer pending")
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain("/tp-sl/orders/3")
    expect(init.method).toBe("DELETE")
  })
})

describe("fetchPoolForTpSl", () => {
  it("returns pool key context for a position's pool and null on 404", async () => {
    const poolFixture = {
      poolId: POOL_ID,
      token0Address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      token1Address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      fee: 500,
      tickSpacing: 10,
      hookAddress: null,
      sqrtPriceX96: "123",
      currentTick: 0,
      liquidity: "1",
      tvlUsd: 0,
      volume24hUsd: 0,
      fees24hUsd: 0,
      isActive: true,
      createdAt: 0,
      updatedAt: 0,
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ pool: poolFixture }), { status: 200 })),
    )
    await expect(fetchPoolForTpSl(POOL_ID)).resolves.toMatchObject({ poolId: POOL_ID, fee: 500, hookAddress: null })

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 })),
    )
    await expect(fetchPoolForTpSl(POOL_ID)).resolves.toBeNull()
  })

  it("rejects pool payloads missing PoolKey fields instead of building a wrong-key order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ pool: { poolId: POOL_ID } }), { status: 200 })),
    )
    await expect(fetchPoolForTpSl(POOL_ID)).rejects.toThrow()
  })
})

const policyFixture = {
  id: 5,
  userAddress: ADDRESS,
  positionId: "7",
  poolId: POOL_ID,
  policyType: "auto_recenter",
  isActive: true,
  lastRebalanceAt: null,
  rebalanceCount: 0,
  minDriftBps: 500,
  cooldownSeconds: 3600,
  createdAt: 1_700_000_000_000,
  chainId: 11155111,
}

describe("auto-recenter policy client", () => {
  it("lists policies with the SIWE bearer token and an optional position filter", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ policies: [policyFixture], count: 1 }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const policies = await listAutoRecenterPolicies("token-123", "7")
    expect(policies).toHaveLength(1)
    expect(policies[0]?.positionId).toBe("7")
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain("/tp-sl/policies?positionId=7")
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token-123")
  })

  it("creates a policy by POSTing positionId/poolId/bounds (never a client chainId)", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ policy: policyFixture }), { status: 201 }))
    vi.stubGlobal("fetch", fetchMock)
    const policy = await createAutoRecenterPolicy("token-123", {
      positionId: "7",
      poolId: POOL_ID,
      minDriftBps: 250,
      cooldownSeconds: 600,
    })
    expect(policy.id).toBe(5)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain("/tp-sl/policies")
    expect(init.method).toBe("POST")
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toEqual({ positionId: "7", poolId: POOL_ID, minDriftBps: 250, cooldownSeconds: 600 })
    expect(body).not.toHaveProperty("chainId")
  })

  it("patches bounds/toggle and deletes by id, surfacing API error messages", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(JSON.stringify({ policy: { ...policyFixture, isActive: false } }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch)

    const updated = await updateAutoRecenterPolicy("token-123", 5, { isActive: false })
    expect(updated.isActive).toBe(false)
    const [patchUrl, patchInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(patchUrl).toContain("/tp-sl/policies/5")
    expect(patchInit.method).toBe("PATCH")
    expect(JSON.parse(String(patchInit.body))).toEqual({ isActive: false })

    await expect(deleteAutoRecenterPolicy("token-123", 5)).resolves.toBeUndefined()
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(deleteUrl).toContain("/tp-sl/policies/5")
    expect(deleteInit.method).toBe("DELETE")

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Policy not found for this wallet on this chain" }), { status: 404 }),
      ),
    )
    await expect(deleteAutoRecenterPolicy("token-123", 5)).rejects.toThrow(
      "Policy not found for this wallet on this chain",
    )
  })

  it("refuses to call the policy API without a session token and rejects malformed payloads", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(listAutoRecenterPolicies("", "7")).rejects.toThrow(/sign in/i)
    await expect(deleteAutoRecenterPolicy("", 5)).rejects.toThrow(/sign in/i)
    expect(fetchMock).not.toHaveBeenCalled()

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ policies: [{ id: "x" }], count: 1 }), { status: 200 })),
    )
    await expect(listAutoRecenterPolicies("token-123")).rejects.toThrow()
  })

  it("decodes indexed positions for policy attachment", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              positions: [
                { id: 7, poolId: POOL_ID, tickSpacing: 60, tickLower: -100, tickUpper: 100, liquidity: "1000" },
              ],
              count: 1,
            }),
            { status: 200 },
          ),
      ),
    )
    const positions = await fetchUserPositionsForPolicy(ADDRESS)
    expect(positions).toHaveLength(1)
    expect(positions[0]?.id).toBe(7)
  })
})

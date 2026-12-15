import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { createElement } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  autoRecenterPoliciesQueryKey,
  useAutoRecenterMutations,
  useAutoRecenterPolicies,
} from "../../src/hooks/useAutoRecenter"

const ADDRESS = "0x1111111111111111111111111111111111111111"
const POOL_ID = `0x${"cd".repeat(32)}`

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return createElement(QueryClientProvider, { client: queryClient }, children)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("useAutoRecenterPolicies", () => {
  it("fetches the session user's policies for a resolved position", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            policies: [
              {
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
                createdAt: 1,
                chainId: 11155111,
              },
            ],
            count: 1,
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const { result } = renderHook(() => useAutoRecenterPolicies(ADDRESS, "token-123", "7"), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.[0]?.positionId).toBe("7")
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain("/tp-sl/policies?positionId=7")
  })

  it("stays disabled without a SIWE token (no signed-out policy fetch)", () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const { result } = renderHook(() => useAutoRecenterPolicies(ADDRESS, undefined, "7"), { wrapper })
    expect(result.current.fetchStatus).toBe("idle")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("scopes the query key by lowercased address and position", () => {
    expect(autoRecenterPoliciesQueryKey("0xABC", "7")).toEqual(["auto-recenter-policies", "0xabc", "7"])
    expect(autoRecenterPoliciesQueryKey(ADDRESS, null)).toEqual(["auto-recenter-policies", ADDRESS.toLowerCase(), ""])
  })
})

describe("useAutoRecenterMutations", () => {
  it("create/update/delete call the policy endpoints with the token", async () => {
    const policy = {
      id: 9,
      userAddress: ADDRESS,
      positionId: "7",
      poolId: POOL_ID,
      policyType: "auto_recenter",
      isActive: true,
      lastRebalanceAt: null,
      rebalanceCount: 0,
      minDriftBps: 250,
      cooldownSeconds: 600,
      createdAt: 1,
      chainId: 11155111,
    }
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) =>
      init?.method === "DELETE"
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(JSON.stringify({ policy }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch)

    const { result } = renderHook(() => useAutoRecenterMutations(ADDRESS, "token-123"), { wrapper })
    await result.current.createMutation.mutateAsync({
      positionId: "7",
      poolId: POOL_ID,
      minDriftBps: 250,
      cooldownSeconds: 600,
    })
    await result.current.updateMutation.mutateAsync({ policyId: 9, patch: { isActive: false } })
    await result.current.deleteMutation.mutateAsync(9)

    const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit | undefined)?.method ?? "GET")
    expect(methods).toEqual(["POST", "PATCH", "DELETE"])
  })
})

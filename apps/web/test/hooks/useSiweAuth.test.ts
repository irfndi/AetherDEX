import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { createElement, StrictMode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useSiweAuth } from "../../src/hooks/useSiweAuth"

const { ADDRESS, SIGNATURE, accountState, disconnectMock, signMessageAsync } = vi.hoisted(() => ({
  ADDRESS: "0x1234567890123456789012345678901234567890",
  SIGNATURE: "0xsignature",
  accountState: { address: "0x1234567890123456789012345678901234567890" },
  disconnectMock: vi.fn(),
  signMessageAsync: vi.fn(),
}))

vi.mock("wagmi", () => ({
  useAccount: () => ({ address: accountState.address, chainId: 1, isConnected: true }),
  useDisconnect: () => ({ disconnect: disconnectMock }),
  useSignMessage: () => ({ signMessageAsync }),
}))

const FUTURE_MS = Date.now() + 24 * 60 * 60 * 1000
const PAST_MS = Date.now() - 1000

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.includes("/auth/nonce")) {
    // Server defines POST-only for /auth/nonce; any other method must fail like the live route.
    if (init?.method !== "POST") {
      return new Response("not found", { status: 404 })
    }
    return new Response(JSON.stringify({ nonce: "nonce-123" }), { status: 200 })
  }
  if (url.includes("/auth/verify")) {
    return new Response(JSON.stringify({ token: "tok-123", userAddress: ADDRESS, expiresAt: FUTURE_MS }), {
      status: 200,
    })
  }
  if (url.includes("/auth/logout")) {
    return new Response(null, { status: 200 })
  }
  return new Response("not found", { status: 404 })
})

describe("useSiweAuth", () => {
  beforeEach(() => {
    signMessageAsync.mockReset()
    signMessageAsync.mockResolvedValue(SIGNATURE)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
    accountState.address = ADDRESS
    disconnectMock.mockClear()
    signMessageAsync.mockReset()
    signMessageAsync.mockResolvedValue(SIGNATURE)
    fetchMock.mockClear()
  })

  it("stores the token in sessionStorage with its expiry", async () => {
    vi.stubGlobal("fetch", fetchMock)
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })

    expect(result.current.isAuthenticated).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/auth/nonce"),
      expect.objectContaining({ method: "POST" }),
    )
    expect(sessionStorage.getItem("aetherdex-auth-token")).toBe("tok-123")
    expect(sessionStorage.getItem("aetherdex-auth-expires-at")).toBe(String(FUTURE_MS))
  })

  it("sends the stored token to /auth/logout while it is still valid", async () => {
    vi.stubGlobal("fetch", fetchMock)
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })
    fetchMock.mockClear()

    await act(async () => {
      await result.current.signOut()
    })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/auth/logout"),
      expect.objectContaining({ headers: { Authorization: "Bearer tok-123" } }),
    )
    expect(sessionStorage.getItem("aetherdex-auth-token")).toBeNull()
    expect(disconnectMock).toHaveBeenCalledOnce()
  })

  it("restores a valid stored session on mount instead of forcing a fresh sign-in", () => {
    sessionStorage.setItem("aetherdex-auth-token", "tok-stored")
    sessionStorage.setItem("aetherdex-auth-expires-at", String(FUTURE_MS))

    const { result } = renderHook(() => useSiweAuth())

    expect(result.current.isAuthenticated).toBe(true)
    expect(result.current.token).toBe("tok-stored")
  })

  it("starts unauthenticated when the stored token has expired", () => {
    sessionStorage.setItem("aetherdex-auth-token", "tok-stored")
    sessionStorage.setItem("aetherdex-auth-expires-at", String(PAST_MS))

    const { result } = renderHook(() => useSiweAuth())

    expect(result.current.isAuthenticated).toBe(false)
    expect(result.current.token).toBeUndefined()
    expect(sessionStorage.getItem("aetherdex-auth-token")).toBeNull()
  })

  it("does not store a session when the account changes during sign-in", async () => {
    vi.stubGlobal("fetch", fetchMock)
    let resolveSign: (signature: string) => void = () => {}
    signMessageAsync.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveSign = resolve
        }),
    )
    const { result, rerender } = renderHook(() => useSiweAuth())

    let signPromise: Promise<void> = Promise.resolve()
    await act(async () => {
      signPromise = result.current.signIn()
    })
    await act(async () => {
      accountState.address = "0x9999999999999999999999999999999999999999"
      rerender()
    })
    await act(async () => {
      resolveSign(SIGNATURE)
      await signPromise
    })

    expect(result.current.isAuthenticated).toBe(false)
    expect(sessionStorage.getItem("aetherdex-auth-token")).toBeNull()
  })

  it("signs in after a StrictMode remount (mounted guard resets on remount)", async () => {
    vi.stubGlobal("fetch", fetchMock)
    const { result } = renderHook(() => useSiweAuth(), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children),
    })

    await act(async () => {
      await result.current.signIn()
    })

    expect(result.current.isAuthenticated).toBe(true)
  })

  it("B2: surfaces the server nonce failure (status + message) instead of a generic string", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/auth/nonce")) {
          return new Response(JSON.stringify({ error: "Too many sign-in attempts" }), { status: 429 })
        }
        return new Response("not found", { status: 404 })
      }),
    )
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })

    expect(result.current.error).toContain("429")
    expect(result.current.error).toContain("Too many sign-in attempts")
    expect(result.current.isAuthenticated).toBe(false)
  })

  it("B2: surfaces the server verify error verbatim instead of swallowing it as Verification failed: <status>", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/auth/nonce")) {
          return new Response(JSON.stringify({ nonce: "nonce-123", issuedAt: new Date().toISOString() }), {
            status: 200,
          })
        }
        if (url.includes("/auth/verify")) {
          return new Response(JSON.stringify({ error: "Authentication failed" }), { status: 401 })
        }
        return new Response("not found", { status: 404 })
      }),
    )
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })

    expect(result.current.error).toBe("Authentication failed")
    expect(result.current.isAuthenticated).toBe(false)
  })

  it("B2: surfaces a rejected wallet signature as a readable sign-in error, not String(err)", async () => {
    vi.stubGlobal("fetch", fetchMock)
    signMessageAsync.mockRejectedValueOnce(Object.assign(new Error("User rejected the request."), { code: 4001 }))
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })

    expect(result.current.error).toMatch(/rejected/i)
    expect(result.current.error).not.toContain("Error:")
    expect(result.current.isAuthenticated).toBe(false)
  })

  it("treats an expired stored token as unauthenticated: no logout call, token dropped", async () => {
    vi.stubGlobal("fetch", fetchMock)
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.signIn()
    })
    sessionStorage.setItem("aetherdex-auth-expires-at", String(PAST_MS))
    fetchMock.mockClear()

    await act(async () => {
      await result.current.signOut()
    })

    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/auth/logout"), expect.anything())
    expect(sessionStorage.getItem("aetherdex-auth-token")).toBeNull()
    expect(disconnectMock).toHaveBeenCalledOnce()
  })
})

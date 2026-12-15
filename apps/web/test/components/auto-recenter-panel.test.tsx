import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AutoRecenterPanel } from "../../src/components/tpsl/AutoRecenterPanel"

const USER = "0x1111111111111111111111111111111111111111" as `0x${string}`
const POOL_ID = `0x${"cd".repeat(32)}`
const TOKEN = "siwe-token-123"

interface FakePolicy {
  id: number
  userAddress: string
  positionId: string
  poolId: string
  policyType: string
  isActive: boolean
  lastRebalanceAt: number | null
  rebalanceCount: number
  minDriftBps: number
  cooldownSeconds: number
  createdAt: number
  chainId: number
}

function policy(overrides: Partial<FakePolicy> = {}): FakePolicy {
  return {
    id: 5,
    userAddress: USER,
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
    ...overrides,
  }
}

/**
 * Stateful fake for the two endpoints the panel uses: the public positions
 * index and /tp-sl/policies. Mutations mutate `state.policy` so post-save
 * refetches render the new server truth (and a client that fakes success
 * without calling the API cannot pass).
 */
function installFakeApi(opts: { positions?: unknown[]; initialPolicy?: FakePolicy | null } = {}) {
  const state = {
    policy: opts.initialPolicy ?? null,
    calls: [] as { url: string; method: string; body: Record<string, unknown> | null; auth: string | null }[],
  }
  const positions = opts.positions ?? [
    { id: 7, poolId: POOL_ID, tickSpacing: 60, tickLower: -100, tickUpper: 100, liquidity: "1000" },
  ]
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    const headers = (init?.headers ?? {}) as Record<string, string>
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null
    state.calls.push({ url, method, body, auth: headers.Authorization ?? null })

    if (url.includes("/users/") && url.includes("/positions")) {
      return new Response(JSON.stringify({ positions, count: positions.length }), { status: 200 })
    }
    if (url.includes("/tp-sl/policies") && method === "GET") {
      const policies = state.policy ? [state.policy] : []
      return new Response(JSON.stringify({ policies, count: policies.length }), { status: 200 })
    }
    if (url.includes("/tp-sl/policies") && method === "POST" && body) {
      state.policy = policy({
        positionId: String(body.positionId),
        poolId: String(body.poolId),
        minDriftBps: Number(body.minDriftBps),
        cooldownSeconds: Number(body.cooldownSeconds),
      })
      return new Response(JSON.stringify({ policy: state.policy }), { status: 201 })
    }
    if (url.includes("/tp-sl/policies/") && method === "PATCH" && body && state.policy) {
      state.policy = {
        ...state.policy,
        ...(typeof body.minDriftBps === "number" ? { minDriftBps: body.minDriftBps } : {}),
        ...(typeof body.cooldownSeconds === "number" ? { cooldownSeconds: body.cooldownSeconds } : {}),
        ...(typeof body.isActive === "boolean" ? { isActive: body.isActive } : {}),
      }
      return new Response(JSON.stringify({ policy: state.policy }), { status: 200 })
    }
    if (url.includes("/tp-sl/policies/") && method === "DELETE") {
      state.policy = null
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    return new Response(JSON.stringify({ error: "unexpected test URL" }), { status: 404 })
  })
  vi.stubGlobal("fetch", fetchMock)
  return state
}

function renderPanel(overrides: Partial<Parameters<typeof AutoRecenterPanel>[0]> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onSignIn = vi.fn()
  const props = {
    userAddress: USER,
    selectedPoolId: POOL_ID,
    authToken: TOKEN as string | undefined,
    isAuthenticated: true,
    onSignIn,
    ...overrides,
  }
  render(
    <QueryClientProvider client={queryClient}>
      <AutoRecenterPanel {...props} />
    </QueryClientProvider>,
  )
  return { props, onSignIn }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("AutoRecenterPanel", () => {
  it("creates a policy for the resolved indexed position with the SIWE token and honest keeper copy", async () => {
    const state = installFakeApi()
    renderPanel()

    expect(await screen.findByText(/not executed on-chain yet/i)).toBeDefined()
    const create = await screen.findByRole("button", { name: /Create auto-recenter policy/ })
    fireEvent.change(screen.getByLabelText(/Drift threshold/), { target: { value: "250" } })
    fireEvent.change(screen.getByLabelText(/Cooldown/), { target: { value: "600" } })
    fireEvent.click(create)

    await waitFor(() =>
      expect(state.calls.some((c) => c.method === "POST" && c.url.includes("/tp-sl/policies"))).toBe(true),
    )
    const post = state.calls.find((c) => c.method === "POST") as (typeof state.calls)[number]
    expect(post.body).toEqual({ positionId: "7", poolId: POOL_ID, minDriftBps: 250, cooldownSeconds: 600 })
    expect(post.auth).toBe(`Bearer ${TOKEN}`)

    expect(await screen.findByText(/Auto-recenter policy created\./)).toBeDefined()
    expect(await screen.findByRole("button", { name: /Disable policy/ })).toBeDefined()
  })

  it("blocks out-of-bounds form values instead of POSTing them (bounds mutation check)", async () => {
    const state = installFakeApi()
    renderPanel()

    const create = await screen.findByRole("button", { name: /Create auto-recenter policy/ })
    fireEvent.change(screen.getByLabelText(/Drift threshold/), { target: { value: "0" } })
    expect(await screen.findByText(/Drift threshold must be a whole number of bps from 1 to 10000/)).toBeDefined()
    expect((create as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(screen.getByLabelText(/Drift threshold/), { target: { value: "500" } })
    fireEvent.change(screen.getByLabelText(/Cooldown/), { target: { value: "59" } })
    expect(await screen.findByText(/Cooldown must be a whole number of seconds from 60 to 86400/)).toBeDefined()
    expect((create as HTMLButtonElement).disabled).toBe(true)

    expect(state.calls.some((c) => c.method === "POST")).toBe(false)
  })

  it("edits, disables, and deletes an existing policy (delete needs confirmation)", async () => {
    const state = installFakeApi({
      initialPolicy: policy({ minDriftBps: 800, cooldownSeconds: 1800, rebalanceCount: 2 }),
    })
    renderPanel()

    expect(await screen.findByText(/queued by keeper checks: 2/)).toBeDefined()
    fireEvent.change(screen.getByLabelText(/Drift threshold/), { target: { value: "900" } })
    fireEvent.click(screen.getByRole("button", { name: /Save policy/ }))
    await waitFor(() => expect(state.calls.some((c) => c.method === "PATCH" && c.body?.minDriftBps === 900)).toBe(true))

    fireEvent.click(screen.getByRole("button", { name: /Disable policy/ }))
    await waitFor(() => expect(state.calls.some((c) => c.method === "PATCH" && c.body?.isActive === false)).toBe(true))
    expect(await screen.findByRole("button", { name: /Enable policy/ })).toBeDefined()

    fireEvent.click(screen.getByRole("button", { name: /Delete policy/ }))
    expect(screen.queryByRole("button", { name: /Confirm delete/ })).toBeDefined()
    expect(state.calls.some((c) => c.method === "DELETE")).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: /Confirm delete/ }))
    await waitFor(() => expect(state.calls.some((c) => c.method === "DELETE")).toBe(true))
    expect(await screen.findByRole("button", { name: /Create auto-recenter policy/ })).toBeDefined()
  })

  it("requires SIWE sign-in before managing policies and never fires a policy request signed-out", async () => {
    const state = installFakeApi()
    const { onSignIn } = renderPanel({ authToken: undefined, isAuthenticated: false })

    expect(await screen.findByText(/Sign in with SIWE to create or manage/)).toBeDefined()
    expect(screen.getByText(/not executed on-chain yet/i)).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: /Sign in to Aether/ }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("button", { name: /Create auto-recenter policy/ })).toBeNull()
    expect(state.calls.some((c) => c.url.includes("/tp-sl/policies"))).toBe(false)
  })

  it("states honestly when no indexed position exists for this pool (nothing to attach a policy to)", async () => {
    installFakeApi({ positions: [] })
    renderPanel()
    expect(await screen.findByText(/No indexed position for this pool/)).toBeDefined()
    expect(screen.queryByRole("button", { name: /Create auto-recenter policy/ })).toBeNull()
  })
})

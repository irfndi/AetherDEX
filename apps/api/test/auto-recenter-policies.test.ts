/**
 * Auto-recenter policy CRUD (`/api/v1/tp-sl/policies`).
 *
 * Each test names the bypass it catches:
 *  - unauthenticated writes/reads reaching the service (requireAuth)
 *  - creating a policy for a position the caller does not own, on another
 *    chain, inactive, or in another pool (chain-qualified ownership)
 *  - trusting a client-supplied chainId
 *  - out-of-bounds minDriftBps / cooldownSeconds reaching D1 (the keeper
 *    would then check with a nonsense threshold forever)
 *  - duplicate policies per position (cron would enqueue duplicate checks)
 *  - updating/deleting another user's policy by guessing its id
 */
import { env } from "cloudflare:test"
import { beforeAll, describe, expect, it } from "vitest"
import m0001 from "../migrations/0001_initial_schema.sql?raw"
import m0002 from "../migrations/0002_seed_data.sql?raw"
import m0003 from "../migrations/0003_chain_scoped_tokens.sql?raw"
import m0004 from "../migrations/0004_phase1_chain_and_events.sql?raw"
import m0005PoolKeys from "../migrations/0005_chain_qualified_pool_keys.sql?raw"
import m0005TpSl from "../migrations/0005_tp_sl_orders.sql?raw"
import m0006 from "../migrations/0006_chain_qualified_price_cache.sql?raw"
import m0007 from "../migrations/0007_v3_indexer_cursor.sql?raw"
import m0008 from "../migrations/0008_tp_sl_onchain_order_id.sql?raw"
import { app } from "../src/index"

const MIGRATIONS = [m0001, m0002, m0003, m0004, m0005PoolKeys, m0005TpSl, m0006, m0007, m0008]

const splitStatements = (script: string): string[] =>
  script
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !statement.startsWith("PRAGMA foreign_key_check"))

beforeAll(async () => {
  for (const script of MIGRATIONS) {
    for (const statement of splitStatements(script)) {
      await env.DB.prepare(statement).run()
    }
  }
})

const CHAIN_ID = 11155111
const OTHER_CHAIN_ID = 4663
const USER = "0x1111111111111111111111111111111111111111"
const OTHER_USER = "0x2222222222222222222222222222222222222222"

const testEnv = { ...env, ENVIRONMENT: "development", CHAIN_ID: String(CHAIN_ID) }

const poolIdFor = (index: number): string => `0x${String(index).padStart(64, "0")}`

async function putSession(token: string, userAddress: string): Promise<void> {
  await env.CACHE.put(
    `session:${token}`,
    JSON.stringify({
      userAddress,
      issuedAt: Date.now(),
      expiresAt: Date.now() + 600_000,
      chainId: CHAIN_ID,
    }),
  )
}

async function ensureUser(address: string): Promise<void> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO users (address, nonce, first_seen_at, last_active_at) VALUES (?, '0', 0, 0)",
  )
    .bind(address)
    .run()
}

async function seedPosition(
  id: number,
  opts: { userAddress?: string; poolId?: string; chainId?: number; isActive?: number } = {},
): Promise<string> {
  const userAddress = opts.userAddress ?? USER
  const poolId = opts.poolId ?? poolIdFor(id)
  const chainId = opts.chainId ?? CHAIN_ID
  await ensureUser(userAddress)
  // liquidity_positions.pool_id FKs pools(chain_id, pool_id) — seed the pool
  // row first (same shape as test/workers/cron-handler.test.ts seedPool).
  await env.DB.prepare(
    `INSERT OR IGNORE INTO pools
       (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at)
     VALUES (?, ?, '0x0000000000000000000000000000000000000701', '0x0000000000000000000000000000000000000702', 3000, 60, NULL, '0', 0, '0', 0, 0, 0, 1, 0, 0)`,
  )
    .bind(chainId, poolId)
    .run()
  await env.DB.prepare(
    `INSERT INTO liquidity_positions
       (id, chain_id, user_address, pool_id, tick_lower, tick_upper, liquidity, amount0, amount1, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, -100, 100, '1000', '0', '0', ?, 0, 0)`,
  )
    .bind(id, chainId, userAddress, poolId, opts.isActive ?? 1)
    .run()
  return poolId
}

let tokenCounter = 0
async function sessionHeaders(userAddress: string = USER): Promise<Record<string, string>> {
  const token = `arc-policy-test-${tokenCounter++}`
  await putSession(token, userAddress)
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
}

async function createPolicy(body: unknown, headers?: Record<string, string>): Promise<Response> {
  return app.request(
    "/api/v1/tp-sl/policies",
    { method: "POST", headers: headers ?? (await sessionHeaders()), body: JSON.stringify(body) },
    testEnv,
  )
}

interface PolicyBody {
  policy: {
    id: number
    userAddress: string
    positionId: string
    poolId: string
    policyType: string
    isActive: boolean
    minDriftBps: number
    cooldownSeconds: number
    chainId: number
  }
}

describe("auto-recenter policy auth", () => {
  it("rejects unauthenticated create, list, update, and delete", async () => {
    const poolId = await seedPosition(101)
    const created = await app.request(
      "/api/v1/tp-sl/policies",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionId: "101", poolId }),
      },
      testEnv,
    )
    expect(created.status).toBe(401)

    expect((await app.request("/api/v1/tp-sl/policies", {}, testEnv)).status).toBe(401)
    expect(
      (
        await app.request(
          "/api/v1/tp-sl/policies/1",
          { method: "PATCH", body: JSON.stringify({ isActive: false }) },
          testEnv,
        )
      ).status,
    ).toBe(401)
    expect((await app.request("/api/v1/tp-sl/policies/1", { method: "DELETE" }, testEnv)).status).toBe(401)
  })
})

describe("POST /api/v1/tp-sl/policies", () => {
  it("creates a policy for an owned active position with schema defaults", async () => {
    const poolId = await seedPosition(201)
    const res = await createPolicy({ positionId: "201", poolId })
    expect(res.status).toBe(201)
    const body = (await res.json()) as PolicyBody
    expect(body.policy.positionId).toBe("201")
    expect(body.policy.poolId).toBe(poolId)
    expect(body.policy.policyType).toBe("auto_recenter")
    expect(body.policy.isActive).toBe(true)
    expect(body.policy.minDriftBps).toBe(500)
    expect(body.policy.cooldownSeconds).toBe(3600)
    expect(body.policy.chainId).toBe(CHAIN_ID)

    const row = await env.DB.prepare(
      "SELECT chain_id, user_address, policy_type, is_active FROM position_policies WHERE position_id = '201'",
    ).first<{ chain_id: number; user_address: string; policy_type: string; is_active: number }>()
    expect(row?.chain_id).toBe(CHAIN_ID)
    expect(row?.user_address).toBe(USER)
    expect(row?.policy_type).toBe("auto_recenter")
    expect(row?.is_active).toBe(1)
  })

  it("rejects a second policy for the same position (409)", async () => {
    const poolId = poolIdFor(201)
    const res = await createPolicy({ positionId: "201", poolId })
    expect(res.status).toBe(409)
  })

  it("404s when the position belongs to another wallet", async () => {
    const poolId = await seedPosition(202, { userAddress: OTHER_USER })
    const res = await createPolicy({ positionId: "202", poolId })
    expect(res.status).toBe(404)
    await expect(res.json()).resolves.toEqual({ error: "Position not found for this wallet on this chain" })
  })

  it("404s when the position exists only on another chain (chain isolation)", async () => {
    const poolId = await seedPosition(203, { chainId: OTHER_CHAIN_ID })
    const res = await createPolicy({ positionId: "203", poolId })
    expect(res.status).toBe(404)
  })

  it("404s for an inactive position and for a missing position", async () => {
    const poolId = await seedPosition(204, { isActive: 0 })
    expect((await createPolicy({ positionId: "204", poolId })).status).toBe(404)
    expect((await createPolicy({ positionId: "999999", poolId: poolIdFor(999999) })).status).toBe(404)
  })

  it("400s when poolId does not match the position's pool", async () => {
    await seedPosition(205)
    const res = await createPolicy({ positionId: "205", poolId: poolIdFor(777) })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: "poolId does not match the position's pool" })
  })

  it("rejects a client-supplied chainId that disagrees with the server chain", async () => {
    const poolId = await seedPosition(206)
    const res = await createPolicy({ positionId: "206", poolId, chainId: OTHER_CHAIN_ID })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: "chainId does not match the server chain" })
    const row = await env.DB.prepare("SELECT id FROM position_policies WHERE position_id = '206'").first()
    expect(row).toBeNull()
  })

  it("rejects malformed positionId and poolId", async () => {
    const poolId = await seedPosition(207)
    expect((await createPolicy({ positionId: "207abc", poolId })).status).toBe(400)
    expect((await createPolicy({ positionId: 207, poolId })).status).toBe(400)
    expect((await createPolicy({ positionId: "207", poolId: "0x1234" })).status).toBe(400)
    expect((await createPolicy({ poolId })).status).toBe(400)
  })

  it("rejects invalid JSON bodies", async () => {
    const res = await app.request(
      "/api/v1/tp-sl/policies",
      { method: "POST", headers: await sessionHeaders(), body: "{not-json" },
      testEnv,
    )
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" })
  })
})

describe("POST /api/v1/tp-sl/policies bounds (mutation-checked)", () => {
  it("rejects minDriftBps below 1 and above 10000, accepts both bounds", async () => {
    await seedPosition(301)
    await seedPosition(302)
    await seedPosition(303)
    expect((await createPolicy({ positionId: "301", poolId: poolIdFor(301), minDriftBps: 0 })).status).toBe(400)
    expect((await createPolicy({ positionId: "301", poolId: poolIdFor(301), minDriftBps: 10_001 })).status).toBe(400)
    expect((await createPolicy({ positionId: "301", poolId: poolIdFor(301), minDriftBps: 1.5 })).status).toBe(400)
    expect((await createPolicy({ positionId: "301", poolId: poolIdFor(301), minDriftBps: "500" })).status).toBe(400)

    const low = await createPolicy({ positionId: "302", poolId: poolIdFor(302), minDriftBps: 1 })
    expect(low.status).toBe(201)
    expect(((await low.json()) as PolicyBody).policy.minDriftBps).toBe(1)

    const high = await createPolicy({ positionId: "303", poolId: poolIdFor(303), minDriftBps: 10_000 })
    expect(high.status).toBe(201)
    expect(((await high.json()) as PolicyBody).policy.minDriftBps).toBe(10_000)
  })

  it("rejects cooldownSeconds below 60 and above 86400, accepts both bounds", async () => {
    await seedPosition(304)
    await seedPosition(305)
    await seedPosition(306)
    const below = await createPolicy({ positionId: "304", poolId: poolIdFor(304), cooldownSeconds: 59 })
    expect(below.status).toBe(400)
    await expect(below.json()).resolves.toEqual({
      error: "cooldownSeconds must be an integer from 60 to 86400",
    })
    expect((await createPolicy({ positionId: "304", poolId: poolIdFor(304), cooldownSeconds: 86_401 })).status).toBe(
      400,
    )

    const low = await createPolicy({ positionId: "305", poolId: poolIdFor(305), cooldownSeconds: 60 })
    expect(low.status).toBe(201)
    expect(((await low.json()) as PolicyBody).policy.cooldownSeconds).toBe(60)

    const high = await createPolicy({ positionId: "306", poolId: poolIdFor(306), cooldownSeconds: 86_400 })
    expect(high.status).toBe(201)
    expect(((await high.json()) as PolicyBody).policy.cooldownSeconds).toBe(86_400)
  })
})

describe("GET /api/v1/tp-sl/policies", () => {
  it("lists only the caller's policies on the server chain, filterable by positionId", async () => {
    const headers = await sessionHeaders()
    const res = await app.request("/api/v1/tp-sl/policies", { headers }, testEnv)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { policies: PolicyBody["policy"][]; count: number }
    expect(body.policies.length).toBeGreaterThan(0)
    expect(body.policies.every((p) => p.userAddress === USER && p.chainId === CHAIN_ID)).toBe(true)
    expect(body.policies.some((p) => p.positionId === "201")).toBe(true)

    const filtered = await app.request("/api/v1/tp-sl/policies?positionId=201", { headers }, testEnv)
    const filteredBody = (await filtered.json()) as { policies: PolicyBody["policy"][] }
    expect(filteredBody.policies).toHaveLength(1)
    expect(filteredBody.policies[0]?.positionId).toBe("201")

    const other = await app.request("/api/v1/tp-sl/policies", { headers: await sessionHeaders(OTHER_USER) }, testEnv)
    const otherBody = (await other.json()) as { policies: PolicyBody["policy"][] }
    expect(otherBody.policies.every((p) => p.userAddress === OTHER_USER)).toBe(true)
    expect(otherBody.policies.some((p) => p.positionId === "201")).toBe(false)
  })

  it("400s on a malformed positionId filter", async () => {
    const res = await app.request(
      "/api/v1/tp-sl/policies?positionId=201abc",
      { headers: await sessionHeaders() },
      testEnv,
    )
    expect(res.status).toBe(400)
  })
})

describe("PATCH /api/v1/tp-sl/policies/:id", () => {
  async function policyIdForPosition(positionId: string): Promise<number> {
    const row = await env.DB.prepare("SELECT id FROM position_policies WHERE position_id = ?")
      .bind(positionId)
      .first<{ id: number }>()
    if (!row) throw new Error(`no policy seeded for position ${positionId}`)
    return row.id
  }

  it("updates bounds and toggles isActive, preserving untouched fields", async () => {
    const poolId = await seedPosition(401)
    const created = (await (await createPolicy({ positionId: "401", poolId })).json()) as PolicyBody
    const headers = await sessionHeaders()

    const updated = await app.request(
      `/api/v1/tp-sl/policies/${created.policy.id}`,
      { method: "PATCH", headers, body: JSON.stringify({ minDriftBps: 250 }) },
      testEnv,
    )
    expect(updated.status).toBe(200)
    const updatedBody = (await updated.json()) as PolicyBody
    expect(updatedBody.policy.minDriftBps).toBe(250)
    expect(updatedBody.policy.cooldownSeconds).toBe(3600)

    const toggled = await app.request(
      `/api/v1/tp-sl/policies/${created.policy.id}`,
      { method: "PATCH", headers, body: JSON.stringify({ isActive: false }) },
      testEnv,
    )
    expect(((await toggled.json()) as PolicyBody).policy.isActive).toBe(false)

    const reenabled = await app.request(
      `/api/v1/tp-sl/policies/${created.policy.id}`,
      { method: "PATCH", headers, body: JSON.stringify({ isActive: true, cooldownSeconds: 600 }) },
      testEnv,
    )
    const reenabledBody = (await reenabled.json()) as PolicyBody
    expect(reenabledBody.policy.isActive).toBe(true)
    expect(reenabledBody.policy.cooldownSeconds).toBe(600)
    expect(reenabledBody.policy.minDriftBps).toBe(250)
  })

  it("404s when another wallet patches someone else's policy (id guessing)", async () => {
    const id = await policyIdForPosition("401")
    const res = await app.request(
      `/api/v1/tp-sl/policies/${id}`,
      {
        method: "PATCH",
        headers: await sessionHeaders(OTHER_USER),
        body: JSON.stringify({ isActive: false }),
      },
      testEnv,
    )
    expect(res.status).toBe(404)
  })

  it("400s on empty patches, bad bounds, and non-boolean isActive; 400s on malformed ids", async () => {
    const id = await policyIdForPosition("401")
    const headers = await sessionHeaders()
    const patch = (path: string, body: unknown) =>
      app.request(path, { method: "PATCH", headers, body: JSON.stringify(body) }, testEnv)

    expect((await patch(`/api/v1/tp-sl/policies/${id}`, {})).status).toBe(400)
    expect((await patch(`/api/v1/tp-sl/policies/${id}`, { minDriftBps: 0 })).status).toBe(400)
    expect((await patch(`/api/v1/tp-sl/policies/${id}`, { cooldownSeconds: 30 })).status).toBe(400)
    expect((await patch(`/api/v1/tp-sl/policies/${id}`, { isActive: "false" })).status).toBe(400)
    expect((await patch("/api/v1/tp-sl/policies/401abc", { isActive: false })).status).toBe(400)
    expect((await patch("/api/v1/tp-sl/policies/999999", { isActive: false })).status).toBe(404)
  })
})

describe("DELETE /api/v1/tp-sl/policies/:id", () => {
  it("deletes only the owner's policy; a second delete 404s", async () => {
    const poolId = await seedPosition(501)
    const created = (await (await createPolicy({ positionId: "501", poolId })).json()) as PolicyBody
    const id = created.policy.id

    const asOther = await app.request(
      `/api/v1/tp-sl/policies/${id}`,
      { method: "DELETE", headers: await sessionHeaders(OTHER_USER) },
      testEnv,
    )
    expect(asOther.status).toBe(404)

    const headers = await sessionHeaders()
    const deleted = await app.request(`/api/v1/tp-sl/policies/${id}`, { method: "DELETE", headers }, testEnv)
    expect(deleted.status).toBe(200)
    await expect(deleted.json()).resolves.toEqual({ ok: true })

    const row = await env.DB.prepare("SELECT id FROM position_policies WHERE id = ?").bind(id).first()
    expect(row).toBeNull()

    const again = await app.request(`/api/v1/tp-sl/policies/${id}`, { method: "DELETE", headers }, testEnv)
    expect(again.status).toBe(404)

    const list = await app.request("/api/v1/tp-sl/policies?positionId=501", { headers }, testEnv)
    expect(((await list.json()) as { policies: unknown[] }).policies).toHaveLength(0)
  })
})

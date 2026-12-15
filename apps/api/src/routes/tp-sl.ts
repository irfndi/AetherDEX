/**
 * AetherDEX TP/SL HTTP endpoints — Phase 2
 *
 * POST   /api/v1/tp-sl/orders         — Create a new TP/SL order (auth required)
 * GET    /api/v1/tp-sl/orders/:id     — Get order details (public)
 * DELETE /api/v1/tp-sl/orders/:id     — Cancel an order (auth required, owner only)
 * GET    /api/v1/tp-sl/pools/:poolId  — Get orders for a pool (public)
 * GET    /api/v1/tp-sl/users/:address — Get orders for a user (public)
 * GET    /api/v1/tp-sl/triggerable/:poolId — Get triggerable orders for a pool (public)
 *
 * Auto-recenter policies (position_policies, policy_type 'auto_recenter'):
 * GET    /api/v1/tp-sl/policies          — List caller's policies (auth; ?positionId= filter)
 * POST   /api/v1/tp-sl/policies          — Create a policy for an owned position (auth)
 * PATCH  /api/v1/tp-sl/policies/:id      — Update drift/cooldown or toggle isActive (auth, owner)
 * DELETE /api/v1/tp-sl/policies/:id      — Delete a policy (auth, owner)
 *
 * Execution honesty: an active policy is only CHECKED by the keeper cron →
 * queue path, which queues an `auto_recenter_rebalances` row when drift and
 * cooldown pass. Nothing submits a close/collect/re-mint transaction today
 * (queued rows have no executor); the UI states this instead of promising
 * autonomous rebalancing.
 */

import { Effect, Layer } from "effect"
import { Hono } from "hono"
import { createPublicClient, decodeEventLog, getAddress, http, isAddress } from "viem"
import { type AuthVariables, requireAuth } from "../auth/middleware"
import { makeDbLayer } from "../db/client"
import { parseChainId, parseNonNegativeInteger } from "../lib/chain-id"
import { compactOrders, stripZeroProtocolFee, wantsCompact } from "../lib/compact"
import { runEffect } from "../lib/effect-bridge"
import { ZERO_PROTOCOL_FEE_BREAKDOWN } from "../lib/protocol-fee"
import { circuitBreaker } from "../middleware/circuit-breaker"
import { rateLimit } from "../middleware/rate-limit"
import {
  AutoRecenterService,
  AutoRecenterServiceLive,
  PolicyConflictError,
  PolicyNotFoundError,
  PolicyValidationError,
  validatePolicyBounds,
} from "../services/auto-recenter.service"
import { TpSlService, TpSlServiceLive } from "../services/tp-sl.service"

type Bindings = {
  DB: D1Database
  CACHE: KVNamespace
  STORAGE: R2Bucket
  CHAIN_ID: string
  ENVIRONMENT: string
  RPC_URL?: string
  TPSL_ADDRESS?: string
  AETHER_TPSL_ADDRESS?: string
}

const tpSl = new Hono<{ Bindings: Bindings; Variables: AuthVariables }>()

const tpSlLayer = (db: D1Database) => TpSlServiceLive.pipe(Layer.provide(makeDbLayer(db)))
const autoRecenterLayer = (db: D1Database) => AutoRecenterServiceLive.pipe(Layer.provide(makeDbLayer(db)))
const chainIdFor = (c: { env: Bindings }): number | null => parseChainId(c.env.CHAIN_ID)
const poolIdPattern = /^0x[a-fA-F0-9]{64}$/
const uintPattern = /^[0-9]+$/
const transactionHashPattern = /^0x[a-fA-F0-9]{64}$/
const ORDER_CREATED_ABI = [
  {
    type: "event",
    name: "OrderCreated",
    inputs: [
      { indexed: true, name: "orderId", type: "uint256" },
      { indexed: true, name: "owner", type: "address" },
      { indexed: false, name: "orderType", type: "uint8" },
      { indexed: true, name: "poolId", type: "bytes32" },
      { indexed: false, name: "zeroForOne", type: "bool" },
      { indexed: false, name: "amountIn", type: "uint128" },
      { indexed: false, name: "triggerPriceX18", type: "uint256" },
    ],
  },
] as const

const TPSL_ORDER_ABI = [
  {
    type: "function",
    name: "getOrder",
    stateMutability: "view",
    inputs: [{ name: "orderId", type: "uint256" }],
    outputs: [
      {
        name: "order",
        type: "tuple",
        components: [
          { name: "id", type: "uint256" },
          { name: "owner", type: "address" },
          { name: "orderType", type: "uint8" },
          {
            name: "poolKey",
            type: "tuple",
            components: [
              { name: "currency0", type: "address" },
              { name: "currency1", type: "address" },
              { name: "fee", type: "uint24" },
              { name: "tickSpacing", type: "int24" },
              { name: "hooks", type: "address" },
            ],
          },
          { name: "zeroForOne", type: "bool" },
          { name: "amountIn", type: "uint128" },
          { name: "minAmountOut", type: "uint128" },
          { name: "triggerPriceX18", type: "uint256" },
          { name: "twapWindow", type: "uint32" },
          { name: "slippageBps", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "status", type: "uint8" },
          { name: "createdAt", type: "uint256" },
          { name: "executedAt", type: "uint256" },
        ],
      },
    ],
  },
] as const

// ─── POST /api/v1/tp-sl/orders ─────────────────────────────────────────────

tpSl.post("/orders", requireAuth, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const body = await c.req.json<{
    poolId?: string
    orderType?: string
    zeroForOne?: boolean
    amountIn?: string
    minAmountOut?: string
    triggerPriceX18?: string
    twapWindow?: number
    slippageBps?: number
    deadline?: number
    creationTxHash?: string
  }>()

  if (
    !body.poolId ||
    !body.orderType ||
    body.zeroForOne === undefined ||
    !body.amountIn ||
    !body.minAmountOut ||
    !body.triggerPriceX18 ||
    !body.twapWindow ||
    body.slippageBps === undefined ||
    !body.deadline ||
    !body.creationTxHash
  ) {
    return c.json(
      {
        error:
          "poolId, orderType, zeroForOne, amountIn, minAmountOut, triggerPriceX18, twapWindow, slippageBps, deadline, creationTxHash required",
      },
      400,
    )
  }

  if (
    !poolIdPattern.test(body.poolId) ||
    typeof body.zeroForOne !== "boolean" ||
    !uintPattern.test(body.amountIn) ||
    !uintPattern.test(body.minAmountOut) ||
    !uintPattern.test(body.triggerPriceX18) ||
    !Number.isFinite(body.twapWindow) ||
    !Number.isInteger(body.twapWindow) ||
    !Number.isFinite(body.slippageBps) ||
    !Number.isInteger(body.slippageBps) ||
    body.slippageBps < 0 ||
    !Number.isFinite(body.deadline) ||
    !Number.isInteger(body.deadline) ||
    body.deadline <= Date.now() ||
    !transactionHashPattern.test(body.creationTxHash)
  ) {
    return c.json({ error: "Invalid TP/SL order values" }, 400)
  }

  if (body.orderType !== "take_profit" && body.orderType !== "stop_loss") {
    return c.json({ error: "orderType must be 'take_profit' or 'stop_loss'" }, 400)
  }

  if (body.slippageBps > 500) {
    return c.json({ error: "slippageBps must be <= 500 (5%)" }, 400)
  }

  if (body.twapWindow <= 0 || body.twapWindow > 3600) {
    return c.json({ error: "twapWindow must be between 1 and 3600 seconds" }, 400)
  }

  // At this point all fields are validated as present
  const { poolId, orderType, zeroForOne, amountIn, minAmountOut, triggerPriceX18, twapWindow, slippageBps, deadline } =
    body

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const tpslAddress = bodyAddress(c.env.TPSL_ADDRESS) ?? bodyAddress(c.env.AETHER_TPSL_ADDRESS)
    if (!tpslAddress || !c.env.RPC_URL) {
      return c.json({ error: "TPSL_ADDRESS and RPC_URL are required to verify creationTxHash" }, 503)
    }
    const publicClient = createPublicClient({ transport: http(c.env.RPC_URL) })
    if ((await publicClient.getChainId()) !== chainId) {
      return c.json({ error: "RPC_URL chain does not match CHAIN_ID" }, 503)
    }
    const receipt = await publicClient.getTransactionReceipt({
      hash: body.creationTxHash as `0x${string}`,
    })
    if (receipt.status !== "success") return c.json({ error: "creationTxHash transaction reverted" }, 400)
    const event = receipt.logs
      .filter((log) => log.address.toLowerCase() === tpslAddress.toLowerCase())
      .map((log) => {
        try {
          return decodeEventLog({ abi: ORDER_CREATED_ABI, data: log.data, topics: log.topics })
        } catch {
          return null
        }
      })
      .find((decoded) => decoded?.eventName === "OrderCreated")
    if (!event || event.eventName !== "OrderCreated") return c.json({ error: "No valid OrderCreated event found" }, 400)
    const eventArgs = event.args
    const expectedType = orderType === "take_profit" ? 0 : 1
    if (
      eventArgs.owner.toLowerCase() !== session.userAddress.toLowerCase() ||
      eventArgs.poolId.toLowerCase() !== poolId.toLowerCase() ||
      eventArgs.orderType !== expectedType ||
      eventArgs.zeroForOne !== zeroForOne ||
      eventArgs.amountIn.toString() !== amountIn ||
      eventArgs.triggerPriceX18.toString() !== triggerPriceX18
    ) {
      return c.json({ error: "OrderCreated event does not match the requested TP/SL order" }, 400)
    }
    const onchainOrder = await publicClient.readContract({
      address: tpslAddress,
      abi: TPSL_ORDER_ABI,
      functionName: "getOrder",
      args: [eventArgs.orderId],
    })
    if (
      onchainOrder.id !== eventArgs.orderId ||
      onchainOrder.owner.toLowerCase() !== session.userAddress.toLowerCase() ||
      onchainOrder.orderType !== expectedType ||
      onchainOrder.zeroForOne !== zeroForOne ||
      onchainOrder.amountIn.toString() !== amountIn ||
      onchainOrder.minAmountOut.toString() !== minAmountOut ||
      onchainOrder.triggerPriceX18.toString() !== triggerPriceX18 ||
      Number(onchainOrder.twapWindow) !== twapWindow ||
      onchainOrder.slippageBps.toString() !== String(slippageBps) ||
      onchainOrder.deadline !== BigInt(Math.floor(deadline / 1000)) ||
      onchainOrder.status !== 0
    ) {
      return c.json({ error: "On-chain TP/SL order does not match the requested parameters" }, 400)
    }
    const onchainOrderId = eventArgs.orderId.toString()
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.createOrder({
        userAddress: session.userAddress,
        poolId: poolId.toLowerCase(),
        orderType: orderType as "take_profit" | "stop_loss",
        zeroForOne,
        amountIn,
        minAmountOut,
        triggerPriceX18,
        twapWindow,
        slippageBps,
        deadline,
        onchainOrderId,
        chainId,
      })
    })
    const orderId = await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    // Phase 4 fee invariant: TP/SL is protocol-fee-free (only deposits pay); additive metadata only.
    // BR compact: ?compact=1 drops the immutable zero breakdown (see lib/compact.ts).
    const created = { ok: true, orderId, protocolFee: ZERO_PROTOCOL_FEE_BREAKDOWN }
    return c.json(wantsCompact(c) ? stripZeroProtocolFee(created) : created, 201)
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

function bodyAddress(value: string | undefined): `0x${string}` | null {
  if (!value || !isAddress(value)) return null
  return getAddress(value)
}

// ─── GET /api/v1/tp-sl/orders/:id ───────────────────────────────────────────

tpSl.get("/orders/:id", async (c) => {
  // Digits-only + safe-integer: Number.parseInt silently accepted trailing garbage
  // ("12abc" → 12) and lost precision above 2^53; both must be rejected explicitly.
  const idRaw = c.req.param("id") ?? ""
  if (!uintPattern.test(idRaw) || !Number.isSafeInteger(Number(idRaw))) {
    return c.json({ error: "Invalid order id" }, 400)
  }
  const id = Number(idRaw)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.getOrder(id, chainId)
    })
    const order = await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    if (!order) {
      return c.json({ error: "Order not found" }, 404)
    }
    return c.json({ order })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

// ─── DELETE /api/v1/tp-sl/orders/:id ────────────────────────────────────────

tpSl.delete("/orders/:id", requireAuth, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const idRaw = c.req.param("id") ?? ""
  if (!uintPattern.test(idRaw) || !Number.isSafeInteger(Number(idRaw))) {
    return c.json({ error: "Invalid order id" }, 400)
  }
  const id = Number(idRaw)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.cancelOrder(id, session.userAddress, chainId)
    })
    await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    return c.json({ ok: true })
  } catch (err) {
    const error = err as { _tag?: string }
    if (error._tag === "OrderNotFoundError") {
      return c.json({ error: "Order not found or not owned by you" }, 404)
    }
    if (error._tag === "OrderStateConflictError") {
      return c.json({ error: "Order is no longer pending" }, 409)
    }
    return c.json({ error: String(err) }, 500)
  }
})

// ─── GET /api/v1/tp-sl/pools/:poolId ────────────────────────────────────────

/** BR additive pagination: absent params preserve previous behavior (by-pool unbounded, by-user limit=100). */
function parsePageParams(c: {
  req: { query: (name: string) => string | undefined }
}): { limit?: number; offset: number } | { error: string } {
  const limitRaw = c.req.query("limit")
  const offset = parseNonNegativeInteger(c.req.query("offset") ?? "0")
  if (offset === null) return { error: "offset must be a non-negative integer" }
  if (limitRaw === undefined) return { offset }
  const limit = parseNonNegativeInteger(limitRaw)
  if (limit === null || limit < 1 || limit > 500) return { error: "limit must be an integer from 1 to 500" }
  return { limit, offset }
}

tpSl.get("/pools/:poolId", async (c) => {
  const poolId = c.req.param("poolId")
  if (!/^0x[a-fA-F0-9]{64}$/.test(poolId)) {
    return c.json({ error: "Invalid poolId (must be 0x + 64 hex chars)" }, 400)
  }
  const page = parsePageParams(c)
  if ("error" in page) return c.json({ error: page.error }, 400)

  const status = c.req.query("status") as string | undefined
  const validStatuses = ["pending", "triggered", "executed", "cancelled", "expired"] as const
  type ValidStatus = (typeof validStatuses)[number]
  const validatedStatus =
    status !== undefined && validStatuses.includes(status as ValidStatus) ? (status as ValidStatus) : undefined

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.listByPool(poolId.toLowerCase(), chainId, validatedStatus, page.limit, page.offset)
    })
    const orders = await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    if (wantsCompact(c)) {
      return c.json(compactOrders(orders, { chainId, poolId: poolId.toLowerCase() }))
    }
    return c.json({ orders, count: orders.length })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

// ─── GET /api/v1/tp-sl/users/:address ───────────────────────────────────────

tpSl.get("/users/:address", async (c) => {
  const address = c.req.param("address")
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return c.json({ error: "Invalid address" }, 400)
  }
  const page = parsePageParams(c)
  if ("error" in page) return c.json({ error: page.error }, 400)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.listByUser(address, chainId, page.limit ?? 100, page.offset)
    })
    const orders = await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    if (wantsCompact(c)) return c.json(compactOrders(orders, { chainId }))
    return c.json({ orders, count: orders.length })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

// ─── GET /api/v1/tp-sl/triggerable/:poolId ──────────────────────────────────

tpSl.get("/triggerable/:poolId", async (c) => {
  const poolId = c.req.param("poolId")
  if (!/^0x[a-fA-F0-9]{64}$/.test(poolId)) {
    return c.json({ error: "Invalid poolId (must be 0x + 64 hex chars)" }, 400)
  }

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const tpSlService = yield* TpSlService
      return yield* tpSlService.getTriggerableOrders(poolId.toLowerCase(), chainId)
    })
    const orders = await runEffect(program.pipe(Effect.provide(tpSlLayer(c.env.DB))))
    if (wantsCompact(c)) {
      return c.json(compactOrders(orders, { chainId, poolId: poolId.toLowerCase() }))
    }
    return c.json({ orders, count: orders.length })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

// ─── Auto-recenter policies ─────────────────────────────────────────────────
// Authenticated, chain-qualified CRUD over position_policies. The chain is
// always the server-configured CHAIN_ID (the chain the keeper cron ticks on);
// a client-supplied chainId that disagrees is rejected, never trusted.

const policyWriteGuards = [rateLimit(), circuitBreaker({ name: "auto-recenter-policy" }), requireAuth] as const

function policyIdFrom(c: { req: { param: (name: string) => string | undefined } }): number | null {
  const raw = c.req.param("id") ?? ""
  if (!uintPattern.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) return null
  return Number(raw)
}

function policyErrorResponse(c: { json: (body: unknown, status?: number) => Response }, err: unknown): Response {
  // _tag match (like the tp-sl order handlers) plus instanceof for direct calls.
  const tag = (err as { _tag?: string } | null)?._tag
  const message = err instanceof Error ? err.message : (err as { message?: string } | null)?.message
  if (tag === "PolicyValidationError" || err instanceof PolicyValidationError) {
    return c.json({ error: message ?? "Invalid policy values" }, 400)
  }
  if (tag === "PolicyConflictError" || err instanceof PolicyConflictError) {
    return c.json({ error: message ?? "Policy conflict" }, 409)
  }
  if (tag === "PolicyNotFoundError" || err instanceof PolicyNotFoundError) {
    return c.json({ error: message ?? "Policy not found" }, 404)
  }
  console.error("Auto-recenter policy error:", err)
  return c.json({ error: "Internal server error" }, 500)
}

async function readJsonObject(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return null
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null
  return body as Record<string, unknown>
}

// GET /api/v1/tp-sl/policies — caller's policies (session-scoped; no address param is trusted)
tpSl.get("/policies", requireAuth, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const positionId = c.req.query("positionId")
  if (positionId !== undefined && (!/^[1-9]\d*$/.test(positionId) || !Number.isSafeInteger(Number(positionId)))) {
    return c.json({ error: "positionId must be a positive integer string" }, 400)
  }

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const autoRecenter = yield* AutoRecenterService
      return yield* autoRecenter.listPoliciesByUser(session.userAddress, chainId, positionId)
    })
    const policies = await runEffect(program.pipe(Effect.provide(autoRecenterLayer(c.env.DB))))
    return c.json({ policies, count: policies.length })
  } catch (err) {
    return policyErrorResponse(c, err)
  }
})

// POST /api/v1/tp-sl/policies — create a policy for an owned, active position
tpSl.post("/policies", ...policyWriteGuards, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  const body = await readJsonObject(c)
  if (!body) return c.json({ error: "Invalid JSON body" }, 400)

  const { positionId, poolId, minDriftBps, cooldownSeconds } = body
  if (typeof positionId !== "string" || !/^[1-9]\d*$/.test(positionId) || !Number.isSafeInteger(Number(positionId))) {
    return c.json({ error: "positionId must be a positive integer string" }, 400)
  }
  if (typeof poolId !== "string" || !poolIdPattern.test(poolId)) {
    return c.json({ error: "Invalid poolId (must be 0x + 64 hex chars)" }, 400)
  }
  if (body.chainId !== undefined && body.chainId !== chainId) {
    return c.json({ error: "chainId does not match the server chain" }, 400)
  }
  const boundsError = validatePolicyBounds({ minDriftBps, cooldownSeconds })
  if (boundsError) return c.json({ error: boundsError }, 400)

  try {
    const program = Effect.gen(function* () {
      const autoRecenter = yield* AutoRecenterService
      return yield* autoRecenter.createPolicy({
        userAddress: session.userAddress,
        positionId,
        poolId: poolId.toLowerCase(),
        ...(typeof minDriftBps === "number" ? { minDriftBps } : {}),
        ...(typeof cooldownSeconds === "number" ? { cooldownSeconds } : {}),
        chainId,
      })
    })
    const policy = await runEffect(program.pipe(Effect.provide(autoRecenterLayer(c.env.DB))))
    return c.json({ policy }, 201)
  } catch (err) {
    return policyErrorResponse(c, err)
  }
})

// PATCH /api/v1/tp-sl/policies/:id — update drift/cooldown and/or toggle isActive (owner only)
tpSl.patch("/policies/:id", ...policyWriteGuards, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const policyId = policyIdFrom(c)
  if (policyId === null) return c.json({ error: "Invalid policy id" }, 400)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  const body = await readJsonObject(c)
  if (!body) return c.json({ error: "Invalid JSON body" }, 400)

  const { minDriftBps, cooldownSeconds, isActive } = body
  if (minDriftBps === undefined && cooldownSeconds === undefined && isActive === undefined) {
    return c.json({ error: "Provide at least one of minDriftBps, cooldownSeconds, isActive" }, 400)
  }
  const boundsError = validatePolicyBounds({ minDriftBps, cooldownSeconds })
  if (boundsError) return c.json({ error: boundsError }, 400)
  if (isActive !== undefined && typeof isActive !== "boolean") {
    return c.json({ error: "isActive must be a boolean" }, 400)
  }

  try {
    const program = Effect.gen(function* () {
      const autoRecenter = yield* AutoRecenterService
      return yield* autoRecenter.updatePolicy(policyId, session.userAddress, chainId, {
        ...(typeof minDriftBps === "number" ? { minDriftBps } : {}),
        ...(typeof cooldownSeconds === "number" ? { cooldownSeconds } : {}),
        ...(typeof isActive === "boolean" ? { isActive } : {}),
      })
    })
    const policy = await runEffect(program.pipe(Effect.provide(autoRecenterLayer(c.env.DB))))
    return c.json({ policy })
  } catch (err) {
    return policyErrorResponse(c, err)
  }
})

// DELETE /api/v1/tp-sl/policies/:id — delete a policy (owner only)
tpSl.delete("/policies/:id", ...policyWriteGuards, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const policyId = policyIdFrom(c)
  if (policyId === null) return c.json({ error: "Invalid policy id" }, 400)

  const chainId = chainIdFor(c)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  try {
    const program = Effect.gen(function* () {
      const autoRecenter = yield* AutoRecenterService
      return yield* autoRecenter.deletePolicy(policyId, session.userAddress, chainId)
    })
    await runEffect(program.pipe(Effect.provide(autoRecenterLayer(c.env.DB))))
    return c.json({ ok: true })
  } catch (err) {
    return policyErrorResponse(c, err)
  }
})

export { tpSl }

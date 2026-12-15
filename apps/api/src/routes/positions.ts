/**
 * AetherDEX Liquidity Positions HTTP endpoints — Phase 0 G3
 *
 * GET /api/v1/users/:address/positions — public, list user's active LP positions
 * POST /api/v1/positions — auth required, record a new LP position
 *
 * Resolved through PositionService (Effect) — no raw D1 access in handlers.
 */

import { Effect, Layer } from "effect"
import { Hono } from "hono"
import { getAddress } from "viem"
import { type AuthVariables, requireAuth } from "../auth/middleware"
import { makeDbLayer } from "../db/client"
import { parseChainId, parseNonNegativeInteger } from "../lib/chain-id"
import { compactPositions, wantsCompact } from "../lib/compact"
import { runEffect } from "../lib/effect-bridge"
import { circuitBreaker } from "../middleware/circuit-breaker"
import { rateLimit } from "../middleware/rate-limit"
import { PositionService, PositionServiceLive } from "../services/position.service"
import { readV3PositionState } from "../services/v3-position-reader.service"
import {
  isValidV4TokenId,
  V4PositionReadError,
  V4PositionReader,
  V4PositionReaderDeps,
  V4PositionReaderLive,
} from "../services/v4-position-reader.service"

type Bindings = {
  DB: D1Database
  CACHE: KVNamespace
  STORAGE: R2Bucket
  CHAIN_ID: string
  ENVIRONMENT: string
  RPC_URL: string
  POSITION_MANAGER_ADDRESS: string
  V3_POSITION_MANAGER_ADDRESS: string
}

const positions = new Hono<{ Bindings: Bindings; Variables: AuthVariables }>()

const positionLayer = (db: D1Database) => PositionServiceLive.pipe(Layer.provide(makeDbLayer(db)))

/**
 * GET /api/v1/users/:address/positions
 * Get all active LP positions for a user (public — anyone can view)
 */
positions.get("/users/:address/positions", async (c) => {
  const address = c.req.param("address")
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return c.json({ error: "Invalid address" }, 400)
  }
  // BR: additive pagination (defaults preserve the previous fixed limit=100).
  const requestedLimit = parseNonNegativeInteger(c.req.query("limit") ?? "100")
  const offset = parseNonNegativeInteger(c.req.query("offset") ?? "0")
  if (requestedLimit === null || requestedLimit < 1 || requestedLimit > 200) {
    return c.json({ error: "limit must be an integer from 1 to 200" }, 400)
  }
  if (offset === null) return c.json({ error: "offset must be a non-negative integer" }, 400)

  try {
    const chainId = Number(c.env.CHAIN_ID)
    if (!Number.isSafeInteger(chainId) || chainId <= 0) return c.json({ error: "Invalid chain configuration" }, 500)
    const program = Effect.gen(function* () {
      const positionService = yield* PositionService
      return yield* positionService.listByUser(address, requestedLimit, chainId, offset)
    })
    const list = await runEffect(program.pipe(Effect.provide(positionLayer(c.env.DB))))
    // BR compact v1 (opt-in): hoisted user/chainId + deduped pool join map.
    // Envelope user uses the rows' exact stored address (query filters on it verbatim).
    if (wantsCompact(c)) {
      return c.json(compactPositions(list, { chainId, user: list[0]?.userAddress ?? address }))
    }
    return c.json({ positions: list, count: list.length })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

/**
 * GET /api/v1/users/:address/profitability
 * Public, chain-qualified profitability inputs for a wallet's active
 * positions (0012 retained data). NULL 0012 fields are reported as data
 * gaps, never estimated. Bounded by `limit` (1..200, default 100); the
 * portfolio aggregate covers only the returned bounded set.
 */
positions.get("/users/:address/profitability", async (c) => {
  const address = c.req.param("address")
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return c.json({ error: "Invalid address" }, 400)
  }
  const requestedLimit = parseNonNegativeInteger(c.req.query("limit") ?? "100")
  if (requestedLimit === null || requestedLimit < 1 || requestedLimit > 200) {
    return c.json({ error: "limit must be an integer from 1 to 200" }, 400)
  }
  const chainId = parseChainId(c.env.CHAIN_ID)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)
  try {
    const program = Effect.gen(function* () {
      const positionService = yield* PositionService
      return yield* positionService.getProfitabilityByUser(address, chainId, requestedLimit)
    })
    const profitability = await runEffect(program.pipe(Effect.provide(positionLayer(c.env.DB))))
    return c.json(profitability)
  } catch {
    return c.json({ error: "Unable to load profitability" }, 500)
  }
})

/**
 * POST /api/v1/positions
 * Record a new LP position (requires auth — user records their own position)
 */
positions.post("/positions", rateLimit(), circuitBreaker({ name: "positions" }), requireAuth, async (c) => {
  const session = c.get("session")
  if (!session) return c.json({ error: "Unauthorized" }, 401)

  const body = await c.req.json<{
    protocol?: "v3" | "v4"
    tokenId?: string
    poolId?: string
    tickLower?: number
    tickUpper?: number
    liquidity?: string
    amount0?: string
    amount1?: string
  }>()

  if (!body.poolId || body.tickLower === undefined || body.tickUpper === undefined || !body.liquidity) {
    return c.json({ error: "poolId, tickLower, tickUpper, liquidity required" }, 400)
  }

  const chainId = parseChainId(c.env.CHAIN_ID)
  if (chainId === null) return c.json({ error: "Invalid chain configuration" }, 500)

  const { poolId, tickLower, tickUpper, liquidity } = body

  // Format validation: fabricated or malformed values must not be persisted and
  // later served back by the public GET positions endpoint.
  const POOL_KEY_RE = /^0x[a-fA-F0-9]{64}$/
  const UINT_RE = /^\d+$/
  const TICK_MIN = -887_272
  const TICK_MAX = 887_272
  if (
    !POOL_KEY_RE.test(poolId) ||
    !Number.isInteger(tickLower) ||
    tickLower < TICK_MIN ||
    tickLower > TICK_MAX ||
    !Number.isInteger(tickUpper) ||
    tickUpper < TICK_MIN ||
    tickUpper > TICK_MAX ||
    tickLower >= tickUpper ||
    !UINT_RE.test(liquidity)
  ) {
    return c.json({ error: "Invalid position values (poolId, ticks, or liquidity)" }, 400)
  }
  if (body.protocol !== undefined && body.protocol !== "v3" && body.protocol !== "v4") {
    return c.json({ error: "protocol must be 'v3' or 'v4'" }, 400)
  }
  if (body.tokenId !== undefined && !UINT_RE.test(body.tokenId)) {
    return c.json({ error: "Invalid tokenId (must be a non-negative integer string)" }, 400)
  }

  try {
    const program = Effect.gen(function* () {
      const positionService = yield* PositionService
      return yield* positionService.recordPosition({
        userAddress: session.userAddress,
        chainId,
        protocol: body.protocol,
        tokenId: body.tokenId,
        poolId,
        tickLower,
        tickUpper,
        liquidity,
        amount0: body.amount0 ?? "0",
        amount1: body.amount1 ?? "0",
      })
    })
    const positionId = await runEffect(program.pipe(Effect.provide(positionLayer(c.env.DB))))
    return c.json({ ok: true, positionId })
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

positions.post("/:tokenId/reconcile", rateLimit(), circuitBreaker({ name: "positions" }), requireAuth, async (c) => {
  const session = c.get("session")
  const tokenId = c.req.param("tokenId")
  const chainId = Number(c.env.CHAIN_ID)
  if (!session) return c.json({ error: "Unauthorized" }, 401)
  if (typeof tokenId !== "string" || !/^\d+$/.test(tokenId)) return c.json({ error: "Invalid token id" }, 400)
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return c.json({ error: "Invalid chain configuration" }, 500)
  const rpcUrl = c.env.RPC_URL
  const managerAddress = c.env.V3_POSITION_MANAGER_ADDRESS
  if (!rpcUrl || !/^0x[a-fA-F0-9]{40}$/.test(managerAddress ?? "")) {
    return c.json({ error: "V3 position reconciliation is not configured" }, 503)
  }
  try {
    const onchain = await readV3PositionState({
      rpcUrl,
      managerAddress: getAddress(managerAddress),
      chainId,
      tokenId,
    })
    if (onchain.owner.toLowerCase() !== session.userAddress.toLowerCase() || onchain.liquidity === 0n) {
      return c.json({ error: "Position is not owned by the authenticated wallet" }, 403)
    }
    const program = Effect.gen(function* () {
      const positionService = yield* PositionService
      return yield* positionService.reconcileV3Position(session.userAddress, tokenId, chainId)
    })
    const position = await runEffect(program.pipe(Effect.provide(positionLayer(c.env.DB))))
    return position ? c.json({ position }) : c.json({ error: "Position not indexed for this owner" }, 404)
  } catch (err) {
    return c.json({ error: String(err) }, 500)
  }
})

positions.post(
  "/positions/v4/:tokenId/reconcile",
  rateLimit(),
  circuitBreaker({ name: "positions" }),
  requireAuth,
  async (c) => {
    const session = c.get("session")
    const tokenId = c.req.param("tokenId")
    const chainId = Number(c.env.CHAIN_ID)
    if (!session) return c.json({ error: "Unauthorized" }, 401)
    if (typeof tokenId !== "string" || !isValidV4TokenId(tokenId)) return c.json({ error: "Invalid token id" }, 400)
    if (!Number.isSafeInteger(chainId) || chainId <= 0) return c.json({ error: "Invalid chain configuration" }, 500)
    const rpcUrl = c.env.RPC_URL
    const managerAddress = c.env.POSITION_MANAGER_ADDRESS
    if (!rpcUrl || !/^0x[a-fA-F0-9]{40}$/.test(managerAddress ?? "")) {
      return c.json({ error: "V4 position reconciliation is not configured" }, 503)
    }
    try {
      const readerLayer = V4PositionReaderLive.pipe(
        Layer.provide(
          Layer.succeed(V4PositionReaderDeps, {
            rpcUrl,
            managerAddress: getAddress(managerAddress),
            chainId,
          }),
        ),
      )
      const state = await runEffect(
        Effect.gen(function* () {
          const reader = yield* V4PositionReader
          return yield* reader.read(tokenId)
        }).pipe(Effect.provide(readerLayer)),
      )
      // Ownership mismatch is a client authorization failure (403), not an upstream
      // read failure — mirror the V3 reconcile path instead of 502.
      if (state.owner.toLowerCase() !== session.userAddress.toLowerCase()) {
        return c.json({ error: "Position is not owned by the authenticated wallet" }, 403)
      }
      const program = Effect.gen(function* () {
        const positionService = yield* PositionService
        const positionId = yield* positionService.reconcileV4Position(session.userAddress, tokenId, chainId, state)
        return { positionId, state }
      })
      const result = await runEffect(program.pipe(Effect.provide(positionLayer(c.env.DB))))
      if (result.positionId === null) return c.json({ error: "Position not indexed for this owner" }, 404)
      return c.json({
        ok: true,
        positionId: result.positionId,
        tokenId,
        state: {
          owner: result.state.owner,
          poolKey: result.state.poolKey,
          tickLower: result.state.tickLower,
          tickUpper: result.state.tickUpper,
          liquidity: result.state.liquidity.toString(),
        },
      })
    } catch (err) {
      if (err instanceof V4PositionReadError) return c.json({ error: "Unable to read v4 position state" }, 502)
      return c.json({ error: "Unable to reconcile v4 position" }, 500)
    }
  },
)

export { positions }

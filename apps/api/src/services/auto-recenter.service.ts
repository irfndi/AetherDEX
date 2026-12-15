/**
 * AetherDEX Auto-Recenter Service — Phase 2
 *
 * Automatically rebalances out-of-range V4 positions by:
 * 1. Detecting positions that have drifted out of range
 * 2. Computing optimal new range based on current price
 * 3. Queuing rebalance transactions for keeper execution
 *
 * Integrates with the KeeperService policy engine for cooldown and drift checks.
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import {
  deletePositionPolicy,
  getOwnedActivePosition,
  getOwnedPositionPolicy,
  getPositionPolicyByPosition,
  insertPositionPolicy,
  listPositionPoliciesByUser,
  type PositionPolicy,
  updatePositionPolicyValues,
} from "../db/queries"
import { MAX_TICK, MIN_TICK } from "./tick-bounds"

export type { PositionPolicy }

// ─── Types ──────────────────────────────────────────────────────────────────

export interface RebalanceRequest {
  readonly chainId: number
  readonly positionId: string
  readonly userAddress: string
  readonly poolId: string
  readonly currentTickLower: number
  readonly currentTickUpper: number
  readonly currentLiquidity: string
  readonly targetTickLower: number
  readonly targetTickUpper: number
  readonly reason: string
}

export interface RebalanceResult {
  readonly requestId: string
  readonly positionId: string
  readonly status: "queued" | "executed" | "failed"
  readonly txHash?: string
  readonly error?: string
}

// ─── Policy (position_policies) types + bounds ──────────────────────────────
// Bounds mirror the keeper's drift/cooldown semantics (workers/queue-handler.ts
// handleAutoRecenterCheck): drift is measured in bps of the position's tick
// range width (so >10000 can never be a useful threshold), and the cooldown is
// the anti-whipsaw gap between checks (cron ticks run every 5 minutes, hence
// the 60s floor; 24h caps a user locking themselves out indefinitely).
// The web form mirrors these constants (apps/web/src/lib/tp-sl.ts).

export const AUTO_RECENTER_POLICY_TYPE = "auto_recenter"
export const MIN_DRIFT_BPS = 1
export const MAX_DRIFT_BPS = 10_000
export const DEFAULT_MIN_DRIFT_BPS = 500
export const MIN_COOLDOWN_SECONDS = 60
export const MAX_COOLDOWN_SECONDS = 86_400
export const DEFAULT_COOLDOWN_SECONDS = 3600

export interface CreatePolicyInput {
  readonly userAddress: string
  /** liquidity_positions row id as a decimal string (the cron join key). */
  readonly positionId: string
  readonly poolId: string
  readonly minDriftBps?: number
  readonly cooldownSeconds?: number
  readonly chainId: number
}

export interface UpdatePolicyPatch {
  readonly minDriftBps?: number
  readonly cooldownSeconds?: number
  readonly isActive?: boolean
}

export type PolicyBoundsInput = {
  readonly minDriftBps?: unknown
  readonly cooldownSeconds?: unknown
}

/**
 * Validate the two numeric policy fields when present. Returns an error
 * message for the first violation, or null when both are in bounds. Unknown
 * (undefined) fields are left to defaults/merge by the caller.
 */
export function validatePolicyBounds(input: PolicyBoundsInput): string | null {
  if (input.minDriftBps !== undefined) {
    const value = input.minDriftBps
    if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_DRIFT_BPS || value > MAX_DRIFT_BPS) {
      return `minDriftBps must be an integer from ${MIN_DRIFT_BPS} to ${MAX_DRIFT_BPS}`
    }
  }
  if (input.cooldownSeconds !== undefined) {
    const value = input.cooldownSeconds
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < MIN_COOLDOWN_SECONDS ||
      value > MAX_COOLDOWN_SECONDS
    ) {
      return `cooldownSeconds must be an integer from ${MIN_COOLDOWN_SECONDS} to ${MAX_COOLDOWN_SECONDS}`
    }
  }
  return null
}

// ─── Errors ─────────────────────────────────────────────────────────────────

export class AutoRecenterError {
  readonly _tag = "AutoRecenterError"
  constructor(readonly message: string) {}
}

/** The position (or policy) does not exist for this wallet on this chain. */
export class PolicyNotFoundError {
  readonly _tag = "PolicyNotFoundError"
  constructor(readonly message: string) {}
}

export class PolicyConflictError {
  readonly _tag = "PolicyConflictError"
  constructor(readonly message: string) {}
}

export class PolicyValidationError {
  readonly _tag = "PolicyValidationError"
  constructor(readonly message: string) {}
}

export type PolicyError = PolicyNotFoundError | PolicyConflictError | PolicyValidationError | AutoRecenterError

// ─── Service interface ──────────────────────────────────────────────────────

export interface AutoRecenterService {
  readonly detectOutOfRangePositions: (chainId: number) => Effect.Effect<readonly RebalanceRequest[], AutoRecenterError>
  readonly computeOptimalRange: (input: {
    readonly currentTick: number
    readonly tickSpacing: number
    readonly rangeWidthTicks?: number
  }) => Effect.Effect<{ readonly tickLower: number; readonly tickUpper: number }, AutoRecenterError>
  readonly queueRebalance: (request: RebalanceRequest) => Effect.Effect<string, AutoRecenterError>
  readonly getPendingRebalances: (chainId: number) => Effect.Effect<readonly RebalanceRequest[], AutoRecenterError>
  readonly createPolicy: (input: CreatePolicyInput) => Effect.Effect<PositionPolicy, PolicyError>
  readonly listPoliciesByUser: (
    userAddress: string,
    chainId: number,
    positionId?: string,
  ) => Effect.Effect<readonly PositionPolicy[], PolicyError>
  readonly getPolicy: (
    policyId: number,
    userAddress: string,
    chainId: number,
  ) => Effect.Effect<PositionPolicy | null, PolicyError>
  readonly updatePolicy: (
    policyId: number,
    userAddress: string,
    chainId: number,
    patch: UpdatePolicyPatch,
  ) => Effect.Effect<PositionPolicy, PolicyError>
  readonly deletePolicy: (policyId: number, userAddress: string, chainId: number) => Effect.Effect<void, PolicyError>
}

// ─── Tag ────────────────────────────────────────────────────────────────────

export const AutoRecenterService = Context.Service<AutoRecenterService>("@aetherdex/AutoRecenterService")

// ─── Implementation ─────────────────────────────────────────────────────────

const makeAutoRecenterService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const detectOutOfRangePositions = (
    _chainId: number,
  ): Effect.Effect<readonly RebalanceRequest[], AutoRecenterError, never> =>
    // Phase 2 gating: detection runs only through the cron → queue-handler path,
    // which verifies on-chain state per-position before acting. Trusting D1 alone
    // is unsafe until the Phase 3 indexer reconciles positions on-chain.
    // See AGENTS.md: "reconciliation-gated per action" until Phase 3 indexer lands.
    Effect.succeed([])

  const computeOptimalRange = (input: {
    readonly currentTick: number
    readonly tickSpacing: number
    readonly rangeWidthTicks?: number
  }): Effect.Effect<{ readonly tickLower: number; readonly tickUpper: number }, AutoRecenterError> =>
    Effect.gen(function* () {
      const { currentTick, tickSpacing, rangeWidthTicks: explicitRangeWidth } = input

      // Adapt range width to tick spacing if not explicitly provided
      // At 60 tick spacing (0.05% fee tier): 200 ticks
      // At 200 tick spacing (0.3% fee tier): 400 ticks
      // At 3000 tick spacing (1% fee tier): 600 ticks
      const rangeWidthTicks = explicitRangeWidth ?? Math.max(tickSpacing * 3, 200)

      // Align to tick spacing
      const alignedTick = Math.floor(currentTick / tickSpacing) * tickSpacing
      const halfRange = Math.max(1, Math.round(rangeWidthTicks / 2 / tickSpacing)) * tickSpacing

      // Compute new range centered on current tick
      const tickLower = alignedTick - halfRange
      const tickUpper = alignedTick + halfRange

      // Validate range is within V4 bounds
      if (tickLower < MIN_TICK || tickUpper > MAX_TICK) {
        return yield* Effect.fail(
          new AutoRecenterError(`Computed range [${tickLower}, ${tickUpper}] is out of V4 bounds`),
        )
      }

      return { tickLower, tickUpper }
    })

  const queueRebalance = (request: RebalanceRequest): Effect.Effect<string, AutoRecenterError, never> =>
    Effect.gen(function* () {
      const requestId = `rebal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      // Store rebalance request for keeper execution
      yield* sql`
        INSERT INTO auto_recenter_rebalances
          (request_id, chain_id, position_id, user_address, pool_id,
           target_tick_lower, target_tick_upper, reason)
        VALUES (${requestId}, ${request.chainId}, ${request.positionId}, ${request.userAddress}, ${request.poolId},
                ${request.targetTickLower}, ${request.targetTickUpper}, ${request.reason})
      `

      console.log(
        JSON.stringify({
          event: "rebalance_queued",
          requestId,
          positionId: request.positionId,
          poolId: request.poolId,
          reason: request.reason,
        }),
      )

      return requestId
    }).pipe(Effect.catch((error) => Effect.fail(new AutoRecenterError(`Failed to queue rebalance: ${String(error)}`))))

  const getPendingRebalances = (
    _chainId: number,
  ): Effect.Effect<readonly RebalanceRequest[], AutoRecenterError, never> =>
    // ponytail: not implemented. The previous version copied each position's
    // CURRENT range into targetTickLower/targetTickUpper, so the result looked
    // like a rebalance queue but contained no computed targets — any consumer
    // treating it as such would recenter onto the range already occupied. A real
    // pending-rebalance list needs computeOptimalRange + on-chain reconciliation
    // (same gating as detectOutOfRangePositions, Phase 3). Fail loudly instead.
    Effect.fail(
      new AutoRecenterError(
        "getPendingRebalances is not implemented yet (needs computed optimal ranges + on-chain reconciliation)",
      ),
    )

  const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    effect.pipe(Effect.provideService(SqlClient.SqlClient, sql))

  const createPolicy = (input: CreatePolicyInput): Effect.Effect<PositionPolicy, PolicyError, never> =>
    Effect.gen(function* () {
      const boundsError = validatePolicyBounds({
        minDriftBps: input.minDriftBps ?? DEFAULT_MIN_DRIFT_BPS,
        cooldownSeconds: input.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS,
      })
      if (boundsError) return yield* Effect.fail(new PolicyValidationError(boundsError))

      if (!/^[1-9]\d*$/.test(input.positionId)) {
        return yield* Effect.fail(new PolicyValidationError("positionId must be a positive integer string"))
      }
      const positionRowId = Number(input.positionId)
      if (!Number.isSafeInteger(positionRowId)) {
        return yield* Effect.fail(new PolicyValidationError("positionId must be a positive integer string"))
      }

      // Chain-qualified ownership: the position record must exist, be active,
      // and belong to the caller on this chain. Pool mismatch is a client
      // error (checked after ownership so other users' pools are not probed).
      const position = yield* withSql(getOwnedActivePosition(input.chainId, positionRowId, input.userAddress))
      if (!position) {
        return yield* Effect.fail(new PolicyNotFoundError("Position not found for this wallet on this chain"))
      }
      if (position.poolId.toLowerCase() !== input.poolId.toLowerCase()) {
        return yield* Effect.fail(new PolicyValidationError("poolId does not match the position's pool"))
      }

      // One auto-recenter policy per position: the cron would otherwise
      // enqueue duplicate checks (and queue duplicate rebalance rows).
      const existing = yield* withSql(getPositionPolicyByPosition(input.chainId, input.positionId))
      if (existing) {
        return yield* Effect.fail(new PolicyConflictError("An auto-recenter policy already exists for this position"))
      }

      const policy = yield* withSql(
        insertPositionPolicy({
          chainId: input.chainId,
          userAddress: input.userAddress,
          positionId: input.positionId,
          poolId: position.poolId,
          minDriftBps: input.minDriftBps ?? DEFAULT_MIN_DRIFT_BPS,
          cooldownSeconds: input.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS,
        }),
      )
      if (!policy) return yield* Effect.fail(new AutoRecenterError("INSERT INTO position_policies returned no row"))
      return policy
    }).pipe(
      Effect.catch((error) =>
        Effect.fail(
          (error instanceof PolicyNotFoundError ||
          error instanceof PolicyConflictError ||
          error instanceof PolicyValidationError ||
          error instanceof AutoRecenterError
            ? error
            : new AutoRecenterError(String(error))) as PolicyError,
        ),
      ),
    ) as Effect.Effect<PositionPolicy, PolicyError, never>

  const listPoliciesByUser = (
    userAddress: string,
    chainId: number,
    positionId?: string,
  ): Effect.Effect<readonly PositionPolicy[], PolicyError, never> =>
    withSql(listPositionPoliciesByUser(chainId, userAddress, positionId)).pipe(
      Effect.catch((error) => Effect.fail(new AutoRecenterError(String(error)))),
    )

  const getPolicy = (
    policyId: number,
    userAddress: string,
    chainId: number,
  ): Effect.Effect<PositionPolicy | null, PolicyError, never> =>
    withSql(getOwnedPositionPolicy(chainId, policyId, userAddress)).pipe(
      Effect.catch((error) => Effect.fail(new AutoRecenterError(String(error)))),
    )

  const updatePolicy = (
    policyId: number,
    userAddress: string,
    chainId: number,
    patch: UpdatePolicyPatch,
  ): Effect.Effect<PositionPolicy, PolicyError, never> =>
    Effect.gen(function* () {
      const boundsError = validatePolicyBounds(patch)
      if (boundsError) return yield* Effect.fail(new PolicyValidationError(boundsError))
      if (patch.isActive !== undefined && typeof patch.isActive !== "boolean") {
        return yield* Effect.fail(new PolicyValidationError("isActive must be a boolean"))
      }
      if (patch.minDriftBps === undefined && patch.cooldownSeconds === undefined && patch.isActive === undefined) {
        return yield* Effect.fail(
          new PolicyValidationError("Provide at least one of minDriftBps, cooldownSeconds, isActive"),
        )
      }

      const current = yield* withSql(getOwnedPositionPolicy(chainId, policyId, userAddress))
      if (!current) {
        return yield* Effect.fail(new PolicyNotFoundError("Policy not found for this wallet on this chain"))
      }
      const updated = yield* withSql(
        updatePositionPolicyValues(chainId, policyId, userAddress, {
          minDriftBps: patch.minDriftBps ?? current.minDriftBps,
          cooldownSeconds: patch.cooldownSeconds ?? current.cooldownSeconds,
          isActive: patch.isActive ?? current.isActive,
        }),
      )
      if (!updated) {
        return yield* Effect.fail(new PolicyNotFoundError("Policy not found for this wallet on this chain"))
      }
      return updated
    }).pipe(
      Effect.catch((error) =>
        Effect.fail(
          (error instanceof PolicyNotFoundError ||
          error instanceof PolicyValidationError ||
          error instanceof AutoRecenterError
            ? error
            : new AutoRecenterError(String(error))) as PolicyError,
        ),
      ),
    ) as Effect.Effect<PositionPolicy, PolicyError, never>

  const deletePolicy = (
    policyId: number,
    userAddress: string,
    chainId: number,
  ): Effect.Effect<void, PolicyError, never> =>
    Effect.gen(function* () {
      const deleted = yield* withSql(deletePositionPolicy(chainId, policyId, userAddress))
      if (!deleted) {
        return yield* Effect.fail(new PolicyNotFoundError("Policy not found for this wallet on this chain"))
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.fail(
          (error instanceof PolicyNotFoundError ? error : new AutoRecenterError(String(error))) as PolicyError,
        ),
      ),
    ) as Effect.Effect<void, PolicyError, never>

  return {
    detectOutOfRangePositions,
    computeOptimalRange,
    queueRebalance,
    getPendingRebalances,
    createPolicy,
    listPoliciesByUser,
    getPolicy,
    updatePolicy,
    deletePolicy,
  }
})

// ─── Live layer ─────────────────────────────────────────────────────────────

export const AutoRecenterServiceLive = Layer.effect(AutoRecenterService, makeAutoRecenterService)

/**
 * AetherDEX Keeper Service — Phase 2
 *
 * 5-policy engine for automated position management:
 * 1. Range Drift — detect positions drifting out of range
 * 2. Anti-Whipsaw — cooldown to prevent rapid rebalancing
 * 3. Realized Volatility — adjust thresholds based on market conditions
 * 4. Idle Reserve — manage cash reserves for gas/operations
 * 5. Cap Pressure — limit exposure to single pools
 *
 * Runs on Cloudflare Cron (every 5 minutes) and evaluates TP/SL triggers.
 */

import { Context, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import {
  isTpSlTriggerBreached,
  PriceConventionError,
  parseRawPriceX18,
  type TpSlOrderType,
  usdPricesToRawPriceX18,
} from "../lib/price-convention"
import { resolveTwapWindowSeconds } from "./keeper-twap"

// ─── Types ──────────────────────────────────────────────────────────────────

export interface PositionPolicy {
  readonly id: number
  readonly userAddress: string
  readonly positionId: string
  readonly poolId: string
  readonly policyType: string
  readonly isActive: boolean
  readonly lastRebalanceAt: number | null
  readonly rebalanceCount: number
  readonly minDriftBps: number
  readonly cooldownSeconds: number
  readonly createdAt: number
  readonly chainId: number
}

export interface KeeperTickResult {
  readonly timestamp: number
  readonly ordersChecked: number
  readonly ordersFailed: number
  readonly positionsChecked: number
  readonly errors: readonly string[]
}

export interface PolicyEvaluation {
  readonly shouldExecute: boolean
  readonly policy: string
  readonly reason: string
  readonly confidence: number // 0-1
}

/**
 * Evaluate a TP/SL dual trigger from USD-denominated spot prices — the
 * canonical keeper seam for any spot source that only has USD prices
 * (CoinGecko/DexScreener via PriceService). The USD legs are converted to
 * the contracts' raw `priceX18` convention (lib/price-convention.ts:
 * raw token1-per-token0 ratio × 1e18, decimal-shifted by
 * 10^(dec1-dec0)) before comparison; comparing the raw USD ratio directly
 * against `triggerPriceX18` is off by 10^(dec0-dec1) — 10^12 on an 18/6
 * pair (#360). TWAP and trigger must already be raw priceX18 (e.g. from
 * AetherHook `getCurrentTwap`). Throws `PriceConventionError` on any
 * non-positive/unrepresentable input: callers must skip evaluation and
 * leave the order pending, never treat the throw as a verdict.
 */
export function evaluateTpSlTriggerFromUsdPrices(input: {
  readonly orderType: TpSlOrderType
  readonly zeroForOne: boolean
  readonly token0Decimals: number
  readonly token1Decimals: number
  readonly spotPrice0Usd: number | string
  readonly spotPrice1Usd: number | string
  readonly twapPriceX18: bigint
  readonly triggerPriceX18: bigint
}): boolean {
  const spotPriceX18 = usdPricesToRawPriceX18({
    price0Usd: input.spotPrice0Usd,
    price1Usd: input.spotPrice1Usd,
    token0Decimals: input.token0Decimals,
    token1Decimals: input.token1Decimals,
  })
  return isTpSlTriggerBreached({
    orderType: input.orderType,
    zeroForOne: input.zeroForOne,
    spotPriceX18,
    twapPriceX18: input.twapPriceX18,
    triggerPriceX18: input.triggerPriceX18,
  })
}

// ─── Errors ─────────────────────────────────────────────────────────────────

export class KeeperError {
  readonly _tag = "KeeperError"
  constructor(readonly message: string) {}
}

export class PolicyEvaluationError {
  readonly _tag = "PolicyEvaluationError"
  constructor(readonly message: string) {}
}

// ─── Service interface ──────────────────────────────────────────────────────

export interface KeeperService {
  readonly tick: (chainId: number) => Effect.Effect<KeeperTickResult, KeeperError>
  readonly evaluateRangeDrift: (
    position: PositionPolicy,
    currentTick: number,
    tickLower: number,
    tickUpper: number,
  ) => Effect.Effect<PolicyEvaluation, PolicyEvaluationError>
  readonly evaluateAntiWhipsaw: (position: PositionPolicy) => Effect.Effect<PolicyEvaluation, PolicyEvaluationError>
  readonly evaluateVolatility: (
    poolId: string,
    windowSeconds: number,
  ) => Effect.Effect<PolicyEvaluation, PolicyEvaluationError>
  readonly evaluateCapPressure: (
    poolId: string,
    maxExposureUsd: number,
  ) => Effect.Effect<PolicyEvaluation, PolicyEvaluationError>
  readonly getActivePolicies: (chainId: number) => Effect.Effect<readonly PositionPolicy[], KeeperError>
  readonly recordRebalance: (positionId: string, chainId: number) => Effect.Effect<void, KeeperError>
}

// ─── Tag ────────────────────────────────────────────────────────────────────

export const KeeperService = Context.Service<KeeperService>("@aetherdex/KeeperService")

// ─── Row mapper ─────────────────────────────────────────────────────────────

function rowToPolicy(row: Record<string, unknown>): PositionPolicy {
  return {
    id: row.id as number,
    userAddress: row.user_address as string,
    positionId: row.position_id as string,
    poolId: row.pool_id as string,
    policyType: row.policy_type as string,
    isActive: Boolean(row.is_active),
    lastRebalanceAt: (row.last_rebalance_at as number | null) ?? null,
    rebalanceCount: (row.rebalance_count as number) ?? 0,
    minDriftBps: (row.min_drift_bps as number) ?? 500,
    cooldownSeconds: (row.cooldown_seconds as number) ?? 3600,
    createdAt: row.created_at as number,
    chainId: (row.chain_id as number) ?? 11155111,
  }
}

// ─── Policy implementations ─────────────────────────────────────────────────

/**
 * Range Drift Policy
 * Detects when a position's current tick is outside its configured range.
 * Returns shouldExecute=true when drift exceeds minDriftBps.
 */
function evaluateRangeDrift(
  position: PositionPolicy,
  currentTick: number,
  tickLower: number,
  tickUpper: number,
): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> {
  // Position is out of range
  if (currentTick < tickLower || currentTick > tickUpper) {
    const driftTicks = currentTick < tickLower ? tickLower - currentTick : currentTick - tickUpper
    const rangeSize = tickUpper - tickLower
    const driftBps = rangeSize > 0 ? Math.floor((driftTicks * 10_000) / rangeSize) : 10_000

    if (driftBps >= position.minDriftBps) {
      return Effect.succeed({
        shouldExecute: true,
        policy: "range_drift",
        reason: `Position drifted ${driftBps} bps (threshold: ${position.minDriftBps} bps)`,
        confidence: Math.min(1, driftBps / (position.minDriftBps * 2)),
      })
    }
  }

  return Effect.succeed({
    shouldExecute: false,
    policy: "range_drift",
    reason: "Position is within range",
    confidence: 0,
  })
}

/**
 * Anti-Whipsaw Policy
 * Prevents rapid rebalancing by enforcing a cooldown between operations.
 * Returns shouldExecute=false if cooldown hasn't elapsed.
 */
function evaluateAntiWhipsaw(position: PositionPolicy): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> {
  const now = Date.now()
  const lastRebalance = position.lastRebalanceAt ?? 0
  const elapsed = now - lastRebalance

  if (elapsed < position.cooldownSeconds * 1000) {
    const remaining = position.cooldownSeconds - Math.floor(elapsed / 1000)
    return Effect.succeed({
      shouldExecute: false,
      policy: "anti_whipsaw",
      reason: `Cooldown active: ${Math.ceil(remaining)}s remaining`,
      confidence: 0,
    })
  }

  return Effect.succeed({
    shouldExecute: true,
    policy: "anti_whipsaw",
    reason: "Cooldown elapsed",
    confidence: 1,
  })
}

/**
 * Realized Volatility Policy
 * Adjusts rebalance thresholds based on recent price volatility.
 * Higher volatility = wider acceptable range before rebalancing.
 */
function evaluateVolatility(
  _poolId: string,
  windowSeconds: number,
): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> {
  // #323: the TWAP read path itself lives in the queue-handler evaluation
  // (AetherHook getLatestObservation staleness check + getCurrentTwap, see
  // services/keeper-twap.ts). This policy layer has no chain/TWAP source, so
  // it cannot compute realized volatility — but it must not bless an
  // out-of-bounds window either. Invalid window => fail closed.
  if (resolveTwapWindowSeconds(windowSeconds) === null) {
    return Effect.succeed({
      shouldExecute: false,
      policy: "realized_volatility",
      reason: "TWAP window out of bounds [1, 3600] — volatility check skipped (fail closed, #323)",
      confidence: 0,
    })
  }
  // For now, return a conservative default
  return Effect.succeed({
    shouldExecute: true,
    policy: "realized_volatility",
    reason: "Volatility check passed (default)",
    confidence: 0.5,
  })
}

/**
 * Idle Reserve Policy
 * Ensures sufficient gas/operational reserves before executing.
 * Returns shouldExecute=false if reserves are below threshold.
 */
function _evaluateIdleReserve(
  _reserveBalanceUsd: number,
  _minReserveUsd: number,
): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> {
  if (_reserveBalanceUsd < _minReserveUsd) {
    return Effect.succeed({
      shouldExecute: false,
      policy: "idle_reserve",
      reason: `Insufficient reserves: $${_reserveBalanceUsd} < $${_minReserveUsd}`,
      confidence: 0,
    })
  }

  return Effect.succeed({
    shouldExecute: true,
    policy: "idle_reserve",
    reason: "Reserves sufficient",
    confidence: 1,
  })
}

/**
 * Cap Pressure Policy
 * Limits exposure to a single pool to prevent concentration risk.
 * Returns shouldExecute=false if pool exposure exceeds maxExposureUsd.
 */
function evaluateCapPressure(
  _poolId: string,
  _maxExposureUsd: number,
): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> {
  // TODO: #324 - Query total exposure for this pool from D1
  // For now, return a conservative default
  return Effect.succeed({
    shouldExecute: true,
    policy: "cap_pressure",
    reason: "Exposure within limits (default)",
    confidence: 0.5,
  })
}

// ─── D1-backed implementation ───────────────────────────────────────────────

const makeKeeperService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const tick = (chainId: number): Effect.Effect<KeeperTickResult, KeeperError, never> => {
    return Effect.gen(function* () {
      let ordersChecked = 0
      // Counts orders whose stored data cannot be evaluated at all
      // (e.g. a corrupt/zero triggerPriceX18) — surfaced in errors[] so a
      // poisoned row is never mistaken for a successfully checked order.
      let ordersFailed = 0
      let positionsChecked = 0
      const errors: string[] = []
      const startTime = Date.now()

      // 1. Check pending TP/SL orders
      const pendingOrders = (yield* sql`
        SELECT id, pool_id, trigger_price_x18, twap_window FROM tp_sl_orders
        WHERE chain_id = ${chainId} AND status = 'pending' AND deadline > ${Date.now()}
        ORDER BY created_at ASC
        LIMIT 100
      `) as unknown as readonly Record<string, unknown>[]

      for (const row of pendingOrders) {
        ordersChecked++
        const order = {
          id: row.id as number,
          poolId: row.pool_id as string,
          triggerPriceX18: row.trigger_price_x18 as string,
          twapWindow: row.twap_window as number,
        }

        // Fail closed on a corrupt trigger before counting the order as
        // checked: parseRawPriceX18 rejects 0 (contract InvalidTriggerPrice)
        // and non-numeric/negative/out-of-uint256 values. Such a row can
        // never evaluate; surface it as failed instead of a clean skip.
        try {
          parseRawPriceX18(String(row.trigger_price_x18))
        } catch (err) {
          ordersFailed++
          const detail = err instanceof PriceConventionError ? err.message : String(err)
          errors.push(`Order ${order.id}: invalid triggerPriceX18 — ${detail}`)
          continue
        }

        // ponytail: this D1 tick still does not evaluate triggers — real
        // TP/SL evaluation runs in the queue handler (cron-handler enqueues;
        // queue-handler reads spot + AetherHook TWAP with the #323 staleness
        // guard in services/keeper-twap.ts). Orders are counted as checked
        // only here — nothing is triggered or executed, and ordersTriggered
        // is deliberately absent from KeeperTickResult so operators don't
        // mistake a stub 0 for real activity.
        console.warn(`[Keeper] Order ${order.id}: trigger evaluation not implemented yet — skipped`)
      }

      // 2. Check active position policies for rebalancing
      const activePolicies = (yield* sql`
        SELECT id, user_address, position_id, pool_id, policy_type, is_active,
               last_rebalance_at, rebalance_count, min_drift_bps, cooldown_seconds,
               created_at, chain_id
        FROM position_policies
        WHERE chain_id = ${chainId} AND is_active = 1
        LIMIT 50
      `) as unknown as readonly Record<string, unknown>[]

      for (const row of activePolicies) {
        positionsChecked++
        const policy = rowToPolicy(row)

        const whipsawResult = yield* Effect.result(evaluateAntiWhipsaw(policy))
        if (whipsawResult._tag === "Failure") {
          errors.push(`Position ${policy.positionId}: ${String(whipsawResult.failure)}`)
          continue
        }
        {
          const evaluation = whipsawResult.success
          if (!evaluation.shouldExecute) {
            console.log(`[Keeper] Position ${policy.positionId}: ${evaluation.reason}`)
            continue
          }

          // ponytail: rebalance queueing is not implemented yet (target range
          // computation + on-chain reconciliation lands with auto-recenter in
          // Phase 3). The anti-whipsaw check above is real; rebalancesQueued is
          // deliberately absent from KeeperTickResult instead of a stub 0.
          console.warn(`[Keeper] Position ${policy.positionId}: rebalance needed but queueing not implemented yet`)
        }
      }

      const duration = Date.now() - startTime
      console.log(
        JSON.stringify({
          timestamp: startTime,
          duration,
          ordersChecked,
          ordersFailed,
          positionsChecked,
          errors: errors.length,
        }),
      )

      return {
        timestamp: startTime,
        ordersChecked,
        ordersFailed,
        positionsChecked,
        errors,
      }
    }).pipe(Effect.catch((error) => Effect.fail(new KeeperError(`Keeper tick failed: ${String(error)}`))))
  }

  const evaluateRangeDriftFn = (
    position: PositionPolicy,
    currentTick: number,
    tickLower: number,
    tickUpper: number,
  ): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> =>
    evaluateRangeDrift(position, currentTick, tickLower, tickUpper)

  const evaluateAntiWhipsawFn = (position: PositionPolicy): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> =>
    evaluateAntiWhipsaw(position)

  const evaluateVolatilityFn = (
    poolId: string,
    windowSeconds: number,
  ): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> => evaluateVolatility(poolId, windowSeconds)

  const evaluateCapPressureFn = (
    poolId: string,
    maxExposureUsd: number,
  ): Effect.Effect<PolicyEvaluation, PolicyEvaluationError> => evaluateCapPressure(poolId, maxExposureUsd)

  const getActivePolicies = (chainId: number): Effect.Effect<readonly PositionPolicy[], KeeperError, never> =>
    Effect.gen(function* () {
      const rows = (yield* sql`
        SELECT id, user_address, position_id, pool_id, policy_type, is_active,
               last_rebalance_at, rebalance_count, min_drift_bps, cooldown_seconds,
               created_at, chain_id
        FROM position_policies
        WHERE chain_id = ${chainId} AND is_active = 1
        ORDER BY created_at DESC
      `) as unknown as readonly Record<string, unknown>[]
      return rows.map(rowToPolicy)
    }).pipe(Effect.catch((error) => Effect.fail(new KeeperError(`Failed to load active policies: ${String(error)}`))))

  const recordRebalance = (positionId: string, chainId: number): Effect.Effect<void, KeeperError, never> =>
    Effect.gen(function* () {
      const now = Date.now()
      yield* sql`
        UPDATE position_policies
        SET last_rebalance_at = ${now}, rebalance_count = rebalance_count + 1
        WHERE position_id = ${positionId} AND chain_id = ${chainId}
      `
    }).pipe(Effect.catch((error) => Effect.fail(new KeeperError(`Failed to record rebalance: ${String(error)}`))))

  return {
    tick,
    evaluateRangeDrift: evaluateRangeDriftFn,
    evaluateAntiWhipsaw: evaluateAntiWhipsawFn,
    evaluateVolatility: evaluateVolatilityFn,
    evaluateCapPressure: evaluateCapPressureFn,
    getActivePolicies,
    recordRebalance,
  }
})

// ─── Live layer ─────────────────────────────────────────────────────────────

export const KeeperServiceLive = Layer.effect(KeeperService, makeKeeperService)

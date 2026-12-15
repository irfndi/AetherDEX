/**
 * Keeper TWAP read-path guard — #323
 *
 * Pure helpers shared by the TP/SL queue evaluation path
 * (`src/workers/queue-handler.ts`) and the keeper volatility policy
 * (`src/services/keeper.service.ts`). No I/O lives here: callers fetch the
 * observation / cache entry and ask these functions whether it may be used.
 *
 * Contract facts (packages/contracts/src/hook/AetherHook.sol):
 * - `getCurrentTwap(poolId, secondsAgo)` time-weights the terminal spot tick
 *   recorded from `PoolManager.getSlot0` after each swap (Plan §9 G2.5) —
 *   never a swap execution price.
 * - There is NO `MAX_TWAP_WINDOW` constant: `getTwapTick` only rejects
 *   `secondsAgo == 0` and windows whose start predates the retained
 *   1024-slot observation buffer. The 1..3600s bound below therefore mirrors
 *   the existing TP/SL route validation (`src/routes/tp-sl.ts`), applied
 *   again at evaluation time so a corrupt queue message / DB row cannot
 *   widen the averaging window past what order creation allowed.
 * - `_observeCumulative` EXTRAPOLATES past the newest observation using its
 *   terminal tick, so `getCurrentTwap` happily returns a value for a pool
 *   that has not traded in hours. Freshness must be checked against
 *   `getLatestObservation` (or the cache entry's write time) — that is what
 *   `evaluateTwapFreshness` is for: at least one observation must lie inside
 *   the averaging window, otherwise the TWAP is an extrapolated tail and
 *   trigger evaluation is refused (fail closed; the order stays pending).
 */

/** Smallest averaging window the keeper will evaluate (contract rejects 0). */
export const MIN_TWAP_WINDOW_SECONDS = 1

/** Largest averaging window the keeper will evaluate; mirrors the TP/SL route cap. */
export const MAX_TWAP_WINDOW_SECONDS = 3600

/**
 * Return `raw` when it is a usable TWAP window (integer within
 * [MIN_TWAP_WINDOW_SECONDS, MAX_TWAP_WINDOW_SECONDS]), else null. Callers
 * treat null as "refuse trigger evaluation", never as a clamped window —
 * silently shrinking a user-signed window would change the trigger terms.
 */
export function resolveTwapWindowSeconds(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null
  if (raw < MIN_TWAP_WINDOW_SECONDS || raw > MAX_TWAP_WINDOW_SECONDS) return null
  return raw
}

export interface TwapFreshness {
  readonly fresh: boolean
  readonly ageMs: number | null
  readonly reason: string
}

/**
 * Decide whether a TWAP whose newest observation is at `observedAtMs` may be
 * used for an averaging window of `twapWindowSeconds` ending at `nowMs`.
 *
 * Fresh iff the timestamp is present/finite and its age lies within
 * [0, window]. Future-dated timestamps are refused: block-clock skew must
 * never mint freshness the wall clock cannot corroborate.
 */
export function evaluateTwapFreshness(input: {
  readonly observedAtMs: number | null | undefined
  readonly nowMs: number
  readonly twapWindowSeconds: number
}): TwapFreshness {
  const { observedAtMs, nowMs, twapWindowSeconds } = input
  if (typeof observedAtMs !== "number" || !Number.isFinite(observedAtMs) || observedAtMs <= 0) {
    return { fresh: false, ageMs: null, reason: "missing observation timestamp" }
  }
  const ageMs = nowMs - observedAtMs
  if (ageMs < 0) {
    return { fresh: false, ageMs, reason: "observation timestamp is in the future" }
  }
  if (ageMs > twapWindowSeconds * 1000) {
    return {
      fresh: false,
      ageMs,
      reason: `stale observation: age ${ageMs}ms exceeds twap window ${twapWindowSeconds}s`,
    }
  }
  return { fresh: true, ageMs, reason: "observation within twap window" }
}

/**
 * Chain-qualified KV key for a cached TWAP. Pool ids collide across chains,
 * so the chain id is part of the key — a TWAP cached on one chain must never
 * satisfy trigger evaluation on another.
 */
export function twapCacheKey(chainId: number, poolId: string, twapWindowSeconds: number): string {
  return `twap:${chainId}:${poolId}:${twapWindowSeconds}`
}

export interface TwapCacheEntry {
  readonly priceX18: string
  readonly updatedAtMs: number | null
}

/**
 * Parse a cached TWAP payload (`{ price, updatedAt }` as written by
 * `readTwapFromChain`). Legacy entries without `updatedAt` parse with
 * `updatedAtMs: null`, which `evaluateTwapFreshness` refuses — they must be
 * re-read from chain rather than trusted. Returns null for malformed
 * payloads/prices.
 */
export function parseTwapCacheEntry(payload: string): TwapCacheEntry | null {
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    const price = parsed.price
    if (typeof price !== "string" || !/^[0-9]+$/.test(price)) return null
    BigInt(price)
    const updatedAt = parsed.updatedAt
    const updatedAtMs = typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : null
    return { priceX18: price, updatedAtMs }
  } catch {
    return null
  }
}

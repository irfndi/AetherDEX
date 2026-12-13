import { TickMath } from "@uniswap/v3-sdk"

/**
 * Canonical CL tick bounds, derived from the SDK's `TickMath` so they can
 * never drift from the math the quote engine actually simulates with.
 * (v3 and v4 share these bounds: ±887272.)
 */
export const MIN_TICK = TickMath.MIN_TICK
export const MAX_TICK = TickMath.MAX_TICK

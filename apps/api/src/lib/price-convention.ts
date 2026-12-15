/**
 * Canonical price convention — the ONE definition of `priceX18` for the API.
 *
 * ┌─ Convention ─────────────────────────────────────────────────────────────
 * │ `priceX18` (spot, TWAP, and TP/SL `triggerPriceX18`) is the RAW ratio
 * │ scaled by 1e18:
 * │
 * │     priceX18 = floor( rawToken1PerRawToken0 * 1e18 )
 * │
 * │ where "raw" means the smallest on-chain units of each token. This is
 * │ exactly what the contracts compute:
 * │   - `AetherTPSL._tickToPriceX18` (packages/contracts/src/tpsl/AetherTPSL.sol)
 * │     and `AetherHook._tickToPriceX18` (…/src/hook/AetherHook.sol) both do
 * │     `priceX96 = sqrtPriceX96^2 / Q96` (floor), then
 * │     `priceX18 = priceX96 * 1e18 / Q96` (floor) — no decimal adjustment.
 * │   - `AetherTPSL._evaluateTrigger` compares spot/TWAP `priceX18` against
 * │     the order's `triggerPriceX18`, so every off-chain producer of a spot
 * │     or trigger price MUST emit this raw-ratio form.
 * │
 * │ It is NOT the human price and NOT a USD ratio, except when both tokens
 * │ have equal decimals. With `dec0`/`dec1` = token0/token1 decimals:
 * │
 * │     humanPrice (human token1 per human token0) = price0USD / price1USD
 * │     priceX18 = humanPrice * 10^(18 + dec1 - dec0)
 * │     humanPrice * 1e18 = priceX18 * 10^(dec0 - dec1)
 * │
 * │ Worked example (research MODEL, feature-integrity.md §11): token0 = WETH
 * │ (18 dec), token1 = USDC (6 dec), spot $3,000. The decimal-blind USD ratio
 * │ is `3000 * 1e18 = 3e21`; the raw priceX18 is `3000 * 10^(18+6-18) = 3e9`.
 * │ The factor between them is 10^(dec0-dec1) = 10^12 — the keeper bug.
 * └──────────────────────────────────────────────────────────────────────────
 *
 * Fail-closed contract: every function throws `PriceConventionError` on
 * non-positive, non-finite, malformed, or unrepresentable input instead of
 * returning 0 or a guessed price. A returned 0 spot would satisfy
 * `spot <= trigger` for take-profit orders (false trigger) and a 0 trigger
 * is rejected on-chain. Callers (keeper queue evaluation, auto-recenter,
 * poolSpot writers) must treat a throw as "no price available — skip and
 * leave the order pending", never as a breached/not-breached verdict.
 *
 * Adoption sites outside this module's scope (wire decimals from the
 * `tokens` table / on-chain `decimals()` — never assume 18):
 *   - `workers/cron-handler.ts` `refreshTopPools` writes `poolSpot.price`:
 *     replace the scaled-USD ratio with `usdPricesToRawPriceX18`, or derive
 *     spot from the pool tick via `tickToRawPriceX18`.
 *   - `workers/queue-handler.ts` TP/SL evaluation reads that spot;
 *     `services/keeper.service.ts` `evaluateTpSlTriggerFromUsdPrices` is the
 *     ready-made seam for USD-denominated spot sources.
 */

import { TickMath } from "@uniswap/v3-sdk"

/** Largest valid `priceX18` (contract field type is `uint256`). */
const MAX_UINT256 = (1n << 256n) - 1n
/** Largest valid sqrtPriceX96 (contract field type is `uint160`). */
const MAX_UINT160 = (1n << 160n) - 1n
const Q96 = 2n ** 96n
const PRICE_SCALE_DECIMALS = 18
/** Cap decimal-string exponents so a hostile "1e999999999" cannot force a giant bigint pow. */
const MAX_DECIMAL_EXPONENT = 4096

export type PriceConventionErrorReason =
  "invalid_decimals" | "invalid_price" | "non_positive_price" | "price_overflow" | "invalid_order_type"

export class PriceConventionError extends Error {
  readonly _tag = "PriceConventionError"
  constructor(
    readonly reason: PriceConventionErrorReason,
    message: string,
  ) {
    super(message)
    this.name = "PriceConventionError"
  }
}

/** Validate an ERC-20 decimals value (uint8 on-chain): integer in [0, 255]. */
export function assertTokenDecimals(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new PriceConventionError(
      "invalid_decimals",
      `${field} must be an integer ERC-20 decimals value in [0, 255], got ${String(value)}`,
    )
  }
  return value
}

/** `10^exp` for a possibly-negative exponent, as a bigint power. */
function pow10(exp: number): bigint {
  return 10n ** BigInt(Math.abs(exp))
}

/**
 * Multiply `value` by 10^exp (floor division when exp < 0), for value >= 0.
 * Callers guarantee exp magnitude stays within a few hundred (decimals are
 * validated to [0, 255] and the price scale is fixed at 18).
 */
function shiftByPow10(value: bigint, exp: number): bigint {
  return exp >= 0 ? value * pow10(exp) : value / pow10(exp)
}

interface ParsedDecimal {
  /** Significant digits as a positive bigint (sign already applied by caller checks). */
  readonly digits: bigint
  /** value = digits * 10^exponent10 */
  readonly exponent10: number
}

const DECIMAL_RE = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/

function parseDecimalPriceScaled(value: number | string, field: string, scaleDecimals: number): { scaled: bigint } {
  let text: string
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new PriceConventionError("invalid_price", `${field} must be finite, got ${String(value)}`)
    }
    text = String(value)
  } else if (typeof value === "string") {
    text = value.trim()
  } else {
    throw new PriceConventionError("invalid_price", `${field} must be a number or decimal string`)
  }
  const match = DECIMAL_RE.exec(text)
  if (!match) {
    throw new PriceConventionError("invalid_price", `${field} is not a decimal number: ${JSON.stringify(text)}`)
  }
  const [, sign, intPart, fracPart, fracOnly, expPart] = match as unknown as [
    string,
    string,
    string | undefined,
    string | undefined,
    string | undefined,
    string | undefined,
  ]
  const frac = fracOnly ?? fracPart ?? ""
  const digitsText = `${intPart ?? ""}${frac}`.replace(/^0+/, "")
  if (digitsText === "") {
    throw new PriceConventionError("non_positive_price", `${field} must be > 0, got ${JSON.stringify(text)}`)
  }
  if (sign === "-") {
    throw new PriceConventionError("non_positive_price", `${field} must be > 0, got ${JSON.stringify(text)}`)
  }
  const exponent = expPart === undefined ? 0 : Number(expPart)
  if (!Number.isInteger(exponent) || Math.abs(exponent) > MAX_DECIMAL_EXPONENT) {
    throw new PriceConventionError("invalid_price", `${field} exponent out of range: ${JSON.stringify(text)}`)
  }
  const parsed: ParsedDecimal = {
    digits: BigInt(digitsText),
    exponent10: exponent - frac.length,
  }
  const scaled = shiftByPow10(parsed.digits, parsed.exponent10 + scaleDecimals)
  if (scaled <= 0n) {
    throw new PriceConventionError(
      "non_positive_price",
      `${field} ${JSON.stringify(text)} is too small to represent at ${scaleDecimals} decimal places`,
    )
  }
  return { scaled }
}

/**
 * Convert two USD prices (USD per human token0 / token1) into the canonical
 * raw `priceX18`. Inputs may be numbers or exact decimal strings; numbers
 * are parsed from their shortest decimal form (`String(value)`), so wire
 * values like `1e-7` keep their exact decimal value instead of binary float
 * residue. Prices are scaled at 18 decimals internally — a price below
 * 1e-18 throws rather than flooring to a usable-looking 0.
 */
export function usdPricesToRawPriceX18(input: {
  readonly price0Usd: number | string
  readonly price1Usd: number | string
  readonly token0Decimals: number
  readonly token1Decimals: number
}): bigint {
  const dec0 = assertTokenDecimals(input.token0Decimals, "token0Decimals")
  const dec1 = assertTokenDecimals(input.token1Decimals, "token1Decimals")
  const p0 = parseDecimalPriceScaled(input.price0Usd, "price0Usd", PRICE_SCALE_DECIMALS).scaled
  const p1 = parseDecimalPriceScaled(input.price1Usd, "price1Usd", PRICE_SCALE_DECIMALS).scaled
  // humanPrice = p0/p1 (both scaled by 1e18, scale cancels);
  // priceX18 = humanPrice * 10^(18 + dec1 - dec0)
  const priceX18 = shiftByPow10(p0, PRICE_SCALE_DECIMALS + dec1 - dec0) / p1
  return assertRawPriceX18(priceX18)
}

/**
 * Convert a human price (human token1 per human token0, e.g. "3000" or
 * "0.000333…") into the canonical raw `priceX18`.
 */
export function humanPriceToRawPriceX18(
  humanPrice: number | string,
  token0Decimals: number,
  token1Decimals: number,
): bigint {
  const dec0 = assertTokenDecimals(token0Decimals, "token0Decimals")
  const dec1 = assertTokenDecimals(token1Decimals, "token1Decimals")
  const scaled18 = parseDecimalPriceScaled(humanPrice, "humanPrice", PRICE_SCALE_DECIMALS).scaled
  // scaled18 = humanPrice * 1e18; priceX18 = humanPrice * 10^(18+dec1-dec0)
  const priceX18 = shiftByPow10(scaled18, dec1 - dec0)
  return assertRawPriceX18(priceX18)
}

/**
 * Inverse of {@link humanPriceToRawPriceX18}: returns
 * `humanPrice * 1e18` (floored). A result of 0 means the raw price is below
 * human-price resolution at 1e18 — display math only; never feed the floor
 * back into a trigger comparison.
 */
export function rawPriceX18ToHumanPriceScaled18(
  priceX18: bigint,
  token0Decimals: number,
  token1Decimals: number,
): bigint {
  const dec0 = assertTokenDecimals(token0Decimals, "token0Decimals")
  const dec1 = assertTokenDecimals(token1Decimals, "token1Decimals")
  assertPositivePriceX18(priceX18, "priceX18")
  return shiftByPow10(priceX18, dec0 - dec1)
}

/**
 * `sqrtPriceX96` → raw `priceX18`, mirroring the contracts' two-step floor
 * (`AetherTPSL._tickToPriceX18`): `priceX96 = sqrt^2 / Q96`, then
 * `priceX18 = priceX96 * 1e18 / Q96`. The two-step form is load-bearing —
 * a single division can differ by a wei near the floor. May return 0 for
 * extreme ticks whose raw ratio is below 1e-18; trigger evaluation refuses
 * 0 (see {@link isTpSlTriggerBreached}).
 */
export function sqrtPriceX96ToRawPriceX18(sqrtPriceX96: bigint): bigint {
  if (typeof sqrtPriceX96 !== "bigint" || sqrtPriceX96 <= 0n) {
    throw new PriceConventionError(
      "non_positive_price",
      `sqrtPriceX96 must be a positive bigint, got ${String(sqrtPriceX96)}`,
    )
  }
  if (sqrtPriceX96 > MAX_UINT160) {
    throw new PriceConventionError("price_overflow", "sqrtPriceX96 exceeds uint160")
  }
  const priceX96 = (sqrtPriceX96 * sqrtPriceX96) / Q96
  return (priceX96 * 10n ** 18n) / Q96
}

/**
 * Pool tick → raw `priceX18` via the canonical Uniswap `TickMath` sqrtRatio
 * (same value `AetherTPSL` derives from `getSlot0`'s tick on-chain).
 */
export function tickToRawPriceX18(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < TickMath.MIN_TICK || tick > TickMath.MAX_TICK) {
    throw new PriceConventionError(
      "invalid_price",
      `tick must be an integer in [${TickMath.MIN_TICK}, ${TickMath.MAX_TICK}], got ${String(tick)}`,
    )
  }
  const sqrtPriceX96 = BigInt(TickMath.getSqrtRatioAtTick(tick).toString())
  return sqrtPriceX96ToRawPriceX18(sqrtPriceX96)
}

function assertPositivePriceX18(value: bigint, field: string): bigint {
  if (typeof value !== "bigint" || value <= 0n) {
    throw new PriceConventionError("non_positive_price", `${field} must be a positive bigint, got ${String(value)}`)
  }
  return value
}

function assertRawPriceX18(value: bigint): bigint {
  assertPositivePriceX18(value, "priceX18")
  if (value > MAX_UINT256) {
    throw new PriceConventionError("price_overflow", "priceX18 exceeds uint256")
  }
  return value
}

/**
 * Parse a stored/wire `triggerPriceX18` (D1 TEXT column, queue payload).
 * Accepts decimal-digit strings (leading zeros allowed) and bigints.
 * Zero is rejected: the contract reverts `InvalidTriggerPrice`, and a
 * stored 0 must never reach keeper comparison. Values above uint256 are
 * rejected before conversion (length guard keeps BigInt input bounded).
 */
export function parseRawPriceX18(value: string | bigint): bigint {
  if (typeof value === "bigint") {
    return assertRawPriceX18(value)
  }
  if (typeof value !== "string" || value.length === 0 || !/^[0-9]+$/.test(value)) {
    throw new PriceConventionError(
      "invalid_price",
      `triggerPriceX18 must be a positive decimal integer string, got ${JSON.stringify(value)}`,
    )
  }
  // Strip zero padding before the uint256 digit bound so the BigInt input
  // stays <= 78 chars while zero-padded canonical values still parse.
  const significant = value.replace(/^0+/, "")
  if (significant.length > 78) {
    throw new PriceConventionError("price_overflow", "triggerPriceX18 exceeds uint256")
  }
  return assertRawPriceX18(BigInt(significant === "" ? "0" : significant))
}

export type TpSlOrderType = "take_profit" | "stop_loss"

/**
 * Canonical TP/SL dual-trigger evaluation — mirrors
 * `AetherTPSL._evaluateTrigger` branch-for-branch (equality breaches, both
 * spot AND TWAP must breach). All three prices must already be raw
 * `priceX18` in the convention above. Throws `PriceConventionError` on
 * zero/negative inputs or an unknown order type: an unverifiable price is
 * "skip, leave pending", never a verdict.
 */
export function isTpSlTriggerBreached(input: {
  readonly orderType: TpSlOrderType
  readonly zeroForOne: boolean
  readonly spotPriceX18: bigint
  readonly twapPriceX18: bigint
  readonly triggerPriceX18: bigint
}): boolean {
  const spot = assertPositivePriceX18(input.spotPriceX18, "spotPriceX18")
  const twap = assertPositivePriceX18(input.twapPriceX18, "twapPriceX18")
  const trigger = assertPositivePriceX18(input.triggerPriceX18, "triggerPriceX18")
  if (input.orderType === "take_profit") {
    return input.zeroForOne ? spot <= trigger && twap <= trigger : spot >= trigger && twap >= trigger
  }
  if (input.orderType === "stop_loss") {
    return input.zeroForOne ? spot >= trigger && twap >= trigger : spot <= trigger && twap <= trigger
  }
  throw new PriceConventionError("invalid_order_type", `orderType must be take_profit or stop_loss`)
}

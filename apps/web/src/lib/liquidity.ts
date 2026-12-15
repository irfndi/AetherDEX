export const LIQUIDITY_SIDES = ["token0", "token1"] as const
export type LiquiditySide = (typeof LIQUIDITY_SIDES)[number]
export const LIQUIDITY_PROTOCOLS = ["v4", "v3"] as const
export type LiquidityProtocol = (typeof LIQUIDITY_PROTOCOLS)[number]

export type LiquidityFormValues = {
  readonly protocol: LiquidityProtocol
  readonly tokenSide: LiquiditySide
  readonly amount: string
  readonly lowerTick: string
  readonly upperTick: string
  readonly slippage: string
  readonly deadline: string
}

export type LiquidityField = keyof LiquidityFormValues
export type LiquidityErrors = Partial<Record<LiquidityField, string>>

export type LiquidityTransactionRequest = {
  readonly kind: "aetherdex.addLiquidity"
  readonly protocol: LiquidityProtocol
  readonly poolId: string
  readonly tokenSide: LiquiditySide
  readonly amount: string
  readonly lowerTick: number
  readonly upperTick: number
  readonly slippageBps: number
  readonly deadlineSeconds: number
  readonly execution:
    | {
        readonly status: "not-configured"
        readonly reason: "router-address-not-configured" | "v3-position-manager-not-configured"
      }
    | {
        readonly status: "submitted"
        readonly txHash: `0x${string}`
      }
}

export type LiquidityValidation = {
  readonly valid: boolean
  readonly errors: LiquidityErrors
}

const MIN_DEADLINE_SECONDS = 60
const MAX_DEADLINE_SECONDS = 86_400
const MAX_SLIPPAGE_PERCENT = 5

function parseInteger(value: string): number | null {
  if (!/^-?\d+$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function parseDecimal(value: string): number | null {
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function validateLiquidityForm(values: LiquidityFormValues, tickSpacing: number): LiquidityValidation {
  const errors: LiquidityErrors = {}
  const amount = parseDecimal(values.amount)
  const lowerTick = parseInteger(values.lowerTick)
  const upperTick = parseInteger(values.upperTick)
  const slippage = parseDecimal(values.slippage)
  const deadline = parseInteger(values.deadline)

  if (amount === null || amount <= 0) errors.amount = "Enter an amount greater than zero."
  if (!Number.isSafeInteger(tickSpacing) || tickSpacing <= 0) {
    errors.lowerTick = "This pool has no valid tick spacing."
    errors.upperTick = "This pool has no valid tick spacing."
  } else {
    if (lowerTick === null) errors.lowerTick = "Enter a whole-number lower tick."
    if (upperTick === null) errors.upperTick = "Enter a whole-number upper tick."
    if (lowerTick !== null && lowerTick % tickSpacing !== 0) errors.lowerTick = `Use a multiple of ${tickSpacing}.`
    if (upperTick !== null && upperTick % tickSpacing !== 0) errors.upperTick = `Use a multiple of ${tickSpacing}.`
    if (lowerTick !== null && upperTick !== null && lowerTick >= upperTick) {
      errors.upperTick = "Upper tick must be greater than lower tick."
    }
  }
  if (slippage === null || slippage < 0 || slippage > MAX_SLIPPAGE_PERCENT) {
    errors.slippage = "Use a value from 0% to 5%."
  }
  if (deadline === null || deadline < MIN_DEADLINE_SECONDS || deadline > MAX_DEADLINE_SECONDS) {
    errors.deadline = "Use a deadline between 1 minute and 24 hours."
  }

  return { valid: Object.keys(errors).length === 0, errors }
}

/**
 * Half-width of the mountain window, in tick spacings. The RangeSelector
 * renders [currentTick anchored down − 24 spacings, + 24 spacings]; the
 * distribution builder below targets exactly that window so bar i always
 * aligns with tick `anchor − 24·spacing + i·spacing`.
 */
export const RANGE_WINDOW_SPACINGS = 24

/** One probed tick: `StateView.getTickLiquidity`'s `liquidityNet` at that tick. */
export interface TickLiquidityNetProbe {
  readonly tick: number
  readonly liquidityNet: bigint
}

/** Minimal on-chain reader the mountain uses; implementations map to StateView reads. */
export interface TickLiquidityReader {
  readonly readTickLiquidityNet: (poolId: string, tick: number) => Promise<bigint>
}

const POOL_ID_RE = /^0x[0-9a-fA-F]{64}$/
const MAX_TOKEN_DECIMALS = 255
const TICK_PROBE_CONCURRENCY = 10
const INTEGER_STRING_RE = /^-?\d+$/

function isValidTickSpacing(tickSpacing: number): boolean {
  return Number.isSafeInteger(tickSpacing) && tickSpacing > 0
}

/**
 * The 49 tick boundaries of the mountain window around `currentTick`,
 * anchored to the spacing boundary at/below the active tick (initialized
 * ticks are always spacing multiples; scanning `currentTick ± k·spacing`
 * would probe invalid ticks and miss every crossing — same anchoring as
 * the API chain-state reader). Returns null for invalid inputs.
 */
export function mountainWindowTicks(currentTick: number, tickSpacing: number): readonly number[] | null {
  if (!Number.isSafeInteger(currentTick) || !isValidTickSpacing(tickSpacing)) return null
  const anchor = Math.floor(currentTick / tickSpacing) * tickSpacing
  const start = anchor - RANGE_WINDOW_SPACINGS * tickSpacing
  const ticks: number[] = []
  for (let i = 0; i < RANGE_WINDOW_SPACINGS * 2 + 1; i++) ticks.push(start + i * tickSpacing)
  return ticks
}

/**
 * Build the per-interval active-liquidity distribution for the mountain
 * window by walking `liquidityNet` outward from the active interval
 * (whose liquidity is the pool's current in-range `liquidity`):
 * crossing a tick upward adds its net, crossing downward subtracts it.
 *
 * Returns null — never a partial or fabricated mountain — when any window
 * tick was not probed, inputs are invalid, or the walk implies negative
 * active liquidity in some interval (inconsistent probe data).
 */
export function buildLiquidityDistribution(input: {
  readonly currentTick: number
  readonly tickSpacing: number
  readonly activeLiquidity: bigint
  readonly probes: readonly TickLiquidityNetProbe[]
}): readonly number[] | null {
  const { currentTick, tickSpacing, activeLiquidity, probes } = input
  const window = mountainWindowTicks(currentTick, tickSpacing)
  if (!window || activeLiquidity < 0n) return null

  const netByTick = new Map<number, bigint>()
  for (const probe of probes) {
    if (!Number.isSafeInteger(probe.tick)) return null
    netByTick.set(probe.tick, probe.liquidityNet)
  }
  for (const tick of window) {
    if (!netByTick.has(tick)) return null
  }

  const anchorIndex = RANGE_WINDOW_SPACINGS
  const levels: bigint[] = new Array(window.length).fill(0n)
  levels[anchorIndex] = activeLiquidity
  for (let i = anchorIndex + 1; i < window.length; i++) {
    const net = netByTick.get(window[i] as number)
    const previous = levels[i - 1]
    if (net === undefined || previous === undefined) return null
    levels[i] = previous + net
  }
  for (let i = anchorIndex - 1; i >= 0; i--) {
    const net = netByTick.get(window[i + 1] as number)
    const next = levels[i + 1]
    if (net === undefined || next === undefined) return null
    levels[i] = next - net
  }

  const distribution: number[] = []
  for (const level of levels) {
    if (level < 0n) return null
    const value = Number(level)
    if (!Number.isFinite(value)) return null
    distribution.push(value)
  }
  return distribution
}

/**
 * Probe every mountain-window tick through `reader` (bounded concurrency)
 * and build the distribution. Any probe failure yields null so the UI
 * keeps its honest "unavailable" state instead of drawing partial depth.
 */
export async function fetchLiquidityDistribution(
  reader: TickLiquidityReader,
  input: {
    readonly poolId: string
    readonly currentTick: number
    readonly tickSpacing: number
    readonly activeLiquidity: bigint
  },
): Promise<readonly number[] | null> {
  const window = mountainWindowTicks(input.currentTick, input.tickSpacing)
  if (!window || !POOL_ID_RE.test(input.poolId) || input.activeLiquidity < 0n) return null
  try {
    const probes: TickLiquidityNetProbe[] = []
    for (let start = 0; start < window.length; start += TICK_PROBE_CONCURRENCY) {
      const chunk = window.slice(start, start + TICK_PROBE_CONCURRENCY)
      const nets = await Promise.all(chunk.map((tick) => reader.readTickLiquidityNet(input.poolId, tick)))
      for (let i = 0; i < chunk.length; i++) {
        const net = nets[i]
        if (net === undefined) return null
        probes.push({ tick: chunk[i] as number, liquidityNet: net })
      }
    }
    return buildLiquidityDistribution({ ...input, probes })
  } catch {
    return null
  }
}

function isValidDecimals(decimals: number): boolean {
  return Number.isSafeInteger(decimals) && decimals >= 0 && decimals <= MAX_TOKEN_DECIMALS
}

/**
 * Format a raw base-unit integer string with the token's decimals.
 * Without known decimals the raw value passes through unchanged (callers
 * label it as raw units); empty input renders as an em dash and
 * non-integer input is never reformatted.
 */
export function formatRawTokenAmount(raw: string, decimals: number | null): string {
  const trimmed = raw.trim()
  if (trimmed === "") return "—"
  if (decimals === null || !isValidDecimals(decimals) || !INTEGER_STRING_RE.test(trimmed)) return trimmed
  const negative = trimmed.startsWith("-")
  const digits = (negative ? trimmed.slice(1) : trimmed).replace(/^0+(?=\d)/, "")
  if (digits === "0") return "0"
  const sign = negative ? "-" : ""
  if (decimals === 0) return `${sign}${digits}`
  const padded = digits.padStart(decimals + 1, "0")
  const integerPart = padded.slice(0, padded.length - decimals)
  const fractionPart = padded.slice(padded.length - decimals).replace(/0+$/, "")
  return fractionPart === "" ? `${sign}${integerPart}` : `${sign}${integerPart}.${fractionPart}`
}

/** Group an integer string with thousands separators; pass anything else through trimmed. */
export function formatGroupedInteger(raw: string): string {
  const trimmed = raw.trim()
  if (!INTEGER_STRING_RE.test(trimmed)) return trimmed
  try {
    return BigInt(trimmed).toLocaleString("en-US")
  } catch {
    return trimmed
  }
}

/**
 * Raw token1-per-token0 price at a tick: `1.0001^tick` scaled by the
 * decimals difference. Display-only (float); null when inputs are invalid
 * or the result is not finite/positive.
 */
export function tickToPrice(tick: number, token0Decimals: number, token1Decimals: number): number | null {
  if (!Number.isSafeInteger(tick) || !isValidDecimals(token0Decimals) || !isValidDecimals(token1Decimals)) {
    return null
  }
  const price = 1.0001 ** tick * 10 ** (token1Decimals - token0Decimals)
  return Number.isFinite(price) && price > 0 ? price : null
}

/** Compact price label for a tick (6 significant figures, trailing zeros trimmed). */
export function formatTickPrice(tick: number, token0Decimals: number, token1Decimals: number): string | null {
  const price = tickToPrice(tick, token0Decimals, token1Decimals)
  if (price === null) return null
  return String(Number(price.toPrecision(6)))
}

export type RangeStatus = "in_range" | "below_range" | "above_range" | "unknown"

/**
 * Where the current tick sits relative to a position range. Uniswap treats a
 * position as active for ticks in [lower, upper), so the upper tick itself is
 * already out of range. A missing current tick (index lag or a pool that was
 * never joined) is "unknown", never guessed as in range.
 */
export function getRangeStatus(
  currentTick: number | null | undefined,
  lowerTick: number,
  upperTick: number,
): RangeStatus {
  if (currentTick === null || currentTick === undefined || !Number.isSafeInteger(currentTick)) return "unknown"
  if (!Number.isSafeInteger(lowerTick) || !Number.isSafeInteger(upperTick) || lowerTick >= upperTick) return "unknown"
  if (currentTick < lowerTick) return "below_range"
  if (currentTick >= upperTick) return "above_range"
  return "in_range"
}

export const RANGE_STATUS_LABELS: Record<RangeStatus, string> = {
  in_range: "In range",
  below_range: "Below range",
  above_range: "Above range",
  unknown: "Range status unknown",
}

/**
 * Width of a tick range as a percentage price move from the lower price to
 * the upper price (e.g. ticks ±6931 at equal decimals is roughly +100%).
 * Display-only float math on tickToPrice; null when either price is invalid.
 */
export function formatTickRangeWidth(
  lowerTick: number,
  upperTick: number,
  token0Decimals: number,
  token1Decimals: number,
): string | null {
  const lowerPrice = tickToPrice(lowerTick, token0Decimals, token1Decimals)
  const upperPrice = tickToPrice(upperTick, token0Decimals, token1Decimals)
  if (lowerPrice === null || upperPrice === null || lowerPrice <= 0) return null
  const widthPercent = (upperPrice / lowerPrice - 1) * 100
  if (!Number.isFinite(widthPercent) || widthPercent < 0) return null
  return `+${String(Number(widthPercent.toPrecision(4)))}%`
}

/**
 * User-facing liquidity error copy: wallet rejections and quote-transport
 * failures get plain-language explanations; actionable messages (missing
 * router config, reverts) pass through; anything else gets a fallback.
 */
export function describeLiquidityError(error: unknown): string {
  let current: unknown = error
  let firstMessage = ""
  for (let depth = 0; depth < 4 && current !== null && current !== undefined; depth++) {
    const message = current instanceof Error ? current.message : typeof current === "string" ? current : ""
    // Only real Errors pass their message through; bare strings/unknowns
    // get the fallback so stray RPC payloads never become UI copy.
    if (depth === 0 && current instanceof Error) firstMessage = message
    const code =
      typeof current === "object" && "code" in current ? (current as { readonly code?: unknown }).code : undefined
    if (code === 4001 || /user rejected|rejected the request|denied transaction|signature.*rejected/i.test(message)) {
      return "Transaction rejected in your wallet — nothing was submitted."
    }
    if (/quote failed|HTTP \d+/i.test(message)) {
      return "Could not prepare this deposit — the quote request failed. Please try again."
    }
    current = typeof current === "object" ? (current as { readonly cause?: unknown }).cause : undefined
  }
  return firstMessage.trim() !== "" ? firstMessage : "Unable to prepare liquidity transaction."
}

export function buildLiquidityRequest(
  poolId: string,
  values: LiquidityFormValues,
  tickSpacing: number,
): LiquidityTransactionRequest | null {
  const validation = validateLiquidityForm(values, tickSpacing)
  if (!validation.valid) return null

  return {
    kind: "aetherdex.addLiquidity",
    protocol: values.protocol,
    poolId,
    tokenSide: values.tokenSide,
    amount: values.amount.trim(),
    lowerTick: Number(values.lowerTick),
    upperTick: Number(values.upperTick),
    slippageBps: Math.round(Number(values.slippage) * 100),
    deadlineSeconds: Number(values.deadline),
    execution: {
      status: "not-configured",
      reason: values.protocol === "v3" ? "v3-position-manager-not-configured" : "router-address-not-configured",
    },
  }
}

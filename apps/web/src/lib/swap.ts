export interface SwapQuote {
  poolId: string
  tokenIn: string
  tokenOut: string
  amountIn: string
  amountOut: string
  minAmountOut: string
  priceImpact: number
  fee: number
  gasEstimate: string
  expiresAt: number
}

/**
 * Format a raw bigint string (smallest unit) to a human-readable decimal.
 * Fractions are trimmed of trailing zeros, capped at 6 digits, and padded
 * to at least 2 digits so short values do not overflow the fixed-width card.
 */
export function formatAmount(raw: string, decimals: number): string {
  try {
    const negative = raw.startsWith("-")
    const digits = negative ? raw.slice(1) : raw

    if (decimals === 0) return `${negative ? "-" : ""}${digits}`

    const padded = digits.padStart(decimals + 1, "0")
    const intPart = padded.slice(0, padded.length - decimals)
    const fracPart = padded.slice(padded.length - decimals)

    const trimmed = fracPart.replace(/0+$/, "").slice(0, 6)
    const displayFrac = (trimmed || "0").padEnd(2, "0")

    return `${negative ? "-" : ""}${intPart}.${displayFrac}`
  } catch {
    return raw
  }
}

/**
 * Map a failed /quote response to user-facing copy. The API returns typed
 * bodies ({ error, reason }) for quote failures — a no_pool 404 on a fresh
 * stack must read as "no liquidity for this pair", never as a bare HTTP
 * status, and the submit stays disabled because no quote is valid.
 */
export function quoteErrorMessage(status: number, body: unknown): string {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null
  const reason = typeof record?.reason === "string" ? record.reason : undefined
  const serverError = typeof record?.error === "string" ? record.error : undefined
  if (reason === "no_pool" || status === 404) {
    return "No pool/liquidity found for this pair. Try a different pair or add liquidity first."
  }
  if (serverError) return serverError
  return `Quote failed (HTTP ${status})`
}

/**
 * True when a human-entered amount exceeds a raw smallest-unit balance.
 * Empty/malformed amounts return false — quote validation owns those cases,
 * and the insufficient-balance guard must never block on unparseable input.
 */
export function amountExceedsBalance(amountIn: string, decimals: number, rawBalance: bigint): boolean {
  const trimmed = amountIn.trim()
  if (!trimmed || !/^\d*(\.\d*)?$/.test(trimmed) || trimmed === "." || decimals < 0) return false
  const [wholeRaw, fractionRaw = ""] = trimmed.split(".")
  const whole = wholeRaw === undefined || wholeRaw === "" ? "0" : wholeRaw
  // More fractional digits than the token supports can never be satisfied by
  // truncating silently below the entered value — compare at full precision.
  const scale = BigInt(Math.max(decimals, fractionRaw.length))
  const amount = BigInt(whole) * 10n ** scale + BigInt((fractionRaw || "0").padEnd(Number(scale), "0") || "0")
  const balance = rawBalance * 10n ** (scale - BigInt(decimals))
  return amount > balance
}

/**
 * Compute exchange rate from two raw amounts.
 */
export function formatRate(amountIn: string, amountOut: string, decIn: number, decOut: number): string {
  try {
    const a = Number(BigInt(amountIn))
    const b = Number(BigInt(amountOut))
    if (a === 0) return "0"

    // Normalize to same decimal base
    const rate = (b * 10 ** decIn) / (a * 10 ** decOut)
    return rate.toFixed(6)
  } catch {
    return "—"
  }
}

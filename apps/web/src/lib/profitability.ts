import { API_URL, isRecord } from "./api"

export type ProfitabilityDataStatus = "ready" | "partial" | "insufficient"
export type GasCoverage = "complete" | "partial" | "unknown"

export interface Pool24hSummary {
  swapCount24h: number
  observationCount24h: number
  volumeToken0_24h: string
  volumeToken1_24h: string
  estimatedFeesToken0_24h: string
  estimatedFeesToken1_24h: string
  unknownFeeSwapCount: number
  firstTickInWindow: number | null
  lastTickInWindow: number | null
}

export interface ProfitabilityPosition {
  protocol: "v3" | "v4"
  tokenId: string | null
  poolId: string
  tickLower: number
  tickUpper: number
  liquidity: string
  amount0: string
  amount1: string
  depositedAmount0: string | null
  depositedAmount1: string | null
  costBasisToken0: string
  costBasisToken1: string
  feesEarnedToken0: string
  feesEarnedToken1: string
  feesCollectedToken0: string | null
  feesCollectedToken1: string | null
  feesUsd: number | null
  costBasisUsd: number | null
  entryBlockNumber: number | null
  entryTick: number | null
  entrySqrtPriceX96: string | null
  poolToken0Address: string | null
  poolToken1Address: string | null
  poolToken0Symbol: string | null
  poolToken1Symbol: string | null
  poolFee: number | null
  poolCurrentTick: number | null
  poolCurrentSqrtPriceX96: string | null
  inRange: boolean | null
  tickMoveFromEntry: number | null
  gasCostWeiTotal: string | null
  gasKnownEventCount: number
  gasEventCount: number
  gasCoverage: GasCoverage
  dataStatus: ProfitabilityDataStatus
  dataGaps: string[]
  pool24h: Pool24hSummary
}

export interface ProfitabilityTokenTotal {
  tokenAddress: string | null
  symbol: string | null
  depositedTotal: string | null
  depositedKnownCount: number
  feesCollectedTotal: string | null
  feesCollectedKnownCount: number
  positionCount: number
}

export interface UserProfitability {
  chainId: number
  address: string
  limit: number
  truncated: boolean
  generatedAtSeconds: number
  positions: ProfitabilityPosition[]
  portfolio: {
    positionCount: number
    readyCount: number
    partialCount: number
    insufficientCount: number
    gasCostWeiKnownTotal: string | null
    gasKnownPositionCount: number
    feesUsdKnownTotal: number | null
    feesUsdKnownCount: number
    costBasisUsdKnownTotal: number | null
    costBasisUsdKnownCount: number
    tokenTotals: ProfitabilityTokenTotal[]
  }
  pools24h: unknown[]
}

const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string"
const isNullableNumber = (value: unknown): value is number | null => value === null || typeof value === "number"

function isPool24h(value: unknown): value is Pool24hSummary {
  return (
    isRecord(value) &&
    typeof value.swapCount24h === "number" &&
    typeof value.observationCount24h === "number" &&
    typeof value.volumeToken0_24h === "string" &&
    typeof value.volumeToken1_24h === "string" &&
    typeof value.estimatedFeesToken0_24h === "string" &&
    typeof value.estimatedFeesToken1_24h === "string" &&
    typeof value.unknownFeeSwapCount === "number" &&
    isNullableNumber(value.firstTickInWindow) &&
    isNullableNumber(value.lastTickInWindow)
  )
}

function isProfitabilityPosition(value: unknown): value is ProfitabilityPosition {
  return (
    isRecord(value) &&
    (value.protocol === "v3" || value.protocol === "v4") &&
    isNullableString(value.tokenId) &&
    typeof value.poolId === "string" &&
    typeof value.tickLower === "number" &&
    typeof value.tickUpper === "number" &&
    typeof value.amount0 === "string" &&
    typeof value.amount1 === "string" &&
    isNullableString(value.depositedAmount0) &&
    isNullableString(value.depositedAmount1) &&
    typeof value.costBasisToken0 === "string" &&
    typeof value.costBasisToken1 === "string" &&
    typeof value.feesEarnedToken0 === "string" &&
    typeof value.feesEarnedToken1 === "string" &&
    isNullableString(value.feesCollectedToken0) &&
    isNullableString(value.feesCollectedToken1) &&
    isNullableNumber(value.feesUsd) &&
    isNullableNumber(value.costBasisUsd) &&
    isNullableNumber(value.entryTick) &&
    isNullableString(value.poolToken0Address) &&
    isNullableString(value.poolToken1Address) &&
    isNullableString(value.poolToken0Symbol) &&
    isNullableString(value.poolToken1Symbol) &&
    isNullableNumber(value.poolCurrentTick) &&
    (value.inRange === null || typeof value.inRange === "boolean") &&
    isNullableNumber(value.tickMoveFromEntry) &&
    isNullableString(value.gasCostWeiTotal) &&
    typeof value.gasKnownEventCount === "number" &&
    typeof value.gasEventCount === "number" &&
    (value.gasCoverage === "complete" || value.gasCoverage === "partial" || value.gasCoverage === "unknown") &&
    (value.dataStatus === "ready" || value.dataStatus === "partial" || value.dataStatus === "insufficient") &&
    Array.isArray(value.dataGaps) &&
    value.dataGaps.every((gap) => typeof gap === "string") &&
    isPool24h(value.pool24h)
  )
}

function isTokenTotal(value: unknown): value is ProfitabilityTokenTotal {
  return (
    isRecord(value) &&
    isNullableString(value.tokenAddress) &&
    isNullableString(value.symbol) &&
    isNullableString(value.depositedTotal) &&
    typeof value.depositedKnownCount === "number" &&
    isNullableString(value.feesCollectedTotal) &&
    typeof value.feesCollectedKnownCount === "number" &&
    typeof value.positionCount === "number"
  )
}

export function decodeUserProfitability(value: unknown): UserProfitability {
  if (
    !isRecord(value) ||
    typeof value.chainId !== "number" ||
    typeof value.address !== "string" ||
    typeof value.truncated !== "boolean" ||
    !Array.isArray(value.positions) ||
    !value.positions.every(isProfitabilityPosition) ||
    !isRecord(value.portfolio) ||
    typeof value.portfolio.positionCount !== "number" ||
    !isNullableString(value.portfolio.gasCostWeiKnownTotal) ||
    !isNullableNumber(value.portfolio.feesUsdKnownTotal) ||
    !isNullableNumber(value.portfolio.costBasisUsdKnownTotal) ||
    !Array.isArray(value.portfolio.tokenTotals) ||
    !value.portfolio.tokenTotals.every(isTokenTotal)
  ) {
    throw new Error("Unexpected profitability response")
  }
  return value as unknown as UserProfitability
}

export async function fetchProfitability(address: string, signal?: AbortSignal): Promise<UserProfitability> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/users/${encodeURIComponent(address)}/profitability`, {
      signal: signal ?? null,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause
    throw new Error(`Profitability fetch failed: ${String(cause)}`)
  }
  if (!res.ok) throw new Error(`Profitability fetch failed: HTTP ${res.status}`)
  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new Error("Profitability parse failed")
  }
  return decodeUserProfitability(json)
}

export function formatRawAmount(value: string | null): string {
  return value === null ? "Not indexed yet" : value
}

/** Wei to native-token units (1 native token = 1e18 wei), trimmed. No price conversion. */
export function formatWeiAsNative(wei: string | null): string | null {
  if (wei === null) return null
  const value = BigInt(wei)
  const whole = value / 1_000_000_000_000_000_000n
  const fraction = (value % 1_000_000_000_000_000_000n).toString().padStart(18, "0").replace(/0+$/, "")
  return fraction === "" ? whole.toString() : `${whole.toString()}.${fraction}`
}

export function formatUsd(value: number | null): string {
  return value === null ? "Not indexed yet" : `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
}

const GAP_LABELS: Record<string, string> = {
  token_id_not_indexed: "This position has no indexed token id yet",
  deposited_amounts_not_indexed: "Deposited amounts are not indexed for this position yet",
  fees_collected_not_indexed: "Collected fees are not indexed for this position yet",
  entry_tick_not_indexed: "No entry tick was retained for this position yet",
  current_tick_not_indexed: "The current pool tick is not indexed yet",
  gas_not_indexed: "Gas for this position is not indexed yet",
  gas_partially_indexed: "Gas is indexed for only some of this position events",
  usd_values_not_indexed: "USD values are not indexed for this position yet",
}

export function gapLabel(gap: string): string {
  return GAP_LABELS[gap] ?? gap
}

export function dataStatusLabel(status: ProfitabilityDataStatus): string {
  if (status === "ready") return "Indexed data complete"
  if (status === "partial") return "Indexed data partial"
  return "Not enough indexed data yet"
}

import {
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseUnits,
} from "viem"

/**
 * TP/SL order logic for the AetherTPSL contract + `/api/v1/tp-sl` API.
 *
 * Unit discipline (see docs/research/feature-integrity.md §11): the contract's
 * `triggerPriceX18` is a *raw-ratio* X18 — (raw token1 / raw token0) × 1e18,
 * with no decimal adjustment. A human price such as "$3,000 USDC per WETH" on
 * an 18/6-decimal pair therefore converts to 3e9, not 3000e18. Every helper
 * here keeps that conversion exact (string/bigint math, never floats) and
 * refuses values that cannot be represented exactly instead of truncating.
 */

export type TpSlOrderTypeName = "take_profit" | "stop_loss"
export type TpSlOrderStatus = "pending" | "triggered" | "executed" | "cancelled" | "expired"

export interface TpSlOrder {
  readonly id: number
  readonly onchainOrderId: string | null
  readonly userAddress: string
  readonly poolId: string
  readonly orderType: TpSlOrderTypeName
  readonly zeroForOne: boolean
  readonly amountIn: string
  readonly minAmountOut: string
  readonly triggerPriceX18: string
  readonly twapWindow: number
  readonly slippageBps: number
  readonly deadline: number
  readonly status: TpSlOrderStatus
  readonly createdAt: number
  readonly executedAt: number | null
  readonly executionTxHash: string | null
  readonly executionAmountOut: string | null
  readonly chainId: number
}

export interface TpSlPoolContext {
  readonly poolId: string
  readonly token0Address: string
  readonly token1Address: string
  readonly fee: number
  readonly tickSpacing: number
  readonly hookAddress: string | null
  readonly sqrtPriceX96: string
  /** Indexed current tick when the pool payload carries it; drives range status copy only. */
  readonly currentTick?: number | undefined
}

export interface TpSlTokenContext {
  readonly address: string
  readonly symbol: string
  readonly decimals: number
}

export interface TpSlPoolKey {
  readonly currency0: `0x${string}`
  readonly currency1: `0x${string}`
  readonly fee: number
  readonly tickSpacing: number
  readonly hooks: `0x${string}`
}

export interface TpSlCreateParams {
  readonly poolId: string
  readonly poolKey: TpSlPoolKey
  readonly orderType: 0 | 1
  readonly orderTypeName: TpSlOrderTypeName
  readonly zeroForOne: boolean
  readonly amountIn: bigint
  readonly minAmountOut: bigint
  readonly triggerPriceX18: bigint
  readonly twapWindow: number
  readonly slippageBps: number
  readonly deadlineSeconds: bigint
  /** API deadline is milliseconds; kept second-aligned so floor(ms/1000) matches the on-chain deadline. */
  readonly deadlineMs: number
  readonly tokenInAddress: `0x${string}`
  readonly tokenOutAddress: `0x${string}`
}

export interface TpSlFormValues {
  readonly orderType: TpSlOrderTypeName
  readonly zeroForOne: boolean
  readonly triggerPrice: string
  readonly amountIn: string
  readonly minAmountOut: string
  readonly twapWindow: string
  readonly slippageBps: string
  readonly deadlineSeconds: string
}

export type TpSlFormField =
  "triggerPrice" | "amountIn" | "minAmountOut" | "twapWindow" | "slippageBps" | "deadlineSeconds"
export type TpSlFormErrors = Partial<Record<TpSlFormField, string>>

export interface TpSlValidationContext {
  readonly token0Decimals: number | null
  readonly token1Decimals: number | null
}

export const TPSL_ABI = [
  {
    type: "function",
    name: "createOrder",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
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
          { name: "orderType", type: "uint8" },
          { name: "zeroForOne", type: "bool" },
          { name: "amountIn", type: "uint128" },
          { name: "minAmountOut", type: "uint128" },
          { name: "triggerPriceX18", type: "uint256" },
          { name: "twapWindow", type: "uint32" },
          { name: "slippageBps", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
    ],
    outputs: [{ name: "orderId", type: "uint256" }],
  },
  {
    type: "function",
    name: "cancelOrder",
    stateMutability: "nonpayable",
    inputs: [{ name: "orderId", type: "uint256" }],
    outputs: [],
  },
] as const

export const ERC20_ABI = [
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const
const Q96 = 1n << 96n
const ORDER_TYPES: readonly TpSlOrderTypeName[] = ["take_profit", "stop_loss"]
const ORDER_STATUSES: readonly TpSlOrderStatus[] = ["pending", "triggered", "executed", "cancelled", "expired"]

const MIN_DEADLINE_SECONDS = 60
const MAX_DEADLINE_SECONDS = 2_592_000

/** Resolve a configured TPSL address; the zero address (the .env.example trap) is not a deployment. */
export function resolveTpSlAddress(value: string | undefined | null): `0x${string}` | null {
  if (!value || !isAddress(value)) return null
  const checksummed = getAddress(value)
  return checksummed.toLowerCase() === ZERO_ADDRESS ? null : checksummed
}

function decimalStringToScaledBigInt(value: string, scaleExponent: number): bigint {
  const trimmed = value.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid decimal value: ${value}`)
  }
  const dot = trimmed.indexOf(".")
  const intPart = dot === -1 ? trimmed : trimmed.slice(0, dot)
  const fracPart = dot === -1 ? "" : trimmed.slice(dot + 1)
  const digits = (intPart + fracPart).replace(/^0+(?=\d)/, "")
  const magnitude = BigInt(digits === "" ? "0" : digits)
  const shift = scaleExponent - fracPart.length
  if (shift >= 0) return magnitude * 10n ** BigInt(shift)
  const divisor = 10n ** BigInt(-shift)
  if (magnitude % divisor !== 0n) {
    throw new Error(`Value ${value} cannot be represented exactly at this scale`)
  }
  return magnitude / divisor
}

function scaledBigIntToDecimalString(value: bigint, scaleExponent: number): string {
  const negative = value < 0n
  const digits = (negative ? -value : value).toString()
  let result: string
  if (scaleExponent <= 0) {
    result = digits + "0".repeat(-scaleExponent)
  } else {
    const padded = digits.padStart(scaleExponent + 1, "0")
    const intPart = padded.slice(0, padded.length - scaleExponent)
    const fracPart = padded.slice(padded.length - scaleExponent).replace(/0+$/, "")
    result = fracPart === "" ? intPart : `${intPart}.${fracPart}`
  }
  return negative && result !== "0" ? `-${result}` : result
}

/**
 * Human price (token1 per token0, decimal-adjusted) → contract triggerPriceX18
 * (raw ratio × 1e18). Conversion factor: 10^(18 + decimals1 − decimals0).
 */
export function humanPriceToTriggerPriceX18(price: string, token0Decimals: number, token1Decimals: number): bigint {
  const result = decimalStringToScaledBigInt(price, 18 + token1Decimals - token0Decimals)
  if (result <= 0n) throw new Error("Price must be greater than zero")
  return result
}

export function triggerPriceX18ToHumanPrice(
  triggerPriceX18: bigint,
  token0Decimals: number,
  token1Decimals: number,
): string {
  return scaledBigIntToDecimalString(triggerPriceX18, 18 + token1Decimals - token0Decimals)
}

/** Mirror of AetherTPSL._tickToPriceX18's sqrtPriceX96 math: raw price × 1e18. */
export function rawPriceX18FromSqrtPriceX96(sqrtPriceX96: bigint): bigint {
  if (sqrtPriceX96 <= 0n) return 0n
  const priceX96 = (sqrtPriceX96 * sqrtPriceX96) / Q96
  return (priceX96 * 10n ** 18n) / Q96
}

/** V4 PoolId = keccak256(abi.encode(poolKey)) with components in contract order. */
export function computeV4PoolId(poolKey: {
  readonly currency0: string
  readonly currency1: string
  readonly fee: number
  readonly tickSpacing: number
  readonly hooks: string
}): string {
  const encoded = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "currency0", type: "address" },
          { name: "currency1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
        ],
      },
    ],
    [
      {
        currency0: getAddress(poolKey.currency0),
        currency1: getAddress(poolKey.currency1),
        fee: poolKey.fee,
        tickSpacing: poolKey.tickSpacing,
        hooks: getAddress(poolKey.hooks),
      },
    ],
  )
  return keccak256(encoded).toLowerCase()
}

function parseDecimalAmount(
  value: string,
  decimals: number | null,
  fieldLabel: string,
  allowZero: boolean,
): string | undefined {
  if (decimals === null) {
    return `${fieldLabel} token decimals are unavailable; refusing to assume 18.`
  }
  const trimmed = value.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return `Enter a valid ${fieldLabel.toLowerCase()} amount.`
  }
  const fracLength = trimmed.includes(".") ? (trimmed.split(".")[1]?.length ?? 0) : 0
  if (fracLength > decimals) {
    return `${fieldLabel} allows at most ${decimals} decimal places.`
  }
  try {
    const parsed = parseUnits(trimmed, decimals)
    if (!allowZero && parsed <= 0n) return `${fieldLabel} must be greater than zero.`
    if (parsed < 0n) return `${fieldLabel} must not be negative.`
  } catch {
    return `Enter a valid ${fieldLabel.toLowerCase()} amount.`
  }
  return undefined
}

function parseBoundedInteger(value: string, min: number, max: number): number | null {
  if (!/^-?\d+$/.test(value.trim())) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null
  return parsed
}

export function validateTpSlForm(
  values: TpSlFormValues,
  context: TpSlValidationContext,
): { valid: boolean; errors: TpSlFormErrors } {
  const errors: TpSlFormErrors = {}
  const tokenInDecimals = values.zeroForOne ? context.token0Decimals : context.token1Decimals
  const tokenOutDecimals = values.zeroForOne ? context.token1Decimals : context.token0Decimals

  if (context.token0Decimals === null || context.token1Decimals === null) {
    errors.triggerPrice = "Token decimals are unavailable for this pool; refusing to guess the price scale."
  } else {
    try {
      humanPriceToTriggerPriceX18(values.triggerPrice, context.token0Decimals, context.token1Decimals)
    } catch {
      errors.triggerPrice = "Enter a trigger price greater than zero that this pair can represent exactly."
    }
  }

  const amountInError = parseDecimalAmount(values.amountIn, tokenInDecimals, "Amount in", false)
  if (amountInError) errors.amountIn = amountInError
  const minAmountOutError = parseDecimalAmount(values.minAmountOut, tokenOutDecimals, "Minimum amount out", true)
  if (minAmountOutError) errors.minAmountOut = minAmountOutError

  if (parseBoundedInteger(values.twapWindow, 1, 3600) === null) {
    errors.twapWindow = "TWAP window must be a whole number of seconds from 1 to 3600."
  }
  if (parseBoundedInteger(values.slippageBps, 0, 500) === null) {
    errors.slippageBps = "Slippage must be a whole number of bps from 0 to 500 (5%)."
  }
  if (parseBoundedInteger(values.deadlineSeconds, MIN_DEADLINE_SECONDS, MAX_DEADLINE_SECONDS) === null) {
    errors.deadlineSeconds = "Deadline must be from 60 seconds to 30 days from now."
  }

  return { valid: Object.keys(errors).length === 0, errors }
}

export function buildTpSlCreateParams(
  values: TpSlFormValues,
  pool: TpSlPoolContext,
  token0: TpSlTokenContext,
  token1: TpSlTokenContext,
  nowMs: number,
): TpSlCreateParams | null {
  const validation = validateTpSlForm(values, { token0Decimals: token0.decimals, token1Decimals: token1.decimals })
  if (!validation.valid) return null
  if (!isAddress(pool.token0Address) || !isAddress(pool.token1Address)) return null
  const hooks = pool.hookAddress && isAddress(pool.hookAddress) ? getAddress(pool.hookAddress) : ZERO_ADDRESS
  const poolKey: TpSlPoolKey = {
    currency0: getAddress(pool.token0Address),
    currency1: getAddress(pool.token1Address),
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    hooks,
  }
  const tokenIn = values.zeroForOne ? token0 : token1
  const tokenOut = values.zeroForOne ? token1 : token0
  const deadlineSeconds = BigInt(Math.floor(nowMs / 1000) + Number(values.deadlineSeconds))
  try {
    return {
      poolId: pool.poolId.toLowerCase(),
      poolKey,
      orderType: values.orderType === "take_profit" ? 0 : 1,
      orderTypeName: values.orderType,
      zeroForOne: values.zeroForOne,
      amountIn: parseUnits(values.amountIn.trim(), tokenIn.decimals),
      minAmountOut: parseUnits(values.minAmountOut.trim(), tokenOut.decimals),
      triggerPriceX18: humanPriceToTriggerPriceX18(values.triggerPrice, token0.decimals, token1.decimals),
      twapWindow: Number(values.twapWindow),
      slippageBps: Number(values.slippageBps),
      deadlineSeconds,
      deadlineMs: Number(deadlineSeconds * 1000n),
      tokenInAddress: getAddress(tokenIn.address),
      tokenOutAddress: getAddress(tokenOut.address),
    }
  } catch {
    return null
  }
}

export function encodeTpSlCreateOrderCalldata(params: TpSlCreateParams): `0x${string}` {
  return encodeFunctionData({
    abi: TPSL_ABI,
    functionName: "createOrder",
    args: [
      {
        poolKey: params.poolKey,
        orderType: params.orderType,
        zeroForOne: params.zeroForOne,
        amountIn: params.amountIn,
        minAmountOut: params.minAmountOut,
        triggerPriceX18: params.triggerPriceX18,
        twapWindow: params.twapWindow,
        slippageBps: BigInt(params.slippageBps),
        deadline: params.deadlineSeconds,
      },
    ],
  })
}

export function encodeTpSlCancelOrderCalldata(onchainOrderId: bigint): `0x${string}` {
  return encodeFunctionData({ abi: TPSL_ABI, functionName: "cancelOrder", args: [onchainOrderId] })
}

/**
 * Exact mirror of AetherTPSL._evaluateTrigger: BOTH spot and TWAP must breach.
 * A null TWAP never triggers (the contract skips execution when its oracle
 * cannot answer).
 */
export function evaluateTpSlTrigger(input: {
  readonly orderType: 0 | 1
  readonly zeroForOne: boolean
  readonly spotPriceX18: bigint | null
  readonly twapPriceX18: bigint | null
  readonly triggerPriceX18: bigint
}): { readonly spotBreached: boolean | null; readonly twapBreached: boolean | null; readonly triggered: boolean } {
  const breaches = (price: bigint): boolean => {
    if (input.orderType === 0) {
      return input.zeroForOne ? price <= input.triggerPriceX18 : price >= input.triggerPriceX18
    }
    return input.zeroForOne ? price >= input.triggerPriceX18 : price <= input.triggerPriceX18
  }
  const spotBreached = input.spotPriceX18 === null ? null : breaches(input.spotPriceX18)
  const twapBreached = input.twapPriceX18 === null ? null : breaches(input.twapPriceX18)
  return { spotBreached, twapBreached, triggered: spotBreached === true && twapBreached === true }
}

export function describeTpSlTriggerCondition(orderType: TpSlOrderTypeName, zeroForOne: boolean): string {
  const atOrBelow = orderType === "take_profit" ? zeroForOne : !zeroForOne
  return `Spot and TWAP both ${atOrBelow ? "at or below" : "at or above"} the trigger price`
}

/** A pending order whose deadline has passed can no longer execute; label it expired even before the keeper reconciles it. */
export function effectiveTpSlOrderStatus(
  order: Pick<TpSlOrder, "status" | "deadline">,
  nowMs: number,
): TpSlOrderStatus {
  if (order.status === "pending" && order.deadline <= nowMs) return "expired"
  return order.status
}

export function formatTpSlAmount(raw: string, decimals: number): string {
  try {
    return formatUnits(BigInt(raw), decimals)
  } catch {
    return raw
  }
}

export function isTpSlOrder(value: unknown): value is TpSlOrder {
  if (typeof value !== "object" || value === null) return false
  const order = value as Record<string, unknown>
  return (
    typeof order.id === "number" &&
    Number.isSafeInteger(order.id) &&
    (typeof order.onchainOrderId === "string" || order.onchainOrderId === null) &&
    typeof order.userAddress === "string" &&
    typeof order.poolId === "string" &&
    ORDER_TYPES.includes(order.orderType as TpSlOrderTypeName) &&
    typeof order.zeroForOne === "boolean" &&
    typeof order.amountIn === "string" &&
    typeof order.minAmountOut === "string" &&
    typeof order.triggerPriceX18 === "string" &&
    typeof order.twapWindow === "number" &&
    typeof order.slippageBps === "number" &&
    typeof order.deadline === "number" &&
    ORDER_STATUSES.includes(order.status as TpSlOrderStatus) &&
    typeof order.createdAt === "number" &&
    (typeof order.executedAt === "number" || order.executedAt === null) &&
    (typeof order.executionTxHash === "string" || order.executionTxHash === null) &&
    (typeof order.executionAmountOut === "string" || order.executionAmountOut === null) &&
    typeof order.chainId === "number"
  )
}

// ─── Creation / cancellation orchestration ─────────────────────────────────
// Wallet and chain access are injected as seams so the ordering guarantees
// (approve → create → wait → register; on-chain cancel before DB delete) are
// unit-testable without a wallet, and so a failed step can never be reported
// as success.

export type TpSlSendTransactionSeam = (args: {
  readonly to: `0x${string}`
  readonly data: `0x${string}`
}) => Promise<`0x${string}`>

export type TpSlWaitForReceiptSeam = (hash: `0x${string}`) => Promise<string>

export interface TpSlRegistrationPayload {
  readonly poolId: string
  readonly orderType: TpSlOrderTypeName
  readonly zeroForOne: boolean
  readonly amountIn: string
  readonly minAmountOut: string
  readonly triggerPriceX18: string
  readonly twapWindow: number
  readonly slippageBps: number
  readonly deadline: number
  readonly creationTxHash: string
}

export function toTpSlRegistrationPayload(params: TpSlCreateParams, creationTxHash: string): TpSlRegistrationPayload {
  return {
    poolId: params.poolId,
    orderType: params.orderTypeName,
    zeroForOne: params.zeroForOne,
    amountIn: params.amountIn.toString(),
    minAmountOut: params.minAmountOut.toString(),
    triggerPriceX18: params.triggerPriceX18.toString(),
    twapWindow: params.twapWindow,
    slippageBps: params.slippageBps,
    deadline: params.deadlineMs,
    creationTxHash,
  }
}

/** The on-chain order exists but API registration failed; the hash lets the user retry registration instead of re-creating. */
export class TpSlRegistrationError extends Error {
  readonly creationTxHash: string
  constructor(creationTxHash: string, cause: unknown) {
    super(`Order created on-chain (${creationTxHash}) but registration with the API failed: ${String(cause)}`)
    this.name = "TpSlRegistrationError"
    this.creationTxHash = creationTxHash
  }
}

async function requireSuccessfulReceipt(waitForReceipt: TpSlWaitForReceiptSeam, hash: `0x${string}`): Promise<void> {
  const status = await waitForReceipt(hash)
  if (status !== "success") {
    throw new Error(`Transaction ${hash} did not succeed (status: ${status})`)
  }
}

export async function submitTpSlOrderCreation(deps: {
  readonly account: `0x${string}`
  readonly tpslAddress: `0x${string}`
  readonly params: TpSlCreateParams
  readonly readAllowance: (token: `0x${string}`) => Promise<bigint>
  readonly sendTransaction: TpSlSendTransactionSeam
  readonly waitForReceipt: TpSlWaitForReceiptSeam
  readonly registerOrder: (input: { readonly creationTxHash: string }) => Promise<{ readonly orderId: number }>
}): Promise<{ readonly creationTxHash: string; readonly orderId: number }> {
  const { params } = deps
  // The keeper pulls `amountIn` from the owner at execution time, so the TPSL
  // contract needs allowance before the trigger can ever fire.
  const allowance = await deps.readAllowance(params.tokenInAddress)
  if (allowance < params.amountIn) {
    const approveData = encodeFunctionData({
      abi: ERC20_ABI,
      functionName: "approve",
      args: [deps.tpslAddress, params.amountIn],
    })
    const approveHash = await deps.sendTransaction({ to: params.tokenInAddress, data: approveData })
    await requireSuccessfulReceipt(deps.waitForReceipt, approveHash)
  }

  const creationTxHash = await deps.sendTransaction({
    to: deps.tpslAddress,
    data: encodeTpSlCreateOrderCalldata(params),
  })
  await requireSuccessfulReceipt(deps.waitForReceipt, creationTxHash)

  try {
    const { orderId } = await deps.registerOrder({ creationTxHash })
    return { creationTxHash, orderId }
  } catch (cause) {
    throw new TpSlRegistrationError(creationTxHash, cause)
  }
}

export async function cancelTpSlOrder(deps: {
  readonly account: `0x${string}`
  readonly tpslAddress: `0x${string}` | null
  readonly onchainOrderId: string | null
  readonly dbOrderId: number
  readonly sendTransaction?: TpSlSendTransactionSeam
  readonly waitForReceipt?: TpSlWaitForReceiptSeam
  readonly deleteOrder: (orderId: number) => Promise<void>
}): Promise<void> {
  const needsOnchainCancel = deps.tpslAddress !== null && deps.onchainOrderId !== null
  if (needsOnchainCancel) {
    if (!deps.sendTransaction || !deps.waitForReceipt) {
      throw new Error("Wallet is not ready to cancel this order on-chain; the order was left untouched.")
    }
    const cancelHash = await deps.sendTransaction({
      to: deps.tpslAddress,
      data: encodeTpSlCancelOrderCalldata(BigInt(deps.onchainOrderId as string)),
    })
    await requireSuccessfulReceipt(deps.waitForReceipt, cancelHash)
  }
  // No TPSL contract configured (or a legacy row with no on-chain id): the API
  // delete only removes the keeper-index row. Callers must warn about that
  // divergence instead of presenting it as a full cancellation.
  await deps.deleteOrder(deps.dbOrderId)
}

// ─── Auto-recenter policies ─────────────────────────────────────────────────
// Mirrors apps/api/src/services/auto-recenter.service.ts bounds exactly; the
// API re-validates everything server-side, this is only for instant feedback.
// Execution honesty: an active policy is checked by the keeper cron → queue
// path, which queues an auto_recenter_rebalances row; nothing submits a
// rebalance transaction today (see AutoRecenterPanel copy).

export const AUTO_RECENTER_MIN_DRIFT_BPS = 1
export const AUTO_RECENTER_MAX_DRIFT_BPS = 10_000
export const AUTO_RECENTER_DEFAULT_MIN_DRIFT_BPS = 500
export const AUTO_RECENTER_MIN_COOLDOWN_SECONDS = 60
export const AUTO_RECENTER_MAX_COOLDOWN_SECONDS = 86_400
export const AUTO_RECENTER_DEFAULT_COOLDOWN_SECONDS = 3600

export interface AutoRecenterPolicy {
  readonly id: number
  readonly userAddress: string
  /** liquidity_positions row id as text (the keeper cron join key). */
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

export interface AutoRecenterFormValues {
  readonly minDriftBps: string
  readonly cooldownSeconds: string
}

export type AutoRecenterFormField = "minDriftBps" | "cooldownSeconds"
export type AutoRecenterFormErrors = Partial<Record<AutoRecenterFormField, string>>

export function validateAutoRecenterForm(values: AutoRecenterFormValues): {
  valid: boolean
  errors: AutoRecenterFormErrors
} {
  const errors: AutoRecenterFormErrors = {}
  if (parseBoundedInteger(values.minDriftBps, AUTO_RECENTER_MIN_DRIFT_BPS, AUTO_RECENTER_MAX_DRIFT_BPS) === null) {
    errors.minDriftBps = `Drift threshold must be a whole number of bps from ${AUTO_RECENTER_MIN_DRIFT_BPS} to ${AUTO_RECENTER_MAX_DRIFT_BPS}.`
  }
  if (
    parseBoundedInteger(
      values.cooldownSeconds,
      AUTO_RECENTER_MIN_COOLDOWN_SECONDS,
      AUTO_RECENTER_MAX_COOLDOWN_SECONDS,
    ) === null
  ) {
    errors.cooldownSeconds = `Cooldown must be a whole number of seconds from ${AUTO_RECENTER_MIN_COOLDOWN_SECONDS} to ${AUTO_RECENTER_MAX_COOLDOWN_SECONDS}.`
  }
  return { valid: Object.keys(errors).length === 0, errors }
}

export function isAutoRecenterPolicy(value: unknown): value is AutoRecenterPolicy {
  if (typeof value !== "object" || value === null) return false
  const policy = value as Record<string, unknown>
  return (
    typeof policy.id === "number" &&
    Number.isSafeInteger(policy.id) &&
    typeof policy.userAddress === "string" &&
    typeof policy.positionId === "string" &&
    typeof policy.poolId === "string" &&
    typeof policy.policyType === "string" &&
    typeof policy.isActive === "boolean" &&
    (typeof policy.lastRebalanceAt === "number" || policy.lastRebalanceAt === null) &&
    typeof policy.rebalanceCount === "number" &&
    typeof policy.minDriftBps === "number" &&
    typeof policy.cooldownSeconds === "number" &&
    typeof policy.createdAt === "number" &&
    typeof policy.chainId === "number"
  )
}

/** Minimal indexed-position shape the auto-recenter panel needs to attach a policy. */
export interface IndexedPositionForPolicy {
  readonly id: number
  readonly poolId: string
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
}

export function isIndexedPositionForPolicy(value: unknown): value is IndexedPositionForPolicy {
  if (typeof value !== "object" || value === null) return false
  const position = value as Record<string, unknown>
  return (
    typeof position.id === "number" &&
    Number.isSafeInteger(position.id) &&
    typeof position.poolId === "string" &&
    typeof position.tickLower === "number" &&
    typeof position.tickUpper === "number" &&
    typeof position.liquidity === "string"
  )
}

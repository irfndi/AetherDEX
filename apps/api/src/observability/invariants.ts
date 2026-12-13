/**
 * Runtime invariants for money paths (swap / liquidity / keeper execution).
 *
 * Contract: an invariant break FAILS CLOSED. Every assertion logs one
 * structured `invariant_violation` line (see ./structured-log) and then
 * throws `InvariantViolationError` — callers must not catch-and-continue on
 * money paths. HTTP layers mount `invariantGuard()` (src/middleware) so the
 * throw surfaces as the generic 500 shape, never leaking invariant detail.
 *
 * These helpers are additive: no existing service calls them yet. Wiring
 * points (queue-handler TP/SL execution, swap build, keeper tick) are listed
 * in docs/runbooks/logging-tracing-conventions.md.
 */

import { Effect } from "effect"
import { type LogFields, logEvent } from "./structured-log"

export interface InvariantContext extends LogFields {}

export class InvariantViolationError extends Error {
  readonly _tag = "InvariantViolation"
  readonly invariant: string
  readonly context: LogFields
  /** All violated invariant names when raised via `assertAllInvariants`. */
  readonly violations: readonly string[]

  constructor(invariant: string, message: string, context: LogFields = {}, violations?: readonly string[]) {
    super(message)
    this.name = "InvariantViolationError"
    this.invariant = invariant
    this.context = context
    this.violations = violations ?? [invariant]
  }
}

function violation(invariant: string, message: string, context: LogFields): InvariantViolationError {
  logEvent("error", "invariant_violation", { invariant, message, ...context })
  return new InvariantViolationError(invariant, message, context)
}

/** Log + throw. Return type `never` so it composes in expressions. */
export function failInvariant(invariant: string, message: string, context: LogFields = {}): never {
  throw violation(invariant, message, context)
}

/** Effect-flavoured fail-closed for Effect services: log + typed failure. */
export function failInvariantEffect(
  invariant: string,
  message: string,
  context: LogFields = {},
): Effect.Effect<never, InvariantViolationError> {
  return Effect.fail(violation(invariant, message, context))
}

export function assertInvariant(
  condition: boolean,
  invariant: string,
  message: string,
  context: LogFields = {},
): asserts condition {
  if (!condition) failInvariant(invariant, message, context)
}

export interface InvariantCheck {
  readonly name: string
  readonly ok: boolean
  readonly message?: string
  readonly fields?: LogFields
}

/**
 * Evaluate a batch, log EVERY failure (one line each), then throw a single
 * error naming all violations — diagnostics first, execution stopped.
 */
export function assertAllInvariants(checks: readonly InvariantCheck[], context: LogFields = {}): void {
  const failures = checks.filter((check) => !check.ok)
  if (failures.length === 0) return
  for (const failure of failures) {
    logEvent("error", "invariant_violation", {
      invariant: failure.name,
      message: failure.message ?? `${failure.name} violated`,
      ...context,
      ...(failure.fields ?? {}),
    })
  }
  const names = failures.map((failure) => failure.name)
  throw new InvariantViolationError(
    names[0] ?? "invariant",
    `Invariant violations: ${names.join(", ")}`,
    context,
    names,
  )
}

export function assertDefined<T>(value: T | undefined | null, invariant: string, context: LogFields = {}): T {
  if (value === undefined || value === null) {
    failInvariant(invariant, `${invariant}: value is undefined/null`, context)
  }
  return value
}

// ─── Money-path checks ───────────────────────────────────────────────────────

/** Token amounts are unsigned: negative (or NaN-derived) values never execute. */
export function assertAmountWithin(
  amount: bigint,
  bounds: { readonly min?: bigint; readonly max?: bigint },
  invariant: string,
  context: LogFields = {},
): bigint {
  const { min, max } = bounds
  if (amount < 0n) {
    failInvariant(invariant, `${invariant}: negative amount ${amount}`, { ...context, amount })
  }
  if (min !== undefined && amount < min) {
    failInvariant(invariant, `${invariant}: amount ${amount} below minimum ${min}`, { ...context, amount })
  }
  if (max !== undefined && amount > max) {
    failInvariant(invariant, `${invariant}: amount ${amount} above maximum ${max}`, { ...context, amount })
  }
  return amount
}

/** Keeper execution compares the order chain to the configured chain; mismatch must not sign. */
export function assertChainId(
  actual: number,
  expected: number,
  invariant = "chain_id_match",
  context: LogFields = {},
): void {
  if (actual !== expected) {
    failInvariant(invariant, `${invariant}: chain ${actual} != expected ${expected}`, {
      ...context,
      actualChainId: actual,
      expectedChainId: expected,
    })
  }
}

export function assertSlippageBps(
  slippageBps: number,
  maxSlippageBps: number,
  invariant = "slippage_within_cap",
  context: LogFields = {},
): void {
  if (!Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > maxSlippageBps) {
    failInvariant(invariant, `${invariant}: slippage ${slippageBps}bps outside [0, ${maxSlippageBps}]`, {
      ...context,
      slippageBps,
      maxSlippageBps,
    })
  }
}

/** A deadline at-or-before now is expired; equality fails closed. */
export function assertFutureDeadline(
  deadlineMs: number,
  nowMs: number,
  invariant = "deadline_not_expired",
  context: LogFields = {},
): void {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) {
    failInvariant(invariant, `${invariant}: deadline ${deadlineMs} not after now ${nowMs}`, {
      ...context,
      deadlineMs,
      nowMs,
    })
  }
}

const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

/**
 * Validate an EVM address on a money path (recipient / treasury / executor).
 * `requireNonZero` rejects the zero address, the classic "fee to nobody" bug.
 */
export function assertEvmAddress(
  value: string,
  invariant: string,
  context: LogFields = {},
  options: { readonly requireNonZero?: boolean } = {},
): string {
  if (!EVM_ADDRESS_PATTERN.test(value)) {
    failInvariant(invariant, `${invariant}: malformed EVM address`, { ...context, address: value })
  }
  if (options.requireNonZero && value.toLowerCase() === ZERO_ADDRESS) {
    failInvariant(invariant, `${invariant}: zero address on money path`, { ...context, address: value })
  }
  return value
}

/** Keeper policy confidence is defined on [0, 1]; out-of-band values mean a broken evaluator. */
export function assertConfidence01(
  confidence: number,
  invariant = "policy_confidence_in_unit_interval",
  context: LogFields = {},
): number {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    failInvariant(invariant, `${invariant}: confidence ${confidence} outside [0, 1]`, { ...context, confidence })
  }
  return confidence
}

/**
 * Deterministic record/replay harness for keeper policy evaluation.
 *
 * FoundationDB-style idea, scoped to what exists today: a keeper decision is
 * replayable iff every non-deterministic input is captured in the record.
 * For `KeeperService` that means the position-policy snapshot, the tick
 * inputs, and — critically — the logical clock `recordedAtMs`, because
 * `evaluateAntiWhipsaw` reads wall-clock `Date.now()` internally and is
 * therefore NOT replayable against the live service as-is.
 *
 * This module is the harness stub: `replayKeeperRecord` re-runs an evaluator
 * over a recorded input and diffs every output field. `createKeeperServiceEvaluator`
 * wires the real service for range-drift (pure) and uses `referenceAntiWhipsaw`
 * (explicit `nowMs`) for the cooldown check until the service gains a Clock
 * seam — see docs/runbooks/keeper-deterministic-replay.md. The test-suite
 * cross-checks the reference against the real service at frozen system time.
 *
 * Replay is pure: no DB, no network, no wall clock, no signer. Records must
 * never contain secrets (no private keys / RPC credentials) — inputs only.
 */

import { Effect } from "effect"
import type { KeeperService, PolicyEvaluation, PositionPolicy } from "../services/keeper.service"

export interface KeeperEvaluationInput {
  readonly position: PositionPolicy
  readonly currentTick: number
  readonly tickLower: number
  readonly tickUpper: number
}

export interface KeeperEvaluator {
  readonly evaluateRangeDrift: (input: KeeperEvaluationInput) => Promise<PolicyEvaluation>
  /** Anti-whipsaw with an explicit logical clock — the replay seam. */
  readonly evaluateAntiWhipsawAt: (position: PositionPolicy, nowMs: number) => Promise<PolicyEvaluation>
}

export interface KeeperPolicyExpectations {
  readonly rangeDrift: PolicyEvaluation
  readonly antiWhipsaw: PolicyEvaluation
}

export interface KeeperReplayRecord {
  readonly version: 1
  /** Logical clock at capture time; replaces every wall-clock read on replay. */
  readonly recordedAtMs: number
  readonly chainId: number
  readonly input: KeeperEvaluationInput
  readonly expected: KeeperPolicyExpectations
}

export interface ReplayMismatch {
  readonly policy: "range_drift" | "anti_whipsaw"
  readonly field: "shouldExecute" | "policy" | "reason" | "confidence"
  readonly expected: unknown
  readonly actual: unknown
}

export interface ReplayResult {
  readonly ok: boolean
  readonly actual: KeeperPolicyExpectations
  readonly mismatches: readonly ReplayMismatch[]
}

/**
 * Pure reference implementation of the keeper's anti-whipsaw cooldown with an
 * explicit clock. Mirrors `evaluateAntiWhipsaw` in keeper.service.ts exactly
 * (including its remaining-seconds arithmetic); kept honest by a test that
 * compares it against the real service at frozen system time.
 */
export function referenceAntiWhipsaw(position: PositionPolicy, nowMs: number): PolicyEvaluation {
  const lastRebalance = position.lastRebalanceAt ?? 0
  const elapsed = nowMs - lastRebalance

  if (elapsed < position.cooldownSeconds * 1000) {
    const remaining = position.cooldownSeconds - Math.floor(elapsed / 1000)
    return {
      shouldExecute: false,
      policy: "anti_whipsaw",
      reason: `Cooldown active: ${Math.ceil(remaining)}s remaining`,
      confidence: 0,
    }
  }

  return {
    shouldExecute: true,
    policy: "anti_whipsaw",
    reason: "Cooldown elapsed",
    confidence: 1,
  }
}

/**
 * Adapter from the live Effect service to the replay evaluator.
 * Range-drift delegates to the real service; anti-whipsaw uses the reference
 * clock seam because the service method reads `Date.now()` internally.
 */
export function createKeeperServiceEvaluator(service: KeeperService): KeeperEvaluator {
  return {
    evaluateRangeDrift: async (input) =>
      Effect.runPromise(
        service.evaluateRangeDrift(input.position, input.currentTick, input.tickLower, input.tickUpper),
      ),
    evaluateAntiWhipsawAt: async (position, nowMs) => referenceAntiWhipsaw(position, nowMs),
  }
}

/** Capture a record: run the evaluator once at `recordedAtMs` and freeze outputs as expectations. */
export async function createKeeperReplayRecord(
  recordedAtMs: number,
  chainId: number,
  input: KeeperEvaluationInput,
  evaluator: KeeperEvaluator,
): Promise<KeeperReplayRecord> {
  const expected: KeeperPolicyExpectations = {
    rangeDrift: await evaluator.evaluateRangeDrift(input),
    antiWhipsaw: await evaluator.evaluateAntiWhipsawAt(input.position, recordedAtMs),
  }
  return { version: 1, recordedAtMs, chainId, input, expected }
}

const POLICY_FIELDS = ["shouldExecute", "policy", "reason", "confidence"] as const

function diffPolicy(
  policy: ReplayMismatch["policy"],
  expected: PolicyEvaluation,
  actual: PolicyEvaluation,
  mismatches: ReplayMismatch[],
): void {
  for (const field of POLICY_FIELDS) {
    if (!Object.is(expected[field], actual[field])) {
      mismatches.push({ policy, field, expected: expected[field], actual: actual[field] })
    }
  }
}

/** Re-run every recorded evaluation at the recorded logical time and diff all fields. */
export async function replayKeeperRecord(
  record: KeeperReplayRecord,
  evaluator: KeeperEvaluator,
): Promise<ReplayResult> {
  const actual: KeeperPolicyExpectations = {
    rangeDrift: await evaluator.evaluateRangeDrift(record.input),
    antiWhipsaw: await evaluator.evaluateAntiWhipsawAt(record.input.position, record.recordedAtMs),
  }
  const mismatches: ReplayMismatch[] = []
  diffPolicy("range_drift", record.expected.rangeDrift, actual.rangeDrift, mismatches)
  diffPolicy("anti_whipsaw", record.expected.antiWhipsaw, actual.antiWhipsaw, mismatches)
  return { ok: mismatches.length === 0, actual, mismatches }
}

/** Stable JSON: object keys sorted recursively, bigint as string. Basis for record hashing. */
export function canonicalKeeperJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(typeof value === "bigint" ? value.toString() : value) ?? "null"
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalKeeperJson(entry)).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalKeeperJson(entry)}`).join(",")}}`
}

/** SHA-256 of the canonical record — the id under which a replay corpus is stored/deduped. */
export async function keeperRecordHash(record: KeeperReplayRecord): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalKeeperJson(record))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Keeper record/replay harness — a recorded evaluation must replay
 * byte-identical outputs at the recorded logical time, using the REAL
 * KeeperService for range-drift. The anti-whipsaw reference is cross-checked
 * against the real service at frozen system time (the service reads
 * Date.now() internally; replay itself never touches the wall clock).
 */

import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  canonicalKeeperJson,
  createKeeperReplayRecord,
  createKeeperServiceEvaluator,
  type KeeperEvaluationInput,
  keeperRecordHash,
  referenceAntiWhipsaw,
  replayKeeperRecord,
} from "../src/observability/keeper-replay"
import { KeeperService, KeeperServiceLive, type PositionPolicy } from "../src/services/keeper.service"

const CHAIN_ID = 11155111
// Fixed logical capture time: 100s after the last rebalance, inside a 3600s cooldown.
const RECORDED_AT_MS = 1_700_000_100_000

const position: PositionPolicy = {
  id: 1,
  userAddress: "0x1111111111111111111111111111111111111111",
  positionId: "pos-1",
  poolId: "0x00",
  policyType: "auto_recenter",
  isActive: true,
  lastRebalanceAt: RECORDED_AT_MS - 100_000,
  rebalanceCount: 2,
  minDriftBps: 500,
  cooldownSeconds: 3600,
  createdAt: RECORDED_AT_MS - 86_400_000,
  chainId: CHAIN_ID,
}

const input: KeeperEvaluationInput = {
  position,
  // 2000 ticks beyond the upper bound of a 10000-tick range = 2000 bps drift.
  currentTick: 2200,
  tickLower: -5000,
  tickUpper: 200,
}

function fakeSqlLayer() {
  const fakeSql = (() => Effect.succeed([])) as unknown as SqlClient.SqlClient
  return Layer.succeed(SqlClient.SqlClient, fakeSql)
}

async function withKeeperService<T>(run: (svc: KeeperService) => Promise<T>): Promise<T> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* KeeperService
      return yield* Effect.promise(() => run(svc))
    }).pipe(Effect.provide(KeeperServiceLive.pipe(Layer.provide(fakeSqlLayer())))),
  )
}

afterEach(() => {
  vi.useRealTimers()
})

describe("keeper record/replay", () => {
  it("records through the real service and replays identical outputs at recorded time", async () => {
    await withKeeperService(async (svc) => {
      const evaluator = createKeeperServiceEvaluator(svc)
      const record = await createKeeperReplayRecord(RECORDED_AT_MS, CHAIN_ID, input, evaluator)

      expect(record.expected.rangeDrift).toMatchObject({ shouldExecute: true, policy: "range_drift" })
      expect(record.expected.antiWhipsaw).toMatchObject({ shouldExecute: false, policy: "anti_whipsaw" })

      // Replay runs "later" in wall-clock terms but must use recordedAtMs.
      const result = await replayKeeperRecord(record, evaluator)
      expect(result.ok).toBe(true)
      expect(result.mismatches).toEqual([])
      expect(result.actual).toEqual(record.expected)
    })
  })

  it("reference anti-whipsaw matches the real service at frozen system time", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(RECORDED_AT_MS)
    await withKeeperService(async (svc) => {
      const real = await Effect.runPromise(svc.evaluateAntiWhipsaw(position))
      expect(referenceAntiWhipsaw(position, RECORDED_AT_MS)).toEqual(real)

      // Cooldown elapsed branch, also at frozen time.
      const elapsedPosition: PositionPolicy = { ...position, lastRebalanceAt: RECORDED_AT_MS - 3_600_001 }
      const realElapsed = await Effect.runPromise(svc.evaluateAntiWhipsaw(elapsedPosition))
      expect(referenceAntiWhipsaw(elapsedPosition, RECORDED_AT_MS)).toEqual(realElapsed)
      expect(realElapsed).toMatchObject({ shouldExecute: true, reason: "Cooldown elapsed" })
    })
  })

  it("flags tampered expectations field-by-field", async () => {
    await withKeeperService(async (svc) => {
      const evaluator = createKeeperServiceEvaluator(svc)
      const record = await createKeeperReplayRecord(RECORDED_AT_MS, CHAIN_ID, input, evaluator)
      const tampered = {
        ...record,
        expected: {
          ...record.expected,
          rangeDrift: { ...record.expected.rangeDrift, shouldExecute: false },
        },
      }

      const result = await replayKeeperRecord(tampered, evaluator)
      expect(result.ok).toBe(false)
      expect(result.mismatches).toEqual([
        expect.objectContaining({ policy: "range_drift", field: "shouldExecute", expected: false, actual: true }),
      ])
    })
  })

  it("hash is stable under key reordering (canonical JSON)", async () => {
    await withKeeperService(async (svc) => {
      const evaluator = createKeeperServiceEvaluator(svc)
      const record = await createKeeperReplayRecord(RECORDED_AT_MS, CHAIN_ID, input, evaluator)
      const reordered = JSON.parse(
        canonicalKeeperJson({
          input: record.input,
          version: record.version,
          expected: record.expected,
          chainId: record.chainId,
          recordedAtMs: record.recordedAtMs,
        }),
      ) as typeof record

      expect(await keeperRecordHash(reordered)).toBe(await keeperRecordHash(record))
      expect(canonicalKeeperJson({ b: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":1}')
    })
  })

  it("in-range positions record shouldExecute=false for range drift", async () => {
    await withKeeperService(async (svc) => {
      const evaluator = createKeeperServiceEvaluator(svc)
      const record = await createKeeperReplayRecord(RECORDED_AT_MS, CHAIN_ID, { ...input, currentTick: 0 }, evaluator)
      expect(record.expected.rangeDrift).toEqual({
        shouldExecute: false,
        policy: "range_drift",
        reason: "Position is within range",
        confidence: 0,
      })
      expect((await replayKeeperRecord(record, evaluator)).ok).toBe(true)
    })
  })
})

/**
 * Keeper TWAP read-path guard (#323) — pure unit tests for the freshness /
 * window-bound helpers shared by the queue-handler TP/SL evaluation path and
 * the keeper volatility policy.
 *
 * Semantics pinned here:
 * - TWAP is usable only when the newest AetherHook observation lies inside
 *   the order's averaging window (the contract extrapolates beyond its last
 *   observation, so an idle pool would otherwise look freshly priced).
 * - Missing / future / out-of-window observations fail closed.
 * - The window bound mirrors the TP/SL route cap (1..3600s); AetherHook
 *   exposes no MAX_TWAP_WINDOW constant (getTwapTick only rejects 0 and
 *   windows older than the retained 1024-slot buffer).
 * - Cache keys are chain-qualified so a TWAP cached for one chain can never
 *   be read as another chain's price for the same pool id.
 */

import { describe, expect, it } from "vitest"
import {
  evaluateTwapFreshness,
  MAX_TWAP_WINDOW_SECONDS,
  parseTwapCacheEntry,
  resolveTwapWindowSeconds,
  twapCacheKey,
} from "../../src/services/keeper-twap"

const NOW_MS = 1_800_000_000_000

describe("resolveTwapWindowSeconds", () => {
  it("accepts in-bound integer windows", () => {
    expect(resolveTwapWindowSeconds(1)).toBe(1)
    expect(resolveTwapWindowSeconds(300)).toBe(300)
    expect(resolveTwapWindowSeconds(MAX_TWAP_WINDOW_SECONDS)).toBe(MAX_TWAP_WINDOW_SECONDS)
  })

  it("rejects zero, negative, over-max, fractional, and non-finite windows (fail closed)", () => {
    expect(resolveTwapWindowSeconds(0)).toBeNull()
    expect(resolveTwapWindowSeconds(-300)).toBeNull()
    expect(resolveTwapWindowSeconds(MAX_TWAP_WINDOW_SECONDS + 1)).toBeNull()
    expect(resolveTwapWindowSeconds(300.5)).toBeNull()
    expect(resolveTwapWindowSeconds(Number.NaN)).toBeNull()
    expect(resolveTwapWindowSeconds(Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe("evaluateTwapFreshness", () => {
  it("is fresh when the newest observation is inside the averaging window", () => {
    const result = evaluateTwapFreshness({
      observedAtMs: NOW_MS - 299_000,
      nowMs: NOW_MS,
      twapWindowSeconds: 300,
    })
    expect(result.fresh).toBe(true)
    expect(result.ageMs).toBe(299_000)
  })

  it("is fresh at exactly the window boundary", () => {
    expect(evaluateTwapFreshness({ observedAtMs: NOW_MS - 300_000, nowMs: NOW_MS, twapWindowSeconds: 300 }).fresh).toBe(
      true,
    )
  })

  it("refuses a stale observation older than the window (extrapolated tail only)", () => {
    const result = evaluateTwapFreshness({
      observedAtMs: NOW_MS - 301_000,
      nowMs: NOW_MS,
      twapWindowSeconds: 300,
    })
    expect(result.fresh).toBe(false)
    expect(result.reason).toContain("stale")
  })

  it("refuses missing observation timestamps", () => {
    for (const observedAtMs of [null, undefined, 0, Number.NaN]) {
      expect(evaluateTwapFreshness({ observedAtMs, nowMs: NOW_MS, twapWindowSeconds: 300 }).fresh).toBe(false)
    }
  })

  it("refuses future-dated observations (clock skew cannot mint freshness)", () => {
    expect(evaluateTwapFreshness({ observedAtMs: NOW_MS + 1_000, nowMs: NOW_MS, twapWindowSeconds: 300 }).fresh).toBe(
      false,
    )
  })
})

describe("twapCacheKey", () => {
  it("is chain-qualified", () => {
    expect(twapCacheKey(11155111, "0xpool", 300)).toBe("twap:11155111:0xpool:300")
    expect(twapCacheKey(1, "0xpool", 300)).not.toBe(twapCacheKey(11155111, "0xpool", 300))
  })
})

describe("parseTwapCacheEntry", () => {
  it("parses price + updatedAt from a well-formed entry", () => {
    expect(parseTwapCacheEntry(JSON.stringify({ price: "2000", updatedAt: NOW_MS }))).toEqual({
      priceX18: "2000",
      updatedAtMs: NOW_MS,
    })
  })

  it("returns null updatedAtMs for legacy entries without updatedAt (guard fails closed downstream)", () => {
    expect(parseTwapCacheEntry(JSON.stringify({ price: "2000" }))).toEqual({
      priceX18: "2000",
      updatedAtMs: null,
    })
  })

  it("returns null for malformed payloads / prices", () => {
    expect(parseTwapCacheEntry("not-json")).toBeNull()
    expect(parseTwapCacheEntry(JSON.stringify({ price: "abc", updatedAt: NOW_MS }))).toBeNull()
    expect(parseTwapCacheEntry(JSON.stringify({ price: 2000, updatedAt: NOW_MS }))).toBeNull()
  })
})

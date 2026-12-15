/**
 * KV cache service — corrupt/foreign entries must degrade to `none`, never
 * escape as an Effect defect.
 */

import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import { KVCacheService } from "../../src/services/kv"

const makeKv = (value: string | null) => ({ get: async () => value }) as unknown as KVNamespace

const readPrice = (kv: KVNamespace, tokenAddress: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const svc = yield* KVCacheService
      return yield* svc.getPrice(kv, tokenAddress)
    }).pipe(Effect.provide(KVCacheService.layer)),
  )

describe("KVCacheService", () => {
  it("getPrice returns none for a corrupt KV payload instead of dying", async () => {
    const result = await readPrice(makeKv("not-json{"), "0xabc")
    expect(Option.isNone(result)).toBe(true)
  })

  it("getSession returns none for a corrupt KV payload instead of dying", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* KVCacheService
        return yield* svc.getSession(makeKv('{"userAddress":'), "tok")
      }).pipe(Effect.provide(KVCacheService.layer)),
    )
    expect(Option.isNone(result)).toBe(true)
  })

  it("getPrices fetches concurrently and once per unique address", async () => {
    let inFlight = 0
    let maxInFlight = 0
    let calls = 0
    const kv = {
      get: async (key: string) => {
        calls++
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 10))
        inFlight--
        return JSON.stringify({ tokenAddress: key.slice("price:".length), priceUsd: 1, updatedAt: 1 })
      },
    } as unknown as KVNamespace
    const unique = Array.from({ length: 10 }, (_, i) => `0xtok${i}`)
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* KVCacheService
        // 20 inputs, 10 unique: duplicates must not re-fetch.
        return yield* svc.getPrices(kv, [...unique, ...unique])
      }).pipe(Effect.provide(KVCacheService.layer)),
    )
    expect(Object.keys(result)).toHaveLength(10)
    expect(calls).toBe(10)
    // Sequential fan-out would keep maxInFlight at 1 (100-token reads cost
    // 100x one get's latency — measured 602ms at 5ms/get before the fix).
    expect(maxInFlight).toBeGreaterThan(1)
  })

  it("getPrice still parses a well-formed entry", async () => {
    const result = await readPrice(
      makeKv(JSON.stringify({ tokenAddress: "0xabc", priceUsd: 1.5, updatedAt: 1 })),
      "0xabc",
    )
    expect(Option.isSome(result)).toBe(true)
    if (Option.isSome(result)) {
      expect(result.value.priceUsd).toBe(1.5)
    }
  })
})

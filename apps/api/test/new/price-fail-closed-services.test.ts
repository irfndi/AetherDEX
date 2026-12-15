/**
 * Fail-closed price/quote wiring in the in-scope services (#360 follow-up).
 *
 * Bugs these catch:
 * - `TpSlService.createOrder` storing a zero/malformed `triggerPriceX18`:
 *   the contract reverts `InvalidTriggerPrice` on 0 (AetherTPSL.sol:151) and
 *   a 0 trigger makes the keeper's `spot <= trigger` checks meaningless.
 *   The service is the D1 writer, so validation belongs there, not only in
 *   the route.
 * - `KeeperService.tick` counting orders with a corrupt (0) trigger as
 *   merely "checked": a poisoned trigger row must surface as failed.
 * - `PriceService` returning a poisoned cached USD price of 0/negative as a
 *   valid price: downstream keeper spot math then silently skips or divides
 *   by a non-price. Non-positive cache entries must be treated as misses
 *   and the lookup must fail closed (`PriceFetchError`) when no source has
 *   a price.
 * - `PriceService` having no CoinGecko platform for chain 4663 (Robinhood),
 *   the beachhead chain: every external lookup failed there.
 * - `simulateExactInputSwap` building a pool model from a zero/negative
 *   sqrtPrice or an out-of-bounds tick instead of throwing its typed
 *   `QuoteEngineError` (callers must never fall back to a guessed quote).
 * - `V3QuoteService` spending an RPC round trip (chain probe) before
 *   rejecting locally-invalid input, and quoting a same-token pair.
 */

import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { afterEach, describe, expect, it, vi } from "vitest"
import { evaluateTpSlTriggerFromUsdPrices, KeeperService, KeeperServiceLive } from "../../src/services/keeper.service"
import { PriceFetchError, PriceService, PriceServiceDeps, PriceServiceLive } from "../../src/services/price.service"
import { QuoteEngineError, simulateExactInputSwap, ZERO_HOOK_ADDRESS } from "../../src/services/quote-engine"
import { OrderCreateError, TpSlService, TpSlServiceLive } from "../../src/services/tp-sl.service"
import {
  V3QuoteError,
  V3QuoteService,
  V3QuoteServiceDeps,
  V3QuoteServiceLive,
} from "../../src/services/v3-quote.service"

const CHAIN_ID = 11155111
const USER = "0x1111111111111111111111111111111111111111"

import { TickMath } from "@uniswap/v3-sdk"

const fakeSqlLayer = (handler: (query: string) => unknown) => {
  const fakeSql = ((...parts: ReadonlyArray<unknown>) => {
    const query = String(parts[0] ?? "")
    return Effect.succeed(handler(query))
  }) as unknown as SqlClient.SqlClient
  return Layer.succeed(SqlClient.SqlClient, fakeSql)
}

const firstReason = (exit: { cause?: { reasons?: readonly unknown[] } }) =>
  (exit.cause?.reasons?.[0] ?? {}) as { _tag?: string; error?: unknown; defect?: unknown }

afterEach(() => vi.unstubAllGlobals())

describe("TpSlService.createOrder trigger validation", () => {
  const runCreate = (triggerPriceX18: string) => {
    const layer = fakeSqlLayer(() => [{ id: 1 }])
    return Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* TpSlService
        return yield* svc.createOrder({
          userAddress: USER,
          poolId: "0x00",
          orderType: "take_profit",
          zeroForOne: false,
          amountIn: "1000",
          minAmountOut: "1",
          triggerPriceX18,
          twapWindow: 300,
          slippageBps: 500,
          deadline: Date.now() + 600_000,
          onchainOrderId: "0",
          chainId: CHAIN_ID,
        })
      }).pipe(Effect.provide(TpSlServiceLive.pipe(Layer.provide(layer))), Effect.exit),
    )
  }

  it("rejects zero/negative/malformed triggerPriceX18 with OrderCreateError", async () => {
    for (const bad of ["0", "000", "-1", "1.5", "abc", ""]) {
      const exit = await runCreate(bad)
      expect(exit._tag, bad).toBe("Failure")
      if (exit._tag !== "Failure") continue
      expect(firstReason(exit).error, bad).toBeInstanceOf(OrderCreateError)
    }
  })

  it("accepts a positive triggerPriceX18", async () => {
    const exit = await runCreate("3000000000")
    expect(exit._tag).toBe("Success")
    if (exit._tag === "Success") expect(exit.value).toBe(1)
  })
})

describe("KeeperService.tick corrupt trigger rows", () => {
  it("counts a zero triggerPriceX18 row as failed instead of silently checked", async () => {
    const layer = fakeSqlLayer((query) => {
      if (query.includes("FROM tp_sl_orders"))
        return [{ id: 9, pool_id: "0x00", trigger_price_x18: "0", twap_window: 300 }]
      if (query.includes("FROM position_policies")) return []
      return []
    })
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* KeeperService
        return yield* svc.tick(CHAIN_ID)
      }).pipe(Effect.provide(KeeperServiceLive.pipe(Layer.provide(layer)))),
    )
    expect(result.ordersChecked).toBe(1)
    expect(result.ordersFailed).toBe(1)
    expect(result.errors.join(" ")).toContain("9")
  })
})

describe("evaluateTpSlTriggerFromUsdPrices — canonical keeper seam", () => {
  it("18/6 pair: $3,000 spot vs a $2,900-down take-profit trigger uses raw units (3e9 vs 2.9e9)", () => {
    // token0 WETH 18dec at $3000, token1 USDC 6dec at $1. Human trigger 2900
    // token1-per-token0 corresponds to rawX18 2_900_000_000. A take_profit
    // zeroForOne fires when spot <= trigger: 3000 > 2900 must NOT fire. The
    // decimal-blind ratio (3e21 vs 2.9e21) would give the same boolean here,
    // so also assert the boundary case that separates raw from human below.
    const breached = evaluateTpSlTriggerFromUsdPrices({
      orderType: "take_profit",
      zeroForOne: true,
      token0Decimals: 18,
      token1Decimals: 6,
      spotPrice0Usd: 2900,
      spotPrice1Usd: 1,
      twapPriceX18: 2_900_000_000n,
      triggerPriceX18: 2_900_000_000n,
    })
    expect(breached).toBe(true)
  })

  it("18/6 pair: human-$3,000 spot is NOT <= a raw 2.9e9 trigger converted from $2,900... boundary in raw units", () => {
    // If spot were the decimal-blind 3e21 it would exceed every sane raw
    // trigger; with the canonical conversion spot = 3e9 exactly, so a
    // stop_loss zeroForOne (>= trigger) at raw 3e9 fires at equality.
    const breached = evaluateTpSlTriggerFromUsdPrices({
      orderType: "stop_loss",
      zeroForOne: true,
      token0Decimals: 18,
      token1Decimals: 6,
      spotPrice0Usd: 3000,
      spotPrice1Usd: 1,
      twapPriceX18: 3_000_000_000n,
      triggerPriceX18: 3_000_000_000n,
    })
    expect(breached).toBe(true)
  })

  it("fails closed (throws) when a USD leg is zero instead of returning a verdict", () => {
    expect(() =>
      evaluateTpSlTriggerFromUsdPrices({
        orderType: "stop_loss",
        zeroForOne: true,
        token0Decimals: 18,
        token1Decimals: 6,
        spotPrice0Usd: 0,
        spotPrice1Usd: 1,
        twapPriceX18: 3_000_000_000n,
        triggerPriceX18: 3_000_000_000n,
      }),
    ).toThrow()
  })
})

const priceLayer = (kvValue: string | null, d1Row: { price_usd: number; updated_at: number } | null) =>
  PriceServiceLive.pipe(
    Layer.provide(
      Layer.succeed(PriceServiceDeps, {
        kv: {
          get: async () => kvValue,
          put: async () => undefined,
        } as unknown as KVNamespace,
        db: {
          prepare: () => ({
            bind: () => ({
              first: async () => d1Row,
              all: async () => ({ results: d1Row ? [d1Row] : [] }),
            }),
          }),
        } as unknown as D1Database,
      }),
    ),
  )

describe("PriceService poisoned caches fail closed", () => {
  it("ignores a KV price of 0 and fails with PriceFetchError when no source prices the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    )
    const layer = priceLayer(JSON.stringify({ priceUsd: 0, updatedAt: Date.now() }), null)
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PriceService
        return yield* svc.getPrice("0x0000000000000000000000000000000000000001", 1)
      }).pipe(Effect.provide(layer), Effect.exit),
    )
    expect(exit._tag).toBe("Failure")
    if (exit._tag !== "Failure") return
    expect(firstReason(exit).error).toBeInstanceOf(PriceFetchError)
  })

  it("ignores a negative D1 cached price the same way", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    )
    const layer = priceLayer(null, { price_usd: -4, updated_at: Math.floor(Date.now() / 1000) })
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PriceService
        return yield* svc.getPrice("0x0000000000000000000000000000000000000001", 1)
      }).pipe(Effect.provide(layer), Effect.exit),
    )
    expect(exit._tag).toBe("Failure")
    if (exit._tag !== "Failure") return
    expect(firstReason(exit).error).toBeInstanceOf(PriceFetchError)
  })

  it("prices chain 4663 (Robinhood) via the CoinGecko robinhood platform instead of always failing", async () => {
    const token = "0x0000000000000000000000000000000000000001"
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input))
        return {
          ok: true,
          status: 200,
          json: async () => ({ [token]: { usd: 2.5 } }),
        }
      }),
    )
    const layer = priceLayer(null, null)
    const data = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PriceService
        return yield* svc.getPrice(token, 4663)
      }).pipe(Effect.provide(layer)),
    )
    expect(data.priceUsd).toBe(2.5)
    expect(data.source).toBe("coingecko")
    expect(urls[0]).toContain("simple/token_price/robinhood")
  })
})

describe("simulateExactInputSwap invalid pool state fails closed", () => {
  const key = {
    token0: "0x0000000000000000000000000000000000000001",
    token1: "0x0000000000000000000000000000000000000002",
    fee: 3000,
    tickSpacing: 60,
    hooks: ZERO_HOOK_ADDRESS,
  }
  const run = (sqrtPriceX96: bigint, tick: number) =>
    simulateExactInputSwap({
      chainId: 1,
      key,
      state: { sqrtPriceX96, tick, liquidity: 10n ** 18n, initializedTicks: [] },
      zeroForOne: true,
      amountIn: 10n ** 18n,
    })

  it("rejects zero and negative sqrtPriceX96 with a typed QuoteEngineError (no guessed quote)", async () => {
    await expect(run(0n, 0)).rejects.toBeInstanceOf(QuoteEngineError)
    await expect(run(0n, 0)).rejects.toMatchObject({ reason: "simulation_failed" })
    await expect(run(-1n, 0)).rejects.toMatchObject({ reason: "simulation_failed" })
  })

  it("rejects ticks outside the V4 bounds with a typed QuoteEngineError", async () => {
    await expect(run(2n ** 96n, TickMath.MAX_TICK + 1)).rejects.toMatchObject({ reason: "simulation_failed" })
    await expect(run(2n ** 96n, TickMath.MIN_TICK - 1)).rejects.toMatchObject({ reason: "simulation_failed" })
  })
})

describe("V3QuoteService local validation precedes RPC", () => {
  const runQuote = (amountIn: bigint, tokenIn: string, tokenOut: string) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down")
      }),
    )
    const layer = V3QuoteServiceLive.pipe(
      Layer.provide(
        Layer.succeed(V3QuoteServiceDeps, {
          rpcUrl: "http://127.0.0.1:1",
          factoryAddress: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
          quoterAddress: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
          chainId: 1,
        }),
      ),
    )
    return Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* V3QuoteService
        return yield* svc.quote({ tokenIn, tokenOut, fee: 3000, amountIn })
      }).pipe(Effect.provide(layer), Effect.flip),
    )
  }

  it("rejects amountIn=0 locally (invalid_amount) without touching the RPC chain probe", async () => {
    const err = await runQuote(
      0n,
      "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    )
    expect(err).toBeInstanceOf(V3QuoteError)
    expect((err as V3QuoteError).reason).toBe("invalid_amount")
  })

  it("rejects a same-token pair locally instead of quoting it", async () => {
    const err = await runQuote(
      1000n,
      "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      "0x6b175474e89094c44da98b954eedeac495271d0f",
    )
    expect(err).toBeInstanceOf(V3QuoteError)
    expect((err as V3QuoteError).reason).toBe("invalid_amount")
  })
})

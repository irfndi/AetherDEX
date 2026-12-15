/**
 * Decimal-aware raw priceX18 convention — regression + property tests.
 *
 * Bugs these catch (docs/research/feature-integrity.md §11, #360):
 * - Keeper spot computed as the human USD ratio `price0USD/price1USD * 1e18`
 *   and compared against contract `triggerPriceX18`, which is the RAW ratio
 *   (token1 raw units per token0 raw unit) scaled by 1e18. On an 18/6-decimal
 *   pair (WETH/USDC at $3,000) the naive value is 3e21 while the on-chain spot
 *   is 3e9 — off by 10^12, so stop-losses silently never fire. Equal-decimal
 *   fixtures hide this, which is why every case below varies the decimals.
 * - Accepting zero/negative/tiny prices as a usable priceX18: a 0 spot
 *   satisfies `spot <= trigger` for take-profit zeroForOne orders (false
 *   trigger), and a 0 trigger is rejected on-chain. All conversions must
 *   fail closed instead of returning 0.
 *
 * Convention under test (mirrors `AetherTPSL._tickToPriceX18` /
 * `AetherHook._tickToPriceX18`, two-step floor):
 *   priceX18 = floor(rawToken1PerRawToken0 * 1e18)
 *   human USD ratio H = price0USD / price1USD  (human token1 per human token0)
 *   priceX18 = H * 10^(18 + decimals1 - decimals0)
 */

import { TickMath } from "@uniswap/v3-sdk"
import fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  humanPriceToRawPriceX18,
  isTpSlTriggerBreached,
  PriceConventionError,
  parseRawPriceX18,
  rawPriceX18ToHumanPriceScaled18,
  sqrtPriceX96ToRawPriceX18,
  tickToRawPriceX18,
  usdPricesToRawPriceX18,
} from "../../src/lib/price-convention"

const Q96 = 2n ** 96n

/** Independent spec oracle: AetherTPSL._tickToPriceX18 two-step floor formula. */
const specSqrtToPriceX18 = (sqrtPriceX96: bigint): bigint => {
  const priceX96 = (sqrtPriceX96 * sqrtPriceX96) / Q96
  return (priceX96 * 10n ** 18n) / Q96
}

/** Independent spec oracle for the USD-ratio conversion at 6-decimal input scale. */
const specUsdToRawPriceX18 = (p0Scaled6: bigint, p1Scaled6: bigint, dec0: number, dec1: number): bigint => {
  const shift = 18 + dec1 - dec0
  return shift >= 0 ? (p0Scaled6 * 10n ** BigInt(shift)) / p1Scaled6 : p0Scaled6 / (p1Scaled6 * 10n ** BigInt(-shift))
}

const scaled6ToPriceString = (scaled: bigint): string =>
  `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, "0")}`

describe("usdPricesToRawPriceX18 — the 10^12 keeper bug", () => {
  it("18/6 pair (WETH/USDC $3,000/$1): returns 3e9, NOT the decimal-blind 3e21", () => {
    const priceX18 = usdPricesToRawPriceX18({
      price0Usd: 3000,
      price1Usd: 1,
      token0Decimals: 18,
      token1Decimals: 6,
    })
    expect(priceX18).toBe(3_000_000_000n)
    expect(priceX18).not.toBe(3_000_000_000_000_000_000_000n)
  })

  it("6/18 pair (USDC/WETH, both directions): inverts the 18/6 case exactly", () => {
    const priceX18 = usdPricesToRawPriceX18({
      price0Usd: 1,
      price1Usd: 3000,
      token0Decimals: 6,
      token1Decimals: 18,
    })
    expect(priceX18).toBe(10n ** 27n / 3n)
  })

  it("18/18 and 6/6 equal-decimal pairs coincide with the naive USD ratio (why old tests passed)", () => {
    expect(usdPricesToRawPriceX18({ price0Usd: 3000, price1Usd: 1, token0Decimals: 18, token1Decimals: 18 })).toBe(
      3000n * 10n ** 18n,
    )
    expect(usdPricesToRawPriceX18({ price0Usd: 2, price1Usd: 1, token0Decimals: 6, token1Decimals: 6 })).toBe(
      2n * 10n ** 18n,
    )
  })

  it("8-decimal token0 (WBTC-like): 8/6 at $60,000/$1 scales by 10^16, not 10^18", () => {
    expect(usdPricesToRawPriceX18({ price0Usd: 60000, price1Usd: 1, token0Decimals: 8, token1Decimals: 6 })).toBe(
      60000n * 10n ** 16n,
    )
    expect(usdPricesToRawPriceX18({ price0Usd: 1, price1Usd: 60000, token0Decimals: 8, token1Decimals: 18 })).toBe(
      10n ** 24n / 6n,
    )
  })

  it("accepts exact decimal strings incl. exponent notation (DexScreener/CoinGecko wire shapes)", () => {
    expect(
      usdPricesToRawPriceX18({ price0Usd: "3000.50", price1Usd: "1", token0Decimals: 18, token1Decimals: 6 }),
    ).toBe(3_000_500_000n)
    expect(
      usdPricesToRawPriceX18({ price0Usd: "3e3", price1Usd: "1e-2", token0Decimals: 18, token1Decimals: 18 }),
    ).toBe(300_000n * 10n ** 18n)
  })

  it("fails closed on zero, negative, non-finite, and malformed USD prices", () => {
    const base = { token0Decimals: 18, token1Decimals: 6 }
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: 0, price1Usd: 1 })).toThrow(PriceConventionError)
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: 3000, price1Usd: 0 })).toThrow(PriceConventionError)
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: -1, price1Usd: 1 })).toThrow(PriceConventionError)
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: Number.NaN, price1Usd: 1 })).toThrow(PriceConventionError)
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: 3000, price1Usd: Number.POSITIVE_INFINITY })).toThrow(
      PriceConventionError,
    )
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: "abc", price1Usd: 1 })).toThrow(PriceConventionError)
    expect(() => usdPricesToRawPriceX18({ ...base, price0Usd: "", price1Usd: 1 })).toThrow(PriceConventionError)
  })

  it("fails closed when a tiny price cannot be represented instead of returning a 0 priceX18", () => {
    // 1e-25 USD at 18-decimal input scale floors to 0 scaled units.
    expect(() =>
      usdPricesToRawPriceX18({
        price0Usd: "0.0000000000000000000000001",
        price1Usd: 1,
        token0Decimals: 18,
        token1Decimals: 18,
      }),
    ).toThrow(PriceConventionError)
    // Human price 1e-25 on an 18/18 pair is 1e-7 rawX18 — floors to 0, must not become a 0 trigger.
    expect(() => humanPriceToRawPriceX18("0.0000000000000000000000001", 18, 18)).toThrow(PriceConventionError)
  })

  it("rejects invalid token decimals instead of guessing an exponent", () => {
    for (const bad of [-1, 1.5, 256, Number.NaN]) {
      expect(() =>
        usdPricesToRawPriceX18({ price0Usd: 1, price1Usd: 1, token0Decimals: bad, token1Decimals: 6 }),
      ).toThrow(PriceConventionError)
      expect(() =>
        usdPricesToRawPriceX18({ price0Usd: 1, price1Usd: 1, token0Decimals: 18, token1Decimals: bad }),
      ).toThrow(PriceConventionError)
    }
  })
})

describe("humanPriceToRawPriceX18 / rawPriceX18ToHumanPriceScaled18", () => {
  it("converts human token1-per-token0 prices with the decimal shift in both directions", () => {
    expect(humanPriceToRawPriceX18("3000", 18, 6)).toBe(3_000_000_000n)
    expect(humanPriceToRawPriceX18("0.5", 6, 6)).toBe(5n * 10n ** 17n)
    expect(humanPriceToRawPriceX18("2.5", 6, 18)).toBe(25n * 10n ** 29n)
    expect(humanPriceToRawPriceX18(0.0003333333333333333, 6, 18)).toBeGreaterThan(0n)
  })

  it("inverts the 18/6 conversion: raw 3e9 is human $3,000 scaled by 1e18", () => {
    expect(rawPriceX18ToHumanPriceScaled18(3_000_000_000n, 18, 6)).toBe(3000n * 10n ** 18n)
    expect(rawPriceX18ToHumanPriceScaled18(2n * 10n ** 18n, 6, 6)).toBe(2n * 10n ** 18n)
    expect(rawPriceX18ToHumanPriceScaled18(10n ** 18n, 6, 18)).toBe(1_000_000n)
  })

  it("fails closed on non-positive human/raw inputs", () => {
    expect(() => humanPriceToRawPriceX18("0", 18, 18)).toThrow(PriceConventionError)
    expect(() => humanPriceToRawPriceX18("-2", 18, 18)).toThrow(PriceConventionError)
    expect(() => rawPriceX18ToHumanPriceScaled18(0n, 18, 6)).toThrow(PriceConventionError)
    expect(() => rawPriceX18ToHumanPriceScaled18(-5n, 18, 6)).toThrow(PriceConventionError)
  })
})

describe("sqrtPriceX96ToRawPriceX18 / tickToRawPriceX18 — contract mirror", () => {
  it("matches AetherTPSL._tickToPriceX18 at unit price and simple multiples", () => {
    expect(sqrtPriceX96ToRawPriceX18(Q96)).toBe(10n ** 18n)
    expect(sqrtPriceX96ToRawPriceX18(2n * Q96)).toBe(4n * 10n ** 18n)
    expect(sqrtPriceX96ToRawPriceX18(Q96 / 2n)).toBe(250_000_000_000_000_000n)
    expect(tickToRawPriceX18(0)).toBe(10n ** 18n)
  })

  it("tickToRawPriceX18 equals the sqrtPrice conversion at that tick's sqrtRatio", () => {
    for (const tick of [-887272, -100000, -1, 1, 12345, 200000, 887272]) {
      const sqrtAtTick = BigInt(TickMath.getSqrtRatioAtTick(tick).toString())
      expect(tickToRawPriceX18(tick)).toBe(specSqrtToPriceX18(sqrtAtTick))
    }
  })

  it("fails closed on zero/negative sqrtPrice and out-of-bounds ticks", () => {
    expect(() => sqrtPriceX96ToRawPriceX18(0n)).toThrow(PriceConventionError)
    expect(() => sqrtPriceX96ToRawPriceX18(-1n)).toThrow(PriceConventionError)
    expect(() => tickToRawPriceX18(TickMath.MAX_TICK + 1)).toThrow(PriceConventionError)
    expect(() => tickToRawPriceX18(TickMath.MIN_TICK - 1)).toThrow(PriceConventionError)
    expect(() => tickToRawPriceX18(1.5)).toThrow(PriceConventionError)
  })
})

describe("parseRawPriceX18 — stored trigger validation", () => {
  it("accepts canonical and zero-padded positive uint256 strings", () => {
    expect(parseRawPriceX18("1")).toBe(1n)
    expect(parseRawPriceX18("00042")).toBe(42n)
    expect(parseRawPriceX18(7n)).toBe(7n)
    expect(parseRawPriceX18((2n ** 256n - 1n).toString())).toBe(2n ** 256n - 1n)
  })

  it("rejects zero (contract InvalidTriggerPrice), negatives, fractions, and >uint256", () => {
    for (const bad of ["0", "000", "-1", "1.5", "", " 1", "1e3", "abc"]) {
      expect(() => parseRawPriceX18(bad), bad).toThrow(PriceConventionError)
    }
    expect(() => parseRawPriceX18(0n)).toThrow(PriceConventionError)
    expect(() => parseRawPriceX18(-3n)).toThrow(PriceConventionError)
    expect(() => parseRawPriceX18((2n ** 256n).toString())).toThrow(PriceConventionError)
  })
})

describe("isTpSlTriggerBreached — AetherTPSL._evaluateTrigger mirror, fail-closed", () => {
  const T = 1_000n
  it("matches the contract branch table at and beyond the trigger boundary", () => {
    // take_profit zeroForOne: price DOWN breaches (<=)
    expect(
      isTpSlTriggerBreached({
        orderType: "take_profit",
        zeroForOne: true,
        spotPriceX18: T,
        twapPriceX18: T,
        triggerPriceX18: T,
      }),
    ).toBe(true)
    expect(
      isTpSlTriggerBreached({
        orderType: "take_profit",
        zeroForOne: true,
        spotPriceX18: T + 1n,
        twapPriceX18: T,
        triggerPriceX18: T,
      }),
    ).toBe(false)
    expect(
      isTpSlTriggerBreached({
        orderType: "take_profit",
        zeroForOne: true,
        spotPriceX18: T,
        twapPriceX18: T + 1n,
        triggerPriceX18: T,
      }),
    ).toBe(false)
    // take_profit !zeroForOne: price UP breaches (>=)
    expect(
      isTpSlTriggerBreached({
        orderType: "take_profit",
        zeroForOne: false,
        spotPriceX18: T,
        twapPriceX18: T,
        triggerPriceX18: T,
      }),
    ).toBe(true)
    expect(
      isTpSlTriggerBreached({
        orderType: "take_profit",
        zeroForOne: false,
        spotPriceX18: T - 1n,
        twapPriceX18: T,
        triggerPriceX18: T,
      }),
    ).toBe(false)
    // stop_loss zeroForOne: price UP breaches (>=)
    expect(
      isTpSlTriggerBreached({
        orderType: "stop_loss",
        zeroForOne: true,
        spotPriceX18: T + 1n,
        twapPriceX18: T + 1n,
        triggerPriceX18: T,
      }),
    ).toBe(true)
    expect(
      isTpSlTriggerBreached({
        orderType: "stop_loss",
        zeroForOne: true,
        spotPriceX18: T - 1n,
        twapPriceX18: T + 1n,
        triggerPriceX18: T,
      }),
    ).toBe(false)
    // stop_loss !zeroForOne: price DOWN breaches (<=)
    expect(
      isTpSlTriggerBreached({
        orderType: "stop_loss",
        zeroForOne: false,
        spotPriceX18: T - 1n,
        twapPriceX18: T - 1n,
        triggerPriceX18: T,
      }),
    ).toBe(true)
    expect(
      isTpSlTriggerBreached({
        orderType: "stop_loss",
        zeroForOne: false,
        spotPriceX18: T + 1n,
        twapPriceX18: T - 1n,
        triggerPriceX18: T,
      }),
    ).toBe(false)
  })

  it("fails closed on zero spot/twap/trigger instead of treating 0 as a breach", () => {
    const base = {
      orderType: "take_profit" as const,
      zeroForOne: true,
      spotPriceX18: T,
      twapPriceX18: T,
      triggerPriceX18: T,
    }
    expect(() => isTpSlTriggerBreached({ ...base, spotPriceX18: 0n })).toThrow(PriceConventionError)
    expect(() => isTpSlTriggerBreached({ ...base, twapPriceX18: 0n })).toThrow(PriceConventionError)
    expect(() => isTpSlTriggerBreached({ ...base, triggerPriceX18: 0n })).toThrow(PriceConventionError)
    expect(() => isTpSlTriggerBreached({ ...base, spotPriceX18: -1n })).toThrow(PriceConventionError)
  })
})

describe("price-convention property invariants (fast-check)", () => {
  it("usdPricesToRawPriceX18 equals the spec oracle for arbitrary decimals 0..36 and 6-decimal USD prices", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.integer({ min: 0, max: 36 }),
        fc.integer({ min: 0, max: 36 }),
        (p0Scaled6, p1Scaled6, dec0, dec1) => {
          const expected = specUsdToRawPriceX18(p0Scaled6, p1Scaled6, dec0, dec1)
          const run = () =>
            usdPricesToRawPriceX18({
              price0Usd: scaled6ToPriceString(p0Scaled6),
              price1Usd: scaled6ToPriceString(p1Scaled6),
              token0Decimals: dec0,
              token1Decimals: dec1,
            })
          // A ratio below rawX18 resolution floors to 0 in the oracle; the helper must fail closed.
          if (expected === 0n) {
            expect(run).toThrow(PriceConventionError)
          } else {
            expect(run()).toBe(expected)
          }
        },
      ),
      { numRuns: 400 },
    )
  })

  it("usdPricesToRawPriceX18 is monotone non-decreasing in price0USD (catches inverted-ratio wiring)", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.integer({ min: 0, max: 18 }),
        fc.integer({ min: 0, max: 18 }),
        (p1Scaled6, aScaled6, bScaled6, dec0, dec1) => {
          const [lo, hi] = aScaled6 <= bScaled6 ? [aScaled6, bScaled6] : [bScaled6, aScaled6]
          const at = (p: bigint) =>
            usdPricesToRawPriceX18({
              price0Usd: scaled6ToPriceString(p),
              price1Usd: scaled6ToPriceString(p1Scaled6),
              token0Decimals: dec0,
              token1Decimals: dec1,
            })
          const loRaw = specUsdToRawPriceX18(lo, p1Scaled6, dec0, dec1)
          if (loRaw === 0n) return
          expect(at(hi)).toBeGreaterThanOrEqual(at(lo))
        },
      ),
      { numRuns: 250 },
    )
  })

  it("sqrtPriceX96ToRawPriceX18 equals the two-step contract oracle for arbitrary uint160 sqrtPrices", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 2n ** 160n - 1n }), (sqrtPriceX96) => {
        expect(sqrtPriceX96ToRawPriceX18(sqrtPriceX96)).toBe(specSqrtToPriceX18(sqrtPriceX96))
      }),
      { numRuns: 300 },
    )
  })

  it("tickToRawPriceX18 equals the sqrt oracle and is non-decreasing in tick", () => {
    fc.assert(
      fc.property(fc.integer({ min: TickMath.MIN_TICK, max: TickMath.MAX_TICK - 1 }), (tick) => {
        const sqrtAtTick = BigInt(TickMath.getSqrtRatioAtTick(tick).toString())
        const nextSqrtAtTick = BigInt(TickMath.getSqrtRatioAtTick(tick + 1).toString())
        expect(tickToRawPriceX18(tick)).toBe(specSqrtToPriceX18(sqrtAtTick))
        expect(tickToRawPriceX18(tick + 1)).toBeGreaterThanOrEqual(tickToRawPriceX18(tick))
        expect(nextSqrtAtTick).toBeGreaterThan(sqrtAtTick)
      }),
      { numRuns: 200 },
    )
  })

  it("raw -> human -> raw round-trips within one raw wei of decimal-shift loss", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 30n }),
        fc.integer({ min: 0, max: 18 }),
        fc.integer({ min: 0, max: 18 }),
        (rawPriceX18, dec0, dec1) => {
          const humanScaled18 = rawPriceX18ToHumanPriceScaled18(rawPriceX18, dec0, dec1)
          if (humanScaled18 === 0n) return
          const humanString = `${humanScaled18 / 10n ** 18n}.${(humanScaled18 % 10n ** 18n)
            .toString()
            .padStart(18, "0")}`
          const back = humanPriceToRawPriceX18(humanString, dec0, dec1)
          // Both directions floor, so the round trip can only lose, by less
          // than the coarser of the two quanta (1 raw wei scaled by the shift).
          const quantum = dec0 >= dec1 ? 1n : 10n ** BigInt(dec1 - dec0)
          expect(back).toBeLessThanOrEqual(rawPriceX18)
          expect(rawPriceX18 - back).toBeLessThanOrEqual(quantum)
        },
      ),
      { numRuns: 300 },
    )
  })

  it("isTpSlTriggerBreached matches the contract branch oracle for arbitrary positive prices", () => {
    const branchOracle = (
      orderType: string,
      zeroForOne: boolean,
      spot: bigint,
      twap: bigint,
      trigger: bigint,
    ): boolean => {
      if (orderType === "take_profit") {
        return zeroForOne ? spot <= trigger && twap <= trigger : spot >= trigger && twap >= trigger
      }
      return zeroForOne ? spot >= trigger && twap >= trigger : spot <= trigger && twap <= trigger
    }
    fc.assert(
      fc.property(
        fc.constantFrom("take_profit", "stop_loss"),
        fc.boolean(),
        fc.bigInt({ min: 1n, max: 10n ** 24n }),
        fc.bigInt({ min: 1n, max: 10n ** 24n }),
        fc.bigInt({ min: 1n, max: 10n ** 24n }),
        (orderType, zeroForOne, spot, twap, trigger) => {
          expect(
            isTpSlTriggerBreached({
              orderType,
              zeroForOne,
              spotPriceX18: spot,
              twapPriceX18: twap,
              triggerPriceX18: trigger,
            }),
          ).toBe(branchOracle(orderType, zeroForOne, spot, twap, trigger))
        },
      ),
      { numRuns: 300 },
    )
  })

  it("parseRawPriceX18 round-trips arbitrary uint256 values incl. zero-padded forms", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 2n ** 256n - 1n }), fc.integer({ min: 0, max: 10 }), (value, pad) => {
        expect(parseRawPriceX18(value)).toBe(value)
        expect(parseRawPriceX18("0".repeat(pad) + value.toString())).toBe(value)
      }),
      { numRuns: 250 },
    )
  })
})

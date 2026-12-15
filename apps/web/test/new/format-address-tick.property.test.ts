/**
 * Property-based tests for web amount/address/tick helpers.
 *
 * Bugs these catch:
 * - `formatAmount` truncating or padding to the wrong precision: the swap card
 *   would display a balance/quote that differs from the raw on-chain amount
 *   by more than the documented 6-decimal truncation (or anything at all for
 *   `decimals <= 6`, where formatting must be exact).
 * - `formatRate` inverting the decimal normalization (`decIn`/`decOut`
 *   swapped): the displayed exchange rate would be off by powers of ten
 *   whenever token decimals differ.
 * - Address helpers accepting malformed input, failing valid lowercase
 *   addresses, or shortening with an off-by-one slice: users could copy or
 *   confirm a truncated/incorrect address.
 * - `snapV3Tick` returning a tick that is not the nearest multiple of the
 *   pool tick spacing (Uniswap `nearestUsableTick` semantics): the v3 position
 *   manager rejects unaligned ticks, and a far-off snap silently shifts the
 *   user's intended range.
 *
 * Example-based coverage lives in `test/lib/address.test.ts`,
 * `test/lib/v3-liquidity.test.ts`, and `test/routes/swap.test.ts`; this file
 * adds quantified invariants over generated inputs. Runs are bounded.
 */

import fc from "fast-check"
import { getAddress } from "viem"
import { describe, expect, it } from "vitest"
import { isValidAddress, normalizeAddress, shortenAddress } from "../../src/lib/address"
import { formatAmount, formatRate } from "../../src/lib/swap"
import { snapV3Tick } from "../../src/lib/v3-liquidity"

function pow10(n: number): bigint {
  return 10n ** BigInt(n)
}

describe("formatAmount — property invariants", () => {
  it("decimals=0 returns the raw integer string unchanged", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 24n }), (raw) => {
        expect(formatAmount(raw.toString(), 0)).toBe(raw.toString())
      }),
      { numRuns: 200 },
    )
  })

  it("displayed value never exceeds the true value and is exact for decimals <= 6", () => {
    fc.assert(
      fc.property(
        fc.record({
          raw: fc.bigInt({ min: 0n, max: 10n ** 24n }),
          decimals: fc.integer({ min: 1, max: 36 }),
        }),
        ({ raw, decimals }) => {
          const out = formatAmount(raw.toString(), decimals)
          expect(out).toMatch(/^\d+\.\d+$/)
          const [intPart, fracPart] = out.split(".") as [string, string]
          // Display contract: at least 2 fraction digits, at most 6.
          expect(fracPart.length).toBeGreaterThanOrEqual(2)
          expect(fracPart.length).toBeLessThanOrEqual(6)

          const scale = Math.max(decimals, fracPart.length)
          const displayedAtScale = BigInt(intPart) * pow10(scale) + BigInt(fracPart) * pow10(scale - fracPart.length)
          const trueAtScale = raw * pow10(scale - decimals)
          const diff = trueAtScale - displayedAtScale
          // Truncation toward zero: displayed <= true, loss < 1e-6 token units.
          expect(diff).toBeGreaterThanOrEqual(0n)
          if (decimals < 6) {
            expect(diff).toBe(0n)
          } else {
            expect(diff).toBeLessThan(pow10(scale - 6))
          }
        },
      ),
      { numRuns: 300 },
    )
  })

  it("negative raw amounts keep their sign and magnitude shape", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 18n }), fc.integer({ min: 0, max: 18 }), (raw, decimals) => {
        const positive = formatAmount(raw.toString(), decimals)
        const negative = formatAmount(`-${raw.toString()}`, decimals)
        expect(negative).toBe(`-${positive}`)
      }),
      { numRuns: 150 },
    )
  })
})

describe("formatRate — property invariants", () => {
  it("matches (amountOut * 10^decIn) / (amountIn * 10^decOut) to 6dp for arbitrary amounts/decimals", () => {
    fc.assert(
      fc.property(
        fc.record({
          amountIn: fc.bigInt({ min: 1n, max: 10n ** 15n }),
          amountOut: fc.bigInt({ min: 0n, max: 10n ** 15n }),
          decIn: fc.integer({ min: 0, max: 18 }),
          decDelta: fc.integer({ min: -6, max: 6 }),
        }),
        ({ amountIn, amountOut, decIn, decDelta }) => {
          const decOut = decIn + decDelta
          fc.pre(decOut >= 0 && decOut <= 18)
          const expected = (Number(amountOut) * 10 ** decIn) / (Number(amountIn) * 10 ** decOut)
          const got = Number(formatRate(amountIn.toString(), amountOut.toString(), decIn, decOut))
          expect(Number.isFinite(got)).toBe(true)
          expect(Math.abs(got - expected)).toBeLessThanOrEqual(1e-6 * Math.max(1, expected) + 1e-9)
        },
      ),
      { numRuns: 300 },
    )
  })

  it("returns '0' for zero input amount and '—' for unparsable amounts", () => {
    expect(formatRate("0", "12345", 18, 6)).toBe("0")
    expect(formatRate("not-a-number", "123", 18, 6)).toBe("—")
    expect(formatRate("123", "not-a-number", 18, 6)).toBe("—")
  })
})

const addressBytesArb = fc.uint8Array({ minLength: 20, maxLength: 20 })
const toLowerAddress = (bytes: Uint8Array): string =>
  `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`

describe("address helpers — property invariants", () => {
  it("every generated 20-byte lowercase address is valid and normalizes to its viem checksum", () => {
    fc.assert(
      fc.property(addressBytesArb, (bytes) => {
        const address = toLowerAddress(bytes)
        expect(isValidAddress(address)).toBe(true)
        expect(normalizeAddress(address)).toBe(getAddress(address))
        // Normalization is idempotent and case-insensitive on the hex body.
        expect(normalizeAddress(normalizeAddress(address))).toBe(getAddress(address))
        expect(normalizeAddress(`0x${address.slice(2).toUpperCase()}`)).toBe(getAddress(address))
      }),
      { numRuns: 200 },
    )
  })

  it("shortenAddress returns exactly `0x` + chars prefix + `...` + chars suffix", () => {
    fc.assert(
      fc.property(addressBytesArb, fc.integer({ min: 1, max: 12 }), (bytes, chars) => {
        const address = toLowerAddress(bytes)
        expect(shortenAddress(address, chars)).toBe(`${address.slice(0, chars + 2)}...${address.slice(-chars)}`)
      }),
      { numRuns: 200 },
    )
  })

  it("no arbitrary string that fails the address shape is ever accepted as valid", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 64 }), (s) => {
        if (isValidAddress(s)) {
          expect(s).toMatch(/^0x[0-9a-fA-F]{40}$/)
        }
      }),
      { numRuns: 300 },
    )
  })

  it("corrupting one hex digit to a non-hex character invalidates the address", () => {
    fc.assert(
      fc.property(addressBytesArb, fc.integer({ min: 0, max: 39 }), (bytes, index) => {
        const address = toLowerAddress(bytes)
        const corrupted = `${address.slice(0, 2 + index)}g${address.slice(3 + index)}`
        expect(isValidAddress(corrupted)).toBe(false)
        expect(normalizeAddress(corrupted)).toBe(corrupted)
      }),
      { numRuns: 200 },
    )
  })
})

describe("snapV3Tick — property invariants", () => {
  it("snaps to the nearest multiple of spacing (within spacing/2) and is idempotent", () => {
    fc.assert(
      fc.property(fc.integer({ min: -800_000, max: 800_000 }), fc.constantFrom(1, 10, 60, 200), (tick, spacing) => {
        const snapped = snapV3Tick(tick, spacing)
        // Note: `snapped % spacing` is -0 for negative snapped ticks; compare numerically, not Object.is.
        expect(snapped % spacing === 0).toBe(true)
        expect(Number.isInteger(snapped / spacing)).toBe(true)
        // nearestUsableTick rounds to the NEAREST multiple (not floor):
        // e.g. snapV3Tick(521835, 10) === 521840, a distance of spacing/2.
        expect(Math.abs(snapped - tick)).toBeLessThanOrEqual(spacing / 2)
        expect(snapV3Tick(snapped, spacing)).toBe(snapped)
      }),
      { numRuns: 300 },
    )
  })

  it("rejects non-positive and non-integer tick spacings", () => {
    fc.assert(
      fc.property(fc.constantFrom(0, -60, 1.5, Number.NaN), (spacing) => {
        expect(() => snapV3Tick(100, spacing)).toThrow("V3 tick spacing must be a positive integer")
      }),
      { numRuns: 50 },
    )
  })
})

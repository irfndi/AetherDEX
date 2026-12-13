/**
 * Property-based tests for the protocol entry-fee math + deposit-estimate parsing.
 *
 * Bugs these catch (each property names its invariant in the test title):
 * - Fee-rate/divisor drift between TypeScript and `AetherRouter._chargeEntryFee`
 *   (`packages/contracts/src/router/AetherRouter.sol`, `fee = gross * 10 / 10_000`
 *   with floor division): estimates, slippage bounds, and calldata would silently
 *   disagree with the amount the router actually sends to the treasury.
 * - Rounding-mode changes (ceil/round instead of floor): sub-1000-wei deposits
 *   must charge 0 exactly like the on-chain integer division.
 * - Amount parsing accepting values the router can never process (`> uint256`,
 *   negatives, decimals, >78 digits): the API would quote fees for impossible
 *   deposits or truncate input.
 * - Token-address parsing loosening (non-0x / wrong length): fee lines would be
 *   attributed to tokens the router never pulled.
 *
 * Spec formula (source of truth): `AetherRouter._chargeEntryFee` —
 * `fee = (amountIn * PROTOCOL_FEE_BPS) / BPS_DENOMINATOR` = `gross * 10 / 10000`,
 * Solidity integer division (floor), `amountAfterFee = gross - fee`.
 * Existing example-based coverage lives in `test/protocol-fee.test.ts`; this file
 * only adds quantified invariants over generated inputs. Runs are bounded.
 */

import fc from "fast-check"
import { describe, expect, it } from "vitest"
import { computeProtocolFee } from "../../src/lib/protocol-fee"
import { liquidity } from "../../src/routes/liquidity"

const SPEC_FEE = (gross: bigint): bigint => (gross * 10n) / 10_000n
const UINT256_MAX = (1n << 256n) - 1n
const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

const tokenArb = fc
  .uint8Array({ minLength: 20, maxLength: 20 })
  .map((bytes) => `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`)

const postEstimate = (body: unknown) =>
  liquidity.request("/deposit-estimate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

describe("computeProtocolFee (bigint) — property invariants", () => {
  it("fee equals the AetherRouter floor formula and fee + net conserves gross for arbitrary uint128 amounts", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: (1n << 128n) - 1n }), (gross) => {
        const { fee, amountAfterFee } = computeProtocolFee(gross)
        expect(fee).toBe(SPEC_FEE(gross))
        expect(fee + amountAfterFee).toBe(gross)
        expect(fee).toBeGreaterThanOrEqual(0n)
        expect(amountAfterFee).toBeGreaterThanOrEqual(0n)
      }),
      { numRuns: 500 },
    )
  })

  it("fee is floor(gross / 1000): gross lies in [fee*1000, fee*1000 + 999] (catches ceil/round drift)", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: (1n << 128n) - 1n }), (gross) => {
        const { fee } = computeProtocolFee(gross)
        expect(gross).toBeGreaterThanOrEqual(fee * 1000n)
        expect(gross).toBeLessThanOrEqual(fee * 1000n + 999n)
      }),
      { numRuns: 500 },
    )
  })

  it("fee is monotone and steps by at most 1 wei when gross increments by 1", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: (1n << 128n) - 2n }), (gross) => {
        const here = computeProtocolFee(gross).fee
        const next = computeProtocolFee(gross + 1n).fee
        expect(next).toBeGreaterThanOrEqual(here)
        expect(next - here).toBeLessThanOrEqual(1n)
      }),
      { numRuns: 300 },
    )
  })
})

describe("computeProtocolFee (number display path) — property invariants", () => {
  it("matches the spec formula for arbitrary safe integers", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), (amount) => {
        const { fee, amountAfterFee } = computeProtocolFee(amount)
        expect(fee).toBe(Math.floor((amount * 10) / 10_000))
        expect(fee + amountAfterFee).toBe(amount)
      }),
      { numRuns: 300 },
    )
  })

  it("conserves arbitrary finite display doubles up to floating-point dust", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1e12, noNaN: true }), (amount) => {
        const { fee, amountAfterFee } = computeProtocolFee(amount)
        expect(fee).toBeGreaterThanOrEqual(0)
        expect(amountAfterFee).toBeGreaterThanOrEqual(0)
        expect(Math.abs(fee + amountAfterFee - amount)).toBeLessThanOrEqual(1e-3)
      }),
      { numRuns: 200 },
    )
  })
})

describe("POST /deposit-estimate — property invariants", () => {
  it("echoes spec-exact fee lines for arbitrary uint256 gross amounts with a valid token", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: 1n, max: UINT256_MAX }), tokenArb, async (gross, token) => {
        const res = await postEstimate({ amounts: [{ token, grossAmount: gross.toString() }] })
        expect(res.status).toBe(200)
        const json = (await res.json()) as {
          protocolFee: {
            chargedHere: boolean
            amounts: Array<{
              token: string | null
              grossAmount: string
              protocolFeeAmount: string
              amountAfterProtocolFee: string
            }>
          }
        }
        expect(json.protocolFee.chargedHere).toBe(true)
        expect(json.protocolFee.amounts).toHaveLength(1)
        const line = json.protocolFee.amounts[0]
        expect(line?.token).toBe(token)
        expect(line?.grossAmount).toBe(gross.toString())
        expect(line?.protocolFeeAmount).toBe(SPEC_FEE(gross).toString())
        expect(line?.amountAfterProtocolFee).toBe((gross - SPEC_FEE(gross)).toString())
      }),
      { numRuns: 120 },
    )
  })

  it("accepts arbitrary uint256 gross amounts without a token (token-less lines)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: 1n, max: UINT256_MAX }), async (gross) => {
        const res = await postEstimate({ amounts: [{ grossAmount: gross.toString() }] })
        expect(res.status).toBe(200)
        const json = (await res.json()) as {
          protocolFee: { amounts: Array<{ token: string | null; protocolFeeAmount: string }> }
        }
        expect(json.protocolFee.amounts[0]?.token).toBeNull()
        expect(json.protocolFee.amounts[0]?.protocolFeeAmount).toBe(SPEC_FEE(gross).toString())
      }),
      { numRuns: 120 },
    )
  })

  it("rejects amounts above uint256 instead of quoting impossible deposits", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: 0n, max: (1n << 128n) - 1n }), async (extra) => {
        const gross = UINT256_MAX + 1n + extra
        const res = await postEstimate({ amounts: [{ grossAmount: gross.toString() }] })
        expect(res.status).toBe(400)
      }),
      { numRuns: 100 },
    )
  })

  it("rejects >78-digit amounts before BigInt conversion", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: 0n, max: 10n ** 20n }), async (tail) => {
        const gross = 10n ** 78n + tail
        expect(gross.toString()).toHaveLength(79)
        const res = await postEstimate({ amounts: [{ grossAmount: gross.toString() }] })
        expect(res.status).toBe(400)
      }),
      { numRuns: 100 },
    )
  })

  it("rejects non-digit amount strings (decimals, signs, exponents, whitespace)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 24 }), async (s) => {
        fc.pre(!/^\d+$/.test(s))
        const res = await postEstimate({ amounts: [{ grossAmount: s }] })
        expect(res.status).toBe(400)
      }),
      { numRuns: 150 },
    )
  })

  it("rejects malformed token addresses alongside a valid amount", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 0, maxLength: 50 }), async (token) => {
        fc.pre(!ADDRESS_RE.test(token))
        const res = await postEstimate({ amounts: [{ token, grossAmount: "1000000" }] })
        expect(res.status).toBe(400)
      }),
      { numRuns: 150 },
    )
  })

  // Equivalence holds within the route's raw-string length guard: padding a
  // 78-digit canonical amount pushes it past 78 chars and is rejected (400)
  // before parsing — the guard applies to the raw string, not the value.
  it("leading-zero amount strings parse identically to their canonical form", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: 1n, max: 10n ** 75n - 1n }), async (gross) => {
        const canonical = await postEstimate({ amounts: [{ grossAmount: gross.toString() }] })
        const padded = await postEstimate({ amounts: [{ grossAmount: `000${gross.toString()}` }] })
        expect(padded.status).toBe(200)
        expect(await padded.json()).toEqual(await canonical.json())
      }),
      { numRuns: 100 },
    )
  })
})

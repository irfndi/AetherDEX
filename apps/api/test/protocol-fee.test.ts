import { describe, expect, it } from "vitest"
import { computeProtocolFee, protocolFeeBreakdown, ZERO_PROTOCOL_FEE_BREAKDOWN } from "../src/lib/protocol-fee"

describe("computeProtocolFee — bigint path (mirrors AetherRouter._chargeEntryFee)", () => {
  it("charges exactly 10 bps on the gross input", () => {
    expect(computeProtocolFee(1_000_000n)).toEqual({ fee: 1_000n, amountAfterFee: 999_000n })
    expect(computeProtocolFee(10_000n)).toEqual({ fee: 10n, amountAfterFee: 9_990n })
  })

  it("floors sub-basis-point dust to zero like the on-chain integer division", () => {
    expect(computeProtocolFee(999n)).toEqual({ fee: 0n, amountAfterFee: 999n })
    expect(computeProtocolFee(1_000n)).toEqual({ fee: 1n, amountAfterFee: 999n })
    expect(computeProtocolFee(1_999n)).toEqual({ fee: 1n, amountAfterFee: 1_998n })
  })

  it("returns zero fee for a zero amount", () => {
    expect(computeProtocolFee(0n)).toEqual({ fee: 0n, amountAfterFee: 0n })
  })

  it("handles treasury-scale uint128 values without precision loss", () => {
    const gross = 2n ** 127n
    const { fee, amountAfterFee } = computeProtocolFee(gross)
    expect(fee).toBe((gross * 10n) / 10_000n)
    expect(fee + amountAfterFee).toBe(gross)
  })

  it("rejects negative amounts", () => {
    expect(() => computeProtocolFee(-1n)).toThrow(RangeError)
  })
})

describe("computeProtocolFee — number path (display only)", () => {
  it("matches the bigint math for display-scale integers", () => {
    expect(computeProtocolFee(1_000_000)).toEqual({ fee: 1_000, amountAfterFee: 999_000 })
  })

  it("floors fractional fees", () => {
    expect(computeProtocolFee(12_345)).toEqual({ fee: 12, amountAfterFee: 12_333 })
  })

  it("rejects non-finite and negative amounts", () => {
    expect(() => computeProtocolFee(Number.NaN)).toThrow(RangeError)
    expect(() => computeProtocolFee(Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(() => computeProtocolFee(-5)).toThrow(RangeError)
  })
})

describe("protocolFeeBreakdown", () => {
  it("returns the frozen zero-fee breakdown for fee-free operations", () => {
    expect(protocolFeeBreakdown(false)).toBe(ZERO_PROTOCOL_FEE_BREAKDOWN)
    expect(ZERO_PROTOCOL_FEE_BREAKDOWN).toEqual({
      protocolFeeBps: 10,
      protocolFeePercent: 0.1,
      protocolFeePercentLabel: "0.1%",
      chargedOn: "liquidity_deposits",
      chargedHere: false,
      amounts: [],
    })
  })

  it("builds per-token lines for charged deposits", () => {
    const breakdown = protocolFeeBreakdown(true, [
      { token: "0xA000000000000000000000000000000000000001", grossAmount: 1_000_000n },
      { grossAmount: 999n },
    ])
    expect(breakdown).toEqual({
      protocolFeeBps: 10,
      protocolFeePercent: 0.1,
      protocolFeePercentLabel: "0.1%",
      chargedOn: "liquidity_deposits",
      chargedHere: true,
      amounts: [
        {
          token: "0xA000000000000000000000000000000000000001",
          grossAmount: "1000000",
          protocolFeeAmount: "1000",
          amountAfterProtocolFee: "999000",
        },
        { token: null, grossAmount: "999", protocolFeeAmount: "0", amountAfterProtocolFee: "999" },
      ],
    })
  })

  it("treats missing inputs as an empty breakdown when charged", () => {
    expect(protocolFeeBreakdown(true).amounts).toEqual([])
    expect(protocolFeeBreakdown(true).chargedHere).toBe(true)
  })
})

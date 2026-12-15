import { describe, expect, it, vi } from "vitest"
import {
  buildLiquidityDistribution,
  buildLiquidityRequest,
  describeLiquidityError,
  fetchLiquidityDistribution,
  formatGroupedInteger,
  formatRawTokenAmount,
  formatTickPrice,
  formatTickRangeWidth,
  getRangeStatus,
  type LiquidityFormValues,
  mountainWindowTicks,
  tickToPrice,
  validateLiquidityForm,
} from "../../src/lib/liquidity"

const validValues: LiquidityFormValues = {
  protocol: "v4",
  tokenSide: "token0",
  amount: "12.5",
  lowerTick: "-120",
  upperTick: "120",
  slippage: "0.5",
  deadline: "1800",
}

describe("liquidity form helpers", () => {
  it("accepts aligned ranges and bounded execution settings", () => {
    expect(validateLiquidityForm(validValues, 60)).toEqual({ valid: true, errors: {} })
  })

  it("reports range, amount, slippage, and deadline errors", () => {
    const result = validateLiquidityForm(
      { ...validValues, amount: "0", lowerTick: "-121", upperTick: "-180", slippage: "6", deadline: "30" },
      60,
    )

    expect(result.valid).toBe(false)
    expect(result.errors).toMatchObject({
      amount: "Enter an amount greater than zero.",
      lowerTick: "Use a multiple of 60.",
      upperTick: "Upper tick must be greater than lower tick.",
      slippage: "Use a value from 0% to 5%.",
      deadline: "Use a deadline between 1 minute and 24 hours.",
    })
  })

  it("rejects an invalid pool tick spacing", () => {
    const result = validateLiquidityForm(validValues, 0)

    expect(result.valid).toBe(false)
    expect(result.errors.lowerTick).toBe("This pool has no valid tick spacing.")
    expect(result.errors.upperTick).toBe("This pool has no valid tick spacing.")
  })

  it("builds an honest typed request without inventing a router address", () => {
    expect(buildLiquidityRequest("0xpool", validValues, 60)).toEqual({
      kind: "aetherdex.addLiquidity",
      protocol: "v4",
      poolId: "0xpool",
      tokenSide: "token0",
      amount: "12.5",
      lowerTick: -120,
      upperTick: 120,
      slippageBps: 50,
      deadlineSeconds: 1800,
      execution: { status: "not-configured", reason: "router-address-not-configured" },
    })
  })

  it("does not build a request for invalid input", () => {
    expect(buildLiquidityRequest("0xpool", { ...validValues, upperTick: "-180" }, 60)).toBeNull()
  })
})

describe("mountain window ticks", () => {
  it("anchors the 49-tick window to spacing boundaries below a non-aligned current tick", () => {
    // currentTick 100 with spacing 60 anchors at 60 (the boundary at/below),
    // giving [-1380, 1500] — probing tick±k·spacing remainders would miss
    // every initialized tick (see chain-state-reader.ts anchoring note).
    const ticks = mountainWindowTicks(100, 60)
    expect(ticks).toHaveLength(49)
    expect(ticks?.[0]).toBe(-1380)
    expect(ticks?.[48]).toBe(1500)
    expect(ticks?.[24]).toBe(60)
  })

  it("returns null for an invalid tick spacing instead of probing invalid ticks", () => {
    expect(mountainWindowTicks(0, 0)).toBeNull()
    expect(mountainWindowTicks(0, -60)).toBeNull()
    expect(mountainWindowTicks(0, 1.5)).toBeNull()
  })
})

describe("buildLiquidityDistribution", () => {
  // Positions: P1 [-120, 180) L=400, P2 [60, 240) L=600. At currentTick=100
  // both are active, so activeLiquidity = 1000 in anchor interval [60, 120).
  const probesFor = (currentTick: number, spacing: number, nets: ReadonlyMap<number, bigint>) =>
    (mountainWindowTicks(currentTick, spacing) ?? []).map((tick) => ({
      tick,
      liquidityNet: nets.get(tick) ?? 0n,
    }))

  it("walks liquidityNet from the active interval so bars match per-interval depth", () => {
    const nets = new Map([
      [-120, 400n],
      [60, 600n],
      [180, -400n],
      [240, -600n],
    ])
    const dist = buildLiquidityDistribution({
      currentTick: 100,
      tickSpacing: 60,
      activeLiquidity: 1000n,
      probes: probesFor(100, 60, nets),
    })
    expect(dist).toHaveLength(49)
    // Index i holds interval starting at -1380 + i*60.
    expect(dist?.[20]).toBe(0) // [-180,-120): nothing
    expect(dist?.[21]).toBe(400) // [-120,-60): P1 only
    expect(dist?.[23]).toBe(400) // [0,60): P1 only
    expect(dist?.[24]).toBe(1000) // [60,120): P1+P2 (active interval)
    expect(dist?.[25]).toBe(1000) // [120,180): P1+P2
    expect(dist?.[26]).toBe(600) // [180,240): P2 only
    expect(dist?.[27]).toBe(0) // [240,300): nothing
  })

  it("refuses to fabricate bars when a window probe is missing", () => {
    const probes = probesFor(100, 60, new Map([[60, 600n]])).filter((p) => p.tick !== 120)
    expect(buildLiquidityDistribution({ currentTick: 100, tickSpacing: 60, activeLiquidity: 1000n, probes })).toBeNull()
  })

  it("refuses inconsistent probes that imply negative active liquidity", () => {
    // net(120) = -2000n against active 1000n would make [120,180) negative.
    const probes = probesFor(100, 60, new Map([[120, -2000n]]))
    expect(buildLiquidityDistribution({ currentTick: 100, tickSpacing: 60, activeLiquidity: 1000n, probes })).toBeNull()
  })

  it("returns zeros (not null) when the window is verifiably empty", () => {
    const dist = buildLiquidityDistribution({
      currentTick: 0,
      tickSpacing: 60,
      activeLiquidity: 0n,
      probes: probesFor(0, 60, new Map()),
    })
    expect(dist).toHaveLength(49)
    expect(dist?.every((v) => v === 0)).toBe(true)
  })

  it("matches brute-force per-interval depth across randomized position sets", () => {
    // Deterministic LCG so failures reproduce exactly.
    let seed = 42
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    for (let trial = 0; trial < 200; trial++) {
      const spacing = 60
      const currentTick = Math.floor(rnd() * 4000) - 2000
      const anchor = Math.floor(currentTick / spacing) * spacing
      const positions: { lower: number; upper: number; liquidity: bigint }[] = []
      const nets = new Map<number, bigint>()
      const addNet = (tick: number, delta: bigint) => nets.set(tick, (nets.get(tick) ?? 0n) + delta)
      const count = 1 + Math.floor(rnd() * 6)
      for (let i = 0; i < count; i++) {
        const lower = anchor + (Math.floor(rnd() * 21) - 10) * spacing
        const upper = lower + (1 + Math.floor(rnd() * 10)) * spacing
        const liquidity = BigInt(1 + Math.floor(rnd() * 100_000))
        positions.push({ lower, upper, liquidity })
        addNet(lower, liquidity)
        addNet(upper, -liquidity)
      }
      const activeAt = (t: number) =>
        positions.reduce((sum, p) => (p.lower <= t && t < p.upper ? sum + p.liquidity : sum), 0n)
      const dist = buildLiquidityDistribution({
        currentTick,
        tickSpacing: spacing,
        activeLiquidity: activeAt(anchor),
        probes: probesFor(currentTick, spacing, nets),
      })
      const window = mountainWindowTicks(currentTick, spacing) ?? []
      expect(dist, `trial ${trial}`).toHaveLength(window.length)
      window.forEach((tick, i) => {
        expect(Number(activeAt(tick)), `trial ${trial} tick ${tick}`).toBe(dist?.[i])
      })
    }
  })
})

describe("fetchLiquidityDistribution", () => {
  const poolId = `0x${"ab".repeat(32)}`

  it("probes every window tick exactly once and builds the distribution", async () => {
    const probed: number[] = []
    const reader = {
      readTickLiquidityNet: vi.fn(async (_poolId: string, tick: number) => {
        probed.push(tick)
        return tick === 0 ? 500n : tick === 60 ? -500n : 0n
      }),
    }
    const dist = await fetchLiquidityDistribution(reader, {
      poolId,
      currentTick: 0,
      tickSpacing: 60,
      activeLiquidity: 1000n,
    })
    const window = mountainWindowTicks(0, 60) ?? []
    expect([...probed].sort((a, b) => a - b)).toEqual([...window].sort((a, b) => a - b))
    expect(reader.readTickLiquidityNet).toHaveBeenCalledTimes(window.length)
    // Anchor interval [0,60) is active; [60,120) drops by net(60); [-60,0)
    // excludes net(0) so it is active − 500.
    expect(dist?.[24]).toBe(1000)
    expect(dist?.[25]).toBe(500)
    expect(dist?.[23]).toBe(500)
  })

  it("returns null (never a partial mountain) when any probe fails", async () => {
    const reader = {
      readTickLiquidityNet: vi.fn(async (_poolId: string, tick: number) => {
        if (tick === 120) throw new Error("RPC boom")
        return 0n
      }),
    }
    await expect(
      fetchLiquidityDistribution(reader, { poolId, currentTick: 0, tickSpacing: 60, activeLiquidity: 1000n }),
    ).resolves.toBeNull()
  })

  it("returns null for a malformed pool id without probing", async () => {
    const reader = { readTickLiquidityNet: vi.fn(async () => 0n) }
    await expect(
      fetchLiquidityDistribution(reader, { poolId: "0x1234", currentTick: 0, tickSpacing: 60, activeLiquidity: 1n }),
    ).resolves.toBeNull()
    expect(reader.readTickLiquidityNet).not.toHaveBeenCalled()
  })
})

describe("formatRawTokenAmount", () => {
  it("formats base units with the token's decimals and trims fraction zeros", () => {
    expect(formatRawTokenAmount("1500000", 6)).toBe("1.5")
    // Regression: integer amounts ending in 0 must not lose digits ("10" ≠ "1").
    expect(formatRawTokenAmount("10000000", 6)).toBe("10")
    expect(formatRawTokenAmount("100000000000000000000", 18)).toBe("100")
    expect(formatRawTokenAmount("0", 18)).toBe("0")
    expect(formatRawTokenAmount("1", 18)).toBe("0.000000000000000001")
  })

  it("passes the raw value through honestly when decimals are unknown", () => {
    expect(formatRawTokenAmount("1500000", null)).toBe("1500000")
  })

  it("renders empty values as an em dash and never reformats non-integers", () => {
    expect(formatRawTokenAmount("", 6)).toBe("—")
    expect(formatRawTokenAmount("not-a-number", 6)).toBe("not-a-number")
  })
})

describe("formatGroupedInteger", () => {
  it("groups integer strings for display without changing magnitude", () => {
    expect(formatGroupedInteger("1000000")).toBe("1,000,000")
    expect(formatGroupedInteger("0")).toBe("0")
    expect(formatGroupedInteger("-1234")).toBe("-1,234")
    expect(formatGroupedInteger(" § ")).toBe("§")
  })
})

describe("tick price formatting", () => {
  it("converts tick 0 to a raw price of 1 scaled by the decimals difference", () => {
    expect(tickToPrice(0, 18, 18)).toBe(1)
    expect(tickToPrice(0, 18, 6)).toBeCloseTo(1e-12, 30)
    expect(formatTickPrice(0, 18, 18)).toBe("1")
  })

  it("doubles at the tick where 1.0001^tick crosses 2", () => {
    expect(tickToPrice(6931, 18, 18)).toBeCloseTo(2, 1)
  })

  it("returns null for invalid decimals instead of a wrong price", () => {
    expect(tickToPrice(0, -1, 18)).toBeNull()
    expect(tickToPrice(0, 18, 1.5)).toBeNull()
    expect(formatTickPrice(0, -1, 18)).toBeNull()
  })
})

describe("range status and width", () => {
  it("classifies the current tick against [lower, upper) without guessing", () => {
    expect(getRangeStatus(0, -600, 600)).toBe("in_range")
    expect(getRangeStatus(-600, -600, 600)).toBe("in_range")
    expect(getRangeStatus(600, -600, 600)).toBe("above_range")
    expect(getRangeStatus(-601, -600, 600)).toBe("below_range")
    expect(getRangeStatus(null, -600, 600)).toBe("unknown")
    expect(getRangeStatus(undefined, -600, 600)).toBe("unknown")
    expect(getRangeStatus(0, 600, -600)).toBe("unknown")
  })

  it("formats the price width between range bounds", () => {
    // 1.0001^6931 is roughly 2, so ticks 0 to 6931 span roughly +100%.
    const width = formatTickRangeWidth(0, 6931, 18, 18)
    expect(width).not.toBeNull()
    expect(Number((width ?? "").replace("%", "").replace("+", ""))).toBeGreaterThan(99)
    expect(formatTickRangeWidth(0, 0, 18, 18)).toBe("+0%")
    expect(formatTickRangeWidth(0, 600, -1, 18)).toBeNull()
  })
})

describe("describeLiquidityError", () => {
  it("names wallet rejection instead of surfacing raw RPC text", () => {
    const rejected = Object.assign(new Error("User rejected the request"), { code: 4001 })
    expect(describeLiquidityError(rejected)).toContain("rejected in your wallet")
    expect(describeLiquidityError(new Error("MetaMask Tx Signature: User denied transaction"))).toContain(
      "rejected in your wallet",
    )
  })

  it("hides transport detail for quote failures", () => {
    expect(describeLiquidityError(new Error("Quote failed with HTTP 500"))).toContain("quote request failed")
  })

  it("passes through actionable messages and falls back for unknown errors", () => {
    expect(describeLiquidityError(new Error("V4 router address is not configured"))).toBe(
      "V4 router address is not configured",
    )
    expect(describeLiquidityError("boom")).toBe("Unable to prepare liquidity transaction.")
    expect(describeLiquidityError(new Error(""))).toBe("Unable to prepare liquidity transaction.")
  })
})

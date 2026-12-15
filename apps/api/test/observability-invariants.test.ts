/**
 * Runtime invariants + invariant guard — fail-closed behaviour on money
 * paths, structured `invariant_violation` logging, and no detail leakage
 * through the HTTP guard. Pure unit tests: no bindings, no network.
 */

import { Hono } from "hono"
import { afterEach, describe, expect, it, vi } from "vitest"
import { invariantGuard } from "../src/middleware/invariant-guard"
import {
  assertAllInvariants,
  assertAmountWithin,
  assertChainId,
  assertConfidence01,
  assertDefined,
  assertEvmAddress,
  assertFutureDeadline,
  assertInvariant,
  assertSlippageBps,
  failInvariant,
  InvariantViolationError,
} from "../src/observability/invariants"
import { sanitizeLogFields } from "../src/observability/structured-log"

afterEach(() => {
  vi.restoreAllMocks()
})

function captureErrorLog(): string[] {
  const lines: string[] = []
  vi.spyOn(console, "error").mockImplementation((...args: readonly unknown[]) => {
    lines.push(args.map(String).join(" "))
  })
  return lines
}

describe("assertInvariant / failInvariant", () => {
  it("passes when the condition holds and logs nothing", () => {
    const lines = captureErrorLog()
    assertInvariant(true, "amount_non_negative", "must hold")
    expect(lines).toEqual([])
  })

  it("logs a structured violation line and throws InvariantViolationError", () => {
    const lines = captureErrorLog()
    let thrown: unknown
    try {
      assertInvariant(false, "amount_non_negative", "amount < 0", { amount: -5n })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(InvariantViolationError)
    expect((thrown as InvariantViolationError).invariant).toBe("amount_non_negative")
    expect((thrown as InvariantViolationError)._tag).toBe("InvariantViolation")

    expect(lines).toHaveLength(1)
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>
    expect(parsed).toMatchObject({
      level: "error",
      event: "invariant_violation",
      service: "api",
      invariant: "amount_non_negative",
      amount: "-5",
    })
    expect(typeof parsed.timestamp).toBe("string")
  })

  it("failInvariant never returns", () => {
    captureErrorLog()
    expect(() => failInvariant("deadline_not_expired", "expired")).toThrow(InvariantViolationError)
  })
})

describe("assertAllInvariants", () => {
  it("logs every failure and throws once naming all violations", () => {
    const lines = captureErrorLog()
    let thrown: unknown
    try {
      assertAllInvariants([
        { name: "amount_non_negative", ok: false },
        { name: "chain_id_match", ok: true },
        { name: "slippage_within_cap", ok: false, message: "slippage too high" },
      ])
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(InvariantViolationError)
    expect((thrown as InvariantViolationError).violations).toEqual(["amount_non_negative", "slippage_within_cap"])
    expect(lines).toHaveLength(2)
  })

  it("is a no-op when all checks pass", () => {
    const lines = captureErrorLog()
    assertAllInvariants([{ name: "a", ok: true }])
    expect(lines).toEqual([])
  })
})

describe("money-path assertions", () => {
  it("assertAmountWithin rejects negative and out-of-bounds, accepts boundaries", () => {
    captureErrorLog()
    expect(assertAmountWithin(0n, { min: 0n, max: 10n }, "amount_bounds")).toBe(0n)
    expect(assertAmountWithin(10n, { min: 0n, max: 10n }, "amount_bounds")).toBe(10n)
    expect(() => assertAmountWithin(-1n, {}, "amount_bounds")).toThrow(InvariantViolationError)
    expect(() => assertAmountWithin(11n, { max: 10n }, "amount_bounds")).toThrow(InvariantViolationError)
    expect(() => assertAmountWithin(1n, { min: 2n }, "amount_bounds")).toThrow(InvariantViolationError)
  })

  it("assertChainId rejects mismatched chains (keeper must not sign cross-chain)", () => {
    captureErrorLog()
    assertChainId(11155111, 11155111)
    expect(() => assertChainId(1, 11155111)).toThrow(InvariantViolationError)
  })

  it("assertSlippageBps enforces [0, cap] and finite values", () => {
    captureErrorLog()
    assertSlippageBps(0, 500)
    assertSlippageBps(500, 500)
    expect(() => assertSlippageBps(501, 500)).toThrow(InvariantViolationError)
    expect(() => assertSlippageBps(-1, 500)).toThrow(InvariantViolationError)
    expect(() => assertSlippageBps(Number.NaN, 500)).toThrow(InvariantViolationError)
  })

  it("assertFutureDeadline treats equality as expired (fail closed)", () => {
    captureErrorLog()
    assertFutureDeadline(1001, 1000)
    expect(() => assertFutureDeadline(1000, 1000)).toThrow(InvariantViolationError)
    expect(() => assertFutureDeadline(999, 1000)).toThrow(InvariantViolationError)
  })

  it("assertEvmAddress validates shape and optionally rejects the zero address", () => {
    captureErrorLog()
    const addr = "0x1111111111111111111111111111111111111111"
    expect(assertEvmAddress(addr, "recipient_valid", {}, { requireNonZero: true })).toBe(addr)
    expect(() => assertEvmAddress("0x1234", "recipient_valid")).toThrow(InvariantViolationError)
    expect(() =>
      assertEvmAddress("0x0000000000000000000000000000000000000000", "treasury_valid", {}, { requireNonZero: true }),
    ).toThrow(InvariantViolationError)
    // Zero address is well-formed; only rejected when requireNonZero is set.
    expect(assertEvmAddress("0x0000000000000000000000000000000000000000", "allowlist_entry")).toBe(
      "0x0000000000000000000000000000000000000000",
    )
  })

  it("assertConfidence01 enforces the unit interval", () => {
    captureErrorLog()
    expect(assertConfidence01(0)).toBe(0)
    expect(assertConfidence01(1)).toBe(1)
    expect(() => assertConfidence01(1.01)).toThrow(InvariantViolationError)
    expect(() => assertConfidence01(Number.NaN)).toThrow(InvariantViolationError)
  })

  it("assertDefined returns the value or fails closed", () => {
    captureErrorLog()
    expect(assertDefined("x", "pool_present")).toBe("x")
    expect(() => assertDefined(undefined, "pool_present")).toThrow(InvariantViolationError)
    expect(() => assertDefined(null, "pool_present")).toThrow(InvariantViolationError)
  })
})

describe("sanitizeLogFields", () => {
  it("stringifies bigint and drops undefined", () => {
    expect(sanitizeLogFields({ a: 1n, b: undefined, c: "x", d: null })).toEqual({ a: "1", c: "x", d: null })
  })
})

describe("invariantGuard middleware", () => {
  it("maps InvariantViolationError to the generic 500 body without leaking detail", async () => {
    captureErrorLog()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const app = new Hono()
    app.post("/build", invariantGuard(), (c) => {
      assertAmountWithin(-1n, {}, "amount_non_negative", { orderId: 42 })
      return c.json({ ok: true })
    })

    const res = await app.request("/build", { method: "POST" })
    expect(res.status).toBe(500)
    const body = await res.text()
    expect(body).toBe(JSON.stringify({ error: "Internal server error" }))
    expect(body).not.toContain("amount_non_negative")
  })

  it("rethrows non-invariant errors to the app error handler", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const app = new Hono()
    app.onError((_err, c) => c.json({ error: "Internal server error" }, 500))
    app.get("/boom", invariantGuard(), () => {
      throw new Error("database exploded")
    })

    const res = await app.request("/boom")
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "Internal server error" })
  })

  it("passes successful handlers through untouched", async () => {
    const app = new Hono()
    app.get("/ok", invariantGuard(), (c) => c.json({ ok: true }))
    const res = await app.request("/ok")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })
})

import { describe, expect, it, vi } from "vitest"

vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnected: false, address: undefined }),
  useBalance: () => ({ data: undefined, isPending: false, isLoading: false, isError: false }),
  useReadContract: () => ({ data: undefined, isPending: false, isLoading: false, isError: false }),
  useDisconnect: () => ({ disconnect: vi.fn() }),
  usePublicClient: () => undefined,
  useSignMessage: () => ({ signMessageAsync: vi.fn() }),
  useWalletClient: () => ({ data: undefined }),
  useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false, data: undefined }),
}))

import {
  amountExceedsBalance,
  formatAmount,
  formatQuoteCountdown,
  humanizeSwapError,
  isHighPriceImpact,
  quoteErrorMessage,
  quoteSecondsRemaining,
  type SwapQuote,
  sanitizeAmountInput,
} from "../../src/lib/swap"
import { isQuoteExpired } from "../../src/routes/swap"

const quote: SwapQuote = {
  poolId: "0x0000000000000000000000000000000000000001",
  tokenIn: "0x1111111111111111111111111111111111111111",
  tokenOut: "0x2222222222222222222222222222222222222222",
  amountIn: "1000000000000000000",
  amountOut: "1500000000000000000",
  minAmountOut: "1490000000000000000",
  priceImpact: 0.001,
  fee: 3000,
  gasEstimate: "150000",
  expiresAt: 1_000,
}

describe("isQuoteExpired", () => {
  it("returns false for a quote still valid", () => {
    expect(isQuoteExpired(quote, 500)).toBe(false)
  })

  it("returns true once the quote has expired", () => {
    expect(isQuoteExpired(quote, 2_000)).toBe(true)
  })

  it("treats the exact expiry instant as expired", () => {
    expect(isQuoteExpired(quote, quote.expiresAt)).toBe(true)
  })
})

describe("formatAmount", () => {
  it("formats a raw bigint with trailing zeros trimmed", () => {
    expect(formatAmount("1500000000000000000", 18)).toBe("1.50")
  })

  it("keeps at least two decimals for whole amounts", () => {
    expect(formatAmount("1000000000000000000", 18)).toBe("1.00")
  })

  it("caps the fraction at six digits", () => {
    expect(formatAmount("123456789012345678", 18)).toBe("0.123456")
  })

  it("handles a zero-decimal token", () => {
    expect(formatAmount("100", 0)).toBe("100")
  })

  it("trims trailing zeros below the cap", () => {
    expect(formatAmount("1234500000000000000", 18)).toBe("1.2345")
  })
})

describe("quoteErrorMessage (B6: no-pool quote must read as no liquidity, not HTTP 500)", () => {
  it("maps a typed no_pool body to a clear no-pool/liquidity message", () => {
    const message = quoteErrorMessage(404, { error: "No pool found for 0xA/0xB", reason: "no_pool" })
    expect(message).toContain("No pool/liquidity")
  })

  it("maps a bare 404 to the same no-pool/liquidity message", () => {
    expect(quoteErrorMessage(404, null)).toContain("No pool/liquidity")
  })

  it("surfaces the server message for other typed quote errors", () => {
    expect(quoteErrorMessage(422, { error: "Pool has no liquidity", reason: "insufficient_liquidity" })).toBe(
      "Pool has no liquidity",
    )
  })

  it("names the HTTP status for unexpected failures instead of throwing it away", () => {
    expect(quoteErrorMessage(500, null)).toContain("500")
  })
})

describe("quoteSecondsRemaining / formatQuoteCountdown (expiry countdown)", () => {
  it("counts whole seconds remaining and floors at zero after expiry", () => {
    expect(quoteSecondsRemaining(100_000, 55_000)).toBe(45)
    expect(quoteSecondsRemaining(100_000, 99_500)).toBe(1)
    expect(quoteSecondsRemaining(100_000, 100_000)).toBe(0)
    expect(quoteSecondsRemaining(100_000, 200_000)).toBe(0)
  })

  it("renders m:ss with a zero-padded seconds field", () => {
    expect(formatQuoteCountdown(45)).toBe("0:45")
    expect(formatQuoteCountdown(125)).toBe("2:05")
    expect(formatQuoteCountdown(0)).toBe("0:00")
    expect(formatQuoteCountdown(-10)).toBe("0:00")
  })
})

describe("isHighPriceImpact", () => {
  it("flags only impact above 5%", () => {
    expect(isHighPriceImpact({ priceImpact: 0.051 })).toBe(true)
    expect(isHighPriceImpact({ priceImpact: 0.05 })).toBe(false)
    expect(isHighPriceImpact({ priceImpact: 0.001 })).toBe(false)
  })
})

describe("sanitizeAmountInput", () => {
  it("keeps digits and only the first decimal point", () => {
    expect(sanitizeAmountInput("1.2.3")).toBe("1.23")
    expect(sanitizeAmountInput(" 2.5 ETH")).toBe("2.5")
    expect(sanitizeAmountInput("abc")).toBe("")
    expect(sanitizeAmountInput(".5")).toBe(".5")
  })
})

describe("humanizeSwapError", () => {
  it("maps a wallet rejection (code 4001) to actionable copy", () => {
    const err = Object.assign(new Error("User rejected the request"), { code: 4001 })
    expect(humanizeSwapError(err)).toContain("rejected in wallet")
    expect(humanizeSwapError(err)).not.toContain("4001")
  })

  it("maps insufficient-funds failures to funding guidance", () => {
    expect(humanizeSwapError(new Error("insufficient funds for gas * price + value"))).toContain("Insufficient funds")
  })

  it("keeps other messages readable instead of stringifying an object", () => {
    expect(humanizeSwapError(new Error("router reverted"))).toBe("router reverted")
    expect(humanizeSwapError("boom")).toBe("Swap failed. Check the quote and try again.")
  })
})

describe("amountExceedsBalance (B3: insufficient-funds pre-check)", () => {
  it("flags an amount above the real balance", () => {
    expect(amountExceedsBalance("2", 18, 10n ** 18n)).toBe(true)
    expect(amountExceedsBalance("1.5", 6, 1_000_000n)).toBe(true)
  })

  it("allows an amount within the balance, including the exact balance", () => {
    expect(amountExceedsBalance("0.5", 18, 10n ** 18n)).toBe(false)
    expect(amountExceedsBalance("1", 18, 10n ** 18n)).toBe(false)
  })

  it("does not block on empty or malformed amounts (other validation owns those)", () => {
    expect(amountExceedsBalance("", 18, 0n)).toBe(false)
    expect(amountExceedsBalance("1.2.3", 18, 0n)).toBe(false)
  })
})

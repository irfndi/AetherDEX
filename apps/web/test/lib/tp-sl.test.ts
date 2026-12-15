import { describe, expect, it, vi } from "vitest"
import {
  buildTpSlCreateParams,
  cancelTpSlOrder,
  computeV4PoolId,
  effectiveTpSlOrderStatus,
  encodeTpSlCancelOrderCalldata,
  encodeTpSlCreateOrderCalldata,
  evaluateTpSlTrigger,
  humanPriceToTriggerPriceX18,
  isTpSlOrder,
  rawPriceX18FromSqrtPriceX96,
  resolveTpSlAddress,
  submitTpSlOrderCreation,
  type TpSlCreateParams,
  type TpSlFormValues,
  type TpSlOrder,
  TpSlRegistrationError,
  triggerPriceX18ToHumanPrice,
  validateTpSlForm,
} from "../../src/lib/tp-sl"

const WETH = { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 }
const USDC = { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 }
const OWNER = "0x1111111111111111111111111111111111111111" as const
const TPSL = "0x2222222222222222222222222222222222222222" as const

const pool = {
  poolId: "",
  token0Address: WETH.address,
  token1Address: USDC.address,
  fee: 500,
  tickSpacing: 10,
  hookAddress: null,
  sqrtPriceX96: "0",
}
const poolWithId = {
  ...pool,
  poolId: computeV4PoolId({
    currency0: WETH.address,
    currency1: USDC.address,
    fee: 500,
    tickSpacing: 10,
    hooks: "0x0000000000000000000000000000000000000000",
  }),
}

const validValues: TpSlFormValues = {
  orderType: "take_profit",
  zeroForOne: true,
  triggerPrice: "3000",
  amountIn: "1.5",
  minAmountOut: "4000.25",
  twapWindow: "300",
  slippageBps: "50",
  deadlineSeconds: "86400",
}

describe("human price to triggerPriceX18 conversion", () => {
  it("scales a WETH/USDC human price by 10^(18+dec1-dec0), not decimal-blind 1e18 (keeper unit-mismatch bug)", () => {
    // Contract spot for $3000 on an 18/6 pair is 3e9 raw-ratio X18 (feature-integrity §11).
    expect(humanPriceToTriggerPriceX18("3000", 18, 6)).toBe(3_000_000_000n)
    expect(humanPriceToTriggerPriceX18("3000.5", 18, 6)).toBe(3_000_500_000n)
  })

  it("round-trips equal-decimal and reversed-decimal pairs exactly", () => {
    expect(humanPriceToTriggerPriceX18("1.5", 18, 18)).toBe(1_500_000_000_000_000_000n)
    expect(triggerPriceX18ToHumanPrice(1_500_000_000_000_000_000n, 18, 18)).toBe("1.5")
    expect(triggerPriceX18ToHumanPrice(3_000_000_000n, 18, 6)).toBe("3000")
    expect(triggerPriceX18ToHumanPrice(humanPriceToTriggerPriceX18("0.0002", 6, 18), 6, 18)).toBe("0.0002")
  })

  it("rejects prices that cannot be represented exactly at this pair's scale instead of truncating silently", () => {
    expect(() => humanPriceToTriggerPriceX18("0.0000001", 18, 6)).toThrow()
    expect(() => humanPriceToTriggerPriceX18("1.2.3", 18, 6)).toThrow()
    expect(() => humanPriceToTriggerPriceX18("0", 18, 6)).toThrow()
    expect(() => humanPriceToTriggerPriceX18("-5", 18, 6)).toThrow()
  })
})

describe("validateTpSlForm", () => {
  it("accepts a fully valid form for an 18/6 pair", () => {
    expect(validateTpSlForm(validValues, { token0Decimals: 18, token1Decimals: 6 })).toEqual({
      valid: true,
      errors: {},
    })
  })

  it("rejects amounts with more fractional digits than the token in/out decimals (silent-truncation bug)", () => {
    // zeroForOne=true: tokenIn=WETH(18), tokenOut=USDC(6) -> minAmountOut precision is USDC-bound.
    const bad = validateTpSlForm(
      { ...validValues, minAmountOut: "4000.1234567" },
      { token0Decimals: 18, token1Decimals: 6 },
    )
    expect(bad.valid).toBe(false)
    expect(bad.errors.minAmountOut).toBeDefined()

    // Flipping direction flips which token bounds amountIn precision.
    const flipped = validateTpSlForm(
      { ...validValues, zeroForOne: false, amountIn: "1.1234567", minAmountOut: "4000.25" },
      { token0Decimals: 18, token1Decimals: 6 },
    )
    expect(flipped.errors.amountIn).toBeDefined()
    expect(flipped.errors.minAmountOut).toBeUndefined()
  })

  it("never assumes 18 decimals when token metadata is missing", () => {
    const result = validateTpSlForm(validValues, { token0Decimals: null, token1Decimals: 6 })
    expect(result.valid).toBe(false)
    expect(result.errors.amountIn).toBeDefined()
  })

  it("mirrors the API/contract bounds for twap window, slippage, and deadline", () => {
    const result = validateTpSlForm(
      { ...validValues, twapWindow: "3601", slippageBps: "501", deadlineSeconds: "30" },
      { token0Decimals: 18, token1Decimals: 6 },
    )
    expect(result.valid).toBe(false)
    expect(result.errors.twapWindow).toBeDefined()
    expect(result.errors.slippageBps).toBeDefined()
    expect(result.errors.deadlineSeconds).toBeDefined()

    const zeroWindow = validateTpSlForm({ ...validValues, twapWindow: "0" }, { token0Decimals: 18, token1Decimals: 6 })
    expect(zeroWindow.errors.twapWindow).toBeDefined()
    const fractional = validateTpSlForm(
      { ...validValues, slippageBps: "12.5" },
      { token0Decimals: 18, token1Decimals: 6 },
    )
    expect(fractional.errors.slippageBps).toBeDefined()
  })
})

describe("evaluateTpSlTrigger (contract dual-trigger matrix)", () => {
  const trigger = 100n
  it("matches AetherTPSL._evaluateTrigger for all four order-type/direction combinations", () => {
    // take_profit + zeroForOne: breached when spot (and twap) <= trigger
    expect(
      evaluateTpSlTrigger({
        orderType: 0,
        zeroForOne: true,
        spotPriceX18: 100n,
        twapPriceX18: 90n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(true)
    expect(
      evaluateTpSlTrigger({
        orderType: 0,
        zeroForOne: true,
        spotPriceX18: 101n,
        twapPriceX18: 90n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(false)
    // take_profit + oneForZero: >=
    expect(
      evaluateTpSlTrigger({
        orderType: 0,
        zeroForOne: false,
        spotPriceX18: 100n,
        twapPriceX18: 110n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(true)
    // stop_loss + zeroForOne: >=
    expect(
      evaluateTpSlTrigger({
        orderType: 1,
        zeroForOne: true,
        spotPriceX18: 100n,
        twapPriceX18: 110n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(true)
    expect(
      evaluateTpSlTrigger({
        orderType: 1,
        zeroForOne: true,
        spotPriceX18: 99n,
        twapPriceX18: 110n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(false)
    // stop_loss + oneForZero: <=
    expect(
      evaluateTpSlTrigger({
        orderType: 1,
        zeroForOne: false,
        spotPriceX18: 100n,
        twapPriceX18: 90n,
        triggerPriceX18: trigger,
      }).triggered,
    ).toBe(true)
  })

  it("does not trigger on spot alone when TWAP is unavailable (contract skips, protects against flash loans)", () => {
    const result = evaluateTpSlTrigger({
      orderType: 0,
      zeroForOne: true,
      spotPriceX18: 1n,
      twapPriceX18: null,
      triggerPriceX18: trigger,
    })
    expect(result.triggered).toBe(false)
    expect(result.twapBreached).toBeNull()
  })
})

describe("buildTpSlCreateParams", () => {
  it("builds contract params with per-token decimals, enum order type, and a ms deadline aligned to whole seconds", () => {
    const params = buildTpSlCreateParams(validValues, poolWithId, WETH, USDC, 1_700_000_000_000)
    expect(params).not.toBeNull()
    const p = params as TpSlCreateParams
    expect(p.orderType).toBe(0)
    expect(p.amountIn).toBe(1_500_000_000_000_000_000n)
    expect(p.minAmountOut).toBe(4_000_250_000n)
    expect(p.triggerPriceX18).toBe(3_000_000_000n)
    // API verifies onchain deadline === floor(deadlineMs/1000): ms must be second-aligned.
    expect(p.deadlineMs % 1000).toBe(0)
    expect(p.deadlineMs).toBe(Number(p.deadlineSeconds * 1000n))
    expect(p.tokenInAddress.toLowerCase()).toBe(WETH.address.toLowerCase())
    expect(p.poolKey.hooks).toBe("0x0000000000000000000000000000000000000000")
    expect(p.poolId).toBe(poolWithId.poolId.toLowerCase())
  })

  it("maps stop_loss to enum 1 and flips tokenIn/tokenOut with direction", () => {
    const params = buildTpSlCreateParams(
      { ...validValues, orderType: "stop_loss", zeroForOne: false, amountIn: "10.5", minAmountOut: "0.01" },
      poolWithId,
      WETH,
      USDC,
      1_700_000_000_000,
    )
    const p = params as TpSlCreateParams
    expect(p.orderType).toBe(1)
    expect(p.amountIn).toBe(10_500_000n)
    expect(p.minAmountOut).toBe(10_000_000_000_000_000n)
    expect(p.tokenInAddress.toLowerCase()).toBe(USDC.address.toLowerCase())
  })

  it("returns null for invalid forms instead of fabricating params", () => {
    expect(buildTpSlCreateParams({ ...validValues, triggerPrice: "" }, poolWithId, WETH, USDC, Date.now())).toBeNull()
  })

  it("encodes create/cancel calldata for AetherTPSL", () => {
    const params = buildTpSlCreateParams(validValues, poolWithId, WETH, USDC, 1_700_000_000_000) as TpSlCreateParams
    expect(encodeTpSlCreateOrderCalldata(params)).toMatch(/^0x[0-9a-fA-F]+$/)
    expect(encodeTpSlCancelOrderCalldata(7n)).toMatch(/^0x[0-9a-fA-F]{8,}$/)
    expect(encodeTpSlCancelOrderCalldata(7n)).not.toBe(encodeTpSlCancelOrderCalldata(8n))
  })
})

describe("pool id and price helpers", () => {
  it("computes the V4 pool id from the pool key in contract component order", () => {
    expect(poolWithId.poolId).toMatch(/^0x[0-9a-f]{64}$/)
    // Swapping fee changes the id: guards against ignoring a PoolKey component.
    const other = computeV4PoolId({
      currency0: WETH.address,
      currency1: USDC.address,
      fee: 3000,
      tickSpacing: 10,
      hooks: "0x0000000000000000000000000000000000000000",
    })
    expect(other).not.toBe(poolWithId.poolId)
  })

  it("derives raw price X18 from sqrtPriceX96", () => {
    const q96 = 1n << 96n
    expect(rawPriceX18FromSqrtPriceX96(q96)).toBe(1_000_000_000_000_000_000n)
    expect(rawPriceX18FromSqrtPriceX96(2n * q96)).toBe(4_000_000_000_000_000_000n)
  })
})

describe("resolveTpSlAddress", () => {
  it("rejects the zero-address .env trap and garbage, accepts a real address", () => {
    expect(resolveTpSlAddress("0x0000000000000000000000000000000000000000")).toBeNull()
    expect(resolveTpSlAddress("not-an-address")).toBeNull()
    expect(resolveTpSlAddress(undefined)).toBeNull()
    expect(resolveTpSlAddress("")).toBeNull()
    expect(resolveTpSlAddress(WETH.address)).toBe(WETH.address)
  })
})

describe("order guards and effective status", () => {
  const order: TpSlOrder = {
    id: 3,
    onchainOrderId: "7",
    userAddress: OWNER,
    poolId: poolWithId.poolId,
    orderType: "take_profit",
    zeroForOne: true,
    amountIn: "1500000000000000000",
    minAmountOut: "4000250000",
    triggerPriceX18: "3000000000",
    twapWindow: 300,
    slippageBps: 50,
    deadline: 1_800_000_000_000,
    status: "pending",
    createdAt: 1_700_000_000_000,
    executedAt: null,
    executionTxHash: null,
    executionAmountOut: null,
    chainId: 11155111,
  }

  it("accepts a well-formed API order and rejects malformed ones", () => {
    expect(isTpSlOrder(order)).toBe(true)
    expect(isTpSlOrder({ ...order, status: "mystery" })).toBe(false)
    expect(isTpSlOrder({ ...order, amountIn: 12 })).toBe(false)
    expect(isTpSlOrder(null)).toBe(false)
  })

  it("shows pending orders past their deadline as expired, without rewriting terminal states", () => {
    expect(effectiveTpSlOrderStatus(order, order.deadline + 1)).toBe("expired")
    expect(effectiveTpSlOrderStatus(order, order.deadline - 1)).toBe("pending")
    expect(effectiveTpSlOrderStatus({ ...order, status: "executed" }, order.deadline + 1)).toBe("executed")
  })
})

describe("submitTpSlOrderCreation orchestration", () => {
  const params = buildTpSlCreateParams(validValues, poolWithId, WETH, USDC, 1_700_000_000_000) as TpSlCreateParams
  const hash = `0x${"ab".repeat(32)}` as const

  function seams(overrides: Record<string, unknown> = {}) {
    return {
      account: OWNER,
      tpslAddress: TPSL,
      params,
      readAllowance: vi.fn(async () => params.amountIn),
      sendTransaction: vi.fn(async () => hash),
      waitForReceipt: vi.fn(async () => "success"),
      registerOrder: vi.fn(async () => ({ orderId: 42 })),
      ...overrides,
    }
  }

  it("creates on-chain then registers with the API, skipping approval when allowance suffices", async () => {
    const deps = seams()
    const result = await submitTpSlOrderCreation(deps)
    expect(result).toEqual({ creationTxHash: hash, orderId: 42 })
    expect(deps.sendTransaction).toHaveBeenCalledTimes(1)
    expect(deps.registerOrder).toHaveBeenCalledWith({ creationTxHash: hash })
  })

  it("approves the input token for the TPSL contract before creation when allowance is short", async () => {
    const approveHash = `0x${"cd".repeat(32)}` as const
    const sentTo: string[] = []
    const deps = seams({
      readAllowance: vi.fn(async () => 0n),
      sendTransaction: vi.fn(async (args: { to: string }) => {
        sentTo.push(args.to)
        return args.to === TPSL ? hash : approveHash
      }),
    })
    await submitTpSlOrderCreation(deps)
    expect(deps.sendTransaction).toHaveBeenCalledTimes(2)
    // Approval targets the input token contract, not the TPSL contract itself.
    expect(sentTo[0]?.toLowerCase()).toBe(WETH.address.toLowerCase())
  })

  it("never registers with the API when the creation tx reverts (no fake DB-only order)", async () => {
    const deps = seams({ waitForReceipt: vi.fn(async () => "reverted") })
    await expect(submitTpSlOrderCreation(deps)).rejects.toThrow()
    expect(deps.registerOrder).not.toHaveBeenCalled()
  })

  it("surfaces the creation tx hash when API registration fails so the on-chain order is not lost", async () => {
    const deps = seams({
      registerOrder: vi.fn(async () => {
        throw new Error("HTTP 503")
      }),
    })
    const error = await submitTpSlOrderCreation(deps).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TpSlRegistrationError)
    expect((error as TpSlRegistrationError).creationTxHash).toBe(hash)
  })
})

describe("cancelTpSlOrder orchestration", () => {
  it("cancels on-chain first, then removes the DB row", async () => {
    const sendTransaction = vi.fn(async () => `0x${"ef".repeat(32)}` as const)
    const deleteOrder = vi.fn(async () => undefined)
    await cancelTpSlOrder({
      account: OWNER,
      tpslAddress: TPSL,
      onchainOrderId: "7",
      dbOrderId: 3,
      sendTransaction,
      waitForReceipt: vi.fn(async () => "success"),
      deleteOrder,
    })
    expect(sendTransaction).toHaveBeenCalledTimes(1)
    expect(deleteOrder).toHaveBeenCalledWith(3)
  })

  it("does not delete the DB row when the on-chain cancel reverts (DB/chain divergence bug)", async () => {
    const deleteOrder = vi.fn(async () => undefined)
    await expect(
      cancelTpSlOrder({
        account: OWNER,
        tpslAddress: TPSL,
        onchainOrderId: "7",
        dbOrderId: 3,
        sendTransaction: vi.fn(async () => `0x${"ef".repeat(32)}` as const),
        waitForReceipt: vi.fn(async () => "reverted"),
        deleteOrder,
      }),
    ).rejects.toThrow()
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it("refuses the on-chain path when no wallet seam is available instead of silently deleting only", async () => {
    const deleteOrder = vi.fn(async () => undefined)
    await expect(
      cancelTpSlOrder({ account: OWNER, tpslAddress: TPSL, onchainOrderId: "7", dbOrderId: 3, deleteOrder }),
    ).rejects.toThrow()
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it("falls back to index-only deletion only when no TPSL contract is configured", async () => {
    const deleteOrder = vi.fn(async () => undefined)
    await cancelTpSlOrder({ account: OWNER, tpslAddress: null, onchainOrderId: "7", dbOrderId: 3, deleteOrder })
    expect(deleteOrder).toHaveBeenCalledWith(3)
  })
})

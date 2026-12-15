import { describe, expect, expectTypeOf, it } from "vitest"
import {
  BYTES32_PATTERN,
  type ChainId,
  EVM_ADDRESS_PATTERN,
  type EvmAddress,
  isChainId,
  isEvmAddress,
  isPoolId,
  isZeroAddress,
  type PoolId,
  type TokenAddress,
  type TxHash,
  toChainId,
  toEvmAddress,
  toPoolId,
  toTokenAddress,
  toTxHash,
  toWalletAddress,
  type WalletAddress,
  ZERO_ADDRESS,
} from "../brands"

const TOKEN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const POOL_ID = `0x${"ab".repeat(32)}`

describe("ChainId", () => {
  it("accepts positive safe integers", () => {
    expect(toChainId(1)).toBe(1)
    expect(toChainId(11155111)).toBe(11155111)
    expect(isChainId(8453)).toBe(true)
  })

  it("rejects zero, negative, fractional, and non-number values", () => {
    expect(toChainId(0)).toBeNull()
    expect(toChainId(-1)).toBeNull()
    expect(toChainId(1.5)).toBeNull()
    expect(isChainId("1")).toBe(false)
    expect(isChainId(Number.MAX_SAFE_INTEGER + 1)).toBe(false)
  })
})

describe("EvmAddress / TokenAddress / WalletAddress", () => {
  it("accepts 0x + 40 hex chars in any case", () => {
    expect(toEvmAddress(TOKEN)).toBe(TOKEN)
    expect(toTokenAddress(TOKEN)).toBe(TOKEN)
    expect(toWalletAddress(TOKEN.toLowerCase())).toBe(TOKEN.toLowerCase())
    expect(isEvmAddress(TOKEN)).toBe(true)
  })

  it("rejects malformed addresses", () => {
    expect(toEvmAddress("0x123")).toBeNull()
    expect(toEvmAddress("A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")).toBeNull()
    expect(toTokenAddress("")).toBeNull()
    expect(toWalletAddress(`0x${"zz".repeat(20)}`)).toBeNull()
  })

  it("keeps token and wallet brands distinct at the type level", () => {
    expectTypeOf<TokenAddress>().not.toEqualTypeOf<WalletAddress>()
    expectTypeOf<ChainId>().not.toEqualTypeOf<EvmAddress>()
  })
})

describe("PoolId / TxHash", () => {
  it("accepts bytes32 hex", () => {
    expect(toPoolId(POOL_ID)).toBe(POOL_ID)
    expect(toTxHash(POOL_ID)).toBe(POOL_ID)
    expect(isPoolId(POOL_ID)).toBe(true)
  })

  it("rejects 20-byte addresses and non-hex input", () => {
    expect(toPoolId(TOKEN)).toBeNull()
    expect(toTxHash("0x123")).toBeNull()
  })

  it("keeps pool-id and tx-hash brands distinct at the type level", () => {
    expectTypeOf<PoolId>().not.toEqualTypeOf<TxHash>()
  })
})

describe("patterns", () => {
  it("match the shapes the constructors rely on", () => {
    expect(EVM_ADDRESS_PATTERN.test(TOKEN)).toBe(true)
    expect(EVM_ADDRESS_PATTERN.test(POOL_ID)).toBe(false)
    expect(BYTES32_PATTERN.test(POOL_ID)).toBe(true)
    expect(BYTES32_PATTERN.test(TOKEN)).toBe(false)
  })
})

describe("ZERO_ADDRESS", () => {
  it("is the zero address and round-trips the guard", () => {
    expect(ZERO_ADDRESS).toBe("0x0000000000000000000000000000000000000000")
    expect(isEvmAddress(ZERO_ADDRESS)).toBe(true)
    expect(isZeroAddress(ZERO_ADDRESS)).toBe(true)
    expect(isZeroAddress(TOKEN)).toBe(false)
  })
})

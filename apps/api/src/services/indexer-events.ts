/**
 * Phase 3 indexer event decoding.
 *
 * Pure (side-effect-free) decoders for the on-chain logs the indexer ingests:
 * - v4 PoolManager events (Initialize / ModifyLiquidity / Swap) via a minimal
 *   human-readable ABI + viem's `decodeEventLog`;
 * - a shared `RawLog` normalizer for viem `getLogs` results (reused for v3
 *   parsing via `parseV3LiquidityLog` in v3-liquidity-events.ts).
 */

import { decodeEventLog, getAddress, type Hex, parseAbi } from "viem"
import type { RawLog } from "./v3-liquidity-events"

/** Minimal human-readable ABI for the v4 PoolManager events the indexer cares about. */
export const V4_POOL_MANAGER_ABI = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
  "event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)",
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
  "event Donate(bytes32 indexed id, address indexed sender, uint256 amount0, uint256 amount1)",
])

/** Canonical Uniswap v3 pool Swap event (int256 amounts, no fee tier in the event). */
export const V3_POOL_SWAP_ABI = parseAbi([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
])

interface DecodedLogLocation {
  readonly blockNumber: number
  readonly logIndex: number
  readonly txHash: `0x${string}`
}

export type V4InitializeEvent = DecodedLogLocation & {
  readonly kind: "initialize"
  readonly poolId: string
  readonly currency0: `0x${string}`
  readonly currency1: `0x${string}`
  readonly fee: number
  readonly tickSpacing: number
  readonly hooks: `0x${string}`
  readonly sqrtPriceX96: string
  readonly tick: number
}

export type V4ModifyLiquidityEvent = DecodedLogLocation & {
  readonly kind: "modify_liquidity"
  readonly poolId: string
  readonly sender: `0x${string}`
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidityDelta: bigint
}

export type V4SwapEvent = DecodedLogLocation & {
  readonly kind: "swap"
  readonly poolId: string
  readonly sender: `0x${string}`
  readonly amount0: bigint
  readonly amount1: bigint
  readonly sqrtPriceX96: string
  readonly liquidity: string
  readonly tick: number
  readonly fee: number
}

export type V4DonateEvent = DecodedLogLocation & {
  readonly kind: "donate"
  readonly poolId: string
  readonly sender: `0x${string}`
  readonly amount0: bigint
  readonly amount1: bigint
}

export type V4PoolManagerEvent = V4InitializeEvent | V4ModifyLiquidityEvent | V4SwapEvent | V4DonateEvent

export type V3PoolSwapEvent = DecodedLogLocation & {
  readonly kind: "v3_swap"
  /** Pool contract address (lowercase) — the v3_pool indexer convention for poolId. */
  readonly poolId: string
  readonly sender: `0x${string}`
  readonly recipient: `0x${string}`
  readonly amount0: bigint
  readonly amount1: bigint
  readonly sqrtPriceX96: string
  readonly liquidity: string
  readonly tick: number
}

/**
 * Decode a v4 PoolManager log. Returns `null` for unknown topics or malformed
 * payloads so the indexer can skip events outside its ABI without failing the
 * whole batch.
 */
export function parseV4PoolManagerLog(log: RawLog): V4PoolManagerEvent | null {
  try {
    const decoded = decodeEventLog({
      abi: V4_POOL_MANAGER_ABI,
      data: log.data,
      topics: [...log.topics] as [Hex, ...Hex[]],
    })
    const base = {
      blockNumber: Number(log.blockNumber),
      logIndex: Number(log.logIndex),
      txHash: log.transactionHash,
    }
    switch (decoded.eventName) {
      case "Initialize": {
        const args = decoded.args
        return {
          ...base,
          kind: "initialize",
          poolId: args.id,
          currency0: getAddress(args.currency0),
          currency1: getAddress(args.currency1),
          fee: Number(args.fee),
          tickSpacing: Number(args.tickSpacing),
          hooks: getAddress(args.hooks),
          sqrtPriceX96: args.sqrtPriceX96.toString(),
          tick: Number(args.tick),
        }
      }
      case "ModifyLiquidity": {
        const args = decoded.args
        return {
          ...base,
          kind: "modify_liquidity",
          poolId: args.id,
          sender: getAddress(args.sender),
          tickLower: Number(args.tickLower),
          tickUpper: Number(args.tickUpper),
          liquidityDelta: args.liquidityDelta,
        }
      }
      case "Swap": {
        const args = decoded.args
        return {
          ...base,
          kind: "swap",
          poolId: args.id,
          sender: getAddress(args.sender),
          amount0: args.amount0,
          amount1: args.amount1,
          sqrtPriceX96: args.sqrtPriceX96.toString(),
          liquidity: args.liquidity.toString(),
          tick: Number(args.tick),
          fee: Number(args.fee),
        }
      }
      case "Donate": {
        const args = decoded.args
        return {
          ...base,
          kind: "donate",
          poolId: args.id,
          sender: getAddress(args.sender),
          amount0: args.amount0,
          amount1: args.amount1,
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/** Decode a v3 pool Swap log, or `null` when it is not a well-formed Swap event. */
export function parseV3PoolSwapLog(log: RawLog): V3PoolSwapEvent | null {
  try {
    const decoded = decodeEventLog({
      abi: V3_POOL_SWAP_ABI,
      data: log.data,
      topics: [...log.topics] as [Hex, ...Hex[]],
    })
    const args = decoded.args
    return {
      kind: "v3_swap",
      blockNumber: Number(log.blockNumber),
      logIndex: Number(log.logIndex),
      txHash: log.transactionHash,
      poolId: log.address.toLowerCase(),
      sender: getAddress(args.sender),
      recipient: getAddress(args.recipient),
      amount0: args.amount0,
      amount1: args.amount1,
      sqrtPriceX96: args.sqrtPriceX96.toString(),
      liquidity: args.liquidity.toString(),
      tick: Number(args.tick),
    }
  } catch {
    return null
  }
}

export interface ReceiptGas {
  readonly gasUsed: number
  readonly gasPrice: string
  readonly gasCostWei: string
}

/**
 * Best-effort receipt gas for a set of tx hashes (0012): one
 * getTransactionReceipt per unique hash, failures/missing receipts skipped
 * (columns stay NULL — never fabricated). Bounded concurrency.
 */
export async function loadReceiptGas(
  client: {
    readonly getTransactionReceipt?: (args: {
      hash: `0x${string}`
    }) => Promise<{ readonly gasUsed: bigint; readonly effectiveGasPrice?: bigint; readonly gasPrice?: bigint }>
  },
  txHashes: Iterable<string>,
): Promise<Map<string, ReceiptGas>> {
  const result = new Map<string, ReceiptGas>()
  if (typeof client.getTransactionReceipt !== "function") return result
  const getReceipt = client.getTransactionReceipt
  const unique = [...new Set(txHashes)]
  for (let start = 0; start < unique.length; start += 16) {
    const chunk = unique.slice(start, start + 16)
    const receipts = await Promise.allSettled(chunk.map((hash) => getReceipt({ hash: hash as `0x${string}` })))
    for (let i = 0; i < chunk.length; i++) {
      const settled = receipts[i]
      if (!settled || settled.status !== "fulfilled") continue
      const price = settled.value.effectiveGasPrice ?? settled.value.gasPrice
      if (price === undefined) continue
      const gasUsed = settled.value.gasUsed
      result.set(chunk[i] as string, {
        gasUsed: Number(gasUsed),
        gasPrice: price.toString(),
        gasCostWei: (gasUsed * price).toString(),
      })
    }
  }
  return result
}

/**
 * Shape of a log entry returned by viem's `client.getLogs`. Pending-log fields
 * (`transactionHash`, `logIndex`, `blockNumber`) are nullable; such entries are
 * rejected since they cannot be persisted against a block.
 */
export interface IndexableLog {
  readonly address: `0x${string}`
  readonly data: `0x${string}`
  readonly topics: readonly `0x${string}`[]
  readonly transactionHash: `0x${string}` | null
  readonly logIndex: bigint | number | null
  readonly blockNumber: bigint | number | null
}

/** Normalize a viem log into the parser-friendly `RawLog`, or `null` if incomplete. */
export function toRawLog(log: IndexableLog): RawLog | null {
  if (log.transactionHash === null || log.logIndex === null || log.blockNumber === null) return null
  return {
    address: log.address,
    data: log.data,
    topics: log.topics,
    transactionHash: log.transactionHash,
    logIndex: BigInt(log.logIndex),
    blockNumber: BigInt(log.blockNumber),
  }
}

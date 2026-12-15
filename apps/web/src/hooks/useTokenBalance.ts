import { formatUnits } from "viem"
import { useAccount, useBalance, useReadContract } from "wagmi"

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const

export type TokenBalanceStatus = "ready" | "loading" | "error" | "unavailable"

export interface TokenBalance {
  status: TokenBalanceStatus
  /** Human-formatted balance; only set when status is "ready". Never fabricated. */
  formatted?: string
  /** Raw smallest-unit balance for exact comparisons; only when "ready". */
  rawValue?: bigint
  decimals?: number
  /** Re-run the underlying read; wired to the field's Retry action on error. */
  refetch?: () => void
}

/** Minimal token shape the balance read needs (structural subset of Token). */
export interface BalanceToken {
  address: string
  decimals: number
}

/**
 * Real ERC20/native balance for the connected wallet on the connected chain.
 * Wagmi v3's `useBalance` is native-only, so ERC20 tokens read `balanceOf`
 * via `useReadContract` and the zero-address native token uses `useBalance`.
 *
 * Honest states only: "unavailable" when disconnected, tokenless, or the
 * address is malformed (both queries disabled); "loading" while pending;
 * "error" when the read fails. There is deliberately no zero default — a
 * fetched zero is data, an unfetched balance is not.
 */
export function useTokenBalance(token: BalanceToken | null): TokenBalance {
  const { address, isConnected } = useAccount()
  const tokenAddress = token?.address
  const validAddress = tokenAddress !== undefined && ADDRESS_RE.test(tokenAddress)
  const isNative = validAddress && tokenAddress.toLowerCase() === ZERO_ADDRESS
  const enabled = isConnected && address !== undefined && validAddress

  const nativeBalance = useBalance({ address, query: { enabled: enabled && isNative } })
  const erc20Balance = useReadContract({
    address: validAddress && !isNative ? (tokenAddress as `0x${string}`) : undefined,
    abi: ERC20_BALANCE_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: enabled && !isNative },
  })

  if (!enabled || !token) return { status: "unavailable" }

  if (isNative) {
    if (nativeBalance.isPending || nativeBalance.isLoading) return { status: "loading" }
    if (nativeBalance.isError || !nativeBalance.data) {
      return { status: "error", refetch: () => void nativeBalance.refetch() }
    }
    const { value, decimals } = nativeBalance.data
    return {
      status: "ready",
      formatted: formatUnits(value, decimals),
      rawValue: value,
      decimals,
      refetch: () => void nativeBalance.refetch(),
    }
  }

  if (erc20Balance.isPending || erc20Balance.isLoading) return { status: "loading" }
  if (erc20Balance.isError || erc20Balance.data === undefined) {
    return { status: "error", refetch: () => void erc20Balance.refetch() }
  }
  const rawValue = erc20Balance.data
  return {
    status: "ready",
    formatted: formatUnits(rawValue, token.decimals),
    rawValue,
    decimals: token.decimals,
    refetch: () => void erc20Balance.refetch(),
  }
}

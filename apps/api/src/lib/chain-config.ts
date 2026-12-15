/**
 * Additive chain-configuration layer for the API.
 *
 * Robinhood Chain values come from viem's built-in `robinhood` /
 * `robinhoodTestnet` definitions, mirroring Robinhood's official docs
 * (accessed 2026-12-15, https://docs.robinhood.com/chain/connecting):
 * - Mainnet: chain 4663, ETH (18 decimals), public RPC
 *   https://rpc.mainnet.chain.robinhood.com (verified reachable:
 *   `eth_chainId` returned 0x1237 on 2026-12-15), explorer
 *   https://robinhoodchain.blockscout.com. Production should use Alchemy:
 *   https://robinhood-mainnet.g.alchemy.com/v2/{API_KEY} — the public
 *   endpoint is rate-limited and not recommended for production.
 * - Testnet: chain 46630, ETH, public RPC
 *   https://rpc.testnet.chain.robinhood.com (verified: eth_chainId 0xb626),
 *   explorer https://explorer.testnet.chain.robinhood.com.
 *
 * Chain gating (SIWE + session middleware) uses an allowlist:
 * `SUPPORTED_CHAIN_IDS` (comma-separated) intersected with the supported
 * chains below. When it is unset, the allowlist falls back to the single
 * configured `CHAIN_ID`, preserving the previous single-chain behavior.
 */

import { type Chain, defineChain } from "viem"
import { base, baseSepolia, mainnet, robinhood, robinhoodTestnet, sepolia } from "viem/chains"
import { parseChainId } from "./chain-id"

export const ROBINHOOD_CHAIN_ID = 4663
export const ROBINHOOD_TESTNET_CHAIN_ID = 46630

export interface ChainConfig {
  readonly id: number
  readonly name: string
  readonly nativeCurrency: {
    readonly name: string
    readonly symbol: string
    readonly decimals: number
  }
  readonly rpcUrls: readonly string[]
  readonly explorerUrl: string | null
  readonly testnet: boolean
}

const fromViemChain = (chain: Chain): ChainConfig => ({
  id: chain.id,
  name: chain.name,
  nativeCurrency: chain.nativeCurrency,
  rpcUrls: chain.rpcUrls.default.http,
  explorerUrl: chain.blockExplorers?.default.url ?? null,
  testnet: chain.testnet ?? false,
})

const VIEM_CHAINS: readonly Chain[] = [mainnet, sepolia, base, baseSepolia, robinhood, robinhoodTestnet]

export const SUPPORTED_CHAIN_CONFIGS: Readonly<Record<number, ChainConfig>> = Object.fromEntries(
  VIEM_CHAINS.map((chain) => [chain.id, fromViemChain(chain)]),
)

export const SUPPORTED_CHAIN_IDS: readonly number[] = VIEM_CHAINS.map((chain) => chain.id)

export function isSupportedChainId(chainId: number): boolean {
  return Number.isInteger(chainId) && chainId in SUPPORTED_CHAIN_CONFIGS
}

export function getChainConfig(chainId: number): ChainConfig | undefined {
  return SUPPORTED_CHAIN_CONFIGS[chainId]
}

/**
 * Parse a `SUPPORTED_CHAIN_IDS` value. Returns `null` when unset/blank
 * (caller falls back to the configured primary chain), otherwise the
 * de-duplicated ids that are known-supported chains — unknown or malformed
 * tokens are dropped so a typo cannot silently widen the allowlist.
 */
export function parseSupportedChainIds(raw: string | undefined): readonly number[] | null {
  if (raw === undefined || raw.trim().length === 0) return null
  const seen = new Set<number>()
  for (const token of raw.split(",")) {
    const chainId = parseChainId(token.trim())
    if (chainId !== null && isSupportedChainId(chainId)) seen.add(chainId)
  }
  return [...seen]
}

export interface ChainAllowlistEnv {
  readonly CHAIN_ID?: string
  readonly SUPPORTED_CHAIN_IDS?: string
}

/**
 * Resolve the chain allowlist for SIWE verification and session validation.
 * An explicit `SUPPORTED_CHAIN_IDS` wins; otherwise only the configured
 * primary `CHAIN_ID` is allowed (legacy single-chain behavior). An invalid
 * primary chain resolves to an empty allowlist — fail closed, like the
 * previous `Number(CHAIN_ID)` NaN comparison.
 */
export function resolveAllowedChainIds(env: ChainAllowlistEnv): readonly number[] {
  const parsed = parseSupportedChainIds(env.SUPPORTED_CHAIN_IDS)
  if (parsed !== null) return parsed
  const primary = parseChainId(env.CHAIN_ID)
  return primary === null ? [] : [primary]
}

export function isChainAllowed(chainId: number, allowedChainIds: readonly number[]): boolean {
  return allowedChainIds.includes(chainId)
}

export interface ChainRpcEnv extends ChainAllowlistEnv {
  readonly RPC_URL?: string
  readonly ROBINHOOD_RPC_URL?: string
  readonly ROBINHOOD_TESTNET_RPC_URL?: string
}

/**
 * Resolve the RPC URL for a chain: per-chain Robinhood overrides first, then
 * the deployment `RPC_URL` when the chain is the configured primary chain,
 * then the chain's documented default (public) RPC.
 */
export function resolveChainRpcUrl(chainId: number, env: ChainRpcEnv): string | null {
  const robinhoodOverride =
    chainId === ROBINHOOD_CHAIN_ID
      ? env.ROBINHOOD_RPC_URL
      : chainId === ROBINHOOD_TESTNET_CHAIN_ID
        ? env.ROBINHOOD_TESTNET_RPC_URL
        : undefined
  if (robinhoodOverride?.trim()) return robinhoodOverride.trim()
  if (chainId === parseChainId(env.CHAIN_ID) && env.RPC_URL?.trim()) return env.RPC_URL.trim()
  return getChainConfig(chainId)?.rpcUrls[0] ?? null
}

/** Build a viem `Chain` for read/write clients, with an optional RPC override. */
export function toViemChain(chainId: number, rpcUrl?: string): Chain {
  const known = VIEM_CHAINS.find((chain) => chain.id === chainId)
  const trimmed = rpcUrl?.trim()
  if (known) {
    if (!trimmed) return known
    const webSocket = known.rpcUrls.default.webSocket
    return defineChain({
      ...known,
      rpcUrls: {
        default: {
          http: [trimmed],
          ...(webSocket ? { webSocket } : {}),
        },
      },
    })
  }
  return defineChain({
    id: chainId,
    name: `Chain ${chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: trimmed ? [trimmed] : [] } },
  })
}

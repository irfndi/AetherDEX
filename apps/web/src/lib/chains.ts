import { defineChain } from "viem"
import type { Chain } from "wagmi/chains"
import { base, baseSepolia, mainnet, robinhood, robinhoodTestnet, sepolia } from "wagmi/chains"

/**
 * Supported EVM networks for the wagmi config.
 *
 * Robinhood Chain values are viem's built-in `robinhood` / `robinhoodTestnet`
 * definitions, which mirror Robinhood's official docs (accessed 2026-12-15):
 * - Mainnet: chain 4663, ETH (18 decimals), RPC
 *   https://rpc.mainnet.chain.robinhood.com, explorer
 *   https://robinhoodchain.blockscout.com
 *   (https://docs.robinhood.com/chain/connecting)
 * - Testnet: chain 46630, ETH, RPC https://rpc.testnet.chain.robinhood.com,
 *   explorer https://explorer.testnet.chain.robinhood.com
 *
 * The public RPCs are rate-limited and not recommended for production; the
 * docs recommend Alchemy (`https://robinhood-mainnet.g.alchemy.com/v2/{API_KEY}`).
 * Operators can point the app at a provider RPC via the env overrides below —
 * a blank or non-http(s) value falls back to the chain's default RPC.
 */
export const ROBINHOOD_CHAIN_ID = 4663
export const ROBINHOOD_TESTNET_CHAIN_ID = 46630

export interface RobinhoodRpcEnv {
  readonly VITE_ROBINHOOD_RPC_URL?: string
  readonly VITE_ROBINHOOD_TESTNET_RPC_URL?: string
}

const withRpcUrl = (chain: Chain, rpcUrl: string | undefined): Chain => {
  const trimmed = rpcUrl?.trim()
  if (!trimmed || !/^https?:\/\//.test(trimmed)) return chain
  const webSocket = chain.rpcUrls.default.webSocket
  return defineChain({
    ...chain,
    rpcUrls: {
      default: {
        http: [trimmed],
        ...(webSocket ? { webSocket } : {}),
      },
    },
  })
}

export function resolveRobinhoodChain(rpcUrl?: string): Chain {
  return withRpcUrl(robinhood, rpcUrl)
}

export function resolveRobinhoodTestnetChain(rpcUrl?: string): Chain {
  return withRpcUrl(robinhoodTestnet, rpcUrl)
}

export function buildSupportedChains(env: RobinhoodRpcEnv = {}): readonly Chain[] {
  return [
    mainnet,
    sepolia,
    base,
    baseSepolia,
    resolveRobinhoodChain(env.VITE_ROBINHOOD_RPC_URL),
    resolveRobinhoodTestnetChain(env.VITE_ROBINHOOD_TESTNET_RPC_URL),
  ]
}

export function isSupportedChainId(chainId: number): boolean {
  return buildSupportedChains().some((chain) => chain.id === chainId)
}

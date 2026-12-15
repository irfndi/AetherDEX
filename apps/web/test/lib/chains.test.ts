import { describe, expect, it } from "vitest"
import {
  buildSupportedChains,
  isSupportedChainId,
  ROBINHOOD_CHAIN_ID,
  ROBINHOOD_TESTNET_CHAIN_ID,
  resolveRobinhoodChain,
  resolveRobinhoodTestnetChain,
} from "../../src/lib/chains"

describe("supported chains (Robinhood Chain 4663 regression)", () => {
  it("includes Robinhood mainnet 4663 and testnet 46630 alongside the existing chains", () => {
    // Bug caught: wagmi configured only [mainnet, sepolia, base, baseSepolia],
    // so wallets could not switch to Robinhood Chain — the beachhead network.
    const ids = buildSupportedChains().map((chain) => chain.id)

    expect(ids).toEqual([1, 11155111, 8453, 84532, ROBINHOOD_CHAIN_ID, ROBINHOOD_TESTNET_CHAIN_ID])
    expect(ROBINHOOD_CHAIN_ID).toBe(4663)
    expect(ROBINHOOD_TESTNET_CHAIN_ID).toBe(46630)
    expect(isSupportedChainId(4663)).toBe(true)
    expect(isSupportedChainId(999999)).toBe(false)
  })

  it("uses ETH with 18 decimals as the Robinhood native currency", () => {
    // Bug caught: a wrong symbol/decimals would misprice gas and balances on 4663.
    const robinhood = resolveRobinhoodChain()

    expect(robinhood.nativeCurrency.symbol).toBe("ETH")
    expect(robinhood.nativeCurrency.decimals).toBe(18)
    expect(robinhood.testnet).toBeUndefined()
    expect(resolveRobinhoodTestnetChain().testnet).toBe(true)
  })

  it("points at the official Robinhood RPC and a parseable Blockscout explorer", () => {
    // Bug caught: an invented RPC/explorer host would send wallet traffic nowhere.
    const robinhood = resolveRobinhoodChain()

    expect(robinhood.rpcUrls.default.http[0]).toBe("https://rpc.mainnet.chain.robinhood.com")
    const explorer = new URL(robinhood.blockExplorers?.default.url ?? "")
    expect(explorer.hostname).toBe("robinhoodchain.blockscout.com")

    const testnet = resolveRobinhoodTestnetChain()
    expect(testnet.rpcUrls.default.http[0]).toBe("https://rpc.testnet.chain.robinhood.com")
    expect(new URL(testnet.blockExplorers?.default.url ?? "").hostname).toBe("explorer.testnet.chain.robinhood.com")
  })

  it("lets an operator RPC override replace the public endpoint, and ignores blank/invalid values", () => {
    // Bug caught: production on the rate-limited public RPC (or a typo'd env
    // silently breaking add-network) instead of the configured provider RPC.
    const overridden = resolveRobinhoodChain(" https://robinhood-mainnet.g.alchemy.com/v2/TESTKEY ")
    expect(overridden.rpcUrls.default.http).toEqual(["https://robinhood-mainnet.g.alchemy.com/v2/TESTKEY"])

    for (const bad of [undefined, "", "   ", "ftp://example.invalid"]) {
      expect(resolveRobinhoodChain(bad).rpcUrls.default.http[0]).toBe("https://rpc.mainnet.chain.robinhood.com")
    }
  })
})

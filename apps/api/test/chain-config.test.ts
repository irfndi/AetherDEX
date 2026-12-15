/**
 * Robinhood Chain (4663) chain-config tests.
 *
 * Bug class caught: the API had no 4663 config at all — SIWE/session gating
 * hard-compared against the single configured CHAIN_ID, so a Robinhood-wallet
 * sign-in could never be accepted, and an unknown chain could not be
 * distinguished from a merely unconfigured one.
 */

import { env } from "cloudflare:test"
import { Hono } from "hono"
import { describe, expect, it } from "vitest"
import { type AuthVariables, authMiddleware, requireAuth } from "../src/auth/middleware"
import {
  getChainConfig,
  isChainAllowed,
  isSupportedChainId,
  parseSupportedChainIds,
  ROBINHOOD_CHAIN_ID,
  ROBINHOOD_TESTNET_CHAIN_ID,
  resolveAllowedChainIds,
  resolveChainRpcUrl,
  SUPPORTED_CHAIN_IDS,
  toViemChain,
} from "../src/lib/chain-config"

describe("Robinhood Chain 4663 config", () => {
  it("exposes the official mainnet values (id, ETH/18, RPC, Blockscout explorer)", () => {
    const config = getChainConfig(ROBINHOOD_CHAIN_ID)

    expect(config?.id).toBe(4663)
    expect(config?.nativeCurrency).toMatchObject({ symbol: "ETH", decimals: 18 })
    expect(config?.rpcUrls[0]).toBe("https://rpc.mainnet.chain.robinhood.com")
    // Explorer URL must parse — an unparseable/misspelled host breaks links.
    expect(new URL(config?.explorerUrl ?? "").hostname).toBe("robinhoodchain.blockscout.com")
    expect(config?.testnet).toBe(false)
  })

  it("exposes the testnet (46630) values", () => {
    const config = getChainConfig(ROBINHOOD_TESTNET_CHAIN_ID)

    expect(config?.id).toBe(46630)
    expect(config?.rpcUrls[0]).toBe("https://rpc.testnet.chain.robinhood.com")
    expect(new URL(config?.explorerUrl ?? "").hostname).toBe("explorer.testnet.chain.robinhood.com")
    expect(config?.testnet).toBe(true)
  })

  it("keeps the pre-existing chains supported and rejects unknown ids", () => {
    // Bug caught: adding 4663 must not drop mainnet/sepolia/base/baseSepolia,
    // and an arbitrary id (4660 was previously mislabeled Robinhood in a
    // perf fixture) must not pass as supported.
    expect(SUPPORTED_CHAIN_IDS).toEqual([1, 11155111, 8453, 84532, 4663, 46630])
    for (const id of SUPPORTED_CHAIN_IDS) expect(isSupportedChainId(id)).toBe(true)
    expect(isSupportedChainId(4660)).toBe(false)
    expect(isSupportedChainId(999999)).toBe(false)
    expect(isSupportedChainId(1.5)).toBe(false)
  })
})

describe("chain allowlist resolution", () => {
  it("falls back to the single configured CHAIN_ID when SUPPORTED_CHAIN_IDS is unset", () => {
    // Legacy behavior: a Sepolia deployment must not suddenly accept every chain.
    expect(resolveAllowedChainIds({ CHAIN_ID: "11155111" })).toEqual([11155111])
    expect(resolveAllowedChainIds({ CHAIN_ID: "4663" })).toEqual([4663])
  })

  it("fails closed (empty allowlist) when CHAIN_ID is missing/invalid and no allowlist is set", () => {
    expect(resolveAllowedChainIds({})).toEqual([])
    expect(resolveAllowedChainIds({ CHAIN_ID: "abc" })).toEqual([])
  })

  it("accepts 4663 from SUPPORTED_CHAIN_IDS and drops unknown/malformed/duplicate tokens", () => {
    // Bug caught: a typo'd or unknown id in the env must not widen the gate —
    // only known-supported chains (incl. 4663) survive parsing.
    expect(parseSupportedChainIds("4663, 999999,4663,abc,46630")).toEqual([4663, 46630])
    const allowed = resolveAllowedChainIds({ CHAIN_ID: "11155111", SUPPORTED_CHAIN_IDS: "11155111,4663" })
    expect(isChainAllowed(4663, allowed)).toBe(true)
    expect(isChainAllowed(999999, allowed)).toBe(false)
    expect(isChainAllowed(8453, allowed)).toBe(false)
  })

  it("treats a blank SUPPORTED_CHAIN_IDS as unset", () => {
    expect(parseSupportedChainIds("  ")).toBeNull()
    expect(resolveAllowedChainIds({ CHAIN_ID: "8453", SUPPORTED_CHAIN_IDS: "" })).toEqual([8453])
  })
})

describe("chain RPC resolution", () => {
  it("prefers the per-chain Robinhood override, then the primary RPC_URL, then the documented default", () => {
    expect(resolveChainRpcUrl(4663, { ROBINHOOD_RPC_URL: "https://robinhood-mainnet.g.alchemy.com/v2/K" })).toBe(
      "https://robinhood-mainnet.g.alchemy.com/v2/K",
    )
    expect(resolveChainRpcUrl(4663, {})).toBe("https://rpc.mainnet.chain.robinhood.com")
    expect(resolveChainRpcUrl(46630, {})).toBe("https://rpc.testnet.chain.robinhood.com")
    // RPC_URL is the primary chain's endpoint only — it must not be used for 4663
    // when the deployment's primary chain is Sepolia.
    expect(resolveChainRpcUrl(4663, { CHAIN_ID: "11155111", RPC_URL: "https://sepolia.example" })).toBe(
      "https://rpc.mainnet.chain.robinhood.com",
    )
    expect(resolveChainRpcUrl(11155111, { CHAIN_ID: "11155111", RPC_URL: "https://sepolia.example" })).toBe(
      "https://sepolia.example",
    )
    expect(resolveChainRpcUrl(999999, {})).toBeNull()
  })

  it("builds a viem chain for 4663 with the resolved RPC (keeper/read clients)", () => {
    const chain = toViemChain(4663, "https://robinhood-mainnet.g.alchemy.com/v2/K")

    expect(chain.id).toBe(4663)
    expect(chain.nativeCurrency.symbol).toBe("ETH")
    expect(chain.rpcUrls.default.http).toEqual(["https://robinhood-mainnet.g.alchemy.com/v2/K"])
    expect(toViemChain(4663).rpcUrls.default.http[0]).toBe("https://rpc.mainnet.chain.robinhood.com")
  })
})

describe("session middleware chain gating (integration)", () => {
  const makeApp = (envVars: Record<string, string>) => {
    const app = new Hono<{ Variables: AuthVariables }>()
    app.use("*", authMiddleware)
    app.get("/me", requireAuth, (c) => c.json({ chainId: c.get("session")?.chainId ?? null }))
    return { app, testEnv: { CACHE: env.CACHE, CHAIN_ID: "11155111", ...envVars } }
  }

  const putSession = async (token: string, chainId: number) =>
    env.CACHE.put(
      `session:${token}`,
      JSON.stringify({
        userAddress: "0x1111111111111111111111111111111111111111",
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        chainId,
      }),
    )

  it("accepts a Robinhood (4663) session when 4663 is allowlisted despite CHAIN_ID=11155111", async () => {
    // Bug caught: middleware compared session.chainId !== CHAIN_ID, deleting
    // every 4663 session on a Sepolia-primary deployment.
    await putSession("rh-session-ok", 4663)
    const { app, testEnv } = makeApp({ SUPPORTED_CHAIN_IDS: "11155111,4663" })

    const res = await app.request("/me", { headers: { Authorization: "Bearer rh-session-ok" } }, testEnv)

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ chainId: 4663 })
    await env.CACHE.delete("session:rh-session-ok")
  })

  it("rejects a session on an unknown chain (999999) even with an allowlist set", async () => {
    await putSession("unknown-chain-session", 999999)
    const { app, testEnv } = makeApp({ SUPPORTED_CHAIN_IDS: "11155111,4663" })

    const res = await app.request("/me", { headers: { Authorization: "Bearer unknown-chain-session" } }, testEnv)

    expect(res.status).toBe(401)
    await env.CACHE.delete("session:unknown-chain-session")
  })

  it("keeps legacy single-chain gating when SUPPORTED_CHAIN_IDS is unset", async () => {
    await putSession("rh-session-legacy", 4663)
    const { app, testEnv } = makeApp({})

    const res = await app.request("/me", { headers: { Authorization: "Bearer rh-session-legacy" } }, testEnv)

    expect(res.status).toBe(401)
    await env.CACHE.delete("session:rh-session-legacy")
  })
})

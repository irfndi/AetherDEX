import { env } from "cloudflare:test"
import { Effect } from "effect"
import { SiweMessage } from "siwe"
import { describe, expect, it } from "vitest"
import { verifyAndCreateSession } from "../src/auth/siwe"
import { KVCacheService } from "../src/services/kv"

const config = {
  domain: "aetherdex.io",
  uri: "https://aetherdex.io",
  chainId: 11155111,
}

const makeMessage = (overrides: Partial<{ domain: string; uri: string; chainId: number; issuedAt: string }>) =>
  new SiweMessage({
    domain: overrides.domain ?? config.domain,
    address: "0x1111111111111111111111111111111111111111",
    statement: "Sign in to AetherDEX.",
    uri: overrides.uri ?? config.uri,
    version: "1",
    chainId: overrides.chainId ?? config.chainId,
    nonce: "1234567890",
    issuedAt: overrides.issuedAt ?? new Date().toISOString(),
  }).prepareMessage()

describe("SIWE verification binding", () => {
  it("rejects a message from another domain before signature verification", async () => {
    await env.CACHE.put(
      "siwe-nonce:1234567890",
      JSON.stringify({ nonce: "1234567890", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }),
    )

    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ domain: "attacker.example" }), signature: "0x" },
        config,
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).toBe("SIWE domain or URI mismatch")
  })

  it("rejects a message for another chain before signature verification", async () => {
    await env.CACHE.put(
      "siwe-nonce:1234567890",
      JSON.stringify({ nonce: "1234567890", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }),
    )

    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ chainId: 1 }), signature: "0x" },
        config,
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).toBe("SIWE chain mismatch")
  })

  it("accepts Robinhood Chain 4663 when it is in the allowed chain ids (fails later at signature, not chain)", async () => {
    // Bug caught: SIWE hard-compared chainId === CHAIN_ID, so a wallet on
    // Robinhood Chain (4663) could never sign in on a Sepolia-primary API.
    // With 4663 allowlisted, verification must get past the chain gate and
    // fail only on the (deliberately bogus) signature below.
    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ chainId: 4663 }), signature: "0x" },
        { ...config, allowedChainIds: [11155111, 4663] },
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).not.toBe("SIWE chain mismatch")
    expect(String((error as Error).message)).toMatch(/signature/i)
  })

  it("rejects an unknown chain (999999) even when Robinhood 4663 is allowlisted", async () => {
    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ chainId: 999999 }), signature: "0x" },
        { ...config, allowedChainIds: [11155111, 4663] },
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).toBe("SIWE chain mismatch")
  })

  it("rejects a message with an old issued-at time", async () => {
    await env.CACHE.put(
      "siwe-nonce:1234567890",
      JSON.stringify({ nonce: "1234567890", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }),
    )

    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ issuedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() }), signature: "0x" },
        config,
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).toBe("SIWE issued-at time is invalid")
  })

  it("rejects a message with an unexpected URI before signature verification", async () => {
    await env.CACHE.put(
      "siwe-nonce:1234567890",
      JSON.stringify({ nonce: "1234567890", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }),
    )

    const error = await Effect.runPromise(
      verifyAndCreateSession(
        env.SIWE_NONCE,
        env.CACHE,
        { message: makeMessage({ uri: "https://attacker.example" }), signature: "0x" },
        config,
      ).pipe(Effect.provide(KVCacheService.layer), Effect.flip),
    )

    expect(String((error as Error).message)).toBe("SIWE domain or URI mismatch")
  })
})

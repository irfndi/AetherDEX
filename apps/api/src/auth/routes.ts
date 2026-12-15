import { Effect } from "effect"
import { Hono } from "hono"
import { resolveAllowedChainIds } from "../lib/chain-config"
import { runEffect } from "../lib/effect-bridge"
import { rateLimit } from "../middleware/rate-limit"
import { KVCacheService } from "../services/kv"
import { type AuthVariables, authMiddleware, requireAuth } from "./middleware"
import { deleteSession, issueNonce, VerificationError, verifyAndCreateSession } from "./siwe"

type AuthBindings = Env & {
  SIWE_NONCE: DurableObjectNamespace
  SIWE_DOMAIN: string
  SIWE_URI: string
  SUPPORTED_CHAIN_IDS?: string
}

const auth = new Hono<{ Bindings: AuthBindings; Variables: AuthVariables }>()

auth.use("*", authMiddleware)

// Unauthenticated + DO-spawning: throttle to bound per-IP instance growth.
auth.post("/nonce", rateLimit(), async (c) => {
  const result = await runEffect(issueNonce(c.env.SIWE_NONCE)).catch((err) => ({
    error: String(err),
  }))

  if ("error" in result) {
    return c.json({ error: result.error }, 500)
  }

  return c.json(result)
})

auth.post("/verify", rateLimit(), async (c) => {
  let body: { message?: string; signature?: string }
  try {
    body = await c.req.json<{ message?: string; signature?: string }>()
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400)
  }
  if (!body.message || !body.signature) {
    return c.json({ error: "message and signature are required" }, 400)
  }

  const kv = (c.env as { CACHE: KVNamespace }).CACHE

  const result = await runEffect(
    verifyAndCreateSession(
      c.env.SIWE_NONCE,
      kv,
      { message: body.message, signature: body.signature },
      {
        domain: c.env.SIWE_DOMAIN,
        uri: c.env.SIWE_URI,
        chainId: Number(c.env.CHAIN_ID),
        allowedChainIds: resolveAllowedChainIds(c.env),
      },
    ).pipe(Effect.provide(KVCacheService.layer)),
  ).catch((err) => ({ error: err }))

  if ("error" in result) {
    if (result.error instanceof VerificationError) {
      return c.json({ error: "Authentication failed" }, 401)
    }
    // Server-side failure (KV/DO/parse) — log the cause, never leak internals.
    console.error("SIWE verify server error:", result.error)
    return c.json({ error: "Internal server error" }, 500)
  }

  return c.json({
    token: result.token,
    userAddress: result.userAddress,
    expiresAt: result.expiresAt,
  })
})

auth.get("/me", requireAuth, async (c) => {
  return c.json({ session: c.get("session") })
})

auth.post("/logout", requireAuth, async (c) => {
  const token = c.get("sessionToken")
  if (token) {
    const kv = (c.env as { CACHE: KVNamespace }).CACHE
    await runEffect(deleteSession(kv, token).pipe(Effect.provide(KVCacheService.layer)))
  }
  return c.json({ ok: true })
})

export { auth }

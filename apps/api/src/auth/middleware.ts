/**
 * AetherDEX Hono auth middleware
 *
 * 1. authMiddleware — extracts Bearer token from Authorization header,
 *    loads session from KV (via KVCacheService), attaches to context.
 *    Non-destructive: routes without auth still work (session will be undefined).
 *
 * 2. requireAuth — guard middleware that returns 401 if no valid session.
 *    Use after authMiddleware to protect specific routes.
 */

import { Effect, Option } from "effect"
import type { Context, Next } from "hono"
import { isChainAllowed, resolveAllowedChainIds } from "../lib/chain-config"
import { runEffect } from "../lib/effect-bridge"
import { KVCacheService, sessionKey } from "../services/kv"
import { type AuthSession, deleteSession } from "./siwe"

export type AuthVariables = {
  session?: AuthSession
  sessionToken?: string
}

/**
 * Extracts Bearer token → loads session from KV → attaches to c.var.
 * Runs on every request; non-authenticated requests pass through.
 */
export async function authMiddleware(
  c: Context<{ Variables: AuthVariables }>,
  next: Next,
): Promise<Response | undefined> {
  const authHeader = c.req.header("Authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    await next()
    return
  }

  const token = authHeader.slice("Bearer ".length)
  if (!token) {
    await next()
    return
  }

  const kv = (c.env as { CACHE: KVNamespace }).CACHE
  const allowedChainIds = resolveAllowedChainIds(c.env as { CHAIN_ID?: string; SUPPORTED_CHAIN_IDS?: string })
  const deleteSessionBestEffort = () =>
    runEffect(
      deleteSession(kv, token).pipe(
        Effect.catch(() => Effect.void),
        Effect.provide(KVCacheService.layer),
      ),
    )

  // A KV outage fails the Effect (KVError) and propagates like the previous
  // raw `kv.get` rejection did. getSession resolves missing AND corrupt
  // entries to null; a raw existence check distinguishes them so a poison
  // (unparseable) entry is still deleted and cannot wedge the bearer token.
  const loaded = await runEffect(
    Effect.gen(function* () {
      const svc = yield* KVCacheService
      const session = yield* svc.getSession(kv, token)
      if (Option.isSome(session)) return { session: session.value, corrupt: false }
      const raw = yield* svc.getRaw(kv, sessionKey(token))
      return { session: null, corrupt: Option.isSome(raw) }
    }).pipe(Effect.provide(KVCacheService.layer)),
  )
  const { session } = loaded
  if (!session) {
    if (loaded.corrupt) await deleteSessionBestEffort()
    await next()
    return
  }

  if (
    typeof session.userAddress !== "string" ||
    !/^0x[a-fA-F0-9]{40}$/.test(session.userAddress) ||
    !Number.isFinite(session.issuedAt) ||
    !Number.isFinite(session.expiresAt) ||
    session.issuedAt > Date.now() + 5 * 60 * 1000 ||
    session.expiresAt <= session.issuedAt ||
    session.expiresAt <= Date.now() ||
    session.chainId === undefined ||
    !isChainAllowed(session.chainId, allowedChainIds)
  ) {
    // Best-effort cleanup — a failed delete must not fail the request.
    await deleteSessionBestEffort()
    await next()
    return
  }

  c.set("session", session)
  c.set("sessionToken", token)

  await next()
  return
}

/**
 * Guard: returns 401 if no authenticated session is attached.
 * Mount after authMiddleware on routes that require authentication.
 */
export async function requireAuth(c: Context<{ Variables: AuthVariables }>, next: Next): Promise<Response> {
  const session = c.get("session")
  if (!session) {
    return c.json({ error: "Authentication required" }, 401)
  }
  await next()
  return c.res
}

/**
 * Fail-closed HTTP boundary for runtime invariants.
 *
 * Mount on money-path routers (swap / liquidity / tp-sl) AFTER their other
 * middleware, e.g.:
 *   router.post("/build", rateLimit(), invariantGuard(), handler)
 *
 * An `InvariantViolationError` thrown downstream has already been logged at
 * the assertion site (`event:"invariant_violation"`); this guard logs the
 * request-scoped consequence (`event:"invariant_blocked_request"`) and
 * returns the same generic 500 body as the app-level error handler — the
 * invariant name/details never reach the client. Non-invariant errors are
 * rethrown untouched so existing error handling keeps owning them.
 *
 * Additive helper: wiring into src/index.ts / route modules is a documented
 * follow-up (docs/runbooks/logging-tracing-conventions.md), not done here.
 */

import type { Context, Next } from "hono"
import { InvariantViolationError } from "../observability/invariants"
import { logEvent } from "../observability/structured-log"

export type InvariantGuardMiddleware = (c: Context, next: Next) => Promise<Response | undefined>

function blockedResponse(c: Context, error: InvariantViolationError): Response {
  logEvent("error", "invariant_blocked_request", {
    invariant: error.invariant,
    violations: error.violations.join(","),
    method: c.req.method,
    path: c.req.path,
  })
  // Assign explicitly: Hono's compose discards a middleware's returned
  // response once the context is finalized (the error handler has already
  // produced the default 500 by the time `c.error` is visible here).
  c.res = c.json({ error: "Internal server error" }, 500)
  return c.res
}

export function invariantGuard(): InvariantGuardMiddleware {
  return async (c, next) => {
    try {
      await next()
    } catch (error) {
      if (error instanceof InvariantViolationError) return blockedResponse(c, error)
      throw error
    }
    // Hono's compose routes a thrown handler error to onError inside
    // dispatch, so `next()` resolves instead of rejecting; the caught
    // error is exposed as `c.error`. Check it, or the default error
    // response (plain text) would leak past this guard.
    if (c.error instanceof InvariantViolationError) return blockedResponse(c, c.error)
    return undefined
  }
}

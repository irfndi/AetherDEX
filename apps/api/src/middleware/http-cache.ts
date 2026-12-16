/**
 * BR: Cache-Control + ETag policy for GET JSON responses.
 *
 * This middleware sees the identity body (app-level compression was removed —
 * see src/index.ts: the runtime's automatic `encodeBody` negotiates the wire
 * encoding at serialization, outside the Worker), hashes it for a strong
 * ETag, and short-circuits matching If-None-Match requests with a bodyless
 * 304. The strong ETag always identifies the identity representation, so it
 * is emitted unchanged regardless of the encoding the runtime later picks;
 * matching stays weak-insensitive so legacy weak-form tags (emitted by the
 * old app-level `compress` before its removal) still revalidate.
 *
 * Policies (first match wins; anything unmatched gets no cache headers):
 *   tokens list/detail  public, short browser TTL + long shared TTL (the
 *                       upstream canonical list is KV-cached for 6h already)
 *   pools list/detail   public, s-maxage 30s/15s — data moves, but polling
 *                       clients revalidate for free via ETag 304s
 *   quote/v3-quote/price-guard  no-store (time-sensitive, single-shot)
 *   positions + tp-sl reads     private, no-cache + ETag (per-user/pool
 *                       polling pays 0 bytes when nothing changed)
 */

import type { Context, Next } from "hono"

export interface CachePolicy {
  readonly cacheControl: string
  readonly etag: boolean
}

const RULES: readonly { readonly pattern: RegExp; readonly policy: CachePolicy }[] = [
  {
    pattern: /^\/api\/v1\/tokens(\/|$)/,
    policy: { cacheControl: "public, max-age=60, s-maxage=3600, stale-while-revalidate=86400", etag: true },
  },
  {
    pattern: /^\/api\/v1\/pools$/,
    policy: { cacheControl: "public, max-age=0, s-maxage=30, stale-while-revalidate=120", etag: true },
  },
  {
    pattern: /^\/api\/v1\/pools\/[^/]+$/,
    policy: { cacheControl: "public, max-age=0, s-maxage=15, stale-while-revalidate=60", etag: true },
  },
  {
    pattern: /^\/api\/v1\/(quote|v3\/quote|price-guard)$/,
    policy: { cacheControl: "no-store", etag: false },
  },
  {
    pattern: /^\/api\/v1\/users\/[^/]+\/positions$/,
    policy: { cacheControl: "private, no-cache", etag: true },
  },
  {
    pattern: /^\/api\/v1\/tp-sl\/(users\/[^/]+|pools\/[^/]+|triggerable\/[^/]+|orders\/[^/]+)$/,
    policy: { cacheControl: "private, no-cache", etag: true },
  },
]

export function cachePolicyForPath(path: string): CachePolicy | null {
  for (const rule of RULES) {
    if (rule.pattern.test(path)) return rule.policy
  }
  return null
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

const stripWeak = (tag: string): string => (tag.startsWith("W/") ? tag.slice(2) : tag)

function ifNoneMatchMatches(header: string | undefined, strongEtag: string): boolean {
  if (!header) return false
  return header
    .split(",")
    .map((t) => t.trim())
    .some((t) => t === "*" || stripWeak(t) === strongEtag)
}

const varyAcceptEncodingRegExp = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i

/** The wire encoding varies by Accept-Encoding (runtime-negotiated), so caches must key on it. */
function addVaryAcceptEncoding(headers: Headers): void {
  const vary = headers.get("Vary")
  if (vary === "*") return
  if (!vary) headers.set("Vary", "Accept-Encoding")
  else if (!varyAcceptEncodingRegExp.test(vary)) headers.set("Vary", `${vary}, Accept-Encoding`)
}

export function httpCache() {
  return async (c: Context, next: Next): Promise<Response | undefined> => {
    await next()
    if (c.req.method !== "GET") return

    const policy = cachePolicyForPath(c.req.path)
    if (!policy) return

    const res = c.res
    if (res.status !== 200 || !res.body) return
    if (!res.headers.has("Cache-Control")) res.headers.set("Cache-Control", policy.cacheControl)
    addVaryAcceptEncoding(res.headers)
    if (!policy.etag) return

    let strongEtag: string
    try {
      const bytes = await res.clone().arrayBuffer()
      strongEtag = `"${await sha256Hex(bytes)}"`
    } catch {
      return // hashing must never break a response
    }

    if (ifNoneMatchMatches(c.req.header("If-None-Match"), strongEtag)) {
      const headers = new Headers()
      headers.set("ETag", strongEtag)
      const cacheControl = res.headers.get("Cache-Control")
      if (cacheControl) headers.set("Cache-Control", cacheControl)
      headers.set("Vary", "Accept-Encoding")
      // Assign c.res (returning a bare Response is ignored by Hono compose when
      // the handler already finalized the context).
      c.res = new Response(null, { status: 304, headers })
      return c.res
    }

    res.headers.set("ETag", strongEtag)
    return
  }
}

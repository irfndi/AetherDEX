/**
 * AetherDEX API — Cloudflare Workers entry point
 *
 * Stack: Hono (routing) + Effect TS (business logic)
 * Storage: D1 (hot), R2 (history), KV (cache), DO (stateful), Queues (jobs)
 */

import { Effect } from "effect"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { logger } from "hono/logger"
import { secureHeaders } from "hono/secure-headers"
import { type AuthVariables, authMiddleware } from "./auth/middleware"
import { auth } from "./auth/routes"
import { pruneStalePriceCache } from "./db/prune"
import { AtomicCounterDO, OrderBookDO, SiweNonceDO, VolumeAlertHubDO, WebSocketHubDO } from "./durable-objects"
import { runEffect } from "./lib/effect-bridge"
import { circuitBreaker } from "./middleware/circuit-breaker"
import { httpCache } from "./middleware/http-cache"
import { invariantGuard } from "./middleware/invariant-guard"
import { rateLimit } from "./middleware/rate-limit"
import { liquidity } from "./routes/liquidity"
import { pools } from "./routes/pools"
import { positions } from "./routes/positions"
import { priceGuard } from "./routes/price-guard"
import { swap } from "./routes/swap"
import { tokens } from "./routes/tokens"
import { tpSl } from "./routes/tp-sl"
import { v3Quote } from "./routes/v3-quote"
import { handleScheduled } from "./workers/cron-handler"
import { processQueueBatch, type QueueMessage } from "./workers/queue-handler"

type Bindings = {
  DB: D1Database
  CACHE: KVNamespace
  STORAGE: R2Bucket
  ORDER_BOOK: DurableObjectNamespace
  WEBSOCKET_HUB: DurableObjectNamespace
  SIWE_NONCE: DurableObjectNamespace
  VOLUME_ALERT_HUB: DurableObjectNamespace
  COUNTER: DurableObjectNamespace
  PRICE_QUEUE: Queue
  SETTLE_QUEUE: Queue
  KEEPER_QUEUE: Queue
  CHAIN_ID: string
  ENVIRONMENT: string
  CORS_ORIGINS?: string
  // Cron/indexer chain config — optional; absent values keep ticks as no-ops.
  RPC_URL?: string
  V3_POSITION_MANAGER_ADDRESS?: string
  V3_POSITION_MANAGER_DEPLOYMENT_BLOCK?: string
  V3_INDEXED_POOL_ADDRESSES?: string
  V4_POOL_MANAGER_ADDRESS?: string
  INDEXER_ENABLED?: string
  INDEXER_BATCH_SIZE?: string
  // Phase 4 (#314) deployment config — contract addresses filled from the Deploy.s.sol summary.
  // AETHER_HOOK_ADDRESS + RPC_URL drive the keeper's on-chain TWAP reads in workers/queue-handler.ts
  // (TP/SL gating); empty/absent values keep the on-chain TWAP read disabled with a safe fallback.
  // TREASURY_ADDRESS / V3_EXECUTOR_ADDRESS are deployment records (fee accrues on-chain; the API
  // never signs from the treasury).
  AETHER_HOOK_ADDRESS?: string
  V3_EXECUTOR_ADDRESS?: string
  TREASURY_ADDRESS?: string
  // Phase 2/3 keeper relayer — secrets (KEEPER_PRIVATE_KEY, KEEPER_RPC_URL) via
  // `wrangler secret put`; non-secret knobs default to evaluation-only in
  // src/lib/keeper-signer.ts.
  TPSL_ADDRESS?: string
  AETHER_TPSL_ADDRESS?: string
  KEEPER_RPC_URL?: string
  KEEPER_MAX_GAS_PRICE_GWEI?: string
  KEEPER_MIN_BALANCE_ETH?: string
  KEEPER_ALLOW_PUBLIC_SUBMISSION?: string
  KEEPER_PRIVATE_KEY?: string
  // Phase-3 API safety knobs — optional; safe defaults live in src/lib/safety-config.ts.
  RATE_LIMIT_MAX?: string
  RATE_LIMIT_WINDOW_SECONDS?: string
  CIRCUIT_FAILURE_THRESHOLD?: string
  CIRCUIT_COOLDOWN_SECONDS?: string
  HIGH_VALUE_USD_THRESHOLD?: string
  MEV_PROTECTION_MODE?: string
  MEV_MAX_SLIPPAGE_BPS?: string
  PRIVATE_TX_RELAY_URL?: string
  // Phase-3 volume-spike alerts — optional; safe defaults live in src/services/volume-alerts.service.ts.
  // Telegram stays off until TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID secrets are set.
  VOLUME_ALERT_WINDOW_SECONDS?: string
  VOLUME_ALERT_THRESHOLD_USD?: string
  VOLUME_ALERT_COOLDOWN_SECONDS?: string
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_CHAT_ID?: string
}

// Export the app for entry-point tests (stubbed bindings via app.request);
// the worker export below is what Cloudflare actually runs.
export const app = new Hono<{ Bindings: Bindings; Variables: AuthVariables }>()

// Middleware — BR wire-size reduction (docs/br-api.md): ETag/Cache-Control via
// httpCache, and deliberately NO app-level compression middleware. workerd's
// default Response `encodeBody: "automatic"` already negotiates gzip/brotli
// at serialization and labels Content-Encoding. The previous hono `compress`
// pre-gzipped the body with CompressionStream but built its Response without
// `encodeBody: "manual"`, so the runtime encoded the already-gzipped body a
// second time: wire responses were gzip-twice under a single Content-Encoding
// header and browser fetch() could not parse the JSON on the real stack
// (in-process app.fetch unit tests never cross HTTP serialization, so they
// stayed green). Regression guard: scripts/check-content-encoding.ts against
// a real `wrangler dev` stack.
//
// Security headers sit OUTSIDE httpCache: hono secureHeaders stamps ctx.res
// after next(), so it must wrap httpCache — whose 304 is built from a fresh
// Headers object and would silently discard headers set inside it. Outermost
// also covers short-circuits (CORS preflight, rate-limit 429, circuit 503),
// notFound, and onError responses.
app.use(
  "*",
  secureHeaders({
    // JSON-only API: no document is ever rendered from these responses.
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'none'"],
      objectSrc: ["'none'"],
    },
    strictTransportSecurity: "max-age=31536000; includeSubDomains",
    xFrameOptions: "DENY",
    referrerPolicy: "no-referrer",
    permissionsPolicy: {
      camera: false,
      microphone: false,
      geolocation: false,
      payment: false,
      usb: false,
      browsingTopics: false,
    },
  }),
)
app.use("*", httpCache())
app.use("*", logger())
app.use(
  "*",
  cors({
    origin: (origin, c) => {
      // localhost is a dev-only origin: production must not inherit it when
      // CORS_ORIGINS is unset (staging/production set it explicitly in wrangler.jsonc).
      const fallback =
        c.env.ENVIRONMENT === "production" ? "https://aetherdex.io" : "http://localhost:3000,https://aetherdex.io"
      const allowedOrigins = (c.env.CORS_ORIGINS ?? fallback)
        .split(",")
        .map((value: string) => value.trim())
        .filter((value: string) => value.length > 0)
      return allowedOrigins.includes(origin) ? origin : ""
    },
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
)
app.use("/api/v1/*", authMiddleware)

// Fail-closed invariant boundary for every API route (money paths included):
// an InvariantViolationError escaping a handler is logged request-scoped and
// answered with the generic 500 body — invariant detail never reaches clients.
app.use("/api/v1/*", invariantGuard())

// TP/SL writes were requireAuth-only while every other money write carries
// rateLimit + circuitBreaker (swap build/record, positions writes; auth
// nonce/verify carry rateLimit). POST /tp-sl/orders additionally performs
// on-chain RPC verification per request, so order spam from any free SIWE
// session was an RPC amplification path. Guard writes only: public GET reads stay
// unthrottled by design (polling + httpCache ETag), matching the rate-limit
// middleware contract. Mounted here — after authMiddleware — so wallet
// sessions bucket by address, not IP. The limiter counts in the
// atomic-counter DO when COUNTER is bound (exact under concurrency).
type SafetyMiddleware = ReturnType<typeof rateLimit>
const writeOnly =
  (middleware: SafetyMiddleware): SafetyMiddleware =>
  async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") {
      await next()
      return
    }
    return middleware(c, next)
  }
// One wildcard registration: "/orders/*" also matches bare "/orders" in
// Hono, so a separate exact-path mount would double-consume the window.
app.use("/api/v1/tp-sl/orders/*", writeOnly(rateLimit()))
app.use("/api/v1/tp-sl/orders/*", writeOnly(circuitBreaker({ name: "tp-sl" })))

// Structured error logging for observability
app.use("*", async (c, next) => {
  const start = Date.now()
  const path = c.req.path
  const method = c.req.method

  let status = 500
  try {
    await next()
    status = c.res.status
  } finally {
    // finally: also emit the request line for 500s whose handler threw — the
    // error is rethrown below for app.onError to respond with the generic 500.
    const duration = Date.now() - start

    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        method,
        path,
        status,
        durationMs: duration,
        env: c.env.ENVIRONMENT,
      }),
    )
  }
})

interface HealthCheck {
  healthy: boolean
  latencyMs: number
}

/** One dependency probe as an Effect: resolves unhealthy instead of failing. */
const probe = (run: () => Promise<unknown>): Effect.Effect<HealthCheck, never> =>
  Effect.gen(function* () {
    const start = Date.now()
    const latencyMs = () => Date.now() - start
    return yield* Effect.tryPromise({ try: run, catch: (cause) => cause }).pipe(
      Effect.map(() => ({ healthy: true, latencyMs: latencyMs() })),
      Effect.catch(() => Effect.succeed({ healthy: false, latencyMs: latencyMs() })),
    )
  })

// Health check with deep dependency probes
app.get("/health", async (c) => {
  // Independent probes: run concurrently so health latency is max(), not sum().
  const checks = await runEffect(
    Effect.all(
      {
        d1: probe(async () => {
          await c.env.DB.prepare("SELECT 1").first()
        }),
        kv: probe(async () => {
          await c.env.CACHE.get("health-check-probe")
        }),
        r2: probe(async () => {
          await c.env.STORAGE.list({ limit: 1 })
        }),
      },
      { concurrency: "unbounded" },
    ),
  )
  const allHealthy = Object.values(checks).every((check) => check.healthy)
  return c.json(
    {
      status: allHealthy ? "ok" : "degraded",
      timestamp: Date.now(),
      environment: c.env.ENVIRONMENT,
      chainId: c.env.CHAIN_ID,
      checks,
    },
    allHealthy ? 200 : 503,
  )
})

// ─── WebSocket upgrade routes (Phase-0 G1) ──────────────────────────────────
// Transport plumbing only: upgrades are routed to the Durable Objects, which
// own the WebSocket lifecycle (hibernation API, fan-out, snapshots).
//
//   /ws/prices/:tokenAddress  → WebSocketHubDO  (live price fan-out; a single
//                               hub instance serves all price subscriptions,
//                               matching PriceTicker/useWebSocket on the web)
//   /ws/orderbook/:poolId     → OrderBookDO     (one instance per pool id)

app.get("/ws/prices/:tokenAddress", async (c) => {
  const id = c.env.WEBSOCKET_HUB.idFromName("price-hub")
  return c.env.WEBSOCKET_HUB.get(id).fetch(c.req.raw)
})

app.get("/ws/orderbook/:poolId", async (c) => {
  const poolId = c.req.param("poolId")
  if (!/^0x[a-fA-F0-9]{64}$/.test(poolId)) {
    return c.json({ error: "Invalid poolId (must be 0x + 64 hex chars)" }, 400)
  }
  // Canonicalize BEFORE selecting the DO / forwarding the key: the same bytes32
  // pool spelled in different casings must map to ONE order book + snapshot key.
  const canonicalPoolId = poolId.toLowerCase()
  const url = new URL(c.req.url)
  url.searchParams.set("poolId", canonicalPoolId)
  const id = c.env.ORDER_BOOK.idFromName(canonicalPoolId)
  return c.env.ORDER_BOOK.get(id).fetch(
    new Request(url.toString(), { method: c.req.method, headers: c.req.raw.headers }),
  )
})

//   /ws/alerts               → VolumeAlertHubDO  (all volume-spike alerts)
//   /ws/alerts/:poolId       → VolumeAlertHubDO  (one pool; filter carried as ?poolId=)
// A single hub instance ("volume-alerts") fans cron-emitted alerts out to every
// subscriber; the per-pool route forwards a canonical lower-cased pool filter.

app.get("/ws/alerts", async (c) => {
  const id = c.env.VOLUME_ALERT_HUB.idFromName("volume-alerts")
  return c.env.VOLUME_ALERT_HUB.get(id).fetch(c.req.raw)
})

app.get("/ws/alerts/:poolId", async (c) => {
  const poolId = c.req.param("poolId")
  if (!/^0x[a-fA-F0-9]{64}$/.test(poolId)) {
    return c.json({ error: "Invalid poolId (must be 0x + 64 hex chars)" }, 400)
  }
  const canonicalPoolId = poolId.toLowerCase()
  const url = new URL(c.req.url)
  url.searchParams.set("poolId", canonicalPoolId)
  const id = c.env.VOLUME_ALERT_HUB.idFromName("volume-alerts")
  return c.env.VOLUME_ALERT_HUB.get(id).fetch(
    new Request(url.toString(), { method: c.req.method, headers: c.req.raw.headers }),
  )
})

app.route("/api/v1/auth", auth)

app.route("/api/v1", swap)
app.route("/api/v1/liquidity", liquidity)
app.route("/api/v1/pools", pools)
app.route("/api/v1/tokens", tokens)
app.route("/api/v1", positions)
app.route("/api/v1", priceGuard)
app.route("/api/v1/tp-sl", tpSl)
app.route("/api/v1", v3Quote)
app.get("/api/v1/ping", (c) => c.json({ pong: true }))

// 404
app.notFound((c) => c.json({ error: "Not found", path: c.req.path }, 404))

// Error handler — don't leak internal error details to clients
app.onError((err, c) => {
  console.error("API error:", err)
  return c.json({ error: "Internal server error" }, 500)
})

// ─── Durable Object classes — imported from dedicated modules ─────────────────

export { AtomicCounterDO, OrderBookDO, SiweNonceDO, VolumeAlertHubDO, WebSocketHubDO }

// ─── Worker entry — combined Hono + DOs + Queue + Cron ────────────────────────

const worker = {
  fetch: app.fetch,

  async queue(batch: MessageBatch<QueueMessage>, env: Bindings) {
    await processQueueBatch(batch as MessageBatch<unknown>, {
      DB: env.DB,
      CACHE: env.CACHE,
      STORAGE: env.STORAGE,
      WEBSOCKET_HUB: env.WEBSOCKET_HUB,
      CHAIN_ID: env.CHAIN_ID,
      RPC_URL: env.RPC_URL,
      AETHER_HOOK_ADDRESS: env.AETHER_HOOK_ADDRESS,
      TPSL_ADDRESS: env.TPSL_ADDRESS,
      AETHER_TPSL_ADDRESS: env.AETHER_TPSL_ADDRESS,
      KEEPER_PRIVATE_KEY: env.KEEPER_PRIVATE_KEY,
      KEEPER_RPC_URL: env.KEEPER_RPC_URL,
      KEEPER_MAX_GAS_PRICE_GWEI: env.KEEPER_MAX_GAS_PRICE_GWEI,
      KEEPER_MIN_BALANCE_ETH: env.KEEPER_MIN_BALANCE_ETH,
      KEEPER_ALLOW_PUBLIC_SUBMISSION: env.KEEPER_ALLOW_PUBLIC_SUBMISSION,
      PRIVATE_TX_RELAY_URL: env.PRIVATE_TX_RELAY_URL,
      INDEXER_ENABLED: env.INDEXER_ENABLED,
      INDEXER_BATCH_SIZE: env.INDEXER_BATCH_SIZE,
      V3_POSITION_MANAGER_ADDRESS: env.V3_POSITION_MANAGER_ADDRESS,
      V3_INDEXED_POOL_ADDRESSES: env.V3_INDEXED_POOL_ADDRESSES,
      V4_POOL_MANAGER_ADDRESS: env.V4_POOL_MANAGER_ADDRESS,
    })
  },

  async scheduled(event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
    await handleScheduled(event, env, ctx)
    // Storage hygiene: price_cache rows past the read freshness window are
    // never served again; prune them in bounded batches (db/prune.ts).
    ctx.waitUntil(
      pruneStalePriceCache(env.DB)
        .then((deleted) => {
          if (deleted > 0) console.log(`[Prune] deleted ${deleted} stale price_cache row(s)`)
        })
        .catch((err) => console.error("Cron price-cache prune error:", err)),
    )
  },
}

export default worker

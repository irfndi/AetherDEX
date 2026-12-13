/**
 * Phase 3 — Volume-spike alert service.
 *
 * Detects pools whose USD volume over a rolling window exceeds a threshold and
 * fans the alert out to WebSocket subscribers (via `VolumeAlertHubDO`) and,
 * when configured, a read-only Telegram bot. The detection/delivery logic runs
 * as Effect programs (SqlClient for D1, KVCacheService for cooldown keys); the
 * exported async functions are thin `runEffect` facades so cron and tests keep
 * their existing call shapes.
 *
 * Delivery is idempotent per pool via a KV cooldown key so a sustained spike is
 * not re-announced on every cron tick. Alerting is enabled by default with a
 * conservative threshold; Telegram stays silent unless its bot token + chat id
 * are explicitly configured.
 */

import { Effect, Option } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { makeDbLayer } from "../db/client"
import { parseChainId } from "../lib/chain-id"
import { runEffect } from "../lib/effect-bridge"
import { KVCacheService } from "./kv"

/** Safe, enabled-by-default tuning. Telegram is off unless explicitly configured. */
export const VOLUME_ALERT_DEFAULTS = {
  windowSeconds: 300,
  thresholdUsd: 1_000_000,
  cooldownSeconds: 900,
} as const

/** Single instance name every subscription + broadcast shares. */
export const VOLUME_ALERT_HUB_NAME = "volume-alerts"

/** KV requires a minimum TTL of 60s; clamp smaller cooldowns so put() never throws. */
const KV_MIN_TTL_SECONDS = 60

export interface VolumeAlertConfig {
  chainId: number
  windowSeconds: number
  thresholdUsd: number
  cooldownSeconds: number
}

export interface VolumeSpike {
  poolId: string
  volumeUsd: number
  windowSeconds: number
  thresholdUsd: number
}

/** The exact envelope the DO broadcasts and web consumers unwrap. */
export interface VolumeAlert {
  type: "volume_alert"
  chainId: number
  poolId: string
  volumeUsd: string
  thresholdUsd: string
  windowSeconds: number
  timestamp: number
}

export interface VolumeAlertEnv {
  CHAIN_ID: string
  VOLUME_ALERT_WINDOW_SECONDS?: string
  VOLUME_ALERT_THRESHOLD_USD?: string
  VOLUME_ALERT_COOLDOWN_SECONDS?: string
}

export interface TelegramEnv {
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_CHAT_ID?: string
}

/** Delivery targets; both optional so callers can run detection without either. */
export interface VolumeAlertSink {
  hub?: DurableObjectNamespace
  telegram?: TelegramEnv
  fetchImpl?: typeof fetch
}

/** Parse a positive integer env var, falling back on missing/invalid values. */
function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const trimmed = value.trim()
  if (!/^[1-9]\d*$/.test(trimmed)) return fallback
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) ? parsed : fallback
}

/**
 * Resolve the alert config from env. Returns `null` when the chain id is
 * invalid only — window/threshold/cooldown fall back to safe defaults so the
 * tick stays enabled out of the box.
 */
export function readVolumeAlertConfig(env: VolumeAlertEnv): VolumeAlertConfig | null {
  const chainId = parseChainId(env.CHAIN_ID)
  if (chainId === null) return null
  return {
    chainId,
    windowSeconds: parsePositiveInteger(env.VOLUME_ALERT_WINDOW_SECONDS, VOLUME_ALERT_DEFAULTS.windowSeconds),
    thresholdUsd: parsePositiveInteger(env.VOLUME_ALERT_THRESHOLD_USD, VOLUME_ALERT_DEFAULTS.thresholdUsd),
    cooldownSeconds: parsePositiveInteger(env.VOLUME_ALERT_COOLDOWN_SECONDS, VOLUME_ALERT_DEFAULTS.cooldownSeconds),
  }
}

export interface ReadVolumeSpikesOptions {
  chainId: number
  windowSeconds: number
  thresholdUsd: number
  /** Reference "now" in epoch milliseconds (`created_at` is stored in ms). */
  now: number
}

interface VolumeRow {
  pool_id: string
  volume_usd: number
}

const readVolumeSpikesEffect = (options: ReadVolumeSpikesOptions) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const { chainId, windowSeconds, thresholdUsd, now } = options
    const windowStartMs = now - windowSeconds * 1000

    const rows = (yield* sql`
      SELECT pool_id, SUM(amount_usd) AS volume_usd
      FROM transactions
      WHERE chain_id = ${chainId}
        AND created_at >= ${windowStartMs}
        AND pool_id IS NOT NULL
        AND amount_usd IS NOT NULL
        AND amount_usd > 0
      GROUP BY pool_id
      HAVING SUM(amount_usd) > ${thresholdUsd}
      ORDER BY volume_usd DESC
    `) as unknown as readonly VolumeRow[]

    return rows.map((row) => ({
      poolId: row.pool_id,
      volumeUsd: row.volume_usd,
      windowSeconds,
      thresholdUsd,
    }))
  })

/**
 * Per-pool USD volume over the rolling `[now - windowSeconds, now]` window,
 * filtered to pools exceeding `thresholdUsd`. Only positive, non-null amounts
 * attached to a pool count. D1/SQLite-compatible (SUM + GROUP BY + HAVING).
 */
export async function readVolumeSpikes(db: D1Database, options: ReadVolumeSpikesOptions): Promise<VolumeSpike[]> {
  return runEffect(readVolumeSpikesEffect(options).pipe(Effect.provide(makeDbLayer(db))))
}

/** Namespaced cooldown key — chain-qualified so multi-chain ingest never collides. */
export function cooldownKey(chainId: number, poolId: string): string {
  return `va:cooldown:${chainId}:${poolId}`
}

/** True when the pool is still within its alert cooldown (key present in KV). */
export async function isInCooldown(kv: KVNamespace, chainId: number, poolId: string): Promise<boolean> {
  return runEffect(
    Effect.gen(function* () {
      const svc = yield* KVCacheService
      const existing = yield* svc.getRaw(kv, cooldownKey(chainId, poolId))
      return Option.isSome(existing)
    }).pipe(Effect.provide(KVCacheService.layer)),
  )
}

/** Record an alert so the same pool is not re-announced before the cooldown lapses. */
export async function markCooldown(
  kv: KVNamespace,
  chainId: number,
  poolId: string,
  cooldownSeconds: number,
): Promise<void> {
  const ttl = Math.max(KV_MIN_TTL_SECONDS, Math.ceil(cooldownSeconds))
  return runEffect(
    Effect.gen(function* () {
      const svc = yield* KVCacheService
      yield* svc.putRaw(kv, cooldownKey(chainId, poolId), String(Date.now()), ttl)
    }).pipe(Effect.provide(KVCacheService.layer)),
  )
}

/** Serialise a spike into the broadcast envelope. */
export function formatVolumeAlert(chainId: number, spike: VolumeSpike, timestamp: number): VolumeAlert {
  return {
    type: "volume_alert",
    chainId,
    poolId: spike.poolId,
    volumeUsd: String(spike.volumeUsd),
    thresholdUsd: String(spike.thresholdUsd),
    windowSeconds: spike.windowSeconds,
    timestamp,
  }
}

/** True only when both the bot token and chat id are present. */
export function telegramConfigured(env: TelegramEnv): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID)
}

/**
 * Best-effort, read-only Telegram notification. Never fails the Effect — a
 * delivery failure logs and resolves void so the alert path (and cron tick)
 * keeps going. `fetchImpl` is a test seam; production uses the global fetch.
 */
const sendTelegramAlertEffect = (env: TelegramEnv, alert: VolumeAlert, fetchImpl: typeof fetch) =>
  Effect.gen(function* () {
    if (!telegramConfigured(env)) return
    const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`
    const text =
      `AetherDEX volume spike (chain ${alert.chainId}): pool ${alert.poolId} traded ` +
      `$${alert.volumeUsd} in ${alert.windowSeconds}s (threshold $${alert.thresholdUsd})`
    yield* Effect.tryPromise({
      try: () =>
        fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => console.error(`[VolumeAlerts] Telegram send failed: ${String(error)}`)),
      ),
    )
  })

export async function sendTelegramAlert(
  env: TelegramEnv,
  alert: VolumeAlert,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  return runEffect(sendTelegramAlertEffect(env, alert, fetchImpl))
}

/**
 * Push an alert to the VolumeAlertHubDO for WebSocket fan-out. Best-effort: a
 * broadcast failure logs and resolves void rather than failing the alert path.
 */
const broadcastVolumeAlertEffect = (hub: DurableObjectNamespace, alert: VolumeAlert) =>
  Effect.tryPromise({
    try: () =>
      hub.get(hub.idFromName(VOLUME_ALERT_HUB_NAME)).fetch(
        new Request("http://volume-alert-hub/alert", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(alert),
        }),
      ),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => console.error(`[VolumeAlerts] broadcast failed for pool ${alert.poolId}: ${String(error)}`)),
    ),
    Effect.asVoid,
  )

export async function broadcastVolumeAlert(hub: DurableObjectNamespace, alert: VolumeAlert): Promise<void> {
  return runEffect(broadcastVolumeAlertEffect(hub, alert))
}

/**
 * One alert tick: detect spikes, drop pools still in cooldown, deliver each
 * remaining spike (WebSocket + optional Telegram), then arm the cooldown so a
 * sustained spike is announced once per cooldown window. Returns the alerts
 * actually emitted this tick.
 */
export async function runVolumeAlertsTick(
  db: D1Database,
  kv: KVNamespace,
  config: VolumeAlertConfig,
  sink: VolumeAlertSink,
  now: number = Date.now(),
): Promise<VolumeAlert[]> {
  const fetchImpl = sink.fetchImpl ?? fetch

  return runEffect(
    Effect.gen(function* () {
      const kvSvc = yield* KVCacheService
      const spikes = yield* readVolumeSpikesEffect({
        chainId: config.chainId,
        windowSeconds: config.windowSeconds,
        thresholdUsd: config.thresholdUsd,
        now,
      })

      const emitted: VolumeAlert[] = []
      for (const spike of spikes) {
        // ponytail: KV has no compare-and-set, so the cooldown check + mark
        // write is check-then-act — two overlapping ticks (cron overlap,
        // retries, concurrent isolates) can both pass the check and emit a
        // duplicate alert for the same pool. "Announced once per cooldown" is
        // guaranteed per single-threaded tick only; dedupe at the
        // hub/envelope level if duplicates become observable.
        const existing = yield* kvSvc.getRaw(kv, cooldownKey(config.chainId, spike.poolId))
        if (Option.isSome(existing)) continue

        const alert = formatVolumeAlert(config.chainId, spike, now)
        if (sink.hub) yield* broadcastVolumeAlertEffect(sink.hub, alert)
        yield* sendTelegramAlertEffect(sink.telegram ?? {}, alert, fetchImpl)
        const ttl = Math.max(KV_MIN_TTL_SECONDS, Math.ceil(config.cooldownSeconds))
        yield* kvSvc.putRaw(kv, cooldownKey(config.chainId, spike.poolId), String(Date.now()), ttl)
        emitted.push(alert)
      }
      return emitted
    }).pipe(Effect.provide(makeDbLayer(db)), Effect.provide(KVCacheService.layer)),
  )
}

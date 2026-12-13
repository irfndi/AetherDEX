/**
 * AetherDEX WebSocket Hub Durable Object
 *
 * Fan-out hub for live per-token price updates. A single instance serves all
 * price subscriptions (web `PriceTicker` connects to `/ws/prices/:tokenAddress`);
 * producers (the price-refresh queue pipeline) POST refreshed prices, which are
 * fanned out as `{ type: "price_update", data: { tokenAddress, price, updatedAt } }`:
 * the exact envelope the web consumer unwraps. Fan-out is delta-only and
 * indexed: a refresh whose price matches the last broadcast for that token
 * goes to nobody, and a changed price goes only to global listeners plus
 * sockets watching that token.
 */

interface Env {
  WEBSOCKET_HUB: DurableObjectNamespace
  CACHE: KVNamespace
}

interface Subscriber {
  webSocket: WebSocket
  watchedKeys: Set<string>
  connectedAt: number
}

/** Persisted per-socket state (survives hibernation via the DO attachment). */
interface WatchAttachment {
  readonly watchedKeys: readonly string[]
}

interface TokenPriceUpdate {
  tokenAddress: string
  price: number
  updatedAt: number
}

interface SubscribeMessage {
  type: "subscribe" | "unsubscribe" | "list_pools" | "ping"
  poolId?: string
}

interface HubMessage {
  type: "price_update" | "subscribed" | "unsubscribed" | "pong" | "pool_list" | "error"
  data?: unknown
  message?: string
  pools?: string[]
}

/** Token addressed by a `/ws/prices/:tokenAddress` upgrade URL (or `?tokenAddress=`), if any. */
function seedTokenFromUrl(url: URL): string | null {
  const segments = url.pathname.split("/").filter(Boolean)
  if (segments[0] === "ws" && segments[1] === "prices" && segments[2]) {
    try {
      return decodeURIComponent(segments[2])
    } catch {
      return segments[2]
    }
  }
  return url.searchParams.get("tokenAddress")
}

export class WebSocketHubDO implements DurableObject {
  private ctx: DurableObjectState
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: env holds the CACHE KV binding reserved for Phase-0 WebSocket live-data reads
  private env: Env
  private subscribers: Map<WebSocket, Subscriber> = new Map()
  private knownTokens: Set<string> = new Set()
  // Reverse watch index: token key (lower-cased address) -> watching sockets.
  // Broadcast touches only these sockets plus global listeners, instead of
  // scanning every subscriber on every tick.
  private watchersByToken: Map<string, Set<WebSocket>> = new Map()
  private globalListeners: Set<WebSocket> = new Set()
  // Last price actually broadcast per token key. A refresh repeating that
  // price is a no-op for clients (they already hold the value), so it is
  // dropped instead of fanned out. In-memory only: after hibernation the
  // first refresh per token is sent once, which is harmless.
  private lastBroadcastPriceByToken: Map<string, number> = new Map()
  private knownTokensHydrated = false

  /** Storage key for the known-token registry — in-memory sets do not survive hibernation. */
  private static readonly KNOWN_TOKENS_KEY = "knownTokens"

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx
    this.env = env
    // Auto-respond to ping messages without waking the DO from hibernation
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(JSON.stringify({ type: "ping" }), JSON.stringify({ type: "pong" })),
    )
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    await this.hydrateKnownTokens()

    // WebSocket upgrade
    if (request.headers.get("Upgrade") === "websocket") {
      const webSocketPair = new WebSocketPair()
      const [client, server] = Object.values(webSocketPair) as [WebSocket, WebSocket]

      this.ctx.acceptWebSocket(server)
      // Seed the watch list from the upgrade URL (/ws/prices/:tokenAddress):
      // web PriceTicker connects per token, so it receives only that token's
      // updates instead of every token's, filtered client-side. A bare /ws
      // connection has no seed and stays a global listener.
      const seed = seedTokenFromUrl(url)
      const watchedKeys = seed ? new Set([seed.toLowerCase()]) : new Set<string>()
      server.serializeAttachment({ watchedKeys: [...watchedKeys] } satisfies WatchAttachment)
      const subscriber: Subscriber = { webSocket: server, watchedKeys, connectedAt: Date.now() }
      this.subscribers.set(server, subscriber)
      this.indexSubscriber(server, subscriber)

      return new Response(null, { status: 101, webSocket: client })
    }

    // HTTP: broadcast a refreshed token price (called by the price-refresh queue pipeline)
    if (request.method === "POST" && url.pathname === "/price") {
      const update = (await request.json()) as TokenPriceUpdate
      // Persist the registry so list_pools / stats survive hibernation and
      // include tokens with no currently-connected subscriber. Only write
      // when the set grows: this endpoint runs on every price tick, and
      // rewriting the whole array to durable storage per tick is the
      // expensive path (a repeat token changes nothing).
      if (!this.knownTokens.has(update.tokenAddress)) {
        this.knownTokens.add(update.tokenAddress)
        await this.ctx.storage.put(WebSocketHubDO.KNOWN_TOKENS_KEY, Array.from(this.knownTokens))
      }
      const delivered = this.broadcastPrice(update)
      return new Response(JSON.stringify({ ok: true, subscribers: this.subscribers.size, delivered }), {
        headers: { "Content-Type": "application/json" },
      })
    }

    // HTTP: subscriber stats
    if (request.method === "GET" && url.pathname === "/stats") {
      return new Response(
        JSON.stringify({
          subscribers: this.subscribers.size,
          knownTokens: this.knownTokens.size,
          tokenAddresses: Array.from(this.knownTokens),
        }),
        { headers: { "Content-Type": "application/json" } },
      )
    }

    return new Response("WebSocketHubDO: not found", { status: 404 })
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    this.hydrateSubscribers()
    let msg: SubscribeMessage
    try {
      msg = JSON.parse(
        typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage),
      ) as SubscribeMessage
    } catch (err) {
      console.error("WebSocketHubDO invalid message:", err)
      this.sendToSocket(ws, { type: "error", message: "Invalid message" })
      return
    }
    const subscriber = this.subscribers.get(ws)
    if (!subscriber) return

    switch (msg.type) {
      case "ping":
        this.sendToSocket(ws, { type: "pong" })
        break
      case "subscribe":
        if (msg.poolId) {
          // Watched keys are stored lower-cased so matching is
          // case-insensitive: the upgrade URL token, subscribe poolId, and
          // producer token may each arrive in a different casing. Unindex
          // before mutating so stale index entries are removed, then reindex.
          this.unindexSubscriber(ws, subscriber)
          subscriber.watchedKeys.add(msg.poolId.toLowerCase())
          this.indexSubscriber(ws, subscriber)
          this.persistWatched(ws, subscriber)
          this.sendToSocket(ws, { type: "subscribed", data: { poolId: msg.poolId } })
        }
        break
      case "unsubscribe":
        if (msg.poolId) {
          this.unindexSubscriber(ws, subscriber)
          subscriber.watchedKeys.delete(msg.poolId.toLowerCase())
          this.indexSubscriber(ws, subscriber)
          this.persistWatched(ws, subscriber)
          this.sendToSocket(ws, { type: "unsubscribed", data: { poolId: msg.poolId } })
        }
        break
      case "list_pools":
        await this.hydrateKnownTokens()
        this.sendToSocket(ws, { type: "pool_list", pools: Array.from(this.knownTokens) })
        break
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    this.removeSubscriber(ws)
    try {
      ws.close(code, reason)
    } catch {
      /* ignore — socket may already be closed */
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error("WebSocketHubDO error:", error)
    this.removeSubscriber(ws)
    try {
      ws.close(1011, "WebSocket error")
    } catch {
      /* ignore */
    }
  }

  /**
   * Rebuild the in-memory subscriber map after hibernation. The Hibernation API keeps
   * accepted sockets connected across hibernation, but this DO's in-memory state (the
   * subscribers map) does not survive it — a woken instance (e.g. a price-refresh POST
   * five minutes later) would otherwise broadcast to nobody. `getWebSockets()` returns
   * the still-connected sockets and the attachment carries their watched keys.
   */
  private hydrateSubscribers(): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.subscribers.has(ws)) continue
      const attachment = ws.deserializeAttachment() as WatchAttachment | null
      const subscriber: Subscriber = {
        webSocket: ws,
        watchedKeys: new Set((attachment?.watchedKeys ?? []).map((key) => key.toLowerCase())),
        connectedAt: Date.now(),
      }
      this.subscribers.set(ws, subscriber)
      this.indexSubscriber(ws, subscriber)
    }
  }

  /**
   * Rebuild the known-token registry from durable storage after hibernation.
   * Unlike subscribers (recoverable from socket attachments), tokens with no
   * currently-connected subscriber cannot be reconstructed — so the set is
   * persisted whenever a new token is seen and merged back on wake.
   */
  private async hydrateKnownTokens(): Promise<void> {
    // One storage read per instance lifetime: this DO instance is the only
    // writer of the registry, and new tokens join the in-memory set (and are
    // persisted) in the /price path, so re-reading on every fetch is waste.
    if (this.knownTokensHydrated) return
    const stored = await this.ctx.storage.get<string[]>(WebSocketHubDO.KNOWN_TOKENS_KEY)
    this.knownTokensHydrated = true
    if (stored) {
      for (const token of stored) this.knownTokens.add(token)
    }
  }

  private persistWatched(ws: WebSocket, subscriber: Subscriber): void {
    try {
      ws.serializeAttachment({ watchedKeys: [...subscriber.watchedKeys] } satisfies WatchAttachment)
    } catch (err) {
      console.error("Failed to persist watched keys:", err)
    }
  }

  private sendToSocket(ws: WebSocket, msg: HubMessage): void {
    try {
      ws.send(JSON.stringify(msg))
    } catch (err) {
      console.error("Failed to send to socket:", err)
      this.removeSubscriber(ws)
    }
  }

  /** Add a socket to the reverse watch index, or to global listeners when it watches nothing yet. */
  private indexSubscriber(ws: WebSocket, subscriber: Subscriber): void {
    if (subscriber.watchedKeys.size === 0) {
      this.globalListeners.add(ws)
      return
    }
    for (const key of subscriber.watchedKeys) {
      let watchers = this.watchersByToken.get(key)
      if (!watchers) {
        watchers = new Set()
        this.watchersByToken.set(key, watchers)
      }
      watchers.add(ws)
    }
  }

  /** Remove a socket's current index entries. Call before mutating watchedKeys. */
  private unindexSubscriber(ws: WebSocket, subscriber: Subscriber): void {
    this.globalListeners.delete(ws)
    for (const key of subscriber.watchedKeys) {
      const watchers = this.watchersByToken.get(key)
      if (!watchers) continue
      watchers.delete(ws)
      if (watchers.size === 0) this.watchersByToken.delete(key)
    }
  }

  private removeSubscriber(ws: WebSocket): void {
    const subscriber = this.subscribers.get(ws)
    if (subscriber) {
      this.unindexSubscriber(ws, subscriber)
    } else {
      this.globalListeners.delete(ws)
    }
    this.subscribers.delete(ws)
  }

  /**
   * Fan a price update out to matching sockets only: global listeners plus
   * sockets watching this token (via the reverse index), never a full
   * subscriber scan. An unchanged price fans out to nobody (delta
   * suppression): clients already hold that value, and the producer
   * re-posts on its own cadence regardless of subscribers. Returns the
   * number of sockets the frame was delivered to.
   */
  private broadcastPrice(update: TokenPriceUpdate): number {
    this.hydrateSubscribers()
    const tokenKey = update.tokenAddress.toLowerCase()
    if (this.lastBroadcastPriceByToken.get(tokenKey) === update.price) return 0
    this.lastBroadcastPriceByToken.set(tokenKey, update.price)

    const data = JSON.stringify({ type: "price_update", data: update } satisfies HubMessage)
    const recipients = new Set<WebSocket>(this.globalListeners)
    for (const ws of this.watchersByToken.get(tokenKey) ?? []) recipients.add(ws)

    let delivered = 0
    for (const ws of recipients) {
      try {
        ws.send(data)
        delivered += 1
      } catch (err) {
        console.error("Broadcast price failed:", err)
        this.removeSubscriber(ws)
      }
    }
    return delivered
  }
}

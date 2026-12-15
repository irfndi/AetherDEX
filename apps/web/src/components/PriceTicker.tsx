import { Minus, TrendingDown, TrendingUp } from "lucide-react"
import { useMemo } from "react"
import { useWebSocket } from "../hooks/useWebSocket"

/** One refreshed token price as broadcast by the API's WebSocket hub DO. */
interface PricePayload {
  tokenAddress: string
  price: number
  updatedAt?: number
  change24h?: number
  volume24h?: number
}

/** The hub wraps every frame in an envelope; the payload lives in `data`. */
interface PriceEnvelope {
  type: string
  data?: PricePayload
}

interface PriceTickerProps {
  tokenAddress: string
  chainId?: number
  wsUrl?: string
  className?: string
  showVolume?: boolean
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return "—"
  if (price <= 0) return "$0.00"
  if (price >= 1_000) return `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (price >= 1) return `$${price.toFixed(4)}`
  if (price >= 0.01) return `$${price.toFixed(6)}`
  // Tiny nonzero prices: keep significant digits so values below 1e-8 never
  // round to a misleading "$0.00000000".
  return `$${price.toPrecision(4)}`
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const sign = value >= 0 ? "+" : ""
  return `${sign}${value.toFixed(2)}%`
}

export function formatVolume(volume: number): string {
  if (!Number.isFinite(volume) || volume < 0) return "—"
  if (volume >= 1_000_000) return `$${(volume / 1_000_000).toFixed(2)}M`
  if (volume >= 1_000) return `$${(volume / 1_000).toFixed(1)}K`
  return `$${volume.toFixed(0)}`
}

export function PriceTicker({
  tokenAddress,
  chainId = 1,
  wsUrl,
  className = "",
  showVolume = false,
}: PriceTickerProps) {
  const configuredWsOrigin =
    import.meta.env.VITE_WS_URL?.trim() || import.meta.env.VITE_API_URL?.trim() || "ws://localhost:8080"
  const wsOrigin = configuredWsOrigin
    .replace(/^http:/, "ws:")
    .replace(/^https:/, "wss:")
    .replace(/\/api\/v1\/?$/, "")
  const defaultWs = `${wsOrigin}/ws/prices/${tokenAddress}?chainId=${chainId}`
  const url = wsUrl ?? defaultWs

  // The hub broadcasts ALL token prices (it is a single shared instance).
  // `accept` drops frames for other tokens (and malformed ones) inside the
  // hook — before any state write — so an irrelevant broadcast costs one
  // parse here, not a re-render of this ticker. The parent remounts this
  // component with a `key` whenever the token changes, so no state-reset
  // effect is needed; accepted envelopes are read straight from hook state.
  const targetAddress = tokenAddress.toLowerCase()
  const isForThisTicker = (frame: unknown): boolean => {
    const payload = (frame as PriceEnvelope | null)?.data
    return (
      !!payload &&
      typeof payload.price === "number" &&
      Number.isFinite(payload.price) &&
      typeof payload.tokenAddress === "string" &&
      payload.tokenAddress.toLowerCase() === targetAddress
    )
  }
  const {
    data: envelope,
    isConnected,
    error,
  } = useWebSocket<PriceEnvelope>({
    url,
    accept: isForThisTicker,
  })
  // Belt-and-braces: re-check before render (renders now only happen for
  // accepted frames, so this is one cheap comparison per price tick).
  const data: PricePayload | null = envelope && isForThisTicker(envelope) ? (envelope.data ?? null) : null

  const trend = useMemo(() => {
    if (!data?.change24h) return "neutral"
    if (data.change24h > 0) return "up"
    if (data.change24h < 0) return "down"
    return "neutral"
  }, [data?.change24h])

  const trendColor = {
    up: "text-success",
    down: "text-error",
    neutral: "text-base-content/60",
  }[trend]

  const TrendIcon = trend === "up" ? TrendingUp : trend === "down" ? TrendingDown : Minus

  if (error && !data) {
    return (
      <div className={`flex flex-wrap items-center gap-2 ${className}`.trim()}>
        <span className="loading loading-spinner loading-sm" aria-hidden="true" />
        <span className="text-sm text-error">Connection failed</span>
        <span className="text-xs text-base-content/60">No live price right now. The chart below may still load.</span>
      </div>
    )
  }

  const statusText = data
    ? isConnected
      ? "Live"
      : "Last received price"
    : isConnected
      ? "Waiting for price"
      : "Connecting"

  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`.trim()}>
      <div className="flex items-center gap-1.5">
        <span
          className={`inline-block size-2 rounded-full ${isConnected ? "bg-success" : "bg-warning"}`}
          aria-hidden="true"
        />
        <span className="text-sm font-semibold tabular-nums text-base-content" aria-live="polite">
          {data ? formatPrice(data.price) : "—"}
        </span>
        <span className="text-xs text-base-content/60">{statusText}</span>
      </div>

      {typeof data?.change24h === "number" && (
        <span className={`flex items-center gap-1 text-xs font-medium ${trendColor}`}>
          <TrendIcon size={14} aria-hidden="true" />
          {formatPercent(data.change24h)}
          <span className="sr-only">24 hour change</span>
        </span>
      )}

      {showVolume && typeof data?.volume24h === "number" && (
        <span className="text-xs text-base-content/60">Vol {formatVolume(data.volume24h)}</span>
      )}
    </div>
  )
}

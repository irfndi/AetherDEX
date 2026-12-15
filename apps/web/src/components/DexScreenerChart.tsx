import { type IframeHTMLAttributes, useState } from "react"

interface DexScreenerChartProps extends Omit<IframeHTMLAttributes<HTMLIFrameElement>, "src" | "title"> {
  tokenAddress: string
  chainId?: number
  theme?: "dark" | "light"
}

const CHAIN_MAP: Record<number, string> = {
  1: "ethereum",
  8453: "base",
  11155111: "sepolia",
  84532: "base-sepolia",
  4663: "robinhood",
}

/**
 * DexScreener chart embed for a given token address.
 * Uses the official DexScreener embed iframe — no API key required.
 *
 * The embed owns its timeframe controls and renders third-party content that
 * can fail silently, so the wrapper reserves the chart height up front, shows
 * a labelled loading state until the frame loads, and gives invalid input an
 * explained empty state instead of a blank box.
 */
export function DexScreenerChart({
  tokenAddress,
  chainId = 1,
  theme = "dark",
  className = "",
  onLoad,
  ...rest
}: DexScreenerChartProps) {
  const chainName = CHAIN_MAP[chainId]
  const isValidAddress = /^0x[a-fA-F0-9]{40}$/.test(tokenAddress)
  const wrapperClass = `relative w-full overflow-hidden rounded-lg border hairline ${className}`.trim()
  const [loaded, setLoaded] = useState(false)

  const src = `https://dexscreener.com/${chainName ?? "ethereum"}/${tokenAddress}?embed=1&theme=${encodeURIComponent(theme)}&chart=smart&chartType=mc`

  // Reset the loading placeholder when the embed target changes, without
  // waiting for an effect pass (the parent also remounts on token change).
  const [loadedForSrc, setLoadedForSrc] = useState(src)
  if (loadedForSrc !== src) {
    setLoadedForSrc(src)
    setLoaded(false)
  }

  if (!chainName || !isValidAddress) {
    return (
      <div className={`${wrapperClass} flex min-h-44 items-center justify-center`} role="status">
        <div className="px-4 py-8 text-center">
          <p className="text-sm font-medium text-base-content">
            {chainName ? "Invalid token address" : "Unsupported chain"}
          </p>
          <p className="mt-1 text-sm text-base-content/60">
            {chainName
              ? "Open this page with a full token address (0x followed by 40 hex characters) to see its chart."
              : "Charts are not available for this chain yet. Try a token on a supported chain."}
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className={`${wrapperClass} h-[420px] sm:h-[500px]`}>
      {!loaded ? (
        <div className="absolute inset-0 flex items-center justify-center" role="status" aria-label="Loading chart">
          <span className="flex items-center gap-2 text-sm text-base-content/70">
            <span className="loading loading-spinner loading-sm" aria-hidden="true" />
            Loading chart from DexScreener…
          </span>
        </div>
      ) : null}
      <iframe
        src={src}
        title={`DexScreener chart for ${tokenAddress}`}
        className="h-full w-full border-0"
        loading="lazy"
        allow="clipboard-write"
        // Sandboxed: the embed runs as a unique origin (no allow-same-origin),
        // so it cannot reach the parent or its own cookies. Scripts, popups,
        // and forms are the minimum it needs to render the chart.
        sandbox="allow-scripts allow-popups allow-forms allow-downloads"
        onLoad={(event) => {
          setLoaded(true)
          onLoad?.(event)
        }}
        {...rest}
      />
    </div>
  )
}

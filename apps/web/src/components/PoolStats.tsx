import { useQuery } from "@tanstack/react-query"
import { isValidAddress, shortenAddress } from "../lib/address"
import { Button } from "./ui/Button"
import { Card, CardBody, CardTitle } from "./ui/Card"

interface DexScreenerPair {
  chainId: string
  dexId: string
  url: string
  pairAddress: string
  baseToken: { address: string; name: string; symbol: string }
  quoteToken: { address: string; name: string; symbol: string }
  priceNative: string
  priceUsd: string
  volume: { h24: number; h6: number; h1: number }
  priceChange: { h24: number; h6: number; h1: number }
  liquidity: { usd: number; base: number; quote: number }
  fdv: number
  marketCap: number
}

interface PoolStatsProps {
  tokenAddress: string
  chainId?: number
  className?: string
}

function formatUsd(value: number): string {
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`
  return `$${value.toFixed(2)}`
}

function formatChange(value: number): string {
  const sign = value >= 0 ? "+" : ""
  return `${sign}${value.toFixed(2)}%`
}

export function PoolStats({ tokenAddress, chainId, className = "" }: PoolStatsProps) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["pool-stats", tokenAddress, chainId],
    queryFn: async ({ signal }) => {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(tokenAddress)}`, {
        signal,
      })
      if (!res.ok) throw new Error(`DexScreener API error: ${res.status}`)
      const json = (await res.json()) as { pairs: DexScreenerPair[] | null }

      const pairs = json.pairs ?? []
      if (chainId !== undefined) {
        const chainMap: Record<number, string> = {
          1: "ethereum",
          8453: "base",
          11155111: "sepolia",
          84532: "base-sepolia",
          4663: "robinhood",
        }
        const chainName = chainMap[chainId]
        // Unmapped chainIds skip filtering entirely (same as chainId-undefined);
        // falling back to "ethereum" would silently hide pools on other chains.
        if (chainName !== undefined) {
          return (
            pairs
              .filter((p) => p.chainId === chainName)
              .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0] ?? null
          )
        }
      }

      // Pick the pair with highest liquidity
      return pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0] ?? null
    },
    enabled: isValidAddress(tokenAddress),
    staleTime: 30_000,
  })

  if (isLoading) {
    return (
      <Card className={className}>
        <CardBody>
          <div className="flex items-center gap-2" role="status" aria-label="Loading pool stats">
            <span className="loading loading-spinner loading-sm text-primary" aria-hidden="true" />
            <span className="text-sm text-base-content/70">Loading pool stats…</span>
          </div>
        </CardBody>
      </Card>
    )
  }

  if (isError) {
    return (
      <Card className={className}>
        <CardBody>
          <p className="text-sm font-medium">Pool stats could not be loaded.</p>
          <p className="mt-1 text-sm text-base-content/70">
            The market data request failed. Your pool data is not affected.
          </p>
          <div className="mt-3">
            <Button size="sm" variant="outline" onClick={() => void refetch()}>
              Retry
            </Button>
          </div>
        </CardBody>
      </Card>
    )
  }

  if (!data) {
    return (
      <Card className={className}>
        <CardBody>
          <p className="text-sm text-base-content/70">No pool data available for this token.</p>
        </CardBody>
      </Card>
    )
  }

  const change24h = data.priceChange?.h24 ?? 0

  return (
    <Card className={className}>
      <CardBody>
        <CardTitle className="text-lg">
          {data.baseToken.symbol} / {data.quoteToken.symbol}
        </CardTitle>
        <p className="mb-4 text-xs text-base-content/70">
          {shortenAddress(data.pairAddress)} · {data.dexId}
        </p>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-sm font-medium text-base-content/70">Price</p>
            <p className="text-lg font-semibold tabular-nums">${data.priceUsd}</p>
          </div>
          <div>
            <p className="text-sm font-medium text-base-content/70">Liquidity (TVL)</p>
            <p className="text-lg font-semibold tabular-nums">{formatUsd(data.liquidity?.usd ?? 0)}</p>
          </div>
          <div>
            <p className="text-sm font-medium text-base-content/70">Volume 24h</p>
            <p className="text-lg font-semibold tabular-nums">{formatUsd(data.volume?.h24 ?? 0)}</p>
          </div>
          <div>
            <p className="text-sm font-medium text-base-content/70">24h change</p>
            <p className={`text-lg font-semibold tabular-nums ${change24h >= 0 ? "text-success" : "text-error"}`}>
              {formatChange(change24h)}
              <span className="sr-only"> ({change24h >= 0 ? "up" : "down"} in the last 24 hours)</span>
            </p>
          </div>
        </div>
      </CardBody>
    </Card>
  )
}

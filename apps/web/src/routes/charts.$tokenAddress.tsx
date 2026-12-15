import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { Address } from "../components/Address"
import { DexScreenerChart } from "../components/DexScreenerChart"
import { PoolStats } from "../components/PoolStats"
import { PriceTicker } from "../components/PriceTicker"
import { Button } from "../components/ui/Button"
import { PageHeader } from "../components/ui/PageHeader"
import { isValidAddress } from "../lib/address"

export const Route = createFileRoute("/charts/$tokenAddress")({
  component: TokenChartPage,
  loader: ({ params }) => ({ tokenAddress: params.tokenAddress }),
})

function TokenChartPage() {
  const { tokenAddress } = Route.useLoaderData()
  const [reloadNonce, setReloadNonce] = useState(0)
  const validAddress = isValidAddress(tokenAddress)
  const reloadKey = `${tokenAddress}-${reloadNonce}`

  return (
    <div className="mx-auto max-w-5xl space-y-6 py-8">
      <PageHeader
        title="Token chart"
        eyebrow="Market data"
        description="Price, liquidity and volume for a token, sourced from DexScreener."
        actions={<PriceTicker key={reloadKey} tokenAddress={tokenAddress} showVolume />}
      />

      <div className="flex flex-wrap items-center gap-2 text-sm text-base-content/60">
        <span>Token</span>
        <Address address={tokenAddress} length={6} className="break-all" />
        {validAddress ? (
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => setReloadNonce((n) => n + 1)}
            aria-label="Refresh chart data"
          >
            Refresh chart data
          </Button>
        ) : null}
      </div>

      {!validAddress ? (
        <div className="alert alert-warning text-sm" role="alert">
          <span>
            Invalid token address. Open this page with a full token address (0x followed by 40 hex characters) to see
            its price chart and pool statistics.
          </span>
        </div>
      ) : (
        <>
          <section aria-labelledby="chart-pool-stats-heading" className="space-y-3">
            <div>
              <h2 id="chart-pool-stats-heading" className="text-base font-semibold text-base-content">
                Pool statistics
              </h2>
              <p className="text-sm text-base-content/60">
                Deepest pool for this token on DexScreener. If no pool data is available, the card below says so.
              </p>
            </div>
            <PoolStats key={reloadKey} tokenAddress={tokenAddress} />
          </section>

          <section aria-labelledby="chart-price-chart-heading" className="space-y-3">
            <div>
              <h2 id="chart-price-chart-heading" className="text-base font-semibold text-base-content">
                Price chart
              </h2>
              <p className="text-sm text-base-content/60">
                Timeframe and interval controls live inside the DexScreener chart. Switch intervals there; the live
                price ticker in the page header refreshes independently.
              </p>
            </div>
            <DexScreenerChart key={reloadKey} tokenAddress={tokenAddress} />
          </section>
        </>
      )}

      <p className="text-center text-xs text-base-content/60">Chart data provided by DexScreener</p>
    </div>
  )
}

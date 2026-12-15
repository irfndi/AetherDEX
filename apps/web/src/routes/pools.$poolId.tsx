import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { DexScreenerChart } from "../components/DexScreenerChart"
import { LiquidityForm, type Pool } from "../components/liquidity/LiquidityForm"
import { TokenChip } from "../components/TokenChip"
import { Button } from "../components/ui/Button"
import { Card, CardBody } from "../components/ui/Card"
import { Stat } from "../components/ui/Stat"
import { fetchPoolById, fetchTokenByAddress } from "../lib/api"
import { formatGroupedInteger } from "../lib/liquidity"

export const Route = createFileRoute("/pools/$poolId")({
  component: PoolDetailPage,
  loader: ({ params }) => ({ poolId: params.poolId }),
})

// Pool detail goes through the shared client in lib/api: it negotiates the
// compact wire format with legacy fallback, validates with the shared Pool
// schema, returns null on 404, and preserves AbortError identity.
async function fetchPool(poolId: string, signal: AbortSignal): Promise<Pool | null> {
  return fetchPoolById(poolId, signal)
}

function PoolDetailPage() {
  const { poolId } = Route.useLoaderData()

  const poolQuery = useQuery({
    queryKey: ["pool", poolId],
    queryFn: ({ signal }) => fetchPool(poolId, signal),
    staleTime: 30_000,
  })

  const pool = poolQuery.data ?? null

  // Token metadata goes through the shared schema-decoded client (the local
  // Token shape only needs address/symbol/name/decimals from it).
  const token0Query = useQuery({
    queryKey: ["token", pool?.token0Address],
    queryFn: ({ signal }) => (pool ? fetchTokenByAddress(pool.token0Address, signal) : Promise.resolve(null)),
    enabled: pool !== null && pool !== undefined,
    staleTime: 60_000,
  })

  const token1Query = useQuery({
    queryKey: ["token", pool?.token1Address],
    queryFn: ({ signal }) => (pool ? fetchTokenByAddress(pool.token1Address, signal) : Promise.resolve(null)),
    enabled: pool !== null && pool !== undefined,
    staleTime: 60_000,
  })

  const token0 = token0Query.data ?? null
  const token1 = token1Query.data ?? null
  const loading = poolQuery.isPending
  const error = poolQuery.isError ? "Failed to load pool" : null

  if (loading) {
    return (
      <div className="mx-auto flex flex-col items-center gap-3 py-8" role="status">
        <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true" />
        <p className="text-sm text-base-content/60">Loading pool…</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="mx-auto max-w-6xl py-8">
        <Card>
          <CardBody>
            <p className="py-8 text-center">{error}. The pool index could not be loaded right now.</p>
            <div className="flex justify-center gap-2">
              <Button variant="primary" size="sm" onClick={() => poolQuery.refetch()}>
                Retry
              </Button>
              <Link to="/pools" search={{ sortBy: "tvl", filterToken: "" }} className="btn btn-ghost btn-sm">
                ← Back to pools
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>
    )
  }

  if (!pool) {
    return (
      <div className="mx-auto max-w-6xl py-8">
        <Card>
          <CardBody>
            <p className="py-8 text-center">Pool not found.</p>
            <div className="flex justify-center">
              <Link to="/pools" search={{ sortBy: "tvl", filterToken: "" }} className="btn btn-ghost btn-sm">
                ← Back to pools
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>
    )
  }

  const pairLabel = `${token0?.symbol ?? shortAddress(pool.token0Address)} / ${token1?.symbol ?? shortAddress(pool.token1Address)}`

  return (
    <div className="mx-auto max-w-6xl py-8">
      <div className="mb-6">
        <Link
          to="/pools"
          search={{ sortBy: "tvl", filterToken: "" }}
          className="inline-flex min-h-11 items-center gap-1 text-sm text-base-content/60 transition-colors hover:text-primary"
        >
          <span aria-hidden="true">←</span> Back to pools
        </Link>
      </div>

      <div className="mb-6 min-w-0">
        <h1 className="break-words font-display text-2xl font-medium tracking-tight sm:text-3xl">{pairLabel}</h1>
        <p className="mt-2 break-all font-mono text-xs text-base-content/60" title={pool.poolId}>
          Pool {pool.poolId}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="badge badge-ghost">{(pool.fee / 10_000).toFixed(2)}% pool fee (to LPs)</span>
          <span className="badge badge-ghost">Tick spacing {pool.tickSpacing}</span>
          <span className="badge badge-ghost">Current tick {pool.currentTick}</span>
          {token0 ? <TokenChip token={token0} /> : null}
          {token1 ? <TokenChip token={token1} /> : null}
        </div>
      </div>

      <div className="mb-6 grid grid-cols-3 gap-2">
        <Stat label="TVL (indexed)" value={`$${formatUsd(pool.tvlUsd)}`} />
        <Stat label="Volume 24h (indexed)" value={`$${formatUsd(pool.volume24hUsd)}`} />
        <Stat label="Fees 24h (indexed)" value={`$${formatUsd(pool.fees24hUsd)}`} />
      </div>
      <p className="mb-1 text-xs text-base-content/60">
        Active liquidity: <span className="font-mono">{formatGroupedInteger(pool.liquidity)}</span> pool units (not
        USD).
      </p>
      <p className="mb-6 -mt-3 text-xs text-base-content/60">
        Figures come from the Aether index. An indexed $0.00 means no value has been recorded for this pool yet, not a
        live quote.
      </p>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="order-2 min-w-0 lg:order-1 lg:col-span-2">
          <Card>
            <CardBody>
              <h2 className="card-title mb-4 font-display text-lg font-medium">Chart</h2>
              <DexScreenerChart tokenAddress={pool.token0Address} />
            </CardBody>
          </Card>
        </div>

        <div className="order-1 min-w-0 lg:order-2">
          <LiquidityForm pool={pool} token0={token0} token1={token1} />
        </div>
      </div>
    </div>
  )
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address
}

function formatUsd(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`
  if (value >= 1) return value.toFixed(2)
  if (value > 0) return value.toFixed(4)
  return "0.00"
}

import type { Pool } from "@aetherdex/shared"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link, Outlet, useRouterState } from "@tanstack/react-router"
import { memo, useCallback, useEffect, useMemo, useState } from "react"
import { TokenChip } from "../components/TokenChip"
import { Button } from "../components/ui/Button"
import { Card, CardBody } from "../components/ui/Card"
import { EmptyState } from "../components/ui/EmptyState"
import { Input } from "../components/ui/Input"
import { PageHeader } from "../components/ui/PageHeader"
import { Stat } from "../components/ui/Stat"
import { poolsQueryOptions } from "../lib/pools-query"

interface Token {
  address: string
  symbol: string
  name: string
  decimals: number
  logoURI?: string
}

const SORT_OPTIONS = [
  { value: "tvl", label: "TVL" },
  { value: "volume", label: "Volume 24h" },
  { value: "fees", label: "Fees 24h" },
] as const

type SortBy = (typeof SORT_OPTIONS)[number]["value"]

const isSortBy = (value: unknown): value is SortBy => SORT_OPTIONS.some((option) => option.value === value)

export const Route = createFileRoute("/pools")({
  component: PoolsPage,
  validateSearch: (search: Record<string, unknown>) => ({
    sortBy: isSortBy(search.sortBy) ? search.sortBy : "tvl",
    filterToken: (search.filterToken as string) ?? "",
  }),
})

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1"

const EMPTY_POOLS: readonly Pool[] = []

function PoolsPage() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })

  if (pathname !== "/pools") return <Outlet />

  return <PoolsIndexPage />
}

function PoolsIndexPage() {
  const { sortBy, filterToken } = Route.useSearch()
  const navigate = Route.useNavigate()
  const [search, setSearch] = useState(filterToken)

  // Keep the input in sync when the URL filter changes (e.g. header navigation).
  useEffect(() => {
    setSearch(filterToken)
  }, [filterToken])

  const { data, isPending, isError, refetch } = useQuery(
    poolsQueryOptions(50, 0, {
      sortBy,
      sortDirection: "desc",
      filterToken: filterToken === "" ? undefined : filterToken,
    }),
  )
  const pools = data?.pools ?? EMPTY_POOLS
  const handleRetry = useCallback(() => {
    void refetch()
  }, [refetch])

  const handleClearFilter = useCallback(() => {
    setSearch("")
    void navigate({ search: { sortBy, filterToken: "" } })
  }, [navigate, sortBy])

  const { data: tokenList } = useQuery({
    queryKey: ["tokens", "verified"],
    queryFn: async ({ signal }) => {
      const res = await fetch(`${API_URL}/tokens?verified=true&limit=200`, { signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as { tokens: Token[] }
      return json.tokens ?? []
    },
    staleTime: 60_000,
  })
  const tokens = useMemo(() => {
    const map: Record<string, Token> = {}
    for (const t of tokenList ?? []) map[t.address.toLowerCase()] = t
    return map
  }, [tokenList])

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    navigate({ search: { sortBy, filterToken: search.trim() } })
  }

  return (
    <div className="mx-auto max-w-6xl py-8">
      <PageHeader
        title="Pools"
        eyebrow="Concentrated liquidity"
        description="Browse the active Uniswap V3 and V4 pools. The percentage on each pool is the pool fee paid by swappers to liquidity providers, not the AetherDEX protocol fee."
        actions={
          <Link to="/pools/new" search={{ sortBy: "tvl", filterToken: "" }} className="btn btn-primary min-h-11">
            Create pool
          </Link>
        }
      />

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <form onSubmit={handleSearch} className="flex max-w-md flex-1 items-end gap-2">
          <Input
            label="Filter by token"
            placeholder="Token symbol or address"
            hint={filterToken ? `Showing pools matching "${filterToken}".` : undefined}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="submit" variant="outline" className="shrink-0">
            Search
          </Button>
        </form>
        {filterToken ? (
          <Button type="button" variant="ghost" onClick={handleClearFilter} className="shrink-0">
            Clear filter
          </Button>
        ) : null}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-medium text-base-content/90">Sort by</legend>
          <div className="flex flex-wrap gap-1.5" id="sort-select">
            {SORT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={sortBy === opt.value}
                onClick={() => navigate({ search: { sortBy: opt.value, filterToken } })}
                className={`btn min-h-11 ${sortBy === opt.value ? "btn-primary" : "btn-ghost border hairline"}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <PoolsResults
        isPending={isPending}
        isError={isError}
        pools={pools}
        tokens={tokens}
        filterToken={filterToken}
        onRetry={handleRetry}
        onClearFilter={handleClearFilter}
      />
    </div>
  )
}

interface PoolsResultsProps {
  isPending: boolean
  isError: boolean
  pools: readonly Pool[]
  tokens: Record<string, Token>
  filterToken?: string
  onRetry: () => void
  onClearFilter?: () => void
}

// Memoized: typing in the filter box re-renders the page per keystroke, but
// the 50-card results grid only needs to re-render when its inputs change.
export const PoolsResults = memo(function PoolsResults({
  isPending,
  isError,
  pools,
  tokens,
  filterToken = "",
  onRetry,
  onClearFilter,
}: PoolsResultsProps) {
  if (isPending) {
    return (
      <div aria-busy="true">
        <p role="status" className="mb-4 text-sm text-base-content/70">
          Loading pools…
        </p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-hidden="true">
          {[0, 1, 2, 3].map((index) => (
            <Card key={index}>
              <CardBody className="gap-3">
                <div className="skeleton h-8 w-2/3" />
                <div className="skeleton h-14 w-full" />
              </CardBody>
            </Card>
          ))}
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <Card>
        <CardBody>
          <div role="alert">
            <EmptyState
              title="Failed to load pools."
              description="Pool data is temporarily unavailable. Check your connection, then try again."
              action={
                <Button type="button" size="sm" onClick={onRetry}>
                  Retry
                </Button>
              }
            />
          </div>
        </CardBody>
      </Card>
    )
  }

  if (pools.length === 0) {
    const filtered = filterToken !== ""
    return (
      <Card>
        <CardBody>
          <EmptyState
            title="No pools found."
            description={
              filtered
                ? `Nothing matches "${filterToken}". Try a different token symbol or address, or clear the filter.`
                : "No pools are indexed yet. Create the first pool for a pair, or check back once indexing catches up."
            }
            action={
              <>
                {filtered && onClearFilter ? (
                  <Button type="button" size="sm" variant="outline" onClick={onClearFilter}>
                    Clear filter
                  </Button>
                ) : null}
                <a href="/pools/new" className="btn btn-primary btn-sm min-h-11">
                  Create a pool
                </a>
              </>
            }
          />
        </CardBody>
      </Card>
    )
  }

  return (
    <div>
      <p aria-live="polite" className="mb-3 text-sm text-base-content/70">
        {pools.length} {pools.length === 1 ? "pool" : "pools"}
        {filterToken ? ` matching "${filterToken}"` : ""}
      </p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {pools.map((pool) => {
          const t0 = tokens[pool.token0Address.toLowerCase()]
          const t1 = tokens[pool.token1Address.toLowerCase()]
          const pairLabel = t0 && t1 ? `${t0.symbol} / ${t1.symbol} pool` : undefined
          return (
            <Link
              key={pool.poolId}
              to="/pools/$poolId"
              params={{ poolId: pool.poolId }}
              search={{ sortBy: "tvl", filterToken: "" }}
              aria-label={pairLabel}
              className="block rounded-box"
            >
              <Card className="h-full transition-colors hover:border-primary/60">
                <CardBody>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {t0 ? <TokenChip token={t0} /> : null}
                      <span className="text-base-content/50" aria-hidden="true">
                        /
                      </span>
                      {t1 ? <TokenChip token={t1} /> : null}
                    </div>
                    <span className="badge badge-ghost gap-1">
                      Pool fee <span>{(pool.fee / 10_000).toFixed(2)}%</span>
                    </span>
                  </div>
                  <div className="stats stats-horizontal max-w-full bg-transparent">
                    <Stat label="TVL" value={`$${formatUsd(pool.tvlUsd)}`} />
                    <Stat label="Vol 24h" value={`$${formatUsd(pool.volume24hUsd)}`} />
                    <Stat label="Fees 24h" value={`$${formatUsd(pool.fees24hUsd)}`} />
                  </div>
                </CardBody>
              </Card>
            </Link>
          )
        })}
      </div>
    </div>
  )
})

function formatUsd(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`
  if (value >= 1) return value.toFixed(2)
  if (value > 0) return value.toFixed(4)
  return "0.00"
}

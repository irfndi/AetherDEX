import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { useAccount } from "wagmi"
import { Button } from "../components/ui/Button"
import { Card, CardBody, CardTitle } from "../components/ui/Card"
import { PageHeader } from "../components/ui/PageHeader"
import { requestWalletConnect } from "../components/WalletConnect"
import {
  formatGroupedInteger,
  formatRawTokenAmount,
  formatTickPrice,
  getRangeStatus,
  RANGE_STATUS_LABELS,
} from "../lib/liquidity"

export const Route = createFileRoute("/portfolio")({
  component: PortfolioPage,
})

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1"

export interface PortfolioPosition {
  id: number
  poolId: string
  tickLower: number
  tickUpper: number
  liquidity: string
  amount0: string
  amount1: string
  feesEarnedToken0: string
  feesEarnedToken1: string
  costBasisToken0?: string
  costBasisToken1?: string
  /** Pool join fields the positions index carries when the pool row exists. */
  protocol?: "v3" | "v4" | null
  poolFee?: number | null
  poolCurrentTick?: number | null
  poolToken0Decimals?: number | null
  poolToken1Decimals?: number | null
}

type PortfolioState = "disconnected" | "loading" | "error" | "empty" | "ready"

export type PortfolioStatusFilter = "all" | "in_range" | "below_range" | "above_range" | "unknown"
export type PortfolioSort = "index" | "newest" | "oldest" | "liquidity_desc" | "width_desc"

export function getPortfolioStatus(input: {
  isConnected: boolean
  isPending: boolean
  isError: boolean
  positionCount: number
}): PortfolioState {
  if (!input.isConnected) return "disconnected"
  if (input.isPending) return "loading"
  if (input.isError) return "error"
  if (input.positionCount === 0) return "empty"
  return "ready"
}

export function formatPositionValue(value: string): string {
  return value.trim() === "" ? "Not reported" : value
}

function compareLiquidityDesc(a: PortfolioPosition, b: PortfolioPosition): number {
  try {
    const left = BigInt(a.liquidity)
    const right = BigInt(b.liquidity)
    return right > left ? 1 : right < left ? -1 : 0
  } catch {
    return 0
  }
}

/**
 * Filter and sort indexed positions for display. Search matches the pool id
 * or the position id; the status filter uses the indexed pool current tick
 * when the join supplied one and otherwise groups the position under
 * "unknown" instead of guessing. Sorting never fabricates values: liquidity
 * order falls back to index order for non-integer strings.
 */
export function filterSortPortfolioPositions(
  positions: readonly PortfolioPosition[],
  input: { query: string; status: PortfolioStatusFilter; sort: PortfolioSort },
): readonly PortfolioPosition[] {
  const query = input.query.trim().toLowerCase()
  const filtered = positions.filter((position) => {
    if (query !== "" && !position.poolId.toLowerCase().includes(query) && !`#${position.id}`.includes(query)) {
      return false
    }
    if (input.status !== "all") {
      const status = getRangeStatus(position.poolCurrentTick ?? null, position.tickLower, position.tickUpper)
      if (status !== input.status) return false
    }
    return true
  })
  const sorted = [...filtered]
  switch (input.sort) {
    case "newest":
      sorted.sort((a, b) => b.id - a.id)
      break
    case "oldest":
      sorted.sort((a, b) => a.id - b.id)
      break
    case "liquidity_desc":
      sorted.sort(compareLiquidityDesc)
      break
    case "width_desc":
      sorted.sort((a, b) => b.tickUpper - b.tickLower - (a.tickUpper - a.tickLower))
      break
    case "index":
      break
  }
  return sorted
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "number"
}

function isPortfolioPosition(value: unknown): value is PortfolioPosition {
  return (
    isRecord(value) &&
    typeof value.id === "number" &&
    typeof value.poolId === "string" &&
    typeof value.tickLower === "number" &&
    typeof value.tickUpper === "number" &&
    typeof value.liquidity === "string" &&
    typeof value.amount0 === "string" &&
    typeof value.amount1 === "string" &&
    typeof value.feesEarnedToken0 === "string" &&
    typeof value.feesEarnedToken1 === "string" &&
    (value.costBasisToken0 === undefined || typeof value.costBasisToken0 === "string") &&
    (value.costBasisToken1 === undefined || typeof value.costBasisToken1 === "string") &&
    (value.protocol === undefined || value.protocol === null || value.protocol === "v3" || value.protocol === "v4") &&
    isOptionalNumber(value.poolFee) &&
    isOptionalNumber(value.poolCurrentTick) &&
    isOptionalNumber(value.poolToken0Decimals) &&
    isOptionalNumber(value.poolToken1Decimals)
  )
}

function isPortfolioResponse(value: unknown): value is { positions: PortfolioPosition[] } {
  if (!isRecord(value)) return false
  const positions = value.positions
  return Array.isArray(positions) && positions.every(isPortfolioPosition)
}

function PortfolioPage() {
  const { address, isConnected } = useAccount()
  const navigate = useNavigate()
  const [positions, setPositions] = useState<PortfolioPosition[]>([])
  const [isPending, setIsPending] = useState(false)
  const [isError, setIsError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!isConnected || !address) {
      setPositions([])
      setIsPending(false)
      setIsError(false)
      return
    }

    const controller = new AbortController()
    let active = true
    setIsPending(true)
    setIsError(false)
    setPositions([])

    fetch(`${API_URL}/users/${encodeURIComponent(address)}/positions?refresh=${reloadKey}`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      })
      .then((response) => {
        if (!active) return
        if (!isPortfolioResponse(response)) throw new Error("Unexpected positions response")
        setPositions(response.positions)
      })
      .catch((error: unknown) => {
        // An aborted (superseded) request must not clobber the newer one's state.
        if (!active) return
        if (error instanceof DOMException && error.name === "AbortError") return
        setPositions([])
        setIsError(true)
      })
      .finally(() => {
        if (active) setIsPending(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [address, isConnected, reloadKey])

  return (
    <div className="mx-auto max-w-6xl py-8">
      <PageHeader
        title="Portfolio"
        eyebrow="Liquidity overview"
        description="Your active concentrated-liquidity positions, sourced from the Aether index. Amounts use each token's decimals when the index supplies them; USD profit and loss is not estimated here."
        actions={
          isConnected ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              Refresh positions
            </Button>
          ) : null
        }
      />

      <PortfolioResults
        isConnected={isConnected}
        isError={isError}
        isPending={isPending}
        onBrowsePools={() => void navigate({ to: "/pools", search: { sortBy: "tvl", filterToken: "" } })}
        onConnect={() => requestWalletConnect()}
        onRetry={() => setReloadKey((key) => key + 1)}
        positions={positions}
      />
    </div>
  )
}

interface PortfolioResultsProps {
  /** Kept for call-site compatibility; copy is humanized so transport detail is not rendered. */
  errorMessage?: string | null
  isConnected: boolean
  isError: boolean
  isPending: boolean
  onBrowsePools?: (() => void) | undefined
  onConnect: () => void
  onRetry: () => void
  positions: readonly PortfolioPosition[]
}

export function PortfolioResults({
  isConnected,
  isError,
  isPending,
  onBrowsePools,
  onConnect,
  onRetry,
  positions,
}: PortfolioResultsProps) {
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<PortfolioStatusFilter>("all")
  const [sort, setSort] = useState<PortfolioSort>("index")
  const status = getPortfolioStatus({ isConnected, isPending, isError, positionCount: positions.length })
  const visiblePositions = filterSortPortfolioPositions(positions, { query, status: statusFilter, sort })

  if (status === "disconnected") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <span className="badge badge-primary badge-outline">Wallet required</span>
          <CardTitle className="mt-3">Connect your wallet</CardTitle>
          <p className="max-w-md text-base-content/60">
            Connect the wallet that owns your liquidity positions to load your portfolio.
          </p>
          <Button type="button" className="mt-2" onClick={onConnect}>
            Open wallet
          </Button>
        </CardBody>
      </Card>
    )
  }

  if (status === "loading") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true" />
          <p className="mt-3 text-base-content/60" role="status">
            Loading active positions…
          </p>
        </CardBody>
      </Card>
    )
  }

  if (status === "error") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <p className="font-medium">Couldn’t load your positions.</p>
          <p className="mt-1 max-w-md text-sm text-base-content/60">
            The positions index could not be loaded. Check your connection and try again. If this keeps happening, the
            index may be unavailable for your address yet.
          </p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </CardBody>
      </Card>
    )
  }

  if (status === "empty") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <CardTitle>No active positions yet</CardTitle>
          <p className="max-w-md text-base-content/60">
            Once you provide liquidity, your indexed positions will appear here with their range, amounts and earned
            fees.
          </p>
          {onBrowsePools ? (
            <Button type="button" className="mt-3" onClick={onBrowsePools}>
              Browse pools
            </Button>
          ) : null}
        </CardBody>
      </Card>
    )
  }

  const clearFilters = () => {
    setQuery("")
    setStatusFilter("all")
    setSort("index")
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-base-content/80">Search positions</span>
          <input
            id="portfolio-search"
            type="search"
            className="input w-full"
            placeholder="Pool id or #position"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="block min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-base-content/80">Range status</span>
          <select
            id="portfolio-status-filter"
            className="select w-full"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as PortfolioStatusFilter)}
          >
            <option value="all">All positions</option>
            <option value="in_range">In range</option>
            <option value="below_range">Below range</option>
            <option value="above_range">Above range</option>
            <option value="unknown">Status unknown</option>
          </select>
        </label>
        <label className="block min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-base-content/80">Sort by</span>
          <select
            id="portfolio-sort"
            className="select w-full"
            value={sort}
            onChange={(event) => setSort(event.target.value as PortfolioSort)}
          >
            <option value="index">Index order</option>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="liquidity_desc">Largest liquidity</option>
            <option value="width_desc">Widest range</option>
          </select>
        </label>
      </div>

      {visiblePositions.length === 0 ? (
        <Card>
          <CardBody className="items-center py-10 text-center">
            <p className="font-medium">No positions match these filters.</p>
            <p className="mt-1 max-w-md text-sm text-base-content/60">
              Try a different pool id, or clear the filters to see all {positions.length} indexed positions.
            </p>
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
              Clear filters
            </Button>
          </CardBody>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {visiblePositions.map((position) => (
            <PositionCard key={position.id} position={position} />
          ))}
        </div>
      )}
    </div>
  )
}

function PositionCard({ position }: { position: PortfolioPosition }) {
  const decimals0 = position.poolToken0Decimals ?? null
  const decimals1 = position.poolToken1Decimals ?? null
  const rangeStatus = getRangeStatus(position.poolCurrentTick ?? null, position.tickLower, position.tickUpper)
  const lowerPrice =
    decimals0 !== null && decimals1 !== null ? formatTickPrice(position.tickLower, decimals0, decimals1) : null
  const upperPrice =
    decimals0 !== null && decimals1 !== null ? formatTickPrice(position.tickUpper, decimals0, decimals1) : null
  const amount0Label = decimals0 !== null ? "Token 0 amount" : "Token 0 amount · raw units"
  const amount1Label = decimals1 !== null ? "Token 1 amount" : "Token 1 amount · raw units"
  const formatAmount = (raw: string, decimals: number | null) =>
    decimals !== null ? formatRawTokenAmount(raw, decimals) : formatPositionValue(raw)
  const formatCostBasis = (raw: string | undefined, decimals: number | null) =>
    raw === undefined || raw.trim() === "" ? "Not reported" : formatAmount(raw, decimals)

  return (
    <Card>
      <CardBody>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-base-content/60">Position #{position.id}</p>
            <h2 className="mt-1 break-all font-mono text-sm" title={position.poolId}>
              {position.poolId}
            </h2>
          </div>
          <div className="flex shrink-0 flex-wrap gap-1">
            <span className="badge badge-success badge-outline">Active</span>
            <span className={`badge ${rangeStatus === "in_range" ? "badge-success" : "badge-ghost"}`}>
              {RANGE_STATUS_LABELS[rangeStatus]}
            </span>
            {position.poolFee !== null && position.poolFee !== undefined ? (
              <span className="badge badge-ghost">{(position.poolFee / 10_000).toFixed(2)}% pool fee (to LPs)</span>
            ) : null}
            {position.protocol ? <span className="badge badge-ghost">Uniswap {position.protocol}</span> : null}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <PositionMetric label="Tick range" value={`${position.tickLower} to ${position.tickUpper}`} />
          <PositionMetric label="Liquidity (pool units)" value={formatGroupedInteger(position.liquidity)} />
          <PositionMetric label={amount0Label} value={formatAmount(position.amount0, decimals0)} />
          <PositionMetric label={amount1Label} value={formatAmount(position.amount1, decimals1)} />
        </div>
        {lowerPrice !== null && upperPrice !== null ? (
          <p className="mt-3 text-xs text-base-content/60">
            Range prices (token1 per token0):{" "}
            <span className="font-mono">
              {lowerPrice} to {upperPrice}
            </span>
          </p>
        ) : null}
        <p className="mt-1 text-xs text-base-content/60">
          {decimals0 !== null || decimals1 !== null
            ? "Amounts are formatted with the token decimals from the index."
            : "Amounts are raw base units because the index did not supply token decimals for this pool."}
        </p>

        <div className="mt-6 border-t border-base-300 pt-4">
          <p className="text-xs font-medium uppercase tracking-wide text-base-content/60">
            {decimals0 !== null || decimals1 !== null ? "Earned fees (indexer-reported)" : "Earned fees · raw units"}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <span>Token 0: {formatAmount(position.feesEarnedToken0, decimals0)}</span>
            <span>Token 1: {formatAmount(position.feesEarnedToken1, decimals1)}</span>
          </div>
        </div>

        <div className="mt-4 rounded-box bg-base-300/50 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-base-content/60">
            {decimals0 !== null || decimals1 !== null ? "Indexed cost basis" : "Indexed cost basis · raw units"}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <span>Token 0: {formatCostBasis(position.costBasisToken0, decimals0)}</span>
            <span>Token 1: {formatCostBasis(position.costBasisToken1, decimals1)}</span>
          </div>
          <p className="mt-1 text-xs text-base-content/60">
            USD PnL is calculated after price snapshots are available for this indexed position. Amounts and earned fees
            above are indexer-reported token amounts, not a USD valuation, so no profit or loss figure is estimated
            here.
          </p>
        </div>
      </CardBody>
    </Card>
  )
}

function PositionMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-base-content/60">{label}</p>
      <p className="mt-1 break-words font-mono text-sm">{value}</p>
    </div>
  )
}

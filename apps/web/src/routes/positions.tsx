import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { type FormEvent, useEffect, useMemo, useState } from "react"
import { useAccount } from "wagmi"
import { PageHeading } from "../components/positions/PageHeading"
import { PositionValue } from "../components/positions/PositionValue"
import { RangeSelector } from "../components/RangeSelector"
import { TpSlOrdersSection, TpSlPanel } from "../components/tpsl/TpSlPanel"
import { Button } from "../components/ui/Button"
import { Card, CardBody, CardTitle } from "../components/ui/Card"
import { Input } from "../components/ui/Input"
import { PageHeader } from "../components/ui/PageHeader"
import { requestWalletConnect } from "../components/WalletConnect"
import { API_URL, fetchTokenByAddress, isRecord } from "../lib/api"
import {
  formatGroupedInteger,
  formatRawTokenAmount,
  formatTickPrice,
  getRangeStatus,
  RANGE_STATUS_LABELS,
  type RangeStatus,
} from "../lib/liquidity"
import { PROTOCOL_FEE_PERCENT_LABEL } from "../lib/protocol-fee"
import {
  buildRebalanceIntent,
  firstRebalanceValidationError,
  type RebalanceFormValues,
  type RebalancePosition,
  validateRebalanceForm,
} from "../lib/rebalance"
import { fetchPoolForTpSl } from "../lib/tp-sl-api"

export const Route = createFileRoute("/positions")({
  component: PositionsPage,
})

const initialValues: RebalanceFormValues = {
  lowerTick: "-1200",
  upperTick: "1200",
  slippage: "0.5",
  deadline: "1800",
}

const SLIPPAGE_PRESETS = ["0.1", "0.5", "1.0"] as const

export interface IndexedPosition {
  readonly id: number
  readonly poolId: string
  readonly tickSpacing: number
  readonly tickLower: number
  readonly tickUpper: number
  readonly liquidity: string
  /** Index join fields, present when the pool row exists for this position. */
  readonly amount0?: string | undefined
  readonly amount1?: string | undefined
  readonly feesEarnedToken0?: string | undefined
  readonly feesEarnedToken1?: string | undefined
  readonly protocol?: "v3" | "v4" | null | undefined
  readonly poolFee?: number | null | undefined
  readonly poolCurrentTick?: number | null | undefined
  readonly poolToken0Decimals?: number | null | undefined
  readonly poolToken1Decimals?: number | null | undefined
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string"
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "number"
}

function isIndexedPosition(value: unknown): value is IndexedPosition {
  if (!isRecord(value)) return false
  const position = value
  return (
    typeof position.id === "number" &&
    typeof position.poolId === "string" &&
    typeof position.tickSpacing === "number" &&
    typeof position.tickLower === "number" &&
    typeof position.tickUpper === "number" &&
    typeof position.liquidity === "string" &&
    isOptionalString(position.amount0) &&
    isOptionalString(position.amount1) &&
    isOptionalString(position.feesEarnedToken0) &&
    isOptionalString(position.feesEarnedToken1) &&
    (position.protocol === undefined ||
      position.protocol === null ||
      position.protocol === "v3" ||
      position.protocol === "v4") &&
    isOptionalNumber(position.poolFee) &&
    isOptionalNumber(position.poolCurrentTick) &&
    isOptionalNumber(position.poolToken0Decimals) &&
    isOptionalNumber(position.poolToken1Decimals)
  )
}

function isIndexedPositionResponse(value: unknown): value is { readonly positions: readonly IndexedPosition[] } {
  if (!isRecord(value)) return false
  const positions = value.positions
  return Array.isArray(positions) && positions.every(isIndexedPosition)
}

function toRebalancePosition(position: IndexedPosition): RebalancePosition {
  return {
    positionId: `#${position.id}`,
    poolId: position.poolId,
    pair: "Token 0 / Token 1",
    token0: "Token 0",
    token1: "Token 1",
    currentLowerTick: position.tickLower,
    currentUpperTick: position.tickUpper,
    tickSpacing: position.tickSpacing,
    liquidity: position.liquidity,
  }
}

export function selectIndexedPosition(
  positions: readonly IndexedPosition[],
  selectedId: number | null,
): IndexedPosition | null {
  return positions.find((position) => position.id === selectedId) ?? positions[0] ?? null
}

export type PositionStatusFilter = "all" | RangeStatus
export type PositionSort = "index" | "newest" | "oldest" | "liquidity_desc" | "width_desc"

function positionRangeStatus(position: IndexedPosition): RangeStatus {
  return getRangeStatus(position.poolCurrentTick ?? null, position.tickLower, position.tickUpper)
}

function compareLiquidityDesc(a: IndexedPosition, b: IndexedPosition): number {
  try {
    const left = BigInt(a.liquidity)
    const right = BigInt(b.liquidity)
    return right > left ? 1 : right < left ? -1 : 0
  } catch {
    return 0
  }
}

/**
 * Filter and sort indexed positions for the card list. Search matches pool
 * id or `#id`; status uses the indexed pool current tick when present and
 * otherwise groups under "unknown". Default order preserves index order.
 */
export function filterSortIndexedPositions(
  positions: readonly IndexedPosition[],
  input: { readonly query: string; readonly status: PositionStatusFilter; readonly sort: PositionSort },
): readonly IndexedPosition[] {
  const query = input.query.trim().toLowerCase()
  const filtered = positions.filter((position) => {
    if (query !== "" && !position.poolId.toLowerCase().includes(query) && !`#${position.id}`.includes(query)) {
      return false
    }
    if (input.status !== "all" && positionRangeStatus(position) !== input.status) return false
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

function formatPositionAmount(raw: string | undefined, decimals: number | null | undefined): string | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null
  return decimals !== null && decimals !== undefined ? formatRawTokenAmount(raw, decimals) : raw
}

function PositionsPage() {
  const { address, isConnected } = useAccount()
  const [positions, setPositions] = useState<IndexedPosition[]>([])
  const [isPending, setIsPending] = useState(false)
  const [hasError, setHasError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedPositionId, setSelectedPositionId] = useState<number | null>(null)
  const [values, setValues] = useState<RebalanceFormValues>(initialValues)
  const [submitted, setSubmitted] = useState(false)
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<PositionStatusFilter>("all")
  const [sort, setSort] = useState<PositionSort>("index")
  const indexedSelectedPosition = selectIndexedPosition(positions, selectedPositionId)
  const visiblePositions = useMemo(
    () => filterSortIndexedPositions(positions, { query, status: statusFilter, sort }),
    [positions, query, statusFilter, sort],
  )
  // Memoized: a fresh object per render would bust the validation/intent
  // memos below on every unrelated re-render (e.g. each form keystroke).
  const selectedPosition = useMemo(
    () => (indexedSelectedPosition ? toRebalancePosition(indexedSelectedPosition) : null),
    [indexedSelectedPosition],
  )
  const validation = useMemo(
    () => validateRebalanceForm(values, selectedPosition?.tickSpacing ?? 60),
    [values, selectedPosition],
  )
  const validationError = useMemo(() => firstRebalanceValidationError(validation), [validation])
  const intent = useMemo(
    () => (validation.valid && selectedPosition ? buildRebalanceIntent(selectedPosition, values) : null),
    [validation.valid, selectedPosition, values],
  )
  // TP/SL needs the selected position's PoolKey + token decimals, which the
  // positions index does not carry; load them like the pool detail page does.
  const tpSlPoolQuery = useQuery({
    queryKey: ["position-pool", selectedPosition?.poolId ?? ""],
    queryFn: ({ signal }) =>
      selectedPosition ? fetchPoolForTpSl(selectedPosition.poolId, signal) : Promise.resolve(null),
    enabled: selectedPosition !== null,
    staleTime: 30_000,
  })
  const tpSlPool = tpSlPoolQuery.data ?? null
  const tpToken0Query = useQuery({
    queryKey: ["token", tpSlPool?.token0Address],
    queryFn: ({ signal }) => (tpSlPool ? fetchTokenByAddress(tpSlPool.token0Address, signal) : Promise.resolve(null)),
    enabled: tpSlPool !== null,
    staleTime: 60_000,
  })
  const tpToken1Query = useQuery({
    queryKey: ["token", tpSlPool?.token1Address],
    queryFn: ({ signal }) => (tpSlPool ? fetchTokenByAddress(tpSlPool.token1Address, signal) : Promise.resolve(null)),
    enabled: tpSlPool !== null,
    staleTime: 60_000,
  })
  const token0Decimals = tpToken0Query.data?.decimals ?? indexedSelectedPosition?.poolToken0Decimals ?? null
  const token1Decimals = tpToken1Query.data?.decimals ?? indexedSelectedPosition?.poolToken1Decimals ?? null
  const selectedRangeStatus = indexedSelectedPosition ? positionRangeStatus(indexedSelectedPosition) : "unknown"
  const selectorCurrentTick =
    indexedSelectedPosition?.poolCurrentTick ??
    tpSlPool?.currentTick ??
    (indexedSelectedPosition
      ? Math.floor((indexedSelectedPosition.tickLower + indexedSelectedPosition.tickUpper) / 2)
      : 0)

  useEffect(() => {
    if (!isConnected || !address) {
      setPositions([])
      setSelectedPositionId(null)
      setHasError(false)
      return
    }
    const controller = new AbortController()
    let active = true
    setIsPending(true)
    setHasError(false)
    fetch(`${API_URL}/users/${encodeURIComponent(address)}/positions?refresh=${reloadKey}`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      })
      .then((response: unknown) => {
        if (!isIndexedPositionResponse(response)) throw new Error("Unexpected positions response")
        if (!active) return
        setPositions([...response.positions])
        setSelectedPositionId((current) =>
          response.positions.some((position) => position.id === current)
            ? current
            : (response.positions[0]?.id ?? null),
        )
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return
        if (active) {
          setPositions([])
          setSelectedPositionId(null)
          setHasError(true)
        }
      })
      .finally(() => {
        if (active) setIsPending(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [address, isConnected, reloadKey])

  const updateValue = (field: keyof RebalanceFormValues, value: string) => {
    setSubmitted(false)
    setValues((current) => ({ ...current, [field]: value }))
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
  }

  const clearFilters = () => {
    setQuery("")
    setStatusFilter("all")
    setSort("index")
  }

  if (!isConnected) {
    return (
      <div className="mx-auto max-w-5xl space-y-6 py-6">
        <PageHeading />
        <Card>
          <CardBody className="items-center py-12 text-center">
            <span className="badge badge-primary badge-outline">Wallet required</span>
            <CardTitle className="mt-3">Connect your wallet</CardTitle>
            <p className="max-w-md text-base-content/60">Your indexed positions will appear here after connection.</p>
            <button type="button" className="btn btn-primary mt-2" onClick={() => requestWalletConnect()}>
              Connect wallet
            </button>
          </CardBody>
        </Card>
      </div>
    )
  }

  if (isPending) {
    return (
      <div className="mx-auto max-w-5xl space-y-6 py-6">
        <PageHeading />
        <Card>
          <CardBody className="items-center py-12 text-center">
            <span className="loading loading-spinner loading-lg text-primary" aria-hidden="true" />
            <p className="mt-3 text-base-content/60" role="status">
              Loading your indexed positions…
            </p>
          </CardBody>
        </Card>
      </div>
    )
  }

  if (hasError || !selectedPosition || !indexedSelectedPosition) {
    return (
      <div className="mx-auto max-w-5xl space-y-6 py-6">
        <PageHeading />
        <Card>
          <CardBody className="items-center py-12 text-center">
            <CardTitle>{hasError ? "Couldn’t load positions" : "No indexed positions yet"}</CardTitle>
            <p className="max-w-md text-sm text-base-content/60">
              {hasError
                ? "The positions index could not be loaded. Check your connection and try again. If this keeps happening, the index may be unavailable for your address yet."
                : "Provide liquidity first, then return here to rebalance it. New positions appear here once the index records them."}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {hasError ? (
                <Button type="button" variant="primary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                  Retry
                </Button>
              ) : (
                <Link to="/pools" search={{ sortBy: "tvl", filterToken: "" }} className="btn btn-primary btn-sm">
                  Browse pools
                </Link>
              )}
            </div>
          </CardBody>
        </Card>
        {address ? <TpSlOrdersSection userAddress={address} /> : null}
      </div>
    )
  }

  const selectedAmount0 = formatPositionAmount(indexedSelectedPosition.amount0, token0Decimals)
  const selectedAmount1 = formatPositionAmount(indexedSelectedPosition.amount1, token1Decimals)
  const selectedFees0 = formatPositionAmount(indexedSelectedPosition.feesEarnedToken0, token0Decimals)
  const selectedFees1 = formatPositionAmount(indexedSelectedPosition.feesEarnedToken1, token1Decimals)
  const selectedLowerPrice =
    token0Decimals !== null && token1Decimals !== null
      ? formatTickPrice(indexedSelectedPosition.tickLower, token0Decimals, token1Decimals)
      : null
  const selectedUpperPrice =
    token0Decimals !== null && token1Decimals !== null
      ? formatTickPrice(indexedSelectedPosition.tickUpper, token0Decimals, token1Decimals)
      : null
  const selectedPoolFee = indexedSelectedPosition.poolFee ?? tpSlPool?.fee ?? null

  return (
    <div className="mx-auto max-w-5xl space-y-6 py-6">
      <PageHeader
        title="Positions"
        eyebrow="Indexed position"
        description="Prepare a protected close, collect, and re-mint sequence for a position you control."
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
            Refresh positions
          </Button>
        }
      />

      <section aria-label="Your indexed positions" className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block min-w-0">
            <span className="mb-1.5 block text-sm font-medium text-base-content/80">Search positions</span>
            <input
              id="positions-search"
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
              id="positions-status-filter"
              className="select w-full"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as PositionStatusFilter)}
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
              id="positions-sort"
              className="select w-full"
              value={sort}
              onChange={(event) => setSort(event.target.value as PositionSort)}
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
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visiblePositions.map((position) => (
              <PositionSummaryCard
                key={position.id}
                position={position}
                isSelected={position.id === indexedSelectedPosition.id}
                onSelect={() => setSelectedPositionId(position.id)}
              />
            ))}
          </div>
        )}
      </section>

      <Card>
        <CardBody>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-wide text-base-content/50">Selected position</p>
              <CardTitle className="mt-1">{selectedPosition.pair}</CardTitle>
              <p className="break-all font-mono text-xs text-base-content/60">
                {selectedPosition.positionId} · {selectedPosition.poolId}
              </p>
              {tpToken0Query.data && tpToken1Query.data ? (
                <p className="mt-1 text-xs text-base-content/60">
                  Pool tokens: {tpToken0Query.data.symbol} / {tpToken1Query.data.symbol}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap gap-1">
              <span className={`badge ${selectedRangeStatus === "in_range" ? "badge-success" : "badge-ghost"}`}>
                {RANGE_STATUS_LABELS[selectedRangeStatus]}
              </span>
              <span className="badge badge-success badge-outline">From position index</span>
            </div>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <PositionValue
              label="Current range"
              value={`${selectedPosition.currentLowerTick} to ${selectedPosition.currentUpperTick}`}
            />
            <PositionValue label="Liquidity (pool units)" value={formatGroupedInteger(selectedPosition.liquidity)} />
            <PositionValue label="Tick spacing" value={`${selectedPosition.tickSpacing}`} mono />
          </div>
          {selectedLowerPrice !== null && selectedUpperPrice !== null ? (
            <p className="mt-3 text-xs text-base-content/60">
              Range prices (token1 per token0):{" "}
              <span className="font-mono">
                {selectedLowerPrice} to {selectedUpperPrice}
              </span>
            </p>
          ) : null}
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            {selectedPoolFee !== null ? (
              <div>
                <dt className="text-xs text-base-content/60">Pool fee (to LPs)</dt>
                <dd className="mt-0.5 font-mono">{(selectedPoolFee / 10_000).toFixed(2)}%</dd>
              </div>
            ) : null}
            {indexedSelectedPosition.protocol ? (
              <div>
                <dt className="text-xs text-base-content/60">Protocol</dt>
                <dd className="mt-0.5">Uniswap {indexedSelectedPosition.protocol}</dd>
              </div>
            ) : null}
            {selectedAmount0 !== null ? (
              <div>
                <dt className="text-xs text-base-content/60">
                  Token 0 amount{token0Decimals !== null ? "" : " · raw units"}
                </dt>
                <dd className="mt-0.5 font-mono">{selectedAmount0}</dd>
              </div>
            ) : null}
            {selectedAmount1 !== null ? (
              <div>
                <dt className="text-xs text-base-content/60">
                  Token 1 amount{token1Decimals !== null ? "" : " · raw units"}
                </dt>
                <dd className="mt-0.5 font-mono">{selectedAmount1}</dd>
              </div>
            ) : null}
            {selectedFees0 !== null ? (
              <div>
                <dt className="text-xs text-base-content/60">
                  Earned fees token 0{token0Decimals !== null ? "" : " · raw units"}
                </dt>
                <dd className="mt-0.5 font-mono">{selectedFees0}</dd>
              </div>
            ) : null}
            {selectedFees1 !== null ? (
              <div>
                <dt className="text-xs text-base-content/60">
                  Earned fees token 1{token1Decimals !== null ? "" : " · raw units"}
                </dt>
                <dd className="mt-0.5 font-mono">{selectedFees1}</dd>
              </div>
            ) : null}
          </dl>
          <p className="mt-3 text-xs text-base-content/60">
            Earned fees and amounts are indexer-reported token amounts. No USD profit or loss is estimated on this page.
          </p>
        </CardBody>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardBody>
            <CardTitle>New range and protection</CardTitle>
            <p className="mb-2 text-sm text-base-content/60">
              Values are collected into an intent only. No calldata is created in this phase.
            </p>
            <form className="space-y-4" onSubmit={handleSubmit}>
              <RangeSelector
                currentTick={selectorCurrentTick}
                lowerTick={parseTickInput(values.lowerTick, indexedSelectedPosition.tickLower)}
                tickSpacing={indexedSelectedPosition.tickSpacing}
                upperTick={parseTickInput(values.upperTick, indexedSelectedPosition.tickUpper)}
                {...(token0Decimals !== null ? { token0Decimals } : {})}
                {...(token1Decimals !== null ? { token1Decimals } : {})}
                onChange={({ lowerTick, upperTick }) => {
                  setSubmitted(false)
                  setValues((current) => ({ ...current, lowerTick: String(lowerTick), upperTick: String(upperTick) }))
                }}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  id="rebalance-lower-tick"
                  label="New lower tick"
                  type="number"
                  step={selectedPosition.tickSpacing}
                  value={values.lowerTick}
                  {...inputError(validation.errors.lowerTick)}
                  onChange={(event) => updateValue("lowerTick", event.target.value)}
                />
                <Input
                  id="rebalance-upper-tick"
                  label="New upper tick"
                  type="number"
                  step={selectedPosition.tickSpacing}
                  value={values.upperTick}
                  {...inputError(validation.errors.upperTick)}
                  onChange={(event) => updateValue("upperTick", event.target.value)}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  id="rebalance-slippage"
                  label="Max slippage (%)"
                  type="number"
                  min="0"
                  max="5"
                  step="0.1"
                  value={values.slippage}
                  {...inputError(validation.errors.slippage)}
                  onChange={(event) => updateValue("slippage", event.target.value)}
                />
                <Input
                  id="rebalance-deadline"
                  label="Deadline (seconds)"
                  type="number"
                  min="60"
                  max="86400"
                  step="60"
                  value={values.deadline}
                  {...inputError(validation.errors.deadline)}
                  onChange={(event) => updateValue("deadline", event.target.value)}
                />
              </div>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Slippage presets</legend>
                <div className="flex flex-wrap gap-2">
                  {SLIPPAGE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`btn btn-sm ${values.slippage === preset ? "btn-primary" : "btn-ghost"}`}
                      aria-pressed={values.slippage === preset}
                      onClick={() => updateValue("slippage", preset)}
                    >
                      {preset}%
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-base-content/60">
                  Slippage caps how far the re-mint amounts may move from the quoted intent. Minting protects the
                  amounts, so a tight value can make execution fail instead of filling at a worse price.
                </p>
              </fieldset>
              {!validation.valid && validationError ? (
                <p className="text-sm text-error" role="status">
                  Prepare rebalance intent is unavailable: {validationError}
                </p>
              ) : null}
              <button type="submit" className="btn btn-primary w-full" disabled={!validation.valid}>
                Prepare rebalance intent
              </button>
              {submitted && intent ? (
                <p className="text-sm text-warning" role="status">
                  Intent prepared locally. Execution remains unavailable until deployed manager/router configuration
                  exists.
                </p>
              ) : null}
            </form>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <div className="flex items-center justify-between gap-3">
              <CardTitle>Execution sequence</CardTitle>
              <span className="badge badge-warning badge-outline">Unavailable</span>
            </div>
            <p className="mt-2 text-sm text-base-content/60">
              The builder preserves ordering and user constraints, but does not submit a transaction.
            </p>
            <ol className="mt-5 space-y-4">
              {[
                ["01", "Close", "Burn the selected position liquidity."],
                ["02", "Collect", "Collect the position tokens and accrued fees."],
                ["03", "Re-mint", "Mint the position using the new tick range."],
              ].map(([number, title, description]) => (
                <li className="flex gap-3" key={number}>
                  <span className="badge badge-primary badge-outline font-mono">{number}</span>
                  <div>
                    <p className="font-medium">{title}</p>
                    <p className="text-sm text-base-content/60">{description}</p>
                    <p className="text-xs text-base-content/50">Not submitted</p>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-4 rounded-box border border-base-300 bg-base-100 p-3 text-xs text-base-content/60">
              <span className="font-medium text-base-content">Protocol fee: Free.</span> Rebalance (close · collect ·
              re-mint) pays no {PROTOCOL_FEE_PERCENT_LABEL} entry fee. That fee applies only to new deposits routed
              through the AetherDEX router or the v3 zap executor.
            </p>
            <div className="alert alert-warning mt-6 items-start text-sm">
              <span>
                Execution unavailable until deployed manager/router config exists. A transaction hash or success state
                will not be shown here.
              </span>
            </div>
            {intent ? (
              <div className="mt-4 rounded-box border border-base-300 p-3 text-xs text-base-content/60">
                <p className="font-mono">
                  Range: {intent.newRange.lowerTick} to {intent.newRange.upperTick}
                </p>
                <p className="font-mono">
                  Protection: {intent.slippageBps} bps · {intent.deadlineSeconds}s
                </p>
                <p className="font-mono">Protocol fee: 0% on rebalance</p>
              </div>
            ) : null}
          </CardBody>
        </Card>
      </div>

      {address ? (
        <TpSlPanel
          userAddress={address}
          selectedPoolId={selectedPosition.poolId}
          pool={tpSlPool}
          poolPending={tpSlPoolQuery.isPending}
          poolError={tpSlPoolQuery.isError ? "The pool index could not be loaded for this position." : null}
          onRetryPool={() => void tpSlPoolQuery.refetch()}
          token0={tpToken0Query.data ?? null}
          token1={tpToken1Query.data ?? null}
          tokensPending={tpSlPool !== null && (tpToken0Query.isPending || tpToken1Query.isPending)}
        />
      ) : null}
    </div>
  )
}

function PositionSummaryCard({
  position,
  isSelected,
  onSelect,
}: {
  readonly position: IndexedPosition
  readonly isSelected: boolean
  readonly onSelect: () => void
}) {
  const status = positionRangeStatus(position)
  const amount0 = formatPositionAmount(position.amount0, position.poolToken0Decimals ?? null)
  const amount1 = formatPositionAmount(position.amount1, position.poolToken1Decimals ?? null)
  const fees0 = formatPositionAmount(position.feesEarnedToken0, position.poolToken0Decimals ?? null)
  const fees1 = formatPositionAmount(position.feesEarnedToken1, position.poolToken1Decimals ?? null)

  return (
    <Card className={isSelected ? "border-primary" : undefined}>
      <CardBody>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium">Position #{position.id}</p>
            <p className="mt-0.5 break-all font-mono text-xs text-base-content/60" title={position.poolId}>
              {position.poolId}
            </p>
          </div>
          {isSelected ? <span className="badge badge-primary shrink-0">Selected</span> : null}
        </div>
        <div className="mt-3 flex flex-wrap gap-1">
          <span className={`badge badge-sm ${status === "in_range" ? "badge-success" : "badge-ghost"}`}>
            {RANGE_STATUS_LABELS[status]}
          </span>
          {position.poolFee !== null && position.poolFee !== undefined ? (
            <span className="badge badge-ghost badge-sm">
              {(position.poolFee / 10_000).toFixed(2)}% pool fee (to LPs)
            </span>
          ) : null}
          {position.protocol ? <span className="badge badge-ghost badge-sm">Uniswap {position.protocol}</span> : null}
        </div>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-base-content/60">Range</dt>
            <dd className="font-mono">
              {position.tickLower} to {position.tickUpper}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-base-content/60">Liquidity</dt>
            <dd className="break-all font-mono text-xs">{formatGroupedInteger(position.liquidity)}</dd>
          </div>
          {amount0 !== null ? (
            <div className="flex justify-between gap-3">
              <dt className="text-base-content/60">
                Token 0 amount
                {position.poolToken0Decimals !== null && position.poolToken0Decimals !== undefined ? "" : " · raw"}
              </dt>
              <dd className="break-all font-mono text-xs">{amount0}</dd>
            </div>
          ) : null}
          {amount1 !== null ? (
            <div className="flex justify-between gap-3">
              <dt className="text-base-content/60">
                Token 1 amount
                {position.poolToken1Decimals !== null && position.poolToken1Decimals !== undefined ? "" : " · raw"}
              </dt>
              <dd className="break-all font-mono text-xs">{amount1}</dd>
            </div>
          ) : null}
          {fees0 !== null || fees1 !== null ? (
            <div className="flex justify-between gap-3">
              <dt className="text-base-content/60">Earned fees</dt>
              <dd className="font-mono text-xs">
                {fees0 ?? "not reported"} / {fees1 ?? "not reported"}
              </dd>
            </div>
          ) : null}
        </dl>
        <Button
          type="button"
          variant={isSelected ? "primary" : "outline"}
          size="sm"
          className="mt-4 w-full"
          aria-label={`Select position #${position.id}`}
          aria-pressed={isSelected}
          disabled={isSelected}
          onClick={onSelect}
        >
          {isSelected ? "Selected for rebalance" : "Select for rebalance"}
        </Button>
      </CardBody>
    </Card>
  )
}

function parseTickInput(value: string, fallback: number): number {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : fallback
}

function inputError(error: string | undefined): { readonly error: string } | Record<string, never> {
  return error ? { error } : {}
}

import {
  dataStatusLabel,
  formatRawAmount,
  formatUsd,
  formatWeiAsNative,
  gapLabel,
  type ProfitabilityPosition,
} from "../../lib/profitability"
import { Card, CardBody, CardTitle } from "../ui/Card"

function tokenLabel(symbol: string | null, leg: string): string {
  return symbol ? `${leg} (${symbol})` : leg
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-base-content/60">{label}</p>
      <p className="mt-1 break-words font-mono text-sm">{value}</p>
    </div>
  )
}

function AmountGroup({
  title,
  token0,
  token1,
  value0,
  value1,
}: {
  title: string
  token0: string
  token1: string
  value0: string
  value1: string
}) {
  return (
    <div>
      <p className="text-xs text-base-content/60">{title}</p>
      <div className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span>
          {token0}: <span className="font-mono">{value0}</span>
        </span>
        <span>
          {token1}: <span className="font-mono">{value1}</span>
        </span>
      </div>
    </div>
  )
}

export function ProfitabilityPositionCard({ position }: { position: ProfitabilityPosition }) {
  const token0 = tokenLabel(position.poolToken0Symbol, "Token 0")
  const token1 = tokenLabel(position.poolToken1Symbol, "Token 1")
  const nativeGas = formatWeiAsNative(position.gasCostWeiTotal)
  const statusBadge =
    position.dataStatus === "ready"
      ? "badge-success badge-outline"
      : position.dataStatus === "partial"
        ? "badge-warning badge-outline"
        : "badge-warning badge-outline"

  return (
    <Card>
      <CardBody>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs text-base-content/60">
              {position.protocol === "v3" ? "Uniswap v3 position" : "Uniswap v4 position"}
              {position.tokenId ? ` · token ${position.tokenId}` : " · token id not indexed"}
            </p>
            <CardTitle className="mt-1 truncate font-mono text-sm">
              <span title={position.poolId}>{position.poolId}</span>
            </CardTitle>
          </div>
          <span className={`badge badge-outline shrink-0 ${statusBadge}`}>{dataStatusLabel(position.dataStatus)}</span>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Metric label="Tick range" value={`${position.tickLower} to ${position.tickUpper}`} />
          <Metric
            label="Entry tick"
            value={position.entryTick === null ? "Not indexed yet" : String(position.entryTick)}
          />
          <Metric
            label="Current pool tick"
            value={position.poolCurrentTick === null ? "Not indexed yet" : String(position.poolCurrentTick)}
          />
          <Metric
            label="Tick move from entry"
            value={position.tickMoveFromEntry === null ? "Not indexed yet" : String(position.tickMoveFromEntry)}
          />
        </div>
        <p className="mt-2 text-sm text-base-content/70">
          {position.inRange === null
            ? "In-range status is unknown because the current pool tick is not indexed."
            : position.inRange
              ? "Current tick is inside this range."
              : "Current tick is outside this range, so this position is not earning fees right now."}
        </p>

        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-base-300 pt-4 sm:grid-cols-2">
          <AmountGroup
            title="Deposited · raw token units"
            token0={token0}
            token1={token1}
            value0={formatRawAmount(position.depositedAmount0)}
            value1={formatRawAmount(position.depositedAmount1)}
          />
          <AmountGroup
            title="Current amounts · raw token units"
            token0={token0}
            token1={token1}
            value0={formatRawAmount(position.amount0)}
            value1={formatRawAmount(position.amount1)}
          />
          <AmountGroup
            title="Collected fees · raw token units"
            token0={token0}
            token1={token1}
            value0={formatRawAmount(position.feesCollectedToken0)}
            value1={formatRawAmount(position.feesCollectedToken1)}
          />
          <AmountGroup
            title="Indexed fees earned · raw token units"
            token0={token0}
            token1={token1}
            value0={formatRawAmount(position.feesEarnedToken0)}
            value1={formatRawAmount(position.feesEarnedToken1)}
          />
          <AmountGroup
            title="Remaining cost basis · raw token units"
            token0={token0}
            token1={token1}
            value0={formatRawAmount(position.costBasisToken0)}
            value1={formatRawAmount(position.costBasisToken1)}
          />
          <AmountGroup
            title="Indexed USD values"
            token0="Fees"
            token1="Cost basis"
            value0={formatUsd(position.feesUsd)}
            value1={formatUsd(position.costBasisUsd)}
          />
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-base-300 pt-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-base-content/60">Known gas for this position</p>
            <p className="mt-1 break-words font-mono text-sm">
              {position.gasCostWeiTotal === null
                ? "Not indexed yet"
                : `${position.gasCostWeiTotal} wei (${nativeGas} native token)`}
            </p>
            <p className="mt-1 text-xs text-base-content/60">
              From {position.gasKnownEventCount} of {position.gasEventCount} indexed events. Gas is shown separately
              because it is paid in the chain native token, not in the pool tokens.
            </p>
          </div>
          <div>
            <p className="text-xs text-base-content/60">Pool activity in the retained 24 hour window</p>
            <p className="mt-1 text-sm">
              {position.pool24h.swapCount24h} retained swaps. Estimated pool fees:{" "}
              <span className="font-mono">{position.pool24h.estimatedFeesToken0_24h}</span> {token0},{" "}
              <span className="font-mono">{position.pool24h.estimatedFeesToken1_24h}</span> {token1} (raw token units).
            </p>
            <p className="mt-1 text-xs text-base-content/60">
              Estimated from retained swap amounts and the pool fee tier. This is pool-wide activity, not this position
              share.
            </p>
          </div>
        </div>

        {position.dataGaps.length > 0 ? (
          <div className="mt-4 rounded-box bg-base-300/50 p-3">
            <p className="text-xs font-medium text-base-content/70">Missing indexed data</p>
            <ul className="mt-1 list-disc pl-5 text-sm text-base-content/70">
              {position.dataGaps.map((gap) => (
                <li key={gap}>{gapLabel(gap)}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardBody>
    </Card>
  )
}

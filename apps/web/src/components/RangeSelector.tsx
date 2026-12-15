import { memo, useMemo } from "react"
import {
  formatTickPrice,
  formatTickRangeWidth,
  getRangeStatus,
  RANGE_STATUS_LABELS,
  RANGE_WINDOW_SPACINGS,
} from "../lib/liquidity"

/** Cap on rendered depth bars: past this, buckets of ticks share one bar. */
const MAX_DEPTH_BARS = 120

interface RangeSelectorProps {
  readonly currentTick: number
  readonly tickSpacing: number
  readonly lowerTick: number
  readonly upperTick: number
  readonly liquidityDistribution?: readonly number[] | undefined
  readonly token0Decimals?: number | undefined
  readonly token1Decimals?: number | undefined
  readonly onChange: (range: { readonly lowerTick: number; readonly upperTick: number }) => void
}

export const RangeSelector = memo(function RangeSelector({
  currentTick,
  tickSpacing,
  lowerTick,
  upperTick,
  liquidityDistribution,
  token0Decimals,
  token1Decimals,
  onChange,
}: RangeSelectorProps) {
  const spacing = Math.max(1, tickSpacing)
  const minimum = snap(Math.floor(currentTick / spacing) * spacing - spacing * RANGE_WINDOW_SPACINGS, spacing)
  const maximum = minimum + spacing * RANGE_WINDOW_SPACINGS * 2
  const lower = clamp(snap(lowerTick, spacing), minimum, maximum - spacing)
  const upper = clamp(snap(upperTick, spacing), lower + spacing, maximum)
  // Normalize raw depth values (any scale, e.g. 1e18 wei amounts) to 0-100%
  // relative to the tallest bar so the curve isn't silently flattened.
  // Computed once per distribution (not per slider tick): loop-max instead
  // of spreading the array into Math.max args, and bucketed to at most
  // MAX_DEPTH_BARS bars so DOM/React-element count stays bounded no matter
  // how many tick buckets the caller passes.
  const barHeights = useMemo<readonly number[] | null>(() => {
    if (!liquidityDistribution || liquidityDistribution.length === 0) return null
    let maxDepth = 0
    for (const value of liquidityDistribution) {
      if (value > maxDepth) maxDepth = value
    }
    const toPercent = (value: number): number => (maxDepth > 0 ? clamp((value / maxDepth) * 100, 0, 100) : 0)
    if (liquidityDistribution.length <= MAX_DEPTH_BARS) {
      return liquidityDistribution.map(toPercent)
    }
    const bucketSize = Math.ceil(liquidityDistribution.length / MAX_DEPTH_BARS)
    const heights: number[] = []
    for (let start = 0; start < liquidityDistribution.length; start += bucketSize) {
      let bucketMax = 0
      const end = Math.min(start + bucketSize, liquidityDistribution.length)
      for (let index = start; index < end; index++) {
        const value = liquidityDistribution[index] ?? 0
        if (value > bucketMax) bucketMax = value
      }
      heights.push(toPercent(bucketMax))
    }
    return heights
  }, [liquidityDistribution])
  // A present-but-all-zero distribution is verified data (the window really
  // is empty), which must not render as blank bars or the unavailable text.
  const windowEmpty = barHeights !== null && barHeights.every((height) => height === 0)
  const lowerPrice =
    token0Decimals !== undefined && token1Decimals !== undefined
      ? formatTickPrice(lower, token0Decimals, token1Decimals)
      : null
  const upperPrice =
    token0Decimals !== undefined && token1Decimals !== undefined
      ? formatTickPrice(upper, token0Decimals, token1Decimals)
      : null
  const currentPrice =
    token0Decimals !== undefined && token1Decimals !== undefined
      ? formatTickPrice(currentTick, token0Decimals, token1Decimals)
      : null
  const rangeWidth =
    token0Decimals !== undefined && token1Decimals !== undefined
      ? formatTickRangeWidth(lower, upper, token0Decimals, token1Decimals)
      : null
  const rangeStatus = getRangeStatus(currentTick, lower, upper)

  return (
    <fieldset className="rounded-box border border-base-300 bg-base-200/35 p-3" aria-label="Visual price range">
      <div className="mb-3 flex items-center justify-between gap-3 text-xs">
        <span className="font-medium text-base-content/70">Visual range selector</span>
        <span className="font-mono text-base-content/55">
          Current {currentTick}
          {currentPrice ? ` · ${currentPrice}` : ""}
        </span>
      </div>
      <div className="relative h-28 overflow-hidden rounded-box border border-base-300 bg-base-100 px-3 pb-3 pt-5">
        {barHeights && barHeights.length > 0 && !windowEmpty ? (
          <div
            className="absolute inset-x-3 bottom-3 flex h-14 items-end gap-1 opacity-70"
            aria-label="Pool liquidity depth"
            role="img"
          >
            {barHeights.map((height, index) => (
              <span
                className="min-w-0 flex-1 rounded-t-sm bg-secondary/45"
                key={index}
                style={{ height: `${height}%` }}
              />
            ))}
          </div>
        ) : barHeights ? (
          <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-base-content/50">
            No active liquidity in this range
          </div>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-base-content/50">
            Pool depth data unavailable
          </div>
        )}
        <div className="absolute inset-x-2 bottom-3 top-5" aria-hidden="true">
          <div
            className="h-full rounded-sm border-x-2 border-primary bg-primary/15"
            style={{
              marginLeft: `${percentage(lower, minimum, maximum)}%`,
              marginRight: `${100 - percentage(upper, minimum, maximum)}%`,
            }}
          />
          <div
            className="absolute top-0 h-full w-px bg-primary/80"
            data-current-tick-marker="true"
            style={{
              left: `${percentage(clamp(currentTick, minimum, maximum), minimum, maximum)}%`,
            }}
          />
        </div>
        <input
          aria-label="Lower tick range handle"
          aria-valuetext={lowerPrice ? `Tick ${lower}, price ${lowerPrice}` : `Tick ${lower}`}
          className="range range-primary absolute inset-x-2 top-1 z-10 h-6 [--range-shdw:transparent]"
          max={maximum - spacing}
          min={minimum}
          step={spacing}
          type="range"
          value={lower}
          onChange={(event) =>
            onChange({ lowerTick: Math.min(Number(event.target.value), upper - spacing), upperTick: upper })
          }
        />
        <input
          aria-label="Upper tick range handle"
          aria-valuetext={upperPrice ? `Tick ${upper}, price ${upperPrice}` : `Tick ${upper}`}
          className="range range-primary absolute inset-x-2 top-12 z-10 h-6 [--range-shdw:transparent]"
          max={maximum}
          min={minimum + spacing}
          step={spacing}
          type="range"
          value={upper}
          onChange={(event) =>
            onChange({ lowerTick: lower, upperTick: Math.max(Number(event.target.value), lower + spacing) })
          }
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 font-mono text-xs">
        <span>
          Lower {lower}
          {lowerPrice ? ` · ${lowerPrice}` : ""}
        </span>
        <span className="text-base-content/50">Step {spacing}</span>
        <span>
          Upper {upper}
          {upperPrice ? ` · ${upperPrice}` : ""}
        </span>
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-base-content/70">
        <span className={`badge badge-sm ${rangeStatus === "in_range" ? "badge-success" : "badge-ghost"}`}>
          {RANGE_STATUS_LABELS[rangeStatus]}
        </span>
        {rangeWidth ? <span>Range width {rangeWidth} lower to upper</span> : null}
        <span className="text-base-content/50">Drag either handle, or type the exact ticks below.</span>
      </p>
    </fieldset>
  )
})

function snap(value: number, spacing: number): number {
  return Math.round(value / spacing) * spacing
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function percentage(value: number, minimum: number, maximum: number): number {
  return ((value - minimum) / (maximum - minimum)) * 100
}

import type { V3LiquidityEvent } from "./v3-liquidity-events"

export type V3PositionState = {
  readonly tokenId: string
  readonly ownerAddress: `0x${string}` | null
  readonly isActive: boolean
  readonly liquidity: bigint
  readonly amount0: bigint
  readonly amount1: bigint
  readonly fees0: bigint
  readonly fees1: bigint
  readonly costBasis0: bigint
  readonly costBasis1: bigint
  /** Gross amounts ever deposited (sum of increases); never reduced by decrease/collect. */
  readonly deposited0: bigint
  readonly deposited1: bigint
  /**
   * Principal credited by DecreaseLiquidity and claimable via Collect.
   * A Collect first offsets this owed principal; only the excess is fees.
   * (Counting the whole Collect as fees double-counts burned principal.)
   */
  readonly owed0: bigint
  readonly owed1: bigint
  /** Block of the first IncreaseLiquidity (hold-benchmark entry), or null. */
  readonly entryBlockNumber: number | null
}

export function reduceV3PositionEvents(events: readonly V3LiquidityEvent[]): ReadonlyMap<string, V3PositionState> {
  const states = new Map<string, V3PositionState>()
  const ordered = [...events].sort(
    (left, right) => left.blockNumber - right.blockNumber || left.logIndex - right.logIndex,
  )
  for (const event of ordered) {
    if (event.tokenId === null) continue
    const previous =
      states.get(event.tokenId) ??
      ({
        tokenId: event.tokenId,
        ownerAddress: null,
        isActive: true,
        liquidity: 0n,
        amount0: 0n,
        amount1: 0n,
        fees0: 0n,
        fees1: 0n,
        costBasis0: 0n,
        costBasis1: 0n,
        deposited0: 0n,
        deposited1: 0n,
        owed0: 0n,
        owed1: 0n,
        entryBlockNumber: null,
      } satisfies V3PositionState)
    const next = applyEvent(previous, event)
    if (next !== null) states.set(event.tokenId, next)
  }
  return states
}

function applyEvent(state: V3PositionState, event: V3LiquidityEvent): V3PositionState | null {
  if (event.eventType === "transfer") {
    return { ...state, ownerAddress: event.ownerAddress, isActive: event.ownerAddress !== null }
  }
  if (event.eventType === "collect") {
    // Collect pays out principal already credited by a prior Decrease
    // (tokensOwed) plus accrued fees. Offset owed principal first; only
    // the excess is fee income.
    const claim0 = toBigInt(event.amount0)
    const claim1 = toBigInt(event.amount1)
    let principal0 = claim0
    if (state.owed0 < principal0) principal0 = state.owed0
    let principal1 = claim1
    if (state.owed1 < principal1) principal1 = state.owed1
    return {
      ...state,
      fees0: state.fees0 + (claim0 - principal0),
      fees1: state.fees1 + (claim1 - principal1),
      owed0: state.owed0 - principal0,
      owed1: state.owed1 - principal1,
    }
  }
  const deltaLiquidity = toBigInt(event.liquidityDelta)
  const delta0 = toBigInt(event.amount0)
  const delta1 = toBigInt(event.amount1)
  if (event.eventType === "increase") {
    const liquidity = state.liquidity + deltaLiquidity
    return {
      ...state,
      isActive: state.isActive || liquidity > 0n,
      liquidity,
      amount0: state.amount0 + delta0,
      amount1: state.amount1 + delta1,
      costBasis0: state.costBasis0 + delta0,
      costBasis1: state.costBasis1 + delta1,
      deposited0: state.deposited0 + delta0,
      deposited1: state.deposited1 + delta1,
      entryBlockNumber: state.entryBlockNumber ?? event.blockNumber,
    }
  }
  if (event.eventType === "decrease") {
    if (deltaLiquidity > state.liquidity || delta0 > state.amount0 || delta1 > state.amount1) return null
    const liquidity = state.liquidity - deltaLiquidity
    // Average-cost lot reduction: remaining cost basis scales with the
    // remaining liquidity fraction (full exit => zero remaining basis).
    const costBasis0 = state.liquidity > 0n ? (state.costBasis0 * liquidity) / state.liquidity : state.costBasis0
    const costBasis1 = state.liquidity > 0n ? (state.costBasis1 * liquidity) / state.liquidity : state.costBasis1
    return {
      ...state,
      isActive: liquidity > 0n,
      liquidity,
      amount0: state.amount0 - delta0,
      amount1: state.amount1 - delta1,
      costBasis0,
      costBasis1,
      owed0: state.owed0 + delta0,
      owed1: state.owed1 + delta1,
    }
  }
  return state
}

function toBigInt(value: string | null): bigint {
  return value === null ? 0n : BigInt(value)
}

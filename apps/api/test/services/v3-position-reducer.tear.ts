import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt"
import type { V3LiquidityEvent } from "../../src/services/v3-liquidity-events"
import { reduceV3PositionEvents, type V3PositionState } from "../../src/services/v3-position-reducer"

type Act =
  | { op: "increase"; liquidity: string; amount0: string; amount1: string }
  | { op: "decrease"; liquidity: string; amount0: string; amount1: string }
  | { op: "collect"; amount0: string; amount1: string }

interface Snap {
  hasState: boolean
  liquidity: string
  isActive: boolean
}

const owner = "0x0000000000000000000000000000000000000007" as const
const txHash = `0x${"11".repeat(32)}` as const

function snapshot(state: V3PositionState | undefined): Snap {
  return {
    hasState: state !== undefined,
    liquidity: state?.liquidity.toString() ?? "0",
    isActive: state?.isActive ?? false,
  }
}

const reducer = host<V3LiquidityEvent[], Act, null, Snap>({
  open: () => [],
  act: (events, action) => {
    const base = {
      protocol: "v3" as const,
      txHash,
      logIndex: events.length,
      blockNumber: events.length + 1,
      poolId: null,
      tokenId: "7",
      ownerAddress: owner,
      tickLower: null,
      tickUpper: null,
    }
    if (action.op === "collect") {
      events.push({
        ...base,
        eventType: "collect",
        liquidityDelta: null,
        amount0: action.amount0,
        amount1: action.amount1,
      })
    } else {
      events.push({
        ...base,
        eventType: action.op,
        liquidityDelta: action.liquidity,
        amount0: action.amount0,
        amount1: action.amount1,
      })
    }
    return null
  },
  observe: (events) => snapshot(reduceV3PositionEvents(events).get("7")),
})

export default test<Act, undefined, { reducer: typeof reducer }>({
  id: "v3-position-reducer",
  maxSteps: 10,
  hosts: { reducer },
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "increase", liquidity: "1", amount0: "1", amount1: "1" }),
      choice<Act>({ op: "decrease", liquidity: "1", amount0: "1", amount1: "1" }),
      choice<Act>({ op: "collect", amount0: "1", amount1: "1" }),
    ]
  },
  act(w, action) {
    w.hosts.reducer.send(action)
  },
  check(w) {
    const snap = w.snapshots.reducer
    const hasLiquidity = snap.hasState && snap.liquidity !== "0"
    assert(
      !hasLiquidity || snap.isActive,
      "liquidity-implies-active",
      `position has liquidity ${snap.liquidity} but isActive is ${String(snap.isActive)}`,
    )
  },
})

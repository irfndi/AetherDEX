import { useState } from "react"
import {
  effectiveTpSlOrderStatus,
  formatTpSlAmount,
  type TpSlOrder,
  type TpSlTokenContext,
  triggerPriceX18ToHumanPrice,
} from "../../lib/tp-sl"
import { Button } from "../ui/Button"

interface TpSlOrdersListProps {
  readonly orders: readonly TpSlOrder[] | null
  readonly isPending: boolean
  readonly errorMessage: string | null
  readonly onRetry: () => void
  readonly onCancelOrder: (order: TpSlOrder) => Promise<void>
  /** When set, cancellation is disabled and this reason is shown (e.g. not signed in). */
  readonly cancelBlockedReason: string | null
  /** True when no TPSL contract is configured, so cancelling only removes the keeper-index row. */
  readonly onChainCancelUnavailable: boolean
  readonly selectedPoolId: string | null
  readonly poolTokens: { readonly token0: TpSlTokenContext; readonly token1: TpSlTokenContext } | null
  readonly nowMs?: number
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  triggered: "Triggered",
  executed: "Executed",
  cancelled: "Cancelled",
  expired: "Expired",
}

const STATUS_BADGES: Record<string, string> = {
  pending: "badge-info badge-outline",
  triggered: "badge-warning badge-outline",
  executed: "badge-success badge-outline",
  cancelled: "badge-ghost badge-outline",
  expired: "badge-error badge-outline",
}

function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function TpSlOrdersList({
  orders,
  isPending,
  errorMessage,
  onRetry,
  onCancelOrder,
  cancelBlockedReason,
  onChainCancelUnavailable,
  selectedPoolId,
  poolTokens,
  nowMs,
}: TpSlOrdersListProps) {
  const [confirmingId, setConfirmingId] = useState<number | null>(null)
  const [cancellingId, setCancellingId] = useState<number | null>(null)
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<number, string>>(new Map())
  const now = nowMs ?? Date.now()

  if (isPending) {
    return (
      <div className="flex items-center gap-3 py-6" role="status">
        <span className="loading loading-spinner text-primary" aria-hidden="true" />
        <span className="text-sm text-base-content/60">Loading TP/SL orders…</span>
      </div>
    )
  }

  if (errorMessage || orders === null) {
    return (
      <div className="py-6 text-center">
        <p className="alert alert-error items-start text-left text-sm" role="alert">
          <span>Couldn&apos;t load your TP/SL orders: {errorMessage ?? "Unknown error"}</span>
        </p>
        <Button variant="primary" size="sm" className="mt-4" onClick={onRetry}>
          Retry
        </Button>
      </div>
    )
  }

  if (orders.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-base-content/60">
        No TP/SL orders yet. Create one for the selected position above; it will appear here once registered.
      </p>
    )
  }

  const handleConfirmCancel = async (order: TpSlOrder) => {
    setCancellingId(order.id)
    setRowErrors((current) => {
      const next = new Map(current)
      next.delete(order.id)
      return next
    })
    try {
      await onCancelOrder(order)
      setConfirmingId(null)
    } catch (cause) {
      setRowErrors((current) =>
        new Map(current).set(order.id, cause instanceof Error ? cause.message : "Cancellation failed"),
      )
    } finally {
      setCancellingId(null)
    }
  }

  return (
    <div className="space-y-3">
      {cancelBlockedReason ? <p className="text-sm text-base-content/60">{cancelBlockedReason}</p> : null}
      <ul className="space-y-3">
        {orders.map((order) => {
          const status = effectiveTpSlOrderStatus(order, now)
          const isSelectedPool =
            selectedPoolId !== null &&
            poolTokens !== null &&
            order.poolId.toLowerCase() === selectedPoolId.toLowerCase()
          const tokenIn = order.zeroForOne ? poolTokens?.token0 : poolTokens?.token1
          const tokenOut = order.zeroForOne ? poolTokens?.token1 : poolTokens?.token0
          const triggerText =
            isSelectedPool && poolTokens
              ? `${triggerPriceX18ToHumanPrice(BigInt(order.triggerPriceX18), poolTokens.token0.decimals, poolTokens.token1.decimals)} ${poolTokens.token1.symbol} per ${poolTokens.token0.symbol}`
              : `Trigger (raw X18): ${order.triggerPriceX18}`
          const amountText =
            isSelectedPool && tokenIn && tokenOut
              ? `${formatTpSlAmount(order.amountIn, tokenIn.decimals)} ${tokenIn.symbol} in · min ${formatTpSlAmount(order.minAmountOut, tokenOut.decimals)} ${tokenOut.symbol} out`
              : `Amount in (raw): ${order.amountIn} · min out (raw): ${order.minAmountOut}`
          const rowError = rowErrors.get(order.id)
          const isConfirming = confirmingId === order.id
          const isCancelling = cancellingId === order.id

          return (
            <li key={order.id} className="rounded-box border border-base-300 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">#{order.id}</span>
                <span className="badge badge-primary badge-outline">
                  {order.orderType === "take_profit" ? "Take profit" : "Stop loss"}
                </span>
                <span className={`badge ${STATUS_BADGES[status] ?? "badge-ghost badge-outline"}`}>
                  {STATUS_LABELS[status] ?? status}
                </span>
                <span className="text-xs text-base-content/60">
                  {isSelectedPool && tokenIn && tokenOut
                    ? `${tokenIn.symbol} → ${tokenOut.symbol}`
                    : order.zeroForOne
                      ? "Token 0 → Token 1"
                      : "Token 1 → Token 0"}
                  {order.onchainOrderId ? ` · on-chain #${order.onchainOrderId}` : " · no on-chain id"}
                </span>
                {status === "pending" ? (
                  <span className="ml-auto">
                    <Button
                      variant="error"
                      size="sm"
                      disabled={cancelBlockedReason !== null || isCancelling}
                      onClick={() => setConfirmingId(order.id)}
                      aria-label={`Cancel order #${order.id}`}
                    >
                      Cancel
                    </Button>
                  </span>
                ) : null}
              </div>
              <p className="mt-2 text-sm">
                Trigger: <span className="font-mono">{triggerText}</span>
              </p>
              <p className="text-sm text-base-content/60">{amountText}</p>
              <p className="text-xs text-base-content/60">
                TWAP {order.twapWindow}s · slippage {order.slippageBps} bps · deadline {formatDate(order.deadline)} ·
                created {formatDate(order.createdAt)}
              </p>
              {status === "executed" ? (
                <p className="mt-1 text-xs text-base-content/70">
                  Executed {order.executedAt !== null ? formatDate(order.executedAt) : "(date not recorded)"}
                  {order.executionTxHash ? (
                    <>
                      {" "}
                      · tx <span className="break-all font-mono">{order.executionTxHash}</span>
                    </>
                  ) : null}
                  {order.executionAmountOut !== null ? (
                    <>
                      {" "}
                      · received{" "}
                      {isSelectedPool && tokenOut
                        ? `${formatTpSlAmount(order.executionAmountOut, tokenOut.decimals)} ${tokenOut.symbol}`
                        : `${order.executionAmountOut} (raw)`}
                    </>
                  ) : null}
                </p>
              ) : null}
              {isCancelling ? (
                <p className="mt-2 text-xs text-base-content/70" role="status">
                  Cancelling order #{order.id}… keep this page open until the transaction confirms.
                </p>
              ) : null}
              {isConfirming ? (
                <div className="mt-3 rounded-box border border-error/40 bg-error/5 p-3" role="alert">
                  <p className="text-sm">
                    Cancel order #{order.id}? It will stop being evaluated by the keeper
                    {onChainCancelUnavailable || order.onchainOrderId === null
                      ? " — but no on-chain cancellation will happen (contract not configured or order has no on-chain id), so this only removes the keeper-index row; the on-chain order stays pending."
                      : " and will be cancelled on-chain."}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      variant="error"
                      size="sm"
                      loading={isCancelling}
                      onClick={() => void handleConfirmCancel(order)}
                    >
                      Confirm cancel
                    </Button>
                    <Button variant="ghost" size="sm" disabled={isCancelling} onClick={() => setConfirmingId(null)}>
                      Keep order
                    </Button>
                  </div>
                </div>
              ) : null}
              {rowError ? (
                <p className="alert alert-error mt-3 items-start text-sm" role="alert">
                  <span>{rowError}</span>
                </p>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

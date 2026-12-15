import { useQuery } from "@tanstack/react-query"
import { listTpSlOrdersByUser } from "../lib/tp-sl-api"

export function tpSlOrdersQueryKey(address: string) {
  return ["tp-sl-orders", address.toLowerCase()] as const
}

/**
 * The signed-in user's TP/SL orders (`GET /tp-sl/users/:address`, public).
 * The TanStack Query abort signal is forwarded so cancelled/unmounted
 * queries stop the in-flight request.
 */
export function useTpSlOrders(address: string | undefined) {
  return useQuery({
    queryKey: tpSlOrdersQueryKey(address ?? ""),
    queryFn: ({ signal }) => listTpSlOrdersByUser(address as string, signal),
    enabled: Boolean(address),
    staleTime: 30_000,
    // Order status changes when the keeper executes or expires an order, a
    // transition this client only learns about from the index.
    refetchInterval: 30_000,
  })
}

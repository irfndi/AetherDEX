import { type QueryFunctionContext, queryOptions } from "@tanstack/react-query"
import { type ListPoolsOptions, listPools } from "./api"

export type PoolsQueryFilters = Pick<ListPoolsOptions, "sortBy" | "sortDirection" | "filterToken">

/**
 * TanStack-Query resolver for the shared, typed AetherDEX pools API. The query
 * function calls `listPools`, which negotiates the BR compact v1 wire format
 * (`?compact=1`, decoded losslessly via the shared compact decoders with
 * legacy fallback) and validates the decoded rows with the shared
 * `decodePoolListResponse` helper, so the data is typed end-to-end from the
 * `@aetherdex/shared` contract into the UI. The TanStack `context` abort
 * signal is forwarded to fetch so cancelled/unmounted queries stop the
 * in-flight request.
 */
export function poolsQueryOptions(limit = 50, offset = 0, filters: PoolsQueryFilters = {}) {
  return queryOptions({
    queryKey: [
      "pools",
      {
        limit,
        offset,
        sortBy: filters.sortBy ?? "tvl",
        sortDirection: filters.sortDirection ?? "desc",
        filterToken: filters.filterToken ?? "",
      },
    ],
    queryFn: (context: QueryFunctionContext) => listPools(limit, offset, { ...filters, signal: context.signal }),
    // Pool stats go stale quickly. Refetch in the background twice a
    // minute so a returning tab shows current TVL and volume without a
    // manual refresh, while staleTime avoids refetch storms on remount.
    staleTime: 30_000,
    refetchInterval: 30_000,
  })
}

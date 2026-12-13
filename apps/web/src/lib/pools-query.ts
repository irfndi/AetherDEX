import { type QueryFunctionContext, queryOptions } from "@tanstack/react-query"
import { type ListPoolsOptions, listPools } from "./api"

export type PoolsQueryFilters = Pick<ListPoolsOptions, "sortBy" | "sortDirection" | "filterToken">

/**
 * TanStack-Query resolver for the shared, typed AetherDEX pools API. The query
 * function calls `listPools`, which validates the response field-for-field
 * against the shared `@aetherdex/shared` types (see lib/api.ts). The TanStack
 * `context` abort signal is forwarded to fetch so cancelled/unmounted queries
 * stop the in-flight request.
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
  })
}

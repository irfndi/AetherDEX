import { QueryClient } from "@tanstack/react-query"

/**
 * Shared client for API queries and wagmi hooks. Two wallet-specific rules:
 * mutations never auto-retry (a retry could re-submit a signed transaction),
 * and queries stop retrying on aborts and permanent 4xx failures (429 aside).
 * The HTTP status is read from the API client's `HTTP <status>` message.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (failureCount >= 2) return false
        if (error instanceof Error && error.name === "AbortError") return false
        const status = error instanceof Error ? /HTTP (\d{3})/.exec(error.message)?.[1] : undefined
        if (status !== undefined && status.startsWith("4") && status !== "429") return false
        return true
      },
    },
    mutations: {
      retry: false,
    },
  },
})

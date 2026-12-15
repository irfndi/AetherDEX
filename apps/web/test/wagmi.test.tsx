import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useChains, useConnect } from "wagmi"
import { queryClient } from "../src/query-client"
import { WagmiProviders } from "../src/wagmi"

function WagmiProbe() {
  const chains = useChains()
  const { connectors } = useConnect()
  return (
    <div>
      app content · chains:{chains.length} · connectors:{connectors.map((c) => c.name).join(",")}
    </div>
  )
}

describe("app entry wiring", () => {
  it("mounts the wagmi provider tree (injected connector works without a project id)", () => {
    render(
      <WagmiProviders>
        <QueryClientProvider client={queryClient}>
          <WagmiProbe />
        </QueryClientProvider>
      </WagmiProviders>,
    )

    expect(screen.getByText(/app content/)).toBeInTheDocument()
    expect(screen.getByText(/chains:6/)).toBeInTheDocument()
    expect(screen.getByText(/Injected/)).toBeInTheDocument()
  })

  it("configures the query client defaults", () => {
    expect(queryClient.getDefaultOptions().queries?.staleTime).toBe(60_000)
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false)
  })

  it("never auto-retries wallet mutations and stops query retries that cannot succeed", () => {
    const defaults = queryClient.getDefaultOptions()
    // A retried mutation can double-submit a signed transaction.
    expect(defaults.mutations?.retry).toBe(false)

    const retry = defaults.queries?.retry
    expect(typeof retry).toBe("function")
    if (typeof retry !== "function") throw new Error("expected a retry predicate")

    expect(retry(0, new Error("HTTP 503"))).toBe(true)
    expect(retry(2, new Error("HTTP 503"))).toBe(false)
    expect(retry(0, new Error("HTTP 404"))).toBe(false)
    expect(retry(0, new Error("HTTP 400"))).toBe(false)
    expect(retry(0, new Error("HTTP 429"))).toBe(true)

    const abort = new Error("The operation was aborted.")
    abort.name = "AbortError"
    expect(retry(0, abort)).toBe(false)
  })
})

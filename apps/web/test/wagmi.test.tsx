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
    expect(screen.getByText(/chains:4/)).toBeInTheDocument()
    expect(screen.getByText(/Injected/)).toBeInTheDocument()
  })

  it("configures the query client defaults", () => {
    expect(queryClient.getDefaultOptions().queries?.staleTime).toBe(60_000)
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false)
  })
})

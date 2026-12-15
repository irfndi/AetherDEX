import { createFileRoute } from "@tanstack/react-router"
import { useAccount } from "wagmi"
import { ProfitabilityCaveats } from "../components/profitability/ProfitabilityCaveats"
import { ProfitabilityPositionCard } from "../components/profitability/ProfitabilityPositionCard"
import { ProfitabilitySummary } from "../components/profitability/ProfitabilitySummary"
import { Button } from "../components/ui/Button"
import { Card, CardBody, CardTitle } from "../components/ui/Card"
import { PageHeader } from "../components/ui/PageHeader"
import { requestWalletConnect } from "../components/WalletConnect"
import { useProfitability } from "../hooks/useProfitability"
import type { UserProfitability } from "../lib/profitability"

export const Route = createFileRoute("/profitability")({
  component: ProfitabilityPage,
})

export type ProfitabilityState = "disconnected" | "loading" | "error" | "empty" | "ready"

export function getProfitabilityStatus(input: {
  isConnected: boolean
  isPending: boolean
  isError: boolean
  positionCount: number
}): ProfitabilityState {
  if (!input.isConnected) return "disconnected"
  if (input.isPending) return "loading"
  if (input.isError) return "error"
  if (input.positionCount === 0) return "empty"
  return "ready"
}

function ProfitabilityPage() {
  const { address, isConnected } = useAccount()
  const { data, isPending, isError, errorMessage, reload } = useProfitability(address, isConnected)

  return (
    <div className="mx-auto max-w-6xl py-8">
      <PageHeader
        title="LP profitability"
        eyebrow="Fees, divergence inputs and gas"
        description="Indexed fee, deposited amount, entry tick and gas data for your active liquidity positions. Missing values stay labelled as missing."
        actions={
          isConnected ? (
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              Refresh profitability
            </Button>
          ) : null
        }
      />

      <ProfitabilityResults
        errorMessage={errorMessage}
        isConnected={isConnected}
        isError={isError}
        isPending={isPending}
        onConnect={() => requestWalletConnect()}
        onRetry={reload}
        data={data}
      />
    </div>
  )
}

interface ProfitabilityResultsProps {
  errorMessage: string | null
  isConnected: boolean
  isError: boolean
  isPending: boolean
  onConnect: () => void
  onRetry: () => void
  data: UserProfitability | null
}

export function ProfitabilityResults({
  errorMessage,
  isConnected,
  isError,
  isPending,
  onConnect,
  onRetry,
  data,
}: ProfitabilityResultsProps) {
  const status = getProfitabilityStatus({
    isConnected,
    isPending,
    isError,
    positionCount: data?.positions.length ?? 0,
  })

  if (status === "disconnected") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <span className="badge badge-primary badge-outline">Wallet required</span>
          <CardTitle className="mt-3">Connect your wallet</CardTitle>
          <p className="max-w-md text-base-content/60">
            Connect the wallet that owns your liquidity positions to load its indexed profitability inputs.
          </p>
          <Button type="button" className="mt-2" onClick={onConnect}>
            Open wallet
          </Button>
        </CardBody>
      </Card>
    )
  }

  if (status === "loading") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <span className="loading loading-spinner loading-lg text-primary" />
          <p className="mt-3 text-base-content/60">Loading indexed profitability inputs…</p>
        </CardBody>
      </Card>
    )
  }

  if (status === "error") {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <p className="font-medium">Couldn’t load profitability inputs.</p>
          <p className="mt-1 text-sm text-base-content/60">
            {errorMessage
              ? `The index returned ${errorMessage}.`
              : "The profitability index is temporarily unavailable."}
          </p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            Retry
          </Button>
        </CardBody>
      </Card>
    )
  }

  if (status === "empty" || data === null) {
    return (
      <Card>
        <CardBody className="items-center py-12 text-center">
          <CardTitle>No active indexed positions yet</CardTitle>
          <p className="max-w-md text-base-content/60">
            Once the index contains an active position for this wallet, its deposited amounts, collected fees, entry
            tick and known gas will appear here. Positions the index has not retained yet cannot be priced from this
            page.
          </p>
        </CardBody>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <ProfitabilitySummary data={data} />
      <div className="grid grid-cols-1 gap-4">
        {data.positions.map((position) => (
          <ProfitabilityPositionCard
            key={`${position.protocol}:${position.tokenId ?? "no-token"}:${position.poolId}`}
            position={position}
          />
        ))}
      </div>
      <ProfitabilityCaveats />
    </div>
  )
}

import { formatRawAmount, formatUsd, formatWeiAsNative, type UserProfitability } from "../../lib/profitability"
import { Card, CardBody, CardTitle } from "../ui/Card"

function SummaryMetric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-base-content/60">{label}</p>
      <p className="mt-1 break-words text-xl font-medium">{value}</p>
      {detail ? <p className="mt-1 text-xs text-base-content/60">{detail}</p> : null}
    </div>
  )
}

function knownDetail(known: number, total: number): string {
  return `Known for ${known} of ${total} positions`
}

export function ProfitabilitySummary({ data }: { data: UserProfitability }) {
  const { portfolio } = data
  const nativeGas = formatWeiAsNative(portfolio.gasCostWeiKnownTotal)

  return (
    <Card>
      <CardBody>
        <CardTitle>Portfolio summary</CardTitle>
        <p className="mt-1 text-sm text-base-content/60">
          Active indexed positions on chain {data.chainId} for this wallet. Raw token amounts are grouped by token
          address below, so different assets are never added together.
        </p>

        {data.truncated ? (
          <div role="alert" className="alert alert-warning alert-soft mt-3">
            <span>Showing the newest {data.limit} positions. Totals on this page cover only the positions shown.</span>
          </div>
        ) : null}

        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <SummaryMetric
            label="Positions with indexed data"
            value={String(portfolio.positionCount)}
            detail={`${portfolio.readyCount} complete, ${portfolio.partialCount} partial, ${portfolio.insufficientCount} not enough data`}
          />
          <SummaryMetric
            label="Known gas paid"
            value={
              portfolio.gasCostWeiKnownTotal === null ? "Not indexed yet" : `${portfolio.gasCostWeiKnownTotal} wei`
            }
            detail={
              portfolio.gasCostWeiKnownTotal === null
                ? knownDetail(portfolio.gasKnownPositionCount, portfolio.positionCount)
                : `${nativeGas} native token. ${knownDetail(portfolio.gasKnownPositionCount, portfolio.positionCount)}`
            }
          />
          <SummaryMetric
            label="Indexed USD fees"
            value={formatUsd(portfolio.feesUsdKnownTotal)}
            detail={knownDetail(portfolio.feesUsdKnownCount, portfolio.positionCount)}
          />
          <SummaryMetric
            label="Indexed USD cost basis"
            value={formatUsd(portfolio.costBasisUsdKnownTotal)}
            detail={knownDetail(portfolio.costBasisUsdKnownCount, portfolio.positionCount)}
          />
        </div>

        {portfolio.tokenTotals.length > 0 ? (
          <div className="mt-6 border-t border-base-300 pt-4">
            <h3 className="text-sm font-medium">Totals by token · raw token units</h3>
            <div className="mt-3 overflow-x-auto">
              <table className="table table-sm">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Deposited</th>
                    <th>Collected fees</th>
                    <th>Positions</th>
                  </tr>
                </thead>
                <tbody>
                  {portfolio.tokenTotals.map((total) => (
                    <tr key={total.tokenAddress ?? "unknown-token"}>
                      <td>
                        {total.symbol ?? "Unknown token"}
                        {total.tokenAddress ? (
                          <span
                            className="block max-w-40 truncate font-mono text-xs text-base-content/60"
                            title={total.tokenAddress}
                          >
                            {total.tokenAddress}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <span className="font-mono">{formatRawAmount(total.depositedTotal)}</span>
                        <span className="block text-xs text-base-content/60">
                          {knownDetail(total.depositedKnownCount, total.positionCount)}
                        </span>
                      </td>
                      <td>
                        <span className="font-mono">{formatRawAmount(total.feesCollectedTotal)}</span>
                        <span className="block text-xs text-base-content/60">
                          {knownDetail(total.feesCollectedKnownCount, total.positionCount)}
                        </span>
                      </td>
                      <td>{total.positionCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </CardBody>
    </Card>
  )
}

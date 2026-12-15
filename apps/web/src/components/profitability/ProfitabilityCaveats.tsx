import { Card, CardBody, CardTitle } from "../ui/Card"

export function ProfitabilityCaveats() {
  return (
    <Card>
      <CardBody>
        <CardTitle>How to read this</CardTitle>
        <div className="mt-2 max-w-3xl space-y-3 text-sm leading-relaxed text-base-content/70">
          <p>
            Collected fees are not profit by themselves. A position beats holding the same tokens only when the fees
            collected exceed the divergence loss versus holding, plus gas and any entry costs. This page shows the
            indexed inputs for that comparison. It does not turn them into a single profit or loss number, because USD
            values are only shown when they are indexed.
          </p>
          <p>
            Divergence loss versus holding depends on the entry and current prices. Losses to arbitrageurs along the
            path also matter: if price leaves a range and later returns, the tick move from entry can be zero while the
            position still lost money to informed trading. Endpoint ticks alone cannot show that path cost.
          </p>
          <p>
            A rebalance is worth paying for only when the fees expected while the new range is active exceed the full
            cycle gas plus re-entry costs. Gas below is gas already indexed for past events. It is not a forecast of
            future fees, and no annualised return is shown because in-range time and future volume are not known from
            retained data.
          </p>
          <p>
            Amounts labelled raw token units have not been converted to USD. Where a panel says not indexed yet, the
            retained data does not contain that value. Check the position on chain before acting on incomplete rows.
          </p>
        </div>
      </CardBody>
    </Card>
  )
}

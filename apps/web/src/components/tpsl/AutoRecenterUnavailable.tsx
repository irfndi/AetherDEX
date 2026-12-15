import { Card, CardBody, CardTitle } from "../ui/Card"

/**
 * Auto-recenter has no HTTP surface: `position_policies` rows are only
 * SELECTed/UPDATEd by keeper cron/queue code, nothing INSERTs them, and the
 * queued rebalance rows nothing executes (docs/research/feature-integrity.md
 * §11). A toggle here would fake a policy that never runs, so this card is an
 * explicit unavailable state with the backend gap named — no enabled control.
 */
export function AutoRecenterUnavailableCard() {
  return (
    <Card>
      <CardBody>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>Auto-recenter</CardTitle>
          <span className="badge badge-warning badge-outline">Unavailable</span>
        </div>
        <p className="mt-2 text-sm text-base-content/60">
          Auto-recenter is unavailable for this position: there is no policy API to create or toggle a recenter policy
          (no HTTP endpoint reads or writes <span className="font-mono">position_policies</span> for users), and queued
          recenters are not executed by the keeper today. A working-looking toggle would create a policy that never
          runs, so none is offered until the backend grows the policy endpoints and an execution path.
        </p>
        <p className="mt-2 text-sm text-base-content/60">
          Manual rebalance is different: you can prepare a close, collect and re-mint intent above, but that also does
          not execute until the deployed manager and router configuration exists. Neither flow will show a success or
          transaction state before a transaction is actually submitted.
        </p>
        <label className="mt-4 flex items-center gap-3 text-sm text-base-content/60">
          <input
            type="checkbox"
            role="switch"
            aria-checked={false}
            className="toggle toggle-primary"
            disabled
            checked={false}
            readOnly
          />
          <span>
            Auto-recenter selected position <span className="text-xs">(disabled — no policy API)</span>
          </span>
        </label>
      </CardBody>
    </Card>
  )
}

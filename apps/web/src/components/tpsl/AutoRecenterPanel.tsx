import { type FormEvent, useEffect, useState } from "react"
import { useAutoRecenterMutations, useAutoRecenterPolicies, useUserPositions } from "../../hooks/useAutoRecenter"
import {
  AUTO_RECENTER_DEFAULT_COOLDOWN_SECONDS,
  AUTO_RECENTER_DEFAULT_MIN_DRIFT_BPS,
  AUTO_RECENTER_MAX_COOLDOWN_SECONDS,
  AUTO_RECENTER_MAX_DRIFT_BPS,
  AUTO_RECENTER_MIN_COOLDOWN_SECONDS,
  AUTO_RECENTER_MIN_DRIFT_BPS,
  validateAutoRecenterForm,
} from "../../lib/tp-sl"
import { Button } from "../ui/Button"
import { Card, CardBody, CardTitle } from "../ui/Card"
import { Input } from "../ui/Input"

interface AutoRecenterPanelProps {
  readonly userAddress: `0x${string}`
  readonly selectedPoolId: string
  /** SIWE bearer token; undefined while signed out. */
  readonly authToken: string | undefined
  readonly isAuthenticated: boolean
  readonly onSignIn: () => void
  /**
   * liquidity_positions row id (as text) when the parent page knows the
   * selected position. Optional: the panel otherwise resolves the position
   * from the wallet's indexed positions on this pool.
   */
  readonly selectedPositionId?: string | null
}

function KeeperHonestyNote() {
  return (
    <p className="mt-4 rounded-box border border-base-300 bg-base-100 p-3 text-xs leading-relaxed text-base-content/60">
      <span className="font-medium text-base-content">How checking works today: </span>
      an active policy is checked by the off-chain keeper on its scheduled tick. When the position is out of range by
      more than the drift threshold (and the cooldown has elapsed), the keeper queues a rebalance request. Queued
      rebalance requests are <span className="font-medium text-base-content">not executed on-chain yet</span> — no
      close/collect/re-mint transaction is submitted for your position today. Treat this policy as monitoring and
      queueing, not autonomous execution.
    </p>
  )
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback
}

/**
 * Auto-recenter policy management for the selected position: create, edit,
 * enable/disable, and delete the `position_policies` row the keeper cron
 * checks. The panel never claims autonomous execution — see KeeperHonestyNote.
 */
export function AutoRecenterPanel({
  userAddress,
  selectedPoolId,
  authToken,
  isAuthenticated,
  onSignIn,
  selectedPositionId,
}: AutoRecenterPanelProps) {
  const positionsQuery = useUserPositions(userAddress)
  const candidates = (positionsQuery.data ?? []).filter(
    (position) => position.poolId.toLowerCase() === selectedPoolId.toLowerCase(),
  )
  const [internalPositionId, setInternalPositionId] = useState<string | null>(null)
  const resolvedPositionId =
    selectedPositionId ?? internalPositionId ?? (candidates.length === 1 ? String(candidates[0]?.id) : null)
  const resolvedPosition = candidates.find((position) => String(position.id) === resolvedPositionId)

  const policiesQuery = useAutoRecenterPolicies(userAddress, authToken, resolvedPositionId)
  const policy = (policiesQuery.data ?? []).find((entry) => entry.positionId === resolvedPositionId) ?? null
  const mutations = useAutoRecenterMutations(userAddress, authToken)

  const [values, setValues] = useState({
    minDriftBps: String(AUTO_RECENTER_DEFAULT_MIN_DRIFT_BPS),
    cooldownSeconds: String(AUTO_RECENTER_DEFAULT_COOLDOWN_SECONDS),
  })
  const [syncedPolicyKey, setSyncedPolicyKey] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const policyKey = policy ? `${policy.id}:${policy.minDriftBps}:${policy.cooldownSeconds}:${policy.isActive}` : null
  useEffect(() => {
    if (policy && policyKey !== syncedPolicyKey) {
      setSyncedPolicyKey(policyKey)
      setValues({ minDriftBps: String(policy.minDriftBps), cooldownSeconds: String(policy.cooldownSeconds) })
      setConfirmingDelete(false)
    }
    if (!policy && syncedPolicyKey !== null) {
      setSyncedPolicyKey(null)
      setValues({
        minDriftBps: String(AUTO_RECENTER_DEFAULT_MIN_DRIFT_BPS),
        cooldownSeconds: String(AUTO_RECENTER_DEFAULT_COOLDOWN_SECONDS),
      })
      setConfirmingDelete(false)
    }
  }, [policy, policyKey, syncedPolicyKey])

  const validation = validateAutoRecenterForm(values)
  const mutationError =
    mutations.createMutation.error ?? mutations.updateMutation.error ?? mutations.deleteMutation.error
  const isSaving = mutations.createMutation.isPending || mutations.updateMutation.isPending

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!validation.valid || !resolvedPositionId) return
    try {
      await mutations.createMutation.mutateAsync({
        positionId: resolvedPositionId,
        poolId: selectedPoolId,
        minDriftBps: Number(values.minDriftBps),
        cooldownSeconds: Number(values.cooldownSeconds),
      })
      setStatusMessage("Auto-recenter policy created.")
    } catch {
      setStatusMessage(null)
    }
  }

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!validation.valid || !policy) return
    try {
      await mutations.updateMutation.mutateAsync({
        policyId: policy.id,
        patch: {
          minDriftBps: Number(values.minDriftBps),
          cooldownSeconds: Number(values.cooldownSeconds),
        },
      })
      setStatusMessage("Auto-recenter policy saved.")
    } catch {
      setStatusMessage(null)
    }
  }

  const handleToggle = async () => {
    if (!policy) return
    try {
      await mutations.updateMutation.mutateAsync({ policyId: policy.id, patch: { isActive: !policy.isActive } })
      setStatusMessage(policy.isActive ? "Auto-recenter policy disabled." : "Auto-recenter policy enabled.")
    } catch {
      setStatusMessage(null)
    }
  }

  const handleDelete = async () => {
    if (!policy) return
    try {
      await mutations.deleteMutation.mutateAsync(policy.id)
      setConfirmingDelete(false)
      setStatusMessage("Auto-recenter policy deleted.")
    } catch {
      setStatusMessage(null)
    }
  }

  const positionPicker =
    candidates.length > 1 && !selectedPositionId ? (
      <label className="mt-4 block max-w-md">
        <span className="text-xs uppercase tracking-[0.18em] text-base-content/50">Position to manage</span>
        <select
          className="select mt-2 w-full font-mono text-base"
          aria-label="Position to manage"
          value={resolvedPositionId ?? ""}
          onChange={(event) => {
            setInternalPositionId(event.target.value || null)
            setStatusMessage(null)
          }}
        >
          <option value="">Select a position on this pool…</option>
          {candidates.map((position) => (
            <option key={position.id} value={String(position.id)}>
              #{position.id} · ticks {position.tickLower} to {position.tickUpper}
            </option>
          ))}
        </select>
      </label>
    ) : null

  let body: React.ReactNode
  if (!isAuthenticated || !authToken) {
    body = (
      <>
        <p className="mt-2 text-sm text-base-content/60">
          Sign in with SIWE to create or manage an auto-recenter policy for this position.
        </p>
        <Button variant="primary" size="sm" className="mt-4" onClick={onSignIn}>
          Sign in to Aether
        </Button>
      </>
    )
  } else if (positionsQuery.isPending || (resolvedPositionId !== null && policiesQuery.isPending)) {
    body = (
      <div className="flex items-center gap-3 py-6" role="status">
        <span className="loading loading-spinner text-primary" aria-hidden="true" />
        <span className="text-sm text-base-content/60">Loading auto-recenter policy…</span>
      </div>
    )
  } else if (positionsQuery.isError || policiesQuery.isError) {
    const message = positionsQuery.isError
      ? errorMessage(positionsQuery.error, "The positions index could not be loaded.")
      : errorMessage(policiesQuery.error, "Auto-recenter policies could not be loaded.")
    body = (
      <div className="py-4">
        <p className="alert alert-error items-start text-left text-sm" role="alert">
          <span>{message}</span>
        </p>
        <Button
          variant="primary"
          size="sm"
          className="mt-4"
          onClick={() => {
            if (positionsQuery.isError) void positionsQuery.refetch()
            if (policiesQuery.isError) void policiesQuery.refetch()
          }}
        >
          Retry
        </Button>
      </div>
    )
  } else if (resolvedPositionId === null) {
    body =
      candidates.length === 0 ? (
        <p className="mt-2 text-sm text-base-content/60">
          No indexed position for this pool was found for your wallet, so there is no position record to attach an
          auto-recenter policy to. Policies attach to indexed positions — provide liquidity on this pool first, then
          return here.
        </p>
      ) : (
        <p className="mt-2 text-sm text-base-content/60">Select the position to manage its auto-recenter policy.</p>
      )
  } else {
    body = policy ? (
      <>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className={`badge ${policy.isActive ? "badge-success" : "badge-ghost"} badge-outline`}>
            {policy.isActive ? "Active" : "Disabled"}
          </span>
          <span className="text-xs text-base-content/60">
            Position #{resolvedPositionId} · drift ≥ {policy.minDriftBps} bps · cooldown {policy.cooldownSeconds}s ·
            queued by keeper checks: {policy.rebalanceCount}
          </span>
        </div>
        {resolvedPosition ? (
          <p className="mt-1 text-xs text-base-content/60">
            Current range: ticks {resolvedPosition.tickLower} to {resolvedPosition.tickUpper}
          </p>
        ) : null}
        <form className="mt-4 space-y-4" onSubmit={handleSave} noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id="auto-recenter-drift"
              label={`Drift threshold (bps, ${AUTO_RECENTER_MIN_DRIFT_BPS}–${AUTO_RECENTER_MAX_DRIFT_BPS})`}
              type="number"
              min={AUTO_RECENTER_MIN_DRIFT_BPS}
              max={AUTO_RECENTER_MAX_DRIFT_BPS}
              step={1}
              inputMode="numeric"
              value={values.minDriftBps}
              error={validation.errors.minDriftBps}
              onChange={(event) => setValues((current) => ({ ...current, minDriftBps: event.target.value }))}
            />
            <Input
              id="auto-recenter-cooldown"
              label={`Cooldown (seconds, ${AUTO_RECENTER_MIN_COOLDOWN_SECONDS}–${AUTO_RECENTER_MAX_COOLDOWN_SECONDS})`}
              type="number"
              min={AUTO_RECENTER_MIN_COOLDOWN_SECONDS}
              max={AUTO_RECENTER_MAX_COOLDOWN_SECONDS}
              step={60}
              inputMode="numeric"
              value={values.cooldownSeconds}
              error={validation.errors.cooldownSeconds}
              onChange={(event) => setValues((current) => ({ ...current, cooldownSeconds: event.target.value }))}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={mutations.updateMutation.isPending}
              disabled={!validation.valid}
            >
              Save policy
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={mutations.updateMutation.isPending}
              aria-pressed={!policy.isActive}
              onClick={handleToggle}
            >
              {policy.isActive ? "Disable policy" : "Enable policy"}
            </Button>
            {confirmingDelete ? (
              <>
                <Button
                  type="button"
                  variant="error"
                  size="sm"
                  loading={mutations.deleteMutation.isPending}
                  onClick={handleDelete}
                >
                  Confirm delete
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
                  Keep policy
                </Button>
              </>
            ) : (
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmingDelete(true)}>
                Delete policy
              </Button>
            )}
          </div>
          {confirmingDelete ? (
            <p className="text-sm text-error" role="alert">
              Delete this policy? The keeper will stop checking this position for auto-recenter.
            </p>
          ) : null}
        </form>
      </>
    ) : (
      <form className="mt-4 space-y-4" onSubmit={handleCreate} noValidate>
        <p className="text-sm text-base-content/60">
          No auto-recenter policy for position #{resolvedPositionId} yet. Create one to have the keeper check this
          position on its tick.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id="auto-recenter-drift"
            label={`Drift threshold (bps, ${AUTO_RECENTER_MIN_DRIFT_BPS}–${AUTO_RECENTER_MAX_DRIFT_BPS})`}
            type="number"
            min={AUTO_RECENTER_MIN_DRIFT_BPS}
            max={AUTO_RECENTER_MAX_DRIFT_BPS}
            step={1}
            inputMode="numeric"
            value={values.minDriftBps}
            error={validation.errors.minDriftBps}
            onChange={(event) => setValues((current) => ({ ...current, minDriftBps: event.target.value }))}
          />
          <Input
            id="auto-recenter-cooldown"
            label={`Cooldown (seconds, ${AUTO_RECENTER_MIN_COOLDOWN_SECONDS}–${AUTO_RECENTER_MAX_COOLDOWN_SECONDS})`}
            type="number"
            min={AUTO_RECENTER_MIN_COOLDOWN_SECONDS}
            max={AUTO_RECENTER_MAX_COOLDOWN_SECONDS}
            step={60}
            inputMode="numeric"
            value={values.cooldownSeconds}
            error={validation.errors.cooldownSeconds}
            onChange={(event) => setValues((current) => ({ ...current, cooldownSeconds: event.target.value }))}
          />
        </div>
        <Button type="submit" variant="primary" size="sm" loading={isSaving} disabled={!validation.valid}>
          Create auto-recenter policy
        </Button>
      </form>
    )
  }

  return (
    <Card>
      <CardBody>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>Auto-recenter</CardTitle>
          {isAuthenticated && authToken ? (
            <span className="badge badge-outline">
              {policy ? (policy.isActive ? "Active" : "Disabled") : "No policy"}
            </span>
          ) : (
            <span className="badge badge-warning badge-outline">Sign-in required</span>
          )}
        </div>
        {positionPicker}
        {body}
        {mutationError ? (
          <p className="alert alert-error mt-4 items-start text-left text-sm" role="alert">
            <span>{errorMessage(mutationError, "The policy change failed.")}</span>
          </p>
        ) : null}
        {statusMessage && !mutationError ? (
          <p className="mt-4 text-sm text-success" role="status">
            {statusMessage}
          </p>
        ) : null}
        <KeeperHonestyNote />
      </CardBody>
    </Card>
  )
}

import { createFileRoute, Link } from "@tanstack/react-router"
import { useState } from "react"
import { getAddress, isAddress } from "viem"
import { useAccount } from "wagmi"
import { Button } from "../components/ui/Button"
import { Card, CardBody, CardTitle } from "../components/ui/Card"
import { Input } from "../components/ui/Input"
import { PageHeader } from "../components/ui/PageHeader"
import { PROTOCOL_FEE_PERCENT_LABEL } from "../lib/protocol-fee"

const Q96 = 2n ** 96n
const MAX_UINT160 = 2n ** 160n - 1n
const MAX_V4_FEE = 1_000_000
const MAX_V4_TICK_SPACING = 32_767
type PriceInput =
  { readonly kind: "price"; readonly value: string } | { readonly kind: "sqrtPriceX96"; readonly value: string }

export interface PoolCreationFormValues {
  readonly token0: string
  readonly token1: string
  readonly fee: string
  readonly tickSpacing: string
  readonly priceInput: PriceInput
  readonly deadline: string
}

export interface PoolCreationRequest {
  readonly token0: `0x${string}`
  readonly token1: `0x${string}`
  readonly fee: number
  readonly tickSpacing: number
  readonly initialPrice: PriceInput
  readonly deadline: number
}

export interface PoolCreationValidation {
  readonly errors: Readonly<Partial<Record<keyof PoolCreationFormValues | "pair", string>>>
  readonly request: PoolCreationRequest | null
}

export function validatePoolCreationForm(
  values: PoolCreationFormValues,
  now = Math.floor(Date.now() / 1000),
): PoolCreationValidation {
  const errors: Partial<Record<keyof PoolCreationFormValues | "pair", string>> = {}
  const token0 = parseAddress(values.token0)
  const token1 = parseAddress(values.token1)
  const fee = parsePositiveInteger(values.fee)
  const tickSpacing = parsePositiveInteger(values.tickSpacing)
  const price = values.priceInput.value.trim()
  const deadline = parseDeadline(values.deadline)

  if (!token0) errors.token0 = "Enter a valid 0x address."
  if (!token1) errors.token1 = "Enter a valid 0x address."
  if (token0 && token1 && token0.toLowerCase() === token1.toLowerCase()) errors.pair = "Tokens must be distinct."
  if (token0 && token1 && token0.toLowerCase() > token1.toLowerCase()) {
    errors.pair = "Token0 must be the lower address."
  }
  if (fee === null) errors.fee = "Fee must be a positive integer."
  else if (fee > MAX_V4_FEE) errors.fee = `Fee must be at most ${MAX_V4_FEE}.`
  if (tickSpacing === null) errors.tickSpacing = "Tick spacing must be a positive integer."
  else if (tickSpacing > MAX_V4_TICK_SPACING)
    errors.tickSpacing = `Tick spacing must be at most ${MAX_V4_TICK_SPACING}.`
  if (!isPositiveDecimal(price)) errors.priceInput = "Initial price must be positive."
  if (values.priceInput.kind === "sqrtPriceX96" && !isPositiveInteger(price)) {
    errors.priceInput = "sqrtPriceX96 must be a positive integer."
  }
  if (values.priceInput.kind === "sqrtPriceX96" && isPositiveInteger(price) && BigInt(price) > MAX_UINT160) {
    errors.priceInput = "sqrtPriceX96 must fit in uint160."
  }
  if (values.priceInput.kind === "price" && isPositiveDecimal(price) && !isDecimalSqrtPriceWithinUint160(price)) {
    errors.priceInput = "Initial price is outside the uint160 sqrt-price range."
  }
  if (values.priceInput.kind === "price" && isPositiveDecimal(price) && decimalToSqrtPriceX96(price) === 0n) {
    errors.priceInput = "Initial price is too small to encode as sqrtPriceX96."
  }
  if (deadline === null || deadline <= now) errors.deadline = "Deadline must be a future date and time."

  if (
    Object.keys(errors).length > 0 ||
    !token0 ||
    !token1 ||
    fee === null ||
    tickSpacing === null ||
    deadline === null
  ) {
    return { errors, request: null }
  }

  return {
    errors,
    request: {
      token0,
      token1,
      fee,
      tickSpacing,
      initialPrice: values.priceInput,
      deadline,
    },
  }
}

export function buildPoolCreationTransactionIntent(request: PoolCreationRequest) {
  const sqrtPriceX96 =
    request.initialPrice.kind === "sqrtPriceX96"
      ? BigInt(request.initialPrice.value)
      : decimalToSqrtPriceX96(request.initialPrice.value)
  return {
    functionName: "createPoolWithDeadline" as const,
    args: [
      request.token0,
      request.token1,
      request.fee,
      request.tickSpacing,
      sqrtPriceX96,
      BigInt(request.deadline),
    ] as const,
    deadline: request.deadline,
  }
}

function parseAddress(value: string): `0x${string}` | null {
  if (!isAddress(value)) return null
  try {
    return getAddress(value)
  } catch {
    return null
  }
}

function parsePositiveInteger(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function isPositiveInteger(value: string): boolean {
  return /^\d+$/.test(value.trim()) && BigInt(value) > 0n
}

function isPositiveDecimal(value: string): boolean {
  if (!/^\d+(\.\d+)?$/.test(value)) return false
  return Number(value) > 0
}

function isDecimalSqrtPriceWithinUint160(value: string): boolean {
  const [whole = ""] = value.split(".")
  if (whole.length > 40) return false
  return decimalToSqrtPriceX96(value) <= MAX_UINT160
}

function parseDeadline(value: string): number | null {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : null
}

function deploymentConfig(): { readonly address: `0x${string}`; readonly chainId: number | null } | null {
  const address = import.meta.env.VITE_POOL_FACTORY_ADDRESS
  if (!address || !isAddress(address)) return null
  const chainIdValue = import.meta.env.VITE_POOL_FACTORY_CHAIN_ID
  const chainId = chainIdValue && /^\d+$/.test(chainIdValue) ? Number(chainIdValue) : null
  return { address: getAddress(address), chainId }
}

export const Route = createFileRoute("/pools/new")({ component: NewPoolPage })

function NewPoolPage() {
  const { isConnected } = useAccount()
  const config = deploymentConfig()
  const [values, setValues] = useStateWithFormDefaults()
  const [submitted, setSubmitted] = useState(false)
  const [recheckAcknowledged, setRecheckAcknowledged] = useState(false)
  const [intentPrepared, setIntentPrepared] = useState(false)
  const validation = validatePoolCreationForm(values)
  const canPrepare = Boolean(isConnected && validation.request && recheckAcknowledged)

  const update = (field: keyof PoolCreationFormValues, value: string) => {
    setValues((current) => ({ ...current, [field]: value }))
    setSubmitted(false)
    setIntentPrepared(false)
  }

  const submit = () => {
    setSubmitted(true)
    if (canPrepare && validation.request) setIntentPrepared(true)
  }

  const displayError = (field: keyof PoolCreationFormValues | "pair") =>
    submitted ? validation.errors[field] : undefined

  const feePercentHint = (() => {
    const raw = values.fee.trim()
    if (/^\d+$/.test(raw)) {
      const fee = Number(raw)
      if (Number.isSafeInteger(fee) && fee > 0 && fee <= MAX_V4_FEE) {
        return `${raw} means a ${(fee / 10_000).toFixed(2)}% pool fee, paid by swappers to liquidity providers.`
      }
    }
    return "Enter the fee in hundredths of a bip, for example 3000 for a 0.30% pool fee."
  })()

  return (
    <div className="mx-auto min-w-0 max-w-3xl py-8">
      <PageHeader
        title="Create a new pool"
        eyebrow="Pool creation"
        description="Choose the token pair, the pool fee, and the opening price. Nothing is submitted from this page yet: the review step below explains why."
        actions={
          <Link to="/pools" search={{ sortBy: "tvl", filterToken: "" }} className="btn btn-ghost min-h-11">
            Back to pools
          </Link>
        }
      />

      <Card>
        <CardBody className="gap-6">
          <section>
            <CardTitle className="mb-4 text-lg">Pool pair</CardTitle>
            <div className="grid gap-4 md:grid-cols-2">
              <Input
                id="token0"
                label="Token0 address"
                placeholder="0x…"
                value={values.token0}
                {...inputError(displayError("token0"))}
                onChange={(e) => update("token0", e.target.value)}
              />
              <Input
                id="token1"
                label="Token1 address"
                placeholder="0x…"
                value={values.token1}
                {...inputError(displayError("token1"))}
                onChange={(e) => update("token1", e.target.value)}
              />
            </div>
            {displayError("pair") ? (
              <p className="mt-2 text-sm text-error" role="alert">
                {displayError("pair")}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-base-content/70">
              Addresses are normalized to checksum form and must be sorted token0 &lt; token1.
            </p>
          </section>

          <section>
            <CardTitle className="mb-4 text-lg">Pool parameters</CardTitle>
            <div className="grid gap-4 md:grid-cols-2">
              <Input
                id="fee"
                label="Pool fee"
                hint={feePercentHint}
                inputMode="numeric"
                placeholder="3000"
                value={values.fee}
                {...inputError(displayError("fee"))}
                onChange={(e) => update("fee", e.target.value)}
              />
              <Input
                id="tick-spacing"
                label="Tick spacing"
                hint="Gap between usable ticks in this pool, for example 60."
                inputMode="numeric"
                placeholder="60"
                value={values.tickSpacing}
                {...inputError(displayError("tickSpacing"))}
                onChange={(e) => update("tickSpacing", e.target.value)}
              />
            </div>
            <div className="join join-vertical mt-4 w-full sm:join-horizontal">
              <button
                type="button"
                aria-pressed={values.priceInput.kind === "price"}
                className={`join-item btn btn-sm min-h-11 ${values.priceInput.kind === "price" ? "btn-primary" : "btn-ghost"}`}
                onClick={() =>
                  setValues((current) => ({
                    ...current,
                    priceInput: { kind: "price", value: current.priceInput.value },
                  }))
                }
              >
                Price
              </button>
              <button
                type="button"
                aria-pressed={values.priceInput.kind === "sqrtPriceX96"}
                className={`join-item btn btn-sm min-h-11 ${values.priceInput.kind === "sqrtPriceX96" ? "btn-primary" : "btn-ghost"}`}
                onClick={() =>
                  setValues((current) => ({
                    ...current,
                    priceInput: { kind: "sqrtPriceX96", value: current.priceInput.value },
                  }))
                }
              >
                sqrtPriceX96
              </button>
            </div>
            <Input
              id="initial-price"
              label={
                values.priceInput.kind === "price" ? "Initial price (token1 per token0)" : "Initial sqrt price (Q64.96)"
              }
              inputMode="decimal"
              placeholder={values.priceInput.kind === "price" ? "1.0" : Q96.toString()}
              value={values.priceInput.value}
              {...inputError(displayError("priceInput"))}
              onChange={(e) =>
                setValues((current) => ({ ...current, priceInput: { ...current.priceInput, value: e.target.value } }))
              }
            />
          </section>

          <section className="rounded-box border border-base-300 bg-base-100 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">Protocol fee on this transaction</span>
              <span className="badge badge-success badge-outline badge-sm">Free</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-base-content/70">
              Pool creation pulls no tokens, so the immutable {PROTOCOL_FEE_PERCENT_LABEL} entry fee does not apply
              here. That fee is charged on the opening liquidity deposit when it is routed through the AetherDEX router.
              Swaps, rebalance, and TP/SL execution remain protocol-fee-free.
            </p>
          </section>

          <section>
            <CardTitle className="mb-4 text-lg">Review before preparing</CardTitle>
            <div className="grid gap-4">
              <Input
                id="deadline"
                label="Transaction deadline"
                hint="How long the prepared transaction stays valid."
                type="datetime-local"
                value={values.deadline}
                {...inputError(displayError("deadline"))}
                onChange={(e) => update("deadline", e.target.value)}
              />

              <div className="alert alert-warning min-w-0 items-start text-sm">
                <div className="min-w-0">
                  <p className="font-semibold">Execution-time price re-check required</p>
                  <p>
                    This acknowledgement is required, but the current UI does not read a live oracle. A deployed factory
                    or API price guard must be added before production submission is enabled.
                  </p>
                </div>
              </div>
              <label className="label min-w-0 cursor-pointer justify-start gap-3">
                <input
                  type="checkbox"
                  className="checkbox flex-none checkbox-primary"
                  checked={recheckAcknowledged}
                  onChange={(e) => setRecheckAcknowledged(e.target.checked)}
                />
                <span className="min-w-0 max-w-full whitespace-normal break-words">
                  I understand the price will be checked again at execution time.
                </span>
              </label>

              {!config ? (
                <p className="text-sm text-base-content/80">
                  Pool factory deployment is not configured for this environment. Preparing an intent stays local to
                  this page.
                </p>
              ) : null}
              {config ? (
                <p className="text-sm text-base-content/80">
                  Factory address detected, but the live price guard is not configured. No transaction will be
                  submitted.
                </p>
              ) : null}
              {!isConnected ? (
                <p className="text-sm text-base-content/80">Connect a wallet to prepare a protected transaction.</p>
              ) : null}
              {intentPrepared ? (
                <p className="alert alert-warning text-sm" role="status">
                  Pool creation intent prepared locally. No transaction was submitted because the live price guard is
                  not configured.
                </p>
              ) : null}
              <Button type="button" fullWidth disabled={!canPrepare} onClick={submit}>
                Prepare pool creation intent
              </Button>
            </div>
          </section>
        </CardBody>
      </Card>
    </div>
  )
}

function useStateWithFormDefaults() {
  const [values, setValues] = useState<PoolCreationFormValues>({
    token0: "",
    token1: "",
    fee: "3000",
    tickSpacing: "60",
    priceInput: { kind: "price", value: "1" },
    deadline: "",
  })
  return [values, setValues] as const
}

function inputError(error: string | undefined): { readonly error: string } | Record<string, never> {
  return error ? { error } : {}
}

function decimalToSqrtPriceX96(value: string): bigint {
  const [whole = "0", fraction = ""] = value.split(".")
  const scale = 10n ** 18n
  const normalizedFraction = fraction.padEnd(18, "0").slice(0, 18)
  const scaledPrice = BigInt(whole) * scale + BigInt(normalizedFraction)
  return (integerSqrt(scaledPrice) * Q96) / 10n ** 9n
}

function integerSqrt(value: bigint): bigint {
  let result = value
  let next = (result + 1n) / 2n
  while (next < result) {
    result = next
    next = (result + value / result) / 2n
  }
  return result
}

import { type FormEvent, useMemo, useState } from "react"
import { parseUnits } from "viem"
import { useTokenBalance } from "../../hooks/useTokenBalance"
import {
  describeTpSlTriggerCondition,
  evaluateTpSlTrigger,
  humanPriceToTriggerPriceX18,
  rawPriceX18FromSqrtPriceX96,
  type TpSlFormValues,
  type TpSlOrderTypeName,
  type TpSlPoolContext,
  type TpSlTokenContext,
  triggerPriceX18ToHumanPrice,
  validateTpSlForm,
} from "../../lib/tp-sl"
import { Button } from "../ui/Button"
import { Input } from "../ui/Input"

export interface TpSlCreateResult {
  readonly orderId: number
  readonly creationTxHash: string
}

interface TpSlCreateFormProps {
  readonly pool: TpSlPoolContext | null
  readonly token0: TpSlTokenContext | null
  readonly token1: TpSlTokenContext | null
  readonly tpslAddress: `0x${string}` | null
  readonly isAuthenticated: boolean
  readonly authLoading: boolean
  readonly authError?: string | undefined
  readonly onSignIn: () => void
  readonly onCreate: (values: TpSlFormValues) => Promise<TpSlCreateResult>
  /** Set when an on-chain creation succeeded but API registration failed; retrying must not re-create the order. */
  readonly registrationRetry?: {
    readonly creationTxHash: string
    readonly onRetry: () => Promise<void>
  } | null
}

const initialValues: TpSlFormValues = {
  orderType: "take_profit",
  zeroForOne: true,
  triggerPrice: "",
  amountIn: "",
  minAmountOut: "",
  twapWindow: "300",
  slippageBps: "50",
  deadlineSeconds: "86400",
}

export function TpSlCreateForm({
  pool,
  token0,
  token1,
  tpslAddress,
  isAuthenticated,
  authLoading,
  authError,
  onSignIn,
  onCreate,
  registrationRetry = null,
}: TpSlCreateFormProps) {
  const [values, setValues] = useState<TpSlFormValues>(initialValues)
  const [submitted, setSubmitted] = useState(false)
  const [pending, setPending] = useState(false)
  const [retryPending, setRetryPending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [success, setSuccess] = useState<TpSlCreateResult | null>(null)

  const symbol0 = token0?.symbol ?? "Token 0"
  const symbol1 = token1?.symbol ?? "Token 1"
  const tokenInSymbol = values.zeroForOne ? symbol0 : symbol1
  const tokenOutSymbol = values.zeroForOne ? symbol1 : symbol0
  const poolDataUnavailable = pool === null || token0 === null || token1 === null
  const tokenInContext = values.zeroForOne ? token0 : token1
  const tokenInBalance = useTokenBalance(tokenInContext)
  const amountInExceedsBalance = useMemo(() => {
    if (tokenInBalance.status !== "ready" || tokenInBalance.rawValue === undefined || tokenInContext === null) {
      return false
    }
    try {
      return parseUnits(values.amountIn.trim(), tokenInContext.decimals) > tokenInBalance.rawValue
    } catch {
      return false
    }
  }, [tokenInBalance, tokenInContext, values.amountIn])

  const validation = useMemo(
    () =>
      validateTpSlForm(values, { token0Decimals: token0?.decimals ?? null, token1Decimals: token1?.decimals ?? null }),
    [values, token0, token1],
  )
  const errors = submitted ? validation.errors : {}

  const currentHumanPrice = useMemo(() => {
    if (!pool || !token0 || !token1) return null
    try {
      const rawX18 = rawPriceX18FromSqrtPriceX96(BigInt(pool.sqrtPriceX96))
      if (rawX18 <= 0n) return null
      return triggerPriceX18ToHumanPrice(rawX18, token0.decimals, token1.decimals)
    } catch {
      return null
    }
  }, [pool, token0, token1])

  const spotAlreadyBreached = useMemo(() => {
    if (!pool || !token0 || !token1 || currentHumanPrice === null) return false
    try {
      const rawX18 = rawPriceX18FromSqrtPriceX96(BigInt(pool.sqrtPriceX96))
      const trigger = humanPriceToTriggerPriceX18(values.triggerPrice, token0.decimals, token1.decimals)
      return (
        evaluateTpSlTrigger({
          orderType: values.orderType === "take_profit" ? 0 : 1,
          zeroForOne: values.zeroForOne,
          spotPriceX18: rawX18,
          twapPriceX18: null,
          triggerPriceX18: trigger,
        }).spotBreached === true
      )
    } catch {
      return false
    }
  }, [pool, token0, token1, currentHumanPrice, values.orderType, values.zeroForOne, values.triggerPrice])

  const updateValue = <Field extends keyof TpSlFormValues>(field: Field, value: TpSlFormValues[Field]) => {
    setSuccess(null)
    setErrorMessage(null)
    setValues((current) => ({ ...current, [field]: value }))
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    setSuccess(null)
    setErrorMessage(null)
    if (!validation.valid) return
    setPending(true)
    try {
      const result = await onCreate(values)
      setSuccess(result)
      setValues((current) => ({ ...current, triggerPrice: "", amountIn: "", minAmountOut: "" }))
      setSubmitted(false)
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : "Unable to create the TP/SL order")
    } finally {
      setPending(false)
    }
  }

  const handleRetryRegistration = async () => {
    if (!registrationRetry) return
    setRetryPending(true)
    setErrorMessage(null)
    try {
      await registrationRetry.onRetry()
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : "Registration retry failed")
    } finally {
      setRetryPending(false)
    }
  }

  const submitDisabled = pending || poolDataUnavailable || tpslAddress === null || !isAuthenticated || authLoading
  const submitDisabledReason = pending
    ? null
    : tpslAddress === null
      ? "Creation is unavailable until the AetherTPSL contract is configured for this deployment."
      : poolDataUnavailable
        ? "Pool and token data is still loading, so the order cannot be built safely yet."
        : authLoading
          ? "Checking your sign-in status."
          : !isAuthenticated
            ? "Sign in before creating an order."
            : null

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      {tpslAddress === null ? (
        <p className="alert alert-warning items-start text-sm" role="alert">
          <span>
            The AetherTPSL contract is not configured for this deployment (set{" "}
            <span className="font-mono">VITE_TPSL_ADDRESS</span>). Orders cannot be created on-chain, so creation is
            disabled rather than faked.
          </span>
        </p>
      ) : null}
      {poolDataUnavailable ? (
        <p className="alert alert-warning items-start text-sm" role="alert">
          <span>
            Pool and token data for this position is unavailable, so the order&apos;s pool key and token decimals cannot
            be built safely.
          </span>
        </p>
      ) : null}

      {currentHumanPrice !== null ? (
        <p className="text-sm text-base-content/60">
          Current price:{" "}
          <span className="font-mono">
            {currentHumanPrice} {symbol1} per {symbol0}
          </span>
        </p>
      ) : null}
      <p className="text-sm text-base-content/60">
        Trigger condition: {describeTpSlTriggerCondition(values.orderType, values.zeroForOne)}. The keeper executes only
        when both spot and TWAP breach, and pulls {tokenInSymbol} from your wallet at execution — keep an ERC20
        allowance for AetherTPSL in place.
      </p>
      {spotAlreadyBreached ? (
        <p className="alert alert-warning items-start text-sm" role="alert">
          <span>Spot is already past this trigger. Execution still requires the TWAP leg to breach as well.</span>
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-base-content/80">Order type</span>
          <select
            id="tpsl-order-type"
            className="select w-full"
            value={values.orderType}
            onChange={(event) => updateValue("orderType", event.target.value as TpSlOrderTypeName)}
          >
            <option value="take_profit">Take profit</option>
            <option value="stop_loss">Stop loss</option>
          </select>
        </label>
        <label className="block min-w-0">
          <span className="mb-1.5 block text-sm font-medium text-base-content/80">Direction</span>
          <select
            id="tpsl-direction"
            className="select w-full"
            value={values.zeroForOne ? "zeroForOne" : "oneForZero"}
            onChange={(event) => updateValue("zeroForOne", event.target.value === "zeroForOne")}
          >
            <option value="zeroForOne">
              Sell {symbol0} for {symbol1}
            </option>
            <option value="oneForZero">
              Sell {symbol1} for {symbol0}
            </option>
          </select>
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          id="tpsl-trigger-price"
          label={`Trigger price (${symbol1} per ${symbol0})`}
          type="text"
          inputMode="decimal"
          placeholder="3000"
          value={values.triggerPrice}
          error={errors.triggerPrice}
          onChange={(event) => updateValue("triggerPrice", event.target.value)}
        />
        <Input
          id="tpsl-amount-in"
          label={`Amount in (${tokenInSymbol})`}
          type="text"
          inputMode="decimal"
          placeholder="0.1"
          value={values.amountIn}
          error={errors.amountIn}
          onChange={(event) => updateValue("amountIn", event.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          id="tpsl-min-amount-out"
          label={`Minimum amount out (${tokenOutSymbol})`}
          type="text"
          inputMode="decimal"
          placeholder="0"
          value={values.minAmountOut}
          error={errors.minAmountOut}
          onChange={(event) => updateValue("minAmountOut", event.target.value)}
        />
        <Input
          id="tpsl-twap-window"
          label="TWAP window (seconds)"
          type="number"
          min="1"
          max="3600"
          step="1"
          value={values.twapWindow}
          error={errors.twapWindow}
          onChange={(event) => updateValue("twapWindow", event.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          id="tpsl-slippage"
          label="Slippage (bps)"
          type="number"
          min="0"
          max="500"
          step="1"
          value={values.slippageBps}
          error={errors.slippageBps}
          onChange={(event) => updateValue("slippageBps", event.target.value)}
        />
        <Input
          id="tpsl-deadline"
          label="Deadline (seconds from now)"
          type="number"
          min="60"
          max="2592000"
          step="60"
          value={values.deadlineSeconds}
          error={errors.deadlineSeconds}
          onChange={(event) => updateValue("deadlineSeconds", event.target.value)}
        />
      </div>
      {tokenInBalance.status === "ready" ? (
        <p className="text-xs text-base-content/60" role="status">
          Wallet balance: {tokenInBalance.formatted ?? "0"} {tokenInSymbol}
        </p>
      ) : tokenInBalance.status === "loading" ? (
        <p className="text-xs text-base-content/60" role="status">
          Wallet balance: loading…
        </p>
      ) : tokenInBalance.status === "error" ? (
        <p className="text-xs text-base-content/60" role="status">
          Wallet balance could not be loaded. The keeper still needs enough {tokenInSymbol} and an allowance at
          execution time.
        </p>
      ) : null}
      {amountInExceedsBalance ? (
        <p className="alert alert-warning items-start text-sm" role="alert">
          <span>
            Amount in exceeds your current {tokenInSymbol} balance. The keeper pulls this amount at execution, so fund
            the wallet or lower the amount before the trigger fires.
          </span>
        </p>
      ) : null}
      <p className="text-xs text-base-content/60">
        Trigger prices are entered as a human {symbol1}-per-{symbol0} price and converted to the contract&apos;s
        raw-ratio X18 using each token&apos;s decimals. Slippage is stored on the order and capped by the contract at
        500 bps (5%); execution also enforces your minimum amount out on-chain, which is the binding guard.
      </p>

      {authError ? (
        <p className="alert alert-error items-start text-sm" role="alert">
          <span>{authError}</span>
        </p>
      ) : null}
      {errorMessage ? (
        <p className="alert alert-error items-start text-sm" role="alert">
          <span>{errorMessage}</span>
        </p>
      ) : null}
      {success ? (
        <p className="alert alert-success items-start text-sm" role="status">
          <span>
            Order #{success.orderId} created · tx <span className="font-mono">{success.creationTxHash}</span>
          </span>
        </p>
      ) : null}
      {registrationRetry ? (
        <div className="alert alert-warning items-start text-sm" role="alert">
          <span>
            On-chain order created in tx <span className="font-mono">{registrationRetry.creationTxHash}</span> but not
            yet registered with the keeper index. Retry registration instead of creating a second order.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={retryPending}
            onClick={() => void handleRetryRegistration()}
          >
            Retry registration
          </Button>
        </div>
      ) : null}

      {!isAuthenticated && !authLoading ? (
        <Button type="button" variant="secondary" fullWidth onClick={onSignIn}>
          Sign in to create orders
        </Button>
      ) : null}
      {submitDisabledReason ? (
        <p className="text-xs text-base-content/60" role="status">
          {submitDisabledReason}
        </p>
      ) : null}
      <Button type="submit" fullWidth loading={pending} disabled={submitDisabled}>
        {pending ? "Creating order…" : "Create TP/SL order"}
      </Button>
    </form>
  )
}

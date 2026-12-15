import { useId } from "react"
import type { TokenBalanceStatus } from "../../hooks/useTokenBalance"
import { shortenAddress } from "../../lib/address"
import { sanitizeAmountInput } from "../../lib/swap"
import { type Token, TokenSearch } from "../TokenSearch"

interface SwapAmountFieldProps {
  label: string
  value: string
  onChange: (value: string) => void
  token: Token | null
  onTokenChange: (token: Token) => void
  placeholder?: string
  readOnly?: boolean
  /** Formatted real balance for the connected wallet; only meaningful when balanceState is "ready". */
  balance?: string | undefined
  balanceState?: TokenBalanceStatus | undefined
  /** Fill the field with the full fetched balance. Offered only for editable fields. */
  onMax?: (() => void) | undefined
  /** Retry a failed balance read. Offered only when the read actually failed. */
  onBalanceRetry?: (() => void) | undefined
  /** Validation copy tied to the input with aria-describedby; never colour alone. */
  error?: string | undefined
}

export function SwapAmountField({
  label,
  value,
  onChange,
  token,
  onTokenChange,
  placeholder = "0.0",
  readOnly = false,
  balance,
  balanceState = "unavailable",
  onMax,
  onBalanceRetry,
  error,
}: SwapAmountFieldProps) {
  const inputId = useId()
  const errorId = error ? `${inputId}-error` : undefined
  const canUseMax = !readOnly && onMax !== undefined && balanceState === "ready" && balance !== undefined

  const balanceLabel =
    balanceState === "ready" && balance !== undefined
      ? `Balance: ${balance}`
      : balanceState === "loading"
        ? "Balance: loading…"
        : "Balance unavailable"

  return (
    <div className="rounded-xl border hairline bg-base-200/60 p-4">
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-xs text-base-content/60">
        <label htmlFor={inputId} className="cursor-pointer font-medium">
          {label}
        </label>
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate tabular-nums">{balanceLabel}</span>
          {canUseMax ? (
            <button
              type="button"
              onClick={onMax}
              aria-label={token ? `Use full ${token.symbol} balance` : "Use full balance"}
              className="btn btn-ghost btn-xs min-h-10 shrink-0 px-2 font-semibold text-primary"
            >
              MAX
            </button>
          ) : null}
          {balanceState === "error" && onBalanceRetry ? (
            <button
              type="button"
              onClick={onBalanceRetry}
              className="btn btn-ghost btn-xs min-h-10 shrink-0 px-2 font-semibold text-primary"
            >
              Retry
            </button>
          ) : null}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          placeholder={placeholder}
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange(sanitizeAmountInput(e.target.value))}
          className="input min-w-0 flex-1 border-0 bg-transparent p-0 text-3xl font-medium tabular-nums focus:outline-none"
        />
        <TokenSearch onSelect={onTokenChange} selectedToken={token} placeholder="Search token" />
      </div>
      {token ? (
        <p className="mt-2 truncate text-xs text-base-content/50">
          {token.name}
          {token.address ? ` · ${shortenAddress(token.address, 4)}` : ""}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="mt-1 text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

import type { TokenBalanceStatus } from "../../hooks/useTokenBalance"
import { TokenChip } from "../TokenChip"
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
}: SwapAmountFieldProps) {
  const balanceLabel =
    balanceState === "ready" && balance !== undefined
      ? `Balance: ${balance}`
      : balanceState === "loading"
        ? "Balance: loading…"
        : "Balance unavailable"
  return (
    <div className="rounded-xl border hairline bg-base-200/60 p-4">
      <div className="mb-1 flex items-center justify-between text-xs text-base-content/60">
        <span>{label}</span>
        <span>{balanceLabel}</span>
      </div>
      <div className="flex items-center gap-3">
        <input
          type="text"
          inputMode="decimal"
          aria-label={label}
          placeholder={placeholder}
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))}
          className="input flex-1 border-0 bg-transparent p-0 text-3xl font-medium focus:outline-none"
        />
        <TokenSearch onSelect={onTokenChange} selectedToken={token} placeholder="Search token" />
      </div>
      {token ? (
        <div className="mt-2">
          <TokenChip token={token} />
        </div>
      ) : null}
    </div>
  )
}

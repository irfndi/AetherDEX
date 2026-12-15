import { AlertTriangle } from "lucide-react"
import {
  formatAmount,
  formatQuoteCountdown,
  formatRate,
  isHighPriceImpact,
  quoteSecondsRemaining,
  type SwapQuote,
} from "../../lib/swap"
import type { Token } from "../TokenSearch"

interface QuoteDetailsProps {
  quote: SwapQuote
  tokenIn: Token
  tokenOut: Token
  /** Ticking clock from the swap page so the countdown stays honest. */
  now?: number
}

export function QuoteDetails({ quote, tokenIn, tokenOut, now = Date.now() }: QuoteDetailsProps) {
  const secondsRemaining = quoteSecondsRemaining(quote.expiresAt, now)
  const expired = secondsRemaining <= 0
  const highImpact = isHighPriceImpact(quote)

  return (
    <div className="space-y-1">
      <dl className="space-y-1">
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Rate</dt>
          <dd className="text-right tabular-nums">
            1 {tokenIn.symbol} = {formatRate(quote.amountIn, quote.amountOut, tokenIn.decimals, tokenOut.decimals)}{" "}
            {tokenOut.symbol}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Price impact</dt>
          <dd className={`tabular-nums ${highImpact ? "font-semibold text-signal" : ""}`}>
            {(quote.priceImpact * 100).toFixed(2)}%
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Pool fee (to LPs)</dt>
          <dd className="tabular-nums">{(quote.fee / 10_000).toFixed(2)}%</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Protocol fee</dt>
          <dd className="text-success">Free · 0%</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Min received</dt>
          <dd className="text-right tabular-nums">
            {formatAmount(quote.minAmountOut, tokenOut.decimals)} {tokenOut.symbol}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Network fee</dt>
          <dd className="tabular-nums">~{quote.gasEstimate}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-base-content/60">Quote expires in</dt>
          <dd className={`tabular-nums ${expired || secondsRemaining <= 10 ? "font-semibold text-warning" : ""}`}>
            {expired ? "Expired" : formatQuoteCountdown(secondsRemaining)}
          </dd>
        </div>
      </dl>
      {highImpact ? (
        <p className="flex gap-2 border-t hairline pt-2 text-warning" role="note">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            High price impact: this swap may execute at a much worse rate than the market price, and your transaction
            could be exposed to sandwich trades. Check the amount you receive and the slippage tolerance before
            confirming.
          </span>
        </p>
      ) : null}
    </div>
  )
}

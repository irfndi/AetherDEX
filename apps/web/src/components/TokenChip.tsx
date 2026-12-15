import { X } from "lucide-react"
import { useState } from "react"
import { shortenAddress } from "../lib/address"
import { isSafeImageUrl } from "../lib/image"

export interface Token {
  address: string
  symbol: string
  name: string
  decimals: number
  logoURI?: string
}

interface TokenChipProps {
  token: Token
  onRemove?: () => void
  className?: string
}

export function TokenChip({ token, onRemove, className = "" }: TokenChipProps) {
  const [failedLogoUri, setFailedLogoUri] = useState<string | null>(null)

  const showLogo = token.logoURI !== undefined && isSafeImageUrl(token.logoURI) && failedLogoUri !== token.logoURI
  const showMonogram = token.logoURI !== undefined && !showLogo
  return (
    <div className={`badge badge-outline gap-1.5 px-2.5 py-3.5 ${className}`.trim()}>
      {showLogo ? (
        <img
          src={token.logoURI}
          alt={token.symbol}
          width={16}
          height={16}
          className="size-4 shrink-0 rounded-full"
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setFailedLogoUri(token.logoURI ?? null)}
        />
      ) : showMonogram ? (
        <span
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-base-300 text-[0.625rem] font-semibold"
          aria-hidden="true"
        >
          {token.symbol.charAt(0)}
        </span>
      ) : null}
      <span className="font-semibold">{token.symbol}</span>
      <span className="text-xs text-base-content/70">{shortenAddress(token.address, 3)}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="btn btn-ghost btn-xs -ms-0.5 size-6 min-h-6 p-0"
          aria-label={`Remove ${token.symbol}`}
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

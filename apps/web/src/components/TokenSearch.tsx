import type { Token as DefaultListToken } from "@aetherdex/shared"
import { Effect } from "effect"
import { Fragment, memo, useCallback, useEffect, useRef, useState } from "react"
import { isValidAddress, shortenAddress } from "../lib/address"
import { fetchTokenByAddress, fetchTokens } from "../lib/api"

export interface Token {
  address: string
  symbol: string
  name: string
  decimals: number
  logoURI?: string
}

function toToken(t: DefaultListToken): Token {
  return {
    address: t.address,
    symbol: t.symbol,
    name: t.name,
    decimals: t.decimals,
    ...(t.logoUrl ? { logoURI: t.logoUrl } : {}),
  }
}

interface TokenSearchProps {
  onSelect: (token: Token) => void
  selectedToken?: Token | null
  placeholder?: string
}

const ALLOWED_IMAGE_HOSTS = new Set([
  "raw.githubusercontent.com",
  "assets.coingecko.com",
  "tokens.1inch.io",
  "cdn.dexscreener.com",
])

const safeImageUrlCache = new Map<string, boolean>()

function isSafeImageUrl(url: string): boolean {
  const cached = safeImageUrlCache.get(url)
  if (cached !== undefined) return cached
  let result: boolean
  try {
    const parsed = new URL(url)
    result = parsed.protocol === "https:" && ALLOWED_IMAGE_HOSTS.has(parsed.hostname)
  } catch {
    result = false
  }
  // Bounded: token logos are a small, stable set; drop rather than grow.
  if (safeImageUrlCache.size >= 256) safeImageUrlCache.clear()
  safeImageUrlCache.set(url, result)
  return result
}

const DEFAULT_LIST_LIMIT = 100

/**
 * The default token list is page-global data, but each picker used to fetch,
 * decode, and retain its own copy (the swap page mounts two pickers). One
 * shared in-flight/result promise per session: a failure clears the cache so
 * reopening a picker still retries.
 */
let defaultTokensPromise: Promise<Token[]> | null = null

function loadDefaultTokens(): Promise<Token[]> {
  if (!defaultTokensPromise) {
    defaultTokensPromise = (async (): Promise<Token[]> => {
      try {
        const res = await Effect.runPromise(fetchTokens({ limit: DEFAULT_LIST_LIMIT }))
        return res.tokens.map(toToken)
      } catch (error) {
        defaultTokensPromise = null
        throw error
      }
    })()
  }
  return defaultTokensPromise
}

/** Test-only: drop the shared default-list cache between stubbed-fetch cases. */
export function resetDefaultTokenListCache(): void {
  defaultTokensPromise = null
}

const TokenListItem = memo(function TokenListItem({
  token,
  isSelected,
  onSelect,
}: {
  token: Token
  isSelected: boolean
  onSelect: (token: Token) => void
}) {
  return (
    <li key={token.address}>
      <button
        type="button"
        className={`flex items-center gap-3 ${isSelected ? "active" : ""}`}
        onClick={() => onSelect(token)}
      >
        {token.logoURI && isSafeImageUrl(token.logoURI) ? (
          <img src={token.logoURI} alt={token.symbol} className="size-6 rounded-full" loading="lazy" decoding="async" />
        ) : (
          <div className="avatar placeholder">
            <div className="bg-base-300 size-6 rounded-full text-[0.625rem]">
              <span>{token.symbol.slice(0, 2)}</span>
            </div>
          </div>
        )}
        <div className="flex flex-col items-start">
          <span className="font-semibold">{token.symbol}</span>
          <span className="text-xs text-base-content/50">
            {token.address === "0x0000000000000000000000000000000000000000"
              ? token.name
              : `${token.name} \u00B7 ${shortenAddress(token.address, 4)}`}
          </span>
        </div>
      </button>
    </li>
  )
})

/**
 * Token search backed by the API's `/tokens` endpoint — the canonical Uniswap
 * default token list (server-validated + chainId-filtered). No hardcoded or
 * custom-curated lists.
 */
export function TokenSearch({ onSelect, selectedToken, placeholder = "Search token" }: TokenSearchProps) {
  const [query, setQuery] = useState("")
  const [isOpen, setIsOpen] = useState(false)
  const [results, setResults] = useState<Token[]>([])
  const [defaultTokens, setDefaultTokens] = useState<Token[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const defaultsLoadedRef = useRef(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  // Load the default-list top tokens once, when the picker first opens.
  // Mark "loaded" only after a RETAINED successful response — on failure or on
  // unmount/cancel the flag stays unset so reopening the picker retries instead of
  // showing an empty default list for the component's lifetime.
  useEffect(() => {
    if (!isOpen || defaultsLoadedRef.current) return
    let cancelled = false
    loadDefaultTokens()
      .then((tokens) => {
        if (cancelled) return
        defaultsLoadedRef.current = true
        setDefaultTokens(tokens)
      })
      .catch(() => {
        if (!cancelled) setDefaultTokens([])
      })
    return () => {
      cancelled = true
    }
  }, [isOpen])

  const searchSeqRef = useRef(0)

  const searchTokens = useCallback(async (searchQuery: string) => {
    const q = searchQuery.trim()
    if (!q) {
      // Invalidate any in-flight request so its response is dropped.
      searchSeqRef.current += 1
      setResults([])
      setIsSearching(false)
      return
    }

    const seq = ++searchSeqRef.current
    setIsSearching(true)
    try {
      if (isValidAddress(q)) {
        const found = await Effect.runPromise(fetchTokenByAddress(q))
        if (seq !== searchSeqRef.current) return
        setResults(found ? [toToken(found)] : [])
        return
      }
      const res = await Effect.runPromise(fetchTokens({ query: q, limit: 50 }))
      if (seq !== searchSeqRef.current) return
      setResults(res.tokens.map(toToken))
    } catch {
      if (seq === searchSeqRef.current) setResults([])
    } finally {
      if (seq === searchSeqRef.current) setIsSearching(false)
    }
  }, [])

  useEffect(() => {
    setIsSearching(true)
    const timer = setTimeout(() => {
      searchTokens(query)
    }, 300)
    return () => {
      clearTimeout(timer)
      // A new query supersedes any request still in flight from the old one.
      searchSeqRef.current += 1
    }
  }, [query, searchTokens])

  // Stable identity so memoized TokenListItems don't re-render (and re-parse
  // logo URLs) on every keystroke just because this closure is new.
  const handleSelectToken = useCallback(
    (token: Token) => {
      onSelect(token)
      setQuery("")
      setIsOpen(false)
      setResults([])
    },
    [onSelect],
  )

  return (
    <div ref={containerRef} className="relative">
      <div className="join w-full">
        <button
          type="button"
          className="btn btn-outline join-item gap-2 min-w-[120px] justify-start"
          onClick={() => {
            setIsOpen(!isOpen)
            inputRef.current?.focus()
          }}
        >
          {selectedToken ? (
            <Fragment>
              {selectedToken.logoURI && isSafeImageUrl(selectedToken.logoURI) && (
                <img src={selectedToken.logoURI} alt={selectedToken.symbol} className="size-5 rounded-full" />
              )}
              <span className="font-semibold">{selectedToken.symbol}</span>
            </Fragment>
          ) : (
            <span className="text-base-content/50">Select token</span>
          )}
        </button>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIsOpen(true)
          }}
          onFocus={() => setIsOpen(true)}
          placeholder={placeholder}
          className="input input-bordered join-item flex-1"
        />
      </div>

      {isOpen && (
        <div className="absolute z-50 mt-1 w-full rounded-box border border-base-300 bg-base-100 shadow-lg">
          <ul className="menu max-h-60 overflow-y-auto p-2">
            {isSearching && query.trim() && (
              <li className="disabled">
                <span className="loading loading-spinner loading-sm" />
                Searching…
              </li>
            )}

            {!isSearching && results.length === 0 && query.trim() && (
              <li className="disabled">
                <span className="text-base-content/50">No tokens found</span>
              </li>
            )}

            {results.map((token) => (
              <TokenListItem
                key={token.address}
                token={token}
                isSelected={selectedToken?.address === token.address}
                onSelect={handleSelectToken}
              />
            ))}

            {!query.trim() &&
              defaultTokens.map((token) => (
                <TokenListItem
                  key={token.address}
                  token={token}
                  isSelected={selectedToken?.address === token.address}
                  onSelect={handleSelectToken}
                />
              ))}
          </ul>
        </div>
      )}
    </div>
  )
}

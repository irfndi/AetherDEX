import type { Token as DefaultListToken } from "@aetherdex/shared"
import { Check } from "lucide-react"
import { Fragment, type KeyboardEvent, memo, useCallback, useEffect, useId, useRef, useState } from "react"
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
        const res = await fetchTokens({ limit: DEFAULT_LIST_LIMIT })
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
  isActive,
  optionId,
  onSelect,
  onHover,
  index,
}: {
  token: Token
  isSelected: boolean
  isActive: boolean
  optionId: string
  onSelect: (token: Token) => void
  onHover: (index: number) => void
  index: number
}) {
  const [logoFailed, setLogoFailed] = useState(false)
  const showLogo = Boolean(token.logoURI) && isSafeImageUrl(token.logoURI ?? "") && !logoFailed

  return (
    <li
      id={optionId}
      tabIndex={-1}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox option in an aria-activedescendant picker; focus stays on the input by design
      role="option"
      aria-selected={isActive}
      data-token-address={token.address}
      onMouseEnter={() => onHover(index)}
    >
      <button
        type="button"
        tabIndex={-1}
        className={`flex min-h-11 items-center gap-3 ${isSelected ? "active" : ""} ${isActive ? "bg-base-200" : ""}`}
        onClick={() => onSelect(token)}
      >
        {showLogo ? (
          <img
            src={token.logoURI}
            alt={token.symbol}
            width={24}
            height={24}
            className="size-6 shrink-0 rounded-full"
            loading="lazy"
            decoding="async"
            onError={() => setLogoFailed(true)}
          />
        ) : (
          <div className="avatar placeholder" aria-hidden="true">
            <div className="size-6 rounded-full bg-base-300 text-[0.625rem]">
              <span>{token.symbol.slice(0, 2)}</span>
            </div>
          </div>
        )}
        <span className="flex min-w-0 flex-1 flex-col items-start">
          <span className="font-semibold">
            {token.symbol}
            {isSelected ? <span className="sr-only"> (selected)</span> : null}
          </span>
          <span className="truncate text-xs text-base-content/60">
            {token.address === "0x0000000000000000000000000000000000000000"
              ? token.name
              : `${token.name} \u00B7 ${shortenAddress(token.address, 4)}`}
          </span>
        </span>
        {isSelected ? <Check className="size-4 shrink-0 text-primary" aria-hidden="true" /> : null}
      </button>
    </li>
  )
})

type DefaultsState = "idle" | "loading" | "ready" | "error"

/**
 * Token search backed by the API's `/tokens` endpoint, the canonical Uniswap
 * default token list (server-validated + chainId-filtered). No hardcoded or
 * custom-curated lists.
 *
 * Keyboard model: the search input owns focus. Arrow keys move the active
 * option, Enter selects it, Escape closes the list and returns focus to the
 * trigger. The list keeps a scrollable, server-bounded result set (50 for a
 * search, 100 for the default list); mouse users click as before.
 */
export function TokenSearch({ onSelect, selectedToken, placeholder = "Search token" }: TokenSearchProps) {
  const [query, setQuery] = useState("")
  const [isOpen, setIsOpen] = useState(false)
  const [results, setResults] = useState<Token[]>([])
  const [defaultTokens, setDefaultTokens] = useState<Token[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [defaultsState, setDefaultsState] = useState<DefaultsState>("idle")
  const defaultsLoadedRef = useRef(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const inputId = `token-search-input-${instanceId}`
  const listboxId = `token-search-listbox-${instanceId}`
  const optionIdFor = useCallback((index: number) => `${listboxId}-option-${index}`, [listboxId])

  const trimmedQuery = query.trim()
  const visibleTokens = trimmedQuery ? results : defaultTokens

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false)
        setActiveIndex(-1)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  const loadDefaults = useCallback(() => {
    let cancelled = false
    setDefaultsState("loading")
    loadDefaultTokens()
      .then((tokens) => {
        if (cancelled) return
        defaultsLoadedRef.current = true
        setDefaultTokens(tokens)
        setDefaultsState("ready")
      })
      .catch(() => {
        if (cancelled) return
        setDefaultTokens([])
        setDefaultsState("error")
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Load the default-list top tokens once, when the picker first opens.
  // Mark "loaded" only after a RETAINED successful response. On failure or on
  // unmount/cancel the flag stays unset so reopening the picker retries instead of
  // showing an empty default list for the component's lifetime.
  useEffect(() => {
    if (!isOpen || defaultsLoadedRef.current) return
    return loadDefaults()
  }, [isOpen, loadDefaults])

  const searchSeqRef = useRef(0)

  const searchTokens = useCallback(async (searchQuery: string) => {
    const q = searchQuery.trim()
    if (!q) {
      // Invalidate any in-flight request so its response is dropped.
      searchSeqRef.current += 1
      setResults([])
      setIsSearching(false)
      setSearchError(null)
      return
    }

    const seq = ++searchSeqRef.current
    setIsSearching(true)
    setSearchError(null)
    try {
      if (isValidAddress(q)) {
        const found = await fetchTokenByAddress(q)
        if (seq !== searchSeqRef.current) return
        setResults(found ? [toToken(found)] : [])
        return
      }
      const res = await fetchTokens({ query: q, limit: 50 })
      if (seq !== searchSeqRef.current) return
      setResults(res.tokens.map(toToken))
    } catch {
      if (seq === searchSeqRef.current) {
        setResults([])
        setSearchError("Token search failed. Check your connection, then try again.")
      }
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

  // Keep the keyboard-active option inside the clamped range when results change.
  useEffect(() => {
    setActiveIndex((current) => {
      if (visibleTokens.length === 0) return -1
      if (current >= visibleTokens.length) return visibleTokens.length - 1
      return current
    })
  }, [visibleTokens.length])

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return
    document.getElementById(optionIdFor(activeIndex))?.scrollIntoView?.({ block: "nearest" })
  }, [activeIndex, isOpen, optionIdFor])

  // Stable identity so memoized TokenListItems don't re-render (and re-parse
  // logo URLs) on every keystroke just because this closure is new.
  const handleSelectToken = useCallback(
    (token: Token) => {
      onSelect(token)
      setQuery("")
      setIsOpen(false)
      setResults([])
      setActiveIndex(-1)
      setSearchError(null)
      triggerRef.current?.focus()
    },
    [onSelect],
  )

  const handleHoverOption = useCallback((index: number) => {
    setActiveIndex(index)
  }, [])

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!isOpen) setIsOpen(true)
      if (visibleTokens.length === 0) return
      const delta = event.key === "ArrowDown" ? 1 : -1
      setActiveIndex((current) => {
        const next = current + delta
        if (next < 0) return visibleTokens.length - 1
        if (next >= visibleTokens.length) return 0
        return next
      })
      return
    }
    if (event.key === "Enter" && isOpen && activeIndex >= 0) {
      const token = visibleTokens[activeIndex]
      if (token) {
        event.preventDefault()
        handleSelectToken(token)
      }
      return
    }
    if (event.key === "Escape" && isOpen) {
      event.preventDefault()
      setIsOpen(false)
      setActiveIndex(-1)
      triggerRef.current?.focus()
    }
  }

  const retrySearch = () => {
    setIsOpen(true)
    void searchTokens(query)
  }

  const retryDefaults = () => {
    setIsOpen(true)
    loadDefaults()
  }

  return (
    <div ref={containerRef} className="relative min-w-0">
      <label htmlFor={inputId} className="sr-only">
        Search tokens
      </label>
      <div className="join w-full">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          className="btn btn-outline join-item min-h-11 min-w-[120px] justify-start gap-2"
          onClick={() => {
            const nextOpen = !isOpen
            setIsOpen(nextOpen)
            setActiveIndex(-1)
            if (nextOpen) inputRef.current?.focus()
          }}
        >
          {selectedToken ? (
            <Fragment>
              {selectedToken.logoURI && isSafeImageUrl(selectedToken.logoURI) && (
                <img
                  src={selectedToken.logoURI}
                  alt={selectedToken.symbol}
                  width={20}
                  height={20}
                  className="size-5 rounded-full"
                />
              )}
              <span className="font-semibold">{selectedToken.symbol}</span>
            </Fragment>
          ) : (
            <span className="text-base-content/60">Select token</span>
          )}
        </button>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIsOpen(true)
            setActiveIndex(-1)
            setSearchError(null)
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleInputKeyDown}
          placeholder={placeholder}
          aria-haspopup="listbox"
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={isOpen && activeIndex >= 0 ? optionIdFor(activeIndex) : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          className="input join-item min-h-11 min-w-0 flex-1"
        />
      </div>

      {isOpen && (
        <div className="absolute z-50 mt-1 w-full min-w-0 rounded-box border border-base-300 bg-base-100 shadow-lg">
          {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: ul remains a menu list for styling and e2e locators; the listbox role names the picker pattern owned by the input */}
          <ul id={listboxId} role="listbox" aria-label="Tokens" className="menu max-h-60 overflow-y-auto p-2">
            {isSearching && trimmedQuery && (
              <li className="disabled" role="presentation">
                <span className="flex items-center gap-2">
                  <span className="loading loading-spinner loading-sm" aria-hidden="true" />
                  Searching…
                </span>
              </li>
            )}

            {!isSearching && !searchError && results.length === 0 && trimmedQuery && (
              <li className="disabled" role="presentation">
                <span className="flex flex-col items-start gap-0.5">
                  <span className="text-base-content/70">No tokens found</span>
                  <span className="text-xs text-base-content/50">
                    Try a symbol, a token name, or paste a full token address.
                  </span>
                </span>
              </li>
            )}

            {!trimmedQuery && defaultsState === "loading" && defaultTokens.length === 0 && (
              <li className="disabled" role="presentation">
                <span className="flex items-center gap-2" role="status">
                  <span className="loading loading-spinner loading-sm" aria-hidden="true" />
                  Loading tokens…
                </span>
              </li>
            )}

            {!trimmedQuery && defaultsState === "ready" && defaultTokens.length === 0 && (
              <li className="disabled" role="presentation">
                <span className="flex flex-col items-start gap-0.5">
                  <span className="text-base-content/70">No tokens available right now</span>
                  <span className="text-xs text-base-content/50">Type a token name or address to search.</span>
                </span>
              </li>
            )}

            {visibleTokens.map((token, index) => (
              <TokenListItem
                key={token.address}
                token={token}
                index={index}
                optionId={optionIdFor(index)}
                isSelected={selectedToken?.address === token.address}
                isActive={index === activeIndex}
                onSelect={handleSelectToken}
                onHover={handleHoverOption}
              />
            ))}
          </ul>

          {searchError && trimmedQuery ? (
            <div className="border-t border-base-300 px-4 py-3" role="alert">
              <p className="text-sm text-error">{searchError}</p>
              <button
                type="button"
                onClick={retrySearch}
                className="btn btn-outline btn-sm mt-2 min-h-10"
                aria-label="Retry token search"
              >
                Retry search
              </button>
            </div>
          ) : null}

          {!trimmedQuery && defaultsState === "error" ? (
            <div className="border-t border-base-300 px-4 py-3" role="alert">
              <p className="text-sm text-error">
                Could not load the token list. Type a token name or address to search, or try loading the list again.
              </p>
              <button
                type="button"
                onClick={retryDefaults}
                className="btn btn-outline btn-sm mt-2 min-h-10"
                aria-label="Retry loading token list"
              >
                Retry token list
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

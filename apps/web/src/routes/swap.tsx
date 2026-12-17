import { createFileRoute } from "@tanstack/react-router"
import { AlertCircle, ArrowDown, CheckCircle2, Settings2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useAccount, usePublicClient, useWaitForTransactionReceipt, useWalletClient } from "wagmi"
import { QuoteDetails } from "../components/swap/QuoteDetails"
import { SwapAmountField } from "../components/swap/SwapAmountField"
import type { Token } from "../components/TokenSearch"
import { Button } from "../components/ui/Button"
import { Card, CardBody } from "../components/ui/Card"
import { requestWalletConnect } from "../components/WalletConnect"
import { useSiweAuth } from "../hooks/useSiweAuth"
import { useTokenBalance } from "../hooks/useTokenBalance"
import {
  amountExceedsBalance,
  formatAmount,
  humanizeSwapError,
  isHighPriceImpact,
  quoteErrorMessage,
  quoteSecondsRemaining,
  type SwapQuote,
} from "../lib/swap"

export const Route = createFileRoute("/swap")({
  component: SwapPage,
})

type SwapState = "idle" | "building" | "signing" | "pending" | "success" | "error"

interface RecordSwapPayload {
  txHash: `0x${string}`
  poolId: string
  tokenIn: string
  tokenOut: string
  amountIn: string
  amountOut: string
  blockNumber?: number
  blockTimestamp?: number
  authToken: string
}

const SLIPPAGE_OPTIONS = [0.1, 0.5, 1.0] as const

/**
 * Quotes carry an `expiresAt` (ms epoch) from the API; the swap must be built
 * and signed against a fresh quote, so an expired quote is rejected up front.
 */
export function isQuoteExpired(quote: SwapQuote, now = Date.now()): boolean {
  return quote.expiresAt <= now
}

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8080/api/v1"

export function SwapPage() {
  const { isConnected, address } = useAccount()
  const { isAuthenticated, signIn, token: authToken, loading: authLoading, error: authError } = useSiweAuth()

  const [tokenIn, setTokenIn] = useState<Token | null>(null)
  const [tokenOut, setTokenOut] = useState<Token | null>(null)
  const [amountIn, setAmountIn] = useState("")
  const [slippage, setSlippage] = useState(0.5)
  const [quote, setQuote] = useState<SwapQuote | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [quoteNonce, setQuoteNonce] = useState(0)
  const [swapState, setSwapState] = useState<SwapState>("idle")
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>(undefined)
  const [recordError, setRecordError] = useState<string | null>(null)
  const [recordPending, setRecordPending] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [ackHighImpact, setAckHighImpact] = useState(false)
  const [ackQuoteKey, setAckQuoteKey] = useState<string | null>(null)
  const recordPayloadRef = useRef<RecordSwapPayload | null>(null)

  const { data: walletClient } = useWalletClient()
  const publicClient = usePublicClient()
  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    data: receipt,
  } = useWaitForTransactionReceipt({ hash: txHash })

  // Fetch quote when tokens + amount change (400ms debounce)
  useEffect(() => {
    if (!tokenIn || !tokenOut || !amountIn || Number.parseFloat(amountIn) <= 0) {
      setQuote(null)
      setQuoteError(null)
      return
    }

    let cancelled = false
    setQuoteLoading(true)
    setQuoteError(null)

    const controller = new AbortController()

    const handle = setTimeout(() => {
      const params = new URLSearchParams({
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        amountIn,
        slippage: slippage.toString(),
      })

      fetch(`${API_URL}/quote?${params}&nonce=${quoteNonce}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) {
            const body: unknown = await res.json().catch(() => null)
            throw new Error(quoteErrorMessage(res.status, body))
          }
          return res.json()
        })
        .then((data: SwapQuote) => {
          if (!cancelled) setQuote(data)
        })
        .catch((err) => {
          if (!cancelled && err.name !== "AbortError") {
            setQuoteError(err instanceof Error ? err.message : String(err))
          }
        })
        .finally(() => {
          if (!cancelled) setQuoteLoading(false)
        })
    }, 400)

    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(handle)
    }
  }, [tokenIn, tokenOut, amountIn, slippage, quoteNonce])

  // Tick once a second while a quote is on screen so its countdown is real,
  // and make any high-impact acknowledgement belong to one specific quote.
  const quoteExpiresAt = quote?.expiresAt
  useEffect(() => {
    if (quoteExpiresAt === undefined) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [quoteExpiresAt])

  // An acknowledgement belongs to one quote identity; a new quote resets it.
  const currentQuoteKey = quote ? `${quote.expiresAt}:${quote.amountOut}` : null
  if (ackQuoteKey !== currentQuoteKey) {
    setAckQuoteKey(currentQuoteKey)
    setAckHighImpact(false)
  }

  const handleAmountChange = (value: string) => {
    setAmountIn(value)
    if (swapState === "success" || swapState === "idle") {
      setTxHash(undefined)
    }
  }

  const handleSwitchTokens = () => {
    const prev = tokenIn
    setTokenIn(tokenOut)
    setTokenOut(prev)
    setAmountIn("")
  }

  const handleSwap = async () => {
    if (!quote || !tokenIn || !tokenOut) return

    if (isQuoteExpired(quote)) {
      setQuoteError("Quote expired. Fetching a new quote…")
      setQuoteNonce((n) => n + 1)
      return
    }

    if (!isConnected || !address) return

    if (!isAuthenticated) {
      await signIn()
      return
    }

    setSwapState("building")
    setQuoteError(null)
    try {
      const buildRes = await fetch(`${API_URL}/build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quote, recipient: address }),
      })
      if (!buildRes.ok) throw new Error("Failed to build swap calldata")
      const calldata = (await buildRes.json()) as { to: string; data: string; value: string }

      if (!/^0x[a-fA-F0-9]{40}$/.test(calldata.to)) {
        throw new Error(`Invalid router address from API: ${calldata.to}`)
      }
      if (!walletClient) throw new Error("Wallet client is not ready")
      setSwapState("signing")
      const hash = await walletClient.sendTransaction({
        account: address,
        to: calldata.to as `0x${string}`,
        data: calldata.data as `0x${string}`,
        value: BigInt(calldata.value || "0"),
      })
      setTxHash(hash)
      setSwapState("pending")
    } catch (err) {
      setSwapState("error")
      setQuoteError(humanizeSwapError(err))
    }
  }

  /**
   * POST the confirmed swap to the indexer. Failures are surfaced as a
   * visible banner with a manual retry instead of a silent `.catch(console.error)`.
   */
  const recordSwap = useCallback(async () => {
    const payload = recordPayloadRef.current
    if (!payload) return

    setRecordPending(true)
    setRecordError(null)
    try {
      const res = await fetch(`${API_URL}/record`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${payload.authToken}`,
        },
        body: JSON.stringify({
          txHash: payload.txHash,
          poolId: payload.poolId,
          tokenIn: payload.tokenIn,
          tokenOut: payload.tokenOut,
          amountIn: payload.amountIn,
          amountOut: payload.amountOut,
          blockNumber: payload.blockNumber,
          blockTimestamp: payload.blockTimestamp,
        }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch {
      setRecordError("Swap confirmed, but index sync failed — retry to update your portfolio")
    } finally {
      setRecordPending(false)
    }
  }, [])

  useEffect(() => {
    if (!(isConfirmed && swapState === "pending" && txHash && quote && tokenIn && tokenOut)) return

    setSwapState("success")

    if (authToken) {
      const blockNumber = receipt?.blockNumber ? Number(receipt.blockNumber) : undefined
      // viem's TransactionReceipt has no blockTimestamp — fetch it from the chain.
      const fetchTimestamp = async () => {
        let blockTimestamp: number | undefined
        if (blockNumber && publicClient) {
          try {
            const block = await publicClient.getBlock({ blockNumber: BigInt(blockNumber) })
            blockTimestamp = Number(block.timestamp)
          } catch {
            blockTimestamp = Math.floor(Date.now() / 1000)
          }
        }
        recordPayloadRef.current = {
          txHash,
          poolId: quote.poolId,
          tokenIn: tokenIn.address,
          tokenOut: tokenOut.address,
          amountIn: quote.amountIn,
          amountOut: quote.amountOut,
          ...(blockNumber ? { blockNumber } : {}),
          ...(blockTimestamp ? { blockTimestamp } : {}),
          authToken,
        }
        recordSwap()
      }
      void fetchTimestamp()
    }

    const timer = setTimeout(() => {
      setSwapState("idle")
      setAmountIn("")
      // Keep txHash + record payload so a failed /record stays retryable.
    }, 3000)

    return () => clearTimeout(timer)
  }, [isConfirmed, swapState, txHash, quote, tokenIn, tokenOut, authToken, receipt, publicClient, recordSwap])

  const secondsRemaining = quote ? quoteSecondsRemaining(quote.expiresAt, nowMs) : 0
  const quoteExpired = quote !== null && secondsRemaining <= 0
  const highPriceImpact = quote !== null && isHighPriceImpact(quote)
  const needsHighImpactAck = highPriceImpact && !quoteExpired && !ackHighImpact
  const needsAuth = isConnected && !isAuthenticated

  // Real wallet balances (B3): a fetched balance only — never a fabricated
  // zero. The insufficient-funds guard blocks submit before any signing.
  const tokenInBalance = useTokenBalance(tokenIn)
  const tokenOutBalance = useTokenBalance(tokenOut)
  const insufficientBalance =
    tokenIn !== null &&
    tokenInBalance.status === "ready" &&
    tokenInBalance.rawValue !== undefined &&
    amountExceedsBalance(amountIn, tokenInBalance.decimals ?? tokenIn.decimals, tokenInBalance.rawValue)

  const swapButtonLabel = (() => {
    if (swapState === "building") return "Building transaction…"
    if (swapState === "signing") return "Confirm in wallet…"
    if (swapState === "pending") return "Waiting for confirmation…"
    if (swapState === "success") {
      return (
        <span className="flex items-center gap-2">
          <CheckCircle2 className="size-4" />
          Swap Confirmed
        </span>
      )
    }
    if (swapState === "error") return "Swap failed. Try again"
    if (quoteExpired && !quoteLoading) return "Refresh quote"
    if (quoteLoading) return "Fetching quote…"
    return `Swap ${tokenIn?.symbol ?? "?"} → ${tokenOut?.symbol ?? "?"}`
  })()

  return (
    <div className="mx-auto max-w-md py-10 px-4">
      <Card className="relative overflow-hidden">
        <div className="contour pointer-events-none absolute inset-0" aria-hidden="true" />
        <CardBody className="relative z-10">
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="font-display text-xl font-medium tracking-tight text-base-content">Swap</h1>
                <p className="mt-1 text-sm text-base-content/60">
                  Exchange tokens at a quoted rate. Your wallet signs the swap, and AetherDEX never holds your coins.
                </p>
              </div>
              <div className="dropdown dropdown-end shrink-0">
                <button
                  type="button"
                  tabIndex={0}
                  className="btn btn-ghost btn-sm min-h-11 gap-1 px-2"
                  aria-label="Settings"
                  aria-haspopup="menu"
                >
                  <Settings2 className="size-4" aria-hidden="true" />
                  <span aria-hidden="true" className="tabular-nums">
                    {slippage.toFixed(1)}%
                  </span>
                </button>
                {/* biome-ignore lint/a11y/noNoninteractiveTabindex: DaisyUI dropdown requires tabIndex for keyboard navigation */}
                <ul tabIndex={0} className="dropdown-content menu z-10 w-56 rounded-box bg-base-200 p-2 shadow">
                  <li className="menu-title">Slippage tolerance: {slippage.toFixed(1)}%</li>
                  {SLIPPAGE_OPTIONS.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        onClick={() => setSlippage(s)}
                        aria-pressed={slippage === s}
                        className={slippage === s ? "active" : ""}
                      >
                        {s.toFixed(1)}%
                      </button>
                    </li>
                  ))}
                  <li className="px-3 py-2 text-xs text-base-content/60">
                    Minimum received follows this tolerance. A wider tolerance accepts a worse execution price.
                  </li>
                </ul>
              </div>
            </div>

            <SwapAmountField
              label="You pay"
              value={amountIn}
              onChange={handleAmountChange}
              token={tokenIn}
              onTokenChange={setTokenIn}
              placeholder="0.0"
              balance={tokenInBalance.formatted}
              balanceState={tokenInBalance.status}
              onMax={tokenInBalance.formatted ? () => handleAmountChange(tokenInBalance.formatted ?? "") : undefined}
              onBalanceRetry={tokenInBalance.refetch}
              error={insufficientBalance && tokenIn ? `Insufficient ${tokenIn.symbol} balance` : undefined}
            />

            <div className="-my-2 flex justify-center">
              <button
                type="button"
                onClick={handleSwitchTokens}
                disabled={!tokenIn || !tokenOut}
                className="btn btn-circle btn-sm btn-ghost min-h-11 min-w-11"
                aria-label="Switch tokens"
              >
                <ArrowDown className="size-4" aria-hidden="true" />
              </button>
            </div>

            <SwapAmountField
              label="You receive"
              value={
                quoteLoading ? "\u00A0" : quote && tokenOut ? formatAmount(quote.amountOut, tokenOut.decimals) : "0.0"
              }
              onChange={() => {}}
              token={tokenOut}
              onTokenChange={setTokenOut}
              placeholder="0.0"
              readOnly
              balance={tokenOutBalance.formatted}
              balanceState={tokenOutBalance.status}
              onBalanceRetry={tokenOutBalance.refetch}
            />

            {quoteLoading && tokenIn && tokenOut && amountIn ? (
              <div className="rounded-xl border hairline bg-base-200/70 p-3" aria-busy="true">
                <p className="flex items-center gap-2 text-sm text-base-content/70" role="status">
                  <span className="loading loading-spinner loading-sm" aria-hidden="true" />
                  Fetching a quote for this pair…
                </p>
                <div className="mt-3 space-y-2" aria-hidden="true">
                  <div className="skeleton h-4 w-full" />
                  <div className="skeleton h-4 w-5/6" />
                  <div className="skeleton h-4 w-2/3" />
                </div>
              </div>
            ) : quote && tokenIn && tokenOut ? (
              <div className="animate-fade-in overflow-hidden rounded-xl border hairline bg-base-200/70 p-3 text-sm">
                <QuoteDetails quote={quote} tokenIn={tokenIn} tokenOut={tokenOut} now={nowMs} />
              </div>
            ) : null}

            {needsHighImpactAck ? (
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm">
                <input
                  type="checkbox"
                  className="checkbox checkbox-warning mt-0.5"
                  checked={ackHighImpact}
                  onChange={(e) => setAckHighImpact(e.target.checked)}
                />
                <span>
                  I understand this quote has price impact above 5%, so it may execute at a much worse rate and could be
                  exposed to sandwich trades.
                </span>
              </label>
            ) : null}

            {quoteExpired && !quoteLoading && !quoteError ? (
              <div className="alert alert-warning text-sm" role="alert">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>Quote expired. Refresh the quote before swapping so you sign against a current price.</span>
              </div>
            ) : null}

            {quoteError ? (
              <div className="alert alert-error text-sm" role="alert">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">{quoteError}</span>
                <Button variant="outline" size="sm" onClick={() => setQuoteNonce((n) => n + 1)}>
                  Retry quote
                </Button>
              </div>
            ) : null}

            {authError ? (
              <div className="alert alert-error text-sm" role="alert">
                <AlertCircle className="size-4 shrink-0" />
                <span>{authError}</span>
              </div>
            ) : null}

            {!isConnected ? (
              <Button variant="primary" size="lg" fullWidth onClick={() => requestWalletConnect()}>
                Connect Wallet
              </Button>
            ) : needsAuth ? (
              <Button variant="primary" size="lg" fullWidth onClick={() => signIn()} loading={authLoading}>
                Sign In to Aether
              </Button>
            ) : (
              <Button
                variant="primary"
                size="lg"
                fullWidth
                onClick={() => handleSwap()}
                disabled={
                  quote === null ||
                  quoteLoading ||
                  (!quoteExpired && (quoteError !== null || insufficientBalance || needsHighImpactAck)) ||
                  swapState === "building" ||
                  swapState === "signing" ||
                  swapState === "pending" ||
                  isConfirming
                }
                loading={swapState === "building" || swapState === "signing" || swapState === "pending" || isConfirming}
              >
                {swapButtonLabel}
              </Button>
            )}
            {txHash && swapState !== "building" && swapState !== "signing" && swapState !== "pending" ? (
              <div className="alert alert-success text-sm" role="status">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  Swap confirmed. Transaction{" "}
                  <span className="font-mono break-all">
                    {txHash.slice(0, 10)}…{txHash.slice(-8)}
                  </span>
                </span>
              </div>
            ) : null}
            {recordError ? (
              <div className="alert alert-warning text-sm">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">{recordError}</span>
                <Button variant="primary" size="sm" onClick={() => recordSwap()} loading={recordPending}>
                  Retry
                </Button>
              </div>
            ) : null}
          </div>
        </CardBody>
      </Card>
    </div>
  )
}

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react"
import { encodeFunctionData, getAddress, isAddress, parseUnits } from "viem"
import { useAccount, useChainId, usePublicClient, useSwitchChain, useWalletClient } from "wagmi"
import { API_URL } from "../../lib/api"
import {
  buildLiquidityRequest,
  describeLiquidityError,
  fetchLiquidityDistribution,
  formatGroupedInteger,
  LIQUIDITY_PROTOCOLS,
  type LiquidityFormValues,
  type LiquidityProtocol,
  type LiquiditySide,
  type LiquidityTransactionRequest,
  type TickLiquidityReader,
  validateLiquidityForm,
} from "../../lib/liquidity"
import {
  computeProtocolFee,
  computeProtocolFeeDisplay,
  formatProtocolFeeAmount,
  PROTOCOL_FEE_PERCENT_LABEL,
} from "../../lib/protocol-fee"
import { buildV4SingleSidedCall, findV4SwapAmount } from "../../lib/v4-liquidity"
import { RangeSelector } from "../RangeSelector"
import { Button } from "../ui/Button"
import { Card, CardBody } from "../ui/Card"
import { Input } from "../ui/Input"
import { requestWalletConnect } from "../WalletConnect"

export interface Pool {
  poolId: string
  token0Address: string
  token1Address: string
  hookAddress: string | null
  fee: number
  tickSpacing: number
  sqrtPriceX96: string
  currentTick: number
  liquidity: string
  tvlUsd: number
  volume24hUsd: number
  fees24hUsd: number
  isActive: boolean
}

export interface Token {
  address: string
  symbol: string
  name: string
  decimals: number
  logoURI?: string
}

const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? "11155111")
/**
 * Minimal Uniswap V4 StateView surface for the mountain: per-tick
 * `liquidityNet` probes around the active tick (same source the API
 * chain-state reader uses server-side). Address is deployment config
 * (`VITE_STATE_VIEW_ADDRESS`); unset/invalid → depth stays unavailable
 * rather than fabricated.
 */
const STATE_VIEW_ABI = [
  {
    name: "getTickLiquidity",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "poolId", type: "bytes32" },
      { name: "tick", type: "int24" },
    ],
    outputs: [
      { name: "liquidityGross", type: "uint128" },
      { name: "liquidityNet", type: "int128" },
    ],
  },
] as const
const ERC20_ABI = [
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const

interface LiquidityFormProps {
  readonly pool: Pool
  readonly token0: Token | null
  readonly token1: Token | null
}

export function LiquidityForm({ pool, token0, token1 }: LiquidityFormProps) {
  const { address, isConnected } = useAccount()
  const publicClient = usePublicClient()
  const { data: walletClient } = useWalletClient()
  const chainId = useChainId()
  const { mutate: switchChain, isPending: isSwitchingChain } = useSwitchChain()
  const isWrongChain = isConnected && chainId !== CHAIN_ID
  // Default range is centered on the pool's current tick (±10 spacings,
  // the old −600/+600 width at spacing 60) instead of assuming tick 0 —
  // on a pool whose price sits far from tick 0 the old defaults were
  // entirely out of the selector window.
  const [values, setValues] = useState<LiquidityFormValues>(() => {
    const spacing = Number.isSafeInteger(pool.tickSpacing) && pool.tickSpacing > 0 ? pool.tickSpacing : 1
    const anchor = Math.floor(pool.currentTick / spacing) * spacing
    return {
      protocol: "v4",
      tokenSide: "token0",
      amount: "",
      lowerTick: String(anchor - spacing * 10),
      upperTick: String(anchor + spacing * 10),
      slippage: "0.5",
      deadline: "1800",
    }
  })
  const [submitted, setSubmitted] = useState(false)
  const [request, setRequest] = useState<LiquidityTransactionRequest | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [liquidityDistribution, setLiquidityDistribution] = useState<readonly number[] | null>(null)

  // Real mountain depth: probe StateView liquidityNet across the selector
  // window and walk it from the pool's active liquidity. Without a
  // configured StateView address (or on any probe failure) the selector
  // keeps its honest "unavailable" state — no fabricated bars.
  useEffect(() => {
    let cancelled = false
    const stateViewAddress = import.meta.env.VITE_STATE_VIEW_ADDRESS as string | undefined
    if (!publicClient || !stateViewAddress || !isAddress(stateViewAddress)) {
      setLiquidityDistribution(null)
      return
    }
    let activeLiquidity: bigint
    try {
      activeLiquidity = BigInt(pool.liquidity)
    } catch {
      setLiquidityDistribution(null)
      return
    }
    const reader: TickLiquidityReader = {
      readTickLiquidityNet: async (poolId, tick) => {
        const [, liquidityNet] = await publicClient.readContract({
          address: stateViewAddress,
          abi: STATE_VIEW_ABI,
          functionName: "getTickLiquidity",
          args: [poolId as `0x${string}`, tick],
        })
        return liquidityNet
      },
    }
    setLiquidityDistribution(null)
    void fetchLiquidityDistribution(reader, {
      poolId: pool.poolId,
      currentTick: pool.currentTick,
      tickSpacing: pool.tickSpacing,
      activeLiquidity,
    }).then((distribution) => {
      if (!cancelled) setLiquidityDistribution(distribution)
    })
    return () => {
      cancelled = true
    }
  }, [publicClient, pool.poolId, pool.currentTick, pool.tickSpacing, pool.liquidity])

  const validation = useMemo(() => validateLiquidityForm(values, pool.tickSpacing), [values, pool.tickSpacing])
  const errors = submitted ? validation.errors : {}
  const selectedToken = values.tokenSide === "token0" ? token0 : token1
  const otherToken = values.tokenSide === "token0" ? token1 : token0
  const walletName = address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "Wallet not connected"
  const selectedDecimals = selectedToken?.decimals ?? null
  // Fee estimate does bigint parseUnits work; only recompute when its inputs change.
  const depositFee = useMemo(
    () => deriveDepositFeeEstimate(values.amount, selectedDecimals, values.protocol),
    [values.amount, selectedDecimals, values.protocol],
  )
  const isV3Path = values.protocol === "v3"
  const feeSymbolSuffix = selectedToken ? ` ${selectedToken.symbol}` : ""

  // Stable identity so the memoized RangeSelector doesn't re-render (and
  // rebuild its depth bars) on unrelated form keystrokes.
  const handleRangeChange = useCallback(({ lowerTick, upperTick }: { lowerTick: number; upperTick: number }) => {
    setValues((current) => ({ ...current, lowerTick: String(lowerTick), upperTick: String(upperTick) }))
    setRequest(null)
  }, [])

  const updateValue = (field: keyof LiquidityFormValues, value: string) => {
    setValues((current) => ({ ...current, [field]: value }))
    setRequest(null)
    setErrorMessage(null)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    if (!isConnected) {
      requestWalletConnect()
      return
    }
    if (isWrongChain) {
      setErrorMessage(`This pool is on chain ${CHAIN_ID}; switch your wallet network before continuing.`)
      return
    }

    const nextRequest = buildLiquidityRequest(pool.poolId, values, pool.tickSpacing)
    if (!nextRequest) return
    setErrorMessage(null)
    setPreparing(true)
    try {
      if (values.protocol === "v3") {
        setRequest(nextRequest)
        return
      }
      if (!address || !walletClient || !publicClient) throw new Error("Wallet client is not ready")
      const routerAddress = import.meta.env.VITE_ROUTER_ADDRESS
      if (!routerAddress || !isAddress(routerAddress)) throw new Error("V4 router address is not configured")
      if (!selectedToken || !otherToken || !token0 || !token1 || !pool.hookAddress || !isAddress(pool.hookAddress)) {
        throw new Error("Pool token metadata is incomplete")
      }
      const amountIn = parseUnits(values.amount.trim(), selectedToken.decimals)
      const zeroForOne = selectedToken.address.toLowerCase() === pool.token0Address.toLowerCase()
      if (!zeroForOne && selectedToken.address.toLowerCase() !== pool.token1Address.toLowerCase()) {
        throw new Error("Selected token is not part of this pool")
      }
      const quote = async (swapAmountIn: bigint) => {
        const response = await fetch(
          `${API_URL}/quote?tokenIn=${selectedToken.address}&tokenOut=${otherToken.address}&amountIn=${swapAmountIn}&slippage=${values.slippage}`,
        )
        if (!response.ok) throw new Error(`Quote failed with HTTP ${response.status}`)
        const data = parseSwapQuote(await response.json())
        return { amountOut: BigInt(data.amountOut), minAmountOut: BigInt(data.minAmountOut) }
      }
      const poolInput = {
        chainId: CHAIN_ID,
        token0: getAddress(pool.token0Address),
        token1: getAddress(pool.token1Address),
        token0Decimals: token0.decimals,
        token1Decimals: token1.decimals,
        fee: pool.fee,
        tickSpacing: pool.tickSpacing,
        hooks: getAddress(pool.hookAddress),
        sqrtPriceX96: BigInt(pool.sqrtPriceX96),
        liquidity: BigInt(pool.liquidity),
        currentTick: pool.currentTick,
      } as const
      const search = await findV4SwapAmount({
        pool: poolInput,
        tickLower: Number(values.lowerTick),
        tickUpper: Number(values.upperTick),
        zeroForOne,
        amountIn,
        quote,
      })
      const call = buildV4SingleSidedCall({
        pool: poolInput,
        tickLower: Number(values.lowerTick),
        tickUpper: Number(values.upperTick),
        zeroForOne,
        amountIn,
        swapAmountIn: search.swapAmountIn,
        quotedAmountOut: search.quote.amountOut,
        minSwapAmountOut: search.quote.minAmountOut,
        slippageBps: nextRequest.slippageBps,
        deadline: BigInt(Math.floor(Date.now() / 1000) + nextRequest.deadlineSeconds),
      })
      const tokenAddress = getAddress(selectedToken.address)
      const router = getAddress(routerAddress)
      const allowance = await publicClient.readContract({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [address, router],
      })
      if (allowance < amountIn) {
        const approvalHash = await walletClient.sendTransaction({
          account: address,
          to: tokenAddress,
          data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [router, amountIn] }),
          value: 0n,
        })
        await publicClient.waitForTransactionReceipt({ hash: approvalHash })
      }
      const txHash = await walletClient.sendTransaction({
        account: address,
        to: router,
        data: call.calldata,
        value: 0n,
      })
      setRequest({ ...nextRequest, execution: { status: "submitted", txHash } })
    } catch (error: unknown) {
      setErrorMessage(describeLiquidityError(error))
    } finally {
      setPreparing(false)
    }
  }

  return (
    <Card>
      <CardBody>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="card-title">Add liquidity</h2>
            <p className="mt-1 text-sm text-base-content/60">Choose a range and deposit from one side.</p>
          </div>
          <span className={`badge ${isConnected ? "badge-success" : "badge-warning"}`}>
            {isConnected ? "Connected" : "Connect wallet"}
          </span>
        </div>

        <div className="mb-5 rounded-box border border-base-300 bg-base-100 p-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-base-content/60">Wallet</span>
            {isConnected ? (
              <span className="font-mono text-xs">{walletName}</span>
            ) : (
              <Button type="button" variant="outline" size="xs" onClick={() => requestWalletConnect()}>
                Connect
              </Button>
            )}
          </div>
        </div>

        <form onSubmit={submit} noValidate className="space-y-4">
          <fieldset>
            <legend className="mb-2 block text-sm font-medium">Pool protocol</legend>
            <div className="join mb-4 w-full">
              {LIQUIDITY_PROTOCOLS.map((protocol: LiquidityProtocol) => (
                <button
                  className={`join-item btn btn-sm flex-1 ${values.protocol === protocol ? "btn-primary" : "btn-ghost"}`}
                  key={protocol}
                  type="button"
                  aria-pressed={values.protocol === protocol}
                  onClick={() => updateValue("protocol", protocol)}
                >
                  Uniswap {protocol}
                </button>
              ))}
            </div>
            <p className="mb-4 text-xs text-base-content/60">
              V3 uses the position NFT manager; V4 uses the Aether position manager. Both remain execution-gated until
              their deployed addresses and protected submission route are configured.
            </p>
          </fieldset>

          <fieldset>
            <legend className="mb-2 block text-sm font-medium">Deposit from</legend>
            <div className="join w-full">
              {(["token0", "token1"] as const).map((side: LiquiditySide) => {
                const token = side === "token0" ? token0 : token1
                return (
                  <button
                    className={`join-item btn btn-sm flex-1 ${values.tokenSide === side ? "btn-primary" : "btn-ghost"}`}
                    key={side}
                    type="button"
                    aria-pressed={values.tokenSide === side}
                    onClick={() => updateValue("tokenSide", side)}
                  >
                    {token?.symbol ?? (side === "token0" ? "Token 0" : "Token 1")}
                  </button>
                )
              })}
            </div>
          </fieldset>

          <Input
            id="liquidity-amount"
            label={`Amount (${selectedToken?.symbol ?? "selected token"})`}
            inputMode="decimal"
            min="0"
            step="any"
            placeholder="0.00"
            value={values.amount}
            {...(errors.amount ? { error: errors.amount } : {})}
            onChange={(event) => updateValue("amount", event.target.value)}
          />

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">Price range</span>
              <span className="text-xs text-base-content/60">Tick spacing: {pool.tickSpacing}</span>
            </div>
            <RangeSelector
              currentTick={pool.currentTick}
              lowerTick={parseTick(values.lowerTick, pool.currentTick - pool.tickSpacing * 10)}
              tickSpacing={pool.tickSpacing}
              upperTick={parseTick(values.upperTick, pool.currentTick + pool.tickSpacing * 10)}
              {...(liquidityDistribution ? { liquidityDistribution } : {})}
              {...(token0 ? { token0Decimals: token0.decimals } : {})}
              {...(token1 ? { token1Decimals: token1.decimals } : {})}
              onChange={handleRangeChange}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                id="liquidity-lower-tick"
                label="Lower tick"
                type="number"
                step={pool.tickSpacing}
                value={values.lowerTick}
                {...(errors.lowerTick ? { error: errors.lowerTick } : {})}
                onChange={(event) => updateValue("lowerTick", event.target.value)}
              />
              <Input
                id="liquidity-upper-tick"
                label="Upper tick"
                type="number"
                step={pool.tickSpacing}
                value={values.upperTick}
                {...(errors.upperTick ? { error: errors.upperTick } : {})}
                onChange={(event) => updateValue("upperTick", event.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              id="liquidity-slippage"
              label="Max slippage (%)"
              type="number"
              min="0"
              max="5"
              step="0.1"
              value={values.slippage}
              {...(errors.slippage ? { error: errors.slippage } : {})}
              onChange={(event) => updateValue("slippage", event.target.value)}
            />
            <Input
              id="liquidity-deadline"
              label="Deadline (seconds)"
              type="number"
              min="60"
              max="86400"
              step="60"
              value={values.deadline}
              {...(errors.deadline ? { error: errors.deadline } : {})}
              onChange={(event) => updateValue("deadline", event.target.value)}
            />
          </div>

          <div className="rounded-box border border-base-300 bg-base-100 p-3 text-xs text-base-content/60">
            <div className="flex justify-between gap-3">
              <span>Range</span>
              <span className="font-mono">
                {values.lowerTick || "—"} to {values.upperTick || "—"}
              </span>
            </div>
            <div className="mt-2 flex justify-between gap-3">
              <span>Other side</span>
              <span>{otherToken?.symbol ?? "Token unavailable"} calculated at execution</span>
            </div>
            <div className="my-3 border-t border-base-300" aria-hidden="true" />
            <div className="flex justify-between gap-3">
              <span>{isV3Path ? "Protocol fee (v3 path)" : `Protocol fee (${PROTOCOL_FEE_PERCENT_LABEL})`}</span>
              <span className="font-mono text-base-content">
                {isV3Path
                  ? "0 — no entry fee taken"
                  : depositFee
                    ? `${depositFee.fee}${feeSymbolSuffix}`
                    : `${PROTOCOL_FEE_PERCENT_LABEL} of deposit`}
              </span>
            </div>
            <div className="mt-2 flex justify-between gap-3">
              <span>{isV3Path ? "Deposit (full amount)" : "Deposit after fee (estimated)"}</span>
              <span className="font-mono text-base-content">
                {depositFee
                  ? `${depositFee.net}${feeSymbolSuffix}`
                  : isV3Path
                    ? "Full amount"
                    : "Sized from your input"}
              </span>
            </div>
            {isV3Path ? (
              <p className="mt-3">
                The v3 path takes no protocol entry fee — the full deposit funds the position. The{" "}
                {PROTOCOL_FEE_PERCENT_LABEL} entry fee applies only to deposits through the v4 router. Pool LP swap fees
                are separate and accrue to LPs.
              </p>
            ) : (
              <p className="mt-3">
                The immutable {PROTOCOL_FEE_PERCENT_LABEL} entry fee is taken from the deposit before the position is
                minted and sent to the treasury. Pool LP swap fees still accrue to LPs.
              </p>
            )}
          </div>

          {isWrongChain ? (
            <div role="alert" className="alert alert-warning text-sm">
              <span>
                Your wallet is connected to chain {chainId}, but this pool is on chain {CHAIN_ID}. Switch networks to
                continue.
              </span>
              <button
                type="button"
                className="btn btn-warning btn-xs"
                disabled={isSwitchingChain}
                onClick={() => switchChain({ chainId: CHAIN_ID })}
              >
                {isSwitchingChain ? "Switching…" : "Switch network"}
              </button>
            </div>
          ) : null}

          {request ? (
            <div role="status" className="alert alert-warning text-sm">
              <span>
                {request.execution.status === "submitted"
                  ? `Transaction submitted: ${request.execution.txHash}`
                  : "V3 execution remains gated until its position manager and protected batch route are configured."}
              </span>
            </div>
          ) : null}
          {errorMessage ? (
            <p className="text-sm text-error" role="alert">
              {errorMessage}
            </p>
          ) : null}

          <Button
            type="submit"
            variant="primary"
            fullWidth
            disabled={isConnected && (!validation.valid || request !== null || preparing || isWrongChain)}
          >
            {preparing
              ? "Preparing transaction…"
              : request
                ? "Transaction submitted"
                : isConnected
                  ? "Add liquidity privately"
                  : "Connect wallet to continue"}
          </Button>
        </form>

        <div className="divider">Pool info</div>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-base-content/60">Current tick</span>
            <span className="font-mono text-xs">{pool.currentTick}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-base-content/60">Active liquidity</span>
            <span className="break-all text-right font-mono text-xs">{formatGroupedInteger(pool.liquidity)}</span>
          </div>
        </div>
      </CardBody>
    </Card>
  )
}

function parseTick(value: string, fallback: number): number {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : fallback
}

interface DepositFeeEstimate {
  readonly fee: string
  readonly net: string
}

/**
 * Protocol entry fee estimate for the entered amount. Mirrors AetherRouter:
 * the fee is split from the GROSS input (calldata keeps the gross amount);
 * the NET remainder is what actually gets deposited. Bigint-exact when
 * decimals are known, decimal display estimate otherwise (mid-keystroke).
 * The v3 path takes no entry fee (AetherV3ZapExecutor charges none), so its
 * estimate is a zero fee over the full amount — promising the v4 treasury
 * fee there would misstate both the charge and the deposit size.
 */
function deriveDepositFeeEstimate(
  amount: string,
  decimals: number | null,
  protocol: LiquidityProtocol,
): DepositFeeEstimate | null {
  const numeric = Number(amount)
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  if (protocol === "v3") {
    if (decimals !== null) {
      try {
        return { fee: "0", net: formatProtocolFeeAmount(parseUnits(amount.trim(), decimals), decimals) }
      } catch {
        // Partial input like "12." — fall through to the display value.
      }
    }
    return { fee: "0", net: String(numeric) }
  }
  if (decimals !== null) {
    try {
      const { fee, amountAfterFee } = computeProtocolFee(parseUnits(amount.trim(), decimals))
      return {
        fee: formatProtocolFeeAmount(fee, decimals),
        net: formatProtocolFeeAmount(amountAfterFee, decimals),
      }
    } catch {
      // Partial input like "12." fails base-unit parsing; fall through to display math.
    }
  }
  const display = computeProtocolFeeDisplay(numeric)
  return { fee: String(display.fee), net: String(display.amountAfterFee) }
}

function parseSwapQuote(value: unknown): { readonly amountOut: string; readonly minAmountOut: string } {
  if (typeof value !== "object" || value === null) throw new Error("Unexpected quote response")
  const quote = value as { readonly amountOut?: unknown; readonly minAmountOut?: unknown }
  if (typeof quote.amountOut !== "string" || typeof quote.minAmountOut !== "string") {
    throw new Error("Quote response is missing amount bounds")
  }
  return { amountOut: quote.amountOut, minAmountOut: quote.minAmountOut }
}

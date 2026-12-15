import { useQueryClient } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { useAccount, useChainId, usePublicClient, useWalletClient } from "wagmi"
import { useSiweAuth } from "../../hooks/useSiweAuth"
import { tpSlOrdersQueryKey, useTpSlOrders } from "../../hooks/useTpSlOrders"
import {
  buildTpSlCreateParams,
  cancelTpSlOrder,
  computeV4PoolId,
  ERC20_ABI,
  resolveTpSlAddress,
  submitTpSlOrderCreation,
  type TpSlCreateParams,
  type TpSlFormValues,
  type TpSlOrder,
  type TpSlPoolContext,
  TpSlRegistrationError,
  type TpSlTokenContext,
  toTpSlRegistrationPayload,
} from "../../lib/tp-sl"
import { cancelTpSlOrderApi, registerTpSlOrder } from "../../lib/tp-sl-api"
import { Button } from "../ui/Button"
import { Card, CardBody, CardTitle } from "../ui/Card"
import { AutoRecenterPanel } from "./AutoRecenterPanel"
import { TpSlCreateForm, type TpSlCreateResult } from "./TpSlCreateForm"
import { TpSlOrdersList } from "./TpSlOrdersList"

const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? "11155111")
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

function resolveConfiguredTpSlAddress(): `0x${string}` | null {
  return (
    resolveTpSlAddress(import.meta.env.VITE_TPSL_ADDRESS) ??
    resolveTpSlAddress(import.meta.env.VITE_AETHER_TPSL_ADDRESS)
  )
}

interface TpSlPanelProps {
  readonly userAddress: `0x${string}`
  readonly selectedPoolId: string
  readonly pool: TpSlPoolContext | null
  readonly poolPending: boolean
  readonly poolError: string | null
  readonly onRetryPool: () => void
  readonly token0: TpSlTokenContext | null
  readonly token1: TpSlTokenContext | null
  readonly tokensPending: boolean
  /** liquidity_positions row id (text) of the selected position, when the parent knows it. */
  readonly selectedPositionId?: string | null
}

/**
 * Full TP/SL section for the selected position: creation form (on-chain
 * createOrder → wait → API registration), the user's order list with
 * on-chain-first cancellation, and auto-recenter policy management (keeper
 * queue-check only; the panel states that honestly).
 */
export function TpSlPanel({
  userAddress,
  selectedPoolId,
  pool,
  poolPending,
  poolError,
  onRetryPool,
  token0,
  token1,
  tokensPending,
  selectedPositionId,
}: TpSlPanelProps) {
  const auth = useSiweAuth()
  const tpslAddress = useMemo(resolveConfiguredTpSlAddress, [])
  const wallet = useTpSlWallet(userAddress, tpslAddress)
  const [pendingRegistration, setPendingRegistration] = useState<{
    params: TpSlCreateParams
    creationTxHash: string
  } | null>(null)
  const queryClient = useQueryClient()

  const poolKeyMismatch = useMemo(() => {
    if (!pool) return false
    try {
      const computed = computeV4PoolId({
        currency0: pool.token0Address,
        currency1: pool.token1Address,
        fee: pool.fee,
        tickSpacing: pool.tickSpacing,
        hooks: pool.hookAddress ?? ZERO_ADDRESS,
      })
      return computed !== pool.poolId.toLowerCase() || pool.poolId.toLowerCase() !== selectedPoolId.toLowerCase()
    } catch {
      return true
    }
  }, [pool, selectedPoolId])

  const createOrder = async (values: TpSlFormValues): Promise<TpSlCreateResult> => {
    if (!pool || !token0 || !token1) throw new Error("Pool and token data is still loading")
    if (!tpslAddress) throw new Error("AetherTPSL contract is not configured (VITE_TPSL_ADDRESS)")
    if (!auth.token) throw new Error("Sign in with SIWE before creating a TP/SL order")
    const token = auth.token
    if (wallet.isWrongChain) throw new Error(`Switch your wallet to chain ${CHAIN_ID} before creating an order`)
    const params = buildTpSlCreateParams(values, pool, token0, token1, Date.now())
    if (!params) throw new Error("The order values are invalid for this pool")
    setPendingRegistration(null)
    try {
      const result = await submitTpSlOrderCreation({
        account: userAddress,
        tpslAddress,
        params,
        readAllowance: wallet.readAllowance,
        sendTransaction: wallet.sendTransaction,
        waitForReceipt: wallet.waitForReceipt,
        registerOrder: ({ creationTxHash }) =>
          registerTpSlOrder(token, toTpSlRegistrationPayload(params, creationTxHash)),
      })
      await queryClient.invalidateQueries({ queryKey: tpSlOrdersQueryKey(userAddress) })
      return { orderId: result.orderId, creationTxHash: result.creationTxHash }
    } catch (cause) {
      if (cause instanceof TpSlRegistrationError) {
        // Creation succeeded on-chain; keep a retry path that re-registers
        // the same tx instead of creating a duplicate order.
        setPendingRegistration({ params, creationTxHash: cause.creationTxHash })
      }
      throw cause
    }
  }

  const retryRegistration = async () => {
    if (!pendingRegistration) return
    if (!auth.token) throw new Error("Sign in with SIWE before registering the order")
    await registerTpSlOrder(
      auth.token,
      toTpSlRegistrationPayload(pendingRegistration.params, pendingRegistration.creationTxHash),
    )
    setPendingRegistration(null)
    await queryClient.invalidateQueries({ queryKey: tpSlOrdersQueryKey(userAddress) })
  }

  return (
    <section id="tp-sl" className="space-y-6" aria-label="Take profit and stop loss">
      <Card>
        <CardBody>
          <CardTitle>Take profit / stop loss</CardTitle>
          <p className="mb-4 mt-1 text-sm text-base-content/60">
            A standalone swap order on this position&apos;s pool, executed by the keeper when both spot and TWAP breach
            your trigger. It does not close the position itself; at execution the keeper swaps your approved input token
            and sends the output directly to your wallet.
          </p>
          {wallet.isWrongChain ? (
            <p className="alert alert-warning mb-4 items-start text-sm" role="alert">
              <span>
                This pool is on chain {CHAIN_ID}; switch your wallet network before creating or cancelling orders
                on-chain.
              </span>
            </p>
          ) : null}
          {poolPending || tokensPending ? (
            <div className="flex items-center gap-3 py-6" role="status">
              <span className="loading loading-spinner text-primary" aria-hidden="true" />
              <span className="text-sm text-base-content/60">Loading pool and token data…</span>
            </div>
          ) : poolError ? (
            <div className="py-4 text-center">
              <p className="alert alert-error items-start text-left text-sm" role="alert">
                <span>Couldn&apos;t load this position&apos;s pool: {poolError}</span>
              </p>
              <Button variant="primary" size="sm" className="mt-4" onClick={onRetryPool}>
                Retry
              </Button>
            </div>
          ) : poolKeyMismatch ? (
            <p className="alert alert-error items-start text-sm" role="alert">
              <span>
                The pool record for this position does not match its PoolKey, so an order could target the wrong pool.
                Creation is disabled until the pool data is consistent.
              </span>
            </p>
          ) : (
            <TpSlCreateForm
              key={selectedPoolId}
              pool={pool}
              token0={token0}
              token1={token1}
              tpslAddress={tpslAddress}
              isAuthenticated={auth.isAuthenticated}
              authLoading={auth.loading}
              authError={auth.error}
              onSignIn={() => void auth.signIn()}
              onCreate={createOrder}
              registrationRetry={
                pendingRegistration
                  ? { creationTxHash: pendingRegistration.creationTxHash, onRetry: retryRegistration }
                  : null
              }
            />
          )}
        </CardBody>
      </Card>

      <TpSlOrdersCard
        userAddress={userAddress}
        authToken={auth.token}
        isAuthenticated={auth.isAuthenticated}
        wallet={wallet}
        tpslAddress={tpslAddress}
        selectedPoolId={selectedPoolId}
        poolTokens={token0 && token1 ? { token0, token1 } : null}
      />

      <AutoRecenterPanel
        key={`${selectedPoolId}:${selectedPositionId ?? ""}`}
        userAddress={userAddress}
        selectedPoolId={selectedPoolId}
        authToken={auth.token}
        isAuthenticated={auth.isAuthenticated}
        onSignIn={() => void auth.signIn()}
        selectedPositionId={selectedPositionId ?? null}
      />
    </section>
  )
}

/** Orders list for contexts without a selected position (e.g. no indexed positions yet). */
export function TpSlOrdersSection({ userAddress }: { readonly userAddress: `0x${string}` }) {
  const auth = useSiweAuth()
  const tpslAddress = useMemo(resolveConfiguredTpSlAddress, [])
  const wallet = useTpSlWallet(userAddress, tpslAddress)
  return (
    <TpSlOrdersCard
      userAddress={userAddress}
      authToken={auth.token}
      isAuthenticated={auth.isAuthenticated}
      wallet={wallet}
      tpslAddress={tpslAddress}
      selectedPoolId={null}
      poolTokens={null}
    />
  )
}

function TpSlOrdersCard({
  userAddress,
  authToken,
  isAuthenticated,
  wallet,
  tpslAddress,
  selectedPoolId,
  poolTokens,
}: {
  readonly userAddress: `0x${string}`
  readonly authToken: string | undefined
  readonly isAuthenticated: boolean
  readonly wallet: ReturnType<typeof useTpSlWallet>
  readonly tpslAddress: `0x${string}` | null
  readonly selectedPoolId: string | null
  readonly poolTokens: { readonly token0: TpSlTokenContext; readonly token1: TpSlTokenContext } | null
}) {
  const ordersQuery = useTpSlOrders(userAddress)
  const queryClient = useQueryClient()

  const cancelOrder = async (order: TpSlOrder) => {
    if (!authToken) throw new Error("Sign in with SIWE before cancelling an order")
    if (wallet.isWrongChain) throw new Error(`Switch your wallet to chain ${CHAIN_ID} before cancelling on-chain`)
    await cancelTpSlOrder({
      account: userAddress,
      tpslAddress,
      onchainOrderId: order.onchainOrderId,
      dbOrderId: order.id,
      sendTransaction: wallet.sendTransaction,
      waitForReceipt: wallet.waitForReceipt,
      deleteOrder: (orderId) => cancelTpSlOrderApi(authToken, orderId),
    })
    await queryClient.invalidateQueries({ queryKey: tpSlOrdersQueryKey(userAddress) })
  }

  const cancelBlockedReason = !isAuthenticated
    ? "Sign in with SIWE to cancel orders."
    : wallet.isWrongChain
      ? `Switch to chain ${CHAIN_ID} to cancel orders on-chain.`
      : null

  return (
    <Card>
      <CardBody>
        <CardTitle>Your TP/SL orders</CardTitle>
        <TpSlOrdersList
          orders={ordersQuery.data ?? null}
          isPending={ordersQuery.isPending}
          errorMessage={
            ordersQuery.isError
              ? ordersQuery.error instanceof Error
                ? ordersQuery.error.message
                : "The orders index could not be loaded."
              : null
          }
          onRetry={() => void ordersQuery.refetch()}
          onCancelOrder={cancelOrder}
          cancelBlockedReason={cancelBlockedReason}
          onChainCancelUnavailable={tpslAddress === null}
          selectedPoolId={selectedPoolId}
          poolTokens={poolTokens}
        />
      </CardBody>
    </Card>
  )
}

function useTpSlWallet(userAddress: `0x${string}`, tpslAddress: `0x${string}` | null) {
  const { isConnected } = useAccount()
  const chainId = useChainId()
  const publicClient = usePublicClient()
  const { data: walletClient } = useWalletClient()
  const isWrongChain = isConnected && Number.isFinite(CHAIN_ID) && chainId !== CHAIN_ID

  return {
    isWrongChain,
    readAllowance: async (token: `0x${string}`): Promise<bigint> => {
      if (!publicClient) throw new Error("Chain client is not ready")
      if (!tpslAddress) throw new Error("AetherTPSL contract is not configured (VITE_TPSL_ADDRESS)")
      return publicClient.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [userAddress, tpslAddress],
      })
    },
    sendTransaction: async (args: { to: `0x${string}`; data: `0x${string}` }) => {
      if (!walletClient) throw new Error("Wallet client is not ready")
      return walletClient.sendTransaction({ account: userAddress, to: args.to, data: args.data, value: 0n })
    },
    waitForReceipt: async (hash: `0x${string}`): Promise<string> => {
      if (!publicClient) throw new Error("Chain client is not ready")
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      return receipt.status
    },
  }
}

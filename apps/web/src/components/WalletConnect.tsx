import { useEffect, useRef, useState } from "react"
import { useAccount, useChainId, useChains, useConnect, useDisconnect, useEnsName, useSwitchChain } from "wagmi"
import { Address } from "./Address"

/** Window event asking the header wallet menu to open (see requestWalletConnect). */
export const CONNECT_WALLET_EVENT = "aether:connect-wallet"

/**
 * Ask the (always-mounted) header WalletConnect menu to open. Replaces the
 * old AppKit `open()` calls scattered through routes/forms: the connect UI
 * lives in one place and these call sites no longer need the wallet modal.
 */
export function requestWalletConnect() {
  window.dispatchEvent(new Event(CONNECT_WALLET_EVENT))
}

function errorMessage(error: { readonly message: string; readonly shortMessage?: string }): string {
  return error.shortMessage ?? error.message
}

export function WalletConnect() {
  const { address, isConnected } = useAccount()
  const { connect, connectors, isPending: isConnecting, error: connectError } = useConnect()
  const { disconnect, error: disconnectError, isPending: isDisconnecting } = useDisconnect()
  const { data: ensName } = useEnsName({ address })
  const chainId = useChainId()
  const chains = useChains()
  const { mutate: switchChain, error: switchError, isPending: isSwitching } = useSwitchChain()
  const [menuOpen, setMenuOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const onRequest = () => setMenuOpen(true)
    window.addEventListener(CONNECT_WALLET_EVENT, onRequest)
    return () => window.removeEventListener(CONNECT_WALLET_EVENT, onRequest)
  }, [])

  useEffect(() => {
    if (isConnected) setMenuOpen(false)
  }, [isConnected])

  // Close on Escape (returning focus to the trigger) or on a click outside
  // the menu, so the CSS dropdown never traps keyboard or pointer users.
  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("mousedown", onPointerDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("mousedown", onPointerDown)
    }
  }, [menuOpen])

  if (!isConnected) {
    return (
      <div ref={containerRef} className={`dropdown dropdown-end ${menuOpen ? "dropdown-open" : ""}`}>
        <button
          ref={triggerRef}
          type="button"
          tabIndex={0}
          className="btn btn-primary btn-sm min-h-11"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          Connect Wallet
        </button>
        <ul className="dropdown-content menu z-10 w-64 rounded-box bg-base-200 p-2 shadow" aria-label="Connect wallet">
          <li className="menu-title">Connect a wallet</li>
          {connectors.map((connector) => (
            <li key={connector.uid}>
              <button type="button" className="min-h-11" disabled={isConnecting} onClick={() => connect({ connector })}>
                {connector.name}
              </button>
            </li>
          ))}
          {connectors.length === 0 ? (
            <li className="disabled">
              <span className="text-xs leading-relaxed">No wallet found. Install a browser wallet, then reload.</span>
            </li>
          ) : null}
          {isConnecting ? (
            <li className="disabled" aria-live="polite">
              <span className="loading loading-spinner loading-xs" aria-hidden="true" />
              <span>Connecting…</span>
            </li>
          ) : null}
          {connectError ? (
            <li className="px-2 py-1 text-xs text-error" role="alert">
              {errorMessage(connectError)}
            </li>
          ) : null}
        </ul>
      </div>
    )
  }

  const actionError = switchError ?? disconnectError
  const actionPending = isSwitching || isDisconnecting
  const currentChainName = chains.find((chain) => chain.id === chainId)?.name ?? `Chain ${chainId}`

  return (
    <div ref={containerRef} className={`dropdown dropdown-end ${menuOpen ? "dropdown-open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        tabIndex={0}
        className="btn btn-ghost btn-sm min-h-11 gap-2"
        aria-expanded={menuOpen}
        aria-label={`Wallet ${ensName ?? address ?? ""}, network ${currentChainName}. Open wallet menu`}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <span aria-hidden="true">{ensName ?? (address ? <Address address={address} /> : "Reconnecting…")}</span>
        <span className="badge badge-primary badge-sm" aria-hidden="true">
          {currentChainName}
        </span>
      </button>
      <ul
        className="dropdown-content menu z-10 w-60 rounded-box bg-base-200 p-2 shadow"
        aria-label="Wallet and network"
      >
        <li className="menu-title">Switch network</li>
        {chains.map((chain) => (
          <li key={chain.id}>
            <button
              type="button"
              className={`min-h-11 ${chainId === chain.id ? "active" : ""}`}
              disabled={actionPending || chainId === chain.id}
              aria-current={chainId === chain.id ? "true" : undefined}
              onClick={() => {
                if (chainId !== chain.id) switchChain({ chainId: chain.id })
              }}
            >
              {chain.name}
              {chainId === chain.id ? (
                <span className="badge badge-ghost badge-sm" aria-hidden="true">
                  Current
                </span>
              ) : null}
            </button>
          </li>
        ))}
        {isSwitching || isDisconnecting ? (
          <li className="disabled" aria-live="polite">
            <span className="loading loading-spinner loading-xs" aria-hidden="true" />
            {isSwitching ? "Switching…" : "Disconnecting…"}
          </li>
        ) : null}
        {actionError ? (
          <li className="px-2 py-1 text-xs text-error" role="alert">
            {errorMessage(actionError)}
          </li>
        ) : null}
        <div className="divider my-1" />
        <li>
          <button
            type="button"
            className="min-h-11 text-error"
            disabled={actionPending}
            onClick={() => {
              setMenuOpen(false)
              disconnect()
            }}
          >
            Disconnect
          </button>
        </li>
      </ul>
    </div>
  )
}

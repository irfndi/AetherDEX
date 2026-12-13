import { useEffect, useState } from "react"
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

export function WalletConnect() {
  const { address, isConnected } = useAccount()
  const { connect, connectors, isPending: isConnecting, error: connectError } = useConnect()
  const { disconnect, error: disconnectError, isPending: isDisconnecting } = useDisconnect()
  const { data: ensName } = useEnsName({ address })
  const chainId = useChainId()
  const chains = useChains()
  const { mutate: switchChain, error: switchError, isPending: isSwitching } = useSwitchChain()
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const onRequest = () => setMenuOpen(true)
    window.addEventListener(CONNECT_WALLET_EVENT, onRequest)
    return () => window.removeEventListener(CONNECT_WALLET_EVENT, onRequest)
  }, [])

  useEffect(() => {
    if (isConnected) setMenuOpen(false)
  }, [isConnected])

  if (!isConnected) {
    return (
      <div className={`dropdown dropdown-end ${menuOpen ? "dropdown-open" : ""}`}>
        <button
          type="button"
          tabIndex={0}
          className="btn btn-primary btn-sm"
          onClick={() => setMenuOpen((open) => !open)}
        >
          Connect Wallet
        </button>
        <ul className="dropdown-content menu bg-base-200 rounded-box z-10 w-56 p-2 shadow">
          <li className="menu-title">Connect wallet</li>
          {connectors.map((connector) => (
            <li key={connector.uid}>
              <button type="button" disabled={isConnecting} onClick={() => connect({ connector })}>
                {connector.name}
              </button>
            </li>
          ))}
          {connectors.length === 0 ? (
            <li className="disabled">
              <span className="text-xs">No wallet found — install a browser wallet</span>
            </li>
          ) : null}
          {isConnecting ? (
            <li className="disabled">
              <span className="loading loading-spinner loading-xs" />
              <span>Connecting…</span>
            </li>
          ) : null}
          {connectError ? (
            <li className="text-error px-2 py-1 text-xs" role="alert">
              {"shortMessage" in connectError && connectError.shortMessage
                ? connectError.shortMessage
                : connectError.message}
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
    <div className="dropdown dropdown-end">
      <button type="button" tabIndex={0} className="btn btn-ghost btn-sm gap-2">
        {ensName ?? (address ? <Address address={address} /> : "Reconnecting…")}
        <span className="badge badge-primary badge-sm">{currentChainName}</span>
      </button>
      <ul className="dropdown-content menu bg-base-200 rounded-box z-10 w-52 p-2 shadow">
        <li className="menu-title">Switch Network</li>
        {chains.map((chain) => (
          <li key={chain.id}>
            <button
              type="button"
              disabled={actionPending || chainId === chain.id}
              onClick={() => {
                if (chainId !== chain.id) switchChain({ chainId: chain.id })
              }}
              className={chainId === chain.id ? "active" : ""}
            >
              {chain.name}
            </button>
          </li>
        ))}
        {isSwitching || isDisconnecting ? (
          <li className="disabled">
            <span className="loading loading-spinner loading-xs" />
            {isSwitching ? "Switching…" : "Disconnecting…"}
          </li>
        ) : null}
        {actionError ? (
          <li className="text-error px-2 py-1 text-xs" role="alert">
            {"shortMessage" in actionError && actionError.shortMessage ? actionError.shortMessage : actionError.message}
          </li>
        ) : null}
        <div className="divider my-1" />
        <li>
          <button type="button" disabled={actionPending} onClick={() => disconnect()} className="text-error">
            Disconnect
          </button>
        </li>
      </ul>
    </div>
  )
}

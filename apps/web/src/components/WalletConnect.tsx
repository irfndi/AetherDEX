import { useAppKit } from "@reown/appkit/react"
import { useAccount, useChainId, useChains, useDisconnect, useEnsName, useSwitchChain } from "wagmi"
import { Address } from "./Address"

export function WalletConnect() {
  const { open } = useAppKit()
  const { address, isConnected } = useAccount()
  const { disconnect, error: disconnectError, isPending: isDisconnecting } = useDisconnect()
  const { data: ensName } = useEnsName({ address })
  const chainId = useChainId()
  const chains = useChains()
  const { mutate: switchChain, error: switchError, isPending: isSwitching } = useSwitchChain()

  if (!isConnected) {
    return (
      <button type="button" onClick={() => open()} className="btn btn-primary btn-sm">
        Connect Wallet
      </button>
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

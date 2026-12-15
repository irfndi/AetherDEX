import type { ReactNode } from "react"
import { cookieToInitialState, createConfig, http, WagmiProvider } from "wagmi"
import { base, baseSepolia, mainnet, sepolia } from "wagmi/chains"
import { injected, walletConnect } from "wagmi/connectors"
import { resolveRobinhoodChain, resolveRobinhoodTestnetChain } from "./lib/chains"

// BR: plain wagmi config instead of Reown AppKit. AppKit's modal + adapter
// added an ~818 kB chunk (342 @reown sources, WalletConnect client, QR code,
// Phosphor icons) to the initial payload; this config's connectors are
// wagmi's own injected (EIP-6963 discovery finds MetaMask/Rabby/etc.) plus
// the WalletConnect connector when a project id is configured. The header
// WalletConnect menu drives `useConnect` directly. See docs/br-web.md.
//
// No storage override: this is a Vite SPA (ssr: false), so wagmi's default
// localStorage storage applies. Cookie storage is wagmi's SSR mechanism and
// its unencoded cookie value can be truncated or split on special chars
// (wallet/query audit #336).
let cachedConfig: ReturnType<typeof buildConfig> | undefined

function buildConfig() {
  const projectId = import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined
  const robinhoodChain = resolveRobinhoodChain(import.meta.env.VITE_ROBINHOOD_RPC_URL as string | undefined)
  const robinhoodTestnetChain = resolveRobinhoodTestnetChain(
    import.meta.env.VITE_ROBINHOOD_TESTNET_RPC_URL as string | undefined,
  )
  return createConfig({
    chains: [mainnet, sepolia, base, baseSepolia, robinhoodChain, robinhoodTestnetChain],
    transports: {
      [mainnet.id]: http(),
      [sepolia.id]: http(),
      [base.id]: http(),
      [baseSepolia.id]: http(),
      [robinhoodChain.id]: http(),
      [robinhoodTestnetChain.id]: http(),
    },
    connectors: projectId ? [injected(), walletConnect({ projectId, showQrModal: true })] : [injected()],
  })
}

function getWagmiConfig() {
  cachedConfig ??= buildConfig()
  return cachedConfig
}

export function WagmiProviders({ children }: { children: ReactNode }) {
  const config = getWagmiConfig()
  // One-time migration (#336): restore any connection persisted by the
  // previous cookie-storage setup so existing users stay connected after
  // the switch to localStorage.
  const initialState = typeof document !== "undefined" ? cookieToInitialState(config, document.cookie) : undefined
  return (
    <WagmiProvider config={config} initialState={initialState}>
      {children}
    </WagmiProvider>
  )
}

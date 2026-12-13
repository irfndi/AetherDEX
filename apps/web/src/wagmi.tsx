import type { ReactNode } from "react"
import { cookieStorage, createConfig, createStorage, http, WagmiProvider } from "wagmi"
import { base, baseSepolia, mainnet, sepolia } from "wagmi/chains"
import { injected, walletConnect } from "wagmi/connectors"

// BR: plain wagmi config instead of Reown AppKit. AppKit's modal + adapter
// added an ~818 kB chunk (342 @reown sources, WalletConnect client, QR code,
// Phosphor icons) to the initial payload; this config's connectors are
// wagmi's own injected (EIP-6963 discovery finds MetaMask/Rabby/etc.) plus
// the WalletConnect connector when a project id is configured. The header
// WalletConnect menu drives `useConnect` directly. See docs/br-web.md.
let cachedConfig: ReturnType<typeof buildConfig> | undefined

function buildConfig() {
  const projectId = import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined
  return createConfig({
    chains: [mainnet, sepolia, base, baseSepolia],
    transports: {
      [mainnet.id]: http(),
      [sepolia.id]: http(),
      [base.id]: http(),
      [baseSepolia.id]: http(),
    },
    connectors: projectId ? [injected(), walletConnect({ projectId, showQrModal: true })] : [injected()],
    storage: createStorage({ storage: cookieStorage }),
    ssr: false,
  })
}

function getWagmiConfig() {
  cachedConfig ??= buildConfig()
  return cachedConfig
}

export function WagmiProviders({ children }: { children: ReactNode }) {
  return <WagmiProvider config={getWagmiConfig()}>{children}</WagmiProvider>
}

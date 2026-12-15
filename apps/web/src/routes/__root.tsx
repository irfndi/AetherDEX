import { createRootRoute, Link, Outlet } from "@tanstack/react-router"
import { lazy, Suspense } from "react"
import { ThemeToggle } from "../components/ThemeToggle"
import { WalletConnect } from "../components/WalletConnect"

// BR: dev-only devtools are dynamically imported so the package never enters
// the production bundle graph (the previous static import was gated only at
// render time).
const TanStackRouterDevtools = import.meta.env.DEV
  ? lazy(() => import("@tanstack/react-router-devtools").then((m) => ({ default: m.TanStackRouterDevtools })))
  : null

function Logo() {
  return (
    <Link to="/" className="group flex items-center gap-2">
      <span
        className="grid size-7 place-items-center rounded-md border border-base-content/20 bg-base-200 font-mono text-sm font-semibold text-primary transition-colors group-hover:border-primary/50"
        aria-hidden="true"
      >
        A
      </span>
      <span className="font-display text-lg font-medium tracking-tight text-base-content">
        Aether
        <span className="text-primary">.</span>
      </span>
    </Link>
  )
}

const NAV_LINKS = [
  { to: "/swap" as const, label: "Swap" },
  { to: "/pools" as const, label: "Pools" },
  { to: "/positions" as const, label: "Positions" },
  { to: "/portfolio" as const, label: "Portfolio" },
  { to: "/playground" as const, label: "Playground" },
]

export const Route = createRootRoute({
  component: RootComponent,
})

function RootComponent() {
  return (
    <div className="min-h-screen min-w-0 overflow-x-clip bg-base-100">
      <header className="sticky top-0 z-30 border-b hairline bg-base-100/85 backdrop-blur-md">
        <div className="container mx-auto flex min-h-14 flex-wrap items-center justify-between gap-3 px-4">
          <Logo />
          <nav className="order-3 flex w-full items-center justify-center gap-1 sm:order-none sm:w-auto sm:gap-1.5">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.label}
                to={link.to}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-base-content/60 transition-colors hover:bg-base-300/50 hover:text-base-content [&.active]:bg-base-300 [&.active]:text-base-content [&.active]:shadow-[inset_0_-2px_0_0_var(--color-primary)]"
              >
                {link.label}
              </Link>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <WalletConnect />
          </div>
        </div>
      </header>
      <main className="container mx-auto min-w-0 px-4 py-6">
        <Outlet />
      </main>
      <footer className="border-t hairline py-6">
        <div className="container mx-auto space-y-2 px-4 text-xs text-base-content/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>
              Aether<span className="text-primary">.</span> · autonomous concentrated liquidity on Uniswap V4
            </p>
            <nav aria-label="Legal" className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Link to="/terms" className="font-medium text-base-content/80 hover:text-base-content hover:underline">
                Terms of use
              </Link>
              <Link to="/privacy" className="font-medium text-base-content/80 hover:text-base-content hover:underline">
                Privacy policy
              </Link>
              <Link to="/risk" className="font-medium text-base-content/80 hover:text-base-content hover:underline">
                Risk disclosures
              </Link>
            </nav>
          </div>
          <p className="leading-5">
            Unaudited pre-deployment software. A 0.1% entry fee applies to deposits routed through the AetherDEX router
            and the v3 zap; swaps carry no AetherDEX protocol fee (pool fees go to LPs). Custody depends on the deposit
            path, so read the risk disclosures before signing.
          </p>
        </div>
      </footer>
      {import.meta.env.DEV && import.meta.env.VITE_SHOW_ROUTER_DEVTOOLS === "true" && TanStackRouterDevtools ? (
        <Suspense fallback={null}>
          <TanStackRouterDevtools position="bottom-right" />
        </Suspense>
      ) : null}
    </div>
  )
}

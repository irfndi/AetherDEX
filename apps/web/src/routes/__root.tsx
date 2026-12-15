import { createRootRoute, Link, Outlet, useRouterState } from "@tanstack/react-router"
import { Menu, X } from "lucide-react"
import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { ThemeToggle } from "../components/ThemeToggle"
import { WalletConnect } from "../components/WalletConnect"
import { PROTOCOL_FEE_PERCENT_LABEL } from "../lib/protocol-fee"

// BR: dev-only devtools are dynamically imported so the package never enters
// the production bundle graph (the previous static import was gated only at
// render time).
const TanStackRouterDevtools = import.meta.env.DEV
  ? lazy(() => import("@tanstack/react-router-devtools").then((m) => ({ default: m.TanStackRouterDevtools })))
  : null

function Logo() {
  return (
    <Link to="/" className="group flex min-h-11 items-center gap-2" aria-label="Aether home">
      <span
        className="grid size-7 place-items-center rounded-md border border-base-content/20 bg-base-200 font-mono text-sm font-semibold text-primary transition-colors group-hover:border-primary/50"
        aria-hidden="true"
      >
        A
      </span>
      <span className="font-display text-lg font-medium tracking-tight text-base-content">
        Aether<span className="text-primary">.</span>
      </span>
    </Link>
  )
}

const NAV_LINKS = [
  { to: "/swap" as const, label: "Swap" },
  { to: "/pools" as const, label: "Pools" },
  { to: "/positions" as const, label: "Positions" },
  { to: "/portfolio" as const, label: "Portfolio" },
  { to: "/profitability" as const, label: "Profitability" },
  { to: "/playground" as const, label: "Playground" },
]

function isActiveLink(pathname: string, to: string): boolean {
  if (to === "/") return pathname === "/"
  return pathname === to || pathname.startsWith(`${to}/`)
}

function NavLink({
  to,
  label,
  pathname,
  onNavigate,
}: {
  to: string
  label: string
  pathname: string
  onNavigate?: () => void
}) {
  const active = isActiveLink(pathname, to)
  return (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-11 items-center rounded-md px-3 text-sm transition-colors hover:bg-base-300/60 hover:text-base-content sm:min-h-10 sm:px-3.5 ${
        active
          ? "bg-base-300 font-semibold text-base-content shadow-[inset_0_-2px_0_0_var(--color-primary)]"
          : "font-medium text-base-content/70"
      }`}
    >
      {label}
    </Link>
  )
}

export const Route = createRootRoute({
  component: RootComponent,
})

function RootComponent() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  // Close the mobile menu whenever the route changes underneath it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is the trigger, the effect body only closes the menu
  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false)
        menuButtonRef.current?.focus()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [menuOpen])

  return (
    <div className="min-h-screen min-w-0 overflow-x-clip bg-base-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-content"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b hairline bg-base-100">
        <div className="container mx-auto flex min-h-14 items-center justify-between gap-2 px-4 sm:gap-3">
          <Logo />
          <nav className="hidden items-center gap-1 sm:flex" aria-label="Primary">
            {NAV_LINKS.map((link) => (
              <NavLink key={link.label} to={link.to} label={link.label} pathname={pathname} />
            ))}
          </nav>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <ThemeToggle />
            <WalletConnect />
            <button
              ref={menuButtonRef}
              type="button"
              className="btn btn-ghost btn-sm min-h-11 gap-1.5 sm:hidden"
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
              Menu
            </button>
          </div>
        </div>
        {menuOpen ? (
          <nav id="mobile-nav" className="border-t hairline px-4 py-2 sm:hidden" aria-label="Primary">
            <ul className="flex flex-col">
              {NAV_LINKS.map((link) => (
                <li key={link.label}>
                  <NavLink to={link.to} label={link.label} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
      </header>
      <main id="main-content" tabIndex={-1} className="container mx-auto min-w-0 px-4 py-6 outline-none">
        <Outlet />
      </main>
      <footer className="border-t hairline py-6">
        <div className="container mx-auto space-y-2 px-4 text-xs leading-relaxed text-base-content/70">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <div className="space-y-1">
              <p>
                Aether<span className="text-primary">.</span> Autonomous concentrated liquidity on Uniswap V3 and V4.
                AetherDEX builds transactions you sign in your own wallet. It does not hold your tokens.
              </p>
              <p>
                Protocol fee: {PROTOCOL_FEE_PERCENT_LABEL} on liquidity deposits routed through AetherDEX (router and v3
                zap). Swaps and pool creation pay no protocol fee. No token.
              </p>
            </div>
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
            Unaudited pre-deployment software. Custody depends on the deposit path, so read the risk disclosures before
            signing.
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

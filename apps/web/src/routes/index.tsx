import { createFileRoute, Link } from "@tanstack/react-router"
import { useAccount } from "wagmi"
import { Address } from "../components/Address"
import { Button } from "../components/ui/Button"
import { Card, CardBody, CardTitle } from "../components/ui/Card"
import { requestWalletConnect } from "../components/WalletConnect"
import { PROTOCOL_FEE_PERCENT_LABEL } from "../lib/protocol-fee"

export const Route = createFileRoute("/")({
  component: HomePage,
})

/**
 * Dry-land silhouette of a price range: bar heights are illustrative
 * only, and the caption says so. The peak bar carries the coral signal
 * accent because it marks the current price, the one signal that
 * matters inside a range.
 */
const RANGE_BARS = [18, 38, 62, 84, 100, 92, 74, 58, 40, 24]
const PEAK_INDEX = 4
const CURRENT_MARKER_LEFT = "46%"

function RangeDiagram() {
  return (
    <figure>
      <div className="relative" aria-hidden="true">
        <div className="flex h-36 items-end gap-1.5 sm:gap-2">
          {RANGE_BARS.map((height, index) => (
            <div
              key={index}
              style={{ height: `${height}%` }}
              className={`flex-1 rounded-t-sm ${index === PEAK_INDEX ? "bg-accent" : "bg-primary/70"}`}
            />
          ))}
        </div>
        <div className="absolute top-0 bottom-6 w-px bg-base-content/60" style={{ left: CURRENT_MARKER_LEFT }} />
        <div
          className="absolute -top-1 size-2 -translate-x-1/2 rounded-full bg-base-content"
          style={{ left: CURRENT_MARKER_LEFT }}
        />
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-base-content/70" aria-hidden="true">
        <span>Lower price</span>
        <span className="font-medium text-base-content">Current price</span>
        <span>Upper price</span>
      </div>
      <figcaption className="mt-3 text-sm leading-relaxed text-base-content/70">
        You choose the lower and upper price. Your liquidity earns pool fees only while the market price stays inside
        that range. Illustration of a range, not live data.
      </figcaption>
      <p className="sr-only">
        Diagram of a concentrated liquidity range. Bars rise toward the middle, where the current price marker sits
        between the lower and upper price.
      </p>
    </figure>
  )
}

const DESTINATIONS = [
  {
    to: "/swap" as const,
    title: "Swap tokens",
    description: "Trade between tokens in a pool, with the rate, price impact, and pool fee shown before you sign.",
  },
  {
    to: "/pools" as const,
    title: "Provide liquidity",
    description:
      "Pick a V3 or V4 pool, set your price range, and deposit from one side. The other side is swapped for you at execution.",
  },
  {
    to: "/positions" as const,
    title: "Track your positions",
    description:
      "Positions you opened through AetherDEX are indexed by wallet address, so you can check ranges and rebalance from one page.",
  },
] as const

export function HomePage() {
  const { address, isConnected, isReconnecting } = useAccount()

  return (
    <div className="mx-auto min-w-0 max-w-6xl py-6 sm:py-10">
      <section className="relative">
        <div className="contour pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative grid items-center gap-10 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="min-w-0">
            <h1 className="font-display text-3xl leading-tight font-medium tracking-tight text-balance text-base-content sm:text-4xl">
              Provide liquidity within a price range you choose
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-base-content/70">
              AetherDEX is a tool for concentrated liquidity on Uniswap V3 and V4 pools. Set a range, deposit from one
              side, and sign every transaction in your own wallet. AetherDEX never holds your tokens.
            </p>

            {isConnected ? (
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Link to="/swap" className="btn btn-primary min-h-11 w-full sm:w-auto">
                  Swap tokens
                </Link>
                <Link
                  to="/pools"
                  search={{ sortBy: "tvl", filterToken: "" }}
                  className="btn btn-outline min-h-11 w-full border-base-content/25 sm:w-auto"
                >
                  Browse pools to add liquidity
                </Link>
              </div>
            ) : (
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Button
                  type="button"
                  className="w-full sm:w-auto"
                  disabled={isReconnecting}
                  onClick={requestWalletConnect}
                >
                  {isReconnecting ? "Checking wallet…" : "Connect wallet"}
                </Button>
                <Link
                  to="/pools"
                  search={{ sortBy: "tvl", filterToken: "" }}
                  className="btn btn-outline min-h-11 w-full border-base-content/25 sm:w-auto"
                >
                  Browse pools
                </Link>
              </div>
            )}

            {isConnected && address ? (
              <p className="mt-3 text-sm text-base-content/70">
                Connected as <Address address={address} />
              </p>
            ) : null}
            {!isConnected && !isReconnecting ? (
              <p className="mt-3 text-sm text-base-content/70">
                No wallet yet? The{" "}
                <Link to="/playground" className="link link-primary">
                  playground
                </Link>{" "}
                practices ranges with paper funds, no connection needed.
              </p>
            ) : null}
          </div>

          <Card>
            <CardBody className="gap-4">
              <CardTitle>Your price range</CardTitle>
              <RangeDiagram />
            </CardBody>
          </Card>
        </div>
      </section>

      <section aria-labelledby="home-what-you-can-do" className="mt-14">
        <h2 id="home-what-you-can-do" className="font-display text-xl font-medium text-base-content sm:text-2xl">
          What you can do here
        </h2>
        <ul className="mt-4 divide-y divide-base-content/10 border-y hairline">
          {DESTINATIONS.map((item) => (
            <li key={item.title}>
              <Link
                to={item.to}
                className="group flex min-h-11 flex-col gap-1 py-4 transition-colors hover:bg-base-200/60 sm:flex-row sm:items-baseline sm:gap-6 sm:px-2"
              >
                <span className="shrink-0 font-medium text-base-content group-hover:text-primary sm:w-56">
                  {item.title}
                </span>
                <span className="text-sm leading-relaxed text-base-content/70">{item.description}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="home-costs" className="mt-10">
        <Card>
          <CardBody className="gap-3">
            <CardTitle id="home-costs">What it costs</CardTitle>
            <ul className="list-disc ps-5 text-sm leading-relaxed text-base-content/70">
              <li>
                Liquidity deposits routed through AetherDEX pay a flat {PROTOCOL_FEE_PERCENT_LABEL} entry fee to the
                treasury. The deposit form shows the fee and the net amount before you sign.
              </li>
              <li>Swaps pay no protocol fee. The pool fee on a swap goes to liquidity providers.</li>
              <li>Creating a pool pays no protocol fee, because no tokens move.</li>
            </ul>
          </CardBody>
        </Card>
      </section>
    </div>
  )
}

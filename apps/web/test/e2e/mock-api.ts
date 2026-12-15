import { expect, type Page } from "@playwright/test"

/**
 * Route-mocked API + fake injected wallet for product-smoke E2E journeys.
 *
 * Why mocks (documented in docs/qa/product-smoke.md): the suite must be
 * deterministic in CI, where there is no wrangler/D1/R2/DO stack and no real
 * wallet extension. These fixtures serve schema-complete payloads that mirror
 * the real contracts in `packages/shared/src/schema.ts` (Pool/Token) and the
 * hand-rolled response guards in the routes, so tests still exercise the real
 * React app, real fetch calls (including methods), real decoding, and real
 * error/empty states — only the network edge is doubled. The real local API
 * was probed separately (wrangler dev --local) for the report.
 *
 * The nonce route deliberately mirrors the server: POST only, 404 otherwise
 * (`apps/api/src/auth/routes.ts`). A client regression to GET (the #350 bug)
 * fails these tests instead of being masked by a lenient mock.
 */

export interface MockToken {
  chainId: number
  address: string
  symbol: string
  name: string
  decimals: number
  logoUrl: string | null
  isVerified: boolean
  isNative: boolean
  totalSupply: string | null
  createdAt: number
  updatedAt: number
}

export interface MockPool {
  poolId: string
  token0Address: string
  token1Address: string
  fee: number
  tickSpacing: number
  hookAddress: string | null
  sqrtPriceX96: string
  currentTick: number
  liquidity: string
  tvlUsd: number
  volume24hUsd: number
  fees24hUsd: number
  isActive: boolean
  createdAt: number
  updatedAt: number
}

const TS = 1_751_328_000

function token(partial: {
  address: string
  symbol: string
  name: string
  decimals: number
  isNative?: boolean
}): MockToken {
  return {
    chainId: 11155111,
    logoUrl: null,
    isVerified: true,
    isNative: partial.isNative ?? false,
    totalSupply: null,
    createdAt: TS,
    updatedAt: TS,
    address: partial.address,
    symbol: partial.symbol,
    name: partial.name,
    decimals: partial.decimals,
  }
}

export const WETH: MockToken = token({
  address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  symbol: "WETH",
  name: "Wrapped Ether",
  decimals: 18,
})
export const USDC: MockToken = token({
  address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
})
export const DAI: MockToken = token({
  address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  symbol: "DAI",
  name: "Dai Stablecoin",
  decimals: 18,
})
export const TOKENS: readonly MockToken[] = [WETH, USDC, DAI]

export const POOL_ID = `0x${"a1b2c3d4".repeat(8)}`
export const POOL_ID_2 = `0x${"e5f6a7b8".repeat(8)}`

export const POOL: MockPool = {
  poolId: POOL_ID,
  token0Address: WETH.address,
  token1Address: USDC.address,
  fee: 3000,
  tickSpacing: 60,
  hookAddress: "0x1000000000000000000000000000000000000001",
  sqrtPriceX96: "79228162514264337593543950336",
  currentTick: 0,
  liquidity: "11843171588960272209",
  tvlUsd: 4_210_000,
  volume24hUsd: 8_115_000,
  fees24hUsd: 24_345,
  isActive: true,
  createdAt: TS,
  updatedAt: TS + 86_400,
}

export const POOL_2: MockPool = {
  poolId: POOL_ID_2,
  token0Address: USDC.address,
  token1Address: DAI.address,
  fee: 500,
  tickSpacing: 10,
  hookAddress: null,
  sqrtPriceX96: "79228162514264337593543950336",
  currentTick: 0,
  liquidity: "410522021674177519",
  tvlUsd: 1_190_000,
  volume24hUsd: 980_000,
  fees24hUsd: 4_900,
  isActive: true,
  createdAt: TS,
  updatedAt: TS + 86_400,
}

export const POOLS: readonly MockPool[] = [POOL, POOL_2]

/** One position satisfying BOTH route guards (positions + portfolio). */
export const POSITION = {
  id: 7,
  poolId: POOL_ID,
  tickSpacing: 60,
  tickLower: -1200,
  tickUpper: 1200,
  liquidity: "123456789",
  amount0: "1000000000000000000",
  amount1: "2500000000",
  feesEarnedToken0: "1000000000000000",
  feesEarnedToken1: "2500000",
  costBasisToken0: "900000000000000000",
  costBasisToken1: "2400000000",
}

export const TEST_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
export const TEST_NONCE = "e2enonce123456"
export const TEST_TOKEN = "e2e-session-token"

export interface RecordedRequest {
  method: string
  pathname: string
  url: string
  status: number
}

export interface MockApi {
  requests: RecordedRequest[]
  verifyBodies: string[]
}

export interface MockApiOverrides {
  pools?: readonly MockPool[]
  positions?: readonly unknown[]
  quoteStatus?: number
}

function decimalsOf(address: string | null): number {
  const found = TOKENS.find((t) => t.address.toLowerCase() === (address ?? "").toLowerCase())
  return found?.decimals ?? 18
}

/** Human amount ("1.5") -> raw bigint string for the fixture token. */
function humanToRaw(amount: string, decimals: number): bigint {
  const [whole = "0", frac = ""] = amount.split(".")
  const padded = frac.padEnd(decimals, "0").slice(0, decimals)
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(padded || "0")
}

function buildQuote(tokenIn: string, tokenOut: string, amountIn: string) {
  const decIn = decimalsOf(tokenIn)
  const decOut = decimalsOf(tokenOut)
  const rawIn = humanToRaw(amountIn, decIn)
  // Fixture price: 1 tokenIn = 3000 tokenOut (human units).
  const scaled =
    decOut >= decIn ? rawIn * 3000n * 10n ** BigInt(decOut - decIn) : (rawIn * 3000n) / 10n ** BigInt(decIn - decOut)
  const amountOut = scaled.toString()
  return {
    poolId: POOL_ID,
    tokenIn,
    tokenOut,
    amountIn: rawIn.toString(),
    amountOut,
    minAmountOut: ((scaled * 995n) / 1000n).toString(),
    priceImpact: 0.0001,
    fee: 3000,
    gasEstimate: "0.0021",
    expiresAt: Date.now() + 180_000,
  }
}

export async function installMockApi(page: Page, overrides: MockApiOverrides = {}): Promise<MockApi> {
  const pools = overrides.pools ?? POOLS
  const positions = overrides.positions ?? [POSITION]
  const api: MockApi = { requests: [], verifyBodies: [] }

  await page.route("http://localhost:8080/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const record: RecordedRequest = { method: request.method(), pathname: url.pathname, url: request.url(), status: 0 }
    api.requests.push(record)
    const respond = async (status: number, body: unknown) => {
      record.status = status
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
    }

    const path = url.pathname.replace(/^\/api\/v1/, "")

    if (path === "/pools") {
      const filter = (url.searchParams.get("filterToken") ?? "").toLowerCase()
      const visible = filter
        ? pools.filter(
            (p) =>
              p.token0Address.toLowerCase().includes(filter) ||
              p.token1Address.toLowerCase().includes(filter) ||
              TOKENS.some(
                (t) => t.symbol.toLowerCase() === filter && [p.token0Address, p.token1Address].includes(t.address),
              ),
          )
        : [...pools]
      return respond(200, { pools: visible, count: visible.length })
    }

    if (path.startsWith("/pools/")) {
      const poolId = decodeURIComponent(path.slice("/pools/".length))
      const pool = pools.find((p) => p.poolId === poolId)
      return pool ? respond(200, { pool }) : respond(404, { error: "pool not found" })
    }

    if (path === "/tokens") {
      const search = (url.searchParams.get("search") ?? "").toLowerCase()
      const limit = Number(url.searchParams.get("limit") ?? "100")
      const matched = search
        ? TOKENS.filter(
            (t) =>
              t.symbol.toLowerCase().includes(search) ||
              t.name.toLowerCase().includes(search) ||
              t.address.toLowerCase().includes(search),
          )
        : [...TOKENS]
      const sliced = matched.slice(0, Number.isFinite(limit) ? limit : 100)
      return respond(200, { tokens: sliced, count: sliced.length })
    }

    if (path.startsWith("/tokens/")) {
      const address = decodeURIComponent(path.slice("/tokens/".length))
      const found = TOKENS.find((t) => t.address.toLowerCase() === address.toLowerCase())
      return found ? respond(200, { token: found }) : respond(404, { error: "token not found" })
    }

    if (path === "/quote") {
      if (overrides.quoteStatus !== undefined) return respond(overrides.quoteStatus, { error: "quote unavailable" })
      const tokenIn = url.searchParams.get("tokenIn") ?? WETH.address
      const tokenOut = url.searchParams.get("tokenOut") ?? USDC.address
      const amountIn = url.searchParams.get("amountIn") ?? "1"
      return respond(200, buildQuote(tokenIn, tokenOut, amountIn))
    }

    if (path === "/auth/nonce") {
      // Mirror the real server route registration: POST only.
      if (request.method() !== "POST") return respond(404, { error: "not found" })
      return respond(200, { nonce: TEST_NONCE, issuedAt: new Date().toISOString() })
    }

    if (path === "/auth/verify") {
      if (request.method() !== "POST") return respond(404, { error: "not found" })
      api.verifyBodies.push(request.postData() ?? "")
      return respond(200, { token: TEST_TOKEN, userAddress: TEST_ADDRESS, expiresAt: Date.now() + 3_600_000 })
    }

    if (path === "/auth/logout") {
      return respond(200, {})
    }

    if (path.startsWith("/users/") && path.endsWith("/positions")) {
      return respond(200, { positions })
    }

    if (path.startsWith("/tp-sl/users/")) {
      // Positions page mounts the TP/SL panel for the signed-in user (#368).
      return respond(200, { orders: [] })
    }

    return respond(404, { error: `unmocked ${request.method()} ${path}` })
  })

  return api
}

export const DEX_PAIR = {
  chainId: "ethereum",
  dexId: "uniswap",
  url: "https://dexscreener.com/ethereum/0xpair",
  pairAddress: "0x2222222222222222222222222222222222222222",
  baseToken: { address: WETH.address, name: "Wrapped Ether", symbol: "WETH" },
  quoteToken: { address: USDC.address, name: "USD Coin", symbol: "USDC" },
  priceNative: "3000.5",
  priceUsd: "3000.50",
  volume: { h24: 8_115_000, h6: 0, h1: 0 },
  priceChange: { h24: 2.5, h6: 0, h1: 0 },
  liquidity: { usd: 4_210_000, base: 0, quote: 0 },
  fdv: 0,
  marketCap: 0,
}

export async function installDexScreenerMock(page: Page, status = 200): Promise<void> {
  await page.route("https://api.dexscreener.com/latest/dex/tokens/**", async (route) => {
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(status === 200 ? { pairs: [DEX_PAIR] } : { error: "upstream unavailable" }),
    })
  })
}

/**
 * Install a fake EIP-1193 injected wallet before any page script runs.
 * Handles account/chain reads and `personal_sign` (SIWE) with a fixed
 * 65-byte signature; everything else resolves null.
 */
export async function installFakeWallet(page: Page, address: string = TEST_ADDRESS): Promise<void> {
  await page.addInitScript((account: string) => {
    type Listener = (...args: unknown[]) => void
    const listeners = new Map<string, Set<Listener>>()
    const provider = {
      isMetaMask: true,
      selectedAddress: account,
      on(event: string, fn: Listener) {
        const set = listeners.get(event) ?? new Set<Listener>()
        set.add(fn)
        listeners.set(event, set)
        return provider
      },
      removeListener(event: string, fn: Listener) {
        listeners.get(event)?.delete(fn)
        return provider
      },
      async request(args: { method: string }) {
        switch (args.method) {
          case "eth_requestAccounts":
          case "eth_accounts":
            return [account]
          case "eth_chainId":
            return "0x1"
          case "net_version":
            return "1"
          case "personal_sign":
          case "eth_sign":
            return `0x${"ab".repeat(65)}`
          case "wallet_switchEthereumChain":
          case "wallet_addEthereumChain":
            return null
          default:
            return null
        }
      },
    }
    const win = window as unknown as Record<string, unknown>
    win.ethereum = provider
    // EIP-6963 announcement so wagmi's injected connector discovers it by name.
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", {
        detail: Object.freeze({
          info: {
            uuid: "e2e-fake-wallet-uuid",
            name: "E2E Fake Wallet",
            icon: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
            rdns: "io.aetherdex.e2e",
          },
          provider,
        }),
      }),
    )
  }, address)
}

/**
 * Connect via the header wallet menu. Must be called on /swap, where a
 * successful connection swaps the CTA to "Sign In to Aether".
 */
export async function connectFakeWallet(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Connect Wallet" }).first().click()
  await page
    .getByRole("button", { name: /E2E Fake Wallet|Injected/ })
    .first()
    .click()
  await expect(page.getByRole("button", { name: "Sign In to Aether" })).toBeVisible()
}

export function trackPageErrors(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (err) => {
    pageErrors.push(String(err))
  })
  return { consoleErrors, pageErrors }
}

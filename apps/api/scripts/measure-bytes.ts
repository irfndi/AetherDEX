/**
 * BR measurement: API wire-format byte counts (raw JSON, gzip, brotli).
 *
 * Fixtures mirror the exact objects today's routes serialize (field-for-field
 * from the service/row mappers in src/services/* + src/db/schema.ts):
 *   - GET /pools           { pools: Pool[], count }          (default limit=50)
 *   - GET /tokens          { tokens: Token[], count }        (default limit=100)
 *   - GET /users/:a/positions { positions, count }           (limit=100 cap; fixture=20)
 *   - GET /tp-sl/pools/:id { orders, count }                 (fixture=25)
 *   - GET /quote           SwapQuote + ZERO protocolFee breakdown (as swap.ts emits)
 *   - GET /v3/quote        v3 quote body + ZERO protocolFee breakdown
 *
 * No candlesticks/history endpoint exists in apps/api (searched: charts are
 * client-side; trade history is the internal R2 archive, already .jsonl.gz).
 *
 * Run: bun apps/api/scripts/measure-bytes.ts
 * gzip = what the Worker CompressionStream serves (Workers has no brotli);
 * brotli reported for reference only (Cloudflare edge may add it at zone level).
 */
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib"
import {
  compactOrders,
  compactPoolList,
  compactPositions,
  compactTokenList,
  stripZeroProtocolFee,
} from "../src/lib/compact"

const gz = (s: string) => gzipSync(s, { level: 6 }).length
const br = (s: string) => brotliCompressSync(s, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }).length
const bytes = (v: unknown) => {
  const s = JSON.stringify(v)
  return { raw: Buffer.byteLength(s), gzip: gz(s), brotli: br(s) }
}
const pct = (after: number, before: number) => `${(((before - after) / before) * 100).toFixed(1)}% smaller`

// Deterministic pseudo-hex (no RNG so runs are comparable).
const hex = (seed: number, len: number) => {
  let out = ""
  let x = (seed * 2654435761) % 4294967296
  while (out.length < len) {
    x = (x * 1103515245 + 12345) % 4294967296
    out += (x >>> 0).toString(16).padStart(8, "0")
  }
  return out.slice(0, len)
}
const addr = (n: number) => `0x${hex(n + 7, 40)}`
const poolId = (n: number) => `0x${hex(n + 1000, 64)}`

const NOW = 1_755_000_000_000
const CHAIN = 11155111

// ── pools (50 = route default limit) ──────────────────────────────────────────
const tokenCycle = [addr(1), addr(2), addr(3), addr(4), addr(5)]
const pools = Array.from({ length: 50 }, (_, i) => ({
  chainId: CHAIN,
  poolId: poolId(i),
  token0Address: tokenCycle[i % tokenCycle.length],
  token1Address: tokenCycle[(i + 1) % tokenCycle.length],
  fee: [100, 500, 3000, 10000][i % 4],
  tickSpacing: [1, 10, 60, 200][i % 4],
  hookAddress: i % 10 === 0 ? addr(900 + i) : null,
  sqrtPriceX96: `${1234567890123456789012345678901234567n + BigInt(i) * 987654321n}`,
  currentTick: -12000 + i * 137,
  liquidity: `${98765432109876543210n + BigInt(i) * 123456789n}`,
  tvlUsd: 125000.55 + i * 3311.25,
  volume24hUsd: 4200.5 + i * 91.75,
  fees24hUsd: 12.34 + i * 0.83,
  isActive: true,
  createdAt: NOW - i * 86_400_000,
  updatedAt: NOW - i * 3_600_000,
}))
const legacyPools = { pools, count: pools.length }

// ── tokens (100 = route default limit; canonical-list shape: one shared asOf) ─
const TOKENS = [
  ["WETH", "Wrapped Ether", 18],
  ["USDC", "USD Coin", 6],
  ["DAI", "Dai Stablecoin", 18],
  ["USDT", "Tether USD", 6],
  ["WBTC", "Wrapped BTC", 8],
  ["UNI", "Uniswap", 18],
  ["LINK", "Chainlink", 18],
  ["AAVE", "Aave", 18],
  ["MKR", "Maker", 18],
  ["SNX", "Synthetix", 18],
]
const tokens = Array.from({ length: 100 }, (_, i) => {
  const [symbol, name, decimals] = TOKENS[i % TOKENS.length] as [string, string, number]
  return {
    chainId: 1,
    address: addr(5000 + i),
    symbol: `${symbol}${i >= 10 ? i : ""}`,
    name: `${name}${i >= 10 ? ` ${i}` : ""}`,
    decimals,
    logoUrl:
      i % 5 === 0
        ? null
        : `https://assets.coingecko.com/coins/images/${1000 + i}/large/${symbol.toLowerCase()}.png?1696514770`,
    isVerified: true,
    isNative: false,
    totalSupply: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
})
const legacyTokens = { tokens, count: tokens.length }

// ── positions (20 positions across 3 pools, same user — route caps at 100) ───
const USER = addr(42)
const poolJoin = [0, 1, 2].map((p) => ({
  pid: poolId(700 + p),
  t0: tokenCycle[p % tokenCycle.length],
  t1: tokenCycle[(p + 1) % tokenCycle.length],
  decimals0: 18,
  decimals1: 6,
  fee: 3000,
  hook: null,
  sqrt: "562288204212123123123123",
  tick: -500 + p * 100,
  liq: "18446744073709551615",
  spacing: 60,
}))
const positions = Array.from({ length: 20 }, (_, i) => {
  const p = poolJoin[i % poolJoin.length] as (typeof poolJoin)[number]
  return {
    id: 1000 + i,
    chainId: CHAIN,
    protocol: i % 4 === 0 ? "v3" : "v4",
    tokenId: `${500000 + i}`,
    userAddress: USER,
    poolId: p.pid,
    tickSpacing: p.spacing,
    tickLower: -1200 + i * 10,
    tickUpper: 2400 + i * 10,
    liquidity: "750000000000000000000",
    amount0: "123456789012345678",
    amount1: "98765432109876543",
    feesEarnedToken0: i % 3 === 0 ? "0" : "123456789",
    feesEarnedToken1: i % 3 === 0 ? "0" : "0",
    costBasisToken0: "0",
    costBasisToken1: "0",
    isActive: true,
    createdAt: NOW - i * 3_600_000,
    updatedAt: NOW - i * 1_800_000,
    poolToken0Address: p.t0,
    poolToken1Address: p.t1,
    poolToken0Decimals: p.decimals0,
    poolToken1Decimals: p.decimals1,
    poolFee: p.fee,
    poolHookAddress: p.hook,
    poolSqrtPriceX96: p.sqrt,
    poolCurrentTick: p.tick,
    poolLiquidity: p.liq,
  }
})
const legacyPositions = { positions, count: positions.length }

// ── tp-sl orders by pool (25 orders, one poolId repeated per order) ───────────
const ORDERS_POOL = poolId(31337)
const orders = Array.from({ length: 25 }, (_, i) => ({
  id: 7000 + i,
  onchainOrderId: `${9000 + i}`,
  userAddress: addr(6000 + (i % 3)),
  poolId: ORDERS_POOL,
  orderType: i % 2 === 0 ? "take_profit" : "stop_loss",
  zeroForOne: i % 2 === 0,
  amountIn: "1000000000000000000",
  minAmountOut: "2500000000",
  triggerPriceX18: "3400000000000000000000",
  twapWindow: 300,
  slippageBps: 50,
  deadline: NOW + 86_400_000,
  status: i < 20 ? "pending" : "executed",
  createdAt: NOW - i * 7_200_000,
  executedAt: i < 20 ? null : NOW - i * 3_600_000,
  executionTxHash: i < 20 ? null : `0x${hex(8000 + i, 64)}`,
  executionAmountOut: i < 20 ? null : "2490000000",
  chainId: CHAIN,
}))
const legacyOrders = { orders, count: orders.length }

// ── quote (swap.ts appends the ZERO fee breakdown verbatim) ───────────────────
import { ZERO_PROTOCOL_FEE_BREAKDOWN } from "../src/lib/protocol-fee"

const legacyQuote = {
  poolId: poolId(1),
  tokenIn: addr(1),
  tokenOut: addr(2),
  amountIn: "1000000000000000000",
  amountOut: "2543123456789012345",
  minAmountOut: "2530478331922287223",
  priceImpact: 0.00042,
  fee: 3000,
  gasEstimate: "250000",
  expiresAt: NOW + 60_000,
  protocolFee: ZERO_PROTOCOL_FEE_BREAKDOWN,
}
const legacyV3Quote = {
  amountOut: "2543123456789012345",
  minAmountOut: "2527996218688589491",
  initializedTicksCrossed: 2,
  gasEstimate: "184213",
  protocolFee: ZERO_PROTOCOL_FEE_BREAKDOWN,
}

// ── report ────────────────────────────────────────────────────────────────────
interface Row {
  name: string
  legacy: unknown
  compact: unknown
}
const rows: Row[] = [
  { name: `GET /pools?limit=50 (50 pools)`, legacy: legacyPools, compact: compactPoolList(pools, CHAIN) },
  { name: `GET /tokens?limit=100 (100 tokens)`, legacy: legacyTokens, compact: compactTokenList(tokens, 1) },
  {
    name: `GET /users/:address/positions (20 positions, 3 pools)`,
    legacy: legacyPositions,
    compact: compactPositions(positions, { chainId: CHAIN, user: USER }),
  },
  {
    name: `GET /tp-sl/pools/:poolId (25 orders)`,
    legacy: legacyOrders,
    compact: compactOrders(orders, { chainId: CHAIN, poolId: ORDERS_POOL }),
  },
  { name: `GET /quote (+ZERO protocolFee)`, legacy: legacyQuote, compact: stripZeroProtocolFee(legacyQuote) },
  { name: `GET /v3/quote (+ZERO protocolFee)`, legacy: legacyV3Quote, compact: stripZeroProtocolFee(legacyV3Quote) },
]

console.log(
  "endpoint | legacy raw/gzip/brotli | compact raw/gzip/brotli | raw saving | gzip saving (compact+gzip vs legacy raw)",
)
let totL = 0,
  totC = 0,
  totLG = 0,
  totCG = 0
for (const r of rows) {
  const L = bytes(r.legacy)
  const C = bytes(r.compact)
  totL += L.raw
  totC += C.raw
  totLG += L.gzip
  totCG += C.gzip
  console.log(
    `${r.name}\n  legacy  raw=${L.raw} gzip=${L.gzip} brotli=${L.brotli}` +
      `\n  compact raw=${C.raw} gzip=${C.gzip} brotli=${C.brotli}` +
      `\n  shaping-only saving=${pct(C.raw, L.raw)} | gzip alone=${pct(L.gzip, L.raw)} | combined=${pct(C.gzip, L.raw)}`,
  )
}
console.log(`\nTOTALS legacy raw=${totL} gzip=${totLG} | compact raw=${totC} gzip=${totCG}`)
console.log(`shaping-only (raw->raw): ${pct(totC, totL)} | combined (raw -> compact+gzip): ${pct(totCG, totL)}`)

// redundancy notes: count repeated constant-ish fields in legacy payloads
const countKey = (arr: Record<string, unknown>[], key: string) => arr.filter((o) => key in o).length
console.log("\nredundancy (legacy):")
console.log(
  `  pools: chainId x${countKey(pools, "chainId")} (constant), isActive=true x${countKey(pools, "isActive")}, hookAddress=null x${pools.filter((p) => p.hookAddress === null).length}/50, keys per pool=${Object.keys(pools[0] as object).join(",")}`,
)
console.log(
  `  tokens: chainId/isVerified/isNative/totalSupply/createdAt/updatedAt constant per row x${tokens.length}; createdAt==updatedAt for all`,
)
console.log(
  `  positions: userAddress (42B) x${positions.length}, pool join block repeated per position (${poolJoin.length} distinct pools)`,
)
console.log(`  orders: poolId (66B) x${orders.length}, execution* null fields on pending orders`)
console.log(
  `  quote: ZERO protocolFee breakdown = ${Buffer.byteLength(JSON.stringify(ZERO_PROTOCOL_FEE_BREAKDOWN))}B of ${bytes(legacyQuote).raw}B raw`,
)

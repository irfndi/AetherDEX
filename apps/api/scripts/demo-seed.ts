/**
 * Deterministic local demo seed for the AetherDEX API (D1).
 *
 * Generates idempotent INSERT/UPSERT SQL that makes a fresh local stack
 * browsable: chain-qualified tokens, three active V4 pools, two demo users,
 * price-cache rows, sample positions / liquidity events / swaps, pool
 * observations, and two pending TP/SL orders. Every value is a fixed
 * constant or derived deterministically (pool ids, tx hashes, tick math),
 * so re-running the seed always converges to the same rows.
 *
 * Why this exists: migrations seed no pools, and the 0002 token rows land on
 * chain_id=1 while the local API serves CHAIN_ID=11155111 (Sepolia), so a
 * fresh `wrangler dev --local` returns `pools: []` and quotes fail with
 * 404 `no_pool`. See docs/runbooks/local-demo.md and docs/qa/product-smoke.md
 * (blocker B6).
 *
 * Safety: local application is the default. Remote application requires
 * BOTH --remote and --confirm-remote-seed. --env production and production
 * database names are always refused. --print and --file-only never touch D1.
 *
 * Conventions mirrored from the writers in src/db/queries.ts and
 * migrations 0001..0012:
 * - created_at / updated_at are unix MILLISECONDS. block_timestamp is unix
 *   SECONDS (per 0012). tp_sl_orders deadline/created_at are milliseconds
 *   (compared against Date.now() in the keeper paths).
 * - pools.token0_address / token1_address and tokens.address are stored
 *   LOWERCASE — the canonical D1 form. The quote resolver lowercases its
 *   lookup and matches exactly (swap.service.ts resolvePoolMeta), and the
 *   position queries join tokens.address = pools.token*_address exactly
 *   (position.service.ts listByUser), so checksummed token rows would break
 *   those joins. Token reads are case-insensitive (LOWER() probes) and
 *   normalize the returned address to its EIP-55 checksum
 *   (token.service.ts / token-list.service.ts). The seed also DELETES any
 *   case-variant duplicate of a seeded token (e.g. the checksummed row an
 *   older token-list write-through left beside the seeded lowercase one),
 *   because the (chain_id, address) key is case-sensitive — re-seeding an
 *   existing local D1 converges to exactly one lowercase row per token.
 *   The token-list write-through now stores lowercase too, so the two
 *   writers can no longer recreate the duplicate pair.
 * - user addresses are stored CHECKSUMMED because the positions route
 *   filters user_address verbatim with the wallet-supplied address.
 * - Pool ids mirror @uniswap/v4-sdk Pool.getPoolId: keccak256 of
 *   abi.encode(address, address, uint24, int24, address) over the sorted
 *   pool key with the zero hook. sqrtPriceX96 comes from
 *   @uniswap/v3-sdk TickMath at the tick implied by the target USD price.
 * - Demo users are the well-known public Hardhat/Anvil test accounts
 *   (#0 and #1), derived from their public test private keys so no address
 *   is hand-typed. They hold no funds and must never be used elsewhere.
 *
 * Token provenance (accessed 2026-12-15): WETH and UNI Sepolia addresses are
 * the canonical Uniswap default token list entries for chain 11155111. USDC
 * Sepolia is Circle's published testnet address (also in viem's token
 * definitions). No canonical Sepolia DAI address could be verified
 * (Maker docs list mainnet and the retired Kovan only), so this seed has no
 * DAI rows rather than inventing one. Robinhood (4663) rows mirror the same
 * tokens and pools because no canonical Robinhood token list exists yet.
 */

import { TickMath } from "@uniswap/v3-sdk"
import { encodeAbiParameters, getAddress, keccak256, toHex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

// ---------------------------------------------------------------------------
// Fixed demo constants (changing any of these changes the seeded rows)
// ---------------------------------------------------------------------------

export const SEED_CHAIN_SEPOLIA = 11155111
export const SEED_CHAIN_ROBINHOOD = 4663

const SEED_TS_SECONDS = 1796083200 // 2026-12-01T00:00:00Z
const SEED_TS_MS = SEED_TS_SECONDS * 1000
const DAY_SECONDS = 86_400
const BLOCK_BASE = 8_500_000
const TP_SL_DEADLINE_MS = 1893456000000 // 2030-01-01, keeps demo orders pending
const ZERO_HOOK = "0x0000000000000000000000000000000000000000"
const DEMO_GAS_PRICE_WEI = "1500000000" // 1.5 gwei, demo receipt enrichment only

const HARDHAT_ACCOUNT_0_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const HARDHAT_ACCOUNT_1_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"

interface DemoTokenSpec {
  readonly symbol: string
  readonly name: string
  /** Checksummed canonical address. Validated with getAddress at build time. */
  readonly address: string
  readonly decimals: number
  readonly priceUsd: number
}

const DEMO_TOKENS: readonly DemoTokenSpec[] = [
  {
    symbol: "WETH",
    name: "Wrapped Ether",
    address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", // Uniswap default list, chain 11155111
    decimals: 18,
    priceUsd: 3000,
  },
  {
    symbol: "USDC",
    name: "USD Coin",
    address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", // Circle published Sepolia USDC
    decimals: 6,
    priceUsd: 1,
  },
  {
    symbol: "UNI",
    name: "Uniswap",
    address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", // Uniswap default list, chain 11155111
    decimals: 18,
    priceUsd: 12,
  },
]

interface DemoPoolSpec {
  /** Stable label used in derived tx hashes and comments. Never parsed back. */
  readonly label: string
  readonly tokenA: string
  readonly tokenB: string
  readonly fee: number
  readonly tickSpacing: number
  readonly liquidity: string
  readonly tvlUsd: number
  readonly volume24hUsd: number
  /** Kept consistent with volume24hUsd * fee / 1e6 so demo stats cohere. */
  readonly fees24hUsd: number
}

const DEMO_POOLS: readonly DemoPoolSpec[] = [
  {
    label: "usdc-weth-500",
    tokenA: "USDC",
    tokenB: "WETH",
    fee: 500,
    tickSpacing: 10,
    liquidity: "8000000000000000000",
    tvlUsd: 25000000,
    volume24hUsd: 1200000,
    fees24hUsd: 600,
  },
  {
    label: "usdc-weth-3000",
    tokenA: "USDC",
    tokenB: "WETH",
    fee: 3000,
    tickSpacing: 60,
    liquidity: "2000000000000000000",
    tvlUsd: 6000000,
    volume24hUsd: 240000,
    fees24hUsd: 720,
  },
  {
    label: "uni-weth-3000",
    tokenA: "UNI",
    tokenB: "WETH",
    fee: 3000,
    tickSpacing: 60,
    liquidity: "5000000000000000000",
    tvlUsd: 9000000,
    volume24hUsd: 180000,
    fees24hUsd: 540,
  },
]

// ---------------------------------------------------------------------------
// Derived demo state (computed once, deterministically)
// ---------------------------------------------------------------------------

interface DerivedPool {
  readonly label: string
  readonly poolId: string
  readonly token0: DemoTokenSpec
  readonly token1: DemoTokenSpec
  readonly fee: number
  readonly tickSpacing: number
  readonly tick: number
  readonly sqrtPriceX96: string
  readonly liquidity: string
  readonly tvlUsd: number
  readonly volume24hUsd: number
  readonly fees24hUsd: number
}

const tokenBySymbol = (symbol: string): DemoTokenSpec => {
  const token = DEMO_TOKENS.find((candidate) => candidate.symbol === symbol)
  if (!token) throw new Error(`demo-seed: unknown token symbol ${symbol}`)
  // Loud failure on any hand-edited checksum typo in the constants above.
  getAddress(token.address)
  return token
}

const sortedPair = (a: DemoTokenSpec, b: DemoTokenSpec): readonly [DemoTokenSpec, DemoTokenSpec] =>
  a.address.toLowerCase() < b.address.toLowerCase() ? [a, b] : [b, a]

/** Raw token1/token0 ratio implied by USD prices, then the nearest tick. */
const tickForPrice = (token0: DemoTokenSpec, token1: DemoTokenSpec): number => {
  const rawPrice = (token0.priceUsd / token1.priceUsd) * 10 ** (token1.decimals - token0.decimals)
  return Math.round(Math.log(rawPrice) / Math.log(1.0001))
}

const poolIdForKey = (token0: DemoTokenSpec, token1: DemoTokenSpec, fee: number, tickSpacing: number): string => {
  const encoded = encodeAbiParameters(
    [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ],
    [getAddress(token0.address), getAddress(token1.address), fee, tickSpacing, ZERO_HOOK as `0x${string}`],
  )
  return keccak256(encoded)
}

const derivePool = (spec: DemoPoolSpec): DerivedPool => {
  const [token0, token1] = sortedPair(tokenBySymbol(spec.tokenA), tokenBySymbol(spec.tokenB))
  const tick = tickForPrice(token0, token1)
  return {
    label: spec.label,
    poolId: poolIdForKey(token0, token1, spec.fee, spec.tickSpacing),
    token0,
    token1,
    fee: spec.fee,
    tickSpacing: spec.tickSpacing,
    tick,
    sqrtPriceX96: TickMath.getSqrtRatioAtTick(tick).toString(),
    liquidity: spec.liquidity,
    tvlUsd: spec.tvlUsd,
    volume24hUsd: spec.volume24hUsd,
    fees24hUsd: spec.fees24hUsd,
  }
}

const DEMO_USER_0 = privateKeyToAccount(HARDHAT_ACCOUNT_0_KEY).address
const DEMO_USER_1 = privateKeyToAccount(HARDHAT_ACCOUNT_1_KEY).address

const demoTxHash = (label: string): string => keccak256(toHex(`aetherdex-demo-seed:${label}`))

/** trigger_price_x18 convention: raw token1/token0 price scaled by 1e18. */
const rawPriceX18AtTick = (tick: number): string => {
  const sqrt = BigInt(TickMath.getSqrtRatioAtTick(tick).toString())
  return ((sqrt * sqrt * 10n ** 18n) / 2n ** 192n).toString()
}

// ---------------------------------------------------------------------------
// SQL emission helpers
// ---------------------------------------------------------------------------

const sqlString = (value: string): string => `'${value.replaceAll("'", "''")}'`

const floorToSpacing = (tick: number, spacing: number): number => Math.floor(tick / spacing) * spacing
const ceilToSpacing = (tick: number, spacing: number): number => Math.ceil(tick / spacing) * spacing

// ---------------------------------------------------------------------------
// Row builders (one per table, chain-parameterized where the schema is)
// ---------------------------------------------------------------------------

const userRowsSql = (): string[] => {
  const lines: string[] = ["-- Demo users (public Hardhat/Anvil test accounts 0 and 1). No funds, local demo only"]
  const users = [
    { address: DEMO_USER_0, txCount: 3, totalVolumeUsd: 12500 },
    { address: DEMO_USER_1, txCount: 1, totalVolumeUsd: 2500 },
  ]
  for (const user of users) {
    lines.push(
      `INSERT INTO users (address, nonce, first_seen_at, last_active_at, tx_count, total_volume_usd) VALUES (${sqlString(user.address)}, 'aetherdex-demo-seed', ${(SEED_TS_SECONDS - 30 * DAY_SECONDS) * 1000}, ${SEED_TS_MS}, ${user.txCount}, ${user.totalVolumeUsd}) ON CONFLICT(address) DO UPDATE SET nonce = excluded.nonce, first_seen_at = excluded.first_seen_at, last_active_at = excluded.last_active_at, tx_count = excluded.tx_count, total_volume_usd = excluded.total_volume_usd;`,
    )
  }
  return lines
}

const tokenRowsSql = (chainId: number): string[] => {
  const lines = [`-- Demo tokens on chain ${chainId} (stored lowercase canonical, see header)`]
  for (const token of DEMO_TOKENS) {
    const canonical = getAddress(token.address).toLowerCase()
    // Remove case-variant duplicates first: the (chain_id, address) key is
    // case-sensitive, so a checksummed row left by an older canonical-list
    // write-through would otherwise coexist with the seeded lowercase row.
    lines.push(
      `DELETE FROM tokens WHERE chain_id = ${chainId} AND LOWER(address) = ${sqlString(canonical)} AND address <> ${sqlString(canonical)};`,
      `INSERT INTO tokens (chain_id, address, symbol, name, decimals, logo_url, is_verified, is_native, total_supply, source, created_at, updated_at) VALUES (${chainId}, ${sqlString(canonical)}, ${sqlString(token.symbol)}, ${sqlString(token.name)}, ${token.decimals}, NULL, 1, 0, NULL, 'token-list', ${SEED_TS_MS}, ${SEED_TS_MS}) ON CONFLICT(chain_id, address) DO UPDATE SET symbol = excluded.symbol, name = excluded.name, decimals = excluded.decimals, logo_url = excluded.logo_url, is_verified = excluded.is_verified, is_native = excluded.is_native, total_supply = excluded.total_supply, source = excluded.source, updated_at = excluded.updated_at;`,
    )
  }
  return lines
}

const poolRowsSql = (chainId: number, pools: readonly DerivedPool[]): string[] => {
  const lines = [`-- Demo pools on chain ${chainId} (hookless, zero hook address)`]
  for (const pool of pools) {
    lines.push(
      `INSERT INTO pools (chain_id, pool_id, token0_address, token1_address, fee, tick_spacing, hook_address, sqrt_price_x96, current_tick, liquidity, tvl_usd, volume_24h_usd, fees_24h_usd, is_active, created_at, updated_at) VALUES (${chainId}, ${sqlString(pool.poolId)}, ${sqlString(pool.token0.address.toLowerCase())}, ${sqlString(pool.token1.address.toLowerCase())}, ${pool.fee}, ${pool.tickSpacing}, ${sqlString(ZERO_HOOK)}, ${sqlString(pool.sqrtPriceX96)}, ${pool.tick}, ${sqlString(pool.liquidity)}, ${pool.tvlUsd}, ${pool.volume24hUsd}, ${pool.fees24hUsd}, 1, ${SEED_TS_MS}, ${SEED_TS_MS}) ON CONFLICT(chain_id, pool_id) DO UPDATE SET token0_address = excluded.token0_address, token1_address = excluded.token1_address, fee = excluded.fee, tick_spacing = excluded.tick_spacing, hook_address = excluded.hook_address, sqrt_price_x96 = excluded.sqrt_price_x96, current_tick = excluded.current_tick, liquidity = excluded.liquidity, tvl_usd = excluded.tvl_usd, volume_24h_usd = excluded.volume_24h_usd, fees_24h_usd = excluded.fees_24h_usd, is_active = excluded.is_active, created_at = excluded.created_at, updated_at = excluded.updated_at;`,
    )
  }
  return lines
}

const priceCacheRowsSql = (chainId: number): string[] => {
  const lines = [`-- Demo USD prices on chain ${chainId} (static, overwritten by live refreshes)`]
  for (const token of DEMO_TOKENS) {
    lines.push(
      `INSERT INTO price_cache (token_address, chain_id, price_usd, updated_at) VALUES (${sqlString(token.address.toLowerCase())}, ${chainId}, ${token.priceUsd}, ${SEED_TS_MS}) ON CONFLICT(token_address, chain_id) DO UPDATE SET price_usd = excluded.price_usd, updated_at = excluded.updated_at;`,
    )
  }
  return lines
}

interface DemoPositionSpec {
  readonly idOffset: number
  readonly poolLabel: string
  readonly userAddress: string
  readonly rangeHalfWidthTicks: number
  readonly liquidity: string
  readonly amount0: string
  readonly amount1: string
  readonly feesEarned0: string
  readonly feesEarned1: string
  readonly createdOffsetSeconds: number
}

const DEMO_POSITIONS: readonly DemoPositionSpec[] = [
  {
    idOffset: 1,
    poolLabel: "usdc-weth-500",
    userAddress: DEMO_USER_0,
    rangeHalfWidthTicks: 2000,
    liquidity: "1000000000000000000",
    amount0: "1500000000",
    amount1: "500000000000000000",
    feesEarned0: "1250000",
    feesEarned1: "250000000000000",
    createdOffsetSeconds: -7 * DAY_SECONDS,
  },
  {
    idOffset: 2,
    poolLabel: "uni-weth-3000",
    userAddress: DEMO_USER_1,
    rangeHalfWidthTicks: 3000,
    liquidity: "750000000000000000",
    amount0: "25000000000000000000",
    amount1: "100000000000000000",
    feesEarned0: "500000000000000000",
    feesEarned1: "50000000000000000",
    createdOffsetSeconds: -3 * DAY_SECONDS,
  },
]

const positionIdBaseForChain = (chainId: number): number =>
  chainId === SEED_CHAIN_SEPOLIA ? 91001 : chainId === SEED_CHAIN_ROBINHOOD ? 91101 : 91001 + (chainId % 1000)

const positionRange = (pool: DerivedPool, halfWidthTicks: number): readonly [number, number] => [
  floorToSpacing(pool.tick - halfWidthTicks, pool.tickSpacing),
  ceilToSpacing(pool.tick + halfWidthTicks, pool.tickSpacing),
]

const positionRowsSql = (chainId: number, poolsByLabel: ReadonlyMap<string, DerivedPool>): string[] => {
  const lines = [`-- Demo V4 positions on chain ${chainId} (token_id NULL = router-ledger style)`]
  const idBase = positionIdBaseForChain(chainId)
  for (const spec of DEMO_POSITIONS) {
    const pool = poolsByLabel.get(spec.poolLabel)
    if (!pool) throw new Error(`demo-seed: unknown pool label ${spec.poolLabel}`)
    const [tickLower, tickUpper] = positionRange(pool, spec.rangeHalfWidthTicks)
    const createdMs = (SEED_TS_SECONDS + spec.createdOffsetSeconds) * 1000
    lines.push(
      `INSERT INTO liquidity_positions (id, chain_id, protocol, token_id, user_address, pool_id, tick_lower, tick_upper, liquidity, amount0, amount1, fees_earned_token0, fees_earned_token1, cost_basis_token0, cost_basis_token1, deposited_amount0, deposited_amount1, fees_collected_token0, fees_collected_token1, entry_block_number, entry_tick, entry_sqrt_price_x96, fees_usd, cost_basis_usd, is_active, created_at, updated_at) VALUES (${idBase + spec.idOffset - 1}, ${chainId}, 'v4', NULL, ${sqlString(spec.userAddress)}, ${sqlString(pool.poolId)}, ${tickLower}, ${tickUpper}, ${sqlString(spec.liquidity)}, ${sqlString(spec.amount0)}, ${sqlString(spec.amount1)}, ${sqlString(spec.feesEarned0)}, ${sqlString(spec.feesEarned1)}, ${sqlString(spec.amount0)}, ${sqlString(spec.amount1)}, ${sqlString(spec.amount0)}, ${sqlString(spec.amount1)}, '0', '0', ${BLOCK_BASE}, ${pool.tick}, ${sqlString(pool.sqrtPriceX96)}, NULL, NULL, 1, ${createdMs}, ${SEED_TS_MS}) ON CONFLICT(id) DO UPDATE SET chain_id = excluded.chain_id, protocol = excluded.protocol, token_id = excluded.token_id, user_address = excluded.user_address, pool_id = excluded.pool_id, tick_lower = excluded.tick_lower, tick_upper = excluded.tick_upper, liquidity = excluded.liquidity, amount0 = excluded.amount0, amount1 = excluded.amount1, fees_earned_token0 = excluded.fees_earned_token0, fees_earned_token1 = excluded.fees_earned_token1, cost_basis_token0 = excluded.cost_basis_token0, cost_basis_token1 = excluded.cost_basis_token1, deposited_amount0 = excluded.deposited_amount0, deposited_amount1 = excluded.deposited_amount1, fees_collected_token0 = excluded.fees_collected_token0, fees_collected_token1 = excluded.fees_collected_token1, entry_block_number = excluded.entry_block_number, entry_tick = excluded.entry_tick, entry_sqrt_price_x96 = excluded.entry_sqrt_price_x96, fees_usd = excluded.fees_usd, cost_basis_usd = excluded.cost_basis_usd, is_active = excluded.is_active, created_at = excluded.created_at, updated_at = excluded.updated_at;`,
    )
  }
  return lines
}

interface DemoSwapSpec {
  readonly label: string
  readonly poolLabel: string
  readonly userAddress: string
  readonly tokenInSymbol: string
  readonly tokenOutSymbol: string
  readonly amountIn: string
  readonly amountOut: string
  readonly amountUsd: number
  readonly blockOffset: number
  readonly timestampOffsetSeconds: number
}

const DEMO_SWAPS: readonly DemoSwapSpec[] = [
  {
    label: "swap-1",
    poolLabel: "usdc-weth-500",
    userAddress: DEMO_USER_0,
    tokenInSymbol: "WETH",
    tokenOutSymbol: "USDC",
    amountIn: "1000000000000000000",
    amountOut: "2998500000",
    amountUsd: 3000,
    blockOffset: 300,
    timestampOffsetSeconds: -3600,
  },
  {
    label: "swap-2",
    poolLabel: "usdc-weth-3000",
    userAddress: DEMO_USER_1,
    tokenInSymbol: "USDC",
    tokenOutSymbol: "WETH",
    amountIn: "5000000000",
    amountOut: "1661000000000000000",
    amountUsd: 5000,
    blockOffset: 400,
    timestampOffsetSeconds: -7200,
  },
]

const gasCostWei = (gasUsed: number): string => (BigInt(gasUsed) * BigInt(DEMO_GAS_PRICE_WEI)).toString()

const transactionRowsSql = (chainId: number, poolsByLabel: ReadonlyMap<string, DerivedPool>): string[] => {
  const lines = [`-- Demo swap transactions on chain ${chainId} (fabricated hashes, never submitted)`]
  for (const swap of DEMO_SWAPS) {
    const pool = poolsByLabel.get(swap.poolLabel)
    if (!pool) throw new Error(`demo-seed: unknown pool label ${swap.poolLabel}`)
    const blockTimestamp = SEED_TS_SECONDS + swap.timestampOffsetSeconds
    lines.push(
      `INSERT INTO transactions (chain_id, tx_hash, user_address, pool_id, tx_type, token_in, token_out, amount_in, amount_out, amount_usd, gas_used, gas_price, gas_cost_wei, block_number, block_timestamp, status, created_at) VALUES (${chainId}, ${sqlString(demoTxHash(swap.label))}, ${sqlString(swap.userAddress)}, ${sqlString(pool.poolId)}, 'swap', ${sqlString(tokenBySymbol(swap.tokenInSymbol).address.toLowerCase())}, ${sqlString(tokenBySymbol(swap.tokenOutSymbol).address.toLowerCase())}, ${sqlString(swap.amountIn)}, ${sqlString(swap.amountOut)}, ${swap.amountUsd}, 210000, ${sqlString(DEMO_GAS_PRICE_WEI)}, ${sqlString(gasCostWei(210000))}, ${BLOCK_BASE + swap.blockOffset}, ${blockTimestamp}, 'confirmed', ${blockTimestamp * 1000}) ON CONFLICT(chain_id, tx_hash) DO UPDATE SET user_address = excluded.user_address, pool_id = excluded.pool_id, tx_type = excluded.tx_type, token_in = excluded.token_in, token_out = excluded.token_out, amount_in = excluded.amount_in, amount_out = excluded.amount_out, amount_usd = excluded.amount_usd, gas_used = excluded.gas_used, gas_price = excluded.gas_price, gas_cost_wei = excluded.gas_cost_wei, block_number = excluded.block_number, block_timestamp = excluded.block_timestamp, status = excluded.status, created_at = excluded.created_at;`,
    )
  }
  return lines
}

const liquidityEventRowsSql = (chainId: number, poolsByLabel: ReadonlyMap<string, DerivedPool>): string[] => {
  const lines = [`-- Demo liquidity events on chain ${chainId}`]
  const events = [
    {
      label: "liquidity-mint-1",
      positionIndex: 0,
      eventType: "mint",
      blockOffset: 100,
      timestampOffsetSeconds: -7 * DAY_SECONDS,
      liquidityDelta: DEMO_POSITIONS[0]?.liquidity ?? "0",
      amount0: DEMO_POSITIONS[0]?.amount0 ?? "0",
      amount1: DEMO_POSITIONS[0]?.amount1 ?? "0",
      gasUsed: 185000,
    },
    {
      label: "liquidity-collect-1",
      positionIndex: 0,
      eventType: "collect",
      blockOffset: 500,
      timestampOffsetSeconds: -3600,
      liquidityDelta: "0",
      amount0: DEMO_POSITIONS[0]?.feesEarned0 ?? "0",
      amount1: DEMO_POSITIONS[0]?.feesEarned1 ?? "0",
      gasUsed: 95000,
    },
    {
      label: "liquidity-mint-2",
      positionIndex: 1,
      eventType: "mint",
      blockOffset: 200,
      timestampOffsetSeconds: -3 * DAY_SECONDS,
      liquidityDelta: DEMO_POSITIONS[1]?.liquidity ?? "0",
      amount0: DEMO_POSITIONS[1]?.amount0 ?? "0",
      amount1: DEMO_POSITIONS[1]?.amount1 ?? "0",
      gasUsed: 185000,
    },
  ]
  for (const event of events) {
    const position = DEMO_POSITIONS[event.positionIndex]
    if (!position) throw new Error(`demo-seed: missing position spec ${event.positionIndex}`)
    const pool = poolsByLabel.get(position.poolLabel)
    if (!pool) throw new Error(`demo-seed: unknown pool label ${position.poolLabel}`)
    const [tickLower, tickUpper] = positionRange(pool, position.rangeHalfWidthTicks)
    const blockTimestamp = SEED_TS_SECONDS + event.timestampOffsetSeconds
    lines.push(
      `INSERT INTO liquidity_events (chain_id, protocol, event_type, tx_hash, log_index, block_number, block_timestamp, pool_id, token_id, owner_address, tick_lower, tick_upper, liquidity_delta, amount0, amount1, gas_used, gas_price, gas_cost_wei, created_at) VALUES (${chainId}, 'v4', ${sqlString(event.eventType)}, ${sqlString(demoTxHash(event.label))}, 0, ${BLOCK_BASE + event.blockOffset}, ${blockTimestamp}, ${sqlString(pool.poolId)}, NULL, ${sqlString(position.userAddress)}, ${tickLower}, ${tickUpper}, ${sqlString(event.liquidityDelta)}, ${sqlString(event.amount0)}, ${sqlString(event.amount1)}, ${event.gasUsed}, ${sqlString(DEMO_GAS_PRICE_WEI)}, ${sqlString(gasCostWei(event.gasUsed))}, ${blockTimestamp * 1000}) ON CONFLICT(chain_id, tx_hash, log_index) DO UPDATE SET protocol = excluded.protocol, event_type = excluded.event_type, block_number = excluded.block_number, block_timestamp = excluded.block_timestamp, pool_id = excluded.pool_id, token_id = excluded.token_id, owner_address = excluded.owner_address, tick_lower = excluded.tick_lower, tick_upper = excluded.tick_upper, liquidity_delta = excluded.liquidity_delta, amount0 = excluded.amount0, amount1 = excluded.amount1, gas_used = excluded.gas_used, gas_price = excluded.gas_price, gas_cost_wei = excluded.gas_cost_wei, created_at = excluded.created_at;`,
    )
  }
  return lines
}

const observationRowsSql = (chainId: number, pools: readonly DerivedPool[]): string[] => {
  const lines = [`-- Demo pool observations on chain ${chainId} (initialize plus one swap each)`]
  const swapByPoolLabel = new Map(DEMO_SWAPS.map((swap) => [swap.poolLabel, swap]))
  for (const pool of pools) {
    lines.push(
      `INSERT INTO pool_observations (chain_id, protocol, pool_id, block_number, block_timestamp, log_index, tx_hash, source_event, tick, sqrt_price_x96, liquidity, fee, amount0, amount1, created_at) VALUES (${chainId}, 'v4', ${sqlString(pool.poolId)}, ${BLOCK_BASE}, ${SEED_TS_SECONDS - DAY_SECONDS}, 0, ${sqlString(demoTxHash(`obs-init-${pool.label}`))}, 'initialize', ${pool.tick}, ${sqlString(pool.sqrtPriceX96)}, ${sqlString(pool.liquidity)}, ${pool.fee}, NULL, NULL, ${(SEED_TS_SECONDS - DAY_SECONDS) * 1000}) ON CONFLICT(chain_id, protocol, tx_hash, log_index) DO UPDATE SET pool_id = excluded.pool_id, block_number = excluded.block_number, block_timestamp = excluded.block_timestamp, source_event = excluded.source_event, tick = excluded.tick, sqrt_price_x96 = excluded.sqrt_price_x96, liquidity = excluded.liquidity, fee = excluded.fee, amount0 = excluded.amount0, amount1 = excluded.amount1, created_at = excluded.created_at;`,
    )
    const swap = swapByPoolLabel.get(pool.label)
    if (swap) {
      const tokenInIsToken0 =
        tokenBySymbol(swap.tokenInSymbol).address.toLowerCase() === pool.token0.address.toLowerCase()
      const amount0 = tokenInIsToken0 ? swap.amountIn : `-${swap.amountOut}`
      const amount1 = tokenInIsToken0 ? `-${swap.amountOut}` : swap.amountIn
      const blockTimestamp = SEED_TS_SECONDS + swap.timestampOffsetSeconds
      lines.push(
        `INSERT INTO pool_observations (chain_id, protocol, pool_id, block_number, block_timestamp, log_index, tx_hash, source_event, tick, sqrt_price_x96, liquidity, fee, amount0, amount1, created_at) VALUES (${chainId}, 'v4', ${sqlString(pool.poolId)}, ${BLOCK_BASE + swap.blockOffset}, ${blockTimestamp}, 7, ${sqlString(demoTxHash(swap.label))}, 'swap', ${pool.tick}, ${sqlString(pool.sqrtPriceX96)}, ${sqlString(pool.liquidity)}, ${pool.fee}, ${sqlString(amount0)}, ${sqlString(amount1)}, ${blockTimestamp * 1000}) ON CONFLICT(chain_id, protocol, tx_hash, log_index) DO UPDATE SET pool_id = excluded.pool_id, block_number = excluded.block_number, block_timestamp = excluded.block_timestamp, source_event = excluded.source_event, tick = excluded.tick, sqrt_price_x96 = excluded.sqrt_price_x96, liquidity = excluded.liquidity, fee = excluded.fee, amount0 = excluded.amount0, amount1 = excluded.amount1, created_at = excluded.created_at;`,
      )
    } else {
      const blockTimestamp = SEED_TS_SECONDS - 1800
      lines.push(
        `INSERT INTO pool_observations (chain_id, protocol, pool_id, block_number, block_timestamp, log_index, tx_hash, source_event, tick, sqrt_price_x96, liquidity, fee, amount0, amount1, created_at) VALUES (${chainId}, 'v4', ${sqlString(pool.poolId)}, ${BLOCK_BASE + 600}, ${blockTimestamp}, 7, ${sqlString(demoTxHash(`obs-swap-${pool.label}`))}, 'swap', ${pool.tick}, ${sqlString(pool.sqrtPriceX96)}, ${sqlString(pool.liquidity)}, ${pool.fee}, '10000000000000000000', '-40000000000000000', ${blockTimestamp * 1000}) ON CONFLICT(chain_id, protocol, tx_hash, log_index) DO UPDATE SET pool_id = excluded.pool_id, block_number = excluded.block_number, block_timestamp = excluded.block_timestamp, source_event = excluded.source_event, tick = excluded.tick, sqrt_price_x96 = excluded.sqrt_price_x96, liquidity = excluded.liquidity, fee = excluded.fee, amount0 = excluded.amount0, amount1 = excluded.amount1, created_at = excluded.created_at;`,
      )
    }
  }
  return lines
}

/**
 * Trigger ticks for the USDC/WETH main pool (token1 = WETH). A lower tick
 * lowers the raw token1/token0 ratio, which raises the token1 USD price:
 * -953 ticks is about +10 percent on WETH ($3,000 to $3,300) and +1824
 * ticks is about -16.7 percent ($3,000 to $2,500). Both orders sell WETH
 * (zeroForOne = 0), so the TP fires on the way up and the SL on the way
 * down, with minAmountOut floors set below the trigger value.
 */
const tpSlOrderRowsSql = (chainId: number, poolsByLabel: ReadonlyMap<string, DerivedPool>): string[] => {
  const lines = [`-- Demo TP/SL orders on chain ${chainId} (pending, evaluation only locally)`]
  const mainPool = poolsByLabel.get("usdc-weth-500")
  if (!mainPool) throw new Error("demo-seed: missing usdc-weth-500 pool")
  const orders = [
    {
      onchainOrderId: "9000001",
      orderType: "take_profit",
      triggerTickOffset: -953,
      amountIn: "500000000000000000",
      minAmountOut: "1530000000",
    },
    {
      onchainOrderId: "9000002",
      orderType: "stop_loss",
      triggerTickOffset: 1824,
      amountIn: "250000000000000000",
      minAmountOut: "600000000",
    },
  ]
  for (const order of orders) {
    lines.push(
      `INSERT INTO tp_sl_orders (user_address, pool_id, order_type, zero_for_one, amount_in, min_amount_out, trigger_price_x18, twap_window, slippage_bps, deadline, status, created_at, updated_at, executed_at, execution_tx_hash, execution_amount_out, chain_id, onchain_order_id) VALUES (${sqlString(DEMO_USER_0)}, ${sqlString(mainPool.poolId)}, ${sqlString(order.orderType)}, 0, ${sqlString(order.amountIn)}, ${sqlString(order.minAmountOut)}, ${sqlString(rawPriceX18AtTick(mainPool.tick + order.triggerTickOffset))}, 300, 500, ${TP_SL_DEADLINE_MS}, 'pending', ${SEED_TS_MS}, NULL, NULL, NULL, NULL, ${chainId}, ${sqlString(order.onchainOrderId)}) ON CONFLICT(chain_id, onchain_order_id) DO UPDATE SET user_address = excluded.user_address, pool_id = excluded.pool_id, order_type = excluded.order_type, zero_for_one = excluded.zero_for_one, amount_in = excluded.amount_in, min_amount_out = excluded.min_amount_out, trigger_price_x18 = excluded.trigger_price_x18, twap_window = excluded.twap_window, slippage_bps = excluded.slippage_bps, deadline = excluded.deadline, status = excluded.status, created_at = excluded.created_at, updated_at = excluded.updated_at, executed_at = excluded.executed_at, execution_tx_hash = excluded.execution_tx_hash, execution_amount_out = excluded.execution_amount_out;`,
    )
  }
  return lines
}

// ---------------------------------------------------------------------------
// Public builder
// ---------------------------------------------------------------------------

export interface DemoSeedSqlOptions {
  readonly chains?: readonly number[]
}

/**
 * Build the full demo seed SQL for the given chains. Pure and deterministic:
 * same input, same string. Tables are emitted parents-first so the script
 * satisfies foreign keys (users, tokens and pools before rows referencing
 * them). Assumes migrations 0001..0012 have been applied.
 */
export const buildDemoSeedSql = (options: DemoSeedSqlOptions = {}): string => {
  const chains = options.chains ?? [SEED_CHAIN_SEPOLIA]
  if (chains.length === 0) throw new Error("demo-seed: at least one chain is required")
  const pools = DEMO_POOLS.map(derivePool)
  const poolsByLabel = new Map(pools.map((pool) => [pool.label, pool]))
  const lines: string[] = [
    "-- AetherDEX deterministic demo seed (generated by apps/api/scripts/demo-seed.ts)",
    `-- Chains: ${chains.join(", ")}. Demo data only, no on-chain state is implied`,
    "-- Idempotent upserts keyed on stable natural keys. Re-running converges to the same rows",
    "",
    ...userRowsSql(),
    "",
  ]
  for (const chainId of chains) {
    lines.push(
      ...tokenRowsSql(chainId),
      "",
      ...poolRowsSql(chainId, pools),
      "",
      ...priceCacheRowsSql(chainId),
      "",
      ...positionRowsSql(chainId, poolsByLabel),
      "",
      ...transactionRowsSql(chainId, poolsByLabel),
      "",
      ...liquidityEventRowsSql(chainId, poolsByLabel),
      "",
      ...observationRowsSql(chainId, pools),
      "",
      ...tpSlOrderRowsSql(chainId, poolsByLabel),
      "",
    )
  }
  return `${lines.join("\n")}\n`
}

// ---------------------------------------------------------------------------
// CLI (apply local by default, remote behind an explicit double flag)
// ---------------------------------------------------------------------------

export interface DemoSeedOptions {
  readonly chains: readonly number[]
  readonly mode: "local" | "remote"
  readonly staging: boolean
  readonly database: string
  readonly printOnly: boolean
  readonly fileOnly: boolean
}

const parseChainsFlag = (value: string): readonly number[] => {
  if (value === "11155111") return [SEED_CHAIN_SEPOLIA]
  if (value === "4663") return [SEED_CHAIN_ROBINHOOD]
  if (value === "both") return [SEED_CHAIN_SEPOLIA, SEED_CHAIN_ROBINHOOD]
  throw new Error(`demo-seed: --chains must be 11155111, 4663, or both (got "${value}")`)
}

export const parseDemoSeedArgs = (argv: readonly string[]): DemoSeedOptions => {
  let chains: readonly number[] = [SEED_CHAIN_SEPOLIA]
  let remote = false
  let confirmRemote = false
  let staging = false
  let printOnly = false
  let fileOnly = false
  let database: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string
    if (arg === "--chains") {
      const value = argv[index + 1]
      if (value === undefined) throw new Error("demo-seed: --chains requires a value")
      chains = parseChainsFlag(value)
      index += 1
    } else if (arg === "--remote") {
      remote = true
    } else if (arg === "--confirm-remote-seed") {
      confirmRemote = true
    } else if (arg === "--env") {
      const value = argv[index + 1]
      if (value === undefined) throw new Error("demo-seed: --env requires a value")
      if (value === "production") throw new Error("demo-seed: refusing to seed the production environment")
      if (value !== "staging") throw new Error(`demo-seed: --env only supports staging (got "${value}")`)
      staging = true
      index += 1
    } else if (arg === "--database") {
      const value = argv[index + 1]
      if (value === undefined) throw new Error("demo-seed: --database requires a value")
      if (/production/i.test(value)) throw new Error("demo-seed: refusing to seed a production database")
      database = value
      index += 1
    } else if (arg === "--print") {
      printOnly = true
    } else if (arg === "--file-only") {
      fileOnly = true
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "demo-seed: usage: demo-seed.ts [--chains 11155111|4663|both] [--print|--file-only] [--remote --env staging --confirm-remote-seed]",
      )
    } else {
      throw new Error(`demo-seed: unknown argument "${arg}"`)
    }
  }

  if (printOnly && remote) throw new Error("demo-seed: --print cannot be combined with --remote")
  if (remote && !confirmRemote) {
    throw new Error("demo-seed: refusing remote seed without --confirm-remote-seed (local is the default)")
  }
  if (!remote && (confirmRemote || staging)) {
    throw new Error("demo-seed: --confirm-remote-seed and --env staging require --remote")
  }

  const resolvedDatabase = database ?? (staging ? "aetherdex-main-staging" : "aetherdex-main")
  if (/production/i.test(resolvedDatabase)) throw new Error("demo-seed: refusing to seed a production database")

  return {
    chains,
    mode: remote ? "remote" : "local",
    staging,
    database: resolvedDatabase,
    printOnly,
    fileOnly,
  }
}

const runMain = async (argv: readonly string[]): Promise<number> => {
  const options = parseDemoSeedArgs(argv)
  const sql = buildDemoSeedSql({ chains: options.chains })

  if (options.printOnly) {
    process.stdout.write(sql)
    return 0
  }

  const { mkdirSync, writeFileSync } = await import("node:fs")
  const { existsSync } = await import("node:fs")
  const path = await import("node:path")
  const { spawnSync } = await import("node:child_process")
  const { fileURLToPath } = await import("node:url")

  const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
  const seedDir = path.join(apiRoot, ".wrangler")
  const seedFile = path.join(seedDir, "demo-seed.sql")
  mkdirSync(seedDir, { recursive: true })
  writeFileSync(seedFile, sql)

  const chainLabel = options.chains.join(", ")
  if (options.fileOnly) {
    console.log(`demo-seed: wrote ${seedFile} for chain(s) ${chainLabel}`)
    console.log("demo-seed: apply with: wrangler d1 execute <database> --local --file=.wrangler/demo-seed.sql")
    return 0
  }

  const wranglerBin = path.join(apiRoot, "node_modules", ".bin", "wrangler")
  if (!existsSync(wranglerBin)) {
    console.error("demo-seed: wrangler not found at node_modules/.bin/wrangler. Run bun install first.")
    return 1
  }

  const wranglerArgs = ["d1", "execute", options.database, options.mode === "remote" ? "--remote" : "--local"]
  if (options.staging) wranglerArgs.push("--env", "staging")
  wranglerArgs.push(`--file=${seedFile}`)

  console.log(`demo-seed: mode=${options.mode} database=${options.database} chains=${chainLabel}`)
  if (options.mode === "remote") {
    console.log("demo-seed: REMOTE seed confirmed by --confirm-remote-seed. Applying now.")
  }
  const result = spawnSync(wranglerBin, wranglerArgs, { cwd: apiRoot, stdio: "inherit" })
  if (result.error) {
    console.error(`demo-seed: failed to spawn wrangler: ${String(result.error)}`)
    return 1
  }
  return result.status ?? 1
}

if ((import.meta as { main?: boolean }).main === true) {
  runMain(process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}

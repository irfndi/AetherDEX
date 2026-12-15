-- Profitability data retention: pool tick history, position fee/cost-basis
-- inputs, and per-transaction gas (see docs/research/lp-profitability.md §8-9
-- and §11 items 2-4).
--
-- Before this migration the indexer decoded v4 Swap/Initialize ticks and
-- sqrtPriceX96 but kept only the latest pools row, v4 position fees/cost
-- basis were never populated, gas columns existed but were never written,
-- and pools.volume_24h_usd/fees_24h_usd stayed at their seeded/static values
-- -- so no fee-vs-IL or net-of-gas position PnL could be computed at all.
--
-- What this adds (all chain-qualified per AGENTS.md: composite keys carry
-- chain_id; token addresses, v4 pool ids and tx hashes collide across chains):
--
-- 1. pool_observations -- append-only tick/price series per pool per chain,
--    written by the indexer from events it already decodes:
--      v4 Initialize (tick/sqrtPriceX96/fee, amounts NULL)
--      v4 Swap       (tick/sqrtPriceX96/liquidity/fee + signed amounts)
--      v3 pool Swap  (tick/sqrtPriceX96/liquidity + signed amounts, fee NULL
--                     -- the v3 Swap event carries no fee tier; the tier can
--                     be joined from pools.fee at query time)
--    This is the retained series LVH (endpoint-based) and LVR (path-based)
--    calculations need. No FK to pools: v3 rows are keyed by pool ADDRESS
--    (the existing v3_pool indexer convention), which has no pools row.
--
-- 2. Gas columns on the rows the indexer already writes:
--      transactions.gas_cost_wei            (= gas_used * gas_price, wei)
--      liquidity_events.gas_used/gas_price/gas_cost_wei
--    transactions.gas_used/gas_price already existed (0001) but were never
--    populated. The indexer now enriches each unique txHash in a batch from
--    eth_getTransactionReceipt, best-effort: when a receipt is unavailable
--    at index time (pending, pruned, fake RPC in tests) the columns stay
--    NULL -- never a fabricated 0 -- and the cursor still advances.
--    recordTransactionGas (db/queries) lets settlement paths backfill later.
--
-- 3. Position profitability inputs on liquidity_positions:
--      deposited_amount0/1   Gross amounts ever deposited (v3: sum of
--                            IncreaseLiquidity amounts; recordPosition: the
--                            caller-supplied amount0/amount1). NULL for v4
--                            rows reconciled from chain state (see below).
--      fees_collected_token0/1
--                            Fees actually collected via Collect (v3 reducer
--                            separates collected principal from fees; see
--                            v3-position-reducer owed tracking).
--      entry_block_number/entry_tick/entry_sqrt_price_x96
--                            Hold-benchmark snapshot at first deposit.
--                            Tick/sqrt are filled from the nearest retained
--                            pool observation at/before the entry block when
--                            one exists, else NULL.
--      fees_usd/cost_basis_usd
--                            NULL until token USD price HISTory exists
--                            (price_cache holds only the current price per
--                            (token, chain) -- 0006 -- and price retention is
--                            out of scope here). Reserved, deliberately NULL.
--
-- Explicitly NOT populated by this migration (no source can supply them
-- from logs alone -- left NULL, never faked):
--   * v4 position amounts/fees/cost basis: the v4 ModifyLiquidity event
--     carries only the liquidity delta (no token amounts, no fees paid);
--     Donate carries donated amounts to the POOL, not per-position fees.
--     Populating these needs a StateView fee-growth read (the on-chain
--     reader in v4-position-reader.service returns no fee fields) -- a
--     follow-up outside this change's file scope.
--   * v3 fee tier on pool_observations (see above) and on rows indexed
--     before a pools row existed.
--   * pools.tvl_usd/volume_24h_usd/fees_24h_usd: still static. There is no
--     retained USD price series to value amounts with, so USD aggregates
--     would be invented numbers. getPool24hAggregates (db/queries) computes
--     exact token-amount volumes and fee estimates from pool_observations
--     instead; the *_usd columns stay as-is until price history lands.
--   * Historical backfill: rows indexed before this migration are not
--     reconstructed retroactively. Re-running indexRange over old ranges
--     repopulates observations idempotently (UNIQUE guard below).
--
-- D1-safe: plain ADD COLUMN / CREATE TABLE / CREATE INDEX, no rebuilds.
-- Reversible: DROP the new columns/table; no existing column is altered.

ALTER TABLE transactions ADD COLUMN gas_cost_wei TEXT;
ALTER TABLE liquidity_events ADD COLUMN gas_used INTEGER;
ALTER TABLE liquidity_events ADD COLUMN gas_price TEXT;
ALTER TABLE liquidity_events ADD COLUMN gas_cost_wei TEXT;

ALTER TABLE liquidity_positions ADD COLUMN deposited_amount0 TEXT;
ALTER TABLE liquidity_positions ADD COLUMN deposited_amount1 TEXT;
ALTER TABLE liquidity_positions ADD COLUMN fees_collected_token0 TEXT;
ALTER TABLE liquidity_positions ADD COLUMN fees_collected_token1 TEXT;
ALTER TABLE liquidity_positions ADD COLUMN entry_block_number INTEGER;
ALTER TABLE liquidity_positions ADD COLUMN entry_tick INTEGER;
ALTER TABLE liquidity_positions ADD COLUMN entry_sqrt_price_x96 TEXT;
ALTER TABLE liquidity_positions ADD COLUMN fees_usd REAL;
ALTER TABLE liquidity_positions ADD COLUMN cost_basis_usd REAL;

CREATE TABLE IF NOT EXISTS pool_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chain_id INTEGER NOT NULL,
    protocol TEXT NOT NULL,             -- 'v3' | 'v4'
    pool_id TEXT NOT NULL,              -- v4: bytes32 pool id; v3: pool address (lowercase)
    block_number INTEGER NOT NULL,
    block_timestamp INTEGER NOT NULL,   -- unix seconds (from the block header)
    log_index INTEGER NOT NULL,
    tx_hash TEXT NOT NULL,
    source_event TEXT NOT NULL,         -- 'initialize' | 'swap'
    tick INTEGER NOT NULL,
    sqrt_price_x96 TEXT NOT NULL,
    liquidity TEXT,
    fee INTEGER,                        -- NULL for v3 swaps (event carries no tier)
    amount0 TEXT,                       -- signed swap amounts; NULL for initialize
    amount1 TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE(chain_id, protocol, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_pool_observations_series
  ON pool_observations(chain_id, protocol, pool_id, block_number, log_index);
CREATE INDEX IF NOT EXISTS idx_pool_observations_window
  ON pool_observations(chain_id, protocol, pool_id, block_timestamp);

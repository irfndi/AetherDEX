-- PERF: storage read-amplification fixes (see apps/api/perf/storage_bench.py).
--
-- Every fix below was measured with EXPLAIN QUERY PLAN + median timings on a
-- 3-chain fixture (120k transactions, 90k liquidity events, 30k tp_sl_orders).
-- D1-safe: plain CREATE/DROP INDEX only, no table rebuilds. Reversible:
-- re-create a dropped index from its definition in the migration that created
-- it, and DROP INDEX any index added here; no data is touched.
--
-- 1. Volume-alert cron (volume-alerts.service readVolumeSpikes) filters
--    chain_id + created_at window and GROUPs BY pool_id, but no index led with
--    (chain_id, created_at): the planner scanned every transaction of the
--    chain through idx_tx_chain_pool every 5 minutes. Covering index below
--    (pool_id + amount_usd included) turns it into a window-range index scan.
CREATE INDEX IF NOT EXISTS idx_transactions_chain_created_volume
  ON transactions(chain_id, created_at, pool_id, amount_usd);
-- idx_tx_chain_pool(chain_id, pool_id, block_timestamp DESC) is dropped: no
-- query in src seeks transactions by pool (verified by grep over all
-- FROM transactions sites), and its pool-ordered shape made the planner
-- prefer it for the volume GROUP BY above — scanning every transaction of
-- the chain (17ms on the fixture) instead of the covering index's window
-- range (0.009ms). Measured forcing either way; the pool-leading index is
-- the single largest index on the table, so this also saves the most
-- storage. Re-add (chain_id, pool_id, block_timestamp DESC) if a
-- pool-scoped trade-history read ever ships.
DROP INDEX IF EXISTS idx_tx_chain_pool;
--
-- 2. Monthly R2 archive job (queue-handler handleTradeArchive) ranges over
--    block_timestamp for swaps; block_timestamp was only reachable via
--    skip-scans of (chain_id, user_address, block_timestamp). Range index:
CREATE INDEX IF NOT EXISTS idx_transactions_type_block
  ON transactions(tx_type, block_timestamp, chain_id);
--
-- 3. pool.service listPools ?filterByToken uses (token0 = ? OR token1 = ?):
--    idx_pools_chain_tokens(chain_id, token0, token1) can seek the token0
--    branch only, so the planner fell back to scanning all active pools.
--    A token1-leading index enables the multi-index OR:
CREATE INDEX IF NOT EXISTS idx_pools_chain_token1
  ON pools(chain_id, token1_address, is_active);
--
-- 4. token.service getToken and token-list.service readD1Token match
--    LOWER(address) = LOWER(?): the (chain_id, address) PK is case-sensitive,
--    so both scanned every token of the chain. Expression index:
CREATE INDEX IF NOT EXISTS idx_tokens_lower_address
  ON tokens(chain_id, LOWER(address));
--
-- 5. token-list.service readD1Cache fallback (source='token-list' AND
--    is_verified=1 ORDER BY symbol): a source-leading partial index was
--    prototyped and measured SLOWER (1.49ms vs 0.91ms planner-chosen
--    idx_tokens_verified seek on the fixture; the 500-row output dominates).
--    Deliberately NOT added — idx_tokens_verified already seeks
--    (chain_id, is_verified) ordered by symbol, source is a cheap residual
--    filter. Recorded here so the idea is not re-tried without new evidence.
--
-- 6. idx_tokens_symbol(symbol) is dropped: substring LIKE '%...%' searches
--    (token.service) cannot use a b-tree on symbol, and every ORDER BY symbol
--    path is served chain-scoped by idx_tokens_verified above.
DROP INDEX IF EXISTS idx_tokens_symbol;
--
-- 7. position.service listByUser orders by created_at DESC; the old
--    (chain_id, user_address, is_active) index still needed a temp b-tree
--    sort of the user's positions. Extended in place (same name):
DROP INDEX IF EXISTS idx_positions_chain_user;
CREATE INDEX idx_positions_chain_user
  ON liquidity_positions(chain_id, user_address, is_active, created_at DESC);
--
-- 8. db/queries listLiquidityEvents orders BY block_number, log_index; the
--    old index ended at block_number ("USE TEMP B-TREE FOR LAST TERM").
--    Extended in place (same name):
DROP INDEX IF EXISTS idx_liquidity_events_position;
CREATE INDEX idx_liquidity_events_position
  ON liquidity_events(chain_id, protocol, token_id, block_number, log_index);
--
-- 9. tp_sl_orders hot paths (keeper tick / cron pending scan, listByUser,
--    listByPool): extend in place so deadline filtering and created_at
--    ordering happen inside the index instead of a temp b-tree + table pass.
DROP INDEX IF EXISTS idx_tp_sl_orders_user;
CREATE INDEX idx_tp_sl_orders_user
  ON tp_sl_orders(chain_id, user_address, created_at DESC);
DROP INDEX IF EXISTS idx_tp_sl_orders_pool;
CREATE INDEX idx_tp_sl_orders_pool
  ON tp_sl_orders(chain_id, pool_id, created_at DESC);
DROP INDEX IF EXISTS idx_tp_sl_orders_pool_status;
CREATE INDEX idx_tp_sl_orders_pool_status
  ON tp_sl_orders(chain_id, pool_id, status, created_at DESC);
DROP INDEX IF EXISTS idx_tp_sl_orders_chain_status;
CREATE INDEX idx_tp_sl_orders_chain_status
  ON tp_sl_orders(chain_id, status, created_at, deadline);
--
-- 10. position_policies: keeper.service reads WHERE chain_id + is_active
--     ORDER BY created_at DESC (old idx_position_policies_active led with
--     is_active and forced a sort); cron auto-recenter filters policy_type
--     and selects position/pool/user/min_drift. Trailing key columns make
--     the index covering for the cron select (SQLite has no INCLUDE clause;
--     covering columns are added to the key tail, which does not disturb
--     the (chain_id, is_active, created_at) seek/order prefix).
--     recordRebalance UPDATEs WHERE position_id + chain_id, which previously
--     scanned every policy of the chain via idx_position_policies_user.
DROP INDEX IF EXISTS idx_position_policies_active;
CREATE INDEX idx_position_policies_active
  ON position_policies(chain_id, is_active, created_at DESC, policy_type, position_id, pool_id, user_address, min_drift_bps);
CREATE INDEX IF NOT EXISTS idx_position_policies_chain_position
  ON position_policies(chain_id, position_id);

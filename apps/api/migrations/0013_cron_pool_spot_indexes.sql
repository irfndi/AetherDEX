-- PERF (#399): the */5 cron pool-spot refresh now selects only pools that have
-- a pending TP/SL order or an active auto-recenter policy (the keeper's only
-- consumers of poolSpot) instead of scanning the top-50 by TVL every tick.
-- Make both semi-joins index-only so the 10 ms Free-plan CPU budget is spent
-- on the handful of automatable pools, not on the full active-pool set.
--
-- 1. tp_sl_orders: pending pool ids by chain/status. The existing
--    idx_tp_sl_orders_chain_status leads (chain_id, status, created_at,
--    deadline) and needs a table lookup for pool_id; this narrow covering index
--    serves the semi-join directly.
CREATE INDEX IF NOT EXISTS idx_tp_sl_orders_chain_status_pool
  ON tp_sl_orders(chain_id, status, pool_id);
--
-- 2. position_policies: active auto_recenter policies by chain. The existing
--    idx_position_policies_active leads (chain_id, is_active, created_at DESC)
--    and carries policy_type/pool_id only in the key tail; this index seeks
--    (chain_id, is_active, policy_type) and covers pool_id.
CREATE INDEX IF NOT EXISTS idx_position_policies_chain_type_pool
  ON position_policies(chain_id, is_active, policy_type, pool_id);

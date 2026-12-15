#!/usr/bin/env python3
"""Storage read-amplification benchmark for the AetherDEX D1 schema.

Builds a fixture SQLite database by applying every migration in
``apps/api/migrations`` (in filename order, exactly as wrangler would),
seeds it at documented realistic sizes, then times the hot SQL paths the
API actually runs (copied verbatim from src/db/queries.ts and the services
that read through SqlClient / D1 prepare) and prints EXPLAIN QUERY PLAN
for each. Median of N warm runs; local SQLite timing is NOT D1 network
latency — it isolates scan-vs-seek strategy and rows touched, which is
what the indexes/query fixes change. Re-run after a migration/query
change with the same script to get a comparable before/after.

Workload sizes (per chain, x3 chains: 1 = production CHAIN_ID in
wrangler.jsonc, 11155111 = Sepolia/staging, 4660 = Robinhood Chain,
the AGENTS.md beachhead — 3 chains is what "before a second chain is
indexed" chain-qualification is for):

- tokens 4,000 (Uniswap default token list is a few thousand entries per
  chain; token.service caps a list page at 500, cron price refresh at
  LIMIT 200 verified). 2,000 verified, 1,500 of those source='token-list'.
- pools 5,000 active (Uniswap v4 pool count order-of-magnitude;
  listActivePools LIMIT 50, pool.service LIMIT 200).
- users 10,000 (shared across chains: users PK is address only).
- transactions 40,000/chain: one hot user with 3,000 txs, 200 regular
  users sharing the rest (getTransactionsByUser LIMIT 50; the monthly
  R2 archive job and the 5-min volume-alert GROUP BY scan this table).
  created_at in ms (volume-alerts filters created_at), block_timestamp
  in seconds (archive job + history ordering).
- liquidity_positions 8,000/chain (listByUser LIMIT 100).
- liquidity_events 30,000/chain = 200 v3 tokenIds x 150 events
  (listLiquidityEvents has no LIMIT: the reducer needs every event).
- price_cache 4,000/chain (one row per token per chain): 50% fresh
  (<1h), 40% stale 2-30d (seconds, as price.service writes), 10% legacy
  millisecond timestamps >30d old (readD1Price accepts both units).
- tp_sl_orders 10,000/chain, 3% pending (keeper tick LIMIT 50-100,
  listByUser LIMIT 100, by-pool lists are unbounded in tp-sl.service).
- keeper_executions 3,000, position_policies 4,000/chain (80% active),
  auto_recenter_rebalances 2,000/chain, position_pnl_snapshots 3,000/chain.

Usage:
  python3 storage_bench.py [--label before] [--runs 5] [--db PATH]
                           [--migrations DIR] [--rebuild]
"""
import argparse
import random
import shutil
import sqlite3
import statistics
import sys
import time
from pathlib import Path

CHAINS = [1, 11155111, 4660]
NOW_MS = 1794000000000  # fixed fixture "now" (2026-11)
NOW_S = NOW_MS // 1000
DAY_MS = 86_400_000

rng = random.Random(42)

HOT_USER = "0x0000000000000000000000000000000000000000"
_addr = lambda i: f"0x{i:040x}"  # noqa: E731
_pool = lambda i: f"0x{i:064x}"  # noqa: E731
_txh = lambda i: f"0x{i:064x}"  # noqa: E731


def apply_migrations(con: sqlite3.Connection, mig_dir: Path) -> list[str]:
    con.execute("PRAGMA foreign_keys = OFF")
    applied = []
    for path in sorted(mig_dir.glob("*.sql")):
        script = path.read_text()
        # executescript implicitly commits; FK off is set per-connection.
        con.executescript(script)
        applied.append(path.name)
    con.execute("PRAGMA foreign_keys = OFF")
    return applied


def seed(con: sqlite3.Connection) -> None:
    cur = con.cursor()
    users = [_addr(i) for i in range(10000)]
    cur.executemany(
        "INSERT INTO users VALUES (?,?,?,?,?,?)",
        [(u, "nonce", NOW_MS - 90 * DAY_MS, NOW_MS - DAY_MS, 10, 100.0) for u in users],
    )
    tx_id = 0
    for chain in CHAINS:
        token_addrs = [_addr(100000 + chain * 100000 + i) for i in range(4000)]
        cur.executemany(
            "INSERT INTO tokens (chain_id,address,symbol,name,decimals,logo_url,is_verified,is_native,total_supply,created_at,updated_at,source)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                (
                    chain,
                    a,
                    f"T{i:05d}",
                    f"Token Number {i}",
                    18 if i % 3 else 6,
                    None,
                    1 if i < 2000 else 0,
                    0,
                    None,
                    NOW_MS - 90 * DAY_MS,
                    NOW_MS - DAY_MS,
                    "token-list" if i < 1500 else "user",
                )
                for i, a in enumerate(token_addrs)
            ],
        )
        pool_ids = [_pool(chain * 1000000 + i) for i in range(5000)]
        cur.executemany(
            "INSERT INTO pools (chain_id,pool_id,token0_address,token1_address,fee,tick_spacing,hook_address,sqrt_price_x96,current_tick,liquidity,tvl_usd,volume_24h_usd,fees_24h_usd,is_active,created_at,updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                (
                    chain,
                    p,
                    token_addrs[i % 4000],
                    token_addrs[(i + 1) % 4000],
                    3000,
                    60,
                    None,
                    str(10**20 + i),
                    (i % 2000) - 1000,
                    str(10**15 + i),
                    float(5000 - i),
                    float(i),
                    float(i) / 10,
                    1 if i < 4500 else 0,
                    NOW_MS - 90 * DAY_MS,
                    NOW_MS - DAY_MS,
                )
                for i, p in enumerate(pool_ids)
            ],
        )
        # transactions: hot user 3000, users[1:201] share the rest
        rows = []
        for k in range(40000):
            if k < 3000:
                user = _addr(1)  # hot user (fixture HOT_USER param below)
            else:
                user = users[1 + (k % 200)]
            created = NOW_MS - rng.randrange(0, 90 * DAY_MS)
            rows.append(
                (
                    chain,
                    _txh(tx_id),
                    user,
                    pool_ids[k % 5000],
                    "swap",
                    token_addrs[k % 4000],
                    token_addrs[(k + 7) % 4000],
                    str(10**18 + k),
                    str(10**18 - k),
                    float(k % 5000),
                    21000,
                    "1000000000",
                    18000000 + k,
                    created // 1000,
                    "confirmed",
                    created,
                )
            )
            tx_id += 1
        cur.executemany(
            "INSERT INTO transactions (chain_id,tx_hash,user_address,pool_id,tx_type,token_in,token_out,amount_in,amount_out,amount_usd,gas_used,gas_price,block_number,block_timestamp,status,created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            rows,
        )
        # liquidity positions: hot user owns 500, rest spread over users[1:101]
        pos_rows = []
        for k in range(8000):
            owner = _addr(1) if k < 500 else users[1 + (k % 100)]
            pos_rows.append(
                (
                    chain,
                    "v3" if k % 2 else "v4",
                    f"v3-pos-{k}" if k % 2 else f"v4-pos-{k}",  # UNIQUE(chain,protocol,token_id)
                    owner,
                    pool_ids[k % 5000],
                    -600 + (k % 500),
                    600 + (k % 500),
                    str(10**12 + k),
                    str(10**9 + k),
                    str(10**9 - k),
                    "0",
                    "0",
                    1 if k % 10 else 0,
                    NOW_MS - (k % 90) * DAY_MS,
                    NOW_MS - DAY_MS,
                )
            )
        cur.executemany(
            "INSERT INTO liquidity_positions (chain_id,protocol,token_id,user_address,pool_id,tick_lower,tick_upper,liquidity,amount0,amount1,fees_earned_token0,fees_earned_token1,is_active,created_at,updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            pos_rows,
        )
        ev_rows = []
        for t in range(200):
            for e in range(150):
                ev_rows.append(
                    (
                        chain,
                        "v3",
                        "mint" if e == 0 else "collect",
                        _txh(5000000 + chain * 100000 + t * 1000 + e),
                        e,
                        19000000 + e,
                        NOW_S - (150 - e) * 3600,
                        pool_ids[t % 5000],
                        f"v3-token-{t}",
                        _addr(1),
                        -60,
                        60,
                        "12345",
                        "100",
                        "99",
                        NOW_MS - (150 - e) * 3600_000,
                    )
                )
        cur.executemany(
            "INSERT INTO liquidity_events (chain_id,protocol,event_type,tx_hash,log_index,block_number,block_timestamp,pool_id,token_id,owner_address,tick_lower,tick_upper,liquidity_delta,amount0,amount1,created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ev_rows,
        )
        pc_rows = []
        for i, a in enumerate(token_addrs):
            if i < 2000:
                upd = NOW_S - rng.randrange(0, 3600)  # fresh, seconds
            elif i < 3600:
                upd = NOW_S - rng.randrange(2 * 86400, 30 * 86400)  # stale, seconds
            else:
                upd = NOW_MS - rng.randrange(31 * DAY_MS, 90 * DAY_MS)  # stale, legacy ms
            pc_rows.append((a, chain, 1.0 + i / 100, upd))
        cur.executemany("INSERT INTO price_cache (token_address,chain_id,price_usd,updated_at) VALUES (?,?,?,?)", pc_rows)
        order_rows = []
        for k in range(10000):
            order_rows.append(
                (
                    _addr(1) if k < 200 else users[1 + (k % 50)],
                    pool_ids[k % 5000],
                    "take_profit" if k % 2 else "stop_loss",
                    0,
                    "1000",
                    "990",
                    "1000000000000000000",
                    1800,
                    500,
                    NOW_MS + 86400_000 if k < 300 else NOW_MS - 86400_000,  # 3% pending-valid
                    "pending" if k < 300 else ("executed" if k % 3 else "expired"),
                    NOW_MS - (k % 90) * DAY_MS,
                    NOW_MS - DAY_MS,
                    None,
                    None,
                    None,
                    chain,
                    str(k) if k < 300 else None,
                )
            )
        cur.executemany(
            "INSERT INTO tp_sl_orders (user_address,pool_id,order_type,zero_for_one,amount_in,min_amount_out,trigger_price_x18,twap_window,slippage_bps,deadline,status,created_at,updated_at,executed_at,execution_tx_hash,execution_amount_out,chain_id,onchain_order_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            order_rows,
        )
        ke_rows = [
            (k, chain, _addr(999), _txh(9000000 + k), "990", 21000, NOW_MS - DAY_MS, "twap")
            for k in range(3000)
        ]
        cur.executemany(
            "INSERT INTO keeper_executions (order_id,chain_id,keeper_address,tx_hash,amount_out,gas_used,executed_at,policy_triggered)"
            " VALUES (?,?,?,?,?,?,?,?)",
            ke_rows,
        )
        pol_rows = [
            (
                _addr(1) if k < 100 else users[1 + (k % 100)],
                str(k),
                pool_ids[k % 5000],
                "auto_recenter",
                1 if k % 5 else 0,
                None,
                k % 20,
                500,
                3600,
                NOW_MS - (k % 90) * DAY_MS,
                chain,
            )
            for k in range(4000)
        ]
        cur.executemany(
            "INSERT INTO position_policies (user_address,position_id,pool_id,policy_type,is_active,last_rebalance_at,rebalance_count,min_drift_bps,cooldown_seconds,created_at,chain_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            pol_rows,
        )
        cur.executemany(
            "INSERT INTO auto_recenter_rebalances (request_id,chain_id,position_id,user_address,pool_id,target_tick_lower,target_tick_upper,reason,status,created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            [(f"req-{chain}-{k}", chain, str(k), _addr(1), pool_ids[k % 5000], -60, 60, "drift", "executed", NOW_MS - DAY_MS) for k in range(2000)],
        )
        cur.executemany(
            "INSERT INTO position_pnl_snapshots (chain_id,protocol,token_id,owner_address,amount0,amount1,fees0,fees1,value_usd,snapshot_block,snapshot_timestamp)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            [
                (chain, "v3", f"v3-token-{k % 100}", _addr(1), "1", "1", "0", "0", 10.0, 19000000 + k, NOW_MS - (k % 30) * DAY_MS)
                for k in range(3000)
            ],
        )
    con.commit()


HOT = _addr(1)
TOKEN_HOT = _addr(100000 + 1 * 100000 + 3999)
POOL_0 = _pool(1 * 1000000 + 10)

# (label, sql, params) — SQL copied from the named prod call sites.
QUERIES: list[tuple[str, str, tuple]] = [
    # db/queries.ts getTransactionsByUser (BEFORE: no chain_id)
    ("tx-by-user BEFORE (queries.ts today)", "SELECT * FROM transactions WHERE user_address = ? ORDER BY block_timestamp DESC LIMIT 50", (HOT,)),
    ("tx-by-user AFTER (chain_id=? added)", "SELECT * FROM transactions WHERE chain_id = ? AND user_address = ? ORDER BY block_timestamp DESC LIMIT 50", (1, HOT)),
    # db/queries.ts listVerifiedTokens (BEFORE: no chain_id)
    ("verified-tokens BEFORE (queries.ts today)", "SELECT * FROM tokens WHERE is_verified = 1 ORDER BY symbol LIMIT 100", ()),
    ("verified-tokens AFTER (chain_id=? added)", "SELECT * FROM tokens WHERE chain_id = ? AND is_verified = 1 ORDER BY symbol LIMIT 100", (1,)),
    # db/queries.ts listActivePools (control: already chain-qualified)
    ("active-pools (control)", "SELECT * FROM pools WHERE chain_id = ? AND is_active = 1 ORDER BY tvl_usd DESC LIMIT 50", (1,)),
    # volume-alerts.service readVolumeSpikes: 5-min window GROUP BY pool
    (
        "volume-spikes 5m window (cron)",
        "SELECT pool_id, SUM(amount_usd) AS volume_usd FROM transactions WHERE chain_id = ? AND created_at >= ? AND pool_id IS NOT NULL AND amount_usd IS NOT NULL AND amount_usd > 0 GROUP BY pool_id HAVING SUM(amount_usd) > ? ORDER BY volume_usd DESC",
        (1, NOW_MS - 300_000, 0),
    ),
    # keeper.service tick + cron-handler keeper tick (pending orders)
    (
        "tp-sl pending tick (keeper+cron)",
        "SELECT * FROM tp_sl_orders WHERE chain_id = ? AND status = 'pending' AND deadline > ? ORDER BY created_at ASC LIMIT 100",
        (1, NOW_MS),
    ),
    # tp-sl.service listByUser
    (
        "tp-sl by-user",
        "SELECT * FROM tp_sl_orders WHERE chain_id = ? AND user_address = ? ORDER BY created_at DESC LIMIT 100",
        (1, HOT),
    ),
    # tp-sl.service listPendingByPool / getTriggerableOrders (no LIMIT in prod)
    (
        "tp-sl pending-by-pool (unbounded prod)",
        "SELECT * FROM tp_sl_orders WHERE chain_id = ? AND pool_id = ? AND status = 'pending' AND deadline > ? ORDER BY created_at DESC",
        (1, POOL_0, NOW_MS),
    ),
    # keeper.service getActivePolicies (no LIMIT in prod)
    (
        "position-policies active (unbounded prod)",
        "SELECT * FROM position_policies WHERE chain_id = ? AND is_active = 1 ORDER BY created_at DESC",
        (1,),
    ),
    # keeper.service recordRebalance probe
    (
        "policy by position (UPDATE probe)",
        "SELECT * FROM position_policies WHERE position_id = ? AND chain_id = ?",
        ("42", 1),
    ),
    # position.service listByUser (join shape)
    (
        "positions by-user join",
        "SELECT liquidity_positions.*, pools.tick_spacing, pools.token0_address AS pool_token0_address, pools.token1_address AS pool_token1_address, pools.fee AS pool_fee, pools.hook_address AS pool_hook_address, pools.sqrt_price_x96 AS pool_sqrt_price_x96, pools.current_tick AS pool_current_tick, pools.liquidity AS pool_liquidity, token0.decimals AS pool_token0_decimals, token1.decimals AS pool_token1_decimals FROM liquidity_positions LEFT JOIN pools ON pools.chain_id = liquidity_positions.chain_id AND pools.pool_id = liquidity_positions.pool_id LEFT JOIN tokens token0 ON token0.chain_id = liquidity_positions.chain_id AND token0.address = pools.token0_address LEFT JOIN tokens token1 ON token1.chain_id = liquidity_positions.chain_id AND token1.address = pools.token1_address WHERE liquidity_positions.chain_id = ? AND user_address = ? AND liquidity_positions.is_active = 1 ORDER BY created_at DESC LIMIT 100",
        (1, HOT),
    ),
    # db/queries.ts listLiquidityEvents via position.service reconcileV3
    (
        "liquidity-events by-token (reducer)",
        "SELECT * FROM liquidity_events WHERE chain_id = ? AND protocol = 'v3' AND token_id = ? ORDER BY block_number ASC, log_index ASC",
        (1, "v3-token-7"),
    ),
    # token.service getToken (LOWER equality defeats the PK index)
    (
        "token by LOWER(address) (token.service)",
        "SELECT * FROM tokens WHERE LOWER(address) = LOWER(?) AND chain_id = ?",
        (TOKEN_HOT.upper().replace("0X", "0x"), 1),
    ),
    # token-list.service readD1Cache
    (
        "token-list D1 fallback (source=)",
        "SELECT * FROM tokens WHERE source = 'token-list' AND is_verified = 1 AND chain_id = ? ORDER BY symbol ASC LIMIT 500",
        (1,),
    ),
    # pool.service listPools filterByToken OR shape
    (
        "pools by-token OR (pool.service)",
        "SELECT * FROM pools WHERE chain_id = ? AND is_active = 1 AND (token0_address = ? OR token1_address = ?) ORDER BY tvl_usd DESC LIMIT 50",
        (1, TOKEN_HOT, TOKEN_HOT),
    ),
    # queue-handler handleTradeArchive month scan (seconds, swaps only)
    (
        "archive month scan (queue-handler)",
        "SELECT tx_hash, user_address, pool_id, tx_type, token_in, token_out, amount_in, amount_out, amount_usd, block_number, block_timestamp FROM transactions WHERE block_timestamp >= ? AND block_timestamp < ? AND tx_type = 'swap' ORDER BY block_timestamp ASC",
        (NOW_S - 30 * 86400, NOW_S),
    ),
    # keeper_executions idempotency probe (tp-sl.service recordKeeperExecution)
    (
        "keeper-exec probe",
        "SELECT id FROM keeper_executions WHERE order_id = ? AND chain_id = ? AND tx_hash = ? LIMIT 1",
        (5, 1, _txh(9000005)),
    ),
    # price.service readD1Price (control: PK equality)
    (
        "price-cache read (control)",
        "SELECT price_usd, updated_at FROM price_cache WHERE token_address = ? AND chain_id = ?",
        (TOKEN_HOT, 1),
    ),
]


def bench(con: sqlite3.Connection, runs: int) -> None:
    cur = con.cursor()
    print(f"{'query':52s} {'rows':>7s} {'median ms':>12s}  plan")
    for label, sql, params in QUERIES:
        plan = "; ".join(r[3] for r in cur.execute(f"EXPLAIN QUERY PLAN {sql}", params))
        cur.execute(sql, params)
        n = len(cur.fetchall())
        times = []
        for _ in range(runs):
            t0 = time.perf_counter()
            cur.execute(sql, params)
            cur.fetchall()
            times.append((time.perf_counter() - t0) * 1000)
        med = statistics.median(times)
        print(f"{label:52s} {n:7d} {med:12.3f}  {plan}")


def table_bytes(con: sqlite3.Connection) -> None:
    print("\nper-table bytes (dbstat; includes indexes as separate entries):")
    try:
        rows = con.execute("SELECT name, SUM(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC").fetchall()
    except sqlite3.OperationalError as e:
        print(f"  dbstat unavailable: {e}")
        return
    total = 0
    for name, size in rows:
        total += size
        print(f"  {name:45s} {size:>12,d}")
    print(f"  {'TOTAL':45s} {total:>12,d}")
    for (tbl,) in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ):
        (cnt,) = con.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()
        print(f"  rows {tbl:40s} {cnt:>12,d}")


def prune_probe(db_path: Path) -> None:
    """Time the stale price_cache prune on a COPY of the fixture DB."""
    copy_path = db_path.with_suffix(".prune-copy.db")
    shutil.copyfile(db_path, copy_path)
    con = sqlite3.connect(copy_path)
    cutoff_s = NOW_S - 86400  # 24h retention
    for label, where, params in [
        ("prune BEFORE (seconds-only)", "updated_at < ?", (cutoff_s,)),
        (
            "prune AFTER (+legacy ms)",
            "(updated_at < ? OR (updated_at >= 1000000000000 AND updated_at < ?))",
            (cutoff_s, NOW_MS - DAY_MS),
        ),
    ]:
        con2 = sqlite3.connect(copy_path)
        t0 = time.perf_counter()
        cur = con2.execute(
            f"DELETE FROM price_cache WHERE rowid IN (SELECT rowid FROM price_cache WHERE {where} LIMIT 100000)",
            params,
        )
        deleted = cur.rowcount
        con2.commit()
        ms = (time.perf_counter() - t0) * 1000
        plan = "; ".join(r[3] for r in con2.execute(f"EXPLAIN QUERY PLAN DELETE FROM price_cache WHERE rowid IN (SELECT rowid FROM price_cache WHERE {where} LIMIT 100000)", params))
        print(f"{label}: deleted={deleted} in {ms:.2f}ms  plan: {plan}")
        con2.close()
        shutil.copyfile(db_path, copy_path)  # restore for the next variant
    con.close()
    copy_path.unlink(missing_ok=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", default="run")
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--db", type=Path, default=Path(__file__).parent / "storage-bench-fixture.db")
    ap.add_argument("--migrations", type=Path, default=Path(__file__).parent.parent / "migrations")
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--skip-prune", action="store_true")
    args = ap.parse_args()

    if args.rebuild or not args.db.exists():
        args.db.unlink(missing_ok=True)
        con = sqlite3.connect(args.db)
        applied = apply_migrations(con, args.migrations)
        print(f"migrations applied ({len(applied)}): {', '.join(applied)}")
        seed(con)
        con.execute("ANALYZE")
        con.commit()
    else:
        con = sqlite3.connect(args.db)
        print(f"reusing fixture db {args.db} (pass --rebuild after schema changes)")
    print(f"== storage bench [{args.label}] runs={args.runs} ==")
    table_bytes(con)
    bench(con, args.runs)
    con.close()
    if not args.skip_prune:
        print(f"\nprune probe [{args.label}]:")
        prune_probe(args.db)
    return 0


if __name__ == "__main__":
    sys.exit(main())

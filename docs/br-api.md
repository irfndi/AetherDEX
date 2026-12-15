# BR — API wire-format byte reduction

Measurement script: `apps/api/scripts/measure-bytes.ts` (run with Bun 1.4.4:
`bun apps/api/scripts/measure-bytes.ts`). It serializes fixtures that mirror
today's route output field-for-field (from `src/db/schema.ts` row mappers and
the service types) and reports raw JSON / gzip / brotli byte counts, before
and after the BR changes. Brotli is reported for reference only — the Workers
`CompressionStream` supports gzip/deflate, not brotli (Cloudflare edge may
still transcode at zone level, outside Worker control).

## Endpoint inventory (searched, not assumed)

| Endpoint                        | Fixture                 | Notes                                                                                                                                    |
| ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /pools?limit=50`           | 50 pools                | default limit                                                                                                                            |
| `GET /tokens?limit=100`         | 100 tokens              | default limit                                                                                                                            |
| `GET /users/:address/positions` | 20 positions, 3 pools   | route cap was a hard 100, no pagination params                                                                                           |
| `GET /tp-sl/pools/:poolId`      | 25 orders               | was unbounded (no LIMIT)                                                                                                                 |
| `GET /quote`                    | 1 quote + fee breakdown |                                                                                                                                          |
| `GET /v3/quote`                 | 1 quote + fee breakdown |                                                                                                                                          |
| candlesticks / charts / history | —                       | **no such HTTP endpoint exists** (charts are client-side; trade history is the internal R2 `trades/*.jsonl.gz` archive, already gzipped) |
| `GET /price-guard`              | small single object     | compression/ETag policy only (`no-store`)                                                                                                |

## Findings (before)

1. **No compression middleware** in `apps/api/src/index.ts` — the Worker relied
   on zone-level settings; nothing guaranteed `Content-Encoding`.
2. **No `Cache-Control` or `ETag` anywhere** — every poll of pools/positions/
   orders re-downloaded full bodies, even the 6h-KV-cached token list.
3. **Repeated constant fields per row**: pools repeat `chainId` (×50),
   `isActive:true` (list is pre-filtered active), `hookAddress:null` (45/50);
   tokens repeat `chainId`, `isVerified:true`, `isNative:false`,
   `totalSupply:null`, and `createdAt == updatedAt == <one shared cache stamp>`
   (×100 each); positions repeat the 42-byte `userAddress` plus the full joined
   pool block per position (3 pools → 20 copies); tp-sl orders repeat the
   66-byte `poolId` per order. JSON keys are ~40–50% of a legacy pool/token row.
4. **Constant 145-byte `protocolFee` zero-breakdown** appended to every
   quote/build/tp-sl-create response (`ZERO_PROTOCOL_FEE_BREAKDOWN` — immutable
   on-chain, identical every time).
5. Dates were already epoch-ms numbers (not ISO strings) and uint256 amounts
   are strings out of necessity — nothing to gain by re-encoding those.

## Measured sizes (bytes)

| Endpoint                       | legacy raw | legacy gzip | compact raw | compact gzip | shaping-only | combined (raw → compact+gzip) |
| ------------------------------ | ---------: | ----------: | ----------: | -----------: | -----------: | ----------------------------: |
| `GET /pools?limit=50`          |     25,659 |       4,727 |      15,323 |        4,176 |       −40.3% |                        −83.7% |
| `GET /tokens?limit=100`        |     29,874 |       3,896 |      15,001 |        3,611 |       −49.8% |                        −87.9% |
| `GET /users/:a/positions` (20) |     16,790 |       1,181 |       7,727 |        1,045 |       −54.0% |                        −93.8% |
| `GET /tp-sl/pools/:id` (25)    |     13,196 |       1,013 |       5,588 |          780 |       −57.7% |                        −94.1% |
| `GET /quote`                   |        536 |         334 |         376 |          252 |       −29.9% |                        −53.0% |
| `GET /v3/quote`                |        283 |         211 |         123 |          124 |       −56.5% |                        −56.2% |
| **Totals**                     | **86,338** |  **11,362** |  **44,138** |    **9,988** |   **−48.9%** |                    **−88.4%** |

Reading: shaping alone (raw→raw) is −48.9% aggregate (pools −40.3% is
data-bound: sqrtPriceX96 + addresses are irreducible without dropping data).
Compression alone takes legacy raw → legacy gzip = −86.8%. Combined
−88.4%. ETag revalidation additionally makes unchanged polls cost **0 body
bytes** (304), which the table cannot show.

## Changes

All default representations are unchanged — the `@effect/rpc` contract
(`PoolListResponseSchema`/`TokenListResponseSchema` in `packages/shared`) and
every other endpoint's JSON are byte-identical unless a client opts in.

1. **Compression** (`apps/api/src/index.ts`): hono `compress` middleware
   (gzip, deflate fallback; Workers-safe candidates only), threshold 512.
   Immediate win for existing clients, no contract change.
2. **Cache policy + ETag** (`apps/api/src/middleware/http-cache.ts`): SHA-256
   ETag over the identity body; matching `If-None-Match` → bodyless 304.
   - tokens: `public, max-age=60, s-maxage=3600, stale-while-revalidate=86400`
   - pools list/detail: `public, max-age=0, s-maxage=30/15, stale-while-revalidate=120/60`
   - positions + tp-sl reads: `private, no-cache` + ETag (per-user polling = 304s)
   - quote/v3-quote/price-guard: `no-store`
3. **Compact v1** (opt-in `?compact=1` or `Accept: application/vnd.aetherdex.compact+json`),
   implemented in `apps/api/src/lib/compact.ts`, decoders + tuple layouts in
   `packages/shared/src/compact.ts` (`decodeCompactPoolList` etc.):
   pools/tokens/orders rows become positional tuples with envelope-hoisted
   `chainId` (and token-list `asOf`, by-pool `poolId`); positions keep objects
   but hoist `user`/`chainId` and dedupe the joined pool block into a `pools`
   map; quote/build responses drop the zero `protocolFee` breakdown (absent ⇒
   the immutable zero breakdown). Lossless: route tests compare decoded
   compact output field-for-field against the default representation.
4. **Additive pagination**: `GET /users/:address/positions?limit&offset`
   (defaults preserve the old fixed 100; limit 1–200) and
   `GET /tp-sl/pools/:poolId`, `GET /tp-sl/users/:address` `?limit&offset`
   (defaults preserve old behavior: by-pool unbounded via SQL `LIMIT -1`,
   by-user 100; limit 1–500 when provided).
5. **Pre-existing bug fixed in passing**: `PositionService.listByUser` on main
   filtered on unqualified `is_active` while joining `pools` (which also has
   `is_active`) → SQLite “ambiguous column name” → the positions GET endpoint
   returned 500 unconditionally (verified against base `8b1299f94`). Now
   qualified (`liquidity_positions.is_active`, `…created_at`).

## Verification

- `tsc --noEmit` (apps/api, packages/shared): clean. (apps/web typecheck is
  blocked pre-existing by the missing generated `routeTree.gen.ts` in this
  worktree — unrelated to this change; no errors reference shared exports.)
- `biome check` on all touched files: clean.
- `vitest run` in apps/api: **54 files / 403 tests pass**, including new
  `test/compact.test.ts` (shaper↔shared-decoder round-trips),
  `test/compact-routes.test.ts` (compact routes decode to default bodies;
  pagination), `test/http-cache.test.ts` (gzip, ETag/304, policies), and
  compact cases added to `test/pools.test.ts` / `test/tokens.test.ts`.
- `vitest run` in packages/shared: 2 files / 14 tests pass (incl.
  `src/__tests__/compact.test.ts`).

## Follow-ups (out of scope here)

- Web client adoption of `?compact=1` + shared decoders (separate scope).
- Brotli: not available to Workers via `CompressionStream`; revisit if the
  runtime adds it.

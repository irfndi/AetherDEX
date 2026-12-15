# Test audit — low-value test deletion

Scope: `apps/web/test`, `apps/api/test`, `packages/shared/src/__tests__` only.
No `src` files touched, no contract tests touched, no new tests added.
Base: `main` @ `8b1299f94`. Deletion only — every removed case is listed below
with the reason it could not name a specific bug, or was a duplicate path of a
kept case. Money/auth/quote paths were kept wherever a case was arguably
load-bearing; unsure cases stay and are justified in the inventory.

## Baseline (recorded before any deletion)

Exact commands run (deps installed first with
`PATH=/Users/irfandi/.bun/bin:/opt/homebrew/bin:/usr/bin:/bin bun install` —
1083 packages, 697.57s; the vite-plus `bun` shim on the default PATH rejects
`packageManager: bun@canary`, so the real bun 1.4.4 binary was used):

| Suite     | Command (workdir)                                        | Files     | Tests      | Vitest duration                          |
| --------- | -------------------------------------------------------- | --------- | ---------- | ---------------------------------------- |
| web       | `../../node_modules/.bin/vitest run` (`apps/web`)        | 33 passed | 298 passed | 16.35s                                   |
| api       | `../../node_modules/.bin/vitest run` (`apps/api`)        | 51 passed | 381 passed | 176.27s                                  |
| shared    | `../../node_modules/.bin/vitest run` (`packages/shared`) | 1 passed  | 6 passed   | 2.45s                                    |
| **Total** |                                                          | **85**    | **685**    | **195.07s** (sum of per-suite durations) |

All green at baseline (exit 0 each). Playwright e2e under `apps/web/test/e2e`
is excluded from the web vitest project (`test/e2e/**`), so e2e deletions
below (9 Playwright tests) are not in these counts.

## After deletion

Same commands, exit 0 each:

| Suite     | Files     | Tests      | Vitest duration | Delta                                    |
| --------- | --------- | ---------- | --------------- | ---------------------------------------- |
| web       | 30 passed | 214 passed | 12.41s          | −3 files, −84 tests, −3.94s              |
| api       | 50 passed | 355 passed | 139.89s         | −1 file, −26 tests, −36.38s              |
| shared    | 1 passed  | 6 passed   | 1.24s           | ±0, −1.21s                               |
| **Total** | **81**    | **575**    | **153.54s**     | **−4 files, −110 tests, −41.53s (−21%)** |

Caveat on runtime: api duration is dominated by workerd import/transform and
other agents were running installs/tests on the same machine during both
runs, so treat the api delta as indicative, not a precise benchmark. Test
counts are exact.

Verification runs (all after deletion, exit 0):

- `apps/web`: `./node_modules/.bin/tsr generate && ../../node_modules/.bin/tsc --noEmit`
  (routeTree.gen.ts is gitignored; without generation pre-existing src route
  errors appear — none were test-file errors)
- `apps/api`: `../../node_modules/.bin/tsc --noEmit -p tsconfig.json`
- `packages/shared`: `../../node_modules/.bin/tsc --noEmit -p tsconfig.json`
- `biome check <changed files>` — clean (after `biome check --write` removed
  blank lines left by block deletion)

## Deleted whole files (5 vitest files + 1 Playwright spec)

- `apps/web/test/index.test.ts` (2) — asserted `describe`/`it` are functions
  and `window` exists. Tests the test runner, catches no product bug.
- `apps/web/test/package-scripts.test.ts` (2) — asserted package.json script
  strings match `/^biome check/` and end with `.`. Golden copy of config;
  a broken script fails by being run in CI, not by regex on its text.
- `apps/web/test/components/format.test.tsx` (10 runtime cases) — every case
  duplicates a kept dedicated file through a more indirect path: PriceTicker
  price/volume formatting (`PriceTicker.test.tsx`), PoolStats empty state and
  `$M` formatting (`PoolStats.test.tsx`, `phase1-components.test.tsx` kept
  cases removed there too), Address length clamping (`components.test.tsx`),
  RangeSelector inverted props (`RangeSelector.test.tsx`).
- `apps/web/test/e2e/visual.spec.ts` (3 Playwright) — counted
  `.animate-float`/`.glow-pulse` elements being zero (class-name check) and
  re-asserted the default theme already covered by `ThemeToggle.test.tsx`.
- `apps/api/test/monitoring/alerts.test.ts` (4) — asserted constants in the
  same file they were read from: rules exist, thresholds positive, severity ∈
  {warn, critical}, and a runtime restatement of a type equality that `tsc`
  already enforces (`AlertSeverity` is derived from `ALERT_RULES` in src).
  `ALERT_RULES` has no consumer in `src` other than its own definition, so no
  runtime behavior was being guarded.

## Deleted cases inside kept files

Categories: **class/copy** = only asserted a class name, exact style string,
or literal UI copy; **duplicate** = same behavior kept in the named file;
**trivial** = restated a constant / identity / direct passthrough.

### apps/web

- `components/ui.test.tsx` (27) — class/copy: Button children text, variant/
  size/fullWidth/default classes, loading-spinner class (kept case covers
  disabled+aria-busy), className composition, plain onClick-called;
  all Card/CardBody/CardTitle/CardActions cases (border/compact/base-class
  strings, children rendering); Input renders-element, no-label-when-absent,
  className merge; Stat label/value/desc rendering, trend-up/down color
  classes, no-desc/no-trend-class negatives. Kept: loading double-submit
  guard, disabled, `type=button` default (accidental form submit), Input
  id stability/uniqueness/association/aria, Stat accessible name + sr trend.
- `components/components.test.tsx` (11) — class/copy: Address custom
  className, mono-font class; TokenChip custom className, no-remove-button
  negative, `ipfs://` scheme (same https-only branch as kept `http://` case).
  Duplicate: entire DexScreenerChart describe (6) — ethereum/base/sepolia
  URLs, unsupported chain, invalid address, className all covered by
  `DexScreenerChart.test.tsx` with exact-URL assertions.
- `components/phase1-components.test.tsx` (5) — duplicate: PoolStats
  highest-liquidity selection (`PoolStats.test.tsx` with chain mapping) and
  API-failure unavailable state (same path as kept `pairs: null` case);
  PriceTicker connected rendering + format strings, connection-failure and
  other-token cases (all in `PriceTicker.test.tsx` via a real socket mock).
  Kept: RangeSelector spacing snap on drag and missing-depth/min-width.
- `components/DexScreenerChart.test.tsx` (1) — className merge + rest-prop
  passthrough (class-name check).
- `components/ThemeToggle.test.tsx` (4) — button renders (other cases click
  it), sun/moon icon copy (2), empty-stored-value fallback (same allowlist
  branch as kept invalid-value case).
- `components/TokenSearch.test.tsx` (3) — default/custom placeholder copy,
  “Select token” button copy when unselected.
- `components/PoolStats.test.tsx` (2) — loading copy; empty-list case
  (duplicate path of kept `pairs: null` unavailable case).
- `components/PriceTicker.test.tsx` (4) — golden formatter output: zero as
  `$0.00`, common ranges, signed percent, volume magnitudes. Kept the
  regression cases: sub-cent significant digits, non-finite/negative
  placeholders.
- `components/RangeSelector.test.tsx` (2) — bar-height style percentages and
  overlay `inset-x-2` class/margin styles (visual golden values).
- `components/WalletConnect.test.tsx` (1) — address/network-list rendering
  (same nodes asserted by the kept chain-switching case).
- `wagmi.test.tsx` (1) — query-client constant values (staleTime/refetch)
  restated as a test; kept missing-project-id crash fallback and AppKit init.
- `routes/playground.test.tsx` (1) — row/badge rendering (range-status
  flagging already asserted in `lib/playground.test.ts`); kept fee-column
  conditional + out-of-range `$0` fees.
- `routes/pools-new.test.tsx` (8 of 9) — duplicate of
  `routes/pools.new.test.ts` (same validator, weaker assertions). Kept its
  one unique case: decimal price converting above uint160.
- `e2e/navigation.spec.ts` (3 Playwright) — theme toggle (covered by
  `ThemeToggle.test.tsx` unit), pools heading/sort/filter copy, portfolio
  connect-wallet copy. Kept: home redirect, navbar navigation.
- `e2e/swap.spec.ts` (3 Playwright) — heading/token-selector rendering,
  connect-wallet visibility (covered by `WalletConnect.test.tsx`), slippage
  option copy. Kept: amount input strips non-numeric characters.

### apps/api

- `protocol-fee.test.ts` (10) — duplicate: entire deposit-estimate route
  describe (9) re-tested the same endpoint as `liquidity.test.ts`, which also
  owns the unique uint256-digit guards; plus fee-rate constants restated
  (10 bps / 0.1 / “0.1%”), already implied by every kept fee-math case.
- `route-validation.test.ts` (5) — duplicate: v3-quote missing/invalid/
  slippage (owned by `v3-quote.test.ts`), invalid pool id (owned by
  `pools.test.ts` against a real DB), invalid token address (owned by
  `tokens.test.ts`). Kept unique: chain-id/pagination parsing, price-guard
  incomplete/unsorted/tolerance, swap missing-params/invalid recipient.
- `route-param-validation.test.ts` (4) — duplicate: pools sortBy/
  sortDirection unknown + valid-sort acceptance (owned by `pools.test.ts`
  asserting real 200s, not “not 400”); missing-CHAIN_ID 500 (same
  parse-failure branch as kept invalid-chain-id and pool-route cases).
- `pools.test.ts` (1) — exact-lowercase-id 200 (duplicate path of kept
  mixed-case → lowercase resolution, which is strictly stronger).
- `layers/WorkerEnv.test.ts` (2) — service-key string golden (“@aetherdex/
  WorkerEnv”) and second-env-instance identity (same provide-path as kept
  exact-instance case; every service test exercises the layer integratively).

## Remaining inventory — specific bug each remaining file/test catches

Harness files with no tests (kept, not counted): `apps/web/test/setup.ts`,
`apps/web/test/e2e/fixtures.ts`, `apps/web/test/e2e/global-setup.ts`,
`apps/api/test/setup.ts`, `apps/api/test/shims/ethers-worker-shim.ts`,
`apps/api/test/types/sql-raw.d.ts`.

### apps/web (30 vitest files, 214 tests, plus the 3 remaining Playwright specs)

- `components/DexScreenerChart.test.tsx` — embed URL built for wrong chain/
  theme; unknown chainId silently falling back to ethereum; token address
  with `?embed=0…` injection rendering an attacker-controlled iframe;
  missing iframe a11y title.
- `components/PoolStats.test.tsx` — `pairs: null` crashing instead of
  unavailable state; highest-liquidity pair not selected on the mapped
  chain; unmapped chainId silently filtered to ethereum; invalid token
  address fired at the network with injection characters; react-query abort
  signal not forwarded to fetch.
- `components/PriceTicker.test.tsx` — tiny nonzero price rendered `$0.00`;
  NaN/Infinity price or percent rendered as `$NaN` instead of placeholder;
  negative volume rendered as a real volume; malformed WS frames (NaN price,
  missing tokenAddress) crashing the ticker; previous token’s price shown
  after tokenAddress changes; other-token envelope rendered; null
  change24h/volume24h crashing; socket error before data not showing
  connection-failed.
- `components/RangeSelector.test.tsx` — tick window mis-centered for negative
  current tick (range selected around wrong price); inverted props producing
  lower > upper; handles crossing so lower > upper−spacing (invalid LP
  range minted).
- `components/ThemeToggle.test.tsx` — toggle not flipping `data-theme`;
  stored theme not read/persisted; invalid stored theme applied verbatim;
  localStorage read/write throwing crashing render or toggle.
- `components/TokenSearch.test.tsx` — default list not loading; symbol/name
  filtering broken; click selecting wrong token object; pasted address not
  resolving via single-token endpoint; dropdown not closing on outside
  click; stale in-flight response overwriting a newer query (wrong token
  picked); untrusted logo host rendered / trusted host dropped; untrimmed
  query searched verbatim; failed fetch leaving spinner or stale results;
  response landing after input cleared resurrecting results; retry-on-reopen
  after failure not happening.
- `components/WalletConnect.test.tsx` — Connect button not opening AppKit;
  active chain clickable (accidental same-chain switch call); switch failure
  invisible; pending switch not shown (double-switch); disconnect unwired.
- `components/components.test.tsx` — Address truncation corrupting the shown
  address or dropping the full-address `title`; short/empty address crashing;
  custom length ignored; degenerate length (0/−1/fractional) expanding output
  beyond the input; TokenChip rendering `http://` logo, leaking referrer,
  showing broken-image instead of monogram on load error, remove button
  not calling onRemove.
- `components/phase1-components.test.tsx` — handle drag reporting
  off-spacing ticks (83→ must snap to 80, upper 127→130) so a mint would
  revert; zero tickSpacing (missing depth) breaking minimum range width.
- `components/ui.test.tsx` — loading Button firing onClick (double submit of
  a swap/deposit), not disabled, or missing aria-busy; disabled prop ignored;
  Button defaulting to `type=submit` inside forms; Input label not associated
  with the control, error text/aria-invalid/aria-describedby missing,
  generated id changing across renders or colliding between inputs, explicit
  id dropped, native `type`/`onChange` swallowed; Stat trend conveyed by
  color only (no sr-only text) or label/value not grouped accessibly.
- `e2e/navigation.spec.ts` — `/` not redirecting to `/swap`; navbar links
  routing to wrong pages.
- `e2e/responsive.spec.ts` — horizontal overflow at 375px viewport on
  /swap, /pools, /pools/new, /positions, /portfolio.
- `e2e/swap.spec.ts` — amount input accepting/passing non-numeric characters
  into a swap amount.
- `hooks/useSiweAuth.test.ts` — session token not stored with expiry (never
  expires client-side); logout not sent with a still-valid token (server
  session left alive); expired token treated as authenticated.
- `hooks/useWebSocket.test.ts` — wrong initial state; isConnected not
  flipping on open; onOpen never called; WebSocket constructor throwing
  leaving hook crashed instead of error state; socket not closed on unmount
  (leaked reconnect loop); custom reconnect settings ignored; reconnect
  continuing after attempts exhausted; socket superseded by URL change still
  reconnecting (stale feed writes); backoff not capped/exponential;
  reconnectCount not reset after successful reconnect (premature give-up);
  non-JSON frame clobbering last good message; socket errors swallowed
  instead of error state + onError.
- `lib/address.test.ts` — malformed/short/random address accepted as valid
  (funds addressed to a wrong token); shortenAddress corrupting or
  expanding; normalizeAddress returning non-checksummed form for a valid
  address or mutating an invalid one.
- `lib/api.test.ts` — non-OK HTTP resolved as success by listPools/
  fetchTokens (error page parsed as data), status lost.
- `lib/liquidity.test.ts` — misaligned range, out-of-bounds amounts/
  slippage/deadline building a typed deposit request; invalid tick spacing
  accepted; request built with an invented router address; request built
  for invalid input instead of null.
- `lib/playground.test.ts` — inverted/NaN/zero ranges accepted; allocation
  discontinuous at range bounds or single-sided on the wrong side of the
  range; basket valuation ignoring amount0×price; fees accruing out of range;
  invalid budget/range/fee accepted or error attached to wrong field;
  tick-0 sqrtPriceX96 not deriving price 1.0.
- `lib/pools-resolver.test.ts` — resolver bypassing the shared response
  schema (malformed payload rendered as pools); TanStack queryFn not used;
  abort signal not forwarded / aborted query resolving as success;
  sortBy/filterToken params dropped; query key omitting filters (wrong
  filtered results served from cache).
- `lib/protected-submission.test.ts` — signed transaction submitted to a
  non-HTTPS endpoint; stalled private RPC hanging without timeout; 200 with
  non-JSON body treated as a tx hash; submission not going through
  eth_sendRawTransaction.
- `lib/protocol-fee.test.ts` — fee constants drifting from the on-chain
  10 bps; fee rounding up instead of flooring like the router (overcharge
  vs `AetherRouter`); precision loss beyond Number.MAX_SAFE_INTEGER;
  negative/non-finite amounts accepted; float dust shown as a real fee;
  display formatting dropping sub-unit dust or rendering zero wrong;
  sub-cent USD estimates shown as $0; deposit-estimate POST with wrong
  amounts, token key sent for unnamed amounts, non-2xx swallowed, malformed
  payload trusted.
- `lib/rebalance.test.ts` — intent inventing a position key; misaligned
  range/tick-spacing/slippage/deadline building an intent; intent carrying
  calldata or a success flag; invalid range still building an intent.
- `lib/v3-liquidity.test.ts` — ticks not snapped to pool spacing; mint and
  pool-init calldata built with wrong amounts/args; exit+remint rebalance
  plan in wrong order; single-sided zap+mint built outside the private
  batch gate (public-mempool exposure); atomic executor calldata with wrong
  pool orientation/guards; non-positive deadline accepted by any builder;
  zap calldata not matching the executor signature.
- `lib/v4-liquidity.test.ts` — single-sided router calldata allowing the
  quote leg to spend more than deposited; encoded calldata decoding back to
  different args; findV4SwapAmount split wrong at parity, not swapping
  nearly all input when only the output token is needed, splitting an
  unsplittable tiny deposit instead of rejecting, unbounded split for very
  large deposits.
- `routes/playground.test.tsx` — fee column rendered while fees are disabled;
  out-of-range scenario rows showing nonzero fees in the UI.
- `routes/pools-new.test.tsx` — decimal price whose converted sqrtPriceX96
  exceeds uint160 passing validation (factory revert / wrong pool).
- `routes/pools.new.test.ts` — identical/unsorted tokens creating an
  inverted pool; invalid address accepted; fee above MAX_V4_FEE or
  zero/non-numeric; tick spacing above MAX_V4_TICK_SPACING; sqrtPriceX96
  above uint160 or non-integer; price encoding to zero sqrtPriceX96;
  non-positive price; past or exactly-now deadline accepted; price-kind
  intent encoding wrong sqrtPrice (≠2^96 at price 1) or deadline; sqrt-kind
  price mutated instead of passed through.
- `routes/pools.test.tsx` — pending rendered as empty or error; failure
  rendered as empty (outage hidden as “no pools”); Retry button not calling
  onRetry; empty shown when data failed vs loaded-empty; loaded pools not
  rendering cards or with wrong fee/TVL formatting.
- `routes/portfolio.test.tsx` — fallback amount invented where the API
  reported none; disconnected/error states not prioritized over
  empty/ready; PnL displayed with an invented cost basis.
- `routes/positions-selection.test.ts` — requested index missed when present;
  fallback selecting nothing/wrong position when the requested index is gone.
- `routes/swap.test.ts` — expired quote treated as valid (execution at a
  stale price); quote expiring exactly at the deadline instant treated as
  valid; bigint amount formatting rounding/truncating wrong, whole amounts
  losing the two-decimal floor, fractions beyond six digits, zero-decimal
  tokens formatted with decimals.
- `wagmi.test.tsx` — missing VITE_REOWN_PROJECT_ID throwing instead of an
  alert fallback (blank app in misconfigured deploys); AppKit not initialized
  with the configured projectId or provider tree not mounting children.

### apps/api (50 files, 355 tests)

- `auth-flow.test.ts` — signed SIWE message not establishing a session
  readable via /me; replayed nonce accepted (single-use violated);
  signature from a different wallet accepted; nonce-DO failure mapped to
  401 instead of 500 (auth outage hidden as bad credentials); malformed
  JSON not 400; expired session not rejected/KV key not removed; malformed
  session payload crashing instead of 401; logout not deleting the session.
- `auth-nonce-route.test.ts` — POST nonce not issued through the DO
  authority (second nonce source reopens replay).
- `auth-siwe.test.ts` — SIWE message for another domain/chain, with stale
  issued-at, or for an unexpected URI accepted before signature check
  (cross-app/cross-chain replay).
- `circuit-breaker.test.ts` — failures not opening the circuit at threshold;
  open circuit not fast-rejecting 503+Retry-After; half-open success not
  closing/resetting; half-open failure not re-opening; thrown handler errors
  escaping the standard 500 shape; high-value weighting ignored; missing
  CACHE binding crashing instead of failing open; more than one concurrent
  half-open trial admitted (thundering herd); requests admitted while a
  trial is in flight.
- `db-queries.test.ts` — upsertUser not persisting the returned nonce
  (replay on second login); indexer cursor regressing on out-of-order
  writes (re-indexing/gaps); duplicate (chain_id, tx_hash) insert not a
  no-op (double-counted tx); updateLiquidityPosition silent null on a miss
  (lost write reported as success); hit not returning the id; 0/1 flags or
  unknown protocol mapped non-deterministically.
- `index.test.ts` — /health reporting ok with a dead dependency probe;
  degraded not 503; localhost CORS allowed in production (origin bypass);
  orderbook upgrade routing by non-lowercased pool id (split books);
  invalid pool id reaching storage instead of 400; unknown route not
  returning the JSON 404 shape.
- `indexer-persistence.test.ts` — Initialize/Swap/ModifyLiquidity mis-decoded
  or not persisted idempotently; v3 position events persisted twice across
  overlapping batches; cursor starting at wrong block (missed events) in
  genesis/head−10000/persisted precedence; fromBlock > head not
  short-circuiting; swap persisted despite missing pool (unlinkable record,
  cursor advanced past it); amount0 sign mapped to wrong token sides
  (inverted swap direction/PnL); block timestamps fetched sequentially
  (indexer lag).
- `keeper-signer.test.ts` — unsafe defaults when unconfigured (live
  submission instead of evaluation-only); malformed private key accepted;
  non-HTTPS relay URL accepted (signed tx in cleartext); public submission
  enabled without explicit opt-in; gas floor/ceiling misparsed (keeper
  stuck or drained); invalid TPSL address accepted; chainId parsed with
  trailing garbage (signing for the wrong chain); order authorization
  accepting non-pending, expired, wrong-chain, or over-cap orders (keeper
  executing unauthorized TP/SL = fund loss); recenter authorized for
  inactive policies; channel selection submitting without key/RPC/chainId;
  relay POST not signing locally or not sending raw tx; relay rejection
  misclassified retryable/deterministic; relay response without valid hash
  accepted; reverted tx treated as confirmed; submission below funding
  floor or above gas ceiling not blocked; chain-mismatch RPC write;
  RPC failure not wrapped transient; concurrent submissions colliding on
  nonce; executeOrder calldata wrong selector/args; negative order id
  encoded; raw tx signed without EIP-155 chainId (cross-chain replay);
  accepted nonce lost across signer instances (stuck queue).
- `keeper-tpsl-evaluate.test.ts` — dual-trigger breach not submitting
  executeOrder or not recording tx hash; evaluation-only mode submitting
  live; deterministic guard failure retrying the queue message forever
  (poison pill); transient RPC failure dropping the message; missing TPSL
  address submitting anyway; wrong-chain order executed; expired order
  executed instead of marked.
- `layers/WorkerEnv.test.ts` — makeWorkerEnvLayer providing a different env
  instance than the one given (services reading wrong bindings).
- `liquidity.test.ts` — deposit-estimate computing other than 10 bps on
  gross; multi-input single-sided zap accepted; empty/oversized amounts
  accepted; malformed grossAmount parsed; >78-digit or above-uint256-max
  amounts accepted (overflow/CPU amplification); exact uint256 max rejected;
  malformed token address accepted; default mode/token-less form broken;
  non-JSON/non-object body accepted; unknown mode accepted.
- `mev-protection.test.ts` — slippage above the 500 bps cap accepted
  (sandwich loss); custom ceiling ignored; private mode claimed without
  relay URL or signing key (false MEV protection); protection-off still
  enforcing; high-value threshold not flagged; invalid JSON body crashing
  the middleware instead of passing through.
- `order-book-do.test.ts` — broadcast lost after DO eviction/hibernation;
  fan-out missing a surviving socket; subscriber counts wrong after
  eviction; malformed frame error leaking exception details to clients.
- `phase3-indexer-ops.test.ts` — cron indexing when INDEXER_ENABLED is not
  true; indexing with no source configured; backfill touching the global
  cursor (skipping the live range); disabled backfill retrying instead of
  acking; malformed range infinite-retrying instead of acking.
- `pools.test.ts` — unknown sortBy/sortDirection cast instead of 400;
  valid sorts rejected; malformed poolId reaching storage; unknown pool not
  404; mixed-case poolId not resolving to the stored lowercase pool; DB
  failure leaking D1 internals in a 500.
- `positions-reconcile.test.ts` — reconcile reading chain state without a
  session, with an expired session, or with another chain’s session;
  uint256-overflow tokenId accepted at the HTTP boundary; authenticated
  request not reaching the deployment-configuration guard; position
  creation not routed through the authenticated endpoint.
- `positions-route-validation.test.ts` — session-less position creation;
  malformed poolId, fractional/out-of-range ticks, inverted range,
  non-numeric liquidity, unknown protocol, or malformed tokenId stored as a
  position; well-formed position rejected.
- `price-guard.test.ts` — deviation math wrong (guard passes a manipulated
  opening price); malformed or non-positive/non-finite price accepted;
  within-deviation guard not 200 / beyond-threshold not 422; price-service
  failure leaking internal error text instead of generic 503.
- `protocol-fee.test.ts` — bigint fee other than 10 bps on gross; sub-bps
  dust rounded up instead of flooring like the router; precision loss at
  uint128 scale; negative amount producing a negative fee; number-path fee
  diverging from bigint math or not flooring; non-finite number accepted;
  zero-fee breakdown not the frozen shared object/shape; per-token breakdown
  lines with wrong gross/fee/net strings; charged breakdown with missing
  inputs not empty.
- `rate-limit.test.ts` — limit not enforced under quota; missing
  limit/remaining headers; no 429+Retry-After shape at the limit; window
  not resetting; callers behind a proxy bucketed together (CF-Connecting-IP
  / XFF first hop ignored); authenticated wallet not preferred over IP;
  missing CACHE or KV errors crashing instead of failing open; atomic DO
  counter losing updates under concurrency; limiter covering /health or
  public GETs (self-DoS) or not covering POST /build.
- `route-param-validation.test.ts` — non-numeric/negative/unbounded quote
  slippage accepted (sandwich exposure); in-range slippage rejected;
  malformed filterToken reaching the query; valid filterToken rejected;
  non-boolean `verified` accepted; verified=true rejected; token-list
  failure leaking a non-generic 500 body; TP/SL order id with trailing
  garbage or beyond MAX_SAFE_INTEGER parsed (wrong order targeted);
  digit id not failing on chain config; non-numeric CHAIN_ID on pool
  routes falling back instead of 500.
- `route-validation.test.ts` — `parseChainId("1-prod")`/`"0"` accepted and
  `parseNonNegativeInteger("-1")`/`"10-preview"` accepted (wrong-chain or
  pagination confusion); incomplete price-guard request accepted; unsorted
  token pair accepted (inverted price); tolerance above 2000 bps accepted;
  incomplete swap quote accepted; swap build accepting an invalid recipient
  (funds to a wrong address).
- `safety-config.test.ts` — non-HTTPS private relay URL accepted (signed
  tx leak); garbage mode disabling MEV protection instead of the safe
  default; garbage slippage ceiling disabling the cap.
- `services/chain-state-reader.test.ts` — mock reader resolving state for
  the wrong pool; unknown pool not failing `pool_not_initialized`;
  unconfigured reader returning fabricated state instead of `not_configured`;
  StateView client on the wrong chain used for reads; reads not pinned to
  one captured block (tick and sqrtPrice from different blocks → inconsistent
  quote); tick-scan fan-out unbounded (RPC rate-limit blowup).
- `services/indexer-events.test.ts` — Initialize/Swap/ModifyLiquidity fields
  mis-decoded; signed delta amounts losing sign; negative liquidityDelta
  flipped; unknown event signature not returning null (garbage persisted);
  incomplete viem log normalized instead of rejected.
- `services/keeper.service.test.ts` — tick reporting stub
  ordersTriggered/rebalancesQueued zeros instead of checked counts (silent
  no-op keeper disguised as healthy).
- `services/kv.test.ts` — corrupt KV price/session payload throwing instead
  of returning none (one bad key 500s reads); well-formed entry mis-parsed.
- `services/position.service.test.ts` — INSERT with no returned id masked as
  id 0 (position pointing at row 0); row without id column accepted; D1 rows
  mapped to wrong LiquidityPosition fields; SQL throw surfacing untyped
  instead of PositionListError; reconcileV4Position writing chain-derived
  state for another owner’s position, returning an id when nothing was
  written, or null when a row was written.
- `services/price.service.test.ts` — epoch-ms updatedAt multiplied by 1000
  again (price appearing 1000× in the future/stale); epoch-seconds not
  converted to ms.
- `services/quote-engine.test.ts` — single-tick quote off by fee or factor;
  cross-tick quote not applying liquidityNet (constant-product approximation
  — the G2 bug class); fee not applied per segment across crossings;
  non-positive amountIn accepted; pool with no in-range liquidity quoted.
- `services/r2.test.ts` — sequential appends to the same period overwriting
  each other; concurrent appends losing a batch in the read-modify-write
  race (lost trade-history archive).
- `services/storage-errors.test.ts` — D1 rejection on a valid pool/token id
  returned as null (outage shown as not-found) instead of typed
  PoolReadError/TokenReadError; D1 rejection on listTokens returned as []
  instead of TokenListError; genuine no-row still erroring instead of null.
- `services/swap.service.test.ts` — unknown pool surfacing as a defect
  instead of typed SwapQuoteError; expired quote accepted for calldata;
  past-deadline quote accepted.
- `services/token-list.test.ts` — schema-invalid list accepted; entries for
  the wrong chainId kept; bad-checksum address kept (wrong token address);
  invalid decimals/missing fields kept; D1 fallback serving non-canonical
  (`source != canonical`) or user-curated tokens as canonical; getToken
  missing a canonical token beyond the 500-row cap; KV cache not serving
  repeat reads (refetch every request); per-request fabricated timestamps;
  search not filtering by symbol/name/address; non-finite limit slicing to
  empty; fetch failure with empty caches resolving instead of failing.
- `services/token.service.test.ts` — address lookup case-sensitive (misses
  a listed token); lookup not scoped to the configured chain; negative/NaN
  limit unbounded or 500 instead of clamped to 100; D1 write failure
  resolving undefined instead of TokenWriteError; is_native correction not
  persisted by upsertToken’s ON CONFLICT clause.
- `services/tp-sl.service.test.ts` — cancelling a non-pending existing order
  succeeding instead of OrderStateConflictError; cancelling a missing order
  not OrderNotFoundError; executeOrder retry with same txHash not idempotent;
  retry with a different txHash overwriting the original; retry duplicating
  keeper records (double-execution accounting).
- `services/v3-liquidity-events.test.ts` — position-manager liquidity,
  pool mint, and canonical-manager Collect logs mis-parsed (wrong tokenId/
  amounts); events from unrelated addresses accepted.
- `services/v3-position-reducer.test.ts` — transfer/liquidity/fee events
  reconciled out of chain order; underflowed (negative-liquidity) state
  published instead of rejected.
- `services/verification.service.test.ts` — unwired TWAP returning
  `isTriggered: false` (keeper silently treating “cannot verify” as
  “condition false” forever) instead of failing `twap_unavailable`.
- `siwe-nonce-do.test.ts` — nonce consumed twice under concurrent requests
  (replay); expired nonce accepted; unconsumed nonce not removed by the
  expiry alarm (replay window/storage leak); issue racing consume losing a
  legitimately issued nonce.
- `swap-record.test.ts` — session-less swap recording; malformed txHash,
  non-integer blockNumber, non-positive blockTimestamp, malformed poolId/
  token address, non-numeric amountIn, or negative amountUsd persisted
  (poisoned PnL/history); unverified record persisted when RPC is
  unconfigured (fabricated swap history).
- `tokens.test.ts` — malformed token address not 400; lowercase and
  non-checksummed mixed-case forms not normalized to the canonical listed
  token; checksum-valid but unlisted address returning a token; token-list
  fetch failure leaking internals instead of generic 500.
- `v3-indexer-cursor.test.ts` — cursor starting before the deployment block
  or uncapped range size; persisted cursor ignored; range scheduled beyond
  chain head; confirmation window indexed (reorged events committed);
  RPC on a different chain accepted (wrong-chain indexing).
- `v3-quote.test.ts` — missing/malformed params accepted; non-positive
  amount accepted; non-canonical fee tier accepted (wrong pool class);
  amountIn longer than uint256 accepted (CPU amplification); slippage
  outside 0–5% accepted; unconfigured v3 service not 503; no_pool not 404
  or leaking a client-unsafe message; rpc_error leaking upstream error text
  instead of generic 503; minAmountOut slippage math wrong (execution
  below the user’s floor); identical repeat request re-hitting RPC instead
  of the in-memory cache.
- `volume-alert-hub-do.test.ts` — pool alert lost after DO eviction;
  alert delivered to wrong-pool sockets or withheld from matching/global
  listeners after eviction.
- `volume-alerts.test.ts` — below-threshold or out-of-window pool alerted;
  alerts scoped to the wrong chain; config defaulting to a fallback chain
  instead of null (wrong-chain alert spam); invalid knobs not falling back
  per-field; cooldown suppressing other pools or not suppressing the same
  pool; tick broadcasting/notifying with no spikes; Telegram send ticking
  on unconfigured credentials or throwing on delivery failure; mixed-case
  pool id splitting subscribers; invalid pool id upgrading; ping not
  answered with pong; subscriber stats wrong.
- `websocket-hub-do.test.ts` — knownTokens lost across eviction
  (subscriptions silently reset); persisted registry unreadable after
  eviction; price fanned out to sockets not watching that token (wrong
  token’s price on screen); malformed frame error leaking exception details.
- `workers/cron-handler.test.ts` — keeper tick not enqueuing pending orders
  or not expiring overdue ones; auto-recenter not enqueued for active
  policies; invalid CHAIN_ID silently falling back to chain 1 (wrong-chain
  keeper actions); poolSpot not written for priced pools, corrupt KV
  payload aborting refresh for all pools, or pool with a pending order
  outside the top-50 by TVL missed (TP/SL blind to that pool); price
  refresh enqueuing tokens for the wrong chain.
- `workers/queue-handler.test.ts` — CoinGecko platform hardcoded to
  ethereum for an L2 token (wrong price stored/broadcast); chain with no
  CoinGecko platform returning a fabricated price instead of failing
  closed at 0; hanging upstream fetch not aborted within the bound; prices
  stored under non-chain-scoped KV keys (cross-chain price collision) or
  valid prices not broadcast; one token’s fetch failure aborting the batch;
  TP/SL trigger evaluation across the four branch combinations.
- `ws-routing.test.ts` — price/orderbook upgrades not returning 101; hub
  not answering subscribe+ping; producer price fan-out payload shape the
  client drops; mixed-case pool id creating two order books/snapshot keys;
  initial orderbook snapshot not sent on connect; invalid pool id
  upgrading instead of 400.

### packages/shared (1 file, 6 tests)

- `src/__tests__/contract.test.ts` — Pool/Token schema encode→decode
  asymmetry; fractional fee/currentTick/decimals/chainId accepted (invalid
  pool arithmetic downstream); missing field or non-string (bigint)
  sqrtPriceX96 accepted; ListPools success schema changed to a bare array
  (client decode break against the wrapper response); payload limit dropped
  in RpcGroup round-trip.

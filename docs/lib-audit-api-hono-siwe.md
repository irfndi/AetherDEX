# LIB Audit — API deps: Hono, SIWE/auth, Cloudflare platform (apps/api)

- Base: `main@8b1299f94` · Branch: `t3/audit-api-hono-siwe-deps` · Date: 2026-12-13
- Ownership split: a sibling agent owns **all** `package.json` / `bun.lock` edits. This PR changes **no
  manifest and no code** — it is the audit for the API's Hono + SIWE/auth + Cloudflare-platform deps.
  Every change the deps/code owner must apply is a numbered action in §4. Sibling audits own: Effect
  version skew (`effect`, `@effect/sql-d1`), Uniswap SDKs/`jsbi` major/`ethers` shim fate, wagmi/viem
  client skew, web UI libs, dev toolchain (Vitest 5, Biome, TS). Cross-refs are marked as such.
- "Latest" = npm registry `latest` dist-tag queried 2026-12-13 (`hono` also has a `latest-4` dist-tag).
  Breaking-change notes were checked against current docs via Context7: Hono v5 migration guide and
  secure-headers docs (`/honojs/website`), SIWE `verify()`/`createViemConfig` (`/signinwithethereum/siwe`),
  and the Workers SDK vitest-plugin guide + wrangler changelog (`/cloudflare/workers-sdk`).
  Peer ranges and deprecation flags are quoted from registry metadata.

## 1. Usage inventory (what actually loads each dep)

| Dep | Loaded by | Evidence |
| --- | --- | --- |
| `hono` (runtime) | `Hono` class in entry + 9 route modules; subpaths `hono/cors`, `hono/logger` in entry only; type-only `Context`/`Next` in auth + 3 middleware files | `apps/api/src/index.ts:8-10`, `src/routes/{liquidity,swap,price-guard,tp-sl,tokens,v3-quote,positions,pools}.ts`, `src/auth/routes.ts:2`; tests use `new Hono()` + `app.request` (`test/index.test.ts`, `rate-limit.test.ts`, `circuit-breaker.test.ts`, `mev-protection.test.ts`) |
| `hono/logger` | mounted at `app.use("*", logger())`, then a custom structured JSON logger is mounted right after — two request loggers run per request | `src/index.ts:89` vs `:112-138` |
| `hono/secure-headers` | **nothing** — no import anywhere in `apps/api` | grep `secureHeaders`: zero hits in src/test |
| `@hono/*` packages | **none installed** (no `@hono/*` in any manifest or lockfile) | registry also 404s for `@hono/effect` (see finding 4) |
| hand-written middleware (no pkg) | rate-limit (KV/DO-counter backed), circuit-breaker, MEV protection, auth middleware — all local `Context`/`Next` functions | `src/middleware/{rate-limit,circuit-breaker,mev-protection}.ts`, `src/auth/middleware.ts` |
| `siwe` (runtime) | **parse-only**: `new SiweMessage(...)` + field reads (domain, uri, chainId, nonce, address, issuedAt, expirationTime, notBefore). `SiweMessage.verify()` is never called — signature check is manual via viem, time/domain/chain checks are manual, nonce consumption is our DO | `src/auth/siwe.ts:10,79-116`; tests build messages with it (`test/auth-flow.test.ts`, `test/auth-siwe.test.ts`) |
| `viem` (runtime, api copy) | `verifyMessage` for SIWE signatures; on-chain reads/writes elsewhere (SDK/wagmi audits own the skew) | `src/auth/siwe.ts:11,110-114`; api spec `^2.55.5` vs web `^2.55.13` |
| `jsbi` (runtime spec) | **test-only import** — zero hits in `apps/api/src`; only `test/services/quote-engine.test.ts:12` | `apps/api/package.json:49` (deliberate v3 pin, `README.md:66-69`) |
| `ethers` + `@ethersproject/*` (dev) | not imported by src/tests directly; forced by legacy `siwe` peer (`ethers ^5.6.8 \|\| ^6.0.8`, lockfile) and by Uniswap SDK barrels hard-importing ethers-v5 paths that workerd cannot link — aliased to a viem-backed shim in tests | `apps/api/package.json:58-64`, `test/shims/ethers-worker-shim.ts`, `vitest.config.ts:5-24` |
| `wrangler` (dev) | every api script (`dev`/`build`/`deploy`/`types`/d1/kv/r2/queues); `$schema` in `wrangler.jsonc:2` | `apps/api/package.json:8-39,67`; web pins a second copy (`^4.120.1`) |
| `@cloudflare/vitest-pool-workers` (dev) | `cloudflareTest({ wrangler: { configPath }, miniflare: { compatibilityFlags } })` — the only test-pool plugin | `apps/api/vitest.config.ts:2,41-46` |
| `@cloudflare/workers-types` (dev) | types for `wrangler types`-generated `worker-configuration.d.ts` (committed, included by tsconfig; `typecheck` regenerates it) | `apps/api/package.json:20,56`, `tsconfig.json:6,14` |
| web SIWE client | hand-builds the EIP-4361 message string, signs via wagmi — **no `siwe` package on the web** | `apps/web/src/hooks/useSiweAuth.ts:63-77` |

## 2. Unified-latest table

| Dep | Workspace (current spec → resolved) | Latest | Breaking / notes | Verdict |
| --- | --- | --- | --- | --- |
| `hono` | api `^4.12.31` → 4.12.31 (sole copy, zero deps/peers) | **5.0.2** (`latest-4`: 4.13.26) | **Major.** V5 removes `app.mount`/`app.fire`, `c.req.routePath`/`matchedRoutes`, SSG hooks, bearer-auth message options, `timingSafeEqual` hash option — **none used here** (grep-verified). The one semantic risk is unified wildcard matching: our patterns are only `*` and `/api/v1/*` (end-segment wildcards), but empty-remainder matches (e.g. sub-app `auth.use("*")` on `/api/v1/auth` exactly) must be regression-tested. Engines `node >=22.12.0` ✓ (repo floor 24). | **Bump → ^5.0.2** (fallback `^4.13.26` if wildcard regression) |
| `hono/secure-headers` (built-in subpath) | — (same `hono` pkg, unused) | same pkg | `secureHeaders()` default headers; API is JSON-only (no HTML), so defaults are safe bar the WS-upgrade responses, which return raw DO fetches and must be in the regression pass. AGENTS.md already claims these headers exist (finding 2). | **Adopt** in action 1 |
| `siwe` | api `^3.0.0` → 3.0.0 | unscoped line frozen at **3.0.0**; successor **`@signinwithethereum/siwe` 4.2.1** | Rename + major. Peers `viem ^2.7.0` and `ethers ^5.7.0 \|\| ^6.13.0`, **both optional**. New `verify(params, opts)` with `strict` mode checks domain/nonce/uri/chainId/scheme/time and falls back to **ERC-1271/EIP-6492** for contract wallets; config via `createViemConfig({ publicClient })` (per-call `config` opt avoids the mutable process-global `configure()`). | **Replace → `@signinwithethereum/siwe@^4.2.1`** (action 2) |
| `@spruceid/siwe-parser` (transitive of `siwe`) | → 3.0.0 | 3.0.0 (frozen with parent) | Drops out with the row above; scoped pkg depends on `@signinwithethereum/siwe-parser@^4.2.1`. | Removed via action 2 |
| `@cloudflare/vitest-pool-workers` | api `^0.18.7` → 0.18.7 | 0.23.0 — **deprecated: "renamed to @cloudflare/vitest-plugin. This package will not receive future updates"** | Peer is `vitest ^4.1.0` only (blocks the toolchain audit's Vitest 5 action) and it **pins `wrangler` exact** as a dependency (0.18.7 → wrangler 4.113.0 in lock today; 0.23.0 → 4.124.0), fighting the wrangler unification below. Do not bump it. | **Replace** (action 3) |
| `@cloudflare/vitest-plugin` | — | **1.11.3** | Successor. Peer `vitest ^4.1.0 \|\| ^5.0.0` ✓ unblocks Vitest 5. Deps include `miniflare 5.20261208.1` — the same workerd/miniflare date wrangler 4.173.1 ships, so the copies can collapse. Workers-sdk docs keep the same `cloudflareTest({ wrangler: { configPath }, miniflare: … })` shape, so our `vitest.config.ts` options carry over; only the import specifier changes. No `wrangler` dep — api keeps its own wrangler devDep for scripts/`types`. | **Add `^1.11.3`, remove pool-workers** (action 3) |
| `wrangler` | api `^4.113.0` → 4.113.0; web `^4.120.1` → 4.120.1 (two copies, two miniflare/workerd dates in lock) | **4.173.1** | Same latest the toolchain audit cross-ref'd to a "backend-platform agent" — that is this slice. From 4.172.0 wrangler installs the exact `@cloudflare/workers-types` it was built against as a dep (changelog), ending the optional-peer pairing dance; a project pin is still allowed. Engines `node >=22.19.0` ✓. | **Unify api+web → ^4.173.1** (action 4, after action 3) |
| `@cloudflare/workers-types` | api `^5.20260722.1` → same | **5.20261210.1** (date-versioned, moves ~weekly) | wrangler 4.113 peered `^5.20260721.1`; `@effect/sql-d1` (effect-owned) peers `^5.20260708.1` — both caret-date ranges admit newer dates. Re-query at apply time and take the date aligned with the wrangler bump (4.173.1 bundles 5.20261208.1); regenerate + commit `worker-configuration.d.ts`. | **Bump date-aligned with wrangler** (action 4) |
| `ethers` + `@ethersproject/{abi,abstract-signer,address,solidity}` (dev) | api `^5.8.0` → 5.8.0 | ethers **6.17.0** | Legacy `siwe` peer was one forcing reason; scoped siwe peers ethers optionally and accepts `^6.13.0`, so after action 2 the remaining reason is the Uniswap SDK barrels + test shim — owned by the uniswap-sdk audit. Moving to ethers 6 changes the shim specifiers in `vitest.config.ts:14-24`. | **No change in this slice** (action 6 cross-ref) |
| `jsbi` | api `^3.2.5` (runtime spec) | 4.3.2 | Deliberate major pin (class identity with `@uniswap/v3-sdk`, `README.md:66-69`) — SDK audit owns any major move. But the direct declaration is test-only (see inventory). | Keep `^3.2.5`; **runtime → devDependencies** (action 5) |
| `viem` (api) | api `^2.55.5` → 2.55.5; web `^2.55.13` | 2.58.13 | Skew owned by the wagmi/viem audit. In-scope only as: scoped-siwe peer `viem ^2.7.0` is satisfied by both copies now and at latest. EOA-only `verifyMessage` is the ERC-1271 gap in finding 3. | Cross-ref, not this PR |
| `effect` / `@effect/sql-d1` | api exact `4.0.0-beta.100` | `effect` **4.2.1** (registry, 2026-12-13) | Flagged for the effect-skew audit owner: the registry `latest` is a non-beta 4.2.1 today while api pins a beta exact. No verdict here. | Cross-ref, not this PR |
| `@hono/effect` | — | **404 Not Found** (also `hono-effect`) | The package AGENTS.md names does not exist; `src/lib/effect-bridge.ts:4-8` already says so and hand-rolls `runEffect`. | **Do not add**; docs correction (action 7) |

Out of scope, checked and clean: no other `hono/*` subpaths are imported (`cors`/`logger` only);
no `@hono/*` packages anywhere; hand-written rate-limit/circuit-breaker/MEV middleware is the correct
shape for Workers (DO-counter-backed limiter — Hono's built-in list has no rate-limit middleware at all).

## 3. Findings that are bugs, not just version drift

1. **Deprecated test pool blocks Vitest 5 and pins wrangler.** `@cloudflare/vitest-pool-workers` is
   registry-deprecated ("will not receive future updates"), its latest still peers `vitest ^4.1.0` only,
   and it depends on an exact wrangler (lock today: pool 0.18.7 → wrangler 4.113.0, which is exactly the
   api wrangler copy). So the toolchain audit's Vitest 5 action cannot land on the api, and wrangler
   cannot unify, until the pool is replaced by `@cloudflare/vitest-plugin` (action 3, sequenced first).
2. **Security headers are documented but not mounted.** AGENTS.md (Security) claims "Security headers via
   Hono middleware (CSP, HSTS, X-Frame-Options)", but `src/index.ts:89-138` mounts only `logger()`, a
   custom `cors()` allowlist, `authMiddleware`, and a JSON request logger — `secureHeaders()` is never
   imported. For a JSON-only API the built-in defaults are the right posture; adoption is action 1's
   code half, with header assertions added to `test/index.test.ts`.
3. **SIWE verify is EOA-only and the package line is frozen.** `siwe@3.0.0` is the last unscoped release
   (package renamed to `@signinwithethereum/siwe`); we only parse with it and verify with viem's
   `verifyMessage`, which recovers an EOA signer — ERC-1271/EIP-6492 smart-contract wallets are rejected
   even with a valid signature. The scoped package's `verify()` + `createViemConfig` covers EOA and
   contract wallets. Migration must keep our two extra guards the library does not provide: the ±5 min
   `issuedAt` freshness bound (`src/auth/siwe.ts:94-100`; nonce DO TTL is the second layer) and
   consume-after-verify nonce ordering (`:122-133`). It also needs a viem `PublicClient` (RPC_URL env
   already exists in `wrangler.jsonc` vars) for the contract-wallet path only; the EOA path stays local.
   Prefer the per-call `config` option over global `configure()` — Workers module state is shared across
   requests and tests, and the global has no unset.
4. **AGENTS.md names a phantom `@hono/effect` bridge.** Registry returns 404 for `@hono/effect` (and for
   `hono-effect`). The code is correct about this (`src/lib/effect-bridge.ts:4-8`: hand-rolled `runEffect`
   over fully-provided Effect programs); the docs are not. Action 7 corrects the stack description rather
   than adding a dependency that cannot resolve.
5. **`hono/logger` double-logs.** `logger()` (line 89) plus the custom structured logger (lines 112-138)
   both emit per request. Drop the `hono/logger` mount in action 1 (the custom one also captures 500s via
   its try/finally); `hono` remains used via core + `cors`.
6. **`jsbi` is a runtime dependency used only by tests.** Zero src imports; the sole direct import is
   `test/services/quote-engine.test.ts:12`. The v3-sdk's own runtime jsbi arrives transitively. Move the
   direct declaration to devDependencies (action 5) so the worker's declared runtime graph matches reality.
7. **Incidental, out of deps scope (flagged, not fixed here): web fetches the SIWE nonce with GET.**
   `apps/web/src/hooks/useSiweAuth.ts:58` does a bare `fetch(.../auth/nonce)` (GET), but the server
   defines only `POST /nonce` (`apps/api/src/auth/routes.ts:19`) — real sign-in from the swap page 404s
   at step 1 (the web test mocks fetch method-blind). One-word fix (`method: "POST"`) for the web owner;
   wire format is otherwise compatible with the scoped-siwe migration (web hand-builds EIP-4361 text).

## 4. Actions for the deps/code owner (numbered, sequenced)

1. **Hono 5 + headers + logger cleanup:** api `hono` `^4.12.31` → `^5.0.2` (fallback `^4.13.26`, the
   `latest-4` dist-tag, only if the wildcard regression below fails). In the same change: mount
   `secureHeaders()` from `hono/secure-headers` (finding 2), drop the `hono/logger` mount (finding 5),
   and run the api suite — specifically `test/index.test.ts` (`app.request("/")` → 404 shape, CORS,
   `/ws/*` validation), `test/auth-flow.test.ts`, and the WS upgrade routes, which exercise the v5
   wildcard-semantics risk (empty-remainder `*` matches). Add assertions that `/api/v1/ping` carries the
   secure headers.
2. **SIWE scoped migration (manifest + code):** replace `siwe@^3.0.0` with
   `@signinwithethereum/siwe@^4.2.1` (keep `viem` as-is; scoped peers are optional). In
   `src/auth/siwe.ts`: build a per-call config with `createViemConfig({ publicClient })` from a viem
   `createPublicClient({ transport: http(RPC_URL), chain })` (chain from `CHAIN_ID` env), then
   `siweParsed.verify({ signature, domain, nonce, uri, chainId, time }, { config, strict: true })`;
   keep the manual `issuedAt` ±5 min check and DO consume-after-verify order; map failures to the
   existing `VerificationError` (401) vs server-error (500) split. Add an ERC-1271 test (mocked
   publicClient `isValidSignature` → success; bad sig → 401). `vitest.config.ts` dep lists keep the
   `siwe` specifier entry updated to the scoped name. No web change (hand-built message, finding 7 aside).
3. **Test-pool migration (before the toolchain Vitest 5 action):** replace
   `@cloudflare/vitest-pool-workers@^0.18.7` with `@cloudflare/vitest-plugin@^1.11.3` in api
   devDependencies; change only the import specifier in `apps/api/vitest.config.ts:2` — `cloudflareTest`
   options (`wrangler.configPath`, `miniflare.compatibilityFlags`) are preserved per workers-sdk docs.
   Sequenced before wrangler unification because the old pool pins wrangler exact. Re-run the api suite.
4. **Wrangler + workers-types unification:** `wrangler` api `^4.113.0` + web `^4.120.1` → both
   `^4.173.1`; `@cloudflare/workers-types` → the date aligned with that wrangler (re-query at apply
   time; 4.173.1 bundles 5.20261208.1, registry latest at audit time 5.20261210.1). Regenerate
   `apps/api/worker-configuration.d.ts` via the `typecheck` script's `wrangler types` step and commit
   the regenerated file. Confirm `bun.lock` collapses to one wrangler/miniflare/workerd copy.
5. **`jsbi` runtime → devDependencies** (api), spec unchanged `^3.2.5`.
6. **ethers: no action in this slice.** After action 2, `siwe` no longer forces ethers; the remaining
   ethers-v5/shim question belongs to the uniswap-sdk audit (barrel imports + `vitest.config.ts` aliases).
7. **Docs correction:** AGENTS.md — remove/replace the "`@hono/effect` (Hono+Effect bridge)" stack claim
   (registry 404; reality is `src/lib/effect-bridge.ts`) and mark `@effect/rpc` as planned-not-present;
   the security-headers line becomes true only once action 1 lands.
8. _(Cross-refs, not this slice's actions)_ `effect` registry latest 4.2.1 vs the `4.0.0-beta.100` exact
   pin → effect-skew audit. `viem` 2.58.13 latest + api/web skew → wagmi/viem audit. `@uniswap/*` majors
   → uniswap-sdk audit. Vitest 5 / Biome / TS → toolchain audit (its actions 2-3 are unblocked by
   action 3 here). Web nonce GET→POST → web owner (finding 7).

## 5. Config/code fixes shipped in this PR

**None — deliberately.** Every safe fix in this slice needs either a manifest change (owned by the deps
agent per the split above) or a code change that must ship with its regression tests in the same change
(actions 1-2: middleware mount / verify-path swap). Unlike the toolchain slice's one-line projects-array
fix, there is no config-only change here that is safe to land unaccompanied: mounting `secureHeaders()`
without the header assertions and WS-upgrade regression pass, or swapping the SIWE verify path without
the ERC-1271 test, would repeat the "documented posture, untested wiring" failure of finding 2.

## 6. Verification performed for this PR

- Registry (2026-12-13): `latest` + peer/deprecation metadata for hono (incl. `latest-4` dist-tag and
  4.x/5.x version lists), siwe, @signinwithethereum/siwe (peers optional), @spruceid/siwe-parser,
  ethers, wrangler, @cloudflare/vitest-pool-workers (deprecated flag), @cloudflare/vitest-plugin,
  @cloudflare/workers-types, jsbi, viem, effect; 404 confirmed for `@hono/effect` and `hono-effect`.
- Docs via Context7: Hono v5 migration guide (removed-API list, wildcard semantics) and secure-headers
  (`/honojs/website`); SIWE `verify()`/`createViemConfig`/`configure()` (`/signinwithethereum/siwe`);
  vitest-plugin config sources + Vitest 5 peer, wrangler 4.172.0 workers-types bundling
  (`/cloudflare/workers-sdk`).
- Repo inventory: every `hono`/`siwe`/`ethers`/`jsbi` import and subpath in `apps/api` src+test
  (grep), `apps/api/package.json` specs vs `bun.lock` resolved copies (wrangler x2, pool→wrangler pin,
  siwe peer), `vitest.config.ts` shim/prebundle lists, `wrangler.jsonc` vars/schema, web
  `useSiweAuth.ts` message construction.
- Not run: install/typecheck/test suites or the pinned Biome — this is a fresh worktree with no
  `node_modules` on a heavily loaded machine (the `packageManager: bun@canary` shim also blocks
  `bun x` from the worktree root), and the PR changes docs only; actions 1-4 each carry their own
  required test pass. Pinned Biome 2.5.5 processes no `.md` files, matching the sibling toolchain
  audit's handling.

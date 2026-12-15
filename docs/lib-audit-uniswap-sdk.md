# LIB Audit — Uniswap JS SDKs (audit + unify)

- Base: `main@8b1299f94` · Branch: `t3/uniswap-sdk-audit-unify` · Date: 2026-12-13
- Scope: `@uniswap/sdk-core`, `@uniswap/v3-sdk`, `@uniswap/v4-sdk` across `apps/api` and `apps/web`
  (the only two workspaces that depend on them), plus the `jsbi` pin that exists to serve them.
  Solidity `@uniswap/v4-core` (Foundry submodule `packages/contracts/lib/v4-core` @ `d153b04`) is a
  separate pin managed by `forge install`; it is **not** touched here.
- "Latest" = npm registry `latest` dist-tag queried 2026-12-13. API facts (v4 `Pool` constructor,
  `getOutputAmount`, `Position.fromAmounts`, `Pool.getPoolId`) were checked via Context7
  (`/uniswap/sdks`, `/websites/uniswap_sdk_v4`) before touching code.

## 1. Usage inventory (what actually loads each SDK)

| Consumer                                      | Imports                                                                                                                                                              | Used for                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `apps/api/src/services/quote-engine.ts`       | `sdk-core` (`Token`, `CurrencyAmount`, `Currency`), `v3-sdk` (`Tick`, `TickList`, `TickDataProvider`), `v4-sdk` (`Pool`)                                             | Exact-input swap simulation over a StateView snapshot; ticks stepped with canonical `SwapMath`/`TickMath` |
| `apps/api/src/services/chain-state-reader.ts` | `sdk-core` (`Token`), `v4-sdk` (`Pool`)                                                                                                                              | `Pool.getPoolId` only — deterministic PoolId for StateView reads                                          |
| `apps/api/src/services/tick-bounds.ts`        | `v3-sdk` (`TickMath`) — **new in this PR**                                                                                                                           | `MIN_TICK`/`MAX_TICK` (was hand-rolled `±887272`)                                                         |
| `apps/api/test/services/quote-engine.test.ts` | `v3-sdk` (`SwapMath`, `TickMath`)                                                                                                                                    | Independent oracle for the quote-engine math                                                              |
| `apps/web/src/lib/v3-liquidity.ts`            | `sdk-core` (`Token`, `CurrencyAmount`, `Percent`), `v3-sdk` (`Pool`, `Position`, `NonfungiblePositionManager`, `nearestUsableTick`, `FeeAmount`, `MethodParameters`) | v3 mint/remove/create calldata + tick snapping                                                            |
| `apps/web/src/lib/v4-liquidity.ts`            | `sdk-core` (`Token`), `v4-sdk` (`Pool`, `Position`)                                                                                                                  | v4 single-sided zap liquidity math (`Position.fromAmounts`)                                               |
| `apps/web/test/lib/v3-liquidity.test.ts`      | `v3-sdk` (`FeeAmount`)                                                                                                                                               | Fixture fee tier                                                                                          |

`apps/api/vitest.config.ts` pre-bundles all three SDKs for the Workers test pool and aliases the
`ethers@5`/`@ethersproject/*` bare specifiers they hard-import to a viem-backed shim — unchanged,
and still required (see §3).

Everything else that looks like tick math is deliberately **not** SDK-backed and stays that way:
`apps/api/src/services/v3-quote.service.ts` quotes via the on-chain V3 Quoter (viem `simulateContract`),
and `apps/web/src/lib/liquidity.ts` only validates form input. Those are correct as-is; replacing a
live quoter with client-side simulation would be a behavior change, not a unification.

## 2. Version skew found, and the unified table

Before this PR the two apps resolved **two different copies** of every SDK (`bun.lock` carried both
`@aetherdex/web/@uniswap/*` nested entries and root entries):

| Dep                 | api (before) | web (before) | Latest      | **Unified (both apps)** |
| ------------------- | ------------ | ------------ | ----------- | ----------------------- |
| `@uniswap/sdk-core` | `^7.18.0`    | `^7.19.0`    | **7.22.0**  | `^7.22.0`               |
| `@uniswap/v3-sdk`   | `^3.31.0`    | `^3.31.1`    | **3.31.11** | `^3.31.11`              |
| `@uniswap/v4-sdk`   | `^2.3.0`     | `^2.3.1`     | **2.4.7**   | `^2.4.7`                |

The triple is internally consistent at latest (registry dependency ranges, queried 2026-12-13):
`v3-sdk@3.31.11` requires `sdk-core ^7.22.0`; `v4-sdk@2.4.7` requires `v3-sdk ^3.31.11` **and**
`sdk-core ^7.22.0`. After the bump `bun.lock` resolves exactly one copy of each
(`sdk-core@7.22.0`, `v3-sdk@3.31.11`, `v4-sdk@2.4.7`); the nested `@aetherdex/web/@uniswap/*`
entries are gone. No code changes were needed for the bump itself — every consumed API
(`Pool` constructor incl. the tick-data-provider overload, `getOutputAmount`, `Position.fromAmounts`,
`NonfungiblePositionManager.*CallParameters`, `nearestUsableTick`, `Pool.getPoolId`) is unchanged
between the old and new versions, confirmed by typecheck + tests + build (§5).

**Lockstep rule (going forward):** bump all three specs together, identically, in **both**
`apps/api/package.json` and `apps/web/package.json`, then re-`bun install` and confirm `bun.lock`
has a single resolved copy of each. `v4-sdk` pins the other two, so a skew doesn't just duplicate
packages — it can put two different `sdk-core` Token classes in one bundle (the JSBI-style class
identity hazard, §3).

## 3. The two deliberate exceptions (verified, kept)

- **`jsbi@^3.2.5` (api) — keep.** Latest `jsbi` is 4.3.2, but all three SDKs still depend on
  `jsbi ^3.1.4`. The direct pin exists so the api test oracle composes the SDK's own JSBI v3 values;
  bumping to v4 would break class identity with the SDK math. Revisit only when the SDKs move to
  JSBI v4. (Already documented in `apps/api/README.md`.)
- **`ethers@^5` + `@ethersproject/*` (api devDeps) — keep.** Required only by the Workers test-pool
  shim pipeline (`apps/api/vitest.config.ts`); production bundles the real packages. Not a runtime
  dependency of the Worker. The new SDK versions still hard-import the same v5 specifiers, so the
  shim list is unchanged.

## 4. Code unification shipped in this PR

- **`apps/api/src/services/tick-bounds.ts`** hand-rolled `MIN_TICK = -887272` / `MAX_TICK = 887272`.
  It now derives both from `TickMath` (`@uniswap/v3-sdk`), so the bounds can never drift from the
  math the quote engine simulates with. Values are identical (v3/v4 share `±887272`); consumers
  (`auto-recenter.service.ts`, `verification.service.ts`, `workers/queue-handler.ts`) are unchanged.
  No new bundle surface: the Worker already bundles `v3-sdk` via `quote-engine.ts`.

Explicit non-actions: hand-rolling `Pool.getPoolId` in `chain-state-reader.ts` with viem keccak
(dropping `v4-sdk` from that file) — rejected: the canonical helper is the correctness reference,
and `quote-engine.ts` needs `v4-sdk` anyway. JS SDK ↔ Solidity `v4-core` version pairing — the
submodule pin moves only with a deliberate contract deployment change.

## 5. Verification performed

Environment note: this machine's `bun`/`npm` shims reject the repo's `packageManager: bun@canary`;
commands were run with the real bun 1.4.4 binary (`~/.bun/bin/bun`) invoking package entrypoints
directly. Machine was heavily loaded, so all runs were scoped/foreground with `timeout`.

- Baseline (pre-edit): web `v3-liquidity` + `v4-liquidity` suites **15/15 pass**.
- Post-edit: `bun install` clean; `bun.lock` diff shows only the three SDK bumps and removal of
  the duplicate `@aetherdex/web/@uniswap/*` entries.
- Web: `v3-liquidity` + `v4-liquidity` + `liquidity` suites **20/20 pass**; `tsc --noEmit` clean
  (after `tsr generate`); `vite build` clean (with dummy `VITE_API_URL` to pass the config's
  production guard).
- Api: `quote-engine.test.ts` **9/9 pass** (workers pool, against `v4-sdk@2.4.7` + `v3-sdk@3.31.11`);
  `verification.service.test.ts` + `queue-handler.test.ts` **14/14 pass** (the `tick-bounds` consumers);
  `tsc --noEmit` clean.
- Biome check clean on both edited `package.json` files and `tick-bounds.ts`.

Not run (out of scope / unchanged paths): full api+web suites, Playwright e2e, `forge test`
(contracts untouched; submodules not initialized in this worktree).

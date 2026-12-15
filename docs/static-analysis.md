# Static-analysis gates

Three ratchet gates over the TypeScript workspaces, plus stricter
unused-code settings in Biome/`tsconfig`. Implemented in
[`tooling/static-analysis/check.mjs`](../tooling/static-analysis/check.mjs)
(stdlib only, runs under Bun or Node), wired into CI's `quality` job
(`bun run check:static`, gated by `ci-status`).

## Commands

```bash
bun run check:static          # all three gates
bun run check:boundaries      # import-boundary rules only
bun run check:illegal         # illegal-state patterns only
bun run check:dead            # unused-export detection only
bun run check:static:selftest # proves the gates catch planted violations
bun tooling/static-analysis/check.mjs --mode all --update-baseline  # re-baseline after fixing findings
bun tooling/static-analysis/check.mjs --mode all --json             # machine-readable report
```

## Why a custom script (not knip / dependency-cruiser)

- **Zero new dependencies.** Knip and dependency-cruiser are good tools, but
  neither encodes this repo's rules (workspace topology, money-path casts,
  stringly-typed ids) without custom configuration/plugin code — at which
  point the marginal cost of one ~450-line stdlib script that expresses all
  three gates consistently is lower than adding and tuning a heavy dep.
- **Entry-point conventions are repo-specific anyway**: TanStack file routes
  (`Route` consumed by the generated route tree), Cloudflare Durable Object
  classes named by string in `wrangler.jsonc`, and the Worker entrypoint.
  The script exempts exactly those; a knip adoption would need the same
  tuning, so the script's modes/baseline interface is kept knip-compatible
  for a later migration once Phase 0/1 wiring stabilizes.
- **Accuracy trade-off (stated plainly):** dead-code detection is a
  whole-corpus word search, not a symbol graph. An export referenced only
  through a dynamic/string mechanism outside the known entrypoints could be
  a false positive. Mitigations: tests and config files (incl.
  `wrangler.jsonc`) count as usage, framework entrypoints are exempt, and
  every current finding sits in a committed baseline for owner triage
  instead of failing the build or being auto-deleted.

Complementary coverage already in the toolchain: Biome
`noUnusedVariables`/`noUnusedImports` (now `error`), `noExplicitAny`
(`error`), `noNonNullAssertion` (now `error`), and
`noUnusedLocals`/`noUnusedParameters` in the root `tsconfig` (inherited by
web/shared; `apps/api` opts out until its 4 known findings below are
triaged — see Follow-ups).

## Gate 1 — import boundaries (`boundary/*`)

Production sources: `apps/web/src`, `apps/api/src`, `packages/shared/src`,
`src`. Cross-workspace edges must go through the `@aetherdex/shared`
package name; relative imports may not escape their own workspace.

| Rule                                      | Forbids                                                                                                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `boundary/cross-app-import-api` / `-web`  | Importing `apps/api/**`, `apps/web/**`, `@aetherdex/api`, or `@aetherdex/web` from anywhere                                        |
| `boundary/cross-workspace-relative`       | A relative import resolving outside the importer's workspace (e.g. web → `packages/shared` by path instead of `@aetherdex/shared`) |
| `boundary/shared-imports-app-or-platform` | `packages/shared` importing anything but `effect`/`effect/*` and itself                                                            |
| `boundary/web-imports-server`             | `hono`, `@effect/sql-d1`, `wrangler`, `server-only`, server `node:` builtins in web src                                            |
| `boundary/api-imports-web-ui`             | `react`, `wagmi`, `@reown/*`, `framer-motion`, `daisyui`, `next` in api src                                                        |

Current baseline: **0 violations** (the codebase already respects these
boundaries; the gate prevents regressions). Verified by the self-test,
which plants a web→api relative import and a shared→`react` import.

## Gate 2 — illegal-state patterns (`illegal/*`)

Counted per file against the baseline; the gate fails when any count
**increases**. Test files are excluded (mocks legitimately use casts).

| Rule                                 | Pattern                                                                       | Baseline (2026, this change) |
| ------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------- |
| `illegal/explicit-any`               | `as any`, `: any`, `any[]`, `Record<string, any>`, …                          | 0 (also Biome-error)         |
| `illegal/non-null-assertion`         | postfix `!` assertions in src                                                 | 0 (also Biome-error)         |
| `illegal/double-cast`                | `as unknown as …` unvalidated casts                                           | 42                           |
| `illegal/stringly-chain-id`          | `chainId: string` declarations                                                | 3                            |
| `illegal/stringly-id`                | `tokenAddress`/`poolId`/`token0Address`/`token1Address`/`hookAddress: string` | 97                           |
| `illegal/zero-address-literal`       | inline `"0x000…0"` outside a named const                                      | 3                            |
| `illegal/suppression-without-reason` | `@ts-ignore`/`biome-ignore` with no `: reason`                                | 0                            |

Baseline report highlights (full per-file counts in
[`baseline.json`](../tooling/static-analysis/baseline.json)):

- Double casts concentrate in the API service layer's D1 row handling:
  `tp-sl.service.ts` 18, `token.service.ts` 7, `pool.service.ts` 4,
  `keeper.service.ts` 3 — i.e. unvalidated `Record<string, unknown>[]`
  row casts on money paths. Follow-up: decode rows with the existing
  `db/schema.ts` mappers / Effect Schema at the persistence edge.
- `stringly-chain-id` (3): `apps/web/src/components/PoolStats.tsx`,
  `apps/api/src/services/price.service.ts`,
  `apps/api/src/workers/queue-handler.ts` — migrate to the shared
  `ChainId` brand (below).
- Inline zero-address literals (3): `TokenSearch.tsx`,
  `apps/web/src/lib/v3-liquidity.ts`, `apps/api/src/services/v3-quote.service.ts`
  — migrate to shared `ZERO_ADDRESS`/`isZeroAddress`. The one correct
  existing pattern is `ZERO_HOOK_ADDRESS` in `quote-engine.ts`.

## Gate 3 — dead code / unused exports (`dead/*`)

An export is flagged when its name appears in no other file of the
workspace corpus (source, tests, and config count as usage; docs and the
baseline itself do not). Exempt: TanStack route files, `main.tsx`, Worker
entries, barrels, and the `Route` export. Current baseline: **144
candidate unused exports** — a triage list for the owning workstreams, not
an auto-delete list. Representative categories:

- Unwired API helpers/types: `db/queries.ts` (`getTokenByAddress`,
  `listActivePools`, …), `lib/safety-config.ts` defaults/modes,
  `monitoring/alerts.ts:AlertRule`, several `services/*` input/result types
  whose consumers currently rely on inference.
- Web lib types used only inside their defining file (safe to unexport,
  still sibling-owned): e.g. `lib/theme.ts:STORAGE_KEY`,
  `lib/v3-liquidity.ts` input/call types, `lib/playground.ts` validation
  types, `hooks/useWebSocket.ts` option/state types.
- Shared contract surface (`packages/shared/src/schema.ts:ListPoolsPayload`):
  do **not** delete without a migration plan — shared exports are the
  cross-workspace API even when nothing consumes a member yet.

The gate fails on any **new** unused export beyond the baseline, so the
list can only shrink (run `--update-baseline` after deleting/unexporting).

## Branded types (`packages/shared/src/brands.ts`, additive)

New refinement types for the migrations above; existing `Schema` fields
stay plain `string`/`number` until owning workstreams migrate them:

- `ChainId` (positive safe int), `EvmAddress`, `TokenAddress`,
  `WalletAddress` (distinct brands), `PoolId` and `TxHash` (bytes32,
  distinct brands), plus `ZERO_ADDRESS`/`isZeroAddress`.
- Constructors `toChainId`/`toEvmAddress`/`toTokenAddress`/
  `toWalletAddress`/`toPoolId`/`toTxHash` return `null` on invalid input
  (shape validation only; no EIP-55 normalization). Covered by
  `packages/shared/src/__tests__/brands.test.ts`.

## Baseline mechanics

`tooling/static-analysis/baseline.json` is the ratchet: boundary findings
are a set, illegal findings are per-file counts, dead exports are a set.
New findings or count increases fail the gate; fixed findings show as
`STALE` warnings (pass) prompting `--update-baseline` to shrink the
baseline. Single-mode updates preserve the other sections.

## Follow-ups (owned by sibling workstreams; not done here to avoid touching live logic)

1. **API `noUnused*` opt-out removal** (`apps/api/tsconfig.json`): triage 4
   findings — intentionally suppressed Durable Object `env` fields in
   `order-book-do.ts`, `volume-alert-hub-do.ts`, `websocket-hub-do.ts`, and
   apparently dead `keeper.service.ts:_evaluateIdleReserve` — then delete
   the overrides.
2. **Double-cast elimination (42)**: replace D1 row double-casts with
   Schema decoding in `apps/api/src/services/*` (see counts above).
3. **Stringly-id migration (97 + 3)**: adopt `ChainId`/`TokenAddress`/
   `PoolId` brands at route/service boundaries; keep `string` only at the
   persistence edge behind a constructor.
4. **Zero-address literals (3)**: adopt `ZERO_ADDRESS`/`isZeroAddress`.
5. **Dead-export triage (144)**: owners unexport-or-delete per category
   above and re-baseline; consider adopting knip with entry config once
   Phase 0/1 wiring stabilizes, reusing this baseline as its ignore list.
6. Optional: mirror `boundary/*` in-editor via Biome
   `lint/correctness/noRestrictedImports` overrides per workspace.

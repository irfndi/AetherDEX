# AetherDEX Stack Versions

Installed: 2026-06-30

## Runtime
- Bun: 1.4.0-canary.1 (459c33fa9)
- TypeScript: 7.0.1-rc (tsgo 7.0.0-dev.20260629.1)
- Node: v26.4.0

## Tooling (root devDependencies)
- @biomejs/biome: 1.9.4
- typescript: 7.0.1-rc
- @typescript/native-preview: 7.0.0-dev.20260629.1
- vitest: 4.1.9

## Toolchain Validation
- bun run typecheck: PASS
- bun run lint: PASS
- bun run test: PASS (no test files, passWithNoTests)

## Effect single-version pin strategy (2026-12-13)

One exact pin for the whole Effect family across every workspace. Current
manifests: `effect@4.0.0-beta.100` (api, shared; web direct dep removed by the
LIB audit — removal is a manifest action for the deps owner),
`@effect/sql-d1@4.0.0-beta.100` (api), `@effect/vitest@4.0.0-beta.100` (api
devDep, zero imports — removal proposed), and `effect` +
`@effect/platform-bun` + `@effect/platform-node` at `4.0.0-beta.101`
(infra/alchemy — the skew this strategy exists to prevent).

Rules:

1. **Exact pins while beta.** No ranges: `effect/unstable/rpc` and
   `effect/unstable/sql` change shape between betas, so a range can silently
   mix copies. Upstream `effect`/`@effect/*` latest is `4.2.1` (GA) — the
   next bump is a deliberate jump, chosen once by the deps owner.
2. **Bump workspace-wide in one PR.** Never bump one workspace alone.
   Regenerate the root `bun.lock` and `infra/alchemy/bun.lock` in the same
   change — the separate infra lockfile has already drifted (it resolves
   `alchemy@2.0.0-beta.64` vs `beta.65` at root).
3. **Gate every bump** on: shared typecheck + contract tests, web typecheck +
   `test/lib/api.test.ts` + `test/lib/pools-resolver.test.ts`, api typecheck,
   infra `tsc --noEmit` (plus `bun run plan:dev` for infra-only changes).
4. **One copy decodes.** Under Bun isolated installs each workspace gets its
   own physical `effect` copy; if web imported `effect` directly while
   `@aetherdex/shared` schemas came from shared's copy, two copies would
   bundle. Consumers decode only via the `decode*` helpers in
   `packages/shared/src/schema.ts`; web does not import `effect`.
5. **Platform by runtime.** infra/alchemy runs on Bun (see its README), so
   `@effect/platform-bun` is the concrete-runtime package. `@effect/platform-node`
   has no user-code imports (Alchemy declares both platform packages as
   optional peers) — removal is proposed, validated with `alchemy plan` first.

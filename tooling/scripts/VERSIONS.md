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

## 2026-12-13 Dependency Update (all workspaces to latest)

Resolved locally (bun canary dist-tag binary, `packageManager: bun@canary`):

- Bun: 1.4.4 (38afee6c8) — `bun --version`
- TypeScript: 7.0.2 (`tsc --version`) — `typescript@^7.0.2` is still the latest stable tag
- Node: v26.15.0 (engines require >=24)

Deliberate holds (not at registry latest, see AGENTS.md exceptions):

- Effect family (`effect`, `@effect/sql-d1`, `@effect/vitest`, `@effect/platform-bun`, `@effect/platform-node`): exact `4.0.0-beta.100` single version across all workspaces. Latest is 4.2.1 GA; upgrading requires migrating `effect/unstable/sql` -> `effect/sql` and `effect/unstable/rpc` -> `effect/rpc` across 17 files plus a workspace-wide typecheck — a deliberate upgrade, not a drive-by bump.
- `jsbi` (apps/api): `^3.2.5` (latest v3). Latest is 4.3.2, but @uniswap/v3-sdk / v4-sdk / sdk-core all depend on `jsbi ^3.1.4` and JSBI v4 instances throw inside `SwapMath.computeSwapStep`. Guarded in `renovate.json`.
- Bun stays on the `canary` dist-tag (`packageManager` field); Renovate must not bump it.

## Effect single-version pin strategy (2026-12-13)

One exact pin for the whole Effect family across every workspace. Current
manifests: `effect@4.0.0-beta.100` (api, shared; web code no longer imports
`effect` directly — see the decode-seam rule below),
`@effect/sql-d1@4.0.0-beta.100` (api), `@effect/vitest@4.0.0-beta.100` (api
devDep, zero imports — removal proposed), and `effect` +
`@effect/platform-bun` + `@effect/platform-node` at `4.0.0-beta.100`
(infra/alchemy; pre-#338 this was `4.0.0-beta.101` — the skew this strategy
exists to prevent, now unified by #338).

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

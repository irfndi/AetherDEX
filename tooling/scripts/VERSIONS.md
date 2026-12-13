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

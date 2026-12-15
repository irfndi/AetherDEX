# AetherDEX Stack Versions — pin record

This file is the human-readable record behind the CI gates in
`.github/workflows/ci.yml` and `.github/actions/setup/action.yml`.
When CI's resolved toolchain drifts from this record, CI fails on purpose
(Bun minor line) or logs the resolved version (everything else);
bump this file deliberately, in the same PR as the gate change.

## Bun (canary dist-tag, minor-line pin)

- Selection: `packageManager: bun@canary` + `oven-sh/setup-bun` with
  `bun-version: canary` — the dist-tag floats by design (AGENTS.md).
- **Recorded pin line: `1.5.x`** — `.github/actions/setup` fails any run
  whose resolved `bun --version` leaves this line, records the exact
  resolved build in the job summary, and keys the install cache by it.
- Resolved locally 2026-12-13: `1.4.4` (`bun install --frozen-lockfile` OK).
  Canary floated to the 1.5 line by 2026-12-15 (agent-experience audit,
  docs/research/agent-experience.md); pin bumped deliberately in the same
  PR as the setup gate (this change).
- Bump procedure: update the `1.5.*` case in
  `.github/actions/setup/action.yml` and this section in one PR.

## Runtime / tooling (root devDependencies, from bun.lock)

- TypeScript: 7.0.2 (`tsc`, native Go compiler)
- @biomejs/biome: ^2.6.11 (all workspaces unified, 2026-12-13 update)
- vitest: ^5.1.2
- Node (CI only, `actions/setup-node`): major-pinned `24`
  (patch floats within the major; lockfile-driven installs make this
  non-load-bearing)

## Pinned in CI (exact, SHA/tag pinned in the workflow)

- Foundry: `v1.7.1` (`FOUNDRY_VERSION` env in ci.yml)
- forge-std: `ebc60f500bc6870baaf321a0196fddc24d6edb03`,
  v4-core: `d153b048868a60c2403a3ef5b2301bb247884d46`,
  openzeppelin-contracts: `v5.5.0` (forge install pins in ci.yml)
- Slither: `slither-analyzer==0.11.6`, solc-select `1.2.0`, solc `0.8.36`
- Echidna: `v2.3.2` binary, SHA-256-verified before extraction
- actionlint docker image: `rhysd/actionlint:1.7.12` (tag-pinned;
  digest-pinning is a tracked follow-up, see ci-gates runbook)
- All third-party GitHub Actions: full-commit-SHA pinned (ci.yml,
  setup action), updated by Renovate.

## 2026-12-13 Dependency Update (all workspaces to latest)

Resolved locally (bun canary dist-tag binary, `packageManager: bun@canary`):

- Bun: 1.4.4 (38afee6c8) — `bun --version`
- TypeScript: 7.0.2 (`tsc --version`) — `typescript@^7.0.2` is still the latest stable tag
- Node: v26.15.0 (engines require >=24)

Deliberate holds (not at registry latest, see AGENTS.md exceptions):

- Effect family (`effect`, `@effect/sql-d1`, `@effect/vitest`, `@effect/platform-bun`, `@effect/platform-node`): exact `4.2.1` GA single version across all workspaces (deliberate pin bump from `4.0.0-beta.100`, 2026-12-14). All five packages publish `4.2.1` as registry `latest`; the `effect/unstable/sql` -> `effect/sql` and `effect/unstable/rpc` -> `effect/rpc` migration landed in the same change (18 files).
- `jsbi` (apps/api): `^3.2.5` (latest v3). Latest is 4.3.2, but @uniswap/v3-sdk / v4-sdk / sdk-core all depend on `jsbi ^3.1.4` and JSBI v4 instances throw inside `SwapMath.computeSwapStep`. Guarded in `renovate.json`.
- Bun stays on the `canary` dist-tag (`packageManager` field); Renovate must not bump it.

## Effect single-version pin strategy (2026-12-13, pins now GA 4.2.1)

One exact pin for the whole Effect family across every workspace. Current
manifests (post #352 GA bump): `effect@4.2.1` (api, shared, infra/alchemy;
web has no direct `effect` import — see the decode-seam rule below),
`@effect/sql-d1@4.2.1` (api), `@effect/vitest@4.2.1` (api devDep, zero
imports — removal proposed), and `@effect/platform-bun` +
`@effect/platform-node` at `4.2.1` (infra/alchemy; pre-#338 this family
skewed to `4.0.0-beta.101` — the skew this strategy exists to prevent).

Rules:

1. **Exact pins.** No ranges — the Effect family releases moving betas/majors
   with import-shape changes (`effect/unstable/*` -> `effect/*` in the GA
   4.2.1 bump), so a range can silently mix copies.
2. **Bump workspace-wide in one PR.** Never bump one workspace alone.
   Regenerate the root `bun.lock` and `infra/alchemy/bun.lock` in the same
   change.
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

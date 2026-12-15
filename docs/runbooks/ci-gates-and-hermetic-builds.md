# CI gates and hermetic builds

What actually blocks a merge, what is pinned exactly, and what still
floats (deliberately, with a record). Companion to
`.github/workflows/ci.yml` — if this file and the workflow disagree,
the workflow wins and this file is a bug.

## The gate: `ci-status`

`ci-status` (`CI Status` check) is the branch-protection gate. It has
`needs` on every gating job and **fails closed**:

| Job                     | Runs when                          | Fails merge when                                                                                                                                                                                                    |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release-version-guard` | tag pushes                         | tag/version mismatch, tag not on `main`                                                                                                                                                                             |
| `detect-changes`        | always (non-schedule)              | path-filter errors                                                                                                                                                                                                  |
| `quality`               | code changes / tags                | `bun run typecheck` or `bun run lint` fails; a `continue-on-error: true` mask appears in `.github/workflows/` or `.github/actions/`; workflow YAML invalid                                                          |
| `actionlint`            | `.github/**` changes               | actionlint (incl. shellcheck on inline scripts) fails                                                                                                                                                               |
| `contracts`             | contract changes / tags            | `forge build`, `forge test`, coverage < 90% (lines/statements/functions; branches reported), or Slither high/medium findings                                                                                        |
| `backend`               | `apps/api/**` changes / tags       | typecheck, `vitest run`, or line coverage < 70% (`test:coverage` LCOV)                                                                                                                                              |
| `frontend`              | `apps/web/**` changes / tags       | route-tree gen, typecheck, tests, build artifact missing, or vitest coverage < 70% (threshold in `apps/web/vitest.config.ts`)                                                                                       |
| `e2e`                   | frontend changes / tags            | Playwright suite fails                                                                                                                                                                                              |
| `echidna`               | contract changes / weekly schedule | **only when a real harness exists** (`packages/contracts/test/echidna/echidna.yaml` + `.sol`): a broken invariant fails. Absent harness = transparent skip (success), never a fake pass over a fuzz that didn't run |

Rules:

- **Skipped = OK, cancelled = FAIL.** Path-filtered jobs skip on
  untouched workspaces. A `cancelled` required job means "unverified",
  not "neutral" — re-run; do not merge.
- **No failure masks.** `continue-on-error: true` is banned by a grep
  gate in the `quality` job. The only non-gating steps are Codecov
  uploads, non-gating via the action's own `fail_ci_if_error: false`
  (a missing token on a fork PR must not block; the enforced coverage
  steps upstream of each upload are hard gates).
- A job that is not in `ci-status.needs` cannot block a merge. Adding a
  gating job means adding it to `needs` + the `check` list in the same PR.

## Hermetic / reproducible pins

Exact-pinned (change = deliberate PR + Renovate for action SHAs):

- All third-party actions: full commit SHA.
- Foundry `v1.7.1`; forge-std / v4-core / openzeppelin-contracts:
  commit/tag pins in the install steps; the foundry cache key hashes
  `foundry.toml`, `remappings.txt`, and `ci.yml` itself.
- Slither `0.11.6` + solc-select `1.2.0` + solc `0.8.36`
  (`--fail-medium` gate).
- Echidna `v2.3.2`: version-pinned **and** SHA-256-verified.
- Dependencies: `bun install --frozen-lockfile` everywhere (single
  root `bun.lock`); `package.json` ranges are the "latest" policy,
  the lockfile is the reproducibility.

Recorded (floats by design, drift is visible/gated):

- **Bun canary.** `bun@canary` is a floating dist-tag (AGENTS.md).
  Hermeticity mechanism: `.github/actions/setup` records the exact
  resolved `bun --version` in the job summary, keys the install cache
  by it, and **fails if it leaves the recorded `1.4.x` minor line**
  (`tooling/scripts/VERSIONS.md`). Bumping the line = one PR touching
  the setup action's case pattern + VERSIONS.md.
- Node `24` in CI: major-pinned by setup-node; patch floats. Acceptable
  because installs are lockfile-driven.
- Runner-preinstalled tools (ruby/python3 used for YAML parse/coverage
  math): float with the runner image. Their outputs are deterministic
  functions of pinned inputs (workflow YAML, LCOV), so drift surfaces
  as a parse/threshold failure, not silent skew.

Known remaining float: the actionlint job runs
`rhysd/actionlint:1.7.12` by tag, not digest. Tag-pin + Renovate is the
current bar; digest-pinning needs a verified digest and is tracked as
a follow-up, not silently assumed.

## Validating workflow changes locally

```bash
actionlint .github/workflows/*.yml        # if installed
ruby -ryaml -e 'ARGV.each { |f| YAML.load_stream(File.read(f)) }' \
  .github/workflows/*.yml .github/actions/setup/action.yml
grep -rnE 'continue-on-error:[[:space:]]*true' .github/workflows/ .github/actions/
```

The `quality` and `actionlint` jobs run the same checks in CI; run them
locally first so a workflow-only PR is green on arrival.

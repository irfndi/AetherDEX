#!/usr/bin/env bash
# AetherDEX environment bootstrap: make a fresh clone/worktree ready to run
# the dev and test loop, or verify that it already is.
#
#   bash tooling/scripts/bootstrap.sh                fix what is fixable, then verify
#   bash tooling/scripts/bootstrap.sh --check-only   verify only, change nothing
#   bash tooling/scripts/bootstrap.sh --no-install   skip the bun install step
#
# Fixable: uninitialized contracts submodules (including the empty
# .git-only v4-core checkout forge's auto-clone can leave behind, see
# docs/perf-baseline.md "Fresh-clone gotchas"), missing node_modules, and
# the generated web route tree. Everything else (missing bun/node, old
# versions, missing forge) is reported with the exact manual fix.
#
# Binary selection follows tooling/perf/run.sh: prefer the real bun/node
# over PATH shims (for example a vite-plus `vp` shim) that reject this
# repo's `packageManager: bun@canary`.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

MODE="fix"
NO_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --check-only|--check) MODE="check" ;;
    --no-install) NO_INSTALL=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown flag: $arg (try --help)" >&2; exit 2 ;;
  esac
done

ERRORS=0
err() { echo "ERROR: $*" >&2; ERRORS=$((ERRORS + 1)); }
warn() { echo "WARN: $*"; }
ok() { echo "ok: $*"; }

pick_binary() {
  # Prefer a real node/bun over optional shims. $1 = binary name.
  for candidate in "$HOME/.bun/bin/$1" "/opt/homebrew/bin/$1" "$(command -v "$1" 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ] && "$candidate" --version >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  echo ""
}

BUN="$(pick_binary bun)"
NODE="$(pick_binary node)"

echo "== toolchain =="
if [ -z "$BUN" ]; then
  err "bun not found. Install Bun (https://bun.com/docs/installation) or put a real bun binary first on PATH."
else
  BUN_VERSION="$("$BUN" --version 2>/dev/null)"
  echo "bun: $BUN ($BUN_VERSION)"
  BUN_MINOR="$(echo "$BUN_VERSION" | cut -d. -f2 | tr -cd '0-9')"
  BUN_MAJOR="$(echo "$BUN_VERSION" | cut -d. -f1 | tr -cd '0-9')"
  if [ "${BUN_MAJOR:-0}" -lt 1 ] || { [ "${BUN_MAJOR:-0}" -eq 1 ] && [ "${BUN_MINOR:-0}" -lt 4 ]; }; then
    err "bun $BUN_VERSION is too old: package.json engines require bun >=1.4.0 (CI gates the recorded 1.5.x line, tooling/scripts/VERSIONS.md)."
  elif [ "${BUN_MAJOR:-0}" -ne 1 ] || [ "${BUN_MINOR:-0}" -ne 5 ]; then
    warn "bun $BUN_VERSION is outside the recorded 1.5.x CI pin line (tooling/scripts/VERSIONS.md). Local work on >=1.4.0 is fine; CI will gate 1.5.x."
  fi
fi

if [ -z "$NODE" ]; then
  err "node not found. package.json engines require node >=24."
else
  NODE_VERSION="$("$NODE" --version 2>/dev/null)"
  NODE_MAJOR="$(echo "$NODE_VERSION" | tr -cd '0-9.' | cut -d. -f1)"
  echo "node: $NODE ($NODE_VERSION)"
  if [ "${NODE_MAJOR:-0}" -lt 24 ]; then
    err "node $NODE_VERSION is too old: engines require node >=24."
  fi
  # Child processes (vite/vitest shebangs use `env node`) resolve the real node.
  export PATH="$(dirname "$NODE"):$PATH"
fi

if command -v forge >/dev/null 2>&1; then
  ok "forge: $(command -v forge) ($(forge --version 2>/dev/null | head -n 1))"
else
  warn "forge not found: contracts build/test will fail. Install Foundry (https://book.getfoundry.sh/getting-started/installation); CI pins v1.7.1 (tooling/scripts/VERSIONS.md)."
fi

echo "== contracts submodules =="
# path:sentinel pairs. A sentinel file proves the checkout has working-tree
# files, which is exactly what the empty .git-only v4-core checkout lacks.
SUBMODULES=(
  "packages/contracts/lib/forge-std:src/Test.sol"
  "packages/contracts/lib/openzeppelin-contracts:contracts/token/ERC20/ERC20.sol"
  "packages/contracts/lib/v4-core:src/PoolManager.sol"
)

check_submodules() {
  local spec path sentinel
  for spec in "${SUBMODULES[@]}"; do
    path="${spec%%:*}"
    sentinel="${spec#*:}"
    if [ -f "$ROOT/$path/$sentinel" ]; then
      ok "$path populated"
    else
      err "$path is missing or an empty checkout (no $sentinel). Fix: git submodule update --init $path"
    fi
  done
}

fix_submodules() {
  local paths=() spec
  for spec in "${SUBMODULES[@]}"; do
    paths+=("${spec%%:*}")
  done
  echo "initializing submodules: ${paths[*]}"
  if ! git submodule update --init "${paths[@]}"; then
    warn "git submodule update failed (network may be unavailable). Continuing to per-submodule repair."
  fi
  # Empty-checkout repair: forge's auto-clone can fetch objects but leave no
  # working tree. Check out the gitlink SHA recorded in this repo's HEAD.
  local path sentinel sha
  for spec in "${SUBMODULES[@]}"; do
    path="${spec%%:*}"
    sentinel="${spec#*:}"
    if [ ! -f "$ROOT/$path/$sentinel" ]; then
      sha="$(git ls-tree HEAD -- "$path" | awk '{print $3}')"
      if [ -n "$sha" ] && git -C "$ROOT/$path" rev-parse --git-dir >/dev/null 2>&1; then
        echo "repairing empty checkout in $path at gitlink $sha"
        git -C "$ROOT/$path" checkout "$sha" || warn "checkout failed in $path; run: git -C $path checkout $sha"
      fi
    fi
  done
}

echo "== dependencies and codegen =="
check_deps() {
  if [ -d "$ROOT/node_modules" ]; then
    ok "node_modules present"
  else
    err "node_modules missing. Fix: bun install --frozen-lockfile (or run bootstrap without --check-only)"
  fi
  if [ -f "$ROOT/apps/web/src/routeTree.gen.ts" ]; then
    ok "apps/web/src/routeTree.gen.ts present (generated, gitignored)"
  else
    warn "apps/web/src/routeTree.gen.ts missing. Web typecheck/build regenerate it (tsr generate); bootstrap in fix mode generates it now."
  fi
}

fix_deps() {
  if [ "$NO_INSTALL" -eq 1 ]; then
    echo "skipping bun install (--no-install)"
  elif [ -n "$BUN" ]; then
    echo "running: $BUN install --frozen-lockfile"
    "$BUN" install --frozen-lockfile || err "bun install --frozen-lockfile failed; see output above."
  fi
  if [ -x "$ROOT/apps/web/node_modules/.bin/tsr" ]; then
    echo "generating web route tree"
    (cd "$ROOT/apps/web" && ./node_modules/.bin/tsr generate) || warn "tsr generate failed; web typecheck will retry it."
  else
    warn "apps/web/node_modules/.bin/tsr not found; run bun install first, then apps/web typecheck."
  fi
}

if [ "$MODE" = "check" ]; then
  check_submodules
  check_deps
else
  fix_submodules
  fix_deps
  echo "== re-check =="
  check_submodules
  check_deps
fi

if [ "$ERRORS" -gt 0 ]; then
  echo "bootstrap: $ERRORS error(s) above. See docs/runbooks/agent-golden-path.md for the manual steps." >&2
  exit 1
fi

echo "bootstrap: environment ready."
cat <<'NEXT'

Next commands (from the repo root, real bun binary; see the PATH caveat in
docs/runbooks/agent-golden-path.md if `bun run` rejects bun@canary):
  bun run stack:dev    local D1 migrations + web :3000 + api :8080
  bun run check:fast   root+shared+web typecheck + biome (api typecheck excluded)
  bun run test:fast    shared + web vitest suites (api suite excluded)
  bun run verify       full typecheck + lint (CI quality gate, minus the
                       currently-red check:static baseline; see golden path)
NEXT

#!/usr/bin/env bash
# AetherDEX perf harness — one copy-paste entry point, run from the repo root:
#
#   bash tooling/perf/run.sh                  # all sections (a)-(d)
#   bash tooling/perf/run.sh --skip-web --skip-vitest
#   bash tooling/perf/run.sh --check          # also enforce budgets.json + forge gas snapshot
#   bash tooling/perf/run.sh --reps=7         # api microbench replicates (default 5)
#
# Sections:
#   (a) API hot-path microbench   tooling/perf/bench.ts          -> results/api-bench.json
#   (b) Web build time + dist     apps/web `bun run build`       -> results/web-build.log
#   (c) Forge gas snapshot        packages/contracts AetherHook  -> results/forge-gas-current.txt
#   (d) Vitest per-file top-10    web + api workspaces           -> results/vitest-*.json
#
# Prerequisites (once per clone):
#   bun install --frozen-lockfile
#   git submodule update --init packages/contracts/lib/v4-core packages/contracts/lib/openzeppelin-contracts
#   # if lib/v4-core is an empty clone (forge auto-clone without checkout):
#   git -C packages/contracts/lib/v4-core checkout d153b048868a60c2403a3ef5b2301bb247884d46
#
# Timings are machine-relative. On a loaded machine treat absolute numbers as noisy
# (see docs/perf-baseline.md) and re-run on a quiet machine before quoting deltas.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT="${PERF_OUT:-$ROOT/tooling/perf/results}"
mkdir -p "$OUT"

REPS=5
CHECK=0
SKIP_API=0
SKIP_WEB=0
SKIP_FORGE=0
SKIP_VITEST=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK=1 ;;
    --skip-api) SKIP_API=1 ;;
    --skip-web) SKIP_WEB=1 ;;
    --skip-forge) SKIP_FORGE=1 ;;
    --skip-vitest) SKIP_VITEST=1 ;;
    --reps=*) REPS="${arg#--reps=}" ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

pick_binary() {
  # Prefer a real node/bun over optional shims (e.g. vite-plus `vp`) that reject
  # this repo's `packageManager: bun@canary`. $1 = binary name.
  for candidate in "$HOME/.bun/bin/$1" "/opt/homebrew/bin/$1" "$(command -v "$1" 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ] && "$candidate" --version >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  echo "$1"
}

BUN="$(pick_binary bun)"
NODE="$(pick_binary node)"
# Child processes (vite/vitest shebangs use `env node`) should also resolve the real node.
export PATH="$(dirname "$NODE"):$PATH"

CLI_CHECK=""
[ "$CHECK" = 1 ] && CLI_CHECK="--check"

section_codes=""

run_section() {
  local name="$1"; shift
  echo ""
  echo "=== ($name) ==="
  "$@"
  local code=$?
  section_codes="$section_codes $name=$code"
  echo "--- section $name exit=$code ---"
  return 0
}

# (a) API microbench -----------------------------------------------------------
if [ "$SKIP_API" = 0 ]; then
  run_section a "$BUN" tooling/perf/bench.ts --reps="$REPS" --out="$OUT/api-bench.json" $CLI_CHECK
fi

# (b) Web build: official script (tsr generate && tsc --noEmit && vite build) --
if [ "$SKIP_WEB" = 0 ]; then
  if [ -e apps/web/node_modules/.bin/vite ] || [ -e node_modules/.bin/vite ]; then
    CACHE_STATE="cold (no node_modules/.vite before build)"
    [ -d apps/web/node_modules/.vite ] && CACHE_STATE="warm (node_modules/.vite present)"
    echo ""
    echo "=== (b) web build [deps cache: $CACHE_STATE] ==="
    # vite.config.ts refuses production builds without VITE_API_URL. For LOCAL
    # MEASUREMENT ONLY, default it to the dev API origin; never deploy this dist.
    export VITE_API_URL="${VITE_API_URL:-http://localhost:8080}"
    START_MS="$("$BUN" -e 'console.log(Date.now())')"
    (cd apps/web && "$BUN" run build) >"$OUT/web-build.log" 2>&1
    WEB_EXIT=$?
    END_MS="$("$BUN" -e 'console.log(Date.now())')"
    echo "web build exit=$WEB_EXIT wall_ms=$((END_MS - START_MS)) log=$OUT/web-build.log"
    if [ -d apps/web/dist ]; then
      DIST_KB="$(du -sk apps/web/dist | awk '{print $1}')"
      echo "dist total KB=$DIST_KB"
      # sourcemap:true in vite.config.ts inflates dist; report asset bytes separately.
      ASSET_BYTES="$(find apps/web/dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' \) -exec stat -f '%z' {} \; 2>/dev/null | awk '{s+=$1} END {print s+0}')"
      MAP_BYTES="$(find apps/web/dist -type f -name '*.map' -exec stat -f '%z' {} \; 2>/dev/null | awk '{s+=$1} END {print s+0}')"
      echo "dist js/css/html bytes=$ASSET_BYTES sourcemap bytes=$MAP_BYTES"
      GZIP_BYTES="$(find apps/web/dist -type f \( -name '*.js' -o -name '*.css' \) -exec gzip -c {} \; 2>/dev/null | wc -c | awk '{print $1}')"
      echo "dist js/css gzip bytes=$GZIP_BYTES"
      echo "largest dist files:"
      find apps/web/dist -type f -exec stat -f '%z %N' {} \; 2>/dev/null | sort -nr | awk 'NR<=10 {print "  " $0}'
    else
      echo "dist: MISSING (build failed or incomplete — see log tail in docs/perf-baseline.md)"
    fi
    section_codes="$section_codes b=$WEB_EXIT"
  else
    echo ""
    echo "=== (b) web build SKIPPED: vite not installed (run: bun install --frozen-lockfile) ==="
    section_codes="$section_codes b=skip"
  fi
fi

# (c) Forge gas snapshot for the hook swap path --------------------------------
if [ "$SKIP_FORGE" = 0 ]; then
  if command -v forge >/dev/null 2>&1 && [ -f packages/contracts/lib/v4-core/src/interfaces/IPoolManager.sol ]; then
    echo ""
    echo "=== (c) forge gas snapshot (AetherHookTest, fuzz-runs=16, fuzz-seed=42) ==="
    if [ "$CHECK" = 1 ]; then
      (cd packages/contracts && forge snapshot --match-contract AetherHookTest --fuzz-runs 16 --fuzz-seed 42 \
        --check ../../tooling/perf/forge-gas-snapshot.txt) >"$OUT/forge-gas.log" 2>&1
      FORGE_EXIT=$?
      echo "forge snapshot --check exit=$FORGE_EXIT log=$OUT/forge-gas.log"
    else
      (cd packages/contracts && forge snapshot --match-contract AetherHookTest --fuzz-runs 16 --fuzz-seed 42 \
        --snap "$OUT/forge-gas-current.txt") >"$OUT/forge-gas.log" 2>&1
      FORGE_EXIT=$?
      echo "forge snapshot exit=$FORGE_EXIT log=$OUT/forge-gas.log"
      if ! diff -q tooling/perf/forge-gas-snapshot.txt "$OUT/forge-gas-current.txt" >/dev/null 2>&1; then
        echo "GAS DRIFT vs committed tooling/perf/forge-gas-snapshot.txt (diff):"
        diff tooling/perf/forge-gas-snapshot.txt "$OUT/forge-gas-current.txt" || true
      else
        echo "gas snapshot matches committed tooling/perf/forge-gas-snapshot.txt"
      fi
    fi
    section_codes="$section_codes c=$FORGE_EXIT"
  else
    echo ""
    echo "=== (c) forge SKIPPED: forge missing or lib/v4-core not initialized ==="
    echo "    fix: git submodule update --init packages/contracts/lib/v4-core (see header)"
    section_codes="$section_codes c=skip"
  fi
fi

# (d) Vitest per-file top-10 -----------------------------------------------------
if [ "$SKIP_VITEST" = 0 ]; then
  echo ""
  echo "=== (d) vitest per-file runtime ==="
  for ws in web api; do
    VITEST="$ROOT/apps/$ws/node_modules/vitest/vitest.mjs"
    [ -f "$VITEST" ] || VITEST="$ROOT/node_modules/vitest/vitest.mjs"
    if [ -f "$VITEST" ]; then
      echo "--- $ws ---"
      (cd "$ROOT/apps/$ws" && "$NODE" "$VITEST" run --reporter=json --outputFile="$OUT/vitest-$ws.json") \
        >"$OUT/vitest-$ws.log" 2>&1
      VT_EXIT=$?
      echo "$ws vitest exit=$VT_EXIT log=$OUT/vitest-$ws.log"
      "$BUN" tooling/perf/summarize-vitest.ts "$OUT/vitest-$ws.json" --top=10 --strip="$ROOT/" || true
      section_codes="$section_codes d-$ws=$VT_EXIT"
    else
      echo "--- $ws SKIPPED: vitest not installed ---"
      section_codes="$section_codes d-$ws=skip"
    fi
  done
fi

echo ""
echo "=== summary ==="
echo "sections:$section_codes"
echo "results dir: $OUT"

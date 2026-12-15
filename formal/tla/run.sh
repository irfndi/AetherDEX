#!/usr/bin/env bash
# Run every TLA+ spec in this directory with everystate (no Java TLC).
#
# Expectations are part of the check: fixed variants MUST pass, buggy
# variants MUST fail with the named invariant (exit 12), and the
# reachability probes MUST fail with their Never* invariant (proving
# the passing specs are not vacuous). Any mismatch exits nonzero.
#
# Usage:
#   formal/tla/run.sh
# Environment:
#   EVERYSTATE_BIN     path to an everystate binary (skips lookup)
#   EVERYSTATE_VERSION version to `cargo install` if no binary is found
#                      (default: 0.4.11, the researched current release)
set -u
cd "$(dirname "$0")"

failures=0
checks=0

resolve_binary() {
    if [ -n "${EVERYSTATE_BIN:-}" ]; then
        printf '%s' "$EVERYSTATE_BIN"
    elif command -v everystate >/dev/null 2>&1; then
        command -v everystate
    elif [ -x "$HOME/.cargo/bin/everystate" ]; then
        printf '%s' "$HOME/.cargo/bin/everystate"
    elif command -v cargo >/dev/null 2>&1; then
        cargo install --locked "everystate@${EVERYSTATE_VERSION:-0.4.11}" >&2
        printf '%s' "$HOME/.cargo/bin/everystate"
    else
        return 1
    fi
}

BIN="$(resolve_binary)" || {
    echo "error: everystate not found and no cargo to install it." >&2
    echo "install with: cargo install --locked everystate@\${EVERYSTATE_VERSION:-0.4.11}" >&2
    echo "        or:   npm install -g everystate" >&2
    exit 2
}

echo "everystate: $("$BIN" --version) ($BIN)"

# check <label> <spec.tla> <config.cfg> <expected-status> <expected-invariant-or-empty>
check() {
    label="$1"
    spec="$2"
    cfg="$3"
    want_status="$4"
    want_name="$5"
    checks=$((checks + 1))

    out="$("$BIN" -json -config "$cfg" "$spec" 2>/dev/null)"
    code=$?
    status="$(printf '%s' "$out" | grep -o '"status":"[^"]*"' | head -1 | cut -d'"' -f4)"
    name="$(printf '%s' "$out" | grep -o '"name":"[^"]*"' | head -1 | cut -d'"' -f4)"
    distinct="$(printf '%s' "$out" | grep -o '"distinct":[0-9]*' | head -1 | cut -d: -f2)"

    ok=1
    [ "$status" = "$want_status" ] || ok=0
    if [ "$want_status" = "ok" ]; then
        [ "$code" -eq 0 ] || ok=0
    else
        [ "$code" -eq 12 ] || ok=0
        [ "$name" = "$want_name" ] || ok=0
    fi

    if [ "$ok" -eq 1 ]; then
        if [ "$want_status" = "ok" ]; then
            echo "PASS $label (status=ok, distinct=${distinct:-?})"
        else
            echo "PASS $label (expected violation of $want_name, distinct=${distinct:-?})"
        fi
    else
        failures=$((failures + 1))
        echo "FAIL $label (exit=$code status=${status:-?} name=${name:-?}, want status=$want_status name=${want_name:-})" >&2
        echo "  output: $out" >&2
        echo "  rerun without -json for the full trace: $BIN -config $cfg $spec" >&2
    fi
}

check "keeper fixed"        KeeperTriggerSafety.tla  KeeperTriggerSafety.cfg                  ok       ""
check "keeper legacy-buggy" KeeperTriggerSafety.tla  KeeperTriggerSafetyBuggy.cfg             invariant NoUnsafeExecution
check "keeper reachable"    KeeperTriggerSafety.tla  KeeperTriggerSafetyReachability.cfg      invariant NeverExecuted
check "twap-buffer fixed"   TwapBuffer.tla           TwapBuffer.cfg                           ok       ""
check "twap-buffer buggy"   TwapBuffer.tla           TwapBufferBuggy.cfg                      invariant StrictlyIncreasingTs
check "twap-buffer reachable" TwapBuffer.tla         TwapBufferReachability.cfg               invariant NeverFull
check "rebalance atomic"    RebalanceAtomicity.tla   RebalanceAtomicity.cfg                   ok       ""
check "rebalance buggy"     RebalanceAtomicity.tla   RebalanceAtomicityBuggy.cfg              invariant NoStranded
check "rebalance reachable" RebalanceAtomicity.tla   RebalanceAtomicityReachability.cfg       invariant NeverReminted
check "entry-fee fixed"     EntryFeeConservation.tla EntryFeeConservation.cfg                   ok       ""
check "entry-fee buggy-v3"  EntryFeeConservation.tla EntryFeeConservationBuggyV3.cfg              invariant V3ParityFee
check "entry-fee buggy-ceil" EntryFeeConservation.tla EntryFeeConservationBuggyCeil.cfg          invariant RouterFloorFee
check "entry-fee buggy-treasury" EntryFeeConservation.tla EntryFeeConservationBuggyTreasury.cfg  invariant TreasuryImmutable
check "entry-fee reachable" EntryFeeConservation.tla EntryFeeConservationReachability.cfg         invariant NeverFeeCharged
check "chain-isolation fixed" MultiChainIsolation.tla MultiChainIsolation.cfg                     ok       ""
check "chain-isolation buggy-leak" MultiChainIsolation.tla MultiChainIsolationBuggyLeak.cfg       invariant NoCrossChainLeak
check "chain-isolation buggy-overwrite" MultiChainIsolation.tla MultiChainIsolationBuggyOverwrite.cfg invariant StoredTagMatchesKey
check "chain-isolation reachable" MultiChainIsolation.tla MultiChainIsolationReachability.cfg    invariant NeverCoexist
check "hook-wraparound fixed" HookBufferWraparound.tla HookBufferWraparound.cfg                    ok       ""
check "hook-wraparound buggy-saturate" HookBufferWraparound.tla HookBufferWraparoundBuggySaturate.cfg invariant CumCongruentMod
check "hook-wraparound buggy-stale" HookBufferWraparound.tla HookBufferWraparoundBuggyStale.cfg   invariant NoStaleUse
check "hook-wraparound buggy-overwritten" HookBufferWraparound.tla HookBufferWraparoundBuggyOverwritten.cfg invariant NoServedOverwritten
check "hook-wraparound reachable" HookBufferWraparound.tla HookBufferWraparoundReachability.cfg   invariant NeverBothWrapped

if [ "$failures" -ne 0 ]; then
    echo "run.sh: $failures of $checks check(s) failed" >&2
    exit 1
fi
echo "run.sh: all $checks checks matched expectations"

# formal/tla — TLA+ specs for keeper / TWAP / rebalance / fee / chain / buffer invariants

Formal models of AetherDEX's highest-risk money/custody and automation invariants, checked with
[everystate](https://github.com/mattzcarey/everystate) — a Rust TLA+ model checker
(TLC-compatible `.tla`/`.cfg` input, no Java needed). This directory is
documentation/tooling only: no product code is changed here, and the specs model
the contracts/services named below rather than modifying them.

## Run

```sh
formal/tla/run.sh
```

`run.sh` resolves an `everystate` binary (`$EVERYSTATE_BIN`, then `PATH`, then
`~/.cargo/bin/everystate`, then `cargo install --locked everystate@${EVERYSTATE_VERSION:-0.4.11}`),
runs all 23 checks below with `-json`, and exits nonzero if any expectation
mismatches. Fixed variants must pass; buggy variants must fail (exit 12) with
the named invariant; reachability probes must fail with their `Never*`
invariant, proving the passing checks are not vacuous.

Single check by hand:

```sh
everystate -config formal/tla/TwapBufferBuggy.cfg formal/tla/TwapBuffer.tla
```

CI-ready form (sketch — pin actions per the repo's SHA-pinning policy when
wiring the real workflow):

```yaml
- run: cargo install --locked everystate@0.4.11
- run: formal/tla/run.sh
```

Verified locally on 2026-12-13 (original three specs) and re-verified
2026-12-15 (all six): everystate 0.4.11 at `~/.cargo/bin/everystate`
(cargo 1.99.1, macOS arm64), `formal/tla/run.sh` exit 0 with all 23 checks
matching in ~1.6s. Negative gating verified the same day:
`EVERYSTATE_BIN=/bin/false formal/tla/run.sh` exits 1 (23 of 23 checks
failed; `/bin/false` does not exist on this host, so each check exits 127).
At research time Context7 returned no everystate entry, so install/CLI
facts were verified against the upstream README and crates.io instead.
Exit codes: 0 = ok, 12 = invariant violated (same as TLC), 75 = incomplete
(successor not fully specified).

## Specs

| Spec                       | Invariant (promise)                                                                                                                                                                                            | Fixed variant must | Buggy variant must                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `KeeperTriggerSafety.tla`  | `NoUnsafeExecution`: keeper executes only when spot **and** TWAP breach, the TWAP reading is fresh, and ≥2 observations back it                                                                                | pass               | violate `NoUnsafeExecution`                                                           |
| `TwapBuffer.tla`           | `StrictlyIncreasingTs`, `CumulativeConsistent`, `CountBounded`, `HeadBounded`: stored timestamps strictly increase, each cumulative delta is `prevTick * elapsed`, ≤ CAP entries, head in bounds               | pass               | violate `StrictlyIncreasingTs`                                                        |
| `RebalanceAtomicity.tla`   | `NoStranded`, `NotBothAlive`, `RemintedHasNewPosition`: proceeds never stranded without a live position                                                                                                        | pass               | violate `NoStranded`                                                                  |
| `EntryFeeConservation.tla` | `FeeLeGross`, `FeePlusNetEqualsGross`, `NoFeeBelow1000`, `RouterFloorFee`, `V3ParityFee`, `TreasuryBalEqualsFees`, `TreasuryImmutable`: every deposit path charges exactly `floor(gross/1000)` to the treasury | pass               | violate `V3ParityFee` / `RouterFloorFee` / `TreasuryImmutable` (one buggy cfg each)   |
| `MultiChainIsolation.tla`  | `StoredTagMatchesKey`, `DisjointPayloads`, `NoCrossChainLeak`: same ident on two chains stays in disjoint chain-qualified slots and queries never return another chain's payload                               | pass               | violate `NoCrossChainLeak` / `StoredTagMatchesKey` (one buggy cfg each)               |
| `HookBufferWraparound.tla` | `CumCongruentMod`, `DeltaConsistentMod`, `RecoverableDeltaCorrect`, `NoStaleUse`, `NoServedOverwritten`: int56 cumulative wraps mod 2^56, ring overwrites oldest, stale/overwritten reads refused              | pass               | violate `CumCongruentMod` / `NoStaleUse` / `NoServedOverwritten` (one buggy cfg each) |

Each spec takes one Boolean `.cfg` constant selecting fixed vs buggy behavior
(`FixedMode` / `AtomicMode`), so the fixed/buggy difference is a small,
reviewable delta in the same module instead of a copied file. The three new
specs enable several buggy behaviours in the single buggy mode and isolate
each with its own cfg/invariant pair (5 + 4 + 5 checks respectively, hence
23 total with the original 9), so every named bug keeps its own
counterexample instead of racing to be reported first.

## Fixed vs legacy (G2.5) — and a discrepancy to sync

The brief for this directory (and `AGENTS.md` line 19 / plan §9 G2.5) describes
the current oracle as sampling per-swap _execution_ prices, which is unsafe.
At HEAD (`8b1299f94`) that is no longer what the code does:
`packages/contracts/src/hook/AetherHook.sol` already samples the pool's
terminal spot tick from `slot0` (lines 29–36, 192–198), time-weights it in
`_recordObservation` (lines 329–368), and floors negative divisions in
`getTwapTick` (lines 244–265) — landed in `f6477671e` (#306). The exploration
plan text still describes the pre-fix defect, so the docs are stale relative
to the code.

Accordingly: the **legacy/buggy** variants here model the pre-G2.5 behavior as
described in AGENTS.md/plan (execution-price sample, no freshness/count gate,
zero-elapsed observations stored, multi-transaction rebalance), and the
**fixed** variants model the design the current code implements. This
directory does not sync the stale prose — that is an owner docs decision
outside this scope — but reviewers should not read "legacy" as a claim about
HEAD's `AetherHook.sol`.

## New specs (2026-12-15): fixed = intended design, buggy = current HEAD residuals

Two of the three new specs exist because research found the intended invariant
is **not yet true at HEAD** on one path each. Their fixed modes model the
locked design; their buggy modes model today's code. A green fixed run must
therefore not be read as "the product satisfies this" for those two:

- **Entry fee (a).** Fixed: router double-sided, router single-sided and the
  v3 zap all charge `floor(gross/1000)` (10 bps on 10_000, `AetherRouter.sol:41,44,595`;
  per-token charges at `:253-254` double-sided and `:307` single-sided), fee +
  net = gross, no fee below gross 1000, treasury balance = sum of fees,
  treasury immutable (`immutable` at `:47`, no setter at `:29`). Buggy-v3 models
  current `AetherV3ZapExecutor.zap` (`AetherV3ZapExecutor.sol:88-150`: pulls
  `amountIn`, swaps, mints, refunds — no fee call, no treasury in its
  constructor `:77-81`), i.e. the documented 0% v3 leakage
  (`docs/research/revenue-trust.md` Part A, `unit-economics.md` §1.3).
  Buggy-ceil models rounding the fee up instead of flooring; buggy-treasury
  models reintroducing a treasury setter (the surface removed from the hook at
  `AetherHook.sol:23-26`). Swaps model the fee-free non-deposit entry points
  (`AetherRouter.sol:137-217`, header `:30`) and must charge 0 (`OnlyDepositsCharged`).
- **Chain isolation (b).** Fixed: keys are `<<chain, ident>>`, as in the D1
  schemas (`tokens` PK `(chain_id, address)`, `migrations/0003...:128`; `pools`
  PK `(chain_id, pool_id)`, `0005...:20`; `transactions` UNIQUE
  `(chain_id, tx_hash)`, `0005...:45`) and the qualified KV keys
  (`price:${chainId}:${address}`, `keeper-twap.ts:88-89`). Buggy models the one
  residual unqualified key found at HEAD: `poolSpot:${poolId}` (written
  `cron-handler.ts:435`, read for trigger evaluation at
  `queue-handler.ts:424,676`) — deterministic V4 pool ids collide across
  chains, so one chain's spot payload overwrites and is read as another's.
- **Buffer wraparound (c).** Here fixed _does_ model HEAD: the contract wraps
  (`unchecked` accumulation, `AetherHook.sol:368-370`), overwrites the oldest
  ring slot (`:374-379`), extrapolates in `_observeCumulative` (`:395-399`)
  and reverts for pre-buffer targets (`:406`); the keeper freshness gate that
  refuses the extrapolation tail is `evaluateTwapFreshness`
  (`keeper-twap.ts:60-81`). Buggy variants are plausible regressions
  (saturating instead of wrapping cumulative; reading the stale tail;
  serving an overwritten target), **not** claims about current code. `tot` is a
  ghost unwrapped total carried only to state `cum = Wrap(tot)`.

One everystate quirk shapes the wraparound spec: sticky flags use
`x' = IF x THEN TRUE ELSE e` instead of `x' = x \/ e`, because everystate
0.4.11 fails successor generation for the disjunction form (exit 75,
reproduced on a minimal spec: `flag' = flag \/ TRUE` is "not completely
specified", the IF form checks fine). Semantically identical.

## Expected counterexamples (observed 2026-12-13, everystate 0.4.11)

- **Keeper, legacy** — `NoUnsafeExecution` violated in 4 steps: `MoveSpot`
  (spot 1→2, at/after trigger) → `RecordObs` (execution-price sample makes
  twap = 2 instantly, `obsCount = 1`, `breachStreak = 1`) → `KeeperExecute`
  with `unsafeExec = TRUE` (only one observation backs the "TWAP"). In fixed
  mode the same prefix is harmless: twap stays 1 until the streak reaches 2.
- **TWAP buffer, buggy** — `StrictlyIncreasingTs` violated in 3 steps: two
  `RecordObs` at `now = 0` store two observations both stamped `ts = 0`.
  Fixed mode folds the second sample into the newest slot instead.
- **Rebalance, buggy** — `NoStranded` violated in 3 steps: `Close`
  (old position gone) → `Fail` (`phase = "Failed"`, `stranded = TRUE`, no
  position minted). Fixed mode has no observable intermediate state: the
  single `AtomicRebalance` step ends `Reminted` with the new position alive.

- **Entry fee, buggy-v3** — `V3ParityFee` violated in 2 steps: one `Charge`
  on `v3zap` with gross 1000 records fee 0 (current zap behaviour) where the
  floor fee is 1. **Buggy-ceil** — `RouterFloorFee` violated in 2 steps:
  router charge on gross 1 ceils to fee 1 (also caught by `NoFeeBelow1000` in
  the fixed invariant set). **Buggy-treasury** — `TreasuryImmutable` violated
  in 2 steps by the hypothetical setter.
- **Chain isolation, buggy-leak** — `NoCrossChainLeak` violated in 3 steps:
  `Write` chain 1 ident "A" → `Query` chain 2 ident "A" returns chain 1's
  payload (`leaked = TRUE`). **Buggy-overwrite** — `StoredTagMatchesKey`
  violated in 2 steps: a chain-2 write lands tagged 2 in the single
  unqualified slot.
- **Wraparound, buggy-saturate** — `CumCongruentMod` violated in 7 steps:
  tick 2 at ts 0, record at ts 4 charges delta 8; true total 8 wraps to −8
  (mod 16) but saturation stores 7. **Buggy-stale** — `NoStaleUse` violated
  in 9 steps: newest observation ts 1 read at now 5 (age 4 > window 3) is
  used anyway, exactly the extrapolated tail `keeper-twap.ts:73-79` refuses.
  **Buggy-overwritten** — `NoServedOverwritten` violated in 9 steps: four
  records wrap the 3-slot ring (oldest retained ts becomes 1), then a query
  for target 0 — strictly older than the buffer, the `AetherHook.sol:406`
  revert case — is served instead of refused.

Full traces: rerun any buggy config without `-json` (see hint printed by
`run.sh`). Distinct-state counts from the same runs (2026-12-15 for the new
specs): keeper fixed 180, twap-buffer fixed 15,931, rebalance fixed 2
(atomicity collapses the model to Idle → Reminted; the buggy variant is
where the behavior lives), entry-fee fixed 204, chain-isolation fixed 72,
hook-wraparound fixed 159,973 (generated 1,409,998 in ~1s; the reachability
probe reaches both `cumWrapped` and `ringWrapped` in one 9-step trace:
tick-2 records at ts 0/2/3/4 give tot 8 → cum −8 in a wrapped ring).

## Mapping to code

- (a) `NoUnsafeExecution` ↔ `_validateTrigger`/`_evaluateTrigger` in
  `packages/contracts/src/tpsl/AetherTPSL.sol` (dual spot+TWAP breach;
  oracle revert ⇒ skip, never execute spot-alone) and the
  `twap_unavailable` fail-loud path in
  `apps/api/src/services/verification.service.ts` (`verifyTrigger`).
- (b) `StrictlyIncreasingTs` / `CumulativeConsistent` / bounds ↔
  `_recordObservation` in `packages/contracts/src/hook/AetherHook.sol`
  (same-timestamp fold, `(index + 1) % 1024` ring advance,
  `count` capped at 1024, `tickCumulative += lastTick * elapsed`).
- (c) `NoStranded` ↔ `rebalancePosition` in
  `packages/contracts/src/position/AetherPositionManager.sol` (close, take,
  and re-mint inside one `unlock` callback; post-unlock min/max checks revert
  and unwind the whole transaction).
- (d) `RouterFloorFee` / `V3ParityFee` / `TreasuryBalEqualsFees` /
  `TreasuryImmutable` ↔ `_chargeEntryFee` in `AetherRouter.sol:594-600`
  (called per token at `:253-254` and `:307`; the v3 zap has no counterpart
  call — `AetherV3ZapExecutor.sol:88-150`), mirrored arithmetically in Lean
  `Fee.lean` (`protocolFee_add_amountAfterFee`, aggregate
  `totalProtocolFee_add_totalAmountAfterFee`).
- (e) `StoredTagMatchesKey` / `DisjointPayloads` / `NoCrossChainLeak` ↔ the
  `(chain_id, …)` primary/unique keys in `apps/api/migrations/0003,0005` and
  the `chain_id`-filtered queries in `apps/api/src/db/queries.ts:35,73,117,127`,
  plus KV keys `price:${chainId}:…` / `twap:${chainId}:…:window`
  (`keeper-twap.ts:88-89`) — and, for the buggy variant, the unqualified
  `poolSpot:${poolId}` key (`cron-handler.ts:435`, `queue-handler.ts:424,676`).
- (f) `CumCongruentMod` / `DeltaConsistentMod` / `RecoverableDeltaCorrect` /
  `NoServedOverwritten` ↔ `_recordObservation` + `_observeCumulative` in
  `AetherHook.sol:342-432` (unchecked wrap `:368-370`, ring overwrite
  `:374-379`, older-than-buffer revert `:406-407`,
  extrapolation `:395-399`); `NoStaleUse` ↔ `evaluateTwapFreshness` in
  `apps/api/src/services/keeper-twap.ts:60-81` (age ∈ [0, window]).

## Limitations (what these models do not prove)

- They verify the _models_, not byte-for-byte equivalence with the Solidity/
  TypeScript. Conformance of a real execution trace against a spec
  (`everystate conform`) is possible future work, not done here.
- Scale abstractions: buffer CAP = 4 (on-chain 1024), prices 0..3, streak ≥ 2
  stands in for time-weighted persistence (window/liquidity sizing stays an
  economic decision), nonnegative ticks only in `TwapBuffer.tla`, one trigger
  direction folded in, single pool/position, and a single-threaded keeper
  (concurrent keeper races are not modeled).
- New-spec abstractions: wraparound MOD = 16 stands in for 2^56 (signed
  −8..7), CAP = 3, ticks −2..2, window 3s, and a ghost unwrapped `tot` the
  contract derives only implicitly; no uint32 timestamp wrap. Entry-fee gross
  values are the boundary set {0, 1, 999, 1000, 1999, 2000, 5000} with a
  capped treasury balance, one charge event at a time (a double-sided deposit
  is two events), and uint256 `gross * 10` overflow out of scope as in Lean.
  Chain isolation covers 2 chains × 2 identifiers with payloads reduced to
  their chain tag, and one store standing in for every key family (D1 tables,
  price/TWAP/`poolSpot` KV); per-family schemas are cited in the spec header,
  not re-proven here.
- `CHECK_DEADLOCK FALSE` everywhere: these bounded models have legitimate
  terminal states, so deadlock is not a failure signal here.
- Liveness/fairness ("a legitimately triggered order eventually executes")
  is represented only by the reachability probes, not temporal properties.

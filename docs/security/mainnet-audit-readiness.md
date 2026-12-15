# Mainnet audit readiness — contracts scope, invariants, known risks

|            |                                                                                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status** | Audit-prep packet prepared alongside the v4 zap salt/custody hardening PR. This is **not** an audit report; no external audit has been performed and nothing is deployed.                                                                                                                |
| **Date**   | 2026-12-15                                                                                                                                                                                                                                                                               |
| **Base**   | `main` @ `dd5bdaf6bc2816185ae17cbe95a7f8af790e05e8` (this PR's branch base, fetched from `origin/main`)                                                                                                                                                                                  |
| **Head**   | The audit commit is the **merge commit of this PR** — a document committed inside the PR cannot contain its own SHA. At engagement: replace this cell with the full merge-commit SHA, tag it (e.g. `audit-YYYY-MM-DD`), and give auditors that exact tree. Do not audit a moving branch. |
| **Scope**  | `packages/contracts/src/**` only (13 files, 2,625 lines incl. interfaces). Off-chain keeper/API/web trust issues are inventoried in `docs/research/{next-steps,feature-integrity,revenue-trust,lp-profitability}.md` and summarized as known risks in §6.                                |

---

## 1. How to reproduce the build and tests (auditor onboarding)

Toolchain observed for this packet: Foundry `forge 1.7.1`, Slither `0.11.6` (matches the CI pin in
`.github/workflows/ci.yml`), Solidity `0.8.36`. Build settings are canonical in
`packages/contracts/foundry.toml`: optimizer on, `optimizer_runs = 1000`, `via_ir = true`,
`evm_version = "cancun"`, `auto_detect_remappings = false` (remappings are declared in
`packages/contracts/remappings.txt`).

```bash
git clone <repo> && git checkout <audit-commit-sha>
git submodule update --init packages/contracts/lib/v4-core   # pinned d153b048868a60c2403a3ef5b2301bb247884d46
cd packages/contracts
~/.foundry/bin/forge test                                      # full suite (see §5 for recorded results)
~/.foundry/bin/forge fmt --check src/router/AetherRouter.sol \
    test/unit/AetherRouterSaltCustody.t.sol test/unit/AetherRouter.t.sol
slither src/router/AetherRouter.sol --exclude-dependencies \
  --filter-paths "lib|test|script|out|cache"
```

Vendored dependencies (not in audit scope, but version-pinned by submodule):
`lib/v4-core` @ `d153b048…`, `lib/forge-std` @ `ebc60f50…`, `lib/openzeppelin-contracts` @ `77bc5642…`.
Auditors should confirm the submodule SHAs in the pinned tree match this table before starting.

## 2. Contracts in scope and custody map

| File (lines)                                                                                         | Role                                                                                                      | Who owns the underlying position / funds between transactions                                                                                                                      |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/router/AetherRouter.sol` (764)                                                                  | V4 swaps + double-sided liquidity + single-sided zap; immutable 10 bps entry fee; router ownership ledger | **The router contract** is the PoolManager position owner; the user holds a non-transferable ledger entry (`positionOwner`/`positionLiquidity`). Custody-adjacent — see §6 K1.     |
| `src/router/AetherV3ZapExecutor.sol` (223)                                                           | V3 single-sided zap via canonical v3 router + v3 position manager; shared 10 bps fee library              | The user directly (canonical v3 NFT minted to `msg.sender`). Genuinely non-custodial.                                                                                              |
| `src/position/AetherPositionManager.sol` (346) + `src/interfaces/IAetherPositionManager.sol` (75)    | V4 position manager issuing a transferable ERC721 receipt per position; atomic rebalance                  | The manager contract is the PoolManager owner; the receipt holder controls removal/rebalance and receives proceeds. Receipt-mediated custody. **Charges no protocol fee** (§6 K2). |
| `src/tpsl/AetherTPSL.sol` (440)                                                                      | TP/SL orders; keeper-callable execution gated by on-chain spot + TWAP recheck                             | No custody between executions; proceeds are paid directly to `order.owner` subject to `minAmountOut`. Standing ERC20 allowance to the TPSL contract is the trust surface.          |
| `src/hook/AetherHook.sol` (474) + `AetherHookAddressMiner.sol` (44) + `IAetherHook.sol` (19)         | Oracle-only hook (no fee/admin surface); 1024-slot time-weighted tick observation buffer                  | Holds no funds and no positions.                                                                                                                                                   |
| `src/factory/AetherFactory.sol` (135) + `IAetherFactory.sol` (51)                                    | Pool creation wrapped around PoolManager `initialize`                                                     | No custody (creation pulls no tokens).                                                                                                                                             |
| `src/lib/Errors.sol` (34), `src/types/PoolKey.sol` (7), `src/interfaces/IAetherPoolManager.sol` (13) | Shared errors / types                                                                                     | —                                                                                                                                                                                  |

## 3. The defect this PR fixes (verified reproduction)

### 3.1 Pre-fix behavior (base `dd5bdaf6b`)

Verified by reading base code and by a failing-first Foundry run (§5):

- The web v4 zap builder encodes a constant caller salt `bytes32(0)`
  (`apps/web/src/lib/v4-liquidity.ts:139` at base).
- `AetherRouter._positionId` hashed only `(poolId, tickLower, tickUpper, salt)` — no owner
  (base `AetherRouter.sol` `_positionId`, `addLiquidity` guard, `addLiquiditySingleSided` guard).
- Both deposit entry points reverted `PositionAlreadyOwned` when that id already had an owner.
- The caller salt was also presented verbatim to the PoolManager, so the underlying
  PoolManager position key `(router, poolId, tickLower, tickUpper, salt)` was likewise global.

Consequence: **any second deposit for the same pool + range + salt — by any user, through either
deposit entry point — reverted.** With the web's constant zero salt, the first router position in
a given pool+range permanently blocked every other user (and the same user's repeat deposit)
for that range while it remained open.

### 3.2 Exploitability assessment

- **Direct fund theft: not found.** Removal required a ledger-owner match, and the PoolManager
  position could only be decreased by its owner (the router, acting on the ledger owner's
  instruction). No path let a second user withdraw, redirect, or re-attribute the first user's
  principal.
- **Griefing / liveness (the real defect): exploitable at tiny cost.** An attacker who observes a
  victim's pending zap (or simply wants to squat a canonical range) can deposit a minimal-liquidity
  position with salt `0` for the same pool+range first — paying the 0.1% fee on a dust amount —
  and the victim's transaction then reverts `PositionAlreadyOwned`, burning gas. While the
  squatter's position stays open, that pool+range is unusable through the router for everyone.
  This is a permanent-until-exit denial of service on the primary liquidity journey, not merely a
  cosmetic collision.

### 3.3 Fix shipped in this PR (`AetherRouter.sol` only)

The caller-supplied salt is redefined as a **caller salt** and namespaced by the depositing owner;
external function signatures and structs are unchanged:

- Effective PoolManager salt: `keccak256(abi.encode(owner, callerSalt))`, presented to the
  PoolManager on mint and removal.
- Ledger id: `keccak256(abi.encode(poolId, owner, tickLower, tickUpper, callerSalt))`, exposed
  via the new additive view `getPositionId(...)`; `getEffectiveSalt(owner, callerSalt)` is also
  exposed (both are pure, stateless derivations — no new storage).
- Semantics: distinct owners using salt `0` now mint distinct ledger entries **and** distinct
  PoolManager positions. A repeat deposit by the same owner with the same caller salt + range
  **tops up** the same position (tracked liquidity accumulates; the 10 bps fee is charged per
  deposit event). Two distinct positions for one owner in the same pool+range require distinct
  caller salts. `addLiquidity` and `addLiquiditySingleSided` share this namespace.
- `removeLiquidity` takes the **original caller salt**, re-derives both ids from `msg.sender`,
  and now also rejects removals exceeding tracked ledger liquidity before calling the PoolManager.
- New additive event `PositionOpened(owner, positionId, effectiveSalt)`, emitted once at position
  creation (not on top-ups), so indexers can join PoolManager `ModifyLiquidity` events on the
  effective salt instead of the caller salt.

### 3.4 Decision record (alternatives considered)

| Option                                                                                      | Verdict                     | Reason                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Owner-namespaced deterministic salt + top-up (shipped)**                               | **Chosen**                  | Fixes cross-user collision in both ledger and PoolManager; repeat deposits work with the existing web builder untouched (its constant `0` caller salt is now namespaced by the wallet); removal API unchanged (caller re-presents the same caller salt); no new storage; ABI signatures preserved.                                                            |
| B. Per-call unique salt from `keccak(owner, callerSalt, nonce)` with a stored nonce counter | Rejected for this PR        | Every deposit would create a distinct PoolManager position, but `removeLiquidity` identifies a position only by `(pool, ticks, callerSalt)` — with several live positions under one caller salt it could not select which one to remove without a new list/lookup API or FIFO removal semantics. Strictly more ABI/state surface to solve the same collision. |
| C. Delegate zaps to `AetherPositionManager` (NFT custody)                                   | Deferred (future migration) | The manager has no swap leg (it cannot zap single-sided), charges no protocol fee, and migrating the web builder is a separate product change. It remains the long-term answer to the custody divergence in §6 K1, but it is not a minimal hardening fix.                                                                                                     |
| D. Owner-scope the ledger id only, keep presenting the raw caller salt to the PoolManager   | Rejected                    | Two owners' liquidity would merge into one underlying PoolManager position while the ledger attributed it separately — commingled fee accrual and removal accounting. The PoolManager salt must be namespaced too.                                                                                                                                            |

### 3.5 Storage, ABI, and migration implications

- **Storage layout: unchanged.** No state variables were added or reordered (`positionOwner` /
  `positionLiquidity` keep their slots; the derivation is pure). There is no proxy/upgrade path —
  the router is deployed as a plain contract.
- **Function ABI: unchanged signatures** (including the v4-core `ModifyLiquidityParams` struct with
  its `salt` field, now interpreted as a caller salt). Additive only: `getPositionId`,
  `getEffectiveSalt`, and the `PositionOpened` event.
- **Semantic breaking change (redeploy required):** ledger keys and PoolManager salts derive
  differently, so positions opened under the old derivation are **not reachable** through a router
  deployed with the new code (the new router is also a different PoolManager position owner).
  Migration for any pre-existing deployment: **fully exit open router positions through the old
  router first**, then deploy the new router and repoint builders/indexers. Indexers must switch
  to `getPositionId(owner, …)` and join PoolManager events via `PositionOpened.effectiveSalt`.
  Per `docs/research/next-steps.md`, nothing is deployed to mainnet today, so the practical cost
  is testnet exits only — but auditors should verify no live deployment exists at engagement time.
- **Web impact: none required.** No web file changes in this PR (the dispatch named
  `apps/web/src/lib/liquidity.ts`; the salt actually lives in `apps/web/src/lib/v4-liquidity.ts`,
  and it needs no edit — its constant zero caller salt is simply namespaced on-chain now).

## 4. Invariant catalogue (auditor test map)

Each invariant lists its primary test(s). "Pinned" means an executed test asserts it on the audit tree.

**Salt & custody (this PR — `test/unit/AetherRouterSaltCustody.t.sol`, 9 tests)**

- I-1. Two owners depositing with the same caller salt (`0`) into the same pool+range succeed via
  both entry points, with distinct ledger ids and distinct PoolManager salts.
  (`test_addLiquidity_crossUserZeroSalt_bothMintDistinctSalts`,
  `test_singleSided_crossUserZeroSalt_bothZapDistinctSalts`)
- I-2. Same owner + same caller salt + same range accumulates one position (top-up), including
  cross-function (add → zap); distinct caller salts isolate distinct positions.
  (`test_addLiquidity_sameUserZeroSaltRepeat_topUpsExistingPosition`,
  `test_addLiquidity_sameUserDistinctCallerSalts_isolatedPositions`,
  `test_crossFunctionTopUp_addThenZap_samePosition`)
- I-3. Removal by a non-owner, or with a caller salt the owner never minted, reverts
  `UnauthorizedPosition`; removal beyond tracked liquidity reverts `InvalidLiquidityDelta`;
  partial removal preserves ownership/remainder and presents the mint-time effective salt;
  full removal frees the `(owner, callerSalt)` slot for reuse by any owner.
  (`test_removeLiquidity_authorizationAccountingAndSlotReuse`)
- I-4. `PositionOpened` fires exactly once per position at creation, carrying
  `getEffectiveSalt(owner, callerSalt)`; top-ups do not re-emit.
  (`test_positionOpened_emittedOnceAtCreation_notOnTopUp`)
- I-5. The legacy unscoped ledger id has no owner attributed under it post-fix (same test as I-1).

**Protocol fee (`test/unit/AetherRouter.t.sol`, `test/fuzz/AetherRouterFeeFuzz.t.sol`,
`test/unit/AetherV3ZapExecutorFee.t.sol`, plus I-guards in the salt suite)**

- I-6. Each deposit charges exactly `floor(gross * 10 / 10_000)` per input token to the immutable
  treasury, directly (router retains zero fee balance); gross `< 1000` pays zero; exactly `1000`
  pays `1`. (`test_addLiquidity_chargesExactPointOnePercentToTreasury`,
  `test_entryFee_floorBoundary_below1000Free_at1000PaysOne`, fee fuzz suites)
- I-7. Across multiple owners sharing caller salt `0` plus same-owner top-ups, treasury receipts
  equal the sum of per-deposit floored fees per token, per-deposit user net spend equals the fee
  (zero-consumption mint), and tracked liquidity stays attributed per owner.
  (`testFuzz_treasuryEqualsSumOfFlooredFeesAcrossOwnersAndTopUps`, 1000 fuzz runs)
- I-8. Swaps and removals charge no protocol fee; a zap whose `swapAmountIn` fits the gross but
  not the post-fee net reverts `InvalidAmount`. (existing router/fee suites)

**Position manager (`test/unit/AetherPositionManager.t.sol`, unchanged by this PR)**

- I-9. Each mint receives a fresh tokenId and uses salt `bytes32(tokenId)`; the PoolManager
  position belongs to the manager, the receipt to the recipient; approved operators may act but
  proceeds always pay the current receipt owner; transfer of the receipt transfers authority.
- I-10. Rebalance closes and re-mints atomically under one unlock, enforces caller min/max caps,
  and preserves unrelated pre-existing manager balances.

**TP/SL + hook + factory (existing suites; auditors should re-verify, not trust this summary)**

- I-11. TP/SL execution is permissionless to call but re-verifies spot and TWAP on-chain, pays
  only `order.owner`, and respects `minAmountOut`/deadline. (`AetherTPSL.t.sol`,
  `AetherTPSL.execution.t.sol`, `AetherTPSLTriggerFuzz.t.sol`)
- I-12. Hook TWAP: cumulative ticks are monotonic/time-weighted; invariants in
  `AetherHookInvariants.t.sol` (256 runs × 128k calls) plus the Echidna harness (§5).
- I-13. Factory `createPool` is duplicate-safe and validates ordering/fee/price bounds.

## 5. Verification record for this PR (2026-12-15, base `dd5bdaf6b`)

| Check                                 | Exact command (from `packages/contracts/`)                                                                                   | Result                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproduction (pre-fix)                | `forge test --match-contract AetherRouterSaltCustodyTest` (initial 3-test version, before the router change)                 | **3 failed with `PositionAlreadyOwned()`** — cross-user zero-salt add, same-user repeat add, cross-user zero-salt zap. This is the §3 defect demonstrated on unmodified base code.                                                                                                                                                          |
| Scoped router tests (post-fix)        | `forge test --match-contract AetherRouter`                                                                                   | **51 passed, 0 failed** (40 existing `AetherRouterTest` incl. the two tests whose hand-computed positionId was updated to the owner-bound formula + 2 fee-fuzz + 9 new salt/custody tests)                                                                                                                                                  |
| Full forge suite                      | `~/.foundry/bin/forge test`                                                                                                  | **223 passed, 0 failed, 0 skipped (16 suites)**                                                                                                                                                                                                                                                                                             |
| Formatting                            | `forge fmt --check` on the three touched `.sol` files                                                                        | Clean after `forge fmt` on the new test file (router + updated existing test were already formatted)                                                                                                                                                                                                                                        |
| Coverage (scoped)                     | `forge coverage --match-contract AetherRouter --ir-minimum --report summary`                                                 | `AetherRouter.sol`: **98.79% lines (245/248), 96.08% statements, 78.95% branches, 100% functions** under router-matching tests. `--ir-minimum` is required: plain coverage disables `viaIR` and the enlarged `addLiquidity` encode hits "stack too deep" — auditors should confirm the production `via_ir` build is the reference artifact. |
| Slither (changed contract)            | `slither src/router/AetherRouter.sol --exclude-dependencies --filter-paths "lib\|test\|script\|out\|cache"` (Slither 0.11.6) | **0 results — 0 High, 0 Medium, 0 Low, 0 Informational**                                                                                                                                                                                                                                                                                    |
| Slither (supplementary, unchanged PM) | `slither src/position/AetherPositionManager.sol …`                                                                           | 7 results: **0 High, 0 Medium**, 4 Low (`reentrancy-benign` ×2 on the `_unlockActive` unlock pattern; `block-timestamp` ×3 deadline comparisons), 3 Informational (`low-level-calls` ×2 native payouts + 1 grouping). Pre-existing; see §6 K7. Not changed by this PR.                                                                      |

The Echidna harness at `test/echidna/AetherDEXEchidnaHarness.sol` (config `echidna.yaml`: property
mode, fixed seed `20261215`, 50k transactions, seqLen 60) already covers router fee accounting
across repeated deposits; auditors should run a fresh campaign on the pinned tree:
`echidna . --config test/echidna/echidna.yaml --contract AetherDEXEchidnaHarness` (see
`test/echidna/README.md` for the exact CI invocation).

**Known verification gap (honest):** all router tests above use mock PoolManagers. There is no
fork test in this PR replaying web-builder calldata against a real PoolManager. A fork validation
(two wallets, zero caller salt, same pool+range, through both deposit paths and a removal) is a
pre-mainnet gate — see §7.

## 6. Known risks and auditor focus areas

Ordered by audit relevance. Research depth behind each item is in the linked research docs.

- **K1 — Custody claims vs. custody reality (decision gate).** Router-path positions are
  ledger entries in the router (non-transferable, invisible in Uniswap UIs), PM-path positions
  are receipt-mediated, and only the v3 zap path is canonical-NFT non-custodial. Any blanket
  "non-custodial" product copy is overbroad until the paths converge. This PR hardens attribution
  within the ledger model; it does **not** change custody. Auditors: confirm the intended
  disclosure matches §2 exactly. (Research: `revenue-trust.md` §B1, `feature-integrity.md` §3.)
- **K2 — Fee coverage asymmetry (owner decision, must precede immutable deploy).** The immutable
  10 bps fee is charged on `AetherRouter` deposits and on `AetherV3ZapExecutor` zaps (shared
  `ProtocolFee` library), but `AetherPositionManager.mintPosition`/`rebalancePosition` charge 0%,
  and direct Uniswap deposits charge 0% by construction. Also note the fee base: it is charged on
  the gross maximum presented (`amount0Max`/`amount1Max`/`amountIn`), with refunds net of fee —
  loose builder maximums raise the effective rate above 10 bps of deployed capital. Adding a fee
  to the PM would change its constructor/interface and is deliberately **not** decided here.
  (Research: `revenue-trust.md` Part A, `next-steps.md` §4.2.)
- **K3 — Residual owner surface.** The only `onlyOwner` function in `src/` is
  `AetherV3ZapExecutor.rescueTokens(token, to, amount)`, which can sweep any ERC20 balance the
  executor holds to any address (`AetherV3ZapExecutor.sol`, `rescueTokens`). It must be owned by
  the treasury multisig from genesis or removed before mainnet. Router/Factory/TPSL inherit
  `Ownable` with no fee-relevant `onlyOwner` functions today, but ownership should still transfer
  to the multisig at genesis (the router constructor comment reserves it for future governance).
- **K4 — Deployment script gaps.** `script/Deploy.s.sol` deploys Hook/Factory/Router/PositionManager
  but contains **no `AetherTPSL` deployment path**. It requires only a non-zero treasury
  (`Deploy.s.sol:99-100`, still carrying `TODO(#314)`), and `script/Verify.s.sol:60` requires only
  that the treasury address contains code — **neither script verifies the treasury is a multisig**
  or checks any threshold. Because the router's treasury is immutable, a wrong/single-key choice
  is a one-way door (fix = redeploy + migration, as in §3.5). Robinhood PoolManager addressing in
  the script is still TODO/default (§7).
- **K5 — Keeper key operations.** The off-chain keeper holds a general-purpose signing key
  (Workers secret). Contract-side bounds (dual-trigger recheck, owner-only proceeds) prevent
  proceed redirection or forced early execution, but key compromise can still drain the keeper's
  own gas balance, spam reverting executions, and time valid executions adversarially within
  user bounds. No rotation/funding-cap runbook exists in-repo. (Research: `revenue-trust.md` §B2.)
- **K6 — Hook TWAP extrapolation.** `AetherHook` extrapolates the newest tick forward for targets
  at/after the last observation, by design; the keeper-side freshness guard landed separately
  (#353). Auditors should trace exactly which consumers rely on freshness and confirm the
  on-chain TPSL gate cannot be satisfied by an extrapolated stale TWAP in combination with a
  manipulated spot print.
- **K7 — PositionManager patterns to re-verify.** The benign-reentrancy Slither lows concern the
  `_unlockActive` flag intentionally toggled around `poolManager.unlock`, and the native-currency
  low-level calls pay only the receipt owner. Rebalance also has **no swap leg**: re-minting an
  out-of-range (single-asset) position in-range depends on closed proceeds plus caller-funded
  top-ups within caps — composition risk is a functional (not theft) concern. Fee-growth returns
  from `modifyLiquidity` are intentionally unused in PM paths; confirm no accounting depends on them.
- **K8 — Router settlement relies on the real PoolManager.** The new pre-unlock tracked-liquidity
  check hardens the ledger against a permissive PM, but principal amounts still come from PM
  deltas, and the zap path's call-scoped settlement (`_settleCallScoped`, dust refunds vs
  pre-call balances) has only been exercised against mocks (§5 gap). Fork-test it.
- **K9 — No production deployment, monitoring, or incident runbook.** Per `next-steps.md` §0/§3:
  all production addresses are empty, the multisig does not exist yet, alerting constants have no
  paging consumer, and Terms/Privacy/risk disclosures are absent. The audit engagement letter
  should state explicitly which of these are conditions precedent to mainnet funds.

## 7. Audit-prep checklist (conditions for engagement)

**Commit & build**

- [ ] Pin the exact audit commit (§0 Head cell) and tag it; audit no other tree.
- [ ] `git submodule update --init` reproduces the pinned `lib/` SHAs in §1.
- [ ] `forge build` from a clean checkout succeeds with the §1 settings; record artifact hashes.
- [ ] Full `forge test` green on the pinned tree; Echidna campaign run (§5); Slither 0.11.6 run
      recorded with the CI filter (`.github/workflows/ci.yml` contracts job).

**Scope & invariants**

- [ ] Scope limited to §2 files; vendored `lib/` excluded except version confirmation.
- [ ] Invariants in §4 re-verified by auditors independently (not by trusting this packet),
      with particular attention to I-1…I-8 (salt/fee) and the I-11 dual-trigger gate.
- [ ] Fork validation on a real PoolManager (testnet): two funded wallets, web-builder calldata
      with caller salt `0`, same pool+range through `addLiquiditySingleSided` and `addLiquidity`,
      partial + full removals, treasury balance deltas checked on-chain.

**Decisions required before mainnet (from §6)**

- [ ] K1: custody disclosure copy approved per path (router ledger vs PM receipt vs v3 NFT).
- [ ] K2: fee-coverage decision recorded (charge PM path or accept router/zap-only coverage;
      gross-max fee base accepted or builders tightened).
- [ ] K3/K4: treasury multisig (threshold ≥ 2) deployed **before** router deployment; `Ownable`
      ownership (incl. `rescueTokens`) transferred to it at genesis; `Deploy.s.sol`/`Verify.s.sol`
      extended to assert multisig identity/threshold and to deploy `AetherTPSL`; Robinhood
      PoolManager/StateView addresses filled from the official deployment.
- [ ] K5: keeper rotation/funding-cap runbook written; keeper wallet funded minimally.
- [ ] §3.5: if any testnet router positions exist, exit them through the old router before
      deploying the hardened router; indexer switched to owner-bound ids + `PositionOpened` joins.

**Operations**

- [ ] Monitoring/alerting consumer wired (there are alert constants without a pager today).
- [ ] Incident-response and D1-backup runbooks exist under `docs/runbooks/`.
- [ ] Public disclosure channel / bug-bounty placeholder published; unaudited-status notice live
      until the engagement closes.
- [ ] This packet's Head cell and the engagement letter carry the same full SHA.

---

_Companion research (in-repo): `docs/research/next-steps.md` (go-live reconciliation),
`docs/research/feature-integrity.md` (journey audit), `docs/research/revenue-trust.md` (fee/trust
analysis), `docs/research/lp-profitability.md` (LP economics). Where this packet and the research
docs disagree on current code, the code at the pinned audit commit wins — re-verify line citations
(`file:line`) against that tree._

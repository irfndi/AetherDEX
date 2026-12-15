# AetherDEX Smart Contracts

A lean spot DEX built on Uniswap V4.

## Architecture

- **AetherHook**: Oracle-only V4 hook recording a v3-style TWAP (pool-state tick) observation buffer for keeper-safe TP/SL. Phase 4: protocol fee admin/accrual removed — the hook holds no funds and has no owner
- **AetherRouter**: User-facing router (swap, zap, and compatibility add/remove liquidity). Charges a flat, immutable 0.1% protocol ENTRY fee on liquidity deposits (addLiquidity / addLiquiditySingleSided), transferred directly to the immutable treasury; swaps, removals, rebalance, and TP/SL stay fee-free
- **AetherPositionManager**: ERC721 receipt manager for transferable, owner-authorized V4 positions
- **AetherFactory**: Deterministic pool deploys via CREATE2

## Stack

- Solidity 0.8.36 (no Vyper — dropped for simpler audit surface)
- Foundry (forge, cast, anvil)
- Uniswap V4-core (vendored at lib/v4-core)
- OpenZeppelin v5

## Vendored dependencies (canonical copies)

Exactly three vendored copies compile. `remappings.txt` declares them and
`auto_detect_remappings = false` in `foundry.toml` stops vendored libs from
exporting their own nested remappings into the build:

| Consumed as                | Canonical copy                          | Pin                                       |
| -------------------------- | --------------------------------------- | ----------------------------------------- |
| `@openzeppelin/contracts/` | `lib/openzeppelin-contracts/contracts/` | submodule `77bc5642` (see pin note below) |
| `@uniswap/v4-core/`        | `lib/v4-core/`                          | submodule `d153b048` (v4-core 1.0.2)      |
| `forge-std/`               | `lib/forge-std/src/`                    | submodule `ebc60f50` (post-v1.12.0)       |

Setup is a plain (non-recursive) init — nested copies are never compiled, so
`--recursive` only pulls ≥11 MB of dead duplicates:

```bash
git submodule update --init packages/contracts/lib   # from repo root
forge remappings   # must print exactly the three mappings in remappings.txt
```

What the nested copies are (present only after a recursive init; none of them
is in the import graph of `src/` + `test/` + `script/` — verified by scanning
every import: the graph's 72 lib files all come from the three canonical
copies above, and the only aliases exercised are the three declared ones):

- `lib/v4-core/lib/forge-std` (`1de6eecf`, v1.9.3-era), `lib/v4-core/lib/openzeppelin-contracts`
  (`dbb6104`, v5.0.2), `lib/v4-core/lib/solmate` (`4b47a19`)
- `lib/openzeppelin-contracts/lib/{forge-std (v1.9.6), erc4626-tests, halmos-cheatcodes}`

Before `auto_detect_remappings = false`, auto-detection additionally exported
eight aliases for these nested copies (`ds-test/` into v4-core's nested
forge-std, `solmate/`, `erc4626-tests/`, `halmos-cheatcodes/`, `v4-core/`,
`openzeppelin-contracts/`, and `@ensdomains/` + `hardhat/` into nonexistent
`node_modules/` dirs). None had a single import in our graph; all eight are
now gone from `forge remappings` output.

Notes and follow-ups (not done here — they need submodule surgery):

- **solmate / PoolManager stay out of the graph.** v4-core's `PoolManager.sol`
  is the only vendored file with an exact `pragma solidity 0.8.26`, and it (plus
  `ProtocolFees.sol`, the only graph-adjacent `solmate/` importer) is imported
  by nothing in `src/`/`test/`/`script/`. Pinned solc 0.8.36 satisfies every
  pragma actually in the graph (project `^0.8.36`/`^0.8.31`; v4-core
  `^0.8.0`–`^0.8.24`; OpenZeppelin `^0.8.20`; forge-std `>=0.6.2 <0.9.0`).
  If PoolManager ever enters the graph, first promote solmate to a canonical
  top-level copy (`forge install transmissions11/solmate@4b47a19038b798b4a33d9749d25e570443520647`,
  add `solmate/=lib/solmate/` to `remappings.txt`, add the matching CI install
  line), and only then deinit the nested copies
  (`git -C lib/v4-core submodule deinit lib/forge-std lib/openzeppelin-contracts lib/solmate`).
  Persistently deleting nested copies for all cloners would require vendoring
  v4-core as plain files (`forge install --no-git` style) instead of a submodule.
- **OpenZeppelin pin divergence.** The submodule gitlink `77bc5642` is a
  post-v5.5.0 main-branch snapshot (`package.json` still says 5.5.0; its tree
  differs from the v5.5.0 tag), while CI installs the released v5.5.0
  (`@v5.5.0` = `fcbae539`). Align by checking out `fcbae539` in the submodule
  and committing the gitlink (CI parity), or by pinning CI to `77bc5642`.
- CI already installs only the three canonical copies (`forge install --no-git`,
  `.github/workflows/ci.yml`), so it needs no change for the above; its cache
  key hashes `foundry.toml`/`remappings.txt`, so it self-invalidates.

## Commands

```bash
forge build          # Compile
forge test           # Run tests
forge coverage       # Coverage report (target >90%)
forge fmt            # Format
forge script script/Deploy.s.sol --rpc-url sepolia --broadcast  # Deploy to Sepolia
```

## Deployment (Phase 4 — issue #314)

`script/Deploy.s.sol` is env-driven so the same script deploys to Sepolia (default) or
Robinhood Chain (and any future Uniswap-v4 network). `script/Verify.s.sol` is a read-only
post-deploy gate for the immutable Phase-4 shape.

| Env var                                                                                    | Required | Notes                                                           |
| ------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------- |
| `DEPLOYER_PRIVATE_KEY`                                                                     | yes      | broadcast EOA; also the CREATE2 hook deployer                   |
| `AETHERDEX_TREASURY`                                                                       | yes      | fee treasury multisig — **config, not a secret**                |
| `POOL_MANAGER`                                                                             | no       | target network's V4 PoolManager (defaults to canonical Sepolia) |
| `NETWORK_NAME`                                                                             | no       | label echoed in the summary (default `Sepolia`)                 |
| `AETHERDEX_PROTOCOL_FEE_BPS`                                                               | no       | entry fee in bps (default `10` = locked 0.1%)                   |
| `AETHERDEX_HOOK` / `AETHERDEX_FACTORY` / `AETHERDEX_ROUTER` / `AETHERDEX_POSITION_MANAGER` | no       | reuse an already-deployed contract instead of redeploying       |

```bash
# Deploy (Sepolia)
DEPLOYER_PRIVATE_KEY=0x.. AETHERDEX_TREASURY=0x.. \
  forge script script/Deploy.s.sol --rpc-url sepolia --broadcast --verify

# Deploy (Robinhood Chain) — TODO(#314): supply the network's POOL_MANAGER + RPC alias
DEPLOYER_PRIVATE_KEY=0x.. AETHERDEX_TREASURY=0x.. POOL_MANAGER=0x.. NETWORK_NAME=RobinhoodChain \
  forge script script/Deploy.s.sol --rpc-url <robinhood-rpc> --broadcast --verify

# Verify the deployed immutable shape (read-only): asserts router PROTOCOL_FEE_BPS()==10,
# treasury/wiring, and the audited oracle-only hook runtime code hash.
AETHERDEX_ROUTER=0x.. AETHERDEX_HOOK=0x.. AETHERDEX_TREASURY=0x.. \
  AETHERDEX_HOOK_CODE_HASH=0x.. \
  forge script script/Verify.s.sol --rpc-url <target>
```

The Deployment Summary logged by `Deploy.s.sol` is the source for the `apps/api` contract
bindings (`ROUTER_ADDRESS`, `FACTORY_ADDRESS`, `AETHER_HOOK_ADDRESS`, `POSITION_MANAGER_ADDRESS`,
`POOL_MANAGER_ADDRESS`, `TREASURY_ADDRESS`). Post-#315 the protocol fee is an **immutable 0.1%
router entry fee** (`AetherRouter.PROTOCOL_FEE_BPS == 10`, immutable treasury) and `AetherHook`
is oracle-only — the exact shape `Deploy.s.sol` constructs and `Verify.s.sol` gates.

## Layout

```
src/
├── hook/          # V4 hooks
├── router/        # User-facing router
├── factory/       # Pool factory
├── position/      # ERC721 receipt-position manager
├── lib/           # Shared libraries (Errors)
├── types/         # Type definitions
└── interfaces/    # Contract interfaces

test/
├── unit/          # Unit tests
├── integration/   # Integration tests
└── fuzz/          # Fuzz tests

script/            # Deployment scripts
```

## Security

- Test coverage target: >90%
- Slither static analysis in CI
- Echidna fuzzing (planned)
- Audit required before mainnet deployment

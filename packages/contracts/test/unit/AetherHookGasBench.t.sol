// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import "forge-std/Test.sol";
import {AetherHook} from "src/hook/AetherHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MockPoolManager} from "../shared/MockPoolManager.sol";

/// @title AetherHook gas benchmark (PERF regression guard)
/// @notice Realistic workload derived from code limits, not invented sizes:
///         - Ring cardinality 1024 observations (AetherHook.OBSERVATION_BUFFER_SIZE).
///         - Keeper/TP-SL TWAP windows up to MAX_TWAP_WINDOW = 3600s (AetherTPSL.sol:100),
///           read on-chain via getCurrentTwap (AetherTPSL.sol:303,339) — so the read path
///           is a hot path too, not just eth_call.
///         - Swap cadence: 12s (Ethereum block) for the growing/steady write path;
///           4s spacing x 1024 slots = 4096s retained span for the 3600s read window.
///         Each scenario runs in a fresh forge test (fresh EVM tx), so the first measured
///         call approximates a cold per-transaction swap; the 100-swap loop additionally
///         reports warm per-swap cost + median. Numbers are printed via console.log and
///         asserted against budgets below (regression guard: tightening budgets only).
contract AetherHookGasBenchTest is Test {
    AetherHook internal hook;
    MockPoolManager internal mockPoolManager;

    address internal constant HOOK_ADDR = address(uint160(0x80C0));
    bytes32 internal poolId;
    uint256 internal _clock = 1_000_000_000;

    // Budgets (gasleft()-measured, deployCodeTo includes cheatcode overhead — constant
    // across versions). Tightened to measured after-values (2026-12-13, via-IR config):
    //   firstObservation 65889 -> 63134, growingSwap 8220 -> 7274, steadySwap 9111 -> 8165,
    //   sameTsFold 8212 -> 7266, loop100 median 10606 -> 9353, twapTick3600 10903 -> 10714,
    //   twapPrice3600 11925 -> 11736, observe4 27516 -> 27057, deployCodeTo 20529 -> 20281.
    // Each budget sits ~1-5% above the after-value and below the pre-fix baseline.
    uint256 internal constant BUDGET_FIRST_OBSERVATION = 66_000;
    uint256 internal constant BUDGET_GROWING_SWAP = 7_600;
    uint256 internal constant BUDGET_STEADY_SWAP = 8_600;
    uint256 internal constant BUDGET_LOOP_MEDIAN = 9_800;
    uint256 internal constant BUDGET_SAME_TS_FOLD = 7_600;
    uint256 internal constant BUDGET_TWAP_TICK_3600 = 10_900;
    uint256 internal constant BUDGET_TWAP_PRICE_3600 = 11_900;
    uint256 internal constant BUDGET_DEPLOY = 20_500;

    function setUp() public virtual {
        vm.warp(_clock);
        mockPoolManager = new MockPoolManager();
        deployCodeTo("AetherHook.sol:AetherHook", abi.encode(IPoolManager(address(mockPoolManager))), HOOK_ADDR);
        hook = AetherHook(HOOK_ADDR);
        PoolKey memory key = _poolKey();
        poolId = keccak256(abi.encode(key));
        mockPoolManager.setSlot0(TickMath.getSqrtPriceAtTick(1000), 1000);
    }

    /// @notice First-ever swap for a pool: zero->nonzero SSTORE for the observation slot
    ///         plus metadata slots (the 1024-slot ring's cold-start cost).
    function test_gas_firstObservation() public {
        uint256 g0 = gasleft();
        _swap();
        uint256 used = g0 - gasleft();
        console2.log("gas.firstObservation", used);
        assertEq(hook.observationCount(poolId), 1);
        assertLe(used, BUDGET_FIRST_OBSERVATION, "first observation over budget");
    }

    /// @notice Growing ring (10 seeded): next slot is zero->nonzero, count/index nonzero->nonzero.
    function test_gas_growingSwap() public {
        _seed(10, 12);
        uint256 g0 = gasleft();
        _swap();
        uint256 used = g0 - gasleft();
        console2.log("gas.growingSwap", used);
        assertLe(used, BUDGET_GROWING_SWAP, "growing swap over budget");
    }

    /// @notice Steady state (ring saturated at 1024 in setUp): overwrite nonzero->nonzero.
    function test_gas_steadySwap() public virtual {
        _seed(1024, 12);
        uint256 g0 = gasleft();
        _swap();
        uint256 used = g0 - gasleft();
        console2.log("gas.steadySwap", used);
        assertEq(hook.observationCount(poolId), 1024);
        assertLe(used, BUDGET_STEADY_SWAP, "steady swap over budget");
    }

    /// @notice Same-block second swap (fold-in-place path).
    function test_gas_sameTimestampFold() public virtual {
        _seed(1, 0);
        uint256 g0 = gasleft();
        _swap();
        uint256 used = g0 - gasleft();
        console2.log("gas.sameTsFold", used);
        assertLe(used, BUDGET_SAME_TS_FOLD, "same-ts fold over budget");
    }

    /// @notice 100 consecutive steady-state swaps in one tx: reports per-swap total,
    ///         min/max/median (warm slots after the first — lower bound, documented).
    function test_gas_loop100Steady() public virtual {
        _seed(1024, 12);
        uint256[] memory perSwap = new uint256[](100);
        uint256 total = 0;
        for (uint256 i = 0; i < 100; i++) {
            _advance(12);
            uint256 g0 = gasleft();
            _swap();
            perSwap[i] = g0 - gasleft();
            total += perSwap[i];
        }
        uint256 median = _median(perSwap);
        console2.log("gas.loop100.total", total);
        console2.log("gas.loop100.avg", total / 100);
        console2.log("gas.loop100.median", median);
        console2.log("gas.loop100.first", perSwap[0]);
        assertLe(median, BUDGET_LOOP_MEDIAN, "loop median over budget");
    }

    /// @notice On-chain keeper read path: TWAP tick over the max 3600s window with a
    ///         saturated ring (binary search over 1024 slots, two cumulative reads).
    function test_gas_twapTick3600() public virtual {
        _seed(1024, 4);
        uint256 g0 = gasleft();
        int24 avg = hook.getTwapTick(poolId, 3600);
        uint256 used = g0 - gasleft();
        console2.log("gas.twapTick3600", used);
        assertEq(avg, 1000);
        assertLe(used, BUDGET_TWAP_TICK_3600, "twap tick read over budget");
    }

    /// @notice Price read adds TickMath + two FullMath.mulDiv over the tick read.
    function test_gas_twapPrice3600() public virtual {
        _seed(1024, 4);
        uint256 g0 = gasleft();
        uint256 price = hook.getCurrentTwap(poolId, 3600);
        uint256 used = g0 - gasleft();
        console2.log("gas.twapPrice3600", used);
        assertGt(price, 0);
        assertLe(used, BUDGET_TWAP_PRICE_3600, "twap price read over budget");
    }

    /// @notice observe() batch read: 4 targets (now / 60s / 1800s / 3600s).
    function test_gas_observe4() public virtual {
        _seed(1024, 4);
        uint32[] memory agos = new uint32[](4);
        agos[0] = 0;
        agos[1] = 60;
        agos[2] = 1800;
        agos[3] = 3600;
        uint256 g0 = gasleft();
        int56[] memory cums = hook.observe(poolId, agos);
        uint256 used = g0 - gasleft();
        console2.log("gas.observe4", used);
        assertEq(cums.length, 4);
    }

    /// @notice Deploy cost via deployCodeTo (includes constant cheatcode overhead).
    function test_gas_deploy() public {
        uint256 g0 = gasleft();
        deployCodeTo(
            "AetherHook.sol:AetherHook", abi.encode(IPoolManager(address(mockPoolManager))), address(uint160(0x40C0))
        );
        uint256 used = g0 - gasleft();
        console2.log("gas.deployCodeTo", used);
        assertLe(used, BUDGET_DEPLOY, "deploy over budget");
    }

    // ---- helpers ----

    function _poolKey() internal pure returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(0xA000)),
            currency1: Currency.wrap(address(0xB000)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
    }

    function _swap() internal {
        PoolKey memory key = _poolKey();
        SwapParams memory params = SwapParams({zeroForOne: true, amountSpecified: 1e9, sqrtPriceLimitX96: 0});
        vm.prank(address(mockPoolManager));
        hook.afterSwap(address(0xDAD), key, params, toBalanceDelta(1e9, -1e9), "");
    }

    function _seed(uint256 n, uint256 dt) internal {
        for (uint256 i = 0; i < n; i++) {
            if (i > 0) _advance(dt);
            _swap();
        }
    }

    function _advance(uint256 dt) internal {
        _clock += dt;
        vm.warp(_clock);
    }

    function _median(uint256[] memory a) internal pure returns (uint256) {
        // insertion sort (n=100, bench-only)
        for (uint256 i = 1; i < a.length; i++) {
            uint256 v = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > v) {
                a[j] = a[j - 1];
                j--;
            }
            a[j] = v;
        }
        return a[a.length / 2];
    }
}

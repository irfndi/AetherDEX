// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import "forge-std/Test.sol";
import {AetherHook} from "src/hook/AetherHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {MockPoolManager} from "../shared/MockPoolManager.sol";

/// @title AetherHook Swap-Delta Fuzz Tests
/// @notice Bugs these catch:
///         - The oracle-only hook silently skimming swap output or charging a
///           swap fee (`afterSwap` delta != 0, `beforeSwap` fee/delta != 0) for
///           some direction/amount combination — Phase 4 removed hook fees, and
///           any regression here taxes every swap.
///         - Observations being recorded for degenerate deltas (zero input,
///           zero output, or reserves moving the wrong way for the direction):
///           garbage samples poison the TWAP the keeper trusts for TP/SL.
///         - The recorded tick diverging from the pool's terminal slot0 tick.
contract AetherHookSwapDeltaFuzzTest is Test {
    AetherHook hook;
    MockPoolManager mockPoolManager;

    address constant HOOK_ADDR = address(uint160(0x80C0));
    address constant TOKEN0 = address(0xA000);
    address constant TOKEN1 = address(0xB000);

    bytes32 poolId;

    function setUp() public {
        vm.warp(1_000_000_000);
        mockPoolManager = new MockPoolManager();
        deployCodeTo("AetherHook.sol:AetherHook", abi.encode(IPoolManager(address(mockPoolManager))), HOOK_ADDR);
        hook = AetherHook(HOOK_ADDR);
        poolId = keccak256(abi.encode(_testPoolKey()));
    }

    /// @notice For any direction/amounts/tick, `afterSwap` returns its selector with a
    ///         zero delta and records exactly the terminal slot0 tick.
    function testFuzz_afterSwap_neverAltersSwapOutput(
        bool zeroForOne,
        uint128 amountInRaw,
        uint128 amountOutRaw,
        int24 tickRaw
    ) public {
        uint128 amountIn = uint128(bound(amountInRaw, 1, 1e18));
        uint128 amountOut = uint128(bound(amountOutRaw, 1, 1e18));
        int24 tick = int24(bound(int256(tickRaw), -200_000, 200_000));

        mockPoolManager.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);

        BalanceDelta delta = zeroForOne
            ? toBalanceDelta(int128(amountIn), -int128(amountOut))
            : toBalanceDelta(-int128(amountOut), int128(amountIn));

        vm.prank(address(mockPoolManager));
        (bytes4 selector, int128 hookDelta) =
            hook.afterSwap(address(0xDAD), _testPoolKey(), _swapParams(zeroForOne), delta, "");

        assertEq(selector, hook.afterSwap.selector, "afterSwap must return its own selector");
        assertEq(hookDelta, 0, "hook must never alter swap output (oracle-only)");
        assertEq(hook.observationCount(poolId), 1, "non-degenerate swap must record one observation");
        (,, int24 recordedTick,) = hook.observationAt(poolId, 0);
        assertEq(recordedTick, tick, "recorded tick must be the terminal slot0 tick");
    }

    /// @notice For any inputs, `beforeSwap` charges no fee and applies no delta.
    function testFuzz_beforeSwap_chargesNoFeeAndZeroDelta(bool zeroForOne, int256 amountSpecifiedRaw, int24 tickRaw)
        public
    {
        int24 tick = int24(bound(int256(tickRaw), -200_000, 200_000));
        mockPoolManager.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);

        SwapParams memory params = SwapParams({
            zeroForOne: zeroForOne, amountSpecified: bound(amountSpecifiedRaw, -1e18, 1e18), sqrtPriceLimitX96: 0
        });

        vm.prank(address(mockPoolManager));
        (bytes4 selector, BeforeSwapDelta delta, uint24 fee) =
            hook.beforeSwap(address(0xDAD), _testPoolKey(), params, "");

        assertEq(selector, hook.beforeSwap.selector, "beforeSwap must return its own selector");
        assertEq(BeforeSwapDeltaLibrary.getSpecifiedDelta(delta), 0, "beforeSwap specified delta must be zero");
        assertEq(BeforeSwapDeltaLibrary.getUnspecifiedDelta(delta), 0, "beforeSwap unspecified delta must be zero");
        assertEq(fee, 0, "hook must charge no swap fee");
    }

    /// @notice Degenerate deltas (zero in, zero out, or wrong-way reserves for the
    ///         direction) must record NO observation — `amountIn > 0 && amountOut > 0`
    ///         gating in both directions.
    function testFuzz_afterSwap_degenerateDeltas_recordNothing(
        bool zeroForOne,
        uint8 modeRaw,
        uint128 amountRaw,
        int24 tickRaw
    ) public {
        uint8 mode = uint8(bound(uint256(modeRaw), 0, 2));
        uint128 amount = uint128(bound(amountRaw, 1, 1e18));
        int24 tick = int24(bound(int256(tickRaw), -200_000, 200_000));
        mockPoolManager.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);

        BalanceDelta delta;
        if (mode == 0) {
            // Zero output side.
            delta = zeroForOne ? toBalanceDelta(int128(amount), 0) : toBalanceDelta(0, int128(amount));
        } else if (mode == 1) {
            // Zero input side.
            delta = zeroForOne ? toBalanceDelta(0, -int128(amount)) : toBalanceDelta(-int128(amount), 0);
        } else {
            // Wrong-way reserves: input side negative, output side positive.
            delta = zeroForOne
                ? toBalanceDelta(-int128(amount), int128(amount))
                : toBalanceDelta(int128(amount), -int128(amount));
        }

        vm.prank(address(mockPoolManager));
        hook.afterSwap(address(0xDAD), _testPoolKey(), _swapParams(zeroForOne), delta, "");

        assertEq(hook.observationCount(poolId), 0, "degenerate swap must not record an observation");
    }

    function _testPoolKey() internal pure returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(TOKEN0),
            currency1: Currency.wrap(TOKEN1),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
    }

    function _swapParams(bool zeroForOne) internal pure returns (SwapParams memory) {
        return SwapParams({zeroForOne: zeroForOne, amountSpecified: int256(1e9), sqrtPriceLimitX96: 0});
    }
}

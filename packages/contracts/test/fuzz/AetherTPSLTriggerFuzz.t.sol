// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import "forge-std/Test.sol";
import {AetherTPSL} from "src/tpsl/AetherTPSL.sol";
import {IAetherHook} from "src/hook/IAetherHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {MockPoolManager} from "../shared/MockPoolManager.sol";

/// @title MockHookForTriggerFuzz
/// @notice Controllable IAetherHook stub: TWAP price is whatever the fuzz test sets.
contract MockHookForTriggerFuzz is IAetherHook {
    uint256 private _twapPrice;

    function setTwapPrice(uint256 price) external {
        _twapPrice = price;
    }

    function getCurrentTwap(bytes32, uint32) external view returns (uint256) {
        return _twapPrice;
    }

    function getCurrentTwapInverted(bytes32, uint32) external view returns (uint256) {
        if (_twapPrice == 0) return 0;
        return 1e36 / _twapPrice;
    }

    function getLatestObservation(bytes32) external view returns (uint32, int56, int24) {
        return (0, 0, 0);
    }
}

/// @title AetherTPSL Trigger + Validation Fuzz Tests
/// @notice Bugs these catch:
///         - The `_evaluateTrigger` direction table inverting TP/SL or
///           zeroForOne/oneForZero: the keeper would execute on the wrong side
///           (sell into strength on a stop-loss) or never trigger. The model
///           below is the table from `AetherTPSL._evaluateTrigger` written out
///           independently — TP zeroForOne triggers when price FALLS through
///           the trigger, TP oneForZero when it RISES, SL mirrored.
///         - The dual trigger degrading to spot-only (TWAP leg dropped): a
///           flash-loan spot spike would execute orders the TWAP never confirmed.
///         - `createOrder` validation accepting out-of-range slippage/TWAP
///           windows or zero amounts (keeper-unsafe orders), rejecting valid
///           ones, reordering the checks, or storing fields/id sequences wrong.
contract AetherTPSLTriggerFuzzTest is Test {
    AetherTPSL tpsl;
    MockPoolManager mockPoolManager;
    MockHookForTriggerFuzz mockHook;

    address constant OWNER = address(0x1000);
    address constant USER = address(0x2000);
    address constant TOKEN0 = address(0xA000);
    address constant TOKEN1 = address(0xB000);

    function setUp() public {
        vm.warp(1_000_000_000);
        mockPoolManager = new MockPoolManager();
        mockHook = new MockHookForTriggerFuzz();
        tpsl = new AetherTPSL(IPoolManager(address(mockPoolManager)), IAetherHook(address(mockHook)), OWNER);
    }

    /// @notice `isTriggered` must equal the independent dual-trigger model for every
    ///         (orderType, direction, spot tick, TWAP, trigger) combination.
    function testFuzz_isTriggered_matchesDualTriggerModel(
        uint8 orderTypeRaw,
        bool zeroForOne,
        int24 tickRaw,
        uint256 twapRaw,
        uint256 triggerRaw
    ) public {
        AetherTPSL.OrderType orderType = AetherTPSL.OrderType(bound(uint256(orderTypeRaw), 0, 1));
        int24 tick = int24(bound(int256(tickRaw), -20_000, 20_000));
        uint256 twapPrice = bound(twapRaw, 1, 2e18);
        uint256 triggerPrice = bound(triggerRaw, 1, 3e18);

        mockPoolManager.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);
        mockHook.setTwapPrice(twapPrice);

        vm.prank(USER);
        uint256 orderId = tpsl.createOrder(_params(orderType, zeroForOne, triggerPrice, _testPoolKey()));

        uint256 spotPrice = _priceX18AtTick(tick);
        bool expected;
        if (orderType == AetherTPSL.OrderType.TAKE_PROFIT) {
            expected = zeroForOne
                ? (spotPrice <= triggerPrice && twapPrice <= triggerPrice)
                : (spotPrice >= triggerPrice && twapPrice >= triggerPrice);
        } else {
            expected = zeroForOne
                ? (spotPrice >= triggerPrice && twapPrice >= triggerPrice)
                : (spotPrice <= triggerPrice && twapPrice <= triggerPrice);
        }

        assertEq(tpsl.isTriggered(orderId), expected, "dual-trigger model mismatch");
        assertEq(tpsl.checkTrigger(orderId), expected, "checkTrigger must agree with isTriggered");
    }

    /// @notice `createOrder` must revert with the first violated check (contract
    ///         order: amount, slippage, TWAP window, trigger price, zero currency)
    ///         or store exactly the fuzzed fields with sequential ids.
    function testFuzz_createOrder_validationAndStorage(
        uint128 amountInRaw,
        uint256 slippageRaw,
        uint32 twapWindowRaw,
        uint256 triggerRaw,
        bool zeroCurrency0,
        bool zeroForOne,
        uint8 orderTypeRaw
    ) public {
        uint128 amountIn = uint128(bound(uint256(amountInRaw), 0, 1e18));
        uint256 slippageBps = bound(slippageRaw, 0, 1000);
        uint32 twapWindow = uint32(bound(uint256(twapWindowRaw), 0, 7200));
        uint256 triggerPrice = bound(triggerRaw, 0, 2e18);
        AetherTPSL.OrderType orderType = AetherTPSL.OrderType(bound(uint256(orderTypeRaw), 0, 1));

        PoolKey memory key = _testPoolKey();
        if (zeroCurrency0) key.currency0 = Currency.wrap(address(0));

        AetherTPSL.CreateOrderParams memory params = AetherTPSL.CreateOrderParams({
            poolKey: key,
            orderType: orderType,
            zeroForOne: zeroForOne,
            amountIn: amountIn,
            minAmountOut: 0,
            triggerPriceX18: triggerPrice,
            twapWindow: twapWindow,
            slippageBps: slippageBps,
            deadline: block.timestamp + 3600
        });

        // Mirror the contract's check order exactly; the first violation wins.
        bytes4 expectedRevert;
        if (amountIn == 0) {
            expectedRevert = AetherTPSL.InvalidAmount.selector;
        } else if (slippageBps > 500) {
            expectedRevert = AetherTPSL.SlippageTooHigh.selector;
        } else if (twapWindow == 0 || twapWindow > 3600) {
            expectedRevert = AetherTPSL.InvalidTwapWindow.selector;
        } else if (triggerPrice == 0) {
            expectedRevert = AetherTPSL.InvalidTriggerPrice.selector;
        } else if (zeroCurrency0) {
            expectedRevert = AetherTPSL.InvalidAmount.selector;
        }

        if (expectedRevert != bytes4(0)) {
            vm.prank(USER);
            vm.expectRevert(expectedRevert);
            tpsl.createOrder(params);
            assertEq(tpsl.nextOrderId(), 0, "rejected order must not consume an id");
            return;
        }

        vm.prank(USER);
        uint256 orderId = tpsl.createOrder(params);
        assertEq(orderId, 0, "first order id must be 0");
        assertEq(tpsl.nextOrderId(), 1, "nextOrderId must advance by exactly 1");

        AetherTPSL.TpSlOrder memory order = tpsl.getOrder(orderId);
        assertEq(order.owner, USER, "owner must be the creator");
        assertTrue(order.orderType == orderType, "orderType must be stored verbatim");
        assertEq(order.zeroForOne, zeroForOne, "zeroForOne must be stored verbatim");
        assertEq(uint256(order.amountIn), uint256(amountIn), "amountIn must be stored verbatim");
        assertEq(order.triggerPriceX18, triggerPrice, "triggerPriceX18 must be stored verbatim");
        assertEq(uint256(order.twapWindow), uint256(twapWindow), "twapWindow must be stored verbatim");
        assertEq(order.slippageBps, slippageBps, "slippageBps must be stored verbatim");
        assertEq(order.deadline, block.timestamp + 3600, "deadline must be stored verbatim");
        assertTrue(order.status == AetherTPSL.OrderStatus.PENDING, "new order must be PENDING");
        assertEq(order.createdAt, block.timestamp, "createdAt must be block.timestamp");

        uint256[] memory ownerOrders = tpsl.getOwnerOrders(USER);
        assertEq(ownerOrders.length, 1, "ownerOrders must contain the new order");
        assertEq(ownerOrders[0], orderId, "ownerOrders[0] must be the new order id");

        // A second identical order takes the next sequential id.
        vm.prank(USER);
        assertEq(tpsl.createOrder(params), 1, "second order id must be 1");
        assertEq(tpsl.nextOrderId(), 2, "nextOrderId must be 2 after two orders");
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

    function _params(AetherTPSL.OrderType orderType, bool zeroForOne, uint256 triggerPrice, PoolKey memory key)
        internal
        view
        returns (AetherTPSL.CreateOrderParams memory)
    {
        return AetherTPSL.CreateOrderParams({
            poolKey: key,
            orderType: orderType,
            zeroForOne: zeroForOne,
            amountIn: uint128(1e18),
            minAmountOut: 0,
            triggerPriceX18: triggerPrice,
            twapWindow: 300,
            slippageBps: 100,
            deadline: block.timestamp + 3600
        });
    }

    /// @dev Reference spot conversion mirroring `AetherTPSL._tickToPriceX18`.
    function _priceX18AtTick(int24 tick) internal pure returns (uint256) {
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        uint256 priceX96 = FullMath.mulDiv(uint256(sqrtP), uint256(sqrtP), FixedPoint96.Q96);
        return FullMath.mulDiv(priceX96, 1e18, FixedPoint96.Q96);
    }
}

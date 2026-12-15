// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import "forge-std/Test.sol";
import {AetherRouter} from "src/router/AetherRouter.sol";
import {AetherFactory} from "src/factory/AetherFactory.sol";
import {IAetherFactory} from "src/interfaces/IAetherFactory.sol";
import {Errors} from "src/lib/Errors.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title AetherRouter Protocol-Fee Fuzz Tests
/// @notice Bugs these catch:
///         - `_chargeEntryFee` rounding drift (ceil/round instead of floor, or a
///           changed BPS constant): the treasury would receive more than
///           `gross * 10 / 10_000` for arbitrary gross amounts — the existing
///           unit tests only pin round ether values (0.6/1 ether), where a
///           rounding-mode change is invisible.
///         - The router retaining fee balances instead of forwarding them to the
///           immutable treasury (balance-of-router assertions).
///         - Single-sided zap accepting a `swapAmountIn` that only fits the
///           GROSS deposit but not the post-fee NET deposit (fee is charged
///           before the swap, so the swap target must fit `gross - fee`).
contract AetherRouterFeeFuzzTest is Test {
    using SafeERC20 for IERC20;

    AetherRouter router;
    FeeMockPoolManager mockPM;
    FeeMockERC20 token0;
    FeeMockERC20 token1;

    address user = address(0xDAD);
    address constant TREASURY = address(0x7EA5);
    address constant HOOK = address(uint160(0x100C0));

    uint256 constant INITIAL_USER_BALANCE = 1_000_000 ether;

    function setUp() public {
        vm.warp(1_000_000);
        mockPM = new FeeMockPoolManager();
        token0 = new FeeMockERC20("Token0", "T0");
        token1 = new FeeMockERC20("Token1", "T1");

        AetherFactory factory = new AetherFactory(IPoolManager(address(mockPM)), IHooks(HOOK), address(this));
        router =
            new AetherRouter(IPoolManager(address(mockPM)), IAetherFactory(address(factory)), TREASURY, address(this));

        token0.mint(user, INITIAL_USER_BALANCE);
        token1.mint(user, INITIAL_USER_BALANCE);
        vm.prank(user);
        token0.approve(address(router), type(uint256).max);
        vm.prank(user);
        token1.approve(address(router), type(uint256).max);

        token0.mint(address(mockPM), INITIAL_USER_BALANCE);
        token1.mint(address(mockPM), INITIAL_USER_BALANCE);
    }

    /// @notice For arbitrary gross deposits, each token's treasury receipt is exactly
    ///         `floor(gross * 10 / 10_000)`, the router keeps nothing, and (with a
    ///         zero-delta mint) the user is refunded the full net amount.
    function testFuzz_addLiquidity_feeIsFloor10BpsOfGross(uint256 gross0Raw, uint256 gross1Raw) public {
        uint256 gross0 = bound(gross0Raw, 0, 100_000 ether);
        uint256 gross1 = bound(gross1Raw, 0, 100_000 ether);

        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));

        vm.prank(user);
        router.addLiquidity(_testPoolKey(), _modifyLiqParams(), gross0, gross1, block.timestamp + 100_000);

        assertEq(token0.balanceOf(TREASURY), (gross0 * 10) / 10_000, "token0 fee must be floor(gross*10/10000)");
        assertEq(token1.balanceOf(TREASURY), (gross1 * 10) / 10_000, "token1 fee must be floor(gross*10/10000)");
        assertEq(token0.balanceOf(address(router)), 0, "router must not retain token0");
        assertEq(token1.balanceOf(address(router)), 0, "router must not retain token1");
        // Zero-delta mint consumes nothing: gross is pulled, net is refunded, so the
        // user's net spend is exactly the fee.
        assertEq(token0.balanceOf(user), INITIAL_USER_BALANCE - (gross0 * 10) / 10_000, "user net spend token0 = fee");
        assertEq(token1.balanceOf(user), INITIAL_USER_BALANCE - (gross1 * 10) / 10_000, "user net spend token1 = fee");
    }

    /// @notice Single-sided zap: `swapAmountIn` bounded by the NET (post-fee) deposit.
    ///         Values in (net, gross] must revert InvalidAmount; values within net
    ///         must charge exactly floor(gross*10/10000) to the treasury.
    function testFuzz_singleSided_swapTargetMustFitPostFeeNet(uint256 grossRaw, uint256 swapRaw) public {
        uint256 gross = bound(grossRaw, 1, 10_000 ether);
        uint256 swapIn = bound(swapRaw, 1, gross);
        uint256 net = gross - (gross * 10) / 10_000;

        AetherRouter.SingleSidedLiquidityParams memory params = AetherRouter.SingleSidedLiquidityParams({
            poolKey: _testPoolKey(),
            liquidityParams: _modifyLiqParams(),
            zeroForOne: true,
            amountIn: uint128(gross),
            swapAmountIn: uint128(swapIn),
            minSwapAmountOut: 0,
            minAmount0: 0,
            minAmount1: 0,
            deadline: block.timestamp + 100_000,
            hookData: ""
        });

        if (swapIn > net) {
            vm.prank(user);
            vm.expectRevert(Errors.InvalidAmount.selector);
            router.addLiquiditySingleSided(params);
            return;
        }

        uint128 swapOut = uint128(swapIn / 2);
        mockPM.setSwapDelta(toBalanceDelta(-int128(int256(swapIn)), int128(int256(uint256(swapOut)))));
        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));

        vm.prank(user);
        router.addLiquiditySingleSided(params);

        assertEq(token0.balanceOf(TREASURY), (gross * 10) / 10_000, "zap fee must be floor(gross*10/10000)");
        assertEq(token0.balanceOf(address(router)), 0, "router must not retain token0 dust");
        assertEq(token1.balanceOf(address(router)), 0, "router must not retain token1 dust");
    }

    function _testPoolKey() internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(HOOK)
        });
    }

    function _modifyLiqParams() internal pure returns (ModifyLiquidityParams memory) {
        return ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: 1e18, salt: 0});
    }
}

/// @notice Minimal PoolManager stub for fee-path fuzzing: settlement verification is
///         covered by the strict mock in AetherRouter.t.sol; here the router's own
///         balance movements (fee to treasury, refunds) are what is asserted.
contract FeeMockPoolManager {
    using SafeERC20 for IERC20;

    BalanceDelta public swapDelta;
    BalanceDelta public modifyLiquidityDelta;

    function setSwapDelta(BalanceDelta delta) external {
        swapDelta = delta;
    }

    function setModifyLiquidityDelta(BalanceDelta delta) external {
        modifyLiquidityDelta = delta;
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    function swap(PoolKey memory, SwapParams memory, bytes calldata) external view returns (BalanceDelta) {
        return swapDelta;
    }

    function modifyLiquidity(PoolKey memory, ModifyLiquidityParams memory, bytes calldata)
        external
        view
        returns (BalanceDelta callerDelta, BalanceDelta)
    {
        return (modifyLiquidityDelta, BalanceDelta.wrap(0));
    }

    function sync(Currency) external pure {}

    function settle() external payable returns (uint256) {
        return 0;
    }

    function take(Currency currency, address to, uint256 amount) external {
        IERC20(Currency.unwrap(currency)).safeTransfer(to, amount);
    }
}

/// @notice Simple mintable ERC20 for fee fuzzing.
contract FeeMockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

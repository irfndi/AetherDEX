// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import "forge-std/Test.sol";
import {AetherV3ZapExecutor, IV3PositionManager, IV3SwapRouter} from "src/router/AetherV3ZapExecutor.sol";
import {AetherRouter} from "src/router/AetherRouter.sol";
import {IAetherFactory} from "src/interfaces/IAetherFactory.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Errors} from "src/lib/Errors.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract FeeZapToken is ERC20 {
    constructor(string memory name, string memory symbol) ERC20(name, symbol) {}

    function mint(address account, uint256 amount) external {
        _mint(account, amount);
    }
}

contract FeeZapSwapRouterMock is IV3SwapRouter {
    uint256 public amountOut;
    uint256 public lastAmountIn;
    address public lastTokenIn;
    address public lastTokenOut;

    function setAmountOut(uint256 value) external {
        amountOut = value;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external returns (uint256) {
        lastTokenIn = params.tokenIn;
        lastTokenOut = params.tokenOut;
        lastAmountIn = params.amountIn;
        ERC20(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn);
        ERC20(params.tokenOut).transfer(params.recipient, amountOut);
        return amountOut;
    }
}

contract FeeZapPositionManagerMock is IV3PositionManager {
    uint256 public nextTokenId = 1;
    uint256 public lastAmount0Desired;
    uint256 public lastAmount1Desired;
    address public lastRecipient;

    function mint(MintParams calldata params)
        external
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        lastAmount0Desired = params.amount0Desired;
        lastAmount1Desired = params.amount1Desired;
        lastRecipient = params.recipient;
        ERC20(params.token0).transferFrom(msg.sender, address(this), params.amount0Desired);
        ERC20(params.token1).transferFrom(msg.sender, address(this), params.amount1Desired);
        tokenId = nextTokenId++;
        liquidity = 1e18;
        amount0 = params.amount0Desired;
        amount1 = params.amount1Desired;
    }
}

/// @title AetherV3ZapExecutor protocol entry fee tests
/// @notice Bugs these catch:
///         - The v3 zap path charging 0% while the router path charges 0.1%
///           (100% fee leakage on every v3 zap deposit).
///         - Fee computed on the post-fee net, rounded up instead of floored,
///           taken from the wrong token, retained by the executor, or taken
///           out of pre-existing dust balances instead of the pulled gross.
///         - Fee-blind sizing: a `swapAmountIn` that fits the gross deposit
///           but not the post-fee net (the router single-sided zap already
///           reverts this; the v3 executor must too).
///         - A zero-treasury deployment bricking every zap (ERC20 transfer
///           to address(0)) or silently burning the fee.
contract AetherV3ZapExecutorFeeTest is Test {
    address internal constant TREASURY = address(0x7EA5A);

    FeeZapToken internal token0;
    FeeZapToken internal token1;
    FeeZapSwapRouterMock internal swapRouter;
    FeeZapPositionManagerMock internal positionManager;
    AetherV3ZapExecutor internal executor;
    address internal user = makeAddr("user");

    uint256 internal constant INITIAL_BALANCE = 1_000_000 ether;

    function setUp() public {
        vm.warp(1_000_000);
        token0 = new FeeZapToken("Token 0", "T0");
        token1 = new FeeZapToken("Token 1", "T1");
        if (address(token1) < address(token0)) {
            (token0, token1) = (token1, token0);
        }
        swapRouter = new FeeZapSwapRouterMock();
        positionManager = new FeeZapPositionManagerMock();
        executor = new AetherV3ZapExecutor(swapRouter, positionManager, TREASURY);
        token0.mint(user, INITIAL_BALANCE);
        token1.mint(user, INITIAL_BALANCE);
        token0.mint(address(swapRouter), INITIAL_BALANCE);
        token1.mint(address(swapRouter), INITIAL_BALANCE);
        vm.prank(user);
        token0.approve(address(executor), type(uint256).max);
        vm.prank(user);
        token1.approve(address(executor), type(uint256).max);
    }

    /// @notice Bug: v3 zap charging 0% (fee leakage). Gross 100 ether must pay
    ///         exactly 0.1 ether to the treasury and mint from the 99.9 net.
    function test_zap_chargesFloorFeeOnGrossToTreasury_token0In() public {
        swapRouter.setAmountOut(35 ether);

        vm.expectEmit(true, true, true, true);
        emit AetherV3ZapExecutor.ProtocolFeeCharged(address(token0), 0.1 ether, TREASURY);
        vm.prank(user);
        (uint256 tokenId,, uint256 amount0, uint256 amount1, uint256 amountOut) =
            executor.zap(_params(address(token0), 100 ether, 40 ether));

        assertEq(tokenId, 1);
        assertEq(amountOut, 35 ether);
        assertEq(amount0, 59.9 ether, "mint must be funded from post-fee net, not gross");
        assertEq(amount1, 35 ether);
        assertEq(positionManager.lastAmount0Desired(), 59.9 ether);
        assertEq(positionManager.lastAmount1Desired(), 35 ether);
        assertEq(positionManager.lastRecipient(), user, "v3 NFT must still mint directly to the user");
        assertEq(token0.balanceOf(TREASURY), 0.1 ether, "treasury receives exactly 0.1% of gross");
        assertEq(token1.balanceOf(TREASURY), 0, "fee must be charged in the input token only");
        assertEq(token0.balanceOf(user), INITIAL_BALANCE - 100 ether, "user spends exactly the gross");
        assertEq(token0.balanceOf(address(executor)), 0, "executor must not retain fee balances");
        assertEq(token1.balanceOf(address(executor)), 0);
        assertEq(swapRouter.lastAmountIn(), 40 ether);
    }

    /// @notice Bug: fee charged in token0 regardless of zap direction. When the
    ///         input is token1, the 0.1% must leave in token1.
    function test_zap_chargesFeeInToken1WhenTokenInIsToken1() public {
        swapRouter.setAmountOut(25 ether);

        vm.expectEmit(true, true, true, true);
        emit AetherV3ZapExecutor.ProtocolFeeCharged(address(token1), 0.1 ether, TREASURY);
        vm.prank(user);
        executor.zap(_params(address(token1), 100 ether, 40 ether));

        assertEq(positionManager.lastAmount0Desired(), 25 ether);
        assertEq(positionManager.lastAmount1Desired(), 59.9 ether, "token1 side must be funded from post-fee net");
        assertEq(token1.balanceOf(TREASURY), 0.1 ether, "treasury receives exactly 0.1% of gross token1");
        assertEq(token0.balanceOf(TREASURY), 0, "no fee may be taken in the swapped-to token");
        assertEq(token1.balanceOf(address(executor)), 0);
    }

    /// @notice Bug: ceil/round instead of floor, or any fee below one bps slice.
    ///         Gross 999 base units is below the 1000-unit slice: fee must be 0
    ///         and the full gross must fund swap + mint.
    function test_zap_tinyAmountBelow1000PaysZeroFee() public {
        swapRouter.setAmountOut(300);

        vm.prank(user);
        executor.zap(_params(address(token0), 999, 400));

        assertEq(token0.balanceOf(TREASURY), 0, "gross < 1000 must pay zero fee (floor)");
        assertEq(positionManager.lastAmount0Desired(), 599, "full gross funds the mint at zero fee");
        assertEq(positionManager.lastAmount1Desired(), 300);
        assertEq(token0.balanceOf(address(executor)), 0);
    }

    /// @notice Bug: off-by-one at the first fee slice. Gross 1000 pays exactly 1.
    function test_zap_feeFloorsAt1000Boundary() public {
        swapRouter.setAmountOut(250);

        vm.prank(user);
        executor.zap(_params(address(token0), 1_000, 500));

        assertEq(token0.balanceOf(TREASURY), 1, "gross 1000 must pay exactly 1 (floor(1000*10/10000))");
        assertEq(positionManager.lastAmount0Desired(), 499, "net 999 minus swap 500 funds the mint");
    }

    /// @notice Bug: rounding 1999*10/10000 = 1.999 up to 2 instead of flooring to 1.
    function test_zap_feeFloorsNotRoundsAt1999() public {
        swapRouter.setAmountOut(500);

        vm.prank(user);
        executor.zap(_params(address(token0), 1_999, 1_000));

        assertEq(token0.balanceOf(TREASURY), 1, "gross 1999 must floor to a 1-unit fee, not round to 2");
        assertEq(positionManager.lastAmount0Desired(), 998, "net 1998 minus swap 1000 funds the mint");
    }

    /// @notice Bug: a zero-amount zap slipping past validation and minting from
    ///         nothing (fee math on zero is fine; the zap itself must revert).
    function test_zap_zeroAmountRevertsAndChargesNothing() public {
        AetherV3ZapExecutor.SingleSidedZapParams memory params = _params(address(token0), 0, 0);

        vm.expectRevert(Errors.ZeroAmount.selector);
        vm.prank(user);
        executor.zap(params);

        assertEq(token0.balanceOf(TREASURY), 0);
    }

    /// @notice Bug: deploying with a zero treasury — every zap would then try to
    ///         transfer the fee to address(0) (revert/burn). Constructor must refuse.
    function test_constructor_revertsOnZeroTreasury() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new AetherV3ZapExecutor(swapRouter, positionManager, address(0));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new AetherV3ZapExecutor(IV3SwapRouter(address(0)), positionManager, TREASURY);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new AetherV3ZapExecutor(swapRouter, IV3PositionManager(address(0)), TREASURY);
    }

    /// @notice Bug: fee-rate drift between the router and the v3 executor (two
    ///         hard-coded constants diverging). Both paths must expose the same
    ///         immutable 10 bps and the constructor-supplied treasury.
    function test_feeConstantsMatchRouter_noDrift() public {
        AetherRouter router =
            new AetherRouter(IPoolManager(address(0x1111)), IAetherFactory(address(0x2222)), TREASURY, address(this));

        assertEq(executor.PROTOCOL_FEE_BPS(), 10, "v3 zap fee must be the locked 10 bps");
        assertEq(executor.PROTOCOL_FEE_BPS(), router.PROTOCOL_FEE_BPS(), "v3 and router fee constants must not drift");
        assertEq(executor.treasury(), TREASURY, "treasury must be the constructor-provided address");
        assertEq(router.treasury(), TREASURY);
    }

    /// @notice Bug: fee-blind sizing. swapAmountIn = 99.95 ether fits the gross
    ///         100 ether but not the post-fee net 99.9 ether; the zap must revert
    ///         (mirrors AetherRouter.addLiquiditySingleSided) instead of
    ///         overdrawing the executor or underfunding the mint.
    function test_zap_revertsWhenSwapAmountExceedsPostFeeNet() public {
        swapRouter.setAmountOut(35 ether);
        AetherV3ZapExecutor.SingleSidedZapParams memory params = _params(address(token0), 100 ether, 99.95 ether);

        vm.expectRevert(Errors.InvalidAmount.selector);
        vm.prank(user);
        executor.zap(params);

        assertEq(token0.balanceOf(TREASURY), 0, "reverted zap must not keep the fee");
        assertEq(token0.balanceOf(user), INITIAL_BALANCE, "reverted zap must not spend the gross");
    }

    /// @notice Bug: an over-strict post-fee check rejecting swap == net. The
    ///         router allows equality (remaining input is exactly zero); the
    ///         v3 executor must too, with the fee still charged on the gross.
    function test_zap_swapEqualToPostFeeNetSucceeds() public {
        swapRouter.setAmountOut(50 ether);

        vm.prank(user);
        executor.zap(_params(address(token0), 100 ether, 99.9 ether));

        assertEq(token0.balanceOf(TREASURY), 0.1 ether);
        assertEq(positionManager.lastAmount0Desired(), 0, "swap == net leaves zero remaining input");
        assertEq(positionManager.lastAmount1Desired(), 50 ether);
        assertEq(token0.balanceOf(address(executor)), 0);
    }

    /// @notice Bug: the fee (or the dust-tolerant refund) sweeping pre-existing
    ///         balances. A 1-wei donation in the input token must survive the zap
    ///         untouched while the fee comes only from the pulled gross.
    function test_zap_feeDoesNotTouchPreExistingDust() public {
        token0.mint(address(executor), 1);
        swapRouter.setAmountOut(35 ether);

        vm.prank(user);
        executor.zap(_params(address(token0), 100 ether, 40 ether));

        assertEq(token0.balanceOf(TREASURY), 0.1 ether, "fee is 0.1% of the pulled gross, not of dust+gross");
        assertEq(token0.balanceOf(address(executor)), 1, "pre-existing dust must stay exactly where it was");
        assertEq(token1.balanceOf(address(executor)), 0);
    }

    /// @notice Bug: a non-owner sweeping stranded executor balances (the only
    ///         withdrawal surface on this contract). Fees never rest here — they
    ///         go straight to the treasury — so rescue is dust-only and owner-only.
    function test_rescueTokens_revertsForNonOwner() public {
        token0.mint(address(executor), 5);

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", user));
        executor.rescueTokens(address(token0), user, 5);

        assertEq(token0.balanceOf(address(executor)), 5, "rejected rescue must move nothing");
    }

    /// @notice Bug: fee rounding drift, fee on net instead of gross, fee retained
    ///         by the executor, or mint sized from gross — for arbitrary gross
    ///         amounts the treasury receipt is exactly floor(gross*10/10000),
    ///         the mint is funded from net, and nothing rests in the executor.
    function testFuzz_zap_feeIsFloor10BpsOfGrossAndNetFundsMint(uint256 grossRaw, uint256 swapRaw, uint256 amountOutRaw)
        public
    {
        uint256 gross = bound(grossRaw, 1_000, 100_000 ether);
        uint256 fee = (gross * 10) / 10_000;
        uint256 net = gross - fee;
        uint256 swapIn = bound(swapRaw, 1, net - 1);
        uint256 swapOut = bound(amountOutRaw, 1, 100_000 ether);
        swapRouter.setAmountOut(swapOut);

        vm.prank(user);
        executor.zap(_params(address(token0), gross, swapIn));

        assertEq(token0.balanceOf(TREASURY), fee, "treasury receipt must be floor(gross*10/10000)");
        assertEq(token1.balanceOf(TREASURY), 0);
        assertEq(positionManager.lastAmount0Desired(), net - swapIn, "mint input side must be funded from post-fee net");
        assertEq(positionManager.lastAmount1Desired(), swapOut);
        assertEq(swapRouter.lastAmountIn(), swapIn);
        assertEq(token0.balanceOf(user), INITIAL_BALANCE - gross, "user spends exactly the gross (fee included)");
        assertEq(token1.balanceOf(user), INITIAL_BALANCE, "swap output must be fully consumed by the mint");
        assertEq(token0.balanceOf(address(executor)), 0, "executor must not retain the fee");
        assertEq(token1.balanceOf(address(executor)), 0);
    }

    /// @notice Bug: fee-blind sizing for arbitrary gross. Any swap target in
    ///         (net, gross) fits the pre-fee validation but must revert
    ///         InvalidAmount once the 0.1% fee is charged first.
    function testFuzz_zap_swapAbovePostFeeNetReverts(uint256 grossRaw, uint256 swapRaw) public {
        uint256 gross = bound(grossRaw, 2_000, 100_000 ether);
        uint256 net = gross - ((gross * 10) / 10_000);
        uint256 swapIn = bound(swapRaw, net + 1, gross - 1);
        swapRouter.setAmountOut(1 ether);

        vm.expectRevert(Errors.InvalidAmount.selector);
        vm.prank(user);
        executor.zap(_params(address(token0), gross, swapIn));

        assertEq(token0.balanceOf(TREASURY), 0, "reverted zap must not keep the fee");
    }

    function _params(address tokenIn, uint256 amountIn, uint256 swapAmountIn)
        private
        view
        returns (AetherV3ZapExecutor.SingleSidedZapParams memory)
    {
        return AetherV3ZapExecutor.SingleSidedZapParams({
            token0: address(token0),
            token1: address(token1),
            tokenIn: tokenIn,
            fee: 3_000,
            tickLower: -600,
            tickUpper: 600,
            amountIn: amountIn,
            swapAmountIn: swapAmountIn,
            minSwapAmountOut: 1,
            amount0Min: 1,
            amount1Min: 1,
            sqrtPriceLimitX96: 0,
            deadline: block.timestamp + 1 hours
        });
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {AetherRouter} from "src/router/AetherRouter.sol";
import {AetherFactory} from "src/factory/AetherFactory.sol";
import {IAetherFactory} from "src/interfaces/IAetherFactory.sol";
import {Errors} from "src/lib/Errors.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title AetherRouter salt/custody regression tests
/// @notice The web v4 zap builder always encodes caller salt bytes32(0)
///         (apps/web/src/lib/v4-liquidity.ts). Before the owner-namespacing fix,
///         the router ledger id and the PoolManager salt were derived from
///         (poolId, ticks, callerSalt) alone — no owner — so the second zap for
///         the same pool+range reverted PositionAlreadyOwned for ANY user, and
///         a same-user repeat deposit could not top up an existing position.
///         These tests pin the fixed semantics:
///         - caller salt is namespaced by the depositing owner, so different
///           owners using salt 0 mint distinct PoolManager positions;
///         - a repeat deposit by the same owner with the same caller salt and
///           range tops up the same ledger + PoolManager position;
///         - removeLiquidity still presents the original caller salt and is
///           rejected for non-owners and for salts never minted.
contract AetherRouterSaltCustodyTest is Test {
    using CurrencyLibrary for Currency;
    using SafeERC20 for IERC20;

    AetherRouter router;
    SaltMockPoolManager mockPM;
    SaltMockERC20 token0;
    SaltMockERC20 token1;

    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address constant TREASURY = address(0x7EA5);
    address constant HOOK = address(uint160(0x100C0));

    function setUp() public {
        vm.warp(1_000_000);
        mockPM = new SaltMockPoolManager();
        token0 = new SaltMockERC20("Token0", "T0");
        token1 = new SaltMockERC20("Token1", "T1");

        AetherFactory factory = new AetherFactory(IPoolManager(address(mockPM)), IHooks(HOOK), address(this));
        router =
            new AetherRouter(IPoolManager(address(mockPM)), IAetherFactory(address(factory)), TREASURY, address(this));

        for (uint256 i = 0; i < 2; i++) {
            address user = i == 0 ? alice : bob;
            token0.mint(user, 1_000_000 ether);
            token1.mint(user, 1_000_000 ether);
            vm.startPrank(user);
            token0.approve(address(router), type(uint256).max);
            token1.approve(address(router), type(uint256).max);
            vm.stopPrank();
        }
        token0.mint(address(mockPM), 1_000_000 ether);
        token1.mint(address(mockPM), 1_000_000 ether);
    }

    /// @notice Repro: bob's zero-salt deposit for the same pool+range must not
    ///         collide with alice's (pre-fix: PositionAlreadyOwned revert).
    function test_addLiquidity_crossUserZeroSalt_bothMintDistinctSalts() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 aliceSalt = mockPM.lastModifySalt();

        vm.prank(bob);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 bobSalt = mockPM.lastModifySalt();

        assertTrue(aliceSalt != bobSalt, "different owners must mint distinct PoolManager positions");
        assertTrue(aliceSalt != bytes32(0) && bobSalt != bytes32(0), "effective salt must not be the raw caller salt");

        // Ledger attribution: owner-bound ids, one entry per owner, and the
        // captured PoolManager salts are exactly the derived effective salts.
        PoolKey memory key = _testPoolKey();
        bytes32 aliceId = router.getPositionId(alice, key, -887220, 887220, bytes32(0));
        bytes32 bobId = router.getPositionId(bob, key, -887220, 887220, bytes32(0));
        assertTrue(aliceId != bobId, "ledger ids must differ per owner");
        assertEq(router.positionOwner(aliceId), alice);
        assertEq(router.positionOwner(bobId), bob);
        assertEq(router.positionLiquidity(aliceId), 1e18);
        assertEq(router.positionLiquidity(bobId), 1e18);
        assertEq(aliceSalt, router.getEffectiveSalt(alice, bytes32(0)));
        assertEq(bobSalt, router.getEffectiveSalt(bob, bytes32(0)));

        // The pre-hardening unscoped id (poolId, ticks, salt) must be retired:
        // nothing is attributed under it any more.
        bytes32 legacyId = keccak256(abi.encode(keccak256(abi.encode(key)), int24(-887220), int24(887220), bytes32(0)));
        assertTrue(aliceId != legacyId && bobId != legacyId, "legacy unscoped ledger id must not be reused");
        assertEq(router.positionOwner(legacyId), address(0));
    }

    /// @notice Repro: the same owner depositing twice with the web's zero salt
    ///         tops up one position instead of reverting (pre-fix:
    ///         PositionAlreadyOwned revert).
    function test_addLiquidity_sameUserZeroSaltRepeat_topUpsExistingPosition() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 firstSalt = mockPM.lastModifySalt();

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());

        assertEq(mockPM.lastModifySalt(), firstSalt, "top-up must reuse the same PoolManager position");

        bytes32 aliceId = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));
        assertEq(router.positionOwner(aliceId), alice);
        assertEq(router.positionLiquidity(aliceId), 2e18, "repeat deposit must accumulate tracked liquidity");
        // Fee is per deposit event, including top-ups: 2 x floor(0.6 ether * 10 / 10_000).
        assertEq(token0.balanceOf(TREASURY), 0.0012 ether, "each deposit (incl. top-up) charges the entry fee");
    }

    /// @notice PositionOpened fires exactly once per position (at creation),
    ///         carrying the effective PoolManager salt for indexers; top-ups
    ///         into the same position do not re-emit it.
    function test_positionOpened_emittedOnceAtCreation_notOnTopUp() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));

        vm.recordLogs();
        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32 topic = keccak256("PositionOpened(address,bytes32,bytes32)");
        uint256 openCount = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) openCount++;
        }
        assertEq(openCount, 1, "PositionOpened must fire once at creation, not on top-up");
        assertEq(mockPM.modifyCallCount(), 2, "both deposits reach the PoolManager");
    }

    /// @notice Repro (zap path): two users zapping with salt 0 into the same
    ///         pool+range both succeed with distinct PoolManager salts.
    function test_singleSided_crossUserZeroSalt_bothZapDistinctSalts() public {
        mockPM.setSwapDelta(toBalanceDelta(-int128(0.4 ether), int128(0.3 ether)));
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.2 ether)));

        vm.prank(alice);
        router.addLiquiditySingleSided(_zapParams(bytes32(0)));
        bytes32 aliceSalt = mockPM.lastModifySalt();

        vm.prank(bob);
        router.addLiquiditySingleSided(_zapParams(bytes32(0)));
        bytes32 bobSalt = mockPM.lastModifySalt();

        assertTrue(aliceSalt != bobSalt, "zap: different owners must mint distinct PoolManager positions");

        bytes32 aliceId = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));
        bytes32 bobId = router.getPositionId(bob, _testPoolKey(), -887220, 887220, bytes32(0));
        assertEq(router.positionOwner(aliceId), alice);
        assertEq(router.positionOwner(bobId), bob);
        assertEq(router.positionLiquidity(aliceId), 1e18);
        assertEq(router.positionLiquidity(bobId), 1e18);
    }

    /// @notice One owner holding two positions in the same pool+range must use
    ///         two distinct caller salts; they stay fully isolated.
    function test_addLiquidity_sameUserDistinctCallerSalts_isolatedPositions() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 salt0 = mockPM.lastModifySalt();

        vm.prank(alice);
        router.addLiquidity(
            _testPoolKey(), _params(int128(2e18), bytes32(uint256(77))), 0.6 ether, 0.6 ether, _deadline()
        );

        assertTrue(mockPM.lastModifySalt() != salt0, "distinct caller salts must yield distinct PM positions");
        bytes32 id0 = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));
        bytes32 id77 = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(uint256(77)));
        assertEq(router.positionLiquidity(id0), 1e18);
        assertEq(router.positionLiquidity(id77), 2e18);
    }

    /// @notice addLiquidity and the zap share one ledger namespace per owner:
    ///         a zap with the same caller salt + range tops up the position
    ///         opened by addLiquidity (and vice versa would hold too).
    function test_crossFunctionTopUp_addThenZap_samePosition() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));
        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 mintSalt = mockPM.lastModifySalt();

        mockPM.setSwapDelta(toBalanceDelta(-int128(0.4 ether), int128(0.3 ether)));
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.2 ether)));
        vm.prank(alice);
        router.addLiquiditySingleSided(_zapParams(bytes32(0)));

        assertEq(mockPM.lastModifySalt(), mintSalt, "zap top-up must target the same PM position");
        bytes32 aliceId = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));
        assertEq(router.positionLiquidity(aliceId), 2e18, "cross-function deposits accumulate one position");
    }

    /// @notice Removal authorization and accounting under the salt model:
    ///         non-owner and never-minted-salt removals revert, over-removal
    ///         reverts against tracked liquidity, partial removal keeps the
    ///         position, full removal frees the (owner, salt) slot for reuse.
    function test_removeLiquidity_authorizationAccountingAndSlotReuse() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));
        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 mintSalt = mockPM.lastModifySalt();
        bytes32 aliceId = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));

        // Non-owner presenting alice's caller salt: her id is owner-bound, so
        // bob resolves to his own (empty) position and is rejected.
        vm.prank(bob);
        vm.expectRevert(Errors.UnauthorizedPosition.selector);
        router.removeLiquidity(_testPoolKey(), _params(-int128(1e18), bytes32(0)), 0, 0, _deadline());

        // Owner presenting a salt she never minted resolves to an empty id.
        vm.prank(alice);
        vm.expectRevert(Errors.UnauthorizedPosition.selector);
        router.removeLiquidity(_testPoolKey(), _params(-int128(1e18), bytes32(uint256(999))), 0, 0, _deadline());

        // Over-removal beyond tracked liquidity is rejected up front.
        vm.prank(alice);
        vm.expectRevert(Errors.InvalidLiquidityDelta.selector);
        router.removeLiquidity(_testPoolKey(), _params(-int128(2e18), bytes32(0)), 0, 0, _deadline());

        // Partial removal with the original caller salt: PM is presented the
        // same effective salt as at mint; ownership and remainder persist.
        mockPM.setModifyLiquidityDelta(toBalanceDelta(int128(0.1 ether), int128(0.1 ether)));
        vm.prank(alice);
        router.removeLiquidity(_testPoolKey(), _params(-int128(0.4 ether), bytes32(0)), 0, 0, _deadline());
        assertEq(mockPM.lastModifySalt(), mintSalt, "removal must present the mint-time effective salt");
        assertEq(router.positionOwner(aliceId), alice);
        assertEq(router.positionLiquidity(aliceId), 0.6 ether);

        // Full removal deletes the ledger entry; the slot can be reused by bob.
        mockPM.setModifyLiquidityDelta(toBalanceDelta(int128(0.15 ether), int128(0.15 ether)));
        vm.prank(alice);
        router.removeLiquidity(_testPoolKey(), _params(-int128(0.6 ether), bytes32(0)), 0, 0, _deadline());
        assertEq(router.positionOwner(aliceId), address(0));
        assertEq(router.positionLiquidity(aliceId), 0);

        mockPM.setModifyLiquidityDelta(toBalanceDelta(-int128(0.5 ether), -int128(0.5 ether)));
        vm.prank(bob);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 0.6 ether, 0.6 ether, _deadline());
        bytes32 bobId = router.getPositionId(bob, _testPoolKey(), -887220, 887220, bytes32(0));
        assertEq(router.positionOwner(bobId), bob);
        assertEq(router.positionLiquidity(bobId), 1e18);
    }

    /// @notice Fee floor boundary: gross below 1000 base units pays zero fee
    ///         (and emits no charge); gross of exactly 1000 pays exactly 1.
    function test_entryFee_floorBoundary_below1000Free_at1000PaysOne() public {
        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 999, 999, _deadline());
        assertEq(token0.balanceOf(TREASURY), 0, "999 gross must pay zero floor(999*10/10000) fee");
        assertEq(token0.balanceOf(alice), 1_000_000 ether, "zero-consumption mint refunds the full net (= gross here)");

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), 1000, 1000, _deadline());
        assertEq(token0.balanceOf(TREASURY), 1, "1000 gross pays exactly floor(1000*10/10000) = 1");
        assertEq(token1.balanceOf(TREASURY), 1);
    }

    /// @notice Invariant (fuzz): across two owners sharing caller salt 0 plus
    ///         a same-owner top-up, the treasury receives exactly the sum of
    ///         per-deposit floor(gross*10/10000) fees per token, the router
    ///         retains nothing, and tracked liquidity stays attributed.
    function testFuzz_treasuryEqualsSumOfFlooredFeesAcrossOwnersAndTopUps(
        uint256 grossAliceRaw,
        uint256 grossBobRaw,
        uint256 grossTopUpRaw
    ) public {
        uint256 grossAlice = bound(grossAliceRaw, 0, 10_000 ether);
        uint256 grossBob = bound(grossBobRaw, 0, 10_000 ether);
        uint256 grossTopUp = bound(grossTopUpRaw, 0, 10_000 ether);
        uint256 expectedFee = (grossAlice * 10) / 10_000 + (grossBob * 10) / 10_000 + (grossTopUp * 10) / 10_000;

        // Zero-consumption mint: pulled gross is refunded net of fee, so each
        // user's net spend is exactly that deposit's fee.
        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));

        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), grossAlice, grossAlice, _deadline());
        vm.prank(bob);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), grossBob, grossBob, _deadline());
        vm.prank(alice);
        router.addLiquidity(_testPoolKey(), _params(1e18, bytes32(0)), grossTopUp, grossTopUp, _deadline());

        assertEq(token0.balanceOf(TREASURY), expectedFee, "token0 treasury must equal sum of floored deposit fees");
        assertEq(token1.balanceOf(TREASURY), expectedFee, "token1 treasury must equal sum of floored deposit fees");
        assertEq(token0.balanceOf(address(router)), 0, "router must not retain token0");
        assertEq(token1.balanceOf(address(router)), 0, "router must not retain token1");
        assertEq(
            token0.balanceOf(alice),
            1_000_000 ether - (grossAlice * 10) / 10_000 - (grossTopUp * 10) / 10_000,
            "alice net spend = her two deposit fees"
        );
        assertEq(token0.balanceOf(bob), 1_000_000 ether - (grossBob * 10) / 10_000, "bob net spend = his deposit fee");

        bytes32 aliceId = router.getPositionId(alice, _testPoolKey(), -887220, 887220, bytes32(0));
        bytes32 bobId = router.getPositionId(bob, _testPoolKey(), -887220, 887220, bytes32(0));
        assertEq(router.positionLiquidity(aliceId), 2e18, "alice: mint + top-up tracked");
        assertEq(router.positionLiquidity(bobId), 1e18, "bob: single deposit tracked");
    }

    function _deadline() internal view returns (uint256) {
        return block.timestamp + 100_000;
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

    function _params(int128 liquidityDelta, bytes32 salt) internal pure returns (ModifyLiquidityParams memory) {
        return
            ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: liquidityDelta, salt: salt});
    }

    function _zapParams(bytes32 salt) internal view returns (AetherRouter.SingleSidedLiquidityParams memory) {
        return AetherRouter.SingleSidedLiquidityParams({
            poolKey: _testPoolKey(),
            liquidityParams: _params(1e18, salt),
            zeroForOne: true,
            amountIn: 1 ether,
            swapAmountIn: 0.4 ether,
            minSwapAmountOut: 0.29 ether,
            minAmount0: 0.5 ether,
            minAmount1: 0.2 ether,
            deadline: _deadline(),
            hookData: ""
        });
    }
}

/// @notice Lax PoolManager stub (settlement strictness is covered by the strict
///         mock in AetherRouter.t.sol) that records the salt the router actually
///         presents to modifyLiquidity — the value that keys the real
///         PoolManager position.
contract SaltMockPoolManager {
    using SafeERC20 for IERC20;

    BalanceDelta public swapDelta;
    BalanceDelta public modifyLiquidityDelta;
    bytes32 public lastModifySalt;
    uint256 public modifyCallCount;

    function setSwapDelta(BalanceDelta delta) external {
        swapDelta = delta;
    }

    function setModifyLiquidityDelta(BalanceDelta delta) external {
        modifyLiquidityDelta = delta;
    }

    function initialize(PoolKey memory, uint160) external pure returns (int24) {
        return 0;
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    function swap(PoolKey memory, SwapParams memory, bytes calldata) external view returns (BalanceDelta) {
        return swapDelta;
    }

    function modifyLiquidity(PoolKey memory, ModifyLiquidityParams memory params, bytes calldata)
        external
        returns (BalanceDelta callerDelta, BalanceDelta)
    {
        lastModifySalt = params.salt;
        modifyCallCount++;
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

/// @notice Simple mintable ERC20 for salt/custody tests.
contract SaltMockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

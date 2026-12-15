// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {AetherHook} from "src/hook/AetherHook.sol";
import {AetherHookAddressMiner} from "src/hook/AetherHookAddressMiner.sol";
import {IAetherHook} from "src/hook/IAetherHook.sol";
import {AetherRouter} from "src/router/AetherRouter.sol";
import {AetherFactory} from "src/factory/AetherFactory.sol";
import {IAetherFactory} from "src/interfaces/IAetherFactory.sol";
import {AetherTPSL} from "src/tpsl/AetherTPSL.sol";

/// @title EchidnaMockERC20
/// @notice Mintable ERC20 used by the Echidna harness (mirrors the Foundry fee-fuzz mock).
contract EchidnaMockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @title EchidnaMockHook
/// @notice Controllable IAetherHook stub for TPSL trigger checks: the TWAP price is
///         whatever the harness last set, so spot/TWAP combinations are fuzzable.
contract EchidnaMockHook is IAetherHook {
    uint256 private _twapPrice;

    constructor() {
        _twapPrice = 1e18;
    }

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

/// @title EchidnaMockPoolManager
/// @notice Minimal PoolManager stand-in serving all three systems under test:
///         - AetherHook: `extsload` slot0 word (read via StateLibrary) + `callAfterSwap`,
///           because the hook only accepts calls from its PoolManager.
///         - AetherRouter / AetherTPSL: `unlock` forwards to the caller, `swap` /
///           `modifyLiquidity` return harness-preset BalanceDeltas, `take` pays real
///           tokens out of this mock's minted balances, `sync`/`settle` are no-ops.
///         Settlement *verification* (delta accounting against a real PoolManager) is
///         covered by the strict Foundry mocks; this mock exists so the fee/trigger
///         economics are fuzzable statefully.
contract EchidnaMockPoolManager {
    using SafeERC20 for IERC20;

    bytes32 internal _slot0Word;
    BalanceDelta internal _swapDelta;
    BalanceDelta internal _modifyLiquidityDelta;

    function setSlot0(uint160 sqrtPriceX96, int24 tick) external {
        _slot0Word = bytes32(uint256(sqrtPriceX96) | (uint256(uint24(tick)) << 160));
    }

    function setTick(int24 tick) external {
        _slot0Word = bytes32(uint256(TickMath.getSqrtPriceAtTick(tick)) | (uint256(uint24(tick)) << 160));
    }

    function setSwapDelta(BalanceDelta delta) external {
        _swapDelta = delta;
    }

    function setModifyLiquidityDelta(BalanceDelta delta) external {
        _modifyLiquidityDelta = delta;
    }

    function extsload(bytes32) external view returns (bytes32) {
        return _slot0Word;
    }

    function callAfterSwap(address hookAddr, PoolKey memory key, SwapParams memory params, BalanceDelta delta)
        external
        returns (bytes4 selector, int128 hookDelta)
    {
        return AetherHook(hookAddr).afterSwap(address(0xDAD), key, params, delta, "");
    }

    function callBeforeSwap(address hookAddr, PoolKey memory key, SwapParams memory params)
        external
        returns (bytes4 selector, BeforeSwapDelta delta, uint24 fee)
    {
        return AetherHook(hookAddr).beforeSwap(address(0xDAD), key, params, "");
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    function swap(PoolKey memory, SwapParams memory, bytes calldata) external view returns (BalanceDelta) {
        return _swapDelta;
    }

    function modifyLiquidity(PoolKey memory, ModifyLiquidityParams memory, bytes calldata)
        external
        view
        returns (BalanceDelta callerDelta, BalanceDelta)
    {
        return (_modifyLiquidityDelta, BalanceDelta.wrap(0));
    }

    function sync(Currency) external pure {}

    function settle() external payable returns (uint256) {
        return 0;
    }

    function take(Currency currency, address to, uint256 amount) external {
        if (amount > 0) {
            IERC20(Currency.unwrap(currency)).safeTransfer(to, amount);
        }
    }
}

/// @title AetherDEXEchidnaHarness
/// @notice Stateful Echidna property harness for AetherHook (TWAP oracle), AetherRouter
///         (immutable 0.1% entry fee) and AetherTPSL (dual-trigger execution safety).
/// @dev    Mirrors the Foundry fuzz/invariant suites under test/fuzz/ (same independent
///         ghost models) but runs under Echidna's coverage-guided stateful exploration:
///
///         - AetherHook: an independent time-weighted model recomputes the expected
///           int56 tickCumulative from the ACTUAL block.timestamp of every action
///           (Echidna advances time by random delays between transactions; `vm.warp`
///           cheatcodes are not honoured by Echidna and are never used here). Checks:
///           cumulative equality, per-step sign monotonicity for the previous tick
///           (only on steps with no int56 wraparound), strictly increasing observation
///           timestamps, ring count/index agreement, TWAP-within-observed-range and
///           observe() interpolation/extrapolation against the model ring.
///           With the echidna.yaml bounds (seqLen 60, maxTimeDelay 604800, ticks
///           bounded to +-200_000) the cumulative magnitude stays below ~7.3e12, far
///           inside int56 (+-3.6e16), so wraparound cannot occur in a campaign; the
///           unwrapped-model guard keeps the range/monotonicity checks sound even if
///           those bounds are ever loosened.
///         - AetherRouter: treasury receipts must equal floor(gross * 10 / 10_000) per
///           token per deposit (fee <= gross is then implied), the router must retain
///           nothing, and a single-sided swap target that fits the gross but not the
///           post-fee net must revert. Anchored on AetherRouter only (see README for
///           why AetherV3ZapExecutor is deliberately out of scope).
///         - AetherTPSL: createOrder validation/storage ghost model (invalid inputs
///           revert with the expected selector and consume no id; valid inputs are
///           stored verbatim), isTriggered/checkTrigger equal an independently written
///           dual-trigger (spot AND TWAP) direction table, and executeOrder may only
///           succeed when that model says breached — with proceeds landing on the
///           owner in the modelled direction/amounts. Zero-amount orders can never
///           be stored, so they can never execute.
///
///         The constructor takes no arguments (Echidna requirement) and performs all
///         setup: mocks, CREATE2-mined AetherHook deployment (BEFORE_SWAP|AFTER_SWAP
///         address bits), factory/router/TPSL wiring, funding and approvals. The
///         harness contract itself is the user/owner for every system.
contract AetherDEXEchidnaHarness {
    using PoolIdLibrary for PoolKey;

    EchidnaMockPoolManager public mockPM;
    EchidnaMockERC20 public token0;
    EchidnaMockERC20 public token1;
    AetherHook public hook;
    EchidnaMockHook public mockHook;
    AetherRouter public router;
    AetherTPSL public tpsl;

    address public constant TREASURY = address(0x7EA5);

    bytes32 internal _poolId;

    // ── AetherHook ghost model ──────────────────────────────────────────────
    int56 internal _expectedCum;
    int256 internal _unwrappedCum;
    int24 internal _lastTick;
    uint32 internal _lastTime;
    uint16 internal _modelCount;
    uint16 internal _modelIndex;
    bool internal _hasFirst;
    int256 internal _minTick = type(int256).max;
    int256 internal _maxTick = type(int256).min;
    uint32[1024] internal _modelTimes;
    int56[1024] internal _modelCums;
    int24[1024] internal _modelTicks;
    bool internal _hookBad;

    // ── AetherRouter ghost totals ───────────────────────────────────────────
    uint256 internal _expectedTreasury0;
    uint256 internal _expectedTreasury1;
    uint256 internal _saltNonce;
    bool internal _feeBad;

    // ── AetherTPSL ghost state ──────────────────────────────────────────────
    struct GhostOrder {
        uint8 orderType; // 0 = TAKE_PROFIT, 1 = STOP_LOSS
        bool zeroForOne;
        uint128 amountIn;
        uint256 triggerPriceX18;
        uint256 deadline;
        uint8 status; // 0 = PENDING, 1 = EXECUTED, 2 = CANCELLED
    }

    GhostOrder[] internal _ghostOrders;
    int24 internal _currentTick;
    uint256 internal _twapPrice = 1e18;
    bool internal _tpslBad;
    bool internal _wrongExec;

    // Branch-reach counters (diagnostics only; local verification probes confirmed
    // every counted branch is exercised, they are not campaign properties).
    uint256 internal _hookAppends;
    uint256 internal _twapRangeChecks;
    uint256 internal _observeProbes;
    uint256 internal _singleSidedSuccesses;
    uint256 internal _execSuccesses;

    constructor() {
        mockPM = new EchidnaMockPoolManager();
        token0 = new EchidnaMockERC20("Token0", "TK0");
        token1 = new EchidnaMockERC20("Token1", "TK1");

        // AetherHook at a bit-mined CREATE2 address: the hook validates that its own
        // address carries exactly BEFORE_SWAP_FLAG | AFTER_SWAP_FLAG (low 14 bits ==
        // 0xC0), which a plain CREATE can never satisfy. Mine a salt for THIS contract
        // as deployer (same pattern as script/Deploy.s.sol), then CREATE2-deploy.
        bytes memory hookCtorArgs = abi.encode(IPoolManager(address(mockPM)));
        bytes32 hookInitCodeHash = keccak256(abi.encodePacked(type(AetherHook).creationCode, hookCtorArgs));
        (bool saltFound, bytes32 hookSalt,) =
            AetherHookAddressMiner.findSalt(address(this), hookInitCodeHash, 4_000_000);
        require(saltFound, "harness: no CREATE2 salt satisfies BEFORE_SWAP|AFTER_SWAP flags");
        hook = new AetherHook{salt: hookSalt}(IPoolManager(address(mockPM)));
        require(AetherHookAddressMiner.hasValidFlags(address(hook)), "harness: hook address flags invalid");

        mockHook = new EchidnaMockHook();

        AetherFactory factory = new AetherFactory(IPoolManager(address(mockPM)), IHooks(address(hook)), address(this));
        router =
            new AetherRouter(IPoolManager(address(mockPM)), IAetherFactory(address(factory)), TREASURY, address(this));
        tpsl = new AetherTPSL(IPoolManager(address(mockPM)), IAetherHook(address(mockHook)), address(this));

        // Funding + approvals. The harness is the user/owner for every system, and
        // the mock PoolManager holds the tokens its take() payments are drawn from.
        token0.mint(address(this), 1e30);
        token1.mint(address(this), 1e30);
        token0.mint(address(mockPM), 1e30);
        token1.mint(address(mockPM), 1e30);
        token0.approve(address(router), type(uint256).max);
        token1.approve(address(router), type(uint256).max);
        token0.approve(address(tpsl), type(uint256).max);
        token1.approve(address(tpsl), type(uint256).max);

        mockPM.setTick(0);
        _currentTick = 0;
        _poolId = PoolId.unwrap(_poolKey().toId());
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  AetherHook actions
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice One non-degenerate swap: fuzzed terminal tick/direction/amounts.
    /// @dev    Updates the ghost model from the actual block.timestamp BEFORE the
    ///         call (contract semantics: cumulative += prevTick * elapsed), then
    ///         verifies the hook's stored latest observation, count/index meta,
    ///         timestamp ordering and the TWAP range after the call.
    function actHookSwap(uint256 tickRaw, uint256 amountRaw, bool zeroForOne) external {
        int24 tick = int24(int256(tickRaw % 400_001) - 200_000);
        uint128 amountIn = uint128(1 + (amountRaw % 1e18));
        uint128 amountOut = uint128(1 + ((amountRaw / 7) % 1e18));
        uint32 now32 = uint32(block.timestamp);
        bool hadPrev = _hasFirst;
        uint32 prevTime = _lastTime;
        bool appended = false;

        if (!_hasFirst) {
            _hasFirst = true;
            _expectedCum = 0;
            _unwrappedCum = 0;
            _modelCount = 1;
            _modelIndex = 0;
            _modelTimes[0] = now32;
            _modelCums[0] = 0;
            _modelTicks[0] = tick;
            appended = true;
        } else if (now32 != _lastTime) {
            int56 prevCum = _expectedCum;
            int24 prevTick = _lastTick;
            uint32 dt = now32 - _lastTime;
            unchecked {
                _expectedCum = prevCum + int56(int256(prevTick)) * int56(uint56(dt));
            }
            _unwrappedCum += int256(prevTick) * int256(uint256(dt));
            // Monotonicity: with no int56 wraparound, a positive previous tick must
            // strictly increase the cumulative, a negative one strictly decrease it.
            if (_unwrappedCum == int256(_expectedCum)) {
                if (prevTick > 0 && !(_expectedCum > prevCum)) _hookBad = true;
                if (prevTick < 0 && !(_expectedCum < prevCum)) _hookBad = true;
                if (prevTick == 0 && _expectedCum != prevCum) _hookBad = true;
            }
            _modelIndex = uint16((uint256(_modelIndex) + 1) & 1023);
            if (_modelCount < 1024) _modelCount += 1;
            _modelTimes[_modelIndex] = now32;
            _modelCums[_modelIndex] = _expectedCum;
            _modelTicks[_modelIndex] = tick;
            appended = true;
        }
        if (appended) _hookAppends++;
        _lastTick = tick;
        _lastTime = now32;
        _currentTick = tick;
        if (int256(tick) < _minTick) _minTick = int256(tick);
        if (int256(tick) > _maxTick) _maxTick = int256(tick);

        mockPM.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);
        BalanceDelta delta = zeroForOne
            ? toBalanceDelta(int128(amountIn), -int128(amountOut))
            : toBalanceDelta(-int128(amountOut), int128(amountIn));
        SwapParams memory params =
            SwapParams({zeroForOne: zeroForOne, amountSpecified: int256(int128(amountIn)), sqrtPriceLimitX96: 0});

        try mockPM.callAfterSwap(address(hook), _poolKey(), params, delta) returns (bytes4 selector, int128 hookDelta) {
            if (selector != hook.afterSwap.selector || hookDelta != 0) _hookBad = true;
        } catch {
            _hookBad = true;
            return;
        }

        (uint32 ts, int56 cum, int24 recordedTick) = hook.getLatestObservation(_poolId);
        if (ts != _lastTime || cum != _expectedCum || recordedTick != _lastTick) _hookBad = true;
        if (hook.observationCount(_poolId) != _modelCount) _hookBad = true;
        if (hook.observationIndex(_poolId) != _modelIndex) _hookBad = true;
        // Timestamp ordering: a newly appended observation is strictly newer.
        if (appended && hadPrev && ts <= prevTime) _hookBad = true;

        // TWAP over the retained window must lie within the observed tick range.
        // Skipped once the unwrapped model diverges from int56 (wraparound), where
        // the average is defined modulo 2^56 and a range claim would be unsound.
        if (_modelCount >= 2 && _unwrappedCum == int256(_expectedCum)) {
            uint32 oldest = _modelTimes[_modelOldestIdx()];
            if (_lastTime > oldest) {
                _twapRangeChecks++;
                uint32 window = _lastTime - oldest;
                try hook.getTwapTick(_poolId, window) returns (int24 avgTick) {
                    if (int256(avgTick) < _minTick || int256(avgTick) > _maxTick) _hookBad = true;
                } catch {
                    _hookBad = true;
                }
            }
        }
    }

    /// @notice Degenerate deltas (zero in, zero out, wrong-way reserves) record nothing.
    function actHookSwapDegenerate(uint256 modeRaw, uint256 amountRaw, bool zeroForOne) external {
        uint256 mode = modeRaw % 3;
        uint128 amount = uint128(1 + (amountRaw % 1e18));
        int24 tick = int24(int256(amountRaw % 400_001) - 200_000);

        mockPM.setSlot0(TickMath.getSqrtPriceAtTick(tick), tick);
        _currentTick = tick;

        BalanceDelta delta;
        if (mode == 0) {
            delta = zeroForOne ? toBalanceDelta(int128(amount), 0) : toBalanceDelta(0, int128(amount));
        } else if (mode == 1) {
            delta = zeroForOne ? toBalanceDelta(0, -int128(amount)) : toBalanceDelta(-int128(amount), 0);
        } else {
            delta = zeroForOne
                ? toBalanceDelta(-int128(amount), int128(amount))
                : toBalanceDelta(int128(amount), -int128(amount));
        }

        uint16 countBefore = hook.observationCount(_poolId);
        SwapParams memory params =
            SwapParams({zeroForOne: zeroForOne, amountSpecified: int256(int128(amount)), sqrtPriceLimitX96: 0});
        try mockPM.callAfterSwap(address(hook), _poolKey(), params, delta) returns (bytes4 selector, int128 hookDelta) {
            if (selector != hook.afterSwap.selector || hookDelta != 0) _hookBad = true;
        } catch {
            _hookBad = true;
            return;
        }
        if (hook.observationCount(_poolId) != countBefore) _hookBad = true;
    }

    /// @notice beforeSwap must charge no fee and apply no delta (oracle-only hook).
    function actHookBeforeSwap(bool zeroForOne) external {
        SwapParams memory params =
            SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(1e9), sqrtPriceLimitX96: 0});
        try mockPM.callBeforeSwap(address(hook), _poolKey(), params) returns (
            bytes4 selector, BeforeSwapDelta delta, uint24 fee
        ) {
            if (selector != hook.beforeSwap.selector) _hookBad = true;
            if (fee != 0) _hookBad = true;
            if (BeforeSwapDeltaLibrary.getSpecifiedDelta(delta) != 0) _hookBad = true;
            if (BeforeSwapDeltaLibrary.getUnspecifiedDelta(delta) != 0) _hookBad = true;
        } catch {
            _hookBad = true;
        }
    }

    /// @notice observe() at a fuzzed target inside the retained window must match the
    ///         model ring's interpolation; observe(0) must match model extrapolation
    ///         to the current block.timestamp.
    function actHookObserveProbe(uint256 pctRaw) external {
        if (_modelCount < 2) return;
        uint16 oldestIdx = _modelOldestIdx();
        uint32 oldestTs = _modelTimes[oldestIdx];
        if (_lastTime <= oldestTs) return;

        uint256 pct = pctRaw % 101;
        uint32 target = oldestTs + uint32((uint256(_lastTime - oldestTs) * pct) / 100);

        int56 expected;
        bool found = false;
        for (uint256 i = 0; i < _modelCount; i++) {
            uint16 idx = uint16((uint256(oldestIdx) + i) & 1023);
            if (_modelTimes[idx] <= target) {
                unchecked {
                    expected =
                        _modelCums[idx] + int56(int256(_modelTicks[idx])) * int56(uint56(target - _modelTimes[idx]));
                }
                found = true;
            } else {
                break;
            }
        }
        if (!found) return;

        uint32 now32 = uint32(block.timestamp);
        int56 expectedNow;
        unchecked {
            expectedNow = _expectedCum + int56(int256(_lastTick)) * int56(uint56(now32 - _lastTime));
        }

        _observeProbes++;
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = now32 - target;
        secondsAgos[1] = 0;
        try hook.observe(_poolId, secondsAgos) returns (int56[] memory cums) {
            if (cums[0] != expected || cums[1] != expectedNow) _hookBad = true;
        } catch {
            _hookBad = true;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  AetherRouter actions (immutable 0.1% entry fee)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Double-sided deposit with fuzzed gross amounts against a zero-delta
    ///         mint: treasury delta is exactly floor(gross*10/10000) per token, the
    ///         router retains nothing, and the user's net spend is exactly the fee.
    function actRouterAddLiquidity(uint256 gross0Raw, uint256 gross1Raw) external {
        uint256 gross0 = gross0Raw % (100_000 ether + 1);
        uint256 gross1 = gross1Raw % (100_000 ether + 1);
        uint256 fee0 = (gross0 * 10) / 10_000;
        uint256 fee1 = (gross1 * 10) / 10_000;
        if (fee0 > gross0 || fee1 > gross1) _feeBad = true;

        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));
        uint256 treasury0Before = token0.balanceOf(TREASURY);
        uint256 treasury1Before = token1.balanceOf(TREASURY);
        uint256 user0Before = token0.balanceOf(address(this));
        uint256 user1Before = token1.balanceOf(address(this));

        ModifyLiquidityParams memory params = ModifyLiquidityParams({
            tickLower: -887220, tickUpper: 887220, liquidityDelta: 1e18, salt: bytes32(++_saltNonce)
        });

        try router.addLiquidity(_poolKey(), params, gross0, gross1, block.timestamp + 1_000_000) {
            if (token0.balanceOf(TREASURY) - treasury0Before != fee0) _feeBad = true;
            if (token1.balanceOf(TREASURY) - treasury1Before != fee1) _feeBad = true;
            if (user0Before - token0.balanceOf(address(this)) != fee0) _feeBad = true;
            if (user1Before - token1.balanceOf(address(this)) != fee1) _feeBad = true;
            if (token0.balanceOf(address(router)) != 0 || token1.balanceOf(address(router)) != 0) {
                _feeBad = true;
            }
            _expectedTreasury0 += fee0;
            _expectedTreasury1 += fee1;
        } catch {
            _feeBad = true;
        }
    }

    /// @notice Single-sided zap deposit: swap targets in (net, gross] must revert
    ///         (the fee is charged before the swap); targets within net succeed and
    ///         charge exactly floor(gross*10/10000) on the input token only.
    function actRouterSingleSided(uint256 grossRaw, uint256 swapRaw) external {
        uint256 gross = 1 + (grossRaw % (10_000 ether));
        uint256 swapIn = 1 + (swapRaw % gross);
        uint256 fee = (gross * 10) / 10_000;
        uint256 net = gross - fee;
        if (fee > gross) _feeBad = true;

        AetherRouter.SingleSidedLiquidityParams memory params = AetherRouter.SingleSidedLiquidityParams({
            poolKey: _poolKey(),
            liquidityParams: ModifyLiquidityParams({
                tickLower: -887220, tickUpper: 887220, liquidityDelta: 1e18, salt: bytes32(++_saltNonce)
            }),
            zeroForOne: true,
            amountIn: uint128(gross),
            swapAmountIn: uint128(swapIn),
            minSwapAmountOut: 0,
            minAmount0: 0,
            minAmount1: 0,
            deadline: block.timestamp + 1_000_000,
            hookData: ""
        });

        uint256 treasury0Before = token0.balanceOf(TREASURY);
        uint256 treasury1Before = token1.balanceOf(TREASURY);

        if (swapIn > net) {
            try router.addLiquiditySingleSided(params) {
                _feeBad = true; // accepted a swap target that only fitted the gross
            } catch {
                if (token0.balanceOf(TREASURY) != treasury0Before) _feeBad = true;
                if (token1.balanceOf(TREASURY) != treasury1Before) _feeBad = true;
            }
            return;
        }

        uint128 swapOut = uint128(swapIn / 2);
        mockPM.setSwapDelta(toBalanceDelta(-int128(int256(swapIn)), int128(int256(uint256(swapOut)))));
        mockPM.setModifyLiquidityDelta(toBalanceDelta(0, 0));

        try router.addLiquiditySingleSided(params) {
            _singleSidedSuccesses++;
            if (token0.balanceOf(TREASURY) - treasury0Before != fee) _feeBad = true;
            if (token1.balanceOf(TREASURY) != treasury1Before) _feeBad = true;
            if (token0.balanceOf(address(router)) != 0 || token1.balanceOf(address(router)) != 0) {
                _feeBad = true;
            }
            _expectedTreasury0 += fee;
        } catch {
            _feeBad = true;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  AetherTPSL actions
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Create a valid order with fuzzed type/direction/amount/trigger.
    /// @dev    amountIn >= 2 so the modelled execution output (amountIn/2) is >= 1;
    ///         deadline is now + 2 max Echidna time delays, so orders are usually
    ///         still live for the next actions and sometimes expire — the ghost
    ///         model handles both. TWAP window/slippage at always-valid values here;
    ///         their invalid ranges are covered by actTPSLCreateInvalid.
    function actTPSLCreateValid(uint256 amountRaw, uint256 triggerRaw, bool zeroForOne, bool isStopLoss) external {
        uint128 amountIn = uint128(2 + (amountRaw % 1e18));
        uint256 trigger = 1 + (triggerRaw % (3e18));
        uint256 deadline = block.timestamp + 1_209_600;

        AetherTPSL.CreateOrderParams memory params = AetherTPSL.CreateOrderParams({
            poolKey: _poolKey(),
            orderType: isStopLoss ? AetherTPSL.OrderType.STOP_LOSS : AetherTPSL.OrderType.TAKE_PROFIT,
            zeroForOne: zeroForOne,
            amountIn: amountIn,
            minAmountOut: 0,
            triggerPriceX18: trigger,
            twapWindow: 300,
            slippageBps: 100,
            deadline: deadline
        });

        uint256 expectedId = _ghostOrders.length;
        try tpsl.createOrder(params) returns (uint256 orderId) {
            if (orderId != expectedId) _tpslBad = true;
            AetherTPSL.TpSlOrder memory order = tpsl.getOrder(orderId);
            if (order.owner != address(this)) _tpslBad = true;
            if (uint8(order.orderType) != (isStopLoss ? 1 : 0)) _tpslBad = true;
            if (order.zeroForOne != zeroForOne) _tpslBad = true;
            if (order.amountIn != amountIn) _tpslBad = true;
            if (order.amountIn == 0) _tpslBad = true;
            if (order.minAmountOut != 0) _tpslBad = true;
            if (order.triggerPriceX18 != trigger) _tpslBad = true;
            if (order.twapWindow != 300) _tpslBad = true;
            if (order.slippageBps != 100) _tpslBad = true;
            if (order.deadline != deadline) _tpslBad = true;
            if (uint8(order.status) != 0) _tpslBad = true;
            if (order.createdAt != block.timestamp) _tpslBad = true;
        } catch {
            _tpslBad = true;
            return;
        }

        _ghostOrders.push(
            GhostOrder({
                orderType: isStopLoss ? 1 : 0,
                zeroForOne: zeroForOne,
                amountIn: amountIn,
                triggerPriceX18: trigger,
                deadline: deadline,
                status: 0
            })
        );
    }

    /// @notice Each invalid mode must revert with the contract's first-violated
    ///         check (deadline, amount, slippage, TWAP window, trigger, currency)
    ///         and must not consume an order id.
    function actTPSLCreateInvalid(uint256 modeRaw) external {
        uint256 mode = modeRaw % 6;
        AetherTPSL.CreateOrderParams memory params = AetherTPSL.CreateOrderParams({
            poolKey: _poolKey(),
            orderType: AetherTPSL.OrderType.TAKE_PROFIT,
            zeroForOne: true,
            amountIn: uint128(1e18),
            minAmountOut: 0,
            triggerPriceX18: 1e18,
            twapWindow: 300,
            slippageBps: 100,
            deadline: block.timestamp + 3600
        });

        bytes4 expectedSelector;
        if (mode == 0) {
            params.amountIn = 0;
            expectedSelector = AetherTPSL.InvalidAmount.selector;
        } else if (mode == 1) {
            params.slippageBps = 501 + (modeRaw % 500);
            expectedSelector = AetherTPSL.SlippageTooHigh.selector;
        } else if (mode == 2) {
            params.twapWindow = 0;
            expectedSelector = AetherTPSL.InvalidTwapWindow.selector;
        } else if (mode == 3) {
            params.twapWindow = uint32(3601 + (modeRaw % 3600));
            expectedSelector = AetherTPSL.InvalidTwapWindow.selector;
        } else if (mode == 4) {
            params.triggerPriceX18 = 0;
            expectedSelector = AetherTPSL.InvalidTriggerPrice.selector;
        } else {
            params.poolKey.currency0 = Currency.wrap(address(0));
            expectedSelector = AetherTPSL.InvalidAmount.selector;
        }

        uint256 nextBefore = tpsl.nextOrderId();
        try tpsl.createOrder(params) returns (uint256) {
            _tpslBad = true; // an invalid order was accepted
        } catch (bytes memory reason) {
            if (_revertSelector(reason) != expectedSelector) _tpslBad = true;
        }
        if (tpsl.nextOrderId() != nextBefore) _tpslBad = true;
    }

    /// @notice Set spot tick + mock TWAP price; re-check the latest order's trigger.
    function actTPSLSetPrices(uint256 tickRaw, uint256 twapRaw) external {
        int24 tick = int24(int256(tickRaw % 40_001) - 20_000);
        uint256 twap = 1 + (twapRaw % (2e18));
        mockPM.setTick(tick);
        _currentTick = tick;
        mockHook.setTwapPrice(twap);
        _twapPrice = twap;
        if (_ghostOrders.length > 0) {
            _checkTriggerAgainstModel(_ghostOrders.length - 1);
        }
    }

    /// @notice isTriggered/checkTrigger must equal the independent dual-trigger model.
    function actTPSLCheckLatest() external {
        if (_ghostOrders.length == 0) return;
        _checkTriggerAgainstModel(_ghostOrders.length - 1);
    }

    /// @notice Execute the latest order. Success is allowed ONLY when the model says
    ///         the dual trigger is breached and the order is live; proceeds must land
    ///         on the owner (this harness) with the input pulled and the modelled
    ///         output received, in the modelled direction. Every other branch must
    ///         revert with the contract's check-order selector and move no tokens.
    function actTPSLExecuteLatest() external {
        if (_ghostOrders.length == 0) return;
        uint256 orderId = _ghostOrders.length - 1;
        GhostOrder storage g = _ghostOrders[orderId];

        bool triggered = _modelTriggered(g);
        uint128 amountOut = g.amountIn / 2;
        mockPM.setSwapDelta(
            g.zeroForOne
                ? toBalanceDelta(-int128(g.amountIn), int128(amountOut))
                : toBalanceDelta(int128(amountOut), -int128(g.amountIn))
        );

        uint256 balInBefore = (g.zeroForOne ? token0 : token1).balanceOf(address(this));
        uint256 balOutBefore = (g.zeroForOne ? token1 : token0).balanceOf(address(this));

        bytes4 expectedRevert;
        if (g.status != 0) {
            expectedRevert = AetherTPSL.OrderNotPending.selector;
        } else if (block.timestamp > g.deadline) {
            expectedRevert = AetherTPSL.OrderExpired.selector;
        } else {
            expectedRevert = AetherTPSL.TriggerNotBreached.selector;
        }

        try tpsl.executeOrder(orderId, "") returns (bool executed) {
            if (!triggered || !executed) {
                _wrongExec = true;
                _tpslBad = true;
                return;
            }
            _execSuccesses++;
            uint256 balInAfter = (g.zeroForOne ? token0 : token1).balanceOf(address(this));
            uint256 balOutAfter = (g.zeroForOne ? token1 : token0).balanceOf(address(this));
            if (balInBefore - balInAfter != g.amountIn) _wrongExec = true;
            if (balOutAfter - balOutBefore != uint256(amountOut)) _wrongExec = true;
            // (the two checks above are the direction/amount proof: input side down
            // by exactly amountIn, output side up by exactly amountOut, owner only)
            g.status = 1;
            AetherTPSL.TpSlOrder memory order = tpsl.getOrder(orderId);
            if (uint8(order.status) != 1) _tpslBad = true;
            if (order.executedAt != block.timestamp) _tpslBad = true;
            if (order.owner != address(this)) _tpslBad = true;
        } catch (bytes memory reason) {
            if (triggered) {
                _tpslBad = true; // model breached but execution reverted
                return;
            }
            if (_revertSelector(reason) != expectedRevert) _tpslBad = true;
            if ((g.zeroForOne ? token0 : token1).balanceOf(address(this)) != balInBefore) _wrongExec = true;
            if ((g.zeroForOne ? token1 : token0).balanceOf(address(this)) != balOutBefore) _wrongExec = true;
        }
    }

    /// @notice Cancel the latest order: succeeds iff pending (owner is this harness),
    ///         after which execution/cancellation must keep reverting.
    function actTPSLCancelLatest() external {
        if (_ghostOrders.length == 0) return;
        uint256 orderId = _ghostOrders.length - 1;
        GhostOrder storage g = _ghostOrders[orderId];

        if (g.status == 0) {
            try tpsl.cancelOrder(orderId) {
                g.status = 2;
                AetherTPSL.TpSlOrder memory order = tpsl.getOrder(orderId);
                if (uint8(order.status) != 2) _tpslBad = true;
                if (order.owner != address(this)) _tpslBad = true;
            } catch {
                _tpslBad = true;
            }
        } else {
            try tpsl.cancelOrder(orderId) {
                _tpslBad = true; // cancelled/executed order cancelled again
            } catch (bytes memory reason) {
                if (_revertSelector(reason) != AetherTPSL.OrderNotPending.selector) _tpslBad = true;
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  Echidna properties (prefix `echidna_`, bool return — checked after every tx)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Hook cumulative/count/index/order/TWAP/observe all match the ghost
    ///         model (flags are set inside the hook actions at the moment of the
    ///         call, against the then-current block.timestamp).
    function echidna_hookOracleMatchesModel() external view returns (bool) {
        return !_hookBad;
    }

    /// @notice Direct contract read: ring metadata bounds hold unconditionally.
    function echidna_hookRingBounded() external view returns (bool) {
        return hook.observationCount(_poolId) <= 1024 && hook.observationIndex(_poolId) < 1024;
    }

    /// @notice Treasury balances equal the accumulated floor(gross*10/10000) model
    ///         exactly, and no action-time fee check ever failed.
    function echidna_routerFeeExact() external view returns (bool) {
        return !_feeBad && token0.balanceOf(TREASURY) == _expectedTreasury0
            && token1.balanceOf(TREASURY) == _expectedTreasury1;
    }

    /// @notice The router never retains deposit tokens between transactions
    ///         (fees go straight to treasury; unused net is refunded in-tx).
    function echidna_routerHoldsNothing() external view returns (bool) {
        return token0.balanceOf(address(router)) == 0 && token1.balanceOf(address(router)) == 0;
    }

    /// @notice Order ids are sequential with the ghost model and no validation,
    ///         storage or trigger-model check in the TPSL actions ever failed.
    /// @dev    That no stored order can have zero amount / excessive slippage /
    ///         out-of-range TWAP window / zero trigger is enforced by
    ///         actTPSLCreateValid's verbatim storage checks (amountIn != 0 is
    ///         asserted there explicitly) and actTPSLCreateInvalid's
    ///         must-revert-and-consume-no-id checks.
    function echidna_tpslOrdersValid() external view returns (bool) {
        return !_tpslBad && tpsl.nextOrderId() == _ghostOrders.length;
    }

    /// @notice Live dual-trigger check for the latest order against the model,
    ///         recomputed from current ghost spot/TWAP state on every check.
    function echidna_tpslTriggerModel() external view returns (bool) {
        if (_ghostOrders.length == 0) return true;
        uint256 orderId = _ghostOrders.length - 1;
        bool expected = _modelTriggered(_ghostOrders[orderId]);
        return tpsl.isTriggered(orderId) == expected && tpsl.checkTrigger(orderId) == expected;
    }

    /// @notice No execution ever moved tokens in the wrong direction, for the
    ///         wrong amount, or at all when the model said not breached/dead/done.
    function echidna_tpslNoWrongExecution() external view returns (bool) {
        return !_wrongExec;
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    function _poolKey() internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
    }

    function _modelOldestIdx() internal view returns (uint16) {
        return _modelCount < 1024 ? 0 : uint16((uint256(_modelIndex) + 1) & 1023);
    }

    /// @dev Independent dual-trigger direction table (mirrors the Foundry trigger
    ///      fuzz model): TP zeroForOne fires when spot AND TWAP fall to/below the
    ///      trigger, TP oneForZero when both rise to/above it, SL mirrored.
    function _modelTriggered(GhostOrder storage g) internal view returns (bool) {
        if (g.status != 0) return false;
        if (block.timestamp > g.deadline) return false;
        uint256 spot = _priceX18AtTick(_currentTick);
        uint256 twap = _twapPrice;
        if (g.orderType == 0) {
            return g.zeroForOne
                ? (spot <= g.triggerPriceX18 && twap <= g.triggerPriceX18)
                : (spot >= g.triggerPriceX18 && twap >= g.triggerPriceX18);
        }
        return g.zeroForOne
            ? (spot >= g.triggerPriceX18 && twap >= g.triggerPriceX18)
            : (spot <= g.triggerPriceX18 && twap <= g.triggerPriceX18);
    }

    function _checkTriggerAgainstModel(uint256 orderId) internal {
        bool expected = _modelTriggered(_ghostOrders[orderId]);
        if (tpsl.isTriggered(orderId) != expected) _tpslBad = true;
        if (tpsl.checkTrigger(orderId) != expected) _tpslBad = true;
    }

    /// @dev Reference spot conversion mirroring AetherTPSL._tickToPriceX18.
    function _priceX18AtTick(int24 tick) internal pure returns (uint256) {
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        uint256 priceX96 = FullMath.mulDiv(uint256(sqrtP), uint256(sqrtP), FixedPoint96.Q96);
        return FullMath.mulDiv(priceX96, 1e18, FixedPoint96.Q96);
    }

    function _revertSelector(bytes memory reason) internal pure returns (bytes4 sel) {
        if (reason.length < 4) return bytes4(0);
        assembly {
            sel := mload(add(reason, 32))
        }
    }
}

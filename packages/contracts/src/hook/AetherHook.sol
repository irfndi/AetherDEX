// SPDX-License-Identifier: MIT
pragma solidity ^0.8.36;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Errors} from "../lib/Errors.sol";

/// @title AetherHook
/// @notice Oracle-only Uniswap V4 hook for AetherDEX
/// @dev Records a Uniswap-v3-style TWAP oracle. Hook permissions: BEFORE_SWAP_FLAG | AFTER_SWAP_FLAG.
///      The hook address MUST have bits 6 and 7 set for these flags.
///
///      Phase 4 (monetization): protocol fee accrual + admin (setProtocolFee / setTreasury /
///      withdrawFees) were REMOVED from this hook. Monetization is now a flat, immutable 0.1%
///      ENTRY fee on liquidity deposits, charged directly by AetherRouter to the immutable
///      treasury — the hook holds no fees and exposes no admin surface at all (oracle-only).
///      Swaps remain fee-free at the protocol level.
///
///      TWAP design (Plan §9 G2.5): each observation stores the pool's terminal POOL
///      STATE (the current tick read from the PoolManager's slot0 after the swap), NOT
///      the swap's volume-dependent execution price. Observations accumulate a
///      time-weighted cumulative tick — `tickCumulative += lastTick * elapsedSeconds`
///      (Uniswap v3 `Oracle.observe()` style) — so the time-weighted average tick over
///      any window [t0, t1] is `(tickCumulative(t1) - tickCumulative(t0)) / (t1 - t0)`
///      and is correct regardless of trade size. This is the keeper-safe substrate the
///      V4-native TP/SL + auto-recenter (Phase 2) will verify triggers against.
contract AetherHook is IHooks {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    /// @notice The Uniswap V4 PoolManager
    IPoolManager public immutable poolManager;

    /// @notice TWAP observation for a pool — the pool's terminal SPOT STATE at sample time
    /// @dev Packed into a single storage slot: 32 + 56 + 24 + 8 = 120 bits.
    ///      `tickCumulative` stores the running sum of `tick * elapsed_time` (two's-complement
    ///      wraparound, exactly like Uniswap v3's int56 accumulator): the time-weighted average
    ///      tick over any window is the cumulative difference divided by elapsed seconds.
    struct Observation {
        /// @dev block.timestamp when the observation was recorded
        uint32 timestamp;
        /// @dev running sum of (each observed tick * seconds it was the terminal spot tick)
        int56 tickCumulative;
        /// @dev the pool's terminal tick (from PoolManager slot0) at `timestamp`
        int24 tick;
        /// @dev whether this slot holds a real observation
        bool initialized;
    }

    // ---- TWAP storage ----
    /// @dev Maximum observations retained per pool (cardinality of the circular buffer)
    uint16 public constant OBSERVATION_BUFFER_SIZE = 1024;

    /// @dev internal poolId => ring buffer of observations (size 1024)
    mapping(bytes32 => Observation[1024]) internal _observations;
    /// @dev Packed per-pool ring metadata in ONE slot: bits [0,16) = index of the most
    ///      recently written observation, bits [16,32) = number of initialized observations
    ///      (capped at 1024). One SLOAD/SSTORE per recorded swap instead of one per field.
    mapping(bytes32 => uint32) internal _observationMeta;

    /// @dev Ring index mask (1024 is a power of two: `& MASK` replaces `% SIZE`)
    uint16 internal constant OBSERVATION_BUFFER_MASK = OBSERVATION_BUFFER_SIZE - 1;

    /// @notice Index of the most recently written observation for a pool
    function observationIndex(bytes32 poolId) external view returns (uint16) {
        return uint16(_observationMeta[poolId]);
    }

    /// @notice Number of initialized observations for a pool (capped at 1024)
    function observationCount(bytes32 poolId) external view returns (uint16) {
        return uint16(_observationMeta[poolId] >> 16);
    }

    /// @dev Single-SLOAD read of the packed (count, index) metadata
    function _meta(bytes32 poolId) internal view returns (uint16 count, uint16 index) {
        uint32 meta = _observationMeta[poolId];
        count = uint16(meta >> 16);
        index = uint16(meta);
    }

    // ---- Events ----
    event ObservationRecorded(bytes32 indexed poolId, uint32 timestamp, int56 tickCumulative, int24 tick);

    /// @param _poolManager The Uniswap V4 PoolManager
    constructor(IPoolManager _poolManager) {
        if (address(_poolManager) == address(0)) revert Errors.ZeroAddress();
        poolManager = _poolManager;

        // Validate hook address has correct permission flags
        Hooks.validateHookPermissions(
            this,
            Hooks.Permissions({
                beforeInitialize: false,
                afterInitialize: false,
                beforeAddLiquidity: false,
                afterAddLiquidity: false,
                beforeRemoveLiquidity: false,
                afterRemoveLiquidity: false,
                beforeSwap: true,
                afterSwap: true,
                beforeDonate: false,
                afterDonate: false,
                beforeSwapReturnDelta: false,
                afterSwapReturnDelta: false,
                afterAddLiquidityReturnDelta: false,
                afterRemoveLiquidityReturnDelta: false
            })
        );
    }

    // ---- IHooks implementation ----

    /// @inheritdoc IHooks
    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        // No-op: we capture fees in afterSwap
        return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    /// @inheritdoc IHooks
    // slither-disable-next-line unused-return
    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        bytes32 poolId = _poolId(key);

        // Determine swap direction from delta — used ONLY to gate oracle sampling on
        // non-degenerate swaps. The hook is oracle-only (Phase 4): it accrues no fees
        // and never alters the swap output.
        // zeroForOne: user pays token0 (+delta0), receives token1 (-delta1), so the swap is
        // non-degenerate iff amount0 > 0 && amount1 < 0 (mirrored for the reverse direction).
        // Sign checks only — no amount materialization needed.
        int128 amount0 = delta.amount0();
        int128 amount1 = delta.amount1();
        bool degenerate = params.zeroForOne ? (amount0 <= 0 || amount1 >= 0) : (amount1 <= 0 || amount0 >= 0);

        // Record TWAP observation: sample the pool's TERMINAL SPOT TICK (slot0) after the
        // swap — a pool-state price that is independent of the swap's size — rather than
        // the volume-dependent execution price implied by the swap amounts. Reuses the
        // poolId computed above instead of re-hashing the PoolKey via key.toId().
        if (!degenerate) {
            (, int24 tick,,) = poolManager.getSlot0(PoolId.wrap(poolId));
            _recordObservation(poolId, tick);
        }

        // Return 0 delta — the hook does not alter the swap output
        return (this.afterSwap.selector, 0);
    }

    /// @inheritdoc IHooks
    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert("not implemented");
    }

    /// @inheritdoc IHooks
    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert("not implemented");
    }

    // ---- TWAP read functions (Uniswap v3 `observe()` style) ----

    /// @notice Read the tick cumulatives at several points in the past (v3-style oracle query)
    /// @param poolId The pool to query
    /// @param secondsAgos Seconds in the past to query (0 = now). Targets older than the
    ///        retained buffer revert with {Errors.InsufficientElapsedTime}.
    /// @return tickCumulatives The cumulative tick at each requested target time. Targets
    ///         between stored observations are linearly interpolated; targets newer than the
    ///         latest observation are extrapolated with the latest terminal tick.
    function observe(bytes32 poolId, uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives)
    {
        uint32 time = uint32(block.timestamp);
        tickCumulatives = new int56[](secondsAgos.length);
        for (uint256 i = 0; i < secondsAgos.length; i++) {
            tickCumulatives[i] = _observeCumulative(poolId, time - secondsAgos[i]);
        }
    }

    /// @notice Time-weighted average tick over the last `secondsAgo` seconds
    /// @param poolId The pool to query
    /// @param secondsAgo Length of the averaging window in seconds (must be > 0)
    /// @return avgTick The time-weighted average terminal tick (rounded toward negative
    ///         infinity — floor division — so negative, non-divisible deltas round DOWN).
    /// @dev Requires at least two observations, and the window start must lie within the
    ///      retained buffer. Reverts with {Errors.InsufficientObservations} or
    ///      {Errors.InsufficientElapsedTime} otherwise.
    // slither-disable-next-line weak-prng
    function getTwapTick(bytes32 poolId, uint32 secondsAgo) public view returns (int24 avgTick) {
        if (secondsAgo == 0) revert Errors.InsufficientElapsedTime();
        (uint16 count,) = _meta(poolId);
        if (count < 2) revert Errors.InsufficientObservations();

        uint32 time = uint32(block.timestamp);
        int56 cumulativeNow = _observeCumulative(poolId, time);
        int56 cumulativeThen = _observeCumulative(poolId, time - secondsAgo);

        // Two's-complement subtraction (overflow-safe for deltas within int56 range),
        // mirroring Uniswap v3's oracle tick averaging.
        unchecked {
            int56 numerator = cumulativeNow - cumulativeThen;
            int56 denominator = int56(uint56(secondsAgo));
            int56 quotient = numerator / denominator;
            // Solidity rounds integer division toward zero; for a negative, non-divisible
            // delta that truncates the average UP by one tick (e.g. -70000/90 = -777 instead
            // of the floor -778), biasing the TWAP price upward and risking spurious TP/SL
            // crossings. Decrement the quotient on a negative remainder to floor it.
            if (numerator < 0 && numerator % denominator != 0) quotient -= int56(1);
            avgTick = int24(quotient);
        }
    }

    /// @notice Time-weighted average price (token1 per token0) over the last `secondsAgo` seconds
    /// @param poolId The pool to query
    /// @param secondsAgo Length of the averaging window in seconds
    /// @return priceX18 The time-weighted average price, scaled by 1e18
    function getCurrentTwap(bytes32 poolId, uint32 secondsAgo) external view returns (uint256 priceX18) {
        return _tickToPriceX18(getTwapTick(poolId, secondsAgo), false);
    }

    /// @notice Time-weighted average price in the reverse direction (token0 per token1)
    /// @param poolId The pool to query
    /// @param secondsAgo Length of the averaging window in seconds
    /// @return priceX18 The reciprocal of the time-weighted average price, scaled by 1e18
    function getCurrentTwapInverted(bytes32 poolId, uint32 secondsAgo) external view returns (uint256 priceX18) {
        return _tickToPriceX18(getTwapTick(poolId, secondsAgo), true);
    }

    /// @notice Get the latest observation for a pool
    /// @param poolId The pool to query
    /// @return timestamp The observation timestamp
    /// @return tickCumulative The cumulative tick at `timestamp`
    /// @return tick The terminal spot tick recorded at `timestamp`
    function getLatestObservation(bytes32 poolId)
        external
        view
        returns (uint32 timestamp, int56 tickCumulative, int24 tick)
    {
        (uint16 count, uint16 idx) = _meta(poolId);
        if (count == 0) return (0, 0, 0);

        Observation memory obs = _observations[poolId][idx];
        return (obs.timestamp, obs.tickCumulative, obs.tick);
    }

    /// @notice Read a stored observation by its raw buffer slot
    /// @param poolId The pool to query
    /// @param bufferIndex Ring-buffer slot in [0, 1024)
    function observationAt(bytes32 poolId, uint16 bufferIndex)
        external
        view
        returns (uint32 timestamp, int56 tickCumulative, int24 tick, bool initialized)
    {
        if (bufferIndex >= OBSERVATION_BUFFER_SIZE) revert Errors.PoolIndexOutOfBounds();
        Observation memory obs = _observations[poolId][bufferIndex];
        return (obs.timestamp, obs.tickCumulative, obs.tick, obs.initialized);
    }

    // ---- Internal functions ----

    /// @notice Compute pool ID from PoolKey
    function _poolId(PoolKey memory key) internal pure returns (bytes32) {
        return keccak256(abi.encode(key));
    }

    /// @notice Record a time-weighted tick observation for a pool (Uniswap v3 Oracle.write style)
    /// @param poolId The pool to record for
    /// @param tick The pool's terminal spot tick at `block.timestamp`
    /// @dev Accumulates `tickCumulative += lastTick * elapsedSeconds`. Same-timestamp samples
    ///      are folded in place (no zero-elapsed observation is ever stored, so no read path
    ///      can divide by a zero delta). When the 1024-slot ring is full, the oldest slot is
    ///      overwritten.
    // slither-disable-next-line incorrect-equality
    function _recordObservation(bytes32 poolId, int24 tick) internal {
        uint32 time = uint32(block.timestamp);
        (uint16 count, uint16 index) = _meta(poolId);

        // First observation for this pool: initialize slot 0 with zero cumulative.
        // Packed meta: count = 1, index = 0.
        if (count == 0) {
            _observations[poolId][0] = Observation({timestamp: time, tickCumulative: 0, tick: tick, initialized: true});
            _observationMeta[poolId] = uint32(1) << 16;
            emit ObservationRecorded(poolId, time, 0, tick);
            return;
        }

        Observation storage last = _observations[poolId][index];

        // Same block timestamp as the newest observation: accumulate nothing (zero elapsed
        // delta would break time-weighting) and refresh the terminal tick in place.
        // Skip the SSTORE when the tick is unchanged (the packed word would be identical).
        if (last.timestamp == time) {
            if (last.tick != tick) last.tick = tick;
            emit ObservationRecorded(poolId, time, last.tickCumulative, tick);
            return;
        }

        // New cumulative: the previously recorded tick held for (time - last.timestamp) seconds.
        int56 cumulative;
        unchecked {
            cumulative = last.tickCumulative + int56(int256(last.tick)) * int56(uint56(time - last.timestamp));
        }

        // Advance the circular buffer (overwrite the oldest slot once full). 1024 is a
        // power of two, so masking replaces the modulo division.
        uint16 nextIndex = (index + 1) & OBSERVATION_BUFFER_MASK;
        _observations[poolId][nextIndex] =
            Observation({timestamp: time, tickCumulative: cumulative, tick: tick, initialized: true});
        // Ring is saturated at 1024: the overwritten oldest slot is simply recycled.
        uint16 nextCount = count < OBSERVATION_BUFFER_SIZE ? count + 1 : count;
        _observationMeta[poolId] = (uint32(nextCount) << 16) | uint32(nextIndex);

        emit ObservationRecorded(poolId, time, cumulative, tick);
    }

    /// @notice Cumulative tick at an arbitrary target timestamp (interpolated / extrapolated)
    /// @param poolId The pool to query
    /// @param target The unix timestamp to resolve the cumulative tick for
    /// @return cumulative The (interpolated) tickCumulative at `target`
    // slither-disable-next-line incorrect-equality
    function _observeCumulative(bytes32 poolId, uint32 target) internal view returns (int56 cumulative) {
        (uint16 count, uint16 newest) = _meta(poolId);
        if (count == 0) revert Errors.InsufficientObservations();

        Observation storage last = _observations[poolId][newest];

        // At or after the newest observation: extrapolate using the latest terminal tick.
        if (target >= last.timestamp) {
            unchecked {
                return last.tickCumulative + int56(int256(last.tick)) * int56(uint56(target - last.timestamp));
            }
        }

        uint16 oldest = _oldestIndex(count, newest);
        Observation storage first = _observations[poolId][oldest];

        // Strictly older than the retained buffer (or a degenerate single-slot buffer).
        if (target < first.timestamp) revert Errors.InsufficientElapsedTime();
        if (target == first.timestamp) return first.tickCumulative;

        // Binary search for the first slot whose timestamp is strictly greater than target,
        // walking the ring from oldest (l = 0) to newest (r = count - 1).
        uint16 l = 0;
        uint16 r = count - 1;
        while (l < r) {
            uint16 mid = uint16((uint256(l) + r) >> 1);
            if (_observations[poolId][(oldest + mid) & OBSERVATION_BUFFER_MASK].timestamp <= target) {
                l = mid + 1;
            } else {
                r = mid;
            }
        }

        uint16 loIndex = (oldest + l - 1) & OBSERVATION_BUFFER_MASK;
        Observation storage prior = _observations[poolId][loIndex];

        // Exact hit on a stored observation.
        if (prior.timestamp == target) return prior.tickCumulative;

        // Linear interpolation between the bracketing observations using the prior tick.
        unchecked {
            return prior.tickCumulative + int56(int256(prior.tick)) * int56(uint56(target - prior.timestamp));
        }
    }

    /// @notice Ring-buffer index of the oldest live observation
    function _oldestIndex(uint16 count, uint16 newest) internal pure returns (uint16) {
        return count < OBSERVATION_BUFFER_SIZE ? 0 : (newest + 1) & OBSERVATION_BUFFER_MASK;
    }

    /// @notice Convert a tick to a 1e18-scaled price (token1 per token0), optionally inverted
    /// @param tick The tick to convert (may be the time-weighted average tick)
    /// @param invert If true, returns the reciprocal price (token0 per token1)
    function _tickToPriceX18(int24 tick, bool invert) internal pure returns (uint256) {
        // price(tick) = 1.0001^tick = (sqrtPriceX96 / 2^96)^2
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(tick);

        // priceX96 = sqrtPriceX96^2 / 2^96 (FullMath handles the 512-bit product).
        uint256 priceX96 = FullMath.mulDiv(uint256(sqrtPriceX96), uint256(sqrtPriceX96), FixedPoint96.Q96);

        // Rescale from Q96 to 1e18.
        uint256 priceX18 = FullMath.mulDiv(priceX96, 1e18, FixedPoint96.Q96);

        if (!invert) return priceX18;

        // Pair-direction normalization: compute the reciprocal at FULL PRECISION directly
        // from sqrtPriceX96 — NOT as 1/priceX18 of the already-rounded direct quote, which
        // (a) reverts for negative ticks where priceX18 rounds to zero even though the
        // reciprocal is perfectly representable, and (b) amplifies one-wei direct-price
        // rounding into a large quote error when priceX18 is only a few units.
        //
        //   inverseX18 = 1e18 / price = Q96^2 * 1e18 / sqrtPriceX96^2
        //
        // sqrtPriceX96 is never zero for any tick in TickMath's range (MIN_SQRT_RATIO > 0),
        // so both divisions below are safe. FullMath handles the 512-bit products.
        uint256 q96SquaredOverSqrtP = FullMath.mulDiv(FixedPoint96.Q96, FixedPoint96.Q96, uint256(sqrtPriceX96));
        return FullMath.mulDiv(q96SquaredOverSqrtP, 1e18, uint256(sqrtPriceX96));
    }

    /// @notice Modifier to ensure only PoolManager can call hook callbacks
    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert Errors.Unauthorized();
        _;
    }
}

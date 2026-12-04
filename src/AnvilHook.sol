// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { Hooks } from "@uniswap/v4-core/src/libraries/Hooks.sol";
import { LPFeeLibrary } from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PoolId, PoolIdLibrary } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { BalanceDelta } from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import { BeforeSwapDelta, BeforeSwapDeltaLibrary } from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import { ModifyLiquidityParams, SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { AbstractCallback } from "reactive-lib-omni/base/AbstractCallback.sol";
import { IPayable } from "reactive-lib-omni/interfaces/IPayable.sol";

/// @title AnvilHook
/// @notice Uniswap v4 Dynamic-Fee Hook on Unichain Sepolia paired with Reactive Omni.
/// @dev Overrides swap fees dynamically (0.30% normal -> 3.00% defense mode) via Reactive callbacks
///      when Base Sepolia NFT floor diverges from Unichain ANVL spot price, and emits swap fee
///      telemetry that triggers autonomous cross-chain yield & floor sweeps on Base Sepolia.
contract AnvilHook is IHooks, AbstractCallback {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    error NotPoolManager();
    error NotOwner();
    error HookNotImplemented();
    error ZeroAddress();

    IPoolManager public immutable POOL_MANAGER;
    address public immutable OWNER;
    address public immutable ANVL_TOKEN;
    address public immutable USD_TOKEN;

    uint24 public constant NORMAL_FEE = 3_000;   // 0.30%
    uint24 public constant DEFENSE_FEE = 30_000; // 3.00%

    uint24 public currentFee = NORMAL_FEE;
    bool public defenseMode;

    uint256 public swapCount;
    uint256 public accruedFees;
    uint256 public totalFeesGenerated;
    uint256 public lastTokenPriceE18;
    uint256 public lastDivergenceBps;
    uint256 public lastSourceBlock;
    uint256 public defenseCallbackCount;

    event AnvilSwap(
        uint256 indexed swapId,
        uint256 tokenPriceE18,
        uint256 swapFeeAmount,
        uint256 accruedFees,
        uint24 activeFeePips,
        bool defenseMode
    );

    event DefenseModeUpdated(
        bool indexed active,
        uint24 newFee,
        uint256 divergenceBps,
        uint256 sourceBlock,
        uint256 callbackCount
    );

    event CallbackIgnored(string reason, uint24 requestedFee, uint256 sourceBlock);

    modifier onlyPoolManager() {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        _;
    }

    constructor(
        IPoolManager poolManager_,
        IPayable callbackProxy_,
        address reactiveSender_,
        address anvlToken_,
        address usdToken_
    ) AbstractCallback(callbackProxy_, reactiveSender_) {
        if (
            address(poolManager_) == address(0) || address(callbackProxy_) == address(0)
                || reactiveSender_ == address(0) || anvlToken_ == address(0) || usdToken_ == address(0)
        ) revert ZeroAddress();

        POOL_MANAGER = poolManager_;
        OWNER = msg.sender;
        ANVL_TOKEN = anvlToken_;
        USD_TOKEN = usdToken_;

        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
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
        });
    }

    /// @notice Reactive Omni callback: toggles dynamic swap fee on Unichain v4 pool.
    /// @dev Absorbing callback — invalid or redundant inputs emit CallbackIgnored instead of reverting
    ///      so the contract never incurs debt-lockout on the callback proxy.
    function setDefenseMode(
        address callbackSender_,
        bool active_,
        uint24 newFee_,
        uint256 divergenceBps_,
        uint256 sourceBlock_
    ) external onlyServiceProvider onlyCallbackSender(callbackSender_) {
        if (newFee_ > LPFeeLibrary.MAX_LP_FEE) {
            emit CallbackIgnored("FEE_TOO_LARGE", newFee_, sourceBlock_);
            return;
        }
        if (defenseMode == active_ && currentFee == newFee_) {
            emit CallbackIgnored("NO_STATE_CHANGE", newFee_, sourceBlock_);
            return;
        }

        defenseMode = active_;
        currentFee = newFee_;
        lastDivergenceBps = divergenceBps_;
        lastSourceBlock = sourceBlock_;
        defenseCallbackCount += 1;

        emit DefenseModeUpdated(active_, newFee_, divergenceBps_, sourceBlock_, defenseCallbackCount);
    }

    /// @notice Covers any outstanding debt on the Reactive Callback Proxy using this contract's ETH balance.
    function coverDebt() external {
        _coverDebt();
    }

    // -------------------------------------------------------------------------
    // Uniswap v4 IHooks implementation
    // -------------------------------------------------------------------------

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        view
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        uint24 feeOverride = currentFee | LPFeeLibrary.OVERRIDE_FEE_FLAG;
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, feeOverride);
    }

    function afterSwap(
        address,
        PoolKey calldata key,
        SwapParams calldata,
        BalanceDelta delta,
        bytes calldata
    ) external override onlyPoolManager returns (bytes4, int128) {
        PoolId poolId = key.toId();
        (uint160 sqrtPriceX96,,,) = POOL_MANAGER.getSlot0(poolId);

        bool anvlIsToken0 = Currency.unwrap(key.currency0) == ANVL_TOKEN;
        uint256 tokenPriceE18 = _computeTokenPriceE18(sqrtPriceX96, anvlIsToken0);

        int128 rawUsdDelta = anvlIsToken0 ? delta.amount1() : delta.amount0();
        uint256 usdVolume = rawUsdDelta < 0 ? uint256(int256(-rawUsdDelta)) : uint256(int256(rawUsdDelta));
        uint256 swapFeeAmount = (usdVolume * uint256(currentFee)) / 1_000_000;

        swapCount += 1;
        accruedFees += swapFeeAmount;
        totalFeesGenerated += swapFeeAmount;
        lastTokenPriceE18 = tokenPriceE18;

        emit AnvilSwap(swapCount, tokenPriceE18, swapFeeAmount, accruedFees, currentFee, defenseMode);
        return (IHooks.afterSwap.selector, 0);
    }

    function _computeTokenPriceE18(uint160 sqrtPriceX96_, bool anvlIsToken0_) internal pure returns (uint256) {
        if (sqrtPriceX96_ == 0) return 0;
        uint256 ratio = uint256(sqrtPriceX96_);
        uint256 priceX96 = FullMath.mulDiv(ratio, ratio, 1 << 96);
        uint256 price1Per0E18 = FullMath.mulDiv(priceX96, 1e18, 1 << 96);
        if (anvlIsToken0_) {
            return price1Per0E18;
        }
        return price1Per0E18 == 0 ? 0 : FullMath.mulDiv(1e18, 1e18, price1Per0E18);
    }

    function beforeInitialize(address, PoolKey calldata, uint160) external pure override returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure override returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert HookNotImplemented();
    }
}

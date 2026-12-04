// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IUnlockCallback } from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { BalanceDelta } from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import { ModifyLiquidityParams, SwapParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title AnvilSwapRouter
/// @notice Minimal Uniswap v4 unlock router enabling 1-click liquidity seeding and exact-input swaps on Unichain Sepolia.
contract AnvilSwapRouter is IUnlockCallback {
    error NotPoolManager();
    error ZeroAmount();

    IPoolManager public immutable POOL_MANAGER;

    enum Action {
        MODIFY_LIQUIDITY,
        SWAP
    }

    struct CallbackData {
        Action action;
        address sender;
        PoolKey key;
        ModifyLiquidityParams liqParams;
        SwapParams swapParams;
    }

    constructor(IPoolManager poolManager_) {
        POOL_MANAGER = poolManager_;
    }

    /// @notice Adds or removes liquidity on a Uniswap v4 pool.
    function modifyLiquidity(PoolKey calldata key_, ModifyLiquidityParams calldata params_)
        external
        returns (BalanceDelta delta)
    {
        bytes memory res = POOL_MANAGER.unlock(
            abi.encode(
                CallbackData({
                    action: Action.MODIFY_LIQUIDITY,
                    sender: msg.sender,
                    key: key_,
                    liqParams: params_,
                    swapParams: SwapParams({ zeroForOne: false, amountSpecified: 0, sqrtPriceLimitX96: 0 })
                })
            )
        );
        delta = abi.decode(res, (BalanceDelta));
    }

    /// @notice Executes an exact-input swap on the Uniswap v4 pool (amountIn > 0).
    function swapExactIn(PoolKey calldata key_, bool zeroForOne_, uint256 amountIn_)
        external
        returns (BalanceDelta delta)
    {
        if (amountIn_ == 0) revert ZeroAmount();
        uint160 sqrtPriceLimit = zeroForOne_ ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        bytes memory res = POOL_MANAGER.unlock(
            abi.encode(
                CallbackData({
                    action: Action.SWAP,
                    sender: msg.sender,
                    key: key_,
                    liqParams: ModifyLiquidityParams({ tickLower: 0, tickUpper: 0, liquidityDelta: 0, salt: bytes32(0) }),
                    swapParams: SwapParams({
                        zeroForOne: zeroForOne_,
                        amountSpecified: -int256(amountIn_),
                        sqrtPriceLimitX96: sqrtPriceLimit
                    })
                })
            )
        );
        delta = abi.decode(res, (BalanceDelta));
    }

    function unlockCallback(bytes calldata rawData_) external override returns (bytes memory) {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        CallbackData memory cb = abi.decode(rawData_, (CallbackData));

        BalanceDelta delta;
        if (cb.action == Action.MODIFY_LIQUIDITY) {
            (delta,) = POOL_MANAGER.modifyLiquidity(cb.key, cb.liqParams, "");
        } else {
            delta = POOL_MANAGER.swap(cb.key, cb.swapParams, "");
        }

        _settleOrTake(cb.key.currency0, delta.amount0(), cb.sender);
        _settleOrTake(cb.key.currency1, delta.amount1(), cb.sender);

        return abi.encode(delta);
    }

    function _settleOrTake(Currency currency_, int128 amountDelta_, address user_) internal {
        if (amountDelta_ < 0) {
            uint256 owed = uint256(int256(-amountDelta_));
            POOL_MANAGER.sync(currency_);
            bool ok = IERC20(Currency.unwrap(currency_)).transferFrom(user_, address(POOL_MANAGER), owed);
            require(ok, "AnvilSwapRouter: transferFrom failed");
            POOL_MANAGER.settle();
        } else if (amountDelta_ > 0) {
            uint256 credit = uint256(int256(amountDelta_));
            POOL_MANAGER.take(currency_, user_, credit);
        }
    }
}

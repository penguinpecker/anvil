// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { Hooks } from "@uniswap/v4-core/src/libraries/Hooks.sol";
import { LPFeeLibrary } from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PoolId, PoolIdLibrary } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { ModifyLiquidityParams } from "@uniswap/v4-core/src/types/PoolOperation.sol";
import { IPayable } from "reactive-lib-omni/interfaces/IPayable.sol";

import { AnvilToken } from "../src/AnvilToken.sol";
import { AnvilHook } from "../src/AnvilHook.sol";
import { AnvilSwapRouter } from "../src/AnvilSwapRouter.sol";
import { HookMiner } from "../src/HookMiner.sol";

interface ICallbackProxyFunding {
    function depositTo(address contract_) external payable;
}

contract DeployUnichain is Script {
    using PoolIdLibrary for PoolKey;

    address internal constant POOL_MANAGER = 0x00B036B58a818B1BC34d502D3fE730Db729e62AC;
    address internal constant UNICHAIN_CALLBACK_PROXY = 0x775c9B990ADe401060B78D0e98684eEf8d2466C1;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 internal constant SQRT_PRICE_1_1 = 79228162514264337593543950336; // 1 ANVL = 1 aUSD

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address reactiveSender = vm.envAddress("ANVIL_REACTIVE_ADDRESS");

        vm.startBroadcast(pk);

        AnvilToken anvl = new AnvilToken("Anvil Token", "ANVL", 1_000_000 ether);
        AnvilToken ausd = new AnvilToken("Anvil USD", "aUSD", 1_000_000 ether);
        AnvilSwapRouter router = new AnvilSwapRouter(IPoolManager(POOL_MANAGER));

        uint160 flags = Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
        bytes memory constructorArgs = abi.encode(
            IPoolManager(POOL_MANAGER),
            IPayable(payable(UNICHAIN_CALLBACK_PROXY)),
            reactiveSender,
            address(anvl),
            address(ausd)
        );
        (address expectedHook, bytes32 salt) =
            HookMiner.find(CREATE2_DEPLOYER, flags, type(AnvilHook).creationCode, constructorArgs);

        bytes memory deployData = abi.encodePacked(salt, type(AnvilHook).creationCode, constructorArgs);
        (bool deployed,) = CREATE2_DEPLOYER.call(deployData);
        require(deployed && expectedHook.code.length > 0, "Hook CREATE2 deploy failed");
        AnvilHook hook = AnvilHook(payable(expectedHook));

        // Sort tokens for Uniswap v4 PoolKey
        (Currency c0, Currency c1) = address(anvl) < address(ausd)
            ? (Currency.wrap(address(anvl)), Currency.wrap(address(ausd)))
            : (Currency.wrap(address(ausd)), Currency.wrap(address(anvl)));

        PoolKey memory poolKey = PoolKey({
            currency0: c0,
            currency1: c1,
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });

        IPoolManager(POOL_MANAGER).initialize(poolKey, SQRT_PRICE_1_1);

        // Seed deep liquidity so demo swaps move price smoothly
        anvl.approve(address(router), type(uint256).max);
        ausd.approve(address(router), type(uint256).max);
        router.modifyLiquidity(
            poolKey,
            ModifyLiquidityParams({ tickLower: -6000, tickUpper: 6000, liquidityDelta: 200_000 ether, salt: bytes32(0) })
        );

        // Fund AnvilHook callback proxy reserve + direct balance for Reactive callback billing
        ICallbackProxyFunding(UNICHAIN_CALLBACK_PROXY).depositTo{ value: 0.005 ether }(address(hook));
        (bool ok,) = payable(address(hook)).call{ value: 0.002 ether }("");
        require(ok, "hook ETH fund failed");

        vm.stopBroadcast();

        console2.log("UNICHAIN_ANVL:", address(anvl));
        console2.log("UNICHAIN_AUSD:", address(ausd));
        console2.log("UNICHAIN_ROUTER:", address(router));
        console2.log("UNICHAIN_HOOK:", address(hook));
        console2.logBytes32(PoolId.unwrap(poolKey.toId()));
    }
}

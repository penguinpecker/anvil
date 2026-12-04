// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { AnvilReactive } from "../src/AnvilReactive.sol";

contract WireReactive is Script {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address reactiveAddr = vm.envAddress("ANVIL_REACTIVE_ADDRESS");
        address unichainHook = vm.envAddress("UNICHAIN_HOOK_ADDRESS");
        address baseNftPool = vm.envAddress("BASE_NFT_POOL_ADDRESS");

        vm.startBroadcast(pk);
        AnvilReactive(payable(reactiveAddr)).wireAndSubscribe(unichainHook, baseNftPool);
        vm.stopBroadcast();

        console2.log("WIRED REACTIVE:", reactiveAddr);
        console2.log("  -> UNICHAIN HOOK:", unichainHook);
        console2.log("  -> BASE NFT POOL:", baseNftPool);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { AnvilReactive } from "../src/AnvilReactive.sol";

interface IReactiveSystemFunding {
    function depositTo(address contract_) external payable;
}

contract DeployReactive is Script {
    address internal constant SYSTEM_CONTRACT = 0x8888888888888888888888888888888888888888;
    uint256 internal constant UNICHAIN_SEPOLIA_ID = 1301;
    uint256 internal constant BASE_SEPOLIA_ID = 84532;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(pk);

        // Fee threshold = 0.5 aUSD; Defense trips at >= 5.00% (500 bps), resets at <= 2.00% (200 bps)
        AnvilReactive reactive = new AnvilReactive{ value: 0.3 ether }(
            UNICHAIN_SEPOLIA_ID,
            BASE_SEPOLIA_ID,
            0.5 ether,
            500,
            200
        );

        // Pre-fund Reactive System reserves via depositTo so reactions & callbacks never debt-pause
        IReactiveSystemFunding(SYSTEM_CONTRACT).depositTo{ value: 1.5 ether }(address(reactive));

        vm.stopBroadcast();

        console2.log("ANVIL_REACTIVE:", address(reactive));
    }
}

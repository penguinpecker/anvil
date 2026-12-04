// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";
import { IPayable } from "reactive-lib-omni/interfaces/IPayable.sol";

import { AnvilToken } from "../src/AnvilToken.sol";
import { AnvilNftPool } from "../src/AnvilNftPool.sol";

interface ICallbackProxyFunding {
    function depositTo(address contract_) external payable;
}

contract DeployBase is Script {
    address internal constant BASE_CALLBACK_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address reactiveSender = vm.envAddress("ANVIL_REACTIVE_ADDRESS");

        vm.startBroadcast(pk);

        AnvilToken ausd = new AnvilToken("Anvil USD", "aUSD", 1_000_000 ether);
        AnvilNftPool nftPool = new AnvilNftPool(ausd, IPayable(payable(BASE_CALLBACK_PROXY)), reactiveSender);

        // Seed Anvil NFT AMM with 10 floor NFTs + 1,000 aUSD reserve ($100 floor = 100 ANVL par)
        ausd.approve(address(nftPool), type(uint256).max);
        nftPool.seedPool(10, 1_000 ether);

        // Pre-fund flywheel treasury (5,000 aUSD) so Reactive callbacks stream real ERC-20 yield
        nftPool.fundFlywheelTreasury(5_000 ether);

        // Mint 2 Broker NFTs to deployer: #11 stays clocked-in for yield, #12 ready for live shakedown dump
        uint256 nft11 = nftPool.mintBrokerNft();
        uint256 nft12 = nftPool.mintBrokerNft();

        // Fund Base Sepolia Callback Proxy reserve + direct balance
        ICallbackProxyFunding(BASE_CALLBACK_PROXY).depositTo{ value: 0.004 ether }(address(nftPool));
        (bool ok,) = payable(address(nftPool)).call{ value: 0.001 ether }("");
        require(ok, "nftPool ETH fund failed");

        vm.stopBroadcast();

        console2.log("BASE_AUSD:", address(ausd));
        console2.log("BASE_NFT_POOL:", address(nftPool));
        console2.log("DEPLOYER_NFT_1:", nft11);
        console2.log("DEPLOYER_NFT_2:", nft12);
    }
}

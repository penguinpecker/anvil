// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @title HookMiner
/// @notice Deterministic CREATE2 salt miner for Uniswap v4 hook permission bitmasks (bottom 14 bits).
library HookMiner {
    uint160 internal constant FLAG_MASK = (1 << 14) - 1;
    uint256 internal constant MAX_LOOP = 200_000;

    function find(address deployer_, uint160 flags_, bytes memory creationCode_, bytes memory constructorArgs_)
        internal
        pure
        returns (address hookAddress, bytes32 salt)
    {
        bytes memory initCode = abi.encodePacked(creationCode_, constructorArgs_);
        bytes32 initCodeHash = keccak256(initCode);

        for (uint256 i = 0; i < MAX_LOOP; i++) {
            salt = bytes32(i);
            hookAddress = computeAddress(deployer_, salt, initCodeHash);
            if (uint160(hookAddress) & FLAG_MASK == flags_) {
                return (hookAddress, salt);
            }
        }
        revert("HookMiner: salt not found");
    }

    function computeAddress(address deployer_, bytes32 salt_, bytes32 initCodeHash_) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer_, salt_, initCodeHash_)))));
    }
}

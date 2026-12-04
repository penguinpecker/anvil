// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title AnvilToken
/// @notice Testnet ERC-20 token (ANVL or aUSD) with a bounded public faucet so any judge or visitor can test live swaps and NFT trades.
contract AnvilToken is ERC20 {
    address public immutable OWNER;
    uint256 public constant FAUCET_AMOUNT = 1_000 ether;

    event FaucetClaimed(address indexed recipient, uint256 amount);

    constructor(string memory name_, string memory symbol_, uint256 initialSupply_) ERC20(name_, symbol_) {
        OWNER = msg.sender;
        if (initialSupply_ > 0) {
            _mint(msg.sender, initialSupply_);
        }
    }

    /// @notice Mints testnet tokens to the caller for interactive demo runs.
    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
        emit FaucetClaimed(msg.sender, FAUCET_AMOUNT);
    }

    /// @notice Owner mint helper for seeding testnet pools and reserves.
    function mint(address to_, uint256 amount_) external {
        require(msg.sender == OWNER, "AnvilToken: not owner");
        _mint(to_, amount_);
    }
}

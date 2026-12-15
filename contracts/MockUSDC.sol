// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title AdaptivePay research token
/// @notice A mock six-decimal token for research. It has no backing or affiliation with USDC.
contract MockUSDC is ERC20, Ownable {
    constructor(address initialOwner)
        ERC20("AdaptivePay Mock USD Coin", "mUSDC")
        Ownable(initialOwner)
    {
        _mint(initialOwner, 1_000_000 * 1e6);
    }

    /// @notice Number of decimal places used to display balances.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mint research tokens. Amount is expressed in base units.
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}

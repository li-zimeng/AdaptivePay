// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PaymentExecution} from "./PaymentExecution.sol";

/// @notice Executes a single non-custodial payment from the caller's token balance.
contract IndividualPayment is PaymentExecution {
    /// @param tokenAddress Deployed ERC-20 contract used for payments.
    constructor(address tokenAddress) PaymentExecution(tokenAddress) {}

    /// @notice Transfer tokens from the caller to the recipient using prior allowance.
    /// @param paymentId Nonzero ID unique to the caller within this instance.
    /// @param recipient Nonzero destination address.
    /// @param amount Nonzero amount in token base units.
    function pay(bytes32 paymentId, address recipient, uint256 amount) external nonReentrant {
        address payer = msg.sender;
        _recordPayment(payer, paymentId, recipient, amount);
        _transferPayment(payer, paymentId, recipient, amount);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {PaymentExecution} from "./PaymentExecution.sol";

/// @notice Executes a bounded batch of payments from the caller in one atomic transaction.
contract AtomicBatchPayment is PaymentExecution {
    struct Payment {
        bytes32 paymentId;
        address recipient;
        uint256 amount;
    }

    error InvalidBatchSize(uint256 count);

    event BatchExecuted(address indexed payer, uint256 paymentCount, uint256 totalAmount);

    /// @notice Maximum supported number of payments per batch.
    uint256 public constant MAX_BATCH_SIZE = 100;

    /// @param tokenAddress Deployed ERC-20 contract used for payments.
    constructor(address tokenAddress) PaymentExecution(tokenAddress) {}

    /// @notice Transfer all payments from the caller using prior allowance.
    /// @dev A failure reverts all transfers, ID reservations, and events.
    /// @param payments Payments with IDs unique to the caller within this instance.
    function batchPay(Payment[] calldata payments) external nonReentrant {
        uint256 count = payments.length;
        if (count == 0 || count > MAX_BATCH_SIZE) revert InvalidBatchSize(count);

        address payer = msg.sender;
        uint256 totalAmount;
        for (uint256 i = 0; i < count; ++i) {
            Payment calldata payment = payments[i];
            _recordPayment(payer, payment.paymentId, payment.recipient, payment.amount);
            totalAmount += payment.amount;
        }

        for (uint256 i = 0; i < count; ++i) {
            Payment calldata payment = payments[i];
            _transferPayment(payer, payment.paymentId, payment.recipient, payment.amount);
        }

        emit BatchExecuted(payer, count, totalAmount);
    }
}

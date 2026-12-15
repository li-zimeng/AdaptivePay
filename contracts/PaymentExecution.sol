// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Shared payment validation, ID tracking, and ERC-20 execution.
abstract contract PaymentExecution is ReentrancyGuard {
    using SafeERC20 for IERC20;

    error InvalidToken(address tokenAddress);
    error ZeroPaymentId();
    error ZeroRecipient();
    error ZeroAmount();
    error PaymentAlreadyProcessed(address payer, bytes32 paymentId);

    event PaymentExecuted(
        address indexed payer,
        bytes32 indexed paymentId,
        address indexed recipient,
        uint256 amount
    );

    /// @notice Immutable token used for payments.
    IERC20 public immutable token;

    /// @notice Whether this instance has processed an ID for the specified payer.
    mapping(address payer => mapping(bytes32 paymentId => bool processed))
        public processedPayments;

    constructor(address tokenAddress) {
        if (tokenAddress.code.length == 0) revert InvalidToken(tokenAddress);
        token = IERC20(tokenAddress);
    }

    /// @dev Validate and reserve the ID before interacting with the token.
    function _recordPayment(address payer, bytes32 paymentId, address recipient, uint256 amount)
        internal
    {
        if (paymentId == bytes32(0)) revert ZeroPaymentId();
        if (recipient == address(0)) revert ZeroRecipient();
        if (amount == 0) revert ZeroAmount();
        if (processedPayments[payer][paymentId]) {
            revert PaymentAlreadyProcessed(payer, paymentId);
        }
        processedPayments[payer][paymentId] = true;
    }

    /// @dev Move base units directly from the payer to the recipient using prior allowance.
    function _transferPayment(address payer, bytes32 paymentId, address recipient, uint256 amount)
        internal
    {
        token.safeTransferFrom(payer, recipient, amount);
        emit PaymentExecuted(payer, paymentId, recipient, amount);
    }
}

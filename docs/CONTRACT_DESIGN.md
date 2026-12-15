# Payment contract design

## Interfaces

| Contract | Interface |
|---|---|
| MockUSDC | `constructor(address initialOwner)`, `decimals() returns (uint8)`, `mint(address to, uint256 amount)`, and standard ERC-20 and Ownable operations |
| IndividualPayment | `constructor(address tokenAddress)`, `pay(bytes32 paymentId, address recipient, uint256 amount)` |
| AtomicBatchPayment | `constructor(address tokenAddress)`, `batchPay(Payment[] calldata payments)`, `MAX_BATCH_SIZE() returns (uint256)` |
| Both executors | `token() returns (address)`, `processedPayments(address payer, bytes32 paymentId) returns (bool)` |

`Payment` has fields `bytes32 paymentId`, `address recipient`, and `uint256 amount`, in that order. Both executors emit `PaymentExecuted(address indexed payer, bytes32 indexed paymentId, address indexed recipient, uint256 amount)` for each completed transfer. A successful batch then emits `BatchExecuted(address indexed payer, uint256 paymentCount, uint256 totalAmount)`. All amounts are integer token base units. The batch total uses checked `uint256` addition.

## Token and authorization

MockUSDC uses OpenZeppelin ERC20 and Ownable. Its initial owner receives 1,000,000 mUSDC at six decimals and can mint more. It is an unbacked research token. Each executor has an immutable token address and rejects addresses with no deployed code, including zero. Code presence alone establishes neither ERC-20 semantics nor exact transfer amounts. This design and its measurements assume the supplied MockUSDC or an equivalent standard token, with fee-on-transfer, rebasing, and adversarial token behavior outside the supported model.

The user approves the selected executor through the token contract and submits the payment transaction from their own account. Both executors use `SafeERC20.safeTransferFrom(msg.sender, recipient, amount)` through the common implementation. They have no owner role, payer override, or internal user balances. Future scheduler integration must preserve the payer transaction identity and account for allowances to the chosen executor.

## Payment identity and rollback

The shared implementation rejects zero IDs, zero recipients, zero amounts, and repeated IDs for the caller. It records validated IDs before any external transfer. Each executor uses OpenZeppelin `ReentrancyGuard` on its entry point. Batch execution checks the 1–100 size bound, reserves all IDs and computes the total, then performs transfers in input order. This catches intra-batch duplicates before calling the token. If validation or a transfer reverts, the transaction discards all state changes and logs, including earlier transfers and consumed allowance. The caller can retry an ID introduced by a reverted transaction after correcting the failure.

Processed IDs belong to a specific contract instance and payer. The same ID can execute for a different payer or in a different instance, including the other execution method. A future scheduler must track payments across execution choices and reconcile the status of prior submissions before retrying to avoid double payment.

## Gas comparison

Both entry points apply the same per-payment semantics. Individual execution reserves and transfers one payment. Atomic execution adds array decoding, two bounded passes, total accumulation, and one summary log. It applies the guard once and fits multiple payments into one transaction, so transaction overhead and some state access costs may be shared. The [experiment protocol](EXPERIMENT_PROTOCOL.md) defines matched inputs and separate treatment of setup costs.

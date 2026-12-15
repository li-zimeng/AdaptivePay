# Architecture

## Blockchain execution

Step 2 implements `MockUSDC.sol` as a six-decimal research ERC-20, `IndividualPayment.sol` for one payment per transaction, and `AtomicBatchPayment.sol` for up to 100 payments per transaction. The two executors share `PaymentExecution.sol`, which validates and records payer-scoped IDs and transfers base units from the caller directly to each recipient. The caller approves the selected executor on the token before submitting payments.

Atomic batches validate and reserve every ID before transferring any tokens. A revert discards all balance, allowance, ID, and log changes in the batch. Each executor instance keeps its own per-payer ID mapping. Future off-chain integration must reconcile submissions across both instances before switching execution paths or retrying an uncertain transaction. See [contract design](CONTRACT_DESIGN.md).

`FaultTolerantBatchPayment.sol` is a planned extension to investigate per-payment outcomes.

The target networks are the local Hardhat network (31337), Ethereum Sepolia (11155111), and Base Sepolia (84532).

## Off-chain scheduling

The scheduler will track unique payment IDs, integer token amounts, arrival times, and deadlines. Off-chain timestamps and durations will use milliseconds. The queue feeds the immediate, fixed-size, fixed-time-window, and DCAB policies through a common decision interface. Fee and arrival-rate estimates and deadline monitoring provide inputs for DCAB. Decision logs will record the observed queue, inputs, policy, trigger, and selected payment IDs.

## Evaluation

Seeded workload generation and a discrete-event simulator will produce repeatable strategy comparisons. Separate local runs and testnet measurements will capture observed execution outcomes and fees. Analysis will preserve provenance and render reproducible figures.

## Dashboard

The planned React dashboard includes a payment console, live scheduling demonstration, strategy comparison, reliability experiments if P2 proceeds, research results, and blockchain transaction records. Measurements will display their source and network. Frontend and backend dependencies will be selected when implementation begins.

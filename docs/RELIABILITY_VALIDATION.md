# Step 9 · Reliability Validation

The offline simulator and local queue were tested without compiling contracts or contacting a chain. Existing Solidity, execution contracts, benchmark logic, and the simulation engine were left intact. These are regression and stress checks.

## Verified behavior

| Scenario | Observed result |
|---|---|
| One deterministic failure draw among three requests | Individual execution recorded one failed payment and two successful payments. One atomic execution of the same requests failed all three with zero partial success. The failed transaction still counted once and incurred the modeled fee. |
| Duplicate submission and receipt | Resubmitting an in-flight ID failed. A failed terminal outcome could not be overwritten by a successful receipt or inserted into the queue again. The invalid zero ID was rejected. |
| 326 requests, multiple payers, one slot, strict deadlines and long idle interval | The atomic batch sizes were 100, 100, 20, 100, 5 and 1. Each transaction used one payer. All requests were submitted, received terminal records and counted as deadline misses. Capacity wait was visible under an extreme BigInt price change. The last request after the long gap drained on input close. |
| Empty input | Zero transactions and fees, no manufactured receipts, and an undefined miss rate. |

Every run checked arrived = successful + failed + pending, with no leftover work after normal drain, no repeated transaction assignment, and one terminal lifecycle event per payment. A locally timed-out payment remains eligible. Failure is either terminal or unresolved at the observer, and the simulator never invents a successful replacement. Existing Step 6–8 tests add coverage for EDF, timing boundaries, causality and parity with the frozen Baselines.

The atomic simulator applies one receipt outcome to all constituents. It has no token balance or allowance state to roll back. Existing accepted contract tests separately cover rollback of balances, allowance, processed IDs and logs on revert. They also cover cross-executor reuse of the same ID. We inspected these existing tests and contract storage and did not rerun Hardhat for this stage. Successful-path gas is the explicit approximation used for failed simulated receipts, since no failure gas profile is calibrated.

## Confirmed outcomes and retry limits

| Status | Safe handling |
|---|---|
| Confirmed success | Reconcile the receipt and expected events or state before recording success. Never resubmit an already successful logical payment. |
| Confirmed failure | Record the revert and its consumed fees. A deliberate retry is only safe after verifying the original transaction cannot produce a successful effect, checking nonce/replacement and the relevant finalized state, and preserving the same logical identity in caller-side accounting. |
| Unknown transaction outcome | A timeout or missing receipt leaves the outcome unknown. Preserve the signed hash and nonce, reconcile with trusted chain evidence, and stop automated submissions for that logical payment. Do not switch executors. |

IndividualPayment and AtomicBatchPayment deploy separate payer-scoped processed-ID mappings. A success through one executor leaves the other's namespace untouched. A caller-side durable ledger and chain reconciliation are required for cross-executor exactly-once semantics under crash, concurrent workers or reorg. The current offline queue and existing public benchmark journal do not constitute a production distributed payment ledger or retry implementation.

DCAB's audited urgent-first rule and maxWait control voluntary policy decisions when a slot is available. A finite executor and arbitrary arrivals prevent general deadline or starvation guarantees. A receipt observation timestamp does not establish network finality. No formal security proof or production readiness claim is inferred from these tests.

Run from the project root using Node.js 26:

    node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
    node --test scheduler-tests/*.test.ts

# Planned experiment protocol

## Policies

| Policy | Dispatch rule |
|---|---|
| Immediate individual | Submit each payment at arrival |
| Fixed-size batch | Submit when the configured batch size is reached |
| Fixed-time-window batch | Submit pending payments at fixed window boundaries |
| DCAB | Choose dispatch time and batch size from deadlines, queue state, and fee and arrival estimates |

Specify batch caps, deadline handling, same-timestamp event order, and end-of-run draining before collection. Apply shared workload traces and fee scenarios across policies. Record each policy's parameters and tune them using a separate workload set from the evaluation set.

## Experimental variables

- Low-frequency, steady high-frequency, and bursty arrivals.
- Stable and volatile network fee scenarios.
- Deadline distributions, including heterogeneous deadlines, and batch capacity.
- Individual and atomic batch transactions on Ethereum Sepolia and Base Sepolia. Record batch sizes and use comparable payment inputs and contract setup across both networks.
- If P2 proceeds, controlled transfer failures and their positions within otherwise comparable batches.

## Comparing the execution contracts

Use the same MockUSDC build, payer and recipient balances, ordered payment IDs, recipients, amounts, compiler settings, and allowance setup for both methods. Compare the same set of successful payments using individual transactions and atomic transactions across several batch sizes, including size one. Use fresh state or matched snapshots and document zero-to-nonzero balance changes, repeated recipients, and approval policy. Report approval and deployment fees separately from payment execution. Record approval costs per executor if including setup in an end-to-end scenario.

Both methods use the same payer identity, payment validation and ID storage, ERC-20 transfer path, per-payment event, and reentrancy guard. Batch execution adds array calldata, bounded loops for upfront ID reservation and transfers, checked aggregation, and one summary event. Batching also amortizes transaction overhead and guard operations, and can reuse warm state within a transaction. Attribute observed differences to the full execution paths under test. A direct ERC-20 transfer can serve as a separate reference in a future stage.

Run failure cases separately from successful cost measurements. Compare state and receipt outcomes after failures, accounting for the possibility of an individual sequence completing earlier payments while a failed atomic batch completes zero. Step 2 local assertions establish functional behavior. Step 3 measures successful execution gas on the local Hardhat network. Public testnet measurements and a dedicated failure benchmark remain planned.

## Implemented local gas experiment

The [Step 3 benchmark](LOCAL_GAS_BENCHMARK.md) runs direct transfer, individual payment, and atomic batch workloads at sizes 1, 2, 5, 10, 20, 50, and 100. It tests fresh and pre-seeded distinct recipients with three deterministic repetitions per configuration. Snapshot reverts restore payment IDs, balances, and allowances between runs. Both executors use the same finite allowance above the maximum workload requirement. Deployment, approval, and seeding are recorded separately. The analysis validates receipt aggregation and distinguishes observed lookup values, fitted results, and held-out size errors.

## Metrics

Report native-token fees per completed payment and total fees, recording failed transaction costs and the denominator. Record execution gas and effective gas price and capture any separately reported L1 data fee on Base. Avoid adding a component twice when a provider reports a total. Report submission latency, completion latency, median and tail percentiles, deadline miss rate, throughput, batch-size distribution, and payment and transaction failure rates. Define completion and deadline miss semantics before running experiments, including treatment of failed and unfinished payments.

## Reproducibility and provenance

Version input configurations, seeds, run commands, tool versions, analysis code, and figure scripts. Preserve raw data and record the code revision. Compare paired runs with identical traces and report variability across seeds. Log remote chain IDs, deployment addresses, block numbers, transaction hashes, and raw receipt fields. Preserve the units and conversion inputs used in any cost normalization.

Label each record as simulation, local chain, or public testnet. Simulation fees and latencies are modeled. Local chain measurements verify behavior and capture execution under the local configuration. Testnet observations reflect the sampled networks and time periods. Report relationships with uncertainty and interpret testnet economics within the sampling limits.


## Public testnet preparation

Step 4.1 validates deployment tooling and smoke payments locally. The [deployment protocol](TESTNET_DEPLOYMENT.md) records the shared compiler configuration, setup receipts, and availability of raw Base fee fields. Future public experiments will use new recipient workloads or explicitly managed on-chain balances and IDs. They will measure direct, individual, and atomic batch execution separately from deployment, approvals, and demonstrations, and retain submission and inclusion timing with the receipt provenance.

## Step 5.1 public payment benchmark infrastructure

The [testnet benchmark runbook](TESTNET_BENCHMARK.md) defines pilot and full workload matrices, recipient seeding and allowance controls, separate setup receipts, spending checks, and matched method comparisons. Its public measurement stage remains pending. Local validation output is separate from the preserved Step 3 benchmark and from public results.

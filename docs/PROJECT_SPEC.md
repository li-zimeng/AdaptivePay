# Project specification

AdaptivePay investigates deadline-constrained stablecoin payment scheduling, application-level batching, and Ethereum Layer 2 scaling. Deadline- and Cost-Aware Adaptive Batching (DCAB) is the proposed contribution. It will use individual payment deadlines, queue state, estimated arrival rates, and estimated network fees to select submission times and batch sizes. Conclusions will follow the measured cost, latency, and reliability trade-offs, including scenarios in which a baseline performs better.

## Research questions

1. **RQ1.** How do application-level batching and Layer 2 scaling interact in per-payment transaction cost?
2. **RQ2.** How do workload arrival rates, network fees, and heterogeneous deadlines affect batching decisions?
3. **RQ3.** How does DCAB compare with immediate individual payments, fixed-size batching, and fixed-time-window batching?
4. **RQ4.** How does a failed transfer propagate through an atomic batch, and can fault-tolerant execution improve reliability?
5. **RQ5.** Where are the proposed method's limitations, and what trade-offs drive them?

## Scope and priorities

| Priority | Planned scope |
|---|---|
| P0 | Six-decimal MockUSDC, individual and atomic batch contracts, automated contract tests, Ethereum Sepolia and Base Sepolia deployment, L1/L2 × individual/batch measurements, and a basic frontend |
| P1 | Payment queue, three baselines, DCAB, seeded workloads, discrete-event simulation, cost and latency analysis, and research dashboard |
| P2 | Fault-tolerant execution, failure propagation experiments, detailed ablations, historical fee traces, and dashboard extensions |

P0 and P1 are the core scope. P2 proceeds only when it does not delay the core deliverables. Step 1 established the development environment. Step 2 implements MockUSDC, individual and atomic batch execution, and local contract tests. Testnet deployment, comparative measurements, scheduling, simulation, and the dashboard remain planned. Technical review follows each step. A single developer owns implementation, evaluation, frontend, paper, and video.

## Final deliverables

- Complete GitHub repository with Solidity contracts and automated tests.
- Functional web frontend.
- Real testnet deployments and transaction records.
- Reproducible experimental data, analysis, and figures.
- Research paper and demonstration video.

Submission is due December 19, 2026 at 11:59 PM. Public testnet transactions and remote repository creation or pushes require explicit authorization.

# AdaptivePay

AdaptivePay studies when a stablecoin payment service should send a transfer immediately, batch it with other transfers, or wait. Its online scheduler, Deadline- and Cost-Aware Adaptive Batching (DCAB), uses payment deadlines, observed fees, estimated arrivals and delays, and executor capacity.

[GitHub repository](https://github.com/li-zimeng/AdaptivePay)

## Authors

Ming Kiu Ng (mn3939) and Zimeng Li (zl6655)  
NYU Tandon School of Engineering  
Intro to Blockchain and Distributed Ledger Technology

## Key Results

| Evidence | Result |
| --- | --- |
| Local Hardhat | 126 gas benchmark runs. Atomic batching first saved gas at two payments. |
| Public testnets | 96 experiment groups, 576 actual transaction receipts, and 432 successful logical payments. Base Sepolia used less gas but paid 1.99× the execution fee of Ethereum Sepolia across the sampled payment workload. |
| Original simulation and baseline calibration | 4,780 runs and 2,390,000 simulated payment evaluations. DCAB versus Immediate reduced paired mean modeled execution fees by 27.13% (95% bootstrap CI 26.37–27.84%) and reduced macro-average deadline misses from 24.12% to 2.98%. |
| E5 network calibration | 320 additional runs and 160,000 simulated payment evaluations, bringing the combined totals to 5,100 runs and 2,550,000 evaluations. Base-calibrated DCAB execution-fee savings versus Immediate ranged from near zero to 54.82% across four representative scenarios. |

Fixed policies sometimes achieved lower modeled fees or shorter tail latency.

## System Architecture

The offline simulator compares DCAB, Immediate, Fixed-size and Fixed-window on shared inputs. An independent benchmark runner exercises Solidity payment contracts on Hardhat and the public testnets. Measured gas profiles inform simulation costs. The dashboard displays both evidence streams and runs offline replays. [Architecture figure](paper/figures/architecture.pdf)

## Repository Structure

| Path | Contents |
| --- | --- |
| `contracts/`, `test/` | Mock token, payment contracts and Hardhat tests |
| `src/scheduler/`, `scheduler-tests/` | Simulator, scheduling policies, and regression tests |
| `frontend/` | Local dashboard, simulation API, and tests |
| `scripts/`, `experiments/` | Deployment, benchmarking, offline acceptance, and simulation analysis |
| `deployments/`, `data/`, `results/` | Public receipts and metadata, gas profiles, formal analysis and reproducible figures |
| `paper/`, `docs/` | Paper, source files, and research methods |

## Requirements and Quick Start

Use Node.js 26.7.0 (verified with npm 11.19.0) and Python 3.12.6 for the analysis scripts. Hardhat 3.21.2 resolves Solidity 0.8.28; first-time installation and compiler download need network access. Figure generation uses system Cairo, and paper compilation uses Tectonic.

```sh
npm ci
npm run compile
npm run typecheck
npm test
node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
node --test scheduler-tests/*.test.ts
node node_modules/typescript/bin/tsc -p frontend/tsconfig.json
node --test frontend/dashboard.test.ts
python3 -m unittest discover -s experiments/scheduler-evaluation -p 'test_*.py'
node frontend/server.ts
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). Use Live Simulation to compare policies, Benchmarks for local and testnet measurements, and Experiments for the formal scheduling results. The dashboard binds to loopback and uses the archived results locally. No RPC credentials are needed for these commands.

## Smart Contracts and Testnet Deployments

| Network | Chain ID | MockUSDC | IndividualPayment | AtomicBatchPayment |
| --- | ---: | --- | --- | --- |
| Ethereum Sepolia | 11155111 | [`0x5f86e121a0aBE26367c76575e1023547f92A2caB`](https://sepolia.etherscan.io/address/0x5f86e121a0aBE26367c76575e1023547f92A2caB) | [`0xb73471f728a35D55ed33DCFf465d4DA1F3e0e90C`](https://sepolia.etherscan.io/address/0xb73471f728a35D55ed33DCFf465d4DA1F3e0e90C) | [`0x649545a80dAC8adEEbE6E20A8939f5c726007495`](https://sepolia.etherscan.io/address/0x649545a80dAC8adEEbE6E20A8939f5c726007495) |
| Base Sepolia | 84532 | [`0x5f86e121a0aBE26367c76575e1023547f92A2caB`](https://sepolia.basescan.org/address/0x5f86e121a0aBE26367c76575e1023547f92A2caB) | [`0xb73471f728a35D55ed33DCFf465d4DA1F3e0e90C`](https://sepolia.basescan.org/address/0xb73471f728a35D55ed33DCFf465d4DA1F3e0e90C) | [`0x649545a80dAC8adEEbE6E20A8939f5c726007495`](https://sepolia.basescan.org/address/0x649545a80dAC8adEEbE6E20A8939f5c726007495) |

The deployment artifacts record runtime bytecode checks and link to the public deployment and smoke transactions.

## Reproducing Experiments

The release includes the accepted aggregate results, all required testnet evidence, the gas profiles, and the SVG figures used by the dashboard. Run commands that regenerate results in a disposable copy.

| Task | Command | Outputs |
| --- | --- | --- |
| Local gas benchmark | `npm run reproduce:local` | `results/local-gas/`, local gas profile |
| Original scheduler smoke | `node experiments/run_scheduler_evaluation.ts smoke` then `python3 experiments/scheduler-evaluation/analyze.py results/scheduler-evaluation/smoke` | `results/scheduler-evaluation/smoke/` |
| Original formal scheduler evaluation | `node experiments/run_scheduler_evaluation.ts full` then `python3 experiments/scheduler-evaluation/analyze.py results/scheduler-evaluation/full` | `results/scheduler-evaluation/full/` |
| Offline testnet acceptance | `node scripts/verify_full_calldata.mjs` then `python3 scripts/accept_testnet_full.py` | `results/testnet-analysis/`, Sepolia and Base gas profiles |
| E5 network calibration | `node experiments/run_scheduler_calibration.ts` | `results/scheduler-calibration/analysis.json` |
| Paper evidence | `python3 paper/build_evidence.py` | Paper evidence manifest, generated tables and vector figures |

For checkpoint-level verification with access to the separate archive, extract `AdaptivePay-Simulation-Raw.tar.gz` from the project root, then run `python3 frontend/verify_data.py`. The separate archive is kept outside this repository and restores only the formal `raw/` and `inputs/` directories. Alternatively generate those files using the formal scheduler commands above with the pinned toolchain and committed configuration. [Experiment protocol](docs/SCHEDULER_EVALUATION.md) · [Testnet acceptance and E5 method](docs/ONCHAIN_CALIBRATION.md)

Optional public-network benchmark commands send transactions and require explicit authorization, an RPC URL, a funded testnet signer, and the deployment prerequisites in [the testnet benchmark guide](docs/TESTNET_BENCHMARK.md). The default reproduction commands above run locally.

## Research Paper

[AdaptivePay_Final.pdf](paper/AdaptivePay_Final.pdf) · [Editable source and build instructions](paper/README.md)

## Limitations

Testnet costs reflect short sampling windows. Base Sepolia operator fees and exact total fees are unavailable in the archived receipts. The simulated costs are modeled execution fees, and client receipt observation is distinct from protocol finality. The system is a research prototype with per-contract payment-ID checks and no production security audit or cross-contract exactly-once recovery.


## Demo Video

[Watch the AdaptivePay Demo on YouTube](https://www.youtube.com/watch?v=lny0tE0zVek)

The video introduces the project background, system architecture, and DCAB scheduling algorithm, followed by a live demonstration of the AdaptivePay dashboard, including Overview, Live Simulation, Benchmarks, and Experiments.

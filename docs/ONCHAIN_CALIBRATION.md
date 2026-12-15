# Testnet measurements and network calibration

## Evidence and reproduction

The completed immutable input is `results/testnet-benchmark/adaptivepay-full-001`.
Each network's metadata matches the frozen configuration and journal. Offline
validation replays balances, allowances and processed IDs, matches exported
receipts to the recorded steps and hashes, and checks the ABI-encoded operation
against every saved calldata hash. The runner checked token and payment event
logs on chain before marking each operation complete. The normalized export
retains the validated call, receipt and state evidence, with no verbatim logs.
The offline verifier therefore cannot re-decode event topics independently.
The original receipts remain traceable by public transaction hash.

Run from the repository root with the existing locked dependencies:

```sh
node scripts/verify_full_calldata.mjs
python3 scripts/accept_testnet_full.py
node experiments/run_scheduler_calibration.ts
repeat_dir="$(mktemp -d /tmp/adaptivepay-e5.XXXXXX)"
node experiments/run_scheduler_calibration.ts "$repeat_dir"
cmp results/scheduler-calibration/analysis.json "$repeat_dir/analysis.json"
python3 paper/build_evidence.py
```

The offline commands write only derived analysis, profiles, E5 and paper artifacts.
`results/testnet-analysis/acceptance.json` records SHA-256 per input and the
canonical dataset digest. `transactions.csv` contains receipt-level fees and
links. `runs.csv` contains group totals and per-payment execution fees.
`scenario_summary.csv` reports three-repeat gas statistics and matched-route
comparisons. `fee_components.csv`, `latency_summary.csv` and
`local_comparison.csv` keep separate units and denominators. Fee sums use exact
integer wei. Ratios of fee sums are reported against the matching Individual
cell, with payment-only and setup-inclusive columns kept separate.

## Receipt accounting

Ethereum Sepolia (11155111) and Base Sepolia (84532) each contributed 48 complete
groups, 132 payment receipts and 156 setup receipts. Each chain delivered 216 of
216 payments of 10 mUSDC, totaling 2,160 mUSDC. There were zero failed payments
or unresolved operations. The combined 432 logical payments are carried by 264
payment transactions. Setup transactions are approvals and recipient mints.

The normalized fields preserve per-transaction `gasUsed` and
`effectiveGasPrice` from the receipt, with the product defining the charged
execution component in wei. Base's recorded `l1Fee` is independently parsed from
hex and checked against the normalized row. All 288 Base receipts contain
execution and L1 data fees, and none contains a confirmed operator fee. A
historical estimate of zero exists in the export, but it is not counted toward
the actual subtotal. Reconstruction would require authenticated historical
parameters or independent historical archive evidence, so exact totals remain
null. Ethereum Sepolia execution fees cover the transaction charges in this
non-blob workload. No USD conversion is used.

The payment latency is the client's observation timestamp minus submission
start. The group measure starts at the first payment submission and ends with
the last payment receipt observation. It includes serialization and intervening
client work. Both differ from protocol finality and from simulated per-request
end-to-end latency.

## Network execution environment

Ethereum Sepolia receipts span blocks 12,343,102–12,343,582 on December 15,
2026 UTC. The Ethereum Foundation confirms that Glamsterdam activated on
Sepolia on October 6, 2026 at 13:53:36 UTC. The activation introduces state
creation and access repricing. EIP-8037 reprices clean zero-to-nonzero storage
writes and EIP-8038 updates access costs. The payment contracts initialize a
processed-ID slot for each transfer, and fresh recipients additionally initialize
the token balance slot. The approximately 97,920-gas fresh premium at size
ten on Sepolia is consistent with the new storage charging schedule. Receipt
gas totals do not identify individual opcode contributions.

Base Sepolia receipts span blocks 72,128,819–72,140,346 on December 15 UTC,
after the Base client release's October 21, 2026 Denim activation. Gas measurements
are close to local Osaka measurements, but bytecode equality and receipt
aggregates do not establish identical execution schedules. Both deployments
share the same verified runtime bytecode and Cancun compiler target. The
compiler target does not establish either network's runtime fork.

- [Ethereum Foundation activation announcement](https://blog.ethereum.org/2026/09/17/glamsterdam-testnet-announcement)
- [Ethereum Foundation activation confirmation](https://blog.ethereum.org/en/2026/12/01/glamsterdam-hoodi-reschedule)
- [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037) and [EIP-8038](https://eips.ethereum.org/EIPS/eip-8038)
- [Base official client releases](https://github.com/base/base/releases/tag/v1.5.0)
- [Ethereum receipt API fields](https://ethereum.github.io/execution-apis/api/methods/eth_getTransactionReceipt/)

## E5 design

The two network profiles are derived from homogeneous cells at 1, 2, 5 and 10.
Atomic fits use three remaining sizes to predict the held-out mean at each
size. Individual uses a constant per-payment cost with the same leave-one-size
procedure. E5 caps every route at ten and uses the rounded lookup with upward
interpolation. Mixed-state costs use a count-weighted approximation.
The original local profile and E1–E4 artifacts are unchanged.

E5 uses the four representative scenarios from the locked protocol, seeds
201–210, and the original fixed baseline parameters. The local control and
Base-calibrated variant both cap batches at ten. The latter substitutes the
Base cost profile and selects a pooled Base payment latency by a deterministic
draw keyed on each five-second service epoch. Its 132 observations are from
this short execution window, not a long-run fee or service trace. Both variants
share the original synthetic fee scenarios and use execution-only modeled
costs. The question is sensitivity to joint gas and service calibration, not
identification of separate causal effects. Across the two model variants there
are 320 runs and 160,000 simulated evaluations, separate from the 160,000
fixed-policy tuning evaluations in the original study.

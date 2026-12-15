# Local gas benchmark

Step 3 measures payment transaction gas from mined receipts on the in-process Hardhat EDR L1 network (chain ID 31337, Osaka hardfork). The contracts were built with solc 0.8.28 targeting Cancun. The compiled standard JSON input omitted the optimizer setting, so optimization was disabled. The benchmark separates execution gas, setup gas, and local monetary fees. Source hashes, build identity, and the exact configuration are recorded in [metadata.json](../results/local-gas/metadata.json).

## Design and controls

| Factor | Values |
|---|---|
| Execution methods | `direct`: one `MockUSDC.transfer` per payment. `individual`: one `IndividualPayment.pay` per payment. `atomic_batch`: one `AtomicBatchPayment.batchPay` per workload. |
| Recipient balances before payment | `fresh`: 0 mUSDC. `existing`: 1 mUSDC. |
| Workload sizes | 1, 2, 5, 10, 20, 50, 100 distinct recipients. |
| Repetitions | 3 per configuration. |
| Amount and token | 10 mUSDC per payment, six decimals. |
| Payer and contract configuration | Same payer with 1,000,000 mUSDC, same token and executor instances, max batch size 100. |
| Allowance | 1,000,000,001 base units per executor, one base unit above the maximum workload requirement. |

The runner deploys all three contracts and approves both executors once. It snapshots the initial zero-balance recipient state, runs one workload, then restores the snapshot and takes another. After the fresh group it mints 1 mUSDC to each of the 100 recipients, leaving the payer balance unchanged, and repeats the snapshot procedure for the existing group. This restores balances, allowances, and payment IDs between individual runs. Each configuration uses an identical prefix of deterministic addresses and IDs derived from Keccak-256 with the configured namespace and zero-based index. There is no random seed. The same finite allowance applies to both executors and the extra unit prevents a depletion refund. Direct transfers leave both allowances untouched.

Each mined payment receipt is checked against the expected token transfer logs and executor events, including the atomic batch summary. The runner validates payer and recipient balances, consumed allowance, clean initial payment IDs, and successful post-execution ID state. It keeps rows for reverted or unmined attempts, marks affected runs invalid, records failures in metadata, and exits nonzero for incomplete output. The analyzer rejects invalid or incomplete input before fitting models.

`direct` is a lower-feature ERC-20 reference, with ERC-20 transfer events and no payment ID management or payment execution events. The primary comparison pairs the two executors, which share per-payment validation, payer identity, transfer and ID semantics, and per-payment events. The batch path adds summary logging, array calldata, aggregation, and two bounded passes. It amortizes transaction overhead and some state accesses.

## Outputs and metrics

| File | Contents and keys |
|---|---|
| `transactions.csv` | One row per payment transaction attempt. Key is `run_id` plus `transaction_index`. Contains experiment dimensions, local receipt hash and block, gas used, effective gas price, transaction fee, payment count, status, chain ID, measurement source and error. |
| `runs.csv` | One row per workload. Contains successful and failed payment counts, mined payment transaction count, gas and fee totals, gas per successful payment and validation status. |
| `summary.csv` | One row per method, recipient state and size. Contains gas mean, minimum, maximum, sample standard deviation and count, plus relative reductions, marginal gas and repeated-run consistency. |
| `overhead.csv` | One receipt per setup operation. Deployment, approval and existing-recipient minting are tagged separately. |
| `metadata.json` | UTC timestamps, tools, compiler input, network, configuration, source hashes, units and methodology, completeness, and error records. |
| `analysis.json` | Setup totals and results of the independent repeat comparison when requested. |
| `figures/*.svg` | Five vector figures generated from the validated data and model. |
| `data/gas-profiles/local-gas-profile.json` | Versioned machine-readable measured lookup tables, estimates, model errors and supported inputs. |

Receipt gas includes intrinsic transaction gas. Primary totals exclude all setup receipts. Fee in wei equals receipt gas used multiplied by receipt effective gas price. The benchmark stores exact integer quantities in decimal form and keeps fees separate from gas. Gas per payment divides run gas by successful payments. Reductions use the matching IndividualPayment mean as baseline. Marginal gas is the change in mean total divided by the change in payment count between successive measured sizes. The observed gas break-even is the smallest measured size at which the batch uses strictly less total gas than the individual path.

## Measured results

All 126 runs validated. The benchmark captured 2,298 payment receipts, covering 3,384 successful payments across the three methods. It also captured 105 setup receipts. Gas sequences matched across the three repetitions in all 42 groups. Each group's sample standard deviation was zero. A separate benchmark invocation matched all 2,298 ordered payment gas values and all 105 setup gas values.

| Payment count | Fresh direct | Fresh individual | Fresh batch | Existing direct | Existing individual | Existing batch |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 52,119 | 90,090 | 93,163 | 35,019 | 72,990 | 76,063 |
| 2 | 104,238 | 180,168 | 147,612 | 70,038 | 145,968 | 113,412 |
| 5 | 260,595 | 450,438 | 310,995 | 175,095 | 364,938 | 225,495 |
| 10 | 521,190 | 900,888 | 583,300 | 350,190 | 729,888 | 412,300 |
| 20 | 1,042,380 | 1,801,776 | 1,127,898 | 700,380 | 1,459,776 | 785,898 |
| 50 | 2,605,938 | 4,504,416 | 2,761,668 | 1,750,938 | 3,649,416 | 1,906,668 |
| 100 | 5,211,840 | 9,008,784 | 5,484,586 | 3,501,840 | 7,298,784 | 3,774,586 |

The observed batch break-even against IndividualPayment was **2 payments** for both recipient states. At that size, batch gas was lower by **18.07% fresh** and **22.30% existing**. At size 100 the reductions reached **39.12%** and **48.28%**. A one-payment batch cost 3,073 gas more than individual execution in both states. Direct transfers used the least gas at every measured size. Each matching fresh workload used 17,100 additional gas per payment compared with existing recipients for all three methods. The observed atomic marginal gas between sampled sizes ranged from 54,449 to 54,461 for fresh recipients and from 37,349 to 37,361 for existing recipients.

| Setup operation | Gas used |
|---|---:|
| MockUSDC deployment | 1,148,778 |
| IndividualPayment deployment | 527,936 |
| AtomicBatchPayment deployment | 671,366 |
| IndividualPayment approval | 46,904 |
| AtomicBatchPayment approval | 46,904 |
| Existing-recipient minting, 100 receipts | 5,415,840 total |

Deployment is per contract instance. Approval is per payer and executor and may recur when allowance needs replenishment. Recipient minting is experiment setup. If the executors are already deployed and the payer needs its first approval, add 46,904 gas to the chosen executor workload. For two fresh payments this gives 227,072 gas via IndividualPayment or 194,516 gas via AtomicBatchPayment. Direct transfers require no executor approval.

## Empirical model

Fit `G_batch(n) = alpha + beta * n` by ordinary least squares, weighting each measured size equally. This uses one mean per size. Test the fit on held-out sizes 5 and 50 using coefficients computed from sizes 1, 2, 10, 20, and 100. The held-out workloads still share the same deterministic address and ID generator.

| Recipient state | Full-fit alpha | Full-fit beta | Full-fit R² | MAE | RMSE | Max absolute | Max relative |
|---|---:|---:|---:|---:|---:|---:|---:|
| Fresh | 38,707.159 | 54,458.893 | 0.999999999967 | 9.452 | 10.530 | 16.190 | 0.008769% |
| Existing | 38,707.159 | 37,358.893 | 0.999999999930 | 9.452 | 10.530 | 16.190 | 0.011414% |

Errors above are in-sample. Held-out MAE was 13.092 gas, RMSE 14.736 gas, and maximum absolute error 19.856 gas in both states. Held-out maximum relative error was 0.002035% fresh and 0.002807% existing. R² on just two held-out points is descriptive. In-sample residuals are small and vary with workload size. The fit does not establish an error bound for other calldata or token states.

For IndividualPayment, `n * G_individual(1)` uses 90,090 gas per fresh payment or 72,990 per existing payment. On the six other measured sizes it had MAE 60 gas, RMSE 95.499 gas, and maximum absolute error 216 gas in both states. The maximum relative errors were 0.006660% fresh and 0.008221% existing.

The [gas profile](../data/gas-profiles/local-gas-profile.json) prioritizes measured lookup values. It permits piecewise-linear interpolation, rounded up to whole gas units, for unmeasured batch sizes between observed points. It excludes extrapolation beyond the measured range and does not model mixed recipient states. Fitted parameters and empirical residuals are provided separately from measured values.

## Reproduction

Run from the project root with the locked Node dependencies installed and Python 3. The analyzer and SVG renderer use the Python standard library.

```sh
env -u NODE_OPTIONS npm run compile
env -u NODE_OPTIONS npm run typecheck
env -u NODE_OPTIONS npm test
env -u NODE_OPTIONS npm run reproduce:local

adaptivepay_repeat_dir="$(mktemp -d /tmp/adaptivepay-step3-repeat.XXXXXX)"
env -u NODE_OPTIONS ADAPTIVEPAY_BENCHMARK_OUTPUT="$adaptivepay_repeat_dir" npm run benchmark:local
npm run analyze:local -- --compare "$adaptivepay_repeat_dir"
```

Reproduction compares source hashes, software and state settings, run coverage, and ordered gas per receipt. Timestamps, local hashes and block numbers can differ. Snapshot replay can also reuse hashes and block numbers within a benchmark. Use the documented row key to identify local records.

## Limitations and remaining work

The local Osaka hardfork, Cancun bytecode target, compiler settings, deterministic calldata, distinct recipients, and allowance policy bound the findings. The benchmark does not estimate public gas prices, Base L1 data fees, finality, or latency. The local receipt hashes belong to ephemeral Hardhat chains. Deterministic repeats test consistency and supply no estimate of workload variance. Future stages can measure public testnet fee components with authorization and extend the profile to other workloads and state mixes.

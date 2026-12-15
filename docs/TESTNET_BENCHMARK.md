# Step 5.1 · Public testnet payment benchmark

This stage implements the experiment and validates it on Hardhat and mock RPC. Public preflight and benchmark collection remain pending. The runner uses the existing verified deployment records and their public deployer as the dedicated payer. It does not deploy to public networks. The local integration command deploys its own test contracts in an ephemeral chain.

## Experimental design

| Configuration | Methods | Batch sizes | Recipient states | Repetitions | Runs (two chains) | Payment transactions (two chains) | Setup transactions (two chains) |
|---|---|---|---|---:|---:|---:|---:|
| Pilot | IndividualPayment, AtomicBatchPayment | 1, 2 | fresh | 1 | 8 | 10 | 8 |
| Full (`benchmark`) | IndividualPayment, AtomicBatchPayment | 1, 2, 5, 10 | fresh, existing | 3 | 96 | 264 | 312 |

Both use 10 mUSDC per payment. An experiment starts with dedicated deterministic recipients and payment IDs derived from the run ID, configuration, condition, method, repetition, and payment index. These addresses are for mock token tests only. They have no stored private keys and must never be used for real assets. Using the same run ID and configuration on both networks gives the same recipient addresses, ID inputs, payment amounts, and ordering. The verified deployment addresses are currently identical across the two networks. Within one chain, the two methods use distinct recipients and IDs to avoid contamination. A fixed seed determines the starting order of each condition, and paired method order alternates across repetitions.

Fresh recipients start at zero. Existing recipients are first seeded by the verified MockUSDC owner to 1 mUSDC each. Both executors receive a finite allowance of the workload amount plus one base unit, leaving one unit after payment. Setup includes one approval per experiment and one mint per existing recipient, and is excluded from steady-state payment cost. The payer balance, recipient balances, allowances, IDs, and execution events are checked against expected changes. The runner never uses snapshot/revert for public workloads, and never mixes deployment or smoke receipts into the dataset.

## Preflight and budget

A selected chain's preflight verifies the RPC chain ID, deployment record and runtime bytecode, token metadata, owner, supply, executor token references and batch size cap. The configured wallet must match the deployment record. It reads ETH and mUSDC balances, latest and pending nonces, and EIP-1559 fee data. With no configuration selected, it prints both pilot and full plans. No transaction is signed or sent. Estimates may require many read-only oracle calls, especially for the full Base plan.

The initial plan labels future-state gas inputs `conservative_limit`. Gas allowances before the safety margin are 60,000 for mint, 55,000 for approve, 95,000 for individual, and `42,000 + 56,000 × n` for a batch, times the configuration's network multiplier. Sepolia uses a conservative planning multiplier of 7 because historical execution cost on that chain is uncertain. Base Sepolia uses 2. These inputs are planning assumptions, with no causal claim or guarantee. The first estimate reserves 30% more gas and applies the current `maxFeePerGas`. On Base it adds the OP Stack L1 data and operator quotes, each with 30% margin. Quotes of unavailable required fees block execution. A live estimate is required immediately before each transaction. The runner adds that budget to the remaining reserved estimates, checks the cap and ETH reserve again, then uses the resulting EIP-1559 fee and gas limits.

The ETH reserve defaults to 0.00001 ETH and can be overridden in wei. Set the chain-specific cap explicitly in wei. Previously incurred exact fees are charged to the journal's cap where available. Otherwise it debits the larger of the known subtotal and that transaction's saved budget. The estimated Base surcharge cannot be locked in the signed transaction, so this check is a submission gate. Future fee changes can exceed estimates. The script stops if observed fees breach the cap. The reported historical Base balance near 0.00008408 ETH is context only. Preflight always reads live balances.

## macOS zsh commands

Compile first, then enter endpoint and credentials through hidden prompts. Use the same run ID on the second chain for matching calldata. Set `ADAPTIVEPAY_BENCHMARK_CONFIG=pilot` to quote the pilot or `benchmark` to quote only the full plan. The examples quote both and can report the full plan blocked while the pilot is ready.

```zsh
cd .
env -u NODE_OPTIONS npm run compile
env -u NODE_OPTIONS npm run typecheck
env -u NODE_OPTIONS npm test
npm run benchmark:testnet:local
ADAPTIVEPAY_BENCHMARK_CONFIG=pilot npm run benchmark:testnet:local

(
  set +x
  unset ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK ADAPTIVEPAY_BENCHMARK_CONFIG
  read -rs 'SEPOLIA_RPC_URL?Sepolia HTTPS RPC URL: ' && print &&
  read -rs 'SEPOLIA_PRIVATE_KEY?Dedicated Sepolia test wallet key: ' && print &&
  read -r 'ADAPTIVEPAY_BENCHMARK_RUN_ID?Benchmark run ID: ' &&
  read -r 'ADAPTIVEPAY_SEPOLIA_MAX_FEE_WEI?Maximum Sepolia benchmark spend in wei: ' &&
  export SEPOLIA_RPC_URL SEPOLIA_PRIVATE_KEY ADAPTIVEPAY_BENCHMARK_RUN_ID ADAPTIVEPAY_SEPOLIA_MAX_FEE_WEI &&
  export ADAPTIVEPAY_MIN_REMAINING_WEI=10000000000000 &&
  npm run benchmark:preflight:sepolia
)

(
  set +x
  unset ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK ADAPTIVEPAY_BENCHMARK_CONFIG
  read -rs 'BASE_SEPOLIA_RPC_URL?Base Sepolia HTTPS RPC URL: ' && print &&
  read -rs 'BASE_SEPOLIA_PRIVATE_KEY?Dedicated Base Sepolia test wallet key: ' && print &&
  read -r 'ADAPTIVEPAY_BENCHMARK_RUN_ID?Same benchmark run ID: ' &&
  read -r 'ADAPTIVEPAY_BASE_MAX_FEE_WEI?Maximum Base Sepolia benchmark spend in wei: ' &&
  export BASE_SEPOLIA_RPC_URL BASE_SEPOLIA_PRIVATE_KEY ADAPTIVEPAY_BENCHMARK_RUN_ID ADAPTIVEPAY_BASE_MAX_FEE_WEI &&
  export ADAPTIVEPAY_MIN_REMAINING_WEI=10000000000000 &&
  npm run benchmark:preflight:base
)
```

Only in a separately authorized stage, after reviewing the matching ready preflight, run the relevant command within the same credential subshell. Set `ADAPTIVEPAY_BENCHMARK_CONFIG=pilot` or `benchmark` explicitly and use a distinct run ID for a new configuration.

```zsh
ADAPTIVEPAY_BENCHMARK_CONFIG=pilot ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK=1 npm run benchmark:sepolia
ADAPTIVEPAY_BENCHMARK_CONFIG=pilot ADAPTIVEPAY_ALLOW_TESTNET_BENCHMARK=1 npm run benchmark:base
```

Both networks reject calls without the exact authorization value. Mainnet is rejected. The command prints the full plan before broadcasting. It shares Step 4's chain lock, signer nonce checks, receipt validation, and persistent pre-broadcast transaction intent. Use a dedicated signer with no concurrent sender activity, and one checkout per chain.

## Resume and output

For public collection, the path is `results/testnet-benchmark/<run-id>/<sepolia|base-sepolia>/`. The immutable `metadata.json` binds the plan to the run ID, budget, reserve, deployment, build and signer. The journal records each experiment as pending, complete, failed or unknown. Each confirmed transaction is exported in its own immutable `transactions/*.json` file. That record separates setup from payment, estimate from actual, and exact fees from known subtotals. Exact Wei and token amounts are decimal strings. It retains recipient addresses, payment IDs, logical counts, before/after state, provider fee fields, timestamps, and explorer URL.

To resume, use the same command, configuration, budget, reserve, signer and run ID. Verified receipts and on-chain IDs and balances are checked before any new submission. A missing receipt blocks further sends. Investigate the saved hash and nonce using a trusted RPC. After a confirmed revert or validation failure, preserve the dataset and investigate before planning new work. Do not switch execution contracts as a fallback. An execution left with metadata but missing its journal must be recovered manually. Locks are managed as described in the deployment runbook.

After collection, derive summaries without changing receipt evidence:

```zsh
npm run benchmark:testnet:analyze -- "results/testnet-benchmark/${ADAPTIVEPAY_BENCHMARK_RUN_ID}/sepolia"
npm run benchmark:testnet:analyze -- "results/testnet-benchmark/${ADAPTIVEPAY_BENCHMARK_RUN_ID}/base-sepolia"
```

The analyzer writes `runs.json` and `summary.json`. It reports execution gas, execution fee, known fee subtotal and exact fee when available, including per-successful-payment metrics, counts, receipt success rate, raw receipt observation latency samples, mean and median, and matched batch savings. Summary statistics use only fully verified experiments. Receipt observation latency runs from submission start to local receipt observation. Recovered observations omit latency. It is not time to finality. Three repetitions support descriptive comparisons. Testnet prices and inclusion timing do not imply mainnet fee relations or scaling conditions.

## Open measurement question

| Contract | Local Hardhat gas | Ethereum Sepolia gas | Base Sepolia gas |
|---|---:|---:|---:|
| MockUSDC | 1,148,778 | 7,569,700 | 1,148,778 |
| IndividualPayment | 527,936 | 3,507,156 | 527,936 |
| AtomicBatchPayment | 671,366 | 4,539,152 | 671,366 |

The historical records report matching per-contract runtime bytecode hashes across the two testnets. The different Sepolia receipt gas remains unexplained. Set `ADAPTIVEPAY_BENCHMARK_DIAGNOSE=1` on either read-only preflight to additionally retrieve the raw deployment receipts, corresponding block data, and client and protocol versions when the RPC exposes them. Treat block-level fields as observations. Do not infer the hardfork or explain the discrepancy from a missing provider field.

# Testnet deployment infrastructure

Step 4.1 prepares deployment and validates it on an in-process Hardhat chain. Ethereum Sepolia and Base Sepolia public deployments and smoke tests are pending separate authorization. The deployable contracts are MockUSDC, IndividualPayment, and AtomicBatchPayment. PaymentExecution is an abstract shared base compiled into the two executors. Both testnets use the same verified artifact build, with solc 0.8.28, a Cancun EVM target and optimization disabled. The deployer is the MockUSDC initial owner and both executors receive the deployed token address.

## Networks and credentials

| Hardhat network | Chain ID | RPC environment variable | Signer environment variable |
|---|---:|---|---|
| `hardhat` | 31337 | In-process EDR | Built-in local signer |
| `localhost` | 31337 | Fixed loopback node | Built-in local node signer |
| `sepolia` | 11155111 | `SEPOLIA_RPC_URL` | `SEPOLIA_PRIVATE_KEY` |
| `baseSepolia` | 84532 | `BASE_SEPOLIA_RPC_URL` | `BASE_SEPOLIA_PRIVATE_KEY` |

The CLI commands use explicit network arguments. Deployment tooling reads the established environment variables directly for public RPC access and local offline signing with ethers. Hardhat config separately retains the same variables for other commands. An RPC chain-ID check precedes signer loading and is repeated immediately before each broadcast. The network allowlist excludes mainnet. Local compilation, tests, and in-process deployment can run with the four public variables unset. Scripts use existing build artifacts, so compile first. Hardhat does not automatically load the project’s `.env` file.

Use hidden prompts in a macOS zsh subshell to avoid entering values in shell history and to scope exports to the command. Use a testnet-only deployment wallet. Keep the RPC HTTPS URL private if it contains an API key.

```zsh
cd .
npm run compile

(
  set +x
  read -rs 'SEPOLIA_RPC_URL?Sepolia HTTPS RPC URL: ' && print &&
  read -rs 'SEPOLIA_PRIVATE_KEY?Sepolia test wallet private key: ' && print &&
  export SEPOLIA_RPC_URL SEPOLIA_PRIVATE_KEY &&
  npm run preflight:sepolia
)

(
  set +x
  read -rs 'BASE_SEPOLIA_RPC_URL?Base Sepolia HTTPS RPC URL: ' && print &&
  read -rs 'BASE_SEPOLIA_PRIVATE_KEY?Base Sepolia test wallet private key: ' && print &&
  export BASE_SEPOLIA_RPC_URL BASE_SEPOLIA_PRIVATE_KEY &&
  npm run preflight:base
)
```

Read-only deployment verification requires the selected RPC URL. It does not require the signer variable. The preflight uses the signer locally to derive its public address. It neither signs nor submits transactions. Errors omit raw provider messages, which can embed credentials.

## Read-only preflight and funding

The JSON output includes network, chain ID, chain check, public signer, balance in wei, quote timestamp, gas price, maximum EIP-1559 gas price and priority fee, margin, estimates for each transaction, total required funding, and readiness. Each quote reports its estimate source, projected nonce and CREATE address, execution gas estimate and gas limit, execution budget, Base-specific components where available, and total budget. Missing estimates are `null`. An incorrect chain ID aborts before signer loading or any transaction operation.

MockUSDC creation uses the selected RPC’s `eth_estimateGas`. While its future address has no code, the two dependent constructors use validated Step 3 local deployment receipt gas from the matching build and source hashes. For public deployment, the remaining funding is re-quoted before each broadcast. Once MockUSDC is confirmed, the executor gas estimates come from the selected RPC. Projected addresses in a preflight estimate depend on the signer’s current nonce.

The execution budget is `ceil(estimated gas × 1.30) × maxFeePerGas`. On Base Sepolia, the tool calls the OP Stack GasPriceOracle `getL1Fee` with the unsigned serialized EIP-1559 transaction and `getOperatorFee` with the padded gas limit. Each returned additional component receives a 30% margin. The balance check uses the sum of the remaining transaction budgets. Missing required fee estimates, insufficient balance, or an unresolved pending signer nonce block new broadcasts. Estimates are conditional on current fees and state. An OP Stack quote is not a guaranteed final cost. [OP Stack GasPriceOracle](https://specs.optimism.io/protocol/predeploys.html) · [OP Stack operator fee](https://specs.optimism.io/protocol/isthmus/exec-engine.html)

## Local validation and public commands

```sh
npm run compile
npm run typecheck
npm test
npm run deploy:local
```

`deploy:local` uses one in-process chain for deployment, read-only record verification, and the two payment demonstrations. It checks that invoking each operation again on the same completed record does not advance the sender nonce. The reported local output directory defaults to a temporary directory, and the chain terminates with the command. For persistent localhost operation use a running local Hardhat node, explicit `--network localhost`, and a separate `ADAPTIVEPAY_LOCAL_RECORD_DIR`.

After explicit authorization in a later stage, run the applicable command within a credential subshell after a successful read-only preflight:

```sh
ADAPTIVEPAY_ALLOW_TESTNET_DEPLOY=1 npm run deploy:sepolia
ADAPTIVEPAY_ALLOW_TESTNET_DEPLOY=1 npm run deploy:base
```

Verification commands are read-only:

```sh
npm run verify:sepolia
npm run verify:base
```

The verifier checks selected network and recorded compiler identity, the sender, nonce, exact creation calldata, successful deployment receipt, deployed address and runtime hash. It confirms initial ownership and initial supply using the deployment receipt's ownership and mint logs. It reports the current owner and supply separately, and checks token metadata, executor token addresses and the batch cap of 100. Explorer links locate transactions and addresses. Explorer source verification has not been performed.

## Restart and recovery

Each network has a filesystem lock shared by deployment and smoke scripts in this checkout. Use one checkout and one deployment process per chain, and keep the signer idle while the scripts run. If a completed record exists, deploy verifies it and exits without creating contracts. An inconsistent record or on-chain state blocks deployment.

1. Keep the in-progress JSON, including after timeouts. A signed public transaction hash, sender nonce, and calldata hash are saved before submission. Signed transaction bytes and secrets are never saved. Each confirmed contract receipt is persisted before attempting the next contract.
2. To resume, use the same network, signer, build, and authorized deploy command. It verifies confirmed contracts and checks any outstanding hash against the recorded sender, nonce, calldata, and receipt. With a successful last receipt it continues from the first missing contract. If a receipt is unavailable, investigate the saved hash, the payer nonce, and any replacement through a trusted RPC or explorer. The tool will not resend or infer that a missing receipt means the transaction failed.
3. For a **confirmed reverted deployment**, inspect the cause and confirm the receipt before opting in to `ADAPTIVEPAY_RETRY_REVERTED_DEPLOY=1` alongside the usual authorization. This archives the reverted attempt and uses a fresh nonce for that contract. Previously confirmed contracts are preserved. An unknown or replaced transaction remains a manual recovery case.
4. If interrupted after the process acquired a lock, check its recorded PID and confirm the process has exited before removing the stale lock. Preserve the journal. A crash after the completed file is created can leave the in-progress copy alongside it. The verified completed file takes precedence.

## Smoke test

A new public smoke run needs a unique `ADAPTIVEPAY_SMOKE_RUN_ID`, two distinct controlled recipient addresses in `ADAPTIVEPAY_SMOKE_RECIPIENT_1` and `ADAPTIVEPAY_SMOKE_RECIPIENT_2`, a verified deployment, adequate mUSDC and testnet ETH, and zero initial allowances to the executors. For each payment, the same run ID determines the same payment ID using chain, deployment, payer and index.

The script grants a finite 1 mUSDC allowance and pays recipient 1 once, then grants a finite 3 mUSDC allowance and sends a two-recipient batch of 1 and 2 mUSDC. It confirms each receipt and checks exact events, ID state, balances and remaining allowances. It checks that native ETH covers the remaining plan and obtains a live gas estimate before each action. Conservative gas inputs are used for later actions whose prerequisite approval has not yet landed. Records are separate from formal data under `deployments/smoke/`. Run only after separate authorization:

```sh
ADAPTIVEPAY_ALLOW_TESTNET_SMOKE=1 npm run smoke:sepolia
ADAPTIVEPAY_ALLOW_TESTNET_SMOKE=1 npm run smoke:base
```

Reuse the **same** run ID, signer and recipients to resume. An already completed run verifies its receipts without issuing payments. An unknown or reverted step stops the run. Check any earlier successful payments before deciding whether to start a new demonstration. This flow uses the token from the verified deployment record.

## Deployment metadata schema

Completed public records appear as `deployments/sepolia.json` and `deployments/base-sepolia.json` only after all contracts are confirmed and verified. Partial records use `<network>.in-progress.json`. Local records use a separate directory and have no public explorer URLs.

| Field | Meaning |
|---|---|
| `schema_version`, `status`, `network`, `chain_id`, `deployer` | Schema version 1, lifecycle status, network identity, and public sender |
| `created_at_utc`, `completed_at_utc` | Record lifecycle timestamps |
| `compiler` | Build ID, Solidity version, EVM target, optimizer input, SHA-256 source hashes, and creation/runtime-template artifact hashes |
| `contracts[]` | Ordered contract names, addresses, constructor arguments, observed runtime hashes, and explorer address URLs |
| `contracts[].step` | Nonce, calldata Keccak-256 hash, transaction hash, observed timing, and nested receipt |
| `contracts[].step.receipt` | Hash, block number and block hash, status, gas, effective gas price, fee fields and explorer transaction URL |
| `verification`, `reverted_attempts[]` | Verified deployment state, verification scope, and archived confirmed reverts if a retry was authorized |

Receipt quantities are written as exact decimal strings, except raw Base RPC fee fields which preserve the provider representation. Execution fee is `gasUsed × effectiveGasPrice`. The tool fetches raw `eth_getTransactionReceipt` to retain optional OP Stack fields. It records `l1Fee` and a separate exact `operatorFee` if provided. When the exact operator fee is omitted, a successful block-hash-tagged oracle call may provide a separately labeled historical estimate. Missing components remain `null`. For Base, the known fee subtotal sums available exact components, and the total is set only when all exact components are present. Ambiguous provider `totalFee` and historical estimates are excluded from that sum, avoiding double counting. Local observation timestamps are not chain inclusion timestamps.

Step 5 will use controlled fresh workloads or explicit public-chain state management. Local snapshots are not used in public experiments. The deployment and smoke receipts establish execution and fee-field handling for later research, with approval, deployment, payment execution, and submission-to-inclusion timing to be measured separately.

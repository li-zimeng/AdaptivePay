import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { formatUnits, getAddress, id, parseUnits } from "ethers";
import type { Interface, TransactionReceipt, TransactionResponse } from "ethers";
import { artifacts, network } from "hardhat";

const SOURCE = "local_hardhat_receipt";
const CONFIG_PATH = "experiments/local-gas.config.json";
const METHODS = ["direct", "individual", "atomic_batch"] as const;
const STATES = ["fresh", "existing"] as const;
type Row = Record<string, string | number | bigint>;
type Method = (typeof METHODS)[number];

async function loadConfig() {
  const config: unknown = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  assert.ok(config && typeof config === "object");
  const c = config as Record<string, unknown>;
  assert.equal(c.schema_version, 1);
  assert.equal(c.network, "hardhat");
  assert.equal(c.chain_id, 31337);
  assert.deepEqual(c.methods, [...METHODS]);
  assert.deepEqual(c.recipient_states, [...STATES]);
  assert.ok(Array.isArray(c.batch_sizes) && c.batch_sizes.length >= 2);
  const sizes: number[] = c.batch_sizes;
  assert.ok(sizes.every((n, i) => Number.isSafeInteger(n) && n > (sizes[i - 1] ?? 0)));
  assert.ok(typeof c.repetitions === "number" && Number.isSafeInteger(c.repetitions) && c.repetitions > 0);
  assert.equal(c.token_decimals, 6);
  assert.ok(typeof c.amount_per_payment === "string");
  assert.ok(typeof c.existing_recipient_balance === "string");
  const amount = parseUnits(c.amount_per_payment, 6);
  const seedBalance = parseUnits(c.existing_recipient_balance, 6);
  assert.ok(amount > 0n && seedBalance > 0n);
  assert.ok(typeof c.workload_namespace === "string" && c.workload_namespace.length > 0);
  assert.ok(typeof c.payment_transaction_gas_limit === "string" && /^\d+$/.test(c.payment_transaction_gas_limit));
  const gasLimit = BigInt(c.payment_transaction_gas_limit);
  assert.ok(gasLimit > 0n);
  return { raw: c, sizes, repetitions: c.repetitions, amount, seedBalance, gasLimit, namespace: c.workload_namespace };
}

function csv(rows: Row[], columns: string[]) {
  const escape = (value: string) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return [columns.join(","), ...rows.map((row) => columns.map((column) => escape(String(row[column] ?? ""))).join(","))].join("\n") + "\n";
}

function receiptFields(receipt: TransactionReceipt) {
  const fee = receipt.gasUsed * receipt.gasPrice;
  assert.equal(receipt.fee, fee);
  return { transaction_hash: receipt.hash, block_number: receipt.blockNumber,
    gas_used: receipt.gasUsed, effective_gas_price_wei: receipt.gasPrice,
    transaction_fee_wei: fee, status: receipt.status === 1 ? "success" : "reverted",
    chain_id: 31337, measurement_source: SOURCE };
}

function eventRows(receipt: TransactionReceipt, address: string, abi: Interface) {
  return receipt.logs.filter((log) => log.address === address).map((log) => {
    const event = abi.parseLog(log);
    assert.ok(event);
    return [event.name, ...event.args];
  });
}

async function compilerDetails() {
  const ids = new Set(await Promise.all(
    ["MockUSDC", "IndividualPayment", "AtomicBatchPayment"].map((name) => artifacts.getBuildInfoId(name)),
  ));
  assert.equal(ids.size, 1);
  const [buildId] = ids;
  assert.ok(buildId);
  const buildPath = await artifacts.getBuildInfoPath(buildId);
  assert.ok(buildPath);
  const build = JSON.parse(await readFile(buildPath, "utf8"));
  const settings = build.input.settings;
  return { build_id: buildId, solidity_version: build.solcVersion, solidity_long_version: build.solcLongVersion,
    evm_target: settings.evmVersion, optimizer_enabled: settings.optimizer?.enabled ?? false,
    optimizer_runs: settings.optimizer?.runs ?? null, optimizer_input: settings.optimizer ?? null };
}

const RUN_KEYS = ["run_id", "method", "recipient_state", "batch_size", "repetition"];
const RECEIPT_KEYS = ["transaction_hash", "block_number", "gas_used", "effective_gas_price_wei",
  "transaction_fee_wei", "status", "chain_id", "measurement_source"];
const output = resolve(process.env.ADAPTIVEPAY_BENCHMARK_OUTPUT ?? "results/local-gas");
const started = new Date().toISOString();
const config = await loadConfig();
const [compiler, hardhat, ethersPackage] = await Promise.all([
  compilerDetails(),
  readFile("node_modules/hardhat/package.json", "utf8").then((s) => JSON.parse(s).version),
  readFile("node_modules/ethers/package.json", "utf8").then((s) => JSON.parse(s).version),
]);
const sourcePaths = [
  ...(await readdir("contracts")).filter((name) => name.endsWith(".sol")).sort().map((name) => join("contracts", name)),
  "hardhat.config.ts", "package-lock.json", CONFIG_PATH, "scripts/benchmark-local.ts",
];
const hashes = Object.fromEntries(await Promise.all(sourcePaths.map(async (path) =>
  [path, createHash("sha256").update(await readFile(path)).digest("hex")],
)));
const maxSize = config.sizes[config.sizes.length - 1];
const expectedRuns = METHODS.length * STATES.length * config.sizes.length * config.repetitions;
const expectedTransactions = STATES.length * config.repetitions * config.sizes.reduce((sum, n) => sum + 2 * n + 1, 0);
const allowance = BigInt(maxSize) * config.amount + 1n;
const transactions: Row[] = [];
const runs: Row[] = [];
const overhead: Row[] = [];
const failures: { stage: string; error: string }[] = [];
const workloads = Array.from({ length: maxSize }, (_, index) => ({
  recipient: getAddress(`0x${id(`${config.namespace}/recipient/${index}`).slice(-40)}`),
  paymentId: id(`${config.namespace}/payment/${index}`),
  amount: config.amount,
}));
assert.equal(new Set(workloads.map((p) => p.recipient)).size, maxSize);

const connection = await network.create({ network: "hardhat", override: { throwOnTransactionFailures: false } });
let measuredState: Record<string, string> | null = null;
try {
  const { ethers } = connection;
  assert.equal(connection.networkName, "hardhat");
  assert.equal(connection.networkConfig.type, "edr-simulated");
  assert.equal((await ethers.provider.getNetwork()).chainId, 31337n);
  const [payer] = await ethers.getSigners();
  assert.ok(workloads.every((p) => p.recipient !== payer.address));

  async function mine(transaction: TransactionResponse) {
    // Query through JSON-RPC by hash after automining, avoiding wait() throwing on reverts.
    const receipt = await ethers.provider.getTransactionReceipt(transaction.hash);
    assert.ok(receipt, `No mined receipt for ${transaction.hash}`);
    return receipt;
  }

  async function setupReceipt(operation: string, tx: TransactionResponse | null, count = 0) {
    assert.ok(tx);
    const receipt = await mine(tx);
    overhead.push({ operation, operation_index: overhead.length + 1, recipient_count: count,
      ...receiptFields(receipt) });
    assert.equal(receipt.status, 1, operation);
  }

  const token = await ethers.deployContract("MockUSDC", [payer.address], payer);
  await setupReceipt("deploy_mock_usdc", token.deploymentTransaction());
  const tokenAddress = await token.getAddress();
  assert.equal(await token.decimals(), 6n);
  const individual = await ethers.deployContract("IndividualPayment", [tokenAddress], payer);
  await setupReceipt("deploy_individual", individual.deploymentTransaction());
  const batch = await ethers.deployContract("AtomicBatchPayment", [tokenAddress], payer);
  await setupReceipt("deploy_atomic_batch", batch.deploymentTransaction());
  const individualAddress = await individual.getAddress();
  const batchAddress = await batch.getAddress();
  assert.equal(await individual.token(), tokenAddress);
  assert.equal(await batch.token(), tokenAddress);
  const onChainMaxBatchSize: bigint = await batch.MAX_BATCH_SIZE();
  assert.ok(BigInt(maxSize) <= onChainMaxBatchSize);
  assert.ok(workloads.every((p) => ![tokenAddress, individualAddress, batchAddress].includes(p.recipient)));

  await setupReceipt("approve_individual", await token.approve(individualAddress, allowance));
  await setupReceipt("approve_atomic_batch", await token.approve(batchAddress, allowance));
  const payerInitial: bigint = await token.balanceOf(payer.address);
  assert.ok(payerInitial >= BigInt(maxSize) * config.amount);
  measuredState = {
    hardfork: connection.networkConfig.hardfork,
    payer_initial_balance_base_units: String(payerInitial),
    amount_per_payment_base_units: String(config.amount),
    maximum_contract_batch_size: String(onChainMaxBatchSize),
  };
  const snapshot = async (): Promise<string> => String(await ethers.provider.send("evm_snapshot", []));
  async function restore(checkpoint: string) {
    assert.equal(await ethers.provider.send("evm_revert", [checkpoint]), true);
  }

  for (const state of STATES) {
    const initialBalance = state === "existing" ? config.seedBalance : 0n;
    if (state === "existing") {
      for (const { recipient } of workloads) {
        await setupReceipt("mint_existing_recipient", await token.mint(recipient, initialBalance), 1);
      }
    }

    let checkpoint = await snapshot();
    for (const size of config.sizes) {
      const payments = workloads.slice(0, size);
      const paymentTotal = BigInt(size) * config.amount;
      for (let repetition = 1; repetition <= config.repetitions; repetition++) {
        for (const method of METHODS) {
          const runId = `${state}-${size}-${repetition}-${method}`;
          const dimensions = { run_id: runId, method, recipient_state: state, batch_size: size, repetition };
          const calls = method === "atomic_batch" ? [payments] : payments.map((payment) => [payment]);
          const executor = method === "individual" ? individual : batch;
          const executorAddress = method === "individual" ? individualAddress : batchAddress;
          const recorded: Row[] = [];
          let successful = 0;
          let validation = "valid";
          let error = "";
          try {
            assert.equal(await token.balanceOf(payer.address), payerInitial);
            assert.equal(await token.allowance(payer.address, individualAddress), allowance);
            assert.equal(await token.allowance(payer.address, batchAddress), allowance);
            for (const { recipient, paymentId } of payments) {
              assert.equal(await token.balanceOf(recipient), initialBalance);
              if (method !== "direct") assert.equal(await executor.processedPayments(payer.address, paymentId), false);
            }

            for (const [index, items] of calls.entries()) {
              const record = { ...dimensions, transaction_index: index + 1, payment_count: items.length };
              let tx: TransactionResponse | undefined;
              let receipt: TransactionReceipt;
              try {
                const [payment] = items;
                const options = { gasLimit: config.gasLimit };
                const response: TransactionResponse = await (method === "direct"
                  ? token.transfer(payment.recipient, payment.amount, options)
                  : method === "individual" ? individual.pay(payment.paymentId, payment.recipient, payment.amount, options)
                    : batch.batchPay(items, options));
                tx = response;
                receipt = await mine(response);
              } catch (cause) {
                recorded.push({ ...record, transaction_hash: tx?.hash ?? "", status: "error",
                  chain_id: 31337, measurement_source: SOURCE, error: String(cause) });
                throw cause;
              }
              const row = { ...record, ...receiptFields(receipt), error: "" };
              recorded.push(row);
              if (receipt.status !== 1) {
                row.error = "Mined payment transaction reverted";
                throw new Error(`${row.error}: ${receipt.hash}`);
              }
              successful += items.length;
              assert.deepEqual(eventRows(receipt, tokenAddress, token.interface),
                items.map(({ recipient, amount }) => ["Transfer", payer.address, recipient, amount]));
              if (method !== "direct") {
                const expectedEvents: unknown[][] = items.map(({ recipient, paymentId, amount }) =>
                  ["PaymentExecuted", payer.address, paymentId, recipient, amount]);
                if (method === "atomic_batch") expectedEvents.push(["BatchExecuted", payer.address, BigInt(size), paymentTotal]);
                assert.deepEqual(eventRows(receipt, executorAddress, executor.interface), expectedEvents);
              }
            }

            assert.equal(successful, size);
            assert.equal(await token.balanceOf(payer.address), payerInitial - paymentTotal);
            assert.equal(await token.balanceOf(individualAddress), 0n);
            assert.equal(await token.balanceOf(batchAddress), 0n);
            assert.equal(await token.allowance(payer.address, individualAddress), allowance - (method === "individual" ? paymentTotal : 0n));
            assert.equal(await token.allowance(payer.address, batchAddress), allowance - (method === "atomic_batch" ? paymentTotal : 0n));
            for (const { recipient, paymentId } of payments) {
              assert.equal(await token.balanceOf(recipient), initialBalance + config.amount);
              if (method !== "direct") assert.equal(await executor.processedPayments(payer.address, paymentId), true);
            }
          } catch (cause) {
            validation = "invalid";
            error = String(cause);
            failures.push({ stage: runId, error });
            console.error(`${runId}: ${error}`);
          }

          const mined = recorded.filter((row) => row.gas_used !== undefined);
          const gas = mined.reduce((sum, row) => sum + BigInt(row.gas_used), 0n);
          const fees = mined.reduce((sum, row) => sum + BigInt(row.transaction_fee_wei), 0n);
          runs.push({ ...dimensions, requested_payments: size, successful_payments: successful,
            failed_payments: size - successful, payment_transaction_count: mined.length,
            total_gas_used: gas, gas_per_successful_payment: successful === 0 ? "" :
              formatUnits((gas * 1_000_000_000n + BigInt(successful) / 2n) / BigInt(successful), 9),
            total_transaction_fee_wei: fees, validation_status: validation, error });
          transactions.push(...recorded);
          await restore(checkpoint);
          checkpoint = await snapshot();
        }
      }
    }
    console.log(`${state}: ${runs.filter((row) => row.recipient_state === state && row.validation_status === "valid").length} valid runs`);
  }
} catch (cause) {
  failures.push({ stage: "benchmark", error: String(cause) });
  console.error(cause);
} finally {
  await connection.close();
}

const validRuns = runs.filter((r) => r.validation_status === "valid").length;
const minedCount = transactions.filter((r) => r.gas_used !== undefined).length;
const complete = failures.length === 0 && validRuns === expectedRuns && minedCount === expectedTransactions;
const metadata = {
  schema_version: 1, measurement_source: SOURCE, chain_id: 31337,
  started_at_utc: started, finished_at_utc: new Date().toISOString(),
  node_version: process.version, hardhat_version: hardhat, ethers_version: ethersPackage,
  compiler, configuration: config.raw, measured_state: measuredState, source_sha256: hashes,
  initial_state: "One in-process EDR L1 chain. Restore a state snapshot after every run; mint the existing recipient balances after all fresh runs. Both executors approved before either snapshot. Recipient seeding is minting, so payer balance is unchanged.",
  workload: "Keccak-256 of namespace/recipient/index (last 20 bytes) and namespace/payment/index (all 32 bytes). Each size uses a prefix of the same workload. No randomness.",
  allowance: { initial_base_units: String(allowance),
    policy: "Each executor receives the same finite allowance, maximal workload total plus one base unit. The extra unit prevents a full-spend storage clearing refund. Direct transfer consumes neither allowance." },
  definitions: { gas_used: "Mined receipt gasUsed, including intrinsic gas; execution-only comparison excludes setup transactions.",
    transaction_fee_wei: "Mined receipt gasUsed multiplied by effective gas price",
    gas_per_successful_payment: "Run total gas divided by successful payments, rounded to nine decimal places",
    successful_payments: "Payments included in successful receipts; a run additionally needs balance, event and ID validation",
    payment_transaction_count: "Mined payment transactions, including reverts if present; unmined attempts have a separate error row" },
  limitations: ["Local gas prices are not representative of public networks.",
    "No L2 data fees are measured.", "Snapshot replays can share local transaction hashes and block numbers. Use run_id and transaction_index as the row key.",
    "Identical deterministic repetitions are consistency checks."],
  counts: { expected_runs: expectedRuns, actual_runs: runs.length, valid_runs: validRuns,
    invalid_runs: runs.length - validRuns, expected_payment_transactions: expectedTransactions,
    actual_payment_transactions: minedCount, successful_payments: runs.reduce((n, r) => n + Number(r.successful_payments), 0),
    setup_transactions: overhead.length },
  complete, failures,
};
await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(join(output, "transactions.csv"), csv(transactions, [...RUN_KEYS, "transaction_index", ...RECEIPT_KEYS, "payment_count", "error"])),
  writeFile(join(output, "runs.csv"), csv(runs, [...RUN_KEYS, "requested_payments", "successful_payments",
    "failed_payments", "payment_transaction_count", "total_gas_used", "gas_per_successful_payment",
    "total_transaction_fee_wei", "validation_status", "error"])),
  writeFile(join(output, "overhead.csv"), csv(overhead, ["operation", "operation_index", "recipient_count", ...RECEIPT_KEYS])),
  writeFile(join(output, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n"),
]);
console.log(`Local benchmark: ${validRuns}/${expectedRuns} valid runs, ${minedCount}/${expectedTransactions} mined payment transactions, ${overhead.length} setup receipts. Output: ${output}`);
for (const method of METHODS) {
  const rows = runs.filter((row) => row.method === method);
  console.log(`  ${method}: ${rows.filter((row) => row.validation_status === "valid").length} valid runs, ${rows.reduce((sum, row) => sum + Number(row.payment_transaction_count), 0)} payment receipts`);
}
if (!complete) process.exitCode = 1;

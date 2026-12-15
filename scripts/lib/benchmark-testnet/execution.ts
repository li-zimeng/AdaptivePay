import { Contract, ZeroAddress } from "ethers";
import { buildIdentity, matchingEvents, verifyDeployment } from "../deployment.js";
import type { DeploymentContext } from "../deployment-network.js";
import { check, getSigner } from "../deployment-network.js";
import type { Intent, ReceiptDetails } from "../deployment-fees.js";
import type { Config, Experiment } from "./plan.js";

export async function bind(ctx: DeploymentContext, directory: string) {
  const build = await buildIdentity();
  const { address: payer } = getSigner(ctx);
  const { record, verification } = await verifyDeployment(ctx, directory, build);
  check(!ctx.config.explorer || record.deployer === payer, "The benchmark signer must match the recorded deployment account.");
  const [t, i, b] = record.contracts.map((contract) => contract.address);
  const token = new Contract(t, build.compiled.MockUSDC.abi, ctx.provider);
  const individual = new Contract(i, build.compiled.IndividualPayment.abi, ctx.provider);
  const atomic_batch = new Contract(b, build.compiled.AtomicBatchPayment.abi, ctx.provider);
  return { ctx, payer, token, executors: { individual, atomic_batch }, addresses: { t, i, b },
    verification, compiler: build.metadata, deployment: record };
}

export type Bound = Awaited<ReturnType<typeof bind>>;

export interface Action extends Omit<Intent, "nonce"> {
  type: "setup" | "payment";
  recipients: string[];
  payment_ids: string[];
  amount: string;
  count: number;
}

export function actions(bound: Bound, configuration: Config, experiment: Experiment): Action[] {
  const { token, payer, executors, addresses, ctx } = bound;
  const { payments, method, recipient_state, batch_size } = experiment;
  const executor = executors[method];
  const spender = method === "individual" ? addresses.i : addresses.b;
  const multiplier = BigInt(configuration.execution_reference_multipliers[ctx.name]);
  const amount = BigInt(configuration.amount_base_units);
  const initial = configuration.existing_balance_base_units;
  check(payments.every((p) => ![...Object.values(addresses), payer, ZeroAddress].includes(p.address)),
    "A test recipient intersects a contract address or the signer.");
  const seed: Action[] = recipient_state === "fresh" ? [] : payments.map(({ address }, i) => ({
    name: `mint-${i}`, type: "setup", to: addresses.t,
    data: token.interface.encodeFunctionData("mint", [address, BigInt(initial)]),
    fallbackGas: 60_000n * multiplier, recipients: [address], payment_ids: [], amount: initial, count: 0,
  }));
  const approval = amount * BigInt(batch_size) + 1n;
  const approve: Action = {
    name: "approve", type: "setup", to: addresses.t,
    data: token.interface.encodeFunctionData("approve", [spender, approval]),
    fallbackGas: 55_000n * multiplier, recipients: [spender], payment_ids: [], amount: String(approval), count: 0,
  };
  const paymentsToExecute: Action[] = method === "individual"
    ? payments.map(({ address, paymentId }, i) => ({
      name: `payment-${i}`, type: "payment", to: spender,
      data: executor.interface.encodeFunctionData("pay", [paymentId, address, amount]),
      fallbackGas: 95_000n * multiplier, recipients: [address], payment_ids: [paymentId],
      amount: String(amount), count: 1,
    }))
    : [{
      name: "payment-batch", type: "payment", to: spender,
      data: executor.interface.encodeFunctionData("batchPay", [payments.map((p) => [p.paymentId, p.address, amount])]),
      fallbackGas: (42_000n + 56_000n * BigInt(batch_size)) * multiplier,
      recipients: payments.map((p) => p.address), payment_ids: payments.map((p) => p.paymentId),
      amount: String(amount), count: batch_size,
    }];
  return [...seed, approve, ...paymentsToExecute];
}

export interface State {
  payer: string;
  recipients: Record<string, string>;
  allowance: string;
  processed: Record<string, boolean>;
}

export async function readState(bound: Bound, experiment: Experiment): Promise<State> {
  const { payer, token, executors, addresses } = bound;
  const spender = experiment.method === "individual" ? addresses.i : addresses.b;
  const executor = executors[experiment.method];
  const [balance, allowance, recipients] = await Promise.all([
    token.balanceOf(payer), token.allowance(payer, spender),
    Promise.all(experiment.payments.map(async ({ address, paymentId }) => ({
      address, paymentId, balance: await token.balanceOf(address),
      processed: await executor.processedPayments(payer, paymentId),
    }))),
  ]);
  return { payer: String(balance), allowance: String(allowance),
    recipients: Object.fromEntries(recipients.map((r) => [r.address, String(r.balance)])),
    processed: Object.fromEntries(recipients.map((r) => [r.paymentId, r.processed])),
  };
}

export function afterAction(before: State, action: Action): State {
  const after = structuredClone(before);
  const amount = BigInt(action.amount);
  if (action.name === "approve") after.allowance = action.amount;
  else if (action.type === "setup") after.recipients[action.recipients[0]] = action.amount;
  else {
    const spent = amount * BigInt(action.count);
    check(BigInt(before.allowance) > spent && BigInt(before.payer) >= spent, "Balance or finite allowance would be violated.");
    after.payer = String(BigInt(before.payer) - spent);
    after.allowance = String(BigInt(before.allowance) - spent);
    for (const [index, recipient] of action.recipients.entries()) {
      const paymentId = action.payment_ids[index];
      check(before.processed[paymentId] === false, "Payment ID is already processed.");
      after.recipients[recipient] = String(BigInt(before.recipients[recipient]) + amount);
      after.processed[paymentId] = true;
    }
  }
  return after;
}

export function sameState(actual: State, expected: State, global = true) {
  const entriesMatch = <T>(a: Record<string, T>, b: Record<string, T>) =>
    Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
  return (!global || (actual.payer === expected.payer && actual.allowance === expected.allowance))
    && entriesMatch(actual.recipients, expected.recipients) && entriesMatch(actual.processed, expected.processed);
}

export async function validateEvents(bound: Bound, experiment: Experiment, action: Action, receipt: ReceiptDetails) {
  const { ctx, token, addresses, payer, executors } = bound;
  const tx = await ctx.provider.getTransactionReceipt(receipt.transaction_hash);
  check(tx, "Receipt unavailable during benchmark event validation.");
  const amount = BigInt(action.amount);
  const tokenEvents = matchingEvents(tx, addresses.t, token.interface);
  const compare = (actual: unknown, expected: unknown) => {
    const encode = (value: unknown) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v);
    check(encode(actual) === encode(expected), "Benchmark payment or setup event mismatch.");
  };
  if (action.name === "approve") compare(tokenEvents, [["Approval", payer, action.recipients[0], amount]]);
  else if (action.type === "setup") compare(tokenEvents, [["Transfer", ZeroAddress, action.recipients[0], amount]]);
  else {
    compare(tokenEvents, action.recipients.map((address) => ["Transfer", payer, address, amount]));
    const executor = executors[experiment.method];
    const expected: unknown[][] = action.recipients.map((address, i) =>
      ["PaymentExecuted", payer, action.payment_ids[i], address, amount]);
    if (experiment.method === "atomic_batch") expected.push(["BatchExecuted", payer, BigInt(action.count), amount * BigInt(action.count)]);
    compare(matchingEvents(tx, action.to!, executor.interface), expected);
  }
}

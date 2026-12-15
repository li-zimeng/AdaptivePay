import { mkdir, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { funding } from "../deployment-fees.js";
import type { ReceiptDetails, TxQuote } from "../deployment-fees.js";
import { broadcastStep, idleNonce, readRecord, saveRecord, verifyStep, withLock } from "../deployment-journal.js";
import type { JournalStep } from "../deployment-journal.js";
import { check, publicMessage } from "../deployment-network.js";
import { actions, afterAction, readState, sameState, validateEvents } from "./execution.js";
import type { Action, Bound, State } from "./execution.js";
import { makePlan } from "./plan.js";
import type { Config, Experiment } from "./plan.js";

type Status = "pending" | "complete" | "failed" | "unknown";
interface SavedAction {
  step: JournalStep;
  estimate: TxQuote;
  quote_at_utc: string;
  before: State;
  after: State | null;
  recovered: boolean;
}
interface ExperimentRecord {
  experiment_id: string;
  status: Status;
  steps: SavedAction[];
  error: string | null;
}
interface Journal {
  schema_version: 1;
  metadata: Metadata;
  initial_payer_token_balance: string;
  experiments: ExperimentRecord[];
}
interface Metadata {
  schema_version: 1;
  network: string;
  chain_id: number;
  payer: string;
  run_id: string;
  config: Config;
  budget_wei: string | null;
  reserve_wei: string;
  compiler: Bound["compiler"];
  addresses: Bound["addresses"];
  measurement_source: string;
}

function work(bound: Bound, config: Config, run: string) {
  return makePlan(config, run).map((experiment) => ({ experiment, actions: actions(bound, config, experiment) }));
}

export async function quotePlan(bound: Bound, config: Config, run: string, cap: bigint | null, reserve: bigint) {
  const { ctx, payer, token, verification } = bound;
  const items = work(bound, config, run);
  const [balance, mockBalance, nonce, latest] = await Promise.all([
    ctx.provider.getBalance(payer), token.balanceOf(payer),
    ctx.provider.getTransactionCount(payer, "pending"), ctx.provider.getTransactionCount(payer, "latest"),
  ]);
  const flat = items.flatMap(({ experiment, actions }) => actions.map((action) => ({ experiment, action })));
  const estimate = await funding(ctx, balance, flat.map(({ action }, i) => ({
    ...action, nonce: nonce + i, useFallback: true,
  })));
  const rows = flat.map(({ experiment, action }, i) => ({
    experiment_id: experiment.experiment_id, type: action.type, ...estimate.quotes[i],
  }));
  const subtotal = (type: Action["type"]) => {
    const selected = rows.filter((row) => row.type === type);
    return selected.some((q) => q.total_budget_wei === null) ? null :
      selected.reduce((sum, q) => sum + BigInt(q.total_budget_wei ?? "0"), 0n).toString();
  };
  const paymentCount = items.reduce((total, item) => total + item.experiment.batch_size, 0);
  const tokenRequired = BigInt(config.amount_base_units) * BigInt(paymentCount);
  const needed = estimate.required_funding_wei === null ? null : BigInt(estimate.required_funding_wei);
  const blockers = [
    ...(needed === null ? ["fee_estimate_unavailable"] : []),
    ...(needed !== null && balance < needed + reserve ? ["insufficient_eth_including_reserve"] : []),
    ...(needed !== null && cap !== null && needed > cap ? ["experiment_budget_exceeded"] : []),
    ...(cap === null ? ["execution_cap_unset"] : []),
    ...(nonce !== latest ? ["pending_signer_nonce"] : []),
    ...(BigInt(mockBalance) < tokenRequired ? ["insufficient_mock_usdc"] : []),
    ...(config.recipient_states.includes("existing") && verification.current_owner !== payer ? ["existing_recipient_mint_requires_owner"] : []),
  ];
  return {
    ...estimate, quotes: rows, ready: blockers.length === 0, readiness: blockers.length ? "blocked" : "ready",
    config: config.name, run_id: run, signer_pending_nonce: nonce, signer_latest_nonce: latest,
    experiments: items.length, payment_transactions: rows.filter((r) => r.type === "payment").length,
    setup_transactions: rows.filter((r) => r.type === "setup").length,
    payment_budget_wei: subtotal("payment"), setup_budget_wei: subtotal("setup"),
    mock_balance_base_units: String(mockBalance), mock_required_base_units: String(tokenRequired),
    minimum_remaining_wei: String(reserve), experiment_cap_wei: cap?.toString() ?? null, blockers,
    plan: items.map(({ experiment, actions }) => ({ ...experiment, steps: actions.map(({ data: _data, fallbackGas, ...action }) =>
      ({ ...action, conservative_gas_input: fallbackGas?.toString() ?? null })) })),
  };
}

async function saveImmutable(path: string, value: unknown) {
  const existing = await readRecord(path);
  if (existing) {
    // An immutable observation was already exported before an interruption.
    // Compare immutable transaction evidence; receipt observation time may differ on recovery.
    return existing;
  }
  const temp = `${path}.${randomUUID()}.tmp`;
  await saveRecord(temp, value);
  try {
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
  return value;
}

export async function execute(bound: Bound, config: Config, run: string, folder: string, cap: bigint, reserve: bigint) {
  const { ctx, payer, token } = bound;
  const items = work(bound, config, run);
  const journalPath = join(folder, "journal.json");
  const txDir = join(folder, "transactions");
  await mkdir(txDir, { recursive: true });
  const metadata: Metadata = {
    schema_version: 1, network: ctx.name, chain_id: ctx.config.chainId, payer,
    run_id: run, config, budget_wei: String(cap), reserve_wei: String(reserve),
    compiler: bound.compiler, addresses: bound.addresses,
    measurement_source: ctx.config.explorer ? "public_testnet_receipt" : "local_integration_receipt",
  };
  const old = await readRecord<Journal>(journalPath);
  const priorMetadata = await readRecord<Metadata>(join(folder, "metadata.json"));
  check(old || !priorMetadata, "Run metadata exists without its journal. Recover the journal before continuing.");
  check(!priorMetadata || JSON.stringify(priorMetadata) === JSON.stringify(metadata), "Stored metadata differs from the requested run.");
  const journal: Journal = old ?? {
    schema_version: 1, metadata, initial_payer_token_balance: String(await token.balanceOf(payer)),
    experiments: items.map(({ experiment }) => ({ experiment_id: experiment.experiment_id, status: "pending", steps: [], error: null })),
  };
  check(journal.schema_version === 1 && JSON.stringify(journal.metadata) === JSON.stringify(metadata)
    && journal.experiments.length === items.length, "Journal configuration differs. Resume with original settings.");
  await saveImmutable(join(folder, "metadata.json"), metadata);
  await saveRecord(journalPath, journal);

  async function exportReceipt(experiment: Experiment, action: Action, entry: SavedAction, index: number, receipt: ReceiptDetails) {
    const { step } = entry;
    const observed = step.receipt_observed_at_utc;
    const latency = observed && !entry.recovered
      ? Date.parse(observed) - Date.parse(step.submission_started_at_utc) : null;
    const record = {
      ...receipt, run_id: run, network: ctx.name, chain_id: ctx.config.chainId, sender: payer,
      experiment_id: experiment.experiment_id, method: experiment.method, batch_size: experiment.batch_size,
      recipient_state: experiment.recipient_state, repetition: experiment.repetition, step_index: index,
      transaction_type: action.type, operation: action.name, nonce: step.nonce, recipient_addresses: action.recipients,
      payment_ids: action.payment_ids, logical_payment_count: action.count, amount_base_units: action.amount,
      gas_limit: entry.estimate.gas_limit, quote_at_utc: entry.quote_at_utc, fee_estimate: entry.estimate,
      submission_started_at_utc: step.submission_started_at_utc,
      broadcast_acknowledgement_at_utc: step.broadcast_acknowledged_at_utc ?? null,
      receipt_observed_at_utc: observed, receipt_observation_latency_ms: latency !== null && latency >= 0 ? latency : null,
      receipt_recovered: entry.recovered, initial_state: entry.before, final_state: entry.after,
      measurement_source: metadata.measurement_source,
    };
    const saved = await saveImmutable(join(txDir, `${experiment.experiment_id}-${index}.json`), record) as typeof record;
    check(saved.transaction_hash === record.transaction_hash && saved.block_hash === record.block_hash
      && saved.status === record.status, "Immutable receipt export differs from the journal.");
  }

  let spent = 0n;
  let payerExpected = BigInt(journal.initial_payer_token_balance);
  async function reconcile(item: (typeof items)[number], index: number) {
    const row = journal.experiments[index];
    check(row.experiment_id === item.experiment.experiment_id && row.steps.length <= item.actions.length,
      "Invalid experiment checkpoint.");
    let prior: State | null = null;
    for (const [j, entry] of row.steps.entries()) {
      const action = item.actions[j];
      if (prior) check(sameState(entry.before, prior), "Saved benchmark state continuity mismatch.");
      check(BigInt(entry.before.payer) === payerExpected, "Saved payer balance continuity mismatch.");
      const hadReceipt = entry.step.receipt !== null;
      let receipt: ReceiptDetails;
      try {
        receipt = await verifyStep(ctx, payer, entry.step, { ...action, nonce: entry.step.nonce });
      } catch (error) {
        // A transient read failure must not turn a confirmed failure into a retry.
        if (row.status !== "failed") row.status = "unknown";
        row.error = publicMessage(error, "Could not reconcile the recorded transaction.");
        await saveRecord(journalPath, journal);
        throw error;
      }
      entry.step.receipt = receipt;
      entry.recovered ||= !hadReceipt;
      if (receipt.status === "reverted") {
        row.status = "failed";
        row.error = "Confirmed revert.";
        entry.after = entry.before;
        await saveRecord(journalPath, journal);
        await exportReceipt(item.experiment, action, entry, j, receipt);
        check(false, "A recorded transaction reverted. Benchmark halted.");
      }
      await validateEvents(bound, item.experiment, action, receipt);
      const expected = afterAction(entry.before, action);
      check(entry.after === null || sameState(entry.after, expected), "Saved final balances or payment IDs differ.");
      entry.after = expected;
      prior = expected;
      payerExpected = BigInt(expected.payer);
      spent += charge(receipt, entry.estimate);
      await exportReceipt(item.experiment, action, entry, j, receipt);
    }
    check(row.status !== "failed", "Benchmark has a recorded validation failure; investigate before any new transaction.");
    check(row.status !== "complete" || row.steps.length === item.actions.length, "Completed experiment is missing transactions.");
    if (prior) {
      const actual = await readState(bound, item.experiment);
      check(sameState(actual, prior, false), "Historical recipient balances or ID state changed.");
    }
    row.status = row.steps.length === item.actions.length ? "complete" : "pending";
    row.error = null;
  }

  // Resume always reconstructs successful payments and confirms on-chain receipts first.
  let gap = false;
  for (const [index, item] of items.entries()) {
    check(!gap || journal.experiments[index].steps.length === 0, "Journal has transactions after an incomplete experiment.");
    await reconcile(item, index);
    gap ||= journal.experiments[index].status !== "complete";
  }
  await saveRecord(journalPath, journal);
  const remaining = items.flatMap((item, i) => item.actions.slice(journal.experiments[i].steps.length));
  check(await token.balanceOf(payer) === payerExpected, "Payer token balance changed since the previous checkpoint.");
  if (remaining.length === 0) return journal;
  const todoValue = remaining.reduce((sum, action) => sum + (action.type === "payment" ? BigInt(action.amount) * BigInt(action.count) : 0n), 0n);
  check(payerExpected >= todoValue, "Insufficient mock token balance.");
  check(!remaining.some((a) => a.name.startsWith("mint-")) || await token.owner() === payer,
    "Existing-recipient seeding requires the MockUSDC owner as signer.");
  const nonce = await idleNonce(ctx);
  const planQuote = await funding(ctx, await ctx.provider.getBalance(payer), remaining.map((action, i) =>
    ({ ...action, nonce: nonce + i, useFallback: true })));
  console.log(JSON.stringify({
    run_id: run, network: ctx.name, reserve_wei: String(reserve), cap_wei: String(cap),
    spent_or_reserved_wei: String(spent), estimate: planQuote,
    experiments: items.map(({ experiment, actions }) => ({ ...experiment,
      operations: actions.map(({ name, type, recipients, payment_ids, amount }) =>
        ({ name, type, recipients, payment_ids, amount })) })),
  }, null, 2));
  check(planQuote.ready && planQuote.required_funding_wei !== null, "Remaining benchmark fee estimate unavailable or unfunded.");
  let remainingBudget = BigInt(planQuote.required_funding_wei);
  check(spent + remainingBudget <= cap && BigInt(planQuote.balance_wei) >= remainingBudget + reserve,
    "Remaining benchmark would exceed the fee cap or ETH reserve.");

  for (const [index, item] of items.entries()) {
    if (journal.experiments[index].steps.length > 0) continue;
    const state = await readState(bound, item.experiment);
    check(Object.values(state.recipients).every((value) => value === "0")
      && Object.values(state.processed).every((flag) => !flag), "An untouched experiment already has token balances or processed IDs.");
  }

  let cursor = 0;
  for (const [index, item] of items.entries()) {
    const row = journal.experiments[index];
    if (row.status === "complete") continue;
    for (let j = row.steps.length; j < item.actions.length; j++) {
      const action = item.actions[j];
      const before = await readState(bound, item.experiment);
      check(BigInt(before.payer) === payerExpected, "Unexpected payer token balance.");
      if (j === 0) {
        check(Object.values(before.recipients).every((n) => n === "0")
          && Object.values(before.processed).every((flag) => !flag), "Initial recipient balance or ID is contaminated.");
      } else {
        const prior = row.steps[j - 1].after;
        check(prior && sameState(before, prior), "Active experiment state changed.");
      }
      if (action.name === "approve") {
        const initial = item.experiment.recipient_state === "fresh" ? "0" : config.existing_balance_base_units;
        check(Object.values(before.recipients).every((value) => value === initial), "Recipient seeding incomplete.");
      }
      const after = afterAction(before, action);
      const currentNonce = await idleNonce(ctx);
      check(currentNonce === nonce + cursor, "Signer nonce changed during benchmark.");
      const intent = { ...action, nonce: currentNonce };
      const balance = await ctx.provider.getBalance(payer);
      const live = await funding(ctx, balance, [intent]);
      check(live.ready && live.required_funding_wei !== null, "Live fee estimation or funding failed.");
      const quote = live.quotes[0];
      const current = BigInt(live.required_funding_wei);
      remainingBudget -= BigInt(planQuote.quotes[cursor].total_budget_wei ?? "0");
      check(spent + current + remainingBudget <= cap && balance >= current + remainingBudget + reserve,
        "Updated fees would exceed the cap or reserve.");
      try {
        const step = await broadcastStep(ctx, intent, live, async (persisted) => {
          row.steps[j] = { step: persisted, estimate: quote, quote_at_utc: live.quote_time_utc,
            before, after: null, recovered: false };
          await saveRecord(journalPath, journal);
        });
        const receipt = step.receipt;
        check(receipt, "Benchmark receipt missing.");
        const entry = row.steps[j];
        if (receipt.status === "reverted") {
          entry.after = before;
          await exportReceipt(item.experiment, action, entry, j, receipt);
          check(false, "Benchmark transaction reverted.");
        }
        await validateEvents(bound, item.experiment, action, receipt);
        check(sameState(await readState(bound, item.experiment), after), "Post-transaction balances, allowance or IDs mismatch.");
        entry.after = after;
        await exportReceipt(item.experiment, action, entry, j, receipt);
        payerExpected = BigInt(after.payer);
        spent += charge(receipt, quote);
        check(spent <= cap, "Observed fees exceeded the cap. No further transactions will be sent.");
        row.status = j + 1 === item.actions.length ? "complete" : "pending";
        row.error = null;
        await saveRecord(journalPath, journal);
        cursor++;
      } catch (error) {
        const entry = row.steps[j];
        row.status = entry?.step.receipt ? "failed" : "unknown";
        row.error = publicMessage(error, "RPC submission or confirmation failed.");
        // Retain a mined but invalid observation even if state validation threw.
        if (entry?.step.receipt) await exportReceipt(item.experiment, action, entry, j, entry.step.receipt);
        await saveRecord(journalPath, journal);
        throw error;
      }
    }
    console.log(`Complete: ${item.experiment.experiment_id}`);
  }
  return journal;
}

function charge(receipt: ReceiptDetails, quote: TxQuote) {
  if (receipt.total_fee_wei !== null) return BigInt(receipt.total_fee_wei);
  const reserved = BigInt(quote.total_budget_wei ?? "0");
  const known = BigInt(receipt.known_fee_subtotal_wei);
  return reserved > known ? reserved : known;
}

export async function withBenchmarkLock<T>(directory: string, slug: string, action: () => Promise<T>) {
  return withLock(join(directory, `${slug}.lock`), action);
}

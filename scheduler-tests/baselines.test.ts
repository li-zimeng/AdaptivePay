import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import { compareStrategies, manualExample } from "../src/scheduler/experiment.ts";
import { summarize } from "../src/scheduler/metrics.ts";
import { PaymentQueue } from "../src/scheduler/payment-queue.ts";
import { simulate } from "../src/scheduler/simulation-engine.ts";
import { fixturePayment as p, syntheticFees, syntheticWorkload } from "../src/scheduler/workload.ts";
import type { Strategy } from "../src/scheduler/strategy.ts";
import type { PaymentRequest } from "../src/scheduler/types.ts";

const cost = localCostModel();
const fees = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }]);
const execution = { capacity: 4, minReceiptDelayMs: 2, maxReceiptDelayMs: 2, failurePerMillion: 0, seed: "tests" };
const strategies = [immediate, fixedSize(2, 6, 100), fixedWindow(10, 100, 0)];
const run = (strategy: Strategy, requests: PaymentRequest[], inputClosedAtMs: number, model = execution) =>
  simulate({ source: "handcrafted_fixture", requests, inputClosedAtMs }, fees, model, cost, strategy);

test("all baselines handle empty and single-request workloads including close flush", () => {
  for (const strategy of strategies) {
    const empty = summarize(run(strategy, [], 0));
    assert.equal(empty.transactionCount, 0);
    assert.equal(empty.deadlineMissRate, null);
    const result = run(strategy, [p(1, 1, 20)], 2);
    assert.deepEqual(result.transactions.map((tx) => tx.paymentIds), [[p(1, 1, 20).paymentId]]);
    assert.equal(result.transactions[0].submittedAtMs, strategy === immediate ? 1 : 2);
    assert.equal(result.transactions[0].route, strategy === immediate ? "individual" : "atomic_batch");
  }
});

test("FIFO, EDF, earliest deadline, and atomic removal", () => {
  const queue = new PaymentQueue();
  const a = p(1, 0, 20);
  const b = p(2, 1, 10);
  const c = p(3, 1, 10);
  queue.add(a, 0);
  queue.add(b, 1);
  queue.add(c, 1);
  assert.equal(queue.length, 3);
  assert.deepEqual(queue.list(), [a, b, c]);
  assert.deepEqual(queue.list("edf"), [b, c, a]);
  assert.equal(queue.earliestDeadlineMs(), 10);
  assert.throws(() => queue.submit([b.paymentId, "unknown"], 2, "bad"), /not queued/);
  assert.equal(queue.length, 3);
  queue.submit([b.paymentId], 2, "tx");
  assert.throws(() => queue.assertDrained(), /unfinished/);
  queue.observe([b.paymentId], 3, true);
  assert.throws(() => queue.observe([b.paymentId], 4, true), /no pending receipt/);
  assert.throws(() => queue.add(b, 4), /Duplicate/);
  assert.equal(queue.length, 2);
});

test("rejects not-yet-arrived, duplicate IDs, invalid amounts, time and addresses", () => {
  const a = p(1, 2, 9);
  const queue = new PaymentQueue();
  assert.throws(() => queue.add(a, 1), /not arrived/);
  for (const invalid of [
    { ...a, amountBaseUnits: 0n }, { ...a, amountBaseUnits: -1n },
    { ...a, arrivalTimeMs: -1 }, { ...a, arrivalTimeMs: 0.5 }, { ...a, deadlineTimeMs: 1 },
    { ...a, deadlineTimeMs: Infinity }, { ...a, recipient: "0x12" }, { ...a, payer: "0x" + "0".repeat(40) },
    { ...a, paymentId: "0x" + "0".repeat(64) },
  ]) assert.throws(() => queue.add(invalid, 2));
  const dup = { ...a, arrivalTimeMs: 3 };
  assert.throws(() => run(immediate, [a, dup], 20), /Duplicate/);
});

test("simultaneous arrivals preserve input order and separate executor wait", () => {
  const requests = [3, 1, 2].map((id) => p(id, 0, 10));
  const result = run(immediate, requests, 10, { ...execution, capacity: 1 });
  assert.deepEqual(result.transactions.map((r) => r.paymentIds[0]), requests.map((r) => r.paymentId));
  assert.deepEqual(result.payments.map((r) => [r.queueWaitMs, r.policyWaitMs, r.capacityWaitMs]), [
    [0, 0, 0], [2, 0, 2], [4, 0, 4],
  ]);
});

test("fixed-size timer flushes before explicit input close and target dispatch is immediate", () => {
  const strategy = fixedSize(2, 6, 100);
  const quiet = run(strategy, [p(1, 0, 30), p(2, 19, 30)], 20);
  assert.deepEqual(quiet.transactions.map((tx) => tx.submittedAtMs), [6, 20]);
  const reached = run(strategy, [p(1, 0, 30), p(2, 3, 30)], 20);
  assert.deepEqual(reached.transactions.map((tx) => [tx.submittedAtMs, tx.paymentIds.length]), [[3, 2]]);
  assert.equal(reached.payments[0].policyWaitMs, 3);
});

test("fixed-window boundary, empty windows, and backlog preserve window cohorts", () => {
  const strategy = fixedWindow(10, 100, 0);
  const result = run(strategy, [p(1, 9, 80), p(2, 10, 80), p(3, 55, 80)], 70);
  assert.deepEqual(result.transactions.map((r) => r.submittedAtMs), [10, 20, 60]);
  const backlog = run(fixedWindow(10, 1, 0), [p(1, 9, 80), p(2, 9, 80), p(3, 10, 80)], 50,
    { ...execution, capacity: 1, minReceiptDelayMs: 12, maxReceiptDelayMs: 12 });
  assert.deepEqual(backlog.transactions.map((r) => r.submittedAtMs), [10, 22, 34]);
  assert.deepEqual(backlog.payments.map((r) => r.capacityWaitMs), [0, 12, 14]);
});

test("both batching baselines split 205 payments without exceeding the contract cap", () => {
  assert.throws(() => fixedSize(101, 6, 101), /contract limit/);
  assert.throws(() => fixedWindow(10, 101, 0), /contract limit/);
  const requests = Array.from({ length: 205 }, (_, i) => p(i + 1, 0, 100));
  for (const strategy of [fixedSize(100, 6, 100), fixedWindow(10, 100, 0)]) {
    const result = run(strategy, requests, 20);
    assert.deepEqual(result.transactions.map((tx) => tx.paymentIds.length), [100, 100, 5]);
    assert.equal(summarize(result).successfulPayments, 205);
  }
});

test("atomic batching never mixes payers", () => {
  const requests = [p(1, 0, 9), { ...p(2, 0, 9), payer: p(3, 0, 9).recipient }];
  for (const strategy of strategies.slice(1)) {
    assert.deepEqual(run(strategy, requests, 1).transactions.map((r) => r.paymentIds.length), [1, 1]);
  }
});

test("timeouts stay in the queue, inclusive deadline, failed atomic outcome, and conservation", () => {
  const result = run(fixedSize(4, 10, 100), [p(1, 0, 1), p(2, 0, 20)], 3,
    { ...execution, failurePerMillion: 1_000_000 });
  const stats = summarize(result);
  assert.equal(stats.totalRequests, stats.successfulPayments + stats.failedPayments + stats.pendingPayments);
  assert.equal(stats.failedPayments, 2);
  assert.equal(stats.deadlineMissCount, 2);
  assert.equal(stats.submissionDeadlineMissCount, 1);
  assert.equal(stats.receiptDeadlineMissCount, 1);
  assert.equal(stats.totalModeledExecutionFeeWei, 295224n);
  assert.equal(stats.costPerSuccessfulPayment, null);
  assert.equal(result.payments[0].lifecycle.find((entry) => entry.state === "deadline_exceeded")?.timeMs, 2);
  assert.equal(summarize(run(immediate, [p(1, 0, 2)], 2)).deadlineMissCount, 0);
});

test("cost model selects measured, interpolated and explicitly approximate mixed gas", () => {
  const fee = fees.points[0];
  const fresh = [p(1, 0, 9), p(2, 0, 9), p(3, 0, 9)];
  const measured = cost.quote("atomic_batch", fresh.slice(0, 2), fee);
  assert.equal(measured.gasSource, "measured_local_lookup");
  assert.equal(measured.gasUsed, 147612n);
  assert.equal(measured.executionFeeWei, 295224n);
  assert.equal(cost.quote("atomic_batch", fresh, fee).gasUsed, 202073n);
  assert.equal(cost.quote("atomic_batch", fresh, fee).gasSource, "interpolated_local_profile");
  const mixed = cost.quote("atomic_batch", [fresh[0], p(2, 0, 9, "existing")], fee);
  assert.equal(mixed.gasSource, "mixed_state_approximation");
  assert.equal(mixed.gasUsed, 130512n);
  assert.equal(mixed.operatorFeeWei, null);
  assert.equal(mixed.l1DataFeeWei, null);
});

test("manual fixture reconciles composition, waiting, costs and latency for all strategies", () => {
  const { workload, fees: trace, execution: model } = manualExample();
  const ids = workload.requests.map((req) => req.paymentId);
  const runs = compareStrategies(workload, trace, model, cost, strategies);
  assert.deepEqual(runs.map((r) => r.transactions.map((tx) => tx.paymentIds)), [
    [[ids[0]], [ids[1]], [ids[2]]], [[ids[0], ids[1]], [ids[2]]], [[ids[0], ids[1]], [ids[2]]],
  ]);
  assert.deepEqual(runs.map((r) => r.payments.map((p) => p.queueWaitMs)), [[0, 0, 0], [3, 0, 4], [10, 7, 4]]);
  assert.deepEqual(runs.map((r) => r.metrics.totalExecutionGas), [270270n, 240775n, 240775n]);
  assert.deepEqual(runs.map((r) => r.metrics.totalModeledExecutionFeeWei), [810810n, 761039n, 1203875n]);
  assert.deepEqual(runs.map((r) => r.metrics.deadlineMissCount), [0, 1, 3]);
  assert.deepEqual(runs.map((r) => r.metrics.p95EndToEndLatencyMs), [2, 6, 12]);
});

test("strategy view exposes only arrived inputs, published fee history, and observed receipts", () => {
  const { workload, fees: trace, execution: model } = manualExample();
  const seen: number[] = [];
  simulate(workload, trace, model, cost, {
    name: "causal probe",
    decide(view) {
      seen.push(view.nowMs);
      assert.deepEqual(Object.keys(view).sort(), ["executor", "fee", "feeHistory", "inputClosed", "nowMs", "queue", "receiptHistory"]);
      assert.ok(view.queue.every((r) => r.arrivalTimeMs <= view.nowMs));
      assert.ok(view.feeHistory.every((f) => f.timeMs <= view.nowMs));
      assert.ok(view.receiptHistory.every((t) => t.receiptObservedAtMs <= view.nowMs));
      assert.equal(view.inputClosed, view.nowMs >= 14);
      return immediate.decide(view);
    },
  });
  assert.ok(seen.includes(10));
  const prefix = run(fixedSize(2, 6, 100), [p(1, 0, 9)], 18);
  const changedFuture = run(fixedSize(2, 6, 100), [p(1, 0, 9), p(2, 11, 12)], 20);
  assert.deepEqual(prefix.transactions[0], changedFuture.transactions[0]);
  assert.throws(() => run({ name: "future ID", decide: () => ({
    type: "dispatch", route: "individual", paymentIds: [p(2, 9, 10).paymentId],
  }) }, [p(1, 0, 9), p(2, 9, 10)], 15), /unavailable payment/);
});

test("same seed, input, fees and execution draws reproduce identical full records", () => {
  const config = { seed: "fixed", count: 31, startTimeMs: 0, minGapMs: 0, maxGapMs: 7,
    minDeadlineOffsetMs: 1, maxDeadlineOffsetMs: 17, closeDelayMs: 4 };
  const workload = syntheticWorkload(config);
  const first = compareStrategies(workload, fees, execution, cost, strategies);
  const second = compareStrategies(syntheticWorkload(config), fees, execution, cost, strategies);
  assert.deepEqual(first, second);
  for (const run of first) {
    assert.deepEqual(run.payments.map((r) => r.request), workload.requests);
    assert.equal(run.metrics.totalRequests, run.metrics.successfulPayments + run.metrics.failedPayments + run.metrics.pendingPayments);
  }
});

test("event clock jumps across idle time and handles a final boundary arrival at input close", () => {
  const end = 1_000_000_000;
  const window = fixedWindow(10, 100, 0);
  const evaluations: number[] = [];
  const result = run({
    name: "window probe",
    decide(view) {
      evaluations.push(view.nowMs);
      return window.decide(view);
    },
  }, [p(1, end - 1, end + 10), p(2, end, end + 10)], end);
  assert.deepEqual([...new Set(evaluations)], [0, end - 1, end]);
  assert.deepEqual(result.transactions.map((tx) => [tx.submittedAtMs, tx.paymentIds.length]), [[end, 1], [end, 1]]);
});

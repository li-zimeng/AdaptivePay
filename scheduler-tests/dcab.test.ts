import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import type { DcabConfig } from "../src/scheduler/dcab-config.ts";
import { arrivalRate } from "../src/scheduler/estimators/arrival-rate.ts";
import { estimateDelay } from "../src/scheduler/estimators/execution-delay.ts";
import { estimateFee } from "../src/scheduler/estimators/fee.ts";
import { compareStrategies } from "../src/scheduler/experiment.ts";
import { simulate } from "../src/scheduler/simulation-engine.ts";
import type { ExecutionModel } from "../src/scheduler/simulation-engine.ts";
import { dcab } from "../src/scheduler/strategies/dcab.ts";
import type { DcabTrace } from "../src/scheduler/strategies/dcab.ts";
import type { ObservableTransaction, ObservedArrival, StrategyView } from "../src/scheduler/strategy.ts";
import type { PaymentRequest, FeeTrace, Workload } from "../src/scheduler/types.ts";
import { fixturePayment as p, syntheticFees } from "../src/scheduler/workload.ts";
import { dcabFixtures } from "../experiments/scheduler_dcab_fixtures.ts";

const cost = localCostModel();
const config = JSON.parse(readFileSync("experiments/scheduler-dcab.config.json", "utf8")) as DcabConfig;
const constant = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }]);
const execution: ExecutionModel = { capacity: 2, minReceiptDelayMs: 3, maxReceiptDelayMs: 3,
  failurePerMillion: 0, seed: "step7-test-v1" };
const id = (i: number) => p(i, 0, 100).paymentId;
const json = (value: unknown) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v, 2) + "\n";

function run(requests: PaymentRequest[], close: number, options: {
  config?: DcabConfig; fees?: FeeTrace; execution?: ExecutionModel;
} = {}) {
  const trace: DcabTrace[] = [];
  const result = simulate({ source: "handcrafted_fixture", requests, inputClosedAtMs: close }, options.fees ?? constant,
    options.execution ?? execution, cost, dcab(options.config ?? config, cost, (record) => trace.push(record)));
  return { ...result, trace };
}

function verifyTrace(result: ReturnType<typeof run>) {
  const dispatched = result.trace.filter((d) => d.chosenAction !== "wait");
  assert.equal(dispatched.length, result.transactions.length);
  dispatched.forEach((entry, i) => {
    const tx = result.transactions[i];
    assert.equal(entry.timeMs, tx.submittedAtMs);
    assert.equal(entry.chosenAction, tx.route);
    assert.deepEqual(entry.selectedPaymentIds, tx.paymentIds);
    assert.equal(entry.bestImmediateCostWei, tx.executionFeeWei);
    assert.ok(entry.availableSlots > 0);
    assert.equal(entry.batchBenefitWei, entry.estimatedIndividualCostWei - entry.estimatedBatchCostWei);
  });
  for (const entry of result.trace.filter((d) => d.chosenAction === "wait")) {
    assert.deepEqual(entry.selectedPaymentIds, []);
    if (entry.nextWakeAtMs !== null) assert.ok(entry.nextWakeAtMs > entry.timeMs);
    if (entry.reason === "EXECUTOR_BUSY") assert.equal(entry.availableSlots, 0);
  }
}

test("DCAB handles empty queue and dispatches a low-fee singleton individually", () => {
  assert.deepEqual(run([], 0).trace, []);
  const history = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 8n }, { timeMs: 5, effectiveGasPriceWei: 1n }]);
  const r = run([p(1, 5, 100)], 40, { fees: history });
  assert.deepEqual(r.transactions.map((tx) => [tx.route, tx.submittedAtMs, tx.paymentIds, tx.executionFeeWei]),
    [["individual", 5, [id(1)], 90090n]]);
  assert.equal(r.trace[0].reason, "INDIVIDUAL_COST_ADVANTAGE");
  verifyTrace(r);
});

test("simultaneous requests take the cheaper same-payer batch in deterministic EDF order", () => {
  const r = run([p(1, 0, 30), p(2, 0, 20)], 30, { config: { ...config, arrivalAdaptive: false } });
  assert.deepEqual(r.transactions.map((tx) => [tx.route, tx.submittedAtMs, tx.paymentIds, tx.executionFeeWei]),
    [["atomic_batch", 0, [id(2), id(1)], 295224n]]);
  assert.equal(r.trace[0].estimatedIndividualCostWei, 360360n);
  assert.equal(r.trace[0].batchBenefitWei, 65136n);
  verifyTrace(r);
});

test("urgent and already-overdue requests are submitted with original deadlines", () => {
  const r = run([p(1, 0, 1), p(2, 0, 0)], 40);
  assert.deepEqual(r.transactions[0].paymentIds, [id(2), id(1)]);
  assert.equal(r.transactions[0].submittedAtMs, 0);
  assert.equal(r.trace[0].reason, "DEADLINE_URGENT");
  assert.deepEqual(r.payments.map((record) => record.request.deadlineTimeMs), [1, 0]);
  assert.ok(r.payments.every((record) => record.deadlineMiss && record.status === "completed"));
});

test("high fee yields a bounded wait and a cheaper published price can wake it early", () => {
  const prices = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 5, effectiveGasPriceWei: 9n },
    { timeMs: 8, effectiveGasPriceWei: 1n }]);
  const r = run([p(1, 5, 60)], 50, { fees: prices });
  assert.equal(r.trace[0].chosenAction, "wait");
  assert.equal(r.trace[0].reason, "WAIT_FOR_BETTER_FEE");
  assert.equal(r.trace[0].nextWakeAtMs, 11);
  assert.equal(r.trace[0].estimatedWaitingBenefit?.numeratorWei, 180180n);
  assert.deepEqual(r.transactions.map((tx) => [tx.submittedAtMs, tx.route, tx.executionFeeWei]), [[8, "individual", 90090n]]);
  verifyTrace(r);
});

test("a change in historical arrival rate changes a real wait decision", () => {
  const request = p(1, 5, 90);
  const view: StrategyView = {
    nowMs: 5, queue: [request], fee: constant.points[0], feeHistory: constant.points,
    receiptHistory: [], inputClosed: false, executor: { capacity: 2, availableSlots: 2 },
    observedArrivals: [{ timeMs: 5, payer: request.payer }],
  };
  const strategy = dcab(config, cost);
  const low = strategy.decide(view);
  const high = strategy.decide({ ...view, observedArrivals: Array.from({ length: 4 }, () => ({ timeMs: 5, payer: request.payer })) });
  assert.equal(low.type, "dispatch");
  if (low.type === "dispatch") assert.deepEqual(low.paymentIds, [id(1)]);
  assert.equal(high.type, "wait");
  if (high.type === "wait") assert.equal(high.wakeAtMs, 11);
  assert.equal((high.details as DcabTrace).reason, "WAIT_FOR_MORE_ARRIVALS");
  assert.ok((high.details as DcabTrace).estimatedNewPayments > 0);
});

test("maxWait forces submission under a persistently expensive fee", () => {
  const prices = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 5, effectiveGasPriceWei: 9n }]);
  const r = run([p(1, 5, 100)], 99, { fees: prices, config: { ...config, maxWaitMs: 8 } });
  assert.deepEqual(r.trace.map((d) => d.timeMs), [5, 11, 13]);
  assert.equal(r.transactions[0].submittedAtMs, 13);
  assert.equal(r.transactions[0].executionFeeWei, 810810n);
  assert.equal(r.trace.at(-1)?.reason, "MAX_WAIT_REACHED");
  assert.equal(r.payments[0].policyWaitMs, 8);
});

test("over 100 requests split into legal batches and different payers cannot combine", () => {
  const requests = Array.from({ length: 103 }, (_, i) => p(i + 1, 0, 500));
  requests[102] = { ...requests[102], payer: p(300, 0, 500).recipient };
  const r = run(requests, 0);
  assert.deepEqual(r.transactions.map((tx) => tx.paymentIds.length), [100, 2, 1]);
  assert.deepEqual(r.transactions.map((tx) => tx.route), ["atomic_batch", "atomic_batch", "individual"]);
  assert.deepEqual(r.transactions.at(-1)?.paymentIds, [id(103)]);
  verifyTrace(r);
});

test("busy executor waits externally, records capacity wait, and processes late requests", () => {
  const r = run([p(1, 0, 0), p(2, 1, 2), p(3, 1, 3)], 2, {
    execution: { ...execution, capacity: 1 },
  });
  assert.deepEqual(r.transactions.map((tx) => [tx.submittedAtMs, tx.paymentIds]), [[0, [id(1)]], [3, [id(2), id(3)]]]);
  assert.deepEqual(r.payments.map((entry) => entry.capacityWaitMs), [0, 2, 2]);
  assert.deepEqual(r.payments.map((entry) => entry.policyWaitMs), [0, 0, 0]);
  assert.ok(r.trace.some((d) => d.reason === "EXECUTOR_BUSY" && d.nextWakeAtMs === null));
  verifyTrace(r);
});

test("estimators keep a cold-start reference, reject future receipt data, and decay grouped arrivals", () => {
  const payer = p(1, 0, 1).payer;
  const arrivals: ObservedArrival[] = [{ timeMs: 0, payer }, { timeMs: 0, payer }, { timeMs: 5000, payer }];
  assert.ok(Math.abs(arrivalRate(arrivals, 0, payer, config.arrival) - (0.025 + 2 / 12)) < 1e-12);
  assert.ok(arrivalRate(arrivals, 3000, payer, config.arrival) < 1e-20);
  assert.equal(arrivalRate([], 55, payer, config.arrival), 0.025);
  assert.equal(estimateFee(900n, [{ timeMs: 0, effectiveGasPriceWei: 900n }], 0, config.fee).predicted, 900n);
  const constantHistory = Array.from({ length: 100 }, (_, i) => ({ timeMs: i, effectiveGasPriceWei: 5n }));
  assert.equal(estimateFee(5n, constantHistory, 100, config.fee).predicted, 5n);
  assert.ok(estimateFee(1000n, [...constantHistory, { timeMs: 100, effectiveGasPriceWei: 1000n }], 100, config.fee).predicted >= 750n);
  const receipts = [1, 2, 3].map((i): ObservableTransaction => ({
    transactionId: `tx-${i}`, route: "individual", paymentIds: [id(i)], submittedAtMs: 0,
    receiptObservedAtMs: i, successful: true, executionFeeWei: 1n,
  }));
  assert.deepEqual(estimateDelay(receipts, 2, config.delay), { delayMs: 8, observations: 2, cold: true });
  assert.deepEqual(estimateDelay(receipts, 3, config.delay), { delayMs: 4, observations: 3, cold: false });
});

test("future fees, arrivals, and unobserved receipt delays do not affect decision prefix", () => {
  const base = [p(1, 0, 0), p(2, 1, 100), p(3, 20, 100)];
  const one = run(base, 40, { execution: { ...execution, capacity: 1 } });
  for (const other of [
    run(base, 40, { fees: syntheticFees([...constant.points, { timeMs: 2, effectiveGasPriceWei: 920n }]),
      execution: { ...execution, capacity: 1 } }),
    run([...base.slice(0, 2), p(4, 2, 2)], 42, { execution: { ...execution, capacity: 1 } }),
    run(base, 40, { execution: { ...execution, capacity: 1, minReceiptDelayMs: 9, maxReceiptDelayMs: 9 } }),
  ]) assert.deepEqual(other.trace.filter((d) => d.timeMs < 2), one.trace.filter((d) => d.timeMs < 2));
});

test("explicit close drains waiting groups and no payment succeeds more than once", () => {
  const requests = [p(1, 5, 100), p(2, 5, 100)];
  const fees = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 5, effectiveGasPriceWei: 10n }]);
  const r = run(requests, 6, { fees, execution: { ...execution, failurePerMillion: 1_000_000 } });
  assert.equal(r.trace[0].chosenAction, "wait");
  assert.equal(r.transactions[0].submittedAtMs, 6);
  assert.equal(r.trace.at(-1)?.reason, "INPUT_CLOSED");
  assert.equal(r.payments.length, requests.length);
  assert.ok(r.payments.every((pay) => pay.status === "failed" && pay.deadlineMiss));
  assert.equal(new Set(r.transactions.flatMap((tx) => tx.paymentIds)).size, requests.length);
  verifyTrace(r);
});

test("ablation switches independently remove deadline, fee or arrival influence", () => {
  const future = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 5, effectiveGasPriceWei: 10n }]);
  const deadline = run([p(1, 5, 5)], 60, { fees: future });
  const withoutDeadline = run([p(1, 5, 5)], 60, { fees: future, config: { ...config, deadlineAware: false } });
  assert.equal(deadline.transactions[0].submittedAtMs, 5);
  assert.equal(withoutDeadline.transactions[0].submittedAtMs, 29);
  assert.equal(withoutDeadline.trace.at(-1)?.reason, "MAX_WAIT_REACHED");
  const fee = run([p(1, 5, 100)], 60, { fees: future });
  const withoutFee = run([p(1, 5, 100)], 60, { fees: future, config: { ...config, feeAware: false } });
  assert.equal(fee.transactions[0].submittedAtMs, 29);
  assert.equal(withoutFee.transactions[0].submittedAtMs, 5);
  assert.equal(withoutFee.trace[0].predictedFeeWei, 10n);
  const many = [p(1, 0, 100), p(2, 0, 100)];
  const arrival = run(many, 15);
  const withoutArrival = run(many, 15, { config: { ...config, arrivalAdaptive: false } });
  assert.ok(arrival.transactions[0].submittedAtMs > 0);
  assert.equal(withoutArrival.transactions[0].submittedAtMs, 0);
  assert.equal(withoutArrival.trace[0].estimatedArrivalRatePaymentsPerMs, 0);
});

test("all fixture traces match actual dispatch, conserving payment IDs and reproducing byte-for-byte", () => {
  const generate = () => Object.values(dcabFixtures()).map((fixture) => {
    const r = run([...fixture.workload.requests], fixture.workload.inputClosedAtMs, { fees: fixture.fees, execution: fixture.execution });
    verifyTrace(r);
    const ids = r.transactions.flatMap((tx) => tx.paymentIds);
    assert.equal(ids.length, fixture.workload.requests.length);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(r.payments.every((p) => p.status === "completed" && p.lifecycle.filter((event) => event.state === "completed").length === 1));
    return r;
  });
  assert.equal(json(generate()), json(generate()));
});

test("the two historical Step 6 result files match both expected hashes and recomputed bytes", () => {
  const expected = {
    manual: "5e74f23081928576867154ae9f508e0771981af1427da7e51cc3332534844275",
    synthetic: "57939f0768b871e0f7a034955218cac7731576e7c27056d53565b81efe25b8c6",
  };
  for (const [name, sha] of Object.entries(expected)) {
    const raw = readFileSync(`results/scheduler-baseline/${name}.json`, "utf8");
    assert.equal(createHash("sha256").update(raw).digest("hex"), sha);
    const recorded = JSON.parse(raw);
    const { workload, fees, execution } = recorded.input as { workload: Workload; fees: FeeTrace; execution: ExecutionModel };
    const regenerated = compareStrategies({
      ...workload, requests: workload.requests.map((r) => ({ ...r, amountBaseUnits: BigInt(r.amountBaseUnits) })),
    }, { ...fees, points: fees.points.map((f) => ({ ...f, effectiveGasPriceWei: BigInt(f.effectiveGasPriceWei) })) },
    execution, cost, [immediate, fixedSize(2, 6, 100), fixedWindow(10, 100, 0)]);
    assert.equal(json({ ...recorded, runs: regenerated }), raw);
  }
});

test("config rejects invalid limits and switches before creating the strategy", () => {
  for (const cfg of [{ ...config, maxBatchSize: 101 }, { ...config, lookaheadMs: 0 },
    { ...config, minSavingsBps: -1 }, { ...config, delay: { ...config.delay, minSamples: 100 } }]) {
    assert.throws(() => dcab(cfg, cost));
  }
});

test("audit counterexample: an urgent second payer gets the only slot before an aged loose-deadline payer", () => {
  const loose = p(1, 0, 100);
  const urgent = { ...p(2, 8, 17), payer: p(3, 0, 99).recipient };
  const busy = { ...p(3, 0, 0), payer: p(4, 0, 99).recipient };
  const r = run([busy, loose, urgent], 20, {
    execution: { ...execution, capacity: 1, minReceiptDelayMs: 8, maxReceiptDelayMs: 8 },
    config: { ...config, maxWaitMs: 8 },
  });
  assert.deepEqual(r.transactions.map((tx) => [tx.submittedAtMs, tx.paymentIds]), [
    [0, [id(3)]], [8, [id(2)]], [16, [id(1)]],
  ]);
  assert.equal(r.payments.find((row) => row.request.paymentId === id(2))?.request.deadlineTimeMs, 17);
  assert.ok(r.trace.some((row) => row.timeMs === 8 && row.reason === "DEADLINE_URGENT"));
});

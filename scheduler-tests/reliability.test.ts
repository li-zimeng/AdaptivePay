import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import { summarize } from "../src/scheduler/metrics.ts";
import { PaymentQueue } from "../src/scheduler/payment-queue.ts";
import { simulate } from "../src/scheduler/simulation-engine.ts";
import type { SimulationResult } from "../src/scheduler/simulation-engine.ts";
import { draw, fixturePayment as payment, syntheticFees } from "../src/scheduler/workload.ts";

const cost = localCostModel();
const stable = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 11n }]);
const engine = { capacity: 1, minReceiptDelayMs: 4, maxReceiptDelayMs: 4, failurePerMillion: 0, seed: "reliability-v1" };

function conservation(result: SimulationResult) {
  const metrics = summarize(result);
  assert.equal(metrics.totalRequests, metrics.successfulPayments + metrics.failedPayments + metrics.pendingPayments);
  assert.equal(metrics.pendingPayments, 0);
  const submitted = result.transactions.flatMap((tx) => tx.paymentIds);
  assert.equal(new Set(submitted).size, metrics.totalRequests);
  assert.equal(submitted.length, metrics.totalRequests);
  for (const p of result.payments) {
    const tx = result.transactions.find((item) => item.transactionId === p.transactionId);
    assert.ok(tx);
    assert.ok(tx.paymentIds.includes(p.request.paymentId));
    assert.equal(p.status, tx.successful ? "completed" : "failed");
    assert.equal(p.lifecycle.filter((e) => e.state === "completed" || e.state === "failed").length, 1);
  }
}

test("a single failing member fails the entire atomic batch; failed receipts consume modeled gas", () => {
  const requests = Array.from({ length: 3 }, (_, i) => payment(i + 1, 0, i === 0 ? 0 : 20));
  const draws = requests.map((p) => draw(engine.seed, `failure/${p.paymentId}`) % 1_000_000);
  const failurePerMillion = Math.min(...draws) + 1;
  assert.equal(draws.filter((n) => n < failurePerMillion).length, 1);
  const workload = { source: "handcrafted_fixture" as const, requests, inputClosedAtMs: 10 };
  const individual = simulate(workload, stable, { ...engine, failurePerMillion }, cost, immediate);
  const atomic = simulate(workload, stable, { ...engine, failurePerMillion }, cost, fixedSize(3, 10, 100));
  for (const result of [individual, atomic]) conservation(result);
  assert.equal(summarize(individual).failedPayments, 1);
  assert.equal(individual.transactions.length, 3);
  assert.equal(summarize(atomic).failedPayments, 3);
  assert.equal(summarize(atomic).successfulPayments, 0);
  assert.equal(atomic.transactions.length, 1);
  assert.equal(atomic.transactions[0].successful, false);
  assert.equal(summarize(atomic).totalModeledExecutionFeeWei, cost.quote("atomic_batch", requests, stable.points[0]).executionFeeWei);
  assert.equal(summarize(atomic).costPerSuccessfulPayment, null);
  assert.equal(summarize(atomic).deadlineMissCount, 3);
  assert.ok(atomic.payments[0].lifecycle.some((e) => e.state === "deadline_exceeded"));
});

test("queue rejects replayed submission, repeated receipt, invalid ID, and re-enqueue after failure", () => {
  const queue = new PaymentQueue();
  assert.throws(() => queue.add({ ...payment(1, 0, 3), paymentId: "0x" + "0".repeat(64) }, 0), /ID/);
  const p = payment(1, 0, 3);
  queue.add(p, 0);
  queue.submit([p.paymentId], 0, "tx-1");
  assert.throws(() => queue.submit([p.paymentId], 0, "tx-2"), /queued/);
  assert.equal(queue.records(1)[0].status, "submitted");
  assert.throws(() => queue.assertDrained(), /unfinished/);
  queue.observe([p.paymentId], 4, false);
  assert.throws(() => queue.observe([p.paymentId], 5, true), /pending receipt/);
  assert.throws(() => queue.add(p, 5), /Duplicate/);
  assert.equal(queue.records(5)[0].status, "failed");
  queue.assertDrained();
});

test("large burst, mixed payers, long congestion and idle gap preserve all outcomes", () => {
  const requests = Array.from({ length: 326 }, (_, i) => ({
    ...payment(i + 1, i === 325 ? 1_000_000_000 : 0, i === 325 ? 1_000_000_001 : 0),
    ...(i >= 220 && i < 325 ? { payer: payment(999, 0, 1).recipient } : {}),
  }));
  const fees = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 0n },
    { timeMs: 2, effectiveGasPriceWei: 10n ** 35n }, { timeMs: 900_000_000, effectiveGasPriceWei: 17n }]);
  const r = simulate({ source: "handcrafted_fixture", requests, inputClosedAtMs: 1_000_000_000 },
    fees, { ...engine, serviceDelayMs: () => 4000 }, cost, fixedWindow(2, 100, 0));
  conservation(r);
  assert.deepEqual(r.transactions.map((t) => t.paymentIds.length), [100, 100, 20, 100, 5, 1]);
  const payer = new Map(requests.map((r) => [r.paymentId, r.payer]));
  assert.ok(r.transactions.every((tx) => new Set(tx.paymentIds.map((id) => payer.get(id))).size === 1));
  assert.equal(r.transactions[0].effectiveGasPriceWei, 10n ** 35n);
  assert.equal(r.transactions.at(-1)?.effectiveGasPriceWei, 17n);
  assert.equal(summarize(r).deadlineMissCount, 326);
  assert.ok(r.payments.some((p) => p.capacityWaitMs >= 12000));
});

test("empty input produces no fees, failures, or synthetic receipts", () => {
  const result = simulate({ source: "handcrafted_fixture", requests: [], inputClosedAtMs: 10 },
    stable, engine, cost, fixedSize(2, 3, 100));
  conservation(result);
  assert.equal(summarize(result).totalModeledExecutionFeeWei, 0n);
  assert.equal(summarize(result).deadlineMissRate, null);
});

import type { SimulationResult } from "./simulation-engine.ts";

function mean(values: number[]) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

function percentile(sorted: number[], probability: number) {
  return sorted.length ? sorted[Math.ceil(sorted.length * probability) - 1] : null;
}

function exactRatio(numeratorWei: bigint, denominator: number) {
  return denominator ? { numeratorWei, denominator } : null;
}

export function summarize({ payments, transactions }: SimulationResult) {
  const total = payments.length;
  const successful = payments.filter((p) => p.status === "completed").length;
  const failed = payments.filter((p) => p.status === "failed").length;
  const delays = (key: "queueWaitMs" | "capacityWaitMs" | "policyWaitMs" | "receiptDelayMs" | "endToEndMs") =>
    payments.flatMap((p) => p[key] === null ? [] : [p[key]]).sort((a, b) => a - b);
  const queue = delays("queueWaitMs");
  const receipt = delays("receiptDelayMs");
  const latency = delays("endToEndMs");
  const middle = Math.floor(queue.length / 2);
  const deadlineMissCount = payments.filter((p) => p.deadlineMiss).length;
  const modeledFee = transactions.reduce((sum, tx) => sum + tx.modeledCost.executionFeeWei, 0n);
  return {
    totalRequests: total, successfulPayments: successful, failedPayments: failed, pendingPayments: total - successful - failed,
    transactionCount: transactions.length,
    averageBatchSize: mean(transactions.map((tx) => tx.paymentIds.length)),
    totalExecutionGas: transactions.reduce((sum, tx) => sum + tx.modeledCost.gasUsed, 0n),
    totalModeledExecutionFeeWei: modeledFee,
    costPerSuccessfulPayment: exactRatio(modeledFee, successful), costPerArrivedRequest: exactRatio(modeledFee, total),
    meanQueueWaitMs: mean(queue),
    medianQueueWaitMs: queue.length ? (queue[Math.floor((queue.length - 1) / 2)] + queue[middle]) / 2 : null,
    p95QueueWaitMs: percentile(queue, 0.95),
    meanCapacityWaitMs: mean(delays("capacityWaitMs")), meanPolicyWaitMs: mean(delays("policyWaitMs")),
    meanReceiptObservationDelayMs: mean(receipt), meanEndToEndLatencyMs: mean(latency), p95EndToEndLatencyMs: percentile(latency, 0.95),
    submissionDeadlineMissCount: payments.filter((p) => p.submissionDeadlineMiss).length,
    receiptDeadlineMissCount: payments.filter((p) => p.receiptDeadlineMiss).length,
    deadlineMissCount, deadlineMissRate: total ? deadlineMissCount / total : null,
    samples: { queue: queue.length, receipt: receipt.length, endToEnd: latency.length },
  };
}

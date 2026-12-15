import { PaymentQueue, validateRequest } from "./payment-queue.ts";
import { integer, plusTime } from "./types.ts";
import type { FeePoint, FeeTrace, PaymentRequest, Route, Workload } from "./types.ts";
import type { CostModel, CostQuote } from "./cost-model.ts";
import type { ObservableTransaction, ObservedArrival, Strategy, StrategyView } from "./strategy.ts";
import { draw } from "./workload.ts";

export interface ExecutionModel {
  readonly capacity: number;
  readonly minReceiptDelayMs: number;
  readonly maxReceiptDelayMs: number;
  readonly failurePerMillion: number;
  readonly seed: string;
  /** Optional strategy-independent service time, evaluated privately at submission. */
  readonly serviceDelayMs?: (submittedAtMs: number, paymentCount: number) => number;
}

export interface TransactionRecord extends ObservableTransaction {
  readonly modeledCost: CostQuote;
  readonly effectiveGasPriceWei: bigint;
  readonly simulatedReceiptDelayMs: number;
}

export function simulate(workload: Workload, fees: FeeTrace, execution: ExecutionModel,
  cost: CostModel, strategy: Strategy, startTimeMs = 0) {
  integer(startTimeMs, "simulation start");
  integer(workload.inputClosedAtMs, "input close", startTimeMs);
  integer(execution.capacity, "executor capacity", 1);
  integer(execution.minReceiptDelayMs, "minimum receipt delay", 1);
  integer(execution.maxReceiptDelayMs, "maximum receipt delay", execution.minReceiptDelayMs);
  integer(execution.failurePerMillion, "failure threshold");
  if (execution.failurePerMillion > 1_000_000) throw new RangeError("Failure threshold exceeds one million");
  const arrivals = [...workload.requests].sort((a, b) => a.arrivalTimeMs - b.arrivalTimeMs);
  for (const request of arrivals) {
    validateRequest(request);
    if (request.arrivalTimeMs < startTimeMs || request.arrivalTimeMs > workload.inputClosedAtMs) {
      throw new RangeError("Arrival outside input interval");
    }
  }
  if (!fees.points.length || fees.points[0].timeMs > startTimeMs) throw new Error("An initial published fee is required");
  fees.points.forEach((point, i) => {
    integer(point.timeMs, "fee timestamp", i ? plusTime(fees.points[i - 1].timeMs, 1) : 0);
    if (typeof point.effectiveGasPriceWei !== "bigint" || point.effectiveGasPriceWei < 0n) throw new Error("Invalid gas price");
  });

  const queue = new PaymentQueue();
  const observedArrivals: ObservedArrival[] = [];
  const feeHistory: FeePoint[] = [];
  const receiptHistory: ObservableTransaction[] = [];
  const transactions: TransactionRecord[] = [];
  const inFlight: TransactionRecord[] = [];
  let requestIndex = 0, feeIndex = 0, submittedCount = 0;
  let nowMs = startTimeMs;
  let inputClosed = false;

  function dispatch(route: Route, requests: PaymentRequest[], fee: FeePoint) {
    const paymentIds = Object.freeze(requests.map((req) => req.paymentId));
    const modeledCost = Object.freeze(cost.quote(route, requests, fee));
    const spread = execution.maxReceiptDelayMs - execution.minReceiptDelayMs + 1;
    const delay = execution.serviceDelayMs
      ? integer(execution.serviceDelayMs(nowMs, paymentIds.length), "service delay", 1)
      : execution.minReceiptDelayMs + Math.max(...paymentIds.map((id) => draw(execution.seed, `delay/${id}`) % spread));
    const record: TransactionRecord = Object.freeze({
      transactionId: `tx-${++submittedCount}`, route, paymentIds, submittedAtMs: nowMs,
      receiptObservedAtMs: plusTime(nowMs, delay), simulatedReceiptDelayMs: delay,
      successful: paymentIds.every((id) => draw(execution.seed, `failure/${id}`) % 1_000_000 >= execution.failurePerMillion),
      executionFeeWei: modeledCost.executionFeeWei, modeledCost, effectiveGasPriceWei: fee.effectiveGasPriceWei,
    });
    queue.submit(paymentIds, nowMs, record.transactionId);
    inFlight.push(record);
  }

  while (true) {
    // Publish fees, observe receipts (submission order), enqueue arrivals (input order),
    // close input, then evaluate timers and dispatch decisions against that snapshot.
    while (feeIndex < fees.points.length && fees.points[feeIndex].timeMs <= nowMs) {
      feeHistory.push(Object.freeze({ ...fees.points[feeIndex++] }));
    }
    for (let i = 0; i < inFlight.length;) {
      const tx = inFlight[i];
      if (tx.receiptObservedAtMs !== nowMs) { i++; continue; }
      queue.observe(tx.paymentIds, nowMs, tx.successful);
      transactions.push(tx);
      const { modeledCost: _cost, effectiveGasPriceWei: _price, simulatedReceiptDelayMs: _delay, ...visible } = tx;
      receiptHistory.push(Object.freeze(visible));
      inFlight.splice(i, 1);
    }
    while (arrivals[requestIndex]?.arrivalTimeMs === nowMs) {
      const request = arrivals[requestIndex++];
      queue.add(request, nowMs);
      if (strategy.observeArrivals) observedArrivals.push(Object.freeze({ timeMs: nowMs, payer: request.payer.toLowerCase() }));
    }
    if (nowMs === workload.inputClosedAtMs) inputClosed = true;
    if (inputClosed && !queue.length && !inFlight.length) break;

    let candidates = [...queue.list()];
    const blocked: string[] = [];
    let wakeAt = Infinity;
    while (true) {
      const free = execution.capacity - inFlight.length;
      const view: StrategyView = Object.freeze({
        ...(strategy.observeArrivals ? { observedArrivals: Object.freeze([...observedArrivals]) } : {}),
        nowMs, queue: Object.freeze(candidates), fee: feeHistory.at(-1) ?? null,
        feeHistory: Object.freeze([...feeHistory]), receiptHistory: Object.freeze([...receiptHistory]),
        executor: Object.freeze({ capacity: execution.capacity, availableSlots: free }), inputClosed,
      });
      const decision = strategy.decide(view);
      if (blocked.length === 0) strategy.onDecision?.(decision);
      if (decision.type === "wait") {
        if (decision.capacityBlockedIds !== undefined) {
          if (free !== 0 || new Set(decision.capacityBlockedIds).size !== decision.capacityBlockedIds.length ||
              decision.capacityBlockedIds.some((id) => !candidates.some((p) => p.paymentId === id))) {
            throw new Error("Invalid capacity wait decision");
          }
          blocked.push(...decision.capacityBlockedIds);
        }
        if (decision.wakeAtMs !== undefined) wakeAt = integer(decision.wakeAtMs, "next wake", plusTime(nowMs, 1));
        break;
      }
      if (decision.type !== "dispatch" || !["individual", "atomic_batch"].includes(decision.route) ||
        !decision.paymentIds.length || decision.paymentIds.length > (decision.route === "individual" ? 1 : 100) ||
        new Set(decision.paymentIds).size !== decision.paymentIds.length) throw new Error("Invalid dispatch decision");
      const selected = decision.paymentIds.map((id) => candidates.find((p) => p.paymentId === id));
      if (selected.some((p) => p === undefined || p.payer !== selected[0]?.payer)) throw new Error("Invalid payer or unavailable payment");
      if (free > 0) dispatch(decision.route, selected as PaymentRequest[], feeHistory.at(-1)!);
      else blocked.push(...decision.paymentIds);
      // Probe other policy-eligible groups without changing real state when slots are full.
      const ids = new Set(decision.paymentIds);
      candidates = candidates.filter((p) => !ids.has(p.paymentId));
    }

    const next = Math.min(wakeAt, arrivals[requestIndex]?.arrivalTimeMs ?? Infinity,
      fees.points[feeIndex]?.timeMs ?? Infinity, inputClosed ? Infinity : workload.inputClosedAtMs,
      ...inFlight.map((tx) => tx.receiptObservedAtMs));
    if (!Number.isFinite(next)) throw new Error("Simulation cannot advance with unfinished payments");
    queue.addCapacityWait(blocked, next - nowMs);
    nowMs = next;
  }

  queue.assertDrained();
  transactions.sort((a, b) => Number(a.transactionId.slice(3)) - Number(b.transactionId.slice(3)));
  return {
    measurementSource: "discrete_event_simulation" as const,
    workloadSource: workload.source, feeSource: fees.source, strategy: strategy.name,
    payments: queue.records(nowMs), transactions, finishedAtMs: nowMs,
  };
}

export type SimulationResult = ReturnType<typeof simulate>;

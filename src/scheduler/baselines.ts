import type { Decision, Strategy } from "./strategy.ts";
import { integer, plusTime } from "./types.ts";
import type { PaymentRequest, Route } from "./types.ts";

const wait: Decision = { type: "wait" };
const dispatch = (route: Route, requests: readonly PaymentRequest[]): Decision =>
  ({ type: "dispatch", route, paymentIds: requests.map((r) => r.paymentId) });

function batchLimit(n: number) {
  integer(n, "batch size", 1);
  if (n > 100) throw new RangeError("Batch size exceeds contract limit of 100");
  return n;
}

// The on-chain executor uses a single msg.sender. Group by the FIFO head's payer.
function payerBatch(queue: readonly PaymentRequest[], size: number) {
  return queue.filter((r) => r.payer === queue[0].payer).slice(0, size);
}

export const immediate: Strategy = {
  name: "immediate",
  decide: ({ queue }) => queue.length ? dispatch("individual", queue.slice(0, 1)) : wait,
};

export function fixedSize(targetBatchSize: number, maxWaitMs: number, maxBatchSize: number): Strategy {
  batchLimit(targetBatchSize);
  batchLimit(maxBatchSize);
  integer(maxWaitMs, "max wait");
  if (targetBatchSize > maxBatchSize) throw new RangeError("Target exceeds max batch size");
  return {
    name: "fixed_size",
    decide({ queue, nowMs, inputClosed }) {
      if (!queue.length) return wait;
      const batch = payerBatch(queue, targetBatchSize);
      const expiry = plusTime(queue[0].arrivalTimeMs, maxWaitMs);
      if (batch.length === targetBatchSize || inputClosed || nowMs >= expiry) return dispatch("atomic_batch", batch);
      return { type: "wait", wakeAtMs: expiry };
    },
  };
}

export function fixedWindow(windowMs: number, maxBatchSize: number, originMs: number): Strategy {
  integer(windowMs, "window length", 1);
  batchLimit(maxBatchSize);
  integer(originMs, "window origin");
  const boundary = (arrival: number) =>
    plusTime(originMs, (Math.floor((arrival - originMs) / windowMs) + 1) * windowMs);
  return {
    name: "fixed_window",
    decide({ queue, nowMs, inputClosed }) {
      if (!queue.length) return wait;
      if (queue[0].arrivalTimeMs < originMs) throw new RangeError("Fixed-window origin exceeds first arrival");
      // A request exactly at a boundary belongs to the next window.
      const oldestBoundary = boundary(queue[0].arrivalTimeMs);
      if (!inputClosed && nowMs < oldestBoundary) return { type: "wait", wakeAtMs: oldestBoundary };
      const cohort = queue.filter((r) => boundary(r.arrivalTimeMs) === oldestBoundary);
      return dispatch("atomic_batch", payerBatch(cohort, maxBatchSize));
    },
  };
}

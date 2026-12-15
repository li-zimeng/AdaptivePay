import { integer } from "./types.ts";
import type { PaymentRequest } from "./types.ts";

export interface LifecycleEvent {
  readonly timeMs: number;
  readonly state: "queued" | "submitted" | "receipt_observed" | "completed" | "failed" | "deadline_exceeded";
}

interface ActivePayment {
  readonly request: PaymentRequest;
  readonly lifecycle: LifecycleEvent[];
  submittedAtMs?: number;
  receiptObservedAtMs?: number;
  outcome?: "completed" | "failed";
  transactionId?: string;
  capacityWaitMs: number;
}

export function validateRequest(req: PaymentRequest) {
  if (typeof req.paymentId !== "string" || !/^0x[0-9a-f]{64}$/i.test(req.paymentId) || /^0x0{64}$/i.test(req.paymentId)) {
    throw new TypeError("Invalid nonzero bytes32 payment ID");
  }
  for (const address of [req.payer, req.recipient]) {
    if (typeof address !== "string" || !/^0x[0-9a-f]{40}$/i.test(address) || /^0x0{40}$/i.test(address)) {
      throw new TypeError("Invalid nonzero Ethereum address");
    }
  }
  if (typeof req.amountBaseUnits !== "bigint" || req.amountBaseUnits <= 0n) throw new TypeError("Invalid payment amount");
  integer(req.arrivalTimeMs, "arrival");
  integer(req.deadlineTimeMs, "deadline", req.arrivalTimeMs);
  if (req.recipientState !== "fresh" && req.recipientState !== "existing") throw new TypeError("Invalid recipient state");
}

export class PaymentQueue {
  private readonly pending = new Map<string, ActivePayment>();
  private readonly all = new Map<string, ActivePayment>();
  private lastArrivalTimeMs = 0;

  get length() { return this.pending.size; }

  add(request: PaymentRequest, nowMs: number) {
    validateRequest(request);
    integer(nowMs, "queue time", this.lastArrivalTimeMs);
    if (request.arrivalTimeMs > nowMs) throw new Error("Payment has not arrived");
    const paymentId = request.paymentId.toLowerCase();
    if (this.all.has(paymentId)) throw new Error("Duplicate payment ID");
    const entry: ActivePayment = {
      request: Object.freeze({ ...request, paymentId, payer: request.payer.toLowerCase(), recipient: request.recipient.toLowerCase() }),
      lifecycle: [{ timeMs: nowMs, state: "queued" }],
      capacityWaitMs: 0,
    };
    this.lastArrivalTimeMs = nowMs;
    this.all.set(paymentId, entry);
    this.pending.set(paymentId, entry);
  }

  list(order: "fifo" | "edf" = "fifo"): readonly PaymentRequest[] {
    const requests = [...this.pending.values()].map((entry) => entry.request);
    return requests.sort((a, b) => order === "edf"
      ? a.deadlineTimeMs - b.deadlineTimeMs || a.arrivalTimeMs - b.arrivalTimeMs
      : a.arrivalTimeMs - b.arrivalTimeMs);
  }

  earliestDeadlineMs(): number | null {
    return this.list("edf")[0]?.deadlineTimeMs ?? null;
  }

  addCapacityWait(ids: readonly string[], elapsedMs: number) {
    for (const id of ids) {
      const entry = this.pending.get(id);
      if (!entry) throw new Error("Capacity wait for a payment outside the queue");
      entry.capacityWaitMs += integer(elapsedMs, "capacity wait");
    }
  }

  submit(ids: readonly string[], nowMs: number, transactionId: string) {
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error("Empty or duplicate dispatch");
    const entries = ids.map((id) => {
      const entry = this.pending.get(id);
      if (!entry) throw new Error("Payment is not queued");
      integer(nowMs, "submission", entry.lifecycle[0].timeMs);
      return entry;
    });
    for (const entry of entries) {
      entry.submittedAtMs = nowMs;
      entry.transactionId = transactionId;
      entry.lifecycle.push({ timeMs: nowMs, state: "submitted" });
      this.pending.delete(entry.request.paymentId);
    }
  }

  observe(ids: readonly string[], nowMs: number, success: boolean) {
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error("Empty or duplicate receipt");
    const entries = ids.map((id) => {
      const entry = this.all.get(id);
      if (!entry || entry.submittedAtMs === undefined || entry.outcome) throw new Error("Payment has no pending receipt");
      integer(nowMs, "receipt", entry.submittedAtMs);
      return entry;
    });
    for (const entry of entries) {
      entry.receiptObservedAtMs = nowMs;
      entry.outcome = success ? "completed" : "failed";
      entry.lifecycle.push({ timeMs: nowMs, state: "receipt_observed" }, { timeMs: nowMs, state: entry.outcome });
    }
  }

  records(asOfMs: number) {
    return [...this.all.values()].map(({ request, submittedAtMs, receiptObservedAtMs, outcome, lifecycle, transactionId, capacityWaitMs }) => {
      const queueWaitMs = submittedAtMs === undefined ? null : submittedAtMs - request.arrivalTimeMs;
      const observedLate = receiptObservedAtMs !== undefined && receiptObservedAtMs > request.deadlineTimeMs;
      const events = [...lifecycle];
      if (observedLate || (receiptObservedAtMs === undefined && asOfMs > request.deadlineTimeMs)) {
        // At a shared timestamp, mark expiry before lifecycle events.
        events.unshift({ timeMs: request.deadlineTimeMs + 1, state: "deadline_exceeded" });
        events.sort((a, b) => a.timeMs - b.timeMs);
      }
      return {
        request, lifecycle: events, status: outcome ?? (submittedAtMs === undefined ? "queued" : "submitted"),
        transactionId: transactionId ?? null, submittedAtMs: submittedAtMs ?? null,
        receiptObservedAtMs: receiptObservedAtMs ?? null, queueWaitMs, capacityWaitMs,
        policyWaitMs: queueWaitMs === null ? null : queueWaitMs - capacityWaitMs,
        receiptDelayMs: receiptObservedAtMs === undefined ? null : receiptObservedAtMs - submittedAtMs!,
        endToEndMs: receiptObservedAtMs === undefined ? null : receiptObservedAtMs - request.arrivalTimeMs,
        submissionDeadlineMiss: submittedAtMs !== undefined && submittedAtMs > request.deadlineTimeMs,
        receiptDeadlineMiss: observedLate,
        deadlineMiss: outcome !== "completed" || observedLate,
      };
    });
  }

  assertDrained() {
    if (this.length || [...this.all.values()].some((entry) => !entry.outcome)) throw new Error("Simulation left unfinished payments");
  }
}

export type PaymentRecord = ReturnType<PaymentQueue["records"]>[number];

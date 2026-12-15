import type { FeePoint, PaymentRequest, Route } from "./types.ts";

export interface ObservableTransaction {
  readonly transactionId: string;
  readonly route: Route;
  readonly paymentIds: readonly string[];
  readonly submittedAtMs: number;
  readonly receiptObservedAtMs: number;
  readonly successful: boolean;
  readonly executionFeeWei: bigint;
}

export interface ObservedArrival {
  readonly timeMs: number;
  readonly payer: string;
}

export interface StrategyView {
  readonly observedArrivals?: readonly ObservedArrival[];
  readonly nowMs: number;
  readonly queue: readonly PaymentRequest[];
  readonly fee: FeePoint | null;
  readonly feeHistory: readonly FeePoint[];
  readonly receiptHistory: readonly ObservableTransaction[];
  readonly inputClosed: boolean;
  readonly executor: Readonly<{ capacity: number; availableSlots: number }>;
}

export type Decision = (
  { readonly type: "wait"; readonly wakeAtMs?: number; readonly capacityBlockedIds?: readonly string[] }
  | { readonly type: "dispatch"; readonly route: Route; readonly paymentIds: readonly string[] }
) & { readonly details?: unknown };

export interface Strategy {
  readonly name: string;
  readonly observeArrivals?: boolean;
  /** Optional observer of decisions on the real queue, never shadow probes. */
  onDecision?(decision: Decision): void;
  /** Pure decision over the information currently available to the strategy. */
  decide(view: StrategyView): Decision;
}

export type RecipientState = "fresh" | "existing";
export type Route = "individual" | "atomic_batch";

export interface PaymentRequest {
  readonly paymentId: string;
  readonly payer: string;
  readonly recipient: string;
  readonly amountBaseUnits: bigint;
  readonly arrivalTimeMs: number;
  readonly deadlineTimeMs: number;
  readonly recipientState: RecipientState;
}

export interface FeePoint {
  readonly timeMs: number;
  readonly effectiveGasPriceWei: bigint;
}

export interface FeeTrace {
  readonly source: "synthetic_fee_trace";
  readonly points: readonly FeePoint[];
}

export interface Workload {
  readonly source: "handcrafted_fixture" | "synthetic_arrivals";
  readonly requests: readonly PaymentRequest[];
  readonly inputClosedAtMs: number;
  readonly seed?: string;
}

export function integer(value: number, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${label} must be a safe integer >= ${minimum}`);
  }
  return value;
}

export function plusTime(a: number, b: number): number {
  return integer(a + b, "computed timestamp");
}

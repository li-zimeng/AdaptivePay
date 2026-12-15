import { createHash } from "node:crypto";
import { integer, plusTime } from "./types.ts";
import type { FeeTrace, PaymentRequest, RecipientState, Workload } from "./types.ts";

export function draw(seed: string, key: string): number {
  return createHash("sha256").update(JSON.stringify([seed, key])).digest().readUInt32BE(0);
}

export function fixturePayment(index: number, arrivalTimeMs: number, deadlineTimeMs: number,
  recipientState: RecipientState = "fresh"): PaymentRequest {
  integer(index, "request index", 1);
  return {
    paymentId: `0x${index.toString(16).padStart(64, "0")}`,
    payer: "0x00000000000000000000000000000000000000ab",
    recipient: `0x${createHash("sha256").update(`synthetic-recipient/${index}`).digest("hex").slice(-40)}`,
    amountBaseUnits: 10_000_000n, arrivalTimeMs, deadlineTimeMs, recipientState,
  };
}

export function syntheticWorkload(options: {
  seed: string; count: number; startTimeMs: number; minGapMs: number; maxGapMs: number;
  minDeadlineOffsetMs: number; maxDeadlineOffsetMs: number; closeDelayMs: number;
}): Workload {
  const { seed, count, startTimeMs, minGapMs, maxGapMs, minDeadlineOffsetMs, maxDeadlineOffsetMs, closeDelayMs } = options;
  integer(count, "count");
  integer(startTimeMs, "start");
  integer(minGapMs, "minimum gap");
  integer(maxGapMs, "maximum gap", minGapMs);
  integer(minDeadlineOffsetMs, "minimum deadline offset");
  integer(maxDeadlineOffsetMs, "maximum deadline offset", minDeadlineOffsetMs);
  integer(closeDelayMs, "close delay");
  let arrival = startTimeMs;
  const requests = Array.from({ length: count }, (_, i) => {
    if (i > 0) arrival = plusTime(arrival, minGapMs + draw(seed, `gap/${i}`) % (maxGapMs - minGapMs + 1));
    const offset = minDeadlineOffsetMs + draw(seed, `deadline/${i}`) % (maxDeadlineOffsetMs - minDeadlineOffsetMs + 1);
    return fixturePayment(i + 1, arrival, plusTime(arrival, offset), draw(seed, `state/${i}`) % 2 ? "existing" : "fresh");
  });
  return { source: "synthetic_arrivals", seed, requests, inputClosedAtMs: plusTime(arrival, closeDelayMs) };
}

export function syntheticFees(points: FeeTrace["points"]): FeeTrace {
  return { source: "synthetic_fee_trace", points };
}

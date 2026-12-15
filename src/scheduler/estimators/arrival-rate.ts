import type { ObservedArrival } from "../strategy.ts";

export function arrivalRate(history: readonly ObservedArrival[], nowMs: number, payer: string,
  { timeConstantMs: tau, coldPaymentsPerMs }: { timeConstantMs: number; coldPaymentsPerMs: number }): number {
  // Replay the observed event prefix only. Equal timestamps contribute one count per request.
  const first = history.find((arrival) => arrival.payer === payer && arrival.timeMs <= nowMs);
  if (!first) return coldPaymentsPerMs;
  let rate = coldPaymentsPerMs;
  let previous = first.timeMs;
  for (const arrival of history) {
    if (arrival.timeMs > nowMs) break;
    if (arrival.payer !== payer) continue;
    rate = rate * Math.exp(-(arrival.timeMs - previous) / tau) + 1 / tau;
    previous = arrival.timeMs;
  }
  return rate * Math.exp(-(nowMs - previous) / tau);
}

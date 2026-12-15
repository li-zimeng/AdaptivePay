import type { ExecutionModel } from "../src/scheduler/simulation-engine.ts";
import type { FeeTrace, Workload } from "../src/scheduler/types.ts";
import { fixturePayment, syntheticFees } from "../src/scheduler/workload.ts";

interface Fixture {
  description: string;
  workload: Workload;
  fees: FeeTrace;
  execution: ExecutionModel;
}

export function dcabFixtures(): Record<string, Fixture> {
  const shared = {
    capacity: 2, minReceiptDelayMs: 3, maxReceiptDelayMs: 7,
    failurePerMillion: 0, seed: "step7-fixtures-v1",
  };
  const scenario = (description: string, arrivals: number[], deadlines: number[], close: number,
    fees: FeeTrace, execution = shared): Fixture => ({
    description,
    workload: {
      source: "handcrafted_fixture", inputClosedAtMs: close,
      requests: arrivals.map((t, i) => fixturePayment(i + 1, t, deadlines[i], i % 3 ? "fresh" : "existing")),
    },
    fees, execution,
  });
  const constant = syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }]);
  return {
    A: scenario("High-frequency arrivals, constant price", [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5],
      Array.from({ length: 12 }, () => 40), 18, constant),
    B: scenario("Low-frequency arrivals, strict deadlines", [0, 17, 34, 51],
      [4, 21, 38, 55], 56, constant),
    C: scenario("Volatile prices, loose deadlines", [5, 6, 13, 19, 20, 31],
      [45, 48, 55, 60, 60, 70], 42, syntheticFees([
        { timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 5, effectiveGasPriceWei: 9n },
        { timeMs: 12, effectiveGasPriceWei: 3n }, { timeMs: 18, effectiveGasPriceWei: 7n },
        { timeMs: 24, effectiveGasPriceWei: 11n }, { timeMs: 33, effectiveGasPriceWei: 1n },
      ])),
    D: scenario("Executor congestion, mixed deadlines", [0, 0, 1, 2, 3, 4, 6, 7, 10],
      [5, 30, 8, 25, 12, 29, 20, 45, 18], 12, constant,
      { ...shared, capacity: 1, minReceiptDelayMs: 6, maxReceiptDelayMs: 10 }),
  };
}

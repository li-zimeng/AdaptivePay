import { summarize } from "./metrics.ts";
import { simulate } from "./simulation-engine.ts";
import type { ExecutionModel } from "./simulation-engine.ts";
import type { FeeTrace, Workload } from "./types.ts";
import type { CostModel } from "./cost-model.ts";
import type { Strategy } from "./strategy.ts";
import { fixturePayment, syntheticFees } from "./workload.ts";

export function compareStrategies(workload: Workload, fees: FeeTrace, execution: ExecutionModel,
  cost: CostModel, strategies: readonly Strategy[], startTimeMs = 0) {
  return strategies.map((strategy) => {
    const result = simulate(workload, fees, execution, cost, strategy, startTimeMs);
    return { ...result, metrics: summarize(result) };
  });
}

export function manualExample() {
  return {
    workload: {
      source: "handcrafted_fixture", inputClosedAtMs: 14,
      requests: [fixturePayment(1, 0, 7), fixturePayment(2, 3, 11), fixturePayment(3, 10, 14)],
    } satisfies Workload,
    fees: syntheticFees([{ timeMs: 0, effectiveGasPriceWei: 2n }, { timeMs: 10, effectiveGasPriceWei: 5n }]),
    execution: { capacity: 2, minReceiptDelayMs: 2, maxReceiptDelayMs: 2, failurePerMillion: 0, seed: "manual" },
  };
}

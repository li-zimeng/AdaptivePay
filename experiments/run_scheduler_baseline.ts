import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import { compareStrategies, manualExample } from "../src/scheduler/experiment.ts";
import type { ExecutionModel } from "../src/scheduler/simulation-engine.ts";
import { syntheticFees, syntheticWorkload } from "../src/scheduler/workload.ts";

type Config = {
  schemaVersion: number;
  measurementSource: string;
  startTimeMs: number;
  fixedSize: { targetBatchSize: number; maxWaitMs: number; maxBatchSize: number };
  fixedWindow: { windowMs: number; maxBatchSize: number };
  syntheticWorkload: Parameters<typeof syntheticWorkload>[0];
  syntheticFees: { timeMs: number; effectiveGasPriceWei: string }[];
  syntheticExecution: ExecutionModel;
};

const cfg = JSON.parse(readFileSync("experiments/scheduler-baseline.config.json", "utf8")) as Config;
if (cfg.schemaVersion !== 1 || cfg.measurementSource !== "discrete_event_simulation") throw new Error("Unsupported configuration");
const { fixedSize: size, fixedWindow: window, startTimeMs } = cfg;
const profilePath = "data/gas-profiles/local-gas-profile.json";
const cost = localCostModel(profilePath);
const strategies = [
  immediate,
  fixedSize(size.targetBatchSize, size.maxWaitMs, size.maxBatchSize),
  fixedWindow(window.windowMs, window.maxBatchSize, startTimeMs),
];
const serialize = (value: unknown) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2) + "\n";
const output = "results/scheduler-baseline";
mkdirSync(output, { recursive: true });
const manual = manualExample();
const synthetic = {
  workload: syntheticWorkload(cfg.syntheticWorkload),
  fees: syntheticFees(cfg.syntheticFees.map((point) => {
    if (!/^\d+$/.test(point.effectiveGasPriceWei)) throw new Error("Gas price must be a decimal integer string");
    return { ...point, effectiveGasPriceWei: BigInt(point.effectiveGasPriceWei) };
  })),
  execution: cfg.syntheticExecution,
};
for (const [name, scenario] of Object.entries({ manual, synthetic })) {
  const { workload, fees, execution } = scenario;
  const runs = compareStrategies(workload, fees, execution, cost, strategies, startTimeMs);
  writeFileSync(`${output}/${name}.json`, serialize({
    schemaVersion: 1, measurementSource: "discrete_event_simulation",
    profile: { path: profilePath, sha256: createHash("sha256").update(readFileSync(profilePath)).digest("hex") },
    configuration: cfg, input: scenario, runs,
  }));
  console.log(name, runs.map(({ strategy, metrics }) =>
    `${strategy}: ${metrics.successfulPayments}/${metrics.totalRequests} successful, ${metrics.transactionCount} transactions, ${metrics.deadlineMissCount} misses`).join(" | "));
}

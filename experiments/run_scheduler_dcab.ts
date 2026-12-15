import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import type { DcabConfig } from "../src/scheduler/dcab-config.ts";
import { compareStrategies } from "../src/scheduler/experiment.ts";
import { dcab } from "../src/scheduler/strategies/dcab.ts";
import type { DcabTrace } from "../src/scheduler/strategies/dcab.ts";
import { dcabFixtures } from "./scheduler_dcab_fixtures.ts";

const config = JSON.parse(readFileSync("experiments/scheduler-dcab.config.json", "utf8")) as
  DcabConfig & { schemaVersion: number; measurementSource: string };
if (config.schemaVersion !== 1 || config.measurementSource !== "discrete_event_simulation") throw new Error("Unsupported DCAB config");
const path = "data/gas-profiles/local-gas-profile.json";
const cost = localCostModel(path);
const scenarios = Object.entries(dcabFixtures()).map(([id, fixture]) => {
  const trace: DcabTrace[] = [];
  const runs = compareStrategies(fixture.workload, fixture.fees, fixture.execution, cost,
    [immediate, fixedSize(2, 6, 100), fixedWindow(10, 100, 0), dcab(config, cost, (entry) => trace.push(entry))]);
  return { id, ...fixture, runs, dcabDecisionTrace: trace };
});

const metadata = {
  schemaVersion: 1, measurementSource: "discrete_event_simulation",
  profile: { path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") },
  configuration: config,
  baselines: { fixedSize: { targetBatchSize: 2, maxWaitMs: 6, maxBatchSize: 100 },
    fixedWindow: { originMs: 0, windowMs: 10, maxBatchSize: 100 } },
};
function write(file: string, value: unknown) {
  writeFileSync(`results/scheduler-dcab-audited/${file}.json`,
    JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2) + "\n");
}
mkdirSync("results/scheduler-dcab-audited", { recursive: true });
write("fixtures", { ...metadata, scenarios });
write("summary", { ...metadata, scenarios: scenarios.map(({ id, description, runs }) => ({
  id, description, runs: runs.map(({ strategy, metrics }) => ({ strategy, metrics })),
})) });
for (const { id, runs, dcabDecisionTrace } of scenarios) {
  console.log(id, runs.map(({ strategy, metrics }) =>
    `${strategy}: ${metrics.transactionCount} tx, ${metrics.totalModeledExecutionFeeWei} wei, ${metrics.deadlineMissCount} misses`).join(" | "));
  console.log("  DCAB:", [...new Set(dcabDecisionTrace.map((d) => d.reason))].join(", "));
}

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import { summarize } from "../src/scheduler/metrics.ts";
import { simulate } from "../src/scheduler/simulation-engine.ts";
import { dcab } from "../src/scheduler/strategies/dcab.ts";
import type { DcabTrace } from "../src/scheduler/strategies/dcab.ts";
import type { Strategy } from "../src/scheduler/strategy.ts";
import { ablations, calibrationCandidates, calibrationContract, cfg, configPath, core, hash, input,
  parameterSettings, reference, representative, sensitivityScenarios, strategies } from "./scheduler-evaluation/protocol.ts";
import type { Scenario } from "./scheduler-evaluation/protocol.ts";
import { commit, read, runOnce } from "./scheduler-evaluation/storage.ts";

const mode = process.argv[2];
if (mode !== "smoke" && mode !== "full") throw new Error("Usage: node experiments/run_scheduler_evaluation.ts smoke|full");
const root = `results/scheduler-evaluation/${mode}`;
mkdirSync(root, { recursive: true });
const lock = `${root}/evaluation.lock`;
const handle = openSync(lock, "wx");
const started = performance.now();
const profile = "data/gas-profiles/local-gas-profile.json";
const cost = localCostModel(profile);
const count = mode === "smoke" ? cfg.smokeRequests : cfg.requestsPerWorkload;
const seeds = (n: number, calibration = false) => (calibration ? cfg.calibrationSeeds : cfg.evaluationSeeds)
  .slice(0, mode === "smoke" ? cfg.smokeSeedsPerPhase : n);
const scenarios = (items: Scenario[]) => mode === "smoke" ? items.slice(0, 2) : items;
const sourcePaths = [
  ...readdirSync("src/scheduler", { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts")).sort().map((path) => join("src/scheduler", path)),
  "experiments/run_scheduler_evaluation.ts", "experiments/scheduler-evaluation/protocol.ts",
  "experiments/scheduler-evaluation/storage.ts", profile, configPath,
];
const sources = Object.fromEntries(sourcePaths.map((path) => [path, hash(readFileSync(path, "utf8"))]));
const fingerprint = hash({ sources, mode, node: process.version });
const manifest = { fingerprint, version: cfg.version, mode, node: process.version, sources, count,
  measurementSource: "synthetic_discrete_event_simulation", E5: calibrationContract, state: "running" };
const modelColumns = {
  payment: ["paymentId", "transactionIndex", "submittedAtMs", "receiptObservedAtMs", "status", "capacityWaitMs", "deadlineMiss"],
  transaction: ["route", "submittedAtMs", "receiptObservedAtMs", "paymentIds", "success", "gas", "feeWei", "gasSource", "gasPriceWei"],
};

let completed = 0;
let inputCache: { key: string; data: ReturnType<typeof input> } | undefined;
function one(stage: string, scenario: Scenario, seed: number, label: string,
  factory: (trace: (row: DcabTrace) => void) => Strategy) {
  const key = `${stage}--${scenario.name}--${seed}--${label}`;
  const workloadKey = JSON.stringify([scenario, seed]);
  if (inputCache?.key !== workloadKey) inputCache = { key: workloadKey, data: input(scenario, seed, count) };
  const { data } = inputCache;
  const path = `${root}/inputs/${data.hash}.json.gz`;
  if (!existsSync(path)) {
    const prices = data.fees.points.map((p) => p.effectiveGasPriceWei);
    commit(path, { inputHash: data.hash, workload: data.workload, fees: data.fees, capacity: scenario.capacity,
      feeStatistics: { publications: prices.length, minWei: prices.reduce((a, b) => a < b ? a : b),
        maxWei: prices.reduce((a, b) => a > b ? a : b), sumWei: prices.reduce((a, b) => a + b, 0n) },
      scenario, seed });
  }
  const record = runOnce(`${root}/raw/${key}.json.gz`, key, fingerprint, () => {
    const reasons: Record<string, number> = {};
    const actions: Record<string, number> = {};
    const timeline: DcabTrace[] = [];
    let arrivalRateSum = 0, estimatedDelaySum = 0, traceCount = 0;
    let predictedFeeSum = 0n, currentFeeSum = 0n;
    const saveTrace = stage === "E3" && scenario.name === "volatile-loose" && seed === 1 && label === "dcab";
    const strategy = factory((entry) => {
      reasons[entry.reason] = (reasons[entry.reason] ?? 0) + 1;
      actions[entry.chosenAction] = (actions[entry.chosenAction] ?? 0) + 1;
      arrivalRateSum += entry.estimatedArrivalRatePaymentsPerMs;
      estimatedDelaySum += entry.estimatedExecutionDelayMs;
      predictedFeeSum += entry.predictedFeeWei;
      currentFeeSum += entry.currentFeeWei;
      traceCount++;
      if (saveTrace) timeline.push(entry);
    });
    const result = simulate(data.workload, data.fees, data.execution, cost, strategy);
    const metrics = summarize(result);
    if (metrics.totalRequests !== count || metrics.successfulPayments + metrics.failedPayments !== count ||
      metrics.pendingPayments !== 0 || new Set(result.transactions.flatMap((t) => t.paymentIds)).size !== count) {
      throw new Error(`Conservation failure in ${key}`);
    }
    const latency = result.payments.flatMap((p) => p.endToEndMs === null ? [] : [p.endToEndMs]).sort((a, b) => a - b);
    const mid = Math.floor(latency.length / 2);
    const full = stage !== "calibration";
    return {
      key, fingerprint, stage, scenario, seed, strategy: label, inputHash: data.hash, metrics,
      medianLatencyMs: latency.length ? (latency[mid] + latency[Math.floor((latency.length - 1) / 2)]) / 2 : null,
      reasons, actions, estimator: { traceCount, arrivalRateSum, estimatedDelaySum, predictedFeeSum, currentFeeSum },
      ...(full ? {
        payments: result.payments.map((p) => [p.request.paymentId, p.transactionId, p.submittedAtMs,
          p.receiptObservedAtMs, p.status, p.capacityWaitMs, p.deadlineMiss]),
        transactions: result.transactions.map((t) => [t.route, t.submittedAtMs, t.receiptObservedAtMs,
          t.paymentIds, t.successful, t.modeledCost.gasUsed, t.executionFeeWei,
          t.modeledCost.gasSource, t.effectiveGasPriceWei]),
      } : {}),
      ...(saveTrace ? { timeline } : {}),
    };
  });
  if (++completed % 100 === 0) console.log(`${mode}: ${completed} runs checked, ${((performance.now() - started) / 1000).toFixed(1)} s`);
  return record.metrics;
}

const normal = (name: string, trace: (r: DcabTrace) => void): Strategy => {
  switch (name) {
    case "immediate": return immediate;
    case "fixed_size": return fixedSize(cfg.fixedSize.target, cfg.fixedSize.maxWaitMs, 100);
    case "fixed_window": return fixedWindow(cfg.fixedWindowMs, 100, 0);
    default: return dcab({
      ...cfg.dcab, deadlineAware: name !== "no-deadline", feeAware: name !== "no-fee", arrivalAdaptive: name !== "no-arrival",
    }, cost, trace);
  }
};

try {
  if (existsSync(`${root}/manifest.json`) && read<typeof manifest>(`${root}/manifest.json`).fingerprint !== fingerprint) {
    throw new Error("Output contains a different configuration, code or engine version. Preserve it before rerun.");
  }
  commit(`${root}/manifest.json`, { ...manifest, rawColumns: modelColumns });
  commit(`${root}/experiment_config.json`, cfg);
  const ranks = calibrationCandidates.map((candidate) => {
    let fee = 0n, missed = 0, arrived = 0, runs = 0;
    for (const scenario of scenarios(representative)) for (const seed of seeds(5, true)) {
      const metrics = one("calibration", scenario, seed, candidate.name, () =>
        candidate.window !== null ? fixedWindow(candidate.window, 100, 0) : fixedSize(candidate.target!, candidate.maxWaitMs!, 100));
      fee += BigInt(metrics.totalModeledExecutionFeeWei);
      missed += metrics.deadlineMissCount;
      arrived += metrics.totalRequests;
      runs++;
    }
    return { ...candidate, fee, missed, arrived, runs, feasible: missed / arrived <= cfg.calibrationMissTarget };
  });
  const sorted = [...ranks].sort((a, b) => Number(b.feasible) - Number(a.feasible) ||
    (!a.feasible && !b.feasible ? a.missed - b.missed : 0) ||
    (a.fee < b.fee ? -1 : a.fee > b.fee ? 1 : a.missed - b.missed || a.name.localeCompare(b.name)));
  const size = sorted.find((c) => c.window === null)!;
  const window = sorted.find((c) => c.window !== null)!;
  commit(`${root}/calibration.json`, { candidates: ranks, selected: { size, window } });
  for (const scenario of scenarios(core)) for (const seed of seeds(20)) {
    for (const label of strategies) one("E1", scenario, seed, label, (trace) => normal(label, trace));
    one("E1-tuned", scenario, seed, "fixed_size_tuned", () => fixedSize(size.target!, size.maxWaitMs!, 100));
    one("E1-tuned", scenario, seed, "fixed_window_tuned", () => fixedWindow(window.window!, 100, 0));
  }
  for (const scenario of scenarios(sensitivityScenarios)) for (const seed of seeds(10)) {
    for (const label of strategies) one("E2", scenario, seed, label, (trace) => normal(label, trace));
  }
  for (const scenario of scenarios(representative)) for (const seed of seeds(20)) {
    for (const label of ablations) one("E3", scenario, seed, label, (trace) => normal(label, trace));
  }
  for (const seed of seeds(10)) for (const param of parameterSettings) {
    one("E4", reference, seed, param.name, (trace) => {
      const settings = { ...cfg.dcab, arrival: { ...cfg.dcab.arrival } };
      if (param.parameter === "arrivalTauMs") settings.arrival.timeConstantMs = param.value;
      else if (param.parameter === "maxWaitMs" || param.parameter === "lookaheadMs" ||
        param.parameter === "deadlineSafetyMs" || param.parameter === "minSavingsBps") settings[param.parameter] = param.value;
      else throw new Error("Unknown parameter");
      return dcab(settings, cost, trace);
    });
  }
  if (readdirSync(`${root}/raw`).filter((name) => name.endsWith(".json.gz")).length !== completed) {
    throw new Error("Unexpected or duplicate checkpoints");
  }
  const inputFiles = readdirSync(`${root}/inputs`).filter((name) => name.endsWith(".json.gz")).sort();
  const inputMetadata = inputFiles.map((name) => {
    const data = read<{ inputHash: string; scenario: Scenario; seed: number; feeStatistics: unknown }>(`${root}/inputs/${name}`);
    return { inputHash: data.inputHash, scenario: data.scenario, seed: data.seed, feeStatistics: data.feeStatistics };
  });
  commit(`${root}/workload_metadata.json`, inputMetadata);
  commit(`${root}/manifest.json`, { ...manifest, state: "complete", runs: completed, rawColumns: modelColumns });
  console.log(`${mode}: completed ${completed} runs in ${((performance.now() - started) / 1000).toFixed(1)} s`);
} finally {
  closeSync(handle);
  unlinkSync(lock);
}

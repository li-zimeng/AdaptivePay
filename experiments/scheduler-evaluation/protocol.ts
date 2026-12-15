import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DcabConfig } from "../../src/scheduler/dcab-config.ts";
import type { ExecutionModel } from "../../src/scheduler/simulation-engine.ts";
import type { FeeTrace, Workload } from "../../src/scheduler/types.ts";
import { draw, fixturePayment, syntheticFees } from "../../src/scheduler/workload.ts";

type Config = {
  version: string; requestsPerWorkload: number; evaluationSeeds: number[]; calibrationSeeds: number[];
  smokeSeedsPerPhase: number; smokeRequests: number; arrivalRatesPerSecond: number[]; deadlineBudgetsMs: number[];
  capacity: number; closeGraceMs: number; baseFeeWei: string; publishEveryMs: number; calibrationMissTarget: number;
  fixedSize: { target: number; maxWaitMs: number }; fixedWindowMs: number;
  calibrationGrid: { targets: number[]; maxWaitMs: number[]; windowsMs: number[] };
  dcab: DcabConfig;
  service: { epochMs: number; minimumMs: number; exponentialScaleMs: number; maximumBaseMs: number;
    extraMsPerBatchPayment: number; failurePerMillion: number };
  sensitivity: Record<"maxWaitMs" | "lookaheadMs" | "deadlineSafetyMs" | "minSavingsBps" | "arrivalTauMs", number[]>;
};
export const configPath = "experiments/scheduler-evaluation.config.json";
export const cfg = JSON.parse(readFileSync(configPath, "utf8")) as Config;
export const encode = (value: unknown) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v);
export const hash = (value: unknown) => createHash("sha256").update(encode(value)).digest("hex");
type FeeKind = "constant" | "periodic" | "spike";
const kinds: readonly FeeKind[] = ["constant", "periodic", "spike"];
export interface Scenario {
  name: string; rate: number; fee: FeeKind; deadlineMs: number; capacity: number;
  fresh: number; payers: number; burst: number; mixed: boolean;
}
export const reference: Scenario = {
  name: "reference", rate: 1, fee: "periodic", deadlineMs: 30000,
  capacity: cfg.capacity, fresh: 0.5, payers: 1, burst: 1, mixed: false,
};
export const core = cfg.arrivalRatesPerSecond.flatMap((rate) => kinds.flatMap((fee) =>
  cfg.deadlineBudgetsMs.map((deadlineMs) => ({ ...reference, name: `r${rate}-${fee}-d${deadlineMs}`, rate, fee, deadlineMs }))));
export const representative: Scenario[] = [
  { ...reference, name: "dense", rate: 5, fee: "constant" },
  { ...reference, name: "sparse-tight", rate: 0.1, deadlineMs: 5000, fee: "constant" },
  { ...reference, name: "volatile-loose", fee: "spike", deadlineMs: 120000 },
  { ...reference, name: "busy-mixed", rate: 5, capacity: 1, mixed: true },
];
export const sensitivityScenarios: Scenario[] = [
  reference,
  ...[0.1, 5].map((rate) => ({ ...reference, name: `arrival-${rate}`, rate })),
  ...(["constant", "spike"] as const).map((fee) => ({ ...reference, name: `fee-${fee}`, fee })),
  ...[5000, 120000].map((deadlineMs) => ({ ...reference, name: `deadline-${deadlineMs}`, deadlineMs })),
  ...[1, 2, 8].map((capacity) => ({ ...reference, name: `capacity-${capacity}`, capacity })),
  ...[0, 1].map((fresh) => ({ ...reference, name: `fresh-${fresh}`, fresh })),
  ...[2, 5].map((payers) => ({ ...reference, name: `payers-${payers}`, payers })),
  ...[3, 8].map((burst) => ({ ...reference, name: `burst-${burst}`, burst })),
  { ...reference, name: "mixed-deadlines", mixed: true },
  representative[3],
];
export const strategies = ["immediate", "fixed_size", "fixed_window", "dcab"] as const;
export const ablations = ["dcab", "no-deadline", "no-fee", "no-arrival"] as const;
export const parameterSettings = Object.entries(cfg.sensitivity).flatMap(([parameter, values]) =>
  values.map((value) => ({ parameter, value, name: `${parameter}-${value}` })));
export const calibrationCandidates = [
  ...cfg.calibrationGrid.targets.flatMap((target) => cfg.calibrationGrid.maxWaitMs.map((maxWaitMs) =>
    ({ name: `size-${target}-${maxWaitMs}`, target, maxWaitMs, window: null }))),
  ...cfg.calibrationGrid.windowsMs.map((window) => ({ name: `window-${window}`, target: null, maxWaitMs: null, window })),
];
export const epochDraw = (seed: string, key: string) => (draw(seed, key) + 0.5) / 4294967296;
export const calibrationContract = {
  state: "pending Full Benchmark acceptance", rpcPerformed: false,
  importerRequiredFields: ["network", "measurement_source", "gas_used", "execution_fee_wei",
    "l1_data_fee_wei", "operator_fee_wei", "receipt_observation_latency_ms"],
  optionalFeeFields: "nullable decimal strings; estimated values must have independent provenance",
  futureInputs: ["Step 3 local measurements", "accepted Sepolia Full Benchmark", "accepted Base Sepolia Full Benchmark"],
};

export function input(s: Scenario, seed: number, count: number) {
  const key = `evaluation-v1/${seed}`;
  let continuousTime = 0;
  const requests = Array.from({ length: count }, (_, index) => {
    // For burst>1, every fourth indexed group has a short interval and remaining
    // gaps lengthen to preserve the expected mean over each four-group cycle.
    const gapScale = index % 4 === 0 ? 1 / s.burst : (4 - 1 / s.burst) / 3;
    continuousTime += -Math.log1p(-epochDraw(key, `gap/${index}`)) * 1000 / s.rate * gapScale;
    const t = Math.round(continuousTime);
    const deadline = s.mixed ? [5000, 30000, 120000][draw(key, `deadline/${index}`) % 3] : s.deadlineMs;
    const recipientState = epochDraw(key, `recipient-state/${index}`) < s.fresh ? "fresh" : "existing";
    const payer = `0x${(1 + draw(key, `payer/${index}`) % s.payers).toString(16).padStart(40, "0")}`;
    return { ...fixturePayment(index + 1, t, t + deadline, recipientState), payer };
  });
  const close = (requests.at(-1)?.arrivalTimeMs ?? 0) + cfg.closeGraceMs;
  const workload: Workload = { source: "synthetic_arrivals", seed: key, requests, inputClosedAtMs: close };
  const steps = s.fee === "constant" ? 1 : Math.floor(close / cfg.publishEveryMs) + 1;
  const base = BigInt(cfg.baseFeeWei);
  const fees: FeeTrace = syntheticFees(Array.from({ length: steps }, (_, index) => {
    const period = Math.floor(index / 12);
    const active = (draw(key, `spike-period/${period}`) % 12);
    const multiplier = s.fee === "periodic" ? [5n, 7n, 10n, 15n, 20n, 15n, 10n, 7n][index % 8]
      : s.fee === "spike" && (index % 12 === active || index % 12 === (active + 1) % 12) ? 50n : 10n;
    return { timeMs: index * cfg.publishEveryMs, effectiveGasPriceWei: base * multiplier / 10n };
  }));
  const baseDelayCache = new Map<number, number>();
  const execution: ExecutionModel = {
    seed: key, capacity: s.capacity, minReceiptDelayMs: cfg.service.minimumMs,
    maxReceiptDelayMs: cfg.service.maximumBaseMs + 99 * cfg.service.extraMsPerBatchPayment,
    failurePerMillion: cfg.service.failurePerMillion,
    serviceDelayMs(time, count) {
      const epoch = Math.floor(time / cfg.service.epochMs);
      let ms = baseDelayCache.get(epoch);
      if (ms === undefined) {
        ms = Math.min(cfg.service.maximumBaseMs, Math.round(cfg.service.minimumMs -
          cfg.service.exponentialScaleMs * Math.log1p(-epochDraw(key, `service-epoch/${epoch}`))));
        baseDelayCache.set(epoch, ms);
      }
      return ms + (count - 1) * cfg.service.extraMsPerBatchPayment;
    },
  };
  return { workload, fees, execution, hash: hash({ workload, fees, capacity: s.capacity, service: cfg.service }) };
}

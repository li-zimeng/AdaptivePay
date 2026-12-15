import { integer } from "./types.ts";

export interface DcabConfig {
  maxBatchSize: number;
  maxWaitMs: number;
  lookaheadMs: number;
  deadlineSafetyMs: number;
  minSavingsBps: number;
  deadlineAware: boolean;
  feeAware: boolean;
  arrivalAdaptive: boolean;
  assumedRecipientState: "anchor" | "fresh" | "existing";
  arrival: { timeConstantMs: number; coldPaymentsPerMs: number };
  fee: { historySize: number; minSamples: number; ewmaWeightBps: number; quantileBps: number; maxPredictionMoveBps: number };
  delay: { historySize: number; minSamples: number; initialMs: number; quantileBps: number; marginMs: number };
}

export function validateDcabConfig(cfg: DcabConfig): void {
  const bound = (value: number, name: string, lo: number, hi: number) => {
    if (integer(value, name, lo) > hi) throw new RangeError(`${name} must be <= ${hi}`);
  };
  bound(cfg.maxBatchSize, "maxBatchSize", 1, 100);
  integer(cfg.maxWaitMs, "maxWaitMs");
  integer(cfg.lookaheadMs, "lookaheadMs", 1);
  integer(cfg.deadlineSafetyMs, "deadlineSafetyMs");
  bound(cfg.minSavingsBps, "minSavingsBps", 0, 10_000);
  for (const flag of [cfg.deadlineAware, cfg.feeAware, cfg.arrivalAdaptive]) {
    if (typeof flag !== "boolean") throw new TypeError("DCAB feature flags must be boolean");
  }
  if (!["anchor", "fresh", "existing"].includes(cfg.assumedRecipientState)) throw new RangeError("Invalid projected recipient state");
  integer(cfg.arrival.timeConstantMs, "arrival time constant", 1);
  if (!Number.isFinite(cfg.arrival.coldPaymentsPerMs) || cfg.arrival.coldPaymentsPerMs < 0) throw new RangeError("Invalid cold arrival rate");
  for (const [name, setting] of Object.entries({ fee: cfg.fee, delay: cfg.delay })) {
    integer(setting.historySize, `${name} history size`, 1);
    bound(setting.minSamples, `${name} minimum samples`, 1, setting.historySize);
    bound(setting.quantileBps, `${name} quantile`, 1, 10_000);
  }
  bound(cfg.fee.ewmaWeightBps, "EWMA weight", 1, 10_000);
  bound(cfg.fee.maxPredictionMoveBps, "prediction move limit", 0, 10_000);
  integer(cfg.delay.initialMs, "cold execution delay", 1);
  integer(cfg.delay.marginMs, "execution delay margin");
}

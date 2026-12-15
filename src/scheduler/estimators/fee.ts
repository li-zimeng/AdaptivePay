import type { DcabConfig } from "../dcab-config.ts";
import type { FeePoint } from "../types.ts";

export function quantileIndex(length: number, bps: number) {
  return Math.max(0, Math.ceil(length * bps / 10_000) - 1);
}

export function estimateFee(current: bigint, history: readonly FeePoint[], nowMs: number, cfg: DcabConfig["fee"]) {
  const values = history.filter((point) => point.timeMs <= nowMs).slice(-cfg.historySize).map((p) => p.effectiveGasPriceWei);
  const sorted = [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const weight = BigInt(cfg.ewmaWeightBps);
  const ewma = values.slice(1).reduce((mean, price) => (mean * (10_000n - weight) + price * weight) / 10_000n, values[0] ?? current);
  const reference = sorted[quantileIndex(sorted.length, cfg.quantileBps)] ?? current;
  const cold = values.length < cfg.minSamples;
  const blended = (2n * current + ewma + reference) / 4n;
  const maximumMove = current * BigInt(cfg.maxPredictionMoveBps) / 10_000n;
  const predicted = cold ? current :
    blended < current - maximumMove ? current - maximumMove :
    blended > current + maximumMove ? current + maximumMove : blended;
  return { current, ewma, reference, predicted, observations: values.length, cold };
}

import type { DcabConfig } from "../dcab-config.ts";
import type { ObservableTransaction } from "../strategy.ts";
import { plusTime } from "../types.ts";
import { quantileIndex } from "./fee.ts";

export function estimateDelay(history: readonly ObservableTransaction[], nowMs: number, cfg: DcabConfig["delay"]) {
  const delays = history.filter((receipt) => receipt.receiptObservedAtMs <= nowMs).slice(-cfg.historySize)
    .map((receipt) => receipt.receiptObservedAtMs - receipt.submittedAtMs).sort((a, b) => a - b);
  const cold = delays.length < cfg.minSamples;
  return { delayMs: plusTime(cold ? cfg.initialMs : delays[quantileIndex(delays.length, cfg.quantileBps)], cfg.marginMs),
    observations: delays.length, cold };
}

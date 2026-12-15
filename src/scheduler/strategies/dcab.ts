import type { CostModel, CostQuote } from "../cost-model.ts";
import { validateDcabConfig } from "../dcab-config.ts";
import type { DcabConfig } from "../dcab-config.ts";
import { arrivalRate } from "../estimators/arrival-rate.ts";
import { estimateDelay } from "../estimators/execution-delay.ts";
import { estimateFee } from "../estimators/fee.ts";
import type { Decision, Strategy, StrategyView } from "../strategy.ts";
import { plusTime } from "../types.ts";
import type { FeePoint, PaymentRequest, Route } from "../types.ts";

type Reason = "DEADLINE_URGENT" | "MAX_WAIT_REACHED" | "INPUT_CLOSED" | "BATCH_COST_ADVANTAGE"
  | "INDIVIDUAL_COST_ADVANTAGE" | "WAIT_FOR_MORE_ARRIVALS" | "WAIT_FOR_BETTER_FEE" | "EXECUTOR_BUSY";

interface Candidate {
  route: Route;
  requests: readonly PaymentRequest[];
  individualCostWei: bigint;
  quote: CostQuote;
}
function comparePrice(a: Candidate, b: Candidate) {
  const difference = a.quote.executionFeeWei * BigInt(b.requests.length) -
    b.quote.executionFeeWei * BigInt(a.requests.length);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function tryBatch(cost: CostModel, requests: readonly PaymentRequest[], fee: FeePoint): Candidate {
  return {
    route: "atomic_batch", requests, quote: cost.quote("atomic_batch", requests, fee),
    individualCostWei: requests.reduce((sum, p) => sum + cost.quote("individual", [p], fee).executionFeeWei, 0n),
  };
}

function decisionFor(view: StrategyView, cfg: DcabConfig, cost: CostModel) {
  const { nowMs, queue, fee, executor } = view;
  if (!queue.length || !fee) return { decision: { type: "wait" } as Decision, trace: null };
  const busy = executor.availableSlots === 0;
  const delay = estimateDelay(view.receiptHistory, nowMs, cfg.delay);
  const capacityDelayMs = busy ? delay.delayMs : 0;
  const slack = (p: PaymentRequest) => p.deadlineTimeMs - nowMs - delay.delayMs - capacityDelayMs - cfg.deadlineSafetyMs;
  const remainingWait = (p: PaymentRequest) => cfg.maxWaitMs - (nowMs - p.arrivalTimeMs);
  const order = [...queue].sort((a, b) => (cfg.deadlineAware ? a.deadlineTimeMs - b.deadlineTimeMs : 0)
    || a.arrivalTimeMs - b.arrivalTimeMs || (a.paymentId < b.paymentId ? -1 : 1));
  const urgent = cfg.deadlineAware ? order.find((p) => slack(p) <= 0) : undefined;
  const anchor = urgent ?? order.filter((p) => remainingWait(p) <= 0)
    .sort((a, b) => a.arrivalTimeMs - b.arrivalTimeMs)[0] ?? order[0];
  const eligible = [anchor, ...order.filter((p) => p !== anchor && p.payer === anchor.payer)].slice(0, cfg.maxBatchSize);
  const minimumSlack = queue.reduce((min, p) => Math.min(min, slack(p)), Infinity);
  const earliestDeadline = queue.reduce((min, p) => Math.min(min, p.deadlineTimeMs), Infinity);
  const ageLimit = queue.reduce((min, p) => Math.min(min, remainingWait(p)), Infinity);
  const feeEstimate = estimateFee(fee.effectiveGasPriceWei, view.feeHistory, nowMs, cfg.fee);
  const predictedFee = cfg.feeAware ? feeEstimate.predicted : fee.effectiveGasPriceWei;
  const rate = cfg.arrivalAdaptive
    ? arrivalRate(view.observedArrivals ?? [], nowMs, anchor.payer, cfg.arrival) : 0;

  const quote = cost.quote("individual", [anchor], fee);
  let best: Candidate = { route: "individual", requests: [anchor], individualCostWei: quote.executionFeeWei, quote };
  let comparison = tryBatch(cost, [anchor], fee);
  for (let n = 1; n <= eligible.length; n++) {
    const batch = n === 1 ? comparison : tryBatch(cost, eligible.slice(0, n), fee);
    if (batch.quote.executionFeeWei >= batch.individualCostWei) continue;
    const tie = comparePrice(batch, best);
    if (tie < 0 || (tie === 0 && best.route === "atomic_batch" && n > best.requests.length)) best = comparison = batch;
  }

  let forced: Reason | null = null;
  if (cfg.deadlineAware && slack(anchor) <= 0) forced = "DEADLINE_URGENT";
  else if (remainingWait(anchor) <= 0) forced = "MAX_WAIT_REACHED";
  else if (view.inputClosed) forced = "INPUT_CLOSED";
  const waitMs = forced ? 0 : Math.min(cfg.lookaheadMs, ageLimit,
    cfg.deadlineAware ? minimumSlack : Infinity);
  const forecastFee: FeePoint = { timeMs: nowMs, effectiveGasPriceWei: predictedFee };
  let wait: { reason: Reason; candidate: Candidate; added: number } | null = null;
  const improves = (candidate: Candidate) => {
    const current = best.quote.executionFeeWei * BigInt(candidate.requests.length);
    const future = candidate.quote.executionFeeWei * BigInt(best.requests.length);
    return future < current && (current - future) * 10_000n >= current * BigInt(cfg.minSavingsBps);
  };
  if (waitMs > 0) {
    if (cfg.feeAware && predictedFee < fee.effectiveGasPriceWei) {
      const future = best.route === "individual"
        ? { ...best, quote: cost.quote("individual", best.requests, forecastFee) }
        : tryBatch(cost, best.requests, forecastFee);
      if (improves(future)) wait = { reason: "WAIT_FOR_BETTER_FEE", candidate: future, added: 0 };
    }
    const extra = Math.min(cfg.maxBatchSize - eligible.length, Math.floor(rate * waitMs));
    if (extra > 0) {
      const state = cfg.assumedRecipientState === "anchor" ? anchor.recipientState : cfg.assumedRecipientState;
      // Projection is used only to quote the hypothetical mix, never as queue input.
      const projection = [...eligible, ...Array.from({ length: extra }, () => ({ ...anchor, recipientState: state }))];
      const future = tryBatch(cost, projection, forecastFee);
      if (improves(future) && (!wait || comparePrice(future, wait.candidate) < 0)) {
        wait = { reason: "WAIT_FOR_MORE_ARRIVALS", candidate: future, added: extra };
      }
    }
  }

  const reason: Reason = busy ? "EXECUTOR_BUSY" : forced ?? wait?.reason ??
    (best.route === "atomic_batch" ? "BATCH_COST_ADVANTAGE" : "INDIVIDUAL_COST_ADVANTAGE");
  const candidateIds = best.requests.map((p) => p.paymentId);
  const wakeAtMs = wait ? plusTime(nowMs, waitMs) : undefined;
  const decision: Decision = busy || wait
    ? { type: "wait", ...(wakeAtMs === undefined ? {} : { wakeAtMs }),
      ...(busy && !wait ? { capacityBlockedIds: candidateIds } : {}) }
    : { type: "dispatch", route: best.route, paymentIds: candidateIds };
  const benefit = wait ? {
    numeratorWei: best.quote.executionFeeWei * BigInt(wait.candidate.requests.length) -
      wait.candidate.quote.executionFeeWei * BigInt(best.requests.length),
    denominator: best.requests.length * wait.candidate.requests.length,
  } : null;
  return { decision, trace: {
    timeMs: nowMs, observedQueueLength: queue.length, availableSlots: executor.availableSlots,
    anchorPaymentId: anchor.paymentId, earliestDeadlineMs: earliestDeadline, minimumSlackMs: minimumSlack,
    currentFeeWei: fee.effectiveGasPriceWei, predictedFeeWei: predictedFee, feeEstimator: feeEstimate,
    estimatedArrivalRatePaymentsPerMs: rate, estimatedExecutionDelayMs: delay.delayMs,
    delayColdStart: delay.cold, delayObservations: delay.observations, estimatedCapacityDelayMs: capacityDelayMs,
    candidatePaymentIds: comparison.requests.map((p) => p.paymentId), candidateBatchSize: comparison.requests.length,
    estimatedIndividualCostWei: comparison.individualCostWei, estimatedBatchCostWei: comparison.quote.executionFeeWei,
    batchBenefitWei: comparison.individualCostWei - comparison.quote.executionFeeWei, batchGasSource: comparison.quote.gasSource,
    bestImmediateRoute: best.route, bestImmediatePaymentIds: candidateIds, bestImmediateCostWei: best.quote.executionFeeWei,
    estimatedWaitingBenefit: benefit, estimatedNewPayments: wait?.added ?? 0,
    projectedWaitCandidateSize: wait?.candidate.requests.length ?? null,
    projectedWaitCostWei: wait?.candidate.quote.executionFeeWei ?? null,
    waitingOpportunity: wait?.reason ?? null,
    selectedPaymentIds: decision.type === "dispatch" ? decision.paymentIds : [],
    capacityBlockedPaymentIds: decision.type === "wait" ? decision.capacityBlockedIds ?? [] : [],
    chosenAction: decision.type === "dispatch" ? decision.route : "wait", nextWakeAtMs: wakeAtMs ?? null, reason,
  } };
}

export type DcabTrace = NonNullable<ReturnType<typeof decisionFor>["trace"]>;

export function dcab(cfg: DcabConfig, cost: CostModel, onTrace?: (trace: DcabTrace) => void): Strategy {
  validateDcabConfig(cfg);
  const config = structuredClone(cfg);
  return {
    name: "dcab",
    observeArrivals: true,
    decide(view) {
      const { decision, trace } = decisionFor(view, config, cost);
      if (decision.type !== "wait" || !decision.capacityBlockedIds?.length || !trace) {
        return { ...decision, details: trace };
      }
      // Attribute capacity wait to every currently dispatchable group. This is a
      // shadow evaluation, without broadcasts, queue mutations, or trace entries.
      const blocked = new Set(decision.capacityBlockedIds);
      let wakeAtMs: number | undefined;
      while (blocked.size < view.queue.length) {
        const shadow = decisionFor({ ...view, queue: view.queue.filter((p) => !blocked.has(p.paymentId)) }, config, cost).decision;
        if (shadow.type !== "wait") throw new Error("Busy executor produced a dispatch");
        if (!shadow.capacityBlockedIds?.length) {
          wakeAtMs = shadow.wakeAtMs;
          break;
        }
        for (const id of shadow.capacityBlockedIds) blocked.add(id);
      }
      const ids = [...blocked];
      return { type: "wait", capacityBlockedIds: ids, wakeAtMs,
        details: { ...trace, capacityBlockedPaymentIds: ids, nextWakeAtMs: wakeAtMs ?? null } };
    },
    onDecision(decision) {
      if (decision.details) onTrace?.(decision.details as DcabTrace);
    },
  };
}

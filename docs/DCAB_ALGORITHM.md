# Step 7 · Deadline- and Cost-Aware Adaptive Batching

DCAB chooses individual payments, atomic batches, or finite waits online. It seeks lower modeled execution fee per payment subject to same-payer batching, executor capacity, batch size, and bounds on voluntary waiting. Deadline misses remain part of the evaluation. A deadline does not cancel a payment. DCAB is a heuristic with no general deadline-satisfaction or optimality guarantee.

## Online information and estimators

The policy receives the present queue and clock, the explicit input-close flag, current executor availability, and histories of arrived payments, published fees, and observed receipts. It cannot see the remaining workload, future fee updates, or outstanding transaction outcomes or receipt times. Each decision recomputes estimates from its observed history. There is no cross-run state or repeated incorporation of observations.

For the anchor payer, the arrival rate is an exponentially decayed count in payments/ms. With time constant `τ`, rate `λ`, gap `Δt`, and `k` arrivals at the new timestamp, the update is `λ ← λ exp(−Δt/τ) + k/τ`. At decision time the rate decays across any idle interval since the latest arrival. The payer starts from the configured cold rate at its first observed timestamp. Simultaneous events each contribute `1/τ`.

The fee estimator uses the most recent published samples. It computes a sample-weighted EWMA `E` and historical nearest-rank quantile `Q`. With enough samples it predicts `floor((2 current + E + Q)/4)`, clamped to a configured proportional range around the current price. Cold start uses the current fee. Equal prices produce equal predictions. Historical samples represent publications, so irregular publication frequency can bias the estimate.

The delay estimator uses only actual simulator receipt observations available by the current event. It takes the configured nearest-rank quantile over recent observed submission-to-receipt durations, regardless of route, plus the delay margin. With too few receipts it uses the initial estimate plus margin. If all slots are full, slack also deducts one estimated service interval. This is a proxy for waiting for a slot. It can underestimate congestion across multiple service waves.

## Decision rule

Let `d_i` be the absolute deadline, `t` the decision time, `D` the estimated execution delay including its estimator margin, `Qcap` the capacity proxy and `M` the independent deadline safety margin. Slack is `S_i = d_i − t − D − Qcap − M`. The voluntary wait allowance is `W_i = maxWaitMs − (t − arrival_i)`.

1. Anchor on the oldest request whose max wait has expired, if any. Otherwise select the first request in EDF order. EDF ties use arrival time then normalized payment ID. Disabling deadline awareness uses arrival time then ID instead.
2. Enumerate the anchor individual path and atomic prefixes of the anchor's payer, with the anchor first and eligible peers in the same priority order. Enumerate at most 100 batch sizes.
3. For a prefix `P`, compute `I(P) = Σ_i G_individual(i) × currentFee`, `B(P) = G_batch(P) × currentFee`, and benefit `I(P) − B(P)`. Keep only batches with strictly positive benefit. Compare all runnable immediate candidates by fee per payment using BigInt cross multiplication. Unit-cost ties prefer individual, then larger batch among atomic candidates.
4. A nonpositive anchor slack, expired max wait, or closed input forbids voluntary waiting. When waiting is allowed, set `h = min(lookahead, min_i W_i, min_i S_i)`. With deadline awareness off, omit the slack term. Compare two candidate forecasts against the best immediate unit cost:
   - Quote the same immediate candidate at the predicted future price.
   - Quote the current same-payer prefix extended by `min(remaining batch capacity, floor(λ × h))` hypothetical arrivals, at the predicted fee. The new slots use the configured recipient state assumption. They never enter the queue. The forecast may be compared even if its total fee is higher, because the comparison uses wei per payment.
5. Choose the strongest forecast that strictly improves current unit cost by at least the configured threshold. Ties between wait reasons prefer waiting for fee. Otherwise use the best immediate candidate. Waiting reevaluates no later than `t + h`, with arrivals, fee publications, close or receipts able to wake the policy sooner.
6. With no free slot, return wait. If the policy would submit, mark that group as capacity-blocked and probe the remaining queue for other ready groups without changing real state. The next available slot comes from a receipt event. A policy timer may still expire while blocked. Max wait limits policy delay with capacity available. During congestion it cannot compel an on-chain submission.

```text
on event:
  if queue empty: wait for an external event
  estimate rate, fee and delay from observed prefixes
  select urgency anchor and legal same-payer prefixes
  now = cheapest eligible unit-cost dispatch
  if neither deadline, maxWait nor close forces dispatch:
      wait = cheapest improving bounded forecast, if any
  if executor full:
      mark dispatch-ready groups as blocked and wait for next event/timer
  else if wait exists:
      wait until timer or earlier observable event
  else:
      dispatch now
```

The log carries the actual action and IDs, the candidate batch and same-set individual comparison, the unit-price wait benefit as an exact rational, and forecast statistics. On wait rows, `selectedPaymentIds` is empty. Projected costs are kept separate from actual simulated transactions.

## Default parameters

| Parameter | Default | Unit and purpose |
|---|---:|---|
| `maxBatchSize` | 100 | Payments per batch, capped by contract |
| `maxWaitMs` | 24 | ms, hard policy-release trigger |
| `lookaheadMs` | 6 | ms, maximum voluntary decision interval |
| `deadlineSafetyMs` | 2 | ms, additional slack deduction |
| `minSavingsBps` | 500 | Basis points of immediate unit fee |
| `assumedRecipientState` | anchor | Reuse anchor state for projected new slots |
| `arrival.timeConstantMs` | 12 | ms, arrival decay |
| `arrival.coldPaymentsPerMs` | 0.025 | Payments/ms, prior rate |
| `fee.historySize / minSamples` | 24 / 2 | Published fee observations |
| `fee.ewmaWeightBps / quantileBps` | 2500 / 2500 | Basis points, weight and historical quantile |
| `fee.maxPredictionMoveBps` | 2500 | Basis points, prediction clamp |
| `delay.historySize / minSamples` | 24 / 3 | Observed receipts |
| `delay.initialMs / marginMs` | 7 / 1 | ms, cold estimate and buffer |
| `delay.quantileBps` | 9500 | Basis points, observed-delay quantile |
| `deadlineAware / feeAware / arrivalAdaptive` | true / true / true | Independent ablation flags |

The deadline ablation removes EDF/slack from decision-making but keeps deadline metrics. The fee ablation uses current fee for all quotes and removes fee-only waiting. The arrival ablation sets the projected arrival count to zero. All variants retain capacity, max wait, same-payer and close constraints. No parameter search or large ablation sweep was run.

Sorting the queue is `O(Q log Q)`. With the existing cost interface, quoting all prefixes is `O(B²)` because each quote scans its prefix and individual comparisons are recomputed, where `B ≤ 100`. Estimator replay and bounded-window quantiles take `O(A + F + R + f log f + r log r)` for observed arrival, fee and receipt history lengths `A/F/R` and configured fee and receipt windows `f/r`. A busy event can repeat the evaluation for up to `Q` shadow groups. These costs avoid enumerating subsets; history replay and shadow evaluations can be optimized if larger runs warrant it.

## Deterministic behavior checks

All strategies in each fixture share the same workload, fee trace, execution parameters and per-payment keyed random draws. A batch uses the maximum of constituent delay draws and fails if any constituent fails. Therefore payment-level stochastic conditions are shared, while actual transaction delays and correlated batch outcomes need not match across policies.

| Fixture | Strategy | Tx | Fee (wei) | Mean batch | Mean queue (ms) | Mean E2E (ms) | P95 E2E (ms) | Miss rate |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| A · dense, constant fee | Immediate | 12 | 2,025,360 | 1.00 | 11.00 | 16.42 | 28 | 0% |
| A | Fixed-size | 6 | 1,634,544 | 2.00 | 4.17 | 10.67 | 16 | 0% |
| A | Fixed-window | 1 | 1,247,640 | 12.00 | 7.50 | 14.50 | 17 | 0% |
| A | DCAB | 2 | 1,325,024 | 6.00 | 9.67 | 16.67 | 20 | 0% |
| B · sparse, strict deadline | Immediate | 4 | 652,320 | 1.00 | 0.00 | 5.25 | 7 | 75% |
| B | Fixed-size | 4 | 676,904 | 1.00 | 5.75 | 11.00 | 13 | 100% |
| B | Fixed-window | 4 | 676,904 | 1.00 | 6.00 | 11.25 | 16 | 100% |
| B | DCAB | 4 | 652,320 | 1.00 | 0.00 | 5.25 | 7 | 75% |
| C · volatile, loose deadline | Immediate | 6 | 3,870,540 | 1.00 | 0.00 | 5.50 | 7 | 0% |
| C | Fixed-size | 4 | 3,206,148 | 1.50 | 3.17 | 9.17 | 13 | 0% |
| C | Fixed-window | 4 | 3,206,148 | 1.50 | 6.00 | 12.00 | 16 | 0% |
| C | DCAB | 2 | 630,970 | 3.00 | 10.33 | 17.33 | 27 | 0% |
| D · capacity 1, mixed deadlines | Immediate | 9 | 1,519,020 | 1.00 | 30.33 | 38.78 | 66 | 88.89% |
| D | Fixed-size | 5 | 1,264,622 | 1.80 | 12.89 | 22.22 | 37 | 55.56% |
| D | Fixed-window | 2 | 1,032,482 | 4.50 | 7.44 | 17.44 | 20 | 44.44% |
| D | DCAB | 2 | 1,032,458 | 4.50 | 4.11 | 14.11 | 19 | 44.44% |

At B/0 ms, DCAB used individual execution at 145,980 wei versus 152,126 wei for a one-payment batch, with slack −6 ms. At A/11 ms, it submitted IDs 1–10 in one batch at 1,029,800 wei versus 1,665,000 wei as separate payments. At C/5 ms, the 9 wei/gas price was projected at 7 wei/gas with 30 ms minimum slack. The one-payment quote fell from 656,910 to 510,930 wei, and DCAB armed an 11 ms wake-up. A new request at 6 ms caused earlier reevaluation.

The four fixtures exercise policy behavior rather than estimate performance on a broader population. Fixed-window had lower cost than DCAB in A. The favorable cost result in C coincided with increased receipt latency. The gas profile comes from local measurements, fee traces and delays are synthetic, and mixed recipient gas is approximate. Step 5.4 Full Benchmark data were neither read nor used for calibration. Public L2 fees and finality are outside this model.

## Independent reproduction

```sh
node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
node --test scheduler-tests/*.test.ts
node experiments/run_scheduler_dcab.ts
shasum -a 256 results/scheduler-dcab/*.json results/scheduler-baseline/*.json
```

The runner writes only to `results/scheduler-dcab/`. `fixtures.json` includes raw payments, transactions and decision traces. `summary.json` contains metrics and configuration. Regression tests reconstruct the accepted Baseline outputs in memory and compare the bytes with the originals.

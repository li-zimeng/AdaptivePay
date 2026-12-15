# Steps 7.1 and 8.1 · DCAB audit and scheduler evaluation

## Correctness audit

An aged request from one payer could take the only slot ahead of a different payer's slack-urgent request. The reproduction uses one slot, 8 ms receipts, and an 8 ms maximum policy wait. When the first transaction freed the slot at 8 ms, the previous policy selected the aged request with deadline 100 ms, pushing the urgent request with deadline 17 ms to a 24 ms receipt. The regression failed before the repair. Audited DCAB serves the urgent request first, observes its receipt at 16 ms, and then serves the aged request. Among urgent requests it uses EDF with deterministic arrival and ID ties. Among nonurgent expired-maxWait requests it uses oldest arrival first. Under indefinite overload the release trigger cannot guarantee a finite starvation bound. See the [counterexample](../results/scheduler-dcab-audited/counterexample.json).

The review confirmed matched BigInt unit-cost comparisons, same-payer prefixes, legal batch limits, hypothetical arrivals kept outside the real queue, and no future information in fee and delay estimates. A larger projected batch can have a higher total fee and a lower per-payment fee. This heuristic can induce waiting for a current request that would benefit from earlier service. Slack and maxWait bound voluntary waits with capacity available. Zero gas price gives zero possible strict unit-cost improvement. The engine counts failures and deadline misses over all arrivals, and the evaluation rejects stranded runs.

At equal timestamps the existing order remains fee publication, receipt observation, arrival, close, then policy. Closure is a common observable event when emitted. The 60-second grace after the final arrival reduces effects from forced final flushing. Step 6 and original Step 7 files were hash-checked and preserved. Revised fixtures are under the audited directory.

## Questions and configuration freeze

RQ1 compares modeled execution fee against deadline reliability. RQ2 varies arrival, fee, deadline and capacity conditions. RQ3 removes one DCAB component at a time. RQ4 studies parameter sensitivity and cost–latency trade-offs. E5/RQ5 awaits public Full Benchmark acceptance.

The failing audit test and repair preceded the configuration freeze and the validated 156-run smoke matrix. The frozen [configuration](../experiments/scheduler-evaluation.config.json) has SHA-256 **1dbbb9f2c15994b4fa0cbba3ee19394b0029fe805c82fe47c2db77596627122a**. The [full manifest](../results/scheduler-evaluation/full/manifest.json) fingerprints scheduler source, generator, runner, storage, gas profile, configuration and Node.js. The formal algorithm version is **dcab-audit-v1**. All timestamps use integer milliseconds.

| Item | Predeclared specification |
|---|---|
| Core arrivals | Exponential interarrival gaps at 0.1, 1, and 5 payments/s |
| Core deadlines | 5, 30 and 120 seconds after arrival |
| Workload | 500 requests, 10 mUSDC each, one payer and 50% Bernoulli fresh by default, unique synthetic recipients |
| Core fees | Constant, periodic, and spikes. Base 2 gwei/gas. Nonconstant updates every 5 seconds |
| Executor | 4 slots by default, evaluate 1/2/4/8 |
| Synthetic service | Approximate 2 s median and 5.32 s P95 before truncation and size surcharge |
| DCAB | maxWait 15 s, lookahead 3 s, safety 1 s, arrival time constant 30 s, savings threshold 5% |
| Reference baselines | Fixed-size 5 with 15 s maxWait, Fixed-window 5 s |
| Seeds | Evaluation 1–20, calibration 101–105, OFAT 1–10 |

The generator transforms hashed uniform draws to exponential gaps and rounds accumulated event time. Short-gap burst variants shorten every fourth gap and lengthen the other three to preserve the four-gap expected mean. Mixed deadlines choose from the three durations using a separate keyed stream. Recipients are distinct within each input, so initial recipient state is consistent without tracking prior payments to the same address.

Periodic prices cycle through eight values from 0.5× to 2× base. Spike traces have two 5× publications per 60-second block with seed-keyed start. The last published fee remains effective after the trace ends. Files retain the actual fee trace and statistics. All strategies receive the same workload and fee publications for each paired seed.

One service delay is generated per 5-second epoch from a shifted exponential with 1,000 ms shift, 1,443 ms scale, and 10,000 ms cap before a 5 ms surcharge per batch constituent beyond the first. The exogenous epoch condition is shared for the same seed and time. Different transaction times and batch sizes can experience different delays. Policies see service outcomes only upon receipt. Formal experiments use zero injected failures to isolate deadline and queue effects; regression tests cover failed payments separately.

## Calibration and phases

Calibration uses 12 fixed-size configurations and 4 fixed windows on four workloads with five independent seeds each. Within each family, minimize cost among configurations meeting a 10% miss threshold. If none meet it, minimize miss rate first and cost second. This selects one configuration per family globally. DCAB was kept at its predeclared parameters.

| Phase | Actual runs | Retained payment records |
|---|---:|---:|
| Calibration | 320 | Run statistics for 160,000 payment evaluations |
| E1 core | 2,160 | 1,080,000 |
| E1 tuned comparators | 1,080 | 540,000 |
| E2 OFAT and interaction | 720 | 360,000 |
| E3 single-component ablations | 320 | 160,000 |
| E4 parameter sensitivity | 180 | 90,000 |
| **Total** | **4,780** | **2,230,000** |

Fixed-size selected target 20 and maxWait 5 s as a fallback at **23.53%** calibration misses. No fixed-size candidate met the threshold. Fixed-window selected 2 s at **9.35%**. All candidates are in [calibration.json](../results/scheduler-evaluation/full/calibration.json). E2 has 18 conditions with 10 seeds. E3 has four conditions with 20 seeds and independent deadline, fee and arrival flags. E4 has 18 one-factor settings with 10 seeds.

## Statistical methods

Reliability denominators include all requests. A successful receipt can still miss the deadline. The analysis keeps queue, capacity wait, simulated receipt delay and end-to-end latency distinct. Run-level P95 is nearest rank among observed payment latencies. Reported mean P95 averages those run-level values across seeds, and pooled P95 is omitted. The cost model preserves raw integer Wei. Summaries use gwei per arrival or per successful payment under the local gas profile. Costs omit L2 data and operator fees. Decision reason and action frequencies and estimator means are available by run, and a trace is recorded for one E3 run.

Scenario-level mean, sample SD, median, P95 and 95% bootstrap intervals treat each seed as one unit. Intervals use 1,000 deterministic percentile resamples. E1 macro averages give scenarios equal weight within each seed, then jointly resample seed units. Paired comparisons use the same scenario and seed and compute differences and relative savings before the macro average. Relative savings can differ from a ratio of macro mean costs. The intervals are descriptive; no multiple-comparison significance claim is made.

## Results

| E1 method | Mean gwei per arrival | Deadline miss | Mean run-level P95 latency |
|---|---:|---:|---:|
| Immediate | 202,990 | 24.12% | 51.75 s |
| Fixed-size | 142,261 | 15.03% | 11.61 s |
| Fixed-window | 150,729 | 15.92% | 8.57 s |
| DCAB | 143,190 | 2.98% | 10.23 s |
| Fixed-size tuned | 144,571 | 19.21% | 8.96 s |
| Fixed-window tuned | 163,363 | 4.67% | 6.57 s |

DCAB saved **27.13%** of modeled cost versus Immediate in the paired comparison, 95% interval **26.37%–27.84%**. The paired deadline miss difference was **−21.15 percentage points**. Against tuned Fixed-window, DCAB saved **9.03%** paired cost and had higher mean P95. Against tuned Fixed-size, DCAB's average paired relative fee was **2.24% higher**, although its macro mean absolute fee was slightly lower. Representative Fixed-size gave the lowest macro fee of all six methods. See [paired comparison](../results/scheduler-evaluation/full/paired_comparison.csv).

E2 at 0.1 payments/s gave Fixed-size lower cost than DCAB with zero misses for both. At 5 payments/s, Immediate missed 78.40% while the batching strategies had zero misses in that OFAT condition. Under high-rate one-slot mixed deadlines, misses were 94.26% Immediate, 55.60% Fixed-size, 15.84% Fixed-window and 5.84% DCAB. In the one-slot reference condition with moderate deadlines all three batching strategies had zero misses. With five payers Fixed-size cost less than DCAB.

E3 congestion misses increased from 7.0% to 21.2% without deadline awareness. In volatile/loose, removing fee awareness increased cost from 126,432 to 178,245 gwei/request without affecting misses. Dense/constant removal of arrival adaptation increased cost from 99,623 to 119,993 and reduced P95 latency from 10.76 to 6.59 s. Without arrival adaptation the busy/mixed case was slightly cheaper and missed slightly more. See [paired ablations](../results/scheduler-evaluation/full/ablation_paired.csv).

E4 maxWait from 5 to 30 s reduced cost from 121,442 to 94,763 gwei/request and increased mean run-level P95 from 8.19 to 21.75 s. The 60 s setting matched 30 s in the reference scenario. Safety margin settings had identical outcomes here. This does not establish insensitivity under tight deadlines. The default 15 s remains the primary E1 configuration. See [sensitivity summary](../results/scheduler-evaluation/full/sensitivity_summary.csv).

## Reproduction and persisted files

    node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
    node --test scheduler-tests/*.test.ts
    python3 -m unittest discover -s experiments/scheduler-evaluation -p 'test_*.py'
    node experiments/run_scheduler_evaluation.ts smoke
    python3 experiments/scheduler-evaluation/analyze.py results/scheduler-evaluation/smoke
    node experiments/run_scheduler_evaluation.ts full
    python3 experiments/scheduler-evaluation/analyze.py results/scheduler-evaluation/full

Each mode uses a lock and atomic publication of checkpoints. Resume with the same fingerprint to reuse completed run keys. If interrupted unexpectedly, remove only that evaluation mode's lock after confirming its process has exited. Do not touch the public benchmark lock. Independently regenerated smoke files matched byte for byte.

The manifest defines compact raw payment and transaction columns. Shared compressed inputs are keyed by input hash. The outputs include frozen manifest and config, workload metadata, calibration grid, summary and paired CSVs, raw compressed data and 10 full figures produced as SVG and 2× PNG via system Cairo. See [results directory](../results/scheduler-evaluation/README.md).

## Limitations and E5

The formal workload model is synthetic. It uses a simple shared exogenous service condition, no formal injected failures, rounded exponential gaps and approximate mixed-recipient gas. Tests cover failure handling separately. Confidence intervals quantify seed variability under this model and do not validate prediction accuracy, testnet economics or mainnet outcomes. The audit does not establish an optimal policy or general deadline guarantees.

The future [calibration contract](../experiments/scheduler-evaluation/calibration-contract.ts) requires an accepted dataset hash and provenance and separates nullable observed fee components from estimates. E5 is **pending Full Benchmark acceptance**. No public RPC or active Full Benchmark file was accessed.

# Step 6 — Payment queue and baseline scheduling

This module runs off-chain discrete-event simulations. It uses a local gas measurement profile with synthetic fees and execution outcomes. It has no Hardhat runtime, RPC connection, deployment access, or dependency on the public benchmark. DCAB can be added as another implementation of the shared strategy interface.

## Request and queue

A request contains a nonzero bytes32-shaped ID, nonzero 20-byte hex payer and recipient addresses, positive bigint amount in token base units, integer arrival time and absolute deadline in milliseconds, and a fresh or existing recipient state. Address checks validate hexadecimal form and length. Accepted addresses and IDs are normalized to lowercase. Deadline and arrival use a common simulation-clock origin, which is zero in the provided fixtures.

The queue admits only arrived requests and rejects duplicate normalized IDs across its lifetime. FIFO orders by arrival time and input order for ties. EDF orders by deadline, arrival time and then input order. Submission atomically removes selected IDs from the queue and adds lifecycle history. A receipt can be applied once. The engine drains all queued and submitted payments after input closes and raises an error if a strategy strands work.

Each payment keeps states for queued, submitted, receipt observed and completed or failed. An overdue unresolved payment has a `deadline_exceeded` lifecycle milestone at deadline plus one millisecond. It remains eligible. A receipt at the exact deadline is on time. The overall deadline miss counts every failure and every late successful receipt, with all arrivals as denominator. Submission and observed-receipt lateness have separate counts. A failure observed on time still counts as an overall deadline miss.

## Strategies

- **Immediate** selects one FIFO request for IndividualPayment whenever the executor can take it.
- **Fixed-size** selects up to the target size for the FIFO head's payer. It releases the group when the target is reached, the head reaches `maxWaitMs`, or input closes. The target is at most `maxBatchSize`, which is at most 100. A singleton uses the atomic batch path. A different payer can wait behind the FIFO head.
- **Fixed-window** uses half-open windows `[origin + kW, origin + (k+1)W)`. A request exactly at a boundary joins the next window. Pending cohorts are released at their boundary, split in FIFO order by payer and size limit, and remain separate under executor backlog. An explicit close immediately releases all remaining cohorts, including requests arriving at the close timestamp. Empty windows create no transactions.

Both batching policies group by payer because a single on-chain sender pays the entire batch. They use fixed parameters, independent of deadline, fee and arrival estimates.

## Discrete events and observations

At each timestamp, the engine publishes fee updates, observes due receipts in submission order, enqueues arrivals in input order, processes input close, then reevaluates policy timers and dispatch. It jumps directly to the next arrival, fee update, receipt, close or requested wake time. Dispatch occupies one executor slot until the simulated receipt is observed. It uses the fee effective at submission.

A strategy receives only the current time, arrived queue, published fee history, observed receipt history, explicit close flag and current executor capacity. It returns an individual dispatch, atomic dispatch or wait with an optional future wake time. The interface expects a pure decision. It supplies neither future execution outcomes nor future release timestamps. During a full executor interval, the engine probes policy-eligible groups against a temporary queue. Time those groups spend unable to submit is attributed to capacity wait. The remaining time before submission is attributed to policy wait, including FIFO constraints. For each submitted payment the two parts sum to queue delay.

A seeded hash of payment ID supplies synthetic delay and error draws consistently across strategies. Batch receipt delay is the maximum constituent draw, and any constituent failure fails the entire atomic batch. Failure is charged the same modeled execution gas as success because the local profile contains successful paths only. Receipt delay is measured from simulated submission to simulated observation, and end-to-end delay from arrival to observation. The model includes neither chain finality nor transaction retries.

## Costs and outputs

The unchanged `data/gas-profiles/local-gas-profile.json` supplies measured homogeneous gas lookup values for 1–100 payments. Unmeasured homogeneous sizes use piecewise linear interpolation rounded up. A mixed batch uses a payment-count-weighted blend of the two homogeneous estimates at the same batch size, rounded up, and is labeled `mixed_state_approximation`. Each transaction records the gas provenance separately from the modeled fee. Wei and token amounts serialize as decimal strings. The model computes gas times effective gas price. The extensible L1 data and operator fee fields are unavailable in this stage and remain null.

`results/scheduler-baseline/manual.json` and `synthetic.json` contain configuration, input, local profile SHA-256, every payment and simulated transaction record, and scenario summaries. Per-payment cost ratios preserve exact numerator and denominator. Waiting and latency statistics count observations of the corresponding event, including failed receipts, and report sample counts. P95 uses nearest rank. Empty denominators produce null. No outputs represent a public blockchain experiment.

## Hand-checked fixture

A, B and C arrive at 0, 3 and 10 ms. Their deadlines are 7, 11 and 14 ms. Input closes at 14 ms. The simulated gas price changes from 2 to 5 wei/gas at 10 ms. Receipt delay is 2 ms with two available slots. The fixed-size target is 2 with 6 ms maximum wait. The fixed window is 10 ms starting at zero.

| Strategy | Transactions and dispatch times | Queue waits A/B/C (ms) | Gas | Modeled fee (wei) | Deadline misses |
|---|---|---|---:|---:|---:|
| Immediate | A@0, B@3, C@10 | 0 / 0 / 0 | 270,270 | 810,810 | 0 |
| Fixed-size | AB@3, C@14 | 3 / 0 / 4 | 240,775 | 761,039 | 1 |
| Fixed-window | AB@10, C@14 | 10 / 7 / 4 | 240,775 | 1,203,875 | 3 |

All three strategies succeed on every request in this fixture. Fixed-window saves execution gas compared with Immediate, but its submissions use the higher synthetic fee and it misses all three receipt deadlines.

## Independent verification

From the project root using Node.js 26:

```sh
node node_modules/typescript/bin/tsc -p tsconfig.scheduler.json
node --test scheduler-tests/*.test.ts
node experiments/run_scheduler_baseline.ts
```

The standalone TypeScript configuration, Node.js test directory and result directory are separate from Hardhat and the public benchmark.

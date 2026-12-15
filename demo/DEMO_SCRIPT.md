# AdaptivePay demo script

Suggested recording length is five to seven minutes. Expand the on-screen pauses as needed.

## 0:00–0:50 — The problem

“Hi, we're Ming Kiu Ng and Zimeng Li. AdaptivePay asks a simple question: when should a payment service send now, send a batch, or wait? Sending each payment separately pays transaction overhead every time. A batch can share that overhead, but collecting a batch takes time. That matters when some transfers are due much sooner than others.”

## 0:50–1:35 — How DCAB works

“DCAB uses the queue, payment deadlines, the current fee estimate, recent arrivals, and observed service delays. It compares an individual dispatch with batches from the same payer. It can wait briefly if the expected saving warrants it and there is enough time. A congested executor changes which dispatches can actually fit. The simulator compares DCAB with immediate, fixed-size and fixed-window strategies using shared inputs.”

“Here are the two paths in the architecture. Off-chain scheduling runs in the simulator. An independent runner exercised the contracts locally and on two public testnets.”

## 1:35–2:35 — Contracts and public evidence

“The IndividualPayment contract executes one approved transfer. AtomicBatchPayment handles multiple transfers from one payer in a single transaction. If one transfer reverts, the whole batch reverts. Here are the public deployment records and archived transaction links.”

“Across both testnets we completed 96 experiment groups. The 576 receipts include setup transactions and payment transactions. The payment transactions delivered 432 logical payments. I’ll expand an archived atomic batch and open its transaction in the explorer. We’re replaying evidence already collected.”

## 2:35–4:00 — Live simulation

“I’ll open Live Simulation, select the High-frequency payments preset and keep seed seven. The four policies get the same 48 arrivals. In this run, Immediate submits 48 transactions, while DCAB submits eight and Fixed-window submits three. All 48 payments meet their deadlines under each policy. Fixed-window has the lowest modeled fee for this run. The result depends on the workload.”

“On the DCAB timeline, some decisions wait and others dispatch an atomic batch. The queue and capacity entries show what the policy could see at that point. Running the same preset and seed again reproduces the decisions.”

## 4:00–5:40 — Results

“In Benchmarks, batching saves gas starting at two payments. Base Sepolia used less gas than Ethereum Sepolia, but the sampled effective gas price was higher. As a result, Base paid about 1.99 times as much execution fee across the matched payment workload. We have Base's execution and L1 data fee fields, and its operator fee is unavailable.”

“In Experiments, the formal E1 comparison shows a 27.13 percent paired mean reduction in modeled execution fee versus Immediate. The average deadline miss rate goes from 24.12 to 2.98 percent. The E5 experiment uses Base gas and observed receipt delays in a separate simulation. The modeled fee savings range from nearly zero to about 55 percent depending on the scenario. Some fixed strategies remain cheaper or faster.”

## 5:40–6:10 — Closing

“AdaptivePay illustrates how network conditions and payment deadlines change what a good batch looks like. The contracts and archived receipts establish measured execution behavior. The shared-input simulations show where the scheduling policy helps and where simpler policies can win. The paper, experiment artifacts and dashboard make those comparisons reproducible.”

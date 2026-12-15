# Recording guide

From the release root, run `npm ci` if dependencies are absent, then start the dashboard:

```sh
node frontend/server.ts
```

Open http://127.0.0.1:4317. Prepare the [paper](../paper/AdaptivePay_Final.pdf) and [architecture](../paper/figures/architecture.pdf) in another tab or window. Use the [script](DEMO_SCRIPT.md) as speaking notes. Five to seven minutes is a suggested length.

| Segment | Screens and actions | Expected evidence |
| --- | --- | --- |
| Opening | Show Overview and the paper title. Open the architecture figure. | Point to the separate simulation and contract measurement paths. |
| Contracts | Open **Benchmarks**, scroll to public testnet evidence, and expand **Full Benchmark transaction links**. Choose any link labeled `payment-batch` and optionally open a deployment address. | 48 groups and 288 receipts per chain. Explorer navigation shows an existing transaction. |
| Replay | Open **Live Simulation**, select **High-frequency payments**, and click **Run simulation**. | 48 requests; 5 arrivals/s; 30 s deadlines; constant fee; 4 in-flight slots; 50% fresh; 1 payer; seed 7; mixed deadlines off. |
| Decision trace | Scroll to the DCAB decision timeline, then run the same preset once more. | Immediate, Fixed-size, Fixed-window and DCAB submit 48, 10, 3 and 8 transactions, respectively. All meet 48/48 deadlines in this replay. The DCAB trace includes wait and atomic batch decisions, 59 total. |
| Measured results | Open **Benchmarks**, expand gas, fee coverage and receipt observation sections. Show the E5 table beneath the testnet panels. | Gas is lower on Base for the sampled workload while aggregate payment execution fee is 1.99×. Operator fee and exact total show unavailable. E5 savings versus Immediate are about 34.93% dense and 54.82% volatile-loose. |
| Formal results | Open **Experiments**, show the strategy summary and the cost and deadline figures. Close with the paper. | 27.13% paired mean modeled execution fee reduction, and deadline misses 24.12% to 2.98% against Immediate. |

Explorer links are optional and require network access. For a fully offline recording, show the saved transaction links and benchmark projections. Existing records and the simulator cover the demo without invoking deployment or benchmark transactions. Keep environment files and terminal credentials off screen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadDashboard } from "./data.ts";
import { runSimulation, stringify } from "./simulation.ts";
import { dashboardHandler } from "./server.ts";

const config = { payments: 24, arrivalRate: 3, deadlineSeconds: 30, capacity: 2, freshPercent: 50,
  payers: 2, seed: 5, mixed: false, fee: "spike" };

test("Dashboard projection uses accepted counts, units, and allowlisted public receipts", () => {
  const data = loadDashboard();
  assert.equal(data.evaluation.rows.length, 162);
  assert.equal(data.evaluation.paymentRecords, 2_230_000);
  assert.equal(data.provenance.version, "dcab-audit-v1");
  assert.equal(data.local.runs, 126);
  assert.deepEqual(data.local.breakEven, { fresh: 2, existing: 2 });
  assert.deepEqual(data.chains.map((chain) => chain.pilot.length), [9, 9]);
  assert.deepEqual(data.chains.map((chain)=>[chain.full.totals.experiments, chain.full.transactions.length,
    chain.full.totals.successful]), [[48,288,216],[48,288,216]]);
  assert.equal(data.chains[1].full.totals.coverage.total_fee_wei,0);
  assert.equal(data.provenance.scope.full.accepted,true);
  assert.equal(data.calibration.runs,320);
  assert.equal(Object.keys(data.provenance.sourcesSha256).filter((path) => path.includes("adaptivepay-full")).length, 0);
  assert.doesNotMatch(stringify(data), /PRIVATE_KEY|rpc_url|raw_rpc_fee_fields/iu);
});

test("Live Simulation uses shared inputs and returns actual deterministic decision traces", () => {
  const report = runSimulation(config);
  assert.equal(stringify(report), stringify(runSimulation(config)));
  assert.notEqual(report.inputHash, runSimulation({ ...config, seed: config.seed + 1 }).inputHash);
  assert.equal(report.runs.length, 4);
  const requests = report.runs[0].payments.map((p) => p.request);
  for (const r of report.runs) assert.deepEqual(r.payments.map((p) => p.request), requests);
  assert.deepEqual(report.decisions.filter((d) => d.chosenAction !== "wait").map((d) =>
    [d.timeMs, d.chosenAction, d.selectedPaymentIds]), report.runs[3].transactions.map((t) =>
    [t.submittedAtMs, t.route, t.paymentIds]));
  assert.equal(runSimulation({ ...config, payments: 0 }).decisions.length, 0);
  assert.throws(() => runSimulation({ ...config, payments: 121 }), /payments/);
  assert.throws(() => runSimulation({ ...config, fee: "public" }), /Choose/);
});

test("HTTP handler serves only dashboard resources and fails closed on arbitrary paths", async () => {
  const handler = dashboardHandler();
  async function request(path: string) {
    let status = 0;
    const response = { setHeader() {}, writeHead(code: number) { status = code; return response; }, end() {} };
    await handler({ url: path, method: "GET" } as Parameters<typeof handler>[0], response as unknown as Parameters<typeof handler>[1]);
    return status;
  }
  for (const path of ["/", "/app.js", "/styles.css", "/api/dashboard", "/figures/ablation.svg"]) assert.equal(await request(path), 200);
  for (const path of ["/../.env", "/package.json", "/deployments/sepolia.json",
    "/results/testnet-benchmark/adaptivepay-full-001/sepolia/journal.json", "/figures/../../.env"]) assert.equal(await request(path), 404);
});

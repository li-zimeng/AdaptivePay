import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
const full = "results/scheduler-evaluation/full";
const pilot = "results/testnet-benchmark/adaptivepay-benchmark-001";
const hashes: Record<string, string> = {};
function read(path: string) {
  const bytes = readFileSync(root + path);
  hashes[path] = createHash("sha256").update(bytes).digest("hex");
  return bytes.toString("utf8");
}
function json(path: string) { return JSON.parse(read(path)); }
function csv(path: string) {
  const [header, ...lines] = read(path).trim().split(/\r?\n/);
  const fields = header.split(",");
  return lines.map((line) => Object.fromEntries(line.split(",").map((value, i) => [fields[i], value])));
}

export const figureNames = {
  "four-strategy-cost": "Four-strategy cost", "deadline-miss-rate": "Deadline miss rate",
  "cost-latency-pareto": "Cost–latency trade-off", "arrival-rate": "Arrival-rate sensitivity",
  "fee-volatility": "Fee-volatility sensitivity", "deadline": "Deadline sensitivity",
  "executor-capacity": "Executor capacity", ablation: "Component ablation",
  "parameter-sensitivity": "Parameter sensitivity", "decision-timeline": "DCAB decision timeline",
};
export const figures = new Map(Object.keys(figureNames).map((key) =>
  [`/figures/${key}.svg`, read(`${full}/figures/${key}.svg`)]));

const deploymentSources = [
  { file: "sepolia", name: "Ethereum Sepolia", chainId: 11155111, host: "sepolia.etherscan.io", smoke: "sepolia-sepolia-smoke-001" },
  { file: "base-sepolia", name: "Base Sepolia", chainId: 84532, host: "sepolia.basescan.org", smoke: "base-sepolia-base-smoke-001" },
];
function publicTx(host: string, hash: unknown, label: string) {
  if (typeof hash !== "string" || !/^0x[\da-f]{64}$/i.test(hash)) throw new Error("Invalid public transaction hash");
  return { label, hash, url: `https://${host}/tx/${hash}` };
}
export function loadDashboard() {
  const a = json(`${full}/analysis.json`);
  const m = json(`${full}/manifest.json`);
  if (m.state !== "complete" || m.version !== "dcab-audit-v1" || m.fingerprint !== a.fingerprint) throw new Error("Unrecognized evaluation");
  const local = json("results/local-gas/metadata.json");
  const profile = json("data/gas-profiles/local-gas-profile.json");
  const accepted = json("results/testnet-analysis/acceptance.json");
  const measured = json("results/testnet-analysis/analysis.json");
  const calibrated = json("results/scheduler-calibration/analysis.json");
  if (accepted.status !== "accepted_offline" || measured.dataset_sha256 !== accepted.dataset_sha256 ||
      calibrated.datasetSha256 !== accepted.dataset_sha256) throw new Error("Unrecognized testnet analysis");
  const chains = deploymentSources.map(({ file, name, chainId, host, smoke: smokeName }) => {
    const d = json(`deployments/${file}.json`);
    const smoke = json(`deployments/smoke/${smokeName}.json`);
    const dir = `${pilot}/${file}`;
    const md = json(`${dir}/metadata.json`);
    const journal = json(`${dir}/journal.json`);
    if (d.chain_id !== chainId || d.status !== "complete" || d.verification.status !== "verified" ||
        smoke.chain_id !== chainId || smoke.status !== "complete" || md.chain_id !== chainId ||
        md.config.name !== "pilot" || md.measurement_source !== "public_testnet_receipt" ||
        journal.experiments.length !== 4 || !journal.experiments.every((r: { status: string }) => r.status === "complete")) {
      throw new Error("Unexpected accepted testnet record");
    }
    const pilotTx = readdirSync(root + `${dir}/transactions`).filter((p) => /^fresh-[12]-1-(individual|atomic_batch)-\d+\.json$/.test(p))
      .sort().map((path) => {
        const row = json(`${dir}/transactions/${path}`);
        if (row.status !== "success" || row.chain_id !== chainId || !["setup", "payment"].includes(row.transaction_type)) throw new Error("Invalid pilot receipt");
        return { ...publicTx(host, row.transaction_hash, row.operation), type: row.transaction_type };
      });
    if (pilotTx.length !== 9 || new Set(pilotTx.map((tx) => tx.hash)).size !== 9) throw new Error("Unexpected pilot receipt count");
    const network = file === "sepolia" ? "sepolia" : "baseSepolia";
    const totals = accepted.networks[network];
    const transactions = (measured.transactions as { network: string; chain_id: number; transaction_hash: string;
      operation: string; transaction_type: string; experiment_id: string }[]).filter((row) => row.network === network);
    if (totals.chain_id !== chainId || totals.experiments !== 48 || transactions.length !== totals.receipts ||
        transactions.some(row => row.chain_id !== chainId) || new Set(transactions.map(row=>row.transaction_hash)).size !== totals.receipts)
      throw new Error("Invalid accepted full counts");
    return {
      name, chainId, fullStatus: "Accepted", full: { totals,
        gas: measured.groups.filter((r: {network: string}) => r.network === network),
        fees: measured.fees.filter((r: {network: string}) => r.network === network),
        latency: measured.latency.filter((r: {network: string}) => r.network === network),
        transactions: transactions.map(row => ({...publicTx(host,row.transaction_hash,`${row.experiment_id} · ${row.operation}`),type:row.transaction_type})),
      }, pilotRuns: journal.experiments.length,
      contracts: d.contracts.map((c: {name: string; address: string; step: { transaction_hash: string }}) => {
        if (!/^0x[\da-f]{40}$/i.test(c.address) || !["MockUSDC", "IndividualPayment", "AtomicBatchPayment"].includes(c.name)) throw new Error("Invalid deployment address");
        return { name: c.name, address: c.address, url: `https://${host}/address/${c.address}`,
          transaction: publicTx(host, c.step.transaction_hash, "Deployment") };
      }),
      smoke: smoke.steps.map((s: {name: string; receipt: {transaction_hash: string}}) => publicTx(host, s.receipt.transaction_hash, s.name)),
      pilot: pilotTx,
    };
  });
  const scope = {
    evaluation: { measured: false, accepted: true, kind: "Synthetic evaluation", costs: "Modeled execution fee", units: "gwei / arrived request, milliseconds, fraction" },
    gas: { measured: true, accepted: true, kind: "Measured local gas", units: "gas units" },
    testnet: { measured: true, accepted: true, kind: "Measured testnet transaction", units: "public chain identifiers" },
    full: { measured: true, accepted: true, kind: "Measured testnet receipts", datasetSha256: accepted.dataset_sha256 },
    calibration: { measured: false, accepted: true, kind: "Empirically calibrated simulation" },
  };
  return {
    evaluation: { counts: a.counts, paymentRecords: a.payment_records,
      macro: Object.fromEntries(Object.entries(a.e1_macro).map(([key, value]) => {
        const item = value as Record<string, unknown>;
        return [key, { cost: item.cost, miss: item.miss, e2e_p95: item.e2e_p95 }];
      })),
      paired: a.e1_paired_macro.immediate,
      rows: csv(`${full}/scenario_summary.csv`).filter((r) => r.stage === "E1" || r.stage === "E1-tuned")
        .map((r) => ({ scenario: r.scenario, method: r.strategy, stage: r.stage,
          cost: Number(r.cost_mean), miss: Number(r.miss_mean), p95: Number(r.e2e_p95_mean), runs: Number(r.cost_n),
          costLo: Number(r.cost_lo), costHi: Number(r.cost_hi) })),
      figures: figureNames,
    },
    local: { runs: local.counts.expected_runs, gas: csv("results/local-gas/summary.csv").map((r) => ({
      state: r.recipient_state, method: r.method, size: Number(r.batch_size), total: Number(r.total_gas_mean),
      perPayment: Number(r.gas_per_payment_mean), savings: Number(r.gas_reduction_vs_individual_pct),
    })), breakEven: Object.fromEntries(Object.entries(profile.recipient_states).map(([key, value]) =>
      [key, (value as {atomic_batch:{observed_break_even_size_vs_individual:number}}).atomic_batch.observed_break_even_size_vs_individual])),
    },
    chains, calibration: { runs: calibrated.runs, groups: calibrated.groups, contrasts: calibrated.contrasts }, provenance: { version: m.version, executionFingerprint: m.fingerprint,
      configurationFingerprint: m.sources["experiments/scheduler-evaluation.config.json"], sourcesSha256: { ...hashes }, scope },
  };
}

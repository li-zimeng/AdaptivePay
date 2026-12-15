/** E5 only. No RPC or writes to the formal E1–E4 directory. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fixedSize, fixedWindow, immediate } from "../src/scheduler/baselines.ts";
import { localCostModel } from "../src/scheduler/cost-model.ts";
import type { CostModel, CostQuote } from "../src/scheduler/cost-model.ts";
import { summarize } from "../src/scheduler/metrics.ts";
import { simulate } from "../src/scheduler/simulation-engine.ts";
import { dcab } from "../src/scheduler/strategies/dcab.ts";
import { cfg, encode, epochDraw, hash, input, representative } from "./scheduler-evaluation/protocol.ts";

const acceptancePath = "results/testnet-analysis/acceptance.json";
const analysisPath = "results/testnet-analysis/analysis.json";
const basePath = "data/gas-profiles/base-sepolia-gas-profile.json";
const localPath = "data/gas-profiles/local-gas-profile.json";
const out = process.argv[2] ?? "results/scheduler-calibration";
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const acceptance = read(acceptancePath), observed = read(analysisPath), base = read(basePath);
if (acceptance.status !== "accepted_offline" || observed.dataset_sha256 !== acceptance.dataset_sha256 ||
    base.dataset_sha256 !== acceptance.dataset_sha256 || base.network !== "baseSepolia") throw new Error("Unaccepted calibration inputs");
const delays = observed.transactions.filter((r: { network: string; transaction_type: string }) =>
  r.network === "baseSepolia" && r.transaction_type === "payment")
  .map((r: {receipt_observation_latency_ms: number}) => r.receipt_observation_latency_ms).sort((a: number,b: number) => a-b) as number[];
if (delays.length !== 132 || delays.some(ms => !Number.isSafeInteger(ms) || ms < 1)) throw new Error("Invalid Base delay observations");
const maxBatchSize = 10;
const seeds = [201, 202, 203, 204, 205, 206, 207, 208, 209, 210];

function homogeneous(state: string, n: number) {
  const lookup = base.states[state].atomic_batch.lookup;
  const hi = base.sizes.find((s: number) => s >= n) as number;
  if (hi === n) return lookup[n] as number;
  const lo = base.sizes[base.sizes.indexOf(hi)-1];
  return Math.ceil((lookup[lo]*(hi-n)+lookup[hi]*(n-lo))/(hi-lo));
}
const baseCost: CostModel = {
  quote(route, requests, fee) {
    const n=requests.length;
    if (n < 1 || n > maxBatchSize || (route === "individual" && n !== 1)) throw new Error("E5 lookup outside measured range");
    const fresh=requests.filter(r=>r.recipientState==="fresh").length;
    const state=fresh?"fresh":"existing";
    const mixed=fresh>0 && fresh<n;
    const gasUsed=BigInt(route === "individual" ? base.states[state].individual.single :
      mixed ? Math.ceil((fresh*homogeneous("fresh",n)+(n-fresh)*homogeneous("existing",n))/n) : homogeneous(state,n));
    const source= mixed ? "mixed_state_approximation" : route==="individual" || base.sizes.includes(n)
      ? "measured_base_sepolia_lookup" : "interpolated_base_sepolia_profile";
    // The frozen simulator treats this legacy, local-only union as an opaque provenance label.
    return { gasUsed, gasSource: source as CostQuote["gasSource"], executionFeeWei: gasUsed*fee.effectiveGasPriceWei,
      l1DataFeeWei:null, operatorFeeWei:null };
  },
};

const records: {scenario: string; seed: number; model: string; strategy: string; inputHash: string;
  costGwei: number; miss: number | null; p95Ms: number | null; metrics: ReturnType<typeof summarize>}[]=[];
for (const scenario of representative) for (const seed of seeds) {
  const shared=input(scenario,seed,cfg.requestsPerWorkload);
  for (const model of ["local_control","base_calibrated"] as const) {
    const cost=model==="local_control" ? localCostModel(localPath):baseCost;
    const execution=model==="local_control"?shared.execution:{
      ...shared.execution, minReceiptDelayMs:delays[0], maxReceiptDelayMs:delays.at(-1)!,
      serviceDelayMs(time: number) {
        const epoch=Math.floor(time/cfg.service.epochMs);
        return delays[Math.floor(epochDraw(shared.workload.seed!,`e5-receipt/${epoch}`)*delays.length)];
      },
    };
    for (const strategy of [immediate,fixedSize(cfg.fixedSize.target,cfg.fixedSize.maxWaitMs,maxBatchSize),
      fixedWindow(cfg.fixedWindowMs,maxBatchSize,0),dcab({...cfg.dcab,maxBatchSize},cost)]) {
      const result=simulate(shared.workload,shared.fees,execution,cost,strategy);
      const metrics=summarize(result);
      if(metrics.successfulPayments!==cfg.requestsPerWorkload || result.transactions.some(t=>t.paymentIds.length>maxBatchSize))
        throw new Error("E5 conservation or cap failure");
      records.push({scenario:scenario.name,seed,model,strategy:strategy.name,inputHash:shared.hash,
        costGwei:Number(metrics.totalModeledExecutionFeeWei)/1e9/metrics.totalRequests,miss:metrics.deadlineMissRate,
        p95Ms:metrics.p95EndToEndLatencyMs,metrics});
    }
  }
}
const groups=representative.flatMap(({name})=>["local_control","base_calibrated"].flatMap(model=>
  ["immediate","fixed_size","fixed_window","dcab"].map(strategy=>{
    const rows=records.filter(r=>r.scenario===name&&r.model===model&&r.strategy===strategy);
    if(rows.length!==seeds.length) throw new Error("E5 missing strategy");
    const average=(field:"costGwei"|"miss"|"p95Ms")=>rows.reduce((s,r)=>s+Number(r[field]),0)/rows.length;
    return {scenario:name,model,strategy,costGwei:average("costGwei"),miss:average("miss"),p95Ms:average("p95Ms")};
  })));
const contrasts=representative.flatMap(({name})=>["local_control","base_calibrated"].map(model=>{
  const pairs=seeds.map(seed=>{
    const rows=records.filter(r=>r.scenario===name&&r.model===model&&r.seed===seed);
    const i=rows.find(r=>r.strategy==="immediate")!, d=rows.find(r=>r.strategy==="dcab")!;
    return {saving:1-d.costGwei/i.costGwei,miss:Number(i.miss)-Number(d.miss)};
  });
  return {scenario:name,model,pairedFeeSaving:pairs.reduce((s,r)=>s+r.saving,0)/seeds.length,
    pairedMissReduction:pairs.reduce((s,r)=>s+r.miss,0)/seeds.length};
}));
const sourcePaths=[acceptancePath,analysisPath,basePath,localPath,"experiments/run_scheduler_calibration.ts",
  "experiments/scheduler-evaluation.config.json","experiments/scheduler-evaluation/protocol.ts","results/scheduler-evaluation/full/manifest.json"];
const sources=Object.fromEntries(sourcePaths.map(p=>[p,createHash("sha256").update(readFileSync(p)).digest("hex")]));
const payload={stage:"E5",measurementSource:"empirically_calibrated_simulation",datasetSha256:acceptance.dataset_sha256,
  node:process.version,fingerprint:hash({sources,seeds,maxBatchSize,node:process.version}),sources,seeds,maxBatchSize,
  cases:representative,runs:records.length,requests:records.length*cfg.requestsPerWorkload,delaySamples:delays.length,
  feeSource:"synthetic future fee trace; modeled execution only",
  delayModel:"pooled Base payment receipt observations sampled by shared five-second epoch",
  groups,contrasts,records};
mkdirSync(out,{recursive:true});
writeFileSync(`${out}/analysis.json`,JSON.stringify(JSON.parse(encode(payload)),null,2)+"\n");
console.log(`E5: ${records.length} runs, ${payload.requests} simulated payment evaluations`);

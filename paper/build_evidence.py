"""Build draft-only claim evidence and LaTeX values from accepted artifacts."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
from figures import render
from final_figures import render_final

ROOT = Path(__file__).resolve().parents[1]
PAPER = ROOT / "paper"
EVAL = "results/scheduler-evaluation/full"
PILOT = "results/testnet-benchmark/adaptivepay-benchmark-001"
GAS = "results/local-gas"
PROFILE = "data/gas-profiles/local-gas-profile.json"
AUDIT = "results/scheduler-dcab-audited/counterexample.json"
AUDITED = "frontend/verification/research-data.json"
CFG = "experiments/scheduler-evaluation.config.json"
sources = {}
claims = []


def read(path):
    data = (ROOT / path).read_bytes()
    sources[path] = hashlib.sha256(data).hexdigest()
    return data.decode()


def load(path):
    return json.loads(read(path))


def rows(path):
    return list(csv.DictReader(read(path).splitlines()))


def claim(key, locations, kind, config, units, statistic, values, pending=None):
    claims.append(dict(id=key, sources=locations, algorithmVersion="dcab-audit-v1" if kind == "simulation" else None,
                       experimentConfiguration=config, units=units, statisticalBasis=statistic, values=values,
                       measured=kind in ("local measurement", "public measurement"),
                       simulated=kind == "simulation", evidenceType=kind, pending=pending))


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--keep-figures", action="store_true", help="preserve the existing vector figures")
args = parser.parse_args()

analysis = load(f"{EVAL}/analysis.json")
manifest = load(f"{EVAL}/manifest.json")
audit = load(AUDITED)
config = load(CFG)
assert analysis["fingerprint"] == manifest["fingerprint"]
assert manifest["state"] == "complete" and manifest["version"] == config["version"] == "dcab-audit-v1"
for path, expected in audit["historicalSha256"].items():
    assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == expected
    sources[path] = expected
scenario = {(r["stage"], r["scenario"], r["strategy"]): r for r in rows(f"{EVAL}/scenario_summary.csv")}
gasrows = {(r["recipient_state"], r["method"], int(r["batch_size"])): r for r in rows(f"{GAS}/summary.csv")}
local = load(f"{GAS}/metadata.json")
profile = load(PROFILE)
assert sum(analysis["counts"].values()) == audit["uniqueRuns"]
assert analysis["payment_records"] == audit["retainedPaymentRecords"]
means = analysis["e1_macro"]
assert abs(1 - means["dcab"]["cost"]["mean"] / means["immediate"]["cost"]["mean"] - audit["macroRelativeFeeReduction"]) < 1e-12
assert abs(means["dcab"]["miss"]["mean"] - audit["macroMissRate"]["dcab"]) < 1e-12
assert abs(means["immediate"]["miss"]["mean"] - audit["macroMissRate"]["immediate"]) < 1e-12
paired = analysis["e1_paired_macro"]
paired_csv = {(r["baseline"], r["candidate"]): r for r in rows(f"{EVAL}/paired_comparison.csv")
              if r["scope"] == "macro"}
for baseline, metrics in paired.items():
    row = paired_csv[baseline, "dcab"]
    for metric in ("cost_reduction_fraction", "miss_difference"):
        for field in ("mean", "lo", "hi", "n"):
            assert abs(metrics[metric][field] - float(row[f"{metric}_{field}"])) < 1e-12

pairs = paired["immediate"]
savings = pairs["cost_reduction_fraction"]
assert abs(savings["mean"] - audit["pairedFeeReduction"]) < 1e-12
assert all(abs(a-b) < 1e-12 for a,b in zip([savings["lo"], savings["hi"]], audit["pairedFeeReductionCI95"]))
assert abs(-100*pairs["miss_difference"]["mean"] - audit["pairedMissReductionPercentagePoints"]) < 1e-10
claim("E1-SCOPE", [f"{EVAL}/manifest.json", f"{EVAL}/analysis.json", AUDITED, CFG], "simulation", CFG,
      "run counts and payment evaluations", "Seed is the inferential unit; retained records exclude calibration",
      dict(counts=analysis["counts"], retained=analysis["payment_records"], calibration=audit["calibrationPaymentEvaluations"],
           e1PerStrategy=audit["e1RunsPerStrategy"], allEvaluations=analysis["payment_records"] + audit["calibrationPaymentEvaluations"]))
claim("E1-PERFORMANCE", [f"{EVAL}/analysis.json", f"{EVAL}/scenario_summary.csv", f"{EVAL}/paired_comparison.csv", AUDITED],
      "simulation", CFG, "gwei per arrival; miss fraction; milliseconds",
      "Equal-scenario macro means and paired seed bootstrap; paired keys are baselines and candidate is DCAB. Positive cost reduction is a saving; miss difference is DCAB minus baseline. Latency is mean of run-level P95 values.",
      dict(macro={key: {metric: val[metric] for metric in ("cost","miss","e2e_p95")} for key,val in analysis["e1_macro"].items()},
           paired={key:{metric:val[metric] for metric in ("cost_reduction_fraction","miss_difference")} for key,val in analysis["e1_paired_macro"].items()},
           macroRelativeFeeReductionBaseline="immediate",
           macroRelativeFeeReduction=audit["macroRelativeFeeReduction"]))
cal = load(f"{EVAL}/calibration.json")
claim("CALIBRATION", [f"{EVAL}/calibration.json", CFG], "simulation", CFG, "miss fraction; wei",
      "Global selection per family; separate calibration seeds 101--105; cost minimization subject to 10% misses, fallback miss then cost",
      cal["selected"])

lock = load("package-lock.json")["packages"]
for path in ("hardhat.config.ts", "package-lock.json", "experiments/local-gas.config.json",
             "scripts/benchmark-local.ts", "contracts/MockUSDC.sol"):
    read(path)
    assert sources[path] == local["source_sha256"][path]
local_environment = {
    "node": local["node_version"],
    "hardhat": local["hardhat_version"],
    "edrLocked": lock["node_modules/@nomicfoundation/edr"]["version"],
    "openZeppelinLocked": lock["node_modules/@openzeppelin/contracts"]["version"],
    "compiler": local["compiler"],
    "executionHardfork": local["measured_state"]["hardfork"],
    "chainId": local["chain_id"],
}
assert lock["node_modules/hardhat"]["version"] == local_environment["hardhat"]

counts = local["counts"]
size_effects = {}
for state in ("fresh","existing"):
    series = {str(n): {method: int(gasrows[state,method,n]["total_gas_mean"])
        for method in ("direct","individual","atomic_batch")} for n in (1,2,5,10,20,50,100)}
    size_effects[state] = {
        "gas": series, "breakEven": next(int(n) for n,r in series.items() if r["atomic_batch"] < r["individual"]),
        "savingsPct": {n:100*(r["individual"]-r["atomic_batch"])/r["individual"] for n,r in series.items()},
        "fit": profile["recipient_states"][state]["atomic_batch"]["linear_model"],
    }
for s in size_effects.values():
    assert s["breakEven"] == 2
    assert s["gas"]["1"]["atomic_batch"] - s["gas"]["1"]["individual"] == 3073
    assert abs(s["fit"]["in_sample"]["max_absolute_error_gas"] - 16.19) < .01
for n, r in size_effects["fresh"]["gas"].items():
    assert all(r[m] - size_effects["existing"]["gas"][n][m] == 17100 * int(n) for m in r)
claim("LOCAL-GAS", [f"{GAS}/metadata.json", f"{GAS}/summary.csv", f"{GAS}/transactions.csv", f"{GAS}/runs.csv",
                    PROFILE, "src/scheduler/cost-model.ts", "hardhat.config.ts", "package-lock.json",
                    "experiments/local-gas.config.json", "scripts/benchmark-local.ts", "contracts/MockUSDC.sol"],
      "local measurement", local["configuration"], "gas; receipts; successful payments",
      "3 matching clean-snapshot repetitions per cell. Hardhat receipt rows can share hashes; no public-chain inference.",
      dict(counts=counts, environment=local_environment, recipientStateEffects=size_effects, freshExtraGasPerPayment=17100),
      "The simulation mixes recipient-state profiles approximately; no public calibration")
# Hash the exact raw artifacts behind the measured aggregation without projecting private metadata.
for path in [f"{GAS}/transactions.csv", f"{GAS}/runs.csv", "src/scheduler/cost-model.ts",
             "src/scheduler/strategies/dcab.ts", "src/scheduler/simulation-engine.ts",
             "docs/RELIABILITY_VALIDATION.md", "contracts/AtomicBatchPayment.sol", "contracts/PaymentExecution.sol",
             "scripts/lib/benchmark-testnet/runner.ts"]:
    read(path)

def subset(stage, names, strategies):
    return {f"{name}/{key}": {metric: float(scenario[stage,name,key][metric + "_mean"])
                              for metric in ("cost","miss","e2e_p95")}
            for name in names for key in strategies}

e2_cases = ["reference","arrival-0.1","arrival-5","fee-constant","fee-spike","deadline-5000",
            "capacity-1","busy-mixed","payers-5"]
e3_cases = ["busy-mixed","volatile-loose","dense"]
e4_keys = ["maxWaitMs-5000","maxWaitMs-15000","maxWaitMs-30000","maxWaitMs-60000",
           "deadlineSafetyMs-0","deadlineSafetyMs-500","deadlineSafetyMs-1000","deadlineSafetyMs-2000"]
for key, vals in [
    ("E2-SENSITIVITY",subset("E2",e2_cases,["dcab","immediate","fixed_size","fixed_window"])),
    ("E3-ABLATION",subset("E3",e3_cases,["dcab","no-deadline","no-fee","no-arrival"])),
    ("E4-PARAMETERS",subset("E4",["reference"],e4_keys)),
]:
    claim(key, [f"{EVAL}/scenario_summary.csv", CFG] + ([f"{EVAL}/ablation_paired.csv"] if key.startswith("E3") else []),
          "simulation", CFG, "gwei per arrival; miss fraction; milliseconds",
          "Scenario-wise means across seeds (E3: 20; E2 and E4: 10)", vals)
if f"{EVAL}/ablation_paired.csv" not in sources:
    read(f"{EVAL}/ablation_paired.csv")
claim("DCAB-AUDIT", [AUDIT, "src/scheduler/strategies/dcab.ts"], "simulation", "One-slot deterministic counterexample",
      "milliseconds", "Exact deterministic trajectory", load(AUDIT))
claim("RELIABILITY", ["docs/RELIABILITY_VALIDATION.md","contracts/AtomicBatchPayment.sol","contracts/PaymentExecution.sol"],
      "code and offline tests", "deterministic reliability cases", "qualitative",
      "contract implementation and documented tests", {"atomicFailure":"no partial logical success","crossExecutorExactlyOnce":False})

public = {}
for name, smoke, chain in [("sepolia","sepolia-sepolia-smoke-001",11155111),("base-sepolia","base-sepolia-base-smoke-001",84532)]:
    depfile, smokefile = f"deployments/{name}.json", f"deployments/smoke/{smoke}.json"
    directory = f"{PILOT}/{name}"
    dep, smoke_record = load(depfile), load(smokefile)
    meta, journal = load(f"{directory}/metadata.json"), load(f"{directory}/journal.json")
    assert dep["chain_id"] == smoke_record["chain_id"] == meta["chain_id"] == chain
    assert dep["status"] == smoke_record["status"] == "complete" and dep["verification"]["status"] == "verified"
    assert meta["config"]["name"] == "pilot" and len(journal["experiments"]) == 4
    receipts = []
    files = [depfile, smokefile, f"{directory}/metadata.json", f"{directory}/journal.json"]
    for exp in journal["experiments"]:
        assert exp["status"] == "complete"
        for index, step in enumerate(exp["steps"]):
            path = f"{directory}/transactions/{exp['experiment_id']}-{index}.json"
            receipt = load(path)
            assert receipt["chain_id"] == chain and receipt["status"] == "success"
            assert receipt["measurement_source"] == "public_testnet_receipt"
            assert receipt["transaction_hash"] == step["step"]["transaction_hash"]
            assert int(receipt["gas_used"]) * int(receipt["effective_gas_price_wei"]) == int(receipt["execution_fee_wei"])
            receipts.append(receipt)
            files.append(path)
    assert len(receipts) == 9 and sum(r["transaction_type"] == "payment" for r in receipts) == 5
    assert len({r["transaction_hash"] for r in receipts}) == 9
    vals = dict(chainId=chain, contracts=len(dep["contracts"]), smokeReceipts=len(smoke_record["steps"]),
        pilotRuns=len(journal["experiments"]), pilotReceipts=len(receipts), pilotPaymentReceipts=5,
        pilotLogicalPayments=sum(r["logical_payment_count"] for r in receipts),
        deploymentGas={c["name"]:int(c["step"]["receipt"]["gas_used"]) for c in dep["contracts"]},
        deploymentRuntimeHashes={c["name"]:c["runtime_bytecode_keccak256"] for c in dep["contracts"]})
    public[name] = vals
    claim("PILOT-" + name.upper(), files, "public measurement", meta["config"], "verified records, receipt gas units",
          "Accepted deployment/Smoke/Pilot counts only; no network comparison from pilot",
          vals)
assert public["sepolia"]["deploymentRuntimeHashes"] == public["base-sepolia"]["deploymentRuntimeHashes"]
publicConfig = "experiments/testnet-benchmark.config.json"
plan = load(publicConfig)
read("docs/TESTNET_BENCHMARK.md")
planned_runs = 2 * 2 * len(plan["batch_sizes"]) * len(plan["recipient_states"]) * plan["repetitions"]
planned_payments = 2 * len(plan["recipient_states"]) * plan["repetitions"] * (sum(plan["batch_sizes"]) + len(plan["batch_sizes"]))
planned_setup = planned_runs + 2 * 2 * plan["repetitions"] * sum(plan["batch_sizes"])
assert (planned_runs, planned_payments, planned_setup) == (96, 264, 312)
accepted_path = "results/testnet-analysis/acceptance.json"
measured_path = "results/testnet-analysis/analysis.json"
e5_path = "results/scheduler-calibration/analysis.json"
accepted, measured, e5 = map(load, (accepted_path, measured_path, e5_path))
assert accepted["status"] == "accepted_offline" and accepted["dataset_sha256"] == measured["dataset_sha256"] == e5["datasetSha256"]
assert all(digest == hashlib.sha256((ROOT/path).read_bytes()).hexdigest() for path,digest in accepted["source_sha256"].items())
assert all(digest == hashlib.sha256((ROOT/path).read_bytes()).hexdigest() for path,digest in e5["sources"].items())
nets = accepted["networks"]
assert [sum(n[k] for n in nets.values()) for k in ("experiments","receipts","payment_transactions","setup_transactions","successful")] == [96,576,264,312,432]
claim("FULL-MEASURED", [accepted_path, measured_path, publicConfig], "public measurement", plan,
      "receipts, gas, wei, milliseconds", "Payment-only unless labeled setup-inclusive; missing operator fee remains null",
      dict(networks=nets, summary=measured["summary"], latency=measured["latency"], fees=measured["fees"],
           groups=measured["groups"], dataset=accepted["dataset_sha256"]))
profiles = [f"data/gas-profiles/{n}-gas-profile.json" for n in ("sepolia","base-sepolia")]
claim("E5-CALIBRATION", [accepted_path, measured_path, e5_path,*profiles], "simulation", e5["cases"],
      "modeled gwei per arrival; miss fraction; milliseconds",
      "Common inputs and seeds, shared epoch delay sample, cap 10, synthetic fee trace",
      {k:e5[k] for k in ("runs","requests","seeds","maxBatchSize","delaySamples","groups","contrasts")})
for path in profiles:
    read(path)
read("paper/REFERENCE_VERIFICATION.md")
read("paper/references.bib")
read("docs/ONCHAIN_CALIBRATION.md")

cells = {(r["network"],r["state"],r["size"],r["method"]):r for r in measured["groups"]}
payment_fees = {(r["network"],r["component"]):r for r in measured["fees"] if r["scope"]=="payment"}
e5_pairs = {(r["scenario"],r["model"]):r for r in e5["contrasts"]}
macro = analysis["e1_macro"]
table_order = [("Immediate","immediate"),("Fixed-size","fixed_size"),("Fixed-window","fixed_window"),
    ("Tuned fixed-size","fixed_size_tuned"),("Tuned fixed-window","fixed_window_tuned"),("DCAB","dcab")]
def num(x, d=0): return f"{x:,.{d}f}"
commands = {
    "CoreRuns": num(analysis["counts"]["E1"]), "TotalRuns": num(audit["uniqueRuns"]),
    "RetainedRecords": num(audit["retainedPaymentRecords"]), "CalibrationRecords": num(audit["calibrationPaymentEvaluations"]),
    "AllRecords": num(analysis["payment_records"] + audit["calibrationPaymentEvaluations"]),
    "LocalRuns": num(counts["actual_runs"]), "LocalReceipts": num(counts["actual_payment_transactions"]),
    "LocalPayments": num(counts["successful_payments"]),
    "ImmediatePairedSaving": num(savings["mean"]*100,2), "ImmediatePairedLow": num(savings["lo"]*100,2),
    "ImmediatePairedHigh": num(savings["hi"]*100,2), "ImmediateMacroReduction": num(audit["macroRelativeFeeReduction"]*100,2),
    "ImmediateMissReductionPP": num(audit["pairedMissReductionPercentagePoints"],2),
    "TunedWindowPairedSaving": num(100 * paired["fixed_window_tuned"]["cost_reduction_fraction"]["mean"], 2),
    "TunedSizePairedIncrease": num(-100 * paired["fixed_size_tuned"]["cost_reduction_fraction"]["mean"], 2),
    "DCABMiss": num(macro["dcab"]["miss"]["mean"]*100,2), "ImmMiss": num(macro["immediate"]["miss"]["mean"]*100,2),
    "FreshSaving": num(size_effects["fresh"]["savingsPct"]["100"],2),
    "ExistingSaving": num(size_effects["existing"]["savingsPct"]["100"],2),
    "PublicRuns": num(sum(x["experiments"] for x in nets.values())),
    "PublicReceipts": num(sum(x["receipts"] for x in nets.values())),
    "PublicPayments": num(sum(x["successful"] for x in nets.values())),
    "CombinedRuns": num(audit["uniqueRuns"] + e5["runs"]),
    "EfiveRuns": num(e5["runs"]), "Efivesamples": num(e5["requests"]),
    "SepGas": num(cells["sepolia","fresh",10,"atomic_batch"]["gas_mean"]),
    "BaseGas": num(cells["baseSepolia","fresh",10,"atomic_batch"]["gas_mean"]),
    "SepSaving": num(100*cells["sepolia","fresh",10,"atomic_batch"]["gas_saving"],2),
    "BaseSaving": num(100*cells["baseSepolia","fresh",10,"atomic_batch"]["gas_saving"],2),
    "FeeRatio": num(int(payment_fees["baseSepolia","execution_fee_wei"]["observed_sum_wei"])/
                    int(payment_fees["sepolia","execution_fee_wei"]["observed_sum_wei"]),2),
    "SepPrice": num(measured["summary"]["sepolia"]["price_wei"]["median"]/1e6,3),
    "BasePrice": num(measured["summary"]["baseSepolia"]["price_wei"]["median"]/1e6,3),
    "DenseSaving": num(100*e5_pairs["dense","base_calibrated"]["pairedFeeSaving"],2),
    "VolatileSaving": num(100*e5_pairs["volatile-loose","base_calibrated"]["pairedFeeSaving"],2),
    "CongestedSaving": num(100*e5_pairs["busy-mixed","base_calibrated"]["pairedFeeSaving"],2),
}
(PAPER/"values.tex").write_text("".join(f"\\newcommand{{\\{k}}}{{{v}}}\n" for k,v in commands.items()))
table_rows = "".join(f"{label} & {num(macro[key]['cost']['mean'])} & "
    f"{num(100*macro[key]['miss']['mean'],2)} & {num(macro[key]['e2e_p95']['mean']/1000,2)} " + r"\\" + "%\n"
    for label,key in table_order)
(PAPER/"results_table.tex").write_text("% Final paper Table II. Synthetic E1 equal-scenario macro means, separate from measured and E5 results.\n" + r"\newcommand{\EoneRows}{%" + "\n" + table_rows + "}\n")
if args.keep_figures:
    figures = json.loads((PAPER/"evidence_manifest.json").read_text())["figureSources"]
else:
    figures = render(PAPER/"figures", macro, scenario, size_effects)
figures.update(render_final(PAPER/"figures"))
(PAPER/"evidence_manifest.json").write_text(json.dumps({
    "schemaVersion":1, "algorithmVersion":"dcab-audit-v1", "evaluationFingerprint":manifest["fingerprint"],
    "storageRuleReferences":["https://eips.ethereum.org/EIPS/eip-2200", "https://eips.ethereum.org/EIPS/eip-2929"],
    "configurationSha256":sources[CFG], "sourceSha256":sources, "figureSources":figures,
    "claims":claims,
}, indent=2, sort_keys=True)+"\n")
print(f"{len(claims)} evidence entries; {len(sources)} source hashes; {len(figures)} vector figures")

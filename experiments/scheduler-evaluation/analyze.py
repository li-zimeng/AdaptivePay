"""Statistical analysis of immutable simulator checkpoints."""
import argparse
import collections
import csv
import gzip
import json
import math
import random
import statistics as stats
from functools import lru_cache
from pathlib import Path

from figures import build_figures


def quantile(values, probability):
    if not values:
        return None
    return sorted(values)[max(0, math.ceil(len(values) * probability) - 1)]


@lru_cache
def resamples(n):
    rng = random.Random(8102026)
    return [[rng.randrange(n) for _ in range(n)] for _ in range(1000)]


def estimates(values):
    values = [v for v in values if v is not None]
    n = len(values)
    if not n:
        return dict.fromkeys(("mean", "sd", "median", "p95", "lo", "hi")) | {"n": 0}
    means = [sum(values[j] for j in indices) / n for indices in resamples(n)]
    return {"mean": stats.mean(values), "sd": stats.stdev(values) if n > 1 else None,
            "median": stats.median(values), "p95": quantile(values, .95),
            "lo": quantile(means, .025), "hi": quantile(means, .975), "n": n}


def scalar(row):
    m = row["metrics"]
    n = m["totalRequests"]
    ok = m["successfulPayments"]
    fee = int(m["totalModeledExecutionFeeWei"])
    observed = row["estimator"]["traceCount"]
    return {
        "arrived": n, "successful": ok, "failed": m["failedPayments"], "pending": m["pendingPayments"],
        "completion": ok / n, "deadline_misses": m["deadlineMissCount"],
        "miss": m["deadlineMissRate"], "on_time": (n - m["deadlineMissCount"]) / n,
        "transactions": m["transactionCount"], "batch": m["averageBatchSize"], "gas": int(m["totalExecutionGas"]),
        "fee_wei": fee, "cost": fee / n / 1e9, "cost_success": fee / ok / 1e9 if ok else None,
        "queue": m["meanQueueWaitMs"], "queue_median": m["medianQueueWaitMs"], "queue_p95": m["p95QueueWaitMs"],
        "e2e": m["meanEndToEndLatencyMs"], "e2e_median": row["medianLatencyMs"], "e2e_p95": m["p95EndToEndLatencyMs"],
        "capacity_wait": m["meanCapacityWaitMs"], "receipt": m["meanReceiptObservationDelayMs"],
        "dcab_waits": row["actions"].get("wait", 0), "dcab_individual": row["actions"].get("individual", 0),
        "dcab_atomic_batch": row["actions"].get("atomic_batch", 0),
        "estimated_rate_per_ms": row["estimator"]["arrivalRateSum"] / observed if observed else None,
        "estimated_delay_ms": row["estimator"]["estimatedDelaySum"] / observed if observed else None,
        "estimated_gas_price_wei": int(row["estimator"]["predictedFeeSum"]) / observed if observed else None,
    }


def load(root):
    manifest = json.loads((root / "manifest.json").read_text())
    if manifest["state"] != "complete":
        raise ValueError("Evaluation incomplete")
    rows, keys, hashes = [], set(), {}
    for path in sorted((root / "raw").glob("*.json.gz")):
        with gzip.open(path, "rt") as handle:
            row = json.load(handle)
        key = row["key"]
        if key in keys or row["fingerprint"] != manifest["fingerprint"] or key + ".json.gz" != path.name:
            raise ValueError(f"Duplicate or inconsistent run {key}")
        stats_row = scalar(row)
        if stats_row["arrived"] != stats_row["successful"] + stats_row["failed"] + stats_row["pending"]:
            raise ValueError(f"Payment count mismatch {key}")
        condition = (row["stage"].replace("E1-tuned", "E1"), row["scenario"]["name"], row["seed"])
        if hashes.setdefault(condition, row["inputHash"]) != row["inputHash"]:
            raise ValueError(f"Unpaired input hash {key}")
        if row["stage"] != "calibration":
            if len(row["payments"]) != stats_row["arrived"] or len(row["transactions"]) != stats_row["transactions"]:
                raise ValueError(f"Raw count mismatch {key}")
            if sum(int(tx[6]) for tx in row["transactions"]) != stats_row["fee_wei"]:
                raise ValueError(f"Raw fee mismatch {key}")
            if len({p[0] for p in row["payments"]}) != stats_row["arrived"] or sum(p[-1] for p in row["payments"]) != stats_row["deadline_misses"]:
                raise ValueError(f"Raw payment status mismatch {key}")
        row.pop("payments", None)
        row.pop("transactions", None)
        row["scalar"] = stats_row
        keys.add(key)
        rows.append(row)
    if len(rows) != manifest["runs"]:
        raise ValueError("Checkpoint count differs from manifest")
    return manifest, rows


def summarize(rows):
    return {key: estimates([r[key] for r in rows]) for key in rows[0]}


def macro(rows):
    """Each seed contributes one equal-scenario mean before resampling."""
    strata = collections.defaultdict(list)
    for row in rows:
        strata[row["seed"]].append(row["scalar"])
    if len({len(values) for values in strata.values()}) != 1:
        raise ValueError("Unbalanced macro-average")
    return summarize([
        {key: stats.mean(defined) if (defined := [r[key] for r in samples if r[key] is not None]) else None
         for key in samples[0]} for _, samples in sorted(strata.items())
    ])


def paired(rows, baseline, candidate="dcab"):
    by = {(r["scenario"]["name"], r["seed"], r["strategy"]): r["scalar"] for r in rows}
    pairs = collections.defaultdict(list)
    for (scenario, seed, strategy), values in by.items():
        if strategy != candidate or (scenario, seed, baseline) not in by:
            continue
        comparison = by[scenario, seed, baseline]
        pairs[scenario].append((seed, {
            "cost_difference_gwei": values["cost"] - comparison["cost"],
            "cost_reduction_fraction": 1 - values["cost"] / comparison["cost"] if comparison["cost"] else None,
            "miss_difference": values["miss"] - comparison["miss"],
            "p95_latency_difference_ms": values["e2e_p95"] - comparison["e2e_p95"],
        }))
    return pairs


def write_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def flatten(results):
    return {f"{metric}_{stat}": value for metric, stats_row in results.items() for stat, value in stats_row.items()}


def analyze(root):
    manifest, rows = load(root)
    non_cal = [r for r in rows if r["stage"] != "calibration"]
    stages = collections.Counter(r["stage"] for r in rows)
    e1 = [r for r in rows if r["stage"] in ("E1", "E1-tuned")]
    groups = collections.defaultdict(list)
    for r in non_cal:
        groups[r["stage"], r["scenario"]["name"], r["strategy"]].append(r)
    scenario = [{"stage": stage, "scenario": name, "strategy": strategy,
                 **flatten(summarize([r["scalar"] for r in group]))} for (stage, name, strategy), group in sorted(groups.items())]
    comparisons = []
    aggregate_pairs = {}
    for baseline in ("immediate", "fixed_size", "fixed_window", "fixed_size_tuned", "fixed_window_tuned"):
        pair = paired(e1, baseline)
        macro_rows = []
        for name, values in sorted(pair.items()):
            comparisons.append({"baseline": baseline, "candidate": "dcab", "scope": name,
                                **flatten(summarize([v for _, v in sorted(values)]))})
            macro_rows.extend({"seed": seed, "scalar": metrics} for seed, metrics in values)
        if macro_rows:
            aggregate_pairs[baseline] = macro(macro_rows)
            comparisons.append({"baseline": baseline, "candidate": "dcab", "scope": "macro",
                                **flatten(aggregate_pairs[baseline])})

    ablation = [r for r in non_cal if r["stage"] == "E3"]
    ablation_diffs = []
    for label in ("no-deadline", "no-fee", "no-arrival"):
        for name, values in sorted(paired(ablation, "dcab", label).items()):
            ablation_diffs.append({"stage": "E3", "scenario": name, "strategy": label,
                                  **flatten(summarize([v for _, v in sorted(values)]))})
    result = {"version": manifest["version"], "fingerprint": manifest["fingerprint"],
              "measurement_source": manifest["measurementSource"], "counts": dict(sorted(stages.items())),
              "payment_records": sum(r["scalar"]["arrived"] for r in non_cal),
              "e1_macro": {method: macro([r for r in e1 if r["strategy"] == method])
                           for method in sorted({r["strategy"] for r in e1})},
              "e1_paired_macro": aggregate_pairs,
              "confidence_intervals": "1000 deterministic percentile bootstrap resamples by seed",
              "latency_p95": "Nearest-rank among observed payments per run, followed by seed-level summary; pooled P95 omitted",
              "cost_units": "gwei per arrived or successful request with exact raw wei preserved",
              "calibration": json.loads((root / "calibration.json").read_text())["selected"]}
    write_csv(root / "run_summary.csv", [{"stage": r["stage"], "scenario": r["scenario"]["name"],
              "strategy": r["strategy"], "seed": r["seed"], "input_hash": r["inputHash"], **r["scalar"],
              "reason_counts": json.dumps(r["reasons"], sort_keys=True)} for r in rows])
    write_csv(root / "scenario_summary.csv", scenario)
    write_csv(root / "paired_comparison.csv", comparisons)
    write_csv(root / "ablation_summary.csv", [r for r in scenario if r["stage"] == "E3"])
    write_csv(root / "ablation_paired.csv", ablation_diffs)
    write_csv(root / "sensitivity_summary.csv", [r for r in scenario if r["stage"] in ("E2", "E4")])
    (root / "analysis.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    build_figures(root, result, scenario, next((r["timeline"] for r in rows if "timeline" in r), []))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    analysis = analyze(parser.parse_args().root)
    print(analysis["counts"], "payment records:", analysis["payment_records"])

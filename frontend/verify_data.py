"""Independently audit accepted Step 8 data consumed by the dashboard."""
import csv
import gzip
import hashlib
import json
import math
import random
from collections import Counter, defaultdict
from decimal import Decimal
from fractions import Fraction
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parent.parent
BASE = ROOT / "results/scheduler-evaluation/full"
HISTORICAL = {
    "results/scheduler-baseline/manual.json": "5e74f23081928576867154ae9f508e0771981af1427da7e51cc3332534844275",
    "results/scheduler-baseline/synthetic.json": "57939f0768b871e0f7a034955218cac7731576e7c27056d53565b81efe25b8c6",
    "results/scheduler-dcab/fixtures.json": "1f82d372c3089bac6c518f29ea608747c47a25d18a38a0eeda7014e42a6fa63c",
    "results/scheduler-dcab/summary.json": "3bec86f5e49824c845de2d0a255999e9956e02926136627214dbe2c60378ded5",
}


def verify():
    for path, expected in HISTORICAL.items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == expected, path
    analysis = json.loads((BASE / "analysis.json").read_text())
    manifest = json.loads((BASE / "manifest.json").read_text())
    with (BASE / "run_summary.csv").open() as source:
        csv_rows = list(csv.DictReader(source))
    csv_index = {(r["stage"], r["scenario"], r["seed"], r["strategy"]): r for r in csv_rows}
    assert len(csv_rows) == len(csv_index) == 4780
    counts, core_counts, keys, pairs = Counter(), Counter(), set(), defaultdict(dict)
    records, calibration = 0, 0
    for path in sorted((BASE / "raw").glob("*.json.gz")):
        with gzip.open(path, "rt") as file:
            row = json.load(file)
        key, stage = row["key"], row["stage"]
        assert key not in keys and path.name == key + ".json.gz" and row["fingerprint"] == manifest["fingerprint"]
        keys.add(key)
        counts[stage] += 1
        metrics = row["metrics"]
        fee = int(metrics["totalModeledExecutionFeeWei"])
        arrived = metrics["totalRequests"]
        index = (stage, row["scenario"]["name"], str(row["seed"]), row["strategy"])
        summary = csv_index[index]
        assert int(summary["fee_wei"]) == fee and int(summary["arrived"]) == arrived
        assert abs(Decimal(summary["cost"]) - Decimal(fee) / (Decimal(arrived) * 10**9)) < Decimal("0.000001")
        if stage == "calibration":
            assert "payments" not in row
            calibration += arrived
        else:
            assert len(row["payments"]) == arrived
            assert sum(int(tx[6]) for tx in row["transactions"]) == fee
            records += len(row["payments"])
        if stage == "E1":
            core_counts[row["strategy"]] += 1
            pairs[index[1], row["seed"]][row["strategy"]] = (
                Fraction(fee, arrived), Fraction(metrics["deadlineMissCount"], arrived), row["inputHash"])
    assert dict(counts) == analysis["counts"] and len(keys) == manifest["runs"] == 4780
    assert records == analysis["payment_records"] == 2_230_000 and calibration == 160_000
    assert core_counts == {s: 540 for s in ("immediate", "fixed_size", "fixed_window", "dcab")}
    assert len(pairs) == 540
    seeds = defaultdict(list)
    for (_, seed), group in sorted(pairs.items()):
        assert len(group) == 4 and len({row[2] for row in group.values()}) == 1
        dcab, immediate = group["dcab"], group["immediate"]
        seeds[seed].append((1 - dcab[0] / immediate[0], dcab[1] - immediate[1], dcab[0], immediate[0], dcab[1], immediate[1]))
    assert len(seeds) == 20 and all(len(values) == 27 for values in seeds.values())
    seed_means = [tuple(float(mean(column)) for column in zip(*seeds[seed])) for seed in sorted(seeds)]
    savings, miss_diff, macro_dcab_fee, macro_immediate_fee, dcab_miss, immediate_miss = map(mean, zip(*seed_means))
    rng = random.Random(8102026)
    sampled = sorted(sum(seed_means[rng.randrange(20)][0] for _ in range(20)) / 20 for _ in range(1000))
    lo, hi = (sampled[math.ceil(1000 * percentile) - 1] for percentile in (.025, .975))
    prior = analysis["e1_paired_macro"]["immediate"]
    for x, expected in [(savings, prior["cost_reduction_fraction"]["mean"]),
                        (miss_diff, prior["miss_difference"]["mean"]), (lo, prior["cost_reduction_fraction"]["lo"]),
                        (hi, prior["cost_reduction_fraction"]["hi"]),
                        (macro_dcab_fee / 1e9, analysis["e1_macro"]["dcab"]["cost"]["mean"]),
                        (dcab_miss, analysis["e1_macro"]["dcab"]["miss"]["mean"]),
                        (immediate_miss, analysis["e1_macro"]["immediate"]["miss"]["mean"])]:
        assert math.isclose(x, expected, rel_tol=1e-13, abs_tol=1e-13), (x, expected)
    return {
        "historicalSha256": HISTORICAL, "uniqueRuns": len(keys), "e1RunsPerStrategy": dict(core_counts),
        "retainedPaymentRecords": records, "calibrationPaymentEvaluations": calibration,
        "pairedFeeReduction": savings, "pairedFeeReductionCI95": [lo, hi], "pairedMissReductionPercentagePoints": -100 * miss_diff,
        "macroRelativeFeeReduction": 1 - macro_dcab_fee / macro_immediate_fee,
        "macroMissRate": {"dcab": dcab_miss, "immediate": immediate_miss},
    }


if __name__ == "__main__":
    result = json.dumps(verify(), indent=2, sort_keys=True) + "\n"
    output = ROOT / "frontend/verification/research-data.json"
    output.write_text(result)
    print(result, end="")

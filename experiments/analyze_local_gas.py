"""Validate receipt-derived CSVs and generate local gas summaries, models, and figures."""

import argparse
import csv
import json
import math
from collections import Counter, defaultdict
from decimal import Decimal
from itertools import product
from pathlib import Path
from statistics import mean, stdev

from local_gas_figures import write_figures

SOURCE = "local_hardhat_receipt"
RECEIPT_FIELDS = ("gas_used", "effective_gas_price_wei", "transaction_fee_wei")


def read_csv(path):
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def write_csv(path, rows):
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def dimensions(row):
    return row["method"], row["recipient_state"], int(row["batch_size"]), int(row["repetition"])


def check_receipt(row, chain_id):
    gas, price, fee = (int(row[field]) for field in RECEIPT_FIELDS)
    require(gas > 0 and price >= 0 and gas * price == fee, "Invalid receipt gas or fee")
    require(row["status"] == "success" and not row.get("error"), "Unsuccessful receipt")
    require(row["measurement_source"] == SOURCE and int(row["chain_id"]) == chain_id, "Wrong receipt source")
    require(len(bytes.fromhex(row["transaction_hash"].removeprefix("0x"))) == 32
            and int(row["block_number"]) > 0, "Invalid receipt identity")
    return gas, fee


def validate(directory):
    metadata = json.loads((directory / "metadata.json").read_text(encoding="utf-8"))
    require(metadata["complete"] and not metadata["failures"], "Benchmark incomplete. Inspect metadata.json and runs.csv.")
    config = metadata["configuration"]
    method_names, states, sizes, reps = (config[k] for k in ("methods", "recipient_states", "batch_sizes", "repetitions"))
    chain_id = metadata["chain_id"]
    require(chain_id == 31337 and metadata["measurement_source"] == SOURCE, "Unexpected measurement network")
    expected = set(product(method_names, states, sizes, range(1, reps + 1)))
    runs = read_csv(directory / "runs.csv")
    tx = read_csv(directory / "transactions.csv")
    setup = read_csv(directory / "overhead.csv")
    require(expected == {dimensions(r) for r in runs} and len(runs) == len(expected), "Incomplete or duplicated run matrix")
    require(len(runs) == len({r["run_id"] for r in runs}), "Duplicate run IDs")
    require(len(setup) == metadata["counts"]["setup_transactions"], "Setup receipt count mismatch")
    require(Counter(row["operation"] for row in setup) == {
        "deploy_mock_usdc": 1, "deploy_individual": 1, "deploy_atomic_batch": 1,
        "approve_individual": 1, "approve_atomic_batch": 1, "mint_existing_recipient": max(sizes),
    }, "Unexpected setup operations")
    for row in setup:
        check_receipt(row, chain_id)

    by_run = defaultdict(list)
    for row in tx:
        by_run[row["run_id"]].append(row)
    require(set(by_run) == {run["run_id"] for run in runs}, "Run/receipt keys differ")
    grouped = defaultdict(list)
    for run in runs:
        method, state, size, _ = dimensions(run)
        run_id = run["run_id"]
        raw = sorted(by_run[run_id], key=lambda row: int(row["transaction_index"]))
        payment_counts = [size] if method == "atomic_batch" else [1] * size
        require([int(row["payment_count"]) for row in raw] == payment_counts, f"Incorrect transaction counts: {run_id}")
        require([int(row["transaction_index"]) for row in raw] == list(range(1, len(raw) + 1)), f"Incorrect transaction indexes: {run_id}")
        require(all(dimensions(row) == dimensions(run) for row in raw), f"Mismatched transaction dimensions: {run_id}")
        receipts = [check_receipt(row, chain_id) for row in raw]
        gas = sum(g for g, _ in receipts)
        fee = sum(f for _, f in receipts)
        require(run["validation_status"] == "valid" and not run["error"], f"Invalid run: {run_id}")
        require((int(run["requested_payments"]), int(run["successful_payments"]), int(run["failed_payments"])) == (size, size, 0),
                f"Invalid payment validation counts: {run_id}")
        require((int(run["payment_transaction_count"]), int(run["total_gas_used"]), int(run["total_transaction_fee_wei"]))
                == (len(raw), gas, fee), f"Run aggregation mismatch: {run_id}")
        require(abs(Decimal(run["gas_per_successful_payment"]) - Decimal(gas) / size) <= Decimal("0.0000000005"),
                f"Run gas per payment mismatch: {run_id}")
        grouped[method, state, size].append((gas, tuple(g for g, _ in receipts), len(raw)))
    expected_tx = sum(1 if m == "atomic_batch" else n for m, _, n, _ in expected)
    expected_payments = sum(n for _, _, n, _ in expected)
    counts = metadata["counts"]
    require(len(tx) == expected_tx == counts["expected_payment_transactions"] == counts["actual_payment_transactions"]
            and len(runs) == counts["expected_runs"] == counts["actual_runs"] == counts["valid_runs"]
            and counts["invalid_runs"] == 0 and counts["successful_payments"] == expected_payments,
            "Matrix totals differ from metadata")
    return metadata, grouped, setup, by_run


def summarize(metadata, grouped):
    cfg = metadata["configuration"]
    rows = []
    for state in cfg["recipient_states"]:
        previous = {}
        for size in cfg["batch_sizes"]:
            baseline = mean(gas for gas, _, _ in grouped["individual", state, size])
            for method in cfg["methods"]:
                samples = grouped[method, state, size]
                values = [gas for gas, _, _ in samples]
                total = mean(values)
                deviation = stdev(values) if len(values) > 1 else None
                transaction_count = samples[0][2]
                marginal = None
                if method in previous:
                    prev_size, prev_total = previous[method]
                    marginal = (total - prev_total) / (size - prev_size)
                previous[method] = size, total
                rows.append({
                    "method": method, "recipient_state": state, "batch_size": size, "sample_count": len(values),
                    "total_gas_mean": total, "total_gas_min": min(values), "total_gas_max": max(values),
                    "total_gas_sample_stddev": deviation,
                    "gas_per_payment_mean": total / size, "gas_per_payment_min": min(values) / size,
                    "gas_per_payment_max": max(values) / size,
                    "gas_per_payment_sample_stddev": None if deviation is None else deviation / size,
                    "payment_transaction_count": transaction_count,
                    "gas_reduction_vs_individual_pct": 100 * (baseline - total) / baseline,
                    "transaction_reduction_vs_individual_pct": 100 * (size - transaction_count) / size,
                    "marginal_gas_per_added_payment": marginal,
                    "all_repeated_receipt_gas_sequences_equal": len({sample[1] for sample in samples}) == 1,
                })
    return rows


def metrics(points, predict):
    residuals = [y - predict(x) for x, y in points]
    sse = sum(r * r for r in residuals)
    average = mean(y for _, y in points)
    sst = sum((y - average) ** 2 for _, y in points)
    return {
        "sample_count": len(points),
        "r_squared": 1 - sse / sst if sst else None,
        "mae_gas": mean(abs(r) for r in residuals),
        "rmse_gas": math.sqrt(sse / len(points)),
        "max_absolute_error_gas": max(map(abs, residuals)),
        "max_relative_error_pct": max(abs(r) / y for r, (_, y) in zip(residuals, points)) * 100,
    }


def fit(points):
    x_bar = mean(x for x, _ in points)
    y_bar = mean(y for _, y in points)
    beta = sum((x - x_bar) * (y - y_bar) for x, y in points) / sum((x - x_bar) ** 2 for x, _ in points)
    return y_bar - beta * x_bar, beta


def model(points):
    alpha, beta = fit(points)
    predict = lambda n: alpha + beta * n
    result = {
        "alpha_gas": alpha, "beta_gas_per_payment": beta,
        "in_sample": metrics(points, predict),
        "residuals_gas_by_batch_size": {str(x): y - predict(x) for x, y in points},
    }
    validation = [(x, y) for x, y in points if x in (5, 50)]
    training = [(x, y) for x, y in points if x not in (5, 50)]
    if len(validation) == 2 and len(training) >= 2:
        train_alpha, train_beta = fit(training)
        result["held_out"] = {
            "train_batch_sizes": [x for x, _ in training], "validation_batch_sizes": [x for x, _ in validation],
            "alpha_gas": train_alpha, "beta_gas_per_payment": train_beta,
            **metrics(validation, lambda n: train_alpha + train_beta * n),
        }
    return result


def gas_profile(metadata, summary, grouped):
    states = {}
    for state in metadata["configuration"]["recipient_states"]:
        individual = {str(r["batch_size"]): r["total_gas_mean"] for r in summary
                      if r["method"] == "individual" and r["recipient_state"] == state}
        atomic = {str(r["batch_size"]): r["total_gas_mean"] for r in summary
                  if r["method"] == "atomic_batch" and r["recipient_state"] == state}
        individual_cost = individual["1"]
        observed = [int(n) for n in atomic if atomic[n] < individual[n]]
        states[state] = {
            "initial_recipient_balance_base_units": (
                "0" if state == "fresh" else str(int(Decimal(metadata["configuration"]["existing_recipient_balance"])
                                                   * 10 ** metadata["configuration"]["token_decimals"]))),
            "individual": {
                "measured_total_gas_by_payment_count": individual,
                "measured_single_payment_gas": individual_cost,
                "observed_receipt_gas_min": min(g for (m, s, _), samples in grouped.items() if m == "individual" and s == state
                                                for _, seq, _ in samples for g in seq),
                "observed_receipt_gas_max": max(g for (m, s, _), samples in grouped.items() if m == "individual" and s == state
                                                for _, seq, _ in samples for g in seq),
                "linear_through_origin_using_measured_single_payment": {
                    "beta_gas_per_payment": individual_cost,
                    "evaluation": metrics([(int(n), y) for n, y in individual.items() if n != "1"],
                                          lambda n: n * individual_cost),
                },
            },
            "atomic_batch": {
                "measured_total_gas_by_payment_count": atomic,
                "linear_model": model([(int(n), y) for n, y in atomic.items()]),
                "observed_break_even_size_vs_individual": min(observed, default=None),
            },
        }
    return {
        "schema_version": 1,
        "measurement_source": SOURCE,
        "network_chain_id": metadata["chain_id"],
        "unit": "gas",
        "compiler": metadata["compiler"],
        "local_network_hardfork": metadata["measured_state"]["hardfork"],
        "supported_measured_batch_sizes": metadata["configuration"]["batch_sizes"],
        "recipient_states": states,
        "estimation_rules": {
            "atomic_batch_at_measured_size": "Use the measured mean lookup value.",
            "atomic_batch_between_measured_sizes": "Piecewise linear interpolation between adjacent measured sizes. Round up to whole gas units and label as an estimate.",
            "atomic_batch_outside_measured_range": "Unsupported. Do not extrapolate.",
            "individual_at_unmeasured_size": "Estimate as measured single-payment gas multiplied by the payment count. Measured totals may differ with calldata.",
            "mixed_recipient_state": "Unsupported by this profile.",
        },
        "assumptions": [metadata["initial_state"], metadata["allowance"]["policy"],
                        "Distinct recipients, fixed payment amount and deterministic calldata prefixes.",
                        "Source hashes and workload parameters are recorded in results/local-gas/metadata.json."],
        "limitations": metadata["limitations"] + ["Gas estimates can change with calldata and state; observed model errors are not upper bounds."],
    }


def verify_repeat(other, metadata, by_run, setup):
    repeated, _, repeated_setup, repeated_by_run = validate(other)
    for key in ("source_sha256", "configuration", "compiler", "measured_state", "allowance",
                "node_version", "hardhat_version", "ethers_version"):
        require(metadata[key] == repeated[key], f"Reproduction differs in {key}")
    def signature(mapping):
        return {key: [(int(r["transaction_index"]), int(r["gas_used"]), int(r["payment_count"]))
                      for r in sorted(rows, key=lambda row: int(row["transaction_index"]))]
                for key, rows in mapping.items()}
    require(signature(by_run) == signature(repeated_by_run), "Repeated payment receipt gas differs")
    require([(r["operation"], r["gas_used"]) for r in setup] ==
            [(r["operation"], r["gas_used"]) for r in repeated_setup], "Repeated setup receipt gas differs")
    return {"verified": True, "payment_receipts_compared": sum(map(len, by_run.values())),
            "setup_receipts_compared": len(setup), "second_run_started_at_utc": repeated["started_at_utc"],
            "comparison": "Matched source hashes, configuration, tool versions, validated run matrix and ordered gas per receipt."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results-dir", type=Path, default=Path("results/local-gas"))
    parser.add_argument("--profile", type=Path, default=Path("data/gas-profiles/local-gas-profile.json"))
    parser.add_argument("--compare", type=Path, help="Validate receipt gas against a second independent benchmark output.")
    args = parser.parse_args()
    metadata, grouped, setup, by_run = validate(args.results_dir)
    summary = summarize(metadata, grouped)
    profile = gas_profile(metadata, summary, grouped)
    primary_setup = {row["operation"]: int(row["gas_used"]) for row in setup
                     if row["operation"] != "mint_existing_recipient"}
    seeded = [int(row["gas_used"]) for row in setup if row["operation"] == "mint_existing_recipient"]
    analysis = {
        "schema_version": 1,
        "counts": metadata["counts"],
        "all_repeated_receipt_gas_sequences_equal": all(row["all_repeated_receipt_gas_sequences_equal"] for row in summary),
        "setup_gas_by_operation": primary_setup,
        "recipient_seeding_gas": {"receipt_count": len(seeded), "total_gas": sum(seeded), "gas_per_recipient_mean": mean(seeded)},
        "first_use_assuming_existing_executor": "Add one method-specific approval to total execution gas if the payer needs to approve. Direct transfers require no approval.",
    }
    if args.compare:
        analysis["independent_repetition"] = verify_repeat(args.compare, metadata, by_run, setup)
    write_csv(args.results_dir / "summary.csv", summary)
    write_json(args.results_dir / "analysis.json", analysis)
    write_json(args.profile, profile)
    write_figures(args.results_dir / "figures", summary, profile)
    print(f"Validated {metadata['counts']['actual_runs']} runs and {metadata['counts']['actual_payment_transactions']} payment receipts")
    for state, data in profile["recipient_states"].items():
        print(f"  {state}: observed break-even size {data['atomic_batch']['observed_break_even_size_vs_individual']}")
    if args.compare:
        print("  Second benchmark: identical payment and setup receipt gas")


if __name__ == "__main__":
    main()

"""Analyze one benchmark run/network directory without changing immutable receipts."""

import argparse
from collections import defaultdict
from decimal import Decimal, localcontext
import json
from pathlib import Path
from statistics import median


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def ratio(numerator, denominator):
    if numerator is None or not denominator:
        return None
    with localcontext() as ctx:
        ctx.prec = 80
        return str(Decimal(numerator) / Decimal(denominator))


def metrics(records, requested):
    payments = [row for row in records if row["transaction_type"] == "payment"]
    setup = [row for row in records if row["transaction_type"] == "setup"]
    successful = sum(row["logical_payment_count"] for row in payments if row["status"] == "success")
    latency = [row["receipt_observation_latency_ms"] for row in payments
               if row["receipt_observation_latency_ms"] is not None]
    def total(rows, field):
        return sum(int(row[field]) for row in rows) if all(row[field] is not None for row in rows) else None

    gas = total(payments, "gas_used")
    execution = total(payments, "execution_fee_wei")
    known = total(payments, "known_fee_subtotal_wei")
    exact = total(payments, "total_fee_wei") if payments else None
    return {
        "requested_logical_payments": requested, "receipt_successful_logical_payments": successful,
        "payment_success_rate": ratio(successful, requested),
        "payment_transactions": len(payments), "setup_transactions": len(setup),
        "total_execution_gas": str(gas), "gas_per_successful_payment": ratio(gas, successful),
        "execution_fee_wei": str(execution), "execution_fee_per_successful_payment_wei": ratio(execution, successful),
        "known_fee_subtotal_wei": str(known), "known_fee_subtotal_per_successful_payment_wei": ratio(known, successful),
        "exact_fee_receipt_count": sum(row["total_fee_wei"] is not None for row in payments),
        "exact_total_fee_wei": str(exact) if exact is not None else None,
        "exact_total_fee_per_successful_payment_wei": ratio(exact, successful),
        "setup_execution_fee_wei": str(total(setup, "execution_fee_wei")),
        "setup_known_fee_subtotal_wei": str(total(setup, "known_fee_subtotal_wei")),
        "receipt_observation_latency_ms_samples": latency,
        "mean_receipt_observation_latency_ms": ratio(sum(latency), len(latency)),
        "median_receipt_observation_latency_ms": str(median(list(map(Decimal, latency)))) if latency else None,
    }


def analyze(folder):
    metadata = load(folder / "metadata.json")
    journal = load(folder / "journal.json")
    require(journal["metadata"] == metadata, "Metadata and journal differ")
    exports = defaultdict(list)
    for path in sorted((folder / "transactions").glob("*.json")):
        row = load(path)
        require(all(row[key] == metadata[key] for key in ("network", "chain_id", "run_id", "measurement_source")),
                f"Receipt provenance differs: {path.name}")
        require(int(row["gas_used"]) * int(row["effective_gas_price_wei"]) == int(row["execution_fee_wei"]),
                f"Execution fee arithmetic mismatch: {path.name}")
        exact = row["total_fee_wei"]
        require(exact is None or int(exact) == int(row["known_fee_subtotal_wei"]), "Exact total differs from component sum")
        if metadata["network"] == "baseSepolia":
            extra = [row["l1_data_fee_wei"], row["operator_fee_wei"]]
            require(int(row["known_fee_subtotal_wei"]) == int(row["execution_fee_wei"]) +
                    sum(int(part) for part in extra if part is not None), "Base subtotal differs from available fee components")
            require((exact is None) == any(part is None for part in extra), "Incorrect Base exact total availability")
        exports[row["experiment_id"]].append(row)

    receipts_exported = sum(map(len, exports.values()))
    runs, successful_groups = [], defaultdict(list)
    per_repetition = {}
    for experiment in journal["experiments"]:
        key = experiment["experiment_id"]
        state, count, repetition, method = key.split("-")
        count, repetition = int(count), int(repetition)
        rows = sorted(exports.pop(key, []), key=lambda row: row["step_index"])
        require(len(rows) == len({row["step_index"] for row in rows}), "Duplicate step record")
        for row in rows:
            step = experiment["steps"][row["step_index"]]["step"]
            require(row["transaction_hash"] == step["transaction_hash"]
                    and row["block_hash"] == step["receipt"]["block_hash"], "Raw receipt and journal differ")
        result = metrics(rows, count)
        if experiment["status"] == "complete":
            require(len(rows) == len(experiment["steps"]) and all(row["status"] == "success" for row in rows)
                    and result["receipt_successful_logical_payments"] == count, f"Incomplete receipts: {key}")
            successful_groups[state, count, method].extend(rows)
            per_repetition[state, count, repetition, method] = result
        runs.append({"experiment_id": key, "network": metadata["network"], "method": method,
                     "recipient_state": state, "batch_size": count, "repetition": repetition,
                     "validation_status": experiment["status"], **result})
    require(not exports, "Unexpected experiment IDs in raw receipts")

    def saving(individual, batch, field):
        base, candidate = individual[field], batch[field]
        return ratio(int(base) - int(candidate), int(base)) if base is not None and candidate is not None else None

    summary = []
    for (state, size, method), rows in sorted(successful_groups.items()):
        match = []
        for (s, n, rep, m), result in per_repetition.items():
            if (s, n, m) != (state, size, method) or method != "atomic_batch":
                continue
            baseline = per_repetition.get((s, n, rep, "individual"))
            if baseline:
                match.append({"repetition": rep, "execution_gas_saving_fraction": saving(baseline, result, "total_execution_gas"),
                              "execution_fee_saving_fraction": saving(baseline, result, "execution_fee_wei"),
                              "exact_fee_saving_fraction": saving(baseline, result, "exact_total_fee_wei")})
        repetitions = sum((s, n, m) == (state, size, method) for s, n, _, m in per_repetition)
        summary.append({"network": metadata["network"], "recipient_state": state, "batch_size": size, "method": method,
                        "completed_repetitions": repetitions, "matched_batch_savings": match,
                        **metrics(rows, size * repetitions)})
    report = {"schema_version": 1, "network": metadata["network"], "measurement_source": metadata["measurement_source"],
              "run_id": metadata["run_id"], "completed_experiments": sum(r["validation_status"] == "complete" for r in runs),
              "expected_experiments": len(runs), "receipt_records": receipts_exported, "groups": summary}
    for name, payload in (("runs.json", runs), ("summary.json", report)):
        (folder / name).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"{report['completed_experiments']}/{report['expected_experiments']} verified experiments, {len(summary)} summary groups")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Network directory containing benchmark metadata and journal")
    analyze(parser.parse_args().folder)

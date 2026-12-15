"""Validate the completed dual-chain benchmark offline and publish derived artifacts."""
import csv
from datetime import datetime
from hashlib import sha256
from itertools import product
import json
from math import ceil
from pathlib import Path
import re
from statistics import mean, median, stdev, quantiles

from analyze_testnet_benchmark import load, metrics, ratio, require

SOURCE = Path("results/testnet-benchmark/adaptivepay-full-001")
OUT = Path("results/testnet-analysis")
CONFIG = Path("experiments/testnet-benchmark.config.json")
SIZES = [1, 2, 5, 10]
STATES = ["fresh", "existing"]
METHODS = ["individual", "atomic_batch"]
AMOUNT = 10_000_000
NETWORKS = {"sepolia": ("sepolia", 11155111), "baseSepolia": ("base-sepolia", 84532)}
PROFILE = Path("data/gas-profiles/local-gas-profile.json")
COMPONENTS = ("execution_fee_wei", "l1_data_fee_wei", "operator_fee_wei",
              "known_fee_subtotal_wei", "total_fee_wei", "operator_fee_historical_estimate_wei")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def dump(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def table(path, rows):
    with path.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def moment(s):
    return datetime.fromisoformat(s)


def stats(values):
    v = sorted(values)
    return dict(n=len(v), mean=mean(v), median=median(v), min=v[0], max=v[-1],
                sd=stdev(v) if len(v) > 1 else 0, p95=v[ceil(.95 * len(v)) - 1],
                iqr=quantiles(v, n=4, method="inclusive")[2]-quantiles(v, n=4, method="inclusive")[0]
                if len(v) > 1 else 0)


def audit(network, folder, chain_id):
    folder = SOURCE / folder
    paths = [folder / "metadata.json", folder / "journal.json", *sorted((folder / "transactions").glob("*.json"))]
    md, j = map(load, paths[:2])
    require(md == j["metadata"] and md["config"] == load(CONFIG), f"{network}: metadata")
    require((md["network"], md["chain_id"], md["run_id"], md["measurement_source"]) ==
            (network, chain_id, SOURCE.name, "public_testnet_receipt"), f"{network}: provenance")
    rows = {(r["experiment_id"], r["step_index"]): r for r in map(load, paths[2:])}
    require(len(rows) == len(paths) - 2 == 288, f"{network}: receipt cardinality")
    matrix = {f"{s}-{n}-{rep}-{m}" for s, n, rep, m in product(STATES, SIZES, range(1, 4), METHODS)}
    experiments = j["experiments"]
    require(len(experiments) == len(matrix) == 48 and {e["experiment_id"] for e in experiments} == matrix,
            f"{network}: experiment matrix")
    visited, runs, hashes, ids, recipients = [], [], set(), set(), set()
    payer_balance = int(j["initial_payer_token_balance"])
    last_nonce = -1
    last_allowance = {}
    for e in experiments:
        key = e["experiment_id"]
        state, count, rep, method = key.split("-")
        n, rep = int(count), int(rep)
        require(e["status"] == "complete" and e["error"] is None, key)
        ops = ([f"mint-{i}" for i in range(n)] if state == "existing" else []) + ["approve"] + (
            [f"payment-{i}" for i in range(n)] if method == "individual" else ["payment-batch"])
        require(len(ops) == len(e["steps"]), key)
        trial, prior = [], None
        spender = md["addresses"]["i" if method == "individual" else "b"]
        for index, (op, entry) in enumerate(zip(ops, e["steps"])):
            r = rows.pop((key, index))
            step = entry["step"]
            before, after = entry["before"], entry["after"]
            paid = op.startswith("payment")
            require((r["network"], r["chain_id"], r["run_id"], r["measurement_source"], r["sender"],
                     r["method"], r["recipient_state"], r["batch_size"], r["repetition"]) ==
                    (network, chain_id, SOURCE.name, md["measurement_source"], md["payer"], method, state, n, rep), key)
            require(step["receipt"] and all(r[k] == v for k, v in step["receipt"].items())
                    and r["status"] == "success" and r["operation"] == step["name"] == op
                    and r["nonce"] == step["nonce"] > last_nonce
                    and r["initial_state"] == before and r["final_state"] == after
                    and r["transaction_type"] == ("payment" if paid else "setup"), key)
            last_nonce = r["nonce"]
            tx = r["transaction_hash"]
            require(re.fullmatch(r"0x[0-9a-f]{64}", tx) and tx not in hashes and
                    re.fullmatch(r"0x[0-9a-f]{64}", r["block_hash"]) and int(r["block_number"]) > 0, key)
            hashes.add(tx)
            gas, price, execution = (int(r[k]) for k in ("gas_used", "effective_gas_price_wei", "execution_fee_wei"))
            require(0 < gas <= int(r["gas_limit"]) and price > 0 and execution == gas * price, key)
            fee = [r["l1_data_fee_wei"], r["operator_fee_wei"]]
            require(all(r[k] is None or int(r[k]) >= 0 for k in COMPONENTS), key)
            require(int(r["known_fee_subtotal_wei"]) == execution + sum(int(v) for v in fee if v is not None), key)
            expected_total = r["known_fee_subtotal_wei"] if network == "sepolia" or all(v is not None for v in fee) else None
            require(r["total_fee_wei"] == expected_total, key)
            if network == "baseSepolia":
                require(int(r["raw_rpc_fee_fields"]["l1Fee"], 16) == int(r["l1_data_fee_wei"]), key)
            require(int(before["payer"]) == payer_balance and (prior is None or prior == before), key)
            if prior is None:
                require(len(before["recipients"]) == len(before["processed"]) == n
                        and not any(map(int, before["recipients"].values())) and not any(before["processed"].values())
                        and (spender not in last_allowance or before["allowance"] == last_allowance[spender]), key)
            expected = {**before, "recipients": dict(before["recipients"]), "processed": dict(before["processed"])}
            amount = int(r["amount_base_units"])
            dest, pids = r["recipient_addresses"], r["payment_ids"]
            if paid:
                k = n if method == "atomic_batch" else 1
                require(amount == AMOUNT and r["logical_payment_count"] == len(dest) == len(pids) == k
                        and len(set(dest)) == len(set(pids)) == k and not (set(dest) & recipients or set(pids) & ids)
                        and step["to"] == spender, key)
                payer_balance -= amount * k
                expected["payer"] = str(payer_balance)
                expected["allowance"] = str(int(before["allowance"]) - amount * k)
                require(int(expected["allowance"]) > 0 and payer_balance >= 0, key)
                for addr, pid in zip(dest, pids):
                    require(re.fullmatch(r"0x[0-9a-fA-F]{64}", pid) and before["processed"][pid] is False
                            and int(before["recipients"][addr]) == (0 if state == "fresh" else 1_000_000), key)
                    expected["recipients"][addr] = str(int(before["recipients"][addr]) + amount)
                    expected["processed"][pid] = True
                ids.update(pids)
                recipients.update(dest)
            else:
                require(r["logical_payment_count"] == 0 and not pids and len(dest) == 1 and step["to"] == md["addresses"]["t"], key)
                if op == "approve":
                    require(dest == [spender] and amount == AMOUNT * n + 1, key)
                    expected["allowance"] = str(amount)
                else:
                    require(amount == 1_000_000 and before["recipients"][dest[0]] == "0", key)
                    expected["recipients"][dest[0]] = str(amount)
            require(after == expected, f"{key}: state transition {op}")
            prior = after
            start, end = (r[k] for k in ("submission_started_at_utc", "receipt_observed_at_utc"))
            require(start == step["submission_started_at_utc"] and end == step["receipt_observed_at_utc"]
                    and not r["receipt_recovered"] and not entry["recovered"] and
                    round((moment(end) - moment(start)).total_seconds() * 1000) == r["receipt_observation_latency_ms"] >= 0, key)
            trial.append(r)
        require(all(prior["processed"].values()) and prior["allowance"] == "1", key)
        last_allowance[spender] = prior["allowance"]
        visited.extend(trial)
        result = metrics(trial, n)
        pay = [r for r in trial if r["transaction_type"] == "payment"]
        all_fee = sum(int(r["execution_fee_wei"]) for r in trial)
        runs.append(dict(network=network, experiment_id=key, state=state, size=n, method=method, repetition=rep,
                         gas=int(result["total_execution_gas"]), setup_gas=sum(int(r["gas_used"]) for r in trial if r not in pay),
                         execution_wei=result["execution_fee_wei"], inclusive_execution_wei=str(all_fee),
                         execution_per_payment_wei=ratio(int(result["execution_fee_wei"]),n),
                         inclusive_execution_per_payment_wei=ratio(all_fee,n),
                         known_wei=result["known_fee_subtotal_wei"], exact_wei=result["exact_total_fee_wei"],
                         inclusive_known_wei=str(sum(int(r["known_fee_subtotal_wei"]) for r in trial)),
                         inclusive_exact_wei=str(sum(int(r["total_fee_wei"]) for r in trial)) if all(r["total_fee_wei"] is not None for r in trial) else None,
                         group_payment_ms=round((moment(pay[-1]["receipt_observed_at_utc"])-moment(pay[0]["submission_started_at_utc"])).total_seconds()*1000)))
    require(not rows and len(ids) == len(recipients) == 216 and int(j["initial_payer_token_balance"]) - payer_balance == len(ids)*AMOUNT, network)
    return visited, runs, paths


def fit(points):
    x, y = zip(*points)
    beta = sum((a-mean(x))*(b-mean(y)) for a,b in points) / sum((a-mean(x))**2 for a in x)
    return mean(y)-beta*mean(x), beta


def main():
    all_rows, runs, sources = [], [], {str(p): digest(p) for p in (CONFIG, PROFILE, Path("scripts/accept_testnet_full.py"),
                 Path("scripts/analyze_testnet_benchmark.py"), Path("scripts/verify_full_calldata.mjs"), Path("scripts/lib/benchmark-testnet/execution.ts"))}
    accepted, groups, local_comparison, latency, fees = {}, [], [], [], []
    lp = load(PROFILE)["recipient_states"]
    profiles = {}
    for network, (folder, chain_id) in NETWORKS.items():
        rows, rr, paths = audit(network, folder, chain_id)
        all_rows += rows
        runs += rr
        sources.update({str(p): digest(p) for p in paths})
        pay = [r for r in rows if r["transaction_type"] == "payment"]
        coverage = {k: sum(r[k] is not None for r in rows) for k in COMPONENTS}
        accepted[network] = dict(chain_id=chain_id, experiments=len(rr), receipts=len(rows),
            payment_transactions=len(pay), setup_transactions=len(rows)-len(pay), successful=sum(r["logical_payment_count"] for r in pay),
            failed=0, amount_base_units=str(sum(r["logical_payment_count"]*int(r["amount_base_units"]) for r in pay)),
            first_block=min(int(r["block_number"]) for r in rows), last_block=max(int(r["block_number"]) for r in rows),
            start=min(r["submission_started_at_utc"] for r in rows), end=max(r["receipt_observed_at_utc"] for r in rows), coverage=coverage)
        for scope, subset in [("payment", pay), ("setup", [r for r in rows if r["transaction_type"] == "setup"]), ("inclusive", rows)]:
            for field in COMPONENTS:
                values = [int(r[field]) for r in subset if r[field] is not None]
                fees.append(dict(network=network, scope=scope, component=field, available=len(values), receipts=len(subset),
                                 observed_sum_wei=str(sum(values)) if values else None))
        for m in METHODS:
            mr = [r for r in pay if r["method"] == m]
            for scope, data in [("transaction", [r["receipt_observation_latency_ms"] for r in mr]),
                                ("payment_group", [r["group_payment_ms"] for r in rr if r["method"] == m])]:
                latency.append(dict(network=network, method=m, scope=scope, **stats(data)))
        states = {}
        for state in STATES:
            modes = {}
            for m in METHODS:
                points = []
                for n in SIZES:
                    cell = [r for r in rr if (r["state"], r["size"], r["method"]) == (state,n,m)]
                    base = [r for r in rr if (r["state"], r["size"], r["method"]) == (state,n,"individual")]
                    gs = stats([r["gas"] for r in cell])
                    measured = gs["mean"]
                    points.append((n, measured))
                    ngas = lp[state]["individual"]["measured_single_payment_gas"]*n if m == "individual" else lp[state]["atomic_batch"]["measured_total_gas_by_payment_count"][str(n)]
                    local_comparison.append(dict(network=network, state=state, size=n, method=m, local_gas=ngas,
                        measured_gas=measured, absolute_error=abs(ngas-measured), relative_error=abs(ngas-measured)/measured, ratio=ngas/measured))
                    fee_sum = lambda field, vals=cell: sum(int(r[field]) for r in vals)
                    exact = all(r["exact_wei"] is not None for r in cell)
                    other = [r for r in rr if (r["state"], r["size"], r["method"]) == ("existing",n,m)]
                    groups.append(dict(network=network,state=state,size=n,method=m,**{f"gas_{k}":v for k,v in gs.items()},
                        gas_per_payment=measured/n, fresh_gas_premium_per_payment=(measured-mean(r["gas"] for r in other))/n if state=="fresh" else None,
                        setup_gas_mean=mean(r["setup_gas"] for r in cell),inclusive_gas_mean=mean(r["setup_gas"]+r["gas"] for r in cell),
                        execution_sum_wei=str(fee_sum("execution_wei")),known_sum_wei=str(fee_sum("known_wei")),exact_sum_wei=str(fee_sum("exact_wei")) if exact else None,
                        inclusive_known_sum_wei=str(fee_sum("inclusive_known_wei")),inclusive_exact_sum_wei=str(fee_sum("inclusive_exact_wei")) if exact else None,
                        inclusive_execution_sum_wei=str(fee_sum("inclusive_execution_wei")),
                        execution_per_payment_wei=ratio(fee_sum("execution_wei"),3*n),
                        known_per_payment_wei=ratio(fee_sum("known_wei"),3*n),
                        exact_per_payment_wei=ratio(fee_sum("exact_wei"),3*n) if exact else None,
                        inclusive_execution_per_payment_wei=ratio(fee_sum("inclusive_execution_wei"),3*n),
                        inclusive_known_per_payment_wei=ratio(fee_sum("inclusive_known_wei"),3*n),
                        inclusive_exact_per_payment_wei=ratio(fee_sum("inclusive_exact_wei"),3*n) if exact else None,
                        execution_saving=1-fee_sum("execution_wei")/fee_sum("execution_wei",base),
                        exact_saving=1-fee_sum("exact_wei")/fee_sum("exact_wei",base) if exact else None,
                        gas_saving=1-measured/mean(r["gas"] for r in base), transaction_reduction=1-1/n if m=="atomic_batch" else 0))
                if m=="atomic_batch":
                    a,b = fit(points)
                    errors = [abs(y-(a+b*x)) for x,y in points]
                    held = []
                    for x,y in points:
                        aa,bb = fit([(xx,yy) for xx,yy in points if xx!=x])
                        held.append(dict(size=x, actual=y, prediction=aa+bb*x, absolute_error=abs(y-(aa+bb*x))))
                    modes[m] = dict(lookup={x:round(y) for x,y in points}, alpha=a,beta=b,fit_mae=mean(errors),
                                    held_out=held, held_out_mae=mean(r["absolute_error"] for r in held))
                else:
                    single = [y/x for x,y in points]
                    modes[m] = dict(single=round(mean(single)), per_payment_by_size=dict(zip(SIZES,single)),
                        fit_mae_per_payment=mean(abs(y-mean(single)) for y in single),
                        held_out_mae_per_payment=mean(abs(y-mean(single[:i]+single[i+1:])) for i,y in enumerate(single)))
            states[state]=modes
        profiles[folder] = dict(network=network, measurement_source="public_testnet_receipt", sizes=SIZES,
                                repetitions=3, states=states, extrapolation="not implemented in E5",
                                mixed_recipient_states="approximate count-weighted homogeneous lookup")
    fingerprint = sha256(json.dumps({k:v for k,v in sources.items() if k.startswith(str(SOURCE))},sort_keys=True).encode()).hexdigest()
    acceptance = dict(status="accepted_offline", run_id=SOURCE.name, dataset_sha256=fingerprint, networks=accepted,
                      source_sha256=sources, scope="Stored receipts and journal. Event logs were validated at execution by the runner and are not retained verbatim; offline checks IDs and state transitions.")
    OUT.mkdir(parents=True, exist_ok=True)
    dump(OUT/"acceptance.json",acceptance)
    for folder, profile in profiles.items():
        dump(Path(f"data/gas-profiles/{folder}-gas-profile.json"),{**profile,"dataset_sha256":fingerprint})
    keys = ["network","chain_id","experiment_id","method","batch_size","recipient_state","repetition","step_index",
            "operation","transaction_type","transaction_hash","block_number","nonce","logical_payment_count","amount_base_units",
            "gas_used","effective_gas_price_wei",*COMPONENTS,"receipt_observation_latency_ms","explorer_transaction_url"]
    table(OUT/"transactions.csv",[{k:r[k] for k in keys} for r in all_rows])
    for name, data in [("runs",runs),("scenario_summary",groups),("local_comparison",local_comparison),
                       ("fee_components",fees),("latency_summary",latency)]:
        table(OUT/f"{name}.csv",data)
    summary = {}
    for net in NETWORKS:
        samples = [r for r in local_comparison if r["network"]==net]
        payments = [r for r in all_rows if r["network"]==net and r["transaction_type"]=="payment"]
        summary[net] = dict(local_mae=mean(r["absolute_error"] for r in samples),local_mape=mean(r["relative_error"] for r in samples),
            price_wei=stats([int(r["effective_gas_price_wei"]) for r in payments]),
            gas_break_even={s:next((g["size"] for g in groups if g["network"]==net and g["state"]==s and g["method"]=="atomic_batch" and g["gas_saving"]>0),None) for s in STATES})
    dump(OUT/"analysis.json",dict(dataset_sha256=fingerprint,networks=accepted,groups=groups,latency=latency,fees=fees,summary=summary,
        transactions=[{k:r[k] for k in keys if k not in ("nonce",)} for r in all_rows]))
    print(sum(v["experiments"] for v in accepted.values()), "complete experiments;", len(all_rows), "receipts;", fingerprint)


if __name__ == "__main__":
    main()

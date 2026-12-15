"""Render the final testnet and E5 vector charts from derived artifacts."""
import json
from pathlib import Path

from figures import Figure, axes, legend, COLORS, INK

A = "results/testnet-analysis/analysis.json"
E = "results/scheduler-calibration/analysis.json"
L = "data/gas-profiles/local-gas-profile.json"
NETWORKS = ["Local Hardhat", "Ethereum Sepolia", "Base Sepolia"]


def render_final(directory):
    a, e, local = (json.loads(Path(p).read_text()) for p in (A, E, L))
    groups = {(r["network"],r["state"],r["size"],r["method"]):r for r in a["groups"]}
    f = Figure(510,194)
    sizes = [1,2,5,10]
    for i, state in enumerate(("fresh","existing")):
        x = 43 + i*245
        y = axes(f,x,31,193,57,[0,100,200,300],f"{state.title()} · thousand gas per payment")
        for network, color in zip((None,"sepolia","baseSepolia"),COLORS):
            xx = [x+10+j*56 for j in range(4)]
            vals = []
            for q, n in enumerate(sizes):
                if network:
                    cell = groups[network,state,n,"atomic_batch"]
                    mid, low, high = (cell[f"gas_{k}"]/n/1000 for k in ("mean","min","max"))
                    f.line(xx[q],y(low),xx[q],y(high),color,1)
                else:
                    mid = local["recipient_states"][state]["atomic_batch"]["measured_total_gas_by_payment_count"][str(n)]/n/1000
                vals.append(mid)
                f.dot(xx[q],y(mid),color,3.2 if network is None else 1.8)
                if q:
                    f.line(xx[q-1],y(vals[q-1]),xx[q],y(mid),color,1)
            for p,n in zip(xx,sizes):
                f.text(p,100,str(n),8,"center")
    legend(f,NETWORKS,COLORS,113,[100,110,100])
    y=axes(f,43,137,193,37,[0,200,400,600],"Fresh, size 10 · gwei per payment")
    for i,net in enumerate(("sepolia","baseSepolia")):
        for j,method in enumerate(("individual","atomic_batch")):
            v=int(groups[net,"fresh",10,method]["execution_sum_wei"])/30/1e9
            x=68+i*88+j*26
            f.box(x,y(v),20,y(0)-y(v),COLORS[j])
            f.text(x+10,y(v)-2,f"{v:.0f}",7,"center")
        f.text(92+i*88,186,NETWORKS[i+1],8,"center")
    y=axes(f,289,137,193,37,[0,10,20,30],"Client receipt observation · seconds")
    for i,net in enumerate(("sepolia","baseSepolia")):
        for j,method in enumerate(("individual","atomic_batch")):
            row=next(r for r in a["latency"] if (r["network"],r["method"],r["scope"])==(net,method,"transaction"))
            x=314+i*88+j*26
            f.box(x,y(row["median"]/1000),18,y(0)-y(row["median"]/1000),COLORS[j])
            f.line(x+9,y(row["median"]/1000),x+9,y(row["p95"]/1000),INK,.85)
            f.line(x+5,y(row["p95"]/1000),x+13,y(row["p95"]/1000),INK,.85)
        f.text(338+i*88,186,NETWORKS[i+1],8,"center")
    for x,label,color in zip((341,411),("Individual","Atomic batch"),COLORS):
        f.dot(x,111,color)
        f.text(x+6,113,label)
    f.write(directory/"testnet-full.pdf")

    f=Figure(510,104)
    observed={r["component"]:r for r in a["fees"] if r["network"]=="baseSepolia" and r["scope"]=="payment"}
    f.text(10,15,"Base Sepolia payment receipts · fee components and coverage",11)
    for i,(label,key) in enumerate([("Execution","execution_fee_wei"),("L1 data","l1_data_fee_wei"),("Operator","operator_fee_wei"),
                                    ("Known subtotal","known_fee_subtotal_wei"),("Exact total","total_fee_wei")]):
        r=observed[key];yy=31+i*15
        f.box(10,yy-10,490,13,"#eef4f4" if i%2==0 else "#f8f9f9")
        f.text(15,yy,label,9)
        value=r["observed_sum_wei"]
        f.text(385,yy,f"{int(value):,} wei" if value is not None else "Unavailable",9,"right")
        f.text(491,yy,f'{r["available"]}/{r["receipts"]} receipts',9,"right")
    f.write(directory/"base-fee-components.pdf")

    f=Figure(510,224)
    y=axes(f,42,30,447,58,[0,15,30,45,60],"E5: DCAB paired modeled execution fee saving vs Immediate (%)")
    cases=["dense","sparse-tight","volatile-loose","busy-mixed"]
    for i,name in enumerate(cases):
        for j,model in enumerate(("local_control","base_calibrated")):
            row=next(r for r in e["contrasts"] if (r["scenario"],r["model"])==(name,model))
            value=row["pairedFeeSaving"]*100
            x=73+i*110+j*21
            f.box(x,y(value),17,y(0)-y(value),COLORS[j])
            f.text(x+8,y(value)-3,f"{value:.1f}",7,"center")
        f.text(91+i*110,99,name,8,"center")
    legend(f,["Local-model control","Base-calibrated simulation"],COLORS,110,[130,170])
    policies=["immediate","fixed_size","fixed_window","dcab"]
    y=axes(f,42,143,447,53,[0,100,200,300],"Base-calibrated model · thousand gwei per arrival")
    for i,name in enumerate(cases):
        for j,policy in enumerate(policies):
            row=next(r for r in e["groups"] if (r["scenario"],r["model"],r["strategy"])==(name,"base_calibrated",policy))
            value=row["costGwei"]/1000
            x=65+i*110+j*17
            f.box(x,y(value),14,y(0)-y(value),COLORS[j])
        f.text(96+i*110,207,name,8,"center")
    legend(f,["Immediate","Fixed-size","Fixed-window","DCAB"],COLORS,220,[94,94,94,94])
    f.write(directory/"network-calibration.pdf")
    return {"testnet-full.pdf":[A,L],"base-fee-components.pdf":[A],"network-calibration.pdf":[E]}


if __name__ == "__main__":
    render_final(Path(__file__).parent/"figures")

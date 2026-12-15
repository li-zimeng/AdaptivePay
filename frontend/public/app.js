const main = document.querySelector("#main");
const names = { overview: "Overview", simulation: "Live Simulation", benchmarks: "Benchmarks", experiments: "Experiments" };
const methods = { immediate: "Immediate", fixed_size: "Fixed-size", fixed_window: "Fixed-window", dcab: "DCAB",
  fixed_size_tuned: "Fixed-size · tuned", fixed_window_tuned: "Fixed-window · tuned", direct: "Direct ERC-20",
  individual: "Individual", atomic_batch: "Atomic batch" };
const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const format = (n, digits = 0) => n == null || !Number.isFinite(Number(n)) ? "—" :
  Number(n).toLocaleString("en-US", { maximumFractionDigits: digits });
const percent = (n) => n == null ? "—" : format(n * 100, 2) + "%";
const seconds = (n) => n == null ? "—" : format(n / 1000, 3);
const gwei = (value) => {
  if (value == null) return "—";
  const n = BigInt(value);
  const remainder = (n % 1000000000n).toString().padStart(9, "0").replace(/0+$/, "");
  return (n / 1000000000n).toLocaleString("en-US") + (remainder ? "." + remainder : "");
};
const divide = (fraction) => fraction === null ? "—" : format(Number(fraction.numeratorWei) / fraction.denominator / 1e9, 4);
const page = () => Object.hasOwn(names, location.hash.slice(1)) ? location.hash.slice(1) : "overview";
const tag = (text, pending = false) => `<span class="tag${pending ? " pending" : ""}">${escape(text)}</span>`;
const title = (name, description, type) => `<header class="header"><div><h1>${name}</h1><p>${description}</p></div>${type ? tag(type) : ""}</header>`;
const head = (name, description = "", extra = "") => `<div class="card-head"><div><h2>${name}</h2>${description ? `<p>${description}</p>` : ""}</div>${extra}</div>`;
const metric = (name, value, note) => `<article class="card metric"><span class="metric-name">${name}</span><strong class="metric-value">${value}</strong><p>${note}</p></article>`;
const methodLabel = (key) => `<span class="data-label"><i class="fill-${key}"></i>${escape(methods[key] ?? key)}</span>`;
const legend = (keys) => `<div class="legend">${keys.map((key) => methodLabel(key)).join("")}</div>`;
const option = (value, label, current) => `<option value="${escape(value)}"${String(current) === String(value) ? " selected" : ""}>${escape(label)}</option>`;
const table = (columns, rows, name) => `<div class="table-wrap"><table aria-label="${name}"><thead><tr>${columns.map((v) => `<th scope="col">${v}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const graph = (w, h, label, contents) => `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${contents}</svg>`;
function bars(rows, label, valueLabel) {
  const max = Math.max(...rows.map((r) => r.max ?? r.value), 1) * 1.12;
  return graph(560, rows.length * 32 + 15, label, rows.map((r, i) => {
    const y = i * 32 + 10, start = 110, span = 355;
    const x = (n) => start + n / max * span;
    return `<text x="0" y="${y + 12}">${escape(methods[r.key])}</text><rect x="${start}" y="${y}" width="${Math.max(0.7, r.value / max * span)}" height="15" rx="3" class="fill-${r.key}"><title>${valueLabel(r.value)}</title></rect>
      ${r.min == null ? "" : `<path d="M${x(r.min)},${y + 7}H${x(r.max)}m0,-4v8M${x(r.min)},${y + 3}v8" stroke="#173b35" fill="none"/>`}
      <text class="strong-label" x="558" y="${y + 12}" text-anchor="end">${valueLabel(r.value)}</text>`;
  }).join(""));
}

let data, live = null, selected = 0, currentTime = 0, animation = null;
let gasState = "fresh", gasMetric = "perPayment", figure = "cost-latency-pareto";
const filters = { rate: "1", fee: "periodic", deadline: "30000" };
const defaults = { payments: 48, arrivalRate: 5, deadlineSeconds: 30, fee: "constant", capacity: 4, freshPercent: 50, payers: 1, seed: 7, mixed: false };
const settings = { ...defaults };
const presets = {
  dense: { ...defaults },
  volatile: { ...defaults, payments: 50, arrivalRate: 1, deadlineSeconds: 120, fee: "spike", seed: 10 },
  congested: { ...defaults, payments: 48, capacity: 1, fee: "periodic", mixed: true },
};

function overview() {
  const { counts, paymentRecords, macro, paired } = data.evaluation;
  const values = Object.values(counts).reduce((a, b) => a + b, 0);
  const reduction = paired.cost_reduction_fraction;
  const four = ["immediate", "fixed_size", "fixed_window", "dcab"];
  main.innerHTML = `<section class="hero">${tag("Offline research demo")}<h1>AdaptivePay</h1><p>A Cost-Aware and Latency-Constrained Stablecoin Payment Scheduling Framework on Ethereum Layer 2</p><a class="primary" href="#simulation">Open live simulation <span aria-hidden="true">→</span></a></section>
  <div class="cards">
    ${metric("Strategy runs", format(values), "Formal evaluation and calibration")}
    ${metric("Retained payment records", format(paymentRecords), "Formal synthetic evaluation")}
    ${metric("DCAB paired fee reduction", percent(reduction.mean), `vs Immediate · 95% CI ${percent(reduction.lo)}–${percent(reduction.hi)}`)}
    ${metric("DCAB deadline miss rate", percent(macro.dcab.miss.mean), `Immediate baseline · ${percent(macro.immediate.miss.mean)}`)}
  </div>
  <div class="two">
    <section class="card">${head("Modeled payment cost", "E1 macro-average · gwei per arrived request", tag("Synthetic"))}${bars(four.map((key) => ({ key, value: macro[key].cost.mean, min: macro[key].cost.lo, max: macro[key].cost.hi })), "Mean execution fee with bootstrap intervals", (n) => format(n))}</section>
    <section class="card">${head("Deadline miss rate", "E1 macro-average · % of arrived requests", tag("Synthetic"))}${bars(four.map((key) => ({ key, value: macro[key].miss.mean * 100, min: macro[key].miss.lo * 100, max: macro[key].miss.hi * 100 })), "Deadline miss rate with bootstrap intervals", (n) => format(n, 2) + "%")}</section>
  </div>
  <section class="card">${head("Research approach")}<div class="three">
    <div><h3>The scheduling problem</h3><p>Batching can save gas, but a fixed batch or time window can delay urgent payments or submit into a fee spike.</p></div>
    <div><h3>Deadline-aware decisions</h3><p>DCAB compares individual submission, a same-payer batch and a bounded wait using deadline slack, observed fees, arrival rate and available capacity.</p></div>
    <div><h3>Evidence from three sources</h3><p>Local receipts supply gas costs. Accepted testnet records cover deployment, pilot and full benchmark execution. Synthetic evaluation compares scheduling policies.</p></div>
  </div></section>
  <p class="footer-note">Paired fee savings average within-workload relative differences. The charts show equal-scenario macro-averages of absolute costs and deadline miss rates.</p>`;
}

function simulation() {
  main.innerHTML = `${title("Live Simulation", "Compare four scheduling strategies on one generated workload and replay the actual DCAB decisions.", "Synthetic simulation")}
    <section class="card">${head("Configure workload", "Four strategies share the workload, published fees and service conditions. Up to 120 payments.")}
      <form id="sim-form">
        <div class="control-grid">
          ${numberControl("Payments", "payments", 0, 120)}${numberControl("Arrival rate (payments/s)", "arrivalRate", .1, 10, .1)}
          ${numberControl("Deadline budget (s)", "deadlineSeconds", 1, 180)}
          <label>Fee environment<select name="fee">${Object.entries({ constant:"Constant",periodic:"Periodic",spike:"Spikes" }).map(([v,l]) => option(v,l,settings.fee)).join("")}</select></label>
          ${numberControl("Executor slots", "capacity", 1, 8)}${numberControl("Fresh recipients (%)", "freshPercent", 0, 100)}
          ${numberControl("Payers", "payers", 1, 8)}${numberControl("Random seed", "seed", 0, 2147483647)}
        </div>
        <div class="actions"><button class="primary" type="submit">Run simulation</button>
          <label><span class="readout">Preset</span> <select id="preset" aria-label="Scenario preset">
            <option value="">Custom</option><option value="dense">High-frequency payments</option>
            <option value="volatile">Volatile fee environment</option><option value="congested">Congested executor · mixed deadlines</option>
          </select></label>
          <label class="checkline"><input type="checkbox" name="mixed" ${settings.mixed ? "checked" : ""}>Mixed deadlines (5 / 30 / 120 s)</label>
        </div>
        <p id="sim-error" class="error" role="alert"></p>
      </form>
    </section><div id="sim-output" class="section"></div>`;
  const form = document.querySelector("#sim-form");
  document.querySelector("#preset").addEventListener("change", (event) => {
    const selectedPreset = presets[event.target.value];
    if (!selectedPreset) return;
    for (const [key, value] of Object.entries(selectedPreset)) {
      if (key === "mixed") form.elements[key].checked = value;
      else form.elements[key].value = value;
    }
    form.elements.deadlineSeconds.disabled = form.elements.mixed.checked;
  });
  form.elements.deadlineSeconds.disabled = form.elements.mixed.checked;
  form.elements.mixed.addEventListener("change", () => { form.elements.deadlineSeconds.disabled = form.elements.mixed.checked; });
  form.addEventListener("submit", submitSimulation);
  displaySimulation();
}

function numberControl(label, key, min, max, step = 1) {
  const value = "";
  return `<label>${label}<input name="${key}" type="number" min="${min}" max="${max}" step="${step}" value="${settings[key]}" required${value}></label>`;
}
async function submitSimulation(event) {
  event.preventDefault();
  const form = event.currentTarget, errorEl = document.querySelector("#sim-error"), button = form.querySelector("button");
  errorEl.textContent = "";
  for (const key of Object.keys(settings)) {
    const item = form.elements[key];
    settings[key] = key === "mixed" ? item.checked : key === "fee" ? item.value : item.valueAsNumber;
  }
  stopReplay();
  button.disabled = true;
  button.textContent = "Simulating…";
  try {
    const response = await fetch("/api/simulate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    live = result;
    selected = 0;
    currentTime = 0;
    if (page() === "simulation") displaySimulation();
  } catch (error) {
    errorEl.textContent = error instanceof Error ? error.message : "Could not run the local simulation.";
  } finally {
    button.disabled = false;
    button.textContent = "Run simulation";
  }
}
function displaySimulation() {
  const output = document.querySelector("#sim-output");
  if (!live) {
    output.innerHTML = '<p class="placeholder">Run a workload to compare costs and deadlines and inspect the DCAB replay.</p>';
    return;
  }
  const rows = live.runs.map(({ strategy, metrics: m }) => [
    methodLabel(strategy), m.totalRequests, m.successfulPayments, m.transactionCount, format(m.averageBatchSize, 2),
    divide(m.costPerArrivedRequest), gwei(m.totalModeledExecutionFeeWei), seconds(m.meanQueueWaitMs),
    seconds(m.meanEndToEndLatencyMs), seconds(m.p95EndToEndLatencyMs), percent(m.deadlineMissRate),
    m.totalRequests ? percent((m.totalRequests - m.deadlineMissCount) / m.totalRequests) : "—",
  ]);
  const metrics = ["Strategy", "Arrived", "Successful", "Transactions", "Avg. batch", "Fee / arrival (gwei)",
    "Total fee (gwei)", "Queue mean (s)", "E2E mean (s)", "E2E P95 (s)", "Miss rate", "On-time success"];
  const noWork = live.runs[0].metrics.totalRequests === 0;
  output.innerHTML = `<section class="card">${head("Strategy comparison", `Shared input ${live.inputHash.slice(0, 12)} · seed ${live.seed} · execution fee model`)}
    ${table(metrics, rows, "Simulated strategy metrics")}${noWork ? '<p class="placeholder">No payments arrived in this workload. Cost per payment and latency are undefined.</p>' : ""}</section>
    ${noWork ? "" : `<section class="card section">${head("Simulation Replay", "DCAB trajectory · observed simulator events · times are simulated", tag("Synthetic"))}
      <div class="replay-controls"><button class="primary small" id="play" type="button">Play</button>
      <button class="secondary small" id="reset" type="button">Reset</button>
      <input type="range" id="clock" min="0" max="${endTime()}" value="${currentTime}" aria-label="Simulation replay time">
      <output class="readout" id="clock-label"></output></div>
      <div id="timeline"></div></section>
    <section class="card section">${head("DCAB decisions", "Select a row to inspect its observed inputs, candidate costs and decision reason.")}
    <div id="decision-table"></div><div id="decision-detail"></div></section>`}`;
  if (noWork) return;
  document.querySelector("#play").addEventListener("click", toggleReplay);
  document.querySelector("#reset").addEventListener("click", () => { stopReplay(); currentTime = 0; selected = 0; refreshReplay(); });
  document.querySelector("#clock").addEventListener("input", (event) => {
    stopReplay();
    currentTime = Number(event.target.value);
    selected = lastDecision(currentTime);
    refreshReplay();
  });
  decisionTable();
  refreshReplay();
}
function endTime() { return Math.max(live.runs.at(-1).finishedAtMs, 1); }
function lastDecision(time) {
  const index = live.decisions.findLastIndex((d) => d.timeMs <= time);
  return Math.max(0, index);
}
function stopReplay() {
  if (animation !== null) cancelAnimationFrame(animation);
  animation = null;
  const play = document.querySelector("#play");
  if (play) play.textContent = "Play";
}
function toggleReplay() {
  if (animation !== null) { stopReplay(); return; }
  if (currentTime >= endTime()) currentTime = 0;
  const started = performance.now(), from = currentTime;
  document.querySelector("#play").textContent = "Pause";
  let lastRender = 0;
  const step = (time) => {
    currentTime = Math.min(endTime(), Math.round(from + (time - started) * Math.max(1, endTime() / 10000)));
    if (time - lastRender > 70 || currentTime >= endTime()) {
      selected = lastDecision(currentTime);
      refreshReplay();
      lastRender = time;
    }
    if (currentTime < endTime()) animation = requestAnimationFrame(step);
    else stopReplay();
  };
  animation = requestAnimationFrame(step);
}
function traceNumber(id) { return "#" + Number(BigInt(id)); }
function decisionTable() {
  const container = document.querySelector("#decision-table");
  const rows = live.decisions.map((d, i) => `<tr data-detail="${i}">
    <td><button class="secondary small" type="button" data-decision="${i}" aria-pressed="false">${seconds(d.timeMs)} s</button></td>
    <td>${d.observedQueueLength}</td><td>${gwei(d.currentFeeWei)}</td><td>${gwei(d.predictedFeeWei)}</td>
    <td>${format(d.estimatedArrivalRatePaymentsPerMs * 1000, 2)}</td><td>${seconds(d.minimumSlackMs)}</td>
    <td>${d.candidateBatchSize}</td><td>${escape(methods[d.chosenAction] ?? "Wait")}</td><td>${escape(d.reason.replaceAll("_", " "))}</td></tr>`).join("");
  container.innerHTML = `<div class="table-wrap scroll-table"><table aria-label="DCAB decisions"><thead><tr>${["Time", "Queue", "Current fee (gwei/gas)", "Predicted fee (gwei/gas)", "Arrival est. (payments/s)", "Min. slack (s)", "Batch candidate", "Action", "Reason"].map((v) => `<th scope="col">${v}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-decision]");
    if (!button) return;
    stopReplay();
    selected = Number(button.dataset.decision);
    currentTime = live.decisions[selected].timeMs;
    refreshReplay();
  });
}
function refreshReplay() {
  const root = document.querySelector("#timeline");
  if (!root) return;
  const result = live.runs.at(-1), decisions = live.decisions, end = endTime();
  const x = (t) => 143 + 805 * Math.min(t, end) / end;
  const fees = live.feeTrace.filter((f) => f.timeMs <= end);
  const maxFee = Math.max(1, ...fees.map((f) => Number(f.effectiveGasPriceWei)));
  const changes = new Map();
  const adjust = (time, delta) => changes.set(time, (changes.get(time) ?? 0) + delta);
  for (const pay of result.payments) {
    adjust(pay.request.arrivalTimeMs, 1);
    if (pay.submittedAtMs !== null) adjust(pay.submittedAtMs, -1);
  }
  let pending = 0;
  const queue = [[0, 0], ...[...changes].sort(([a], [b]) => a - b).map(([time, delta]) => [time, pending += delta])];
  const maxQ = Math.max(1, ...queue.map(([, count]) => count));
  const feeY = (v) => 77 - 47 * Number(v) / maxFee, queueY = (v) => 146 - 45 * v / maxQ;
  const feePath = fees.map((f, i) => `${i ? "H" : "M"}${x(f.timeMs)}${i ? "V" : ","}${feeY(f.effectiveGasPriceWei)}`).join("") + `H${x(end)}`;
  // Queue depth after arrivals and submissions at each timestamp.
  const queuePath = queue.map(([time, count], i) => `${i ? "H" : "M"}${x(time)}${i ? "V" : ","}${queueY(count)}`).join("") + `H${x(end)}`;
  const lanes = [["Fee (gwei/gas)",77],["DCAB queue (requests)",146],["Payment arrivals",175],
    ["Individual dispatch",198],["Atomic batch dispatch",221],["Deadline misses",244]];
  const dots = (list, time, pos, cls) => list.map((p) => `<circle cx="${x(time(p))}" cy="${pos}" r="3.1" class="${cls}${time(p) > currentTime ? " faded" : ""}"><title>${seconds(time(p))} s</title></circle>`).join("");
  const ticks = Array.from({ length: 5 }, (_, i) => end * i / 4).map((t) =>
    `<text x="${x(t)}" y="272" text-anchor="middle">${seconds(t)} s</text>`).join("");
  root.innerHTML = graph(972, 283, "DCAB replay of fee, queue, arrivals, submissions and deadline misses",
    lanes.map(([label,y]) => `<text x="1" y="${y + 4}">${label}</text><path class="grid" d="M143,${y}H948"/>`).join("") +
    `<text x="145" y="25">${format(maxFee / 1e9, 2)}</text><text x="145" y="101">${maxQ}</text>
      <path class="trend stroke-immediate" d="${feePath}"/><path class="trend stroke-dcab" d="${queuePath}"/>
      <path class="marker" d="M${x(currentTime)},29V251"/>` +
    dots(result.payments, (p) => p.request.arrivalTimeMs, 175, "fill-direct") +
    dots(result.transactions.filter((t) => t.route === "individual"), (t) => t.submittedAtMs, 198, "fill-immediate") +
    dots(result.transactions.filter((t) => t.route === "atomic_batch"), (t) => t.submittedAtMs, 221, "fill-dcab") +
    dots(result.payments.filter((p) => p.deadlineMiss), (p) => p.lifecycle.find((event) => event.state === "deadline_exceeded")?.timeMs ?? p.receiptObservedAtMs, 244, "fill-fixed_size") + ticks);
  document.querySelector("#clock").value = currentTime;
  document.querySelector("#clock-label").textContent = `${seconds(currentTime)} / ${seconds(end)} s`;
  const detail = decisions[selected];
  if (!detail) return;
  document.querySelectorAll("[data-detail]").forEach((row) => {
    const active = Number(row.dataset.detail) === selected;
    row.classList.toggle("selected", active);
    row.querySelector("button").setAttribute("aria-pressed", String(active));
  });
  const pairs = [
    ["Reason", detail.reason.replaceAll("_", " ")], ["Chosen action", methods[detail.chosenAction] ?? "Wait"],
    ["Selected IDs", detail.selectedPaymentIds.map(traceNumber).join(", ") || "—"],
    ["Candidate IDs", detail.candidatePaymentIds.map(traceNumber).join(", ") || "—"],
    ["Batch cost (gwei)", gwei(detail.estimatedBatchCostWei)], ["Separate cost (gwei)", gwei(detail.estimatedIndividualCostWei)],
    ["Batch benefit (gwei)", signedGwei(detail.batchBenefitWei)], ["Projected waiting benefit (gwei/payment)", divide(detail.estimatedWaitingBenefit)],
    ["Earliest deadline (s)", seconds(detail.earliestDeadlineMs)], ["Estimated receipt delay (s)", seconds(detail.estimatedExecutionDelayMs)],
    ["Capacity delay estimate (s)", seconds(detail.estimatedCapacityDelayMs)], ["Next wake (s)", seconds(detail.nextWakeAtMs)],
  ];
  document.querySelector("#decision-detail").innerHTML = `<dl class="details-grid">${pairs.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
}
function signedGwei(n) { return String(n).startsWith("-") ? "−" + gwei(String(n).slice(1)) : gwei(n); }
function lineChart(rows, metric) {
  const keys = ["direct", "individual", "atomic_batch"], sizes = [1, 2, 5, 10, 20, 50, 100];
  const max = Math.max(...rows.map((r) => r[metric])) * 1.08;
  const x = (size) => 63 + Math.log10(size) / 2 * 831;
  const y = (value) => 237 - value / max * 195;
  return graph(926, 283, `Measured local ${metric === "total" ? "total gas" : "gas per payment"} vs batch size`, `
    ${[0, .25, .5, .75, 1].map((a) => `<path d="M63,${y(max * a)}H896" class="grid"/><text x="55" y="${y(max * a) + 4}" text-anchor="end">${Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(max * a)}</text>`).join("")}
    ${sizes.map((size) => `<text x="${x(size)}" y="257" text-anchor="middle">${size}</text>`).join("")}
    <text x="480" y="279" text-anchor="middle">Payments per workload (log scale)</text><text x="64" y="28">Gas units</text>
    ${keys.map((key) => {
      const points = rows.filter((r) => r.method === key).sort((a,b) => a.size - b.size);
      return `<polyline class="trend stroke-${key}" points="${points.map((r) => `${x(r.size)},${y(r[metric])}`).join(" ")}"/>` +
        points.map((r) => `<circle class="fill-${key}" cx="${x(r.size)}" cy="${y(r[metric])}" r="4"><title>${methods[key]} · ${r.size} payments · ${format(r[metric], 2)} gas</title></circle>`).join("");
    }).join("")}`);
}

function benchmarks() {
  const { local, chains } = data;
  main.innerHTML = `${title("Benchmarks", "Inspect local gas measurements and accepted Ethereum Sepolia and Base Sepolia evidence.")}
  <section class="card">${head("Local gas benchmark", `${format(local.runs)} valid experimental runs · Hardhat chain 31337`, tag("Measured local gas"))}
    <div class="filters">
      <label>Recipient state<select id="gas-state">${option("fresh","Fresh",gasState)}${option("existing","Existing",gasState)}</select></label>
      <label>Metric<select id="gas-metric">${option("perPayment","Gas per payment",gasMetric)}${option("total","Total gas",gasMetric)}</select></label>
    </div><div id="gas-visual"></div>
    <p class="note">Direct ERC-20 transfer is a low-overhead reference. The execution contracts also validate and record payment IDs and emit payment execution events.</p>
  </section>
  <section class="section">${head("Public testnet evidence", "Accepted deployment, Smoke Test, Pilot and Full Benchmark records.", tag("Measured testnet transaction"))}
    <div class="two">${chains.map((chain) => `<article class="card">${head(chain.name, `Chain ID ${chain.chainId}`, tag("Verified deployment"))}
      ${chain.contracts.map((contract) => `<h3>${contract.name}</h3><p class="links"><a class="address" href="${contract.url}" target="_blank" rel="noopener">${contract.address}</a>
      <a href="${contract.transaction.url}" target="_blank" rel="noopener">Deployment transaction ↗</a></p>`).join("")}
      <details class="section"><summary>Smoke Test · ${chain.smoke.length} confirmed transactions</summary>${txLinks(chain.smoke)}</details>
      <details class="section"><summary>Pilot · ${chain.pilotRuns} runs · ${chain.pilot.length} confirmed transactions</summary>${txLinks(chain.pilot)}</details>
      <div class="section">${tag("Full benchmark · " + chain.fullStatus)} <p>${chain.full.totals.experiments} experiments · ${chain.full.totals.receipts} receipts · ${chain.full.totals.successful} successful logical payments</p>
      <p>${chain.full.totals.payment_transactions} payment transactions and ${chain.full.totals.setup_transactions} setup transactions</p>
      <details class="section"><summary>Gas by batch size and recipient state</summary>
      <div class="table-wrap"><table><thead><tr><th>State</th><th>Size</th><th>Path</th><th>Mean gas / payment</th><th>Mean setup gas</th><th>Execution fee / payment (gwei)</th></tr></thead><tbody>
      ${chain.full.gas.map(r=>`<tr><td>${escape(r.state)}</td><td>${r.size}</td><td>${escape(r.method)}</td><td>${format(r.gas_per_payment)}</td><td>${format(r.setup_gas_mean)}</td><td>${(Number(r.execution_sum_wei)/3/r.size/1e9).toFixed(3)}</td></tr>`).join("")}</tbody></table></div></details>
      <details class="section"><summary>Fee components and coverage</summary><table><thead><tr><th>Component (wei)</th><th>Payment only</th><th>Setup inclusive</th></tr></thead>
      <tbody>${["execution_fee_wei","l1_data_fee_wei","operator_fee_wei","known_fee_subtotal_wei","total_fee_wei"].map((key,i)=>`<tr><td>${["Execution","L1 data","Operator","Known subtotal","Exact total"][i]}</td>${["payment","inclusive"].map(scope=>{const row=chain.full.fees.find(r=>r.scope===scope&&r.component===key); return `<td>${row.observed_sum_wei??(chain.chainId===11155111?"N/A":"Unavailable")} (${row.available}/${row.receipts})</td>`;}).join("")}</tr>`).join("")}</tbody></table></details>
      <details class="section"><summary>Client receipt observation delay</summary>${chain.full.latency.filter(r=>r.scope==="transaction").map(r=>`<p>${escape(r.method)} · n=${r.n} · median ${(r.median/1000).toFixed(2)} s · P95 ${(r.p95/1000).toFixed(2)} s</p>`).join("")}</details>
      <details class="section"><summary>Full Benchmark transaction links</summary>${txLinks(chain.full.transactions)}</details></div>
    </article>`).join("")}</div>
  </section>
  <section class="card section">${head("Network-calibrated scheduling", "E5 uses Base Sepolia gas and receipt observations with synthetic workloads and future fee scenarios.", tag("Calibrated simulation"))}
    <div class="table-wrap"><table><thead><tr><th>Scenario</th><th>Local control fee saving</th><th>Base-calibrated fee saving</th></tr></thead>
    <tbody>${data.calibration.contrasts.filter(r=>r.model==="base_calibrated").map(r=>`<tr><td>${escape(r.scenario)}</td><td>${(100*data.calibration.contrasts.find(v=>v.scenario===r.scenario&&v.model==="local_control").pairedFeeSaving).toFixed(2)}%</td><td>${(100*r.pairedFeeSaving).toFixed(2)}%</td></tr>`).join("")}</tbody></table></div>
    <p class="note">DCAB relative to Immediate. Fees are modeled execution fees.</p>
  </section>`;
  document.querySelector("#gas-state").addEventListener("change", (e) => { gasState = e.target.value; gasChart(); });
  document.querySelector("#gas-metric").addEventListener("change", (e) => { gasMetric = e.target.value; gasChart(); });
  gasChart();
}
function gasChart() {
  const rows = data.local.gas.filter((r) => r.state === gasState);
  const best = rows.find((r) => r.method === "atomic_batch" && r.size === 100);
  const summary = rows.filter((r) => r.method === "atomic_batch").map((r) => {
    const individual = rows.find((v) => v.method === "individual" && v.size === r.size);
    const direct = rows.find((v) => v.method === "direct" && v.size === r.size);
    return [r.size, format(direct[gasMetric], 2), format(individual[gasMetric], 2), format(r[gasMetric], 2), format(r.savings, 2) + "%"];
  });
  document.querySelector("#gas-visual").innerHTML = `<div class="actions">${tag(`Break-even · ${data.local.breakEven[gasState]} payments`)}${tag(`Batch-100 saving · ${format(best.savings, 2)}%`)}</div>
  ${lineChart(rows, gasMetric)}${legend(["direct", "individual", "atomic_batch"])}
  ${table(["Payments", "Direct ERC-20", "Individual", "Atomic batch", "Gas saving vs Individual"], summary, "Local gas measurements")}`;
}
function txLinks(records) {
  return `<div class="links">${records.map((v,i) => `<a href="${escape(v.url)}" target="_blank" rel="noopener">${i+1}. ${escape(v.label.replaceAll("_"," "))} ↗</a>`).join("")}</div>`;
}

function experiments() {
  main.innerHTML = `${title("Experiments", "Explore the frozen E1 comparisons and the formal sensitivity, ablation and decision figures.", "Synthetic evaluation")}
    <section class="card">${head("Scenario comparison", "E1 · per-condition seed means, plus the separately calibrated fixed baselines.")}
      <div class="filters">
        <label>Arrival rate (payments/s)<select id="exp-rate">${[.1,1,5].map((n) => option(n,n,filters.rate)).join("")}</select></label>
        <label>Fee environment<select id="exp-fee">${Object.entries({ constant:"Constant",periodic:"Periodic",spike:"Spikes" }).map(([v,l]) => option(v,l,filters.fee)).join("")}</select></label>
        <label>Deadline budget<select id="exp-deadline">${[5000,30000,120000].map((n) => option(n,n/1000+" s",filters.deadline)).join("")}</select></label>
      </div>
      <div id="experiment-visual" class="section"></div>
    </section>
    <section class="card section fig-view">${head("Formal research figures", "Step 8.1 artifacts · figures use the frozen evaluation, independent of the scenario filter.")}
      <div class="filters"><label>Figure<select id="figure-picker">${Object.entries(data.evaluation.figures).map(([id,label]) => option(id,label,figure)).join("")}</select></label></div>
      <div id="formal-figure"></div>
    </section>`;
  for (const name of Object.keys(filters)) document.querySelector(`#exp-${name}`).addEventListener("change", (e) => {
    filters[name] = e.target.value; scenarioChart();
  });
  document.querySelector("#figure-picker").addEventListener("change", (e) => { figure = e.target.value; showFigure(); });
  scenarioChart(); showFigure();
}
function showFigure() {
  document.querySelector("#formal-figure").innerHTML =
    `<img src="/figures/${escape(figure)}.svg" alt="${escape(data.evaluation.figures[figure])} formal evaluation chart">`;
}
function scenarioChart() {
  const { rate, fee, deadline } = filters;
  const keys = ["immediate", "fixed_size", "fixed_window", "dcab", "fixed_size_tuned", "fixed_window_tuned"];
  const values = data.evaluation.rows.filter((r) => r.scenario === `r${rate}-${fee}-d${deadline}`)
    .sort((a,b) => keys.indexOf(a.method) - keys.indexOf(b.method));
  const target = document.querySelector("#experiment-visual");
  if (!values.length) { target.innerHTML = '<p class="placeholder">No matching scenario was recorded.</p>'; return; }
  target.innerHTML = `<div class="two">
    <div><h3>Execution fee (gwei / arrival)</h3>${bars(values.map((r) => ({ key:r.method, value:r.cost, min:r.costLo, max:r.costHi })), "Scenario modeled cost by strategy", (n) => format(n))}</div>
    <div><h3>Deadline miss rate</h3>${bars(values.map((r) => ({ key:r.method, value:r.miss * 100 })), "Scenario deadline misses by strategy", (n) => format(n,2)+"%")}</div>
  </div>${table(["Strategy","Runs","Fee (gwei / arrival)","Deadline miss","Mean run P95 (s)"], values.map((r) =>
    [methodLabel(r.method),r.runs,format(r.cost),percent(r.miss),seconds(r.p95)]), "E1 scenario statistics")}
  <p class="note">Cost whiskers show the 95% seed-bootstrap interval. P95 is calculated within each run, then averaged across seeds.</p>`;
}

function render() {
  stopReplay();
  const active = page();
  document.querySelector("#current-page").textContent = names[active];
  document.querySelectorAll("[data-page]").forEach((link) => {
    if (link.dataset.page === active) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  });
  if (!data) return;
  ({ overview, simulation, benchmarks, experiments })[active]();
}
window.addEventListener("hashchange", () => { render(); window.scrollTo(0,0); });
document.querySelector("#sources").addEventListener("click", () => {
  if (!data) return;
  const p = data.provenance;
  document.querySelector("#source-content").innerHTML = `<p><strong>Algorithm:</strong> ${escape(p.version)}</p>
    <p><strong>Execution fingerprint:</strong> <span class="address">${escape(p.executionFingerprint)}</span></p>
    <p><strong>Configuration fingerprint:</strong> <span class="address">${escape(p.configurationFingerprint)}</span></p>
    <p class="note">Synthetic results and measured local and public results have separate provenance.</p>
    <ul class="source-list">${Object.entries(p.sourcesSha256).map(([source, digest]) => `<li>${escape(source)}<code>${escape(digest)}</code></li>`).join("")}</ul>`;
  document.querySelector("#provenance").showModal();
});

try {
  const response = await fetch("/api/dashboard");
  if (!response.ok) throw new Error("Data request failed");
  data = await response.json();
  render();
} catch {
  main.innerHTML = '<p class="placeholder" role="alert">Could not load research data. Start the local server from the AdaptivePay project directory and reload this page.</p>';
}

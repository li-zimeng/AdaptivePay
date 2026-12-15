"""Write dependency-free vector figures for verified local gas summaries."""

from html import escape
from math import ceil, floor, log10

COLORS = {
    "direct": "#21639a", "individual": "#a14c14", "atomic_batch": "#147060",
    "fresh": "#21639a", "existing": "#a14c14", "fit": "#343843",
}
METHODS = {"direct": "Direct ERC-20", "individual": "Individual payment", "atomic_batch": "Atomic batch"}
STATES = {"fresh": "Fresh recipients", "existing": "Existing recipients"}


def number(x):
    if abs(x) >= 1_000_000:
        return f"{x / 1_000_000:g}M"
    if abs(x) >= 1000:
        return f"{x / 1000:g}k"
    return f"{x:g}"


def svg_text(x, y, value, css="", extra=""):
    return f'<text x="{x}" y="{y}" class="{css}" {extra}>{escape(str(value))}</text>'


def y_ticks(values, include_zero=True):
    low = min(values)
    high = max(values)
    if include_zero:
        low, high = min(low, 0), max(high, 0)
    if low == high:
        low, high = low - 1, high + 1
    target = (high - low) / 5
    magnitude = 10 ** floor(log10(target))
    step = magnitude * next(factor for factor in (1, 2, 2.5, 5, 10) if factor * magnitude >= target)
    start, stop = floor(low / step), ceil(high / step)
    return [i * step for i in range(start, stop + 1)]


def panel(x, y, heading, series, ticks, x_ticks, y_label, log_x=False):
    width, height = 331, 214
    x0, y0 = x + 62, y + 38
    xl = log10 if log_x else float
    min_x, max_x = map(xl, (x_ticks[0], x_ticks[-1]))
    min_y, max_y = ticks[0], ticks[-1]
    sx = lambda n: x0 + (xl(n) - min_x) * width / (max_x - min_x)
    sy = lambda n: y0 + (max_y - n) * height / (max_y - min_y)
    parts = [svg_text(x0, y + 17, heading, "panel"),
             f'<path d="M{x0},{y0}V{y0 + height}H{x0 + width}" class="axis"/>']
    tick_every = 1 if len(ticks) < 9 else 2
    for index, value in enumerate(ticks):
        if index % tick_every:
            continue
        gy = sy(value)
        css = "zero" if value == 0 else "grid"
        parts += [f'<path d="M{x0},{gy:.2f}h{width}" class="{css}"/>',
                  svg_text(x0 - 8, gy + 4, number(value), "tick", 'text-anchor="end"')]
    for value in x_ticks:
        gx = sx(value)
        parts += [f'<path d="M{gx:.2f},{y0 + height}v5" class="axis"/>',
                  svg_text(gx, y0 + height + 20, value, "tick", 'text-anchor="middle"')]
    for key, points, style in series:
        coords = " ".join(f"{sx(px):.2f},{sy(py):.2f}" for px, py in points)
        color = COLORS[key]
        if style != "points":
            dash = ' stroke-dasharray="6 4"' if style == "dashed" else ""
            parts.append(f'<polyline points="{coords}" fill="none" stroke="{color}" stroke-width="2"{dash}/>')
        if style != "dashed":
            for px, py in points:
                parts.append(f'<circle cx="{sx(px):.2f}" cy="{sy(py):.2f}" r="3.2" fill="{color}" stroke="white" stroke-width="0.6"/>')
    middle = y0 + height / 2
    parts += [
        svg_text(x0 + width / 2, y0 + height + 41, "Payment count (log scale)" if log_x else "Payment count",
                 "label", 'text-anchor="middle"'),
        svg_text(x + 11, middle, y_label, "label", f'text-anchor="middle" transform="rotate(-90 {x+11} {middle})"'),
    ]
    return parts


def document(path, title, subtitle, legend, panels, height=414):
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 892 {height}" width="892" height="{height}" role="img">',
             f"<title>{escape(title)}</title>",
             """<style>
               text {font-family: "Helvetica Neue", Arial, sans-serif; fill:#191e25}
               .title {font-size:23px;font-weight:700} .subtitle,.label {font-size:13px}
               .panel {font-size:14px;font-weight:700} .tick,.legend {font-size:12px}
               .grid {stroke:#e3e7ec;stroke-width:1} .axis {stroke:#647180;fill:none}
               .zero {stroke:#adb8c3;stroke-width:1}
             </style>""",
             '<rect width="100%" height="100%" fill="white"/>',
             svg_text(28, 32, title, "title"), svg_text(28, 56, subtitle, "subtitle")]
    x = 29
    for key, label, style in legend:
        if style == "points":
            parts.append(f'<circle cx="{x+11}" cy="78" r="4" fill="{COLORS[key]}"/>')
        else:
            dash = ' stroke-dasharray="6 4"' if style == "dashed" else ""
            parts.append(f'<path d="M{x},78h23" stroke="{COLORS[key]}" stroke-width="2"{dash}/>')
        parts.append(svg_text(x + 30, 82, label, "legend"))
        x += 44 + 7 * len(label)
    for content in panels:
        parts.extend(content)
    path.write_text("\n".join([*parts, "</svg>", ""]), encoding="utf-8")


def write_figures(directory, summary, profile):
    directory.mkdir(parents=True, exist_ok=True)
    rows = {(row["method"], row["recipient_state"], row["batch_size"]): row for row in summary}
    sizes = profile["supported_measured_batch_sizes"]
    linear_ticks = [sizes[0], 20, 40, 60, 80, sizes[-1]] if sizes[0] == 1 and sizes[-1] == 100 else sizes
    method_legend = [(key, label, "line") for key, label in METHODS.items()]
    note = "Hardhat local chain · means of 3 deterministic repetitions · payment receipts only"
    layouts = [
        ("total-gas.svg", "Total gas used vs. payment count", "Total gas (gas)", "total_gas_mean", False),
        ("gas-per-payment.svg", "Gas per payment vs. payment count", "Gas per payment (gas)", "gas_per_payment_mean", True),
        ("batch-gas-reduction.svg", "Batch gas reduction relative to individual payment",
         "Gas reduction (%)", "gas_reduction_vs_individual_pct", True),
    ]
    for name, title, label, metric, log_x in layouts:
        methods = ["atomic_batch"] if metric == "gas_reduction_vs_individual_pct" else list(METHODS)
        series = {state: [(method, [(n, rows[method, state, n][metric]) for n in sizes], "line")
                          for method in methods] for state in STATES}
        ticks = y_ticks([v for items in series.values() for _, points, _ in items for _, v in points])
        panels = [panel(x, 94, STATES[state], series[state], ticks, sizes if log_x else linear_ticks, label, log_x)
                  for x, state in zip((20, 463), STATES)]
        legend = method_legend if len(methods) > 1 else [("atomic_batch", "Atomic batch vs. individual", "line")]
        document(directory / name, title, note, legend, panels)

    selected_methods = ("individual", "atomic_batch")
    metric = "gas_per_payment_mean"
    series = {method: [(state, [(n, rows[method, state, n][metric]) for n in sizes],
                        "line" if state == "fresh" else "dashed") for state in STATES]
              for method in selected_methods}
    ticks = y_ticks([v for items in series.values() for _, points, _ in items for _, v in points])
    panels = [panel(x, 94, METHODS[method], series[method], ticks, sizes, "Gas per payment (gas)", True)
              for x, method in zip((20, 463), selected_methods)]
    document(directory / "recipient-state-comparison.svg", "Fresh vs. existing recipient costs", note,
             [("fresh", "Fresh recipients", "line"), ("existing", "Existing recipients", "dashed")], panels)

    measured, estimates, residuals = {}, {}, {}
    for state, item in profile["recipient_states"].items():
        batch = item["atomic_batch"]
        measured[state] = [(n, batch["measured_total_gas_by_payment_count"][str(n)]) for n in sizes]
        fit = batch["linear_model"]
        estimates[state] = [(n, fit["alpha_gas"] + fit["beta_gas_per_payment"] * n) for n in sizes]
        residuals[state] = [(n, fit["residuals_gas_by_batch_size"][str(n)]) for n in sizes]
    total_ticks = y_ticks([y for points in [*measured.values(), *estimates.values()] for _, y in points])
    residual_limit = max(1, ceil(max(abs(r) for points in residuals.values() for _, r in points)))
    residual_ticks = y_ticks([-residual_limit, residual_limit])
    fits = [panel(x, 94, STATES[state], [("fit", estimates[state], "dashed"), (state, measured[state], "points")],
                  total_ticks, linear_ticks, "Total gas (gas)") for x, state in zip((20, 463), STATES)]
    errors = [panel(x, 407, f"{STATES[state]} residuals", [(state, residuals[state], "points")],
                    residual_ticks, sizes, "Measured − fitted (gas)", True)
              for x, state in zip((20, 463), STATES)]
    document(directory / "batch-model-residuals.svg", "Empirical atomic batch gas model and residuals",
             "Ordinary least squares · one mean per measured size · in-sample residuals",
             [("fresh", "Fresh measurements", "points"), ("existing", "Existing measurements", "points"),
              ("fit", "Linear fit", "dashed")], fits + errors, height=726)

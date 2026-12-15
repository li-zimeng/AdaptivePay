"""Dependency-free SVG figures, with 2× PNG exports when system Cairo is available."""
import ctypes as C
import ctypes.util
import math
from pathlib import Path
from xml.sax.saxutils import escape

COLORS = {"immediate": "#426594", "fixed_size": "#8a542a", "fixed_window": "#795986", "dcab": "#087d70",
          "no-deadline": "#b04d55", "no-fee": "#426594", "no-arrival": "#8a542a"}
LABELS = {"immediate": "Immediate", "fixed_size": "Fixed-size", "fixed_window": "Fixed-window",
          "dcab": "DCAB", "no-deadline": "No deadline", "no-fee": "No fee", "no-arrival": "No arrival"}
METHODS = list(COLORS)[:4]
ABLATIONS = ["dcab", "no-deadline", "no-fee", "no-arrival"]
GRAY = "#dae2e8"
INK = "#172832"


class Canvas:
    def __init__(self, title, subtitle, width=1120, height=490):
        self.width, self.height, self.items = width, height, []
        self.text(32, 45, title, 25)
        self.text(32, 71, subtitle, 13)

    def line(self, x, y, end_x, end_y, color=GRAY, width=1):
        self.items.append(("line", x, y, end_x, end_y, color, width))

    def dot(self, x, y, color, radius=4):
        self.items.append(("dot", x, y, radius, color))

    def text(self, x, y, value, size=12, centered=False, color=INK):
        self.items.append(("text", x, y, str(value), size, centered, color))

    def write(self, directory, name):
        svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" height="{self.height}" '
               f'viewBox="0 0 {self.width} {self.height}"><rect width="100%" height="100%" fill="white"/>']
        for typ, *a in self.items:
            if typ == "line":
                x, y, x1, y1, col, w = a
                svg.append(f'<path d="M{x:.2f},{y:.2f}L{x1:.2f},{y1:.2f}" fill="none" stroke="{col}" stroke-width="{w}"/>')
            elif typ == "dot":
                x, y, r, col = a
                svg.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{r}" fill="{col}"/>')
            else:
                x, y, value, size, centered, col = a
                anchor = "middle" if centered else "start"
                svg.append(f'<text x="{x:.2f}" y="{y:.2f}" fill="{col}" font-size="{size}" '
                           f'text-anchor="{anchor}" font-family="Arial,sans-serif">{escape(value)}</text>')
        (directory / f"{name}.svg").write_text("\n".join([*svg, "</svg>", ""]))
        raster(self, directory / f"{name}.png")


def raster(canvas, output):
    location = ctypes.util.find_library("cairo") or "/opt/homebrew/lib/libcairo.2.dylib"
    try:
        lib = C.CDLL(location)
    except OSError:
        return
    P, D, I, S = C.c_void_p, C.c_double, C.c_int, C.c_char_p

    def api(name, result, *args):
        fn = getattr(lib, "cairo_" + name)
        fn.restype, fn.argtypes = result, args
        return fn

    surface = api("image_surface_create", P, I, I, I)(0, canvas.width * 2, canvas.height * 2)
    cr = api("create", P, P)(surface)
    rgb = api("set_source_rgb", None, P, D, D, D)
    move = api("move_to", None, P, D, D)
    to = api("line_to", None, P, D, D)
    stroke = api("stroke", None, P)
    pen = api("set_line_width", None, P, D)
    arc = api("arc", None, P, D, D, D, D, D)
    fill = api("fill", None, P)
    font = api("set_font_size", None, P, D)
    show = api("show_text", None, P, S)

    class Extents(C.Structure):
        _fields_ = [(name, D) for name in ["x_bearing", "y_bearing", "width", "height", "x_advance", "y_advance"]]

    extents = api("text_extents", None, P, S, C.POINTER(Extents))
    api("scale", None, P, D, D)(cr, 2, 2)
    rgb(cr, 1, 1, 1)
    api("paint", None, P)(cr)
    api("select_font_face", None, P, S, I, I)(cr, b"Arial", 0, 0)

    def color(col):
        rgb(cr, *(int(col[i:i+2], 16) / 255 for i in (1, 3, 5)))

    for typ, *a in canvas.items:
        if typ == "line":
            x, y, x1, y1, col, w = a
            color(col); pen(cr, w); move(cr, x, y); to(cr, x1, y1); stroke(cr)
        elif typ == "dot":
            x, y, r, col = a
            color(col); arc(cr, x, y, r, 0, 2 * math.pi); fill(cr)
        else:
            x, y, value, size, centered, col = a
            color(col); font(cr, size)
            value = value.encode()
            if centered:
                bounds = Extents()
                extents(cr, value, C.byref(bounds))
                x -= bounds.x_advance / 2
            move(cr, x, y); show(cr, value)
    status = api("surface_write_to_png", I, P, S)(surface, str(output).encode())
    api("destroy", None, P)(cr)
    api("surface_destroy", None, P)(surface)
    if status:
        raise RuntimeError(f"Cairo PNG export failed: {status}")


def axis(canvas, x, y, w, h, ymax, ylabel):
    ymax = max(ymax, 1e-9)
    for i in range(5):
        fraction = i / 4
        yy = y + h * (1 - fraction)
        canvas.line(x, yy, x + w, yy)
        canvas.text(x - 48, yy + 4, f"{ymax * fraction:,.3g}", 11)
    canvas.line(x, y, x, y + h, INK)
    canvas.line(x, y + h, x + w, y + h, INK)
    canvas.text(x, y - 12, ylabel, 13)
    return lambda value: y + h * (1 - value / ymax)


def legend(canvas, methods):
    for i, method in enumerate(methods):
        x = 40 + i * 140
        canvas.dot(x, canvas.height - 27, COLORS[method])
        canvas.text(x + 12, canvas.height - 23, LABELS[method])


def whisker(canvas, x, lo, hi, y, color):
    canvas.line(x, y(lo), x, y(hi), color, 1.2)
    for value in (lo, hi):
        canvas.line(x - 4, y(value), x + 4, y(value), color, 1.2)


def categorical(canvas, entries, labels, methods, x, y, w, h, ylabel):
    if not labels or not entries:
        return
    sy = axis(canvas, x, y, w, h, 1.12 * max(hi for _, hi, _ in entries.values()), ylabel)
    for i, label in enumerate(labels):
        center = x + (i + .5) * w / len(labels)
        canvas.text(center, y + h + 23, label, 11, True)
        for j, method in enumerate(methods):
            value = entries.get((label, method))
            if not value:
                continue
            lo, hi, avg = value
            xx = center + (j - (len(methods) - 1) / 2) * min(19, w / len(labels) / 6)
            whisker(canvas, xx, lo, hi, sy, COLORS[method])
            canvas.dot(xx, sy(avg), COLORS[method])


def triple(row, metric, scale=1):
    return tuple(row[f"{metric}_{k}"] * scale for k in ("lo", "hi", "mean"))


def build_figures(root, analysis, rows, timeline):
    folder = root / "figures"
    folder.mkdir(exist_ok=True)
    note = "Synthetic simulation · points are means · whiskers are 95% seed-bootstrap intervals"
    macro = analysis["e1_macro"]
    for name, title, metric, unit, scale in [
        ("four-strategy-cost", "Four-strategy cost comparison", "cost", "Execution fee (gwei / arrival)", 1),
        ("deadline-miss-rate", "Deadline miss rate", "miss", "Deadline misses (% of arrivals)", 100),
    ]:
        c = Canvas(title, note + " · E1 equal-scenario macro-average")
        entries = {(LABELS[m], m): tuple(macro[m][metric][k] * scale for k in ("lo", "hi", "mean")) for m in METHODS}
        categorical(c, entries, [LABELS[m] for m in METHODS], METHODS, 95, 128, 940, 270, unit)
        legend(c, METHODS)
        c.write(folder, name)

    c = Canvas("Cost–latency Pareto comparison", "Synthetic E1 · equal-scenario means · frontier among four representative strategies")
    points = sorted((macro[m]["e2e_p95"]["mean"] / 1000, macro[m]["cost"]["mean"], m) for m in METHODS)
    sx = lambda sec: 95 + 940 * sec / (1.12 * max(p[0] for p in points))
    sy = axis(c, 95, 128, 940, 270, 1.12 * max(p[1] for p in points), "Execution fee (gwei / arrival)")
    xmax = 1.12 * max(p[0] for p in points)
    for i in range(5):
        value = xmax * i / 4
        c.text(sx(value), 416, f"{value:.2g}", 11, True)
    c.text(560, 438, "Mean run-level P95 end-to-end latency (s)", 13, True)
    previous = None
    for sec, fee, method in points:
        if previous is None or fee < previous[1]:
            if previous:
                c.line(sx(previous[0]), sy(previous[1]), sx(sec), sy(fee), INK, 1.4)
            previous = (sec, fee)
        c.dot(sx(sec), sy(fee), COLORS[method], 6)
    legend(c, METHODS)
    c.write(folder, "cost-latency-pareto")

    factors = [
        ("arrival-rate", "Arrival-rate sensitivity", [("arrival-0.1", "0.1"), ("reference", "1"), ("arrival-5", "5")], "Payments / s"),
        ("fee-volatility", "Fee volatility sensitivity", [("fee-constant", "Constant"), ("reference", "Periodic"), ("fee-spike", "Spikes")], "Fee environment"),
        ("deadline", "Deadline sensitivity", [("deadline-5000", "5"), ("reference", "30"), ("deadline-120000", "120")], "Deadline budget (s)"),
        ("executor-capacity", "Executor-capacity sensitivity", [("capacity-1", "1"), ("capacity-2", "2"), ("reference", "4"), ("capacity-8", "8")], "In-flight slots"),
    ]
    e2 = {(r["scenario"], r["strategy"]): r for r in rows if r["stage"] == "E2"}
    for name, title, conditions, xlabel in factors:
        c = Canvas(title, note + " · E2 one factor at a time")
        labels = [label for case, label in conditions if (case, "dcab") in e2]
        for x, metric, label, scale in [(92, "cost", "Execution fee (gwei / arrival)", 1), (645, "miss", "Deadline misses (%)", 100)]:
            values = {(legend_label, method): triple(e2[case, method], metric, scale)
                      for case, legend_label in conditions for method in METHODS if (case, method) in e2}
            categorical(c, values, labels, METHODS, x, 128, 390, 270, label)
            c.text(x + 195, 444, xlabel, 13, True)
        legend(c, METHODS)
        c.write(folder, name)

    e3 = [r for r in rows if r["stage"] == "E3"]
    short = {"dense": "Dense", "sparse-tight": "Sparse", "volatile-loose": "Volatile", "busy-mixed": "Busy"}
    labels = [short[name] for name in short if any(r["scenario"] == name for r in e3)]
    c = Canvas("DCAB ablation study", note + " · E3 single-component removals")
    for x, metric, unit, scale in [(92, "cost", "Execution fee (gwei / arrival)", 1), (645, "miss", "Deadline misses (%)", 100)]:
        values = {(short[r["scenario"]], r["strategy"]): triple(r, metric, scale) for r in e3}
        categorical(c, values, labels, ABLATIONS, x, 128, 390, 270, unit)
    legend(c, ABLATIONS)
    c.write(folder, "ablation")

    subset = [r for r in rows if r["stage"] == "E4"]
    c = Canvas("DCAB parameter sensitivity", note + " · E4 reference workload, one parameter at a time", height=790)
    for i, (key, unit, divisor) in enumerate([("maxWaitMs", "Maximum wait (s)", 1000), ("lookaheadMs", "Lookahead (s)", 1000),
         ("deadlineSafetyMs", "Safety margin (s)", 1000), ("minSavingsBps", "Savings threshold (%)", 100),
         ("arrivalTauMs", "Arrival time constant (s)", 1000)]):
        values = sorted((int(r["strategy"].rsplit("-", 1)[1]), r) for r in subset if r["strategy"].startswith(key + "-"))
        labels = [f"{v/divisor:g}" for v, _ in values]
        entries = {(label, "dcab"): triple(r, "cost") for label, (_, r) in zip(labels, values)}
        x, y = 82 + (i % 3) * 370, 137 + (i // 3) * 309
        categorical(c, entries, labels, ["dcab"], x, y, 265, 207, "Execution fee (gwei / arrival)")
        c.text(x + 132, y + 255, unit, 13, True)
    legend(c, ["dcab"])
    c.write(folder, "parameter-sensitivity")

    if timeline:
        c = Canvas("DCAB decision timeline", "Synthetic E3 · volatile-loose, seed 1 · first 120 s · decisions from raw trace", height=540)
        subset = [r for r in timeline if r["timeMs"] <= 120000]
        sx = lambda t: 95 + t / 120000 * 940
        sy = axis(c, 95, 135, 940, 190, max(int(r["currentFeeWei"]) for r in subset) / 1e9 * 1.10, "Gas price (gwei / gas)")
        for field, color in [("currentFeeWei", "#426594"), ("predictedFeeWei", "#8a542a")]:
            for a, b in zip(subset, subset[1:]):
                ya, yb = sy(int(a[field]) / 1e9), sy(int(b[field]) / 1e9)
                c.line(sx(a["timeMs"]), ya, sx(b["timeMs"]), ya, color, 1.4)
                c.line(sx(b["timeMs"]), ya, sx(b["timeMs"]), yb, color, 1.4)
        for tick in range(0, 121, 20):
            c.text(sx(tick * 1000), 349, tick, 11, True)
        c.text(530, 373, "Simulation time (s)", 13, True)
        action_rows = {"individual": (405, "#426594"), "atomic_batch": (428, "#087d70"), "wait": (451, "#8a542a")}
        for action, (y, col) in action_rows.items():
            c.line(95, y, 1035, y)
            c.text(13, y + 4, action.replace("_", " "), 11)
            for d in subset:
                if d["chosenAction"] == action:
                    c.dot(sx(d["timeMs"]), y, col, 3)
        c.text(95, 501, "Current fee", 13, color="#426594")
        c.text(220, 501, "Predicted fee", 13, color="#8a542a")
        c.write(folder, "decision-timeline")

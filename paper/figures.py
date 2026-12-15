"""Render paper-sized vector charts with system Cairo."""
import ctypes as c
import ctypes.util
from pathlib import Path

INK = "#16303a"
GRID = "#dbe5e7"
COLORS = ["#405e8b", "#a15b38", "#7e5a8e", "#128273", "#a25465", "#576774"]
LABELS = ["Immediate", "Fixed-size", "Fixed-window", "DCAB"]


class Figure:
    def __init__(self, w, h):
        self.width, self.height, self.items = w, h, []

    def line(self, x, y, a, b, color=GRID, weight=.65):
        self.items.append(("line", x, y, a, b, color, weight))

    def dot(self, x, y, color, size=2.2):
        self.items.append(("dot", x, y, size, color))

    def text(self, x, y, value, size=8, align="left", color=INK):
        self.items.append(("text", x, y, str(value), size, align, color))

    def box(self, x, y, w, h, color):
        self.items.append(("box", x, y, w, h, color))

    def write(self, path):
        lib = c.CDLL(ctypes.util.find_library("cairo") or "/opt/homebrew/lib/libcairo.2.dylib")
        ptr, dbl, integer, string = c.c_void_p, c.c_double, c.c_int, c.c_char_p
        def bind(name, result, *args):
            f = getattr(lib, "cairo_" + name)
            f.restype, f.argtypes = result, args
            return f

        surface = bind("pdf_surface_create", ptr, string, dbl, dbl)(str(path).encode(), self.width, self.height)
        bind("pdf_surface_restrict_to_version", None, ptr, integer)(surface, 1)
        cr = bind("create", ptr, ptr)(surface)
        rgb = bind("set_source_rgb", None, ptr, dbl, dbl, dbl)
        move = bind("move_to", None, ptr, dbl, dbl)
        to = bind("line_to", None, ptr, dbl, dbl)
        stroke = bind("stroke", None, ptr)
        pen = bind("set_line_width", None, ptr, dbl)
        new_path = bind("new_path", None, ptr)
        arc = bind("arc", None, ptr, dbl, dbl, dbl, dbl, dbl)
        rect = bind("rectangle", None, ptr, dbl, dbl, dbl, dbl)
        fill = bind("fill", None, ptr)
        font = bind("set_font_size", None, ptr, dbl)
        show = bind("show_text", None, ptr, string)
        bind("select_font_face", None, ptr, string, integer, integer)(cr, b"Arial", 0, 0)

        class Extent(c.Structure):
            _fields_ = [(k, dbl) for k in ("x", "y", "width", "height", "advance", "vertical")]

        extent = bind("text_extents", None, ptr, string, c.POINTER(Extent))
        def set_color(hex_color):
            rgb(cr, *(int(hex_color[i:i+2], 16) / 255 for i in (1, 3, 5)))

        for kind, *a in self.items:
            if kind == "line":
                x, y, xx, yy, color, weight = a
                set_color(color); pen(cr, weight); move(cr, x, y); to(cr, xx, yy); stroke(cr)
            elif kind == "dot":
                x, y, radius, color = a
                set_color(color); new_path(cr); arc(cr, x, y, radius, 0, 6.2831853); fill(cr)
            elif kind == "box":
                x, y, w, h, color = a
                set_color(color); new_path(cr); rect(cr, x, y, w, h); fill(cr)
            else:
                x, y, s, size, align, color = a
                set_color(color); font(cr, size)
                text = s.encode()
                if align != "left":
                    bounds = Extent()
                    extent(cr, text, c.byref(bounds))
                    x -= bounds.advance / (2 if align == "center" else 1)
                move(cr, x, y); show(cr, text)
        bind("show_page", None, ptr)(cr)
        bind("destroy", None, ptr)(cr)
        bind("surface_destroy", None, ptr)(surface)


def axes(f, x, y, width, height, ticks, unit):
    low, high = ticks[0], ticks[-1]
    scale = lambda v: y+height-(v-low)/(high-low)*height
    for value in ticks:
        f.line(x, scale(value), x+width, scale(value))
        f.text(x-5, scale(value)+2.6, f"{value:g}", align="right")
    f.line(x, y, x, y+height, INK)
    f.line(x, y+height, x+width, y+height, INK)
    f.text(x, y-7, unit)
    return scale


def legend(f, labels, colors, y, widths=None):
    x = 12
    for i, (label,color) in enumerate(zip(labels,colors)):
        f.dot(x,y-2,color)
        f.text(x+6,y,label)
        x += widths[i] if widths else 68


def segments(f, points, color):
    for (x,y),(a,b) in zip(points,points[1:]):
        f.line(x,y,a,b,color,1.2)
    for x,y in points:
        f.dot(x,y,color)


def render_architecture(path):
    f = Figure(510, 217)
    sim, measured, shared = "#e8f3f1", "#e7edf6", "#eef1f2"
    edge = "#44636c"

    def node(x, y, w, h, lines, color):
        f.box(x, y, w, h, color)
        first = y + h / 2 + 3 - (len(lines) - 1) * 5
        for index, line in enumerate(lines):
            f.text(x + w / 2, first + 10 * index, line, 8.5, "center")

    def arrow(*points):
        for (x, y), (xx, yy) in zip(points, points[1:]):
            f.line(x, y, xx, yy, edge, .85)
        x, y = points[-1]
        px, py = points[-2]
        length = ((x - px)**2 + (y - py)**2)**.5
        dx, dy = (x - px) / length, (y - py) / length
        for sign in (-1, 1):
            f.line(x, y, x - 4*dx + sign*2.4*dy, y - 4*dy - sign*2.4*dx, edge, .85)

    f.text(5, 13, "A   Synthetic scheduling", 10)
    node(184, 5, 139, 33, ["Arrival-rate Estimator · Fee Estimator",
                           "Execution-delay Estimator"], sim)
    node(346, 5, 154, 33, ["Gas Cost and Service Models", "Local gas profile", "E5: Base gas + receipt delays"], shared)
    node(5, 53, 71, 32, ["Payment", "Request Input"], sim)
    node(88, 53, 65, 32, ["Payment", "Queue"], sim)
    node(184, 53, 139, 32, ["DCAB Decision Engine", "or Baseline"], sim)
    node(346, 53, 82, 32, ["Individual / Atomic", "Batch / Wait"], sim)
    node(440, 53, 60, 32, ["Discrete-event", "Simulator"], sim)
    node(418, 97, 82, 23, ["Simulation Results"], sim)
    for x, xx in [(76, 88), (153, 184), (323, 346), (428, 440)]:
        arrow((x, 69), (xx, 69))
    arrow((254, 38), (254, 53))
    arrow((390, 38), (390, 45), (307, 45), (307, 53))
    arrow((470, 85), (470, 97))

    f.text(5, 113, "B   Independent contract measurements", 10)
    node(5, 124, 82, 36, ["Independent", "Benchmark Runner"], measured)
    node(99, 124, 110, 36, ["IndividualPayment", "AtomicBatchPayment"], measured)
    node(221, 124, 107, 36, ["Local Hardhat", "Ethereum Sepolia", "Base Sepolia"], measured)
    node(344, 124, 68, 36, ["Measured", "Receipts"], measured)
    node(424, 124, 76, 36, ["Gas and Fee", "Analysis"], measured)
    for x, xx in [(87, 99), (209, 221), (328, 344), (412, 424)]:
        arrow((x, 142), (xx, 142))
    f.line(334, 74, 334, 104, edge, .85)
    f.line(334, 104, 378, 104, edge, .85)
    f.line(378, 104, 378, 124, edge, .85)
    arrow((334, 64), (334, 22), (346, 22))
    f.text(376, 100, "Local / Base", 7.5, "right")
    arrow((500, 108), (506, 108), (506, 173), (264, 173), (264, 191))
    arrow((458, 160), (458, 183), (298, 183), (298, 191))
    node(215, 191, 110, 24, ["Research Results"], shared)
    node(369, 191, 131, 24, ["Interactive Dashboard"], shared)
    arrow((325, 203), (369, 203))
    f.write(path)


def render(directory, macro, scenarios, gas):
    directory.mkdir(exist_ok=True)
    render_architecture(directory/"architecture.pdf")

    f = Figure(510, 151)
    f.text(13, 11, "Local gas used by workload size", 10)
    for index, state in enumerate(("fresh","existing")):
        x = 41 + index*249
        sy = axes(f,x,36,190,75,[0,25,50,75,100],f"{state.title()} recipients (thousand gas/payment)")
        series = gas[state]["gas"]
        for method,color in zip(("direct","individual","atomic_batch"),COLORS[:3]):
            points=[]
            for label,values in series.items():
                import math
                n=int(label)
                xpos=x+190*math.log10(n)/2
                points.append((xpos,sy(values[method]/(1000*n))))
            segments(f,points,color)
        for n in (1,2,5,10,20,50,100):
            f.text(x+190*math.log10(n)/2,122,n,7,"center")
    f.text(255,134,"Payments per workload (log scale)",8,"center")
    legend(f,["Direct ERC-20","Individual","Atomic batch"],COLORS,146,[94,87,90])
    f.write(directory/"local-gas.pdf")

    f = Figure(245, 151)
    sy = axes(f,30,19,204,91,[0,5,10,15,20,25,30],"Deadline misses (%)")
    sx = lambda v: 30+(v-130)*204/90
    for tick in (140,160,180,200,220): f.text(sx(tick),122,tick,8,"center")
    f.text(132,137,"Modeled fee (thousand gwei/arrival)",8,"center")
    labels = ["Immediate","Fixed-size","Fixed-window","DCAB","Tuned size","Tuned window"]
    keys = ["immediate","fixed_size","fixed_window","dcab","fixed_size_tuned","fixed_window_tuned"]
    frontier = []
    best_miss = float("inf")
    for key in sorted(keys, key=lambda name: macro[name]["cost"]["mean"]):
        missed = macro[key]["miss"]["mean"] * 100
        if missed < best_miss:
            frontier.append((sx(macro[key]["cost"]["mean"]/1000),sy(missed)))
            best_miss = missed
    for (x,y),(a,b) in zip(frontier,frontier[1:]):
        f.line(x,y,a,b,"#6c9c96",1)
    shifts = [(-8,-7),(6,13),(6,-7),(6,-3),(6,-5),(5,3)]
    for key,label,color,(dx,dy) in zip(keys,labels,COLORS,shifts):
        x = sx(macro[key]["cost"]["mean"]/1000); y=sy(macro[key]["miss"]["mean"]*100)
        f.dot(x,y,color,2.8)
        f.text(x+dx,y+dy,label,7,"right" if dx<0 else "left")
    f.text(132,148,"E1 scenario macro-averages",7,"center")
    f.write(directory/"cost-deadline.pdf")

    f = Figure(510,154)
    for index, (names,labels,title) in enumerate([
        (["arrival-0.1","reference","arrival-5"],["0.1","1","5"],"Arrival rate (payments/s)"),
        (["fee-constant","reference","fee-spike"],["Constant","Periodic","Spikes"],"Fee environment"),
    ]):
        x = 41+index*252
        sy = axes(f,x,23,195,89,[75,125,175,225,275,300],"Modeled fee (thousand gwei/arrival)")
        for j,label in enumerate(labels):
            f.text(x+16+j*81,123,label,8,"center")
        for key,col in zip(("immediate","fixed_size","fixed_window","dcab"),COLORS):
            segments(f,[(x+16+j*81,sy(float(scenarios["E2",name,key]["cost_mean"])/1000)) for j,name in enumerate(names)],col)
        f.text(x+97,136,title,8,"center")
    legend(f,LABELS,COLORS,150)
    f.write(directory/"sensitivity.pdf")

    f = Figure(510,132)
    cells=[("busy-mixed","no-deadline","miss_mean",100,25,"Congested / mixed deadlines","Deadline misses (%)"),
           ("volatile-loose","no-fee","cost_mean",.001,200,"Volatile / loose deadlines","Fee (thousand gwei/arrival)"),
           ("dense","no-arrival","e2e_p95_mean",.001,12,"Dense / constant fees","Mean run P95 latency (s)")]
    for i,(name,ablation,metric,scale,top,heading,label) in enumerate(cells):
        x=35+i*170
        f.text(x+51,10,heading,8,"center")
        sy=axes(f,x,30,116,68,[0,top/2,top],label)
        for j,key in enumerate(("dcab",ablation)):
            n=float(scenarios["E3",name,key][metric])*scale
            xx=x+17+j*57
            f.box(xx,sy(n),27,sy(0)-sy(n), COLORS[3] if j==0 else COLORS[4])
            f.text(xx+13.5,sy(n)-4,f"{n:.1f}",7,"center")
        f.text(x+30,110,"Full",8,"center")
        f.text(x+88,110,{"no-deadline":"No deadline","no-fee":"No fee","no-arrival":"No arrival"}[ablation],8,"center")
    f.text(255,125,"Single-component removals; panels have different units.",8,"center")
    f.write(directory/"ablation.pdf")
    return {
        "architecture.pdf":["contracts/","src/scheduler/","frontend/README.md"],
        "local-gas.pdf":["results/local-gas/summary.csv"],
        "cost-deadline.pdf":["results/scheduler-evaluation/full/analysis.json"],
        "sensitivity.pdf":["results/scheduler-evaluation/full/scenario_summary.csv (E2)"],
        "ablation.pdf":["results/scheduler-evaluation/full/scenario_summary.csv (E3)"],
    }

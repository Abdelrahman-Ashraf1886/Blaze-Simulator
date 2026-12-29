"""SVG output for the S04 screens. A missing point starts a new path segment."""
from html import escape
import math

STYLES = [("#146782", ""), ("#8a3b21", "8 4"), ("#473c72", "2 4"), ("#262626", "11 4 2 4")]


def path_data(points, project):
    commands, pen = [], "M"
    for x, y in points:
        if y is None:
            pen = "M"
            continue
        sx, sy = project(x, y)
        commands.append(f"{pen}{sx:.1f},{sy:.1f}")
        pen = "L"
    return "".join(commands)


def ticks(lower, upper, count=5):
    rough = (upper - lower) / count
    base = 10 ** math.floor(math.log10(max(rough, 1e-12)))
    step = next(factor * base for factor in (1, 2, 2.5, 5, 10) if factor * base >= rough)
    return [i * step for i in range(math.ceil(lower / step), math.floor(upper / step) + 1)]


def chart(path, title, x_label, y_label, panels, x_bounds, *, log=False, category=None, dots=False):
    """Panels share an x scale. Each item is (title, traces, fault window)."""
    width, left, right, step = 940, 95, 900, 194
    height = 100 + len(panels)*step
    xmin, xmax = x_bounds
    sx = lambda x: left + (x-xmin)/(xmax-xmin)*(right-left)
    values = [f'<svg xmlns="http://www.w3.org/2000/svg" role="img" viewBox="0 0 {width} {height}" width="{width}" height="{height}">',
              f'<title>{escape(title)}</title><rect width="100%" height="100%" fill="white"/>',
              '<g font-family="system-ui,sans-serif" font-size="13" fill="#17252f">']
    def label(x, y, text, anchor="start", **attrs):
        extra = "".join(f' {key.replace("_", "-")}="{val}"' for key, val in attrs.items())
        values.append(f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}"{extra}>{escape(str(text))}</text>')
    label(left, 27, title, font_weight="bold", font_size=19)
    keys = dict.fromkeys(name for _, traces, _ in panels for name in traces)
    styles = dict(zip(keys, STYLES * (1 + len(keys)//len(STYLES))))
    for i, (name, (color, dash)) in enumerate(styles.items()):
        x = left + 185*i
        values.append(f'<path d="M{x} 49h28" fill="none" stroke="{color}" stroke-width="2" stroke-dasharray="{dash}"/>')
        label(x+34, 53, name)
    if any(fault for _, _, fault in panels):
        values.append('<rect x="793" y="41" width="16" height="13" fill="#e1e6eb"/>')
        label(815, 53, "Fault window")
    for i, (heading, traces, span) in enumerate(panels):
        top = 91 + i*step
        bottom = top + 128
        label(left, top-9, heading, font_weight="bold")
        ymax = max((y for series in traces.values() for x, y in series
                    if xmin <= x <= xmax and y is not None), default=1.)
        if log:
            y_ticks = [0, 1]
            y_ticks += [10.**e for e in range(1, math.ceil(math.log10(max(ymax, 10.)))+1)]
            ymax = max(y_ticks)
            transform = lambda y: math.log10(1. + y)
        else:
            ymax = max(0.01, ymax)
            grid = ticks(0, ymax)
            ymax = grid[-1] + (grid[1] - grid[0]) if len(grid) > 1 else ymax
            y_ticks = ticks(0, ymax)
            transform = lambda y: y
        sy = lambda y: bottom - transform(y)/transform(ymax)*(bottom-top)
        if span:
            values.append(f'<rect x="{sx(span[0]):.1f}" y="{top}" width="{sx(span[1])-sx(span[0]):.1f}" height="128" fill="#e1e6eb"/>')
        last_tick = -math.inf
        for y in reversed(y_ticks):
            yy = sy(y)
            if yy - last_tick < 13:
                continue
            last_tick = yy
            values.append(f'<path d="M{left},{yy:.1f}H{right}" stroke="#cdd6dc"/>')
            label(left-8, yy+4, f"{y:g}", "end")
        xticks = category or {x: f"{x:g}" for x in ticks(xmin, xmax, 8)}
        for x, tick in xticks.items():
            xx = sx(x)
            values.append(f'<path d="M{xx:.1f},{bottom}v5" stroke="#657681"/>')
            label(xx, bottom+18, tick, "middle", font_size=11)
        label(left-61, top+62, y_label, "middle", transform=f"rotate(-90 {left-61} {top+62})")
        for name, trace in traces.items():
            color, dash = styles[name]
            visible = [(x, y) for x, y in trace if xmin <= x <= xmax]
            d = path_data(visible, lambda x, y: (sx(x), sy(y)))
            if not dots:
                values.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.5" stroke-dasharray="{dash}"/>')
            for x, y in visible:
                if y is not None and (dots or len(visible) <= 2):
                    dx, dy = sx(x), sy(y)
                    mark = STYLES.index(styles[name])
                    if mark == 0:
                        values.append(f'<circle cx="{dx:.1f}" cy="{dy:.1f}" r="4" fill="{color}"/>')
                    elif mark == 1:
                        values.append(f'<rect x="{dx-3:.1f}" y="{dy-3:.1f}" width="6" height="6" fill="none" stroke="{color}" stroke-width="2"/>')
                    else:
                        values.append(f'<path d="M{dx-4:.1f},{dy+3:.1f}l4,-7l4,7z" fill="{color}"/>')
    label((left+right)/2, height-13, x_label, "middle")
    path.write_text("\n".join(values + ["</g></svg>\n"]), encoding="utf-8")

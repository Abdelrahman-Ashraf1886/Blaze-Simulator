"""Shared S03 benchmark output. The plots use SVG so replay needs only Python."""

import csv
from html import escape
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / "documentation/alamein/evidence/P08"
S03 = ROOT / "documentation/validation/S03"
BINARY = ROOT / ("simulation-engine/target/debug/examples/s03_airflow" + (".exe" if os.name == "nt" else ""))


def engine(binary, *args, payload=None):
    result = subprocess.run([str(binary.resolve()), *map(str, args)], input=payload or b"",
                            capture_output=True, check=False)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip())
    return result


def dump(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def csv_rows(path, rows):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def chart(path, title, xlabel, panels, tick_labels=None):
    """Draw aligned panels. Each panel has a y-axis label and named series."""
    width, left, right, panel_height = 930, 110, 690, 205
    bottom = 65 + len(panels) * panel_height
    colors = ("#63788b", "#16746b", "#b04c35", "#6649a3", "#1d5b92",
              "#a06517", "#59632a", "#485365", "#9b4b71", "#127486")
    series_names = list(dict.fromkeys(name for _, series in panels for name in series))
    palette = dict(zip(series_names, colors * (1 + len(series_names) // len(colors))))
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{bottom + 25}" '
           f'viewBox="0 0 {width} {bottom + 25}" role="img">',
           f'<title>{escape(title)}</title><rect width="100%" height="100%" fill="#fff"/>',
           '<g font-family="system-ui,sans-serif" font-size="12" fill="#212f38">']

    def label(x, y, content, anchor="start"):
        out.append(f'<text x="{x}" y="{y}" text-anchor="{anchor}">{escape(str(content))}</text>')

    label(left, 25, title)
    for i, name in enumerate(series_names):
        y = 60 + i * 21
        out.append(f'<path d="M720 {y-4}h18" stroke="{palette[name]}" stroke-width="2"/>')
        label(745, y, name)
    for i, (ylabel, series) in enumerate(panels):
        points = [(x, y) for trace in series.values() for x, y in trace if y is not None]
        if not points:
            continue
        xmin, xmax = min(x for x, _ in points), max(x for x, _ in points)
        ymin, ymax = min(y for _, y in points), max(y for _, y in points)
        if ymin == ymax:
            pad = max(abs(ymin) * 0.05, 0.001)
            ymin, ymax = ymin - pad, ymax + pad
        top = 60 + i * panel_height
        floor = top + 145

        def screen(x, y):
            return (left + (x - xmin) / (xmax - xmin or 1) * (right - left),
                    floor - (y - ymin) / (ymax - ymin) * (floor - top))

        label(left, top - 7, ylabel)
        for j in range(5):
            y = ymin + (ymax - ymin) * j / 4
            _, sy = screen(xmin, y)
            out.append(f'<path d="M{left} {sy}H{right}" stroke="#e2e9ee"/>')
            label(left - 8, sy + 4, f"{y:.4g}", "end")
        if i == len(panels) - 1:
            ticks = tick_labels or {xmin + (xmax - xmin) * k / 5: f"{xmin + (xmax - xmin) * k / 5:.4g}"
                                    for k in range(6)}
            for x, tick in ticks.items():
                sx, _ = screen(x, ymin)
                label(sx, floor + 17, tick, "middle")
        for name, trace in series.items():
            color = palette[name]
            coords = [screen(x, y) for x, y in trace if y is not None]
            path_data = " ".join(f"{x:.2f},{y:.2f}" for x, y in coords)
            out.append(f'<polyline points="{path_data}" fill="none" stroke="{color}" stroke-width="1.5"/>')
            if len(coords) <= 25:
                for x, y in coords:
                    out.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="2.5" fill="{color}"/>')
    label((left + right) / 2, bottom, xlabel, "middle")
    path.write_text("\n".join(out + ["</g></svg>\n"]), encoding="utf-8")

"""Vinci counter-rotating logo: writes every SVG in this folder. Run: python build.py && node render.mjs

The pointed edge of each blade leads. Front right and rear left turn CCW, front left
and rear right turn CW, matching the quad-X motor order in electron/ipc/firmware.ts.
"""
import math, os, re
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "..", "..")


def srgb(L, C, H):
    """oklch to #rrggbb, clipped to sRGB."""
    a, b = C * math.cos(math.radians(H)), C * math.sin(math.radians(H))
    l, m, s = ((L + x * a + y * b) ** 3 for x, y in ((.3963377774, .2158037573), (-.1055613458, -.0638541728), (-.0894841775, -1.291485548)))
    rgb = (4.0767416621*l - 3.3077115913*m + .2309699292*s, -1.2684380046*l + 2.6097574011*m - .3413193965*s,
           -.0041960863*l - .7034186147*m + 1.707614701*s)
    enc = lambda v: 12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055
    return "#" + "".join("%02x" % round(255 * enc(min(1, max(0, v)))) for v in rgb)


with open(os.path.join(ROOT, "src", "styles", "globals.css"), encoding="utf-8") as f:
    THEME = {n: tuple(map(float, v.split())) for n, v in re.findall(r"--color-([\w-]+): oklch\(([\d. ]+)\);", f.read())}

# Every colour comes from the app theme. On paper the accent keeps its hue and is darkened to stay readable.
FG, ACCENT, PANEL, EDGE = (srgb(*THEME[n]) for n in ("fg", "accent", "panel", "line-strong"))
INK, ACCENT_PRINT = PANEL, srgb(.52, .09, THEME["accent"][2])
PAL = {"light": (INK, ACCENT_PRINT), "dark": (FG, ACCENT), "ink": (INK, INK), "white": ("#ffffff", "#ffffff")}
live = lambda name: f"var(--color-{name})"

lerp = lambda a, b, t: tuple(a[i] + (b[i] - a[i]) * t for i in (0, 1))


def solve(fn, target):
    """t where the blade point crosses |x| = target once the arm sits at 45 degrees."""
    lo, hi = 0, 1
    for _ in range(50):
        t = (lo + hi) / 2
        p = fn(t)
        if (p[0] - p[1]) / math.sqrt(2) > target: lo = t
        else: hi = t
    return lo


def blade(angle, ccw, slit=28, gap=28, neck=138):
    g = slit / 2
    tip, point, notch, ctrl = (-62, -597), (-158, -158), (-65, -195), (-120, -198)
    e = lerp(tip, point, solve(lambda t: lerp(tip, point, t), gap / 2))
    quad = lambda t: lerp(lerp(notch, ctrl, t), lerp(ctrl, point, t), t)
    t = solve(quad, gap / 2)
    q, c = quad(t), lerp(notch, ctrl, t)
    lead = [("M", tip), ("L", (-g, -602)), ("L", (-g, -neck)), ("L", (-42, -neck + 3)), ("L", notch), ("Q", c, q), ("L", e)]
    trail = [("M", (62, -597)), ("L", (g, -602)), ("L", (g, -neck)), ("L", (42, -neck)), ("Q", (29, -237), (142, -275))]
    a = math.radians(angle)
    def f(p):
        x, y = (p[0] if ccw else -p[0]), p[1]
        return "%.1f %.1f" % (x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a))
    path = lambda s: "".join(o[0] + " ".join(map(f, o[1:])) for o in s) + "Z"
    return path(lead), path(trail)


def mark(ink, hot, size="display"):
    kw = {"display": {}, "32": dict(slit=44, gap=44, neck=168), "16": dict(slit=-6, gap=70, neck=205)}[size]
    out = "".join(f'<path fill="{ink}" d="{p}"/>' for a, ccw in ((45, 1), (135, 0), (225, 1), (315, 0)) for p in blade(a, ccw, **kw))
    if size == "16":
        return out + f'<circle r="135" fill="{hot}"/>'
    r, w, dot = ((97.5, 47, 48) if size == "display" else (111, 50, 40))
    return out + f'<circle r="{r}" fill="none" stroke="{hot}" stroke-width="{w}"/><circle r="{dot}" fill="{hot}"/>'


def word(ink):
    w, xh, cap = 106, 440, 620
    i = lambda x: f"M{x} 0V{-xh}h{w}V0ZM{x} {-cap}h{w}v{w}h{-w}Z"
    v = "M0 -620H126L290 -146L454 -620H580L353 0H227Z"
    x1 = 622; n = x1 + w + 80; a = n + w; top = -xh - 12
    nn = (f"M{n} 0V{-xh}h{w}V0ZM{a} {-xh+150}C{a} {-xh+20} {a+60} {top} {a+128} {top}C{a+232} {top} {a+276} {-xh+54} {a+276} {-xh+164}"
          f"V0h{-w}V{-xh+186}C{a+170} {-xh+112} {a+146} {-xh+82} {a+96} {-xh+82}C{a+36} {-xh+82} {a} {-xh+124} {a} {-xh+196}Z")
    R = (xh + 24) / 2; cx = a + 276 + 66 + R; cy = -xh / 2; m = R - w / 2; t = math.radians(43)
    X, Y = m * math.cos(t), m * math.sin(t)
    x2 = round(cx + R + 18)
    return (f'<path fill="{ink}" d="{v}{i(x1)}{nn}{i(x2)}"/><path fill="none" stroke="{ink}" stroke-width="{w}" '
            f'd="M{cx+X:.1f} {cy-Y:.1f}A{m} {m} 0 1 0 {cx+X:.1f} {cy+Y:.1f}"/>'), x2 + w


def tagline(text, width, y, ink):
    """Bahnschrift outlines justified to the word's width, so the SVG needs no font."""
    font = instantiateVariableFont(TTFont(r"C:\Windows\Fonts\bahnschrift.ttf"), {"wght": 500, "wdth": 100})
    gs, cmap = font.getGlyphSet(), font.getBestCmap()
    names = [cmap[ord(c)] for c in text]
    cap, em = 100, font["OS/2"].sCapHeight
    k = cap / em
    track = (width - sum(gs[n].width for n in names) * k) / (len(names) - 1)
    x, out = 0, ""
    for n in names:
        pen = SVGPathPen(gs, ntos=lambda v: "%.1f" % v)
        gs[n].draw(TransformPen(pen, (k, 0, 0, -k, x, y)))
        out += pen.getCommands(); x += gs[n].width * k + track
    print("tagline tracking %.1f units at cap height %d" % (track, cap))
    return f'<path fill="{ink}" d="{out}"/>'


def save(name, vb, body, folder=HERE, title="<title>Vinci</title>"):
    # vb may carry a pixel size (width, height) after the four viewBox numbers
    size = 'width="%d" height="%d" ' % vb[4:] if len(vb) > 4 else ""
    with open(os.path.join(folder, name + ".svg"), "w", encoding="utf-8", newline="\n") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" {size}viewBox="{" ".join(map(str, vb[:4]))}">{title}{body}</svg>\n')


def main():
    for pal, (ink, hot) in PAL.items():
        save(f"mark-{pal}", (-520, -520, 1040, 1040), mark(ink, hot))
        save(f"mark-32-{pal}", (-480, -480, 960, 960), mark(ink, hot, "32"))
        save(f"mark-16-{pal}", (-472, -472, 944, 944), mark(ink, hot, "16"))
        w, W = word(ink)
        # Mark spans 933 units; the word plus tagline block spans 800 and is centred on it.
        at = lambda b, y: f'<g transform="translate(610 {y})">{b}</g>'
        save(f"lockup-{pal}", (-520, -520, 1130 + W + 50, 1040), mark(ink, hot) + at(w, 310))
        save(f"lockup-tagline-{pal}", (-520, -520, 1130 + W + 50, 1040),
             mark(ink, hot) + at(w + tagline("FLIGHT & PHYSICS SIMULATION", W, 180, ink), 220))
    # App artwork. The two inlined files use the theme's CSS variables; the print one is an <img> on paper.
    assets = os.path.join(ROOT, "src", "assets")
    def lockup(name, ink, hot, **kw):  # the 32 px mark, because it shows about 32 px tall
        w, W = word(ink)
        save(name, (-472, -472, 1086 + W, 944, round((1086 + W) / 4), 236),
             mark(ink, hot, "32") + f'<g transform="translate(610 310)">{w}</g>', assets, **kw)
    def tile(name, size, k, bg, edge, ink, hot, *a, **kw):
        # A thin edge keeps the tile visible on a dark taskbar; below 48 px it would only blur.
        line = f' stroke="{edge}" stroke-width="8"' if size == "display" else ""
        m = 508 if line else 512
        save(name, (-512, -512, 1024, 1024, 512, 512),
             f'<rect x="{-m}" y="{-m}" width="{2*m}" height="{2*m}" rx="{215 if size != "16" else 190}" fill="{bg}"{line}/>'
             f'<g transform="scale({k})">{mark(ink, hot, size)}</g>', *a, **kw)
    lockup("vinci", live("fg"), live("accent"), title="")
    lockup("vinci-print", INK, ACCENT_PRINT)
    tile("vinci-icon", "32", .9, live("raised"), None, live("fg"), live("accent"), assets, title="")
    for size, k in (("display", .84), ("32", .9), ("16", .92)):
        tile("app-icon" + ("" if size == "display" else "-" + size), size, k, PANEL, EDGE, FG, ACCENT)
    print("theme colours: fg", FG, "accent", ACCENT, "tile", PANEL, "print accent", ACCENT_PRINT)


if __name__ == "__main__":
    main()

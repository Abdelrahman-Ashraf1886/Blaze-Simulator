"""Measure a labelled design part by part. No guessing: every part already says what it is."""
import numpy as np
from PIL import Image, ImageDraw
from scipy.spatial import ConvexHull
from .design import KINDS, points, turn

FLIP = np.array([-1., -1., 1.])                                    # file axes -> analyser axes (nose at -x)


def group(q):
    # A GPS mast is labelled 'mast' by the file or by design.mast_from_gps (a tube with the GPS on top).
    # A thin custom tube without a GPS (an antenna) is not a mast: it counts with the body, and the
    # drag formula still treats it as a slender bar.
    return KINDS[q["kind"]]


def _paint(polys, h):
    """Which cells each outline covers, as boolean pictures on one grid."""
    P = np.vstack(polys); lo = P.min(0) - 2*h; n = np.ceil((P.max(0) + 2*h - lo)/h).astype(int); out = []
    for p in polys:
        im = Image.new("1", tuple(int(a) for a in n)); ImageDraw.Draw(im).polygon([tuple(a) for a in ((p - lo)/h - .5)], fill=1); out.append(np.asarray(im))
    return out, lo


def _outline(p): return p[ConvexHull(p).vertices]


def _area(p): x, y = p.T; return .5*abs(np.sum(x*np.roll(y, -1) - y*np.roll(x, -1)))


def features(d, pitch_deg, h=.001):
    """The numbers the drag formulas and the trained model need, in metres."""
    a = np.radians(pitch_deg); wind = np.array([np.cos(a), 0, -np.sin(a)]); up = np.array([np.sin(a), 0, np.cos(a)]); parts = []; V = [points(q)*FLIP for q in d["parts"]]
    side = [_outline(np.c_[v[:, 1], v@up]) for v in V]; pics, _ = _paint(side, h); mid = [float((v@wind).mean()) for v in V]; front = np.full(pics[0].shape, np.inf)
    for p, x in zip(pics, mid): front[p] = np.minimum(front[p], x)
    for q, v, p, o, x in zip(d["parts"], V, pics, side, mid):
        s = q["shape"]; e = np.ptp(v, axis=0); R = turn(q["quaternion"]); seen = p.sum(); size = np.array(s["size"]) if s["type"] == "box" else np.array([2*s["radius"], 2*s["radius"], s["height"]]) if s["type"] == "cylinder" else e
        if s["type"] == "hull": R = np.eye(3)
        k = int(np.argmax(size)); axis = R[:, k]*FLIP; rest = [i for i in range(3) if i != k]; flat = max(rest, key=lambda i: abs(R[2, i])); other = rest[0] if rest[1] == flat else rest[1]
        top = ConvexHull(v[:, :2]).volume
        parts.append(dict(name=q["name"], group=group(q), area=_area(o), hidden=float((front[p] < x - .004).mean()) if seen else 0., size=e.tolist(), plan=float(top), round=s["type"] == "cylinder", upright=bool(s["type"] == "cylinder" and abs(R[2, 2]) > .9),
                          axis=axis.tolist(), length=float(size[k]), b=float(size[flat]), c=float(size[other]), depth=float(np.ptp(v@wind)), z=float(v[:, 2].mean())))
    m = dict(parts=parts, labelled=True); A = {}; union = np.zeros_like(pics[0])
    for g in {q["group"] for q in parts}:
        u = np.zeros_like(pics[0])
        for q, p in zip(parts, pics):
            if q["group"] == g: u |= p
        A[g] = float(u.sum()*h*h); union |= u
    m["frontal"] = A; m["frontal_total"] = float(union.sum()*h*h)
    m["arms"] = [dict(axis=q["axis"], length=q["length"], b=q["b"], c=q["c"], r=.5 if q["round"] else .02, z=q["z"]) for q in parts if q["group"] == "arms"]
    arm = [q for q in parts if q["group"] == "arms"]; m["arms_hidden"] = float(np.average([q["hidden"] for q in arm], weights=[q["area"] for q in arm])) if arm else 0.
    B = [v for v, q in zip(V, parts) if q["group"] == "body"]
    if B:
        P = np.vstack(B); e = np.ptp(P, axis=0); m["body"] = dict(size=e.tolist(), r=.02, z=float(P[:, 2].mean()), area0=A["body"])
        tops, _ = _paint([_outline(v[:, :2]) for v in B], .002); m["body_plan"] = float(np.any(tops, axis=0).sum()*4e-6)
    m["under_rotors"] = under_rotors(d, V, parts); return m


def under_rotors(d, V, parts, h=.002):
    """Airframe area below the rotor discs, seen from above, by group. The top part counts, and the centre fifth of each disc is left out."""
    rot = np.array(d["rotors"])*FLIP; R = d["propeller"]["diameter_in"]*.0127; low = [i for i, v in enumerate(V) if v[:, 2].min() < rot[:, 2].min()]; out = {}
    pics, lo = _paint([_outline(V[i][:, :2]) for i in low], h); n = pics[0].shape; owner = np.full(n, -1); z = np.full(n, -np.inf)
    for i, p in zip(low, pics):
        t = p & (V[i][:, 2].max() > z); owner[t] = i; z[t] = V[i][:, 2].max()
    y, x = np.mgrid[:n[0], :n[1]]; r = np.min([np.hypot(lo[0] + (x + .5)*h - c[0], lo[1] + (y + .5)*h - c[1]) for c in rot], axis=0); on = (r < R) & (r > .2*R)
    for i in low:
        a = float(((owner == i) & on).sum()*h*h)
        if a: out[parts[i]["group"]] = out.get(parts[i]["group"], 0) + a
    return out

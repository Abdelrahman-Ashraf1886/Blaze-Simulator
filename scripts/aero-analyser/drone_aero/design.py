"""Read a labelled drone design: every part with its kind, shape, size and place, as a simulator or CAD script knows them.
File axes: metres, x forward, y left, z up. The analyser works with the nose at -x, so points are turned half a turn about z."""
import json
import numpy as np, trimesh, manifold3d as m3
from .geometry import ModelError, _man

FORMAT, VERSION = "drone-aero-design", 1
# part kinds of the Blaze simulator, plus its two frame parts -> the group the report uses
KINDS = {"frame-plate": "body", "frame-arm": "arms", "motor": "motors", "battery": "body", "flight-controller": "body", "esc": "body", "gps": "mast", "camera": "payload",
         "sensor": "body", "landing-gear": "gear", "payload": "body", "custom": "body", "mast": "mast"}
SHAPES = "box needs size [x, y, z]; cylinder needs radius and height; hull needs points"


def turn(q):
    x, y, z, w = np.asarray(q, float)/np.linalg.norm(q)
    return np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])


def numbers(v, n, what):
    ok = isinstance(v, (list, tuple)) and len(v) == n and all(isinstance(a, (int, float)) and not isinstance(a, bool) and np.isfinite(a) for a in v)
    if not ok: raise ModelError(f"{what} must be {n} numbers.")
    return np.array(v, float)


def check(d):
    """Return a clean copy of the design, or say what is wrong with it."""
    if not isinstance(d, dict) or d.get("format") != FORMAT: raise ModelError(f"This is not a design file: 'format' must be '{FORMAT}'.")
    if d.get("version") != VERSION: raise ModelError(f"This analyser reads design files of version {VERSION}, and this one is version {d.get('version')}.")
    miss = [k for k in ("mass_kg", "propeller", "rotors", "parts") if not d.get(k)]
    if miss: raise ModelError("The design file is missing: " + ", ".join(miss) + ".")
    p = d["propeller"]
    if not isinstance(p, dict) or not p.get("diameter_in"): raise ModelError("'propeller' needs diameter_in.")
    for k, v in (("mass_kg", d["mass_kg"]), ("propeller.diameter_in", p["diameter_in"]), ("propeller.pitch_in", p.get("pitch_in") or 1), ("speed_ms", d.get("speed_ms") or 12)):
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not np.isfinite(v) or v <= 0: raise ModelError(f"'{k}' must be a number above zero.")
    if len(d["rotors"]) < 3: raise ModelError("'rotors' needs at least three points.")
    rotors = [numbers(r, 3, "Each rotor").tolist() for r in d["rotors"]]; parts = []
    for i, q in enumerate(d["parts"]):
        name = str(q.get("name") or f"part {i+1}"); kind = q.get("kind"); s = q.get("shape") or {}
        if kind == "propeller": continue                           # rotors are described by 'rotors' and 'propeller'
        if kind not in KINDS: raise ModelError(f"{name}: unknown kind '{kind}'. Use one of {', '.join(KINDS)}.")
        t = s.get("type")
        if t == "box": s = dict(type=t, size=numbers(s.get("size"), 3, f"{name}: size").tolist()); ok = min(s["size"]) > 0
        elif t == "cylinder": a = numbers([s.get("radius"), s.get("height")], 2, f"{name}: radius and height"); s = dict(type=t, radius=float(a[0]), height=float(a[1])); ok = min(a) > 0
        elif t == "hull": s = dict(type=t, points=[numbers(v, 3, f"{name}: each point").tolist() for v in s.get("points", [])]); ok = len(s["points"]) >= 4
        else: raise ModelError(f"{name}: unknown shape '{t}'. A {SHAPES}.")
        if not ok: raise ModelError(f"{name}: a {SHAPES}, all above zero.")
        rot = numbers(q.get("quaternion", [0, 0, 0, 1]), 4, f"{name}: quaternion [x, y, z, w]")
        if np.linalg.norm(rot) < 1e-6: raise ModelError(f"{name}: the quaternion is zero.")
        parts.append(dict(id=str(q.get("id") or f"p{i+1}"), name=name, kind=kind, shape=s, position=numbers(q.get("position"), 3, f"{name}: position").tolist(), quaternion=rot.tolist()))
    mast_from_gps(parts)
    out = dict(format=FORMAT, version=VERSION, name=str(d.get("name") or "Design"), mass_kg=float(d["mass_kg"]), speed_ms=float(d.get("speed_ms") or 12),
               propeller=dict(diameter_in=float(p["diameter_in"]), pitch_in=float(p["pitch_in"]) if p.get("pitch_in") else None), rotors=rotors, parts=parts)
    P = np.vstack([points(q) for q in parts]) if parts else np.zeros((0, 3))
    if not len(P): raise ModelError("The design has no parts besides propellers.")
    size = np.ptp(P, axis=0).max()
    if not .05 < size < 5: raise ModelError(f"The design is {size:.3g} m across. Sizes must be in metres.")
    for i, r in enumerate(rotors):
        gap = np.linalg.norm(np.maximum(0, np.maximum(P.min(0) - r, r - P.max(0))))
        if gap > .1*size: raise ModelError(f"Rotor {i+1} is {gap*1000:.0f} mm away from the airframe.")
    return out


def mast_from_gps(parts, reach=.02):
    """Label a custom tube that carries a GPS on its top end as the GPS mast (kind 'mast'), in place.

    Files that say 'mast' keep it. A thin custom tube with no GPS on it (an antenna, a pole) stays
    'custom', so its drag counts with the body and "move the GPS" changes never remove it."""
    gps = [points(q) for q in parts if q["kind"] == "gps"]
    for q in parts:
        s = q["shape"]
        if q["kind"] != "custom" or s["type"] != "cylinder" or not gps: continue
        axis = turn(q["quaternion"])[:, 2]; c = np.array(q["position"]); ends = [c + axis*s["height"]/2, c - axis*s["height"]/2]
        tip = max(ends, key=lambda e: e[2])
        for g in gps:
            low = g[:, 2].min(); mid = g.mean(0)
            if abs(low - tip[2]) <= reach and np.hypot(*(mid[:2] - tip[:2])) <= reach + s["radius"]: q["kind"] = "mast"; break


def local_points(s, n=48):
    if s["type"] == "box": return np.array([[a, b, c] for a in (-.5, .5) for b in (-.5, .5) for c in (-.5, .5)])*s["size"]
    if s["type"] == "hull": return np.array(s["points"], float)
    t = np.linspace(0, 2*np.pi, n, endpoint=False); c = np.c_[np.cos(t), np.sin(t)]*s["radius"]
    return np.vstack([np.c_[c, np.full(n, z)] for z in (-s["height"]/2, s["height"]/2)])


def points(q): return local_points(q["shape"])@turn(q["quaternion"]).T + q["position"]


def solid(d, grow=0.):
    """One closed solid in the analyser's axes. grow (metres) makes touching parts overlap slightly."""
    out = []
    for q in d["parts"]:
        s = q["shape"]
        if grow and s["type"] == "box": s = {**s, "size": [a + 2*grow for a in s["size"]]}
        if grow and s["type"] == "cylinder": s = {**s, "radius": s["radius"] + grow, "height": s["height"] + 2*grow}
        P = points({**q, "shape": s})*[-1, -1, 1]
        h = m3.Manifold.hull_points(P.astype(np.float32)); out.append(h)
    return m3.Manifold.batch_boolean(out, m3.OpType.Add)


def to_mesh(man):
    m = man.to_mesh(); return trimesh.Trimesh(m.vert_properties[:, :3], m.tri_verts, process=True)

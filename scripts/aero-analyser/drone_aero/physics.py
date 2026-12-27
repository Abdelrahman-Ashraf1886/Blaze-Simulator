"""Hand-calculation aerodynamics. Section data are published; SHELTER, the body's tilt rule and SCALE were settled by
comparing with the pilot simulations, and the result was then checked once on eight unseen designs."""
import json, os
import numpy as np

RHO, G = 1.225, 9.81
# Long bars across the flow, NACA TN 3038 (1953), Table I: drag coefficient by width/thickness and corner radius/thickness.
# Rows the table marks as measured at twice the Reynolds number (2e5) are left out: drone arms run near 2e4.
_TAB = {.5: ([.021, .083, .25, .5], [2.2, 1.9, 1.6, 1.6]), 1.: ([.021, .333, .5], [2.0, 1.0, 1.0]),
        2.: ([.042, .5], [1.4, .4])}
# Finite length: share of the long-bar drag left at a given length/thickness (standard circular-cylinder values).
_LEN = ([1, 2, 5, 10, 20, 40, 100], [.53, .57, .62, .68, .74, .82, .92])
BODY_3D = .5        # compact body against long bar: cube 1.05/2.0 and sphere 0.47/1.0 both give about one half
SHELTER = .3        # drag lost by the part of a member that sits directly behind another, several thicknesses downstream
SCALE = 1.25        # extra drag where parts join and disturb each other
WAKE = 1.4          # downwash speed at the airframe / ideal induced speed (1 at the rotor, 2 far below)


def bar_cd(fineness, r):
    f = np.clip(fineness, .5, 2); k = sorted(_TAB); v = [np.interp(r, *_TAB[q]) for q in k]
    return float(np.interp(np.log(f), np.log(k), v))


def length_factor(ld): return float(np.interp(np.log(max(ld, 1)), np.log(_LEN[0]), _LEN[1]))


def drag_parts(m, pitch_deg):
    """Drag area in m2 of each part from its measured features m (see features())."""
    if m.get("labelled"): return labelled_drag(m, pitch_deg)
    a = np.radians(pitch_deg); out = {}
    wind = np.array([np.cos(a), 0, -np.sin(a)])                    # the wind as the level drone sees it: nose down = from above
    for key in ("body", "payload"):
        b = m.get(key)
        if b:
            L, W, H = b["size"]; A0 = b.get("area0", b["area"])    # end-on drag, plus the flat top meeting the wind when tilted
            out[key] = (BODY_3D*bar_cd(L/np.sqrt(A0), b["r"])*A0*np.cos(a)**3
                        + BODY_3D*2*b["plan"]*abs(np.sin(a))**3) * (1 - SHELTER*b["hidden"])
    arms = m.get("arms") or []
    if arms:
        D = 0
        for q in arms:
            ax = np.array(q["axis"]); s = np.sqrt(max(0, 1 - (ax @ wind)**2)); n = wind - (ax @ wind)*ax; n /= np.linalg.norm(n)
            t = abs(n[2]); u = np.sqrt(1 - t*t); b = q["b"]*u + q["c"]*t; c = q["c"]*u + q["b"]*t
            D += bar_cd(c/b, q["r"]) * length_factor(2*q["length"]/b) * b * q["length"] * s**3
        out["arms"] = D * (1 - SHELTER*m["arms_hidden"])
    for key, cd in (("motors", length_factor(1.5)), ("legs", None), ("gear", length_factor(10))):
        b = m.get(key)
        if b:
            if key == "legs": cd = length_factor(2*b["length"]/max(b["d"], 1e-4)) * b.get("shape", 1.0)
            out[key] = cd * b.get("shape_g", 1.0) * b["area"] * (1 - SHELTER*b["hidden"])
    return {k: float(v)*SCALE for k, v in out.items()}


OPEN = 1.114         # joints on open frames; this and PLATE were set from the training simulations, never from the test drones
PLATE = 1.4         # force across a flat plate at a small angle, for each unit of plan area and squared sine


def labelled_drag(m, pitch_deg):
    """Drag area in m2 of each group of a labelled design, added up part by part (see measure.py)."""
    a = np.radians(pitch_deg); s2 = np.sin(a)**2; out = {}
    for q in m["parts"]:
        g = q["group"]; see = 1 - .7*q["hidden"]; front = max(q["area"] - q["plan"]*abs(np.sin(a)), .1*q["area"])      # stacked parts touch, so one behind another meets little wind
        ax = np.array(q["axis"]); wind = np.array([np.cos(a), 0, -np.sin(a)]); cross = np.sqrt(max(0, 1 - (ax@wind)**2)); slender = q["length"]/max(q["b"], q["c"]) > 4
        if g == "arms" or slender:                                 # a bar across the flow
            n = wind - (ax@wind)*ax; n /= max(np.linalg.norm(n), 1e-9); t = abs(n[2]) if abs(ax[2]) < .7 else 0.; u = np.sqrt(1 - t*t)
            b = q["b"]*u + q["c"]*t; c = q["c"]*u + q["b"]*t; D = bar_cd(c/b, .5 if q["round"] else .02)*length_factor(2*q["length"]/b if g == "arms" else q["length"]/b)*b*q["length"]*cross**3
        elif q["round"] and q["upright"]: D = length_factor(1.5)*q["area"]
        else: D = BODY_3D*bar_cd(q["depth"]/np.sqrt(front), .5 if q["round"] else .02)*front
        if g not in ("arms", "body") and not slender: D += PLATE*q["plan"]*s2
        out[g] = out.get(g, 0) + D*see
    if "body" in out: out["body"] += PLATE*m["body_plan"]*s2       # plates and stacked parts act as one flat surface
    return {k: float(v)*OPEN for k, v in out.items()}


def features(d, pitch_deg):
    f = d.frontal(pitch_deg); f0 = d.frontal(0); names = {1: "body", 2: "payload", 4: "motors", 5: "legs", 6: "gear"}; m = {}
    for c, n in names.items():
        if c in f and f[c]["area"] > .01*sum(v["area"] for v in f.values()): m[n] = dict(f[c])
    for c, n in ((1, "body"), (2, "payload")):
        if n in m: s = d.body_shape(c); m[n].update(size=[float(v) for v in s["size"]], r=s["r"], z=float(s["centre"][2]), area0=f0[c]["area"], plan=s["plan"])
    m["arms"] = [dict(axis=[float(v) for v in a["axis"]], length=a["length"], b=float(a["section"]["b"]), c=float(a["section"]["c"]),
                      r=float(a["section"]["r"]), z=float(a["mid"][2])) for a in d.arms if a["length"] > 0]
    m["arms_hidden"] = f.get(3, {}).get("hidden", 0.)
    if "legs" in m:
        L = [a["leg"] for a in d.arms if a["leg"]]; l = np.mean([x["length"] for x in L]); V = np.mean([x["volume"] for x in L])
        m["legs"].update(length=float(l), d=float(np.sqrt(4*V/max(l, 2*d.h)/np.pi)))
    for c, n in ((4, "motors"), (5, "legs"), (6, "gear")):
        if n in m: m[n]["z"] = float(d.part(c)[:, 2].mean())
    m["under_rotors"] = under_rotors(d)
    return m


def under_rotors(d):
    """Airframe area below the rotor discs (seen from above), by part, ignoring the centre fifth of each disc."""
    R = d.prop_d/2; cnt = {}
    low = d.L.copy(); zc = d.lo[2] + (np.arange(low.shape[2]) + .5)*d.h
    low[:, :, zc > d.rotors[:, 2].min() + d.h] = 0
    k = low.shape[2] - 1 - np.argmax(low[:, :, ::-1] > 0, axis=2); hit = low.max(2) > 0
    i, j = np.nonzero(hit); lab = low[i, j, k[i, j]]; x = d.lo[0] + (i+.5)*d.h; y = d.lo[1] + (j+.5)*d.h
    r = np.hypot(x[:, None] - d.rotors[:, 0], y[:, None] - d.rotors[:, 1]).min(1); on = (r < R) & (r > .2*R)
    for c, n in {1: "body", 2: "payload", 3: "arms", 4: "motors", 5: "legs", 6: "gear"}.items():
        A = float(((lab == c) & on).sum()*d.h**2)
        if A: cnt[n] = A
    return cnt


def downwash(m, n_rotors, prop_d):
    """Share of rotor thrust lost to the airframe standing in the downwash."""
    disc = n_rotors*np.pi*prop_d**2/4; tot = 0; parts = {}
    for n, A in m["under_rotors"].items():
        if n == "arms" and m["arms"]:                              # the downwash meets the arm's flat width
            cd = np.mean([bar_cd(q["b"]/q["c"], min(.5, q["r"]*q["b"]/q["c"]))*length_factor(2*q["length"]/q["c"]) for q in m["arms"]])
        elif n == "body": s = m["body"]; cd = 2*BODY_3D*bar_cd(s["size"][2]/s["size"][1], s["r"]*.6)*.6
        else: cd = .6
        parts[n] = float(cd*A*WAKE**2 / (4*disc))                 # from T = 2 rho A v^2
    return parts


def interference(rotors, prop_d):
    """Thrust loss from neighbouring rotors by centre spacing / diameter."""
    r = np.asarray(rotors); D = np.linalg.norm(r[:, None] - r[None], axis=2) + 1e9*np.eye(len(r)); s = float(D.min()/prop_d)
    return s, float(np.interp(s, [0, .5, .95, 1.05, 1.5, 2.0], [.24, .15, .03, .02, .005, 0]))


_P = json.load(open(os.path.join(os.path.dirname(__file__), "data", "uiuc_static.json")))


def propeller(D_in, P_in, thrust):
    """Nearest measured two-blade propeller, scaled by diameter, run at the speed that gives this thrust (N)."""
    if not P_in: P_in = .45*D_in; assumed = True
    else: assumed = False
    k = min(_P, key=lambda q: abs(np.log(_P[q]["D_in"]/D_in)) + 2*abs(_P[q]["P_in"]/_P[q]["D_in"] - P_in/D_in))
    p = _P[k]; D = D_in*.0254; n = 80.
    tip = D_in/p["D_in"]                                           # same tip Reynolds number, so scale rpm by D^2
    for _ in range(60):
        q = n*60*tip**2; ct = np.interp(q, p["rpm"], p["ct"]); n = .5*n + .5*np.sqrt(thrust/(ct*RHO*D**4))
    q = n*60*tip**2; cp = np.interp(q, p["rpm"], p["cp"]); P = cp*RHO*n**3*D**5
    ideal = thrust*np.sqrt(thrust/(2*RHO*np.pi*D*D/4))
    return dict(match=k, size_in=[p["D_in"], p["P_in"]], rpm=float(n*60), power_w=float(P), figure_of_merit=float(ideal/P),
                pitch_assumed=assumed, in_range=bool(p["rpm"][0]*.8 <= q <= p["rpm"][-1]*1.2 and .75 < tip < 1.33))

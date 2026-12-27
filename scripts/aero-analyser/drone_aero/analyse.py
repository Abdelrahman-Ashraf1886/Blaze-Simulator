"""Analyse one drone: 3D model + spec.json in, report.json + report.md out."""
import copy, json, os
import numpy as np
from . import physics as P, trained, design as DS, measure as MS
from .geometry import Drone, ModelError, UNITS, AX, load

VERSION = "1.0.0"
MODELS = trained.load()
# Drag area / rotor disc area of four real quadcopters, airframe only, level, from NASA's wind tunnel (NTRS 20160007399).
REAL = {"SUI Endurance": .062, "3DR Iris+": .092, "DJI Phantom 3": .110, "3DR Solo": .115}
NAMES = dict(body="Body", payload="Payload", mast="Mast and GPS", arms="Arms", motors="Motors", legs="Legs", gear="Landing gear")
NEED = {"rotors": "list of [x, y, z] rotor centres, in the model's own axes and units", "prop_diameter_in": "propeller diameter in inches",
        "mass_kg": "take-off mass in kg"}


def read_spec(path):
    s = json.load(open(path)) if not isinstance(path, dict) else dict(path)
    miss = [f"{k} ({v})" for k, v in NEED.items() if k not in s]
    if miss: raise ModelError("The spec is missing: " + "; ".join(miss))
    s = {"units": "mm", "forward": "+x", "up": "+z", "speed_ms": 12.0, "prop_pitch_in": None, **s}
    if s["units"] not in UNITS or s["forward"] not in AX or s["up"] not in AX:
        raise ModelError(f"'units' must be one of {list(UNITS)}, and 'forward' and 'up' one of {list(AX)}.")
    if len(s["rotors"]) < 3 or any(len(r) != 3 for r in s["rotors"]): raise ModelError("'rotors' needs at least three [x, y, z] points.")
    for k in ("prop_diameter_in", "mass_kg", "speed_ms"):
        if not (isinstance(s[k], (int, float)) and s[k] > 0): raise ModelError(f"'{k}' must be a number above zero.")
    return s


def evaluate(m, s, rotors, prop_in, pitch):
    """All five measures from part features. Called again, unchanged, for every suggested improvement."""
    D = prop_in*.0254; n = len(rotors); V = s["speed_ms"]; W = s["mass_kg"]*P.G
    drag, spread, far = MODELS.drag_parts(m, pitch); CdA = sum(drag.values()); q = .5*P.RHO*V*V
    dw = P.downwash(m, n, D); spacing, inter = P.interference(rotors, D)
    T = W / (1 - min(.5, sum(dw.values()))) / (1 - inter)
    prop = MODELS.propeller(prop_in, s["prop_pitch_in"], T/n); hover = prop["power_w"]*n
    disc = n*np.pi*D*D/4; Tc = np.hypot(W, q*CdA); v = np.sqrt(Tc/(2*P.RHO*disc)); a = np.arctan2(q*CdA, W); vi = v
    for _ in range(50): vi = .5*vi + .5*v*v/np.hypot(V*np.cos(a), V*np.sin(a) + vi)
    cruise = (Tc*vi + q*CdA*V) / prop["figure_of_merit"]
    return dict(drag=drag, spread=spread, far=far, drag_area=CdA, downwash=dw, downwash_total=sum(dw.values()), spacing=spacing, interference=inter, prop=prop,
                hover_w=hover, g_per_w=s["mass_kg"]*1000/hover, cruise_w=cruise, tilt=float(np.degrees(a)), disc=disc)


def ideas(m, s, rotors, prop_in):
    """Candidate changes. Each returns new (features, rotors, propeller) and what it costs the designer."""
    out = []; pct = lambda k: lambda x: x*k
    def add(change, parameter, frm, to, trade, fn, **new): out.append(dict(change=change, parameter=parameter, frm=frm, to=to, trade=trade, fn=fn, **new))
    arms = m["arms"]
    if arms:
        r, b, c = (float(np.mean([q[k] for q in arms])) for k in "rbc"); mm = lambda x: f"{x*1000:.0f} mm"
        def setarm(**f):
            def go(n):
                for q in n["arms"]:
                    b0, c0 = q["b"], q["c"]
                    for k, g in f.items(): q[k] = g(q)
                    if "arms" in n["under_rotors"]: n["under_rotors"]["arms"] *= q["c"]/c0 if q is n["arms"][0] else 1
            return go
        if r < .35: add("Round the arms, keeping their width and height", "arms.corner_radius", f"{r:.2f} of thickness", "0.50 (round)", "A round tube is less stiff than a square one of the same size and wall.", setarm(r=lambda q: .5))
        if c/b < 1.8: add("Give the arms a teardrop section with the rounded edge facing forward", "arms.profile", f"{mm(c)} wide, {mm(b)} thick", f"teardrop, {mm(2.2*b)} wide, {mm(b)} thick", "Wider arms catch more downwash in hover.", setarm(r=lambda q: .5, c=lambda q: 2.2*q["b"]))
        add("Make the arms 25% thinner", "arms.size", f"{mm(c)} x {mm(b)}", f"{mm(.75*c)} x {mm(.75*b)}", "Stiffness falls quickly with thickness. Check bending and vibration.", setarm(b=lambda q: .75*q["b"], c=lambda q: .75*q["c"]))
    sp, _ = P.interference(rotors, prop_in*.0254)
    if sp > 1.25 and arms:
        k = 1.12/sp; dl = float(np.mean(np.linalg.norm(rotors[:, :2] - rotors[:, :2].mean(0), axis=1)))*(1-k)
        def shrink(n):
            for q in n["arms"]: q["length"] = max(.02, q["length"] - dl)
        cen = np.r_[rotors[:, :2].mean(0), 0]
        add("Shorten the arms and bring the rotors closer", "rotors.spacing", f"{sp:.2f} propeller diameters", "1.12 propeller diameters", "Leaves less room for a larger propeller and reduces turning authority.", shrink, rotors=(rotors - cen)*[k, k, 1] + cen)
        big = float(np.floor(2*prop_in*sp/1.08)/2)
        if big >= prop_in*1.08: add(f"Fit larger {big:g} in propellers in the space available", "propeller.diameter", f"{prop_in:g} in", f"{big:g} in", "Needs slower, higher-torque motors and adds weight.", lambda n: None, prop=big)
    if sp < 1.0:
        add("Move the rotors apart until the discs no longer overlap", "rotors.spacing", f"{sp:.2f} propeller diameters", "1.08 propeller diameters", "Longer arms add weight and drag.", lambda n: [q.update(length=q["length"]*1.08/sp) for q in n["arms"]], rotors=rotors*[1.08/sp, 1.08/sp, 1])
    for k, w in (("legs", "legs"), ("gear", "landing gear")):
        if k in m:
            f = "shape" if k == "legs" else "shape_g"
            add(f"Remove or retract the {w}", f"{k}.present", "fixed", "none in flight", "Needs another way to land, or a folding mechanism.", lambda n, k=k: (n.pop(k), n["under_rotors"].pop(k, 0)))
            add(f"Fit teardrop fairings to the {w}", f"{k}.profile", "plain", "teardrop, about 2:1", "Adds a little weight. The fairings must line up with the airflow.", lambda n, k=k, f=f: n[k].update({f: .5}))
    b = m.get("body")
    if b:
        if b["r"] < .33: add("Round the body's edges and corners", "body.corner_radius", f"{b['r']:.2f} of thickness", "0.40", "Loses a little internal space.", lambda n: n["body"].update(r=.4))
        def lower(n): x = n["body"]; x["size"][2] *= .8; x["area0"] *= .8; x["area"] *= .85
        add("Make the body 20% lower", "body.height", f"{b['size'][2]*1000:.0f} mm", f"{b['size'][2]*800:.0f} mm", "The battery and electronics must still fit.", lower)
    if "payload" in m:
        def tuck(n): x = n["payload"]; x["area"] *= .5; x["area0"] *= .5; x["plan"] *= .5
        add("Recess the payload halfway into the body", "payload.exposure", "fully exposed", "half exposed", "May limit a camera's field of view.", tuck)
    return out


def rate(x, good, poor): return "good" if x <= good else "poor" if x > poor else "average"


def analyse(model, spec, pitch_deg=None, _parts=None):
    s = read_spec(spec); solid, tf = load(model, s["units"], s["forward"], s["up"]); rotors = tf(s["rotors"]); prop_in = s["prop_diameter_in"]
    size = np.ptp(np.array(solid.bounding_box()).reshape(2, 3), axis=0)
    d = Drone(solid, rotors, prop_in*.0254); pts = d.part(1, 2, 3, 4, 5, 6); warn = []
    for i, r in enumerate(rotors):
        gap = np.linalg.norm(pts - r, axis=1).min()
        if gap > .1*size.max(): raise ModelError(f"Rotor {i+1} is {gap*1000:.0f} mm away from the model. Check 'rotors', 'units', 'forward' and 'up'.")
    high = pts[pts[:, 2] > rotors[:, 2].min() - .004]; dist = np.linalg.norm(high[:, None, :2] - rotors[None, :, :2], axis=2).min(1) if len(high) else np.array([9.])
    if ((dist > .3*d.prop_d) & (dist < .52*d.prop_d)).sum()*d.h**2 > .02*np.pi*d.prop_d**2/4 and not s.get("allow_parts_at_rotor_height"):
        warn.append("Something in the model sits at rotor height inside the propeller circles. If the propellers are part of the model, remove them and run again.")
    pitch = pitch_deg if pitch_deg is not None else -8.; m = None
    for _ in range(1 if pitch_deg is not None else 3):             # find the tilt at which thrust balances weight and drag
        m = P.features(d, pitch); r0 = evaluate(m, s, rotors, prop_in, pitch)
        if pitch_deg is None: pitch = -min(35., r0["tilt"])
    if pitch_deg is None: m = P.features(d, pitch); r0 = evaluate(m, s, rotors, prop_in, pitch)
    if len(m["arms"]) < len(rotors): warn.append(f"Only {len(m['arms'])} of {len(rotors)} arms were recognised, so arm drag may be too low.")
    def tries():
        for c in ideas(m, s, rotors, prop_in):
            n = copy.deepcopy(m); c["fn"](n); yield c, evaluate(n, s, c.get("rotors", rotors), c.get("prop", prop_in), pitch)
    return report(s, m, r0, pitch, size, rotors, tries(), warn, s.get("name", os.path.basename(str(model))), len(rotors)), (d, m, r0)


def edits(d, r0, m):
    """Changes to a labelled design. Each returns a new design, measured again from its shapes."""
    out = []; mm = lambda x: f"{x*1000:.0f} mm"; prop = d["propeller"]["diameter_in"]; rot = np.array(d["rotors"]); of = lambda n, g: [q for q in n["parts"] if MS.group(q) == g]
    def add(change, parameter, frm, to, trade, fn):
        n = copy.deepcopy(d); fn(n); out.append((dict(change=change, parameter=parameter, frm=frm, to=to, trade=trade), n))
    arms = [q for q in of(d, "arms") if q["shape"]["type"] == "box"]
    if arms:
        w, t = (float(np.mean([q["shape"]["size"][k] for q in arms])) for k in (1, 2))
        def scale(k, f): return lambda n: [q["shape"]["size"].__setitem__(k, q["shape"]["size"][k]*f) for q in of(n, "arms") if q["shape"]["type"] == "box"]
        add("Make the arms 25% narrower", "frame.armWidth", mm(w), mm(.75*w), "Less stiff in twist and sideways bending. Check vibration.", scale(1, .75))
        def thin(n):
            top = max(DS.points(q)[:, 2].max() for q in arms); cut = .25*t
            for q in n["parts"]:                                   # everything that rests on the arms comes down with them
                if q["kind"] == "frame-arm" and q["shape"]["type"] == "box": q["shape"]["size"][2] -= cut; q["position"][2] -= cut/2
                elif DS.points(q)[:, 2].min() > top - .0005: q["position"][2] -= cut
            n["rotors"] = [[r[0], r[1], r[2] - cut] for r in n["rotors"]]
        if t > .003: add("Make the arms 25% thinner", "frame.armThickness", f"{t*1000:.1f} mm", f"{t*750:.1f} mm", "Bending stiffness falls quickly with thickness. Check vibration.", thin)
    mast = [q for q in of(d, "mast")]; tube = [q for q in mast if q["shape"]["type"] == "cylinder" and q["shape"]["height"] > .03]
    if tube:
        h = max(q["shape"]["height"] for q in tube)
        def lower(n):
            for q in of(n, "mast"):
                if q["shape"]["type"] == "cylinder" and q["shape"]["height"] > .03: q["shape"]["height"] /= 2; q["position"][2] -= h/4
                else: q["position"][2] -= h/2
        add("Halve the height of the GPS mast", "mast.height", mm(h), mm(h/2), "Brings the compass closer to motor and battery currents. Check compass readings.", lower)
        z = min(q["position"][2] - q["shape"]["height"]/2 for q in tube)
        def flat(n):
            n["parts"] = [q for q in n["parts"] if not (MS.group(q) == "mast" and q["shape"]["type"] == "cylinder" and q["shape"]["height"] > .03)]
            for q in of(n, "mast"): q["position"][2] = z + (q["shape"]["size"][2]/2 if q["shape"]["type"] == "box" else .008)
        if any(q["kind"] == "gps" for q in mast): add("Mount the GPS on the top plate and remove the mast", "mast.present", "on a mast", "on the plate", "The compass sits close to power wiring, so it may need a separate compass.", flat)
    gear = of(d, "gear")
    if gear: add("Remove or fold the landing gear", "landing-gear.present", "fixed", "none in flight", "Needs another way to land, or a folding mechanism.", lambda n: n.__setitem__("parts", [q for q in n["parts"] if MS.group(q) != "gear"]))
    legs = [q for q in gear if q["shape"]["type"] == "cylinder"]
    if legs:
        r = max(q["shape"]["radius"] for q in legs)
        if r > .003: add("Make the landing gear tubes 30% thinner", "landing-gear.diameter", f"{2000*r:.0f} mm", f"{1400*r:.0f} mm", "Weaker in a hard landing.", lambda n: [q["shape"].__setitem__("radius", .7*q["shape"]["radius"]) for q in of(n, "gear") if q["shape"]["type"] == "cylinder"])
    sp = r0["spacing"]; cen = np.r_[rot[:, :2].mean(0), 0]
    if sp > 1.25 and arms:
        k = 1.12/sp; R = float(np.linalg.norm((rot - cen)[:, :2], axis=1).mean()); cut = R*(1 - k)
        def shrink(n):
            n["rotors"] = [[float(cen[0] + (r[0] - cen[0])*k), float(cen[1] + (r[1] - cen[1])*k), r[2]] for r in n["rotors"]]
            for q in n["parts"]:
                p = np.array(q["position"][:2]) - cen[:2]; far = np.linalg.norm(p)
                if q["kind"] == "frame-arm" and q["shape"]["type"] == "box" and far > 0: q["shape"]["size"][0] = max(.02, q["shape"]["size"][0] - cut); q["position"][:2] = (cen[:2] + p*(1 - cut/2/far)).tolist()
                elif far > .8*R: q["position"][:2] = (cen[:2] + p*(1 - cut/far)).tolist()
        add("Shorten the arms and bring the rotors closer", "frame.motorDiagonal", mm(2*R), mm(2*R*k), "Leaves less room for a larger propeller and reduces turning authority.", shrink)
    big = float(np.floor(2*prop*sp/1.08)/2)
    if big >= prop*1.08: add(f"Fit larger {big:g} in propellers in the space available", "propeller.diameter", f"{prop:g} in", f"{big:g} in", "Needs slower, higher-torque motors and adds weight. Check that the motor suits it.", lambda n: n["propeller"].update(diameter_in=big, pitch_in=n["propeller"]["pitch_in"] and round(n["propeller"]["pitch_in"]*big/prop, 1)))
    return out


def analyse_design(d, pitch_deg=None):
    """Analyse a labelled design file (see design.py): no guessing which part is which."""
    d = DS.check(json.load(open(d, encoding="utf-8")) if not isinstance(d, dict) else d); warn = []
    spec = lambda n: dict(name=n["name"], speed_ms=n["speed_ms"], mass_kg=n["mass_kg"], prop_pitch_in=n["propeller"]["pitch_in"])
    look = lambda n, m, p: evaluate(m, spec(n), np.array(n["rotors"])*MS.FLIP, n["propeller"]["diameter_in"], p)
    pitch = pitch_deg if pitch_deg is not None else -8.
    for _ in range(1 if pitch_deg is not None else 4):
        m = MS.features(d, pitch); r0 = look(d, m, pitch); last = pitch
        if pitch_deg is None: pitch = -min(35., r0["tilt"])
    pitch = last; s = {**spec(d), "prop_diameter_in": d["propeller"]["diameter_in"]}
    if not m["arms"]: warn.append("No part is marked as an arm.")
    size = np.ptp(np.vstack([DS.points(q) for q in d["parts"]]), axis=0); tries = ((c, look(n, MS.features(n, pitch), pitch)) for c, n in edits(d, r0, m))
    return report(s, m, r0, pitch, size, np.array(d["rotors"]), tries, warn, d["name"], len(d["rotors"])), (d, m, r0)


def report(s, m, r0, pitch, size, rotors, tries, warn, name, n_rot):
    prop_in = s["prop_diameter_in"]
    if r0["far"]: warn.append("This drone is unlike the ones the model was trained on, so its drag could be off by more than the range shown.")
    if r0["tilt"] > 25: warn.append(f"At {s['speed_ms']:g} m/s the drone must tilt {r0['tilt']:.0f} degrees. The method was tested only up to 20 degrees.")
    lab = m.get("labelled"); lo, hi = (.3, 1.) if lab else (.2, .7)
    if n_rot not in ((4, 6, 8) if lab else (4,)): warn.append("The method was tested only on drones with four, six or eight rotors." if lab else "For plain 3D models, the method was tested only on quadcopters.")
    if not lo <= size.max() <= hi: warn.append(f"The airframe is {size.max():.2f} m across. The method was tested between {lo:g} and {hi:g} m.")
    if not 6 <= s["speed_ms"] <= 20: warn.append("Speeds far from 12 m/s have not been tested.")
    if not r0["prop"]["in_range"]: warn.append("No measured propeller is close to this size and speed, so hover efficiency is rough.")
    if r0["prop"]["pitch_assumed"]: warn.append("No propeller pitch was given. A pitch of 0.45 times the diameter was assumed.")
    imp = []
    for c, r in tries:
        g = lambda k: 100*(r[k]/r0[k] - 1); da, hv, cr = g("drag_area"), g("hover_w"), g("cruise_w")
        if min(hv, cr) > -.5 or (hv + cr) > -.5: continue         # keep only changes that save power overall
        imp.append(dict(change=c["change"], parameter=c["parameter"], **{"from": c["frm"], "to": c["to"]},
                        predicted_effect=dict(drag_area_pct=round(da, 1) + 0., drag_area_range_pct=sorted([round(da*.5, 1), round(da*1.8, 1)]),
                                              hover_power_pct=round(hv, 1) + 0., cruise_power_pct=round(cr, 1) + 0.),
                        trade_off=c["trade"], recalculated=True, simulated=False))
    imp.sort(key=lambda i: i["predicted_effect"]["hover_power_pct"] + i["predicted_effect"]["cruise_power_pct"])
    A = r0["drag_area"]; ratio = A/r0["disc"]; pr = r0["prop"]; dw = 100*r0["downwash_total"]; it = 100*r0["interference"]
    R = lambda v, n=4: float(round(v, n))
    meas = dict(
        drag_area_m2=dict(value=R(A), range=[R(A/r0["spread"]), R(A*r0["spread"])], rating=rate(ratio, .07, .11), confidence="low" if r0["far"] else "medium",
                          per_disc_area=R(ratio, 3), by_part_pct={k: round(100*v/A) for k, v in sorted(r0["drag"].items(), key=lambda t: -t[1])}),
        downwash_loss_pct=dict(value=R(dw, 1), range=[R(dw*.5, 1), R(dw*1.7, 1)], rating=rate(dw, 2.5, 5), confidence="low"),
        hover_efficiency_g_per_w=dict(value=R(r0["g_per_w"], 1), range=[R(r0["g_per_w"]*.85, 1), R(r0["g_per_w"]*1.15, 1)],
                                      rating=rate(-pr["figure_of_merit"], -.6, -.45), confidence="medium" if pr["in_range"] else "low",
                                      figure_of_merit=R(pr["figure_of_merit"], 2), shaft_power_w=R(r0["hover_w"], 0), propeller_data=pr["match"]),
        rotor_interference_pct=dict(value=R(it, 1), range=[0. if it < 3 else R(it*.7, 1), R(max(it*1.5, it+2), 1)], rating=rate(it, 2.5, 5), confidence="low",
                                    spacing_in_diameters=R(r0["spacing"], 2)))
    meas["pitching_moment_nm"] = dict(value=None, rating="not rated", confidence="none",
                                      reason="The simple formula did not match our simulations, so no value is given yet.")
    return dict(report_version="1.0", analyser_version=VERSION, design=name, scope="aerodynamics only",
                conditions=dict(speed_ms=s["speed_ms"], nose_down_deg=R(-pitch, 1), mass_kg=s["mass_kg"], air_density=P.RHO, rotors=n_rot, propeller_in=prop_in),
                size_m=[R(v, 3) for v in size], measures=meas, improvements=imp, warnings=warn,
                notes=["Every number is a prediction, not a wind tunnel test. Drag comes from a model trained on airflow simulations of smooth, clean shapes. Cables, screws and small fittings add drag that it leaves out. The likely range for drag covers the gap to a simulation, not to a real drone.", "Improvements were recalculated one at a time. Do not add their savings together.",
                       "Structure, electronics, noise and cost were not checked."])


def verdict(r):
    x = r["measures"]; rated = {k: v["rating"] for k, v in x.items() if v["rating"] != "not rated"}
    word = {"drag_area_m2": "drag", "downwash_loss_pct": "downwash loss", "hover_efficiency_g_per_w": "hover efficiency", "rotor_interference_pct": "rotor interference"}
    top = next(iter(x["drag_area_m2"]["by_part_pct"].items()))
    j = lambda g: " and ".join(filter(None, [", ".join(g[:-1]), g[-1]]))
    bits = [f"{j([word[k] for k, v in rated.items() if v == q])} {'is' if sum(v == q for v in rated.values()) == 1 else 'are'} {q}" for q in ("good", "average", "poor") if q in rated.values()]
    t = "; ".join(bits); return f"{t[0].upper() + t[1:]}. The largest source of drag is the {NAMES[top[0]].lower()}, at {top[1]}% of the total."


def sg(v): return "no change" if v == 0 else f"{v:+g}%"


def to_markdown(r):
    x = r["measures"]; c = r["conditions"]; a = x["drag_area_m2"]; f = lambda k: x[k]
    L = [f"# Aerodynamics report: {r['design']}", "", verdict(r), "",
         f"Calculated at {c['speed_ms']:g} m/s with the nose {c['nose_down_deg']:g}° down, {c['mass_kg']:g} kg, {c['rotors']} rotors with {c['propeller_in']:g} in propellers. This covers aerodynamics only.", "",
         "## Measures", "", "| Measure | Value | Likely range | Rating | Confidence |", "| --- | --- | --- | --- | --- |"]
    for k, n in (("drag_area_m2", "Drag area (m²)"), ("downwash_loss_pct", "Thrust lost to downwash on the airframe (%)"), ("hover_efficiency_g_per_w", "Hover efficiency (g/W, before motor losses)"),
                 ("rotor_interference_pct", "Thrust lost to rotor interference (%)")):
        v = f(k); g = f"{v['range'][0]:g} to {v['range'][1]:g}" if "range" in v else "not estimated"; L.append(f"| {n} | {v['value']:g} | {g} | {v['rating']} | {v['confidence']} |")
    L += ["", "Pitching moment is not reported yet, because the simple formula did not match our simulations."]
    L += ["", f"The drag rating compares drag area with rotor area. This design scores {a['per_disc_area']:g}. Four real quadcopters measured by NASA score " + ", ".join(f"{v:g} ({k})" for k, v in REAL.items()) + ". Lower is better. On these four, the model predicted 7% to 49% less drag than NASA measured, so the drag rating is likely to look better than the real drone would.", "",
          "## Where the drag comes from", "", "| Part | Share of drag |", "| --- | --- |"] + [f"| {NAMES[k]} | {v}% |" for k, v in a["by_part_pct"].items()]
    L += ["", "## Suggested improvements", ""]
    if r["improvements"]:
        L += ["Ranked by power saved in hover and at cruise speed. Each was recalculated alone, so the savings do not add up.", "", "| Change | From | To | Drag area | Hover power | Cruise power | Watch for |", "| --- | --- | --- | --- | --- | --- | --- |"]
        L += [f"| {i['change']} | {i['from']} | {i['to']} | {sg(e['drag_area_pct'])} | {sg(e['hover_power_pct'])} | {sg(e['cruise_power_pct'])} | {i['trade_off']} |" for i in r["improvements"] for e in [i["predicted_effect"]]]
    else: L += ["No change on the list saved power."]
    if r["warnings"]: L += ["", "## Warnings", ""] + [f"- {w}" for w in r["warnings"]]
    return "\n".join(L + ["", "## Limits", ""] + [f"- {n}" for n in r["notes"]]) + "\n"

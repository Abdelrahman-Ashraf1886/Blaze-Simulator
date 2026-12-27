"""The trained models: a correction to the drag formulas, and thrust and power of propellers. Needs only numpy to run."""
import json, os
import numpy as np
from . import physics as P

PARTS = ["body", "payload", "arms", "motors", "legs", "gear"]
GROUPS = ["body", "payload", "arms", "motors", "mast", "gear"]


def describe(m, pitch):
    """Formula drag for each group, and the numbers by which the trained model tells drones apart."""
    base = P.drag_parts(m, pitch); tilt = abs(np.sin(np.radians(pitch))); arms = m["arms"]
    r = wide = slender = 0.
    if arms: r, wide, slender = (np.mean([f(a) for a in arms]) for f in (lambda a: a["r"], lambda a: np.log(a["c"]/a["b"]), lambda a: np.log(a["length"]/a["b"])))
    L, W, H = m["body"]["size"] if "body" in m else (.2, .1, .06)
    if m.get("labelled"):
        b = np.array([base.get(k, 0.) for k in GROUPS]); q = b/b.sum(); A = m["frontal"]; tot = sum(A.values())
        hid = np.average([p["hidden"] for p in m["parts"]], weights=[p["area"] for p in m["parts"]]); plan = m.get("body_plan", 0.)
        return GROUPS, b, np.array([5*tilt, *(4*q[[0, 1, 3, 4, 5]]), 2*hid, .5*np.log(A.get("body", 1e-4)/.006), 5*tilt*min(2., plan/tot/2), .5*wide, .5*slender, 2*m["arms_hidden"], np.log(len(arms)/4 if arms else 1), np.log(tot/m["frontal_total"])*4])
    b = np.array([base.get(k, 0.) for k in PARTS]); q = b/b.sum()
    return PARTS, b, np.array([5*tilt, 2*q[2]*wide, wide, 8*q[2]*(r - .3), 2*r, 2*q[0], *(4*q[[1, 3, 4, 5]]), 3*m.get("body", {}).get("r", .3), .75*slender, 2*m["arms_hidden"], np.log(np.sqrt(W*H)/.08)])


class Drag:
    """A Gaussian process. Drones with similar shapes get similar corrections, and an unfamiliar drone gets a wide range."""
    def __init__(self, d):
        self.reach, self.size, self.average, self.noise = d["reach_size_average_noise"]; self.x, self.y, self.centre = (np.array(d[k], float) for k in ("shapes", "log_corrections", "centre"))
        self.offset = d["offset"]; self.spread, self.far = d.get("spread", 1.), d.get("familiar_distance", np.inf); self.C = np.linalg.cholesky(self.k(self.x, self.x) + self.noise**2*np.eye(len(self.x)))
        self.a = np.linalg.solve(self.C.T, np.linalg.solve(self.C, self.y - self.offset))

    def k(self, a, b): return self.size**2*np.exp(-((a[:, None] - b[None])**2).sum(-1)/(2*self.reach**2)) + self.average**2

    def __call__(self, x):
        """Correction factor, its 90% range as a factor, and the distance to the nearest training drone."""
        x = np.atleast_2d(x) - self.centre; K = self.k(x, self.x); v = np.linalg.solve(self.C, K.T); sd = np.sqrt(self.size**2 + self.average**2 + self.noise**2 - (v**2).sum(0))
        return np.exp(self.offset + K@self.a), np.exp(self.spread*sd), np.sqrt(((x[:, None] - self.x[None])**2).sum(-1)).min(1)


class Propeller:
    def __init__(self, d): self.w = [np.array(v, float) for v in d["model"].values()]; self.error = d["error"]; self.sizes, self.speeds = d["diameters_in"], d["tip_numbers"]

    def coefficients(self, D, pitch, rpm, J=0.):
        x = np.array([pitch/D*2 - 1, (J - .4)*2, np.log(rpm*D**2/5e5), np.log(D/9)]); W = self.w
        for i in range(0, len(W), 2):
            x = W[i]@x + W[i+1]
            if i < len(W) - 2: x = x/(1 + np.exp(-np.clip(x, -500, 500)))
        return x*[.1, .05]

    def __call__(self, D_in, P_in, thrust):
        """The rotor speed that gives this thrust in newtons, and the power it takes."""
        assumed = not P_in; P_in = P_in or .45*D_in; D = D_in*.0254; n = 80.
        for _ in range(60): n = .5*n + .5*np.sqrt(thrust/(max(self.coefficients(D_in, P_in, n*60)[0], .01)*P.RHO*D**4))
        power = self.coefficients(D_in, P_in, n*60)[1]*P.RHO*n**3*D**5; ideal = thrust*np.sqrt(thrust/(2*P.RHO*np.pi*D*D/4)); tip = n*60*D_in**2
        return dict(match="trained on the UIUC database", size_in=[D_in, P_in], rpm=float(n*60), power_w=float(power), figure_of_merit=float(ideal/power), pitch_assumed=assumed,
                    in_range=bool(self.sizes[0] <= D_in <= self.sizes[1] and self.speeds[0] <= tip <= self.speeds[1] and .3 < P_in/D_in < 1.1))


class Models:
    def __init__(self, d):
        self.about = d; self.drag = {k: Drag(v) for k, v in d["drag"].items() if v["use"]}; self.prop = Propeller(d["propeller"]) if d["propeller"]["use"] else None

    def drag_parts(self, m, pitch):
        """Drag area by group, the factor that spans the 90% range, and whether the drone is unlike the training drones."""
        names, b, x = describe(m, pitch); g = self.drag.get("labelled" if m.get("labelled") else "model")
        if g is None: return {n: float(v) for n, v in zip(names, b) if v > 0}, 1.5, True
        k, f, far = g(x); return {n: float(v*k[0]) for n, v in zip(names, b) if v > 0}, float(f[0]), bool(far[0] > g.far)

    def propeller(self, *a): return self.prop(*a) if self.prop else P.propeller(*a)


def load(path=None):
    """The trained models in path, or the ones that came with the analyser. Before any training there are none, and the formulas are used alone."""
    own = path or os.path.join(os.path.dirname(__file__), "data", "trained_model.json")
    if not path and not os.path.exists(own): return Models(dict(drag={}, propeller=dict(use=False)))
    with open(own, encoding="utf-8") as f: return Models(json.load(f))

"""Read a 3D model and split it into body, payload, arms, motors, legs and gear."""
import numpy as np, trimesh, manifold3d as m3
from scipy import ndimage as nd
from PIL import Image, ImageDraw

UNITS = {"m": 1.0, "cm": .01, "mm": .001, "in": .0254}
AX = {"+x": (1, 0, 0), "-x": (-1, 0, 0), "+y": (0, 1, 0), "-y": (0, -1, 0), "+z": (0, 0, 1), "-z": (0, 0, -1)}


class ModelError(ValueError):
    """The 3D model cannot be analysed; the message says why."""


def _man(t):
    return m3.Manifold(m3.Mesh(np.asarray(t.vertices, np.float32), np.asarray(t.faces, np.uint32)))


def load(path, units="m", forward="-x", up="+z"):
    """Return one closed solid in metres, nose towards -x and up towards +z, plus the transform used for points."""
    try: t = trimesh.load(path, force="mesh")
    except Exception as e: raise ModelError(f"Could not read {path}: {e}")
    if len(t.faces) == 0: raise ModelError("The file has no surfaces in it.")
    step = str(path).lower().endswith((".step", ".stp"))          # the STEP reader always returns metres
    f, u = np.array(AX[forward], float), np.array(AX[up], float)
    if abs(f @ u) > 1e-9: raise ModelError("'forward' and 'up' must be different axes.")
    R = np.array([-f, np.cross(u, -f), u])
    scale = 1.0 if step else UNITS[units]
    t.apply_scale(scale); t.vertices = t.vertices @ R.T; t.merge_vertices()
    size = t.extents.max()
    if not .05 < size < 5:
        raise ModelError(f"The model is {size:.3g} m across. Check 'units': small drones are 0.05 to 5 m.")
    parts = []
    for p in t.split(only_watertight=False):
        if not p.is_watertight: trimesh.repair.fill_holes(p)
        if not p.is_watertight: raise ModelError("The model has open or broken surfaces. Export it as a closed solid.")
        if p.volume < 0: p.invert()
        parts.append(_man(p))
    solid = parts[0] if len(parts) == 1 else m3.Manifold.batch_boolean(parts, m3.OpType.Add)
    if solid.is_empty(): raise ModelError("The model's surfaces cross each other in a way that leaves no solid.")
    return solid, lambda p: (np.asarray(p, float) * UNITS[units]) @ R.T


def _raster(cs, x0, y0, h, nx, ny):
    im = Image.new("1", (nx, ny)); d = ImageDraw.Draw(im)
    polys = sorted(cs.to_polygons(), key=lambda p: -abs(_area(p)))
    for p in polys: d.polygon([((a-x0)/h-.5, (b-y0)/h-.5) for a, b in p], fill=1 if _area(p) > 0 else 0)
    return np.asarray(im)


def _area(p):
    x, y = np.asarray(p).T
    return .5*np.sum(x*np.roll(y, -1) - y*np.roll(x, -1))


def fill_to_radius(area, b, c):
    """Corner radius / b of a rounded rectangle b x c with this area. An ellipse returns 0.5 or more."""
    return min(.5, np.sqrt(max(0, 1 - area/(b*c)) * b*c/(4 - np.pi)) / b)


class Drone:
    def __init__(self, solid, rotors, prop_d):
        self.solid, self.rotors, self.prop_d = solid, np.asarray(rotors, float), prop_d
        lo, hi = np.array(solid.bounding_box()).reshape(2, 3)
        self.h = h = (hi - lo).max() / 230; self.lo = lo - 2*h
        n = np.ceil((hi - lo)/h).astype(int) + 4
        V = np.stack([_raster(solid.slice(self.lo[2] + (k+.5)*h), self.lo[0], self.lo[1], h, n[0], n[1]).T for k in range(n[2])], 2)
        self.V = V; self._split()

    def xyz(self, idx): return self.lo + (np.asarray(idx) + .5)*self.h

    def _split(self):
        V, h = self.V, self.h; dt = nd.distance_transform_edt(V); r = .6*dt.max()
        rd = lambda i: np.linalg.norm(self.xyz(i)[:, None, :2] - self.rotors[None, :, :2], axis=2)
        reach = .12*np.linalg.norm(self.rotors[:, :2].max(0) - self.rotors[:, :2].min(0))
        seeds, k = nd.label(dt > r)
        for j in range(1, k+1):                                    # thick motors are not bodies
            if rd(np.array(nd.center_of_mass(seeds == j))[None]).min() < reach: seeds[seeds == j] = 0
        for q in (.7, .8, .9):                                     # a camera ball under the body is a separate blob
            mk, k = nd.label((dt > q*dt.max()) & (seeds > 0))
            big = [j for j in range(1, k+1) if (mk == j).sum() > .02*(seeds > 0).sum()]
            if len(big) > 1:
                near = nd.distance_transform_edt(~np.isin(mk, big), return_distances=False, return_indices=True)
                seeds = np.where(seeds > 0, mk[tuple(near)], 0); break
        d, ix = nd.distance_transform_edt(seeds == 0, return_indices=True)
        core = V & (d <= r); near = seeds[tuple(ix)]
        for j, b in enumerate(nd.find_objects(near*core), 1):      # square edges and corners belong to the body too
            if b is not None:
                b = tuple(slice(max(0, q.start-1), q.stop+1) for q in b); core[b] |= V[b] & (near[b] == j) & (d[b] < 1.5*r)
        res, k = nd.label(V & ~core); mx = nd.maximum(d, res, range(1, k+1))
        for j, m in enumerate(np.atleast_1d(mx), 1):               # rounded-off corners go back to the body
            if m < 1.8*r: core |= res == j; res[res == j] = 0
        ids = [j for j in np.unique(near[core])]; vol = {j: (core & (near == j)).sum() for j in ids}
        main = max(vol, key=vol.get); L = np.zeros(V.shape, np.int8)   # 1 body 2 payload 3 arm 4 motor 5 leg 6 gear
        L[core] = np.where(near[core] == main, 1, 2)
        self.arms = []; thin = np.argwhere(res > 0)
        if len(thin):
            D = rd(thin); own = D.argmin(1); lab = res[tuple(thin.T)]
            has = {j for j in np.unique(lab) if D[lab == j].min() < 3*h}
            isarm = np.isin(lab, list(has)); L[tuple(thin[~isarm].T)] = 6
            for a in range(len(self.rotors)):
                m = isarm & (own == a)
                if m.any(): self._arm(L, thin[m], D[m, a], self.rotors[a])
        self.L = L

    def _arm(self, L, idx, dist, rot):
        p = self.xyz(idx); h = self.h; far = dist.max(); mid = (dist > .35*far) & (dist < .7*far)
        if mid.sum() < 10: L[tuple(idx.T)] = 6; return
        c = p[mid]; o = c.mean(0); e = (rot[:2] - o[:2]) / np.linalg.norm(rot[:2] - o[:2])
        o[2] = np.median(c[:, 2]); t = (c[:, :2] - o[:2]) @ e; b = np.digitize(t, np.linspace(t.min(), t.max(), 6)[1:-1])
        zc = [(np.median(t[b == k]), np.median(c[b == k, 2])) for k in range(5) if (b == k).sum() > 3]
        ax = np.array([*e, np.polyfit(*zip(*zc), 1)[0] if len(zc) > 2 else 0.]); ax /= np.linalg.norm(ax)      # aims at the rotor
        sec = self.section(o, ax)
        if sec is None: L[tuple(idx.T)] = 6; return
        s = (p - o) @ ax; line = o + s[:, None]*ax                 # height above or below the arm's own axis
        dz = p[:, 2] - line[:, 2]; half = sec["b"]/2 + 1.5*h
        end = (rot[:2] - o[:2]) @ ax[:2] / max(1e-6, np.linalg.norm(ax[:2]))
        z_end = o[2] + end*ax[2]; top = (p[:, 2] > z_end + half) & (dist < .3*far)
        rm = np.sqrt((top.sum()*h**3) / max(h, np.ptp(p[top, 2]) + h) / np.pi) if top.any() else sec["c"]/2
        lab = np.where(dz < -half, 5, np.where((dist < rm + h) & (p[:, 2] > z_end - half), 4, np.where(dz > half, np.where(dist < .35*far, 4, 1), 3)))   # parts stacked on the middle are not motors
        L[tuple(idx.T)] = lab; keep = lab == 3
        leg = p[lab == 5]
        self.arms.append(dict(axis=ax, mid=o, length=float(np.ptp(s[keep])) if keep.any() else 0., section=sec, motor_r=float(rm),
                              leg=None if len(leg) < 20 else dict(length=float(np.ptp(leg[:, 2])), volume=len(leg)*h**3)))

    def section(self, o, ax):
        """Exact cross-section of the solid at o, square to ax: b = thickness (up), c = width."""
        e = np.cross([0, 0, 1.], ax); n = np.linalg.norm(e)
        if n < 1e-6: return None
        e /= n; f = np.cross(ax, e); R = np.array([e, f, ax])
        T = np.c_[R, -R @ o]; cs = self.solid.transform(T).slice(0.)
        best = None
        for q in cs.decompose():
            x0, y0, x1, y1 = q.bounds(); d = np.hypot((x0+x1)/2, (y0+y1)/2)
            if best is None or d < best[0]: best = (d, x1-x0, y1-y0, q.area())
        if best is None: return None
        _, c, b, A = best
        return dict(b=b, c=c, fill=A/(b*c), r=fill_to_radius(A, b, c))

    def part(self, *codes): return self.xyz(np.argwhere(np.isin(self.L, codes)))

    def frontal(self, pitch_deg):
        """Projected area of each part seen by the wind, and how much of it hides behind other parts."""
        idx = np.argwhere(self.L > 0); p = self.xyz(idx); lab = self.L[tuple(idx.T)]
        a = np.radians(pitch_deg); x = p[:, 0]*np.cos(a) + p[:, 2]*np.sin(a); z = -p[:, 0]*np.sin(a) + p[:, 2]*np.cos(a)
        h = self.h; g = np.stack([np.round((p[:, 1]-p[:, 1].min())/h), np.floor((z-z.min())/h)], 1).astype(int)
        key = g[:, 0]*100000 + g[:, 1]; out = {}
        first = {}; o = np.lexsort((x, key)); k, i = np.unique(key[o], return_index=True); fx = x[o][i]
        front = dict(zip(k, range(len(k))))
        for c in range(1, 7):
            m = lab == c
            if not m.any(): continue
            cid = nd.label(self.L == c, np.ones((3, 3, 3)))[0][tuple(idx[m].T)]     # front and rear pieces count separately
            km, xm = key[m] + cid.astype(np.int64)*10**9, x[m]
            ko = np.lexsort((xm, km)); kk, ii = np.unique(km[ko], return_index=True); xx = xm[ko][ii]
            hid = xx - fx[[front[q % 10**9] for q in kk]] > 2.5*h
            out[c] = dict(area=len(kk)*h*h, hidden=float(hid.mean()))
        return out

    def body_shape(self, code=1):
        p = self.part(code)
        if not len(p): return None
        h = self.h; e = np.ptp(p, axis=0) + h; q = np.floor((p - p.min(0))/h + .5).astype(int); r = []
        for ax in range(3):                                        # corner rounding seen from each side
            o = [i for i in range(3) if i != ax]; A = len(np.unique(q[:, o[0]]*100000 + q[:, o[1]]))*h*h
            b, c = sorted((e[o[0]], e[o[1]])); r.append(fill_to_radius(A, b, c))
        return dict(size=e, r=float(np.mean(r)), centre=p.mean(0), plan=len(np.unique(q[:, 0]*100000 + q[:, 1]))*h*h)

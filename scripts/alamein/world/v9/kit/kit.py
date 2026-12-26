"""Repeated parts for the V9 campus: facades, street furniture, plants, buses, a car and students.

Plain Python, no Blender. Metres, z up. Facade parts stand on z = 0, run along +x from their own centre and face -y.
Vehicles and people face +x with their origin on the ground, the same heading as the simulator's movers.
Sizes are estimates from the photos listed in README.md.
"""
import math, random

TAU = math.tau
# name: (sRGB colour, roughness, metallic). Everything on campus shares these.
MATERIALS = {
    'stucco': ('d3c8b6', .9, 0), 'stucco_dark': ('5c5f66', .85, 0), 'band': ('b9ad9a', .9, 0), 'trim': ('747a80', .6, 0), 'glass': ('16303a', .08, 0), 'glass_bus': ('1c3a3d', .08, 0),
    'frame': ('23282d', .5, .3), 'louvre': ('3c3f43', .7, 0), 'concrete': ('a19c93', .95, 0), 'dark': ('0d0e10', .9, 0), 'paving': ('aaa092', .9, 0), 'kerb': ('8f8c86', .9, 0),
    'metal': ('b9bec2', .35, .8), 'white': ('eef0ee', .35, 0), 'navy': ('22386e', .35, 0), 'gold': ('d4a546', .4, .2), 'red': ('b5261e', .4, 0), 'amber': ('e08a1e', .4, 0), 'lamp': ('fff6dc', .3, 0),
    'silver': ('a9aeb3', .3, .5), 'rubber': ('17181a', .95, 0), 'leaf': ('6d8a3a', .8, 0), 'leaf_dark': ('3f5a2c', .85, 0), 'bark': ('6b5138', .95, 0), 'soil': ('4a3a2a', 1, 0), 'terracotta': ('a65a38', .85, 0),
    'orange': ('c4562c', .6, 0), 'net': ('c9ced2', .7, 0), 'skin': ('b98563', .6, 0), 'skin_dark': ('8a5a3e', .6, 0), 'hair': ('1d1714', .7, 0), 'cloth_white': ('e9e6df', .9, 0), 'cloth_black': ('1f2023', .9, 0),
    'cloth_blue': ('5f8fae', .9, 0), 'denim': ('3d4f69', .9, 0), 'cloth_olive': ('6f7a50', .9, 0), 'cloth_yellow': ('d9a92e', .9, 0), 'cloth_rose': ('b98a8a', .9, 0), 'cloth_grey': ('7b7d80', .9, 0), 'cloth_brown': ('6d5240', .9, 0),
    'banner_red': ('c23a35', .6, 0), 'banner_yellow': ('e2b430', .6, 0), 'banner_green': ('3f9a63', .6, 0), 'banner_teal': ('2a9bb0', .6, 0), 'banner_orange': ('dd7d2c', .6, 0),
    'livery_academy': ('ffffff', .35, 0), 'livery_white': ('ffffff', .35, 0), 'livery_striped': ('ffffff', .35, 0),
}


class Mesh:
    def __init__(self): self.v, self.f, self.m, self.uv, self.smooth = [], [], [], [], []

    def add(self, mat, pts, faces, smooth=False, uv=None):
        assert mat in MATERIALS, mat
        o = len(self.v); self.v += [tuple(map(float, p)) for p in pts]
        for k, f in enumerate(faces):
            self.f.append(tuple(i + o for i in f)); self.m.append(mat); self.smooth.append(smooth); self.uv.append(uv[k] if uv else None)

    def box(self, mat, x0, x1, y0, y1, z0, z1, skip=''):
        """Faces named by side: x X y Y z Z. Skip those nobody can see."""
        p = [(x, y, z) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
        f = dict(z=(3, 2, 1, 0), Z=(4, 5, 6, 7), y=(0, 1, 5, 4), X=(1, 2, 6, 5), Y=(2, 3, 7, 6), x=(3, 0, 4, 7))
        self.add(mat, p, [q for k, q in f.items() if k not in skip])

    def quad(self, mat, a, b, c, d, uv=None): self.add(mat, (a, b, c, d), [(0, 1, 2, 3)], uv=[uv] if uv else None)

    def loft(self, mat, rings, smooth=True, caps=True):
        """Skin over closed rings with the same number of points. Rings run counterclockwise seen from the end."""
        n = len(rings[0]); f = [(a * n + i, a * n + (i + 1) % n, (a + 1) * n + (i + 1) % n, (a + 1) * n + i) for a in range(len(rings) - 1) for i in range(n)]
        self.add(mat, [p for r in rings for p in r], f, smooth)
        if caps: self.add(mat, rings[0], [tuple(reversed(range(n)))]); self.add(mat, rings[-1], [tuple(range(n))])

    def tube(self, mat, a, b, r, r2=None, n=8, caps=True, smooth=True):
        a, b = map(tuple, (a, b)); L = math.dist(a, b); w = [(q - p) / L for p, q in zip(a, b)]
        u = (1, 0, 0) if abs(w[2]) > .9 else (0, 0, 1); u = cross(u, w); k = math.hypot(*u); u = [c / k for c in u]; v = cross(w, u)
        ring = lambda c, r: [tuple(c[i] + r * (math.cos(TAU * j / n) * u[i] + math.sin(TAU * j / n) * v[i]) for i in range(3)) for j in range(n)]
        self.loft(mat, [ring(a, r), ring(b, r if r2 is None else r2)], smooth, caps)

    def blob(self, mat, c, r, n=10, m=6, lo=-math.pi / 2, hi=math.pi / 2):
        rings = []
        for j in range(m + 1):
            t = lo + (hi - lo) * j / m; t = max(min(t, math.pi / 2 - .02), -math.pi / 2 + .02)
            rings.append([(c[0] + r[0] * math.cos(t) * math.cos(TAU * i / n), c[1] + r[1] * math.cos(t) * math.sin(TAU * i / n), c[2] + r[2] * math.sin(t)) for i in range(n)])
        self.loft(mat, rings)

    @property
    def tris(self): return sum(len(f) - 2 for f in self.f)


def cross(a, b): return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


class Part:
    """meshes: name -> (pivot, parent, Mesh in pivot space). Moving pieces turn about their pivot."""
    def __init__(self, name, label, collision=(), note=''):
        self.name, self.label, self.collision, self.note, self.meshes = name, label, list(collision), note, {'body': ((0, 0, 0), None, Mesh())}

    @property
    def body(self): return self.meshes['body'][2]

    def piece(self, name, pivot, parent='body'): self.meshes[name] = (pivot, parent, Mesh()); return self.meshes[name][2]

    def origin(self, name):
        """Pivot of a piece in part space."""
        o = [0, 0, 0]
        while name: p, name, _ = self.meshes[name]; o = [a + b for a, b in zip(o, p)]
        return o

    def points(self): return [tuple(a + b for a, b in zip(v, self.origin(k))) for k, (_, _, m) in self.meshes.items() for v in m.v]

    def bounds(self): p = self.points(); return [min(c) for c in zip(*p)], [max(c) for c in zip(*p)]

    @property
    def tris(self): return sum(m.tris for _, _, m in self.meshes.values())


def cbox(x0, x1, y0, y1, z0, z1): return dict(type='box', center=[(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], size=[x1 - x0, y1 - y0, z1 - z0])
def ccyl(r, h, x=0, y=0, z=0): return dict(type='cylinder', center=[x, y, z + h / 2], radius=r, height=h)


# ---------------------------------------------------------------- facades. One storey is 4.2 m: five storeys give the 20.9 m of the medical blocks.
STOREY = 4.2


def wall(m, mat, w, holes, h=STOREY):
    """Flat wall at y = 0 with rectangular openings (x0, x1, z0, z1), cut along their edges."""
    xs = sorted({-w / 2, w / 2, *(x for q in holes for x in q[:2])}); zs = sorted({0, h, *(z for q in holes for z in q[2:])})
    for x0, x1 in zip(xs, xs[1:]):
        for z0, z1 in zip(zs, zs[1:]):
            if not any(q[0] <= x0 and x1 <= q[1] and q[2] <= z0 and z1 <= q[3] for q in holes): m.quad(mat, (x0, 0, z0), (x1, 0, z0), (x1, 0, z1), (x0, 0, z1))


def window(m, mat, q, depth, cols, rows=1, reveal=None, pane='glass'):
    """Recessed pane with a frame and bars inside the opening q."""
    x0, x1, z0, z1 = q; r = reveal or mat
    m.quad(r, (x0, 0, z0), (x0, depth, z0), (x0, depth, z1), (x0, 0, z1)); m.quad(r, (x1, depth, z0), (x1, 0, z0), (x1, 0, z1), (x1, depth, z1))
    m.quad(r, (x0, 0, z0), (x1, 0, z0), (x1, depth, z0), (x0, depth, z0)); m.quad(r, (x0, depth, z1), (x1, depth, z1), (x1, 0, z1), (x0, 0, z1))
    m.quad(pane, (x0, depth, z0), (x1, depth, z0), (x1, depth, z1), (x0, depth, z1)); t = .06
    for x in [x0 + (x1 - x0 - t) * k / cols for k in range(cols + 1)]: m.box('frame', x, x + t, depth - .05, depth, z0, z1, 'zZY')
    for z in [z0 + (z1 - z0 - t) * k / rows for k in range(rows + 1)]: m.box('frame', x0, x1, depth - .04, depth, z, z + t, 'xXY')


def facade(name, w, build, note=''):
    p = Part(name, 'building', [cbox(-w / 2, w / 2, 0, .35, 0, STOREY)], note); p.width = w; build(p.body); return p


def joint(m, w, mat='stucco'):
    # The thin shadow line that marks each floor in the photos.
    m.box('band', -w / 2, w / 2, -.02, 0, STOREY - .09, STOREY - .04, 'xXY')


def facades():
    def blank(mat):
        def f(m): wall(m, mat, 3.6, []); mat == 'stucco' and joint(m, 3.6)
        return f
    def pair(pane):
        def f(m):
            q = [(-1.25, -.2, 1.35, 2.85), (.2, 1.25, 1.35, 2.85)]; wall(m, 'stucco', 3.6, q); joint(m, 3.6)
            for h in q: window(m, 'stucco', h, .22, 2 if pane == 'glass' else 1, 1 if pane == 'glass' else 8, pane=pane)
        return f
    def ribbon(m):
        q = (-3.1, 3.1, .85, 3.7); wall(m, 'stucco', 7.2, [q]); joint(m, 7.2); window(m, 'stucco', q, .3, 5, 2, 'band'); m.box('trim', -3.3, 3.3, -.12, .05, .7, .85, 'Y')
    def balcony(m):
        # Big opening with a grey frame standing proud of the wall, and a low rail.
        q = (-2.5, 2.5, .35, 3.75); wall(m, 'stucco', 7.2, [q]); joint(m, 7.2); window(m, 'stucco', q, .55, 4, 2, 'trim')
        for x in (-2.75, -1.75, 1.6, 2.6): m.box('trim', x, x + .15, -.35, .05, .2, 4.0, 'zZ')
        for z in (.15, 3.85): m.box('trim', -2.9, 2.9, -.45, .05, z, z + .2, 'Y')
        for z in (.75, 1.0, 1.25): m.box('metal', -2.6, 2.6, -.3, -.26, z, z + .04, 'xX')
        for k in range(6): x = -2.55 + k * 1.02; m.box('metal', x - .02, x + .02, -.3, -.26, .35, 1.29, 'zZ')
    def strip(m):
        q = (-.45, .45, .35, 3.85); wall(m, 'stucco', 1.8, [q]); window(m, 'stucco', q, .2, 1, 2); m.box('trim', -.5, .62, -.1, .02, .2, .32, 'Y')
    def curtain(m):
        # Glass between the round towers, with a floor band at each storey.
        q = (-3.6, 3.6, .75, 4.2); m.quad('stucco', (-3.6, 0, 0), (3.6, 0, 0), (3.6, 0, .75), (-3.6, 0, .75)); window(m, 'stucco', q, .3, 6, 2)
    def shop(m):
        q = (-3.0, 3.0, 0, 3.2); wall(m, 'stucco', 7.2, [q]); window(m, 'stucco', q, .6, 4, 1, 'trim'); m.box('stucco_dark', -3.2, 3.2, -.05, .05, 3.2, 3.5, 'Y')
    def entrance(m):
        # The main doors: a deep porch under the row of coloured college panels.
        q = (-4.8, 4.8, 0, 2.95); wall(m, 'stucco', 10.8, [q]); D = 3.0; x0, x1, _, z1 = q
        m.quad('stucco', (x0, 0, 0), (x0, D, 0), (x0, D, z1), (x0, 0, z1)); m.quad('stucco', (x1, D, 0), (x1, 0, 0), (x1, 0, z1), (x1, D, z1))
        m.quad('white', (x0, D, z1), (x1, D, z1), (x1, 0, z1), (x0, 0, z1)); m.quad('paving', (x0, 0, .02), (x1, 0, .02), (x1, D, .02), (x0, D, .02))
        m.quad('glass', (x0, D, 0), (x1, D, 0), (x1, D, z1), (x0, D, z1))
        for k in range(9): x = x0 + 1.2 * k; m.box('frame', x - .04, x + .04, D - .08, D, 0, z1, 'zZY')
        for k, c in enumerate(('banner_green', 'banner_red', 'banner_orange', 'banner_yellow', 'banner_teal', 'banner_red', 'banner_green', 'banner_teal')):
            x = x0 + 1.2 * k; m.box(c, x + .02, x + 1.18, -.1, 0, 3.0, 4.1, 'Y')
        for k in range(4): m.box('lamp', x0 + 1.2 + k * 2.4, x0 + 1.4 + k * 2.4, 1.2, 1.4, z1 - .03, z1 - .005, 'Z')
    P = [facade('wall_blank', 3.6, blank('stucco')), facade('wall_dark', 3.6, blank('stucco_dark')), facade('window_pair', 3.6, pair('glass')), facade('louvre_pair', 3.6, pair('louvre')),
         facade('window_ribbon', 7.2, ribbon), facade('window_balcony', 7.2, balcony), facade('window_strip', 1.8, strip), facade('curtain_wall', 7.2, curtain), facade('ground_glazing', 7.2, shop), facade('entrance', 10.8, entrance)]
    P[-1].collision = [cbox(-5.4, -4.8, 0, 3, 0, STOREY), cbox(4.8, 5.4, 0, 3, 0, STOREY), cbox(-4.8, 4.8, 0, 3, 2.95, STOREY), cbox(-4.8, 4.8, 2.95, 3.1, 0, 2.95)]
    p = Part('parapet', 'building', [cbox(-1.8, 1.8, -.05, .25, 0, .9)]); p.width = 3.6; p.body.box('stucco', -1.8, 1.8, 0, .22, 0, .8, 'xXz'); p.body.box('band', -1.8, 1.8, -.05, .27, .8, .9, 'xX'); P.append(p)
    # Round corner towers of the entrance fronts: one storey, 4.4 m across, with the dark slot beside them.
    p = Part('round_tower', 'building', [ccyl(2.2, STOREY)]); n = 28
    p.body.loft('stucco', [[(2.2 * math.cos(TAU * i / n), 2.2 * math.sin(TAU * i / n), z) for i in range(n)] for z in (0, STOREY)], caps=False)
    p.body.loft('band', [[(2.215 * math.cos(TAU * i / n), 2.215 * math.sin(TAU * i / n), z) for i in range(n)] for z in (STOREY - .09, STOREY - .04)], caps=False); P.append(p)
    p = Part('round_tower_cap', 'building', [ccyl(2.2, 1.4)]); ring = lambda r, z: [(r * math.cos(TAU * i / n), r * math.sin(TAU * i / n), z) for i in range(n)]
    p.body.loft('stucco', [ring(2.2, 0), ring(2.2, 1.4), ring(1.95, 1.4), ring(1.95, .5)], smooth=False, caps=False); p.body.add('concrete', ring(1.95, .5), [tuple(range(n))]); P.append(p)
    # Big glazed drums (AI, Logistics, Medicine): one of 24 sectors at 10 m radius. Scale x and y to the drum.
    p = Part('drum_sector', 'building', note='Unit radius 10 m; scale x and y by radius / 10. Turn by 15 degrees.'); R = 10; k = 3; A = TAU / 24
    q = [(-A / 2 + A * i / k) for i in range(k + 1)]; at = lambda r, a, z: (r * math.cos(a), r * math.sin(a), z)
    for a, b in zip(q, q[1:]):
        for r, z0, z1, mat in ((R, 0, .8, 'stucco'), (R - .25, .8, 3.7, 'glass'), (R, 3.7, STOREY, 'stucco')): p.body.quad(mat, at(r, a, z0), at(r, b, z0), at(r, b, z1), at(r, a, z1))
        p.body.quad('band', at(R, a, .8), at(R, b, .8), at(R - .25, b, .8), at(R - .25, a, .8)); p.body.quad('band', at(R - .25, a, 3.7), at(R - .25, b, 3.7), at(R, b, 3.7), at(R, a, 3.7))
    p.body.tube('frame', at(R - .22, 0, .8), at(R - .22, 0, 3.7), .06, n=4, caps=False); p.body.tube('stucco', at(R - .12, A / 2, .8), at(R - .12, A / 2, 3.7), .16, n=6, caps=False)
    p.collision = [cbox(R * math.cos(A / 2) - .5, R, -R * math.sin(A / 2), R * math.sin(A / 2), 0, STOREY)]; P.append(p)
    # Unfinished blocks are bare concrete: columns, edge beam, slab edge.
    p = Part('frame_bay', 'building', [cbox(-3, -2.55, 0, .45, 0, 3.6), cbox(-3, 3, 0, 1.5, 3.6, STOREY)]); p.width = 6
    p.body.box('concrete', -3, -2.55, 0, .45, 0, 3.6, 'zZ'); p.body.box('concrete', -3, 3, .05, .4, 3.45, 3.95, 'xX'); p.body.box('concrete', -3, 3, -.1, 1.5, 3.95, STOREY - .02, 'xX')      # just under the slab, or the two tops flicker
    for x in (-2.7, -2.62): p.body.tube('dark', (x, .2, STOREY), (x, .2, STOREY + .6), .012, n=3)
    P.append(p)
    return P


# ---------------------------------------------------------------- street parts
def street():
    P = []; new = lambda *a, **k: (P.append(Part(*a, **k)), P[-1].body)[1]
    m = new('kerb', 'ground', [cbox(-1.5, 1.5, -.15, .15, 0, .16)]); m.box('kerb', -1.49, 1.49, -.15, .15, 0, .16, 'z')
    m = new('steps', 'ground', [cbox(-1.8, 1.8, .35 * k, 1.75, .15 * k, .15 * k + .15) for k in range(5)])
    for k in range(5): m.box('paving', -1.8, 1.8, .35 * k, 1.75, .15 * k, .15 * k + .15, 'zxX')
    for x in (-1.8, 1.8): m.add('paving', [(x, .35 * (k // 2), .15 * ((k + 1) // 2)) for k in range(10)] + [(x, 1.75, .75), (x, 1.75, 0)], [tuple(range(12)) if x < 0 else tuple(reversed(range(12)))])
    m = new('handrail', 'fence', [cbox(-.04, .04, 0, 1.8, .2, 1.75)])
    for y in (.1, .95, 1.7): m.tube('metal', (0, y, .15 + .43 * y), (0, y, .95 + .43 * y), .022, n=6)
    for h in (.55, .95): m.tube('metal', (0, 0, h), (0, 1.8, h + .774), .022, n=6)
    # Twin street light on a concrete foot, as beside the bus park.
    m = new('street_light', 'pole', [cbox(-.35, .35, -.35, .35, 0, .3), ccyl(.09, 8, z=.3), cbox(-.95, .95, -.2, .2, 8, 8.5)])
    m.box('concrete', -.35, .35, -.35, .35, 0, .3, 'z'); m.box('metal', -.17, .17, -.17, .17, .3, .33, 'z'); m.tube('metal', (0, 0, .3), (0, 0, 8.1), .09, .07, 8)
    for s in (-1, 1):
        m.tube('metal', (0, 0, 8.05), (s * .4, 0, 8.25), .04, n=6); a, b = (.4, .92) if s > 0 else (-.92, -.4)
        za, zb = (8.2, 8.42) if s > 0 else (8.42, 8.2)
        m.add('frame', [(x, y, z + h) for h in (0, .08) for x, y, z in ((a, -.17, za), (b, -.17, zb), (b, .17, zb), (a, .17, za))], [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
        m.quad('lamp', (a + .05, .13, za - .004 + .02), (b - .05, .13, zb - .004 - .02), (b - .05, -.13, zb - .004 - .02), (a + .05, -.13, za - .004 + .02))
    m = new('warning_sign', 'pole', [ccyl(.04, 2.6), cbox(-.45, .45, -.05, .05, 1.95, 2.75)]); m.tube('metal', (0, 0, 0), (0, 0, 2.6), .035, n=8)
    tri = lambda r, y: [(r * math.sin(TAU * k / 3), y, 2.25 + r * math.cos(TAU * k / 3)) for k in range(3)]
    m.add('red', tri(.5, -.04), [(0, 2, 1)]); m.add('white', tri(.33, -.045), [(0, 2, 1)]); m.add('metal', tri(.5, -.035), [(0, 1, 2)])
    m = new('campus_wall', 'fence', [cbox(-2, 2, -.15, .15, 0, 2.3)]); m.box('stucco', -2, 2, -.1, .1, 0, 2.1, 'zxX'); m.box('band', -2, 2, -.16, .16, 2.1, 2.3, 'xX'); m.box('stucco', -2, -1.65, -.16, .16, 0, 2.1, 'zZx')
    m = new('net_post', 'fence', [ccyl(.05, 6)], ''); m.tube('metal', (0, 0, 0), (0, 0, 6), .05, .04, 8)
    m = new('net_panel', 'fence', [cbox(-2.5, 2.5, -.02, .02, 0, 6)], 'Cords are real strips, so depth and LiDAR see holes, as they would on site.')
    for k in range(21): x = -2.5 + .25 * k; m.quad('net', (x - .004, 0, 0), (x + .004, 0, 0), (x + .004, 0, 6), (x - .004, 0, 6))
    for k in range(25): z = .25 * k; m.quad('net', (-2.5, 0, z - .004), (2.5, 0, z - .004), (2.5, 0, z + .004), (-2.5, 0, z + .004))
    m = new('cafe_set', 'furniture', [ccyl(.42, .75), *(cbox(x - .22, x + .22, y - .22, y + .22, 0, .85) for x, y in ((.85, 0), (-.85, 0), (0, .85)))]); m.tube('metal', (0, 0, 0), (0, 0, .72), .035, n=6); m.tube('orange', (0, 0, .72), (0, 0, .75), .42, n=14, smooth=False)
    for a in (0, math.pi, math.pi / 2):
        c, s = math.cos(a), math.sin(a); g = Mesh(); g.box('orange', -.2, .2, -.2, .2, .43, .46); g.box('orange', .17, .2, -.2, .2, .46, .86)
        for x in (-.18, .18):
            for y in (-.18, .18): g.tube('metal', (x, y, 0), (x, y, .43), .012, n=4, caps=False)
        for f, mat, sm in zip(g.f, g.m, g.smooth): m.add(mat, [(c * (g.v[i][0] + .85) - s * g.v[i][1], s * (g.v[i][0] + .85) + c * g.v[i][1], g.v[i][2]) for i in f], [tuple(range(len(f)))], sm)
    m = new('planter', 'vegetation', [ccyl(.32, 1.2)]); m.tube('terracotta', (0, 0, 0), (0, 0, .55), .24, .33, 14); rng = random.Random(4)
    foliage(m, (0, 0, .85), (.36, .36, .4), 90, .13, rng)
    m = new('shade_canopy', 'building', [*(ccyl(.1, 2.9, x, y) for x in (-2.7, 2.7) for y in (-1.7, 1.7)), cbox(-3, 3, -2, 2, 2.9, 3.15)]); m.box('white', -3, 3, -2, 2, 2.9, 3.15)
    for x in (-2.7, 2.7):
        for y in (-1.7, 1.7): m.tube('trim', (x, y, 0), (x, y, 2.9), .1, n=10)
    m = new('roof_unit', 'building', [cbox(-1, 1, -.75, .75, 0, 1.3)]); m.box('metal', -1, 1, -.75, .75, .15, 1.3); m.box('dark', -1.005, 1.005, -.6, .6, .3, 1.1, 'zZyY'); m.tube('dark', (0, 0, 1.3), (0, 0, 1.33), .5, n=14)
    return P


# ---------------------------------------------------------------- plants
def foliage(m, c, r, count, size, rng):
    """Loose leaves over an ellipsoid, facing outward."""
    m.blob('leaf_dark', c, [q * .72 for q in r], 8, 5)
    for k in range(count):
        a, u = k * 2.39996, 1 - 1.75 * (k + .5) / count; w = math.sqrt(1 - u * u); n = (w * math.cos(a), w * math.sin(a), u); q = rng.uniform(.78, 1.05); p = [ci + ri * ni * q for ci, ri, ni in zip(c, r, n)]
        t = [rng.uniform(-1, 1) for _ in range(3)]; d = cross(n, t); L = math.hypot(*d) or 1; s = size * rng.uniform(.7, 1.3); d = [s * v / L + .3 * s * ni for v, ni in zip(d, n)]; e = cross(n, d); e = [.45 * v for v in e]
        quad = [[pi + i * di + j * ei for pi, di, ei in zip(p, d, e)] for i, j in ((-1, 0), (0, -1), (1, 0), (0, 1))]; m.add('leaf' if rng.random() < .6 else 'leaf_dark', quad, [(0, 1, 2, 3), (3, 2, 1, 0)])


def plants():
    out = []
    def fan(m, base, a, tilt, stalk, size, rng):
        """One fan leaf: a stalk and a folded half disc of nine blades."""
        d = (math.cos(a) * math.cos(tilt), math.sin(a) * math.cos(tilt), math.sin(tilt)); side = (-math.sin(a), math.cos(a), 0); up = cross(d, side); up = [-c for c in up] if up[2] < 0 else up
        tip = [b + stalk * c for b, c in zip(base, d)]; m.tube('leaf', base, tip, .016, .01, 3, False)
        n = 11; mat = 'leaf' if rng.random() < .7 else 'leaf_dark'
        P = lambda t, r, fold: tuple(tip[i] + r * (math.cos(t) * d[i] + math.sin(t) * side[i]) + fold * up[i] - (.22 * r * r if i == 2 else 0) for i in range(3))
        for k in range(n):
            t = -1.9 + 3.8 * k / (n - 1); w = .17; L = size * (1 - .18 * abs(t) / 1.9) * rng.uniform(.9, 1.08)
            m.add(mat, [tip, P(t - w, L * .6, -.02), P(t, L, 0), P(t + w, L * .6, -.02), P(t, L * .55, .035)], [(0, 1, 4), (1, 2, 4), (4, 2, 3), (0, 4, 3)])
    def trunk(m, h, r, rng):
        n = 9; rings = []
        for j in range(int(h / .16) + 1): z = min(h, .16 * j); q = r * (1.25 - .3 * z / h) * (1.12 if j % 2 else .9); rings.append([(q * math.cos(TAU * i / n + j * .35), q * math.sin(TAU * i / n + j * .35), z) for i in range(n)])
        m.loft('bark', rings, smooth=False)
    for name, h, r, count, size, seed in (('fan_palm_low', .95, .17, 26, .75, 1), ('fan_palm_tall', 4.6, .2, 30, .85, 2)):
        rng = random.Random(seed); p = Part(name, 'vegetation', [ccyl(r * 1.2, h), ccyl(1.1, 1.1, z=h - .15)], 'The crown collider is a bounding cylinder: leaves are not solid.'); trunk(p.body, h, r, rng)
        for k in range(count): fan(p.body, (0, 0, h - .05), k * 2.39996, 1.35 - 1.75 * (k / count), rng.uniform(.7, .95), size, rng)
        out.append(p)
    rng = random.Random(3); p = Part('casuarina', 'vegetation', [ccyl(.14, 6.5), ccyl(1.2, 5, z=1.3)], 'Feathery roadside tree behind the parked coaches.'); m = p.body; m.tube('bark', (0, 0, 0), (0, 0, 6.6), .13, .02, 7)
    for k in range(58):                     # thin branches, each with drooping needle strips
        z = 1.1 + 5.3 * (k / 58) ** .9; a = k * 2.39996; L = (1.35 * (1 - (z - 1) / 6.2) + .22) * rng.uniform(.7, 1.2); e = (L * math.cos(a), L * math.sin(a), z + .5 * L); m.tube('bark', (0, 0, z), e, .014, .005, 3, False)
        for j in range(17):
            f = .15 + .85 * j / 16; c = [(1 - f) * u + f * v for u, v in zip((0, 0, z), e)]; t = a + rng.uniform(-1.5, 1.5); q = rng.uniform(.28, .5); d = (q * math.cos(t), q * math.sin(t), rng.uniform(-.12, .2)); w = (-math.sin(t) * .055, math.cos(t) * .055, .03)
            m.add('leaf_dark' if rng.random() < .75 else 'leaf', [[u - v for u, v in zip(c, w)], [u + v for u, v in zip(c, w)], [u + v for u, v in zip(c, d)]], [(0, 1, 2), (2, 1, 0)])
    out.append(p)
    rng = random.Random(7); p = Part('shrub', 'vegetation', [ccyl(.65, 1.15)]); foliage(p.body, (0, 0, .5), (.62, .62, .62), 210, .17, rng); out.append(p)
    return out


# ---------------------------------------------------------------- vehicles
def coach(name, livery, L=11.95, W=2.5, H=3.23, low=.32, axles=(3.55, -2.35), navy_from=None, panes=6, ac=True):
    """Coach body as a skin over cross-sections. The side below the windows is one livery picture for each side."""
    p = Part(name, 'vehicle', [dict(type='box', center=[0, 0, (low + H) / 2], size=[L, W, H - low])]); m = p.body; hw = W / 2; hl = L / 2
    belt, head = 1.92 * H / 3.23, 2.86 * H / 3.23
    # Heights and half widths of the profile, bottom to roof centre.
    prof = [(low, hw - .1), (low + .1, hw), (belt, hw), (belt + .03, hw), (head, hw - .035), (H - .14, hw - .1), (H - .03, hw - .35), (H, 0)]
    a, b = hl - 1.35, -hl + .55; pillars = [b + (a - b) * k / panes for k in range(1, panes)]
    xs = [-hl, -hl + .06, -hl + .25, b] + [x + s for x in pillars for s in (-.045, .045)] + [a, a + .09, hl - .62, hl - .25, hl - .06, hl]
    def at(x, z, w):
        # Rounded corners in plan, a raked windscreen and a slightly raked back.
        front, back = max(0, x - (hl - .62)) / .62, max(0, (-hl + .25) - x) / .25
        w2 = w * (1 - .13 * front ** 2.2 - .07 * back ** 2); zf = max(0, (z - 1.15) / (H - 1.15)); lean = (.62 * zf ** 1.5) * max(0, min(1, (x - a) / (hl - a))) if x > a else 0
        return x - lean - (.1 * zf * back if x < b else -.1 * zf * back), w2, z - (.06 * (front ** 2 + back ** 2) if z > H - .2 else 0)
    def uv(x, z, side): return ((hl - x) / L if side > 0 else (x + hl) / L, (.5 if side > 0 else 0) + .5 * max(0, min(1, (z - low) / (belt - low))))
    for x0, x1 in zip(xs, xs[1:]):
        mid = (x0 + x1) / 2; pillar = x1 - x0 < .1 and b < mid < a + .1
        for (z0, w0), (z1, w1) in zip(prof, prof[1:]):
            for s in (1, -1):
                q = []
                for x, z, w in ((x0, z0, w0), (x1, z0, w0), (x1, z1, w1), (x0, z1, w1)): X, Y, Z = at(x, z, w); q.append((X, s * Y, Z))
                pts = q[::-1] if s > 0 else q
                if z1 <= belt + 1e-6: m.add(livery, pts, [(0, 1, 2, 3)], True, [[uv(x, z, s) for x, _, z in pts]])
                elif z1 <= belt + .031: m.add('dark', pts, [(0, 1, 2, 3)])
                elif z1 <= head + 1e-6: m.add('white' if mid < b else 'dark' if pillar else 'glass_bus', pts, [(0, 1, 2, 3)], False)
                else: m.add('navy' if navy_from is not None and mid < navy_from else 'white', pts, [(0, 1, 2, 3)], True)
    for x, s in ((-hl, -1), (hl, 1)):
        for (z0, w0), (z1, w1) in zip(prof, prof[1:]):
            q = [at(x, z0, w0), at(x, z1, w1)]; c = [(q[0][0], -s * q[0][1], q[0][2]), (q[0][0], s * q[0][1], q[0][2]), (q[1][0], s * q[1][1], q[1][2]), (q[1][0], -s * q[1][1], q[1][2])]
            zm = (z0 + z1) / 2; mat = 'glass_bus' if belt - .1 < zm < head + .01 else 'white'
            if z0 == prof[1][0]:   # split the tall lower panel: bumper below, windscreen or rear panel above
                f = (1.18 - z0) / (z1 - z0) if s > 0 else 1; g = at(x, z0 + f * (z1 - z0), w0); d = [(g[0], s * g[1], g[2]), (g[0], -s * g[1], g[2])]
                m.add('white', [c[0], c[1], d[0], d[1]], [(0, 1, 2, 3)]); 
                if s > 0: m.add('glass_bus', [d[1], d[0], c[2], c[3]], [(0, 1, 2, 3)])
            else: m.add(mat, c, [(0, 1, 2, 3)])
    m.box('dark', -hl + .3, hl - .3, -hw + .12, hw - .12, low - .1, low + .02, 'Z')
    for s in (-1, 1):
        y = s * (hw * .72); m.box('lamp', hl - .11, hl + .012, y - .26, y + .2, .72, .9, 'x'); m.box('amber', hl - .11, hl + .005, y + s * .2 - .06, y + s * .2 + .06, .62, .7, 'x')
        y = s * (hw - .2); m.box('red', -hl - .02, -hl + .1, y - .1, y + .1, .85, 1.75, 'X')
        # Mirrors hang from the roof corners.
        m.tube('dark', (hl - .75, s * (hw - .1), head + .1), (hl - .2, s * (hw + .28), head - .05), .03, n=6); m.box('dark', hl - .28, hl - .14, s * (hw + .28) - .11, s * (hw + .28) + .11, head - .62, head - .05)
        for x in axles:                       # dark arch, then wheel
            n = 18; r = .64; k = [(x + r * math.cos(math.pi * i / n), s * (hw + .006), .52 + r * math.sin(math.pi * i / n)) for i in range(n + 1)] + [(x - r, s * (hw + .006), low), (x + r, s * (hw + .006), low)]
            m.add('dark', k, [tuple(reversed(range(len(k)))) if s < 0 else tuple(range(len(k)))])
    m.box('dark', hl - .02, hl + .01, -.55, .55, .5, .62, 'x'); m.box('frame', -hl - .012, -hl, -.8, .8, .75, 1.25, 'X')
    # Doors are on the right, the kerb side.
    x1 = hl - .75; m.box('frame', x1 - .85, x1, -hw - .008, -hw, low + .1, belt + .03, 'Y'); m.box('glass_bus', x1 - .78, x1 - .07, -hw - .014, -hw - .008, low + .3, belt - .05, 'Y')
    if ac: m.box('white', -1.9, 1.3, -.8, .8, H - .04, H + .16, 'z'); m.box('dark', -1.6, 1.0, -.55, .55, H + .16, H + .165, 'z')
    for i, x in enumerate(axles):
        for s in (-1, 1):
            w = p.piece(f'wheel_{"FR"[i]}{"L" if s > 0 else "R"}', (x, s * (hw - .12), .5)); w.tube('rubber', (0, -.15, 0), (0, .15, 0), .5, n=22, smooth=True)
            w.tube('silver', (0, s * .14, 0), (0, s * .165, 0), .3, .27, 16); w.tube('metal', (0, s * .16, 0), (0, s * .2, 0), .11, .09, 10)
            for k in range(8): t = TAU * k / 8; w.tube('dark', (.2 * math.cos(t), s * .15, .2 * math.sin(t)), (.2 * math.cos(t), s * .168, .2 * math.sin(t)), .035, n=5)
    p.wheel_radius = .5
    return p


def car():
    p = Part('car', 'vehicle', [cbox(-2.2, 2.2, -.88, .88, .2, 1.45)]); m = p.body
    # x, hood or belt height, roof height, half width at the belt
    S = [(-2.2, .72, .72, .74), (-2.1, .95, .95, .82), (-1.75, .98, 1.0, .87), (-1.05, .95, 1.42, .88), (-.1, .93, 1.46, .88), (.5, .92, 1.38, .88), (1.25, .88, .9, .87), (1.95, .76, .77, .83), (2.2, .55, .56, .72)]
    def ring(x, belt, roof, w): return [(x, w - .05, .24), (x, w, .45), (x, w - .02, belt), (x, (w - .2) if roof - belt > .1 else w - .1, roof), (x, 0, roof + .02)]
    for A, B in zip(S, S[1:]):
        a, b = ring(*A), ring(*B)
        for j in range(4):
            glass = j == 2 and (A[2] - A[1] > .1 or B[2] - B[1] > .1); screen = j == 3 and abs(A[2] - B[2]) > .3
            for s in (1, -1):
                q = [(x, s * y, z) for x, y, z in (a[j], b[j], b[j + 1], a[j + 1])]; m.add('glass_bus' if glass or screen else 'silver', q[::-1] if s > 0 else q, [(0, 1, 2, 3)], not glass)
    for x, s in ((S[0], -1), (S[-1], 1)): r = ring(*x); q = r + [(a, -b, c) for a, b, c in reversed(r[:-1])]; m.add('silver', q, [tuple(range(len(q))) if s > 0 else tuple(reversed(range(len(q))))])
    m.box('dark', -1.9, 1.9, -.7, .7, .17, .25, 'Z')
    for s in (-1, 1): m.box('lamp', 2.0, 2.16, s * .6 - .14, s * .6 + .14, .56, .68, 'x'); m.box('red', -2.21, -2.05, s * .62 - .13, s * .62 + .13, .74, .88, 'X'); m.box('silver', .72, .9, s * .98 - .09, s * .98 + .09, .92, 1.05)
    for i, x in enumerate((1.35, -1.3)):
        for s in (-1, 1): w = p.piece(f'wheel_{"FR"[i]}{"L" if s > 0 else "R"}', (x, s * .8, .32)); w.tube('rubber', (0, -.1, 0), (0, .1, 0), .32, n=16); w.tube('metal', (0, s * .09, 0), (0, s * .105, 0), .2, .18, 10)
    p.wheel_radius = .32
    return p


# ---------------------------------------------------------------- students
def student(name, top, legs, skin='skin', scarf=None, dress=False, bag=None, slim=1., sleeve=True):
    """A 1.75 m person in rigid pieces with pivots at hips, knees, shoulders and elbows, so a walk is only a few turns."""
    p = Part(name, 'person', [ccyl(.25, 1.75)]); m = p.body; n = 12
    ring = lambda z, a, b, x=0: [(x + a * math.cos(TAU * i / n), b * math.sin(TAU * i / n), z) for i in range(n)]
    s = slim; hem = .52 if dress else .86
    if dress: m.loft(top, [ring(.42, .19, .23), ring(.7, .165, .2), ring(.95, .13 * s, .17 * s), ring(1.08, .115 * s, .15 * s), ring(1.25, .125 * s, .175 * s), ring(1.38, .11 * s, .185 * s), ring(1.45, .07, .1)])
    else:
        m.loft(legs, [ring(.84, .1 * s, .15 * s), ring(1.0, .1 * s, .15 * s)]); m.loft(top, [ring(.9, .125 * s, .175 * s), ring(1.08, .12 * s, .165 * s), ring(1.25, .13 * s, .185 * s), ring(1.38, .115 * s, .195 * s), ring(1.45, .07, .1)])
    m.tube(skin, (.005, 0, 1.42), (.015, 0, 1.55), .055, n=8); m.blob(skin, (.02, 0, 1.635), (.095, .078, .118), 12, 8); m.blob(skin, (.115, 0, 1.625), (.018, .014, .022), 6, 4)
    if scarf: m.blob(scarf, (-.005, 0, 1.645), (.112, .1, .128), 12, 8, -.2); m.loft(scarf, [ring(1.36, .13, .17), ring(1.45, .1, .13), ring(1.54, .085, .092), ring(1.63, .1, .099, -.02)], caps=False)
    else: m.blob('hair', (-.012, 0, 1.665), (.103, .09, .108), 12, 6, .12); m.blob('hair', (-.045, 0, 1.63), (.07, .083, .1), 10, 6)
    if bag: m.blob(bag, (-.19, 0, 1.2), (.085, .15, .21), 10, 6); [m.tube(bag, (-.1, y, 1.38), (.1, y, 1.36), .018, n=5) for y in (-.1, .1)]; [m.tube(bag, (.115, y, 1.36), (.12, y, 1.12), .018, n=5) for y in (-.1, .1)]
    for side, k in ((1, 'L'), (-1, 'R')):
        t = p.piece(f'thigh_{k}', (0, side * .085, .9)); t.loft(legs, [[(x + a * math.cos(TAU * i / 10), a * math.sin(TAU * i / 10), z) for i in range(10)] for z, a, x in ((-.46, .062, .005), (-.2, .078, .005), (.04, .085, 0))])
        c = p.piece(f'shin_{k}', (0, 0, -.44), f'thigh_{k}'); c.loft(legs, [[(x + a * math.cos(TAU * i / 10), a * math.sin(TAU * i / 10), z) for i in range(10)] for z, a, x in ((-.39, .058, -.01), (-.15, .062, -.008), (.03, .06, .004))])
        c.loft('cloth_white' if k and legs == 'cloth_black' else 'cloth_black', [[(.045 + a * math.cos(TAU * i / 10), b * math.sin(TAU * i / 10), z) for i in range(10)] for z, a, b in ((-.46, .135, .05), (-.42, .135, .052), (-.375, .075, .042))])
        q = p.piece(f'arm_{k}', (0, side * .2 * s, 1.385)); q.loft(top, [[(a * math.cos(TAU * i / 8), a * math.sin(TAU * i / 8) + side * y, z) for i in range(8)] for z, a, y in ((-.28, .043, .03), (-.1, .05, .02), (.03, .045, -.01))])
        e = p.piece(f'fore_{k}', (0, side * .03, -.27), f'arm_{k}'); e.loft(top if sleeve else skin, [[(x + a * math.cos(TAU * i / 8), a * math.sin(TAU * i / 8), z) for i in range(8)] for z, a, x in ((-.22, .032, .035), (.02, .041, 0))]); e.blob(skin, (.055, 0, -.285), (.03, .022, .07), 7, 5)
    p.height = 1.75; p.stride = .55 if dress else 1.
    return p


def pose(phase, moving=True, stride=1.):
    """Turns about y in radians for each moving piece. One full step cycle is phase 0 to 1."""
    if not moving: return dict(arm_L=.05, arm_R=.05, fore_L=-.2, fore_R=-.2)
    out = {}
    for k, f in (('L', phase), ('R', phase + .5)):
        s = math.sin(TAU * f); out[f'thigh_{k}'] = -.42 * stride * s; out[f'shin_{k}'] = .1 + .62 * stride * max(0, math.cos(TAU * f)) ** 1.5; out[f'arm_{k}'] = .36 * s; out[f'fore_{k}'] = -.35 - .12 * s
    return out


STUDENTS = [
    dict(top='cloth_white', legs='cloth_black'), dict(top='cloth_black', legs='denim', bag='cloth_black'), dict(top='cloth_blue', legs='cloth_black', skin='skin_dark'), dict(top='cloth_yellow', legs='denim'),
    dict(top='cloth_rose', legs='cloth_black', scarf='cloth_white', dress=True, slim=.94), dict(top='cloth_olive', legs='denim', scarf='cloth_grey', slim=.94, bag='cloth_brown'),
    dict(top='cloth_grey', legs='cloth_black', skin='skin_dark', bag='denim', sleeve=False), dict(top='cloth_brown', legs='cloth_brown', scarf='cloth_black', dress=True, slim=.94, bag='cloth_black'),
]


def kit():
    P = [*facades(), *street(), *plants(), coach('bus_academy', 'livery_academy', navy_from=-1.15), coach('bus_white', 'livery_white'), coach('bus_striped', 'livery_striped'),
         coach('minibus', 'white', 7.6, 2.3, 2.85, .3, (2.35, -1.85), None, 5), car(), *(student(f'student_{i + 1}', **q) for i, q in enumerate(STUDENTS))]
    return {p.name: p for p in P}


def manifest(parts):
    r = lambda v: [round(x, 3) for x in v]
    return dict(schema='blaze.campus-kit/1', units='m, z up. Facades face -y, vehicles and people face +x', materials={k: dict(color=c, roughness=a, metallic=b) for k, (c, a, b) in MATERIALS.items()},
                parts={p.name: dict(label=p.label, triangles=p.tris, min=r(p.bounds()[0]), max=r(p.bounds()[1]), **({'width': p.width} if hasattr(p, 'width') else {}), **({'note': p.note} if p.note else {}),
                                    pieces={k: dict(pivot=r(o), parent=q) for k, (o, q, _) in p.meshes.items() if k != 'body'}, collision=[{k: (r(v) if isinstance(v, list) else v if isinstance(v, str) else round(v, 3)) for k, v in c.items()} for c in p.collision]) for p in parts.values()})

"""Make the drone of step 15 from code only, after the one in target/: grey arms, orange top, silver motors, a camera under the nose.

    python unreal-renderer/campus_v9/make_fly.py            writes fly/drone_body.glb, fly/drone_prop.glb and fly/fly.json
"""
import json, math, sys
from pathlib import Path
import make_life as L          # the same mesh writer
K, doc = L.K, L.doc; HERE = Path(__file__).resolve().parent; L.OUT = OUT = HERE / 'fly'; OUT.mkdir(exist_ok=True); doc.clear(); doc.update(meshes={})
K.MATERIALS.update(drone_dark=('2b2e33', .45, .1), drone_grey=('6f757c', .4, .3), drone_orange=('d8541c', .4, 0), drone_lens=('08090c', .05, 0), drone_blade=('1a1b1e', .5, 0), drone_green=('35e06a', .4, 0), drone_red=('f0332a', .4, 0)); ARM = .27
m = K.Mesh(); ring = lambda x, w, z0, z1: [(x, -w, z0 + .012), (x, -w * .8, z0), (x, w * .8, z0), (x, w, z0 + .012), (x, w, z1 - .012), (x, w * .75, z1), (x, -w * .75, z1), (x, -w, z1 - .012)]
m.loft('drone_dark', [ring(x, w, a, b) for x, w, a, b in ((-.17, .035, -.01, .03), (-.15, .062, -.03, .045), (.1, .068, -.035, .05), (.16, .05, -.025, .04), (.185, .028, -.01, .025))], smooth=False); m.loft('drone_orange', [ring(x, w, .045, z) for x, w, z in ((-.13, .04, .066), (-.11, .05, .074), (.05, .05, .074), (.075, .04, .064))], smooth=False)
for sx in (-1, 1):
    for sy in (-1, 1):
        x, y = sx * ARM, sy * ARM; m.tube('drone_grey', (sx * .09, sy * .045, .012), (x, y, .02), .016, .012, 10); m.tube('drone_grey', (x, y, -.012), (x, y, .034), .026, n=16); m.tube('silver', (x, y, .034), (x, y, .058), .024, n=16); m.tube('drone_dark', (x, y, -.012), (x + sx * .012, y + sy * .012, -.13), .008, .005, 8); m.tube('drone_green' if sx < 0 else 'drone_red', (x, y, -.018), (x, y, -.012), .014, n=10)
m.box('drone_grey', .12, .17, -.03, .03, -.05, -.025); m.tube('drone_grey', (.165, -.036, -.062), (.165, .036, -.062), .012, n=10); m.box('drone_dark', .14, .195, -.024, .024, -.085, -.042); m.tube('silver', (.195, 0, -.063), (.201, 0, -.063), .02, n=16); m.tube('drone_lens', (.201, 0, -.063), (.203, 0, -.063), .016, n=16); L.save('drone_body', m, 'fly')
m = K.Mesh(); m.tube('silver', (0, 0, 0), (0, 0, .014), .012, .008, 12)
for s in (1, -1):
    rows = [(.012, .008, .3), (.05, .017, .35), (.1, .014, .22), (.145, .006, .12)]; at = lambda r, c, t, e: (s * r, s * e * c, .008 + e * c * t)
    for (r0, c0, t0), (r1, c1, t1) in zip(rows, rows[1:]): q = [at(r0, c0, t0, -1), at(r1, c1, t1, -1), at(r1, c1, t1, 1), at(r0, c0, t0, 1)]; m.quad('drone_blade', *q); m.quad('drone_blade', *q[::-1])
L.save('drone_prop', m, 'fly'); doc.update(arm=ARM, prop_z=.058, materials={k: dict(color=c, roughness=r, metallic=t) for k, (c, r, t) in K.MATERIALS.items() if k.startswith('drone_')}); (OUT / 'fly.json').write_text(json.dumps(doc) + '\n', encoding='utf8')

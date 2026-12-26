"""Make the lawn grass of step 15, as thick and high as in the target pictures. Needs numpy, not Blender. Run it after make_plants.py, which makes a thinner patch:

    python unreal-renderer/campus_v9/make_grass.py          writes plants/grass_patch.glb and its row in plants/plants.json
"""
import json, math, random
from pathlib import Path
import numpy as np
import gltf
OUT = Path(__file__).resolve().parent / 'plants'; rng = random.Random(5); parts = {k: ([], [], [], []) for k in ('blade', 'blade_dry')}
for _ in range(620):             # one square metre, repeated and turned; numbers from look.py
    x, y, a, h, q = rng.uniform(-.53, .53), rng.uniform(-.53, .53), rng.uniform(0, math.tau), rng.uniform(.035, .085), rng.uniform(0, math.tau); c, s, l = math.cos(a) * .005, math.sin(a) * .005, h * rng.uniform(.2, .8)
    v, f, n, uv = parts['blade' if rng.random() < .82 else 'blade_dry']; k = len(v); v += [(x - c, y - s, -.005), (x + c, y + s, -.005), (x + l * math.cos(q), y + l * math.sin(q), h)]; f.append((k, k + 1, k + 2))
    side = rng.choice((-1, 1)); face = np.array((-math.sin(a) * side * .4, math.cos(a) * side * .4, 1)); n += [tuple(face / np.linalg.norm(face))] * 3      # mostly up, a little to the side: blades catch the sun differently, all straight up looked like felt
    tip = rng.uniform(.7, 1.0); uv += [(0, 0), (0, 0), (0, tip)]
row = gltf.write(OUT, 'grass_patch', {k: tuple(np.array(p, float) if i != 1 else np.array(p) for i, p in enumerate(q)) for k, q in parts.items()}, 'grass')
doc = json.loads((OUT / 'plants.json').read_text(encoding='utf8')); doc['meshes']['grass_patch'] = row; (OUT / 'plants.json').write_text(json.dumps(doc, separators=(',', ':')).replace('],[', '],\n[') + '\n', encoding='utf8')

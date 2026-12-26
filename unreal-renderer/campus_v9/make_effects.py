"""Step 11: draw the small pictures the effects need, our own work, no source. Run anywhere with Python, numpy and Pillow:

    python unreal-renderer/campus_v9/make_effects.py

puff      four soft dust clouds          streak    wisps of sand running left to right
leaf      a dry leaf, shape in alpha     blows     where sand blows over the campus: white on roads, paving and desert, black on lawns, water and buildings
"""
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE = Path(__file__).resolve().parent; OUT = HERE / 'effects'; OUT.mkdir(exist_ok=True); RNG = np.random.default_rng(9)
WEST, NORTH, SPAN = -200, 520, 1024           # metres covered by blows.png, 1 pixel a metre


def noise(h, w, cells_y, cells_x, octaves=5):
    """Tiling fractal noise, 0 to 1."""
    total, weight = np.zeros((h, w)), 0
    for o in range(octaves):
        cy, cx = cells_y * 2 ** o, cells_x * 2 ** o; g = RNG.random((cy, cx)); y, x = np.arange(h) * cy / h, np.arange(w) * cx / w; i, j = y.astype(int), x.astype(int); f, e = y - i, x - j; f, e = (f * f * (3 - 2 * f))[:, None], (e * e * (3 - 2 * e))[None]
        a = lambda p, q: g[(i + p) % cy][:, (j + q) % cx]
        total += ((a(0, 0) * (1 - e) + a(0, 1) * e) * (1 - f) + (a(1, 0) * (1 - e) + a(1, 1) * e) * f) * .55 ** o; weight += .55 ** o
    return total / weight


def grey(a, name): Image.fromarray((np.clip(a, 0, 1) * 255).astype('uint8')).save(OUT / name)


def puffs(n=512):
    y, x = np.mgrid[-1:1:n * 1j, -1:1:n * 1j]; tiles = []
    for _ in range(4):
        bend = noise(n, n, 3, 3) - .5; r = np.hypot(x, y) + bend * .75; body = np.clip((.86 - r) / .7, 0, 1) ** 1.25; edge = np.clip((.98 - np.hypot(x, y)) / .25, 0, 1); tiles.append(body * edge * (.35 + 1.1 * noise(n, n, 4, 4, 6)))
    grey(np.block([[tiles[0], tiles[1]], [tiles[2], tiles[3]]]), 'puff.png')


def streak(w=1024, h=256):
    y, x = np.mgrid[-1:1:h * 1j, 0:1:w * 1j]; wisps = np.clip((noise(h, w, 14, 2, 5) - .5) * 4.2, 0, 1); grey(wisps * np.sin(np.pi * x) ** .8 * np.clip(1 - y ** 2, 0, 1) ** 1.5, 'streak.png')


def leaf(n=256):
    y, x = np.mgrid[-1:1:n * 1j, -1:1:n * 1j]; half = .38 * np.sqrt(np.clip(1 - (x / .95) ** 2, 0, 1)) * (1 - .25 * x); inside = np.abs(y - .08 * x * x) < half; vein = np.exp(-(np.abs(y - .08 * x * x) / .025) ** 2) + .4 * np.exp(-((np.mod(x * 6 - np.abs(y) * 5, 1) - .5) / .08) ** 2)
    c = np.array([.60, .47, .24])[None, None] * (.75 + .4 * noise(n, n, 4, 4)[..., None]) + .10 * vein[..., None]; Image.fromarray((np.clip(np.dstack([c, inside]), 0, 1) * 255).astype('uint8'), 'RGBA').save(OUT / 'leaf.png')


def blows():
    v = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); im = Image.new('L', (SPAN, SPAN), 255); d = ImageDraw.Draw(im); at = lambda o: [(p[0] - WEST, NORTH - p[1]) for p in o]
    for kinds, value in ((('grass', 'sport', 'water'), 0), (('asphalt', 'paving'), 255)): [d.polygon(at(g['outline']), fill=value) for g in v['ground'] if g['kind'] in kinds]
    [d.polygon(at(g['outline']), fill=0) for g in v['ground'] if g['kind'] == 'water']; [d.polygon(at(b['outline']), fill=0) for b in v['buildings']]; im.filter(ImageFilter.GaussianBlur(1.2)).save(OUT / 'blows.png')


puffs(); streak(); leaf(); blows(); print('Wrote', sorted(p.name for p in OUT.glob('*.png')))

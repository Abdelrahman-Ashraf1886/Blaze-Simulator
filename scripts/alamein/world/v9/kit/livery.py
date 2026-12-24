"""Bus side pictures, 2048 x 1024: left side on top, right side below. python3 livery.py ARABIC_FONT.ttf

Drawn from scratch after the photo of the academy coach: colours, the gold curve, the door lines and the academy's name.
The 50-year emblem and the QS badge are left out, and the striped bus carries no operator name.
"""
import math, pathlib, sys
from PIL import Image, ImageDraw, ImageFont
W, H, K = 2048, 512, 2                      # drawn at true proportions, then stretched to the texture
AR = 'الأكاديمية العربية للعلوم والتكنولوجيا والنقل البحري'; EN = 'Arab Academy for Science, Technology & Maritime Transport'
WHITE, NAVY, GOLD, LINE = '#eef0ee', '#22386e', '#d4a546', '#b9bdbd'
OUT = pathlib.Path(__file__).parent / 'textures'; LATIN = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'


def side(kind, right, arabic):
    w, h = W * K, round(W * K * 1.6 / 11.95); im = Image.new('RGB', (w, h), WHITE); d = ImageDraw.Draw(im); m = w / 11.95
    # u runs from the front (0) to the back (w). The right side is this layout mirrored before the words go on.
    X = lambda u: u * m; Y = lambda z: h - z * m
    if kind == 'academy':
        edge = [(X(7.35 - .1 * (1.6 - z) - 1.5 * max(0, (.95 - z) / .95) ** 1.8), Y(z)) for z in [1.6 * k / 60 for k in range(61)]]
        d.polygon([*edge, (w, 0), (w, h)], fill=NAVY); d.line(edge, fill=GOLD, width=round(.09 * m))
    if kind == 'striped':
        for k, c in enumerate(('#c8c9c7', '#a23b2c', '#dd6b2a', '#e8a23a')): d.polygon([(0, Y(.32 + .16 * k)), (X(6.2 + .35 * k), Y(.32 + .16 * k)), (X(7.6 + .35 * k), 0), (X(8.0 + .35 * k), 0), (X(6.7 + .35 * k), Y(.2 + .16 * k)), (0, Y(.2 + .16 * k))], fill=c)
        d.rectangle((X(9.9), 0, w, h), fill='#a23b2c')
    dark = kind != 'white'
    d.line([(0, Y(.95)), (w, Y(.95))], fill=LINE, width=3)
    for u in (1.1, 1.75, 3.15, 4.3, 5.45, 6.6, 7.4, 9.3): d.line([(X(u), Y(.95)), (X(u), h)], fill='#14244c' if kind == 'academy' and u > 6.7 else LINE, width=3)
    for u in (3.7, 4.85, 6.0): d.rounded_rectangle((X(u) - 14, Y(.42), X(u) + 34, Y(.34)), 8, fill='#2a2d30')
    x0, x1 = X(9.45), X(11.35); d.rounded_rectangle((x0, Y(.85), x1, Y(.12)), 24, fill='#1a2130' if dark else '#8d9295')
    for k in range(18): d.line([(x0 + 14, Y(.83 - .039 * k)), (x1 - 14, Y(.83 - .039 * k))], fill='#9aa1ab' if dark else '#d8dbdc', width=5)
    if right: im = im.transpose(Image.FLIP_LEFT_RIGHT); d = ImageDraw.Draw(im)
    if kind != 'striped':
        f = ImageFont.truetype(arabic, round(.46 * m)); g = ImageFont.truetype(LATIN, round(.145 * m)); u0, u1 = X(1.75), X(6.85); c = (u0 + u1) / 2; c = w - c if right else c
        for text, font, y, kw in ((AR, f, Y(1.31), dict(direction='rtl', language='ar')), (EN, g, Y(1.05), {})):
            box = d.textbbox((0, 0), text, font=font, anchor='mm', **kw); size = min(1, (u1 - u0) / (box[2] - box[0])); font = font.font_variant(size=int(font.size * size)); d.text((c, y), text, font=font, fill='#5b6068', anchor='mm', **kw)
    return im.resize((W, H), Image.LANCZOS)


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    for kind in ('academy', 'white', 'striped'):
        t = Image.new('RGB', (W, 2 * H)); t.paste(side(kind, False, sys.argv[1]), (0, 0)); t.paste(side(kind, True, sys.argv[1]), (0, H)); t.save(OUT / f'livery_{kind}.jpg', quality=92)

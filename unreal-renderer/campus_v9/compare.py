"""Put the pictures of a step beside their targets (left: Unreal, right: target). Run outside Unreal, needs Pillow:

    python compare.py 09-whole

Writes <view>_compare.jpg next to the pictures in Saved/CampusV9/<name>/ and prints the mean colour of both halves.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageStat
HERE = Path(__file__).resolve().parent; OUT = HERE.parent / 'Saved/CampusV9' / sys.argv[1]
for target in sorted((HERE / 'target').glob('*.jpg')):
    shot = OUT / f'{target.stem}.png'
    if not shot.exists(): print(f'{target.stem}: no picture yet'); continue
    a, b = (Image.open(p).convert('RGB').resize((1280, 720), Image.LANCZOS) for p in (shot, target)); both = Image.new('RGB', (2560, 720)); both.paste(a, (0, 0)); both.paste(b, (1280, 0))
    draw = ImageDraw.Draw(both); [draw.text((x + 12, 10), t, fill='white', stroke_width=2, stroke_fill='black') for x, t in ((0, sys.argv[1]), (1280, 'target'))]
    both.save(OUT / f'{target.stem}_compare.jpg', quality=88); print(target.stem, *([round(v) for v in ImageStat.Stat(i).mean] for i in (a, b)))

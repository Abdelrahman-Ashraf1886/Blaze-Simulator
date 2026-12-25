"""Turn the frames of take_clips.py into one small moving picture per clip (animated WebP), and one still from its middle.

    python unreal-renderer/campus_v9/pack_clips.py 11-effects
"""
import shutil, sys
from pathlib import Path
from PIL import Image
HERE = Path(__file__).resolve().parent; NAME = sys.argv[1]; ONLY = sys.argv[2].split(',') if len(sys.argv) > 2 else None; FROM = HERE.parent / 'Saved/CampusV9' / NAME / 'clips'; TO = HERE / 'progress' / NAME; TO.mkdir(parents=True, exist_ok=True); LEAD = 48
for folder in sorted(p for p in FROM.iterdir() if p.is_dir()):
    label = folder.name.replace('clip_', '')
    if ONLY and label not in ONLY: continue
    frames = sorted(folder.glob('*.jp*g'), key=lambda p: int(p.stem))[LEAD:]
    if not frames: print(label, 'has no frames'); continue
    Image.open(frames[len(frames) // 2]).save(TO / f'{label}.jpg', quality=86); rows = [Image.open(p).convert('RGB').resize((640, 360), Image.LANCZOS) for p in frames[::2]]; rows[0].save(TO / f'{label}.webp', save_all=True, append_images=rows[1:], duration=83, loop=0, quality=62, method=4); print(label, len(frames), 'frames', (TO / f'{label}.webp').stat().st_size // 1024, 'KB')

"""Packs the per-size PNGs into vinci.ico, keeping the hand-tuned 16-32 px drawings. Run after render.mjs."""
import os
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__))
sizes = [16, 24, 32, 48, 64, 128, 256]
im = [Image.open(os.path.join(here, "png", f"app-icon-{s}.png")).convert("RGBA") for s in sizes]
im[-1].save(os.path.join(here, "vinci.ico"), sizes=[(s, s) for s in sizes], append_images=im[:-1])

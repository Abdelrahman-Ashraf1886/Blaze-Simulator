"""Make the packaged fly-around ready for people who do not have Unreal. Run after package_fly.py:

    python unreal-renderer/campus_v9/publish_fly.py [folder made by package_fly.py]

Fills play-campus/ in the repository: the game as compressed parts below GitHub's 100 MB file limit, and their checksums, which "Play Campus.bat" checks before it joins and unpacks them.
Logs, settings and crash reports of this computer are left out. Microsoft's C++ runtime is added from Unreal's own folder for that, because a computer without Unreal may not have it.
"""
import hashlib, sys, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE))
from package_fly import engine
GAME = (Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / 'Saved/FlyGame') / 'Windows'; OUT = HERE.parents[1] / 'play-campus'; PART = 90 * 1024 * 1024
RUNTIME = 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'


def files():
    """(name inside the game folder, source), without what the game wrote while it ran."""
    rows = [(p.relative_to(GAME).as_posix(), p) for p in sorted(GAME.rglob('*')) if p.is_file() and 'Saved' not in p.relative_to(GAME).parts]
    if not any(n == 'CampusFly.exe' for n, _ in rows): raise SystemExit(f'No packaged game in {GAME}. Run package_fly.py first')
    crt = engine() / 'Engine/Binaries/ThirdParty/AppLocalDependencies/Win64/x64/Microsoft.VC.CRT'
    return rows + [(f'Engine/Binaries/Win64/{n}', crt / n) for n in RUNTIME]


def pack(job):
    name, rows = job; whole = OUT / f'{name}.zip'
    with zipfile.ZipFile(whole, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for inside, source in rows: z.write(source, inside, zipfile.ZIP_STORED if source.suffix == '.ucas' else None)      # .ucas is compressed already
    lines, data = [], whole.read_bytes()
    for i in range(0, len(data), PART):
        part = OUT / f'{name}.zip.{i // PART + 1:03}'; part.write_bytes(data[i:i + PART]); lines.append(f'{hashlib.sha256(data[i:i + PART]).hexdigest()} {part.name}')
    whole.unlink(); return lines


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True); [p.unlink() for p in OUT.glob('*.zip*')]; rows = files(); world = [r for r in rows if r[1].suffix == '.ucas']
    with ThreadPoolExecutor(2) as pool: lines = [l for ls in pool.map(pack, [('game', [r for r in rows if r not in world]), ('world', world)]) for l in ls]
    (OUT / 'parts.txt').write_bytes(''.join(f'{l}\r\n' for l in lines).encode()); print(*lines, sep='\n'); print(f'{sum(p.stat().st_size for p in OUT.glob("*.zip.*")) / 1e6:.0f} MB in {len(lines)} parts')

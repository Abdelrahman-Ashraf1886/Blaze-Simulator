"""Download the scans from Poly Haven (CC0, https://polyhaven.com/license) into BLAZE_POLYHAVEN, 2 GB. Every file is checked against the site's MD5.

    python fetch_scans.py
"""
import hashlib, json, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
OUT = Path(os.environ.get('BLAZE_POLYHAVEN', 'D:/BuildTools/polyhaven')).resolve(); HEAD = {'User-Agent': 'asset-fetch/1.0'}
MODELS = dict(pine_tree_01='1k', fir_tree_01='1k', **{n: '2k' for n in ('rock_moss_set_01', 'rock_moss_set_02', 'boulder_01', 'dead_tree_trunk', 'dead_tree_trunk_02', 'tree_stump_01', 'tree_stump_02', 'root_cluster_01', 'dry_branches_medium_01', 'bark_debris_01', 'fern_02', 'grass_medium_01', 'grass_medium_02', 'celandine_01', 'dandelion_01')})
# The glTF files leave these out: transparency, and the third trunk's own bark.
EXTRA = dict(pine_tree_01=('twig_alpha', 'trunk_c_diff', 'trunk_c_nor_gl'), fir_tree_01=('twig_alpha', 'trunk_c_diff', 'trunk_c_nor_gl'), **{n: ('Alpha',) for n in ('fern_02', 'grass_medium_01', 'grass_medium_02', 'celandine_01', 'dandelion_01')})
GROUND = ('forest_ground_04', 'forest_leaves_02', 'brown_mud_leaves_01', 'rocky_trail', 'mossy_rock', 'ganges_river_pebbles', 'rock_face_03')


def get(url):
    if not url.startswith(('https://api.polyhaven.com/', 'https://dl.polyhaven.org/')): raise SystemExit(f'Unexpected address {url}')
    return urllib.request.urlopen(urllib.request.Request(url, headers=HEAD), timeout=120).read()


def one(job):
    path, e = job
    if OUT not in path.resolve().parents: raise SystemExit(f'Unexpected path {path}')
    if path.exists() and hashlib.md5(path.read_bytes()).hexdigest() == e['md5']: return 0
    data = get(e['url'])
    if hashlib.md5(data).hexdigest() != e['md5']: raise SystemExit(f'{path} arrived damaged')
    path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(data); return len(data)


def main():
    jobs = []
    for n, res in MODELS.items():
        f = json.loads(get(f'https://api.polyhaven.com/files/{n}')); e = f['gltf'][res]['gltf']; jobs += [(OUT / n / f'{n}.gltf', e), *((OUT / n / k, q) for k, q in e['include'].items())]; jobs += [(OUT / n / f'textures/{n}_{k.lower()}_{res}.{t}', f[k][res][t]) for k in EXTRA.get(n, ()) for t in ('png' if 'lpha' in k else 'jpg',)]
    for n in GROUND: f = json.loads(get(f'https://api.polyhaven.com/files/{n}')); jobs += [(OUT / n / f'{n}_{k}.jpg', f[k]['2k']['jpg']) for k in ('Diffuse', 'nor_dx', 'Rough')]
    with ThreadPoolExecutor(8) as p: print(f'{sum(p.map(one, jobs)) / 1e6:.0f} MB new, {len(jobs)} files')


if __name__ == '__main__': main()

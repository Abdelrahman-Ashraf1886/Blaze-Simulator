"""Download the CC0 scans the city is built from (polyhaven.com), checked by MD5: python fetch_scans.py. Goes to BLAZE_POLYHAVEN or D:/BuildTools/polyhaven."""
import hashlib, json, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
OUT = Path(os.environ.get('BLAZE_POLYHAVEN', 'D:/BuildTools/polyhaven'))
MODELS = 'modular_urban_apartments_facade modular_factory_facade modular_fire_escape jacaranda_tree street_lamp_01 fire_hydrant metal_trash_can trashbag utility_box_01 utility_box_02 exterior_aircon_unit covered_car rollershutter_door rollershutter_window_01 rollershutter_window_02 rollershutter_window_03 outdoor_table_chair_set_01 planter_box_01 planter_box_02 CoffeeCart_01 standing_chalkboard_01 water_manhole_cover painted_wooden_bench cardboard_box_01 plastic_crate_01 wooden_crate_01'.split()
TEXTURES = 'asphalt_02 concrete_pavement concrete_pavers brick_wall_006 red_brick_03 yellow_brick white_stucco_02 grey_plaster_02 plastered_wall_04 concrete_wall_008 grey_roof_01 gravel_concrete'.split()


def get(url): return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'asset-fetch/1.0'}), timeout=120).read()


def save(job):
    path, entry = job
    if not (path.exists() and hashlib.md5(path.read_bytes()).hexdigest() == entry['md5']):
        data = get(entry['url'])
        if hashlib.md5(data).hexdigest() != entry['md5']: raise RuntimeError(f'{path}: damaged')
        path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(data)
    return entry['size']


def jobs(name):
    d = json.loads(get(f'https://api.polyhaven.com/files/{name}'))
    if name in MODELS:
        res = '1k' if name == 'jacaranda_tree' else '2k'; e = d['gltf'][res]['gltf']; yield OUT / name / f'{name}.gltf', e
        for k, v in e['include'].items():
            path = (OUT / name / k).resolve()
            if not path.is_relative_to((OUT / name).resolve()): raise RuntimeError(f'{name}: path outside its folder')
            yield path, v
        if name == 'jacaranda_tree': yield OUT / name / 'textures/jacaranda_tree_leaves_alpha_1k.png', d['leaves_alpha']['1k']['png']
    else:
        for k in ('Diffuse', 'nor_dx', 'Rough'): yield OUT / name / f'{name}_{k}.jpg', d[k]['2k']['jpg']


if __name__ == '__main__':
    with ThreadPoolExecutor(6) as pool: todo = [j for r in pool.map(lambda n: list(jobs(n)), MODELS + TEXTURES) for j in r]; print(len(todo), 'files', sum(pool.map(save, todo)) // 1000000, 'MB')

"""Export every part and render the contact sheets. blender -b --factory-startup --python-exit-code 1 -P build_kit.py -- OUT_DIR [--no-render]"""
import json, math, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent)); sys.dont_write_bytecode = True
import bpy, scene, kit as K
OUT = pathlib.Path(sys.argv[sys.argv.index('--') + 1]); (OUT / 'parts').mkdir(parents=True, exist_ok=True)
scene.reset(); L = scene.Library()
(OUT / 'kit.json').write_text(json.dumps(K.manifest(L.parts), indent=1) + '\n')
for n in L.parts:                                   # one file for each part, origin at its own pivot
    made = L.place(n); bpy.ops.object.select_all(action='DESELECT'); [o.select_set(True) for o in made.values()]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'parts' / f'{n}.glb'), use_selection=True, export_extras=True, export_image_format='JPEG'); [bpy.data.objects.remove(o) for o in made.values()]
if '--no-render' in sys.argv: sys.exit()
scene.daylight(azimuth=200); bpy.context.scene.cycles.use_denoising = False
me = K.Mesh(); me.quad('paving', (-200, -200, -.005), (200, -200, -.005), (200, 200, -.005), (-200, 200, -.005)); g = bpy.data.objects.new('ground', scene.data('ground', me)); bpy.context.scene.collection.objects.link(g)
x = 0
for n in ('wall_blank', 'wall_dark', 'window_pair', 'louvre_pair', 'window_strip', 'window_ribbon', 'window_balcony', 'curtain_wall', 'ground_glazing', 'entrance'):
    w = L.parts[n].width; row = 0 if x + w < 34 else 1
    if row and not globals().get('second'): second = True; x2 = 0
    if row: L.place(n, (x2 + w / 2, 0, 6.4)); x2 += w + 1
    else: L.place(n, (x + w / 2, 0, 0)); x += w + 1
X = -60
for n, a in (('bus_academy', 0), ('bus_white', 0), ('bus_striped', 0), ('minibus', 0), ('car', 0)): i = ('bus_academy', 'bus_white', 'bus_striped', 'minibus', 'car').index(n); L.place(n, (X, -4.6 * i, 0), math.pi)
L.place('bus_academy', (-60, 40, 0), 0)
for i in range(8):
    m = L.place(f'student_{i + 1}', (60 + i * .95, 0, 0), -math.pi / 2 + .35)
    for k, v in K.pose(i / 8, i not in (2, 6), L.parts[f'student_{i + 1}'].stride).items(): m[k].rotation_euler = (0, v, 0)
for i, n in enumerate(('fan_palm_low', 'fan_palm_tall', 'casuarina', 'shrub', 'planter')): L.place(n, (100 + (0, 3.6, 7.2, 10, 11.8)[i], 0, 0), .4)
for i, n in enumerate(('street_light', 'warning_sign', 'cafe_set', 'steps', 'handrail', 'kerb', 'campus_wall', 'net_panel', 'shade_canopy', 'frame_bay', 'roof_unit')): L.place(n, (118 + (0, 1.8, 4.2, 7.4, 10, 12.4, 16, 21.6, 28.2, 34.6, 39.2)[i], 0, 0), .35 if n in ('cafe_set', 'handrail', 'shade_canopy') else 0)
for i, n in enumerate(('round_tower', 'round_tower_cap')): L.place(n, (164, 0, 4.2 * i))
for i in range(-4, 5): L.place('drum_sector', (174, 7, 0), -math.pi / 2 + i * math.tau / 24, (.6, .6, 1))
R = lambda n, eye, at, lens, size=(1500, 700), s=40: scene.render(scene.camera(n, eye, at, lens), OUT / f'{n}.jpg', size, s)
R('sheet_facades', (15, -40, 7), (16, 0, 5), 38); R('sheet_vehicles', (-72, 19, 7), (-60.5, -7.5, .6), 36); R('sheet_bus', (-68, 53.5, 2.2), (-59.4, 40.5, 1.75), 32)
R('sheet_students', (63.4, -8.5, 1.7), (63.4, 0, .95), 42); R('sheet_plants', (106.5, -15, 2.4), (106, 0, 2.7), 36); R('sheet_street', (131, -17, 4), (131, 0, 2.6), 24); R('sheet_towers', (168, -22, 5), (168, 0, 3.2), 32)

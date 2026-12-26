"""Target look: the kit campus with textured materials, sky, haze, grass and a drone. A Blender preview, not an Unreal picture.

blender -b --factory-startup --python-exit-code 1 -P look.py -- OUT_DIR SHOT WIDTH HEIGHT SAMPLES
"""
import math, pathlib, random, runpy, sys
HERE = pathlib.Path(__file__).parent; a = sys.argv.index('--'); OUT, SHOT, W, H, S = pathlib.Path(sys.argv[a + 1]), sys.argv[a + 2], *map(int, sys.argv[a + 3:a + 6]); sys.argv = sys.argv[:a + 2]
g = runpy.run_path(str(HERE / 'campus_kit.py')); import bpy; from mathutils import Vector
K, L, scene, D, inside = g['K'], g['L'], g['scene'], g['D'], g['inside']; sc = bpy.context.scene; rng = random.Random(3)
SHOTS = {   # time of the traffic, eye, target, lens, drone position
    'garden': (30, (287, 101, 2.6), (243, 146, 7.2), 24, (283.2, 106.1, 3.55)),
    'plaza': (40, (231, 50, 2.4), (190, 60, 6.5), 22, (222, 54, 4.2)),
    'doors': (75.6, (473, 86, 2.6), (440, 109, 6.6), 23, (468.4, 90.7, 4.0)),
    'air': (3.4, (345, 20, 62), (255, 140, 0), 26, (334, 36, 57)),
    'over': (3.4, (165, -105, 60), (285, 100, 0), 24, (171.5, -93, 57.6)),
    'campus': (3.4, (-70, -330, 200), (190, 40, 0), 31, (-62, -318, 195.5)),
}
t, eye, at, lens, drone = SHOTS[SHOT]; g['traffic'](t)


def nodes(name):
    m = bpy.data.materials.get(name)
    if not m: return None
    T = m.node_tree; p = T.nodes['Principled BSDF']; pos = T.nodes.new('ShaderNodeNewGeometry').outputs['Position']; return T, p, pos
def surface(name, scales, strength, bump, dist=.01, tint=(1, 1, 1)):
    """World-space grain at several sizes, used for both colour and relief. No visible tiling."""
    q = nodes(name)
    if not q: return
    T, p, pos = q; N, J = T.nodes, T.links; base = p.inputs['Base Color'].default_value[:]; h = None; c = None
    for s, w in zip(scales, strength):
        n = N.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = s; n.inputs['Detail'].default_value = 5; J.new(pos, n.inputs['Vector']); r = N.new('ShaderNodeMapRange'); r.inputs['From Min'].default_value = .3; r.inputs['From Max'].default_value = .7; r.inputs['To Min'].default_value = 1 - w; r.inputs['To Max'].default_value = 1 + w; J.new(n.outputs['Fac'], r.inputs['Value'])
        if c is None: c = r.outputs[0]
        else: k = N.new('ShaderNodeMath'); k.operation = 'MULTIPLY'; J.new(c, k.inputs[0]); J.new(r.outputs[0], k.inputs[1]); c = k.outputs[0]
        h = n.outputs['Fac']
    v = N.new('ShaderNodeVectorMath'); v.operation = 'SCALE'; v.inputs[0].default_value = [b * x for b, x in zip(base[:3], tint)]; J.new(c, v.inputs['Scale']); J.new(v.outputs[0], p.inputs['Base Color'])
    b = N.new('ShaderNodeBump'); b.inputs['Strength'].default_value = bump; b.inputs['Distance'].default_value = dist; J.new(h, b.inputs['Height']); J.new(b.outputs[0], p.inputs['Normal'])
surface('stucco', (.12, 1.3, 38), (.07, .035, .04), .3, .006); surface('stucco_dark', (.15, 1.5, 38), (.08, .04, .04), .3, .006); surface('concrete', (.2, 1.6, 22), (.14, .1, .07), .4, .01); surface('band', (.3, 20), (.08, .05), .2)
surface('asphalt', (.07, .9, 70), (.14, .1, .3), .5, .006, (.8, .8, .82)); surface('sand', (.03, .35, 9), (.1, .12, .12), .6, .05, (.86, .84, .8)); surface('dirt', (.1, 1.1, 14), (.14, .14, .16), .6, .04); surface('grass', (.12, 1.1, 24), (.2, .22, .35), .7, .05, (.62, .72, .55)); surface('sport', (.2, 30), (.08, .2), .5, .02)
surface('kerb', (1.2, 30), (.1, .08), .3); surface('bark', (3, 25), (.2, .25), .6, .02); surface('mark', (1.5, 30), (.16, .16), .1)
T, p, pos = nodes('paving'); b = T.nodes.new('ShaderNodeTexBrick'); b.inputs['Scale'].default_value = 1; b.inputs['Brick Width'].default_value = .4; b.inputs['Row Height'].default_value = .2; b.inputs['Mortar Size'].default_value = .008; b.inputs['Color1'].default_value = (.40, .345, .285, 1); b.inputs['Color2'].default_value = (.31, .275, .235, 1); b.inputs['Mortar'].default_value = (.13, .115, .1, 1)
r = T.nodes.new('ShaderNodeVectorRotate'); r.rotation_type = 'Z_AXIS'; r.inputs['Angle'].default_value = math.radians(31); T.links.new(pos, r.inputs['Vector']); T.links.new(r.outputs[0], b.inputs['Vector']); T.links.new(b.outputs['Color'], p.inputs['Base Color']); u = T.nodes.new('ShaderNodeBump'); u.invert = True; u.inputs['Strength'].default_value = .5; u.inputs['Distance'].default_value = .01; T.links.new(b.outputs['Fac'], u.inputs['Height']); T.links.new(u.outputs[0], p.inputs['Normal'])
T, p, pos = nodes('water'); n = T.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = 1.7; n.inputs['Detail'].default_value = 4; T.links.new(pos, n.inputs['Vector']); u = T.nodes.new('ShaderNodeBump'); u.inputs['Strength'].default_value = .12; u.inputs['Distance'].default_value = .05; T.links.new(n.outputs['Fac'], u.inputs['Height']); T.links.new(u.outputs[0], p.inputs['Normal']); p.inputs['Base Color'].default_value = (.02, .09, .11, 1); p.inputs['Roughness'].default_value = .03
for name in ('glass', 'glass_bus'):          # each pane leans a hair, so reflections break up as in real windows
    T, p, pos = nodes(name); n = T.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = .5; T.links.new(pos, n.inputs['Vector']); u = T.nodes.new('ShaderNodeBump'); u.inputs['Strength'].default_value = .06; u.inputs['Distance'].default_value = .06; T.links.new(n.outputs['Fac'], u.inputs['Height']); T.links.new(u.outputs[0], p.inputs['Normal']); p.inputs['Roughness'].default_value = .02; p.inputs['Specular IOR Level'].default_value = .9
for name in ('leaf', 'leaf_dark'):           # thin leaves let light through; every plant gets its own shade
    T, p, pos = nodes(name); N, J = T.nodes, T.links; base = p.inputs['Base Color'].default_value[:]; o = N.new('ShaderNodeObjectInfo'); hs = N.new('ShaderNodeHueSaturation'); hs.inputs['Color'].default_value = base; m = N.new('ShaderNodeMapRange'); m.inputs['To Min'].default_value = .7; m.inputs['To Max'].default_value = 1.2; J.new(o.outputs['Random'], m.inputs['Value']); J.new(m.outputs[0], hs.inputs['Value']); hs.inputs['Saturation'].default_value = .85; J.new(hs.outputs[0], p.inputs['Base Color'])
    tr = N.new('ShaderNodeBsdfTranslucent'); J.new(hs.outputs[0], tr.inputs[0]); mx = N.new('ShaderNodeMixShader'); mx.inputs[0].default_value = .3; J.new(p.outputs[0], mx.inputs[1]); J.new(tr.outputs[0], mx.inputs[2]); J.new(mx.outputs[0], N['Material Output'].inputs['Surface'])

# Grass: one 1 m patch, repeated on lawns near the camera.
K.MATERIALS.update(blade=('6f8540', .8, 0), blade_dry=('a39a5c', .9, 0), rotor=('26282b', .5, 0)); m = K.Mesh()
for _ in range(620):
    x, y, a, h = rng.uniform(-.55, .55), rng.uniform(-.55, .55), rng.uniform(0, math.tau), rng.uniform(.035, .085); c, s = math.cos(a) * .0045, math.sin(a) * .0045; q = rng.uniform(0, math.tau); l = h * rng.uniform(.2, .8)
    m.add('blade' if rng.random() < .82 else 'blade_dry', [(x - c, y - s, 0), (x + c, y + s, 0), (x + l * math.cos(q), y + l * math.sin(q), h)], [(0, 1, 2)])
patch = scene.data('grass-patch', m); view = Vector(at) - Vector(eye); view.z = 0; view.normalize(); lawns = [q for q in D['ground'] if q['kind'] == 'grass']; other = [q['outline'] for q in D['ground'] if q['kind'] in ('paving', 'water', 'asphalt')]; count = 0; reach = 0 if SHOT in ('air', 'over', 'campus') else 30
for i in range(-reach, reach):
    for j in range(-reach, reach):
        x, y = eye[0] + i, eye[1] + j; d = Vector((i, j, 0))
        if 1 < d.length < reach and (d.dot(view) > .5 * d.length or d.length < 4) and any(inside((x, y), q['outline']) for q in lawns) and not any(inside((x, y), o) for o in other): ob = bpy.data.objects.new('grass', patch); ob.location = (x, y, .085); ob.rotation_euler = (0, 0, rng.choice((0, 1, 2, 3)) * math.pi / 2); sc.collection.objects.link(ob); count += 1
print('GRASS PATCHES', count)

# A quadcopter, because this world is for UAVs.
m = K.Mesh(); m.box('frame', -.1, .1, -.055, .055, -.03, .035); m.box('orange', -.07, .07, -.04, .04, .035, .06); m.blob('dark', (.11, 0, -.03), (.03, .03, .03), 10, 6)
for sx in (-1, 1):
    for sy in (-1, 1):
        e = (sx * .19, sy * .19, .01); m.tube('frame', (sx * .06, sy * .04, 0), e, .012, .01, 6); m.tube('metal', (*e[:2], 0), (*e[:2], .045), .02, n=10); m.tube('frame', (*e[:2], -.09), (*e[:2], 0), .006, n=5)
        for k in range(2): a = rng.uniform(0, 3) + k * math.pi; m.add('rotor', [(e[0], e[1], .05), (e[0] + .125 * math.cos(a - .09), e[1] + .125 * math.sin(a - .09), .052), (e[0] + .125 * math.cos(a + .09), e[1] + .125 * math.sin(a + .09), .056)], [(0, 1, 2), (2, 1, 0)])
q = bpy.data.objects.new('drone', scene.data('drone', m)); q.location = drone; q.rotation_euler = (.05, .1, math.atan2(at[1] - eye[1], at[0] - eye[0]) + .5); q.scale = [1.5] * 3; sc.collection.objects.link(q)

m = K.Mesh(); m.quad('sand', (-30000, -30000, -.6), (30000, -30000, -.6), (30000, 30000, -.6), (-30000, 30000, -.6)); sc.collection.objects.link(bpy.data.objects.new('horizon', scene.data('horizon', m)))

# Physical sky with its own sun, late afternoon, and distance haze.
bpy.data.objects.remove(bpy.data.objects['Sun']); w = sc.world.node_tree; sky = w.nodes.new('ShaderNodeTexSky'); sky.sky_type = 'NISHITA'; AZ = {'garden': 118, 'plaza': 128, 'doors': 118, 'air': 128, 'over': 150, 'campus': 150}[SHOT]; sky.sun_elevation = math.radians(30); sky.sun_rotation = math.radians(AZ); sky.sun_size = math.radians(.7); sky.dust_density = 1.6; sky.air_density = 1.1; sky.ozone_density = 1.4
# The sky model turns dark at the horizon, so directions close to it reuse the sky a little higher up.
tc = w.nodes.new('ShaderNodeTexCoord'); sp = w.nodes.new('ShaderNodeSeparateXYZ'); mz = w.nodes.new('ShaderNodeMath'); mz.operation = 'MAXIMUM'; mz.inputs[1].default_value = .07; cb = w.nodes.new('ShaderNodeCombineXYZ'); w.links.new(tc.outputs['Generated'], sp.inputs[0]); w.links.new(sp.outputs[2], mz.inputs[0]); w.links.new(sp.outputs[0], cb.inputs[0]); w.links.new(sp.outputs[1], cb.inputs[1]); w.links.new(mz.outputs[0], cb.inputs[2]); w.links.new(cb.outputs[0], sky.inputs[0])
bg = w.nodes['Background']; w.links.new(sky.outputs[0], bg.inputs[0]); bg.inputs[1].default_value = .072
vl = sc.view_layers[0]; vl.use_pass_mist = True; sc.world.mist_settings.start = 60; sc.world.mist_settings.depth = 1500; sc.world.mist_settings.falloff = 'LINEAR'; sc.use_nodes = True; T = sc.node_tree; rl = T.nodes['Render Layers']; mx = T.nodes.new('CompositorNodeMixRGB'); k = T.nodes.new('CompositorNodeMath'); k.operation = 'MULTIPLY'; k.inputs[1].default_value = .2; k.use_clamp = True
T.links.new(rl.outputs['Mist'], k.inputs[0])
mx.inputs[2].default_value = (.62, .68, .74, 1); T.links.new(k.outputs[0], mx.inputs[0]); T.links.new(rl.outputs['Image'], mx.inputs[1]); T.links.new(mx.outputs[0], T.nodes['Composite'].inputs['Image'])
vl.cycles.denoising_store_passes = False; cam = scene.camera('look', eye, at, lens); cam.data.clip_end = 60000; scene.render(cam, OUT / f'look_{SHOT}.png', (W, H), S)

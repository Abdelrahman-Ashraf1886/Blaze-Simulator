"""Blender side of the kit: materials, objects, sun and cameras. Shared by build_kit.py and campus_kit.py."""
import bpy, math, pathlib
from mathutils import Vector
import kit as K
HERE = pathlib.Path(__file__).parent


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(n):
    m = bpy.data.materials.get(n)
    if m: return m
    c, r, metal = K.MATERIALS[n]; lin = [(v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4) for v in (int(c[i:i + 2], 16) / 255 for i in (0, 2, 4))]
    m = bpy.data.materials.new(n); m.use_nodes = True; p = m.node_tree.nodes['Principled BSDF']; p.inputs['Base Color'].default_value = (*lin, 1); p.inputs['Roughness'].default_value = r; p.inputs['Metallic'].default_value = metal
    if n.startswith('livery_'):
        t = m.node_tree.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(str(HERE / 'textures' / f'{n}.jpg'), check_existing=True); m.node_tree.links.new(t.outputs[0], p.inputs['Base Color'])
    return m


def data(name, mesh):
    """Mesh data. Faces without their own picture get a flat 1 m projection, ready for tiling textures."""
    me = bpy.data.meshes.new(name); me.from_pydata(mesh.v, [], mesh.f); names = list(dict.fromkeys(mesh.m)); [me.materials.append(material(n)) for n in names]
    me.polygons.foreach_set('material_index', [names.index(n) for n in mesh.m]); me.polygons.foreach_set('use_smooth', mesh.smooth); me.update(); uv = me.uv_layers.new(name='UVMap').data
    for f, own in zip(me.polygons, mesh.uv):
        a = max(range(3), key=lambda i: abs(f.normal[i])); u, v = ((1, 2), (0, 2), (0, 1))[a]
        for k, l in enumerate(f.loop_indices): co = me.vertices[me.loops[l].vertex_index].co; uv[l].uv = own[k] if own else (co[u], co[v])
    if any(mesh.smooth):
        if hasattr(me, 'use_auto_smooth'): me.use_auto_smooth = True; me.auto_smooth_angle = math.radians(50)
        else: me.set_sharp_from_angle(angle=math.radians(50))      # Blender 4.1 and later
    return me


class Library:
    """One set of mesh data per part, shared by every copy."""
    def __init__(self): self.parts = K.kit(); self.meshes = {}
    def place(self, name, loc=(0, 0, 0), yaw=0, scale=(1, 1, 1), coll=None, label=None):
        p = self.parts[name]; made = {}
        for k, (o, parent, m) in p.meshes.items():
            key = (name, k)
            if key not in self.meshes: self.meshes[key] = data(name if k == 'body' else f'{name}.{k}', m)
            ob = bpy.data.objects.new((label or name) if k == 'body' else f'{label or name}.{k}', self.meshes[key]); (coll or bpy.context.scene.collection).objects.link(ob); made[k] = ob
            if k == 'body': ob.location = loc; ob.rotation_euler = (0, 0, yaw); ob.scale = scale; ob['label'] = p.label
            else: ob.parent = made[parent]; ob.location = o
        return made


def daylight(strength=3.6, sky=.55, elevation=48, azimuth=205):
    """Late-morning sun. Azimuth is the compass bearing the light comes from, with +y as north."""
    sc = bpy.context.scene; w = bpy.data.worlds.new('sky'); sc.world = w; w.use_nodes = True; n, l = w.node_tree.nodes, w.node_tree.links; bg = n['Background']; bg.inputs[1].default_value = sky
    t = n.new('ShaderNodeTexCoord'); s = n.new('ShaderNodeSeparateXYZ'); r = n.new('ShaderNodeValToRGB'); l.new(t.outputs['Generated'], s.inputs[0]); l.new(s.outputs[2], r.inputs[0]); l.new(r.outputs[0], bg.inputs[0])
    e = r.color_ramp.elements; e[0].position = 0; e[0].color = (.72, .8, .88, 1); e[1].position = .6; e[1].color = (.16, .34, .72, 1)
    su = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN')); su.data.energy = strength; su.data.angle = .012; su.data.color = (1, .95, .87); sc.collection.objects.link(su)
    a, h = math.radians(azimuth), math.radians(elevation); d = Vector((math.sin(a) * math.cos(h), math.cos(a) * math.cos(h), math.sin(h))); su.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()


def camera(name, eye, at, lens=35, ortho=None):
    c = bpy.data.objects.new(name, bpy.data.cameras.new(name)); c.location = eye; c.data.clip_end = 5000; c.rotation_euler = (Vector(at) - Vector(eye)).to_track_quat('-Z', 'Y').to_euler()
    if ortho: c.data.type = 'ORTHO'; c.data.ortho_scale = ortho
    else: c.data.lens = lens
    bpy.context.scene.collection.objects.link(c); return c


def render(cam, path, size=(1500, 900), samples=32):
    sc = bpy.context.scene; sc.render.engine = 'CYCLES'; sc.cycles.samples = samples; sc.cycles.use_denoising = False; sc.cycles.max_bounces = 4; sc.cycles.caustics_reflective = sc.cycles.caustics_refractive = False; sc.cycles.sample_clamp_indirect = 2
    sc.view_settings.view_transform = 'Filmic'; sc.view_settings.look = 'Medium High Contrast'; sc.view_settings.exposure = .25; sc.render.image_settings.file_format = 'PNG' if str(path).endswith('.png') else 'JPEG'; sc.render.image_settings.quality = 92
    sc.render.resolution_x, sc.render.resolution_y = size; sc.camera = cam; sc.render.filepath = str(path); bpy.ops.render.render(write_still=True)

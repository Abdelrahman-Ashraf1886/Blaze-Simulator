"""Deterministic linear colour and tangent-space normals, one UV tile per metre."""

import hashlib
import bpy
import numpy as np

from campus_mesh import RECIPES


def maps(name, colour, n=512):
    rng = np.random.default_rng(sum(map(ord, name)))
    amount, slope = RECIPES[name]
    y, x = np.indices((n, n))

    def noise(k, m):
        # Circular bilinear interpolation keeps the edge derivatives continuous.
        v = rng.normal(size=(m, k))
        ix, iy = x * k // n, y * m // n
        u, w = x * k / n - ix, y * m / n - iy
        return sum(
            v[(iy + j) % m, (ix + i) % k] * (u if i else 1 - u) * (w if j else 1 - w)
            for i in (0, 1)
            for j in (0, 1)
        )

    coarse = noise(5, 5)
    fine = rng.normal(size=(n, n))
    detail = 0.75 * fine + 0.49 * noise(77, 92) + 0.37 * coarse
    if name.startswith("oak"):
        detail = 0.86 * noise(91, 3) + 0.42 * fine + 0.31 * noise(13, 2)
    elif name in ("pavers", "brick"):
        detail -= 2.9 * ((y % 64 < 2) | ((x + (y // 64 % 2) * 64) % 128 < 2))
    elif name in ("lawn", "grass", "turf"):
        detail += 0.54 * noise(220, 50)
    level = np.clip(1 + amount * detail, 0.24, 1.83)
    colour_map = np.clip(level[:, :, None] * np.asarray(colour), 0, 1)
    normal = np.stack(
        [slope * (np.roll(detail, 1, axis) - np.roll(detail, -1, axis)) for axis in (1, 0)]
        + [np.ones_like(x)],
        axis=2,
    )
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    return colour_map, normal * 0.5 + 0.5


def textures(name, mat, props, out):
    if name not in RECIPES:
        return
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    shader = nodes.get("Principled BSDF")
    for channel, array in zip(("Color", "Normal"), maps(name, props["linear"])):
        key = name + "_" + channel
        image = bpy.data.images.new(key, width=array.shape[1], height=array.shape[0], float_buffer=True)
        if channel == "Normal":
            image.colorspace_settings.name = "Non-Color"
        rgba = np.concatenate([array, np.ones((*array.shape[:2], 1))], axis=2)
        image.pixels.foreach_set(rgba.astype(np.float32).ravel())
        image.filepath_raw = str(out / (key + ".png"))
        image.file_format = "PNG"
        image.save()
        props[channel] = hashlib.sha256((out / (key + ".png")).read_bytes()).hexdigest()
        # Pack the actual 8-bit file used by Unreal, including its colour space.
        bpy.data.images.remove(image)
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(out / (key + ".png")))
        if channel == "Normal":
            tex.image.colorspace_settings.name = "Non-Color"
            normal = nodes.new("ShaderNodeNormalMap")
            links.new(tex.outputs[0], normal.inputs["Color"])
            links.new(normal.outputs[0], shader.inputs["Normal"])
        else:
            links.new(tex.outputs[0], shader.inputs["Base Color"])
        tex.image.pack()

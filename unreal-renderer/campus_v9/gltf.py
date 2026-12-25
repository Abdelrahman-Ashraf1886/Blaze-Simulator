"""Write one mesh as a GLB file. Shared by make_ground.py and make_buildings.py."""
import json, struct
import numpy as np


def write(folder, name, parts, label):
    """parts: material -> (places, faces, normals, uv). Blaze metres in, glTF axes out. Returns the row for the list of meshes."""
    blob = b''; views, access, prims = [], [], []
    def put(a, kind, target, **more):
        nonlocal blob; views.append(dict(buffer=0, byteOffset=len(blob), byteLength=a.nbytes, target=target)); access.append(dict(bufferView=len(views) - 1, componentType={'f': 5126, 'u': 5125}[a.dtype.kind], count=len(a) if kind != 'SCALAR' else a.size, type=kind, **more)); blob += a.tobytes(); blob += b'\0' * (-len(blob) % 4); return len(access) - 1
    turn = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype('<f4'); every = np.concatenate([p[0] for p in parts.values()])
    for i, (v, f, n, uv) in enumerate(parts.values()): g = turn(v); prims.append(dict(attributes=dict(POSITION=put(g, 'VEC3', 34962, min=g.min(0).tolist(), max=g.max(0).tolist()), NORMAL=put(turn(n), 'VEC3', 34962), TEXCOORD_0=put(uv.astype('<f4'), 'VEC2', 34962)), indices=put(np.asarray(f, '<u4').ravel(), 'SCALAR', 34963), material=i))
    head = json.dumps(dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0, name=name)], meshes=[dict(name=name, primitives=prims)], materials=[dict(name=k) for k in parts], buffers=[dict(byteLength=len(blob))], bufferViews=views, accessors=access)).encode(); head += b' ' * (-len(head) % 4)
    (folder / f'{name}.glb').write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(blob)) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(blob), b'BIN\0') + blob)
    row = dict(label=label, triangles=int(sum(len(p[1]) for p in parts.values())), min=[round(float(q), 4) for q in every.min(0)], max=[round(float(q), 4) for q in every.max(0)]); print(name, row); return row

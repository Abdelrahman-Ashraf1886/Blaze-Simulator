"""Read Poly Haven's scanned models, and find the repeated twigs in its trees. Blaze metres: x east, y north, z up."""
import json, os
from pathlib import Path
import numpy as np
SCANS = Path(os.environ.get('BLAZE_POLYHAVEN', 'D:/BuildTools/polyhaven'))


def read(name):
    """object name -> [(material, places, normals, uv, faces)]"""
    g = SCANS / name / f'{name}.gltf'; d = json.loads(g.read_text(encoding='utf8')); data = [np.memmap(g.parent / b['uri'], np.uint8, 'r') for b in d['buffers']]; out = {}
    def values(i):
        a = d['accessors'][i]; v = d['bufferViews'][a['bufferView']]; t = {5126: '<f4', 5125: '<u4', 5123: '<u2', 5121: 'u1'}[a['componentType']]; k = dict(SCALAR=1, VEC2=2, VEC3=3, VEC4=4)[a['type']]
        if 'byteStride' in v: raise RuntimeError(f'{name}: interleaved data')
        return np.frombuffer(data[v['buffer']], t, a['count'] * k, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, k)
    up = lambda v: np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)
    for n in d['nodes']:
        if 'mesh' not in n: continue
        s = np.array(n.get('scale', (1, 1, 1)))[[0, 2, 1]]; assert 'rotation' not in n
        out[n['name'].removesuffix('_LOD0')] = [(d['materials'][p['material']]['name'], up(values(p['attributes']['POSITION'])) * s, up(values(p['attributes']['NORMAL'])), values(p['attributes']['TEXCOORD_0']) if 'TEXCOORD_0' in p['attributes'] else np.zeros((d['accessors'][p['attributes']['POSITION']]['count'], 2), '<f4'), values(p['indices']).reshape(-1, 3)) for p in d['meshes'][n['mesh']]['primitives']]
    return out


def rigid(a, b):
    """Turn, size and place that carry points a onto b, and the largest miss in metres."""
    p, q = a.mean(0), b.mean(0); A, B = a - p, b - q; u, s, w = np.linalg.svd(B.T @ A); f = np.diag([1, 1, np.sign(np.linalg.det(u @ w))]); R = u @ f @ w; k = np.trace(np.diag(s) @ f) / (A ** 2).sum(); return R, k, q - k * R @ p, np.linalg.norm(k * A @ R.T - B, axis=1).max()


def pieces(count, f):
    """Loose parts, as ranges of vertices: a cut wherever no face reaches across."""
    f = f.astype(np.int64); d = np.zeros(count + 1, np.int64); np.add.at(d, f.min(1) + 1, 1); np.add.at(d, f.max(1) + 1, -1); return np.r_[np.flatnonzero(np.cumsum(d)[:count] == 0), count]


def twigs(v, uv, f):
    """Every twig is one of a few stems, copied with needles on it. -> [dict(kind's own vertices, transforms)], needles included.
    The scan repeats blocks of several stems; parts of a block that move together from copy to copy are one stem."""
    v = np.asarray(v, float); key = (np.round(uv[:, 0] * 65535).astype(np.int64) << 17) | np.round(uv[:, 1] * 65535).astype(np.int64); _, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
    c = np.unique(cnt); g = int(np.argmax(c[1:] / c[:-1])); needle = cnt[inv] > c[g]; cut = pieces(len(v), f); owner = np.searchsorted(cut, np.arange(len(v)), 'right') - 1; part_needle = np.add.reduceat(needle, cut[:-1]) * 2 > np.diff(cut); needle = part_needle[owner]
    stem = np.flatnonzero(~needle); k, sv, so = key[stem], v[stem], owner[stem]; kinds, at = [], 0
    while at < len(k):
        P = next((int(q) for q in np.flatnonzero(k[at:] == k[at])[1:4000] if 2 * q <= len(k) - at and np.array_equal(k[at:at + q], k[at + q:at + 2 * q])), 0)
        if not P: break
        n = 1
        while np.array_equal(k[at:at + P], k[at + n * P:at + (n + 1) * P]): n += 1
        tail = len(k) - at - n * P; tail = int(np.argmin(np.r_[k[at:at + min(P, tail)] == k[at + n * P:at + n * P + min(P, tail)], False])); A, B, C = (sv[at + i * P:at + (i + 1) * P] for i in (0, 1, min(2, n - 1))); part = so[at:at + P]; free = np.ones(P, bool)
        while free.any():
            ids, size = np.unique(part[free], return_counts=True); seed = part == ids[size.argmax()]
            if size.max() < 12: break
            hit = free.copy()
            for X in (B, C): R, s, t, _ = rigid(A[seed], X[seed]); hit &= np.linalg.norm(s * A @ R.T + t - X, axis=1) < .006
            keep = hit & np.isin(part, [i for i in ids if hit[part == i].all()]) | seed; w = np.flatnonzero(keep); free &= ~keep; count = n + (w[-1] < tail); fits = [rigid(A[w], sv[at + i * P + w]) for i in range(count)]; kinds.append(dict(stem=stem[at + w], fits=[q[:3] for q in fits], miss=max(q[3] for q in fits)))
        at += n * P + tail
    # Needles of the first copy: those nearer to its stem than to any other.
    mid = np.stack([np.add.reduceat(v[:, i], cut[:-1]) for i in range(3)], 1) / np.diff(cut)[:, None]; ni = np.flatnonzero(part_needle)
    for q in kinds:
        own = v[q['stem']]; lo, hi = own.min(0) - .06, own.max(0) + .06; near = ni[((mid[ni] > lo) & (mid[ni] < hi)).all(1)]; other = sv[((sv > lo) & (sv < hi)).all(1) & ~np.isin(stem, q['stem'])]
        far = lambda p, s: np.concatenate([((p[i:i + 400, None] - s[None]) ** 2).sum(2).min(1) for i in range(0, len(p), 400)]) if len(s) and len(p) else np.full(len(p), 9.)
        d = far(mid[near], own); near = near[(d < .06 ** 2) & (d <= far(mid[near], other[::3]))]; q['part'] = np.r_[np.unique(owner[q['stem']]), near]; q['needles'] = len(near); q['faces'] = np.flatnonzero(np.isin(owner[f[:, 0]], q['part'])); q['size'] = np.ptp(own, axis=0)
    return kinds, len(ni), len(k) - at


if __name__ == '__main__':
    import sys
    for tree, parts in read(sys.argv[1]).items():
        for mat, v, n, uv, f in parts:
            if 'twig' not in mat: continue
            kinds, needles, rest = twigs(v, uv, f); print(tree, sum(len(q['fits']) for q in kinds), 'twigs,', needles, 'needles,', sum(len(q['fits']) * q['needles'] for q in kinds), 'explained, stem vertices left', rest)
            for q in kinds: print('   ', len(q['stem']), 'x', len(q['fits']), 'miss %.1f mm' % (q['miss'] * 1000), 'needles', q['needles'], 'size', np.round(q['size'], 2))

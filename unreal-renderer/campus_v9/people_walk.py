"""The walk and the quiet stand of the students, for any skeleton with the bones of the MPFB "game_engine" rig. Used in Blender by make_people.py and make_walk.py.

The feet come first. Seen from the ground, a planted foot rolls over its heel, stands flat, and rolls over the ball and the tip of the toes, and none of these
three points moves. Seen from the body it goes back at one speed: STRIDE metres in one cycle. The legs are then solved to reach the feet. So the pose
belongs to a distance walked, not to a time, and whoever plays the clip has to set it from the distance.

The body looks along -Y, and a positive turn about X swings a hanging limb backwards. Lengths are metres of a person of 1.75 m.
"""
import math
import bpy
from mathutils import Matrix, Quaternion, Vector
FPS, WALK, IDLE = 30, 32, 120       # frames in one step cycle and in one idle loop
STRIDE = 1.4                        # two steps of a person of 1.75 m
STANCE, FLAT, RISE, TIP = .60, .10, .34, .52    # parts of the cycle: foot on the ground until, flat from, heel up from, toes up from
STRIKE, PUSH, TOES, OUT = 18, 56, 24, 6         # degrees: toes up when the heel lands, heel and toes up when the foot leaves, feet turned out
APART = .085                        # ankle from the middle, metres
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)); deg = lambda axis, angle: Quaternion(axis, math.radians(angle))


class Rig:
    """unit: metres in one unit of the scene."""
    def __init__(self, rig, unit):
        self.o = rig; self.unit = unit; W = rig.matrix_world; self.rest = {b.name: (W @ b.matrix_local).to_quaternion() for b in rig.data.bones}; self.at = {b.name: W @ b.head_local * unit for b in rig.data.bones}; self.back = W.to_3x3().inverted()
        for b in rig.pose.bones: b.rotation_mode = 'QUATERNION'
        self.down = {}; self.curl = {s: self.finger_axis(s) for s in 'lr'}
        for s in 'lr':        # bring the arms from the modelling pose to the sides
            a, e, h = (self.at[f'{k}_{s}'] for k in ('upperarm', 'lowerarm', 'hand')); out = 1 if a.x > 0 else -1
            q = (e - a).normalized().rotation_difference(Vector((out * .13, .02, -1)).normalized()); self.down[s] = q; self.down['e' + s] = (q @ (h - e)).normalized().rotation_difference(Vector((out * .05, -.02, -1)).normalized())

    def turn(self, bone, q, frame):
        """q is a turn in world axes, seen from the resting pose of the bone's parent."""
        r = self.rest[bone]; p = self.o.pose.bones[bone]; q = r.inverted() @ q @ r
        if q.dot(p.rotation_quaternion) < 0: q.negate()          # the short way from key to key
        p.rotation_quaternion = q; p.keyframe_insert('rotation_quaternion', frame=frame, group=bone)

    def finger_axis(self, s):
        """Axis that closes the fingers, in resting world axes: across the palm."""
        p = lambda b: self.at[f'{b}_{s}']; across = (p('pinky_01') - p('index_01')).normalized(); along = (p('middle_01') - p('hand')).normalized()
        return across * (1 if (Quaternion(across, .3) @ along - along).dot(Vector((-1 if p('hand').x > 0 else 1, 0, -.6))) > 0 else -1)


def ease(t): t = max(0, min(1, t)); return t * t * (3 - 2 * t)


def bridge(a, da, b, db, t):
    """From a to b with the slopes da and db at the ends (per 1 of t)."""
    return a * (2 * t**3 - 3 * t**2 + 1) + da * (t**3 - 2 * t**2 + t) + b * (3 * t**2 - 2 * t**3) + db * (t**3 - t**2)


def shoes(mesh, rig):
    """The vertices of both shoes with their resting place in metres."""
    use = {i for i, m in enumerate(mesh.data.materials) if m.name.startswith('shoes')}; found = {v for p in mesh.data.polygons if p.material_index in use for v in p.vertices}
    if not found: raise RuntimeError(f'{mesh.name}: no shoes')
    out = {'l': [], 'r': []}
    for i in sorted(found): p = mesh.matrix_world @ mesh.data.vertices[i].co * rig.unit; out['l' if p.x > 0 else 'r'].append((i, p))
    return out


def fit_shoes(mesh, rig):
    """A shoe goes with the foot, bends at the toes and meets the calf above the ankle. MakeHuman ties the heel mostly to the calf, so it swims on a foot that stands still."""
    for s, points in shoes(mesh, rig).items():
        names = [f'{b}_{s}' for b in ('calf', 'foot', 'ball')]; ankle, joint = rig.at[names[1]].z, rig.at[names[2]].y
        for i, p in points:
            up, toe = ease((p.z - ankle - .02) / .06), ease((joint + .02 - p.y) / .04)
            for g in list(mesh.data.vertices[i].groups): mesh.vertex_groups[g.group].remove([i])
            for name, w in zip(names, (up, (1 - up) * (1 - toe), (1 - up) * toe)):
                if w > 0: mesh.vertex_groups[name].add([i], w, 'REPLACE')


def soles(mesh, rig):
    """Of each shoe in the resting pose, in metres: the lower back edge of the heel (y, z), the tip where the toes leave the ground (y), and the lower points as (y, z, share of the toe bone)."""
    out = {}
    for s, points in shoes(mesh, rig).items():
        joint = rig.at[f'ball_{s}'].y; heel = [p for _, p in points if p.y > joint + .09]; low = min(p.z for p in heel); toe = min(p.y for _, p in points if p.z < .006)
        out[s] = (max(p.y for p in heel if p.z < low + .006), low), toe + .005, [(p.y, p.z, ease((joint + .02 - p.y) / .04)) for _, p in points if p.z < .06]
    return out


class Foot:
    """One foot over the cycle, from heel strike to heel strike, on the ground: the flat foot has its toes where they rest."""
    def __init__(self, rig, s, heel, toe, low):
        self.side = 1 if s == 'l' else -1; self.ankle = rig.at[f'foot_{s}']; self.yaw = deg(Z, OUT * self.side); a = self.ankle; b = rig.at[f'ball_{s}']
        self.heel, self.ball, self.toe = (Vector((0, y - a.y, z - a.z)) for y, z in (heel, (b.y, b.z), (toe, 0)))      # seen from the ankle
        self.level = -math.degrees(math.atan2(heel[1], heel[0] - b.y))          # some skeletons rest with the heel in the air
        self.low = [(Vector((0, y - a.y, z - a.z)), w) for y, z, w in low]; self.lift = .025; self.known = {}; swing = [STANCE + (1 - STANCE) * n / 60 for n in range(12, 50, 2)]
        while any(self.clear(p) < .014 * min(1, (p - STANCE) / .12, (1 - p) / .12) ** 2 for p in swing):       # each shoe has its own shape: lift it just enough
            self.lift += .002
            if self.lift > .15: raise RuntimeError(f'The swinging foot cannot clear the ground: {[(round(p, 2), round(self.clear(p), 3)) for p in swing if self.clear(p) < 0]}')

    def clear(self, p):
        """Height of the lowest point of the sole, as the shoe is drawn."""
        v, a, b = self.path(p); foot, toes = deg(X, a).to_matrix(), deg(X, b).to_matrix(); ball = foot @ self.ball; return self.ankle.z + v.z + min((foot @ q).z * (1 - w) + (ball + toes @ (q - self.ball)).z * w for q, w in self.low)

    def planted(self, p):
        """Ankle, foot turn and toe turn in degrees (toes down is positive) while it is on the ground."""
        flat = self.ball - deg(X, self.level) @ self.ball
        if p < FLAT: b = -STRIKE * (1 - p / FLAT) ** 2; a = self.level + b; return flat + deg(X, self.level) @ self.heel - deg(X, a) @ self.heel, a, b
        a = self.level + PUSH * ease((p - RISE) / (STANCE - RISE) * .82) / ease(.82); b = TOES * max(0, (p - TIP) / (STANCE - TIP)) ** 2
        ball = self.toe + deg(X, b) @ (self.ball - self.toe); return ball - deg(X, a) @ self.ball, a, b

    def at(self, p):
        """The same for the whole cycle, never under the ground: the round tip of the shoe lifts the foot as it rolls."""
        p = round(p, 6)
        if p not in self.known: v, a, b = self.path(p); v.z += max(0, -self.clear(p)); self.known[p] = self.yaw @ v, a, b
        v, a, b = self.known[p]; return v.copy(), a, b

    def path(self, p):
        """The next heel strike is one stride further along -Y."""
        if p <= STANCE: v, a, b = self.planted(p)
        else:
            e, w = 1e-4, 1 - STANCE; t = (p - STANCE) / w; go = Vector((0, -STRIDE, 0)); (v0, a0, b0), (v1, a1, b1) = self.planted(STANCE - e), self.planted(STANCE); (u0, c0, d0), (u1, c1, d1) = self.planted(0), self.planted(e); slope = lambda m, n: (n - m) * (w / e)
            v = bridge(v1, slope(v0, v1), u0 + go, slope(u0, u1), t); v.z += self.lift * math.sin(math.pi * t ** .8) ** 2; half = .42      # toes clear the ground
            def turn(x0, x1, y0, y1, mid): return bridge(x1, slope(x0, x1) * half, mid, -40 * half, t / half) if t < half else bridge(mid, -40 * (1 - half), y0, slope(y0, y1) * (1 - half), (t - half) / (1 - half))
            a, b = turn(a0, a1, c0, c1, self.level + 2), turn(b0, b1, d0, d1, 2)
        return v, a, b


def legs(rig, feet, pelvis, p, shift):
    """Hip place without height, ankle and turns of both legs at a moment of the cycle."""
    out = {}
    for s in 'lr':
        f = feet[s]; q = (p + (0 if s == 'l' else .5)) % 1; v, a, b = f.at(q); ankle = Vector((APART * f.side, f.ankle.y + shift + STRIDE * q, f.ankle.z)) + v; out[s] = rig.at['pelvis'] + pelvis @ (rig.at[f'thigh_{s}'] - rig.at['pelvis']), ankle, a, b
    return out


def bend(rig, s, hip, ankle, yaw):
    """Turns of thigh and calf in world axes that bring the ankle to its place, with the knee forward."""
    H, K, A = (rig.at[f'{b}_{s}'] for b in ('thigh', 'calf', 'foot')); up, low = (K - H).length, (A - K).length; go = ankle - hip; d = go.length
    if d > (up + low) * .9995: raise RuntimeError(f'Foot out of reach by {d - up - low:.3f} m')
    along = go / d; ahead = yaw @ -Y; ahead = (ahead - along * ahead.dot(along)).normalized(); c = (up * up + d * d - low * low) / (2 * up * d); knee = hip + along * (up * c) + ahead * (up * math.sqrt(max(0, 1 - c * c))); axis = along.cross(ahead); axis *= 1 if axis.x > 0 else -1
    def frame(x, y): x = (x - y * x.dot(y)).normalized(); return Matrix((x, y, x.cross(y))).transposed()
    return [(frame(axis, new.normalized()) @ frame(X, old.normalized()).transposed()).to_quaternion() for new, old in ((knee - hip, K - H), (ankle - knee, A - K))]


HIPS = lambda w: deg(Z, 4 * math.cos(w)) @ deg(Y, 2.5 * math.sin(w))          # the hip of the leading leg goes ahead, the one of the swinging leg down
BOB = lambda p: .017 * math.cos(2 * math.tau * (p - .31)); SWAY = lambda w: .017 * math.sin(w)


def height(rig, feet):
    """Where the feet are under the body, and how high the pelvis can be so that both legs always reach."""
    best = None
    for i in range(-30, 31):
        shift = -.42 + i * .005; low = 9
        for n in range(64):
            p = n / 64; w = math.tau * p; sway = Vector((SWAY(w), 0, 0))
            for s, (hip, ankle, _, _) in legs(rig, feet, HIPS(w), p, shift).items():
                go = ankle - hip - sway; far = sum((rig.at[f'{b}_{s}'] - rig.at[f'{a}_{s}']).length for a, b in (('thigh', 'calf'), ('calf', 'foot'))) * .995; flat = far * far - go.x**2 - go.y**2
                low = min(low, go.z + math.sqrt(flat) - BOB(p) if flat > 0 else -9)
        if best is None or low > best[0]: best = low, shift
    return best


def animate(rig, name, frames, kind, sole=None):
    """Keys for one clip. The walk needs sole, from soles()."""
    o = rig.o; o.animation_data_clear(); o.animation_data_create(); o.animation_data.action = bpy.data.actions.new(name); pelvis = o.pose.bones['pelvis']
    for b in o.pose.bones: b.rotation_quaternion = (1, 0, 0, 0); b.location = (0, 0, 0)
    if kind == 'walk': feet = {s: Foot(rig, s, *sole[s]) for s in 'lr'}; high, shift = height(rig, feet)
    for n in range(frames + 1):
        t = n % frames / frames; w = math.tau * t; turn = lambda b, q: rig.turn(b, q, n)
        if kind == 'walk': twist, lean, nod, hips, side, up = 4, 2.5, 0, HIPS(w), SWAY(w), high + BOB(t); twist *= math.cos(w)
        else: twist, lean, nod = 1.2 * math.sin(w), .5 + .5 * math.sin(2 * w), 3 * math.sin(w + .6); hips = deg(Z, twist) @ deg(Y, .4 * math.sin(w)); side = .006 * math.sin(w)
        turn('pelvis', hips)
        if kind == 'walk':
            place = legs(rig, feet, hips, t, shift); move = Vector((side, 0, up))
            for k, (hip, ankle, a, b) in place.items():
                yaw = feet[k].yaw; thigh, calf = bend(rig, k, hip + move, ankle, yaw); foot, toes = yaw @ deg(X, a), yaw @ deg(X, b)
                turn(f'thigh_{k}', hips.inverted() @ thigh); turn(f'calf_{k}', thigh.inverted() @ calf); turn(f'foot_{k}', calf.inverted() @ foot); turn(f'ball_{k}', foot.inverted() @ toes)
        for k, s in (('l', 1), ('r', -1)):
            if kind == 'walk': swing = -20 * math.cos(w if s > 0 else w + math.pi); arm, elbow = swing + 3, 19 + .45 * swing      # an arm goes with the other leg
            else: arm, elbow = 1.5 + .8 * math.sin(w + s), 13 + 1.2 * math.sin(w + s * .7); turn(f'thigh_{k}', deg(X, -1.2)); turn(f'calf_{k}', deg(X, 2.4)); turn(f'foot_{k}', deg(X, -1.2)); turn(f'ball_{k}', Quaternion())
            q = deg(X, -arm) @ rig.down[k]; turn(f'upperarm_{k}', q); straight = rig.down['e' + k]; turn(f'lowerarm_{k}', rig.down[k].inverted() @ deg(X, -elbow) @ straight @ rig.down[k])
            for finger in ('index', 'middle', 'ring', 'pinky'):
                for j in (1, 2, 3): turn(f'{finger}_0{j}_{k}', Quaternion(rig.curl[k], math.radians((14, 20, 14)[j - 1])))
        roll = 2.5 if kind == 'walk' else .4
        turn('spine_01', deg(X, lean) @ deg(Z, -twist)); turn('spine_02', deg(Z, -twist * .5) @ deg(Y, -roll * math.sin(w))); turn('spine_03', deg(Z, -twist * .5) @ deg(X, .5 * math.sin(2 * w))); turn('neck_01', deg(Z, twist * .5) @ deg(X, -lean * .5)); turn('head', deg(Z, twist * .5 + nod) @ deg(X, -lean * .5))
        if kind == 'walk': go = Vector((side, 0, up))
        else:         # stand on the lowest point of the feet
            bpy.context.view_layer.update(); W = o.matrix_world; pelvis.location = (0, 0, 0); bpy.context.view_layer.update()
            low = min((W @ (o.pose.bones[b].matrix @ o.data.bones[b].matrix_local.inverted()) @ (W.inverted() @ (Vector((rig.at[b].x, y, 0)) / rig.unit))).z for k in 'lr' for b, y in ((f'foot_{k}', rig.at[f'foot_{k}'].y + .045), (f'foot_{k}', rig.at[f'ball_{k}'].y), (f'ball_{k}', rig.at[f'ball_{k}'].y - .138))) * rig.unit; go = Vector((side, 0, -low))
        pelvis.location = (o.matrix_world.to_quaternion() @ o.data.bones['pelvis'].matrix_local.to_quaternion()).inverted() @ (go / rig.unit) / o.matrix_world.to_scale().x; pelvis.keyframe_insert('location', frame=n, group='pelvis')
    for c in o.animation_data.action.fcurves:
        for q in c.keyframe_points: q.interpolation = 'LINEAR'
    return feet if kind == 'walk' else None


EXPORT = dict(use_selection=True, add_leaf_bones=False, bake_anim=True, bake_anim_use_all_actions=False, bake_anim_use_nla_strips=False, bake_anim_simplify_factor=0, mesh_smooth_type='FACE', use_armature_deform_only=False, path_mode='STRIP', embed_textures=False)

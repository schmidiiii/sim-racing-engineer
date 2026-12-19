"""What every car of the replay is built with: materials, wheels, body shells,
wings, tubes, the export and the pictures to check it by.

A car is one script next to this one that builds its parts and ends with
finish('name'). Run it with
    blender -b --factory-startup -P scripts/<car>.py -- <output folder> <picture folder>

Axes in Blender: the nose points to -Y, up is +Z, the driver's left is +X.
Metres, true to size, the ground at z = 0, the middle of the wheelbase at y = 0.
The export turns that into what the viewer expects: nose +Z, left +X, up +Y.
"""
import bpy, bmesh, math, os, sys
from mathutils import Vector, Matrix

CORNERS = {'LF': (1, -1), 'RF': (-1, -1), 'LR': (1, 1), 'RR': (-1, 1)}

# ── Scene and materials ──────────────────────────────────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)

# name: colour (linear), metallic, roughness
_LOOK = {
    'Paint':       ((0.55, 0.56, 0.58), 0.0, 0.32),   # takes the colour of the lap
    'Carbon':      ((0.014, 0.015, 0.017), 0.1, 0.45), # splitters, wings, floors, diffusers
    'Trim':        ((0.022, 0.022, 0.024), 0.0, 0.75), # grilles, seals, interior, underbody
    'Glass':       ((0.010, 0.013, 0.016), 0.0, 0.06), # windows, opaque and dark
    'Metal':       ((0.42, 0.43, 0.45), 0.9, 0.35),    # exhausts, suspension, roll cage
    'RimMetal':    ((0.10, 0.10, 0.11), 0.8, 0.38),    # rims and discs
    'Rubber':      ((0.012, 0.012, 0.012), 0.0, 0.9),  # tyres
    'HeadLight':   ((0.85, 0.88, 0.92), 0.0, 0.15),
    'TailLight':   ((0.35, 0.012, 0.012), 0.0, 0.25),
    'LampHousing': ((0.03, 0.03, 0.032), 0.2, 0.4),
}
MAT = {}
for _n, (_c, _m, _r) in _LOOK.items():
    m = bpy.data.materials.new(_n)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*_c, 1)
    b.inputs['Metallic'].default_value = _m
    b.inputs['Roughness'].default_value = _r
    m.use_backface_culling = False
    MAT[_n] = m

def _link(name, mesh, mat):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    if mat: ob.data.materials.append(MAT[mat])
    return ob

def from_bmesh(name, bm, mat, smooth=True, angle=35):
    """A bmesh as an object. Edges sharper than `angle` degrees stay hard."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces: f.smooth = smooth
    for e in bm.edges:
        if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(angle): e.smooth = False
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    return _link(name, me, mat)

def poly(name, verts, faces, mat, smooth=False):
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in verts], [], faces); me.update()
    for p in me.polygons: p.use_smooth = smooth
    bm = bmesh.new(); bm.from_mesh(me); bpy.data.meshes.remove(me)
    return from_bmesh(name, bm, mat, smooth)

# ── Modifiers, applied at once ───────────────────────────────────────────────
def apply(ob):
    """Bakes the modifiers into the mesh"""
    dg = bpy.context.evaluated_depsgraph_get(); dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data; ob.modifiers.clear(); ob.data = me
    if old.users == 0: bpy.data.meshes.remove(old)
    return ob

def subdivide(ob, levels=2):
    m = ob.modifiers.new('s', 'SUBSURF'); m.levels = m.render_levels = levels
    return apply(ob)

def thicken(ob, t, offset=-1):
    m = ob.modifiers.new('t', 'SOLIDIFY'); m.thickness = t; m.offset = offset
    return apply(ob)

def bevel(ob, w, segments=2, angle=30):
    m = ob.modifiers.new('b', 'BEVEL'); m.width = w; m.segments = segments
    m.limit_method = 'ANGLE'; m.angle_limit = math.radians(angle)
    return apply(ob)

def cut(ob, tool, op='DIFFERENCE', keep=False):
    """ob minus tool, tool being a closed shape. The cut faces take the tool's
    material, so a wheel arch cut with a Trim cylinder is black inside."""
    m = ob.modifiers.new('c', 'BOOLEAN'); m.object = tool; m.operation = op; m.solver = 'EXACT'
    if hasattr(m, 'material_mode'): m.material_mode = 'TRANSFER'
    apply(ob)
    if not keep: bpy.data.objects.remove(tool, do_unlink=True)
    return ob

def mirrored(ob):
    """A copy on the other side of the car"""
    me = ob.data.copy(); me.transform(ob.matrix_world); me.transform(Matrix.Scale(-1, 4, (1, 0, 0))); me.flip_normals()
    new = bpy.data.objects.new(ob.name + '_m', me)
    bpy.context.scene.collection.objects.link(new)
    return new

def move(ob, loc=(0, 0, 0), rot=(0, 0, 0)):
    """Moves and turns (degrees, about the origin, x then y then z) the mesh itself"""
    from mathutils import Euler
    ob.data.transform(Matrix.Translation(loc) @ Euler([math.radians(r) for r in rot]).to_matrix().to_4x4())
    return ob

# ── Body shells ──────────────────────────────────────────────────────────────
def shell(name, stations, mat='Paint', levels=2, crease=(), close=True, cap=True, angle=40):
    """A body drawn through cross-sections, smoothed as a subdivision surface.

    `stations` run from nose to tail: [(y, [(x, z), …]), …]. Every section has the
    same number of points and covers the car's LEFT half, from the bottom middle
    (x = 0) outwards and up to the top middle (x = 0); the right half is mirrored.
    Point k of one section joins point k of the next, so give each index a job
    (sill, wheel arch lip, shoulder, window line …) and keep it all the way.
    `crease`: [(k, 0…1), …] holds the line of point k sharp along the car;
    ('s', i, 0…1) holds section i sharp across it.
    Subdivision pulls the surface inside its cage, by a quarter or so at tight
    turns: put points a little outside, or double them up where it must be crisp."""
    n = len(stations[0][1])
    bm = bmesh.new()
    cr = bm.edges.layers.float.new('crease_edge')
    ring = []
    for y, pts in stations:
        assert len(pts) == n, f'{name}: section at y={y} has {len(pts)} points, not {n}'
        left = [bm.verts.new((x, y, z)) for x, z in pts]
        right = [left[k] if abs(pts[k][0]) < 1e-6 else bm.verts.new((-pts[k][0], y, pts[k][1])) for k in range(n)]
        ring.append((left, right))
    def edge(a, b, v):
        e = bm.edges.get((a, b))
        if e: e[cr] = max(e[cr], v)
    for (l0, r0), (l1, r1) in zip(ring, ring[1:]):
        for k in range(n - 1):
            for s0, s1, flip in ((l0, l1, False), (r0, r1, True)):
                q = [s0[k], s0[k + 1], s1[k + 1], s1[k]]
                q = [v for i, v in enumerate(q) if v not in q[:i]]
                if len(q) >= 3:
                    try: bm.faces.new(q[::-1] if flip else q)
                    except ValueError: pass
    if cap:
        for l, r in (ring[0], ring[-1]):
            for k in range(n - 1):                       # rungs across, so it stays quads
                q = [l[k], l[k + 1], r[k + 1], r[k]]
                q = [v for i, v in enumerate(q) if v not in q[:i]]
                if len(q) >= 3:
                    try: bm.faces.new(q)
                    except ValueError: pass
    for c in crease:
        if c[0] == 's':
            for side in ring[c[1]]:
                for k in range(n - 1): edge(side[k], side[k + 1], c[2])
        else:
            for (l0, r0), (l1, r1) in zip(ring, ring[1:]):
                edge(l0[c[0]], l1[c[0]], c[1]); edge(r0[c[0]], r1[c[0]], c[1])
    ob = from_bmesh(name, bm, mat, angle=180)
    if levels: subdivide(ob, levels)
    hard_edges(ob, angle)
    return ob

def hard_edges(ob, angle=40):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    for f in bm.faces: f.smooth = True
    for e in bm.edges: e.smooth = not (len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(angle))
    bm.to_mesh(ob.data); bm.free()
    return ob

def recolour(ob, where, mat):
    """Gives the faces for which where(centre, normal) is true another material,
    such as the windows of a cabin. World coordinates."""
    if MAT[mat].name not in [m.name for m in ob.data.materials]: ob.data.materials.append(MAT[mat])
    idx = [m.name for m in ob.data.materials].index(mat)
    n = 0
    for p in ob.data.polygons:
        if where(ob.matrix_world @ p.center, p.normal): p.material_index = idx; n += 1
    return n

def slit(ob, planes):
    """Cuts extra edge loops where the planes [(point, normal), …] pass, so that
    recolour() gets clean borders instead of a staircase"""
    bm = bmesh.new(); bm.from_mesh(ob.data)
    for co, no in planes:
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no)
    bm.to_mesh(ob.data); bm.free()
    return ob

# ── Simple parts ─────────────────────────────────────────────────────────────
def box(name, size, loc, mat, rot=(0, 0, 0), round_=0.0):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    ob = from_bmesh(name, bm, mat, smooth=False)
    if round_: bevel(ob, round_); hard_edges(ob, 40)
    return move(ob, loc, rot)

def cylinder(name, r, length, loc, mat, axis='x', segments=32, r2=None):
    """axis: what it lies along"""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=r, radius2=r if r2 is None else r2, depth=length)
    ob = from_bmesh(name, bm, mat)
    return move(ob, loc, {'x': (0, 90, 0), 'y': (90, 0, 0), 'z': (0, 0, 0)}[axis])

def tube(name, points, r, mat='Metal', segments=8, flat=1.0):
    """A bar through the points, such as a wishbone, a roll hoop or a halo.
    flat < 1 squeezes it into an oval."""
    cu = bpy.data.curves.new(name, 'CURVE'); cu.dimensions = '3D'
    cu.bevel_depth = r; cu.bevel_resolution = max(0, segments // 4 - 1); cu.use_fill_caps = True
    sp = cu.splines.new('POLY'); sp.points.add(len(points) - 1)
    for p, q in zip(sp.points, points): p.co = (*q, 1)
    ob = bpy.data.objects.new(name, cu); bpy.context.scene.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get(); dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg)); bpy.data.objects.remove(ob, do_unlink=True)
    new = _link(name, me, None); new.data.materials.clear(); new.data.materials.append(MAT[mat])
    if flat != 1: new.data.transform(Matrix.Diagonal((1, 1, flat, 1)))
    return hard_edges(new, 50)

def curve(points, steps=8):
    """A smooth line through the points, as points — for tube() and edge lines"""
    P = [Vector(p) for p in points]; P = [P[0] * 2 - P[1]] + P + [P[-1] * 2 - P[-2]]
    out = []
    for i in range(1, len(P) - 2):
        for s in range(steps):
            t = s / steps; a, b, c, d = P[i - 1:i + 3]
            out.append(0.5 * ((2 * b) + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return [tuple(v) for v in out + [P[-2]]]

def wing(name, span, chord, loc, mat='Carbon', angle=8, thick=0.11, camber=0.05, sweep=0.0, taper=1.0, steps=1):
    """An aerofoil across the car, leading edge forward, turned nose-down by
    `angle` (a race car's wing pushes down). loc is its middle at mid-chord;
    sweep pulls the tips back, taper shortens them."""
    N = 10
    up = [0.5 - 0.5 * math.cos(math.pi * i / N) for i in range(N + 1)]
    th = lambda t: 5 * thick * (0.2969 * math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4)
    prof = [(t, -camber * 4 * t * (1 - t) + th(t)) for t in up] + [(t, -camber * 4 * t * (1 - t) - th(t)) for t in up[::-1][1:-1]]
    bm = bmesh.new(); rows = []
    half = max(1, steps)
    for i in range(-half, half + 1):
        u = i / half; c = chord * (1 + (taper - 1) * abs(u)); row = []
        for t, h in prof:
            row.append(bm.verts.new((u * span / 2, (t - 0.5) * c + sweep * abs(u), h * c)))
        rows.append(row)
    for a, b in zip(rows, rows[1:]):
        for k in range(len(a)): bm.faces.new((a[k], b[k], b[(k + 1) % len(a)], a[(k + 1) % len(a)]))
    bm.faces.new(rows[0]); bm.faces.new(rows[-1][::-1])
    return move(from_bmesh(name, bm, mat, angle=50), loc, (angle, 0, 0))

def plate(name, outline, thickness, mat='Carbon', plane='yz', at=0.0, round_=0.0):
    """A flat sheet cut to an outline: end plates (plane 'yz', at = x), splitters
    and floors (plane 'xy', at = z), bulkheads (plane 'xz', at = y)"""
    to = {'yz': lambda p, d: (at + d, p[0], p[1]), 'xy': lambda p, d: (p[0], p[1], at + d), 'xz': lambda p, d: (p[0], at + d, p[1])}[plane]
    n = len(outline); h = thickness / 2
    v = [to(p, -h) for p in outline] + [to(p, h) for p in outline]
    f = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    ob = poly(name, v, f, mat)
    if round_: bevel(ob, round_, 1)
    return ob

# ── Wheels ───────────────────────────────────────────────────────────────────
def _lathe(name, prof, mat, segments, side):
    bm = bmesh.new(); rows = []
    for i in range(segments):
        a = 2 * math.pi * i / segments
        rows.append([bm.verts.new((side * x, r * math.sin(a), r * math.cos(a))) for x, r in prof])
    for i in range(segments):
        a, b = rows[i], rows[(i + 1) % segments]
        for k in range(len(prof) - 1): bm.faces.new((a[k], a[k + 1], b[k + 1], b[k]))
    return from_bmesh(name, bm, mat, angle=38)

def wheel(corner, track, y, radius, width, rim=0.72, spokes=10, style='spoke', nut=True, dish=0.25, disc=True, segments=48, rim_mat='RimMetal'):
    """One wheel: tyre, rim and brake disc under the names the viewer looks for.
    track: between the middles of the two tyres on that axle; y: the axle;
    rim: its radius against the tyre's. style: 'spoke' (thin, paired look),
    'block' (few wide spokes), 'cover' (closed disc, as on modern formula cars),
    'steel' (stock car steel wheel with round holes)."""
    sx, _ = CORNERS[corner]; w = width / 2; R = radius; r = radius * rim
    at = Vector((sx * track / 2, y, radius))
    sh = min(0.16 * (R - r) + 0.008, w * 0.35)            # rounding of the shoulder
    tyre = [(-w * .86, r), (-w, r + (R - r) * .35), (-w, R - sh * 1.3), (-w + sh * .35, R - sh * .4), (-w + sh * 1.1, R - sh * .06), (-w * .4, R),
            (w * .4, R), (w - sh * 1.1, R - sh * .06), (w - sh * .35, R - sh * .4), (w, R - sh * 1.3), (w, r + (R - r) * .35), (w * .86, r)]
    move(_lathe(f'TYRE_{corner}_0', tyre, 'Rubber', segments, sx), at)
    parts = []
    lip = [(-w * .86, r), (-w * .8, r * .93), (w * .55, r * .90), (w * .84, r * .94), (w * .88, r * 1.005), (w * .86, r)]
    parts.append(_lathe('r', lip, rim_mat, segments, sx))
    face = w * (0.84 - dish * 2 * 0.5)                    # how far in the spokes sit
    hub = r * 0.20
    if style == 'cover':
        parts.append(_lathe('c', [(w * .80, r * .93), (w * .86, r * .70), (w * .84, r * .35), (w * .78, r * .16), (w * .78, 0.0005)], rim_mat, segments, sx))
    elif style == 'steel':
        bm = bmesh.new(); holes = max(6, spokes)
        parts.append(_lathe('c', [(face * .7, r * .91), (face, r * .78), (face * 1.06, r * .70)], rim_mat, segments, sx))
        for i in range(holes):
            a0 = 2 * math.pi * i / holes; d = math.pi / holes
            for a, b in ((a0 - d * .45, a0 + d * .45),):
                q = [(r * .72, a), (r * .72, b), (r * .46, b), (r * .46, a)]
                vs = [bm.verts.new((sx * face * 1.06, p * math.sin(t), p * math.cos(t))) for p, t in q]; bm.faces.new(vs)
        parts.append(from_bmesh('h', bm, rim_mat, False))
        parts.append(_lathe('i', [(face * 1.06, r * .48), (face * 1.1, r * .30), (face * 1.1, 0.0005)], rim_mat, segments, sx))
    else:
        wide = {'spoke': 0.30, 'block': 0.52}[style]
        bm = bmesh.new()
        for i in range(spokes):
            a = 2 * math.pi * i / spokes; d = math.pi / spokes * wide
            ring = []
            for rr, half, xf, xb in ((hub * .8, d * 1.5, face + .012, face - .05), (r * .55, d * 1.05, face + .016, face - .012), (r * .94, d * 1.1, w * .80, w * .80 - .03)):
                ring.append([bm.verts.new((sx * x, rr * math.sin(t), rr * math.cos(t))) for x, t in ((xf, a - half), (xf, a + half), (xb, a + half * .8), (xb, a - half * .8))])
            for p, q in zip(ring, ring[1:]):
                for k in range(4): bm.faces.new((p[k], p[(k + 1) % 4], q[(k + 1) % 4], q[k]))
        parts.append(from_bmesh('s', bm, rim_mat, False))
        parts.append(_lathe('i', [(face - .05, hub), (face + .02, hub), (face + .03, hub * .8), (face + .03, 0.0005)], rim_mat, 24, sx))
    if nut: parts.append(move(cylinder('n', r * .10, .05, (0, 0, 0), 'Metal', 'x', 8), (sx * (w * .84 if style == 'cover' else face + .04), 0, 0)))
    rimob = join(parts, f'RIM_{corner}_0'); move(rimob, at)
    if disc and style != 'cover':
        d = join([cylinder('d', r * .78, .03, (sx * -w * .1, 0, 0), 'Metal', 'x', 40)], f'DISC_{corner}_0'); move(d, at)

def arch(radius, width, track, y, z=None, side=1, mat='Trim'):
    """The tool to cut a wheel arch with: a cylinder across one side of the car.
    cut(body, arch(...)) for side = 1 and again for side = -1."""
    return cylinder('arch', radius, width, (side * track / 2, y, z if z is not None else radius), mat, 'x', 48)

# ── Putting it together ──────────────────────────────────────────────────────
def join(obs, name):
    """Several parts as one, each face keeping its material"""
    bm = bmesh.new(); mats = []
    for ob in obs:
        for m in ob.data.materials:
            if m.name not in mats: mats.append(m.name)
    for ob in obs:
        me = ob.data.copy(); me.transform(ob.matrix_world)
        table = [mats.index(m.name) for m in ob.data.materials] or [0]
        for p in me.polygons: p.material_index = table[min(p.material_index, len(table) - 1)]
        bm.from_mesh(me); bpy.data.meshes.remove(me)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for ob in obs: bpy.data.objects.remove(ob, do_unlink=True)
    new = bpy.data.objects.new(name, me)
    for m in mats: me.materials.append(MAT[m])
    bpy.context.scene.collection.objects.link(new)
    return new

PREFIX = {'Glass': 'GLASS_', 'HeadLight': 'HEADLIGHT_', 'TailLight': 'TAILLIGHT_'}

def _gather():
    """Everything that is not a wheel, sorted into one object per material"""
    loose = [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.name.startswith(('TYRE_', 'RIM_', 'DISC_'))]
    body = join(loose, 'body'); src = body.data
    for i, m in enumerate(list(src.materials)):
        bm = bmesh.new(); bm.from_mesh(src)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index != i], context='FACES')
        if not bm.faces: bm.free(); continue
        for f in bm.faces: f.material_index = 0
        me = bpy.data.meshes.new(m.name); bm.to_mesh(me); bm.free(); me.materials.append(m)
        ob = bpy.data.objects.new(f'{PREFIX.get(m.name, "BODY_")}{m.name}', me); bpy.context.scene.collection.objects.link(ob)
    bpy.data.objects.remove(body, do_unlink=True)

def _report():
    lo, hi, tris, names = Vector((9, 9, 9)), Vector((-9, -9, -9)), {}, []
    for o in bpy.context.scene.objects:
        if o.type != 'MESH': continue
        o.data.calc_loop_triangles(); tris[o.name] = len(o.data.loop_triangles); names.append(o.name)
        for v in o.data.vertices:
            w = o.matrix_world @ v.co
            for a in range(3): lo[a] = min(lo[a], w[a]); hi[a] = max(hi[a], w[a])
    print(f'SIZE length {hi.y - lo.y:.3f}  width {hi.x - lo.x:.3f}  height {hi.z - lo.z:.3f}  ground {lo.z:.3f}  centre x {(hi.x + lo.x) / 2:.3f}')
    print('TRIS', sum(tris.values()), tris)
    want = [f'{p}_{c}_0' for p in ('TYRE', 'RIM') for c in CORNERS] + ['BODY_Paint']
    for w in want:
        if w not in names: print('MISSING', w)
    if not any(n.startswith('TAILLIGHT_') for n in names): print('MISSING a TailLight (the rain light on a formula car)')
    if abs(lo.z) > 0.02: print('WARNING the lowest point is not on the ground')
    if sum(tris.values()) > 70000: print('WARNING more than 70 000 triangles')

VIEWS = {   # direction from the car, how far round, what to look at (height)
    'front34': (-0.62, -1.0, 0.42), 'rear34': (0.62, 1.0, 0.45), 'side': (1, 0, 0.06),
    'front': (0, -1, 0.10), 'rear': (0, 1, 0.16), 'top': (0.0, 0.02, 1),
}
def _pictures(name, folder, colour=(0.35, 0.02, 0.03)):
    sc = bpy.context.scene; os.makedirs(folder, exist_ok=True)
    MAT['Paint'].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*colour, 1)
    for e in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT', 'CYCLES'):
        try: sc.render.engine = e; break
        except TypeError: continue
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.55, 0.62, 0.70, 1); w.node_tree.nodes['Background'].inputs[1].default_value = 0.55
    for d, e, s in (((-0.5, -0.7, -1), 3.2, 4), ((0.8, 0.5, -0.7), 1.2, 8)):
        l = bpy.data.lights.new('l', 'SUN'); l.energy = e; l.angle = math.radians(s)
        o = bpy.data.objects.new('l', l); o.rotation_euler = Vector(d).to_track_quat('-Z', 'Y').to_euler(); sc.collection.objects.link(o)
    g = bpy.data.materials.new('ground'); g.use_nodes = True
    g.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.16, 0.17, 0.18, 1); g.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
    me = bpy.data.meshes.new('g'); me.from_pydata([(-40, -40, 0), (40, -40, 0), (40, 40, 0), (-40, 40, 0)], [], [(0, 1, 2, 3)]); me.materials.append(g)
    sc.collection.objects.link(bpy.data.objects.new('g', me))
    cam = bpy.data.cameras.new('c'); co = bpy.data.objects.new('c', cam); sc.collection.objects.link(co); sc.camera = co
    sc.render.resolution_x, sc.render.resolution_y = 900, 506; sc.view_settings.view_transform = 'Standard'
    for v, d in VIEWS.items():
        d = Vector(d).normalized(); flat = v in ('side', 'front', 'rear', 'top')
        cam.type = 'ORTHO' if flat else 'PERSP'; cam.lens = 60
        cam.ortho_scale = {'side': 5.6, 'front': 2.9, 'rear': 2.9, 'top': 5.6}.get(v, 5)
        aim = Vector((0, 0, 0.5)); co.location = aim + d * (12 if flat else 8.6)
        co.rotation_euler = (-d).to_track_quat('-Z', 'X' if v == 'top' else 'Y').to_euler()
        sc.render.filepath = os.path.join(folder, f'{name}_{v}.png'); bpy.ops.render.render(write_still=True)

def finish(name):
    """Checks the car, exports it and takes the pictures"""
    args = [os.path.abspath(a) for a in (sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else ['.'])]
    _gather(); _report()
    os.makedirs(args[0], exist_ok=True)
    out = os.path.join(args[0], f'{name}.glb')
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=True,
                              export_texcoords=False, export_animations=False, export_cameras=False, export_lights=False)
    print('EXPORTED', out, os.path.getsize(out) // 1024, 'KB')
    if len(args) > 1: _pictures(name, args[1])

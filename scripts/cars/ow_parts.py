"""Parts the open-wheelers share, on top of kit.py: lofted bodies with exact
sections, free-form aerofoils, oval bars, wishbones, halo, driver, treaded tyres."""
import kit
from kit import *
import numpy as np

# ── Curves through stations ──────────────────────────────────────────────────
def pchip(u, V, t):
    """Rows V at the parameters u, interpolated at t without overshoot"""
    u = np.asarray(u, float); V = np.asarray(V, float); t = np.asarray(t, float)
    if len(u) == 1: return np.repeat(V, len(t), 0)
    h = np.diff(u); d = np.diff(V, axis=0) / h[:, None]; m = np.zeros_like(V)
    if len(u) == 2: m[:] = d[0]
    else:
        for i in range(1, len(u) - 1):
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            ok = d[i - 1] * d[i] > 1e-14
            m[i][ok] = (w1 + w2) / (w1 / d[i - 1][ok] + w2 / d[i][ok])
        for i, a, b in ((0, 0, 1), (-1, -1, -2)):
            ha, hb = h[a], h[b]
            e = ((2 * ha + hb) * d[a] - ha * d[b]) / (ha + hb)
            e = np.where(e * d[a] <= 0, 0, e); e = np.where((d[a] * d[b] <= 0) & (abs(e) > 3 * abs(d[a])), 3 * d[a], e)
            m[i] = e
    k = np.clip(np.searchsorted(u, t, 'right') - 1, 0, len(u) - 2)
    H = h[k][:, None]; s = ((t - u[k]) / h[k])[:, None]
    return (1 + 2 * s) * (1 - s) ** 2 * V[k] + s * (1 - s) ** 2 * H * m[k] + s * s * (3 - 2 * s) * V[k + 1] + s * s * (s - 1) * H * m[k + 1]

def _round_ring(P, r, seg):
    """Closed polygon with corner k eased over the fraction r[k] of its edges"""
    n = len(P); out = []
    for k in range(n):
        a, b, c = P[k - 1], P[k], P[(k + 1) % n]; t = min(.5, r[k])
        p, q = b + (a - b) * t, b + (c - b) * t
        for i in range(seg + 1):
            s = i / seg; out.append((1 - s) ** 2 * p + 2 * s * (1 - s) * b + s * s * q)
    return np.array(out)

def _inset(ring, d):
    """The ring moved inwards by d in the x-z plane"""
    c = ring.mean(0); n = len(ring); out = ring.copy()
    area = sum(ring[i][0] * ring[(i + 1) % n][2] - ring[(i + 1) % n][0] * ring[i][2] for i in range(n))
    for i in range(n):
        j, k = i, i
        while np.linalg.norm(ring[i] - ring[j - 1]) < 1e-6 and j > i - n: j -= 1
        while np.linalg.norm(ring[i] - ring[(k + 1) % n]) < 1e-6 and k < i + n: k += 1
        t = ring[(k + 1) % n] - ring[j - 1]; nv = np.array([-t[2], 0, t[0]]) * (1 if area > 0 else -1)
        out[i] = ring[i] + nv / (np.linalg.norm(nv) + 1e-9) * d
    return out

def loft(name, stations, mat='Paint', r=.35, step=.05, seg=3, half=True, caps=('flat', 'flat'), angle=34):
    """A body through exact sections. stations: [(y, [(x, z[, dy]), …][, r]), …].
    half: the points run bottom middle → side → top middle and are mirrored;
    otherwise they are the closed ring. r: how far corner k is eased (0 sharp …
    .5 flowing), one number or one per point. caps: 'flat', None, or
    ('mouth', lip, depth, material) for an opening."""
    rows, rr = [], []
    for st in stations:
        y, pts = st[0], st[1]; q = st[2] if len(st) > 2 else r
        q = [q] * len(pts) if not hasattr(q, '__len__') else list(q)
        P = [(p[0], y + (p[2] if len(p) > 2 else 0), p[1]) for p in pts]
        if half:
            back = [k for k in range(len(P) - 1, -1, -1) if abs(P[k][0]) > 1e-7]
            q = q + [q[k] for k in back]; P = P + [(-P[k][0], P[k][1], P[k][2]) for k in back]
        rows.append(np.array(P, float)); rr.append(np.array(q, float))
    assert len({len(a) for a in rows}) == 1, f'{name}: sections differ: {[len(a) for a in rows]}'
    u = [0]
    for a, b in zip(rows, rows[1:]): u.append(u[-1] + max(1e-4, np.sqrt(((a - b) ** 2).sum(1)).mean()))
    t = [0]
    for a, b in zip(u, u[1:]):
        n = max(1, math.ceil((b - a) / step)); t += [a + (b - a) * i / n for i in range(1, n + 1)]
    n = len(rows[0])
    V = pchip(u, np.array([np.concatenate([a.ravel(), q]) for a, q in zip(rows, rr)]), t)
    rings = [_round_ring(v[:3 * n].reshape(n, 3), v[3 * n:], seg) for v in V]
    bm = bmesh.new(); mats = [mat]; N = len(rings[0])
    R = [[bm.verts.new(p) for p in ring] for ring in rings]
    def strip(a, b, mi=0):
        for k in range(N): bm.faces.new((a[k], a[(k + 1) % N], b[(k + 1) % N], b[k])).material_index = mi
    for a, b in zip(R, R[1:]): strip(a, b)
    for c, ring, vs, sg in ((caps[0], rings[0], R[0], 1), (caps[1], rings[-1], R[-1], -1)):
        if c is None: continue
        if c == 'flat': bm.faces.new(vs); continue
        _, lip, depth, m2 = c
        if m2 not in mats: mats.append(m2)
        a = _inset(ring, lip); b = _inset(ring, lip * 1.6); b[:, 1] += sg * depth
        va = [bm.verts.new(p) for p in a]; vb = [bm.verts.new(p) for p in b]
        strip(vs, va); strip(va, vb, mats.index(m2)); bm.faces.new(vb).material_index = mats.index(m2)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
    ob = from_bmesh(name, bm, mat, angle=angle)
    for m in mats[1:]: ob.data.materials.append(MAT[m])
    return ob

# ── Wings, plates, bars ──────────────────────────────────────────────────────
def foil(name, secs, mat='Carbon', n=6, pts=8, both=True):
    """An aerofoil through sections from the middle outwards: (x, y of the leading
    edge, its z, chord, angle in degrees, thickness, camber). Presses down."""
    S = np.array(secs, float); u = [0]
    for a, b in zip(S, S[1:]): u.append(u[-1] + np.linalg.norm((a - b)[:3]))
    t = np.linspace(0, u[-1], n * (len(S) - 1) + 1) if n > 1 else u
    Q = pchip(u, S, t)
    if both and abs(S[0][0]) < 1e-6: L = Q[1:][::-1].copy(); L[:, 0] *= -1; Q = np.vstack([L, Q])
    c = [0.5 - 0.5 * math.cos(math.pi * i / pts) for i in range(pts + 1)]
    th = lambda t: 5 * (0.2969 * math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4)
    prof = [(a, 1) for a in c] + [(a, -1) for a in c[::-1][1:-1]]
    bm = bmesh.new(); rows = []
    for x, y, z, ch, an, tk, cam in Q:
        ca, sa = math.cos(math.radians(an)), math.sin(math.radians(an)); row = []
        for a, s in prof:
            h = -cam * 4 * a * (1 - a) + s * max(tk * th(a), .0015 / ch)
            row.append(bm.verts.new((x, y + ch * (a * ca - h * sa), z + ch * (a * sa + h * ca))))
        rows.append(row)
    for a, b in zip(rows, rows[1:]):
        for k in range(len(a)): bm.faces.new((a[k], b[k], b[(k + 1) % len(a)], a[(k + 1) % len(a)]))
    bm.faces.new(rows[0]); bm.faces.new(rows[-1][::-1])
    ob = from_bmesh(name, bm, mat, angle=50)
    if both and abs(S[0][0]) > 1e-6: mirrored(ob)
    return ob

def sheet(name, outline, t, mat, place, cuts=0, round_=0):
    """A thin sheet cut to an outline (u, v) and bent by place(u, v) → (x, y, z)"""
    bm = bmesh.new(); bm.faces.new([bm.verts.new((p[0], p[1], 0)) for p in outline])
    lo = [min(p[i] for p in outline) for i in (0, 1)]; hi = [max(p[i] for p in outline) for i in (0, 1)]
    for ax in (0, 1):
        for i in range(1, cuts):
            co = [0, 0, 0]; co[ax] = lo[ax] + (hi[ax] - lo[ax]) * i / cuts; no = [0, 0, 0]; no[ax] = 1
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no)
    for v in bm.verts: v.co = place(v.co.x, v.co.y)
    ob = from_bmesh(name, bm, mat); thicken(ob, t, 0)
    if round_: bevel(ob, round_, 1, 50)
    return hard_edges(ob, 34)

def both(ob):
    mirrored(ob); return ob

def bar(name, pts, a, b, mat='Carbon', wide=(0, 1, 0), seg=8, ends=None, close=False):
    """An oval bar through the points: half-width a along `wide`, b across it.
    ends: factor on the size at each point, for a taper."""
    P = [Vector(p) for p in pts]; W = Vector(wide); n = len(P); bm = bmesh.new(); rows = []
    ends = ends or [1] * n
    for i, p in enumerate(P):
        if close: t = (P[(i + 1) % n] - P[i - 1]).normalized()
        else: t = (P[min(i + 1, n - 1)] - P[max(i - 1, 0)]).normalized()
        w = (W - t * W.dot(t)).normalized(); v = t.cross(w); f = ends[i]
        rows.append([bm.verts.new(p + w * a * f * math.cos(2 * math.pi * k / seg) + v * b * f * math.sin(2 * math.pi * k / seg)) for k in range(seg)])
    for q, s in (list(zip(rows, rows[1:])) + ([(rows[-1], rows[0])] if close else [])):
        for k in range(seg): bm.faces.new((q[k], q[(k + 1) % seg], s[(k + 1) % seg], s[k]))
    if not close: bm.faces.new(rows[0]); bm.faces.new(rows[-1])
    return from_bmesh(name, bm, mat, angle=62 if seg <= 8 else 45)

def mx(p, s): return (p[0] * s, *p[1:])

def suspension(y, x, z, up, lo, push, tie, dz=.13, a=.026, b=.008, mat='Carbon', duct=.15, duct_w=.07, kingpin=.03):
    """Double wishbones of one axle, both sides. x: inner face of the tyre, z: hub
    height; up, lo: the two inner joints of each wishbone; push: (outer, inner);
    tie: (outer, inner) of the track rod. Left side given, right side mirrored."""
    for s in (1, -1):
        U = (x + kingpin, y + .01, z + dz); L = (x + kingpin, y - .005, z - dz)
        for o, inn in ((U, up), (L, lo)):
            for q in inn: bar('arm', [mx(o, s), mx(q, s)], a, b, mat)
            move(cylinder('ball', b * 2.2, b * 5, (0, 0, 0), 'Metal', 'z', 8), mx(o, s))
        bar('push', [mx(push[0], s), mx(push[1], s)], a * .62, b * 1.1, mat)
        bar('tie', [mx(tie[0], s), mx(tie[1], s)], a * .6, b, mat)
        box('upright', (.05, .10, dz * 2.1), (s * (x + kingpin + .022), y, z), 'RimMetal', round_=.008)
        if duct:
            cylinder('duct', duct, duct_w, (s * (x + .045), y, z), 'Carbon', 'x', 28)

def shaft(y, z, x0, x1, r=.02):
    for s in (1, -1):
        cylinder('shaft', r, x1 - x0, (s * (x0 + x1) / 2, y, z), 'Metal', 'x', 10)
        cylinder('cv', r * 2.2, .07, (s * (x0 + .05), y, z), 'Trim', 'x', 12, r2=r * 1.3)

# ── Driver and what protects him ─────────────────────────────────────────────
def driver(y, z, s=1.0, shoulders=.22, wheel_y=-.42, wheel_z=-.14, visor='Glass'):
    """Helmet with its middle at (0, y, z), shoulders, gloves, steering wheel"""
    H = [(-.152, .02, .0, .03), (-.145, .055, -.055, .055), (-.11, .098, -.112, .098), (-.05, .122, -.128, .128), (.02, .128, -.122, .138), (.08, .114, -.105, .124), (.12, .08, -.075, .09), (.14, .03, -.02, .045)]
    st = []
    for dy, w, b, t in H:
        m = (b + t) / 2
        st.append((dy, [(0, b), (w * .72, b * .93 + m * .07), (w, m - (t - b) * .12), (w * .96, m + (t - b) * .25), (w * .55, t * .985), (0, t)]))
    h = loft('helmet', st, 'Trim', r=.5, step=.02, seg=2, angle=60)
    slit(h, [((0, 0, .058), (0, .12, 1)), ((0, 0, -.030), (0, -.12, 1)), ((0, .03, 0), (0, 1, .25))])
    recolour(h, lambda p, n: -.030 + .12 * p.y < p.z < .058 - .12 * p.y and p.y < .03 - .25 * p.z, visor)
    hard_edges(h, 60)
    h.data.transform(Matrix.Scale(s, 4)); move(h, (0, y, z))
    th_ = tree(h); c = Vector((0, y + .01, z + .066 * s))
    seam(th_, [(c + d * .5, -d) for d in [Vector((math.sin(a), -math.cos(a), 0)) for a in [math.radians(q) for q in range(-96, 97, 8)]]], .009, .004, 'RimMetal', (0, 0, 1))
    sh = loft('shoulders', [(y - .15, [(0, z - .42), (shoulders * .7, z - .42), (shoulders * .75, z - .30), (shoulders * .4, z - .235), (0, z - .23)]),
                            (y + .02, [(0, z - .42), (shoulders, z - .42), (shoulders, z - .22), (shoulders * .5, z - .13), (0, z - .12)]),
                            (y + .14, [(0, z - .42), (shoulders, z - .42), (shoulders, z - .22), (shoulders * .5, z - .12), (0, z - .11)])], 'Trim', r=.45, seg=2)
    wy, wz = y + wheel_y, z + wheel_z
    ring = [(.125 * math.cos(t) * (1.08), wy + .03 * math.sin(t), wz + .075 * math.sin(t)) for t in [2 * math.pi * i / 16 for i in range(16)]]
    bar('steer', ring, .012, .012, 'Trim', (0, 1, 0), 6, close=True)
    box('steerhub', (.17, .03, .08), (0, wy, wz), 'Trim', (-20, 0, 0), round_=.01)
    for k in (1, -1):
        box('glove', (.055, .08, .09), (k * .125, wy + .02, wz + .01), 'Trim', (0, 0, k * 12), round_=.02)
        bar('sleeve', [(k * .13, wy + .05, wz), (k * shoulders * .95, y - .12, z - .33)], .045, .045, 'Trim', (0, 0, 1), 8)

def halo(front, top, rear, pylon, width, rear_x, a=.030, b=.022, mat='Carbon'):
    """front: y of the hoop's front, top: its height there, rear: (y, z) of the
    mounts, pylon: (y, z) of the strut's foot, width: half width at its widest"""
    ry, rz = rear
    L = [(0, front, top), (width * .52, front + .045, top), (width * .90, front + .17, top), (width, front + .36, top - .002), (width * .99, (front + ry) / 2 + .19, top - .012), ((width + rear_x) / 2, ry - .10, (top * .55 + rz * .45)), (rear_x, ry, rz)]
    C = curve(L, 8); P = [mx(p, -1) for p in C[::-1]][:-1] + C
    n = len(P); f = [1 + .25 * max(0, abs(i - n // 2) / (n // 2) - .7) for i in range(n)]
    bar('halo', P, a, b, mat, (0, 0, 1), 10, ends=f)
    py, pz = pylon
    bar('halo_strut', [(0, py, pz), (0, py + (front - py) * .45, pz + (top - pz) * .50), (0, front - .012, top - .005)], .050, .012, mat, (0, 1, 0), 10, ends=[1.45, .9, .85])
    for s in (1, -1): box('halo_foot', (.05, .13, .045), (s * rear_x, ry - .01, rz - .015), mat, (12, 0, 0), round_=.012)

def mirror(at, foot, size=(.16, .05, .075), mat='Paint', stalk='Carbon', side=1):
    """A rear-view mirror on its stalk; at: its middle, foot: where the stalk stands"""
    x, y, z = at; w, d, h = size
    for s in (1, -1):
        st = [(-d * .95, [(w * .12, -h * .18), (w * .12, h * .18), (-w * .12, h * .18), (-w * .12, -h * .18)]), (-d * .55, [(w * .40, -h * .38), (w * .40, h * .38), (-w * .40, h * .38), (-w * .40, -h * .38)]),
              (d * .5, [(w * .5, -h * .5), (w * .5, h * .5), (-w * .5, h * .5), (-w * .5, -h * .5)])]
        m = loft('mirror', st, mat, r=.28, seg=3, half=False, caps=('flat', ('mouth', .006, .012, 'Glass')), step=.03)
        move(m, (s * x, y, z), (0, 0, -s * 6))
        bar('stalk', [mx(foot, s), (s * (x - w * .25 * (1 if foot[0] < x else -1)), y, z - h * .3)], .02, .006, stalk)

def mouth(name, p, d, r, length=.1, flat=1.0, mat='Metal', seg=16):
    """An exhaust end: an open pipe at p pointing along d, dark inside"""
    D = Vector(d).normalized(); q = D.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bm = bmesh.new(); rows = []
    for rr, h in ((r, -length), (r, 0), (r * .86, 0), (r * .82, -length * .8)):
        rows.append([bm.verts.new((rr * math.cos(2 * math.pi * k / seg), flat * rr * math.sin(2 * math.pi * k / seg), h)) for k in range(seg)])
    for i, (a, b) in enumerate(zip(rows, rows[1:])):
        for k in range(seg): bm.faces.new((a[k], a[(k + 1) % seg], b[(k + 1) % seg], b[k])).material_index = int(i == 2)
    bm.faces.new(rows[-1]).material_index = 1
    ob = from_bmesh(name, bm, mat); ob.data.materials.append(MAT['Trim'])
    ob.data.transform(Matrix.Translation(p) @ q); return ob

# ── Tyres with tread ─────────────────────────────────────────────────────────
def treaded(corner, track, y, radius, width, rim, grooves=(-.62, -.22, .22, .62), blocks=40, depth=.006):
    """Puts a treaded tyre in the place of the slick that wheel() made"""
    sx = CORNERS[corner][0]; R, w, r = radius, width / 2, radius * rim
    old = bpy.data.objects[f'TYRE_{corner}_0']; bpy.data.objects.remove(old, do_unlink=True)
    side = [(-w * .84, r), (-w * .97, r + (R - r) * .30), (-w, r + (R - r) * .55), (-w * .97, R - .022), (-w * .90, R - .008)]
    g = .045; mid = []
    edges = [-.86]
    for c in grooves: edges += [c - g, c - g, c + g, c + g]
    edges.append(.86); rr = lambda q: R - .004 * q * q
    deep = [0]
    for c in grooves: deep += [0, 1, 1, 0]
    deep.append(0)
    tread = [(w * q, rr(q), d) for q, d in zip(edges, deep)]
    prof = [(x, p, 0) for x, p in side] + tread + [(-x, p, 0) for x, p in side[::-1]]
    ns, nt = len(side), len(tread); bm = bmesh.new(); rows = []; seg = blocks * 2
    for i in range(seg):
        row = []
        for j, (x, p, d) in enumerate(prof):
            cutting = i % 2 == 0 and (j in (ns - 1, ns, ns + 1, ns + nt - 2, ns + nt - 1, ns + nt))   # sipes in the shoulders
            # a block is wide, a sipe narrow; the middle ribs are offset by half a block
            an = 2 * math.pi * ((i // 2) + (0 if i % 2 == 0 else .22)) / blocks if i % 2 == 0 else 2 * math.pi * ((i // 2) + .22) / blocks
            q = p - depth * d - (depth * .8 if cutting else 0)
            row.append(bm.verts.new((sx * x, q * math.sin(an), q * math.cos(an))))
        rows.append(row)
    for i in range(seg):
        a, b = rows[i], rows[(i + 1) % seg]
        for k in range(len(prof) - 1): bm.faces.new((a[k], a[k + 1], b[k + 1], b[k]))
    ob = from_bmesh(f'TYRE_{corner}_0', bm, 'Rubber', angle=28)
    move(ob, (sx * track / 2, y, radius)); ob.name = f'TYRE_{corner}_0'
    return ob

# ── Things that lie on a body ────────────────────────────────────────────────
from mathutils.bvhtree import BVHTree
def tree(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data); t = BVHTree.FromBMesh(bm); bm.free(); return t

def on(t, x, y, z0=2):
    """The point of the body under (x, y) and its normal"""
    p, n, _, _ = t.ray_cast(Vector((x, y, z0)), Vector((0, 0, -1)))
    if p is None: return None, None
    return p, (n if n.z > 0 else -n)

def slat(t, x, y, size, turn=0, tilt=0, mat='Trim', rise=0):
    """A small block lying on the body at (x, y), such as a louvre"""
    p, n = on(t, x, y)
    if p is None: print('NOTE slat misses', x, y); return
    ax = (Vector((1, 0, 0)) - n * n.x).normalized(); ay = n.cross(ax)
    M = Matrix((ax, ay, n)).transposed().to_4x4()
    ob = box('slat', size, (0, 0, 0), mat)
    ob.data.transform(Matrix.Translation(p + n * rise) @ M @ Matrix.Rotation(math.radians(turn), 4, 'Z') @ Matrix.Rotation(math.radians(tilt), 4, 'X')); return ob

def seam(t, rays, w=.007, h=.0035, mat='Trim', wide=(0, 1, 0)):
    """A joint between two panels: a dark thread along the hits of (origin, direction)"""
    P = []
    for o, d in rays:
        p, n, _, _ = t.ray_cast(Vector(o), Vector(d).normalized())
        if p is not None: P.append(p)
    if len(P) > 1: bar('seam', P, w / 2, h, mat, wide, 4)

def ringseam(t, y, zc, a0, a1, n=48, R=1.5, rake=0, **k):
    """A joint round the body at y, from angle a0 to a1 (0 = up, 90 = left)"""
    r = []
    for i in range(n + 1):
        a = math.radians(a0 + (a1 - a0) * i / n); d = Vector((math.sin(a), 0, math.cos(a)))
        r.append((Vector((0, y, zc)) + d * R + Vector((0, rake * abs(math.sin(a)), 0)), -d))
    seam(t, r, **k)

def backing(corner, track, y, radius, width, rim, at=-.25, mat='Trim', nut=None, barrel=False):
    """Closes the rim from behind with a dark disc that turns with it. nut: how
    far out (against half the width) a wheel nut stands, for wheel(nut=False)"""
    sx = CORNERS[corner][0]; R = bpy.data.objects[f'RIM_{corner}_0']
    d = [R, cylinder('b', radius * rim * .935, .012, (sx * (track / 2 + width * at), y, radius), mat, 'x', 32)]
    if nut: d.append(cylinder('n', radius * rim * .11, .03, (sx * (track / 2 + width / 2 * nut - .015), y, radius), 'Metal', 'x', 8))
    n = join(d, 'tmp'); n.name = f'RIM_{corner}_0'
    if barrel:                                           # a dark barrel makes bright spokes stand out
        hub = Vector((sx * track / 2, y, radius)); r = radius * rim
        recolour(n, lambda p, q: math.hypot(p.y - hub.y, p.z - hub.z) > r * .86 and sx * (p.x - hub.x) < width / 2 * .66, mat)

def check(lock=15):
    """Says where bodywork touches a tyre, the front ones turned by `lock` both ways"""
    body = [o for o in bpy.context.scene.objects if o.type == 'MESH' and not o.name.startswith(('TYRE_', 'RIM_', 'DISC_'))]
    T = [(o.name, tree(o)) for o in body]
    for c in CORNERS:
        ob = bpy.data.objects[f'TYRE_{c}_0']; vs = [v.co for v in ob.data.vertices]
        mid = sum(vs, Vector()) / len(vs); seen = {}
        for a in ((-lock, 0, lock) if c[1] == 'F' else (0,)):
            bm = bmesh.new(); bm.from_mesh(ob.data)
            bm.transform(Matrix.Translation(mid) @ Matrix.Rotation(math.radians(a), 4, 'Z') @ Matrix.Translation(-mid)); t = BVHTree.FromBMesh(bm)
            ce = [f.calc_center_median() for f in bm.faces]; bm.free()
            for n, b in T:
                h = t.overlap(b)
                if h: seen.setdefault(n.split('.')[0], []).append((a, tuple(round(q, 2) for q in ce[h[0][0]])))
        if seen: print('NOTE touches', c, seen)

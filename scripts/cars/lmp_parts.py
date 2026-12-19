"""Helpers of the prototypes: bodies lofted through rails (smooth curves along the
car), and regions cut cleanly into a surface along a drawn outline (glass, lamps,
intakes, shut lines)."""
from kit import *
import numpy as np

# ── Curves along the car ─────────────────────────────────────────────────────
class Fn:
    """Smooth function through {y: value}: monotone cubic, then softened by sigma.
    Never overshoots the table."""
    def __init__(s, tab, sigma=0.03):
        ys = np.array(sorted(tab), float); v = np.array([tab[y] for y in sorted(tab)], float)
        s.a, s.b = ys[0], ys[-1]
        h = np.diff(ys); d = np.diff(v) / h; m = np.zeros(len(ys))
        if len(ys) > 2:
            for i in range(1, len(ys) - 1):
                if d[i - 1] * d[i] > 0:
                    w1 = 2 * h[i] + h[i - 1]; w2 = h[i] + 2 * h[i - 1]
                    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
            def end(h0, h1, d0, d1):
                e = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
                if e * d0 <= 0: return 0
                return 3 * d0 if d0 * d1 <= 0 and abs(e) > 3 * abs(d0) else e
            m[0] = end(h[0], h[1], d[0], d[1]); m[-1] = end(h[-1], h[-2], d[-1], d[-2])
        else: m[:] = d[0]
        n = max(50, int((s.b - s.a) / 0.002)); g = np.linspace(s.a, s.b, n)
        i = np.clip(np.searchsorted(ys, g, 'right') - 1, 0, len(h) - 1); t = (g - ys[i]) / h[i]
        f = (2 * t**3 - 3 * t**2 + 1) * v[i] + (t**3 - 2 * t**2 + t) * h[i] * m[i] + (-2 * t**3 + 3 * t**2) * v[i + 1] + (t**3 - t**2) * h[i] * m[i + 1]
        if sigma:
            st = g[1] - g[0]; k = min(int(3 * sigma / st), n - 2); q = np.exp(-0.5 * (np.arange(-k, k + 1) * st / sigma) ** 2); q /= q.sum()
            e = np.concatenate([2 * f[0] - f[k:0:-1], f, 2 * f[-1] - f[-2:-k - 2:-1]]); f = np.convolve(e, q, 'valid')
        s.g, s.f = g, f
    def __call__(s, y): return float(np.interp(y, s.g, s.f))

def fn(v, sigma=0.03):
    if callable(v): return v
    if isinstance(v, dict): return Fn(v, sigma)
    return lambda y, v=float(v): v

def fillet(P, r, seg, div, closed=True):
    """Polygon with rounded corners; r is how far from the corner the rounding
    starts. Returns points and, per point, the edge it begins."""
    n = len(P); out = []; own = []
    for k in range(n):
        p = P[k]; a = P[k - 1]; b = P[(k + 1) % n]
        la = np.linalg.norm(a - p); lb = np.linalg.norm(b - p)
        ta = min(r[k], la * .499); tb = min(r[k], lb * .499)
        pa = p + (a - p) * (ta / la if la > 1e-9 else 0); pb = p + (b - p) * (tb / lb if lb > 1e-9 else 0)
        s = seg[k]
        if s == 0: out.append(p); own.append(k)
        else:
            for i in range(s + 1):
                t = i / s; out.append((1 - t)**2 * pa + 2 * t * (1 - t) * p + t * t * pb); own.append(k if i >= s / 2 else (k - 1) % n)
        nb = min(r[(k + 1) % n], lb * .499) if seg[(k + 1) % n] else 0
        q0 = out[-1]; q1 = b + (p - b) * (nb / lb if lb > 1e-9 else 0)
        for i in range(1, div[k]): out.append(q0 + (q1 - q0) * i / div[k]); own.append(k)
    return out, own

def loft(name, rails, y0, y1, mat='Paint', sym=False, breaks=(), step=0.06, turn=10, warp=None, caps=(None, None), angle=32, sigma=0.03, mesh_only=False):
    """rails: [(x, z, r, seg, div, mat), …] each x, z, r a number, {y: value} or
    function of y; seg points in the rounding, div pieces to the next rail, mat of
    the strip to the next rail. sym: rails cover the left half from the bottom
    middle to the top middle. breaks: y where a rail jumps. warp(x, y, z) bends it."""
    R = []
    for q in rails:
        q = list(q) + [0, 0, 1, None][len(q) - 2:]
        R.append((fn(q[0], sigma), fn(q[1], sigma), fn(q[2], sigma), q[3], q[4], q[5] or mat))
    def ctrl(y):
        P = [np.array((a(y), b(y))) for a, b, *_ in R]; r = [c(y) for _, _, c, *_ in R]
        if sym: P += [p * (-1, 1) for p in P[-2:0:-1]]; r += r[-2:0:-1]
        return P, r
    seg = [q[3] for q in R]; div = [q[4] for q in R]; ms = [q[5] for q in R]
    if sym: seg += seg[-2:0:-1]; div = div[:-1] + div[:-1][::-1]; ms = ms[:-1] + ms[:-1][::-1]
    # stations, denser where the rails bend
    ys = []
    e = 1e-4; B = [y0] + sorted(b for b in breaks if y0 < b < y1) + [y1]
    for a, b in zip(B, B[1:]):
        a += 0 if a == y0 else e; b -= 0 if b == y1 else e
        g = np.linspace(a, b, max(8, int((b - a) / .004)))
        C = np.array([np.concatenate(ctrl(y)[0]) for y in g]).reshape(len(g), -1, 2)
        d = np.diff(C, axis=0); dy = np.diff(g)[:, None]
        th = np.stack([np.arctan2(d[:, :, 0], dy), np.arctan2(d[:, :, 1], dy)], -1)
        ds = np.sqrt(dy[:, 0]**2 + (d**2).sum(-1).max(1)) / step
        dt = np.abs(np.diff(th, axis=0)).max((1, 2)) / math.radians(turn)
        w = ds.copy(); w[:-1] += dt / 2; w[1:] += dt / 2
        c = np.concatenate([[0], np.cumsum(w)]); m = max(1, int(math.ceil(c[-1])))
        ys += list(np.interp(np.linspace(0, c[-1], m + 1), c, g))
    bm = bmesh.new(); rows = []; own = None; names = []
    def mi(m):
        if m not in names: names.append(m)
        return names.index(m)
    for y in ys:
        P, r = ctrl(y); pts, own = fillet(P, r, seg, div)
        rows.append([bm.verts.new(warp(p[0], y, p[1]) if warp else (p[0], y, p[1])) for p in pts])
    n = len(own)
    for a, b in zip(rows, rows[1:]):
        for k in range(n):
            f = bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k])); f.material_index = mi(ms[own[k]])
    for row, c in ((rows[0], caps[0]), (rows[-1], caps[1])):
        if c is not False: bm.faces.new(row).material_index = mi(c or mat)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=4e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=2e-4)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = _obj(name, me, names)
    return hard_edges(ob, angle)

def _obj(name, me, mats):
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob)
    for m in mats: me.materials.append(MAT[m])
    return ob

def arched(table, wheels, sigma=0.03):
    """Lower edge of a side with wheel arches: table as for Fn, wheels
    [(y, centre height, radius), …]. Give the breaks from arch_breaks()."""
    f = fn(table, sigma)
    def g(y):
        for yc, zc, r in wheels:
            if abs(y - yc) < r: return zc + math.sqrt(max(0, r * r - (y - yc)**2))
        return f(y)
    return g
def arch_breaks(wheels): return [yc + s * r for yc, _, r in wheels for s in (-1, 1)]

# ── Outlines cut into a surface ──────────────────────────────────────────────
def rounded(pts, r=0.02, seg=5):
    """Closed outline with rounded corners; a point may carry its own radius"""
    P = [np.array(p[:2], float) for p in pts]; rr = [p[2] if len(p) > 2 else r for p in pts]
    o, _ = fillet(P, rr, [seg if q else 0 for q in rr], [1] * len(P)); return np.array(o)

def sdf(poly, p):
    """Signed distance of the points p to the outline, negative inside"""
    a = poly; b = np.roll(poly, -1, 0); e = b - a; l = (e**2).sum(1) + 1e-18
    w = p[:, None, :] - a[None]; t = np.clip((w * e).sum(-1) / l, 0, 1)
    d = np.sqrt(((w - t[..., None] * e)**2).sum(-1)).min(1)
    c = (a[None, :, 1] > p[:, None, 1]) != (b[None, :, 1] > p[:, None, 1])
    with np.errstate(divide='ignore', invalid='ignore'):
        xi = a[None, :, 0] + (p[:, None, 1] - a[None, :, 1]) * e[None, :, 0] / np.where(e[None, :, 1] == 0, 1e-18, e[None, :, 1])
    ins = (c & (p[:, None, 0] < xi)).sum(1) % 2 == 1
    return np.where(ins, -d, d)

PROJ = {'side': lambda q: q[:, [1, 2]], 'top': lambda q: np.stack([np.abs(q[:, 0]), q[:, 1]], 1),
        'front': lambda q: np.stack([np.abs(q[:, 0]), q[:, 2]], 1)}

def _split(bm, f, faces):
    """Splits the faces along f = 0"""
    vs = list({v for x in faces for v in x.verts}); es = list({e for x in faces for e in x.edges})
    if not vs: return faces
    val = dict(zip(vs, f(np.array([v.co[:] for v in vs]))))
    for v in vs:
        if abs(val[v]) < 2e-4: val[v] = 0.0
    cross = [e for e in es if val[e.verts[0]] * val[e.verts[1]] < 0]
    if cross:
        A = np.array([e.verts[0].co[:] for e in cross]); B = np.array([e.verts[1].co[:] for e in cross])
        lo = np.zeros(len(cross)); hi = np.ones(len(cross)); s = np.sign([val[e.verts[0]] for e in cross])
        for _ in range(14):
            t = (lo + hi) / 2; q = np.sign(f(A + (B - A) * t[:, None])) == s
            lo = np.where(q, t, lo); hi = np.where(q, hi, t)
        for e, t in zip(cross, (lo + hi) / 2):
            _, v = bmesh.utils.edge_split(e, e.verts[0], float(t)); val[v] = 0.0
    todo = list(faces); out = []
    while todo:
        x = todo.pop(); L = list(x.verts); n = len(L); done = False
        z = [i for i in range(n) if val.get(L[i], 1) == 0.0]
        for a in range(len(z)):
            i = z[a]; j = z[(a + 1) % len(z)]
            if i == j: continue
            run = [(i + k) % n for k in range(1, (j - i) % n)]
            rest = [(j + k) % n for k in range(1, (i - j) % n)]
            if not run or not rest: continue
            sr = {val[L[k]] > 0 for k in run if val[L[k]]}; so = {val[L[k]] > 0 for k in rest if val[L[k]]}
            if len(sr) == 1 and so and so != sr:
                try: nf, _ = bmesh.utils.face_split(x, L[i], L[j])
                except ValueError: continue
                if nf: todo += [x, nf]; done = True; break
        if not done: out.append(x)
    return out

def region(ob, outline, mat, proj='side', where=lambda c, n: True, depth=0.0, border=0.0, border_mat='Trim', r=0.02, wall='Trim', grow=0.0, along=None):
    """Cuts the outline (drawn in side, top or front view) into the surface and
    gives the inside another material. depth sinks it, border puts a seal round it
    inside the outline. mat None: only the border, such as a shut line."""
    poly = rounded(outline, r) if not isinstance(outline, np.ndarray) else outline
    P = PROJ[proj]; f = lambda q: sdf(poly, P(q)) - grow
    bm = bmesh.new(); bm.from_mesh(ob.data)
    names = [m.name for m in ob.data.materials]
    def mi(m):
        if m not in names: names.append(m); ob.data.materials.append(MAT[m])
        return names.index(m)
    bm.normal_update()
    a = poly; e = np.roll(a, -1, 0) - a; L = np.hypot(*e.T); ok = L > 1e-7; a, e, L = a[ok], e[ok], L[ok]
    nx = np.roll(e, -1, 0); turn = e[:, 0] * nx[:, 1] - e[:, 1] * nx[:, 0]; s = np.sign(turn.sum())
    convex = (turn * s >= -1e-9).all(); no = np.stack([e[:, 1], -e[:, 0]], 1) * s / L[:, None]
    def mid(F): return np.array([x.calc_center_median()[:] for x in F])
    def clip(F, inset):
        """The part of the faces F inside the outline shrunk by inset, and the rest"""
        F = list(F); outside = []
        if not convex:
            g = lambda q: f(q) + inset; F = _split(bm, g, F); d = g(mid(F)) if F else []
            return [x for x, v in zip(F, d) if v < 0], [x for x, v in zip(F, d) if v >= 0]
        # straight cuts one after another, each only through what is still inside: corners come out exact
        for i in np.argsort(-L):
            if not F: break
            g = lambda q, i=i: (P(q) - a[i]) @ no[i] - grow + inset
            F = _split(bm, g, F)
            if not F: break
            d = g(mid(F)); outside += [x for x, v in zip(F, d) if v >= 0]; F = [x for x, v in zip(F, d) if v < 0]
        return F, outside
    lo, hi = poly.min(0) - grow - .001, poly.max(0) + grow + .001; F = []
    for x in bm.faces:
        if not where(x.calc_center_median(), x.normal): continue
        q = P(np.array([v.co[:] for v in x.verts]))
        if (q.max(0) >= lo).all() and (q.min(0) <= hi).all(): F.append(x)
    I, _ = clip(F, 0); I2 = I
    if border:
        I2, rim = clip(I, border)
        for x in rim: x.material_index = mi(border_mat)
    if mat:
        k = mi(mat)
        for x in I2: x.material_index = k
        if depth and I2:
            bm.normal_update()
            res = bmesh.ops.extrude_face_region(bm, geom=I2)
            nv = [g_ for g_ in res['geom'] if isinstance(g_, bmesh.types.BMVert)]
            nf = [g_ for g_ in res['geom'] if isinstance(g_, bmesh.types.BMFace)]
            mean = sum((x.normal * x.calc_area() for x in nf), Vector((0, 0, 0))).normalized()
            mvs = {v: mean for v in nv}
            for v in nv:
                nn = Vector((0, 0, 0))
                for x in v.link_faces:
                    if x in nf: nn += x.normal * x.calc_area()
                if nn.length > 1e-9: mvs[v] = nn.normalized()
            bmesh.ops.delete(bm, geom=[x for x in I2 if x.is_valid], context='FACES_ONLY') if any(x.is_valid for x in I2) else None
            s = set(nf); w = mi(wall)
            for x in {y_ for v in nv for y_ in v.link_faces} - s: x.material_index = w
            for v in nv: v.co += Vector(along) * depth if along else -mvs[v] * depth
            for x in {y_ for v in nv for y_ in v.link_faces} - s:
                for e in x.edges: e.smooth = False
    bm.normal_update(); bm.to_mesh(ob.data); bm.free()
    return len(I2)

def grid(name, rows, mat, closed=False, angle=35, smooth=True):
    """A surface through rows of points"""
    bm = bmesh.new(); V = [[bm.verts.new(p) for p in r] for r in rows]
    for a, b in zip(V, V[1:]):
        n = len(a)
        for k in range(n if closed else n - 1):
            q = (a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]); bm.faces.new(q)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    return from_bmesh(name, bm, mat, smooth, angle)

def sheet(name, rows, t, mat, angle=35, offset=0):
    """grid() with a thickness"""
    ob = grid(name, rows, mat, angle=angle); thicken(ob, t, offset); return hard_edges(ob, angle)

def both(ob): return [ob, mirrored(ob)]

def aero(name, span, chord, loc, angle=8, mat='Carbon', bow=0.0, twist=0.0, n=8, thick=.10, camber=.06):
    """Rear wing with a little shape: bow lifts (+) the middle, twist turns the tips."""
    N = 9; up = [0.5 - 0.5 * math.cos(math.pi * i / N) for i in range(N + 1)]
    th = lambda t: 5 * thick * (0.2969 * math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t**3 - 0.1015 * t**4)
    prof = [(t, -camber * 4 * t * (1 - t) + th(t)) for t in up] + [(t, -camber * 4 * t * (1 - t) - th(t)) for t in up[::-1][:-1]]
    rows = []
    for i in range(-n, n + 1):
        u = i / n; a = math.radians(angle + twist * u * u); b = bow * (1 - min(1, abs(u) / .55)**2 * (3 - 2 * min(1, abs(u) / .55)))
        row = []
        for t, h in prof:
            y, z = (t - .5) * chord, h * chord
            row.append((u * span / 2, loc[1] + y * math.cos(a) - z * math.sin(a), loc[2] + b + y * math.sin(a) + z * math.cos(a)))
        rows.append(row)
    bm = bmesh.new(); V = [[bm.verts.new(p) for p in r] for r in rows]
    for a, b in zip(V, V[1:]):
        for k in range(len(a)): bm.faces.new((a[k], a[(k + 1) % len(a)], b[(k + 1) % len(a)], b[k]))
    bm.faces.new(V[0]); bm.faces.new(V[-1])
    return from_bmesh(name, bm, mat, True, 45)

def fin(name, outline, t, mat='Paint', x=0.0, edge=0.006):
    """An upright sheet with bevelled rim"""
    return plate(name, [tuple(p) for p in outline], t, mat, 'yz', x, edge)

# ── Parts the prototypes share ───────────────────────────────────────────────
def mirror_pod(x, y, z, foot, w=.17, h=.085, d=.13, mat='Paint', stalk='Carbon'):
    """Left and right outside mirror: a drop-shaped housing on a flat stalk from foot"""
    g = lambda t: math.sqrt(max(0, 1 - (1 - t)**2.2))
    tab = [0, .08, .25, .5, .8, 1]
    W = Fn({y - d + d * t: max(.02, g(t)) * w / 2 for t in tab}, .004); H = Fn({y - d + d * t: max(.02, g(t)) * h / 2 for t in tab}, .004)
    ob = loft('mirror', [(lambda q: x - W(q), lambda q: z - H(q) * .8, .04, 3, 1), (lambda q: x + W(q), lambda q: z - H(q), .04, 3, 1),
                         (lambda q: x + W(q) * .9, lambda q: z + H(q), .04, 3, 1), (lambda q: x - W(q), lambda q: z + H(q) * .85, .04, 3, 1)],
              y - d, y, mat, step=.05, turn=25)
    region(ob, [(x - w * .40, z - h * .30), (x + w * .41, z - h * .38), (x + w * .36, z + h * .38), (x - w * .40, z + h * .32)], 'Glass', 'front', lambda c, n: n.y > .9, r=.012, border=0)
    s = tube('stalk', curve([foot, ((foot[0] * .4 + x * .6), (foot[1] + y - d * .5) / 2, foot[2] * .35 + z * .65 - .01), (x - w * .1, y - d * .45, z - h * .25)], 5), .011, stalk)
    return both(ob) + both(s)

def diffuser(y0, y1, z0, z1, w0, w1, strakes=(.2, .45, .7), side=True, drop=.02, mat='Carbon'):
    """Rising underfloor at the tail with its vertical strakes"""
    z = lambda t: z0 + (z1 - z0) * (t * t * .45 + t * .55)
    rows = [[((w0 + (w1 - w0) * i / 6) * u / 6, y0 + (y1 - y0) * i / 6, z(i / 6)) for u in range(-6, 7)] for i in range(7)]
    obs = [sheet('diff', rows, .014, mat)]
    xs = [s * x for x in strakes for s in (1, -1) if x] + ([w1 - .007, .007 - w1] if side else []) + ([0] if 0 in strakes else [])
    for x in xs:
        o = [(y0 + .04 + (y1 - y0 - .04) * i / 6, z((.04 + (y1 - y0 - .04) * i / 6) / (y1 - y0))) for i in range(7)]
        obs.append(plate('strake', o + [(y1 + .0, z0 + drop + .03), (y1 - .05, z0 - .0), (y0 + .1, z0 - .0)], .010, mat, 'yz', x))
    return obs

def louvres(ob, x0, x1, ys, w=.028, depth=.03, slant=.0, where=lambda c, n: n.z > .3):
    """Slots across the top of a fender"""
    for y in ys:
        region(ob, [(x0, y), (x1, y + slant), (x1, y + slant + w), (x0, y + w)], 'Trim', 'top', where, depth=depth, r=.011)

def clearance(deg=15):
    """Turns the tyres (fronts also by deg both ways) and says which part they touch"""
    from mathutils.bvhtree import BVHTree
    sc = bpy.context.scene; T = [o for o in sc.objects if o.name.startswith(('TYRE_', 'RIM_'))]
    rest = [(o.name, BVHTree.FromPolygons([o.matrix_world @ v.co for v in o.data.vertices], [tuple(p.vertices) for p in o.data.polygons]))
            for o in sc.objects if o.type == 'MESH' and not o.name.startswith(('TYRE_', 'RIM_', 'DISC_'))]
    for t in T:
        me = t.data; cs = [v.co for v in me.vertices]; c = sum(cs, Vector()) / len(cs)
        for a in ((-deg, -deg / 2, 0, deg / 2, deg) if t.name.split('_')[1][1] == 'F' else (0,)):
            M = Matrix.Rotation(math.radians(a), 3, 'Z'); b = BVHTree.FromPolygons([M @ (v - c) + c for v in cs], [tuple(p.vertices) for p in me.polygons])
            for n, r in rest:
                h = b.overlap(r)
                if h: p = me.polygons[h[0][0]].center; print(f'NOTE {t.name} at {a} deg touches {n} ({len(h)}) near {p.x:.2f} {p.y:.2f} {p.z:.2f}')
    print('NOTE clearance checked')

def helmet(x, y, z, r=.135):
    """A driver's helmet with a dark visor, looking forward, and shoulders below"""
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=28, v_segments=18, radius=1)
    for v in bm.verts:
        a = v.co.copy(); k = 1 - .16 * max(0, -a.z)                                 # narrower at the neck, chin forward
        v.co = (a.x * r * .92 * k, a.y * r * 1.10 * k - .03 * r * max(0, -a.z) * 4 * (a.y < 0), a.z * r * 1.02)
    h = from_bmesh('helmet', bm, 'Trim', angle=60); move(h, (x, y, z))
    region(h, [(y - .3, z - r * .12), (y - r * .12, z - r * .05), (y - r * .12, z + r * .30), (y - .3, z + r * .42)], 'Glass', 'side', border=.005, border_mat='LampHousing', r=.015)
    R = [(0, z - r * .8, .05), (.09, z - r * .85, .05), (.21, z - r * 1.35, .06), (.235, z - .42, .03), (0, z - .42, 0)]
    b = loft('shoulders', [(x + s * q, zz, rr, 3, 1) for s, L in ((1, R[1:4]), (-1, R[1:4][::-1])) for q, zz, rr in L], y - .05, y + .17, 'Trim', step=.1)
    return [h, b]

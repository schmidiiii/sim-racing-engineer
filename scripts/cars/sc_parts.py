"""Helpers for the stock cars (sc_): bodies drawn as rings around the car, and
windows, lamps, gaps and openings cut into that surface along clean lines.

skin() stacks plan outlines (bottom to top) and closes them with a top surface
z = top(x, y), so the nose, the tail and all corners have true plan curvature.
imprint() cuts an outline, seen from the side, the front or above, into the
surface, gives the inside another material and sinks it if wanted.
"""
from kit import *
import bisect as _b

def spl(*pts):
    """A smooth function through (x, value) points, never overshooting"""
    X = [p[0] for p in pts]; Y = [p[1] for p in pts]; n = len(X)
    if n == 1: return lambda x: Y[0]
    h = [X[i + 1] - X[i] for i in range(n - 1)]; d = [(Y[i + 1] - Y[i]) / h[i] for i in range(n - 1)]
    m = [d[0]] + [0 if d[i - 1] * d[i] <= 0 else (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i]) for i in range(1, n - 1)] + [d[-1]]
    def f(x):
        if x <= X[0]: return Y[0]
        if x >= X[-1]: return Y[-1]
        i = _b.bisect_right(X, x) - 1; t = (x - X[i]) / h[i]
        return Y[i] * (1 + 2 * t) * (1 - t) ** 2 + h[i] * m[i] * t * (1 - t) ** 2 + Y[i + 1] * t * t * (3 - 2 * t) + h[i] * m[i + 1] * t * t * (t - 1)
    return f

def lin(*pts):
    X = [p[0] for p in pts]; Y = [p[1] for p in pts]
    def f(x):
        if x <= X[0]: return Y[0]
        if x >= X[-1]: return Y[-1]
        i = _b.bisect_right(X, x) - 1; return Y[i] + (Y[i + 1] - Y[i]) * (x - X[i]) / (X[i + 1] - X[i])
    return f

def broken(v, sharp):
    """A smooth function through v[0], v[1], …, with a kink at the places in `sharp`"""
    cuts = [0, *sorted(sharp), len(v) - 1]; fs = [(b, spl(*[(k, v[k]) for k in range(a, b + 1)])) for a, b in zip(cuts, cuts[1:])]
    return lambda x: next((f for b, f in fs if x <= b), fs[-1][1])(x)

def step(a, b, x):
    t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t)

def lerp(a, b, t): return a + (b - a) * t

NF, NC, NR = 9, 9, 9
def outline(yf, yr, W, rf=.3, rr=.2, bf=.1, br=.05, rfy=None, rry=None, lf=.9, lr=.9, ns=80):
    """The left half of a plan outline, from the front middle round to the rear middle.
    W: half width, a number or a function of y; rf/rr: corner radii (rfy/rry along the car);
    bf/br: how far the ends bow back from middle to corner, fading out over lf/lr."""
    w = W if callable(W) else (lambda y: W)
    rfy = rfy or rf; rry = rry or rr
    Wf, Wr = w(yf + rfy), w(yr - rry); p = []
    for i in range(NF): p.append(((i / NF) * (1 - rf / Wf), yf))
    for i in range(NC):
        a = math.pi / 2 * i / NC; p.append((1 - rf / Wf * (1 - math.sin(a)), yf + rfy * (1 - math.cos(a))))
    for i in range(ns): p.append((1, lerp(yf + rfy, yr - rry, i / ns)))
    for i in range(NC):
        a = math.pi / 2 * i / NC; p.append((1 - rr / Wr * (1 - math.cos(a)), yr - rry * (1 - math.sin(a))))
    for i in range(NR + 1): p.append(((1 - i / NR) * (1 - rr / Wr), yr))
    out = []
    for u, y in p:
        y2 = y + bf * u * u * (1 - step(0, lf, y - yf)) - br * u * u * (1 - step(0, lr, yr - y))
        out.append((u * w(y2), y2))
    return out

class Skin:
    """levels: [(z, dict for outline()), …] from the bottom up, z a number or a function (x, y);
    the last one is where the side meets the shoulder, its z is taken from top.
    top: z of the upper surface as a function (x, y). rs: shoulder radius, a number or (side, front, rear).
    rows: how many rows between levels (one number each). straight: levels joined by straight lines.
    sharp: levels where the side has a feature line. spine: (y0, y1), where the rows of the top run together. warp: (x, y, z) -> (x, y, z) on the left half."""
    def __init__(s, name, levels, top, rs=.05, rows=None, mat='Paint', ns=80, arc=5, tops=9, spine=None, warp=None, straight=False, smooth=40, sharp=()):
        L = len(levels); s.L = L; s.ns = ns; s.top = top; s.warp = warp or (lambda x, y, z: (x, y, z))
        rs = rs if isinstance(rs, tuple) else (rs,) * 3
        outs = [outline(ns=ns, **d) for _, d in levels]; H = len(outs[0]); s.H = H
        last = outs[-1]; nrm = []
        for i in range(H):
            a, b = last[max(0, i - 1)], last[min(H - 1, i + 1)]; tx, ty = b[0] - a[0], b[1] - a[1]
            l = math.hypot(tx, ty); n = (ty / l, -tx / l)
            if i == 0: n = (0, -1)
            if i == H - 1: n = (0, 1)
            nrm.append(n)
        rad = [rs[0] * n[0] ** 2 + (rs[1] if n[1] < 0 else rs[2]) * n[1] ** 2 for n in nrm]
        lean = [0] * H
        def zat(k, i):
            z = levels[k][0]; x, y = outs[k][i]
            if k == L - 1: return top(x - nrm[i][0] * rad[i], y - nrm[i][1] * rad[i]) - rad[i] * (1 - math.sin(lean[i]))
            return z(x, y) if callable(z) else z
        for _ in range(2):                                         # how far the side leans in where the shoulder starts
            for i in range(H):
                p0, p1 = outs[L - 2][i], outs[L - 1][i]; run = (p0[0] - p1[0]) * nrm[i][0] + (p0[1] - p1[1]) * nrm[i][1]
                lean[i] = min(1.45, max(0, math.atan2(run, max(1e-3, zat(L - 1, i) - zat(L - 2, i)))))
        s.cols = []
        for i in range(H):
            pts = [(outs[k][i][0], outs[k][i][1], zat(k, i)) for k in range(L)]
            s.cols.append([lin(*[(k, p[a]) for k, p in enumerate(pts)]) if straight else broken([p[a] for p in pts], sharp) for a in range(3)])
        rows = rows or [4] * (L - 1); rings = []
        for k in range(L - 1):
            for j in range(rows[k]): rings.append([tuple(c(k + j / rows[k]) for c in s.cols[i]) for i in range(H)])
        for j in range(arc + 1):
            ring = []
            for i in range(H):
                a = lerp(lean[i], math.pi / 2, j / arc)
                x, y = last[i]; n = nrm[i]; r = rad[i] * (math.cos(lean[i]) - math.cos(a)); x -= n[0] * r; y -= n[1] * r
                ring.append((x, y, top(x, y) - rad[i] * (1 - math.sin(a)) if j else s.cols[i][2](L - 1)))
            rings.append(ring)
        yf, yr = last[0][1], last[-1][1]; sp = spine or (yf + .5, yr - .4); edge = rings[-1]
        for j in range(1, tops + 1):
            t = j / tops; ring = []
            for x, y, _ in edge:
                sy = min(sp[1], max(sp[0], y)); p = (lerp(x, 0, t), lerp(y, sy, t)); ring.append((p[0], p[1], top(*p)))
            rings.append(ring)
        bm = bmesh.new(); rl = []
        for ring in rings:
            le = []; ri = []
            for i, p in enumerate(ring):
                q = s.warp(*p); q = (0 if i in (0, H - 1) else q[0], q[1], q[2]); v = bm.verts.new(q); le.append(v)
                ri.append(v if abs(q[0]) < 1e-6 else bm.verts.new((-q[0], q[1], q[2])))
            rl.append((le, ri))
        def face(q, flip):
            q = [v for i, v in enumerate(q) if v not in q[:i]]
            if len(q) >= 3: bm.faces.new(q[::-1] if flip else q)
        for (l0, r0), (l1, r1) in zip(rl, rl[1:]):
            for i in range(H - 1):
                face([l0[i], l0[i + 1], l1[i + 1], l1[i]], False); face([r0[i], r0[i + 1], r1[i + 1], r1[i]], True)
        l, r = rl[0]
        for i in range(H - 1): face([l[i], r[i], r[i + 1], l[i + 1]], False)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-4)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
        s.ob = from_bmesh(name, bm, mat, angle=smooth)
    def at(s, u, t):
        """A point of the side: u 0…1 across the front, …2 round the corner, …3 along the side,
        …4 round the rear corner, …5 across the rear; t counts the levels"""
        N = [NF, NC, s.ns, NC, NR]; k = min(4, int(u)); i = sum(N[:k]) + (u - k) * N[k]; a = int(min(i, s.H - 2)); f = i - a
        p = [lerp(s.cols[a][c](t), s.cols[a + 1][c](t), f) for c in range(3)]; return s.warp(*p)
    def line(s, u0, t0, u1, t1, n=8, drop=0):
        """Points along a line in the side's own coordinates, as at() counts them"""
        return [s.at(lerp(u0, u1, j / n), lerp(t0, t1, j / n)) for j in range(n + (0 if drop else 1))]

# ── Cutting outlines into a surface ──────────────────────────────────────────
_AX = {'x': (1, 2, 0), 'y': (0, 2, 1), 'z': (0, 1, 2)}
def _inside(p, poly):
    c = False; n = len(poly); x, y = p
    for i in range(n):
        (x1, y1), (x2, y2) = poly[i], poly[i - 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
    return c

def imprint(ob, poly2, axis, side, mat, sink=0, wall='Trim', facing=.12, along=False, where=None, only=('Paint',)):
    """poly2: outline as seen along `axis` ('x': (y, z), 'y': (x, z), 'z': (x, y)); side: which way the
    surface faces, 1 or -1. sink: how deep the inside goes, its border in `wall`; along: straight along the axis, not square to the surface. only: change only faces
    of these materials (paint, so that the wheel wells behind a lamp stay as they are); where(centre): further condition."""
    if mat and MAT[mat].name not in [m.name for m in ob.data.materials]: ob.data.materials.append(MAT[mat])
    if sink and MAT[wall].name not in [m.name for m in ob.data.materials]: ob.data.materials.append(MAT[wall])
    names = [m.name for m in ob.data.materials]
    P = []
    for p in poly2:
        if not P or math.hypot(p[0] - P[-1][0], p[1] - P[-1][1]) > 1e-4: P.append((p[0], p[1]))
    if math.hypot(P[0][0] - P[-1][0], P[0][1] - P[-1][1]) < 1e-4: P.pop()
    a, b, d = _AX[axis]; e = 1e-4
    bm = bmesh.new(); bm.from_mesh(ob.data); bm.normal_update()
    def box2(f):
        A = [v.co[a] for v in f.verts]; B = [v.co[b] for v in f.verts]; return min(A), max(A), min(B), max(B)
    def hit(f, r):
        q = box2(f); return q[0] <= r[1] + e and q[1] >= r[0] - e and q[2] <= r[3] + e and q[3] >= r[2] - e
    ok = lambda f: f.normal[d] * side > facing and (where is None or where(f.calc_center_median())) and (only is None or names[f.material_index] in only)
    R = (min(p[0] for p in P), max(p[0] for p in P), min(p[1] for p in P), max(p[1] for p in P))
    cand = {f for f in bm.faces if ok(f) and hit(f, R)}
    for i in range(len(P)):
        p, q = P[i], P[(i + 1) % len(P)]
        r = (min(p[0], q[0]), max(p[0], q[0]), min(p[1], q[1]), max(p[1], q[1]))
        fs = [f for f in cand if hit(f, r)]
        if not fs: continue
        co = Vector((0, 0, 0)); co[a], co[b] = p; no = Vector((0, 0, 0)); no[a], no[b] = q[1] - p[1], p[0] - q[0]
        if no.length < 1e-9: continue
        no.normalize()
        geom = list({v for f in fs for v in f.verts}) + list({g for f in fs for g in f.edges}) + fs
        out = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no, dist=1e-5)
        cand = {f for f in cand if f.is_valid} | {g for g in out['geom'] if isinstance(g, bmesh.types.BMFace)}
    inn = []
    for f in cand:
        if not f.is_valid or not ok(f): continue
        c = f.calc_center_median()
        if _inside((c[a], c[b]), P): inn.append(f)
    if mat:
        for f in inn: f.material_index = names.index(mat)
    if sink and inn:
        nv = {}
        for f in inn:
            for v in f.verts: nv[v] = nv.get(v, Vector()) + f.normal * f.calc_area()
        new = {v: bm.verts.new(v.co - (Vector([side * (i == d) for i in range(3)]) if along else n.normalized()) * sink) for v, n in nv.items()}
        S = set(inn)
        rim = [(l.vert, l.link_loop_next.vert) for f in inn for l in f.loops if not any(g in S for g in l.edge.link_faces if g is not f)]
        for f in inn: bm.faces.new([new[v] for v in f.verts]).material_index = f.material_index
        bmesh.ops.delete(bm, geom=inn, context='FACES')
        for p, q in rim: bm.faces.new((p, q, new[q], new[p])).material_index = names.index(wall)
    if not inn: print('NOTE imprint found nothing', axis, side, mat, R)
    for f in bm.faces: f.smooth = True
    bm.to_mesh(ob.data); bm.free()
    return len(inn)

def both(ob, poly2, axis, mat, side=None, **k):
    """imprint() on both sides of the car"""
    if axis == 'x':
        for s in (1, -1): imprint(ob, poly2, 'x', s, mat, **k)
    else:
        imprint(ob, poly2, axis, side, mat, **k); imprint(ob, [(-p[0], p[1]) for p in poly2][::-1], axis, side, mat, **k)

def strip(points, w):
    """A line as a thin outline, for panel gaps"""
    P = [Vector(p) for p in points]; L = []; R = []
    for i, p in enumerate(P):
        t = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized(); n = Vector((-t.y, t.x)) * w / 2; L.append(tuple(p + n)); R.append(tuple(p - n))
    return L + R[::-1]

def gap(ob, points, axis, w=.007, sides=(1, -1), side=1, mat='Trim', **k):
    """A panel gap along the points, one strip per stretch"""
    pts = [tuple(p) for p in points]
    if axis == 'x':
        for s in sides: imprint(ob, strip(pts, w), 'x', s, mat, only=('Paint',), **k)
    else: imprint(ob, strip(pts, w), axis, side, mat, only=('Paint',), **k)

def rrect(x0, x1, y0, y1, r, n=4, skew=0, taper=0):
    """A rectangle with round corners; skew leans it, taper narrows its upper end"""
    r = min(r, (x1 - x0) / 2.01, (y1 - y0) / 2.01); out = []
    for cx, cy, a0 in ((x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180), (x1 - r, y0 + r, 270)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n); out.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    m = (x0 + x1) / 2
    return [(m + (x - m) * (1 - taper * (y - y0) / (y1 - y0)) + skew * (y - y0) / (y1 - y0), y) for x, y in out]

def rounded(poly2, r, n=4):
    """Rounds the corners of an outline. r: a number or one per corner"""
    P = [Vector(p[:2]) for p in poly2]; out = []
    for i, p in enumerate(P):
        rr = r[i] if isinstance(r, (list, tuple)) else r
        if not rr: out.append(tuple(p)); continue
        a, b = P[i - 1] - p, P[(i + 1) % len(P)] - p; d = min(rr, a.length * .49, b.length * .49)
        A, B = p + a.normalized() * d, p + b.normalized() * d
        for j in range(n + 1):
            t = j / n; out.append(tuple(A * (1 - t) ** 2 + p * 2 * t * (1 - t) + B * t * t))
    return out

def archcut(ob, poly2, x0, x1, mat='Trim'):
    """Cuts a wheel arch of any outline (y, z) into both sides, from x0 out to x1"""
    for s in (1, -1):
        n = len(poly2); v = [(s * x0, *p) for p in poly2] + [(s * x1, *p) for p in poly2]
        f = [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        cut(ob, poly('arch', v, f, mat))

def archline(y, r, z, foot=0, zb=-.1, flat=1.0, n=28, front=0, back=0):
    """A round wheel arch: centre y, z, radius r, straight down to zb; front/back push the feet out;
    flat < 1 lowers the crown"""
    p = [(y - r - front, zb)]
    for i in range(n + 1):
        a = math.pi * i / n; p.append((y - r * math.cos(a), z + r * flat * math.sin(a)))
    return p + [(y + r + back, zb)]

def cast(ob, a, b, axis, side, out=0.0):
    """The point of the surface seen along `axis` from `side` at (a, b), `out` in front of it"""
    i, j, d = _AX[axis]; o = Vector((0, 0, 0)); o[i], o[j], o[d] = a, b, side * 9; v = Vector((0, 0, 0)); v[d] = -side
    ok, loc, n, _ = ob.ray_cast(o, v)
    if not ok: print('NOTE cast missed', axis, side, a, b); return (0, 0, 0)
    loc[d] += side * out; return tuple(loc)

def under(ob, z, mat='Trim', y0=-9):
    """Everything that faces down below z becomes underbody"""
    recolour(ob, lambda p, n: n.z < -.8 and (p.z < z and p.y > y0 or p.z < .2), mat)

def lip(d, grow, z, th, yend, mat='Carbon', name='splitter', inner=None, round_=0.0):
    """A splitter: the front of outline `d` grown outwards, back to yend"""
    o = dict(d); o['yf'] = d['yf'] - grow; W = d['W']
    o['W'] = (lambda y: W(y) + grow * .6) if callable(W) else W + grow * .6
    h = [p for p in outline(**o) if p[1] < yend]; h.append((h[-1][0], yend))
    return plate(name, h + [(-x, y) for x, y in h[::-1] if x > 1e-6], th, mat, 'xy', z, round_)

def ribbon(name, pts, w, h, mat):
    """A flat bar of width w (across) and thickness h through points, for nets and trims; bars are boxes"""
    obs = []
    for p, q in zip(pts, pts[1:]):
        obs.append(tube(name, [p, q], w, mat, 4))
    return obs

def sheet(name, rows, mat, t=0, smooth=True, angle=40):
    """A surface through rows of points, t thick"""
    n = len(rows[0]); v = [p for r in rows for p in r]
    f = [(i * n + k, i * n + k + 1, (i + 1) * n + k + 1, (i + 1) * n + k) for i in range(len(rows) - 1) for k in range(n - 1)]
    ob = poly(name, v, f, mat, smooth)
    if t: thicken(ob, t, 0); hard_edges(ob, angle)
    return ob

def finish_shading(*obs, angle=38):
    for o in obs: hard_edges(o, angle)

# ── Shared between the cars ──────────────────────────────────────────────────
yz = lambda P: [(p[1], p[2]) for p in P]
xz = lambda P: [(p[0], p[2]) for p in P]
xy = lambda P: [(p[0], p[1]) for p in P]
mir = lambda P: [(-p[0], *p[1:]) for p in P[::-1]]
circle = lambda x, y, r, n=20: [(x + r * math.cos(2 * math.pi * i / n), y + r * math.sin(2 * math.pi * i / n)) for i in range(n)]

def net(cab, u0, u1, t0, t1, nu=8, nt=6, lean=.012, r=.0095, inn=.012, mat='RimMetal'):
    """Webbing across a side opening, given in the cabin's own coordinates, on the driver's left"""
    f = lambda u, t: (lambda p: (p[0] - inn, p[1], p[2] - .004))(cab.at(u, t))
    for i in range(1, nu): u = lerp(u0, u1, i / nu); tube('net', [f(u, lerp(t0, t1, j / 3)) for j in range(4)], r, mat, 4)
    for i in range(nt): t = lerp(t0, t1, (i + .5) / nt); tube('net', [f(lerp(u0, u1, j / 5), t) for j in range(6)], r, mat, 4)

def slats(ob, zs, dy=.02, r=.006, mat='Carbon', zref=.40, side=-1):
    """Bars across an opening in the nose: zs = [(z, half width), …], set back dy from the surface at zref"""
    for z, w in zs: tube('bar', [(x, cast(ob, x, zref, 'y', side)[1] - side * dy, z) for x in [w * i / 6 for i in range(-6, 7)]], r, mat, 4)

def steel(corner, track, y, radius, width, rim, holes=8, hole=.135, mat='RimMetal', lugs=5, dish=.45, cap=False, hub='Metal', segments=48):
    """A pressed steel wheel: deep rim, a dished face with round holes, wheel nuts round the hub"""
    wheel(corner, track, y, radius, width, rim=rim, style='steel', nut=False, segments=segments)
    bpy.data.objects.remove(bpy.data.objects[f'RIM_{corner}_0'], do_unlink=True)
    sx = CORNERS[corner][0]; w = width / 2; r = radius * rim; from kit import _lathe
    f = w * (1 - dish)
    lipp = [(-w * .86, r), (-w * .8, r * .93), (f - .01, r * .90), (w * .80, r * .915), (w * .90, r * .95), (w * .93, r * 1.0), (w * .88, r * 1.02), (w * .86, r)]
    parts = [_lathe('r', lipp, mat, segments, sx)]
    face = _lathe('f', [(f - .03, .0005), (f - .03, r * .91), (f, r * .91), (f + .012, r * .80), (f + .016, r * .55), (f + .004, r * .42), (f + .010, r * .36), (f + .010, .0005)], mat, 40, sx)
    for i in range(holes):
        a = 2 * math.pi * i / holes; t = cylinder('h', r * hole, .2, (sx * f, r * .68 * math.sin(a), r * .68 * math.cos(a)), 'Trim', 'x', 12); cut(face, t)
    parts.append(hard_edges(face, 38))
    if cap: parts.append(_lathe('cap', [(f + .005, r * .20), (f + .045, r * .19), (f + .055, r * .14), (f + .058, .0005)], hub, 16, sx))
    else: parts.append(_lathe('hub', [(f + .005, r * .17), (f + .035, r * .16), (f + .04, r * .12), (f + .04, .0005)], hub, 16, sx))
    for i in range(lugs):
        a = 2 * math.pi * (i + .5) / lugs; parts.append(cylinder('lug', r * .052, .03, (sx * (f + .018), r * .28 * math.sin(a), r * .28 * math.cos(a)), hub, 'x', 6))
    move(join(parts, f'RIM_{corner}_0'), (sx * track / 2, y, radius))

def blade(name, top, half, y, h, rake=.4, bow=.05, drop=.12, n=16, t=.008, mat='Carbon', stays=(), fall=.10):
    """A spoiler standing on the tail. y: where it stands in the middle, rake: how far it leans back"""
    def at(u, k): yy = y - bow * u * u; x = u * half; return (x, yy + k * rake, top(x, yy - .03) - .012 + k * (1 - drop * abs(u) ** 6))
    sheet(name, [[at(-1 + 2 * i / n, h * k / 4) for i in range(n + 1)] for k in range(5)], mat, t)
    for x in stays:
        _, yy, z = at(x / half, 0); plate('stay', [(yy - fall, z + .008), (yy, z), (yy + h * .8 * rake, z + h * .8)], .008, at=x)

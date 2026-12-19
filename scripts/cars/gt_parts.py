"""Helpers of the four GT cars: bodies lofted through feature lines, windows and lamps
as panels that follow the body with exact borders, openings, and clean shading after cuts."""
import numpy as np
import kit
from kit import *
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform, intersect_point_tri, delaunay_2d_cdt

# -- Lines along the car ------------------------------------------------------
def line(keys, soft=.035):
    """A smooth function through (y, value) keys without overshoot; soft rounds its kinks"""
    if isinstance(keys, (int, float)): return lambda y, v=float(keys): v
    if callable(keys): return keys
    X = np.array([k[0] for k in keys], float); Y = np.array([k[1] for k in keys], float)
    n = len(X); h = np.diff(X); d = np.diff(Y) / h; m = np.zeros(n)
    if n == 2: m[:] = d[0]
    else:
        for i in range(1, n - 1):
            if d[i - 1] * d[i] > 0:
                a, b = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]; m[i] = (a + b) / (a / d[i - 1] + b / d[i])
        m[0], m[-1] = d[0], d[-1]
    xs = np.linspace(X[0] - .3, X[-1] + .3, int((X[-1] - X[0] + .6) / .005) + 1)
    j = np.clip(np.searchsorted(X, xs) - 1, 0, n - 2); t = np.clip((xs - X[j]) / h[j], 0, 1); H = h[j]
    v = (2*t**3 - 3*t**2 + 1) * Y[j] + (t**3 - 2*t**2 + t) * H * m[j] + (-2*t**3 + 3*t**2) * Y[j+1] + (t**3 - t**2) * H * m[j+1]
    v = v + np.where(xs < X[0], (xs - X[0]) * m[0], 0) + np.where(xs > X[-1], (xs - X[-1]) * m[-1], 0)
    if soft:
        s = soft / .005; k = np.arange(-int(3*s), int(3*s) + 1); w = np.exp(-k*k / (2*s*s)); w /= w.sum()
        pad = len(k) // 2
        ext = np.concatenate([v[0] + (v[1]-v[0]) * np.arange(-pad, 0), v, v[-1] + (v[-1]-v[-2]) * np.arange(1, pad + 1)])
        v = np.convolve(ext, w, 'valid')
    return lambda y: float(np.interp(y, xs, v))

def smooth(t): t = min(1, max(0, t)); return t * t * (3 - 2 * t)

MASTERS = []       # meshes whose shading the finished panels take over

class Loft:
    """rows: feature lines from the sill up to the middle of the top, each
    dict(x=keys, z=keys, r=rounding there, b=bulge of the panel up to the next line).
    The last one is the centre line (x = 0). nose, tail: how the two ends are
    rounded off. warp(x, y, z) -> y bends the ends in plan and in profile."""
    def __init__(self, name, rows, y0, y1, step=.066, nf=4, ne=4, nose=.05, tail=.04, warp=None, mat='Paint', cols=3, keep=()):
        self.name, self.rows, self.y0, self.y1, self.warp = name, rows, y0, y1, warp
        self.R = [(line(r.get('x', 0)), line(r['z']), line(r.get('r', .03)), line(r.get('b', 0))) for r in rows]
        want = set(keep)
        for r in rows:
            for q in ('x', 'z'):
                if isinstance(r.get(q), (list, tuple)): want |= {round(k[0], 4) for k in r[q]}
        want = sorted(want)
        th = [i * math.pi / 2 / 4 for i in range(5)]
        head = [(y0 + nose * (1 - math.cos(t)), nose * (1 - math.sin(t))) for t in th] if nose else [(y0, 0)]
        foot = [(y1 - tail * (1 - math.cos(t)), tail * (1 - math.sin(t))) for t in th][::-1] if tail else [(y1, 0)]
        mid = [head[-1][0]] + [y for y in want if head[-1][0] + .02 < y < foot[0][0] - .02] + [foot[0][0]]
        ysl = []
        for a, b in zip(mid, mid[1:]):
            c = max(1, math.ceil((b - a) / step - .01)); ysl += [a + (b - a) * i / c for i in range(c)]
        ring = []
        for y, ins in head + [(y, 0) for y in ysl[1:]] + foot:
            P, self.idx = self.section(y, nf, ne)
            if ins:
                Q = []
                for i, p in enumerate(P):
                    a = P[max(0, i - 1)]; b = P[min(len(P) - 1, i + 1)]
                    t = np.array(b) - np.array(a); t /= (np.linalg.norm(t) or 1); nrm = np.array((t[1], -t[0]))
                    q = np.array(p) - nrm * ins
                    if i == 0: q = np.array((p[0] - ins, p[1] + ins * .2))
                    if i == len(P) - 1: q[0] = 0
                    Q.append((max(0, q[0]), q[1]))
                for _ in range(40):                          # relax points that overtook each other
                    moved = False
                    for i in range(1, len(Q) - 1):
                        o = np.array(P[i+1]) - np.array(P[i]); q = np.array(Q[i+1]) - np.array(Q[i])
                        if o @ q < .15 * (o @ o):
                            m = (np.array(Q[i-1]) + np.array(Q[min(i+2, len(Q)-1)])) / 2; w = o * .12
                            Q[i] = tuple(m - w); Q[i+1] = tuple(m + w) if i + 1 < len(Q) - 1 else Q[i+1]; moved = True
                    if not moved: break
                P = [(max(0, x), z) for x, z in Q]
            ring.append([self.at(x, y, z) for x, z in P])
        self.ring = ring; self._bvh = None
        self.ob = self._mesh(ring, cols, mat)
        self.master = self.ob.data.copy(); MASTERS.append(self.master)
        check(self)
    def at(self, x, y, z): return (x, self.warp(abs(x), y, z) if self.warp else y, z)
    def section(self, y, nf, ne):
        R = self.R; m = len(R) - 1
        V = [np.array((r[0](y), r[1](y))) for r in R]; V[m][0] = 0
        ctrl = []
        for i in range(m):
            a, b = V[i], V[i + 1]; t = b - a; L = np.linalg.norm(t) or 1e-6; n = np.array((t[1], -t[0])) / L
            c = (a + b) / 2 + n * 2 * min(R[i][3](y), .07 * L)
            if i == m - 1: c = np.array((a[0] * .5, b[1]))
            ctrl.append((a, c, b, L))
        bez = lambda e, t: (1-t)**2 * e[0] + 2*t*(1-t) * e[1] + t*t * e[2]
        tan = lambda e, t: (lambda q: q / (np.linalg.norm(q) or 1))((1-t) * (e[1]-e[0]) + t * (e[2]-e[1]))
        d = [0] + [min(R[i][2](y), .47 * ctrl[i-1][3], .47 * ctrl[i][3]) for i in range(1, m)] + [0]
        P = []; idx = {}
        for i in range(m):
            e = ctrl[i]; t0, t1 = d[i] / e[3], 1 - d[i+1] / e[3]
            if i == 0: P.append(bez(e, 0)); idx[0] = (0, 0)
            for k in range(1, ne + 1): P.append(bez(e, t0 + (t1 - t0) * k / ne))
            if i < m - 1:
                f = ctrl[i+1]; u = d[i+1] / f[3]
                A, B = bez(e, t1), bez(f, u); T0, T1 = tan(e, t1), tan(f, u)
                h = d[i+1] * .6; s = len(P) - 1
                for k in range(1, nf + 1):
                    t = k / nf; P.append((1-t)**3 * A + 3*t*(1-t)**2 * (A + T0*h) + 3*t*t*(1-t) * (B - T1*h) + t**3 * B)
                idx[i+1] = (s, len(P) - 1)
        idx[m] = (len(P) - 1,) * 2
        P[-1][0] = 0
        return [(max(0, p[0]), p[1]) for p in P], idx
    def _mesh(self, ring, C, mat):
        bm = bmesh.new(); G = []
        for row in ring:
            l = [bm.verts.new(p) for p in row]; r = [bm.verts.new((-p[0], p[1], p[2])) for p in row[:-1]] + [l[-1]]
            G.append((l, r))
        def f(*q):
            s = []
            for v in q:
                if v not in s: s.append(v)
            if len(s) > 2:
                try: bm.faces.new(s)
                except ValueError: pass
        for (a, b), (c, d) in zip(G, G[1:]):
            for k in range(len(a) - 1): f(a[k], a[k+1], c[k+1], c[k]); f(b[k], d[k], d[k+1], b[k+1])
        def rung(l, r):
            return [l] + [bm.verts.new([l.co[i] + (r.co[i] - l.co[i]) * j / C for i in range(3)]) for j in range(1, C)] + [r]
        def bent(row, end):                                  # the face bends with the plan curve
            if self.warp:
                for v in row[1:-1]: v.co.y = self.warp(abs(v.co.x), self.y0 if end == 0 else self.y1, v.co.z)
        fl = [rung(l[0], r[0]) for l, r in G]
        bent(fl[0], 0); bent(fl[-1], -1)
        for a, b in zip(fl, fl[1:]):
            for j in range(C): f(a[j], b[j], b[j+1], a[j+1])
        for end in (0, -1):                                  # the flat ends: triangles between outline and a grid
            l, r = G[end]; out = fl[end] + r[1:-1] + l[:0:-1]
            p = [Vector((v.co.x, v.co.z)) for v in out]; n = len(p); g = .075
            lo = [min(q[a] for q in p) for a in (0, 1)]; hi = [max(q[a] for q in p) for a in (0, 1)]
            for a in range(-int(hi[0] / g), int(hi[0] / g) + 1):
                for b in range(1, int((hi[1] - lo[1]) / g) + 1):
                    q = Vector((a * g, lo[1] + b * g)); inside = False
                    for u, v in zip(p[:n], p[1:n] + p[:1]):
                        if (u.y > q.y) != (v.y > q.y) and q.x < (v.x - u.x) * (q.y - u.y) / (v.y - u.y) + u.x: inside = not inside
                    if inside and min((q - u).length for u in p[:n]) > g * .45: p.append(q)
            co, _, faces, ov, _, _ = delaunay_2d_cdt(p, [], [list(range(n))], 1, 1e-7)
            vs = []
            for c, o in zip(co, ov):
                k = next((x for x in o if x < n), None)
                if k is not None: vs.append(out[k]); continue
                y = self.y0 if end == 0 else self.y1
                vs.append(bm.verts.new((c.x, self.warp(abs(c.x), y, c.y) if self.warp else y, c.y)))
            for t in faces: f(*(vs[x] for x in t))
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.triangulate(bm, faces=bm.faces, quad_method='SHORT_EDGE')     # so that every panel taken from it has the same facets
        ob = from_bmesh(self.name, bm, mat, angle=40)
        bm = bmesh.new(); bm.from_mesh(ob.data)               # the kit's recalculation can turn a body inside out
        if bm.calc_volume(signed=True) < 0: bmesh.ops.reverse_faces(bm, faces=bm.faces); bm.to_mesh(ob.data)
        bm.free(); return ob
    def track(self, i, side='mid', y0=-9, y1=9):
        """The 3D course of feature line i: 'lo' below its rounding, 'hi' past it"""
        a, b = self.idx[i]; k = {'lo': a, 'hi': b, 'mid': (a + b) // 2}[side]
        return [r[k] for r in self.ring if y0 <= r[k][1] <= y1]

def bvh(L):
    if L._bvh is None:
        L._bvh = BVHTree.FromPolygons([v.co for v in L.master.vertices], [tuple(p.vertices) for p in L.master.polygons])
    return L._bvh

def surface(L, frm, d):
    """Where a ray first meets the uncut body"""
    return bvh(L).ray_cast(Vector(frm), Vector(d).normalized())[0]

# -- Outlines -----------------------------------------------------------------
def rnd(pts, r=.02, n=4):
    """Rounds the corners of an outline; r one number or one for each corner"""
    out = []; N = len(pts)
    for i in range(N):
        p = np.array(pts[i], float); a = np.array(pts[i-1], float) - p; b = np.array(pts[(i+1) % N], float) - p
        la, lb = np.linalg.norm(a), np.linalg.norm(b); d = min(r[i] if isinstance(r, (list, tuple)) else r, la * .48, lb * .48)
        if d < 1e-4: out.append(tuple(p)); continue
        A, B = p + a / la * d, p + b / lb * d
        for k in range(n + 1):
            t = k / n; out.append(tuple((1-t)**2 * A + 2*t*(1-t) * p + t*t * B))
    return out

def area(p): return sum(a[0]*b[1] - b[0]*a[1] for a, b in zip(p, p[1:] + p[:1])) / 2

def grow(pts, d):
    """The outline moved outwards by d (inwards when negative)"""
    s = 1 if area(pts) > 0 else -1; N = len(pts); out = []
    for i in range(N):
        a, p, b = (np.array(pts[j % N], float) for j in (i-1, i, i+1))
        u, v = p - a, b - p; u /= np.linalg.norm(u) or 1; v /= np.linalg.norm(v) or 1
        n1, n2 = np.array((u[1], -u[0])) * s, np.array((v[1], -v[0])) * s; m = n1 + n2; m /= np.linalg.norm(m) or 1
        out.append(tuple(p + m * d / max(.45, float(m @ n1))))
    return out

def ribbon(points, widths):
    """Outline of a band along a line, for swan necks, blades and frames"""
    P = [np.array(p, float) for p in points]; L, R = [], []
    if not isinstance(widths, (list, tuple)): widths = [widths] * len(P)
    for i, p in enumerate(P):
        t = P[min(i+1, len(P)-1)] - P[max(0, i-1)]; t /= np.linalg.norm(t); n = np.array((-t[1], t[0])) * widths[i] / 2
        L.append(tuple(p + n)); R.append(tuple(p - n))
    return L + R[::-1]

def c2(pts, steps=6):
    """A smooth line in the plane"""
    return [(p[0], p[1]) for p in curve([(a, b, 0) for a, b in pts], steps)]

# Directions to look from (u, v, n): outlines lie in (u, v), n points towards the viewer
def look(tilt, rear=False):
    """From the front (0 degrees) up to straight above (90), or from behind"""
    a = math.radians(tilt); s = 1 if rear else -1
    return Vector((1, 0, 0)), Vector((0, -s * math.sin(a), math.cos(a))), Vector((0, s * math.cos(a), math.sin(a)))
SIDE = (Vector((0, 1, 0)), Vector((0, 0, 1)), Vector((1, 0, 0)))
FRONT, REAR = look(0), look(0, True)
TOP = (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))

def flat(pts3, fr): return [(Vector(p).dot(fr[0]), Vector(p).dot(fr[1])) for p in pts3]

def prism(outline, fr, a, b, mat='Trim', taper=0.0):
    """Closed block over an outline (or several that do not touch), from depth a to
    depth b along the view direction; taper narrows its inner end"""
    if isinstance(outline[0][0], (tuple, list)): return join([prism(o, fr, a, b, mat, taper) for o in outline], 'prism')
    inner = grow(outline, -taper) if taper else outline
    u, v, n = fr; N = len(outline); a, b = min(a, b), max(a, b)
    V = [u*p[0] + v*p[1] + n*a for p in inner] + [u*p[0] + v*p[1] + n*b for p in outline]
    return poly('prism', V, [tuple(range(N))[::-1], tuple(range(N, 2*N))] + [(i, (i+1) % N, N + (i+1) % N, N+i) for i in range(N)], mat)

# -- Panels, openings ---------------------------------------------------------
def panel(L, outline, fr, mat, lift=.003, near=3, far=0, skirt=.006, both=False, name='panel', facing=.05):
    """A piece of the body's own surface, cut to the outline, raised by lift and
    given another material. Depths near ... far limit where along the view it is taken."""
    me = L.master.copy(); bm = bmesh.new(); bm.from_mesh(me); bm.normal_update()
    if lift:
        for v, c in [(v, v.co + v.normal * lift) for v in bm.verts]: v.co = c
    bm.to_mesh(me); bm.free(); me.materials.clear(); me.materials.append(MAT[mat])
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob)
    cut(ob, prism(outline, fr, far, near, 'Metal' if mat != 'Metal' else 'Trim'), 'INTERSECT')
    me = ob.data; bm = bmesh.new(); bm.from_mesh(me); n = fr[2]
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index != 0 or f.normal.dot(n) < facing], context='FACES')
    bm.normal_update()
    if not bm.faces: print('NOTE empty panel', name, mat, outline[0])
    if skirt:
        edges = [e for e in bm.edges if len(e.link_faces) == 1]
        key = lambda v: tuple(round(c, 6) for c in v.co)
        old = {key(v): v.normal.copy() for e in edges for v in e.verts}
        for v in bmesh.ops.extrude_edge_only(bm, edges=edges)['geom']:
            if isinstance(v, bmesh.types.BMVert) and key(v) in old: v.co = v.co - old[key(v)] * (lift + skirt)
    for f in bm.faces: f.material_index = 0
    bm.to_mesh(me); bm.free()
    while len(me.materials) > 1: me.materials.pop(index=len(me.materials) - 1)
    hard_edges(ob, 35)
    return [ob, mirrored(ob)] if both else [ob]

def framed(L, outline, fr, mat='Glass', seal=.012, lift=.004, both=False, **k):
    """A window: the pane and a black seal round it"""
    if seal:
        o = rim(L, grow(outline, -.005), fr, seal + .005, 'Trim', lift * .4, both=both, **k)
        if any(not p.data.polygons for p in o):      # too sharp a corner for a band: a whole sheet under the pane
            for p in o: bpy.data.objects.remove(p, do_unlink=True)
            panel(L, grow(outline, seal), fr, 'Trim', lift * .4, both=both, name='seal', **k)
    return panel(L, outline, fr, mat, lift, both=both, name='pane', **k)

def opening(L, outline, fr, a, b=3, both=False, mat='Trim', taper=0.0):
    """Cuts a hole with a black inside, its bottom at depth a"""
    t = prism(outline, fr, a, b, mat, taper); m = mirrored(t) if both else None
    cut(L.ob, t)
    if both: cut(L.ob, m)

def wheel_well(L, y, r, zc, inner, outer=1.3):
    for s in (1, -1):
        cut(L.ob, cylinder('arch', r, outer - inner, (s * (outer + inner) / 2, y, zc), 'Trim', 'x', 60))

def arch_lip(L, y, zc, r, w, a0=-12, a1=192, lift=.010, mat='Paint', n=30):
    """The raised edge of a wheel arch, following the body"""
    an = [math.radians(a0 + (a1 - a0) * i / n) for i in range(n + 1)]
    o = [(y + (r + w) * math.cos(a), zc + (r + w) * math.sin(a)) for a in an] + [(y + r * math.cos(a), zc + r * math.sin(a)) for a in an[::-1]]
    return panel(L, o, SIDE, mat, lift, far=.5, skirt=.012, both=True, facing=-.2, name='lip')

def both(ob): return [ob, mirrored(ob)]

def blade(name, pts, widths, t, at, mat='Carbon', lean=0.0):
    """A swan neck or strut cut from sheet, in the side plane at x = at; lean moves the foot outwards"""
    ob = plate(name, ribbon(pts, widths), t, mat, 'yz', 0)
    z1 = max(p[1] for p in pts); z0 = min(p[1] for p in pts)
    for v in ob.data.vertices: v.co.x += at + lean * (z1 - v.co.z) / (z1 - z0)
    return ob

# -- Things bolted on ---------------------------------------------------------
def fin(L, path, width, mat='Carbon', t=.008, rise=0.0, two=True, depth=.02):
    """A blade standing off the flank along (y, z) points: dive planes, sill edges.
    width: number or list; rise: how much the free edge is higher, per metre of width"""
    W = width if isinstance(width, (list, tuple)) else [width] * len(path); A, B = [], []
    for (y, z), w in zip(path, W):
        h = surface(L, (2, y, z), (-1, 0, 0))
        if h is None: continue
        A.append((h.x - depth, y, z)); B.append((h.x + w, y, z + rise * w))
    n = len(A); ob = poly('fin', A + B, [(i, i+1, n+i+1, n+i) for i in range(n - 1)], mat, True)
    thicken(ob, t, 0); hard_edges(ob, 30)
    return both(ob) if two else [ob]

def splitter(L, ahead, half, yback, z, t=.014, zref=.2, fence=.13, mat='Carbon'):
    """The front blade: the nose's plan curve pushed ahead, with upright ends"""
    pts = []
    for i in range(13):
        x = half * i / 12; h = surface(L, (min(x, half - .12), -5, zref), (0, 1, 0)); pts.append((x, h.y - ahead))
    ye = pts[-1][1] + .10
    half_ = pts[:-1] + [(half - .02, pts[-1][1] + .02), (half, ye), (half, yback)]
    plate('splitter', half_ + [(-x, y) for x, y in half_[::-1] if x > 1e-6], t, mat, 'xy', z)
    if fence: both(plate('fence', rnd([(ye - .02, z), (yback, z), (yback, z + fence), (ye + .10, z + fence * .8)], .02), .008, mat, 'yz', half - .004))

def mirror(x, y, z, foot, w=.20, h=.105, mat='Paint', arm='Carbon'):
    """Housing with the glass to the back, on an arm to the door"""
    toe = lambda px: .035 * ((px - x) / w + .5)
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=1)
    sq = lambda q: math.copysign(abs(q) ** .72, q)
    for v in bm.verts:
        c = v.co; c.x, c.z = x + sq(c.x) * w / 2, z + sq(c.z) * h / 2
        c.y = y + toe(c.x) + (c.y * .085 if c.y < 0 else min(c.y, .30) * .10)
    both(from_bmesh('mirror', bm, mat, angle=40))
    g = plate('mglass', rnd([(x - w*.40, z - h*.34), (x + w*.40, z - h*.34), (x + w*.40, z + h*.34), (x - w*.40, z + h*.34)], .03), .004, 'Glass', 'xz', 0)
    for v in g.data.vertices: v.co.y += y + .032 + toe(v.co.x)
    both(g)
    both(tube('arm', [(x - w * .25, y + .005, z - h * .2), foot], .011, arm, 8))

def exhaust(loc, r, length, direction=(0, 1, 0), mat='Metal'):
    """An open pipe end: its mouth at loc"""
    prof = [(-length, r), (0, r), (.004, r * .95), (0, r * .88), (-length * .6, r * .86)]
    bm = bmesh.new(); N = 24
    rows = [[bm.verts.new((q * math.cos(2*math.pi*i/N), q * math.sin(2*math.pi*i/N), a)) for a, q in prof] for i in range(N)]
    for i in range(N):
        a, b = rows[i], rows[(i+1) % N]
        for k in range(len(prof) - 1): bm.faces.new((a[k], a[k+1], b[k+1], b[k]))
    o = join([from_bmesh('pipe', bm, mat), cylinder('in', r * .87, .004, (0, 0, -length * .55), 'Trim', 'z', 24)], 'pipe')
    o.data.transform(Matrix.Translation(loc) @ Vector(direction).normalized().to_track_quat('Z', 'X').to_matrix().to_4x4())
    return o

def seam(L, path, fr, w=.007, both=True, lift=.0012, **k):
    """A gap between panels: a fine dark line on the body"""
    return panel(L, ribbon(path, w), fr, 'Trim', lift, skirt=0, both=both, name='seam', **k)

def louvres(L, x0, x1, y0, pitch, slot, n, depth, skew=0.0, both=True, fr=TOP):
    """Slots through a wing or bonnet; depth: where their bottom lies"""
    o = [rnd([(x0, y0 + i*pitch), (x1, y0 + i*pitch + skew), (x1, y0 + i*pitch + slot + skew), (x0, y0 + i*pitch + slot)], .01, 2) for i in range(n)]
    opening(L, o, fr, depth, 3, both)

def diffuser(y0, y1, z0, z1, half, n=3, tail=.04, mat='Carbon'):
    """The ramp under a tail that was cut away from (y0, z0) up to (y1, z1), with its strakes"""
    s = (z1 - z0) / (y1 - y0)
    thicken(poly('ramp', [(-half, y0, z0), (half, y0, z0), (half, y1, z1), (-half, y1, z1)], [(0, 1, 2, 3)], mat), .006, 0)
    for i in range(-n, n + 1):
        e = abs(i) == n
        o = [(y0 + .10, z0 + .10 * s), (y1 + tail, z1 + tail * s), (y1 + tail + .02, z0 + (.02 if e else .07)), (y1 - .05, z0 + (-.005 if e else .03)), (y0 + .15, z0)]
        plate('strake', o, .008, mat, 'yz', half * i / n * .995)

def rearwing(span, chord, y, z, angle, ends, neck, neck_x, t=.014, widths=.07, gurney=.012, thick=.10, lean=0.0, mat='Carbon', camber=.07):
    """Wing, end plates (outline in y, z) and its supports (a line in y, z)"""
    wing('wing', span, chord, (0, y, z), mat, angle, thick, camber)
    a = math.radians(angle)
    box('gurney', (span, .004, gurney * 2), (0, y + chord/2 * math.cos(a), z + chord/2 * math.sin(a) + gurney * .6), mat)
    for s in (1, -1): plate('endplate', ends, .010, mat, 'yz', s * (span / 2 + .004))
    for x in neck_x: both(blade('neck', neck, widths, t, x, mat, lean))

# -- Shading ------------------------------------------------------------------
def _tables():
    T = []
    for me in MASTERS:
        me.calc_loop_triangles(); cn = me.corner_normals
        V = [v.co.copy() for v in me.vertices]; tri = [tuple(t.vertices) for t in me.loop_triangles]
        N = [[Vector(cn[l].vector) for l in t.loops] for t in me.loop_triangles]
        T.append((BVHTree.FromPolygons(V, tri), V, tri, N))
    return T

_kit_gather = kit._gather
def _gather():
    """The kit's sorting by material; then every panel that came from a lofted body
    gets the shading the body had before it was cut"""
    if os.environ.get('GT_COUNT'):
        n = {}
        for o in bpy.context.scene.objects:
            if o.type == 'MESH': o.data.calc_loop_triangles(); k = o.name.split('.')[0].replace('_m', ''); n[k] = n.get(k, 0) + len(o.data.loop_triangles)
        print('NOTE parts', sorted(n.items(), key=lambda q: -q[1])[:22])
    _kit_gather(); T = _tables()
    for ob in list(bpy.context.scene.objects):
        if ob.type != 'MESH' or not ob.name.startswith(('BODY_', 'GLASS_', 'HEADLIGHT_', 'TAILLIGHT_')) or ob.name == 'BODY_Metal': continue
        me = ob.data
        bm = bmesh.new(); bm.from_mesh(me)
        bmesh.ops.dissolve_degenerate(bm, dist=2e-4, edges=bm.edges)          # needles left by the cuts
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
        bm.to_mesh(me); bm.free()
        base = [Vector(c.vector) for c in me.corner_normals]; hit = 0
        for p in me.polygons:
            c = p.center; n = p.normal; best = None
            for t in T:
                q = t[0].find_nearest(c, .016)
                if q[0] is None: continue
                f = t[3][q[2]]
                d = n.dot((f[0] + f[1] + f[2]).normalized())
                if d < .80: continue
                d = q[3] + .3 * (1 - d)                 # where two bodies meet, the one it lies along
                if best is None or d < best[1]: best = (t, d)
            if not best: continue
            hit += 1; t = best[0]
            for li, vi in zip(p.loop_indices, p.vertices):
                q = t[0].find_nearest(me.vertices[vi].co.lerp(c, .04))
                a, b, d = (t[1][i] for i in t[2][q[2]]); N = t[3][q[2]]
                w = barycentric_transform(q[0], a, b, d, Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
                v = N[0] * w.x + N[1] * w.y + N[2] * w.z
                if v.length > .5 and v.normalized().dot(n) > .4: base[li] = v.normalized()
        if hit: me.normals_split_custom_set(base)
kit._gather = _gather

def cowl(body, cab, y0, width, depth=.05, curve_=.30, lift=.003, back=.16):
    """The black tray the windscreen stands in, with the wipers' shadow line in front of it"""
    f = lambda x: y0 + curve_ * (x / .7) ** 2
    xs = [width * i / 8 for i in range(-8, 9)]
    return panel(body, [(x, f(x) - depth * (1 - .6 * abs(x) / width)) for x in xs] + [(x, f(x) + back) for x in xs[::-1]], TOP, 'Trim', lift, far=.3)

def duct(L, pts3, n_yaw, start, floor, mat='Paint'):
    """A channel pressed into the flank: its floor is turned by n_yaw degrees, so that it
    starts flush at y = start and gets deeper. pts3: outline as (y, z) on the side at x = floor"""
    a = math.radians(n_yaw); n = Vector((math.cos(a), math.sin(a), 0)); u = Vector((-math.sin(a), math.cos(a), 0)); fr = (u, Vector((0, 0, 1)), n)
    depth = Vector((floor, start, 0)).dot(n); t = prism(flat([(floor, y, z) for y, z in pts3], fr), fr, depth, depth + .6, mat); m = mirrored(t)
    cut(L.ob, t); cut(L.ob, m)

def along(track, y0, y1, n=14, drop=0.0):
    """A side window's upper edge: the (y, z) course of a 3D track between two y, drop below it"""
    f = line([(p[1], p[2]) for p in track], 0)
    return [(y0 + (y1 - y0) * i / n, f(y0 + (y1 - y0) * i / n) - drop) for i in range(n + 1)]

def rim(L, outline, fr, w=.022, mat='Carbon', lift=.008, **k):
    """A raised edge all round an opening, in two halves"""
    p = grow(outline, w / 2); h = len(p) // 2; out = []
    for q in (p[:h + 1], p[h:] + p[:1]): out += panel(L, ribbon(q, w), fr, mat, lift, name='rim', **k)
    return out

def check(L):
    """Booleans need a closed body that does not run through itself: say where it fails"""
    bm = bmesh.new(); bm.from_mesh(L.master); bm.faces.ensure_lookup_table()
    op = [e for e in bm.edges if len(e.link_faces) != 2]; flat_ = [f for f in bm.faces if f.calc_area() < 1e-9]
    t = BVHTree.FromBMesh(bm); bad = []
    for i, j in t.overlap(t):
        if i >= j or set(bm.faces[i].verts) & set(bm.faces[j].verts): continue
        for f, g in ((bm.faces[i], bm.faces[j]), (bm.faces[j], bm.faces[i])):      # an edge of one clean through the other
            c = [v.co for v in g.verts]
            for e in f.edges:
                d = [(v.co - c[0]).dot(g.normal) for v in e.verts]
                if d[0] * d[1] < 0 and min(abs(d[0]), abs(d[1])) > 2e-5:
                    q = e.verts[0].co.lerp(e.verts[1].co, d[0] / (d[0] - d[1]))
                    if intersect_point_tri(q, *c): bad.append(q); break
            else: continue
            break
    vol = bm.calc_volume(signed=True)
    if op or flat_ or bad or vol < 0:
        print('NOTE', L.name, 'open edges', len(op), 'empty faces', len(flat_), 'crossings', len(bad), 'volume', round(vol, 2), [tuple(round(c, 3) for c in v) for v in bad[:6] + [e.verts[0].co for e in op[:4]]])
    bm.free()

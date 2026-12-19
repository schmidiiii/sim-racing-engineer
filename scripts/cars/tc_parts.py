"""Helpers of the tc_ cars: bodies drawn as stacked plan outlines, recesses and
skins that follow them, box arches, and small race parts."""
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import *
import numpy as np
from mathutils.bvhtree import BVHTree

# ── Curves ───────────────────────────────────────────────────────────────────
def _tangents(t, P, sharp=()):
    """Monotone tangents (no overshoot), one per side of every knot"""
    h = np.diff(t)[:, None]; d = np.diff(P, axis=0) / h; n = len(P)
    m = np.zeros_like(P)
    a, b = d[:-1], d[1:]; w1 = 2 * h[1:] + h[:-1]; w2 = h[1:] + 2 * h[:-1]
    with np.errstate(divide='ignore', invalid='ignore'):
        hm = (w1 + w2) / (w1 / a + w2 / b)
    m[1:-1] = np.where(a * b > 0, hm, 0)
    m[0], m[-1] = d[0], d[-1]
    L, R = m.copy(), m.copy()                       # arriving, leaving
    for k in sharp:
        if 0 < k < n - 1: L[k] = d[k - 1]; R[k] = d[k]
    return L, R

def spline(P, per=6, sharp=(), t=None, flat_ends=(False, False)):
    """P: (knots, dims). Returns the dense points, `per` steps a segment"""
    P = np.asarray(P, float)
    if t is None:
        c = np.linalg.norm(np.diff(P, axis=0), axis=1) ** .7; t = np.concatenate([[0], np.cumsum(np.maximum(c, 1e-4))])
    L, R = _tangents(t, P, sharp)
    if len(flat_ends) > 2: R[0], L[-1] = flat_ends[0], flat_ends[1]
    out = []
    n = per if isinstance(per, (list, tuple)) else [per] * (len(P) - 1)
    for i in range(len(P) - 1):
        h = t[i + 1] - t[i]
        for s in range(n[i]):
            u = s / n[i]
            out.append((2*u**3 - 3*u*u + 1) * P[i] + (u**3 - 2*u*u + u) * h * R[i] + (3*u*u - 2*u**3) * P[i+1] + (u**3 - u*u) * h * L[i+1])
    return np.array(out + [P[-1]])

def line(points):
    """A smooth function through [(x, value), …], flat outside"""
    P = np.array(points, float); d = spline(P[:, 1:], 24, t=P[:, 0]); x = spline(P[:, :1], 24, t=P[:, 0])[:, 0]
    return lambda q: float(np.interp(q, x, d[:, 0]))

def rounded(pts, r=.02, n=4):
    """A polygon with its corners rounded; r one radius or one per corner"""
    P = [np.array(p, float) for p in pts]; out = []
    for i, p in enumerate(P):
        rr = r[i] if isinstance(r, (list, tuple)) else r
        a, b = P[i - 1] - p, P[(i + 1) % len(P)] - p; la, lb = np.linalg.norm(a), np.linalg.norm(b)
        if rr <= 0: out.append(tuple(p)); continue
        a, b = a / la, b / lb; k = min(rr, la * .48, lb * .48)
        for s in range(n + 1):
            u = s / n; out.append(tuple((1-u)**2 * (p + a * k) + 2*u*(1-u) * p + u*u * (p + b * k)))
    return out

# ── Bodies: plan outlines on top of each other ───────────────────────────────
class Hull:
    """A closed body. `levels` run from the bottom up, each the same number of
    points (x, y, z) from the nose middle round the left side to the tail middle.
    `deck(x, y)` is the height of the top. at(u, v) is the surface: u counts the
    points (negative = right side), v the levels."""
    def __init__(self, name, levels, deck, per_u=5, per_v=4, sharp_u=(), sharp_v=(), rungs=12, mat='Paint', under='Trim', crown_ring=True, angle=32):
        L = np.array([[(x, y, deck(x, y) if z is None else z) for x, y, z in lv] for lv in levels], float)
        self.nl, self.nu = L.shape[:2]
        def par(Q): # average spacing
            c = (np.linalg.norm(np.diff(Q, axis=1), axis=2) ** .7).mean(0); return np.concatenate([[0], np.cumsum(np.maximum(c, 1e-3))])
        tu, tv = par(L), par(L.transpose(1, 0, 2))
        def dense(pu, pv):
            rows = []
            for lv in L:
                # the outline crosses the middle of the car at a right angle
                s0 = np.array([np.linalg.norm(lv[1] - lv[0]) / (tu[1] - tu[0]), 0, 0]); s1 = np.array([-np.linalg.norm(lv[-1] - lv[-2]) / (tu[-1] - tu[-2]), 0, 0])
                rows.append(spline(lv, pu, sharp_u, tu, (s0, s1, 1)))
            G = np.array(rows)                                        # level, u, 3
            return np.array([spline(G[:, k], pv, sharp_v, tv) for k in range(G.shape[1])]).transpose(1, 0, 2)
        G = dense(per_u, per_v); self.fine = dense(16, 16); self.deck = deck
        nv, nu = G.shape[:2]
        bm = bmesh.new(); lay = []
        for j in range(nv):
            l = [bm.verts.new(G[j, k]) for k in range(nu)]
            r = [l[k] if k in (0, nu - 1) else bm.verts.new((-G[j, k, 0], G[j, k, 1], G[j, k, 2])) for k in range(nu)]
            lay.append(l + r[1:-1][::-1])
        N = len(lay[0])
        for a, b in zip(lay, lay[1:]):
            for k in range(N): bm.faces.new((a[k], a[(k + 1) % N], b[(k + 1) % N], b[k]))
        def lid(ring, z, mi):
            prev = [ring[0]] * (rungs + 1)
            for k in range(1, nu):
                if k == nu - 1: cur = [ring[k]] * (rungs + 1)
                else:
                    l = ring[k]; r = ring[N - k]; cur = [l]
                    for s in range(1, rungs):
                        q_ = 1 - 2 * s / rungs; c = l.co.x * (q_ + .16 * math.sin(math.pi * q_))    # closer together towards the rim
                        zz = z(c, l.co.y) if z else l.co.z
                        cur.append(bm.verts.new((c, l.co.y, zz)))
                    cur.append(r)
                for s in range(rungs):
                    q = [prev[s], prev[s + 1], cur[s + 1], cur[s]]; q = [v for i, v in enumerate(q) if v not in q[:i]]
                    if len(q) > 2: bm.faces.new(q).material_index = mi
                prev = cur
        lid(lay[-1], deck, 0); lid(lay[0], None, 1)
        self.ob = outward(from_bmesh(name, bm, mat, angle=180)); self.ob.data.materials.append(MAT[under]); hard_edges(self.ob, angle)
        self.bvh = _bvh(self.ob)
    def at(self, u, v):
        s = 1
        if u < 0: u, s = -u, -1
        if u > self.nu - 1: u, s = 2 * (self.nu - 1) - u, -s
        F = self.fine; b = min(max(u * 16, 0), F.shape[1] - 1.0001); a = min(max(v * 16, 0), F.shape[0] - 1.0001)
        i, j = int(a), int(b); p, q = a - i, b - j
        f = lambda A: (1-p)*(1-q)*A[i, j] + (1-p)*q*A[i, j+1] + p*(1-q)*A[i+1, j] + p*q*A[i+1, j+1]
        P = f(F); du = F[i, j+1] - F[i, j]; dv = F[i+1, j] - F[i, j]
        if np.linalg.norm(du) < 1e-7: du = F[i + 1, j + 1] - F[i + 1, j]
        n = np.cross(du, dv); n = n / (np.linalg.norm(n) + 1e-12)
        P, n = Vector(P), Vector(n)
        if s < 0: P.x *= -1; n.x *= -1
        return P, n

def outward(ob):
    """Blender's own recalculation turns some thin curved solids inside out"""
    bm = bmesh.new(); bm.from_mesh(ob.data); v = bm.calc_volume(signed=True); bm.free()
    if v < 0: ob.data.flip_normals()
    return ob

def _bvh(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data); b = BVHTree.FromBMesh(bm); bm.free(); return b

def plan(cols):
    """Outline points with their outward directions, for levels()"""
    P = np.array(cols, float); d = np.gradient(P, axis=0); n = np.stack([d[:, 1], -d[:, 0]], 1); n /= np.linalg.norm(n, axis=1)[:, None]
    n[0] = (0, -1); n[-1] = (0, 1)
    return P, n

def level(pl, z, inset=0):
    """One level of a Hull: the outline moved inwards by `inset`, at height z
    (numbers, or one a column; z None = on the deck)"""
    P, n = pl; k = len(P)
    ins = np.broadcast_to(np.array(inset, float), (k,)); Q = P - n * ins[:, None]; Q[0, 0] = Q[-1, 0] = 0
    zz = [None] * k if z is None else np.broadcast_to(np.array(z, float), (k,))
    return [(Q[i, 0], Q[i, 1], None if z is None else float(zz[i])) for i in range(k)]

def between(a, b, t, bulge=0.0, z=None):
    """A level part way from outline a to outline b (both with z)"""
    A, B = np.array(a, float), np.array(b, float); d = np.gradient(A[:, :2], axis=0); n = np.stack([d[:, 1], -d[:, 0]], 1); n /= np.linalg.norm(n, axis=1)[:, None]
    n[0] = (0, -1); n[-1] = (0, 1)
    P = A + (B - A) * t; P[:, :2] += n * (np.broadcast_to(np.array(bulge, float), (len(A),)))[:, None]
    P[0, 0] = P[-1, 0] = 0
    return [tuple(p) for p in P]

# ── Patches that lie on a body ───────────────────────────────────────────────
_VIEW = {'side': ((0,1,0), (0,0,1), (-1,0,0)), 'front': ((1,0,0), (0,0,1), (0,1,0)), 'rear': ((1,0,0), (0,0,1), (0,-1,0)), 'top': ((1,0,0), (0,1,0), (0,0,-1)), 'under': ((1,0,0), (0,1,0), (0,0,1))}

def _flat(pts, grid):
    """A polygon cut into a grid: (2D points, faces, border loop)"""
    bm = bmesh.new(); vs = [bm.verts.new((p[0], p[1], 0)) for p in pts]; bm.faces.new(vs)
    gu, gv = grid if isinstance(grid, (tuple, list)) else (grid, grid)
    for ax, g in ((0, gu), (1, gv)):
        lo, hi = min(p[ax] for p in pts), max(p[ax] for p in pts); k = max(1, int(round((hi - lo) / g)))
        for i in range(1, k):
            no = [0, 0, 0]; no[ax] = 1; co = [0, 0, 0]; co[ax] = lo + (hi - lo) * i / k
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no, dist=1e-6)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bm.verts.index_update(); V = [(v.co.x, v.co.y) for v in bm.verts]; F = [[v.index for v in f.verts] for f in bm.faces]
    bm.free(); return V, F

def _strip(path, w, closed, step=.07):
    Q = [np.array(p, float) for p in path]; P = []
    for i, p in enumerate(Q):                                         # short pieces, so it bends with the surface
        q = Q[(i + 1) % len(Q)]
        if i == len(Q) - 1 and not closed: P.append(p); break
        k = max(1, int(np.linalg.norm(q - p) / step)); P += [p + (q - p) * j / k for j in range(k)]
    n = len(P); V = []; F = []
    for i, p in enumerate(P):
        a = P[i - 1] if (i or closed) else None; b = P[(i + 1) % n] if (i < n - 1 or closed) else None
        da = (p - a) / np.linalg.norm(p - a) if a is not None else None; db = (b - p) / np.linalg.norm(b - p) if b is not None else None
        if da is None: da = db
        if db is None: db = da
        na = np.array([-da[1], da[0]]); nb = np.array([-db[1], db[0]]); m = na + nb; m /= np.linalg.norm(m); m /= max(.4, m @ na)
        V += [tuple(p + m * w / 2), tuple(p - m * w / 2)]
    for i in range(n if closed else n - 1):
        j = (i + 1) % n; F.append([2*i, 2*i + 1, 2*j + 1, 2*j])
    return V, F

def _place(h, view):
    if view == 'uv': return lambda p: h.at(*p)
    U, V, D = (Vector(v) for v in (_VIEW[view] if isinstance(view, str) else view))
    def f(p):
        o = U * p[0] + V * p[1] - D * 8
        co, no, _, _ = h.bvh.ray_cast(o, D)
        if co is None: co, no, _, _ = h.bvh.find_nearest(o + D * 8)
        if no.dot(D) > 0: no = -no
        return co, no
    return f

def _solid(name, h, V, F, view, inner, outer, mat_in, mat_wall, mat_out):
    """Closed solid between the surface moved by `inner` and by `outer` along its normal"""
    f = _place(h, view); hits = [f(p) for p in V]; n = len(V)
    bm = bmesh.new(); a = [bm.verts.new(p + q * inner) for p, q in hits]; b = [bm.verts.new(p + q * outer) for p, q in hits]
    mats = [];
    def mi(m):
        if m not in mats: mats.append(m)
        return mats.index(m)
    cnt = {}
    for fc in F:
        for i in range(len(fc)): e = (fc[i], fc[(i + 1) % len(fc)]); cnt[frozenset(e)] = cnt.get(frozenset(e), 0) + 1
    for fc in F:
        bm.faces.new([a[i] for i in fc]).material_index = mi(mat_in); bm.faces.new([b[i] for i in fc][::-1]).material_index = mi(mat_out)
        for i in range(len(fc)):
            p, q = fc[i], fc[(i + 1) % len(fc)]
            if cnt[frozenset((p, q))] == 1: bm.faces.new((a[q], a[p], b[p], b[q])).material_index = mi(mat_wall)
    bmesh.ops.triangulate(bm, faces=[x for x in bm.faces if len(x.verts) > 4])
    ob = outward(from_bmesh(name, bm, None, angle=35))
    for m in mats: ob.data.materials.append(MAT[m])
    return ob

def _mesh2d(shape, grid, r, width, closed):
    return _strip(shape, width, closed) if width else _flat(rounded(shape, r) if r else shape, grid)

def inset(h, shape, view='side', depth=.008, mat='Glass', grid=.07, r=.02, wall='Trim', both=None, width=None, closed=False, on=None):
    """Sinks a shape into the body: its floor follows the surface, `depth` lower,
    in `mat`. width: the shape is a path to groove (a panel gap). both: the
    other side too (side views do it by themselves)."""
    V, F = _mesh2d(shape, grid, r, width, closed)
    t = _solid('tool', h, V, F, view, -depth, .012 if width else .03, mat, wall, wall)
    if both or (both is None and view == 'side'): t = join([t, mirrored(t)], 'tool')
    cut(on or h.ob, t)

def skin(h, shape, view='side', lift=.004, mat='Trim', grid=.07, r=.02, both=None, width=None, closed=False, sink=.02, round_=0):
    """A panel lying on the body, `lift` proud of it"""
    V, F = _mesh2d(shape, grid, r, width, closed)
    t = _solid('skin', h, V, F, view, -sink, lift, mat, mat, mat)
    if round_: bevel(t, round_, 2, 50); hard_edges(t, 40)
    if both or (both is None and view == 'side'): return [t, mirrored(t)]
    return [t]

# ── Wheel arches ─────────────────────────────────────────────────────────────
def wells(ob, y, radius, track, width, z, inner=.12, also=()):
    """Cuts both wheel housings of an axle, dark inside"""
    x0 = track / 2 - width / 2 - inner; x1 = 1.4
    for s in (1, -1):
        for o in (ob, *also):
            cut(o, cylinder('w', radius, x1 - x0, (s * (x0 + x1) / 2, y, z), 'Trim', 'x', 64))

def flare(h, y, z, radius, pts, lip=.016, soft=.014, per=6, mat='Paint', sharp=(), both=True, deep=.16, root_in=.012):
    """A box arch round a wheel opening. pts: [(angle, x, ridge (dy, dz), root (dy, dz)), …]
    from the front foot over the top to the rear foot; angle 0 = forward,
    90 = up, 180 = back, x = how far out the face stands there, at the lip;
    ridge: the outer edge of the face, root: where it meets the body. Offsets from the hub.
    An entry may carry a fifth value: x at the ridge."""
    K = []
    f = _place(h, 'side')
    for p in pts:
        a, x, rg, rt = p[:4]; xr = p[4] if len(p) > 4 else x - .006
        c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
        l = np.array([x, y - c * radius, z + s * radius])
        g = np.array([xr, y + rg[0], z + rg[1]])
        rz = z + rt[1]; q = f((y + rt[0], rz))[0]
        while q.x < x - .22 and rz > z: rz -= .008; q = f((y + rt[0], rz))[0]     # the root may not climb over the shoulder
        q = np.array([min(q.x, xr) - root_in, y + rt[0], rz])
        un = lambda v: v / (np.linalg.norm(v) + 1e-9)
        K.append([l + [-deep, 0, 0], l + [-lip - .012, 0, 0], l + [-.005, 0, 0], l + .006 * un(g - l), g + soft * un(l - g), g + .3 * soft * un(l - g) + .3 * soft * un(q - g), g + soft * un(q - g), q, q + [-.10, 0, -.07 * max(0, s)]])
    K = np.array(K); t = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(K[:, 4], axis=0), axis=1) + .02)])
    R = np.array([spline(K[:, i], per, sharp, t) for i in range(K.shape[1])])      # rail, along, 3
    # the opening itself stays a true circle
    for i in range(3 + 1):
        d = R[i][:, 1:] - [y, z]; rr = radius if i < 3 else radius + .006
        R[i][:, 1:] = [y, z] + d / np.linalg.norm(d, axis=1)[:, None] * rr
    bm = bmesh.new(); vs = [[bm.verts.new(p) for p in r] for r in R]; n = len(vs)
    for i in range(n):
        for k in range(len(vs[0]) - 1):
            fc = bm.faces.new((vs[i][k], vs[i][k + 1], vs[(i + 1) % n][k + 1], vs[(i + 1) % n][k])); fc.material_index = 1 if i == 0 else 0
    for k in (0, -1):
        bm.faces.new([vs[i][k] for i in range(n)])
    bmesh.ops.triangulate(bm, faces=[x for x in bm.faces if len(x.verts) > 4])
    ob = outward(from_bmesh('flare', bm, mat, angle=34)); ob.data.materials.append(MAT['Trim'])
    return [ob, mirrored(ob)] if both else [ob]

# ── Small parts ──────────────────────────────────────────────────────────────
def apron(pl, upto, out, z, t, back, mat='Carbon', tip=0.0):
    """A splitter: the front of an outline pushed out, as a board. upto: number
    of outline points used, back: y where it ends under the car."""
    P, n = pl
    if isinstance(out, list): out = out + [out[-1]] * (len(P) - len(out))
    Q = spline(P + n * np.broadcast_to(np.array(out, float), (len(P),))[:, None], 5)[:(upto - 1) * 5 + 1]; Q[0, 0] = 0
    half = [tuple(q) for q in Q]; half.append((half[-1][0], back))
    o = half + [(-x, y) for x, y in half[::-1][:-1]]
    ob = plate('splitter', o, t, mat, 'xy', z); return ob

def pipe(p, r, length, mat='Metal', direction=(0, 1, 0), oval=1.0):
    """An exhaust end: open, dark inside; p its mouth"""
    prof = [(-length, r * .9), (-length, r), (0, r), (0, r * .86), (-length * .6, r * .84), (-length * .6, .0005)]
    a = _lathe_y(prof[:5], mat); b = _lathe_y(prof[3:], 'Trim')
    for o in (a, b):
        o.data.transform(Matrix.Diagonal((oval, 1, 1, 1)))
        q = Vector((0, 1, 0)).rotation_difference(Vector(direction).normalized()).to_matrix().to_4x4()
        o.data.transform(Matrix.Translation(p) @ q)
    return [a, b]

def _lathe_y(prof, mat, seg=24):
    bm = bmesh.new(); rows = [[bm.verts.new((r * math.sin(2*math.pi*i/seg), d, r * math.cos(2*math.pi*i/seg))) for d, r in prof] for i in range(seg)]
    for i in range(seg):
        for k in range(len(prof) - 1): bm.faces.new((rows[i][k], rows[i][k+1], rows[(i+1) % seg][k+1], rows[(i+1) % seg][k]))
    return from_bmesh('p', bm, mat, angle=40)

def blob(name, size, loc, mat='Paint', levels=2, pinch=(1, 1), rot=(0, 0, 0), crease=0.0, nose=1.0):
    """A soft box (a mirror, a scoop): pinch scales its outer end (x) in y and z,
    nose its front face."""
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        if v.co.x > 0: v.co.y *= pinch[0]; v.co.z *= pinch[1]
        if v.co.y < 0: v.co.z *= nose; v.co.x *= (1 + nose) / 2
    if crease:
        l = bm.edges.layers.float.new('crease_edge')
        for e in bm.edges: e[l] = crease
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    ob = from_bmesh(name, bm, mat, angle=180); subdivide(ob, levels); hard_edges(ob, 45)
    return move(ob, loc, rot)

def mirrors(x, y, z, size=(.17, .11, .12), arm=.07, drop=.03, mat='Paint', foot=None):
    """A pair of door mirrors; x is where the housing begins"""
    out = []
    a = blob('mirror', (size[0], size[1], size[2]), (x + size[0] / 2, y, z), mat, 2, (.75, .78), crease=.35, nose=.7)
    g = move(plate('mg', rounded([(-size[0]*.40, -size[2]*.36), (size[0]*.36, -size[2]*.26), (size[0]*.36, size[2]*.27), (-size[0]*.40, size[2]*.36)], .02), .006, 'Glass', 'xz'), (x + size[0] / 2, y + size[1] * .485, z))
    s = tube('ms', [foot or (x - arm, y, z - drop - .02), (x + size[0] * .3, y - .01, z - size[2] * .25)], .016, 'Carbon', 8)
    for o in (a, g, s): out += [o, mirrored(o)]
    return out

def louvres(h, cx, cy, w, l, n, view='top', lift=.012, mat='Carbon', both=True, skew=0):
    """A slatted vent: a dark recess with blades in it. cx, cy its middle, w across, l along"""
    inset(h, [(cx - w/2, cy - l/2 + skew), (cx + w/2, cy - l/2), (cx + w/2, cy + l/2), (cx - w/2, cy + l/2 + skew)], view, .03, 'Trim', r=.012, both=both)
    f = _place(h, view)
    for i in range(n):
        v = cy - l/2 + l * (i + .5) / n; d = l / n * .42
        P = []
        for (dv, up) in ((-d, .002), (d, -.016)):
            for s in (-1, 0, 1):
                p, q = f((cx + s * w * .5, v + dv + skew * (1 - s) / 2)); P.append(p + q * up)
        o = poly('lv', P, [(0, 1, 4, 3), (1, 2, 5, 4)], mat); thicken(o, .004)
        if both: mirrored(o)

def swan(x, top, low, w=.012, chord=(.10, .16), bow=.10, mat='Carbon'):
    """A wing support seen from the side: from low (y, z) up and over to top (y, z), gripping
    the wing from above if it bows over it"""
    c = spline([low, ((low[0] * .7 + top[0] * .3) - 0.0, low[1] + (top[1] + bow - low[1]) * .62), (top[0] - .03, top[1] + bow), (top[0] + .07, top[1])], 8)
    d = np.gradient(c, axis=0); n = np.stack([-d[:, 1], d[:, 0]], 1); n /= np.linalg.norm(n, axis=1)[:, None]
    wd = np.linspace(chord[1], chord[0], len(c))[:, None] / 2
    o = [tuple(p) for p in c + n * wd] + [tuple(p) for p in (c - n * wd)[::-1]]
    return [plate('sw', o, w, mat, 'yz', s * x, .002) for s in (1, -1)]

def both(ob): return [ob, mirrored(ob)]

def done(name):
    """finish(), after weeding out double and collapsed faces the booleans leave"""
    for o in [o for o in bpy.context.scene.objects if o.type == 'MESH']:
        bm = bmesh.new(); bm.from_mesh(o.data)
        bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
        seen = {}; kill = []
        for f in bm.faces:
            k = frozenset(v.index for v in f.verts)
            if k in seen or f.calc_area() < 1e-10: kill.append(f)
            seen[k] = 1
        if kill: bmesh.ops.delete(bm, geom=kill, context='FACES_ONLY')
        bm.to_mesh(o.data); bm.free(); o.data.validate()
    finish(name)

def wiper(c, u=(.1, 1.1), v=(.75, .95, 2.4), r=.007):
    """Lies on the windscreen of a cabin hull; u: foot and tip, v: foot, knee, tip"""
    P = []
    for a, b, l in ((u[0], v[0], .012), (u[0] + (u[1]-u[0]) * .12, v[1], .03), (u[1], v[2], .012)):
        p, n = c.at(a, b); P.append(p + n * l)
    tube('wiper', P, r, 'Trim', 6)
    p, n = c.at(u[1] * .95 + u[0] * .05, v[1] + (v[2] - v[1]) * .45); q, m = c.at(u[1], min(v[2] + .75, 3.1))
    tube('blade', [p + n * .008, P[2] - m * .004, q + m * .008], r * .9, 'Trim', 6)

# ── Dirt cars ────────────────────────────────────────────────────────────────
def tread(corner, x, y, R, w, rows=4, n=34, h=.008, zc=None):
    """Rubber blocks on a dirt tyre, so it looks grooved; joined to the tyre"""
    z = zc or R; bm = bmesh.new(); p = w * .90 / rows
    for i in range(n):
        for j in range(rows):
            a0 = 2 * math.pi * (i + (.5 if j % 2 else 0)) / n; da = 2 * math.pi / n * .39; xc = x - w * .45 + p * (j + .5); dx = p * .40
            v = []
            for r in (R - .012, R + h):
                for a, xx in ((a0 - da, xc - dx), (a0 + da, xc - dx), (a0 + da, xc + dx), (a0 - da, xc + dx)): v.append(bm.verts.new((xx, y + r * math.sin(a), z + r * math.cos(a))))
            bm.faces.new(v[4:])
            for k in range(4): bm.faces.new((v[k], v[(k+1) % 4], v[4 + (k+1) % 4], v[4 + k]))
    t = from_bmesh('tread', bm, 'Rubber', False)
    old = bpy.data.objects[f'TYRE_{corner}_0']; join([old, t], f'TYRE_{corner}_0')

def beadlock(corner, x, y, R, rim, w, n=16, mat='Metal'):
    """The bolted ring on the outside of a dirt wheel"""
    s = 1 if x > 0 else -1; r = R * rim; parts = []
    bm = bmesh.new(); rows = []
    for i in range(48):
        a = 2 * math.pi * i / 48; rows.append([bm.verts.new((x + s * d, y + q * math.sin(a), R + q * math.cos(a))) for d, q in ((w*.40, r*1.03), (w*.40 + .028, r*1.02), (w*.40 + .028, r*.89), (w*.36, r*.87))])
    for i in range(48):
        for k in range(3): bm.faces.new((rows[i][k], rows[i][k+1], rows[(i+1) % 48][k+1], rows[(i+1) % 48][k]))
    parts.append(from_bmesh('b', bm, mat, angle=30))
    for i in range(n):
        a = 2 * math.pi * i / n; parts.append(cylinder('bolt', .009, .016, (x + s * (w*.40 + .03), y + r*.955 * math.sin(a), R + r*.955 * math.cos(a)), 'Trim', 'x', 6))
    join([bpy.data.objects[f'RIM_{corner}_0']] + parts, f'RIM_{corner}_0')

def driver(x, y, z, r=.135, shoulders=True, lean=8):
    """Helmet with a visor, shoulders below it; z is the middle of the helmet"""
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=16, radius=r)
    for v in bm.verts:
        v.co.y *= 1.12
        if v.co.z < 0: v.co.z *= 1.05; v.co.y -= .02 * (-v.co.z / r) * (1 if v.co.y < 0 else 0)
    move(from_bmesh('helmet', bm, 'Trim'), (x, y, z), (lean, 0, 0))
    bm = bmesh.new(); rows = []
    for i in range(13):
        a = math.radians(-72 + 12 * i); rows.append([bm.verts.new((1.02*r * math.sin(a) * math.cos(b), -1.145*r * math.cos(a) * math.cos(b), 1.02*r * math.sin(b))) for b in (math.radians(q) for q in (-14, 2, 20))])
    for p, q in zip(rows, rows[1:]):
        for k in range(2): bm.faces.new((p[k], p[k+1], q[k+1], q[k]))
    move(from_bmesh('visor', bm, 'Glass'), (x, y, z), (lean, 0, 0))
    if shoulders:
        blob('torso', (.46, .26, .40), (x, y + .06, z - .36), 'Trim', 2)
        for s in (1, -1): tube('arm', curve([(x + s*.21, y + .02, z - .25), (x + s*.25, y - .16, z - .40), (x + s*.12, y - .36, z - .33)], 5), .045, 'Trim', 10)
        tube('sw', [(x + .15 * math.cos(t), y - .38 + .05 * math.sin(t), z - .32 + .14 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 25)], .014, 'Trim', 8)

def rod(a, b, r=.013, mat='Metal', ends=True):
    tube('rod', [a, b], r, mat, 8)
    if ends:
        for p in (a, b): cylinder('end', r * 1.5, r * 2.6, p, 'Trim', 'x', 10)

def coil(a, b, r=.032, mat='Metal'):
    """A shock absorber"""
    a, b = Vector(a), Vector(b); m = a.lerp(b, .55)
    tube('sh', [a, b], r * .35, 'Metal', 8); tube('sb', [a.lerp(b, .08), m], r * .8, 'Trim', 10); tube('sc', [m, a.lerp(b, .62)], r, mat, 10)

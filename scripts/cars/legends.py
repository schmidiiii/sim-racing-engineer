import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sc_parts import *
A = .925; R = .288; TR = 1.275; TW = .205

# ── Body: narrow bonnet, widening to the cabin, a round sloping tail ─────────
zc = spl((-1.39, .645), (-1.1, .70), (-.7, .74), (-.3, .765), (.5, .80), (.85, .80), (1.10, .735), (1.32, .60), (1.50, .40))
W0 = spl((-1.39, .165), (-1.0, .225), (-.6, .315), (-.25, .42), (.1, .475), (.6, .49), (1.0, .455), (1.45, .37))
def top(x, y): return zc(y) - lerp(.075, .10, step(.3, 1.1, y)) * min(1.2, abs(x) / W0(y)) ** 2.3
W1 = lambda y: W0(y) * .93
W3 = lambda y: W0(y) * .97
K = dict(rf=.075, rr=.20, rfy=.05, rry=.16, bf=.06, br=.10, lf=.5, lr=.5)
body = Skin('body', [(.17, dict(yf=-1.31, yr=1.38, W=W1, **K)), (.28, dict(yf=-1.385, yr=1.46, W=W1, **K)), (.50, dict(yf=-1.37, yr=1.50, W=W0, **K)), (None, dict(yf=-1.335, yr=1.45, W=W3, **K))],
            top, rs=(.05, .05, .06), rows=[2, 4, 4], ns=56, tops=9, spine=(-1.05, 1.15))
b = body.ob

# ── Cabin: tall and upright ──────────────────────────────────────────────────
roof = lambda x, y: spl((-.25, 1.125), (-.05, 1.155), (.2, 1.170), (.45, 1.155), (.7, 1.09))(y) - .030 * (abs(x) / .4) ** 2.2
cab = Skin('cab', [(.64, dict(yf=-.36, yr=1.13, W=spl((-.3, .435), (.3, .485), (.9, .455)), rf=.07, rr=.20, bf=.07, br=.12, lf=.5, lr=.5)),
                   (.80, dict(yf=-.315, yr=.98, W=spl((-.3, .435), (.3, .478), (.9, .445)), rf=.07, rr=.19, bf=.07, br=.12, lf=.5, lr=.5)),
                   (.98, dict(yf=-.245, yr=.80, W=spl((-.3, .420), (.3, .452), (.9, .42)), rf=.07, rr=.18, bf=.06, br=.11, lf=.5, lr=.5)),
                   (None, dict(yf=-.195, yr=.645, W=spl((-.2, .385), (.2, .405), (.7, .38)), rf=.07, rr=.17, bf=.05, br=.10, lf=.4, lr=.4))],
           roof, rs=(.065, .055, .14), rows=[3, 5, 5], ns=40, tops=6, arc=7, spine=(.05, .35))
c = cab.ob
h = cab.line(0, 1.10, 1.15, 1.10, 8) + cab.line(1.25, 1.2, 1.25, 2.75, 6) + cab.line(1.15, 2.86, 0, 2.86, 8)
imprint(c, rounded(xz(h + mir(h)), .03, 3), 'y', -1, 'Glass', sink=.012, facing=.2)
win = rounded(yz(cab.line(2.05, 1.02, 2.05, 2.80, 4) + cab.line(2.08, 2.90, 2.62, 2.90, 4) + cab.line(2.66, 2.8, 2.66, 1.02, 4) + cab.line(2.63, .97, 2.08, .97, 4)), .035, 3)
both(c, win, 'x', 'Trim', sink=.05)
both(c, rounded(yz(cab.line(2.72, 1.06, 2.73, 2.80, 4) + cab.line(2.76, 2.88, 2.93, 2.80, 3) + cab.line(3.1, 2.2, 3.15, 1.12, 3)), .05, 4), 'x', 'Glass', sink=.010, facing=.3)
imprint(c, rrect(-.215, .215, .90, 1.065, .045), 'y', 1, 'Glass', sink=.010)
net(cab, 2.05, 2.655, 1.06, 2.84, nu=7, nt=6, lean=0, r=.008)
g = lambda u, t: (lambda p: (-p[0] + .03, p[1], p[2]))(cab.at(u, t))
tube('cage', [g(2.06, 1.5), g(2.28, 1.0)], .015, 'Metal'); tube('cage', [g(2.64, 1.0), g(2.64, 2.9)], .015, 'Metal')
finish_shading(c)

# ── Fenders: separate, round, sweeping over the wheels ───────────────────────
def fender(path, xin, xout, curl, board):
    P = [Vector((p[0], p[1])) for p in curve([(y, z, 0) for y, z in path], 3)]; n = len(P); M = 11
    rows = {k: [] for k in ('out', 'in')}
    for i, p in enumerate(P):
        t = (P[min(n - 1, i + 1)] - P[max(0, i - 1)]).normalized(); no = Vector((-t.y, t.x)); no = no if path[0][0] < path[-1][0] else -no
        a, b_ = xin(p.x), xout(p.x)
        for key, off in (('out', 0), ('in', .016)):
            r = []
            for j in range(M + 1):
                v = j / M; drop = curl * lerp(.08, 1, step(0, .34, abs(p.x - board))) * max(0, (v - .35) / .65) ** 3.2 + (.035 + .06 * step(-1.0, -1.35, p.x)) * (1 - v) ** 2.5 + off; q = p - no * drop
                r.append((lerp(a, b_, math.sin(v * math.pi / 2) ** .9 if v else 0) - (0 if key == 'out' else .004), q.x, q.y))
            rows[key].append(r)
    for key, m in (('out', 'Paint'), ('in', 'Trim')):
        o = sheet('fender', rows[key], m, .010 if key == 'out' else .004, angle=45); mirrored(o)
fp = [(-1.420, .215), (-1.425, .40), (-1.335, .565), (-1.14, .675), (-.92, .700), (-.70, .640), (-.50, .48), (-.35, .305), (-.20, .212)]
rp = [(.40, .205), (.46, .42), (.60, .60), (.80, .690), (1.00, .695), (1.20, .620), (1.36, .47), (1.45, .31), (1.47, .215)]
fender(fp, lambda y: W0(y) * .85 - .02, spl((-1.43, .66), (-1.30, .735), (-.9, .748), (-.2, .738)), .115, -.20)
fender(rp, lambda y: W0(y) * .85, spl((.40, .738), (.9, .752), (1.3, .725), (1.47, .64)), .125, .40)
for s in (1, -1):
    plate('board', [(s * .36, -.24), (s * .735, -.24), (s * .735, .44), (s * .36, .44)], .022, 'Paint', 'xy', .196, .006)
    for i in range(4): box('tread', (.012, .56, .006), (s * (.55 + i * .045), .10, .210), 'Trim')
    tube('nerf', curve([(s * .60, -.50, .235), (s * .735, -.36, .262), (s * .738, .10, .262), (s * .735, .46, .262), (s * .60, .58, .235)], 4), .016, 'Metal', 8)
    # axles, arms and dampers, seen inside the wheels
    for y in (-A, A): tube('axle', [(0, y, R), (s * .55, y, R)], .026, 'Metal'); tube('damper', [(s * .40, y + .06, .52), (s * .48, y + .03, R - .06)], .022, 'Metal')
    tube('arm', [(s * .24, -.70, .24), (s * .52, -A, .22)], .012, 'Metal'); tube('arm', [(s * .34, .45, .24), (s * .50, A, .24)], .014, 'Metal')
    # lamps standing on the front fenders, as in the thirties
    x, y, z = .365, -1.335, .610
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=18, v_segments=9, radius=1)
    for v in bm.verts:
        px, py, pz = v.co; v.co = (px * .072, (py * .15 if py > 0 else py * .022), pz * .072)
    move(from_bmesh('pod', bm, 'Paint', angle=60), (s * x, y, z)); 
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=18, v_segments=9, radius=1)
    for v in bm.verts: v.co = (v.co.x * .058, v.co.y * .030, v.co.z * .058)
    move(from_bmesh('lens', bm, 'HeadLight', angle=60), (s * x, y - .006, z))
    tube('ring', [(s * x + .064 * math.cos(a * math.pi / 10), y - .012, z + .064 * math.sin(a * math.pi / 10)) for a in range(21)], .006, 'Metal', 6)
    move(cylinder('tail', .038, .05, (0, 0, 0), 'TailLight', 'y', 18), (s * .575, 1.405, .455)); move(cylinder('tailr', .046, .05, (0, 0, 0), 'Metal', 'y', 18), (s * .575, 1.398, .455))

# ── Face, louvres, lid ───────────────────────────────────────────────────────
gr = rounded([(-.055, .235), (.055, .235), (.125, .44), (.122, .60), (0, .655), (-.122, .60), (-.125, .44)], .03)
imprint(b, gr, 'y', -1, 'Trim', sink=.03, along=True, wall='Metal')
for i in range(-4, 5):
    x = i * .024; z0 = .25 + max(0, abs(x) - .05) * 2.6; z1 = .635 - abs(x) * .35
    tube('slat', [(x, cast(b, x * 1.0, z, 'y', -1)[1] - .022, z) for z in [lerp(z0, z1, k / 5) for k in range(6)]], .004, 'Metal', 4)
for i in range(7): both(b, rounded([(-.98 + i * .065, .50), (-.966 + i * .065, .50), (-.946 + i * .065, .625), (-.960 + i * .065, .625)], .005), 'x', 'Trim', sink=.008)
gap(b, [(-1.28, .63), (-.8, .665), (-.36, .69)], 'x', w=.008); gap(b, [(-.36, .20), (-.36, .74)], 'x')
gap(b, [(0, -1.28), (0, -.32)], 'z', w=.010)
gap(b, [(.48, .20), (.48, .74)], 'x')
for s in (1, -1): gap(b, [(s * .27, 1.02), (s * .28, 1.25), (s * .25, 1.40)], 'z')
gap(b, [(-.25, 1.40), (0, 1.41), (.25, 1.40)], 'z')
imprint(b, rrect(-.09, .09, .36, .43, .015), 'y', 1, 'Trim', sink=.006)

# ── Bumpers of bent tube ─────────────────────────────────────────────────────
for sg, y0 in ((-1, 1.585), (1, 1.60)):
    for z in (.25, .36): tube('bumper', curve([(-.60, sg * (y0 - .16), z), (-.50, sg * (y0 - .04), z), (-.2, sg * (y0 - .005), z), (.2, sg * (y0 - .005), z), (.50, sg * (y0 - .04), z), (.60, sg * (y0 - .16), z)], 5), .017, 'Metal', 8)
    for x in (-.5, -.17, .17, .5): tube('bumper', [(x, sg * (y0 - (.04 if abs(x) > .3 else .004)), .25), (x, sg * (y0 - (.04 if abs(x) > .3 else .004)), .36)], .013, 'Metal', 8)
    for x in (-.17, .17): tube('mount', [(x, sg * 1.2, .27), (x, sg * (y0 - .01), .30)], .016, 'Metal', 8)
tube('pipe', [(-.30, .2, .16), (-.40, 1.1, .17), (-.40, 1.56, .19)], .026, 'Metal', 12)

for k in CORNERS: steel(k, TR, -A if k[1] == 'F' else A, R, TW, .585, mat='Metal', hub='RimMetal', hole=.12, holes=8, dish=.35, segments=40)
under(b, .3)
finish_shading(b)
finish('legends')

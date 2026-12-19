import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sc_parts import *
A = 1.37; R = .335; TR = 1.53; TW = .25

# ── Lower body: a plain coupe of around 1980, flat panels and crisp edges ────
zc = spl((-2.40, .800), (-2.0, .838), (-1.2, .885), (-.5, .922), (.5, .93), (1.5, .945), (2.1, .925), (2.45, .895))
def top(x, y):
    u = min(1, abs(x) / .88); z = zc(y) - .030 * u ** 4
    return z + .012 * step(-2.35, -2.2, y) * (1 - step(-.7, -.4, y)) * (1 - step(.24, .50, abs(x)))
Wt = spl((-2.4, .835), (-1.4, .860), (0, .872), (1.4, .868), (2.45, .825))
Wm = spl((-2.4, .875), (-1.4, .905), (0, .915), (1.4, .910), (2.45, .868))
Wl = spl((-2.4, .835), (-1.4, .870), (0, .882), (1.4, .872), (2.45, .83))
K = dict(rf=.10, rr=.09, bf=.055, br=.035)
D0 = dict(yf=-2.27, yr=2.36, W=Wl, **K); D1 = dict(yf=-2.31, yr=2.40, W=Wl, **K)
D2 = dict(yf=-2.365, yr=2.435, W=Wm, **K); D3 = dict(yf=-2.365, yr=2.435, W=Wm, **K); D4 = dict(yf=-2.325, yr=2.395, W=Wt, **K)
def warp(x, y, z):
    for ya in (-A, A):
        r = math.hypot(y - ya, z - R)
        if x > .5: x += .012 * (1 - step(.395, .440, r)) * step(.15, .3, z)
    return x, y, z
zb = lambda x, y: .215 + .09 * step(1.8, 2.3, y)
body = Skin('body', [(zb, D0), (.40, D1), (.60, D2), (.665, D3), (None, D4)], top, rs=(.022, .022, .022),
            rows=[4, 3, 2, 4], ns=100, tops=12, spine=(-2.0, 2.1), warp=warp, sharp=(1, 2, 3))
b = body.ob
archcut(b, archline(-A, .392, R, flat=.94, front=-.03, back=-.03), .46, 1.2)
archcut(b, archline(A, .380, R, flat=.94, front=-.03, back=-.03), .46, 1.2)

# ── Cabin: upright glass, a broad rear pillar ────────────────────────────────
roof = lambda x, y: spl((-.1, 1.285), (.2, 1.318), (.6, 1.330), (1.0, 1.318), (1.3, 1.285))(y) - .022 * (abs(x) / .6) ** 3
cab = Skin('cab', [(.80, dict(yf=-.70, yr=1.72, W=spl((-.7, .80), (.5, .815), (1.7, .79)), rf=.08, rr=.07, bf=.13, br=.06, lf=.8, lr=.5)),
                   (.94, dict(yf=-.50, yr=1.58, W=spl((-.5, .775), (.5, .79), (1.6, .765)), rf=.07, rr=.07, bf=.12, br=.06, lf=.8, lr=.5)),
                   (None, dict(yf=.00, yr=1.22, W=spl((0, .640), (.6, .655), (1.2, .640)), rf=.06, rr=.07, bf=.08, br=.04, lf=.5, lr=.4))],
           roof, rs=(.038, .060, .060), rows=[3, 9], ns=44, tops=6, arc=5, spine=(.35, .85), straight=True)
c = cab.ob
h = cab.line(0, .50, 1.4, .50, 10) + cab.line(1.4, .6, 1.4, 1.88, 6) + cab.line(1.3, 1.94, 0, 1.94, 10)
imprint(c, rounded(xz(h + mir(h)), .02, 2), 'y', -1, 'Glass', sink=.010, facing=.2)
win = rounded(yz(cab.line(2.035, .90, 2.045, 1.86, 2) + cab.line(2.06, 1.92, 2.56, 1.92, 4) + cab.line(2.565, 1.86, 2.545, .90, 2) + cab.line(2.53, .86, 2.05, .86, 4)), .025, 3)
both(c, win, 'x', 'Trim', sink=.07)
both(c, rounded(yz(cab.line(2.595, .90, 2.615, 1.90, 2) + cab.line(2.63, 1.92, 2.76, 1.92, 2) + cab.line(2.785, 1.88, 2.835, .90, 2)), .025, 3), 'x', 'Glass', sink=.010)
h = cab.line(5, .97, 3.85, .97, 10) + cab.line(3.8, 1.0, 3.8, 1.82, 6) + cab.line(3.85, 1.88, 5, 1.88, 10)
imprint(c, rounded(xz(h + mir(h)), .03, 3), 'y', 1, 'Glass', sink=.010, facing=.2)
net(cab, 2.04, 2.55, .94, 1.89, nu=8, nt=5)
f = lambda u, t, d=.03: (lambda p: (-p[0] + d, p[1], p[2]))(cab.at(u, t))                # cage bars in the open window opposite
tube('cage', [f(2.05, 1.5), f(2.30, .90)], .019, 'Metal'); tube('cage', [f(2.535, .85), f(2.55, 1.9)], .019, 'Metal'); tube('cage', [f(2.04, 1.02), f(2.54, 1.02)], .019, 'Metal')
for x in (-.16, 0, .16):                                           # bars in front of the driver instead of relying on the glass
    P = [cast(c, x, z, 'y', -1, .006) for z in (.93, 1.0, 1.1, 1.2, 1.262)]; tube('screenbar', P, .008, 'LampHousing', 6)
finish_shading(c)

# ── Front: square face, four lamps, a heavy bumper bar ───────────────────────
for s in (1, -1):
    gap(b, [(s * x, y) for x, y in ((.70, -.46), (.715, -1.2), (.72, -2.0), (.725, -2.30))], 'z')
    for x in (.45,): move(cylinder('pin', .014, .02, (0, 0, 0), 'Metal', 'z', 10), (s * x, -2.16, top(x, -2.16) + .006))
P = dict(along=True)
imprint(b, rrect(-.80, .80, .590, .765, .015), 'y', -1, 'Trim', sink=.012, **P)
g = rrect(-.40, .40, .603, .752, .01); imprint(b, g, 'y', -1, 'Trim', sink=.035, only=('Trim',), where=lambda p: p.y < -2, **P)
for i in range(-7, 8): box('fin', (.010, .02, .146), (i * .052, -2.312, .678), 'LampHousing')
for z in (.64, .678, .716): box('fin', (.79, .02, .008), (0, -2.318, z), 'Metal')
for s in (1, -1):
    for x in (.505, .695):
        q = rrect(x - .083, x + .083, .612, .742, .015)
        imprint(b, [(s * p[0], p[1]) for p in q][::s], 'y', -1, 'HeadLight', only=('Trim',), where=lambda p: p.y < -2)
def bumper(d, grow, z, th, yend, mat, front=True):
    o = dict(d); W = d['W']; o['W'] = lambda y: W(y) + .022; o['bf'] = o['br'] = .05; o['rf'] = o['rr'] = .06
    if front: o['yf'] = d['yf'] - grow
    else: o['yr'] = d['yr'] + grow
    h = [p for p in outline(**o) if (p[1] < yend if front else p[1] > yend)]
    if front: h.append((h[-1][0], yend)); full = h + [(-x, y) for x, y in h[::-1] if x > 1e-6]
    else: h.insert(0, (h[0][0], yend)); full = h + [(-x, y) for x, y in h[::-1] if x > 1e-6]
    ob = plate('bumper', full, th, mat, 'xy', z); bevel(ob, .018, 2); return hard_edges(ob, 35)
bumper(D2, .060, .490, .135, -2.06, 'Metal'); bumper(D2, .060, .490, .135, 2.10, 'Metal', False)
for s in (1, -1):
    for y in (-2.425, 2.495): box('guard', (.05, .03, .16), (s * .33, y, .49), 'Trim', round_=.008)
imprint(b, rrect(-.50, .50, .25, .39, .02), 'y', -1, 'Trim', sink=.05, **P)
# a raised scoop, open to the rear
sc = Skin('scoop', [(.84, dict(yf=-1.62, yr=-.72, W=lin((-1.6, .20), (-.7, .25)), rf=.05, rr=.02, bf=.02, br=0)), (None, dict(yf=-1.38, yr=-.74, W=lin((-1.6, .17), (-.7, .225)), rf=.05, rr=.02, bf=.02, br=0))],
          lambda x, y: zc(y) + lerp(.045, .060, step(-1.5, -.8, y)), rs=(.02, .05, .01), rows=[3], ns=14, tops=4, spine=(-1.25, -.85), straight=True, smooth=30)
imprint(sc.ob, rrect(-.20, .20, .915, .965, .012), 'y', 1, 'Trim', sink=.03)

# ── Sides ────────────────────────────────────────────────────────────────────
for s in (1, -1):
    sheet('rub', [[(s * (Wl(y) + .012 + dx), y, z) for y in [lerp(-.95, .955, i / 10) for i in range(11)]] for dx, z in ((0, .345), (.018, .352), (.018, .398), (0, .405))], 'Metal', .008)
    box('rail', (.10, 1.95, .08), (s * .74, 0, .185), 'Trim')
gap(b, [(-.42, .22), (-.42, .64), (-.44, .90)], 'x'); gap(b, [(.66, .22), (.66, .64), (.68, .92)], 'x')
both(b, rrect(.48, .59, .745, .772, .01), 'x', 'Trim', sink=.008)
gap(b, [(-2.17, .62), (-2.17, .80)], 'x')
imprint(b, circle(1.93, .77, .048), 'x', 1, 'Trim', sink=.010)
tube('pipe', [(-.45, -.6, .17), (-.60, .55, .17), (-.80, .74, .165), (-.895, .80, .165)], .034, 'Metal', 12)
move(cylinder('muffler', .075, .55, (0, 0, 0), 'Metal', 'y', 16), (-.50, .15, .19))

# ── Rear ─────────────────────────────────────────────────────────────────────
imprint(b, rrect(-.81, .81, .615, .835, .02), 'y', 1, 'Trim', sink=.012, **P)
for s in (1, -1):
    for x0, x1 in ((.335, .475), (.490, .630), (.645, .785)):
        imprint(b, [(s * p[0], p[1]) for p in rrect(x0, x1, .635, .815, .014)][::s], 'y', 1, 'TailLight', only=('Trim',), where=lambda p: p.y > 2)
imprint(b, rrect(-.30, .30, .635, .815, .012), 'y', 1, 'Paint', only=('Trim',), where=lambda p: p.y > 2)
for s in (1, -1): gap(b, [(s * .70, 1.62), (s * .70, 2.36)], 'z')
gap(b, [(-.70, 1.66), (0, 1.69), (.70, 1.66)], 'z')
blade('spoiler', top, .80, 2.375, .075, rake=.5, bow=.03, drop=0, mat='Trim', stays=())
for s in (1, -1): tube('frame', [(s * .42, 1.75, .25), (s * .42, 2.40, .37)], .03, 'Trim')

for k in CORNERS: steel(k, TR, -A if k[1] == 'F' else A, R, TW, .60, mat='Metal', hub='RimMetal', hole=.12, holes=10, dish=.40)
under(b, .42)
finish_shading(b)
finish('street_stock')

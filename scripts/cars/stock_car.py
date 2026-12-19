import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sc_parts import *
A = 1.397; R = .352; TR = 1.60; TW = .29

# ── Lower body: long nose, flat flanks, high square tail ─────────────────────
zc = spl((-2.60, .665), (-2.4, .715), (-2.0, .78), (-1.4, .845), (-.9, .885), (-.5, .905), (.5, .93), (1.3, .965), (1.9, .985), (2.5, 1.0))
ze = spl((-2.60, .61), (-2.35, .68), (-2.0, .755), (-1.6, .81), (-1.2, .825), (-.6, .835), (.5, .865), (1.2, .90), (1.6, .925), (2.5, .935))
def top(x, y):
    u = min(1, abs(x) / .90); z = lerp(zc(y), ze(y), u ** 3)
    return z + .020 * step(-2.45, -1.9, y) * (1 - step(-.7, -.4, y)) * (1 - step(.40, .58, abs(x)))
Wt = spl((-2.6, .835), (-2.1, .90), (-1.4, .935), (-.6, .932), (.5, .936), (1.4, .943), (2.0, .915), (2.5, .865))
Wm = spl((-2.6, .84), (-2.1, .925), (-1.4, .958), (-.6, .950), (.5, .955), (1.4, .965), (2.0, .935), (2.5, .875))
Wl = spl((-2.6, .84), (-2.1, .925), (-1.4, .955), (-.6, .935), (.5, .938), (1.4, .955), (2.0, .925), (2.5, .865))
zb = lambda x, y: lerp(.055, .115, step(-1.7, -1.0, y)) + .14 * step(1.8, 2.45, y)
D0 = dict(yf=-2.485, yr=2.44, W=Wl, rf=.21, rr=.13, bf=.15, br=.05, rfy=.19)
D1 = dict(yf=-2.49, yr=2.47, W=Wl, rf=.21, rr=.12, bf=.15, br=.05, rfy=.19)
D2 = dict(yf=-2.565, yr=2.535, W=Wm, rf=.21, rr=.12, bf=.15, br=.05, rfy=.19)     # bumper
D3 = dict(yf=-2.560, yr=2.530, W=Wm, rf=.21, rr=.12, bf=.15, br=.05, rfy=.19)
D4 = dict(yf=-2.505, yr=2.475, W=Wt, rf=.22, rr=.11, bf=.15, br=.05, rfy=.20)
lz = lambda f, m, r: (lambda x, y: spl((-2.6, f), (-1.6, m), (1.5, m), (2.5, r))(y))
def warp(x, y, z):
    for ya in (-A, A):
        r = math.hypot(y - ya, z - R)
        if x > .5: x += .012 * (1 - step(.40, .50, r)) * step(.08, .3, z)         # a rolled lip round the arches
    return x, y, z
body = Skin('body', [(zb, D0), (lz(.30, .30, .36), D1), (lz(.36, .46, .46), D2), (lz(.52, .68, .66), D3), (None, D4)],
            top, rs=(.032, .04, .018), rows=[4, 3, 4, 4], ns=100, tops=14, spine=(-1.9, 2.0), warp=warp, sharp=(1, 2, 3))
b = body.ob
archcut(b, archline(-A, .398, R, front=-.04, back=-.04), .50, 1.2)
archcut(b, archline(A, .385, R, front=-.04, back=-.04), .50, 1.2)

# ── Cabin: longer and more upright than the Cup car's ────────────────────────
roof = lambda x, y: spl((-.3, 1.215), (0, 1.268), (.4, 1.298), (.85, 1.288), (1.25, 1.225))(y) - .032 * (abs(x) / .6) ** 2.4
cab = Skin('cab', [(.78, dict(yf=-.93, yr=1.95, W=spl((-.9, .83), (.5, .87), (1.2, .85), (2.0, .76)), rf=.13, rr=.14, bf=.30, br=.16, lf=1.0, lr=.8)),
                   (.93, dict(yf=-.66, yr=1.73, W=spl((-.7, .80), (.5, .83), (1.1, .815), (1.9, .73)), rf=.11, rr=.12, bf=.26, br=.14, lf=1.0, lr=.8)),
                   (None, dict(yf=-.06, yr=1.08, W=spl((0, .665), (.5, .685), (1.1, .665)), rf=.09, rr=.10, bf=.13, br=.07, lf=.6, lr=.5))],
           roof, rs=(.055, .13, .13), rows=[3, 11], ns=50, tops=6, arc=6, spine=(.3, .75), straight=True)
c = cab.ob
h = cab.line(0, .45, 1.45, .45, 10) + cab.line(1.45, .5, 1.45, 1.90, 8) + cab.line(1.3, 1.95, 0, 1.95, 10)
imprint(c, rounded(xz(h + mir(h)), .012, 2), 'y', -1, 'Glass', facing=.2)
win = rounded(yz(cab.line(2.04, .90, 2.04, 1.86, 2) + cab.line(2.06, 1.91, 2.50, 1.91, 4) + cab.line(2.505, 1.86, 2.48, .90, 2) + cab.line(2.465, .87, 2.06, .87, 4)), .03, 3)
imprint(c, win, 'x', -1, 'Glass', sink=.008)
imprint(c, win, 'x', 1, 'Trim', sink=.07)
both(c, rounded(yz(cab.line(2.532, .90, 2.55, 1.88, 2) + cab.line(2.57, 1.91, 2.80, 1.90, 3) + cab.line(2.84, 1.8, 2.855, .92, 3)), .03, 3), 'x', 'Glass', sink=.008)
h = cab.line(5, .80, 3.62, .80, 10) + cab.line(3.62, .9, 3.62, 1.85, 8) + cab.line(3.8, 1.93, 5, 1.93, 10)
imprint(c, rounded(xy(h + mir(h)), .03, 2), 'z', 1, 'Glass', facing=.2)
net(cab, 2.04, 2.49, .93, 1.88)
for s in (1, -1):
    sheet('rail', [[(s * .52, y, cast(c, s * .52, y, 'z', 1)[2] + dz) for y in [.04 + .07 * i for i in range(14)]] for dz in (-.01, .012)], 'Carbon', .007)
    sheet('brace', [[(s * x, y, cast(c, s * x, y, 'z', 1)[2] + .004) for y in [1.17 + .05 * i for i in range(11)]] for x in (.24, .265)], 'LampHousing', .006)
gap(c, [(-.42, .75), (0, .75), (.42, .75)], 'z')
finish_shading(c)

# ── Front ────────────────────────────────────────────────────────────────────
for s in (1, -1):
    gap(b, [p[:2] for p in curve([(s * x, y, 0) for x, y in ((.66, -.70), (.665, -1.3), (.655, -1.9), (.62, -2.2), (.50, -2.335), (.25, -2.395), (0, -2.41))], 3)], 'z')
imprint(b, rounded([(-.48, -.78), (-.30, -.83), (.30, -.83), (.48, -.78), (.46, -.70), (-.46, -.70)], .02), 'z', 1, 'Trim', sink=.03)   # air taken in at the screen
S = .06
imprint(b, rounded([(-.60, .115), (.60, .115), (.56, .285), (-.56, .285)], .03), 'y', -1, 'Trim', sink=S, along=True)      # in the air dam
imprint(b, rounded([(-.46, .535), (.46, .535), (.44, .605), (-.44, .605)], .022), 'y', -1, 'Trim', sink=S, along=True)
for x0, x1 in ((.665, .77),): both(b, rrect(x0, x1, .135, .265, .03), 'y', 'Trim', -1, sink=S, along=True)
slats(b, ((.16, .58), (.20, .57), (.24, .56)), .020, zref=.2); slats(b, ((.57, .44),), .022, zref=.52)
both(b, rounded([(.545, .520), (.815, .525), (.825, .628), (.56, .622)], .02), 'y', 'LampHousing', -1, sink=.010, wall='LampHousing', along=True)
both(b, rounded([(.562, .534), (.800, .539), (.809, .615), (.575, .609)], .014), 'y', 'HeadLight', -1, only=('LampHousing',))
lip(dict(D0, rfy=.19), .022, .045, .022, -1.83, 'Trim', 'dam')

# ── Sides ────────────────────────────────────────────────────────────────────
ys = [lerp(-.96, .97, i / 12) for i in range(13)]
for s in (1, -1):
    sheet('skirt', [[(s * (Wl(y) + dx), y, z) for y in ys] for dx, z in ((-.004, .060), (.002, .128))], 'Trim', .010)
    for y in (.50, .635):                                           # exhausts under the door
        tube('pipe', [(s * .80, y - .12, .088), (s * .88, y, .088), (s * .964, y, .088)], .036, 'Metal', 16)
        move(cylinder('bore', .028, .004, (0, 0, 0), 'Trim', 'x', 16), (s * .9645, y, .088))
gap(b, [(-.70, .14), (-.70, .60), (-.66, .84)], 'x'); gap(b, [(.46, .14), (.46, .60), (.50, .88)], 'x')
imprint(b, circle(1.83, .80, .055), 'x', 1, 'Trim', sink=.012)
imprint(b, circle(-2.0, .60, .02, 10), 'x', 1, 'Trim'); imprint(b, circle(-2.0, .60, .02, 10), 'x', -1, 'Trim')

# ── Rear ─────────────────────────────────────────────────────────────────────
both(b, rounded([(.42, .70), (.815, .70), (.80, .875), (.46, .875)], .03), 'y', 'LampHousing', 1, sink=.012, wall='LampHousing')
both(b, rounded([(.445, .715), (.795, .715), (.785, .785), (.46, .785)], .015), 'y', 'TailLight', 1, only=('LampHousing',))
both(b, rounded([(.463, .797), (.784, .797), (.78, .86), (.477, .86)], .015), 'y', 'TailLight', 1, only=('LampHousing',))
gap(b, [(-.41, .70), (0, .70), (.41, .70)], 'y', .010)
imprint(b, rounded([(-.80, .12), (.80, .12), (.76, .33), (-.76, .33)], .03), 'y', 1, 'Trim', sink=.03)
imprint(b, rrect(-.20, .20, .50, .62, .02), 'y', 1, 'Trim', sink=.006)
for s in (1, -1): gap(b, [(s * .72, 1.66), (s * .72, 2.2), (s * .71, 2.42)], 'z')
gap(b, [(-.72, 1.80), (0, 1.86), (.72, 1.80)], 'z')
blade('spoiler', top, .83, 2.43, .18, rake=.45, bow=.05, stays=(-.62, -.21, .21, .62), fall=.13)

for k in CORNERS: steel(k, TR, -A if k[1] == 'F' else A, R, TW, .56)
under(b, .4, y0=0)
finish_shading(b)
finish('stock_car')

import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sc_parts import *
A = 1.425; R = .352; TR = 1.635; TW = .29

# ── Lower body: tall flanks, a flat covered bed ──────────────────────────────
zc = spl((-2.60, .745), (-2.4, .80), (-2.0, .865), (-1.4, .925), (-.9, .965), (-.5, .985), (.4, 1.01), (1.05, 1.045), (1.6, 1.058), (2.6, 1.072))
ze = spl((-2.60, .69), (-2.35, .77), (-2.0, .835), (-1.5, .89), (-1.0, .91), (-.4, .925), (.5, .96), (1.05, 1.02), (1.5, 1.035), (2.6, 1.045))
def top(x, y):
    u = min(1, abs(x) / .92); z = lerp(zc(y), ze(y), u ** 3)
    return z + .022 * step(-2.45, -1.9, y) * (1 - step(-.7, -.4, y)) * (1 - step(.40, .58, abs(x)))
Wt = spl((-2.6, .84), (-2.1, .915), (-1.4, .955), (-.6, .945), (.5, .95), (1.4, .965), (2.0, .95), (2.6, .915))
Wm = spl((-2.6, .86), (-2.1, .945), (-1.4, .982), (-.6, .965), (.5, .968), (1.4, .985), (2.0, .965), (2.6, .925))
Wl = spl((-2.6, .86), (-2.1, .945), (-1.4, .978), (-.6, .955), (.5, .958), (1.4, .978), (2.0, .955), (2.6, .915))
zb = lambda x, y: lerp(.060, .125, step(-1.7, -1.0, y)) + .15 * step(1.85, 2.55, y)
D0 = dict(yf=-2.495, yr=2.52, W=Wl, rf=.22, rr=.12, bf=.17, br=.03, rfy=.20)
D1 = dict(yf=-2.50, yr=2.545, W=Wl, rf=.22, rr=.12, bf=.17, br=.03, rfy=.20)
D2 = dict(yf=-2.575, yr=2.60, W=Wm, rf=.22, rr=.12, bf=.17, br=.03, rfy=.20)
D3 = dict(yf=-2.570, yr=2.565, W=Wm, rf=.22, rr=.10, bf=.17, br=.03, rfy=.20)
D4 = dict(yf=-2.505, yr=2.55, W=Wt, rf=.23, rr=.08, bf=.17, br=.03, rfy=.21)
lz = lambda f, m, r: (lambda x, y: spl((-2.6, f), (-1.6, m), (1.5, m), (2.5, r))(y))
def warp(x, y, z):
    for ya in (-A, A):
        r = math.hypot(y - ya, z - R)
        if x > .5: x += .013 * (1 - step(.40, .52, r)) * step(.08, .3, z)
    return x, y, z
body = Skin('body', [(zb, D0), (lz(.31, .32, .40), D1), (lz(.38, .50, .48), D2), (lz(.58, .76, .58), D3), (None, D4)],
            top, rs=(.032, .045, .016), rows=[4, 3, 4, 5], ns=100, tops=14, spine=(-1.9, 2.1), warp=warp, sharp=(1, 2, 3))
b = body.ob
archcut(b, archline(-A, .400, R, front=-.04, back=-.04), .50, 1.2)
archcut(b, archline(A, .388, R, front=-.04, back=-.04), .50, 1.2)

# ── Cab: short, its back window nearly upright ───────────────────────────────
roof = lambda x, y: spl((-.3, 1.405), (0, 1.462), (.35, 1.495), (.75, 1.492), (1.1, 1.45))(y) - .032 * (abs(x) / .65) ** 2.4
cab = Skin('cab', [(.86, dict(yf=-.95, yr=1.10, W=spl((-.9, .85), (.5, .895), (1.1, .89)), rf=.13, rr=.10, bf=.30, br=.07, lf=1.0, lr=.6)),
                   (1.02, dict(yf=-.67, yr=1.06, W=spl((-.7, .82), (.5, .86), (1.1, .855)), rf=.11, rr=.10, bf=.26, br=.07, lf=1.0, lr=.6)),
                   (None, dict(yf=-.09, yr=.86, W=spl((0, .69), (.5, .71), (1.0, .70)), rf=.09, rr=.10, bf=.13, br=.06, lf=.6, lr=.4))],
           roof, rs=(.055, .13, .06), rows=[3, 11], ns=44, tops=6, arc=6, spine=(.3, .6), straight=True)
c = cab.ob
h = cab.line(0, .40, 1.45, .40, 10) + cab.line(1.45, .5, 1.45, 1.90, 8) + cab.line(1.3, 1.95, 0, 1.95, 10)
imprint(c, rounded(xz(h + mir(h)), .012, 2), 'y', -1, 'Glass', facing=.2)
win = rounded(yz(cab.line(2.04, .74, 2.05, 1.86, 2) + cab.line(2.07, 1.91, 2.70, 1.91, 4) + cab.line(2.72, 1.86, 2.71, .74, 2) + cab.line(2.69, .70, 2.06, .70, 4)), .03, 3)
imprint(c, win, 'x', -1, 'Glass', sink=.008)
imprint(c, win, 'x', 1, 'Trim', sink=.07)
both(c, rounded(yz(cab.line(2.76, .76, 2.765, 1.87, 2) + cab.line(2.79, 1.90, 2.90, 1.90, 2) + cab.line(2.93, 1.84, 2.93, .76, 2)), .025, 3), 'x', 'Glass', sink=.008)
h = cab.line(5, .95, 4.02, .95, 8) + cab.line(4.0, 1.0, 4.0, 1.85, 6) + cab.line(4.05, 1.90, 5, 1.90, 8)
imprint(c, rounded(xz(h + mir(h)), .03, 2), 'y', 1, 'Glass', sink=.006, facing=.2)
net(cab, 2.045, 2.705, .78, 1.88, nu=9)
for s in (1, -1):
    sheet('rail', [[(s * .54, y, cast(c, s * .54, y, 'z', 1)[2] + dz) for y in [.04 + .06 * i for i in range(13)]] for dz in (-.01, .012)], 'Carbon', .007)
gap(c, [(-.46, .58), (0, .58), (.46, .58)], 'z')
finish_shading(c)

# ── Front ────────────────────────────────────────────────────────────────────
for s in (1, -1):
    gap(b, [p[:2] for p in curve([(s * x, y, 0) for x, y in ((.68, -.72), (.685, -1.3), (.675, -1.9), (.64, -2.2), (.52, -2.325), (.25, -2.385), (0, -2.40))], 3)], 'z')
imprint(b, rounded([(-.48, -.80), (-.30, -.85), (.30, -.85), (.48, -.80), (.46, -.71), (-.46, -.71)], .02), 'z', 1, 'Trim', sink=.03)
S = .06
imprint(b, rounded([(-.60, .12), (.60, .12), (.56, .295), (-.56, .295)], .03), 'y', -1, 'Trim', sink=S, along=True)
both(b, rrect(.67, .775, .14, .275, .03), 'y', 'Trim', -1, sink=S, along=True)
grille = rounded([(-.47, .455), (.47, .455), (.50, .66), (-.50, .66)], .035)            # a truck's tall grille with a bar across it
imprint(b, grille, 'y', -1, 'Trim', sink=S, along=True)
slats(b, ((.165, .58), (.21, .57), (.25, .56)), .020, zref=.2, mat='LampHousing'); slats(b, ((.50, .465), (.615, .48)), .030, zref=.53, r=.007, mat='LampHousing')
sheet('bar', [[(x, cast(b, x, .53, 'y', -1)[1] if abs(x) > .51 else -2.552 + .17 * (x / .86) ** 2, z) for x in [.50 * i / 8 for i in range(-8, 9)]] for z in (.540, .575)], 'Paint', .03)
both(b, rounded([(.55, .52), (.835, .525), (.835, .685), (.565, .675)], .025), 'y', 'LampHousing', -1, sink=.010, wall='LampHousing', along=True)
both(b, rounded([(.565, .61), (.820, .612), (.820, .672), (.577, .662)], .014), 'y', 'HeadLight', -1, only=('LampHousing',))
both(b, rounded([(.563, .535), (.820, .538), (.820, .596), (.565, .594)], .014), 'y', 'HeadLight', -1, only=('LampHousing',))
lip(D0, .022, .050, .022, -1.86, 'Trim', 'dam')

# ── Sides ────────────────────────────────────────────────────────────────────
ys = [lerp(-.99, 1.0, i / 12) for i in range(13)]
for s in (1, -1):
    sheet('skirt', [[(s * (Wl(y) + dx), y, z) for y in ys] for dx, z in ((-.004, .065), (.002, .138))], 'Trim', .010)
    for y in (.50, .635):
        tube('pipe', [(s * .82, y - .12, .095), (s * .90, y, .095), (s * .982, y, .095)], .036, 'Metal', 16)
        move(cylinder('bore', .028, .004, (0, 0, 0), 'Trim', 'x', 16), (s * .9825, y, .095))
gap(b, [(-.72, .15), (-.72, .65), (-.68, .93)], 'x'); gap(b, [(.60, .15), (.60, .65), (.62, .97)], 'x')
gap(b, [(1.075, .68), (1.075, 1.05)], 'x', w=.016)                                      # between cab and bed
imprint(b, circle(1.92, .86, .055), 'x', 1, 'Trim', sink=.012)

# ── Bed and tailgate ─────────────────────────────────────────────────────────
cover = rrect(-.825, .825, 1.15, 2.40, .04)
imprint(b, cover, 'z', 1, 'Paint', sink=.014, wall='Trim')
for x in (-.42, .42): gap(b, [(x, 1.16), (x, 2.39)], 'z', w=.008)
for s in (1, -1): gap(b, [(s * .905, 1.10), (s * .93, 1.10)], 'z', w=.016)
both(b, rounded([(.715, .66), (.885, .66), (.885, .955), (.715, .955)], .025), 'y', 'LampHousing', 1, sink=.012, wall='LampHousing', along=True)
both(b, rrect(.732, .870, .765, .940, .016), 'y', 'TailLight', 1, only=('LampHousing',))
both(b, rrect(.732, .870, .675, .750, .014), 'y', 'TailLight', 1, only=('LampHousing',))
gap(b, [(-.68, 1.02), (-.68, .64), (.68, .64), (.68, 1.02)], 'y', w=.010)                 # the tailgate
imprint(b, rrect(-.44, .44, .74, .92, .03), 'y', 1, 'Paint', sink=.010, wall='Paint')
imprint(b, rrect(-.11, .11, .965, .995, .012), 'y', 1, 'Trim', sink=.012)
imprint(b, rrect(-.62, .62, .455, .535, .02), 'y', 1, 'Trim', sink=.012)
imprint(b, rounded([(-.82, .12), (.82, .12), (.78, .37), (-.78, .37)], .03), 'y', 1, 'Trim', sink=.03)
blade('spoiler', top, .885, 2.49, .165, rake=.45, bow=.03, stays=(-.66, -.22, .22, .66), fall=.13)

for k in CORNERS: steel(k, TR, -A if k[1] == 'F' else A, R, TW, .56)
under(b, .4, y0=0)
finish_shading(b)
finish('nascar_truck')

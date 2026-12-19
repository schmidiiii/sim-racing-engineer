import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lmp_parts import *
# Open sports racer, two seats wide. 4.10 x 1.80 x 1.04 m, wheelbase 2.50 m
YF, YR, RF, RR = -1.25, 1.25, .290, .310
TF, TR = 1.535, 1.49
WF, WR = [(YF, RF, .332)], [(YR, RR, .342)]
ss = lambda t: (lambda q: q * q * (3 - 2 * q))(max(0, min(1, t)))

# -- front fender: a high narrow pod standing clear of the nose, running into the side --
def lean(x, y, z):
    return x, y + .5 * max(0, abs(x - .74) - .02)**1.5 * max(0, min(1, (-1.5 - y) / .3)) - .60 * ss((y + .78) / .4) * max(0, z - .12), z
T = Fn({-1.90: .30, -1.885: .40, -1.84: .475, -1.72: .575, -1.52: .665, -1.32: .705, -1.15: .70, -.92: .635, -.70: .535, -.50: .455, -.32: .41})
XI = Fn({-1.90: .62, -1.75: .575, -1.55: .562, -1.2: .560, -.92: .562, -.76: .66, -.60: .78, -.32: .855})
XO = Fn({-1.90: .83, -1.75: .875, -1.5: .898, -.9: .90, -.32: .892})
zb = arched({-1.90: .13, -.32: .11}, WF)
well = lambda y: .576 if abs(y - YF) < .336 else XI(y) + .012
ff = loft('ffender', [
    (XI, .12, 0, 0, 1),
    (XI, lambda y: T(y) - .065, .06, 4, 1),
    (lambda y: XI(y) * .5 + XO(y) * .5, lambda y: T(y) + .028, .4, 6, 1),
    (lambda y: XO(y) - .010, lambda y: T(y) - .065, .06, 4, 2),
    (XO, lambda y: max(zb(y) + .012, T(y) * .55), .06, 3, 1),
    (lambda y: XO(y) - .02 * (zb(y) < .2), zb, 0, 0, 1, 'Trim'),
    (well, zb, 0, 0, 1, 'Trim'),
    (well, .12, 0, 0, 1, 'Trim')], -1.90, -.32, breaks=arch_breaks(WF), warp=lean, step=.06)

# -- side pod and rear fender --
TI = Fn({-.48: .44, -.25: .50, .15: .535, .50: .57, .80: .645, 1.05: .715, 1.28: .735, 1.55: .71, 1.86: .64})
XIR = Fn({-.48: .43, .3: .43, .6: .47, .88: .54, 1.2: .56, 1.86: .56})
XOR = Fn({-.48: .78, -.25: .825, .15: .85, .6: .875, .9: .90, 1.5: .90, 1.86: .875})
ZS = Fn({-.48: .37, -.2: .425, .2: .455, .6: .53, .88: .635, 1.25: .685, 1.55: .66, 1.86: .59})
zb2 = arched({-.48: .11, .90: .11, 1.4: .18, 1.60: .27, 1.86: .33}, WR)
tuck = Fn({-.48: .10, .1: .14, .55: .09, .87: .0, 1.86: .0})
low = Fn({-.48: .10, 1.58: .10, 1.70: .30, 1.86: .33})
wellr = lambda y: .582 if abs(y - YR) < .345 else XIR(y) + .012
rs = loft('rside', [
    (XIR, low, 0, 0, 1),
    (XIR, TI, .035, 3, 2),
    (lambda y: XIR(y) * .45 + XOR(y) * .55, lambda y: TI(y) * .6 + ZS(y) * .4 + .04, .4, 6, 1),
    (XOR, ZS, .045, 4, 1),
    (lambda y: XOR(y) - tuck(y) * .15, lambda y: max(zb2(y) + .012, ZS(y) * .66), .05, 3, 2),
    (lambda y: XOR(y) - tuck(y), zb2, 0, 0, 1, 'Trim'),
    (wellr, zb2, 0, 0, 1, 'Trim'),
    (wellr, low, 0, 0, 1, 'Trim')], -.48, 1.86, breaks=arch_breaks(WR), step=.07)

# -- low nose, cockpit tub, engine cover --
nz = Fn({-2.00: .19, -1.99: .225, -1.92: .285, -1.7: .375, -1.4: .465, -1.1: .535, -.75: .60, -.45: .635, 0: .645, .42: .665, .60: .735, .72: .745, 1.0: .70, 1.4: .60, 1.86: .50})
nw = Fn({-2.00: .20, -1.97: .28, -1.85: .33, -1.5: .33, -1.15: .345, -.85: .41, -.5: .495, 0: .51, .45: .505, .85: .47, 1.3: .44, 1.86: .42})
nb = Fn({-2.00: .14, 1.2: .13, 1.6: .28, 1.86: .32})
tub = loft('tub', [
    (0, nb, 0, 0, 1, 'Trim'), (lambda y: nw(y) * .97, nb, .0, 0, 1),
    (nw, lambda y: nb(y) + (nz(y) - nb(y)) * .60, .05, 3, 1),
    (lambda y: nw(y) * .80, lambda y: nz(y) - .012, .07, 5, 2),
    (0, lambda y: nz(y) + .012, .12, 4, 2)], -2.00, 1.86, sym=True, step=.06, caps=(None, 'Trim'))
deckz = Fn({.75: .56, 1.2: .52, 1.86: .46})
loft('deck', [(0, lambda y: deckz(y) - .1, 0, 0, 1, 'Trim'), (.575, lambda y: deckz(y) - .1, 0, 0, 1), (.575, deckz, 0, 0, 1), (0, lambda y: deckz(y) + .01, 0, 0, 1)], .6, 1.86, sym=True, step=.15, caps=(None, 'Trim'))
# cockpit opening with a black rim
hole = [(-.40, .46, .07), (.40, .46, .07), (.435, .05, .2), (.38, -.36, .10), (.20, -.47, .12), (-.20, -.47, .12), (-.38, -.36, .10), (-.435, .05, .2)]
region(tub, hole, 'Trim', 'top', lambda c, n: n.z > .2, border=.018, depth=.42, along=(0, 0, -1))

# -- openings, lamps, shut lines --
louvres(ff, .66, .82, (-1.36, -1.30, -1.24, -1.18), w=.028, depth=.022)
fr = lambda c, n: n.y < -.12 and c.y < -1.4
region(ff, [(.625, .375), (.845, .375), (.855, .51), (.80, .545), (.625, .52)], 'LampHousing', 'front', fr, r=.03)
for x in (.645, .745): region(ff, [(x, .395), (x + .085, .395), (x + .085, .48), (x, .48)], 'HeadLight', 'front', fr, r=.040, depth=-.004)
region(ff, [(-.86, .145), (-.50, .145), (-.60, .36), (-.82, .37)], 'Trim', 'side', lambda c, n: n.x > .5, depth=.015, r=.03)
region(rs, [(.45, .14), (.69, .14), (.74, .33), (.45, .39)], 'Trim', 'front', lambda c, n: n.y < -.9 and c.y < -.4, depth=.22, r=.03)
region(rs, [(.18, .31), (.48, .31), (.58, .46), (.30, .42)], 'Trim', 'side', lambda c, n: n.x > .2 and c.x > .6, depth=.03, r=.025)
for o in (ff, rs): region(o, [(-2.6, 0), (2.6, 0), (2.6, .145), (-2.6, .145)], 'Carbon', 'side', lambda c, n: n.x > .3, r=0)
tail = lambda c, n: n.y > .9 and c.y > 1.7
region(rs, [(.60, .355), (.85, .355), (.85, .455), (.60, .455)], 'Trim', 'front', tail, depth=.04, r=.02)
region(rs, [(.60, .475), (.86, .475), (.855, .57), (.60, .60)], 'LampHousing', 'front', tail, r=.02)
for x in (.625, .735): region(rs, [(x, .488), (x + .078, .488), (x + .078, .566), (x, .566)], 'TailLight', 'front', tail, r=.038, depth=-.008)
region(rs, [(-1, -3), (1.2, -3), (1.2, .62), (-1, .62)], None, 'top', lambda c, n: n.z > -.2, border=.005, r=0)
region(tub, [(-1, -3), (1.2, -3), (1.2, -.80), (-1, -.80)], None, 'top', lambda c, n: n.z > -.5, border=.005, r=0)
region(tub, [(.09, -1.43), (.23, -1.36), (.235, -1.24), (.09, -1.31)], 'Trim', 'top', lambda c, n: n.z > .5, depth=.03, r=.02)
region(tub, [(-.21, .165), (.21, .165), (.215, .205), (-.215, .205)], 'Trim', 'front', lambda c, n: n.y < -.3 and c.y < -1.9, depth=.03, r=.015)
for y in (.86, .92, .98, 1.04, 1.10): region(tub, [(.12, y), (.34, y + .03), (.34, y + .058), (.12, y + .028)], 'Trim', 'top', lambda c, n: n.z > .4, depth=.02, r=.012)

# -- cockpit: low wrap-round screen, hoop, driver, seats, wheel --
path = [(.452, .10, .0), (.446, -.10, .045), (.415, -.30, .095), (.33, -.435, .125), (.18, -.505, .14), (0, -.525, .145)]
path = curve(path + [(-x, y, h) for x, y, h in path[::-1][1:]], 6)
def foot(x, y): return nz(y) + .012 - (.035 * min(1, abs(x) / .40)**2 + .5 * max(0, abs(x) - .40))
scr = []
for q in (0, .5, 1): scr.append([(x * (1 - .10 * q * h / .145), y + h * q * 1.05, foot(x, y) - .012 + (h + .02) * q) for x, y, h in path])
sheet('screen', scr, .006, 'Glass', angle=60)
tube('screenrim', scr[-1], .007, 'Trim', 6)
hy = .50
hoop = curve([(.435, hy + .02, .60), (.432, hy + .01, .80), (.39, hy, .94), (.28, hy, 1.005), (.10, hy, 1.018), (-.10, hy, 1.018), (-.28, hy, 1.005), (-.39, hy, .94), (-.432, hy + .01, .80), (-.435, hy + .02, .60)], 6)
tube('hoop', hoop, .022, 'Metal', 12)
for s in (1, -1):
    tube('brace', [(s * .33, hy + .01, .985), (s * .36, .95, .66)], .018, 'Metal', 10)
    box('headrest', (.24, .07, .17), (s * .20, .455, .77), 'Trim', (-8, 0, 0), round_=.025)
    box('seat', (.34, .10, .50), (s * .20, .37, .48), 'Trim', (-12, 0, 0), round_=.03)
helmet(-.20, .25, .835)
box('dash', (.74, .10, .12), (0, -.30, .57), 'Trim', round_=.03)
wh = tube('steer', [(.13 * math.cos(a), 0, .10 * math.sin(a)) for a in [i * math.pi / 12 for i in range(25)]], .013, 'Trim', 8); move(wh, (-.20, -.12, .61), (-20, 0, 0))
# air scoop on the engine cover, between the hoop's braces
kz = Fn({.60: .875, .75: .87, 1.0: .80, 1.35: .655}); kw = Fn({.60: .15, .85: .14, 1.35: .07})
sc = loft('scoop', [(0, .60, 0, 0, 1), (lambda y: kw(y) * 1.2, .60, 0, 0, 1), (lambda y: kw(y) * .9, kz, .05, 4, 1), (0, lambda y: kz(y) + .006, 0, 0, 1)], .60, 1.35, sym=True, step=.07)
region(sc, [(-.135, .76), (.135, .76), (.118, .862), (-.118, .862)], 'Trim', 'front', lambda c, n: n.y < -.9, depth=.10, r=.02)

# black underneath the tail
for o in (rs, tub): region(o, [(YR - .45, 0), (3, 0), (3, .41), (YR - .45, .41)], 'Trim', 'side', lambda c, n: abs(n.x) > .5 and (c.x < .7 and abs(c.x) > .2), r=0)

# -- carbon --
half = [(0, -2.00), (.34, -2.00), (.62, -1.965), (.80, -1.89), (.885, -1.78), (.885, -1.59)]
plate('splitter', half + [(-x, y) for x, y in half[::-1][:-1]], .020, 'Carbon', 'xy', .068, .005)
half = [(.565, -1.64), (.565, -.915), (.885, -.915), (.885, .905), (.57, .905), (.57, 1.66)]
plate('floor', half + [(-x, y) for x, y in half[::-1]], .026, 'Carbon', 'xy', .072, .005)
dz = Fn({-1.92: .09, -1.7: .14, -1.4: .19, -1.1: .20, -.75: .17, -.42: .10})
for s in (1, -1):
    sheet('channel', [[(s * x, y, dz(y) - (.04 * max(0, (x - .4) / .5) if y > -.9 else 0)) for x in (.2, .33, .45, .55 if y < -.88 else .64, .566 if y < -.88 else .80)] for y in [-1.92 + i * .10 for i in range(16)]], .010, 'Carbon')
    w = aero('flap', .34, .16, (0, 0, 0), angle=13); move(w, (s * .455, -1.80, .235))
    for a, b in (((.31, -1.42, .40), (.60, -1.27, .36)), ((.33, -1.06, .42), (.60, -1.22, .36)), ((.31, -1.42, .23), (.60, -1.27, .20)), ((.33, -1.06, .23), (.60, -1.22, .20))):
        tube('arm', [(s * a[0], *a[1:]), (s * .568, *(a[i] + (b[i] - a[i]) * .88 for i in (1, 2)))], .012, 'Metal', 8)
    plate('canard', [(.84, -1.80), (.899, -1.68), (.899, -1.60), (.84, -1.60)], .008, 'Carbon', 'xy', .33)
diffuser(1.22, 1.96, .068, .28, .56, .56, (0, .18, .36), side=False)
for s in (1, -1):
    sheet('diffo', [[(s * (.56 + .31 * u / 4), 1.62 + .34 * i / 5, .14 + .14 * i / 5) for u in range(5)] for i in range(6)], .012, 'Carbon')
    plate('dmid', [(1.62, .07), (1.93, .09), (1.97, .30), (1.64, .16)], .010, 'Carbon', 'yz', s * .565)
    plate('dend', [(1.62, .07), (1.91, .07), (1.97, .12), (1.97, .33), (1.75, .33), (1.62, .25)], .010, 'Carbon', 'yz', s * .872, .003)
for i in range(3): box('slat', (1.10, .04, .009), (0, 1.865, .35 + i * .032), 'Carbon', (18, 0, 0))
box('rainb', (.12, .04, .08), (0, 1.895, .385), 'LampHousing', round_=.008); box('rain', (.09, .02, .05), (0, 1.912, .385), 'TailLight', round_=.006)

# -- rear wing on uprights, exhausts, mirrors --
for s in (1, -1):
    plate('end', [(1.68, .80), (2.04, .76), (2.095, .80), (2.095, 1.01), (2.07, 1.035), (1.75, .985), (1.68, .93)], .010, 'Carbon', 'yz', s * .86, .003)
    plate('upright', [(1.46, .46), (1.76, .44), (1.98, .895), (1.83, .90)], .014, 'Carbon', 'yz', s * .40, .004)
    tube('exhaust', [(s * .27, 1.62, .50), (s * .27, 1.80, .525), (s * .27, 1.90, .525)], .036, 'Metal', 14)
    cylinder('exin', .030, .01, (s * .27, 1.902, .525), 'Trim', 'y')
aero('wing', 1.72, .31, (0, 1.88, .915), angle=9)
aero('wflap', 1.72, .12, (0, 2.03, .985), angle=30)
mirror_pod(.60, -.42, .765, (.40, -.42, .565), w=.15, h=.08)
for o in (ff, rs): mirrored(o)

for k in CORNERS:
    f = k[1] == 'F'
    wheel(k, TF if f else TR, YF if f else YR, RF if f else RR, .23 if f else .28, rim=.67, spokes=8, dish=.45 if f else .25)
clearance()
finish('sports_racer')

import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lmp_parts import *
# GTP / LMDh / Hypercar prototype. 5.10 x 2.00 x 1.06 m, wheelbase 3.15 m
YF, YR, RT = -1.575, 1.575, .355
TF, TR = 1.625, 1.60                       # track, middle to middle of the tyres
WF, WR = [(YF, RT, .400)], [(YR, RT, .388)]

# -- front fender with its wheel well --
def flare(x, y, z):
    t = max(0, min(1, (y + 1.0) / .5)); t = t * t * (3 - 2 * t)          # the blade behind the wheel leans forward
    return x, y + .20 * max(0, x - .55)**1.5 * max(0, min(1, (-1.9 - y) / .6)) - .55 * t * max(0, z - .12), z
T = Fn({-2.52: .34, -2.50: .45, -2.43: .545, -2.30: .635, -2.08: .75, -1.80: .82, -1.55: .835, -1.25: .785, -.95: .665, -.65: .545, -.38: .46})
XI = Fn({-2.52: .64, -2.35: .60, -2.1: .565, -1.5: .555, -1.16: .562, -.95: .675, -.75: .84, -.55: .935, -.38: .955})
XO = Fn({-2.52: .935, -2.3: .965, -1.9: .995, -1.3: 1.0, -.8: .99, -.38: .985})
zb = arched({-2.52: .13, -1.98: .13, -1.18: .12, -.38: .12}, WF)
well = lambda y: .575 if abs(y - YF) < .4 else XI(y) + .012
ff = loft('ffender', [
    (XI, .125, 0, 0, 1),
    (XI, lambda y: T(y) - .035 - .03 * (XO(y) - XI(y)), .028, 3, 1),                       # inner top edge
    (lambda y: XI(y) * .52 + XO(y) * .48, lambda y: T(y) + .018, .4, 6, 1),               # crown
    (lambda y: XO(y) - .012, lambda y: T(y) - .04, .032, 3, 2),                           # shoulder
    (XO, lambda y: max(zb(y) + .012, T(y) * .52), .10, 3, 1),
    (lambda y: XO(y) - .02 * (zb(y) < .2), zb, 0, 0, 1, 'Trim'),
    (well, zb, 0, 0, 1, 'Trim'),
    (well, .125, 0, 0, 1, 'Trim')], -2.52, -.38, breaks=arch_breaks(WF), warp=flare, step=.07)

# -- side pod and rear fender --
TI = Fn({-.72: .50, -.5: .56, 0: .60, .6: .63, 1.0: .70, 1.35: .81, 1.65: .84, 2.0: .815, 2.40: .745})
XIR = Fn({-.72: .50, .2: .48, .7: .50, 1.1: .55, 1.5: .57, 2.0: .575, 2.40: .60})
XOR = Fn({-.72: .88, -.5: .925, .1: .95, .7: .975, 1.2: 1.0, 1.9: 1.0, 2.40: .965})
ZS = Fn({-.72: .43, -.4: .48, .2: .505, .8: .58, 1.15: .72, 1.55: .79, 2.0: .77, 2.40: .71})
zb2 = arched({-.72: .12, 1.15: .12, 1.7: .20, 1.97: .30, 2.40: .40}, WR)
tuck = Fn({-.72: .10, .2: .13, .7: .10, 1.12: .0, 2.4: .0})
wellr = lambda y: .585 if abs(y - YR) < .39 else XIR(y) + .012
low = Fn({-.72: .10, 1.95: .10, 2.12: .34, 2.40: .40})
rs = loft('rside', [
    (XIR, low, 0, 0, 1),
    (XIR, TI, .028, 3, 2),
    (lambda y: XIR(y) * .45 + XOR(y) * .55, lambda y: TI(y) * .62 + ZS(y) * .38 + .045, .4, 6, 1),
    (XOR, ZS, .04, 4, 1),
    (lambda y: XOR(y) - tuck(y) * .12, lambda y: max(zb2(y) + .012, ZS(y) * .62), .04, 3, 2),
    (lambda y: XOR(y) - tuck(y), zb2, 0, 0, 1, 'Trim'),
    (wellr, zb2, 0, 0, 1, 'Trim'),
    (wellr, low, 0, 0, 1, 'Trim')], -.72, 2.40, breaks=arch_breaks(WR), step=.08)

# -- nose, tub and tail deck --
nz = Fn({-2.60: .20, -2.585: .235, -2.5: .30, -2.3: .385, -2.0: .475, -1.6: .555, -1.1: .62, -.6: .63, .6: .64, 1.2: .62, 1.7: .56, 2.2: .50, 2.38: .49})
nw = Fn({-2.60: .22, -2.56: .30, -2.4: .335, -2.0: .335, -1.5: .36, -1.1: .43, -.6: .56, .2: .58, 1.0: .578, 2.0: .578, 2.38: .61})
nb = Fn({-2.6: .13, 1.55: .13, 2.0: .30, 2.38: .34})
tub = loft('tub', [
    (0, nb, 0, 0, 1, 'Trim'),
    (lambda y: nw(y) - .03, nb, .02, 2, 1),
    (nw, lambda y: nz(y) - .07 - .05 * min(1, max(0, (y + 2.6) / .8)) * (y < 0), .03, 3, 1),
    (lambda y: nw(y) * .62, lambda y: nz(y) - .004, .12, 5, 2),
    (0, lambda y: nz(y) + .012, .1, 2, 1)], -2.60, 2.38, sym=True, step=.08, caps=(None, 'Trim'))

# -- cockpit bubble and engine cover --
cz = Fn({-1.10: .60, -1.0: .665, -.8: .785, -.55: .905, -.25: .99, .05: 1.027, .35: 1.03, .75: 1.00, 1.2: .925, 1.7: .81, 2.1: .70, 2.30: .64})
cw = Fn({-1.10: .16, -1.07: .24, -.98: .345, -.8: .435, -.5: .505, -.1: .535, .3: .51, .8: .40, 1.3: .27, 1.8: .175, 2.30: .13}, .02)
can = loft('canopy', [
    (0, .45, 0, 0, 1), (lambda y: cw(y) + .015, .45, 0, 0, 1),
    (lambda y: cw(y) + .012, .62, .03, 2, 2),
    (lambda y: cw(y) * (.80 - .10 * max(0, min(1, (y - .6) / 1.2))), lambda y: .60 + (cz(y) - .60) * .86, .16, 7, 1),
    (0, lambda y: cz(y) + .012, .22, 4, 1)], -1.10, 2.30, sym=True, step=.06, caps=(None, 'Trim'))
region(can, [(-1.3, .50), (-.62, .50), (-.30, .70, .03), (-.17, 1.20), (-1.3, 1.2)], 'Glass', border=.012, r=0)
region(can, [(-.555, .665, .03), (.36, .70, .05), (.30, .86, .06), (.02, .945, .05), (-.235, .925, .02)], 'Glass', border=.012)

# -- openings, lamps, shut lines --
up = lambda c, n: n.z > .3
out = lambda c, n: n.x > .6
louvres(ff, .66, .90, (-1.74, -1.68, -1.62, -1.56, -1.50), depth=.03)
louvres(rs, .68, .90, (1.42, 1.48, 1.54, 1.60, 1.66), depth=.03)
fr = lambda c, n: n.y < -.15 and c.y < -1.9
region(ff, [(.655, .535), (.79, .42), (.932, .42), (.935, .60), (.655, .60)], 'LampHousing', 'front', fr, r=.018)
region(ff, [(.672, .570), (.918, .570), (.918, .586), (.672, .586)], 'HeadLight', 'front', fr, r=.006, depth=-.004)
for z in (.44, .505): region(ff, [(.812 - (z > .5) * .03, z), (.915, z), (.915, z + .05), (.812 - (z > .5) * .03, z + .05)], 'HeadLight', 'front', fr, r=.014, depth=-.004)
region(ff, [(-1.10, .155), (-.62, .155), (-.80, .46), (-1.03, .42)], 'Trim', 'side', out, depth=.02, r=.03)   # air out of the wheel well
region(rs, [(.515, .15), (.86, .15), (.865, .40), (.515, .47)], 'Trim', 'front', lambda c, n: n.y < -.9 and c.y < -.6, depth=.25, r=.03)
for o in (ff, rs): region(o, [(-2.6, 0), (2.6, 0), (2.6, .155), (-2.6, .155)], 'Carbon', 'side', lambda c, n: n.x > .5, r=0)
region(rs, [(.625, .42), (.94, .42), (.945, .69), (.625, .725)], 'Trim', 'front', lambda c, n: n.y > .9 and c.y > 2, depth=.04, r=.03)
region(rs, [(-1, -3), (1.2, -3), (1.2, .62), (-1, .62)], None, 'top', lambda c, n: n.z > -.2, border=.006, r=0)
region(can, [(-.60, .60), (.47, .60), (.40, .90, .10), (.06, .99, .06), (-.33, .985, .03)], None, 'side', lambda c, n: n.z < .8 and (c.y > -.08 or c.z < .64), border=.006)
region(can, [(-1, -3), (1.2, -3), (1.2, .66), (-1, .66)], None, 'top', border=.006, r=0)
region(tub, [(-1, -3), (1.2, -3), (1.2, -1.22), (0, -1.12), (-1, -1.12)], None, 'top', up, border=.006, r=0)
region(tub, [(-.19, .155), (.19, .155), (.21, .205), (-.21, .205)], 'Trim', 'front', lambda c, n: n.y < -.3 and c.y < -2.4, depth=.04, r=.02)
# snorkel on the roof
sz = Fn({.12: 1.052, .4: 1.056, .8: 1.035, 1.3: .94}); sw = Fn({.12: .135, .5: .125, .9: .08, 1.3: .03})
sn = loft('snorkel', [(0, lambda y: sz(y) - .09, 0, 0, 1), (sw, lambda y: sz(y) - .09, 0, 0, 1), (lambda y: sw(y) * .9, sz, .04, 4, 1), (0, lambda y: sz(y) + .004, 0, 0, 1)], .12, 1.3, sym=True)
region(sn, [(-.108, .95), (.108, .95), (.102, 1.042), (-.102, 1.042)], 'Trim', 'front', lambda c, n: n.y < -.9, depth=.12, r=.015)

# black underneath the tail
for o in (rs, tub): region(o, [(YR - .45, 0), (3, 0), (3, .43), (YR - .45, .43)], 'Trim', 'side', lambda c, n: abs(n.x) > .5 and (c.x < .7 and abs(c.x) > .2), r=0)

# -- carbon: splitter, channel floor, underbody, diffuser --
half = [(0, -2.60), (.30, -2.60), (.62, -2.565), (.88, -2.50), (.985, -2.40), (.985, -1.985)]
plate('splitter', half + [(-x, y) for x, y in half[::-1][:-1]], .022, 'Carbon', 'xy', .075, .006)
half = [(.565, -2.05), (.565, -1.17), (.985, -1.17), (.985, 1.18), (.57, 1.18), (.57, 2.02)]
plate('floor', half + [(-x, y) for x, y in half[::-1]], .03, 'Carbon', 'xy', .080, .006)
dz = Fn({-2.50: .10, -2.2: .17, -1.8: .26, -1.4: .29, -1.0: .24, -.66: .11})
for s in (1, -1):
    sheet('channel', [[(s * x, y, dz(y) - (.05 * max(0, (x - .4) / .5) if y > -1.2 else 0)) for x in (.2, .35, .50, .555 if y < -1.1 else .66, .565 if y < -1.1 else .90)] for y in [-2.5 + i * .115 for i in range(17)]], .012, 'Carbon')
    w = aero('flap', .36, .19, (0, 0, 0), angle=14); move(w, (s * .475, -2.33, .285))
diffuser(1.62, 2.46, .075, .34, .565, .565, (0, .19, .38), side=False)
for s in (1, -1):
    sheet('diffo', [[(s * (.565 + .40 * u / 4), 2.02 + .46 * i / 5, .17 + .19 * i / 5) for u in range(5)] for i in range(6)], .014, 'Carbon')
    plate('dmid', [(2.0, .08), (2.46, .10), (2.48, .36), (2.02, .18)], .010, 'Carbon', 'yz', s * .575)
for i in range(5): box('slat', (1.14, .05, .010), (0, 2.40, .345 + i * .032), 'Carbon', (18, 0, 0))

# -- tail: light bar, wing, fin --
yl, zl = 2.425, .615
box('bar', (1.90, .075, .062), (0, yl, zl), 'LampHousing', round_=.012)
box('light', (1.87, .02, .034), (0, yl + .034, zl + .002), 'TailLight', round_=.006)
for s in (1, -1):
    box('lightv', (.034, .02, .135), (s * .925, yl + .034, zl - .068), 'TailLight', round_=.006)
    box('barv', (.05, .07, .16), (s * .925, yl, zl - .085), 'LampHousing', round_=.01)
    plate('end', [(2.06, .07), (2.44, .07), (2.50, .13), (2.50, 1.01), (2.47, 1.035), (2.18, .985), (2.11, .92), (2.02, .72), (2.02, .30)], .016, 'Carbon', 'yz', s * .962, .004)
    tube('exhaust', [(s * .20, 2.0, .60), (s * .20, 2.14, .625), (s * .20, 2.24, .63)], .042, 'Metal', 16)
    cylinder('exin', .035, .01, (s * .20, 2.242, .63), 'Trim', 'y')
    plate('pylon', [(2.02, .55), (2.30, .55), (2.42, .93), (2.28, .93)], .014, 'Carbon', 'yz', s * .36, .004)
box('rainb', (.14, .05, .085), (0, 2.425, .415), 'LampHousing', round_=.008)
box('rain', (.11, .02, .055), (0, 2.445, .415), 'TailLight', round_=.006)
aero('wing', 1.93, .33, (0, 2.30, .945), angle=9, bow=.0)
aero('wflap', 1.93, .11, (0, 2.445, 1.003), angle=28)
fin('fin', [(.62, .95), (.95, 1.025), (1.5, 1.045), (2.12, 1.045), (2.30, 1.02), (2.36, .95), (2.30, .60), (1.6, .70)], .016)
mirror_pod(.70, -.60, .80, (.47, -.60, .70))
for o in (ff, rs): mirrored(o)

for k in CORNERS:
    f = k[1] == 'F'
    wheel(k, TF if f else TR, YF if f else YR, RT, .29 if f else .34, rim=.68, spokes=10, dish=.2)
clearance()
finish('gtp')

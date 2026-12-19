import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lmp_parts import *
# LMP3 prototype (also small sports racers). 4.60 x 1.90 x 1.10 m, wheelbase 2.86 m
YF, YR, RF, RR = -1.43, 1.43, .328, .352
TF, TR = 1.57, 1.54
WF, WR = [(YF, RF, .374)], [(YR, RR, .384)]
ss = lambda t: (lambda q: q * q * (3 - 2 * q))(max(0, min(1, t)))

# -- front fender: broad, flat-topped, square shoulders --
def lean(x, y, z):
    return x, y + .42 * max(0, x - .52)**1.6 * max(0, min(1, (-1.75 - y) / .5)) - .50 * ss((y + .9) / .4) * max(0, z - .12), z
T = Fn({-2.30: .30, -2.28: .43, -2.22: .525, -2.08: .615, -1.85: .705, -1.60: .765, -1.40: .775, -1.1: .745, -.85: .665, -.62: .565, -.42: .50})
XI = Fn({-2.30: .56, -2.1: .545, -1.9: .525, -1.4: .52, -1.04: .524, -.85: .65, -.65: .82, -.42: .905})
XO = Fn({-2.30: .87, -2.1: .92, -1.75: .948, -1.1: .95, -.42: .935})
zb = arched({-2.30: .13, -.42: .12}, WF)
well = lambda y: .537 if abs(y - YF) < .378 else XI(y) + .012
ff = loft('ffender', [
    (XI, .125, 0, 0, 1),
    (lambda y: XI(y) + .012, lambda y: T(y) - .045, .03, 3, 1),
    (lambda y: XI(y) * .6 + XO(y) * .4, lambda y: T(y) + .008, .22, 5, 1),
    (lambda y: XO(y) - .02, lambda y: T(y) - .03, .035, 3, 2),
    (XO, lambda y: max(zb(y) + .012, T(y) * .66), .05, 3, 2),
    (lambda y: XO(y) - .015 * (zb(y) < .2), zb, 0, 0, 1, 'Trim'),
    (well, zb, 0, 0, 1, 'Trim'),
    (well, .125, 0, 0, 1, 'Trim')], -2.30, -.42, breaks=arch_breaks(WF), warp=lean, step=.07)

# -- bulky side pod and short rear fender --
TI = Fn({-.60: .53, -.35: .60, 0: .635, .5: .655, .85: .71, 1.15: .80, 1.45: .83, 1.75: .80, 2.10: .72})
XIR = Fn({-.60: .49, .2: .48, .7: .50, 1.05: .54, 1.5: .555, 2.10: .56})
XOR = Fn({-.60: .85, -.35: .895, .1: .915, .7: .935, 1.05: .95, 1.7: .95, 2.10: .925})
ZS = Fn({-.60: .46, -.3: .535, .2: .565, .7: .61, 1.0: .70, 1.42: .785, 1.75: .76, 2.10: .68})
zb2 = arched({-.60: .12, 1.04: .12, 1.7: .20, 1.82: .28, 2.10: .34}, WR)
tuck = Fn({-.60: .09, .2: .12, .65: .09, 1.0: .0, 2.10: .0})
low = Fn({-.60: .10, 1.80: .10, 1.95: .32, 2.10: .34})
wellr = lambda y: .585 if abs(y - YR) < .386 else XIR(y) + .012
rs = loft('rside', [
    (XIR, low, 0, 0, 1),
    (XIR, TI, .03, 3, 2),
    (lambda y: XIR(y) * .4 + XOR(y) * .6, lambda y: TI(y) * .55 + ZS(y) * .45 + .03, .3, 5, 1),
    (XOR, ZS, .04, 4, 1),
    (lambda y: XOR(y) - tuck(y) * .10, lambda y: max(zb2(y) + .012, ZS(y) * .64), .04, 3, 2),
    (lambda y: XOR(y) - tuck(y), zb2, 0, 0, 1, 'Trim'),
    (wellr, zb2, 0, 0, 1, 'Trim'),
    (wellr, low, 0, 0, 1, 'Trim')], -.60, 2.10, breaks=arch_breaks(WR), step=.08)

# -- low wide nose running down to the splitter, tub, tail deck --
nz = Fn({-2.36: .16, -2.35: .21, -2.28: .285, -2.1: .385, -1.8: .50, -1.4: .60, -1.0: .655, -.5: .66, .6: .67, 1.1: .645, 1.6: .58, 2.10: .53})
nw = Fn({-2.36: .30, -2.33: .36, -2.2: .385, -1.8: .36, -1.4: .37, -1.0: .44, -.6: .56, .2: .57, 1.0: .562, 2.10: .57})
nb = Fn({-2.36: .12, 1.4: .12, 1.85: .30, 2.10: .34})
tub = loft('tub', [
    (0, nb, 0, 0, 1, 'Trim'), (lambda y: nw(y) - .01, nb, .0, 0, 1),
    (nw, lambda y: nb(y) + (nz(y) - nb(y)) * .55, .04, 3, 1),
    (lambda y: nw(y) * .80, lambda y: nz(y) - .010, .05, 4, 2),
    (0, lambda y: nz(y) + .010, .1, 3, 1)], -2.36, 2.10, sym=True, step=.08, caps=(None, 'Trim'))

# -- taller cabin, engine cover --
cz = Fn({-1.0: .63, -.92: .70, -.74: .83, -.52: .935, -.25: 1.005, .05: 1.03, .4: 1.02, .8: .97, 1.2: .88, 1.6: .75, 1.95: .60, 2.06: .55})
cw = Fn({-1.0: .18, -.97: .27, -.88: .38, -.72: .46, -.45: .515, -.05: .53, .35: .50, .8: .40, 1.25: .28, 1.7: .17, 2.06: .07}, .02)
can = loft('canopy', [
    (0, .45, 0, 0, 1), (lambda y: cw(y) + .012, .45, 0, 0, 1),
    (lambda y: cw(y) + .010, .665, .03, 2, 2),
    (lambda y: cw(y) * (.83 - .10 * max(0, min(1, (y - .5) / 1.2))), lambda y: .63 + (cz(y) - .63) * .90, .12, 6, 1),
    (0, lambda y: cz(y) + .012, .25, 4, 1)], -1.0, 2.06, sym=True, step=.06, caps=(None, 'Trim'))
region(can, [(-1.3, .50), (-.60, .50), (-.30, .74, .03), (-.22, 1.20), (-1.3, 1.2)], 'Glass', border=.012, r=0)
region(can, [(-.50, .695, .03), (.40, .705, .05), (.33, .86, .06), (.02, .955, .05), (-.265, .945, .02)], 'Glass', border=.012)

# -- openings, lamps, shut lines --
louvres(ff, .64, .86, (-1.57, -1.49, -1.41, -1.33), w=.04, depth=.025)
fr = lambda c, n: n.y < -.15 and c.y < -1.8
region(ff, [(.575, .445), (.86, .415), (.885, .56), (.83, .585), (.575, .56)], 'LampHousing', 'front', fr, r=.025)
for x in (.60, .70, .80): region(ff, [(x, .468 - (x - .6) * .1), (x + .075, .460 - (x - .6) * .1), (x + .075, .54), (x, .54)], 'HeadLight', 'front', fr, r=.028, depth=-.004)
region(ff, [(.60, .17), (.85, .17), (.86, .345), (.60, .365)], 'Trim', 'front', lambda c, n: n.y < -.5 and c.y < -2.1, depth=.03, r=.04)
region(ff, [(-1.0, .155), (-.56, .155), (-.66, .40), (-.95, .40)], 'Trim', 'side', lambda c, n: n.x > .5, depth=.015, r=.03)
region(rs, [(.51, .15), (.77, .15), (.82, .41), (.51, .48)], 'Trim', 'front', lambda c, n: n.y < -.9 and c.y < -.5, depth=.25, r=.03)
region(rs, [(.28, .30), (.62, .30), (.74, .53), (.44, .50)], 'Trim', 'side', lambda c, n: n.x > .2 and c.x > .6, depth=.035, r=.03)
for o in (ff, rs): region(o, [(-2.6, 0), (2.6, 0), (2.6, .155), (-2.6, .155)], 'Carbon', 'side', lambda c, n: n.x > .3, r=0)
tail = lambda c, n: n.y > .9 and c.y > 2
region(rs, [(.59, .37), (.895, .37), (.895, .555), (.59, .555)], 'Trim', 'front', tail, depth=.05, r=.025)
region(rs, [(.66, .575), (.905, .575), (.90, .655), (.66, .675)], 'LampHousing', 'front', tail, r=.015)
for x in (.675, .79): region(rs, [(x, .587), (x + .1, .587), (x + .1, .64), (x, .65)], 'TailLight', 'front', tail, r=.02, depth=-.006)
region(rs, [(-1, -3), (1.2, -3), (1.2, .86), (-1, .86)], None, 'top', lambda c, n: n.z > -.2, border=.006, r=0)
region(can, [(-.60, .63), (.53, .63), (.45, .90, .09), (.04, .985, .06), (-.28, .985, .03)], None, 'side', lambda c, n: n.z < .8 and (c.y > -.12 or c.z < .675), border=.006)
region(can, [(-1, -3), (1.2, -3), (1.2, .70), (-1, .70)], None, 'top', border=.006, r=0)
region(tub, [(-1, -3), (1.2, -3), (1.2, -1.15), (0, -1.06), (-1, -1.06)], None, 'top', lambda c, n: n.z > -.2, border=.006, r=0)
region(tub, [(-.26, .145), (.26, .145), (.28, .195), (-.28, .195)], 'Trim', 'front', lambda c, n: n.y < -.3 and c.y < -2.2, depth=.03, r=.02)
# roof scoop
sz = Fn({-.05: 1.088, .25: 1.094, .6: 1.07, 1.0: .985, 1.4: .86}); sw = Fn({-.05: .185, .4: .17, .9: .11, 1.4: .04})
sn = loft('scoop', [(0, lambda y: sz(y) - .13, 0, 0, 1), (lambda y: sw(y) * 1.15, lambda y: sz(y) - .13, 0, 0, 1), (lambda y: sw(y) * .86, sz, .04, 4, 1), (0, lambda y: sz(y) + .004, 0, 0, 1)], -.05, 1.4, sym=True,
          warp=lambda x, y, z: (x, y - .25 * (z - 1.03) * (y < .1), z))
region(sn, [(-.172, 1.0), (.172, 1.0), (.152, 1.078), (-.152, 1.078)], 'Trim', 'front', lambda c, n: n.y < -.5, depth=.045, r=.02)

# black underneath the tail
for o in (rs, tub): region(o, [(YR - .45, 0), (3, 0), (3, .46), (YR - .45, .46)], 'Trim', 'side', lambda c, n: abs(n.x) > .5 and (c.x < .7 and abs(c.x) > .2), r=0)

# -- carbon --
half = [(0, -2.36), (.40, -2.355), (.70, -2.31), (.87, -2.20), (.94, -2.06), (.94, -1.815)]
plate('splitter', half + [(-x, y) for x, y in half[::-1][:-1]], .022, 'Carbon', 'xy', .075, .006)
half = [(.53, -1.87), (.53, -1.05), (.94, -1.05), (.94, 1.04), (.57, 1.04), (.57, 1.88)]
plate('floor', half + [(-x, y) for x, y in half[::-1]], .03, 'Carbon', 'xy', .080, .006)
dz = Fn({-2.30: .10, -2.05: .24, -1.75: .36, -1.35: .40, -.95: .30, -.54: .11})
for s in (1, -1):
    sheet('channel', [[(s * x, y, dz(y) - (.05 * max(0, (x - .4) / .5) if y > -1.05 else 0)) for x in (.2, .35, .45, .515 if y < -1.0 else .66, .528 if y < -1.0 else .86)] for y in [-2.30 + i * .11 for i in range(17)]], .012, 'Carbon')
diffuser(1.42, 2.19, .075, .31, .55, .55, (0, .18, .36), side=False)
for s in (1, -1):
    sheet('diffo', [[(s * (.55 + .36 * u / 4), 1.86 + .32 * i / 5, .16 + .13 * i / 5) for u in range(5)] for i in range(6)], .014, 'Carbon')
    plate('dmid', [(1.85, .08), (2.17, .10), (2.20, .33), (1.87, .18)], .010, 'Carbon', 'yz', s * .56)
    plate('dend', [(1.85, .08), (2.15, .08), (2.20, .13), (2.20, .34), (1.95, .34), (1.85, .28)], .012, 'Carbon', 'yz', s * .915, .004)
for i in range(4): box('slat', (1.08, .05, .010), (0, 2.10, .365 + i * .034), 'Carbon', (18, 0, 0))

# -- tail: wing hung from two swan necks, small end plates, short fin --
for s in (1, -1):
    plate('end', [(1.90, .86), (2.20, .83), (2.235, .86), (2.235, 1.055), (2.21, 1.075), (1.98, 1.03), (1.90, .98)], .012, 'Carbon', 'yz', s * .90, .004)
    neck = [(1.55, .58), (1.80, .56), (1.83, .80), (1.90, .985), (1.97, 1.02), (2.09, 1.005), (2.09, .965), (2.11, .965), (2.11, 1.03), (1.96, 1.062), (1.85, 1.02), (1.72, .84)]
    plate('neck', neck, .014, 'Carbon', 'yz', s * .40, .004)
    tube('exhaust', [(s * .20, 1.88, .59), (s * .20, 1.97, .61), (s * .20, 2.06, .61)], .042, 'Metal', 16)
    cylinder('exin', .035, .01, (s * .20, 2.062, .61), 'Trim', 'y')
box('rainb', (.13, .04, .085), (0, 2.145, .415), 'LampHousing', round_=.008)
box('rain', (.10, .02, .055), (0, 2.162, .415), 'TailLight', round_=.006)
aero('wing', 1.80, .30, (0, 2.06, .965), angle=9)
aero('wflap', 1.80, .10, (0, 2.185, 1.025), angle=30)
fin('fin', [(.70, .95), (1.0, 1.02), (1.35, 1.03), (1.72, .98), (1.95, .86), (2.02, .64), (1.5, .70)], .016)
mirror_pod(.70, -.53, .84, (.47, -.56, .74), w=.18, h=.095)
for o in (ff, rs): mirrored(o)

for k in CORNERS:
    f = k[1] == 'F'
    wheel(k, TF if f else TR, YF if f else YR, RF if f else RR, .29 if f else .31, rim=.69, spokes=6, style='block', dish=.2)
clearance()
finish('lmp3')

import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lmp_parts import *
# LMP2 prototype. 4.75 x 1.90 x 1.05 m, wheelbase 3.00 m
YF, YR, RF, RR = -1.50, 1.50, .342, .355
TF, TR = 1.58, 1.54
WF, WR = [(YF, RF, .386)], [(YR, RR, .386)]
smooth = lambda t: (lambda q: q * q * (3 - 2 * q))(max(0, min(1, t)))

# -- front fender: round, upright, narrow --
def lean(x, y, z):
    return x, y + .34 * max(0, x - .60)**1.5 * max(0, min(1, (-1.85 - y) / .5)) - .5 * smooth((y + .95) / .4) * max(0, z - .12), z
T = Fn({-2.38: .28, -2.365: .38, -2.31: .49, -2.18: .615, -1.95: .735, -1.70: .80, -1.48: .81, -1.2: .765, -.92: .65, -.66: .53, -.46: .45})
XI = Fn({-2.38: .66, -2.25: .60, -2.0: .55, -1.45: .54, -1.09: .541, -.90: .665, -.72: .83, -.46: .91})
XO = Fn({-2.38: .86, -2.2: .915, -1.85: .945, -1.2: .95, -.46: .94})
zb = arched({-2.38: .13, -.46: .12}, WF)
well = lambda y: .553 if abs(y - YF) < .39 else XI(y) + .012
ff = loft('ffender', [
    (XI, .125, 0, 0, 1),
    (XI, lambda y: T(y) - .06, .06, 4, 1),
    (lambda y: XI(y) * .5 + XO(y) * .5, lambda y: T(y) + .03, .4, 6, 1),
    (lambda y: XO(y) - .012, lambda y: T(y) - .06, .06, 4, 2),
    (XO, lambda y: max(zb(y) + .012, T(y) * .52), .10, 3, 1),
    (lambda y: XO(y) - .015 * (zb(y) < .2), zb, 0, 0, 1, 'Trim'),
    (well, zb, 0, 0, 1, 'Trim'),
    (well, .125, 0, 0, 1, 'Trim')], -2.38, -.46, breaks=arch_breaks(WF), warp=lean, step=.07)

# -- side pod, strongly undercut, and rear fender falling to a low tail --
TI = Fn({-.62: .50, -.4: .555, 0: .58, .55: .60, .95: .68, 1.28: .79, 1.55: .815, 1.85: .77, 2.18: .66})
XIR = Fn({-.62: .47, .2: .45, .7: .48, 1.05: .54, 1.5: .555, 2.18: .56})
XOR = Fn({-.62: .83, -.4: .875, .1: .90, .7: .925, 1.12: .95, 1.8: .95, 2.18: .915})
ZS = Fn({-.62: .42, -.3: .47, .2: .485, .75: .55, 1.08: .70, 1.5: .765, 1.85: .72, 2.18: .61})
zb2 = arched({-.62: .12, 1.11: .12, 1.7: .22, 1.89: .32, 2.18: .42}, WR)
tuck = Fn({-.62: .16, .2: .20, .7: .13, 1.06: .0, 2.18: .0})
low = Fn({-.62: .10, 1.86: .10, 2.0: .34, 2.18: .42})
wellr = lambda y: .585 if abs(y - YR) < .388 else XIR(y) + .012
rs = loft('rside', [
    (XIR, low, 0, 0, 1),
    (XIR, TI, .045, 4, 2),
    (lambda y: XIR(y) * .45 + XOR(y) * .55, lambda y: TI(y) * .6 + ZS(y) * .4 + .05, .4, 6, 1),
    (XOR, ZS, .06, 5, 1),
    (lambda y: XOR(y) - tuck(y) * .25, lambda y: max(zb2(y) + .012, ZS(y) * .66), .06, 3, 2),
    (lambda y: XOR(y) - tuck(y), zb2, 0, 0, 1, 'Trim'),
    (wellr, zb2, 0, 0, 1, 'Trim'),
    (wellr, low, 0, 0, 1, 'Trim')], -.62, 2.18, breaks=arch_breaks(WR), step=.08)

# -- raised round nose, tub, tail deck --
nz = Fn({-2.455: .30, -2.445: .335, -2.38: .395, -2.2: .47, -1.9: .545, -1.5: .60, -1.1: .625, -.5: .62, .6: .62, 1.1: .59, 1.6: .52, 2.0: .45, 2.18: .43})
nw = Fn({-2.455: .11, -2.43: .18, -2.35: .235, -2.15: .275, -1.8: .30, -1.4: .335, -1.05: .40, -.6: .52, .2: .55, 1.0: .562, 2.18: .57})
nb = Fn({-2.455: .255, -2.40: .225, -2.2: .21, -1.6: .20, -1.0: .13, 1.45: .13, 1.9: .30, 2.18: .33})
tub = loft('tub', [
    (0, nb, 0, 0, 1), (lambda y: nw(y) * .84, nb, .06, 4, 1),
    (nw, lambda y: nb(y) * .45 + nz(y) * .55, .06, 4, 1),
    (lambda y: nw(y) * .76, lambda y: nz(y) - .012, .05, 4, 2),
    (0, lambda y: nz(y) + .014, .1, 3, 1)], -2.455, 2.18, sym=True, step=.08, caps=(None, 'Trim'))

# -- cockpit bubble, upright and narrow, engine cover --
cz = Fn({-1.05: .59, -.96: .67, -.78: .80, -.55: .905, -.28: .970, .0: .993, .3: .99, .7: .955, 1.15: .86, 1.6: .72, 2.0: .555, 2.16: .475})
cw = Fn({-1.05: .15, -1.02: .23, -.93: .335, -.76: .42, -.5: .48, -.1: .505, .25: .475, .7: .36, 1.2: .235, 1.7: .14, 2.16: .06}, .02)
can = loft('canopy', [
    (0, .45, 0, 0, 1), (lambda y: cw(y) + .012, .45, 0, 0, 1),
    (lambda y: cw(y) + .010, .62, .03, 2, 2),
    (lambda y: cw(y) * (.82 - .12 * max(0, min(1, (y - .5) / 1.2))), lambda y: .59 + (cz(y) - .59) * .88, .18, 7, 1),
    (0, lambda y: cz(y) + .012, .22, 4, 1)], -1.05, 2.16, sym=True, step=.06, caps=(None, 'Trim'))
region(can, [(-1.3, .50), (-.62, .50), (-.36, .70, .03), (-.27, 1.20), (-1.3, 1.2)], 'Glass', border=.012, r=0)
region(can, [(-.555, .66, .03), (.15, .675, .05), (.13, .80, .06), (-.05, .895, .05), (-.315, .895, .02)], 'Glass', border=.012)

# -- openings, lamps, shut lines --
up = lambda c, n: n.z > .3
out = lambda c, n: n.x > .5
louvres(ff, .67, .86, (-1.64, -1.57, -1.50, -1.43), w=.034, depth=.025)
louvres(rs, .65, .86, (1.37, 1.44, 1.51, 1.58), w=.034, depth=.025)
fr = lambda c, n: n.y < -.15 and c.y < -1.85
region(ff, [(.70, .38), (.855, .38), (.875, .60), (.69, .60)], 'LampHousing', 'front', fr, r=.035)
for z in (.415, .505): region(ff, [(.725, z), (.840, z), (.846, z + .07), (.722, z + .07)], 'HeadLight', 'front', fr, r=.03, depth=-.004)
region(ff, [(-1.06, .155), (-.74, .155), (-.86, .43), (-.99, .40)], 'Trim', 'side', out, depth=.02, r=.03)
region(rs, [(.49, .15), (.66, .15), (.80, .38), (.49, .45)], 'Trim', 'front', lambda c, n: n.y < -.9 and c.y < -.5, depth=.25, r=.03)
for o in (ff, rs): region(o, [(-2.6, 0), (2.6, 0), (2.6, .15), (-2.6, .15)], 'Carbon', 'side', lambda c, n: n.x > .3, r=0)
region(rs, [(.15, .44), (.50, .475), (.50, .53), (.15, .525)], 'Trim', 'side', lambda c, n: n.x > .05 and c.x > .5, depth=.03, r=.02)
tail = lambda c, n: n.y > .9 and c.y > 2
region(rs, [(.585, .44), (.775, .44), (.775, .60), (.585, .62)], 'Trim', 'front', tail, depth=.04, r=.02)
region(rs, [(.795, .445), (.898, .445), (.894, .592), (.795, .608)], 'LampHousing', 'front', tail, r=.012)
for z in (.462, .532): region(rs, [(.808, z), (.884, z), (.884, z + .056), (.808, z + .056)], 'TailLight', 'front', tail, r=.018, depth=-.006)
region(rs, [(-1, -3), (1.2, -3), (1.2, .78), (-1, .78)], None, 'top', lambda c, n: n.z > -.2, border=.006, r=0)
region(can, [(-.60, .60), (.27, .60), (.23, .84, .08), (.0, .94, .06), (-.33, .94, .03)], None, 'side', lambda c, n: n.z < .8 and (c.y > -.15 or c.z < .63), border=.006)
region(can, [(-1, -3), (1.2, -3), (1.2, .52), (-1, .52)], None, 'top', border=.006, r=0)
region(tub, [(-1, -3), (1.2, -3), (1.2, -1.62), (-1, -1.62)], None, 'top', lambda c, n: n.z > -.5, border=.006, r=0)
# air box on the roof, blending into the shark fin
sz = Fn({-.02: 1.046, .25: 1.048, .6: 1.02, 1.1: .91}); sw = Fn({-.02: .165, .4: .145, .8: .085, 1.1: .03})
sn = loft('airbox', [(0, lambda y: sz(y) - .12, 0, 0, 1), (lambda y: sw(y) * 1.1, lambda y: sz(y) - .12, 0, 0, 1), (lambda y: sw(y) * .86, sz, .045, 5, 1), (0, lambda y: sz(y) + .004, 0, 0, 1)], -.02, 1.1, sym=True,
          warp=lambda x, y, z: (x, y - .25 * (z - 1.0) * (y < .1), z))
region(sn, [(-.15, .95), (.15, .95), (.132, 1.036), (-.132, 1.036)], 'Trim', 'front', lambda c, n: n.y < -.5, depth=.045, r=.02)

# black underneath the tail
region(tub, [(-.9, 0), (3, 0), (3, .41), (-.9, .41)], 'Trim', 'side', lambda c, n: n.z < -.3, r=0)
for o in (rs, tub): region(o, [(YR - .45, 0), (3, 0), (3, .40), (YR - .45, .40)], 'Trim', 'side', lambda c, n: abs(n.x) > .5 and (c.x < .7 and abs(c.x) > .2), r=0)

# -- carbon --
half = [(0, -2.40), (.25, -2.42), (.60, -2.40), (.82, -2.33), (.925, -2.20), (.94, -2.08), (.94, -1.90)]
plate('splitter', half + [(-x, y) for x, y in half[::-1][:-1]], .022, 'Carbon', 'xy', .075, .006)
half = [(.575, -1.95), (.575, -1.105), (.94, -1.105), (.94, 1.105), (.57, 1.105), (.57, 1.95)]
plate('floor', half + [(-x, y) for x, y in half[::-1]], .03, 'Carbon', 'xy', .080, .006)
dz = Fn({-2.36: .09, -2.1: .13, -1.7: .20, -1.3: .23, -.9: .19, -.56: .11})
for s in (1, -1):
    sheet('channel', [[(s * x, y, dz(y) - (.05 * max(0, (x - .4) / .5) if y > -1.1 else 0)) for x in (.0, .22, .42, .53 if y < -1.05 else .66, .545 if y < -1.05 else .86)] for y in [-2.36 + i * .1125 for i in range(17)]], .012, 'Carbon')
    w = aero('flap', .42, .17, (0, 0, 0), angle=12); move(w, (s * .44, -2.24, .215))
    # suspension seen in the channel
    for a, b in (((.29, -1.66, .44), (.64, -1.52, .42)), ((.31, -1.30, .46), (.64, -1.46, .42)), ((.28, -1.68, .28), (.64, -1.52, .24)), ((.30, -1.30, .28), (.64, -1.46, .24))):
        tube('arm', [(s * a[0], *a[1:]), (s * .545, *(a[i] + (b[i] - a[i]) * .78 for i in (1, 2)))], .013, 'Carbon', 8, 1)
diffuser(1.50, 2.26, .075, .31, .55, .55, (0, .18, .36), side=False)
for s in (1, -1):
    sheet('diffo', [[(s * (.55 + .37 * u / 4), 1.94 + .32 * i / 5, .17 + .15 * i / 5) for u in range(5)] for i in range(6)], .014, 'Carbon')
    plate('dmid', [(1.93, .08), (2.24, .10), (2.28, .33), (1.95, .18)], .010, 'Carbon', 'yz', s * .56)
    plate('dend', [(1.95, .08), (2.22, .08), (2.28, .14), (2.28, .42), (2.12, .42), (1.95, .30)], .012, 'Carbon', 'yz', s * .915, .004)
for i in range(3): box('slat', (1.0, .05, .010), (0, 2.17, .345 + i * .030), 'Carbon', (18, 0, 0))

# -- tail: wing on its end plates, fin, pylons --
for s in (1, -1):
    plate('end', [(1.80, .74), (2.10, .60), (2.26, .52), (2.29, .55), (2.29, 1.00), (2.26, 1.045), (1.98, 1.00), (1.86, .92)], .014, 'Paint', 'yz', s * .918, .004)
    plate('pylon', [(1.72, .48), (1.96, .46), (2.14, .925), (2.02, .925)], .014, 'Carbon', 'yz', s * .24, .004)
    tube('exhaust', [(s * .155, 1.84, .56), (s * .155, 1.98, .565), (s * .155, 2.07, .56)], .040, 'Metal', 16)
    cylinder('exin', .033, .01, (s * .155, 2.072, .56), 'Trim', 'y')
box('rainb', (.12, .04, .08), (0, 2.20, .39), 'LampHousing', round_=.008)
box('rain', (.09, .02, .05), (0, 2.215, .39), 'TailLight', round_=.006)
aero('wing', 1.83, .31, (0, 2.085, .955), angle=9)
aero('wflap', 1.83, .10, (0, 2.225, 1.012), angle=30)
fin('fin', [(.45, .95), (.80, 1.00), (1.2, 1.03), (1.75, 1.035), (2.02, 1.02), (2.08, .95), (2.08, .58), (1.5, .62)], .014)
mirror_pod(.66, -.58, .785, (.45, -.60, .70), w=.16)
for o in (ff, rs): mirrored(o)

for k in CORNERS:
    f = k[1] == 'F'
    wheel(k, TF if f else TR, YF if f else YR, RF if f else RR, .29 if f else .31, rim=.67, spokes=5, style='block', dish=.2)
clearance()
finish('lmp2')

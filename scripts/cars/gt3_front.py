import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gt_parts import *
# A front-engined GT3 car in the manner of the AMG GT3: a long bonnet with one big extractor,
# a wide grille with upright bars, almond lamps, the cabin far back and a round tail
FA, RA = -1.375, 1.27
RF, RR, WF, WR = .345, .355, .30, .31
TF, TR = 1.70, 1.695

# -- Body ---------------------------------------------------------------------
def bend(x, y, z):
    f = 1 - smooth((y + 2.26) / .85); r = smooth((y - 1.60) / .6)
    front = .36 * x ** 3 + .15 * smooth((z - .46) / .26) + .02 * smooth((.30 - z) / .15)
    back = -.22 * x ** 3 - .07 * smooth((.56 - z) / .4) - .11 * smooth((z - .64) / .22)
    return y + f * front + r * back
body = Loft('body', [
    dict(x=[(-2.26, .84), (-1.9, .95), (-1.4, .965), (-.92, .95), (-.6, .925), (.5, .925), (.85, .96), (1.3, .97), (2.28, .88)], z=.09),
    dict(x=[(-2.26, .91), (-1.92, 1.0), (-1.45, 1.018), (-1.02, 1.01), (-.88, .965), (-.6, .945), (.40, .945), (.70, .99), (.95, 1.02), (1.55, 1.02), (2.28, .94)],
         z=[(-2.26, .22), (-1.3, .30), (0, .22), (1.2, .30), (2.28, .36)], r=.05, b=.006),
    dict(x=[(-2.26, .895), (-1.92, .995), (-1.45, 1.024), (-1.02, 1.012), (-.88, .945), (-.6, .910), (.35, .910), (.70, .985), (.95, 1.026), (1.55, 1.028), (2.28, .94)],
         z=[(-2.26, .44), (-1.9, .53), (-1.3, .58), (-.6, .58), (.3, .61), (.9, .64), (1.4, .67), (2.28, .62)], r=.08, b=.012),
    dict(x=[(-2.26, .80), (-1.92, .905), (-1.4, .955), (-1.02, .945), (-.75, .875), (.2, .865), (.75, .90), (1.25, .935), (1.6, .925), (2.28, .82)],
         z=[(-2.26, .585), (-1.95, .685), (-1.65, .755), (-1.3, .795), (-1.0, .80), (-.5, .815), (.3, .85), (.75, .885), (1.15, .91), (1.55, .895), (1.95, .83), (2.28, .765)], r=.055, b=.006),
    dict(x=[(-2.26, .62), (-1.9, .68), (-1.4, .68), (-.9, .70), (-.2, .76), (.6, .76), (1.2, .73), (2.28, .66)],
         z=[(-2.26, .605), (-1.95, .705), (-1.65, .782), (-1.3, .822), (-1.0, .826), (-.4, .85), (.5, .885), (1.1, .925), (1.5, .915), (1.95, .85), (2.28, .80)], r=.07),
    dict(x=[(-2.26, .48), (-1.9, .50), (-1.4, .49), (-.9, .53), (-.2, .64), (.6, .64), (1.2, .60), (2.28, .54)],
         z=[(-2.26, .608), (-1.9, .71), (-1.4, .785), (-1.0, .815), (-.5, .855), (.5, .885), (1.1, .915), (1.5, .91), (1.95, .86), (2.28, .825)], r=.07),
    dict(z=[(-2.26, .622), (-1.9, .735), (-1.4, .825), (-1.0, .855), (-.5, .885), (.5, .90), (1.1, .92), (1.5, .915), (1.95, .868), (2.28, .84)]),
], -2.26, 2.28, nose=.06, tail=.045, warp=bend)

# -- Cabin, far back, its roof one long arc into the tail -----------------------
def cabbend(x, y, z): return y + .24 * (x / .7) ** 2 * (1 - smooth((y + .55) / .9))
cab = Loft('cabin', [
    dict(x=[(-.55, .70), (0, .79), (.7, .80), (1.2, .74), (2.05, .56)], z=[(-.55, .70), (.6, .72), (1.05, .78), (2.05, .76)]),
    dict(x=[(-.55, .69), (0, .775), (.7, .785), (1.2, .72), (2.05, .54)], z=[(-.55, .72), (0, .84), (.7, .87), (1.2, .90), (2.05, .81)], r=.03, b=.012),
    dict(x=[(-.55, .65), (-.1, .63), (.3, .585), (.7, .56), (1.2, .535), (2.05, .47)],
         z=[(-.55, .765), (-.30, .90), (.0, 1.055), (.30, 1.16), (.62, 1.195), (1.0, 1.155), (1.5, 1.00), (2.05, .80)], r=.06, b=.006),
    dict(z=[(-.55, .805), (-.30, .94), (.0, 1.10), (.30, 1.208), (.60, 1.24), (1.0, 1.20), (1.5, 1.042), (2.05, .83)]),
], -.55, 2.05, step=.07, nose=0, tail=0, warp=cabbend)
P = cab.track(2, 'hi', -.44, .22); fr = look(56)
e = [(u - .012, v) for u, v in flat(P, fr)]
top = e[-1][1]
framed(cab, rnd(e + [(0, top + .03)] + [(-u, v) for u, v in e[::-1]] + [(0, e[0][1] - .075)], .03), fr, seal=.014)
s = [p for p in e if p[1] > top - .10]                       # the sun strip
panel(cab, s + [(0, top + .03)] + [(-u, v) for u, v in s[::-1]] + [(-.3, s[0][1] + .022), (0, s[0][1] + .03), (.3, s[0][1] + .022)], fr, 'LampHousing', .0055, skirt=.001)
cowl(body, cab, -.47, .62, curve_=.24)
both(tube('wiper', [(.06, -.40, .905), (.44, -.16, .965)], .006, 'Trim', 6))
T = cab.track(2, 'lo'); belt = line([(-.6, .85), (0, .88), (.7, .90), (1.4, .955)])
panel(cab, along(T, .60, .78, 4, .006) + [(.78, belt(.78) - .012), (.70, belt(.70) - .012)], SIDE, 'Trim', .0025, both=True, far=.2)
door = [p for p in along(T, -.15, .61, 24, .014) if p[1] > belt(p[0]) + .015]
framed(cab, rnd(door + [(.70, belt(.70)), (door[0][0] - .02, belt(door[0][0]))], .02), SIDE, both=True, far=.2)
quarter = rnd(along(T, .655, 1.06, 8, .014) + [(1.30, .985), (1.20, belt(1.20) + .012), (.755, belt(.755))], .03)
framed(cab, quarter, SIDE, 'Carbon', both=True, far=.2)
for y in (.905, 1.0): panel(cab, [(y + .032 * math.cos(a * math.pi / 8), 1.015 + .032 * math.sin(a * math.pi / 8)) for a in range(16)], SIDE, 'Glass', .006, both=True, far=.2)
# rear window in the fastback, a dark strip above it
fr = look(66, True); m = [(x - .055, y, z) for x, y, z in cab.track(2, 'hi', 1.02, 1.70)]; e = flat(m, fr)
framed(cab, rnd(e + [(-u, v) for u, v in e[::-1]], .07), fr, seal=.016)
seam(cab, rnd([(-.40, .36), (-.04, .36), (-.04, .80), (-.40, .80)], .04) + [(-.40, .42)], TOP, both=False, far=1)
tube('aerial', [(0, .80, 1.22), (0, .85, 1.30)], .004, 'Trim', 6)

# -- Nose ---------------------------------------------------------------------
half = [(.60, .125), (.672, .20), (.665, .27), (.60, .38), (.49, .475), (.36, .518)]
grille = rnd(half + [(-x, z) for x, z in half[::-1]], [.04, .05, .06, .08, .08, .06, .06, .08, .08, .06, .05, .04])
skin = lambda x, z: surface(body, (x, -5, z), (0, 1, 0)).y
rim(body, grille, FRONT, .022, 'Carbon', .008, far=1.5)
opening(body, grille, FRONT, 1.90)
crest = line([(0, .520), (.36, .518), (.49, .475), (.60, .38), (.67, .27)], 0)
for i in range(-6, 7):                                        # upright bars, following the nose
    x = i * .0935
    if i == 0: continue
    z1 = crest(abs(x) + .010) - .004; zs = [.243 + (z1 - .243) * k / 6 for k in range(7)]
    plate('bar', [(skin(x, z) + .016 - .012 * math.sin(math.pi * k / 6), z) for k, z in enumerate(zs)] + [(skin(x, z) + .055, z) for z in zs[::-1]], .015, 'Metal', 'yz', x)
pts = [(x, skin(x, .24) + .02, .236) for x in (i * .0665 for i in range(-10, 11))]
tube('sill', pts, .011, 'Carbon', 8)
for z in (.165, .20): tube('slat', [(x * .95, y + .03, z) for x, y, _ in pts], .005, 'Carbon', 6)
at = Vector((0, skin(0, .375) + .004, .375))                  # a round badge
tube('badge', [(at.x + .108 * math.cos(a * math.pi / 20), at.y, at.z + .108 * math.sin(a * math.pi / 20)) for a in range(41)], .013, 'Metal', 12)
cylinder('badge', .100, .012, (at.x, at.y + .012, at.z), 'Trim', 'y', 40)
cylinder('badge', .030, .020, (at.x, at.y + .004, at.z), 'Metal', 'y', 24)
panel(body, [(.028 * math.cos(a * math.pi / 8), .585 + .018 * math.sin(a * math.pi / 8)) for a in range(16)], FRONT, 'Trim', .002, far=1.2)
for q in ([(.720, .236), (.860, .250)], [(.868, .262), (.884, .385)], [(.872, .396), (.712, .386)], [(.704, .374), (.714, .248)]): seam(body, q, FRONT, far=1.4, w=.006)

# -- Bonnet: one wide mouth, its floor rising back to the surface ---------------
a = math.atan2(.885 - .655, 1.0); fr = (Vector((1, 0, 0)), Vector((0, math.cos(a), math.sin(a))), Vector((0, -math.sin(a), math.cos(a))))
o = [(.13, -1.93), (.22, -1.88), (.255, -1.78), (.29, -1.40), (.335, -1.00)]
P3 = [(x, y, 0) for x, y in o + [(-x, y) for x, y in o[::-1]]]
flr = Vector((0, -1.00, .838)); d = flr.dot(fr[2])
cut(body.ob, prism(rnd([(x, (y + 1.0) / math.cos(a) + flr.dot(fr[1])) for x, y, _ in P3], .05), fr, d, d + .5, 'Paint'))
o = [(.12, -1.955), (.215, -1.90), (.248, -1.80), (.25, -1.70), (.19, -1.645)]
opening(body, rnd(o + [(-x, y) for x, y in o[::-1]], .04), TOP, .55)
opening(body, rnd([(.37, -.80), (.385, -.955), (.625, -.83), (.635, -.71)], .03), TOP, .80, both=True)
for i in range(2): panel(body, [(.34, -.90 + i * .075), (.66, -.80 + i * .075), (.66, -.77 + i * .075), (.34, -.87 + i * .075)], TOP, 'Paint', -.010, skirt=.006, both=True)
louvres(body, .755, .945, -1.665, .105, .048, 5, .66, skew=.125)
seam(body, [(0, -2.085), (.40, -2.055), (.58, -1.90), (.64, -1.40), (.70, -.66)], TOP)
for s in (1, -1): panel(body, [(s * .47 + .022 * math.cos(k * math.pi / 8), -1.93 + .045 * math.sin(k * math.pi / 8)) for k in range(16)], TOP, 'Trim', .002, far=.4)

# -- Flank: the great scoop behind the front wheel, pipes in the sill -----------
scoop = rnd([(-.945, .60), (-.90, .685), (-.44, .665), (-.415, .33), (-.64, .285), (-.765, .37), (-.87, .50)], [.05, .05, .03, .04, .08, .06, .05])
opening(body, scoop, SIDE, .80, both=True)
both(blade('vane', [(-.86, .63), (-.72, .46), (-.60, .31)], .05, .012, .895))
slots = [rnd([(-.60 + i * .088, .145), (-.555 + i * .088, .145), (-.525 + i * .088, .225), (-.57 + i * .088, .225)], .008, 2) for i in range(6)]
opening(body, slots, SIDE, .84, both=True)
opening(body, [(.14 + .062 * math.cos(k * math.pi / 12), .185 + .052 * math.sin(k * math.pi / 12)) for k in range(24)], SIDE, .82, both=True)
for s in (1, -1): exhaust((s * .955, .14, .185), .044, .12, (s, .12, 0))
opening(body, rnd([(.52, .15), (.74, .15), (.70, .245), (.60, .235)], .02), SIDE, .86, both=True)
for s in (1, -1): panel(body, rnd([(s * .80, 1.36), (s * .845, 1.36), (s * .865, 1.50), (s * .80, 1.49)], .015), TOP, 'Trim', .003, far=.5)

# -- Tail ---------------------------------------------------------------------
opening(body, rnd([(1.62, .16), (1.62, .50), (1.86, .495), (2.02, .40), (2.10, .16)], [.01, .03, .05, .05, .01]), SIDE, .825, both=True)
both(plate('fin', rnd([(1.66, .10), (1.66, .47), (1.80, .46), (2.07, .13), (2.07, .10)], .02), .010, 'Carbon', 'yz', .985))
for x in (.87, .92): both(plate('fin', rnd([(1.70, .12), (1.70, .46), (1.86, .45), (2.04, .20), (2.04, .12)], .02), .006, 'Carbon', 'yz', x))
cut(body.ob, prism([(1.45, -.1), (2.6, -.1), (2.6, .41), (2.10, .375), (1.45, .092)], SIDE, -.60, .60))
opening(body, rnd([(-.72, .02), (-.70, .20), (-.60, .395), (.60, .395), (.70, .20), (.72, .02)], [.01, .05, .05, .05, .05, .01]), REAR, 2.02)
diffuser(1.45, 2.17, .095, .33, .60, 4, tail=.09)
seam(body, [(-.90, .505), (-.60, .47), (.60, .47), (.90, .505)], REAR, both=False, far=1.7)
seam(body, [(-.36, .655), (.36, .655)], REAR, both=False, far=1.7)

# -- Arches -------------------------------------------------------------------
for y, r, z in ((FA, .380, .350), (RA, .392, .362)):
    wheel_well(body, y, r, z, .60)
    arch_lip(body, y, z, r, .026, lift=.010)
seam(body, c2([(-.41, .84), (-.43, .70), (-.43, .30), (.30, .27), (.45, .45), (.62, .86)], 8), SIDE, far=.5)
panel(body, rnd([(.42, .755), (.60, .755), (.60, .80), (.42, .80)], .02), SIDE, 'LampHousing', .003, far=.5, both=True)
panel(body, [(-.95, .09), (.83, .09), (.83, .118), (-.95, .118)], SIDE, 'Carbon', .005, far=.5, both=True, skirt=.01)
both(plate('skirt', [(.80, -.94), (1.010, -.92), (.990, -.45), (.990, .40), (1.015, .84), (.80, .86)], .012, 'Carbon', 'xy', .086))

# -- Lamps --------------------------------------------------------------------
lamp = rnd([(.575, .515), (.630, .452), (.790, .462), (.875, .540), (.885, .655), (.845, .688), (.730, .682)], [.025, .03, .05, .06, .04, .03, .05])
panel(body, lamp, FRONT, 'LampHousing', .002, far=1.2, both=True)
for k in range(3):
    x = .640 + k * .066; z = .535 + k * .020
    panel(body, rnd([(x, z), (x + .056, z + .012), (x + .058, z + .066), (x + .012, z + .052)], .010, 3), FRONT, 'HeadLight', .005, far=1.2, both=True)
    panel(body, rnd([(x + .012, .478 + k * .006), (x + .050, .480 + k * .010), (x + .046, .507 + k * .012), (x + .018, .503 + k * .008)], .010, 2), FRONT, 'HeadLight', .005, far=1.2, both=True)
panel(body, rnd([(.600, .532), (.612, .528), (.738, .664), (.840, .670), (.866, .645), (.872, .560), (.882, .560), (.878, .652), (.846, .682), (.732, .676)], .004, 2), FRONT, 'HeadLight', .006, far=1.2, both=True)
tail = rnd([(.35, .690), (.48, .655), (.80, .650), (.865, .690), (.850, .745), (.72, .765), (.52, .745)], [.02, .05, .04, .03, .03, .06, .06])
panel(body, tail, REAR, 'LampHousing', .002, near=3, far=1.5, both=True)
glass = rnd([(.385, .692), (.485, .667), (.795, .662), (.852, .693), (.839, .735), (.718, .753), (.525, .734)], [.01, .04, .03, .02, .02, .05, .05])
panel(body, glass, REAR, 'TailLight', .006, far=1.5, both=True)
for z in (.688, .722): panel(body, [(.46, z - .003), (.845, z - .003), (.845, z + .003), (.46, z + .003)], REAR, 'LampHousing', .0075, far=1.5, both=True, skirt=.002)
panel(body, rnd([(-.155, .775), (.155, .775), (.155, .792), (-.155, .792)], .006), REAR, 'TailLight', .005, far=1.5)
box('rain', (.10, .03, .035), (0, 2.17, .36), 'TailLight', round_=.005)

# the tail's own lip
lip = [(x / 10 * .80, 2.135 - .22 * abs(x / 10 * .80) ** 3) for x in range(-10, 11)]
panel(body, lip + [(x, y + .050) for x, y in lip[::-1]], TOP, 'Paint', .016, far=.7, facing=.2)

# -- Aerodynamics -------------------------------------------------------------
splitter(body, .08, 1.0, -1.80, .072, zref=.17, fence=.13)
fin(body, [(-2.13, .170), (-2.04, .180), (-1.94, .215), (-1.86, .275), (-1.80, .345), (-1.775, .40)], [.012, .045, .065, .065, .05, .02], rise=.2)
rearwing(1.93, .33, 2.20, 1.165, 8, rnd([(1.99, 1.03), (2.39, 1.015), (2.405, 1.245), (1.99, 1.255)], .02),
         c2([(2.02, .83), (1.97, .93), (1.945, 1.05), (1.97, 1.17), (2.05, 1.225), (2.13, 1.195)]), (.42,), widths=[.11 - .0023 * i for i in range(31)], t=.016)
mirror(.945, -.03, .965, (.775, .03, .875), w=.20)

for c in CORNERS:
    f = c[1] == 'F'
    wheel(c, TF if f else TR, FA if f else RA, RF if f else RR, WF if f else WR, rim=.70, spokes=10, style='spoke', dish=.22)
# measured from the middle of the wheelbase
by = Matrix.Translation((0, -(FA + RA) / 2, 0))
for me in {o.data for o in bpy.context.scene.objects if o.type == 'MESH'} | set(MASTERS): me.transform(by)
finish('gt3_front')

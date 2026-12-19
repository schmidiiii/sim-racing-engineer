"""A wingless Formula Ford 1600: cigar body, treaded tyres, engine in the open"""
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ow_parts import *
F, B = -1.225, 1.225
RF, RB = .267, .280; WF, WB = .165, .190; TF, TB = 1.500, 1.480

# ── Body: a slim wedge up to the driver's back ───────────────────────────────
def T(y, zb, wb, wm, zm, ws, zs, zt): return (y, [(0, zb), (wb, zb), (wm, zm), (ws, zs), (0, zt)])
body = loft('body', [
    T(-1.965, .205, .03, .052, .228, .038, .246, .254),
    T(-1.950, .180, .06, .092, .228, .070, .264, .278),
    T(-1.880, .157, .088, .130, .232, .100, .294, .312),
    T(-1.700, .130, .115, .160, .250, .124, .346, .370),
    T(-1.450, .110, .140, .184, .275, .145, .404, .432),
    T(-1.200, .095, .162, .208, .300, .168, .450, .480),
    T(-.900, .075, .190, .240, .320, .198, .504, .534),
    T(-.600, .060, .215, .276, .330, .234, .556, .594),
    T(-.440, .055, .225, .290, .335, .248, .580, .628),
    T(-.150, .050, .232, .300, .335, .262, .586, .630),
    T(.200, .050, .232, .300, .335, .262, .592, .640),
    T(.380, .050, .228, .290, .335, .244, .590, .645),
    T(.460, .050, .225, .280, .330, .228, .562, .630),
    T(.540, .050, .215, .262, .320, .205, .505, .590)],
    r=[.35, .36, .46, .24, .5], step=.04, seg=4, caps=('flat', ('mouth', .014, .05, 'Trim')))
hole = loft('hole', [(y, [(0, .22), (w, .22), (w, .50), (w * 1.04, .95), (0, .95)]) for y, w in
    ((-.445, .04), (-.430, .10), (-.37, .160), (-.22, .196), (.00, .208), (.20, .205), (.31, .18), (.345, .12))], 'Trim', r=[.3, .2, .5, .1, .3], step=.02, seg=3)
cut(body, hole); hard_edges(body, 34)

# headrest fairing, its back open towards the engine
def C(y, zb, wb, zm, wm, zs, ws, zt): return (y, [(0, zb), (wb, zb), (wm, zm), (ws, zs), (0, zt)])
cowl = loft('cowl', [
    C(.350, .56, .165, .70, .150, .800, .090, .822),
    C(.400, .54, .185, .70, .165, .815, .095, .840),
    C(.540, .50, .205, .68, .176, .786, .096, .814),
    C(.720, .50, .200, .65, .172, .724, .096, .752),
    C(.840, .52, .190, .63, .164, .688, .096, .716)],
    r=[.3, .25, .42, .34, .5], step=.04, seg=4, caps=('flat', ('mouth', .010, .08, 'Trim')))
box('pad', (.20, .05, .17), (0, .325, .73), 'Trim', (-8, 0, 0), round_=.02)

# ── Small radiator pods, low on the flanks ───────────────────────────────────
def P(y, xi, xb, zb, xm, zm, xs, zs, zi, rake=0): return (y, [(xi, zb), (xb, zb), (xm, zm, -rake * .4), (xs, zs, -rake), (xi, zi, -rake)])
pod = loft('pod', [
    P(-.020, .20, .400, .085, .470, .215, .455, .345, .375, .05),
    P(.025, .20, .415, .070, .485, .215, .470, .356, .388, .05),
    P(.220, .20, .420, .055, .492, .210, .474, .358, .405, .02),
    P(.480, .18, .395, .052, .462, .205, .440, .335, .395),
    P(.700, .14, .320, .052, .385, .200, .360, .300, .360),
    P(.880, .10, .230, .060, .280, .195, .260, .265, .310)],
    r=[.15, .30, .32, .18, .2], half=False, step=.04, seg=4, caps=(('mouth', .014, .10, 'Trim'), ('mouth', .012, .08, 'Trim')))
tb, tc, tp = tree(body), tree(cowl), tree(pod)
both(pod)
for i in range(3): both(slat(tp, .35 - i * .012, .42 + i * .060, (.13, .022, .012), -8, 10))
ringseam(tb, -1.02, .30, -125, 125); ringseam(tb, -.50, .34, -112, 112, rake=-.06)
for s in (1, -1):                                        # fasteners along the joints
    for y, z in ((-.96, .42), (-.56, .47), (-.56, .25), (-.96, .22)):
        p, n, _, _ = tb.ray_cast(Vector((s, y, z)), Vector((-s, 0, 0)))
        if p: cylinder('fast', .010, .008, p, 'Metal', 'x', 10)
    seam(tb, [((s, -.44 + i * .05, .46), (-s, 0, 0)) for i in range(17)], wide=(0, 0, 1))

# little wind deflector round the front of the cockpit
low = curve([(0, -.485, .612), (.085, -.465, .606), (.160, -.400, .592), (.205, -.290, .583), (.222, -.140, .580)], 4)
low = [mx(p, -1) for p in low[:0:-1]] + low
bm = bmesh.new(); rows = [[], [], []]
for i, p in enumerate(low):
    u = abs(i - len(low) // 2) / (len(low) // 2); h = .098 * (1 - u ** 2.2) + .012
    for r, t in zip(rows, (0, .5, 1)): r.append(bm.verts.new((p[0] * (1 - .10 * t), p[1] + h * .55 * t, p[2] + h * t)))
for a, b in zip(rows, rows[1:]):
    for k in range(len(a) - 1): bm.faces.new((a[k], a[k + 1], b[k + 1], b[k]))
edge = [tuple(v.co) for v in rows[2]]
g = from_bmesh('deflector', bm, 'Glass', angle=80); thicken(g, .005, 0); hard_edges(g, 60)
bar('deflector_edge', edge, .005, .005, 'Trim', (0, 0, 1), 6)

# ── Floor ────────────────────────────────────────────────────────────────────
half = [(0, -1.02), (.16, -1.00), (.23, -.60), (.26, -.10), (.42, -.04), (.43, .48), (.34, .72), (.24, .90), (.17, 1.10), (0, 1.10)]
plate('floor', half + [(-x, y) for x, y in half[-2:0:-1]], .014, 'Carbon', 'xy', .046, .003)

# ── Roll hoop, stays, frame round the engine ─────────────────────────────────
hoop = curve([(-.205, .375, .50), (-.205, .378, .72), (-.175, .385, .90), (-.105, .390, .985), (0, .392, 1.008), (.105, .390, .985), (.175, .385, .90), (.205, .378, .72), (.205, .375, .50)], 4)
tube('hoop', hoop, .019, 'Trim', 12)
for s in (1, -1):
    tube('stay', [(s * .150, .388, .935), (s * .190, .98, .455)], .013, 'Trim', 8)
    tube('rail', [(s * .215, .48, .50), (s * .190, .98, .455), (s * .130, 1.20, .400)], .012, 'Trim', 8)
    tube('rail', [(s * .215, .48, .12), (s * .190, .98, .11), (s * .120, 1.20, .12)], .012, 'Trim', 8)
    tube('brace', [(s * .212, .52, .12), (s * .192, .96, .455)], .010, 'Trim', 8)
    tube('brace', [(s * .190, .98, .11), (s * .190, .98, .455)], .010, 'Trim', 8)
tube('cross', [(-.19, .98, .455), (.19, .98, .455)], .011, 'Trim', 8)

# ── Engine: upright four with its carburettor left and exhaust right ─────────
box('block', (.200, .470, .250), (0, .760, .240), 'RimMetal', round_=.012)
box('sump', (.170, .430, .070), (0, .760, .085), 'RimMetal', round_=.015)
box('head', (.165, .450, .085), (0, .760, .407), 'RimMetal', round_=.008)
box('cover', (.120, .430, .060), (-.008, .790, .478), 'Metal', round_=.018)
cylinder('cap', .022, .02, (-.008, .920, .512), 'Trim', 'z', 12)
cylinder('filter', .052, .085, (.150, .770, .520), 'Trim', 'z', 20)
cylinder('filtercap', .056, .012, (.150, .770, .566), 'Metal', 'z', 20)
box('carb', (.080, .080, .070), (.135, .770, .445), 'Metal', round_=.01)
box('manifold', (.050, .300, .035), (.105, .770, .400), 'Metal', round_=.01)
cylinder('pulley', .060, .022, (0, .515, .190), 'Metal', 'y', 20); cylinder('alternator', .048, .11, (.150, .570, .330), 'Metal', 'y', 16)
cylinder('distributor', .030, .07, (-.115, .640, .430), 'Trim', 'z', 12)
for i in range(4):
    y = .600 + i * .107
    tube('header', curve([(-.080, y, .400), (-.150, y + .010, .395), (-.190, y + .045, .330), (-.200, 1.00 + i * .012, .280)], 4), .016, 'Metal', 8)
bar('collector', [(-.200, .98, .285), (-.205, 1.12, .290), (-.215, 1.30, .370), (-.215, 1.40, .395)], .030, .030, 'Metal', (0, 0, 1), 12, ends=[1.15, 1, .9, .9])
bar('silencer', [(-.215, 1.36, .392), (-.215, 1.39, .394), (-.215, 1.74, .412), (-.215, 1.77, .413)], .052, .052, 'Metal', (0, 0, 1), 16, ends=[.6, 1, 1, .6])
mouth('exhaust', (-.215, 1.860, .418), (0, 1, .05), .026, .10)
tube('hanger', [(-.215, 1.58, .40), (-.05, 1.58, .36)], .008, 'Trim', 6)

# ── Bellhousing and gearbox with its ribs ────────────────────────────────────
G = lambda y, w, b, t, r=None: (y, [(0, b), (w, b), (w, (b + t) / 2), (w * .9, t), (0, t)])
loft('bell', [G(.985, .150, .10, .42), G(1.050, .140, .11, .41), G(1.150, .100, .14, .385), G(1.180, .100, .14, .385)], 'RimMetal', r=.3, seg=3)
loft('gearbox', [G(1.18, .092, .150, .375), G(1.40, .092, .150, .375), G(1.43, .076, .155, .350), G(1.63, .072, .160, .345), G(1.66, .060, .175, .330), G(1.70, .050, .185, .320)], 'RimMetal', r=.2, seg=3)
for y in (1.18, 1.415, 1.64): loft('flange', [G(y - .008, .104 if y < 1.5 else .078, .140 if y < 1.5 else .152, .385 if y < 1.5 else .350), G(y + .008, .104 if y < 1.5 else .078, .140 if y < 1.5 else .152, .385 if y < 1.5 else .350)], 'Metal', r=.25, seg=3)
for i in range(5): box('rib', (.195, .006, .200), (0, 1.215 + i * .035, .262), 'RimMetal')
cylinder('diff', .066, .210, (0, B, .262), 'Metal', 'x', 20)
box('rain', (.085, .022, .065), (0, 1.735, .432), 'TailLight', round_=.006)
box('rainframe', (.101, .020, .081), (0, 1.724, .432), 'LampHousing', round_=.006)
for s in (1, -1): tube('rainleg', [(s * .03, 1.68, .31), (s * .03, 1.718, .42)], .007, 'Trim', 6)
cylinder('catch', .036, .13, (.135, 1.08, .480), 'Metal', 'z', 16); cylinder('catchcap', .020, .02, (.135, 1.08, .552), 'Trim', 'z', 12)

# ── Driver, mirrors ──────────────────────────────────────────────────────────
driver(.065, .800, .99, .195, wheel_y=-.36, wheel_z=-.165)
bar('dash', [(-.17, -.395, .555), (0, -.415, .572), (.17, -.395, .555)], .030, .012, 'Trim', (0, 0, 1), 6)
mirror((.400, -.345, .735), (.228, -.360, .575), (.125, .055, .075))

# ── Running gear: round steel arms, springs in the open ──────────────────────
xf, xb = TF / 2 - WF / 2, TB / 2 - WB / 2
suspension(F, xf, RF, [(.165, F - .15, .395), (.185, F + .20, .410)], [(.145, F - .16, .130), (.175, F + .22, .125)],
           ((xf + .01, F, .180), (.160, F + .02, .440)), ((xf + .04, F - .085, .225), (.165, F - .10, .250)), dz=.100, a=.011, b=.009, mat='Trim', duct=0)
suspension(B, xb, RB, [(.100, B - .04, .395), (.100, B + .16, .375)], [(.120, B - .10, .130), (.080, B + .24, .155)],
           ((xb + .01, B - .03, .200), (.150, B - .16, .490)), ((xb + .04, B + .10, .180), (.085, B + .22, .200)), dz=.105, a=.011, b=.009, mat='Trim', duct=0)
for s in (1, -1):
    for z, zi, yi, xi in ((.365, .425, .56, .240), (.175, .120, .56, .245)):            # radius rods forward to the bulkhead
        bar('rod', [(s * (xb + .03), B - .03, z), (s * xi, yi, zi)], .0105, .0105, 'Trim', (0, 1, 0), 8)
    a, b = Vector((s * .130, B - .20, .500)), Vector((s * .065, B + .13, .430))          # rear coil-over on the gearbox
    bar('damper', [a, b], .014, .014, 'Metal', (0, 0, 1), 8)
    c = [a.lerp(b, .12 + .68 * i / 56) for i in range(57)]; d = (b - a).normalized(); u = d.cross(Vector((0, 0, 1))).normalized(); v = d.cross(u)
    tube('spring', [p + (u * math.cos(i * math.pi / 4) + v * math.sin(i * math.pi / 4)) * .030 for i, p in enumerate(c)], .0048, 'Metal', 4)
shaft(B, RB - .015, .10, xb + .03, .015)
bar('antiroll', [(-.22, B + .30, .23), (-.20, B + .34, .42), (.20, B + .34, .42), (.22, B + .30, .23)], .008, .008, 'Trim', (0, 1, 0), 6)
for k in CORNERS:
    f = k[1] == 'F'; a = (k, TF if f else TB, F if f else B, RF if f else RB, WF if f else WB); rim = .665 if f else .635
    wheel(*a, rim=rim, spokes=8, style='spoke', dish=.34 if f else .42, nut=False, rim_mat='Metal', disc=False); backing(*a, rim, at=-.45, nut=.78 if f else .66, barrel=True)
    treaded(*a, rim)
check()
finish('formula_ford')

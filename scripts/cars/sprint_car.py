import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tc_parts import *
# The driver's left is +X. The right rear is the widest and furthest out.
F, B = -1.075, 1.075
W = {'LF': (.70, .325, .20, .60), 'RF': (-.74, .335, .22, .58), 'LR': (.735, .385, .37, .50), 'RR': (-.815, .425, .44, .455)}     # x, radius, width, rim
for k, (x, r, w, rim) in W.items():
    y = F if k[1] == 'F' else B
    wheel(k, 2*abs(x), y, r - .008, w, rim=rim, style='cover', rim_mat='Metal', segments=48)
    ob = [o for o in bpy.context.scene.objects if o.name in (f'TYRE_{k}_0', f'RIM_{k}_0')]
    for o in ob: move(o, (0, 0, .008))
    tread(k, x, y, r - .008, w, rows=5 if k[1] == 'R' else 3, n=36, zc=r)
for k in ('RR', 'LR', 'RF'): beadlock(k, W[k][0], F if k[1] == 'F' else B, W[k][1], W[k][3], W[k][2])
# ── Nose, bonnet and cockpit sides ──
PL = plan([(0,-1.47),(.10,-1.46),(.17,-1.41),(.215,-1.28),(.245,-1.05),(.275,-.75),(.305,-.40),(.325,-.10),(.335,.15),(.335,.50),(.33,.66),(.26,.72),(0,.73)])
top = line([(-1.5,.545),(-1.35,.60),(-1.0,.70),(-.55,.835),(-.22,.945),(-.10,.965),(.02,.93),(.14,.815),(.35,.775),(.55,.80),(.75,.86)])
deck = lambda x, y: top(y) - .045 * (abs(x) / .30) ** 2.6
zs = [top(y) for x, y in [(p[0], p[1]) for p in PL[0]]]
L = [level(PL, .225, .04), level(PL, .245, .01), level(PL, .36, 0), level(PL, [.36 + (z - .085 - .36) * .6 for z in zs], -.004), level(PL, [z - .085 for z in zs], .004), level(PL, [z - .045 for z in zs], .018), level(PL, None, .055)]
b = Hull('tub', L, deck, per_u=6, per_v=3, rungs=14)
inset(b, [(-.17,.30),(.17,.30),(.14,.50),(-.14,.50)], 'front', .06, 'Trim', r=.03)                          # radiator mouth
for z in (.35,.40,.45): skin(b, [(-.165,z),(.165,z),(.165,z+.010),(-.165,z+.010)], 'front', -.02, 'Metal', r=0)
inset(b, [(-.98,.27),(-.22,.27),(-.22,.64),(-.60,.585),(-.98,.50)], 'side', .10, 'Trim', r=.03)              # open engine bay
t = plate('t', rounded([(-.265,-.02),(.265,-.02),(.265,.69),(-.265,.69)], .05), 1.0, 'Trim', 'xy', .98); cut(b.ob, t)
inset(b, [(-1.02,.645),(-.60,.735),(-.21,.84)], 'side', .005, 'Trim', width=.008)
inset(b, [(-.26,-.215),(.26,-.215)], 'top', .005, 'Trim', width=.008)
for y in (-1.15,-.70,-.28):
    for s in (1, -1): cylinder('dz', .011, .008, (s*.17, y, deck(.17, y) + .002), 'Metal', 'z', 10)
# windscreen lip round the cockpit front and the high side guards
for s in (1, -1):
    o = plate('guard', rounded([(-.16,.72),(.50,.66),(.60,.74),(.58,.90),(.26,.885),(.06,1.00),(-.14,.965)], .05), .006, 'Paint', at=s*.335)
# ── Tail tank ──
TL = plan([(0,.66),(.20,.67),(.31,.74),(.345,.90),(.335,1.12),(.295,1.38),(.225,1.62),(.12,1.80),(0,1.86)])
tt = line([(.6,.93),(.75,.965),(1.0,.955),(1.3,.895),(1.6,.79),(1.9,.64)])
tb = line([(.6,.36),(1.0,.36),(1.4,.42),(1.9,.54)])
td = lambda x, y: tt(y) - .05 * (abs(x) / .33) ** 2.4
Y = [p[1] for p in TL[0]]
tail = Hull('tail', [level(TL, [tb(y) for y in Y], .07), level(TL, [tb(y) + .035 for y in Y], .015), level(TL, [tb(y)*.6 + tt(y)*.4 for y in Y], 0),
    level(TL, [tt(y) - .13 for y in Y], .010), level(TL, [tt(y) - .065 for y in Y], .035), level(TL, None, .085)], td, per_u=7, per_v=4, rungs=14)
inset(tail, [(-.30,.80),(0,.79),(.30,.80)], 'top', .005, 'Trim', width=.008)
cylinder('cap', .045, .03, (.12, 1.05, td(.12,1.05)+.005), 'Metal', 'z', 20)
for y in (.95, 1.35): skin(tail, [(y,tb(y)+.10),(y+.018,tb(y)+.10),(y+.018,tt(y)-.09),(y,tt(y)-.09)], 'side', .003, 'Metal', r=0)
box('rain', (.09,.02,.04), (0,1.865,.60), 'TailLight', (-15,0,0), .008)
# ── Chassis rails, cage ──
P = lambda *p: [(x, y, z) for x, y, z in p]
for s in (1, -1):
    tube('rail', P((s*.17,-1.42,.27),(s*.27,-1.0,.25),(s*.33,-.2,.24),(s*.35,.6,.24),(s*.30,1.2,.33)), .019, 'Metal', 10)
    tube('upr', P((s*.16,-1.40,.53),(s*.26,-1.0,.62),(s*.325,-.25,.72),(s*.35,.60,.72)), .017, 'Metal', 10)
    tube('cageF', curve(P((s*.34,-.17,.26),(s*.345,-.16,.95),(s*.315,-.06,1.33),(s*.27,.02,1.405)), 5), .020, 'Metal', 10)
    tube('cageT', P((s*.27,.02,1.405),(s*.29,.30,1.42),(s*.29,.62,1.40)), .020, 'Metal', 10)
    tube('cageR', P((s*.29,.62,1.40),(s*.345,.66,.90),(s*.35,.66,.26)), .020, 'Metal', 10)
    tube('brace', P((s*.285,.62,1.33),(s*.30,1.02,.97)), .015, 'Metal', 8)
    tube('bar', P((s*.345,-.13,1.03),(s*.36,.28,.98),(s*.345,.65,1.02)), .016, 'Metal', 8)
    tube('dg', P((s*.265,-.95,.28),(s*.31,-.45,.66)), .014, 'Metal', 8); tube('dg', P((s*.31,-.45,.66),(s*.33,-.12,.27)), .014, 'Metal', 8)
for a in (P((-.27,.02,1.405),(.27,.02,1.405)), P((-.29,.62,1.40),(.29,.62,1.40)), P((-.29,.62,1.36),(.34,.66,.95)), P((-.16,-1.42,.27),(.16,-1.42,.27)), P((-.16,-1.42,.53),(.16,-1.42,.53))): tube('x', a, .018, 'Metal', 8)
tube('rock', P((.10,.02,1.40),(.06,-.12,1.02)), .010, 'Metal', 6); tube('rock', P((-.10,.02,1.40),(-.06,-.12,1.02)), .010, 'Metal', 6)
# seat and driver
blob('seat', (.42,.11,.60), (0,.60,.84), 'Trim', 2, crease=.3); blob('rest', (.26,.08,.20), (0,.605,1.17), 'Trim', 2, crease=.3)
driver(0, .42, 1.125, .132)
# ── Engine ──
box('block', (.40,.56,.30), (0,-.60,.42), 'Trim', round_=.03)
for s in (1, -1):
    box('head', (.09,.54,.10), (s*.245,-.60,.545), 'Metal', (0,s*28,0), .015)
    for i in range(4):
        y = -.80 + i * .135
        tube('hdr', curve(P((s*.26,y,.50),(s*.345,y+.01,.47),(s*.385,y+.06,.40),(s*(.40),y+.20,.375-.012*i),(s*.41,.02,.37)), 5), .022, 'Metal', 8)
    tube('coll', curve(P((s*.41,.0,.37),(s*.425,.16,.365),(s*.43,.40,.36)), 4), .045, 'Metal', 12)
    pipe((s*.435,.56,.36), .050, .18, 'Metal', (s*.12,1,0))
    for i in range(4):                                                           # injector stacks through the bonnet
        y = -.79 + i * .125; z = deck(.07, y)
        cylinder('st', .026, .15, (s*.062, y, z + .055), 'Metal', 'z', 16, .034); cylinder('sh', .030, .004, (s*.062, y, z + .129), 'Trim', 'z', 16)
box('mag', (.09,.12,.06), (0,-.30,deck(0,-.30)+.015), 'Trim', round_=.015)
# ── Front axle and steering ──
tube('axle', P((.62,F,.345),(-.64,F,.345)), .030, 'Metal', 12)
for s, x in ((1,.60),(-1,-.62)):
    tube('spindle', P((x,F,.345),(x + s*.07,F,.335)), .045, 'Trim', 12)
    rod((s*.50,F,.405),(s*.335,-.42,.40)); rod((s*.50,F,.275),(s*.335,-.42,.30))
    coil((s*.42,F-.02,.37),(s*.24,F-.05,.64), .030)
    tube('arm', P((s*.22,F-.26,.36),(s*.46,F-.24,.36),(s*.50,F-.02,.36)), .015, 'Metal', 8)
tube('torsion', P((-.25,F-.26,.36),(.25,F-.26,.36)), .022, 'Metal', 10)
rod((.49,F+.09,.375),(.37,-.10,.62), .011); rod((.54,F+.09,.33),(-.56,F+.09,.33), .011)
# ── Rear axle ──
tube('raxle', P((.56,B,.40),(-.60,B,.42)), .038, 'Metal', 14)
cylinder('diff', .13, .20, (0,B,.40), 'Metal', 'x', 24)
for s, x in ((1,.48),(-1,-.50)):
    cylinder('cage', .075, .07, (x,B,.41), 'Trim', 'x', 20)
    rod((x,B-.04,.49),(s*.36,.30,.50)); rod((x,B-.04,.33),(s*.36,.30,.33))
    coil((x,B+.06,.45),(s*.36,B-.22,.86), .032)
cylinder('brake', .14, .012, (.41,B,.40), 'Metal', 'x', 28)
# ── Nerf bars and bumpers ──
tube('fb', curve(P((.13,-1.40,.30),(.15,-1.60,.29),(.10,-1.695,.29),(-.10,-1.695,.29),(-.15,-1.60,.29),(-.13,-1.40,.30)), 5), .016, 'Metal', 10)
tube('fb2', curve(P((.13,-1.40,.52),(.15,-1.60,.46),(.10,-1.695,.43),(-.10,-1.695,.43),(-.15,-1.60,.46),(-.13,-1.40,.52)), 5), .016, 'Metal', 10)
for s in (1,-1): tube('fbv', P((s*.10,-1.695,.43),(s*.10,-1.695,.29)), .013, 'Metal', 8)
for s, w in ((1,.60),(-1,.66)):
    tube('nerf', curve(P((s*.34,-.30,.27),(s*w*.93,-.22,.29),(s*w,-.05,.30),(s*w,.38,.30),(s*w*.9,.50,.29),(s*.35,.55,.27)), 5), .016, 'Metal', 10)
    tube('nerf2', curve(P((s*.34,-.26,.40),(s*w*.93,-.18,.40),(s*w,-.02,.40),(s*w,.36,.40),(s*w*.9,.46,.40),(s*.35,.52,.40)), 5), .016, 'Metal', 10)
    for y in (-.02,.35): tube('nv', P((s*w,y,.40),(s*w,y,.30)), .012, 'Metal', 8)
tube('rb', curve(P((.28,1.22,.36),(.27,1.60,.36),(.20,1.90,.38),(0,1.93,.38),(-.20,1.90,.38),(-.27,1.60,.36),(-.28,1.22,.36)), 5), .016, 'Metal', 10)
tube('rb2', curve(P((.27,1.60,.36),(.20,1.91,.52),(0,1.94,.54),(-.20,1.91,.52),(-.27,1.60,.36)), 5), .014, 'Metal', 8)
# ── Wings ──
def foil(name, span, chord, at, angle, thick, dish, mat='Paint', n=18):
    """A dished board: flat front, kicked-up rear"""
    t = [.5 - .5 * math.cos(math.pi * i / n) for i in range(n + 1)]
    cl = lambda u: dish * (u ** 2.4 * 1.5 - .55 * u + .0)
    th = lambda u: thick * (2.6 * math.sqrt(u) * (1 - u) ** 1.1 + .10 * (1 - u) + .02) / 1.3
    pr = [(u, cl(u) + th(u) * .45) for u in t] + [(u, cl(u) - th(u) * .55) for u in t[::-1]]
    V = [(s * span / 2, (u - .5) * chord, h * chord) for s in (-1, 1) for u, h in pr]; m = len(pr)
    F_ = [(i, (i + 1) % m, m + (i + 1) % m, m + i) for i in range(m)] + [tuple(range(m))[::-1], tuple(range(m, 2*m))]
    ob = hard_edges(poly(name, V, F_, mat, True), 40); return move(ob, at, (angle, 0, 0))
A = 13; C = Vector((-.02, .36, 1.665)); rot = Matrix.Rotation(math.radians(A), 4, 'X')
wp = lambda x, y, z: tuple(C + rot @ Vector((x, y, z)))
foil('top', 1.52, 1.52, C, A, .075, .085)
box('wicker', (1.50,.006,.05), (0,0,0), 'Carbon'); w_ = bpy.context.scene.objects['wicker']; w_.data.transform(Matrix.Translation(C) @ rot @ Matrix.Translation((0,.755,.085)))
for s, lo, hi in ((1,-.36,.16),(-1,-.45,.19)):
    o = rounded([(-.93,lo+.05),(-.86,lo),(.84,lo),(.90,lo+.06),(.90,hi+.05),(.84,hi+.06),(-.50,hi-.06),(-.93,hi-.13)], .05)
    pl = plate('panel', o, .012, 'Paint', at=0, round_=.002); pl.data.transform(Matrix.Translation(C) @ rot @ Matrix.Translation((s*.768,0,0)))
    for z in (lo+.04, (lo+hi)/2 - .06, hi-.14):                                  # pressed ribs
        r_ = box('rib', (.014,1.70,.022), (0,0,0), 'Paint', round_=.004); r_.data.transform(Matrix.Translation(C) @ rot @ Matrix.Translation((s*.778,0,z)))
    e_ = tube('edge', [(s*.768,y,z) for y, z in o] + [(s*.768, *o[0])], .008, 'Carbon', 6); e_.data.transform(Matrix.Translation(C) @ rot)
for s in (1, -1):
    tube('post', [(s*.27,.05,1.40), wp(s*.27,-.28,-.05)], .014, 'Metal', 8); tube('post', [(s*.29,.60,1.39), wp(s*.27,.33,-.035)], .014, 'Metal', 8)
    tube('rail', [wp(s*.27,-.55,-.055), wp(s*.27,0,-.062), wp(s*.27,.45,-.03)], .014, 'Metal', 8)
tube('ram', [(0,.62,1.40), wp(0,.02,-.06)], .018, 'Metal', 10)
NC = Vector((0,-1.40,.765)); foil('nose', .90, .56, NC, 12, .07, .07)
for s in (1, -1):
    pl = plate('np', rounded([(-.32,-.12),(.33,-.12),(.33,.12),(.05,.07),(-.32,.04)], .03), .008, 'Paint', at=0, round_=.002); pl.data.transform(Matrix.Translation(NC) @ Matrix.Rotation(math.radians(12),4,'X') @ Matrix.Translation((s*.455,0,0)))
    for y in (-1.50,-1.28): tube('np', P((s*.13,y,.53),(s*.15,y,.745 + (y+1.40)*.2)), .011, 'Metal', 8)
done('sprint_car')

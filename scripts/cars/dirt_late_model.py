import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tc_parts import *
from tc_parts import _bvh
from types import SimpleNamespace
# The driver's left is +X; the right side of the body stands taller.
WB = 2.64; F, B = -WB/2, WB/2
W = {'LF': (.865, .345, .290, .56), 'RF': (-.875, .345, .300, .56), 'LR': (.850, .365, .350, .53), 'RR': (-.875, .373, .370, .52)}
for k, (x, r, w, rim) in W.items():
    y = F if k[1] == 'F' else B
    wheel(k, 2*abs(x), y, r - .007, w, rim=rim, style='cover' if k[0] == 'R' else 'block', spokes=8, dish=.2, rim_mat='Metal', segments=48)
    for o in [o for o in bpy.context.scene.objects if o.name in (f'TYRE_{k}_0', f'RIM_{k}_0', f'DISC_{k}_0')]: move(o, (0, 0, .007))
    tread(k, x, y, r - .007, w, rows=4, n=38, h=.007, zc=r)
    beadlock(k, x, y, r, rim, w)
# ── Body: folded sheet, one section after the other ──
#      y     half width  bottom  fold   fold x  top L  hood  top in  right higher
S = [(-2.50, .600, .105, .165, .610, .215, .222, .020, 0),
     (-2.41, .770, .095, .185, .785, .270, .278, .022, 0),
     (-2.19, .905, .095, .235, .925, .385, .390, .030, 0),
     (-1.86, .985, .100, .330, 1.005, .590, .555, .045, .005),
     (-1.55, 1.015, .110, .390, 1.035, .745, .685, .065, .012),
     (F,     1.020, .115, .410, 1.040, .805, .765, .075, .018),
     (-1.02, 1.020, .115, .420, 1.040, .812, .797, .078, .024),
     (-.62,  1.020, .115, .430, 1.042, .815, .815, .080, .038),
     (.10,   1.020, .115, .450, 1.045, .850, .856, .080, .055),
     (.85,   1.020, .115, .470, 1.048, .892, .898, .080, .070),
     (1.60,  1.015, .180, .490, 1.045, .930, .936, .080, .078),
     (2.10,  .995, .300, .510, 1.020, .952, .958, .080, .078),
     (2.26,  .985, .340, .520, 1.008, .957, .963, .080, .078)]
def ring(s):
    y, w, zb, zm, wm, zt, zh, ti, rr = s; hx = min(.50, w * .55)
    return [(w, zb), (wm, zm), (w - ti, zt), (hx, zh), (-hx, zh + rr*.5), (-w + ti, zt + rr), (-wm, zm + rr*.6), (-w, zb)]
ctl = np.array([[q for p in ring(s) for q in p] for s in S]); ys = np.array([s[0] for s in S])
den = spline(ctl, 4, t=ys); yd = np.concatenate([[ys[i] + (ys[i+1]-ys[i])*k/4 for k in range(4)] for i in range(len(ys)-1)] + [[ys[-1]]])
V = []; m = 8
for y, r in zip(yd, den): V += [(r[2*i], y, r[2*i+1]) for i in range(m)]
fs = []
for a in range(len(yd) - 1):
    for i in range(m): fs.append((a*m+i, a*m+(i+1)%m, (a+1)*m+(i+1)%m, (a+1)*m+i))
fs += [tuple(range(m)), tuple((len(yd)-1)*m + i for i in range(m))[::-1]]
body = outward(poly('body', V, fs, 'Paint', True)); body.data.materials.append(MAT['Trim'])
for p in body.data.polygons:
    if p.normal.z < -.5: p.material_index = 1
bevel(body, .010, 2, 14); hard_edges(body, 25)
b = SimpleNamespace(ob=body, bvh=_bvh(body))
SL = 'side'; SR = ((0,1,0), (0,0,1), (1,0,0))
top_z = lambda x, y: b.bvh.ray_cast(Vector((x, y, 3)), Vector((0, 0, -1)))[0].z
# wheel housings
for y, R, z, x0 in ((F, .384, .350, .60), (B, .425, .372, .56)):
    for s in (1, -1): cut(body, cylinder('w', R, 1.4 - x0, (s*(1.4 + x0)/2, y, z), 'Trim', 'x', 56))
# cockpit opening
t = plate('t', rounded([(-.80,-.42),(.80,-.42),(.80,.80),(-.80,.80)], .06), .80, 'Trim', 'xy', .60 + .40); cut(body, t)
# front fender lips
lipF = [(-8,1.052,(-.42,-.06),(-.50,-.06),1.040),(22,1.055,(-.395,.16),(-.47,.18)),(50,1.055,(-.275,.318),(-.325,.335)),(75,1.055,(-.11,.404),(-.13,.424)),(105,1.055,(.11,.404),(.13,.424)),(130,1.055,(.275,.318),(.325,.345)),(158,1.055,(.395,.16),(.47,.18)),(188,1.052,(.42,-.06),(.50,-.06),1.040)]
flare(b, F, .350, .384, lipF, lip=.02, root_in=.02, deep=.10)
# ── Nose ──
inset(b, [(-.46,.135),(.46,.135),(.42,.205),(-.42,.205)], 'front', .09, 'Trim', r=.02)
for x in (-.28,-.14,0,.14,.28): skin(b, [(x-.005,.135),(x+.005,.135),(x+.005,.21),(x-.005,.21)], 'front', -.02, 'Metal', r=0)
nose = [(x, y) for x, y in spline([(-1.03,-1.88),(-.965,-2.20),(-.82,-2.46),(-.62,-2.545),(0,-2.56),(.62,-2.545),(.82,-2.46),(.965,-2.20),(1.03,-1.88)], 5)]
plate('lip', [tuple(p) for p in nose] + [(.9,-1.80),(-.9,-1.80)], .016, 'Carbon', 'xy', .088)
for s in (1, -1):
    skin(b, [(s*.50,-2.335),(s*.80,-2.215),(s*.84,-2.06),(s*.66,-2.14),(s*.52,-2.24)], 'top', .003, 'LampHousing', r=.03)
    skin(b, [(s*.55,-2.305),(s*.77,-2.205),(s*.80,-2.11),(s*.66,-2.175),(s*.56,-2.245)], 'top', .006, 'HeadLight', r=.025)
for s in (1, -1): inset(b, [(s*.515,-1.95),(s*.515,-.64)], 'top', .006, 'Trim', width=.009)
inset(b, [(-.515,-1.95),(.515,-1.95)], 'top', .006, 'Trim', width=.009)
inset(b, [(-.90,-1.80),(-.515,-1.86)], 'top', .006, 'Trim', width=.009); inset(b, [(.90,-1.80),(.515,-1.86)], 'top', .006, 'Trim', width=.009)
# bonnet scoop over the carburettor
sc = shell('scoop', [(-1.36,[(0,.60),(.20,.60),(.205,.81),(.18,.845),(0,.85)]),(-1.28,[(0,.60),(.205,.60),(.21,.835),(.185,.875),(0,.88)]),(-.95,[(0,.62),(.20,.62),(.20,.855),(.17,.895),(0,.90)]),(-.66,[(0,.70),(.17,.70),(.17,.80),(.14,.825),(0,.83)])], crease=[(1,1),(3,.6),('s',0,1)], levels=2)
hs = SimpleNamespace(ob=sc, bvh=_bvh(sc)); inset(hs, [(-.165,.772),(.165,.772),(.155,.832),(-.155,.832)], 'front', .10, 'Trim', r=.015)
# ── Slab sides: panel joints, skirt, wraps ──
for view, up in ((SL, 0), (SR, .03)):
    inset(b, [(-.80,.13),(-.80,.80+up*.7)], view, .006, 'Trim', width=.009, both=False)
    inset(b, [(.62,.13),(.62,.86+up)], view, .006, 'Trim', width=.009, both=False)
    inset(b, [(-.78,.155),(.80,.155)], view, .006, 'Trim', width=.012, both=False)
    for y in np.linspace(-.72, .54, 6): skin(b, [(y,.185),(y+.014,.185),(y+.014,.199),(y,.199)], view, .004, 'Metal', r=0, both=False)
    inset(b, [(1.86,.36),(1.86,.92+up)], view, .006, 'Trim', width=.009, both=False)
# ── Cage, seat, driver ──
P = lambda *p: [(x, y, z) for x, y, z in p]
DX = .36
blob('seat', (.50,.14,.66), (DX,.52,.86), 'Trim', 2, crease=.35); blob('rest', (.34,.10,.20), (DX,.50,1.08), 'Trim', 2, crease=.3)
driver(DX, .30, 1.015, .130)
box('dash', (1.40,.16,.16), (0,-.36,.80), 'Trim', round_=.03)
for s in (1, -1):
    x = s*.60
    tube('cA', curve(P((s*.70,-.38,.62),(s*.68,-.36,.86),(s*.60,-.04,1.155),(s*.58,.06,1.175)), 5), .020, 'Metal', 10)
    tube('cT', P((s*.58,.06,1.175),(s*.58,.70,1.18)), .020, 'Metal', 10); tube('cB', P((s*.58,.70,1.18),(s*.66,.74,.62)), .020, 'Metal', 10)
    for z in (.80, .92): tube('db', curve(P((s*.70,-.34,z),(s*.74,.20,z+.01),(s*.665,.72,z)), 5), .017, 'Metal', 8)
for a in (P((-.58,.06,1.175),(.58,.06,1.175)), P((-.58,.70,1.18),(.58,.70,1.18)), P((-.58,.70,1.17),(.64,.74,.80))): tube('c', a, .018, 'Metal', 8)
for i in range(5):                                                             # rock bars before the driver
    x = .12 + i*.12; tube('rk', P((x,-.02,1.165),(x*1.02,-.40,.865)), .007, 'Metal', 6)
# ── Roof: a thin flat lid ──
def sheet(name, c, t, mat='Paint'):
    """A thin panel between corner points"""
    o = poly(name, c, [tuple(range(len(c)))], mat); thicken(o, t, 0); bevel(o, t*.3, 1, 40); return o
rx = spline([(0,-.23),(.40,-.215),(.60,-.17),(.645,-.08),(.655,.30),(.655,.95),(.64,1.08),(.56,1.125),(0,1.135)], 5)
out = [tuple(p) for p in rx] + [(-x, y) for x, y in rx[::-1][1:-1]]
roof_z = lambda x, y: 1.225 - .022*(abs(x)/.65)**2.5 + .012*math.sin(math.pi*min(1,max(0,(y+.23)/1.36))) - .02*max(0,(.0-y)/.23)
bm = bmesh.new(); bm.faces.new([bm.verts.new((x, y, 0)) for x, y in out])
for ax, lo, hi, n in ((0,-.655,.655,12),(1,-.23,1.135,10)):
    for i in range(1, n):
        no = [0,0,0]; no[ax] = 1; co = [0,0,0]; co[ax] = lo + (hi-lo)*i/n
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:]+bm.edges[:]+bm.faces[:], plane_co=co, plane_no=no, dist=1e-6)
for v in bm.verts: v.co.z = roof_z(v.co.x, v.co.y)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
rf = from_bmesh('roof', bm, 'Paint', angle=180); rf.data.update()
if rf.data.polygons[0].normal.z < 0: rf.data.flip_normals()
thicken(rf, .030); bevel(rf, .006, 2, 50); hard_edges(rf, 35)
# front posts and rear sail panels
for s in (1, -1):
    zt = top_z(s*.86, -.48)
    sheet('postA', [(s*.865,-.66,zt-.01),(s*.850,-.47,zt-.002),(s*.632,.02,1.195),(s*.628,-.13,1.190)], .012)
    hi = 0 if s > 0 else .035
    z1, z2 = top_z(s*.86, .93), top_z(s*.86, 2.0)
    c = [(s*.865,.93,z1-.006),(s*.875,2.02,z2-.006),(s*.76,1.52,1.095+hi*.5),(s*.640,1.10,1.198),(s*.640,.72,1.200)]
    sheet('sail', c, .012)
# ── Rear deck, spoiler, tail ──
inset(b, [(-.80,1.02),(.80,1.02)], 'top', .006, 'Trim', width=.009)
for x in (-.42,.42): inset(b, [(x,1.02),(x,2.16)], 'top', .006, 'Trim', width=.009)
zl, zr_ = top_z(.89, 2.2), top_z(-.89, 2.2); zc = top_z(0, 2.2)
h, lean = .205, .085
sp = [(.90,2.205,zl-.01),(.50,2.205,top_z(.5,2.2)-.01),(-.50,2.205,top_z(-.5,2.2)-.01),(-.90,2.205,zr_-.01),(-.90,2.205+lean,zr_+h),(-.50,2.205+lean,top_z(-.5,2.2)+h),(.50,2.205+lean,top_z(.5,2.2)+h),(.90,2.205+lean,zl+h)]
o = poly('spoiler', sp, [(0,1,6,7),(1,2,5,6),(2,3,4,5)], 'Carbon'); thicken(o, .010, 0)
tube('sped', [sp[7], sp[6], sp[5], sp[4]], .009, 'Metal', 8)
for x in (.905, .45, 0, -.45, -.905):
    z = top_z(x*.98, 2.15); big = abs(x) > .8; l = .56 if big else .22
    plate('brace', rounded([(2.205-l,z-.008),(2.205,z-.008),(2.205+lean,z+h+.01),(2.205+lean-(.16 if big else .02),z+h+.01)], .008), .010, 'Paint' if big else 'Carbon', at=x)
REAR = 'rear'
inset(b, [(-.90,.385),(.90,.385),(.87,.80),(-.87,.80)], REAR, .05, 'Trim', r=.03)
skin(b, [(-.86,.60),(.86,.60),(.86,.64),(-.86,.64)], REAR, -.02, 'Carbon', r=0)
for s in (1, -1):
    for x in (.30,.60): skin(b, [(s*x,.39),(s*(x+.012),.39),(s*(x+.012),.79),(s*x,.79)], REAR, -.03, 'Metal', r=0)
    skin(b, [(s*.50,.825),(s*.82,.825),(s*.85,.905),(s*.52,.905)], REAR, .003, 'LampHousing', r=.02)
    skin(b, [(s*.53,.838),(s*.80,.838),(s*.825,.892),(s*.545,.892)], REAR, .006, 'TailLight', r=.018)
box('cell', (.66,.44,.28), (0,1.98,.44), 'Trim', round_=.03)
tube('rb', curve(P((.46,2.02,.40),(.46,2.28,.40),(.40,2.345,.40),(-.40,2.345,.40),(-.46,2.28,.40),(-.46,2.02,.40)), 5), .020, 'Metal', 10)
tube('rb', curve(P((.46,2.02,.54),(.46,2.28,.54),(.40,2.345,.54),(-.40,2.345,.54),(-.46,2.28,.54),(-.46,2.02,.54)), 5), .020, 'Metal', 10)
for x in (-.30,.30): tube('rbv', P((x,2.345,.40),(x,2.345,.54)), .014, 'Metal', 8)
# underneath: axle, exhausts ahead of the rear wheels
tube('ax', P((.62,B,.365),(-.62,B,.373)), .040, 'Metal', 12); cylinder('dif', .13, .22, (0,B,.36), 'Metal', 'x', 24)
for s in (1, -1): pipe((s*1.055,.70,.135), .045, .20, 'Metal', (s*1,.5,0))
for s in (1, -1): tube('fx', P((s*.40,F,.30),(s*.74,F,.31)), .022, 'Metal', 10)
done('dirt_late_model')

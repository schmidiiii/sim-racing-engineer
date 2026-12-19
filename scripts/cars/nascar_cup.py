import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sc_parts import *
A = 1.397; R = .356; TR = 1.61; TW = .345

# ── Lower body ───────────────────────────────────────────────────────────────
zc = spl((-2.42, .585), (-2.25, .655), (-1.9, .735), (-1.4, .815), (-.9, .872), (-.5, .90), (.5, .925), (1.3, .95), (1.9, .965), (2.5, .995))
ze = spl((-2.42, .50), (-2.2, .61), (-1.9, .735), (-1.55, .808), (-1.3, .818), (-.9, .812), (-.3, .825), (.5, .85), (1.1, .90), (1.5, .925), (2.0, .925), (2.5, .925))
def top(x, y):
    u = min(1, abs(x) / .93); z = lerp(zc(y), ze(y), u ** 2.4)
    k = step(-2.3, -1.7, y) * (1 - step(-.75, -.35, y))          # raised middle of the bonnet
    return z + .024 * k * (1 - step(.34, .54, abs(x)))
Wt = spl((-2.4, .80), (-2.0, .895), (-1.4, .945), (-.6, .915), (.2, .915), (1.0, .95), (1.5, .955), (2.0, .935), (2.5, .90))
Wm = spl((-2.4, .86), (-2.0, .945), (-1.4, .985), (-.75, .962), (.2, .955), (.9, .975), (1.4, .99), (2.0, .970), (2.5, .925))
Wn = spl((-2.4, .86), (-2.0, .945), (-1.4, .985), (-.8, .925), (.2, .92), (.9, .965), (1.4, .985), (2.0, .965), (2.5, .90))
Wl = spl((-2.4, .86), (-2.0, .94), (-1.4, .975), (-.8, .968), (.2, .972), (.9, .978), (1.4, .985), (2.0, .95), (2.5, .88))
zb = lambda x, y: .075 + .20 * step(1.75, 2.35, y)
D0 = dict(yf=-2.395, yr=2.36, W=Wl, rf=.34, rr=.22, bf=.20, br=.06, rfy=.30)
D1 = dict(yf=-2.415, yr=2.44, W=Wl, rf=.34, rr=.20, bf=.20, br=.06, rfy=.30)
D2 = dict(yf=-2.405, yr=2.455, W=Wn, rf=.34, rr=.18, bf=.20, br=.06, rfy=.30)
D3 = dict(yf=-2.375, yr=2.46, W=Wm, rf=.34, rr=.16, bf=.22, br=.06, rfy=.32)
D4 = dict(yf=-2.30, yr=2.49, W=Wt, rf=.36, rr=.14, bf=.24, br=.06, rfy=.34)
def warp(x, y, z):
    for ya in (-A, A):                                             # muscles over the wheels
        r = math.hypot(y - ya, (z - R)); x += (.010 if x > .5 else 0) * (1 - step(.43, .60, r)) * step(.1, .5, z)
    return x, y, z
body = Skin('body', [(zb, D0), (lambda x, y: .20 + .10 * step(1.9, 2.4, y), D1), (.42, D2), (lambda x, y: lerp(.60, .70, step(-1, 1, y)) - .12 * (1 - step(-2.4, -1.7, y)), D3), (None, D4)],
            top, rs=(.050, .07, .022), rows=[3, 5, 4, 4], ns=96, tops=15, spine=(-1.75, 2.0), warp=warp, sharp=(3,))
b = body.ob
archcut(b, archline(-A, .405, R, flat=.985, front=-.05, back=-.05), .50, 1.2)
archcut(b, archline(A, .392, R, flat=.985, front=-.05, back=-.05), .50, 1.2)

# ── Cabin ────────────────────────────────────────────────────────────────────
roof = lambda x, y: spl((-.25, 1.20), (.1, 1.258), (.45, 1.277), (.9, 1.258), (1.3, 1.20))(y) - .035 * (abs(x) / .6) ** 2.2
cab = Skin('cab', [(.78, dict(yf=-.92, yr=2.20, W=spl((-.9, .85), (.5, .885), (1.2, .86), (2.1, .70)), rf=.16, rr=.20, bf=.34, br=.25, lf=1.0, lr=.8)),
                   (.93, dict(yf=-.62, yr=1.87, W=spl((-.7, .80), (.5, .825), (1.1, .80), (1.9, .67)), rf=.13, rr=.17, bf=.28, br=.20, lf=1.0, lr=.8)),
                   (None, dict(yf=-.02, yr=1.05, W=spl((0, .635), (.5, .655), (1.0, .63)), rf=.10, rr=.14, bf=.14, br=.08, lf=.6, lr=.5))],
           roof, rs=(.06, .16, .22), rows=[3, 11], ns=50, tops=6, arc=6, spine=(.3, .75), straight=True)
c = cab.ob
h = cab.line(0, .45, 1.45, .45, 10) + cab.line(1.45, .5, 1.45, 1.90, 8) + cab.line(1.3, 1.96, 0, 1.96, 10)
imprint(c, rounded(xz(h + mir(h)), .012, 2), 'y', -1, 'Glass', facing=.2)
win = rounded(yz(cab.line(2.05, .80, 2.05, 1.86, 2) + cab.line(2.07, 1.92, 2.60, 1.92, 4) + cab.line(2.585, 1.86, 2.50, .80, 2) + cab.line(2.48, .76, 2.08, .76, 4)), .03, 3)
imprint(c, win, 'x', -1, 'Glass', sink=.008)
imprint(c, win, 'x', 1, 'Trim', sink=.07)
q = rounded(yz(cab.line(2.555, .84, 2.64, 1.86, 2) + cab.line(2.66, 1.90, 2.82, 1.84, 3) + cab.line(2.96, 1.35, 2.92, .90, 3)), .03, 3)
both(c, q, 'x', 'Glass', sink=.006)
h = cab.line(5, .95, 3.70, .95, 10) + cab.line(3.70, 1.0, 3.70, 1.85, 8) + cab.line(3.9, 1.95, 5, 1.95, 10)
imprint(c, rounded(xy(h + mir(h)), .03, 2), 'z', 1, 'Glass', facing=.2)
# window net: webbing across the driver's opening, a little inside it
def net(u, t): p = cab.at(u, t); return (p[0] - .012, p[1], p[2] - .004)
for i in range(1, 9):
    u = 2.06 + i * .052; tube('net', [net(u, .84), net(u + .012, 1.88)], .0095, 'RimMetal', 4)
for i in range(6):
    t = .95 + i * .175; tube('net', [net(u, t) for u in (2.06, 2.2, 2.35, 2.54)], .0095, 'RimMetal', 4)
# roof rails and the braces over the rear window
for s in (1, -1):
    sheet('rail', [[(s * .50, y, cast(c, s * .5, y, 'z', 1)[2] + dz) for y in [.06 + .07 * i for i in range(14)]] for dz in (-.01, .014)], 'Carbon', .008)
    sheet('brace', [[(s * x, y, cast(c, s * x, y, 'z', 1)[2] + .004) for y in [1.13 + .06 * i for i in range(12)]] for x in (.24, .265)], 'LampHousing', .006)
gap(c, [(-.40, .28), (0, .28), (.40, .28)], 'z')
finish_shading(c)

# ── Front ────────────────────────────────────────────────────────────────────
for s in (1, -1):                                                   # ducts through the bonnet
    imprint(b, rounded([(s * .12, -1.02), (s * .37, -.98), (s * .40, -1.40), (s * .15, -1.46)], .03), 'z', 1, 'Trim', sink=.045)
    for i in range(5):
        y = -1.08 - i * .075
        sheet('slat', [[(s * x, y + dy, top(x, y) + dz) for x in (.142, .25, .368 + .004 * i)] for dy, dz in ((.030, -.034), (-.016, .001))], 'Carbon', .005)
    gap(b, [p[:2] for p in curve([(s * x, y, 0) for x, y in ((.60, -.66), (.60, -1.2), (.585, -1.7), (.54, -2.0), (.42, -2.14), (.2, -2.205), (0, -2.22))], 3)], 'z')
S = .06
imprint(b, rounded([(-.60, .155), (.60, .155), (.52, .345), (-.52, .345)], .035), 'y', -1, 'Trim', sink=S, along=True)
imprint(b, rounded([(-.40, .455), (.40, .455), (.46, .525), (-.46, .525)], .02), 'y', -1, 'Trim', sink=S, along=True)
both(b, rounded([(.68, .17), (.82, .19), (.80, .36), (.64, .34)], .025), 'y', 'Trim', -1, sink=S, along=True)
for z, w in ((.20, .575), (.25, .55), (.30, .53), (.49, .43)):
    tube('bar', [(x, cast(b, x, .40, 'y', -1)[1] + .020, z) for x in [w * i / 6 for i in range(-6, 7)]], .006, 'Carbon', 4)
both(b, rounded([(.545, .485), (.80, .535), (.835, .605), (.60, .572)], .018), 'y', 'LampHousing', -1, sink=.012, wall='LampHousing', along=True)
both(b, rounded([(.565, .502), (.785, .546), (.812, .592), (.61, .560)], .012), 'y', 'HeadLight', -1, only=('LampHousing',))
lip(D0, .040, .060, .018, -1.83)

# ── Sides ────────────────────────────────────────────────────────────────────
ys = [lerp(-.955, .97, i / 12) for i in range(13)]
for s in (1, -1):
    sheet('skirt', [[(s * (Wl(y) + dx), y, z) for y in ys] for dx, z in ((.004, .045), (.010, .105), (-.02, .125))], 'Carbon', .012)
both(b, rrect(.50, .80, .145, .225, .035), 'x', 'Trim', sink=.05)
for s in (1, -1):
    for y in (.58, .72): move(cylinder('pipe', .030, .07, (0, 0, 0), 'Metal', 'x', 20), (s * .945, y, .185))
gap(b, [(-.62, .13), (-.62, .55), (-.60, .84)], 'x'); gap(b, [(.46, .13), (.46, .5), (.52, .86)], 'x')
imprint(b, [(1.80 + .055 * math.cos(a * math.pi / 8), .80 + .055 * math.sin(a * math.pi / 8)) for a in range(16)], 'x', 1, 'Trim', sink=.012)

# ── Rear ─────────────────────────────────────────────────────────────────────
imprint(b, rounded([(-.80, .735), (.80, .735), (.80, .865), (-.80, .865)], .03), 'y', 1, 'Trim', sink=.016)
both(b, rounded([(.40, .755), (.775, .755), (.775, .845), (.43, .845)], .02), 'y', 'TailLight', 1, only=('Trim',))
imprint(b, rounded([(-.74, .20), (.74, .20), (.68, .42), (-.68, .42)], .04), 'y', 1, 'Carbon', sink=.03, wall='Carbon')
gap(b, [(-.86, .60), (0, .60), (.86, .60)], 'y', .010)
for x in (-.66, -.40, -.135, .135, .40, .66):                        # strakes of the diffuser
    plate('strake', [(1.82, .06), (2.30, .10), (2.43, .135), (2.45, .30), (2.2, .24), (1.82, .12)], .010, at=x)
for s in (1, -1): plate('strakeo', [(1.82, .06), (2.30, .10), (2.42, .135), (2.44, .30), (1.82, .12)], .014, at=s * .835)
plate('kick', [(-.83, 2.30), (.83, 2.30), (.80, 2.485), (-.80, 2.485)], .016, 'Carbon', 'xy', .295)
sheet('tunnel', [[(x, y, z) for x in (-.83, -.4, 0, .4, .83)] for y, z in ((1.80, .085), (2.1, .165), (2.45, .285))], 'Carbon', .01)
def blade(u, h): x = u * .895; y = 2.47 - .055 * u * u; return (x, y + h * .35, top(x, y - .03) - .012 + h * (1 - .12 * abs(u) ** 6))
sheet('spoiler', [[blade(-1 + i / 8, h) for i in range(17)] for h in (0, .03, .06, .09, .125)], 'Carbon', .008)
for x in (-.6, -.2, .2, .6):
    _, y, z = blade(x / .895, 0); plate('stay', [(y - .10, z + .008), (y, z), (y + .032, z + .095)], .008, at=x)
for s in (1, -1): gap(b, [(s * .70, 1.75), (s * .70, 2.2), (s * .69, 2.42)], 'z')

for k in CORNERS: wheel(k, TR, -A if k[1] == 'F' else A, R, TW, rim=.665, spokes=10, style='block', dish=.34)
under(b, .4)
finish_shading(b)
finish('nascar_cup')

// Build a stored track from iRacing's own track map.
//
// The members site draws every layout it sells, and those drawings are served
// from a public host. The `active` layer is the racing surface as a filled
// shape — two closed boundaries, so it carries both edges of the road, not just
// a line down the middle — and it is by definition the layout iRacing simulates.
// That is what OpenStreetMap keeps getting wrong: the long course at Watkins
// Glen, the old circuit at Hockenheim, and at Portland 45% of the lap missing.
//
// Checked against a surveyed centreline (the TUM database's Barcelona) the
// drawing's curvature correlates at 0.993 — it is geometry, not decoration.
//
// The drawing has no notion of where on Earth it is, how big, or which way up.
// Those come from laying it on a driven lap, and the correspondence is found by
// curvature rather than by searching placements: curvature does not care how the
// drawing is turned or scaled, so matching it gives point-for-point pairs
// outright, and the transform follows from the pairs in closed form. Searching
// placements instead settles into whichever wrong basin it happens to fall in —
// which is what it did here, and cost a day.
//
//   node scripts/build-track-iracing.mjs <active.svg url> "<reference .ibt>"
//
// Writes src/data/tracks/<TrackID>.json. Reports first; a map whose shape does
// not agree with the lap is not stored.

import fs from 'node:fs'

const EARTH = 111320
const N = 720                // stations for the shape match
const SMOOTH = 5             // curvature smoothing, in stations
const FLATTEN = 8            // segments per cubic
const STATION_M = 8          // spacing of the stored centreline
const MIN_CORR = 0.80        // below this the shapes are not the same circuit
const REACH_M = 40           // how far to look for an edge either side
const DEFAULT_WIDTH = 12     // metres, as the other builders start from

// ── The drawing ──────────────────────────────────────────────────────────────

function flattenPath(d) {
  const toks = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? []
  const paths = []
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, cmd = '', i = 0
  const num = () => parseFloat(toks[i++])
  const put = () => cur?.push([x, -y])          // SVG's y grows downward
  const cubic = (x1, y1, x2, y2, x3, y3) => {
    const x0 = x, y0 = y
    for (let t = 1; t <= FLATTEN; t++) {
      const u = t / FLATTEN, a = (1 - u) ** 3, b = 3 * (1 - u) ** 2 * u, c = 3 * (1 - u) * u * u, e = u ** 3
      x = a * x0 + b * x1 + c * x2 + e * x3
      y = a * y0 + b * y1 + c * y2 + e * y3
      put()
    }
    px = x2; py = y2
  }
  while (i < toks.length) {
    if (/[A-Za-z]/.test(toks[i])) { cmd = toks[i]; i++ }
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase()
    if (C === 'M') {
      const a = num(), b = num()
      x = rel ? x + a : a; y = rel ? y + b : b; sx = x; sy = y
      cur = []; paths.push(cur); put()
      cmd = rel ? 'l' : 'L'
    }
    else if (C === 'L') { const a = num(), b = num(); x = rel ? x + a : a; y = rel ? y + b : b; put() }
    else if (C === 'H') { const a = num(); x = rel ? x + a : a; put() }
    else if (C === 'V') { const a = num(); y = rel ? y + a : a; put() }
    else if (C === 'C') {
      const a = num(), b = num(), c = num(), e = num(), f = num(), g = num()
      cubic(rel ? x + a : a, rel ? y + b : b, rel ? x + c : c, rel ? y + e : e, rel ? x + f : f, rel ? y + g : g)
    }
    else if (C === 'S') {
      const c = num(), e = num(), f = num(), g = num()
      cubic(2 * x - px, 2 * y - py, rel ? x + c : c, rel ? y + e : e, rel ? x + f : f, rel ? y + g : g)
    }
    // The command was consumed at the top of the loop; stepping again here would
    // swallow the M that opens the next boundary
    else if (C === 'Z') { x = sx; y = sy; put(); cmd = '' }
    else i++
  }
  return paths.filter(p => p.length > 8)
}

function rayHit(p, dir, segs, maxM) {
  let best = Infinity
  for (const [a, b] of segs) {
    const ex = b[0] - a[0], ey = b[1] - a[1]
    const den = dir[0] * ey - dir[1] * ex
    if (Math.abs(den) < 1e-12) continue
    const qx = a[0] - p[0], qy = a[1] - p[1]
    const t = (qx * ey - qy * ex) / den
    const u = (qx * dir[1] - qy * dir[0]) / -den
    if (t > 0.05 && t < maxM && u >= 0 && u <= 1 && t < best) best = t
  }
  return best === Infinity ? null : best
}

const insideRibbon = (p, polys) => {
  let c = false
  for (const poly of polys)
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1], b = poly[i]
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c
    }
  return c
}

/** The middle of the drawn road: from each point of the outer edge, a ray
 *  straight across to the other edge, and halfway to where it lands.
 *
 *  Chosen over the alternatives by measurement on Spa, Portland, Barcelona and
 *  Miami. Stepping the outer edge inward by a fixed amount folds through itself
 *  at tight corners; pairing the two edges by walking them together was no
 *  better at hairpins and tied Portland in eleven knots. A ray stops at the
 *  first thing it meets and cannot fold. It is only believed while it lands near
 *  the drawing's usual width — at a pit entry the gap opens and a centre found
 *  there sits metres off the road — and where it finds nothing, the usual width
 *  stands in rather than leaving a hole that would be drawn as a straight line
 *  across the loop. */
function ribbonCentre(polys) {
  const outer = polys.reduce((a, b) => (a.length >= b.length ? a : b))
  const inner = polys.find(p => p !== outer)
  if (!inner) return null
  const innerSegs = []
  for (let i = 1; i < inner.length; i++) innerSegs.push([inner[i - 1], inner[i]])
  const probe = []
  for (let i = 1; i < outer.length; i += 7) {
    let m = Infinity
    for (const q of inner) { const d = (outer[i][0] - q[0]) ** 2 + (outer[i][1] - q[1]) ** 2; if (d < m) m = d }
    probe.push(Math.sqrt(m))
  }
  probe.sort((a, b) => a - b)
  const typical = probe[Math.floor(probe.length * 0.5)] || 1
  const reach = typical * 1.4
  const out = []
  for (let i = 1; i < outer.length; i++) {
    const a = outer[i - 1], b = outer[i]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
    const dir = insideRibbon([b[0] + n[0] * typical * 0.1, b[1] + n[1] * typical * 0.1], polys) ? n : [-n[0], -n[1]]
    const hit = rayHit(b, dir, innerSegs, reach) ?? typical
    out.push([b[0] + dir[0] * hit / 2, b[1] + dir[1] * hit / 2])
  }
  return out.length > 32 ? despike(out) : null
}

/** Drop the points that double back on themselves.
 *
 *  Where the circuit runs close to itself — a chicane, a crossover — a ray aimed
 *  across the road can meet the far side of the *other* stretch first, and the
 *  midpoint it gives lands nowhere near the middle of anything. One such point in
 *  a line of hundreds shows up as a needle in the road. A real circuit does not
 *  turn 179° between two points eight metres apart, so those points are simply
 *  not kept. */
function despike(pts, limitDeg = 60) {
  let cur = pts
  for (let pass = 0; pass < 6; pass++) {
    const n = cur.length
    if (n < 16) break
    const keep = new Array(n).fill(true)
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n], b = cur[i], c = cur[(i + 1) % n]
      let d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])
      while (d > Math.PI) d -= 2 * Math.PI
      while (d < -Math.PI) d += 2 * Math.PI
      if (Math.abs(d) * 180 / Math.PI > limitDeg) keep[i] = false
    }
    const next = cur.filter((_, i) => keep[i])
    if (next.length === n) break
    cur = next
  }
  return cur
}

// ── The reference lap ────────────────────────────────────────────────────────

function readIbt(file) {
  const fd = fs.openSync(file, 'r'), st = fs.fstatSync(fd)
  const h = Buffer.alloc(112); fs.readSync(fd, h, 0, 112, 0)
  const sl = h.readInt32LE(16), so = h.readInt32LE(20)
  const nv = h.readInt32LE(24), vho = h.readInt32LE(28)
  const bl = h.readInt32LE(36), bo = h.readInt32LE(52)
  const y = Buffer.alloc(sl); fs.readSync(fd, y, 0, sl, so)
  const yaml = y.toString('latin1')
  const field = k => (yaml.match(new RegExp(`^[ \\t]*${k}:[ \\t]*(.*)$`, 'm')) || [])[1]?.trim() ?? ''
  const vh = Buffer.alloc(nv * 144); fs.readSync(fd, vh, 0, vh.length, vho)
  const V = {}
  for (let i = 0; i < nv; i++) {
    const o = i * 144
    const n = vh.toString('latin1', o + 16, o + 48).replace(/\0.*/, '')
    if (['Lat', 'Lon', 'Speed', 'Lap', 'LapDistPct', 'OnPitRoad'].includes(n))
      V[n] = { t: vh.readInt32LE(o), o: vh.readInt32LE(o + 4) }
  }
  const rd = (b, v) => v.t === 5 ? b.readDoubleLE(v.o) : v.t === 4 ? b.readFloatLE(v.o)
                     : v.t === 1 ? b.readUInt8(v.o) : b.readInt32LE(v.o)
  const nS = Math.floor((st.size - bo) / bl), buf = Buffer.alloc(bl), laps = {}
  for (let s = 0; s < nS; s++) {
    fs.readSync(fd, buf, 0, bl, bo + s * bl)
    if (rd(buf, V.Speed) < 12) continue
    if (V.OnPitRoad && rd(buf, V.OnPitRoad)) continue
    ;(laps[rd(buf, V.Lap)] ??= []).push({ lat: rd(buf, V.Lat), lon: rd(buf, V.Lon), pct: rd(buf, V.LapDistPct) })
  }
  fs.closeSync(fd)
  const whole = Object.values(laps)
    .filter(p => p.length > 300 && Math.max(...p.map(q => q.pct)) - Math.min(...p.map(q => q.pct)) > 0.97)
    .sort((a, b) => b.length - a.length)
  if (!whole.length) throw new Error('no complete lap outside the pits in that file')
  return { field, lap: whole[0] }
}

// ── Shape matching ───────────────────────────────────────────────────────────

/** Evenly spaced points round a *closed* loop.
 *
 *  The closing segment is part of the lap and has to be walked like any other:
 *  left out, the last stored point and the first are joined by whatever distance
 *  happens to lie between them, and the road is drawn straight across it — 609 m
 *  through the middle of Portland, in the one place a lap is guaranteed to be
 *  looked at. */
function resample(input, n) {
  const pts = input[0] === input[input.length - 1] ? input : [...input, input[0]]
  const cum = [0]
  for (let i = 1; i < pts.length; i++)
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  const total = cum[cum.length - 1]
  const out = []
  let j = 0
  for (let k = 0; k < n; k++) {
    const t = total * k / n
    while (j < cum.length - 2 && cum[j + 1] < t) j++
    const f = (t - cum[j]) / ((cum[j + 1] - cum[j]) || 1)
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f])
  }
  return { pts: out, length: total }
}

/** Turn per station. Stations are a fixed fraction of the lap, so this is free
 *  of scale; it is an angle, so it is free of rotation. */
function turning(pts) {
  const n = pts.length, raw = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n]
    let d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    raw[i] = d
  }
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let k = -SMOOTH; k <= SMOOTH; k++) s += raw[(i + k + n) % n]
    out[i] = s / (SMOOTH * 2 + 1)
  }
  return out
}

const corr = (x, y) => {
  let mx = 0, my = 0
  for (let i = 0; i < x.length; i++) { mx += x[i]; my += y[i] }
  mx /= x.length; my /= y.length
  let sxy = 0, sxx = 0, syy = 0
  for (let i = 0; i < x.length; i++) { const a = x[i] - mx, b = y[i] - my; sxy += a * b; sxx += a * a; syy += b * b }
  return sxy / Math.sqrt(sxx * syy || 1)
}

/** Least-squares similarity transform between paired points — the closed-form
 *  answer, no searching. */
function similarity(from, to) {
  const n = from.length
  let cfx = 0, cfy = 0, ctx = 0, cty = 0
  for (let i = 0; i < n; i++) { cfx += from[i][0]; cfy += from[i][1]; ctx += to[i][0]; cty += to[i][1] }
  cfx /= n; cfy /= n; ctx /= n; cty /= n
  let sxy = 0, sxx = 0, varF = 0
  for (let i = 0; i < n; i++) {
    const ax = from[i][0] - cfx, ay = from[i][1] - cfy
    const bx = to[i][0] - ctx, by = to[i][1] - cty
    sxx += ax * bx + ay * by            // the "cos" part
    sxy += ax * by - ay * bx            // the "sin" part
    varF += ax * ax + ay * ay
  }
  const theta = Math.atan2(sxy, sxx)
  const scale = Math.hypot(sxx, sxy) / (varF || 1)
  const cs = Math.cos(theta) * scale, sn = Math.sin(theta) * scale
  return {
    theta, scale,
    apply: ([x, y]) => {
      const ax = x - cfx, ay = y - cfy
      return [ctx + ax * cs - ay * sn, cty + ax * sn + ay * cs]
    },
  }
}


// ── Main ─────────────────────────────────────────────────────────────────────

const [mapArg, ibtPath] = process.argv.slice(2)
if (!mapArg || !ibtPath) {
  console.error('usage: node scripts/build-track-iracing.mjs <active.svg url or file> "<reference .ibt>"')
  process.exit(1)
}

const svg = /^https?:/.test(mapArg) ? await (await fetch(mapArg)).text() : fs.readFileSync(mapArg, 'utf8')
const polys = flattenPath([...svg.matchAll(/\sd="([^"]+)"/g)].map(m => m[1]).join(' '))
const mapCentre = ribbonCentre(polys)
if (!mapCentre) {
  console.error(`this map has ${polys.length} outline(s), not a ribbon — it carries no width and is not handled`)
  process.exit(1)
}

const { field, lap } = readIbt(ibtPath)
const trackId = Number(field('TrackID'))
const declaredKm = parseFloat(field('TrackLength')) || null
const lat0 = lap.reduce((s, p) => s + p.lat, 0) / lap.length
const cosLat = Math.cos(lat0 * Math.PI / 180)
const drivenM = lap.map(p => [p.lon * EARTH * cosLat, p.lat * EARTH])

console.log(`${field('TrackDisplayName')}${field('TrackConfigName') ? ' — ' + field('TrackConfigName') : ''}  (TrackID ${trackId})`)

const A = resample(drivenM, N)
const B = resample(mapCentre, N)
const ta = turning(A.pts), tb = turning(B.pts)

// Every start offset, in both directions, judged by the transform it produces
// rather than by the curvature score that suggested it. The score is a good
// guide on a flowing circuit and a poor one where the racing line straightens a
// chicane; the residual of the fit itself never lies about the placement.
let best = null
for (const rev of [false, true]) {
  const ordered = rev
    ? Array.from({ length: N }, (_, i) => B.pts[(N - 1 - i + N) % N])
    : B.pts
  const v = rev ? Float64Array.from({ length: N }, (_, i) => -tb[(N - 1 - i + N) % N]) : tb
  for (let shift = 0; shift < N; shift++) {
    const from = [], to = []
    for (let i = 0; i < N; i++) { from.push(ordered[(i + shift) % N]); to.push(A.pts[i]) }
    const T = similarity(from, to)
    let sum = 0
    for (let i = 0; i < N; i++) {
      const [x, y] = T.apply(from[i])
      sum += (x - to[i][0]) ** 2 + (y - to[i][1]) ** 2
    }
    const residual = Math.sqrt(sum / N)
    const c = corr(ta, Float64Array.from({ length: N }, (_, i) => v[(i + shift) % N]))
    if (!best || residual < best.residual) best = { residual, c, shift, rev }
  }
}
console.log(`placement residual ${best.residual.toFixed(1)} m against the driven line `
  + `(a racing line leaves the middle by half a road width, so a few metres is right)`)
console.log(`shape match: curvature correlation ${best.c.toFixed(3)}, `
  + `start offset ${(best.shift / N * 100).toFixed(1)}% of the lap${best.rev ? ', drawn the other way round' : ''}`)
// The correlation is measured against a racing line, which is not the road: on a
// circuit whose slow corners get straight-lined — a chicane above all — the line
// disagrees with any centreline, however true. So a low score is a reason to
// look, not a verdict, and `--force` goes on to the numbers that decide it: the
// lap's own length against the one iRacing publishes, and how much of the lap
// ends up on the road.
const force = process.argv.includes('--force')
if (best.c < MIN_CORR && !force) {
  console.error(`\nbelow ${MIN_CORR}. Run again with --force to build it anyway and judge by the result.`)
  process.exit(1)
}

// The pairs the match implies, and the transform they give
const mapOrdered = best.rev
  ? Array.from({ length: N }, (_, i) => B.pts[(N - 1 - i + N) % N])
  : B.pts
const from = [], to = []
for (let i = 0; i < N; i++) { from.push(mapOrdered[(i + best.shift) % N]); to.push(A.pts[i]) }
let T = similarity(from, to)

// Pairing by arc length assumes both curves run at the same rate, and a racing
// line does not: it cuts a chicane so short that the pairing drifts by tens of
// metres by the end of the lap. Re-pairing each point with its nearest neighbour
// and refitting — a few rounds of it — walks that out. The scale is held near
// where the first fit put it, so a run of bad pairs cannot shrink the circuit to
// make its own error look small.
{
  const scale0 = T.scale
  for (let round = 0; round < 12; round++) {
    const f = [], t = []
    for (let i = 0; i < N; i++) {
      const p = T.apply(mapOrdered[i])
      let bj = 0, bd = Infinity
      for (let j = 0; j < N; j++) {
        const d = (A.pts[j][0] - p[0]) ** 2 + (A.pts[j][1] - p[1]) ** 2
        if (d < bd) { bd = d; bj = j }
      }
      f.push(mapOrdered[i]); t.push(A.pts[bj])
    }
    const next = similarity(f, t)
    if (next.scale < scale0 * 0.9 || next.scale > scale0 * 1.1) break
    T = next
  }
}
console.log(`placement: rotate ${(T.theta * 180 / Math.PI).toFixed(2)}°, scale ${T.scale.toFixed(4)} m per unit`)

// Everything drawn, moved onto the ground
const placedPolys = polys.map(poly => poly.map(T.apply))
const segs = []
for (const poly of placedPolys)
  for (let i = 1; i < poly.length; i++) segs.push([poly[i - 1], poly[i]])
let placedCentre = mapCentre.map(T.apply)

// Where the lap starts, and which way round it goes.
//
// A drawing's path begins wherever its author happened to start drawing and runs
// whichever way the pen went. The stored centreline has to begin at the
// start/finish line and run in the direction of travel — everything laid out
// along it depends on that, the starting grid most visibly.
//
// Both are on the map itself: the start-finish layer draws the line as a thin
// bar across the road and, beside it, an arrow pointing the way the cars go.
// The telemetry is only asked whether it agrees.
{
  const fromLap = () => {
    const near = placedCentre.map(p => {
      let bj = 0, bd = Infinity
      for (let j = 0; j < lap.length; j += 3) {
        const q = [lap[j].lon * EARTH * cosLat, lap[j].lat * EARTH]
        const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2
        if (d < bd) { bd = d; bj = j }
      }
      return lap[bj].pct
    })
    let sum = 0
    for (let i = 1; i < near.length; i++) {
      let d = near[i] - near[i - 1]
      if (d > 0.5) d -= 1
      if (d < -0.5) d += 1
      sum += d
    }
    let start = 0
    for (let i = 1; i < near.length; i++) if (near[i] < near[start]) start = i
    return { reversed: sum < 0, start }
  }

  let map = null
  if (/^https?:/.test(mapArg)) {
    try {
      const sf = await (await fetch(mapArg.replace(/active\.svg$/, 'start-finish.svg'))).text()
      const shapes = [...sf.matchAll(/\sd="([^"]+)"/g)].map(m => flattenPath(m[1])[0]).filter(Boolean)
      // The bar is the long thin one; the arrow is the one with a point
      const extent = pts => {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
        for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
        return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 }
      }
      const info = shapes.map(pts => ({ pts, ...extent(pts), thin: Math.min(...[extent(pts).w, extent(pts).h]) / Math.max(extent(pts).w, extent(pts).h) }))
      const bar = info.slice().sort((a, b) => a.thin - b.thin)[0]
      const arrow = info.find(i => i !== bar)
      if (bar && arrow) {
        // The arrow's tip is its vertex furthest from the arrow's own centre
        const cen = [arrow.pts.reduce((s, p) => s + p[0], 0) / arrow.pts.length, arrow.pts.reduce((s, p) => s + p[1], 0) / arrow.pts.length]
        const tip = arrow.pts.reduce((a, b) => Math.hypot(b[0] - cen[0], b[1] - cen[1]) > Math.hypot(a[0] - cen[0], a[1] - cen[1]) ? b : a)
        const lineAt = T.apply([bar.cx, bar.cy])
        const dir = [T.apply(tip)[0] - T.apply(cen)[0], T.apply(tip)[1] - T.apply(cen)[1]]
        let start = 0, bd = Infinity
        placedCentre.forEach((p, i) => { const d = (p[0] - lineAt[0]) ** 2 + (p[1] - lineAt[1]) ** 2; if (d < bd) { bd = d; start = i } })
        const a = placedCentre[start], b = placedCentre[(start + 3) % placedCentre.length]
        const reversed = (b[0] - a[0]) * dir[0] + (b[1] - a[1]) * dir[1] < 0
        map = { start, reversed, off: Math.sqrt(bd) }
      }
    } catch { /* no start-finish layer — fall back to the lap */ }
  }

  const lapSays = fromLap()
  const use = map ?? lapSays
  if (map) {
    // Compare where each puts the line, the short way round the loop
    const n = placedCentre.length
    const mapIdx = map.reversed ? (n - 1 - map.start) : map.start
    const lapIdx = lapSays.reversed ? (n - 1 - lapSays.start) : lapSays.start
    let apart = Math.abs(mapIdx - lapIdx); apart = Math.min(apart, n - apart)
    const agree = map.reversed === lapSays.reversed
    console.log(`start/finish from the map: point ${map.start}${map.reversed ? ', drawn backwards' : ''} `
      + `(line ${map.off.toFixed(0)} m from the road); telemetry ${agree ? 'agrees on direction' : 'DISAGREES on direction'}, `
      + `puts the line ${(apart * resample(placedCentre, placedCentre.length).length / placedCentre.length).toFixed(0)} m away`)
  } else console.log(`start/finish from the telemetry: point ${lapSays.start}${lapSays.reversed ? ', direction reversed' : ''}`)

  if (use.reversed) {
    placedCentre = placedCentre.slice().reverse()
    use.start = placedCentre.length - 1 - use.start
  }
  placedCentre = placedCentre.slice(use.start).concat(placedCentre.slice(0, use.start))
}

// A light pass before resampling: the centre was found one ray at a time, and a
// neighbour that landed half a metre off leaves a kink no car could follow. Two
// rounds of averaging with the neighbours take that out and leave the corners
// where they were.
for (let pass = 0; pass < 2; pass++) {
  const n = placedCentre.length
  placedCentre = placedCentre.map((p, i) => {
    const a = placedCentre[(i - 1 + n) % n], c = placedCentre[(i + 1) % n]
    return [(a[0] + 2 * p[0] + c[0]) / 4, (a[1] + 2 * p[1] + c[1]) / 4]
  })
}

// Resample the centreline to a fixed spacing and measure the road across it
const spaced = resample(placedCentre, Math.max(64, Math.round(resample(placedCentre, N).length / STATION_M)))
const centreline = [], edgeL = [], edgeR = []
let measured = 0
for (let i = 0; i < spaced.pts.length; i++) {
  const p = spaced.pts[i], q = spaced.pts[(i + 1) % spaced.pts.length]
  const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1
  const n = [-(q[1] - p[1]) / l, (q[0] - p[0]) / l]
  const a = rayHit(p, n, segs, REACH_M), b = rayHit(p, [-n[0], -n[1]], segs, REACH_M)
  centreline.push(p)
  if (a != null && b != null) { edgeL.push(a); edgeR.push(b); measured++ }
  else { edgeL.push(null); edgeR.push(null) }
}
// A ray fired across the road normally stops at the far edge — but where the
// circuit runs close to itself, or the outline has a join, it slips through and
// travels on until it meets something else entirely. That is where the 40 m
// readings come from, and drawn out they are a car park in the middle of a lap.
// Anything well wide of the typical half width is treated as a miss.
{
  const known = edgeL.concat(edgeR).filter(v => v != null).sort((a, b) => a - b)
  const medHalf = known[known.length >> 1] ?? 6
  const hi = medHalf * 1.6, lo = medHalf * 0.4
  let dropped = 0
  for (let i = 0; i < edgeL.length; i++) {
    for (const side of [edgeL, edgeR]) {
      if (side[i] != null && (side[i] > hi || side[i] < lo)) { side[i] = null; dropped++ }
    }
  }
  // Gaps take the nearest reading either way, which keeps a genuine narrowing
  // rather than flattening everything to one width
  for (const side of [edgeL, edgeR]) {
    const n = side.length
    for (let i = 0; i < n; i++) {
      if (side[i] != null) continue
      let a = null, b = null
      for (let k = 1; k < n; k++) { const j = (i - k + n) % n; if (side[j] != null) { a = side[j]; break } }
      for (let k = 1; k < n; k++) { const j = (i + k) % n; if (side[j] != null) { b = side[j]; break } }
      side[i] = a != null && b != null ? (a + b) / 2 : (a ?? b ?? medHalf)
    }
  }
  // A road's width changes over tens of metres, never between two stations
  for (const side of [edgeL, edgeR]) {
    const n = side.length, sm = side.slice()
    for (let i = 0; i < n; i++) {
      let s = 0
      for (let k = -3; k <= 3; k++) s += sm[(i + k + n) % n]
      side[i] = s / 7
    }
  }
  if (dropped) console.log(`${dropped} edge reading(s) discarded as escapes, filled from their neighbours`)
}

// The drawn width is a drawing decision, not a measurement: the stroke is the
// same thickness on every map, so scaling it to the ground gives 4 m at a
// three-quarter-mile oval and 25 m at Bathurst — with the road it draws being
// the same road in both cases. The shape is what this source is good for; the
// width comes from the same 12 m the other builders start from, to be replaced
// by aerial imagery where there is any.
const drawnWidths = edgeL.map((v, i) => v + edgeR[i]).sort((a, b) => a - b)
const med = a => a[a.length >> 1]
console.log(`drawn width ${med(drawnWidths).toFixed(1)} m — a constant stroke, discarded; stored at ${DEFAULT_WIDTH} m`)
const widths = [DEFAULT_WIDTH]
let len = 0
for (let i = 1; i < centreline.length; i++) len += Math.hypot(centreline[i][0] - centreline[i - 1][0], centreline[i][1] - centreline[i - 1][1])
console.log(`road: ${centreline.length} points`)
console.log(`length ${(len / 1000).toFixed(2)} km`
  + (declaredKm ? `  (iRacing says ${declaredKm.toFixed(2)} km — ${((len / 1000 / declaredKm - 1) * 100).toFixed(1)}% out)` : ''))

// The corner numbers, from the layer next to the one the road came from.
//
// iRacing draws them as text at a position, in the same coordinates as the road,
// so the transform that placed the road places them too. The label sits beside
// its corner rather than on it — it is there to be read — so what is stored is
// the nearest point of the centreline, which is the corner's position along the
// lap to within a few metres. That is what a corner number is for.
let corners = null
if (/^https?:/.test(mapArg)) {
  try {
    const turnsSvg = await (await fetch(mapArg.replace(/active\.svg$/, 'turns.svg'))).text()
    const found = []
    // Two spellings in the wild for the same thing: `translate(x y)` and the
    // full `matrix(1 0 0 1 x y)` that some of the drawings were exported with
    for (const m of turnsSvg.matchAll(/<text[^>]*transform="(?:translate|matrix)\(([^)]*)\)"[^>]*>([\s\S]*?)<\/text>/g)) {
      const nums = m[1].trim().split(/[\s,]+/).map(Number).filter(Number.isFinite)
      if (nums.length < 2) continue
      const [sx, sy] = nums.length >= 6 ? [nums[4], nums[5]] : [nums[0], nums[1]]
      // Pieces inside one caption are separate tspans; a space between them
      // is a space in the name ("Eau Rouge"), except between digits ("1" "1")
      let label = m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
      if (/^\d( \d)+$/.test(label)) label = label.replace(/ /g, '')
      if (!label) continue
      const [wx, wy] = T.apply([sx, -sy])
      let bi = 0, bd = Infinity
      for (let i = 0; i < centreline.length; i++) {
        const d = (centreline[i][0] - wx) ** 2 + (centreline[i][1] - wy) ** 2
        if (d < bd) { bd = d; bi = i }
      }
      found.push({
        label, sx, sy,
        pct: +(bi / centreline.length).toFixed(4),
        // On the road, not where the label was printed: the number is placed
        // beside its corner to stay readable
        lat: +(centreline[bi][1] / EARTH).toFixed(7),
        lon: +(centreline[bi][0] / (EARTH * cosLat)).toFixed(7),
        off: +Math.sqrt(bd).toFixed(1),
      })
    }
    // A caption is drawn as several pieces — "Griffins" and "Bend" are separate
    // text elements, and so are the two digits of "11". They are gathered by how
    // close they sit *on the drawing*, then read in the order they were written
    // rather than by position along the lap: sorting by lap position interleaves
    // the pieces of neighbouring corners, which turned 13 and 14 into "1413".
    const NEAR = 46            // drawing units — about a caption's own height
    const groups = []
    for (const f of found) {
      const isNum = /^\d+$/.test(f.label)
      const g = groups.find(g => /^\d+$/.test(g[0].label) === isNum
        && g.some(o => Math.hypot(o.sx - f.sx, o.sy - f.sy) < NEAR))
      if (g) g.push(f); else groups.push([f])
    }
    const merged = groups.map(g => {
      // Reading order: down the lines, then across each of them
      const parts = g.slice().sort((a, b) => (Math.abs(a.sy - b.sy) > 12 ? a.sy - b.sy : a.sx - b.sx))
      let label = ''
      for (const p of parts) {
        const digits = /^\d+$/.test(p.label) && /\d$/.test(label)
        label = label ? label + (digits ? '' : ' ') + p.label : p.label
      }
      const mid = parts[Math.floor(parts.length / 2)]
      return { label, pct: mid.pct, lat: mid.lat, lon: mid.lon }
    }).sort((a, b) => a.pct - b.pct)
    if (merged.length) {
      corners = merged.map(({ label, pct, lat, lon }) => ({ label, pct, lat, lon }))
      console.log(`corners: ${merged.length} named, ${merged.map(f => f.label).join(" | ")} — `
        + `labels sit ${Math.min(...found.map(f => f.off)).toFixed(0)}–${Math.max(...found.map(f => f.off)).toFixed(0)} m off the road`)
    }
  } catch { /* no turns layer — the road is still worth having */ }
}

const out = {
  trackId,
  trackName: field('TrackName'),
  displayName: field('TrackDisplayName'),
  config: field('TrackConfigName'),
  source: "iRacing track map (members-assets.iracing.com), fitted to a driven lap",
  generated: new Date().toISOString().slice(0, 10),
  shapeCorrelation: +best.c.toFixed(3),
  width: DEFAULT_WIDTH,
  ...(corners ? { corners } : {}),
  centreline: centreline.map(([x, y]) => [
    +(y / EARTH).toFixed(7),
    +(x / (EARTH * cosLat)).toFixed(7),
  ]),
}
const file = `src/data/tracks/${trackId}.json`
fs.writeFileSync(file, JSON.stringify(out))
console.log(`\nwritten -> ${file} (${(fs.statSync(file).size / 1024).toFixed(0)} kB)`)

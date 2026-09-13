// Build a circuit from survey laps: one driven along the right-hand edge, one
// along the left.
//
// Every other source this project has tried — OpenStreetMap, the TUM racelines,
// aerial photos, iRacing's published maps — comes from a different frame than the
// car, and has to be bent onto the driven line; that fitting is where the metres
// of error came from. A survey lap is in the car's own frame. Lat/Lon is where
// iRacing put the car, not a GPS fix, so a lap along each white line is the road.
//
// The passes are paired by LapDistPct: iRacing measures that along its own
// track, so the two points at the same fraction of a lap sit across the road from
// each other. Their midpoint is the centre, their distance plus the car is the
// width. Station 0 is LapDistPct 0 — the start/finish line itself.
//
// Which pass ran which edge is read from the passes themselves: at every station
// the leftmost is the left edge and the rightmost the right, whatever lap number
// iRacing gave them.
//
//   node scripts/build-track-survey.mjs <ibt> src/data/tracks/523.json
//
// Keeps the stored track's names and corner labels; replaces its geometry.

import fs from 'node:fs'

const EARTH = 111320
const STEP_M = 6              // station spacing along the lap
const CAR_HALF = 0.9          // Lat/Lon is the car's centre; its outer tyres are this far out
const PIT_SETTLE_M = 250      // after the pit exit the driver still has to reach the edge
const MAX_GAP_M = 40          // a lap with no samples for this long says nothing about the gap
const NARROW = 0.6            // a station this much narrower than its surroundings was not at both edges
const OFF_ROAD = new Set([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]) // grass, dirt, sand, gravel, grasscrete

const [ibt, trackFile] = process.argv.slice(2)
if (!ibt || !trackFile) { console.error('usage: node scripts/build-track-survey.mjs <ibt> <track json>'); process.exit(1) }
const T = JSON.parse(fs.readFileSync(trackFile, 'utf8'))

// ---- read the file --------------------------------------------------------
const fd = fs.openSync(ibt, 'r'), st = fs.fstatSync(fd)
const h = Buffer.alloc(112); fs.readSync(fd, h, 0, 112, 0)
const sl = h.readInt32LE(16), so = h.readInt32LE(20)
const nv = h.readInt32LE(24), vho = h.readInt32LE(28), bl = h.readInt32LE(36), bo = h.readInt32LE(52)
const yb = Buffer.alloc(sl); fs.readSync(fd, yb, 0, sl, so)
const yaml = yb.toString('latin1')
const trackId = Number((yaml.match(/^[ \t]*TrackID:[ \t]*(\d+)/m) || [])[1])
if (trackId !== T.trackId) { console.error(`telemetry is track ${trackId}, file is ${T.trackId}`); process.exit(1) }
const lengthM = parseFloat(yaml.match(/^[ \t]*TrackLength:[ \t]*([\d.]+)/m)[1]) * 1000

const vh = Buffer.alloc(nv * 144); fs.readSync(fd, vh, 0, vh.length, vho)
const V = {}
for (let i = 0; i < nv; i++) {
  const o = i * 144
  V[vh.toString('latin1', o + 16, o + 48).replace(/\0.*/, '')] = { t: vh.readInt32LE(o), o: vh.readInt32LE(o + 4) }
}
const rd = (b, v) => v.t === 5 ? b.readDoubleLE(v.o) : v.t === 4 ? b.readFloatLE(v.o)
                   : v.t === 1 ? b.readUInt8(v.o) : b.readInt32LE(v.o)
// ---- every pass over every station ----------------------------------------
// A survey does not keep to lap numbers: the lap along the right starts at the
// pit exit and carries on over the line, and the change to the left comes
// wherever the driver makes it. So nothing here is sorted by lap. Each time the
// car crosses a station is one pass; which edge it ran comes afterwards, from
// where the passes lie against each other.
const N = Math.round(lengthM / STEP_M)
const maxGap = MAX_GAP_M / lengthM
const nS = Math.floor((st.size - bo) / bl), buf = Buffer.alloc(bl)
const passes = Array.from({ length: N }, () => [])      // { x, y, run }
let cs = null, prev = null, run = 0, sinceExit = Infinity
for (let s = 0; s < nS; s++) {
  fs.readSync(fd, buf, 0, bl, bo + s * bl)
  const pct = rd(buf, V.LapDistPct), surf = rd(buf, V.PlayerTrackSurface)
  if (rd(buf, V.OnPitRoad) || surf === 1 || surf === 2) sinceExit = 0
  const onRoad = !rd(buf, V.OnPitRoad) && surf === 3 && rd(buf, V.Speed) >= 5   // off track: past the edge
              && !OFF_ROAD.has(rd(buf, V.PlayerTrackSurfaceMaterial))          // centre on grass: past the edge
  if (!onRoad) { prev = null; continue }
  const lat = rd(buf, V.Lat), lon = rd(buf, V.Lon)
  cs ??= Math.cos(lat * Math.PI / 180)
  const cur = { pct, x: lon * EARTH * cs, y: lat * EARTH }
  if (!prev) run++
  else {
    let d = pct - prev.pct
    if (d < -0.5) d += 1                                  // over the line
    if (d <= 0 || d > maxGap) run++
    else {
      sinceExit += d * lengthM
      if (sinceExit >= PIT_SETTLE_M)
        for (let k = Math.floor(prev.pct * N) + 1; k <= Math.floor((prev.pct + d) * N); k++) {
          const u = (k / N - prev.pct) / d
          passes[k % N].push({ x: prev.x + (cur.x - prev.x) * u, y: prev.y + (cur.y - prev.y) * u, run })
        }
    }
  }
  prev = cur
}
fs.closeSync(fd)

// ---- which pass ran which edge --------------------------------------------
// Where a station's passes lie far enough apart, the leftmost ran the left edge
// and the rightmost the right. One in between was crossing over, or simply
// driving, and says nothing about either edge.
const SEP = 4
const REACH = Math.round(200 / STEP_M)
const mean = passes.map(p => p.length
  ? [p.reduce((a, q) => a + q.x, 0) / p.length, p.reduce((a, q) => a + q.y, 0) / p.length] : null)
const across = passes.map(p => new Array(p.length).fill(0))
const side = passes.map(p => new Array(p.length).fill(null))
for (let i = 0; i < N; i++) {
  const a = mean[(i - 1 + N) % N], b = mean[(i + 1) % N], m = mean[i]
  if (!a || !b || !m) continue
  const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty)
  if (!l) continue
  passes[i].forEach((q, j) => { across[i][j] = ((q.x - m[0]) * -ty + (q.y - m[1]) * tx) / l })
  const s = across[i]
  if (s.length < 2) continue
  let lo = 0, hi = 0
  s.forEach((v, j) => { if (v < s[lo]) lo = j; if (v > s[hi]) hi = j })
  if (s[hi] - s[lo] < SEP) continue
  side[i][hi] = 'L'; side[i][lo] = 'R'
}
// Where nothing could be told apart, a pass keeps the side it had nearby
for (let i = 0; i < N; i++) {
  if (side[i].some(Boolean)) continue
  passes[i].forEach((q, j) => {
    for (let k = 1; k <= REACH && !side[i][j]; k++)
      for (const n of [(i - k + N) % N, (i + k) % N]) {
        const jj = passes[n].findIndex(p => p.run === q.run)
        if (jj >= 0 && side[n][jj]) { side[i][j] = side[n][jj]; break }
      }
  })
}
const pick = (i, want) => {
  let best = null, far = -Infinity
  passes[i].forEach((q, j) => {
    const v = across[i][j] * (want === 'L' ? 1 : -1)
    if (side[i][j] === want && v > far) { far = v; best = [q.x, q.y] }
  })
  return best
}
const L = passes.map((_, i) => pick(i, 'L')), R = passes.map((_, i) => pick(i, 'R'))
console.log(`${run} stretches of driving; left edge at ${L.filter(Boolean).length}, right edge at ${R.filter(Boolean).length} of ${N} stations`)
if (!L.some(Boolean) || !R.some(Boolean)) { console.error('need a pass along each edge'); process.exit(1) }

// ---- centre and half-width where both edges were driven -------------------
const cen = new Array(N).fill(null), half = new Array(N).fill(null)
for (let i = 0; i < N; i++) {
  if (!R[i] || !L[i]) continue
  cen[i] = [(R[i][0] + L[i][0]) / 2, (R[i][1] + L[i][1]) / 2]
  half[i] = Math.hypot(L[i][0] - R[i][0], L[i][1] - R[i][1]) / 2 + CAR_HALF
}
// A station far narrower than the road around it caught one lap away from its
// edge — drop it and let the neighbours speak
const W = Math.round(150 / STEP_M)
let narrow = 0
const around = half.slice()
for (let i = 0; i < N; i++) {
  if (around[i] == null) continue
  const near = []
  for (let k = -W; k <= W; k++) { const v = around[(i + k + N) % N]; if (v != null) near.push(v) }
  near.sort((a, b) => a - b)
  if (around[i] < NARROW * near[near.length >> 1]) { half[i] = null; cen[i] = null; narrow++ }
}

// Where only one edge was driven the other follows from the width either side
const both = cen.filter(Boolean).length
const lerpSeries = (arr, get, set) => {
  for (let i = 0; i < N; i++) {
    if (arr[i] != null) continue
    let a = -1, b = -1, da = 0, db = 0
    for (let k = 1; k < N; k++) { if (arr[(i - k + N) % N] != null) { a = (i - k + N) % N; da = k; break } }
    for (let k = 1; k < N; k++) { if (arr[(i + k) % N] != null) { b = (i + k) % N; db = k; break } }
    if (a < 0) continue
    set(i, get(a) + (get(b) - get(a)) * (da / (da + db)))
  }
}
const halfFilled = half.slice()
lerpSeries(half, i => half[i], (i, v) => { halfFilled[i] = v })

// Interpolating the width is only a guess, and a poor one where the road opens
// out — a start straight, a hairpin. Every other lap of this circuit is a lower
// bound: wherever a car's centre was on tarmac, the road reaches at least that
// far. Kerbs and grass do not count; they are past the edge.
const driven = Array.from({ length: N }, () => [])
if (cen.some(v => v == null)) {
  const dir = ibt.replace(/[^\\/]*$/, '')
  for (const name of fs.readdirSync(dir).filter(x => x.endsWith('.ibt'))) {
    let fd2
    try {
      fd2 = fs.openSync(dir + name, 'r')
      const st2 = fs.fstatSync(fd2), h2 = Buffer.alloc(112); fs.readSync(fd2, h2, 0, 112, 0)
      const y2 = Buffer.alloc(h2.readInt32LE(16)); fs.readSync(fd2, y2, 0, y2.length, h2.readInt32LE(20))
      if (Number((y2.toString('latin1').match(/^[ \t]*TrackID:[ \t]*(\d+)/m) || [])[1]) !== T.trackId) continue
      const nv2 = h2.readInt32LE(24), vh2 = Buffer.alloc(nv2 * 144); fs.readSync(fd2, vh2, 0, vh2.length, h2.readInt32LE(28))
      const V2 = {}
      for (let i = 0; i < nv2; i++) { const o = i * 144; V2[vh2.toString('latin1', o + 16, o + 48).replace(/\0.*/, '')] = { t: vh2.readInt32LE(o), o: vh2.readInt32LE(o + 4) } }
      if (!V2.Lat || !V2.PlayerTrackSurfaceMaterial) continue
      const bl2 = h2.readInt32LE(36), bo2 = h2.readInt32LE(52), b2 = Buffer.alloc(bl2)
      for (let k = 0, n2 = Math.floor((st2.size - bo2) / bl2); k < n2; k += 3) {
        fs.readSync(fd2, b2, 0, bl2, bo2 + k * bl2)
        if (rd(b2, V2.Speed) < 15 || rd(b2, V2.OnPitRoad) || rd(b2, V2.PlayerTrackSurface) !== 3) continue
        const m = rd(b2, V2.PlayerTrackSurfaceMaterial)
        if (m < 1 || m > 10) continue                  // asphalt, concrete, the painted line
        const i = Math.round(rd(b2, V2.LapDistPct) * N) % N
        if (cen[i] == null) driven[i].push([rd(b2, V2.Lon) * EARTH * cs, rd(b2, V2.Lat) * EARTH])
      }
    } catch {} finally { if (fd2 !== undefined) fs.closeSync(fd2) }
  }
}

let oneSided = 0, openedUp = 0
const guessed = new Array(N).fill(false)
for (let i = 0; i < N; i++) {
  if (cen[i]) continue
  guessed[i] = true
  const edge = L[i] ?? R[i], lapPts = L[i] ? L : R
  if (!edge) continue
  const a = lapPts[(i - 1 + N) % N] ?? edge, b = lapPts[(i + 1) % N] ?? edge
  const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty)
  if (!l) continue
  const sign = L[i] ? -1 : 1                           // towards the edge nobody surveyed
  const nx = -ty / l * sign, ny = tx / l * sign
  // How far across the road cars were seen, from the surveyed edge — the 95th
  // percentile, so one sample paired with the wrong station does not decide it
  const across = []
  for (let k = -2; k <= 2; k++)
    for (const [x, y] of driven[(i + k + N) % N]) across.push((x - edge[0]) * nx + (y - edge[1]) * ny)
  across.sort((p, q) => p - q)
  const seen = across.length >= 5 ? across[Math.floor(across.length * 0.95)] : 0
  const guess = 2 * (halfFilled[i] - CAR_HALF)
  const far = Math.max(guess, seen)
  if (seen > guess) openedUp++
  halfFilled[i] = far / 2 + CAR_HALF
  cen[i] = [edge[0] + nx * far / 2, edge[1] + ny * far / 2]
  oneSided++
}
// Anything still empty was driven on neither side
const cx = cen.map(p => p && p[0]), cy = cen.map(p => p && p[1])
lerpSeries(cx, i => cx[i], (i, v) => { cx[i] = v })
lerpSeries(cy, i => cy[i], (i, v) => { cy[i] = v })
let C = cx.map((x, i) => [x, cy[i]])

// ---- steering jitter out, road shape in -----------------------------------
const smooth = (arr, passes) => {
  for (let p = 0; p < passes; p++)
    arr = arr.map((v, i) => {
      const a = arr[(i - 1 + N) % N], c = arr[(i + 1) % N]
      return Array.isArray(v) ? [(a[0] + 2 * v[0] + c[0]) / 4, (a[1] + 2 * v[1] + c[1]) / 4] : (a + 2 * v + c) / 4
    })
  return arr
}
C = smooth(C, 3)
// Offsetting one edge inward by a width that was only interpolated bunches a
// hairpin's turning into a few stations; there, and a little either side, the
// shape gets more smoothing than where both edges pin it down
const loose = guessed.map((_, i) => { for (let k = -8; k <= 8; k++) if (guessed[(i + k + N) % N]) return true; return false })
for (let p = 0; p < 20; p++)
  C = C.map((v, i) => {
    if (!loose[i]) return v
    const a = C[(i - 1 + N) % N], c = C[(i + 1) % N]
    return [(a[0] + 2 * v[0] + c[0]) / 4, (a[1] + 2 * v[1] + c[1]) / 4]
  })
const H = smooth(halfFilled, 6)

// ---- write -----------------------------------------------------------------
const toLatLon = ([x, y]) => [+(y / EARTH).toFixed(7), +(x / EARTH / cs).toFixed(7)]
const centreline = C.map(toLatLon)
const corners = (T.corners ?? []).map(c => {
  const [lat, lon] = centreline[Math.round(c.pct * N) % N]
  return { ...c, lat, lon }
})
const out = {
  trackId: T.trackId, trackName: T.trackName, displayName: T.displayName, config: T.config,
  source: 'Surveyed in iRacing: one lap along each edge of the circuit',
  generated: new Date().toISOString().slice(0, 10),
  width: +(H.slice().sort((a, b) => a - b)[N >> 1] * 2).toFixed(1),
  corners, centreline,
  edgeLeft: H.map(v => +v.toFixed(2)),
  edgeRight: H.map(v => +v.toFixed(2)),
  surveyedFrom: { file: ibt.split(/[\\/]/).pop(), both, oneSided, filled: N - both - oneSided, dropped: narrow },
}
fs.writeFileSync(trackFile, JSON.stringify(out))

const ws = H.map(v => v * 2).sort((a, b) => a - b)
console.log(`\n${T.displayName}: ${N} stations every ${(lengthM / N).toFixed(1)} m`)
console.log(`  both edges driven   ${(both / N * 100).toFixed(1)}%`)
console.log(`  one edge + width    ${(oneSided / N * 100).toFixed(1)}%  (${openedUp} stations widened to where other laps drove)`)
console.log(`  interpolated        ${((N - both - oneSided) / N * 100).toFixed(1)}%  (${narrow} narrow stations dropped)`)
console.log(`  width ${ws[0].toFixed(1)}–${ws[N - 1].toFixed(1)} m, median ${ws[N >> 1].toFixed(1)} m`)

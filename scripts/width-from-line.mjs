// Measure a circuit's width from where the racing line touches its edges.
//
// A lap is not driven down the middle, and that is exactly what makes it useful.
// A driver takes a left-hander from the right, brushes the left edge at the
// apex, and runs back out to the right on the exit — so the line touches the
// left edge and the right edge at known moments, and where it touches, the
// distance from the centreline *is* half the road.
//
// Those moments are simply the turning points of the line's sideways offset: it
// can only stop moving left because it has run out of road. Everything between
// two touches is interpolated. This is not the same as covering everywhere
// anyone drove — that inflates the road around the driving line and puts the car
// back in the middle of it, which is the fault this replaces.
//
// The shape has to come from somewhere else; this only measures across it. Built
// for the tracks laid out from iRacing's own maps.
//
//   node scripts/width-from-line.mjs src/data/tracks/536.json
//
// Writes edgeLeft/edgeRight, in metres from the centreline, per centreline point.

import fs from 'node:fs'

const EARTH = 111320
const TARMAC = 1
const CAR_HALF = 0.9        // Lat/Lon is the car's centre; its body reaches this far
const MIN_EXCURSION = 0.8   // metres from the local mean before a turning point counts
const WINDOW_M = 35         // how far either side a turning point must be the extreme
const MAX_HALF = 12         // metres; beyond this it was an excursion, not the road
const SLOPE = 0.08          // how fast the edge may move sideways, per metre travelled

const trackFile = process.argv[2]
if (!trackFile) { console.error('usage: node scripts/width-from-line.mjs <track json>'); process.exit(1) }
const T = JSON.parse(fs.readFileSync(trackFile, 'utf8'))
const dir = 'C:/Users/schmi/Documents/iRacing/telemetry/'

const cs = Math.cos(T.centreline[0][0] * Math.PI / 180)
const C = T.centreline.map(([la, lo]) => [lo * EARTH * cs, la * EARTH])
const N = C.length

// Station spacing and the left-hand normal at each one
let span = 0
for (let i = 0; i < N; i++) {
  const a = C[i], b = C[(i + 1) % N]
  span += Math.hypot(b[0] - a[0], b[1] - a[1])
}
const STEP = span / N
const norm = []
for (let i = 0; i < N; i++) {
  const a = C[(i - 1 + N) % N], b = C[(i + 1) % N]
  const tx = b[0] - a[0], ty = b[1] - a[1]
  const l = Math.hypot(tx, ty) || 1
  norm.push([-ty / l, tx / l])            // to the left of the direction of travel
}

// Touches, per side, per station: how far out the line was when it stopped
// going that way
const touchL = new Array(N).fill(0)
const touchR = new Array(N).fill(0)
let files = 0, laps = 0, touches = 0

for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.ibt'))) {
  let fd
  try {
    fd = fs.openSync(dir + f, 'r')
    const st = fs.fstatSync(fd)
    const h = Buffer.alloc(112); fs.readSync(fd, h, 0, 112, 0)
    const sl = h.readInt32LE(16), so = h.readInt32LE(20)
    const nv = h.readInt32LE(24), vho = h.readInt32LE(28)
    const bl = h.readInt32LE(36), bo = h.readInt32LE(52)
    const y = Buffer.alloc(sl); fs.readSync(fd, y, 0, sl, so)
    const yaml = y.toString('latin1')
    if (Number((yaml.match(/^[ \t]*TrackID:[ \t]*(\d+)/m) || [])[1]) !== T.trackId) { fs.closeSync(fd); continue }

    const vh = Buffer.alloc(nv * 144); fs.readSync(fd, vh, 0, vh.length, vho)
    const V = {}
    for (let i = 0; i < nv; i++) {
      const o = i * 144
      const n = vh.toString('latin1', o + 16, o + 48).replace(/\0.*/, '')
      if (['Lat', 'Lon', 'Speed', 'Lap', 'OnPitRoad', 'PlayerTrackSurfaceMaterial'].includes(n))
        V[n] = { t: vh.readInt32LE(o), o: vh.readInt32LE(o + 4) }
    }
    if (!V.Lat) { fs.closeSync(fd); continue }
    const rd = (b, v) => v.t === 5 ? b.readDoubleLE(v.o) : v.t === 4 ? b.readFloatLE(v.o)
                       : v.t === 1 ? b.readUInt8(v.o) : b.readInt32LE(v.o)

    // Each lap read as a series of (station, offset) — kept per lap, because a
    // turning point belongs to one driver's line and not to a mixture of them
    const nS = Math.floor((st.size - bo) / bl), buf = Buffer.alloc(bl)
    const byLap = new Map()
    let near = 0
    for (let s = 0; s < nS; s += 2) {
      fs.readSync(fd, buf, 0, bl, bo + s * bl)
      if (rd(buf, V.Speed) < 15) continue
      if (V.OnPitRoad && rd(buf, V.OnPitRoad)) continue
      // On the road itself: a wheel on the grass is past the edge, not on it
      if (V.PlayerTrackSurfaceMaterial && rd(buf, V.PlayerTrackSurfaceMaterial) !== TARMAC) continue

      const px = rd(buf, V.Lon) * EARTH * cs, py = rd(buf, V.Lat) * EARTH
      let bi = near, bd = Infinity
      for (let k = -60; k <= 60; k++) {
        const i = (near + k + N) % N
        const d = (C[i][0] - px) ** 2 + (C[i][1] - py) ** 2
        if (d < bd) { bd = d; bi = i }
      }
      if (bd > 1e4) {
        bd = Infinity
        for (let i = 0; i < N; i++) {
          const d = (C[i][0] - px) ** 2 + (C[i][1] - py) ** 2
          if (d < bd) { bd = d; bi = i }
        }
      }
      near = bi
      const off = (px - C[bi][0]) * norm[bi][0] + (py - C[bi][1]) * norm[bi][1]
      if (!isFinite(off) || Math.abs(off) > 30) continue
      const key = rd(buf, V.Lap)
      ;(byLap.get(key) ?? byLap.set(key, []).get(key)).push([bi, off])
    }
    fs.closeSync(fd); files++

    // The turning points of each lap's offset — where the line stopped moving
    // outward because there was no more road
    const W = Math.max(2, Math.round(WINDOW_M / STEP))
    for (const pts of byLap.values()) {
      if (pts.length < 200) continue
      laps++
      // One offset per station for this lap, so neighbours can be compared
      const off = new Array(N).fill(null)
      for (const [i, o] of pts) if (off[i] == null || Math.abs(o) > Math.abs(off[i])) off[i] = o
      const known = off.map((v, i) => [v, i]).filter(([v]) => v != null)
      if (known.length < N * 0.4) continue

      const at = i => {
        for (let k = 0; k < W; k++) {
          const a = off[(i - k + N) % N], b = off[(i + k) % N]
          if (a != null) return a
          if (b != null) return b
        }
        return null
      }
      for (let i = 0; i < N; i++) {
        const o = off[i]
        if (o == null) continue
        let isMax = true, isMin = true, sum = 0, cnt = 0
        for (let k = -W; k <= W; k++) {
          const v = at((i + k + N) % N)
          if (v == null) continue
          if (v > o + 1e-9) isMax = false
          if (v < o - 1e-9) isMin = false
          sum += v; cnt++
        }
        const localMean = cnt ? sum / cnt : 0
        if (isMax && o - localMean > MIN_EXCURSION) {
          touchL[i] = Math.max(touchL[i], Math.min(o + CAR_HALF, MAX_HALF)); touches++
        }
        if (isMin && localMean - o > MIN_EXCURSION) {
          touchR[i] = Math.max(touchR[i], Math.min(-o + CAR_HALF, MAX_HALF)); touches++
        }
      }
    }
  } catch { if (fd !== undefined) try { fs.closeSync(fd) } catch {} }
}

if (!touches) { console.error('no touches found — is there telemetry for this track?'); process.exit(1) }

// Between two touches the edge runs from one to the other; before the first and
// after the last it holds. Never narrower than the width the track already had.
const floor = (T.width ?? 12) / 2
const fill = side => {
  const out = new Array(N).fill(null)
  for (let i = 0; i < N; i++) if (side[i] > 0) out[i] = side[i]
  if (!out.some(v => v != null)) return new Array(N).fill(floor)
  for (let i = 0; i < N; i++) {
    if (out[i] != null) continue
    let a = null, b = null, da = 0, db = 0
    for (let k = 1; k < N; k++) { const j = (i - k + N) % N; if (out[j] != null) { a = out[j]; da = k; break } }
    for (let k = 1; k < N; k++) { const j = (i + k) % N; if (out[j] != null) { b = out[j]; db = k; break } }
    out[i] = a != null && b != null ? a + (b - a) * (da / (da + db)) : (a ?? b)
  }
  // The taper: a road does not change width between two stations
  const maxStep = SLOPE * STEP
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < N * 2; i++) {
      const c = i % N, p = (i - 1 + N) % N
      out[c] = Math.min(Math.max(out[c], out[p] - maxStep), out[p] + maxStep)
    }
    for (let i = N * 2; i > 0; i--) {
      const c = i % N, nx = (i + 1) % N
      out[c] = Math.min(Math.max(out[c], out[nx] - maxStep), out[nx] + maxStep)
    }
  }
  return out.map(v => Math.max(floor, Math.min(v, MAX_HALF)))
}

const edgeL = fill(touchL), edgeR = fill(touchR)
const widths = edgeL.map((v, i) => v + edgeR[i]).sort((a, b) => a - b)
const med = a => a[a.length >> 1]

T.edgeLeft = edgeL.map(v => +v.toFixed(2))
T.edgeRight = edgeR.map(v => +v.toFixed(2))
T.width = +med(widths).toFixed(1)
T.widthFrom = { files, laps, touches }
fs.writeFileSync(trackFile, JSON.stringify(T))

console.log(`${T.displayName}: ${files} file(s), ${laps} lap(s), ${touches} edge touches`)
console.log(`  measured at ${(touchL.filter(v => v > 0).length + touchR.filter(v => v > 0).length)} of ${N * 2} station-sides`)
console.log(`  width median ${med(widths).toFixed(1)} m, ${widths[0].toFixed(1)}–${widths[widths.length - 1].toFixed(1)} m`)

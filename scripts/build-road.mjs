// Measure a circuit from the laps driven on it.
//
// OpenStreetMap knows where a road runs to within a few metres and says nothing
// about its width, so a circuit laid out from it drew the car three to six
// metres inside the edge at the very moment its tyres were on the kerb — every
// lap looked as if it were driven down the middle. The telemetry knows better:
// iRacing flags each tyre that rattles over a kerb, and reports what the car is
// standing on. See src/lib/roadFromLaps.ts for how that becomes a road.
//
// The shape comes from the laps too, so road and car share one frame.
//
//   node scripts/build-road.mjs            every circuit in the telemetry folder
//   node scripts/build-road.mjs 390 18     just these, by TrackID
//   node scripts/build-road.mjs --check    compare with the surveyed circuits
//                                          and write nothing
//
// Circuits surveyed edge by edge (build-track-survey.mjs) are left alone. Names,
// corner labels and pit lanes already stored are kept. Needs Node 22.18 or
// later, which runs the shared TypeScript as it is.

import fs from 'node:fs'
import * as THREE from 'three'
import { roadFromLaps, projector } from '../src/lib/roadFromLaps.ts'
import { centreFromRacingLine } from '../src/lib/racingLineCentre.ts'

const DIR = (process.env.IRACING_TELEMETRY || `${process.env.USERPROFILE}/Documents/iRacing/telemetry`).replace(/\\/g, '/') + '/'
const OUT = new URL('../src/data/tracks/', import.meta.url)
const EARTH = 111320
const STEP_M = 5                 // stations for the measuring
const STORE_M = 6                // stations in the file
const ASSUMED_W = 12             // where nothing says how wide it is
const MAX_FILE = 7e8             // an endurance race adds nothing a practice does not
const check = process.argv.includes('--check')
const only = new Set(process.argv.slice(2).filter(a => /^\d+$/.test(a)).map(Number))

// ---- telemetry --------------------------------------------------------------
function open(file) {
  const fd = fs.openSync(DIR + file, 'r')
  const h = Buffer.alloc(112); fs.readSync(fd, h, 0, 112, 0)
  const y = Buffer.alloc(h.readInt32LE(16)); fs.readSync(fd, y, 0, y.length, h.readInt32LE(20))
  // Some sessions write it as UTF-8 and some as Latin-1
  let yaml = y.toString('utf8')
  if (/TrackDisplayName:.*\ufffd/.test(yaml)) yaml = y.toString('latin1')
  const get = k => ((yaml.match(new RegExp(`^[ \\t]*${k}:[ \\t]*(.*)`, 'm')) || [])[1] ?? '').trim().replace(/^"(.*)"$/, '$1')
  return { fd, h, id: Number(get('TrackID')), name: get('TrackName'), display: get('TrackDisplayName'), config: get('TrackConfigName') }
}
function read({ fd, h }, pass0) {
  const nv = h.readInt32LE(24), bl = h.readInt32LE(36), bo = h.readInt32LE(52)
  const vh = Buffer.alloc(nv * 144); fs.readSync(fd, vh, 0, vh.length, h.readInt32LE(28))
  const V = {}
  for (let i = 0; i < nv; i++) {
    const o = i * 144
    V[vh.toString('latin1', o + 16, o + 48).replace(/\0.*/s, '')] = { t: vh.readInt32LE(o), o: vh.readInt32LE(o + 4) }
  }
  if (!V.Lat || !V.Lon || !V.LapDistPct) return []
  const buf = Buffer.alloc(bl * 2000)
  let at = 0
  const g = n => {
    const v = V[n]
    if (!v) return 0
    const p = at + v.o
    return v.t === 5 ? buf.readDoubleLE(p) : v.t === 4 ? buf.readFloatLE(p) : v.t === 1 ? buf.readUInt8(p) : buf.readInt32LE(p)
  }
  const out = [], total = Math.floor((fs.fstatSync(fd).size - bo) / bl)
  for (let s = 0; s < total; s += 2000) {
    const got = Math.min(2000, total - s)
    fs.readSync(fd, buf, 0, got * bl, bo + s * bl)
    for (let i = 0; i < got; i += 2) {                      // 30 a second: 3 m apart at most
      at = i * bl
      const surf = g('PlayerTrackSurface')
      // The pit lanes (1 = stall, 2 = approach and exit) run beside the circuit
      if (g('Speed') < 15 || g('OnPitRoad') || surf === 1 || surf === 2 || !g('Lat')) continue
      const mat = g('PlayerTrackSurfaceMaterial')
      out.push({ lat: g('Lat'), lon: g('Lon'), pct: g('LapDistPct'), pass: pass0 + g('Lap'), t: g('SessionTime'),
        kerbL: g('TireLF_RumblePitch') > 0 || g('TireLR_RumblePitch') > 0,
        kerbR: g('TireRF_RumblePitch') > 0 || g('TireRR_RumblePitch') > 0,
        off: mat >= 15, paint: mat === 9 || mat === 10 })
    }
  }
  return out
}

// ---- lines --------------------------------------------------------------------
const resample = (C, step) => {
  const n = C.length, s = [0]
  for (let i = 0; i < n; i++) { const a = C[i], b = C[(i + 1) % n]; s.push(s[i] + Math.hypot(b[0] - a[0], b[1] - a[1])) }
  const N = Math.round(s[n] / step), out = []
  for (let k = 0, j = 0; k < N; k++) {
    const v = k * s[n] / N
    while (s[j + 1] < v) j++
    const t = (v - s[j]) / ((s[j + 1] - s[j]) || 1), a = C[j], b = C[(j + 1) % n]
    out.push(a.map((p, q) => p + (b[q] - p) * t))
  }
  return out
}
const smooth = (C, w) => C.map((p, i) => p.map((_, q) => {
  let sum = 0
  for (let k = -w; k <= w; k++) sum += C[(i + k + C.length * 2) % C.length][q]
  return sum / (2 * w + 1)
}))
const normal = (C, i) => {
  const n = C.length, a = C[(i - 1 + n) % n], b = C[(i + 1) % n]
  const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1
  return [-ty / l, tx / l]
}
/** Complete laps without much of an off or a break in them, fastest first. Where
 *  there is none so clean, one with a few metres of grass in it will do: its line
 *  is only where the measuring starts from. */
const cleanLaps = S => [[0.02, 1.5], [0.06, 4.5]].reduce((got, limits) => got.length ? got : lapsWithin(S, ...limits), [])
function lapsWithin(S, maxOff, maxGap) {
  const by = new Map()
  for (const p of S) { const l = by.get(p.pass); if (l) l.push(p); else by.set(p.pass, [p]) }
  return [...by.values()].filter(l => {
    let lo = 1, hi = 0, gap = 0, off = 0
    l.forEach((p, i) => { lo = Math.min(lo, p.pct); hi = Math.max(hi, p.pct); off += p.off; if (i) gap = Math.max(gap, p.t - l[i - 1].t) })
    return hi - lo > 0.985 && gap < maxGap && off < l.length * maxOff
  }).sort((a, b) => (a.at(-1).t - a[0].t) - (b.at(-1).t - b[0].t))
}
/** The road of a set of samples: its centreline, evenly spaced, with half widths */
export function build(S, lap, others = [], survey = null, assumed = ASSUMED_W) {
  // From the start/finish line on, as every stored circuit
  const from = [...lap].sort((a, b) => a.pct - b.pct).map(p => [p.x, p.y])
  const line = smooth(resample(from.filter((p, i) => !i || Math.hypot(p[0] - from[i - 1][0], p[1] - from[i - 1][1]) > 0.3), STEP_M), 2)
  // Where the racing line says the middle should be, for the stretches nobody
  // touched an edge on. World north is -z.
  const c = centreFromRacingLine(line.map(([x, y]) => new THREE.Vector3(x, 0, -y)), ASSUMED_W / 2, 0.95, 1)
  const expected = line.map((p, i) => { const [nx, ny] = normal(line, i); return (c[i].x - p[0]) * nx + (-c[i].z - p[1]) * ny })
  // Laps of another layout count where it runs on this road, in this direction
  const at = projector(line, true)
  const along = (p, q, i) => {
    const a = line[(i - 1 + line.length) % line.length], b = line[(i + 1) % line.length]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.hypot(q.x - p.x, q.y - p.y)
    return m > 0.5 && ((q.x - p.x) * (b[0] - a[0]) + (q.y - p.y) * (b[1] - a[1])) / (l * m) > 0.97
  }
  const shared = others.filter((p, k) => {
    const q = others[k + 1]
    if (!q || q.pass !== p.pass) return false
    const h = at(p.x, p.y)
    return !!h && Math.abs(h.lat) < 9 && along(p, q, h.i)
  })
  // And where a surveyed layout shares the road, its edges are simply known
  const knownLeft = new Float64Array(line.length).fill(NaN), knownRight = new Float64Array(line.length).fill(NaN)
  if (survey) {
    const on = projector(survey, true)
    line.forEach((p, i) => {
      const h = on(p[0], p[1])
      if (!h || Math.abs(h.lat) > survey[h.i][2]) return
      const u = survey[h.i], v = survey[(h.i + 1) % survey.length]
      if (!along({ x: u[0], y: u[1] }, { x: v[0], y: v[1] }, i)) return
      knownLeft[i] = survey[h.i][2] - h.lat; knownRight[i] = -survey[h.i][2] - h.lat
    })
  }
  const e = roadFromLaps(line, shared.length ? S.concat(shared) : S,
    { closed: true, expected, width: assumed, trust: 0, knownLeft, knownRight })
  const mid = line.map((p, i) => {
    const [nx, ny] = normal(line, i), o = (e.left[i] + e.right[i]) / 2
    return [p[0] + nx * o, p[1] + ny * o, (e.left[i] - e.right[i]) / 2]
  })
  // Moved inwards round a hairpin the points can cross over: keep those that go on
  const ahead = mid.filter((p, i) => {
    const a = line[(i - 1 + line.length) % line.length], b = line[(i + 1) % line.length]
    const q = mid[(i + 1) % mid.length]
    return (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) > 0
  })
  const road = smooth(resample(ahead, STORE_M), 1)
  // The kerbs, from stations along the driven line to points of the road
  const onto = projector(road, true), last = road.length - 1
  const place = runs => runs.flatMap(([a, b]) => {
    const s = onto(mid[a][0], mid[a][1])?.i, t = onto(mid[b][0], mid[b][1])?.i
    if (s == null || t == null) return []
    if (s <= t) return t - s < road.length / 2 ? [[s, t]] : []
    return s - t > road.length / 2 ? [[s, last], [0, t]] : []      // over the line
  })
  return { road, e, line, kerbs: { left: place(e.kerbs.left), right: place(e.kerbs.right) } }
}

// ---- how good is a road ---------------------------------------------------------
/** A tyre on a kerb stands at the edge: how far from it is it drawn? */
function kerbMiss(road, S) {
  const at = projector(road, true), miss = []
  let hint = -1, pass = NaN, place = []
  for (const p of S) {
    if (p.pass !== pass) { pass = p.pass; hint = -1 }
    const h = at(p.x, p.y, hint) ?? at(p.x, p.y)
    if (!h) { hint = -1; continue }
    hint = h.i
    const half = road[h.i][2]
    place.push(Math.abs(h.lat) / half)
    if (p.kerbL !== p.kerbR && !p.off) miss.push(Math.min(Math.abs(Math.abs(h.lat) + 0.9 - half), 10))
  }
  const med = a => a.length ? a.sort((x, y) => x - y)[a.length >> 1] : NaN
  return { miss: med(miss), n: miss.length, place: med(place) }
}

// ---- go ---------------------------------------------------------------------------
// Layouts of one venue come from one scan and lie in one frame: 'spa 2024 up',
// 'spa 2024 combined'. A rescan years later does not.
const venueOf = name => (name.match(/^\S+( \d{4})?/) || [name])[0]
const groups = new Map(), venues = new Map()
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.ibt'))) {
  const size = fs.statSync(DIR + f).size
  if (size > MAX_FILE || size < 3e6) continue
  try {
    const o = open(f)
    fs.closeSync(o.fd)
    if (!o.id) continue
    const v = venueOf(o.name)
    venues.set(v, (venues.get(v) ?? new Set()).add(o.id))
    o.venue = v
    if (!groups.has(o.id)) groups.set(o.id, [])
    groups.get(o.id).push(f)
  } catch { /* unreadable file */ }
}
const load = (id, k0 = 0) => {
  const S = []
  let head = null
  groups.get(id).forEach((f, k) => {
    try { const o = open(f); head = o; for (const p of read(o, (k0 + k) * 10000)) S.push(p); fs.closeSync(o.fd) } catch (e) { console.warn(f, e.message) }
  })
  return { S, head }
}
const onDisk = id => { const url = new URL(`${id}.json`, OUT); return fs.existsSync(url) ? JSON.parse(fs.readFileSync(url, 'utf8')) : null }
const isSurvey = t => !!t?.source?.startsWith('Surveyed')
for (const [id, files] of [...groups].sort((a, b) => a[0] - b[0])) {
  if (only.size && !only.has(id)) continue
  const url = new URL(`${id}.json`, OUT)
  const old = onDisk(id)
  if (isSurvey(old) !== check) { if (!check) console.log(`${id}  ${old.displayName}: surveyed, left alone`); continue }
  let { S, head } = load(id)
  if (!S.length) continue
  const la = S[0].lat, lo = S[0].lon, cs = Math.cos(la * Math.PI / 180)
  const place = P => { for (const p of P) { p.x = (p.lon - lo) * EARTH * cs; p.y = (p.lat - la) * EARTH } return P }
  const plane = t => t?.centreline.map(([a, o], i) => [(o - lo) * EARTH * cs, (a - la) * EARTH,
    t.edgeLeft ? (t.edgeLeft[i] + t.edgeRight[i]) / 2 : t.width / 2])
  place(S)
  const oldRoad = plane(old)
  const siblings = check ? [] : [...venues.values()].find(v => v.has(id)).difference(new Set([id]))
  const others = [...siblings].flatMap((s, k) => place(load(s, 1000 * (k + 1)).S))
  const survey = plane([...siblings].map(onDisk).find(isSurvey))
  if (check) {
    // The survey's own laps ran along the edges; a fair test leaves them out
    const at = projector(oldRoad, true), by = new Map()
    for (const p of S) { const h = at(p.x, p.y); if (!h) continue; (by.get(p.pass) ?? by.set(p.pass, []).get(p.pass)).push(h.lat / oldRoad[h.i][2]) }
    const skip = new Set([...by].filter(([, r]) => { r.sort((a, b) => a - b); const q = v => r[Math.floor(r.length * v)]; return q(0.8) - q(0.2) < 0.5 && Math.abs(q(0.5)) > 0.4 }).map(([k]) => k))
    S = S.filter(p => !skip.has(p.pass))
  }
  const laps = cleanLaps(S)
  if (!laps.length) { console.log(`${id}  ${head.display} ${head.config}: no complete clean lap`); continue }
  // The width the TUM database took from aerial photos is worth more than a guess
  const assumed = old?.measuredFrom?.assumedWidth ?? (old?.source?.startsWith('TUM') ? old.width : ASSUMED_W)
  const { road, e, kerbs } = build(S, laps[Math.floor(laps.length / 10)], others, survey, assumed)
  // Nobody touched an edge: iRacing's own map of the circuit is the better shape
  if (!e.touchedL && !e.touchedR && old?.source?.startsWith('iRacing track map')) {
    console.log(`${id}  ${old.displayName}: no kerb touched, iRacing's map kept`)
    continue
  }
  const now = kerbMiss(road, S), before = oldRoad ? kerbMiss(oldRoad, S) : null
  const fmt = k => k ? `kerb miss ${k.miss.toFixed(1)} m, place ${k.place.toFixed(2)}` : 'nothing stored'
  console.log(`${String(id).padStart(4)}  ${(head.display + ' ' + head.config).slice(0, 44).padEnd(45)} ${String(files.length).padStart(3)} files ${String(laps.length).padStart(4)} laps  `
    + `width ${e.width.toFixed(1)}  touched ${e.touchedL}+${e.touchedR} of ${e.left.length}  | before: ${fmt(before)} | now: ${fmt(now)}`)
  if (check) {
    const truth = projector(oldRoad, true), mine = projector(road, true)
    let sum = 0, n = 0
    for (const l of laps) for (const p of l) { const a = truth(p.x, p.y), b = mine(p.x, p.y); if (a && b) { sum += Math.abs(a.lat - b.lat); n++ } }
    console.log(`      off the surveyed middle by ${(sum / n).toFixed(2)} m on average`)
    continue
  }
  const r = (v, d) => Number(v.toFixed(d))
  const half = road.map(p => r(p[2], 2)), sorted = [...half].sort((a, b) => a - b)
  fs.writeFileSync(url, JSON.stringify({
    trackId: id, trackName: old?.trackName ?? head.name, displayName: old?.displayName ?? head.display, config: old?.config ?? head.config,
    source: 'Measured from laps in iRacing: kerb contact per tyre, painted lines and tarmac driven on',
    generated: new Date().toISOString().slice(0, 10),
    width: r(2 * sorted[sorted.length >> 1], 1),
    ...(old?.corners ? { corners: old.corners } : {}),
    ...(old?.pitLane ? { pitLane: old.pitLane, pitWidth: old.pitWidth } : {}),
    centreline: road.map(p => [r(la + p[1] / EARTH, 7), r(lo + p[0] / EARTH / cs, 7)]),
    edgeLeft: half, edgeRight: half,
    kerbs,
    measuredFrom: { files: files.length, laps: laps.length, touchedLeft: e.touchedL, touchedRight: e.touchedR, stations: e.left.length,
      ...(siblings.length || siblings.size ? { sharedWith: [...siblings] } : {}), assumedWidth: assumed },
  }))
}

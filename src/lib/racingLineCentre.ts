/** Where the middle of the road is, guessed from how a lap is driven.
 *
 *  A circuit with no stored geometry has only the lap to go on, and laying the
 *  road around the lap itself puts the car in the middle of it everywhere —
 *  the one thing a replay should not do, since where on the road the car was
 *  is what it is for. But a lap is not driven down the middle: a corner is
 *  taken from the outside edge, clipped at the inside on the apex, and left
 *  back out at the outside. Knowing that, the centre can be put back where it
 *  must have been, and the car shows up at the edges where it really ran.
 *
 *  The guess follows the curvature of the line. Each corner gets three marks —
 *  outside where the bend begins, inside at its tightest, outside where it ends
 *  — as far out as the road allows for a tight corner and hardly at all for a
 *  fast kink, which is taken without using the width. Marks too close together
 *  to both be true, as in a chicane where one corner's exit is the next one's
 *  turn-in on the other side, are merged. Between marks the offset eases from
 *  one to the next. */

import * as THREE from 'three'

/** The knobs of the guess, in metres and 1/m:
 *  kIn/kFull  curvature where a bend starts to count, and where it uses the
 *             whole width
 *  lead/lag   how far before the bend the outside mark sits, and after it
 *  merge      marks closer than this become one
 *  move       how far before a mark the car starts moving across to it
 *  margin     kept clear of the edge, besides the car's own half width
 *  power      how quickly a bend's use of the width grows with its tightness */
export interface RacingLineGuess {
  kIn: number; kFull: number; lead: number; lag: number; merge: number; move: number; margin: number; power: number
}
/** Tuned against five circuits whose centreline is known — Spa surveyed,
 *  Barcelona, Portland and Miami from iRacing's maps, Monza from the TUM
 *  database — by how far from the truth each sample of a lap is shown beside
 *  the middle of the road. Against laying the road around the lap itself, the
 *  guess is closer on all five: Spa 2.79 → 2.08 m, Barcelona 3.63 → 2.67,
 *  Monza 2.47 → 2.10, Portland 3.49 → 3.40, Miami 4.03 → 3.87. Almost every
 *  bend comes out using nearly the whole road — which is how laps are driven. */
export const RACING_LINE_GUESS: RacingLineGuess = { kIn: 1 / 1000, kFull: 1 / 20, lead: 15, lag: -5, merge: 40, move: 550, margin: 1.5, power: 0.2 }

export function centreFromRacingLine(line: THREE.Vector3[], halfWidthM: number, carHalfM: number,
  unitsPerMetre: number, g: RacingLineGuess = RACING_LINE_GUESS): THREE.Vector3[] {
  const n = line.length
  if (n < 20) return line.map(p => p.clone())
  const M = unitsPerMetre
  const s = new Float64Array(n)
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z) / M
  const total = s[n - 1]
  if (total < 200) return line.map(p => p.clone())
  const step = total / (n - 1)
  const closed = Math.hypot(line[0].x - line[n - 1].x, line[0].z - line[n - 1].z) / M < 30
  const lapLen = closed ? total + Math.hypot(line[0].x - line[n - 1].x, line[0].z - line[n - 1].z) / M : total
  const at = (i: number) => closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i))

  // Signed curvature, 1/m, over ±12 m: positive bends towards +perp, where
  // perp = (-tz, 0, tx) as everywhere else in the viewer
  const k = Math.max(1, Math.round(12 / step))
  const raw = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const a = line[at(i - k)], b = line[i], c = line[at(i + k)]
    const abx = b.x - a.x, abz = b.z - a.z, bcx = c.x - b.x, bcz = c.z - b.z
    const la = Math.hypot(abx, abz), lb = Math.hypot(bcx, bcz)
    if (la < 1e-9 || lb < 1e-9) continue
    const turn = Math.asin(Math.max(-1, Math.min(1, (abx * bcz - abz * bcx) / (la * lb))))
    raw[i] = turn / ((la + lb) / 2 / M)
  }
  const w = Math.max(1, Math.round(10 / step))
  const curv = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0, cnt = 0
    for (let j = -w; j <= w; j++) { const q = i + j; if (!closed && (q < 0 || q >= n)) continue; sum += raw[at(q)]; cnt++ }
    curv[i] = sum / cnt
  }

  // Corners: runs of the line bending one way, tighter than a gentle sweep
  const K_IN = g.kIn, K_FULL = g.kFull
  const reach = Math.max(0, halfWidthM - carHalfM - g.margin)
  // A closed lap is read from a point on a straight, so no corner is cut in two
  let start = 0
  if (closed) {
    let least = Infinity
    for (let i = 0; i < n; i++) if (Math.abs(curv[i]) < least) { least = Math.abs(curv[i]); start = i }
  }
  type Mark = { s: number; off: number; weight: number }
  const marks: Mark[] = []
  const sAt = (i: number, offsetCount: number) => {
    // Arc position counted from `start`, unwrapped
    let v = s[i] - s[start]
    if (closed && (v < 0 || (v === 0 && offsetCount > 0))) v += lapLen
    return v
  }
  let run: { from: number; to: number; sign: number; peak: number; peakAt: number } | null = null
  const close = (r: NonNullable<typeof run>) => {
    const sev = Math.min(1, Math.max(0, (r.peak - K_IN) / (K_FULL - K_IN)))
    const amount = reach * Math.pow(sev, g.power)
    if (amount < 0.2) return
    const sFrom = sAt(r.from, 0), sTo = sAt(r.to, 1), sApex = sAt(r.peakAt, 0)
    if (sTo - sFrom < 8) return
    marks.push({ s: sFrom - g.lead, off: -r.sign * amount, weight: sev })
    marks.push({ s: sApex, off: r.sign * amount, weight: sev * 1.5 })
    marks.push({ s: sTo + g.lag, off: -r.sign * amount, weight: sev })
  }
  for (let c = 0; c < n; c++) {
    const i = closed ? (start + c) % n : c
    const kv = curv[i], sign = Math.sign(kv)
    if (Math.abs(kv) > K_IN && (!run || run.sign === sign)) {
      if (!run) run = { from: i, to: i, sign, peak: Math.abs(kv), peakAt: i }
      run.to = i
      if (Math.abs(kv) > run.peak) { run.peak = Math.abs(kv); run.peakAt = i }
    } else {
      if (run) { close(run); run = null }
      if (Math.abs(kv) > K_IN) run = { from: i, to: i, sign, peak: Math.abs(kv), peakAt: i }
    }
  }
  if (run) close(run)
  marks.sort((a, b) => a.s - b.s)

  // Marks too close to both hold — a chicane — become one, weighted by how much
  // each corner asks for
  const MERGE = g.merge
  for (let changed = true; changed;) {
    changed = false
    for (let m = 0; m + 1 < marks.length; m++) {
      const a = marks[m], b = marks[m + 1]
      if (b.s - a.s >= MERGE) continue
      const wsum = a.weight + b.weight || 1
      marks.splice(m, 2, { s: (a.s * a.weight + b.s * b.weight) / wsum, off: (a.off * a.weight + b.off * b.weight) / wsum, weight: Math.max(a.weight, b.weight) })
      changed = true
      break
    }
  }
  if (!marks.length) return line.map(p => p.clone())

  // The offset at a point: eased between the marks either side of it — but on a
  // long straight not the whole way along. A driver leaving one corner stays
  // out on that side and only moves across for the next in the last couple of
  // hundred metres; drifting evenly across a kilometre put the car on the
  // wrong half of the road for most of it.
  const MOVE = g.move
  const ease = (t: number) => t * t * (3 - 2 * t)
  const between = (from: number, to: number, v: number, a: number, b: number) => {
    const moveFrom = Math.max(from, to - MOVE)
    const t = to > moveFrom ? Math.min(1, Math.max(0, (v - moveFrom) / (to - moveFrom))) : 1
    return a + (b - a) * ease(t)
  }
  const offsetAt = (v: number) => {
    if (marks.length === 1) return marks[0].off
    let hi = marks.findIndex(mk => mk.s > v)
    if (closed) {
      const prev = hi <= 0 ? marks[marks.length - 1] : marks[hi - 1]
      const next = hi === -1 ? marks[0] : marks[hi]
      const ps = hi <= 0 && prev.s > v ? prev.s - lapLen : prev.s
      const ns = hi === -1 || next.s < v ? next.s + lapLen : next.s
      return between(ps, ns, v, prev.off, next.off)
    }
    if (hi === -1) return marks[marks.length - 1].off
    if (hi === 0) return marks[0].off
    const a = marks[hi - 1], b = marks[hi]
    return between(a.s, b.s, v, a.off, b.off)
  }

  const out: THREE.Vector3[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const a = line[at(i - 1)], b = line[at(i + 1)]
    let tx = b.x - a.x, tz = b.z - a.z
    const tl = Math.hypot(tx, tz) || 1
    tx /= tl; tz /= tl
    const off = Math.max(-reach, Math.min(reach, offsetAt(sAt(i, 0)))) * M
    // The car is `off` towards +perp of the middle, so the middle is back the other way
    out[i] = new THREE.Vector3(line[i].x + tz * off, line[i].y, line[i].z - tx * off)
  }
  return out
}

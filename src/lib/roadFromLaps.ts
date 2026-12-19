/** Where the edges of the road are, measured from the laps driven on it.
 *
 *  iRacing records for every tyre whether it is rattling over a kerb, and what
 *  the car is standing on. A left tyre on a kerb says where the left edge of the
 *  road is at that spot, to within half a metre; tarmac under a car says the road
 *  reaches at least that far, and grass that it does not. A lap touches both
 *  edges many times over, so between the touches there is little left to guess —
 *  and what is left follows the shape handed in: a stored centreline, or the
 *  guess from the racing line.
 *
 *  Checked against the two circuits surveyed edge by edge, Spa and Oulton Park:
 *  see scripts/build-road.mjs --check. Spa comes out 0.9 m from the surveyed
 *  middle and Oulton 1.2 m, against 2.1 and 1.4 m for the guess from the racing
 *  line alone.
 *
 *  Pure arithmetic in metres on a plane, so the build scripts and the viewer can
 *  share it. Lateral distances are positive to the left of travel. */

export interface RoadSample {
  x: number; y: number
  /** Which lap it belongs to: one lap counts once per place, however slowly driven */
  pass: number
  kerbL: boolean; kerbR: boolean
  /** On grass, gravel or dirt */
  off: boolean
  /** The car's middle is on a painted line */
  paint: boolean
}

export interface RoadEstimate {
  /** Edges at each point of the base line, metres to the left of it */
  left: Float64Array
  right: Float64Array
  /** The road's usual width */
  width: number
  /** Stations where an edge was touched */
  touchedL: number; touchedR: number
  /** The kerbs those touches belong to, as stretches of the line, first and last
   *  station: where there is one for certain, not everywhere there is one */
  kerbs: { left: [number, number][]; right: [number, number][] }
}

export interface RoadOptions {
  closed: boolean
  /** Where the middle is expected, metres left of the base line */
  expected?: ArrayLike<number>
  /** Width to assume where nothing says otherwise */
  width: number
  /** How far the expectation is to be trusted, 0…1: a survey map more than a guess */
  trust: number
  /** Edges known for certain at some points, NaN elsewhere */
  knownLeft?: ArrayLike<number>
  knownRight?: ArrayLike<number>
}

/** Car centre to the outside of its tyres */
const CAR_HALF = 0.9

/** The weights, tuned against the two surveyed circuits — by how far from the
 *  truth a car is drawn beside the middle of the road.
 *    kerbInset  the rattle starts before the outer tyre is at the edge: how far
 *    hug*       laps bunched against one side of their spread run along an edge:
 *               how tight the bunch must be (m), how far past it the edge lies,
 *               and how much that is believed
 *    paint*     the same for a car with its middle on a painted line
 *    prior*     pull towards the expected middle, and its stiffness along the
 *               lap (smooth: bending, slope: drifting)
 *    width*     the same for the width */
export const ROAD_WEIGHTS = {
  kerbInset: 1.0, hugMax: 3.6, hugPast: 0.3, hug: 0.06, paintPast: 0.15, paint: 1.5,
  prior: 0.004, smooth: 15, slope: 0.09, widthPrior: 0.05, widthSmooth: 60, atLeast: 2.5,
}
export type RoadWeights = typeof ROAD_WEIGHTS
const MIN_W = 7, MAX_W = 18

const quantile = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]
}

/** Finds the nearest point of a polyline, near a given place along it where one
 *  is known — a circuit that passes itself closely would otherwise swap over */
export function projector(line: ArrayLike<readonly [number, number]>, closed: boolean) {
  const n = line.length, CELL = 30
  const grid = new Map<number, number[]>()
  const key = (cx: number, cy: number) => cx * 100003 + cy
  for (let i = 0; i < n; i++) {
    const cx = Math.floor(line[i][0] / CELL), cy = Math.floor(line[i][1] / CELL)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const k = key(cx + dx, cy + dy)
      const list = grid.get(k)
      if (list) list.push(i); else grid.set(k, [i])
    }
  }
  return (x: number, y: number, hint = -1): { i: number; lat: number } | null => {
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(y / CELL)))
    if (!list) return null
    let b = -1, bd = Infinity
    for (const i of list) {
      if (hint >= 0) {
        let d = Math.abs(i - hint)
        if (closed) d = Math.min(d, n - d)
        if (d > 25) continue
      }
      const d = (line[i][0] - x) ** 2 + (line[i][1] - y) ** 2
      if (d < bd) { bd = d; b = i }
    }
    if (b < 0) return null
    const a = line[closed ? (b - 1 + n) % n : Math.max(0, b - 1)]
    const c = line[closed ? (b + 1) % n : Math.min(n - 1, b + 1)]
    const tx = c[0] - a[0], ty = c[1] - a[1], l = Math.hypot(tx, ty) || 1
    return { i: b, lat: ((x - line[b][0]) * -ty + (y - line[b][1]) * tx) / l }
  }
}

/** Runs of touched stations, joined over short gaps and a station longer at each
 *  end: a tyre finds a kerb after its start and leaves it before its end. A run
 *  over the start of the line comes in two parts. */
function stretches(w: Float64Array, closed: boolean): [number, number][] {
  const out: [number, number][] = [], n = w.length, GAP = 4
  for (let i = 0; i < n; i++) {
    if (!w[i]) continue
    const last = out[out.length - 1]
    if (last && i - last[1] <= GAP) last[1] = i
    else out.push([i, i])
  }
  return out.filter(([a, b]) => b - a >= 2 || (closed && (a === 0 || b === n - 1)))
    .map(([a, b]) => [Math.max(0, a - 1), Math.min(n - 1, b + 1)])
}

export function roadFromLaps(line: ArrayLike<readonly [number, number]>, samples: ArrayLike<RoadSample>, o: RoadOptions,
  W: RoadWeights = ROAD_WEIGHTS): RoadEstimate {
  const n = line.length
  const wrap = (i: number) => o.closed ? ((i % n) + n) % n : i
  const at = projector(line, o.closed)

  // Per station and pass: how far out the tyres went, and any kerb touched
  type Pass = { l: number; r: number; mid: number; count: number; kl: number[]; kr: number[]; off: number[]; paint: number[] }
  const cells: Map<number, Pass>[] = Array.from({ length: n }, () => new Map())
  let hint = -1, last = NaN
  for (let k = 0; k < samples.length; k++) {
    const p = samples[k]
    if (p.pass !== last) { hint = -1; last = p.pass }
    const h = at(p.x, p.y, hint) ?? at(p.x, p.y)
    if (!h || Math.abs(h.lat) > 25) { hint = -1; continue }
    hint = h.i
    let c = cells[h.i].get(p.pass)
    if (!c) cells[h.i].set(p.pass, c = { l: -Infinity, r: Infinity, mid: 0, count: 0, kl: [], kr: [], off: [], paint: [] })
    c.mid += h.lat; c.count++
    if (p.off) { c.off.push(h.lat); continue }
    if (p.paint) c.paint.push(h.lat)
    if (p.kerbL) c.kl.push(h.lat + CAR_HALF)
    if (p.kerbR) c.kr.push(h.lat - CAR_HALF)
    // A car on a kerb is past the tarmac; only clean road bounds the road
    if (!p.kerbL && !p.kerbR) { c.l = Math.max(c.l, h.lat + CAR_HALF); c.r = Math.min(c.r, h.lat - CAR_HALF) }
  }

  // What each station says, from itself and its neighbours
  const REACH = 1
  const edgeL = new Float64Array(n).fill(NaN), edgeR = new Float64Array(n).fill(NaN)
  const wL = new Float64Array(n), wR = new Float64Array(n)
  const atLeastL = new Float64Array(n).fill(-Infinity), atLeastR = new Float64Array(n).fill(Infinity)
  const atMostL = new Float64Array(n).fill(Infinity), atMostR = new Float64Array(n).fill(-Infinity)
  const hugL = new Float64Array(n), hugR = new Float64Array(n)
  const painted: { at: number; w: number }[][] = Array.from({ length: n }, () => [])
  let touchedL = 0, touchedR = 0
  for (let i = 0; i < n; i++) {
    const mids: number[] = [], ls: number[] = [], rs: number[] = [], kl: number[] = [], kr: number[] = [], off: number[] = [], paint: number[] = []
    for (let d = -REACH; d <= REACH; d++) {
      const j = wrap(i + d)
      if (j < 0 || j >= n) continue
      for (const c of cells[j].values()) {
        mids.push(c.mid / c.count)
        if (c.l > -Infinity) { ls.push(c.l); rs.push(c.r) }
        if (c.kl.length) kl.push(quantile(c.kl, 0.5))
        if (c.kr.length) kr.push(quantile(c.kr, 0.5))
        off.push(...c.off)
        if (c.paint.length) paint.push(quantile(c.paint, 0.5))
      }
    }
    if (!mids.length) continue
    const usual = quantile(mids, 0.5)
    // A car well over the right-hand kerb rattles it with its left tyres: that
    // says nothing about the left edge, and it shows by where the car is
    const left = kl.filter(v => v > usual - 0.6 + CAR_HALF)
    const right = kr.filter(v => v < usual + 0.6 - CAR_HALF)
    if (left.length) { edgeL[i] = quantile(left, 0.5) + W.kerbInset; wL[i] = Math.min(1, left.length / 4 + 0.25); touchedL++ }
    if (right.length) { edgeR[i] = quantile(right, 0.5) - W.kerbInset; wR[i] = Math.min(1, right.length / 4 + 0.25); touchedR++ }
    // The furthest tarmac was driven on, short of the odd excursion
    const spare = ls.length >= 12 ? 0.06 : 0
    if (ls.length) { atLeastL[i] = quantile(ls, 1 - spare - 1e-9); atLeastR[i] = quantile(rs, spare) }
    if (ls.length >= 12) {
      // Laps bunched against one side: that side is where the road ends
      const toL = quantile(mids, 0.97) - usual, toR = usual - quantile(mids, 0.03)
      if (toL < W.hugMax && toL < 0.7 * toR) hugL[i] = W.hug * (1 - toL / W.hugMax)
      if (toR < W.hugMax && toR < 0.7 * toL) hugR[i] = W.hug * (1 - toR / W.hugMax)
    }
    for (const v of paint) painted[i].push({ at: v, w: Math.min(1, 4 / paint.length) })
    for (const v of off) {
      if (v > usual + 1.5) atMostL[i] = Math.min(atMostL[i], v)
      else if (v < usual - 1.5) atMostR[i] = Math.max(atMostR[i], v)
    }
  }

  // The usual width, from the places touched on both sides, or close by
  const widths: number[] = []
  let both = 0
  for (let i = 0; i < n; i++) {
    if (!wL[i]) continue
    const had = widths.length
    for (let d = -3; d <= 3; d++) {
      const j = wrap(i + d)
      if (j >= 0 && j < n && wR[j]) { const w = edgeL[i] - edgeR[j]; if (w > MIN_W && w < MAX_W) widths.push(w) }
    }
    if (widths.length > had) both++
  }
  const spans: number[] = []
  for (let i = 0; i < n; i++) if (atLeastL[i] > -Infinity) spans.push(atLeastL[i] - atLeastR[i])
  // Never narrower than what was driven across on one place in five
  const driven = spans.length ? quantile(spans, 0.8) : 0
  // A handful of places are one chicane, which says little about the rest
  const FEW = 12
  let width = widths.length ? (quantile(widths, 0.5) * both + o.width * FEW) / (both + FEW) : o.width
  width = Math.max(MIN_W, Math.min(MAX_W, Math.max(width, Math.min(driven, o.width + 2))))

  // Middle and width along the lap: as close as possible to what was touched,
  // never inside what was driven, and otherwise the expected shape. Solved as
  // weighted least squares, the one-sided limits switched on where violated.
  const expected = Float64Array.from({ length: n }, (_, i) => o.expected ? o.expected[i] : 0)
  const x = new Float64Array(2 * n)                  // middle 0…n, half width n…2n
  for (let i = 0; i < n; i++) { x[i] = expected[i]; x[n + i] = width / 2 }
  const PRIOR_C = W.prior * (1 + 5 * o.trust), SMOOTH_C = W.smooth * (1 + 10 * o.trust), SLOPE_C = W.slope * (1 + 4 * o.trust)
  const PRIOR_W = W.widthPrior, SMOOTH_W = W.widthSmooth
  const rows: { i: number; j: number; a: number; b: number; w: number; t: number }[] = []
  const solve = () => {
    const rhs = new Float64Array(2 * n)
    const apply = (v: Float64Array, out: Float64Array) => {
      out.fill(0)
      for (let i = 0; i < n; i++) { out[i] += PRIOR_C * v[i]; out[n + i] += PRIOR_W * v[n + i] }
      const last = o.closed ? n : n - 1
      for (let i = 0; i < last; i++) {
        const j = (i + 1) % n
        const dw = SMOOTH_W * (v[n + j] - v[n + i]); out[n + j] += dw; out[n + i] -= dw
        const dc = SLOPE_C * (v[j] - v[i]); out[j] += dc; out[i] -= dc
      }
      for (let i = o.closed ? 0 : 1; i < (o.closed ? n : n - 1); i++) {
        const p = (i - 1 + n) % n, q = (i + 1) % n
        const d = SMOOTH_C * (v[p] - 2 * v[i] + v[q]); out[p] += d; out[i] -= 2 * d; out[q] += d
      }
      for (const r of rows) {
        const e = r.w * (r.a * v[r.i] + r.b * v[r.j]); out[r.i] += e * r.a; out[r.j] += e * r.b
      }
    }
    // Right-hand side: the priors pull at the expected shape
    const prior = new Float64Array(2 * n)
    for (let i = 0; i < n; i++) { prior[i] = expected[i]; prior[n + i] = width / 2 }
    const keep = rows.splice(0)
    apply(prior, rhs)
    rows.push(...keep)
    for (const r of rows) { rhs[r.i] += r.w * r.a * r.t; rhs[r.j] += r.w * r.b * r.t }
    // Conjugate gradients with a diagonal preconditioner
    const diag = new Float64Array(2 * n)
    for (let i = 0; i < n; i++) { diag[i] = PRIOR_C + 2 * SLOPE_C + 6 * SMOOTH_C; diag[n + i] = PRIOR_W + 2 * SMOOTH_W }
    for (const r of rows) { diag[r.i] += r.w * r.a * r.a; diag[r.j] += r.w * r.b * r.b }
    const g = new Float64Array(2 * n), z = new Float64Array(2 * n), d = new Float64Array(2 * n), ad = new Float64Array(2 * n)
    apply(x, g)
    let rz = 0
    for (let i = 0; i < 2 * n; i++) { g[i] = rhs[i] - g[i]; z[i] = g[i] / diag[i]; d[i] = z[i]; rz += g[i] * z[i] }
    const stop = rz * 1e-9 + 1e-12
    for (let it = 0; it < 900 && rz > stop; it++) {
      apply(d, ad)
      let dad = 0
      for (let i = 0; i < 2 * n; i++) dad += d[i] * ad[i]
      const al = rz / (dad || 1e-12)
      let next = 0
      for (let i = 0; i < 2 * n; i++) { x[i] += al * d[i]; g[i] -= al * ad[i]; z[i] = g[i] / diag[i]; next += g[i] * z[i] }
      const be = next / rz; rz = next
      for (let i = 0; i < 2 * n; i++) d[i] = z[i] + be * d[i]
    }
  }
  for (let round = 0; round < 8; round++) {
    rows.length = 0
    for (let i = 0; i < n; i++) {
      const L = x[i] + x[n + i], R = x[i] - x[n + i]
      // A touch far from where the rest puts the edge is a tyre on something
      // else — a sausage behind the kerb, the pit exit — and counts for less
      const soft = (e: number) => round < 2 ? 1 : 1 / (1 + (e / 1.2) ** 2)
      if (o.knownLeft && Number.isFinite(o.knownLeft[i])) rows.push({ i, j: n + i, a: 1, b: 1, w: 20, t: o.knownLeft[i] })
      if (o.knownRight && Number.isFinite(o.knownRight[i])) rows.push({ i, j: n + i, a: 1, b: -1, w: 20, t: o.knownRight[i] })
      if (wL[i]) rows.push({ i, j: n + i, a: 1, b: 1, w: 3 * wL[i] * soft(L - edgeL[i]), t: edgeL[i] })
      if (wR[i]) rows.push({ i, j: n + i, a: 1, b: -1, w: 3 * wR[i] * soft(R - edgeR[i]), t: edgeR[i] })
      if (hugL[i]) rows.push({ i, j: n + i, a: 1, b: 1, w: hugL[i], t: atLeastL[i] + W.hugPast })
      if (hugR[i]) rows.push({ i, j: n + i, a: 1, b: -1, w: hugR[i], t: atLeastR[i] - W.hugPast })
      if (round === 0) continue
      // A painted line under the car is the nearer edge, if an edge is near
      for (const p of painted[i]) {
        const left = L - p.at < p.at - R
        const t = left ? p.at + W.paintPast : p.at - W.paintPast
        if (Math.abs(t - (left ? L : R)) < 2.5) rows.push({ i, j: n + i, a: 1, b: left ? 1 : -1, w: W.paint * p.w, t })
      }
      const tight = (e: number) => W.atLeast / (1 + (e / 2.5) ** 2)
      if (L < atLeastL[i]) rows.push({ i, j: n + i, a: 1, b: 1, w: tight(atLeastL[i] - L), t: atLeastL[i] })
      if (R > atLeastR[i]) rows.push({ i, j: n + i, a: 1, b: -1, w: tight(R - atLeastR[i]), t: atLeastR[i] })
      if (L > atMostL[i]) rows.push({ i, j: n + i, a: 1, b: 1, w: 0.5, t: atMostL[i] })
      if (R < atMostR[i]) rows.push({ i, j: n + i, a: 1, b: -1, w: 0.5, t: atMostR[i] })
    }
    solve()
  }

  const left = new Float64Array(n), right = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const half = Math.max(MIN_W / 2, Math.min(MAX_W / 2, x[n + i]))
    left[i] = x[i] + half; right[i] = x[i] - half
  }
  return { left, right, width, touchedL, touchedR, kerbs: { left: stretches(wL, o.closed), right: stretches(wR, o.closed) } }
}

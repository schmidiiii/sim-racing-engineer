import type { CornerDef } from '@/lib/trackCorners'

// Where the corners of a lap are: read off the circuit's stored track map, or
// found in the lap's own GPS trace where there is none.

export interface Corner {
  dist: number      // 0–1 lap distance
  minSpeed: number  // km/h
  sampleIdx: number // index in speed sample array
  /** Number and name together, "T2 · Griffins Bend". Absent, like the other two,
   *  when the corners were found in the telemetry rather than read off a track map. */
  label?: string
  /** The circuit's own number for it, empty where it only has a name */
  turn?: string
  name?: string
}

// Match GPS corner database entries against the lap trace.
// Finds the lap_dist_pct closest to each corner's real-world coordinates.
export function matchDatabaseCorners(
  dbCorners: CornerDef[],
  lat: number[], lon: number[], gpsDistPct: number[],
  speedKmh: number[], speedDistPct: number[]
): Corner[] {
  const found = dbCorners.map(c => {
    // Find GPS sample closest to the corner's real coordinates — on the right
    // stretch of the lap, as a circuit may pass the same place twice
    const near = (i: number) => {
      if (c.pct == null) return true
      const d = Math.abs(gpsDistPct[i] - c.pct)
      return Math.min(d, 1 - d) < 0.04
    }
    const some = lat.some((_, i) => near(i))
    let bestIdx = 0, bestDist = Infinity
    for (let i = 0; i < lat.length; i++) {
      if (some && !near(i)) continue
      const dlat = lat[i] - c.lat, dlon = lon[i] - c.lon
      const d = dlat * dlat + dlon * dlon
      if (d < bestDist) { bestDist = d; bestIdx = i }
    }
    return {
      dist: gpsDistPct[bestIdx] ?? 0,
      minSpeed: 0,
      sampleIdx: bestIdx,
      label: [c.turn && `T${c.turn}`, c.name].filter(Boolean).join(' · '),
      turn: c.turn,
      name: c.name,
    }
  }).sort((a, b) => a.dist - b.dist)
  // Minimum speed within ±6% of that position, and no nearer to the next corner
  found.forEach((c, k) => {
    const from = Math.max(c.dist - 0.06, k ? (found[k - 1].dist + c.dist) / 2 : 0)
    const to = Math.min(c.dist + 0.06, k < found.length - 1 ? (c.dist + found[k + 1].dist) / 2 : 1)
    let minSpeed = Infinity
    for (let i = 0; i < speedDistPct.length; i++) {
      if (speedDistPct[i] >= from && speedDistPct[i] <= to && speedKmh[i] < minSpeed) minSpeed = speedKmh[i]
    }
    c.minSpeed = minSpeed === Infinity ? 0 : minSpeed
  })
  return found
}

// GPS curvature-based corner detection.
// Measures the geometric turning angle at each point using neighbours ±ARM lap-distance away,
// then finds curvature peaks and selects the N most prominent well-spaced ones.
// This gives correct physical corner locations independent of car speed.
export function detectCornersFromGPS(
  lat: number[], lon: number[], gpsDistPct: number[],
  speedKmh: number[], speedDistPct: number[],
  targetCount: number | null
): Corner[] {
  // Fall back to speed-based when no GPS data
  if (lat.length < 50) {
    return detectCornersFromSpeed(speedKmh, speedDistPct, 0.008, 0.97)
  }

  const n = lat.length
  // ARM: look ±2.5% of lap away = ~50 m on a 2 km track
  const ARM = 0.025
  // Average latitude for lon→distance scaling
  const avgLatRad = (lat.reduce((a, b) => a + b, 0) / n) * (Math.PI / 180)
  const lonScale = Math.cos(avgLatRad)

  const curvatures = new Float32Array(n)

  for (let i = 0; i < n; i++) {
    const d = gpsDistPct[i]

    // Find neighbour ~ARM behind in lap distance
    let iBehind = -1
    for (let j = i - 1; j >= 0; j--) {
      if (d - gpsDistPct[j] >= ARM) { iBehind = j; break }
    }

    // Find neighbour ~ARM ahead in lap distance
    let iAhead = -1
    for (let j = i + 1; j < n; j++) {
      if (gpsDistPct[j] - d >= ARM) { iAhead = j; break }
    }

    if (iBehind < 0 || iAhead < 0) continue

    // Vectors in a locally-flat coordinate frame
    const v1x = lat[i] - lat[iBehind]
    const v1y = (lon[i] - lon[iBehind]) * lonScale
    const v2x = lat[iAhead] - lat[i]
    const v2y = (lon[iAhead] - lon[i]) * lonScale

    const cross = Math.abs(v1x * v2y - v1y * v2x)
    const dot   = v1x * v2x + v1y * v2y
    curvatures[i] = Math.atan2(cross, dot)   // 0 = straight, π/2 = 90° turn
  }

  // Smooth with a 20-sample box filter
  const SMOOTH = 20
  const smoothed = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const s = Math.max(0, i - SMOOTH), e = Math.min(n - 1, i + SMOOTH)
    let sum = 0
    for (let j = s; j <= e; j++) sum += curvatures[j]
    smoothed[i] = sum / (e - s + 1)
  }

  // Minimum separation between selected corners
  const MIN_SEP = targetCount ? Math.max(0.03, 0.7 / targetCount) : 0.04

  // Collect local maxima above a noise floor
  const peaks: { dist: number; curv: number; idx: number }[] = []
  for (let i = 1; i < n - 1; i++) {
    if (smoothed[i] > smoothed[i - 1] && smoothed[i] > smoothed[i + 1] && smoothed[i] > 0.002)
      peaks.push({ dist: gpsDistPct[i], curv: smoothed[i], idx: i })
  }

  // Merge peaks that are closer than MIN_SEP (keep sharpest)
  const merged: typeof peaks = []
  for (const p of peaks.sort((a, b) => a.dist - b.dist)) {
    const existing = merged.find(m => Math.abs(m.dist - p.dist) < MIN_SEP)
    if (existing) { if (p.curv > existing.curv) { existing.dist = p.dist; existing.curv = p.curv; existing.idx = p.idx } }
    else merged.push({ ...p })
  }

  // Greedy spread-aware selection: pick sharpest corners spread across the full lap
  let selected = merged
  if (targetCount && merged.length > targetCount) {
    const pool = [...merged].sort((a, b) => b.curv - a.curv)
    selected = []
    for (const p of pool) {
      if (selected.length >= targetCount) break
      if (!selected.some(s => Math.abs(s.dist - p.dist) < MIN_SEP)) selected.push(p)
    }
    // Fill any remaining slots (greedy was too strict)
    for (const p of pool) {
      if (selected.length >= targetCount) break
      if (!selected.includes(p)) selected.push(p)
    }
  }

  // Map peaks to Corner: find actual minimum speed near each corner apex
  return selected.sort((a, b) => a.dist - b.dist).map(p => {
    let minSpeed = Infinity, bestIdx = p.idx
    for (let i = 0; i < speedDistPct.length; i++) {
      if (Math.abs(speedDistPct[i] - p.dist) < 0.04 && speedKmh[i] < minSpeed) {
        minSpeed = speedKmh[i]; bestIdx = i
      }
    }
    return { dist: p.dist, minSpeed: minSpeed === Infinity ? 0 : minSpeed, sampleIdx: bestIdx }
  })
}

// Speed-based corner detection — local minima below threshold, merged within MIN_SEP.
function detectCornersFromSpeed(speedKmh: number[], lapDist: number[], minSep = 0.02, threshPct = 0.91): Corner[] {
  if (speedKmh.length < 10) return []
  const maxSpeed = Math.max(...speedKmh)
  const threshold = maxSpeed * threshPct
  const MIN_SEP = minSep
  const WINDOW = 5
  const smooth = speedKmh.map((_, i) => {
    const start = Math.max(0, i - WINDOW), end = Math.min(speedKmh.length - 1, i + WINDOW)
    let sum = 0
    for (let j = start; j <= end; j++) sum += speedKmh[j]
    return sum / (end - start + 1)
  })
  const candidates: Corner[] = []
  for (let i = 1; i < smooth.length - 1; i++) {
    if (smooth[i] < threshold && smooth[i] <= smooth[i - 1] && smooth[i] <= smooth[i + 1])
      candidates.push({ dist: lapDist[i] ?? 0, minSpeed: smooth[i], sampleIdx: i })
  }
  const corners: Corner[] = []
  for (const c of candidates) {
    const idx = corners.findIndex(e => Math.abs(e.dist - c.dist) < MIN_SEP)
    if (idx >= 0) { if (c.minSpeed < corners[idx].minSpeed) corners[idx] = c }
    else corners.push(c)
  }
  return corners.sort((a, b) => a.dist - b.dist)
}

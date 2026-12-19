import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useSessionStore, parseLapKey, type Session } from '@/store/session'
import { useReplayStore } from '@/store/replay'
import { getCornersForTrack, getTrackCornerCount } from '@/lib/trackCorners'
import { detectCornersFromGPS, matchDatabaseCorners, type Corner } from '@/lib/cornerDetection'

// What the stage and pit wall layouts show of the selected laps: the traces
// over distance, the running difference, and what each corner cost.

interface ChannelData { samples: number[]; timestamps: number[]; lap_dist_pct: number[] }

export interface LapData {
  key: string
  lapNumber: number
  colorIndex: number
  lapTime: number
  /** Seconds from the start of the lap, and the share of the lap driven */
  t: number[]
  pct: number[]
  speed: number[]      // m/s
  throttle: number[]   // 0–1
  brake: number[]      // 0–1
  gear: number[]
  steering: number[]   // degrees
  abs: number[]
  lat: number[]
  lon: number[]
}
export type Series = 'speed' | 'throttle' | 'brake' | 'gear' | 'steering'

export interface TrackCorner {
  /** "T5", "T11b" — empty where the circuit has a name for it and no number */
  id: string
  name: string | null
  pct: number
  /** The stretch of lap that counts as this corner, half way to its neighbours */
  from: number
  to: number
}
export interface CornerLoss extends TrackCorner {
  /** Seconds the looked-at lap loses here against the reference */
  loss: number
  /** Slowest speed in the corner, m/s */
  minRef: number
  minLap: number
}

export interface LapAnalysis {
  loading: boolean
  laps: LapData[]
  /** The fastest of the selected laps, which the others are measured against */
  ref: LapData | null
  /** The lap compared with it */
  cmp: LapData | null
  /** The lap the read-outs and the camera are on */
  focus: LapData | null
  deltas: Map<string, Float64Array>
  corners: TrackCorner[]
  losses: CornerLoss[]
  /** Metres */
  trackLength: number
}

// ── Reading a lap ────────────────────────────────────────────────────────────

/** Index of the last entry not above `v` in an ascending list */
export function floorIndex(xs: number[], v: number) {
  let lo = 0, hi = xs.length - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= v) lo = m; else hi = m }
  return lo
}
export function interp(xs: number[], ys: number[], x: number) {
  const n = xs.length
  if (!n) return 0
  if (x <= xs[0]) return ys[0]
  if (x >= xs[n - 1]) return ys[n - 1]
  const i = floorIndex(xs, x), span = xs[i + 1] - xs[i]
  return span > 0 ? ys[i] + (ys[i + 1] - ys[i]) * ((x - xs[i]) / span) : ys[i]
}
export const timeAt = (lap: LapData, pct: number) => interp(lap.pct, lap.t, pct)
export const pctAt = (lap: LapData, t: number) => interp(lap.t, lap.pct, t)
/** Gears are steps: between third and fourth there is no 3.5 */
export function valueAt(lap: LapData, s: Series, pct: number) {
  const ys = lap[s]
  if (!ys.length) return 0
  if (s === 'gear') return ys[Math.min(ys.length - 1, pct >= lap.pct[lap.pct.length - 1] ? ys.length - 1 : floorIndex(lap.pct, pct))]
  return interp(lap.pct, ys, pct)
}

const CHANNELS = ['Speed', 'Throttle', 'Brake', 'Gear', 'SteeringWheelAngle', 'BrakeABSactive', 'Lat', 'Lon'] as const
/** Enough for a trace as wide as any screen; a Nordschleife lap has 26 000 */
const MAX_SAMPLES = 6000

type RawLap = Omit<LapData, 'colorIndex'>
const cache = new Map<string, Promise<RawLap | null>>()

/** Every how many samples one is read, the same for all channels of a lap */
const strideOf = (lap: { start_sample: number; end_sample: number }) =>
  Math.max(1, Math.ceil((lap.end_sample - lap.start_sample) / MAX_SAMPLES))

async function fetchLap(session: Session, key: string): Promise<RawLap | null> {
  const { sessionId, lapNumber } = parseLapKey(key)
  const lap = session.laps.find(l => l.lap_number === lapNumber)
  if (!lap) return null
  const avail = new Set(session.available_channels.map(c => c.name))
  const stride = strideOf(lap)
  const got = await Promise.all(CHANNELS.map(channel => avail.has(channel)
    ? invoke<ChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel, stride })
        .then(r => r[0] ?? null).catch(() => null)
    : Promise.resolve(null)))
  const [speed, throttle, brake, gear, steering, abs, lat, lon] = got
  if (!speed?.samples.length || !speed.lap_dist_pct?.length) return null

  // Only ever forwards: the first samples can still read 0.999 from the lap
  // before and the last ones 0.001 of the next
  const n = speed.samples.length
  const pct = speed.lap_dist_pct.slice()
  let high = 0
  for (let i = 0; i < n; i++) {
    if (i < n / 4 && pct[i] > 0.9) pct[i] = 0
    else if (i > n * 3 / 4 && pct[i] < 0.1) pct[i] = 1
    high = pct[i] = Math.max(high, Math.min(1, pct[i]))
  }
  const t = speed.timestamps.map(v => v - speed.timestamps[0])
  // The last sample sits just short of the line. Put it on the line at the
  // official time, so the difference at the end is the difference in lap time.
  if (pct[n - 1] > 0.99 && Math.abs(lap.lap_time - t[n - 1]) < 0.25 && lap.lap_time > (t[n - 2] ?? 0)) {
    pct[n - 1] = 1
    t[n - 1] = lap.lap_time
  }
  const of = (d: ChannelData | null) => d?.samples.length === n ? d.samples : []
  return {
    key, lapNumber, lapTime: lap.lap_time, t, pct,
    speed: speed.samples,
    throttle: of(throttle), brake: of(brake), gear: of(gear),
    steering: of(steering).map(v => v * 180 / Math.PI),
    abs: of(abs), lat: of(lat), lon: of(lon),
  }
}

function cachedLap(session: Session, key: string) {
  let p = cache.get(key)
  if (!p) {
    p = fetchLap(session, key)
    cache.set(key, p)
    p.then(v => { if (!v) cache.delete(key) }, () => cache.delete(key))
    if (cache.size > 24) cache.delete(cache.keys().next().value!)
  }
  return p
}

// ── Difference and corners ───────────────────────────────────────────────────

export const GRID = 1200

/** Seconds behind the reference at evenly spaced points round the lap */
function deltaOver(ref: LapData, lap: LapData) {
  const d = new Float64Array(GRID + 1)
  for (let i = 0; i <= GRID; i++) d[i] = timeAt(lap, i / GRID) - timeAt(ref, i / GRID)
  return d
}
export function deltaAt(d: Float64Array | undefined, pct: number) {
  if (!d) return 0
  const x = Math.max(0, Math.min(1, pct)) * GRID, i = Math.min(GRID - 1, Math.floor(x))
  return d[i] + (d[i + 1] - d[i]) * (x - i)
}

async function findCorners(session: Session, lap: LapData): Promise<TrackCorner[]> {
  if (lap.lat.length < 50) return []
  const kmh = lap.speed.map(v => v * 3.6)
  const known = getCornersForTrack(session.track_id)
  let found: Corner[]
  if (known) found = matchDatabaseCorners(known, lap.lat, lap.lon, lap.pct, kmh, lap.pct)
  else {
    // Finding them looks at every sample, so that the count and the numbers are
    // the ones the corner speed page arrives at
    const { sessionId, lapNumber } = parseLapKey(lap.key)
    const [sp, la, lo] = await Promise.all(['Speed', 'Lat', 'Lon'].map(channel =>
      invoke<ChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel }).then(r => r[0])))
    found = detectCornersFromGPS(la.samples, lo.samples, la.lap_dist_pct, sp.samples.map(v => v * 3.6),
      sp.lap_dist_pct, getTrackCornerCount(session.track))
  }
  return found.map((c, i) => ({
    id: c.turn === '' ? '' : `T${c.turn ?? i + 1}`,
    name: c.name ?? null,
    pct: c.dist,
    from: i ? (found[i - 1].dist + c.dist) / 2 : 0,
    to: i < found.length - 1 ? (c.dist + found[i + 1].dist) / 2 : 1,
  }))
}

/** The slowest speed in a stretch of the lap, m/s */
export function slowest(lap: LapData, from: number, to: number) {
  let min = Infinity
  for (let i = floorIndex(lap.pct, from); i < lap.pct.length && lap.pct[i] <= to; i++)
    if (lap.speed[i] < min) min = lap.speed[i]
  return isFinite(min) ? min : 0
}

function lengthOf(lap: LapData | null) {
  if (!lap?.lat.length) return 0
  const R = 6371000, rad = Math.PI / 180, k = Math.cos(lap.lat[0] * rad)
  let m = 0
  for (let i = 1; i < lap.lat.length; i++)
    m += Math.hypot((lap.lat[i] - lap.lat[i - 1]) * rad, (lap.lon[i] - lap.lon[i - 1]) * rad * k) * R
  return m
}

/** Other channels of the laps on show, sample for sample beside their `pct`.
 *  Keyed by lap, then by channel; what a lap does not have is left out. */
export function useLapChannels(laps: LapData[], channels: string[]) {
  const sessions = useSessionStore(s => s.sessions)
  const [state, setState] = useState<{ key: string; data: Map<string, Record<string, number[]>> }>({ key: '', data: new Map() })
  const key = `${channels.join(',')}|${laps.map(l => l.key).join(',')}`
  useEffect(() => {
    let off = false
    Promise.all(laps.map(async lap => {
      const { sessionId, lapNumber } = parseLapKey(lap.key)
      const session = sessions.find(s => s.id === sessionId), info = session?.laps.find(l => l.lap_number === lapNumber)
      const out: Record<string, number[]> = {}
      if (!session || !info) return [lap.key, out] as const
      const avail = new Set(session.available_channels.map(c => c.name))
      await Promise.all(channels.filter(c => avail.has(c)).map(async channel => {
        const got = await invoke<ChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel, stride: strideOf(info) }).catch(() => [])
        if (got[0]?.samples.length === lap.pct.length) out[channel] = got[0].samples
      }))
      return [lap.key, out] as const
    })).then(all => { if (!off) setState({ key, data: new Map(all) }) })
    return () => { off = true }
  }, [key])
  return { data: state.data, ready: state.key === key }
}

// ── The hook ─────────────────────────────────────────────────────────────────

export function useLapAnalysis(): LapAnalysis {
  const sessions = useSessionStore(s => s.sessions)
  const keys = useSessionStore(s => s.selectedLapKeys)
  const focusKey = useReplayStore(s => s.focusKey)
  const [laps, setLaps] = useState<LapData[]>([])
  const [loading, setLoading] = useState(false)
  const [corners, setCorners] = useState<TrackCorner[]>([])

  useEffect(() => {
    let off = false
    if (!keys.length) { setLaps([]); setLoading(false); return }
    setLoading(true)
    Promise.all(keys.map(async (key, colorIndex) => {
      const session = sessions.find(s => s.id === parseLapKey(key).sessionId)
      const lap = session ? await cachedLap(session, key).catch(() => null) : null
      return lap && { ...lap, colorIndex }
    })).then(got => {
      if (off) return
      setLaps(got.filter((l): l is LapData => !!l))
      setLoading(false)
    })
    return () => { off = true }
  }, [keys.join(','), sessions.length])

  const ref = useMemo(() => laps.length
    ? laps.reduce((a, b) => b.lapTime < a.lapTime ? b : a) : null, [laps])
  const picked = laps.find(l => l.key === focusKey) ?? null
  const cmp = (picked && picked !== ref ? picked : laps.find(l => l !== ref)) ?? null
  const focus = picked ?? cmp ?? ref

  const deltas = useMemo(() => new Map(
    ref ? laps.filter(l => l !== ref).map(l => [l.key, deltaOver(ref, l)]) : []), [laps, ref])

  useEffect(() => {
    let off = false
    const session = ref && sessions.find(s => s.id === parseLapKey(ref.key).sessionId)
    if (!ref || !session) { setCorners([]); return }
    findCorners(session, ref).catch(() => []).then(c => { if (!off) setCorners(c) })
    return () => { off = true }
  }, [ref?.key])

  const losses = useMemo(() => {
    const d = cmp && deltas.get(cmp.key)
    if (!ref || !cmp || !d) return []
    return corners.map(c => ({
      ...c,
      loss: deltaAt(d, c.to) - deltaAt(d, c.from),
      minRef: slowest(ref, c.from, c.to),
      minLap: slowest(cmp, c.from, c.to),
    }))
  }, [corners, deltas, ref, cmp])

  const trackLength = useMemo(() => lengthOf(ref), [ref])

  return { loading, laps, ref, cmp, focus, deltas, corners, losses, trackLength }
}

/** The corner a point of the lap belongs to */
export const cornerAt = <T extends TrackCorner>(corners: T[], pct: number): T | null =>
  corners.find(c => pct >= c.from && pct < c.to) ?? corners[corners.length - 1] ?? null

// ── Sector times ─────────────────────────────────────────────────────────────

export interface LapSummary {
  lap_number: number
  lap_time: number
  is_valid: boolean
  out_lap: boolean
  in_lap: boolean
  sectors: number[]
}
const isPace = (m: LapSummary) => m.is_valid && m.lap_time > 10 && !m.out_lap && !m.in_lap

export interface SessionSectors { byLap: Map<number, number[]>; best: number[]; ideal: number }

/** Sector times of the sessions on show, with the best of each sector and the
 *  lap they would add up to */
export function useSectors(ids: string[]): Map<string, SessionSectors> {
  const [data, setData] = useState<Map<string, SessionSectors>>(new Map())
  useEffect(() => {
    let off = false
    for (const id of ids) {
      if (data.has(id)) continue
      invoke<LapSummary[]>('get_lap_summaries', { sessionId: id }).then(rows => {
        if (off) return
        const pace = rows.filter(isPace)
        const n = Math.max(0, ...pace.map(r => r.sectors.length))
        const best = Array.from({ length: n }, (_, i) => {
          const v = pace.map(r => r.sectors[i]).filter(x => x > 0)
          return v.length ? Math.min(...v) : 0
        })
        setData(m => new Map(m).set(id, {
          byLap: new Map(rows.map(r => [r.lap_number, r.sectors])), best,
          ideal: best.length && best.every(x => x > 0) ? best.reduce((a, b) => a + b, 0) : 0,
        }))
      }).catch(() => { /* the table then goes without sectors */ })
    }
    return () => { off = true }
  }, [ids.join(',')])
  return data
}

// ── Writing numbers ──────────────────────────────────────────────────────────

export const fmtLap = (s: number, digits = 3) => {
  if (!(s > 0)) return '–'
  const k = 10 ** digits, v = Math.round(s * k) / k, m = Math.floor(v / 60)
  return `${m}:${(v - m * 60).toFixed(digits).padStart(digits + 3, '0')}`
}
export const fmtClock = (s: number) => {
  const c = Math.round(Math.max(0, s) * 100)
  return `${Math.floor(c / 6000)}:${((c % 6000) / 100).toFixed(2).padStart(5, '0')}`
}
export const fmtSigned = (d: number, digits = 2) => {
  const v = Math.abs(d).toFixed(digits)
  return Number(v) === 0 ? v : (d < 0 ? '−' : '+') + v
}

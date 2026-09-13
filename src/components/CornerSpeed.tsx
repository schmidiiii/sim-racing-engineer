import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import { speedFromKph, speedUnit, type UnitSystem } from '@/lib/units'
import { useSessionStore, parseLapKey, getLapColor } from '@/store/session'
import { useT } from '@/lib/i18n'
import { getCornersForTrack, getTrackCornerCount, type CornerDef } from '@/lib/trackCorners'
import { placeMapLabels } from '@/lib/mapLabels'

interface LapChannelData {
  lap_number: number
  channel: string
  samples: number[]
  lap_dist_pct: number[]
}

interface Corner {
  dist: number      // 0–1 lap distance
  minSpeed: number  // km/h
  sampleIdx: number // index in speed sample array
  /** What the circuit calls it — "8", or "Griffins Bend". Absent when the
   *  corners were found in the telemetry rather than read off a track map. */
  label?: string
  /** The circuit's own number for it, where it has one */
  turn?: number
}

interface LapCorners {
  lapKey: string
  lapNumber: number
  colorIndex: number
  corners: Corner[]
  lat: number[]
  lon: number[]
  lapDistPct: number[]    // lap_dist_pct from Speed channel
  gpsDistPct: number[]    // lap_dist_pct from Lat channel (same timing as lat/lon)
}

// Match GPS corner database entries against the lap trace.
// Finds the lap_dist_pct closest to each corner's real-world coordinates.
function matchDatabaseCorners(
  dbCorners: CornerDef[],
  lat: number[], lon: number[], gpsDistPct: number[],
  speedKmh: number[], speedDistPct: number[]
): Corner[] {
  return dbCorners.map(c => {
    // Find GPS sample closest to the corner's real coordinates
    let bestIdx = 0, bestDist = Infinity
    for (let i = 0; i < lat.length; i++) {
      const dlat = lat[i] - c.lat, dlon = lon[i] - c.lon
      const d = dlat * dlat + dlon * dlon
      if (d < bestDist) { bestDist = d; bestIdx = i }
    }
    const dist = gpsDistPct[bestIdx] ?? 0

    // Minimum speed within ±6% of that position
    let minSpeed = Infinity
    for (let i = 0; i < speedDistPct.length; i++) {
      if (Math.abs(speedDistPct[i] - dist) < 0.06 && speedKmh[i] < minSpeed)
        minSpeed = speedKmh[i]
    }
    return {
      dist,
      minSpeed: minSpeed === Infinity ? 0 : minSpeed,
      sampleIdx: bestIdx,
      label: c.name ? `T${c.turn} · ${c.name}` : `T${c.turn}`,
      turn: c.turn,
    }
  }).sort((a, b) => a.dist - b.dist)
}

// GPS curvature-based corner detection.
// Measures the geometric turning angle at each point using neighbours ±ARM lap-distance away,
// then finds curvature peaks and selects the N most prominent well-spaced ones.
// This gives correct physical corner locations independent of car speed.
function detectCornersFromGPS(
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

// Match corners across laps by proximity
function buildChartData(
  allLaps: LapCorners[],
  units: UnitSystem,
): { label: string; dist: number; [key: string]: number | string }[] {
  if (allLaps.length === 0) return []

  // Use the lap with most corners as reference
  const ref = allLaps.reduce((a, b) => a.corners.length >= b.corners.length ? a : b)

  return ref.corners.map((refCorner, idx) => {
    const row: { label: string; dist: number; [key: string]: number | string } = {
      // The circuit's own name for it where the track map gave one, otherwise
      // counted through as before
      label: refCorner.label ?? `T${idx + 1}`,
      dist: refCorner.dist,
    }
    for (const lap of allLaps) {
      const match = lap.corners.find(c => Math.abs(c.dist - refCorner.dist) < 0.08)
      if (match) row[lap.lapKey] = Math.round(speedFromKph(match.minSpeed, units))
    }
    return row
  })
}

function computeTransform(lats: number[], lons: number[], width: number, height: number) {
  const minLat = Math.min(...lats), maxLat = Math.max(...lats)
  const minLon = Math.min(...lons), maxLon = Math.max(...lons)
  const latRange = maxLat - minLat || 1, lonRange = maxLon - minLon || 1
  // A degree of longitude is only cos(lat) as long as one of latitude, so without
  // this the track comes out stretched east-west and corners land in the wrong spot
  const lonScale = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180)
  const lonSpan = lonRange * lonScale
  // A margin all round so the labels of corners on the outside have room
  const margin = Math.max(24, Math.min(width, height) * 0.07)
  const scale = Math.min((width - 2 * margin) / lonSpan, (height - 2 * margin) / latRange)
  const ox = (width - lonSpan * scale) / 2, oy = (height - latRange * scale) / 2
  return { minLat, minLon, scale, lonScale, ox, oy, height }
}

function project(lat: number, lon: number, tf: ReturnType<typeof computeTransform>) {
  return { x: (lon - tf.minLon) * tf.scale * tf.lonScale + tf.ox, y: tf.height - (lat - tf.minLat) * tf.scale - tf.oy }
}

// Find GPS position for a given lap_dist_pct value
function gpsAtDist(dist: number, lapDistPct: number[], lat: number[], lon: number[]) {
  if (lat.length === 0) return null
  let best = 0, bestDiff = Infinity
  for (let i = 0; i < lapDistPct.length; i++) {
    const d = Math.abs(lapDistPct[i] - dist)
    if (d < bestDiff) { bestDiff = d; best = i }
  }
  if (best >= lat.length) return null
  return { lat: lat[best], lon: lon[best] }
}

const LABEL_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif'
let measureCtx: CanvasRenderingContext2D | null = null
/** How wide a piece of text is drawn, so a label's box fits the label */
function textWidth(text: string, font: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * 7
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

const CustomTooltip = ({ active, payload, label }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string }) => {
  const { units } = useSessionStore()
  if (!active || !payload?.length) return null
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold text-foreground mb-1">{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ color: p.color }} className="font-mono">{p.name}: {p.value} {speedUnit(units)}</p>
      ))}
    </div>
  )
}

const STEP = 8

export default function CornerSpeed() {
  const t = useT()
  const { sessions, selectedLapKeys, units } = useSessionStore()
  const [lapCorners, setLapCorners] = useState<LapCorners[]>([])
  const [loading, setLoading] = useState(false)
  // The map is laid out in the pixels it is drawn at, so its text stays one size
  // however large the map is — a bigger map is room between the labels
  const [mapEl, setMapEl] = useState<HTMLDivElement | null>(null)
  const [mapSize, setMapSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    if (!mapEl) return
    const ro = new ResizeObserver(([e]) => setMapSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }))
    ro.observe(mapEl)
    return () => ro.disconnect()
  }, [mapEl])

  useEffect(() => {
    if (selectedLapKeys.length === 0 || sessions.length === 0) { setLapCorners([]); return }
    setLoading(true)

    const fetchAll = async () => {
      const results: LapCorners[] = []

      for (let ci = 0; ci < selectedLapKeys.length; ci++) {
        const key = selectedLapKeys[ci]
        const { sessionId, lapNumber } = parseLapKey(key)
        const sess = sessions.find(s => s.id === sessionId)
        if (!sess) continue
        const available = new Set(sess.available_channels.map(c => c.name))
        if (!available.has('Speed')) continue

        try {
          const wantGps = available.has('Lat') && available.has('Lon')
          const channels = ['Speed', ...(wantGps ? ['Lat', 'Lon'] : [])]
          const fetched = await Promise.all(
            channels.map(ch => invoke<LapChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel: ch }))
          )
          const byChannel: Record<string, LapChannelData> = {}
          channels.forEach((ch, i) => { if (fetched[i][0]) byChannel[ch] = fetched[i][0] })

          const speedData = byChannel['Speed']
          if (!speedData) continue

          const speedKmh = speedData.samples.map(v => v * 3.6)
          const latData = byChannel['Lat']
          const lonData = byChannel['Lon']
          const lat = latData?.samples ?? []
          const lon = lonData?.samples ?? []
          const gpsDistPct = latData?.lap_dist_pct ?? speedData.lap_dist_pct
          const trackName = sess.track ?? ''

          // Priority 1: the circuit's own corners, from its stored track map,
          // matched to the lap by where they are on the ground
          const dbCorners: CornerDef[] | null = lat.length > 10 ? getCornersForTrack(sess.track_id) : null
          // Priority 2: curvature with known count; Priority 3: pure curvature
          const targetCount = dbCorners ? null : getTrackCornerCount(trackName)
          const corners = dbCorners
            ? matchDatabaseCorners(dbCorners, lat, lon, gpsDistPct, speedKmh, speedData.lap_dist_pct)
            : detectCornersFromGPS(lat, lon, gpsDistPct, speedKmh, speedData.lap_dist_pct, targetCount)

          results.push({
            lapKey: key,
            lapNumber,
            colorIndex: ci,
            corners,
            lat,
            lon,
            lapDistPct: speedData.lap_dist_pct,
            gpsDistPct,
          })
        } catch { continue }
      }

      setLapCorners(results)
      setLoading(false)
    }

    fetchAll()
  }, [selectedLapKeys.join(','), sessions.length])

  if (loading) return (
    <div className="flex-1 flex items-center justify-center">
      <p className="text-sm text-muted-foreground">{t('loadingCorners')}</p>
    </div>
  )

  if (lapCorners.length === 0) return (
    <div className="flex-1 flex items-center justify-center">
      <p className="text-sm text-muted-foreground">{t('noCornerData')}</p>
    </div>
  )

  const chartData = buildChartData(lapCorners, units)
  const allSpeeds = lapCorners.flatMap(l => l.corners.map(c => speedFromKph(c.minSpeed, units)))
  const yMin = Math.max(0, Math.floor((Math.min(...allSpeeds) - 20) / 10) * 10)
  const yMax = Math.ceil((Math.max(...allSpeeds) + 10) / 10) * 10

  // Reference lap for track map (most corners, prefer one with GPS)
  const ref = lapCorners.reduce((a, b) => a.corners.length >= b.corners.length ? a : b)
  const gpsLap = lapCorners.find(l => l.lat.length > 10) ?? null
  const mapW = mapSize.w || 480, mapH = mapSize.h || 360

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-background">

      {/* Bar chart card */}
      <div className="bg-card rounded-xl border border-border shadow-sm p-4">
        <h3 className="text-sm font-semibold text-foreground mb-1">{t('cornerSpeedTitle')} ({speedUnit(units)})</h3>
        <div className="flex items-center gap-4 mb-4">
          {lapCorners.map(ld => (
            <span key={ld.lapKey} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: getLapColor(ld.colorIndex) }} />
              L{ld.lapNumber}
            </span>
          ))}
        </div>

        <div style={{ height: Math.max(240, chartData.length * 14 + 60) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 4, right: 12, left: 0, bottom: 4 }} barCategoryGap="20%">
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                domain={[yMin, yMax]}
                tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
                axisLine={false}
                tickLine={false}
                width={38}
                tickFormatter={v => `${v}`}
              />
              <Tooltip content={<CustomTooltip />} cursor={{ fill: 'hsl(var(--secondary))' }} />
              {lapCorners.map(ld => (
                <Bar key={ld.lapKey} dataKey={ld.lapKey} name={`L${ld.lapNumber}`} fill={getLapColor(ld.colorIndex)} radius={[3, 3, 0, 0]} maxBarSize={32}>
                  {chartData.map((_, i) => (
                    <Cell key={i} fill={getLapColor(ld.colorIndex)} fillOpacity={0.85} />
                  ))}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Track map + detail table */}
      <div className={`grid gap-4 ${gpsLap ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'}`}>

        {/* Track map with turn markers */}
        {gpsLap && (
          <div className="bg-card rounded-xl border border-border shadow-sm p-4 min-w-0 flex flex-col">
            <h3 className="text-sm font-semibold text-foreground mb-2">Track Map</h3>
            {/* As tall as the corner table beside it and no taller: the map fills the
                space the table makes rather than pushing the page into a scroll */}
            <div className="relative flex-1 min-h-[360px]">
              <div ref={setMapEl} className="absolute inset-0 overflow-hidden">
                <CornerMap lap={gpsLap} refLap={ref} width={mapW} height={mapH} />
              </div>
            </div>
            {!ref.corners.some(c => c.turn != null) && (
              <p className="text-xs text-muted-foreground/70 mt-2 leading-snug">{t('cornersApproximate')}</p>
            )}
          </div>
        )}

        {/* Per-corner detail table */}
        <div className="bg-card rounded-xl border border-border shadow-sm p-4 min-w-0">
          <h3 className="text-sm font-semibold text-foreground mb-3">Corner Detail</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left text-muted-foreground font-medium pb-1.5 pr-4">Corner</th>
                  <th className="text-left text-muted-foreground font-medium pb-1.5 pr-4">Pos.</th>
                  {lapCorners.map(ld => (
                    <th key={ld.lapKey} className="text-right pb-1.5 pr-3 font-semibold" style={{ color: getLapColor(ld.colorIndex) }}>
                      L{ld.lapNumber}
                    </th>
                  ))}
                  {lapCorners.length >= 2 && (
                    <th className="text-right pb-1.5 text-muted-foreground font-medium">Δ {speedUnit(units)}</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {chartData.map((row, i) => {
                  const speeds = lapCorners.map(ld => row[ld.lapKey] as number | undefined)
                  const validSpeeds = speeds.filter((s): s is number => s !== undefined)
                  const delta = validSpeeds.length >= 2 ? validSpeeds[0] - validSpeeds[1] : null

                  return (
                    <tr key={i} className="border-b border-border/40 last:border-0">
                      <td className="py-1.5 pr-4 font-mono text-muted-foreground">{row.label}</td>
                      <td className="py-1.5 pr-4 font-mono text-muted-foreground">{((row.dist as number) * 100).toFixed(1)}%</td>
                      {lapCorners.map(ld => (
                        <td key={ld.lapKey} className="py-1.5 pr-3 text-right font-mono tabular-nums"
                          style={{ color: getLapColor(ld.colorIndex) }}>
                          {row[ld.lapKey] !== undefined ? `${row[ld.lapKey]} ${speedUnit(units)}` : '–'}
                        </td>
                      ))}
                      {lapCorners.length >= 2 && delta !== null && (
                        <td className={`py-1.5 text-right font-mono tabular-nums ${delta > 1 ? 'text-emerald-400' : delta < -1 ? 'text-red-400' : 'text-muted-foreground'}`}>
                          {delta > 0 ? '+' : ''}{delta.toFixed(0)}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <p className="text-[10px] text-muted-foreground/40 mt-2">
              Δ {speedUnit(units)}: positive = faster through corner · negative = slower
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

const NUM_FONT = `700 12px ${LABEL_FONT}`
const NAME_FONT = `400 11px ${LABEL_FONT}`
const NAME_GAP = 5

function CornerMap({ lap, refLap, width, height }: { lap: LapCorners; refLap: LapCorners; width: number; height: number }) {
  const layout = useMemo(() => {
    const tf = computeTransform(lap.lat, lap.lon, width, height)
    const track = Array.from({ length: Math.floor((lap.lat.length - 1) / STEP) + 1 }, (_, k) =>
      project(lap.lat[k * STEP], lap.lon[k * STEP], tf))
    const marks = refLap.corners.flatMap((corner, idx) => {
      const gps = gpsAtDist(corner.dist, refLap.lapDistPct, lap.lat, lap.lon)
      if (!gps) return []
      // "T1 · La Source" in the table: the name is what follows the dot
      const name = corner.label?.includes(' · ') ? corner.label.split(' · ').slice(1).join(' · ') : undefined
      const text = `T${corner.turn ?? idx + 1}`
      const numW = textWidth(text, NUM_FONT)
      const w = numW + (name ? NAME_GAP + textWidth(name, NAME_FONT) : 0) + 6
      return [{ dot: project(gps.lat, gps.lon, tf), text, name, size: { w, h: 17 } }]
    })
    const boxes = placeMapLabels(marks.map(m => m.dot), track, marks.map(m => m.size), width, height)
    return { track, marks, boxes }
  }, [lap, refLap, width, height])

  const { track, marks, boxes } = layout
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block" style={{ fontFamily: LABEL_FONT }}>
      <polyline points={track.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
        fill="none" stroke="rgba(150,150,150,0.4)" strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
      {/* A thin line to a label that had to sit further out, from its dot to the label's nearest edge */}
      {marks.map((m, i) => {
        const b = boxes[i]
        if (b.reach <= 12) return null
        const x = Math.max(b.x, Math.min(b.x + b.w, m.dot.x)), y = Math.max(b.y, Math.min(b.y + b.h, m.dot.y))
        return <line key={`l${i}`} x1={m.dot.x} y1={m.dot.y} x2={x} y2={y}
          stroke="hsl(var(--muted-foreground))" strokeOpacity={0.55} strokeWidth={1} />
      })}
      {marks.map((m, i) => (
        <circle key={`d${i}`} cx={m.dot.x} cy={m.dot.y} r={4} fill="hsl(var(--primary))" />
      ))}
      {marks.map((m, i) => (
        <text key={`t${i}`} x={boxes[i].x + 3} y={boxes[i].y + 13}
          fontSize={12} fontWeight={700} fill="hsl(var(--foreground))"
          stroke="hsl(var(--card))" strokeWidth={3.5} strokeLinejoin="round" paintOrder="stroke">
          {m.text}
          {m.name && <tspan dx={NAME_GAP} fontSize={11} fontWeight={400} fill="hsl(var(--muted-foreground))">{m.name}</tspan>}
        </text>
      ))}
    </svg>
  )
}

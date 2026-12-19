import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getLapColor, parseLapKey, useSessionStore } from '@/store/session'
import { onPlayhead } from '@/store/replay'
import { MAP_MODES, useMapStore, type MapMode } from '@/store/layout'
import { GEAR_COLORS } from '@/components/TrackMap'
import { useT, type TKey } from '@/lib/i18n'
import { speedFromMps, speedUnit } from '@/lib/units'
import { deltaAt, interp, pctAt, timeAt, valueAt, type LapAnalysis } from '@/lib/lapAnalysis'
import { gearText, inkOf, seekTo } from '@/layouts/LaneChart'
import { Icon } from '@/layouts/parts'

/** Places round the lap the gap is looked at, and points drawn for each */
const POINTS = 400, FINE = 4
const CLOSEST = 32
/** How far the map goes in when it is told to follow the car from the whole circuit */
const FOLLOW_AT = 4
/** Gaps this short between two stretches of a kind are closed, and stretches
 *  shorter than that left out, so that the line does not fall into dashes */
const SHORT = 3
type XY = [number, number]
const path = (pts: XY[]) => 'M' + pts.map(p => `${p[0].toFixed(4)} ${p[1].toFixed(4)}`).join('L')

/** A lap ends a little beside where it began. Bends both ends together over the
 *  last and the first few points; false where the road is no circuit. */
function close(pts: XY[]) {
  const n = pts.length - 1, reach = Math.round(n * 0.02)
  const gx = pts[n][0] - pts[0][0], gy = pts[n][1] - pts[0][1]
  let length = 0
  for (let i = 1; i <= n; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  if (Math.hypot(gx, gy) > length * 0.02) return false
  for (let i = 0; i < reach; i++) {
    const f = (1 - i / reach) / 2
    pts[i] = [pts[i][0] + gx * f, pts[i][1] + gy * f]
    pts[n - i] = [pts[n - i][0] - gx * f, pts[n - i][1] - gy * f]
  }
  return true
}

const MODE_NAMES: Record<MapMode, TKey> = {
  delta: 'tabDelta', laps: 'mapLines', speed: 'laneSpeed', throttle: 'laneThrottle', brake: 'laneBrake', gear: 'laneGear',
}
// Six names side by side need this much room
const columns = (width: number) => width < 250 ? 3 : 6
const KEY = 22
/** What the choice of colours above the map and their key below it take of its height */
export const modesHeight = (width: number) => (columns(width) === 3 ? 58 : 27) + KEY

/** Steps a channel is coloured in */
const STEPS = 12
const mix = (share: number, to: string, from: string) => `color-mix(in oklab, ${to} ${Math.round(share * 100)}%, ${from})`
const colourOf = {
  speed: (s: number) => s * 2 < STEPS ? mix(s * 2 / STEPS, 'var(--x-mid)', 'var(--x-slow)') : mix(s * 2 / STEPS - 1, 'var(--x-fast)', 'var(--x-mid)'),
  throttle: (s: number) => mix(s / STEPS, 'var(--x-good)', 'var(--x-road)'),
  brake: (s: number) => mix(s / STEPS, 'var(--x-brake)', 'var(--x-road)'),
  gear: (g: number) => GEAR_COLORS[Math.max(0, g)] ?? '#a16207',
}

/** How far the map is zoomed in, and where its corner then lies */
interface View { k: number; x: number; y: number }
const WHOLE: View = { k: 1, x: 0, y: 0 }

/** The circuit, coloured by where the compared lap loses time and where it
 *  gains, or by what else is picked above it. Click a spot to go there; the wheel zooms and dragging moves it. With
 *  the lock on, a zoomed-in map keeps the car in its middle. */
export default function TrackGlyph({ a, width, height: outer, stroke = 4.5 }: {
  a: LapAnalysis; width: number; height: number; stroke?: number
}) {
  const t = useT()
  const { ref, cmp, focus, deltas, laps } = a
  const dots = useRef<(SVGCircleElement | null)[]>([])
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [wanted, setView] = useState(WHOLE)
  const { follow: locked, setFollow, mode: picked, setMode } = useMapStore()
  const units = useSessionStore(s => s.units)
  // In a small window the map needs the room of the key more than the key does
  const keyed = outer >= 150
  const height = Math.max(0, outer - modesHeight(width) + (keyed ? 0 : KEY))
  // One lap alone has nothing to gain or lose against
  const mode = picked === 'delta' && !cmp ? 'speed' : picked
  // Dragging lets go of the car until the whole circuit is shown again; only
  // the button changes what the next zoom starts with
  const [loose, setLoose] = useState(false)
  const follow = locked && !loose
  const map = useRef<SVGGElement>(null)

  // The whole circuit fills the box. Zoomed in, every spot of it can be brought
  // to the middle, but not beyond, also when the box has changed its size.
  const within = (v: View): View => {
    const k = Math.max(1, Math.min(CLOSEST, v.k)), spare = Math.min(1, k - 1) / 2
    const hold = (at: number, size: number) => Math.min(size * spare, Math.max(size * (1 - k - spare), at))
    return { k, x: hold(v.x, width), y: hold(v.y, height) }
  }
  const view = within(wanted)
  /** Where the map lies right now: while it follows the car, every frame moves it */
  const live = useRef(view)
  /** Zooms by a factor; what is under the given place stays there, or the car */
  const zoom = (by: number, px = width / 2, py = height / 2) => setView(old => {
    const v = within(old), k = Math.max(1, Math.min(CLOSEST, v.k * by)), f = k / v.k
    if (follow) return { ...v, k }
    return within({ k, x: px - (px - v.x) * f, y: py - (py - v.y) * f })
  })
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  // Another recording may be another circuit
  const session = ref && parseLapKey(ref.key).sessionId
  useEffect(() => setView(WHOLE), [session])
  useEffect(() => { if (view.k === 1) setLoose(false) }, [view.k])

  // React's own wheel handler cannot keep the page from scrolling
  useEffect(() => {
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = box.getBoundingClientRect()
      zoomRef.current(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0016)), e.clientX - r.left, e.clientY - r.top)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [box])

  const geo = useMemo(() => {
    if (!ref || ref.lat.length < 50 || width < 40) return null
    // A degree of longitude is only cos(lat) as long as one of latitude
    const k = Math.cos(ref.lat[0] * Math.PI / 180), n = POINTS * FINE
    const raw = Array.from({ length: n + 1 }, (_, i): XY =>
      [interp(ref.pct, ref.lon, i / n) * k, -interp(ref.pct, ref.lat, i / n)])
    const xs = raw.map(p => p[0]), ys = raw.map(p => p[1])
    const x0 = Math.min(...xs), y0 = Math.min(...ys), dx = Math.max(...xs) - x0, dy = Math.max(...ys) - y0, pad = 14
    const s = Math.min((width - 2 * pad) / (dx || 1), (height - 2 * pad) / (dy || 1))
    const put = (x: number, y: number): XY => [(x - x0) * s + (width - dx * s) / 2, (y - y0) * s + (height - dy * s) / 2]
    const pts = raw.map(p => put(p[0], p[1]))
    const closed = close(pts)
    // The buttons go to the corner with the least track in it
    const corner = ([['right', 'bottom'], ['left', 'bottom'], ['right', 'top'], ['left', 'top']] as const).map(([h, v]) => ({
      h, v, n: pts.filter(p => (h === 'right' ? width - p[0] : p[0]) < 110 && (v === 'bottom' ? height - p[1] : p[1]) < 48).length,
    })).reduce((a, b) => b.n < a.n ? b : a)
    return { pts, road: path(pts) + (closed ? 'Z' : ''), corner, at: (lat: number, lon: number) => put(lon * k, -lat) }
  }, [ref, width, height])

  // Stretches where the gap is clearly growing or shrinking. What counts as
  // clearly is measured against the lap itself, so that two close laps still
  // show where they differ.
  const pieces = useMemo(() => {
    const d = cmp && deltas.get(cmp.key)
    if (!geo || !d || mode !== 'delta') return []
    const slope = Array.from({ length: POINTS }, (_, i) => deltaAt(d, (i + 4) / POINTS) - deltaAt(d, (i - 3) / POINTS))
    const strong = slope.map(Math.abs).sort((x, y) => x - y)[Math.floor(POINTS * 0.9)] * 0.4
    const kind = slope.map(v => strong < 1e-4 || Math.abs(v) < strong ? 0 : Math.sign(v))
    const out: { loses: boolean; d: string }[] = []
    for (let i = 0, j; i < POINTS; i = j) {
      for (j = i + 1; j < POINTS && kind[j] === kind[i];) j++
      if (!kind[i] && i && j < POINTS && j - i <= SHORT && kind[i - 1] === kind[j]) kind.fill(kind[j], i, j)
    }
    for (let i = 0, j; i < POINTS; i = j) {
      for (j = i + 1; j < POINTS && kind[j] === kind[i];) j++
      if (kind[i] && j - i >= SHORT) out.push({ loses: kind[i] > 0, d: path(geo.pts.slice(i * FINE, j * FINE + 1)) })
    }
    return out
  }, [geo, cmp, deltas, mode])

  // One channel of the lap being looked at, in steps of colour
  const channel = useMemo(() => {
    if (!geo || !focus || mode === 'delta' || mode === 'laps' || !focus[mode].length) return null
    const n = POINTS * FINE, ys = focus[mode]
    const lo = mode === 'speed' ? ys.reduce((x, y) => Math.min(x, y)) : 0
    const hi = mode === 'speed' ? ys.reduce((x, y) => Math.max(x, y)) : 1
    let gear = 0
    const step = Array.from({ length: n }, (_, i) => {
      const v = valueAt(focus, mode, (i + 0.5) / n)
      // Between two gears the box reads neutral
      if (mode === 'gear') return gear = Math.round(v) || gear
      const s = (v - lo) / (hi - lo || 1) * STEPS
      return mode === 'speed' ? Math.round(s) : Math.ceil(s - 0.25)
    })
    const runs = new Map<number, string>()
    for (let i = 0, j; i < n; i = j) {
      for (j = i + 1; j < n && step[j] === step[i];) j++
      // One point further, so that nothing of the road shows between two colours
      runs.set(step[i], (runs.get(step[i]) ?? '') + path(geo.pts.slice(i, Math.min(n, j + 1) + 1)))
    }
    if (mode !== 'gear' && mode !== 'speed') runs.delete(0)
    return { mode, lo, hi, runs: [...runs].sort((x, y) => x[0] - y[0]) }
  }, [geo, focus, mode])

  const shown = useMemo(() => laps.filter(l => l.lat.length), [laps])
  const driven = useMemo(() => !geo || mode !== 'laps' ? [] : shown.map(l => ({
    key: l.key, colour: getLapColor(l.colorIndex),
    d: path(Array.from({ length: POINTS * FINE + 1 }, (_, i) =>
      geo.at(interp(l.pct, l.lat, i / (POINTS * FINE)), interp(l.pct, l.lon, i / (POINTS * FINE))))),
  })), [geo, shown, mode])

  const lead = Math.max(0, shown.findIndex(l => l === focus))
  // Before the browser paints, so that a zoom never shows in two steps
  useLayoutEffect(() => onPlayhead(time => {
    if (!geo) return
    const cars = shown.map(lap => {
      const p = pctAt(lap, time)
      return geo.at(interp(lap.pct, lap.lat, p), interp(lap.pct, lap.lon, p))
    })
    const car = follow && cars[lead], { k } = view
    const v = live.current = car ? within({ k, x: width / 2 - car[0] * k, y: height / 2 - car[1] * k }) : view
    map.current?.setAttribute('transform', `translate(${v.x.toFixed(2)} ${v.y.toFixed(2)}) scale(${k.toFixed(4)})`)
    cars.forEach(([x, y], i) =>
      dots.current[i]?.setAttribute('transform', `translate(${(x * k + v.x).toFixed(1)} ${(y * k + v.y).toFixed(1)})`))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [geo, shown, lead, follow, width, height, view.k, view.x, view.y])

  const lock = () => {
    // Let go, the map stays where it has got to
    if (follow) setView(live.current)
    else if (view.k === 1) setView({ ...WHOLE, k: FOLLOW_AT })
    setLoose(false)
    setFollow(!follow)
  }

  // Dragging moves the map and takes it off the car, a click without moving goes
  // to that place
  const drag = useRef<{ x: number; y: number; from: View; moved: boolean } | null>(null)
  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button) return
    drag.current = { x: e.clientX, y: e.clientY, from: live.current, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) {
      d.moved = true
      d.from = live.current
      if (follow && view.k > 1) setLoose(true)
    }
    setView(within({ k: d.from.k, x: d.from.x + dx, y: d.from.y + dy }))
  }
  const up = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current
    drag.current = null
    if (!d || d.moved || !focus || !geo) return
    const r = e.currentTarget.getBoundingClientRect()
    const v = live.current
    const x = (e.clientX - r.left - v.x) / v.k, y = (e.clientY - r.top - v.y) / v.k
    let best = 0, near = Infinity
    geo.pts.forEach((p, i) => {
      const q = Math.hypot(p[0] - x, p[1] - y)
      if (q < near) { near = q; best = i }
    })
    if (near * v.k < 30) seekTo(timeAt(focus, best / (geo.pts.length - 1)))
  }

  if (!geo) return <div className="x-empty" style={{ width, height: outer }}>{a.loading ? '' : t('needGps')}</div>

  // Closer up the road is drawn wider, though less than the map has grown. The
  // cars then fit on it and leave both of its edges to be seen.
  const wide = Math.min(Math.max(10, stroke), stroke * view.k ** 0.4)
  const line = { fill: 'none', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' } as const
  const speed = (v: number) => Math.round(speedFromMps(v, units))
  return <div style={{ width }}>
    <div className="x-map-modes" style={{ gridTemplateColumns: `repeat(${columns(width)}, auto)` }} role="group" aria-label={t('mapColours')}>
      {MAP_MODES.map(m => (
        <button key={m} aria-pressed={m === mode} title={t(MODE_NAMES[m])} onClick={() => setMode(m)}
          disabled={m === 'delta' ? !cmp : m !== 'laps' && !focus?.[m].length}>{t(MODE_NAMES[m])}</button>
      ))}
    </div>
    <div ref={setBox} className="x-map" style={{ width, height }} data-zoomed={view.k > 1 || undefined}>
      <svg width={width} height={height} role="img" aria-label={t(mode === 'delta' ? 'mapGainLoss' : MODE_NAMES[mode])} data-testid="map"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null }}>
        <g ref={map}>
          <path d={geo.road} {...line} stroke="var(--x-road)" strokeWidth={wide * 2} />
          {channel?.runs.map(([s, d]) => <path key={s} d={d} {...line} strokeWidth={wide * 1.3} stroke={colourOf[channel.mode](s)} />)}
          {driven.map(l => <path key={l.key} d={l.d} {...line} strokeWidth={Math.max(1.6, wide * 0.3)} stroke={l.colour} />)}
          {cmp && ref && pieces.map((p, i) => (
            <path key={i} d={p.d} {...line} strokeWidth={wide} strokeLinecap="round" stroke={getLapColor((p.loses ? cmp : ref).colorIndex)} />
          ))}
        </g>
        {shown.map((l, i) => (
          <circle key={l.key} ref={el => { dots.current[i] = el }} r={l === focus ? Math.max(stroke + 2.5, wide * 0.85) : Math.max(3.5, stroke + 0.5, wide * 0.65)}
            fill={getLapColor(l.colorIndex)} stroke="var(--x-card)" strokeWidth={Math.min(2.5, stroke * 0.8)} />
        ))}
      </svg>
      <div className="x-map-zoom" style={{ [geo.corner.h]: 8, [geo.corner.v]: 8 }} role="group" aria-label={t('zoom')}>
        <button onClick={lock} aria-pressed={follow} aria-label={t('mapFollow')} title={t('mapFollow')} data-testid="map-follow"><Icon name={follow ? 'lock' : 'unlock'} size={15} width={2} /></button>
        {view.k > 1 && <button onClick={() => setView(WHOLE)} aria-label={t('resetZoom')} title={t('resetZoom')}><Icon name="reset" size={14} width={2} /></button>}
        <button onClick={() => zoom(1 / 1.6)} disabled={view.k <= 1} aria-label={t('zoomOut')} title={t('zoomOut')}>−</button>
        <button onClick={() => zoom(1.6)} disabled={view.k >= CLOSEST} aria-label={t('zoomIn')} title={t('zoomIn')}>+</button>
      </div>
    </div>
    {keyed && <div className="x-map-scale" data-testid="map-scale">
      {!channel && <>
        {mode === 'delta' && t('mapLoses')}
        {(mode === 'delta' ? [ref, cmp] : shown).map(l => l && <span key={l.key}><i className="is-lap" style={{ background: getLapColor(l.colorIndex) }} />{t('lapShort')} {l.lapNumber}</span>)}
      </>}
      {channel && focus && <>
        {shown.length > 1 && <span style={{ color: inkOf(focus.colorIndex) }}>{t('lapShort')} {focus.lapNumber}</span>}
        {channel.mode === 'gear'
          ? <span className="flex gap-[3px]">{channel.runs.map(([g]) => <b key={g} style={{ borderColor: colourOf.gear(g) }}><span>{gearText(g)}</span></b>)}</span>
          : <>
            {channel.mode === 'speed' ? speed(channel.lo) : 0}
            <i style={{ background: `linear-gradient(to right in oklab, ${[0, STEPS / 2, STEPS].map(colourOf[channel.mode]).join(', ')})` }} />
            {channel.mode === 'speed' ? `${speed(channel.hi)} ${speedUnit(units)}` : '100 %'}
          </>}
      </>}
    </div>}
  </div>
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getLapColor, useSessionStore } from '@/store/session'
import { useReplayStore, movePlayhead, onPlayhead, playhead } from '@/store/replay'
import { useT, type TKey } from '@/lib/i18n'
import { speedFromMps, speedUnit, type UnitSystem } from '@/lib/units'
import { isTyping } from '@/layouts/parts'
import {
  deltaAt, fmtSigned, interp, pctAt, timeAt, valueAt, type LapAnalysis, type LapData, type Series,
} from '@/lib/lapAnalysis'

/** A lane for a channel the analysis does not carry itself */
export interface OwnLane {
  label: string
  unit: string
  of: (lap: LapData) => number[] | undefined
  range: [number, number]
  digits: number
  /** Scaled around zero, which then gets a line */
  signed?: boolean
}
export interface Lane { id: 'delta' | Series | (string & {}); height: number; own?: OwnLane }
type Built = 'delta' | Series

const LABEL: Record<Built, TKey> = {
  delta: 'tabDelta', speed: 'laneSpeed', throttle: 'laneThrottle', brake: 'laneBrake', gear: 'laneGear', steering: 'laneSteering',
}
const unitOf = (id: Built, u: UnitSystem) =>
  id === 'delta' ? 's' : id === 'speed' ? speedUnit(u) : id === 'throttle' || id === 'brake' ? '%' : id === 'steering' ? '°' : ''

export const gearText = (g: number) => g < 0 ? 'R' : g === 0 ? 'N' : String(Math.round(g))

const read = (lap: LapData, id: Series, pct: number, u: UnitSystem) => {
  if (!lap[id].length) return '–'
  const v = valueAt(lap, id, pct)
  if (id === 'gear') return gearText(v)
  // `|| 0` so that a steering angle of -0.3 does not read "-0"
  return String(Math.round(id === 'speed' ? speedFromMps(v, u) : id === 'steering' ? v : v * 100) || 0)
}

const ownAt = (lap: LapData, own: OwnLane, pct: number) => {
  const ys = own.of(lap)
  return ys?.length ? interp(lap.pct, ys, pct) : null
}

/** A lap's colour, pulled towards the ink so that it can be read as text */
export const inkOf = (colorIndex: number) =>
  `color-mix(in srgb, ${getLapColor(colorIndex)} var(--x-mix), var(--x-ink))`

/** Room a lane's values need beside the playhead before they go to its other side */
const TAG_ROOM = 150

/** Puts the replay — or, without one, the crosshair — at a moment of the lap */
export function seekTo(t: number) {
  const api = useReplayStore.getState().api
  if (api) api.seek(t)
  else useSessionStore.getState().setCrosshairTime(t)
  movePlayhead(t)
}

export type Domain = [number, number]
/** The whole lap. Compared by identity, so set this one, not a copy. */
export const FULL: Domain = [0, 1]
const PAD = 6

/** Traces of the selected laps over distance, stacked under one playhead.
 *  Drag to move it, scroll to zoom, double-click for the whole lap. */
export default function LaneChart({ a, lanes, labelWidth, follow = false, dots = false, grid = false, axis = 22, head = 0, zoom, keys = true, marks }: {
  a: LapAnalysis
  lanes: Lane[]
  labelWidth: number
  /** The playhead follows the mouse without a button held */
  follow?: boolean
  dots?: boolean
  grid?: boolean
  axis?: number
  /** Puts the label in a row of this height above the trace, for a chart of one lane */
  head?: number
  /** The stretch shown, where several charts are to share it */
  zoom?: [Domain, (d: Domain) => void]
  /** Answers to the keyboard and offers the way back from a zoom; with several
   *  charts on a page only one should */
  keys?: boolean
  /** Lines across the lap, such as where a sector begins */
  marks?: { pct: number; text: string }[]
}) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const { ref, cmp, focus, laps, deltas, corners } = a
  const plotRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const textRefs = useRef<Record<string, HTMLElement | null>>({})
  const dotRefs = useRef<Record<string, HTMLElement | null>>({})
  const tagRefs = useRef<Record<string, HTMLElement | null>>({})
  const dragging = useRef(false)
  const [w, setW] = useState(0)
  const own = useState<Domain>(FULL)
  const [dom, setDom] = zoom ?? own
  const domRef = useRef(dom)
  domRef.current = dom

  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => { setDom(FULL) }, [ref?.key])

  // ── Scales ─────────────────────────────────────────────────────────────────
  const scales = useMemo(() => {
    const make = (lo: number, hi: number) => (v: number, h: number) =>
      PAD + (1 - (v - lo) / (hi - lo || 1)) * (h - 2 * PAD)
    const span = (s: Series) => {
      let lo = Infinity, hi = -Infinity
      for (const l of laps) for (const v of l[s]) { if (v < lo) lo = v; if (v > hi) hi = v }
      return isFinite(lo) ? [lo, hi] : [0, 1]
    }
    const speed = span('speed'), gear = span('gear'), steer = span('steering')
    const lock = Math.max(Math.abs(steer[0]), Math.abs(steer[1]), 1)
    let lo = 0, hi = 0.1
    for (const d of deltas.values()) for (const v of d) { if (v < lo) lo = v; if (v > hi) hi = v }
    return {
      speed: make(speed[0] * 0.94, speed[1]),
      throttle: make(0, 1),
      brake: make(0, 1),
      gear: make(Math.min(0, gear[0]), Math.max(1, gear[1])),
      // Around zero, so straight ahead is the middle of the lane
      steering: make(-lock, lock),
      delta: make(lo, hi),
    } satisfies Record<Built, (v: number, h: number) => number>
  }, [laps, deltas])
  const scaleOf = useCallback((lane: Lane) => {
    if (!lane.own) return scales[lane.id as Built]
    const [lo, hi] = lane.own.range
    return (v: number, h: number) => PAD + (1 - (v - lo) / (hi - lo || 1)) * (h - 2 * PAD)
  }, [scales])

  // ── Paths ──────────────────────────────────────────────────────────────────
  // The reference on top, the lap compared with it just below, others behind
  const order = useMemo(() => {
    const rank = (l: LapData) => l === ref ? 2 : l === cmp ? 1 : 0
    return [...laps].sort((x, y) => rank(x) - rank(y))
  }, [laps, cmp, ref])

  const drawn = useMemo(() => {
    if (!w) return null
    const [d0, d1] = dom
    return lanes.map(lane => {
      const y = scaleOf(lane), h = lane.height
      const line = (f: (p: number) => number) => {
        let d = ''
        for (let x = 0; x <= w; x++) d += `${x ? 'L' : 'M'}${x} ${y(f(d0 + x / w * (d1 - d0)), h).toFixed(1)}`
        return d
      }
      const bands: Domain[] = []
      const own = lane.own
      if (own) {
        return {
          bands, zero: own.signed ? y(0, h) : null,
          paths: order.filter(l => own.of(l)?.length).map(lap => ({ lap, d: line(p => ownAt(lap, own, p) ?? 0) })),
        }
      }
      const id = lane.id as Built
      if (id === 'delta') {
        return {
          bands, zero: y(0, h),
          paths: order.filter(l => l !== ref).map(lap => ({ lap, d: line(p => deltaAt(deltas.get(lap.key), p)) })),
        }
      }
      // Where the ABS cut in on the lap being looked at
      if (id === 'brake' && focus?.abs.length) {
        const { abs, pct } = focus
        for (let i = 0; i < abs.length; i++) {
          if (abs[i] <= 0.5) continue
          let j = i
          while (j + 1 < abs.length && abs[j + 1] > 0.5) j++
          const x0 = Math.max(0, (pct[i] - d0) / (d1 - d0) * w), x1 = Math.min(w, (pct[j] - d0) / (d1 - d0) * w)
          const last = bands[bands.length - 1]
          // It flickers on and off within one braking; that is one band
          if (last && x0 - (last[0] + last[1]) < 2) last[1] = Math.max(last[1], x1 - last[0])
          else if (x1 >= x0) bands.push([x0, Math.max(1, x1 - x0)])
          i = j
        }
      }
      return {
        bands, zero: id === 'steering' ? y(0, h) : null,
        paths: order.filter(l => l[id].length).map(lap => ({ lap, d: line(p => valueAt(lap, id, p)) })),
      }
    })
  }, [w, dom, lanes, scaleOf, order, deltas, ref, focus])

  // Names under the traces, as many as fit: the named corners get their place
  // first, the bare numbers take what is left
  const labels = useMemo(() => {
    const taken: Domain[] = []
    const out: { x: number; text: string }[] = []
    const place = (text: string, pct: number) => {
      const x = (pct - dom[0]) / (dom[1] - dom[0]) * w, half = text.length * 3.4 + 5
      if (x < half || x > w - half || taken.some(([p, q]) => x + half > p && x - half < q)) return
      taken.push([x - half, x + half])
      out.push({ x, text })
    }
    for (const c of corners) if (c.name) place(c.name, c.pct)
    for (const c of corners) if (!c.name) place(c.id, c.pct)
    return out
  }, [corners, dom, w])

  // ── Playhead ───────────────────────────────────────────────────────────────
  const paint = useCallback((time: number) => {
    const head = headRef.current
    if (!focus || !head) return
    const p = pctAt(focus, time), [d0, d1] = domRef.current
    const x = (p - d0) / (d1 - d0) * w
    const inside = x >= -1 && x <= w + 1
    head.style.transform = `translateX(${x.toFixed(1)}px)`
    head.style.opacity = inside ? '' : '0'
    // Beside the lane's name and, under '@', beside the playhead
    const put = (k: string, v: string) => {
      for (const el of [textRefs.current[k], textRefs.current['@' + k]]) if (el && el.textContent !== v) el.textContent = v
    }
    let ys: number[] = []
    const dot = (k: string, y: number) => {
      ys.push(y)
      const el = dotRefs.current[k]
      if (!el) return
      el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`
      el.style.opacity = inside ? '1' : '0'
    }
    // The values keep to the half of the lane the traces are not in. They change
    // over only once the traces are well past the middle, so as not to flicker.
    const tag = (lane: Lane) => {
      const el = tagRefs.current[lane.id]
      if (!el) return
      const at = ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length / lane.height : 1
      if (at < 0.42) el.dataset.low = ''
      else if (at > 0.58) delete el.dataset.low
      el.style.transform = x > w - TAG_ROOM ? `translateX(${(x - 10).toFixed(1)}px) translateX(-100%)` : `translateX(${(x + 10).toFixed(1)}px)`
      el.style.opacity = inside ? '1' : '0'
      ys = []
    }
    const show = (lane: Lane) => {
      const { height, own } = lane, id = lane.id as Built
      if (own) {
        for (const [who, lap] of [['ref', ref], ['cmp', cmp]] as const) {
          const v = lap && ownAt(lap, own, p)
          if (v == null) continue
          // Never "-0.0"
          put(lane.id + who, v.toFixed(own.digits).replace(/^-(?=0\.?0*$)/, ''))
          dot(lane.id + who, scaleOf(lane)(v, height))
        }
        return
      }
      if (id === 'delta') {
        const d = cmp ? deltaAt(deltas.get(cmp.key), p) : 0
        put('delta', cmp ? fmtSigned(d) : '–')
        dot('deltacmp', scales.delta(d, height))
        return
      }
      if (ref) { put(`${id}ref`, read(ref, id, p, units)); dot(`${id}ref`, scales[id](valueAt(ref, id, p), height)) }
      if (cmp) { put(`${id}cmp`, read(cmp, id, p, units)); dot(`${id}cmp`, scales[id](valueAt(cmp, id, p), height)) }
    }
    for (const lane of lanes) { show(lane); tag(lane) }
  }, [focus, ref, cmp, deltas, lanes, scales, scaleOf, units, w])

  useEffect(() => onPlayhead(time => {
    paint(time)
    // Zoomed in, the view turns the page when the playhead runs off it
    const [d0, d1] = domRef.current, s = d1 - d0
    if (!focus || s > 0.999 || dragging.current) return
    const p = pctAt(focus, time)
    if (p >= d0 && p <= d1) return
    const lo = Math.max(0, Math.min(1 - s, p - s * 0.1))
    if (Math.abs(lo - d0) > 1e-6) setDom([lo, lo + s])
  }), [paint, focus])
  // The view moving under a resting playhead moves it too
  useEffect(() => { paint(playhead()) }, [paint, dom, drawn])

  // ── Mouse ──────────────────────────────────────────────────────────────────
  const focusRef = useRef(focus)
  focusRef.current = focus
  const pending = useRef<number | null>(null)
  const scrub = (clientX: number) => {
    const el = plotRef.current, lap = focusRef.current
    if (!el || !lap) return
    const r = el.getBoundingClientRect(), [d0, d1] = domRef.current
    const p = d0 + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (d1 - d0)
    // One seek a frame: the mouse reports far more often than anything is drawn
    if (pending.current == null) {
      requestAnimationFrame(() => {
        const v = pending.current
        pending.current = null
        if (v != null) seekTo(v)
      })
    }
    pending.current = timeAt(lap, p)
  }

  useEffect(() => {
    const el = plotRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const [d0, d1] = domRef.current, s = d1 - d0, r = el.getBoundingClientRect()
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const lo = Math.max(0, Math.min(1 - s, d0 + (e.deltaX || e.deltaY) / r.width * s))
        setDom(s > 0.999 ? FULL : [lo, lo + s])
        return
      }
      const at = (e.clientX - r.left) / r.width
      const ns = Math.min(1, Math.max(0.01, s * Math.exp(e.deltaY * 0.0015)))
      const lo = Math.max(0, Math.min(1 - ns, d0 + at * (s - ns)))
      setDom(ns > 0.995 ? FULL : [lo, lo + ns])
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  // The same keys the charts of the other pages answer to
  useEffect(() => {
    if (!keys) return
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return
      const store = useSessionStore.getState()
      if (store.lapMapFullscreen) return
      const lap = focusRef.current
      if (e.key === 'l' || e.key === 'L') store.setLapMapFullscreen(true)
      else if (e.key === 'r' || e.key === 'R') setDom(FULL)
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && lap) {
        const [d0, d1] = domRef.current
        const p = pctAt(lap, playhead()) + (e.key === 'ArrowLeft' ? -1 : 1) * (d1 - d0) / 200
        seekTo(timeAt(lap, Math.max(0, Math.min(1, p))))
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keys])

  const pair = [['ref', ref], ['cmp', cmp]] as const
  let top = 0, tagTop = 0

  return (
    <div className="relative" data-testid="lanes">
      {lanes.map((lane, i) => (
        <div key={lane.id} className={`x-lane ${head ? 'is-tile' : ''}`} style={{ height: lane.height + head }}>
          <div className="x-lane-label" style={head ? { height: head } : { width: labelWidth }}>
            <span className="x-lane-name">{lane.own?.label ?? t(LABEL[lane.id as Built])}<span className="x-lane-unit">{lane.own?.unit ?? unitOf(lane.id as Built, units)}</span></span>
            <span className="x-lane-values x-num">
              {lane.id === 'delta'
                ? <span ref={el => { textRefs.current.delta = el }} className="x-lane-delta"
                    style={{ color: cmp ? inkOf(cmp.colorIndex) : undefined }} />
                : pair.map(([who, lap]) => lap && (
                  <span key={who} ref={el => { textRefs.current[lane.id + who] = el }} className="block"
                    style={{ color: inkOf(lap.colorIndex) }} />
                ))}
            </span>
          </div>
          <div className="flex-1 min-w-0 overflow-hidden">
            {drawn?.[i] && (
              <svg width={w} height={lane.height} className="block" aria-hidden="true">
                {grid && [0.25, 0.5, 0.75].map(g => (
                  <path key={g} d={`M0 ${Math.round(lane.height * g) + 0.5}H${w}`} stroke="var(--x-grid)" />
                ))}
                {drawn[i].bands.map(([x, bw], k) => (
                  <rect key={k} x={x} width={bw} y={PAD} height={lane.height - 2 * PAD} fill="var(--x-abs)" />
                ))}
                {marks?.map(({ pct }) => {
                  const x = Math.round((pct - dom[0]) / (dom[1] - dom[0]) * w) + 0.5
                  return x > 0 && x < w ? <path key={'m' + pct} d={`M${x} 0V${lane.height}`} stroke="var(--x-off)" strokeDasharray="3 4" /> : null
                })}
                {i === 0 && marks?.map(({ pct, text }) => {
                  const x = (pct - dom[0]) / (dom[1] - dom[0]) * w
                  return x >= 0 && x < w - 24 ? <text key={'t' + pct} x={x + 5} y={15} fontSize={13} fill="var(--x-sub)">{text}</text> : null
                })}
                {drawn[i].zero != null && <path d={`M0 ${drawn[i].zero}H${w}`} stroke="var(--x-line)" />}
                {drawn[i].paths.map(({ lap, d }) => (
                  <g key={lap.key} opacity={lap === ref || lap === cmp ? 1 : 0.45}>
                    {lane.id === 'delta' && lap === cmp && (
                      <path d={`${d}L${w} ${drawn[i].zero}L0 ${drawn[i].zero}Z`} fill={getLapColor(lap.colorIndex)} opacity={0.16} />
                    )}
                    <path d={d} fill="none" stroke={getLapColor(lap.colorIndex)} strokeWidth={lane.id === 'delta' ? 2 : 1.7} strokeLinejoin="round" />
                  </g>
                ))}
                {/* The ends of the scale, where the lane has one of its own */}
                {lane.own && lane.height >= 70 && lane.own.range.map((v, k) => (
                  <text key={k} x={6} y={k ? 15 : lane.height - 6} fontSize={12} fill="var(--x-sub)" className="x-num"
                    stroke="var(--x-card)" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke">{v.toFixed(lane.own!.digits)}</text>
                ))}
              </svg>
            )}
          </div>
        </div>
      ))}

      {axis > 0 && <div className="x-axis relative" style={{ height: axis, marginLeft: labelWidth }}>
        {labels.map(l => <span key={l.x} style={{ left: l.x }}>{l.text}</span>)}
      </div>}

      {/* Over the plots: takes the mouse for all lanes at once */}
      <div ref={plotRef} className="absolute right-0 overflow-hidden" data-testid="lane-plot"
        style={{ left: labelWidth, top: head, bottom: axis, cursor: 'ew-resize', touchAction: 'none' }}
        onPointerDown={e => {
          if (e.button !== 0) return
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          scrub(e.clientX)
        }}
        onPointerMove={e => { if (dragging.current || follow) scrub(e.clientX) }}
        onPointerUp={() => { dragging.current = false }}
        onPointerCancel={() => { dragging.current = false }}
        onDoubleClick={() => setDom(FULL)}>
        {dots && lanes.map(lane => {
          const y0 = top
          top += lane.height
          return [...pair].reverse().map(([who, lap]) => lap && !(lane.id === 'delta' && who === 'ref') && (
            <span key={lane.id + who} ref={el => { dotRefs.current[lane.id + who] = el }} className="x-dot"
              style={{ top: y0, background: getLapColor(lap.colorIndex) }} />
          ))
        })}
        <div ref={headRef} className="x-playhead" hidden={!focus} />
        {dots && focus && lanes.map(lane => {
          const y0 = tagTop, unit = lane.own?.unit ?? unitOf(lane.id as Built, units)
          tagTop += lane.height
          if (lane.id === 'delta' && !cmp) return null
          return (
            <div key={lane.id} className="x-tag-lane" style={{ top: y0, height: lane.height }} aria-hidden="true">
              <div ref={el => { tagRefs.current[lane.id] = el }} className="x-tag x-num">
                {pair.map(([who, lap]) => lap && !(lane.id === 'delta' && who === 'ref') && (
                  <span key={who} ref={el => { textRefs.current['@' + (lane.id === 'delta' ? 'delta' : lane.id + who)] = el }}
                    style={{ color: inkOf(lap.colorIndex) }} />
                ))}
                {unit && <i>{unit}</i>}
              </div>
            </div>
          )
        })}
        {dom !== FULL && keys && (
          <button className="x-zoom-reset" onPointerDown={e => e.stopPropagation()} onClick={() => setDom(FULL)}>{t('wholeLap')}</button>
        )}
      </div>

      {!laps.length && !a.loading && <div className="x-empty absolute inset-0">{t('selectLapsCompare')}</div>}
    </div>
  )
}

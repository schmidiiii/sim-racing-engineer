import { useEffect, useRef } from 'react'
import { getLapColor, useSessionStore } from '@/store/session'
import { onPlayhead, useReplayStore } from '@/store/replay'
import { useT } from '@/lib/i18n'
import { fuelFromL, fuelUnit, speedFromMps, speedUnit } from '@/lib/units'
import { gearText } from '@/layouts/LaneChart'
import { useSize } from '@/layouts/pitParts'
import {
  deltaAt, floorIndex, fmtLap, fmtSigned, pctAt, useLapChannels, valueAt, type LapAnalysis, type LapData,
} from '@/lib/lapAnalysis'

// What the cars in the replay are doing, along the foot of the picture: one
// panel for each lap, written straight to the page on every move of the playhead.

export const READOUTS_HEIGHT = 86
/** Seconds of pedals behind the playhead */
const WINDOW = 4
/** Narrower than this a panel says nothing any more */
const LEAST = 168

/** The pedals over the last seconds as paths in a 100 × 100 box, now on its right */
function pedals(lap: LapData, time: number) {
  const from = floorIndex(lap.t, time - WINDOW), to = floorIndex(lap.t, time)
  const step = Math.max(1, Math.floor((to - from) / 120))
  const x = (i: number) => (100 - (time - lap.t[i]) / WINDOW * 100).toFixed(1)
  const line = (ys: number[]) => {
    if (!ys.length || to <= from) return ''
    let d = ''
    for (let i = from; i <= to; i += step) d += `${d ? 'L' : 'M'}${x(i)} ${(98 - ys[i] * 96).toFixed(1)}`
    return d
  }
  const under = (d: string) => d && `${d}V100H${x(from)}Z`
  // The brake again, only where the ABS was cutting in
  let abs = ''
  if (lap.abs.length && lap.brake.length) for (let i = from; i + step <= to; i += step) {
    if (lap.abs[i] > 0.5) abs += `M${x(i)} ${(98 - lap.brake[i] * 96).toFixed(1)}L${x(i + step)} ${(98 - lap.brake[i + step] * 96).toFixed(1)}`
  }
  const throttle = line(lap.throttle), brake = line(lap.brake)
  return { throttle, brake, throttleArea: under(throttle), brakeArea: under(brake), abs }
}

function Panel({ a, lap, fuel }: { a: LapAnalysis; lap: LapData; fuel?: number[] }) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const setFocusKey = useReplayStore(s => s.setFocusKey)
  const els = useRef<Record<string, HTMLElement | SVGElement | null>>({})
  const keep = (k: string) => (el: HTMLElement | SVGElement | null) => { els.current[k] = el }
  const { focus } = a, delta = a.deltas.get(lap.key)

  useEffect(() => onPlayhead(time => {
    const e = els.current, p = pctAt(lap, time)
    const put = (k: string, v: string) => { const el = e[k]; if (el && el.textContent !== v) el.textContent = v }
    put('speed', String(Math.round(speedFromMps(valueAt(lap, 'speed', p), units))))
    put('gear', lap.gear.length ? gearText(valueAt(lap, 'gear', p)) : '–')
    for (const k of ['throttle', 'brake'] as const) {
      const el = e[k + 'Bar']
      if (el) el.style.transform = `scaleY(${Math.max(0, Math.min(1, valueAt(lap, k, p))).toFixed(3)})`
    }
    // iRacing counts to the left
    const angle = Math.round(valueAt(lap, 'steering', p))
    put('angle', lap.steering.length ? `${Math.abs(angle)}°${angle > 1 ? 'L' : angle < -1 ? 'R' : ''}` : '–')
    if (e.wheel) e.wheel.style.transform = `rotate(${-angle}deg)`
    // The same place and the same figure as in the traces below
    if (delta && focus) put('delta', fmtSigned(deltaAt(delta, pctAt(focus, time)), 3))
    if (fuel) put('fuel', `${fuelFromL(fuel[floorIndex(lap.t, time)], units).toFixed(1)} ${fuelUnit(units)}`)
    const d = pedals(lap, time)
    for (const k of Object.keys(d) as (keyof typeof d)[]) e[k]?.setAttribute('d', d[k])
  }), [lap, delta, focus, fuel, units])

  const used = fuel ? fuel[0] - fuel[fuel.length - 1] : 0
  const bar = (k: 'brake' | 'throttle') => <span className={`pw-pedal is-${k}`}><i ref={keep(k + 'Bar')} /></span>
  return (
    <button className="pw-ro" style={{ '--lap': getLapColor(lap.colorIndex) } as React.CSSProperties} data-readout={lap.lapNumber}
      aria-pressed={lap === focus} onClick={() => setFocusKey(lap.key)} title={t(lap === focus ? 'cameraFollows' : 'cameraFollow')}>
      <span className="pw-ro-head">
        <b>{t('lapShort')} {lap.lapNumber}</b>
        <span className="x-num x-sub pw-ro-time">{fmtLap(lap.lapTime)}</span>
        {fuel && <span className="pw-ro-fuel"><span className="x-sub mr-1">{t('fuel')}</span><span ref={keep('fuel')} className="x-num" />
          {used > 0.01 && <span className="x-num x-sub pw-ro-used"> −{fuelFromL(used, units).toFixed(2)}</span>}</span>}
        {delta && <span ref={keep('delta')} className="x-num pw-ro-delta" />}
      </span>
      <span className="pw-ro-body">
        <svg className="pw-ro-trace" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path ref={keep('brakeArea')} className="is-brake is-area" /><path ref={keep('throttleArea')} className="is-throttle is-area" />
          <path ref={keep('brake')} className="is-brake" /><path ref={keep('throttle')} className="is-throttle" />
          <path ref={keep('abs')} className="is-abs" />
        </svg>
        <span className="pw-pedals">{bar('brake')}{bar('throttle')}</span>
        <span ref={keep('gear')} className="x-num pw-ro-gear" />
        <span className="pw-ro-speed"><span ref={keep('speed')} className="x-num" /><small>{speedUnit(units)}</small></span>
        <span className="pw-ro-wheel">
          <svg ref={keep('wheel')} width="34" height="34" viewBox="0 0 34 34" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinejoin="round" aria-hidden="true">
            <path d="M8.5 28A14 14 0 1 1 25.5 28Z" /><path d="M3.5 15.5H12M30.5 15.5H22M17 21v7" /><path d="M12 12h10v7l-2 2h-6l-2-2z" fill="currentColor" stroke="none" />
            <path d="M14.5 3.2h5" stroke="var(--lap)" strokeWidth="3.6" />
          </svg>
          <span ref={keep('angle')} className="x-num x-sub" />
        </span>
      </span>
    </button>
  )
}

export default function PitReadouts({ a }: { a: LapAnalysis }) {
  const [ref, { w }] = useSize<HTMLDivElement>()
  const { data } = useLapChannels(a.laps, ['FuelLevel'])
  // As many as have room, and always the two that are compared
  const room = Math.max(1, Math.floor(w / LEAST))
  const first = [...new Set([a.focus, a.ref, a.cmp, ...a.laps])].filter(l => l != null).slice(0, room)
  return (
    <div ref={ref} className="pw-readouts" style={{ height: READOUTS_HEIGHT }} data-testid="readouts">
      {w > 0 && a.laps.filter(l => first.includes(l)).map(l => <Panel key={l.key} a={a} lap={l} fuel={data.get(l.key)?.FuelLevel} />)}
    </div>
  )
}

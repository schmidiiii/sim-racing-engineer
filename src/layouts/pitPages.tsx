import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { getLapColor, parseLapKey, useSessionStore } from '@/store/session'
import { useT, translateChannelLabel, type TKey } from '@/lib/i18n'
import { convertByUnit, speedFromMps, speedUnit, unitLabel } from '@/lib/units'
import { CHANNEL_GROUPS, channelLabel, type ChannelGroupDef } from '@/lib/channelGroups'
import AutoFeedback from '@/components/AutoFeedback'
import ChatThread from '@/components/ChatThread'
import { detectBrakeZones, MATCH_M, type BrakeZone } from '@/components/BrakeAnalysis'
import { GgCanvas, useGg } from '@/components/GgDiagram'
import {
  buildSections, fmtKey, getVal, parseCarSetup, useSessionYaml, type Param,
} from '@/components/SetupView'
import LaneChart, { FULL, inkOf, seekTo, type Domain, type Lane } from '@/layouts/LaneChart'
import { mark, useComparable } from '@/layouts/TimingTable'
import { fmtDate } from '@/layouts/parts'
import { EventsPage, LapsPage } from '@/layouts/pitTables'
import { AXIS, cornerSentence, Legend, useSize } from '@/layouts/pitParts'
import { VIEWS } from '@/layouts/views'
import {
  deltaAt, fmtLap, fmtSigned, slowest, timeAt, useLapChannels, useSectors,
  type LapAnalysis, type LapData, type TrackCorner,
} from '@/lib/lapAnalysis'

// The pages of the pit wall behind F2 to F10 and F12. Each fills its place with
// tiles side by side where there is width for it, and above each other where
// there is not. Everything drawn over the lap shares the playhead and the zoom.

type Zoom = [Domain, (d: Domain) => void]
interface PageProps { a: LapAnalysis; zoom: Zoom }

export function Pane({ title, bar, children, className = '' }: {
  title?: ReactNode; bar?: ReactNode; children: ReactNode; className?: string
}) {
  return (
    <section className={`pw-pane ${className}`}>
      {(title || bar) && <div className="pw-bar is-low px-3.5 gap-4">{title && <h2 className="pw-title">{title}</h2>}{bar}</div>}
      {children}
    </section>
  )
}

const cornerName = (c: TrackCorner, t: ReturnType<typeof useT>) => c.name ?? t('cornerN').replace('%n%', c.id.slice(1))

/** Shows a stretch of the lap: the charts zoom to it, the replay goes to its start */
function useShow({ a, zoom }: PageProps) {
  return (from: number, to: number) => {
    const lo = Math.max(0, from), hi = Math.min(1, to)
    if (a.focus) seekTo(timeAt(a.focus, lo + (hi - lo) * 0.06))
    zoom[1]([lo, hi])
  }
}

/** Lanes that share the height of the box they stand in */
function Lanes({ a, zoom, parts, marks }: PageProps & {
  parts: [Lane['id'], number][]; marks?: { pct: number; text: string }[]
}) {
  const [ref, { h }] = useSize<HTMLDivElement>()
  const lanes = useMemo((): Lane[] => {
    const room = Math.max(120, h - AXIS)
    // The second one is there for orientation and goes first
    const use = room < 190 ? parts.slice(0, 1) : parts, sum = use.reduce((x, [, v]) => x + v, 0)
    return use.map(([id, v]) => ({ id, height: Math.floor(v / sum * room) }))
  }, [h, parts])
  return (
    <div ref={ref} className="flex-1 min-h-0 overflow-hidden">
      {h > 0 && <LaneChart a={a} lanes={lanes} labelWidth={104} dots grid axis={AXIS} zoom={zoom} marks={marks} />}
    </div>
  )
}

// ── Delta ────────────────────────────────────────────────────────────────────
const DELTA: [Lane['id'], number][] = [['delta', 200], ['speed', 110]]

function DeltaPage({ a, zoom }: PageProps) {
  const t = useT()
  const sessions = useSessionStore(s => s.sessions)
  const groups = useComparable()
  const sectors = useSectors(groups.map(s => s.id))
  const session = a.ref && sessions.find(s => s.id === parseLapKey(a.ref!.key).sessionId)
  const starts = session?.sector_starts
  const marks = useMemo(() => (starts ?? []).map((pct, i) => ({ pct, text: `S${i + 1}` })), [starts])
  const show = useShow({ a, zoom })

  const cols = a.laps.map(lap => {
    const { sessionId, lapNumber } = parseLapKey(lap.key), s = sectors.get(sessionId)
    return { lap, times: s?.byLap.get(lapNumber) ?? [], best: s?.best ?? [] }
  })
  const n = Math.max(0, ...cols.map(c => c.times.length))
  const fastest = Array.from({ length: n }, (_, i) => Math.min(...cols.map(c => c.times[i] > 0 ? c.times[i] : Infinity)))
  const bounds = [...(starts ?? []), 1]

  return (
    <div className="pw-cols is-delta">
      <Pane>
        <Lanes a={a} zoom={zoom} parts={a.cmp ? DELTA : DELTA.slice(1)} marks={marks} />
      </Pane>
      <Pane>
        <div className="pw-scroll">
          <table className="pw-table">
            <thead>
              <tr>
                <th scope="col">{t('sectors')}</th>
                {cols.map(c => <th key={c.lap.key} scope="col" colSpan={2} style={{ color: inkOf(c.lap.colorIndex) }}>{t('lapN').replace('%n%', String(c.lap.lapNumber))}</th>)}
              </tr>
            </thead>
            <tbody>
              {fastest.map((best, i) => (
                <tr key={i} className="is-link" onClick={() => bounds[i + 1] != null && show(bounds[i], bounds[i + 1])}>
                  <th scope="row">S{i + 1}</th>
                  {cols.flatMap(c => [
                    <td key={c.lap.key} data-mark={mark(c.times[i], c.best[i] ?? 0) || undefined}>{c.times[i] > 0 ? c.times[i].toFixed(3) : '–'}</td>,
                    <td key={c.lap.key + 'd'} className="is-gap">{c.times[i] > 0 && c.times[i] - best > 5e-4 ? `+${(c.times[i] - best).toFixed(3)}` : ''}</td>,
                  ])}
                </tr>
              ))}
              {cols.length > 0 && (
                <tr className="is-total">
                  <th scope="row">{t('lapTotal')}</th>
                  {cols.flatMap(c => [
                    <td key={c.lap.key}>{fmtLap(c.lap.lapTime)}</td>,
                    <td key={c.lap.key + 'd'} className="is-gap">{a.ref && c.lap !== a.ref ? `+${(c.lap.lapTime - a.ref.lapTime).toFixed(3)}` : ''}</td>,
                  ])}
                </tr>
              )}
            </tbody>
          </table>
          {!a.cmp && a.ref && <p className="pw-hint">{t('pickSecond')}</p>}
        </div>
      </Pane>
    </div>
  )
}

// ── Braking ──────────────────────────────────────────────────────────────────
const BRAKE: [Lane['id'], number][] = [['brake', 160], ['speed', 120]]

/** The braking zones of each lap, lined up with those of the fastest */
function useZones(a: LapAnalysis) {
  return useMemo(() => {
    const { ref, laps, corners } = a, length = a.trackLength || 4000
    if (!ref) return []
    const of = new Map(laps.map(l => [l.key, l.brake.length
      ? detectBrakeZones(l.brake.map(v => v * 100), l.pct, l.speed, length) : []]))
    return (of.get(ref.key) ?? []).map(zone => ({
      zone,
      // The corner it is for is the next one that comes
      corner: corners.find(c => c.pct > zone.entryDist + 10 / length) ?? corners[0] ?? null,
      of: new Map(laps.map((l): [string, BrakeZone | null] => {
        const near = (of.get(l.key) ?? []).reduce<BrakeZone | null>((best, z) =>
          !best || Math.abs(z.entryDist - zone.entryDist) < Math.abs(best.entryDist - zone.entryDist) ? z : best, null)
        return [l.key, near && Math.abs(near.entryDist - zone.entryDist) * length < MATCH_M ? near : null]
      })),
    }))
  }, [a.laps, a.ref, a.corners, a.trackLength])
}

function BrakingPage({ a, zoom }: PageProps) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const zones = useZones(a)
  const show = useShow({ a, zoom })
  const length = a.trackLength || 4000
  const miles = units === 'imperial'
  const metres = (m: number) => `${Math.round(miles ? m * 3.28084 : m)} ${miles ? 'ft' : 'm'}`
  // The fastest first, the others against it
  const laps = a.ref ? [a.ref, ...a.laps.filter(l => l !== a.ref)] : []
  return (
    <div className="pw-cols is-braking">
      <Pane><Lanes a={a} zoom={zoom} parts={BRAKE} /></Pane>
      <Pane>
        <div className="pw-scroll">
          <table className="pw-table">
            <thead>
              <tr>
                <th scope="col">{t('corner')}</th>
                {laps.map((l, i) => (
                  <th key={l.key} scope="col" colSpan={i ? 3 : 2} style={{ color: inkOf(l.colorIndex) }}>{t('lapN').replace('%n%', String(l.lapNumber))}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {zones.map(({ zone, corner, of }, i) => (
                <tr key={i} className="is-link" onClick={() => show(zone.entryDist - 150 / length, zone.exitDist + 100 / length)}>
                  <th scope="row">{corner ? <>{corner.id && <span className="x-num x-sub">{corner.id} </span>}{corner.name ?? ''}</> : i + 1}</th>
                  {laps.flatMap((l, k) => {
                    const z = of.get(l.key), off = z ? Math.round((z.entryDist - zone.entryDist) * length) : 0
                    return [
                      ...(k ? [<td key={l.key + 'd'} className="is-words">
                        {!z ? '–' : Math.abs(off) < 2 ? t('brakeSame') : t(off > 0 ? 'brakeLater' : 'brakeEarlier').replace('%v%', metres(Math.abs(off)))}
                      </td>] : []),
                      <td key={l.key + 'v'} className={k ? '' : 'is-first'}>{z ? <>{Math.round(speedFromMps(z.speedAtEntry, units))}<small>{speedUnit(units)}</small></> : '–'}</td>,
                      <td key={l.key + 'p'}>{z ? <>{Math.round(z.peakPressure)}<small>%</small></> : '–'}</td>,
                    ]
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {a.ref && !zones.length && <p className="pw-hint">{t('noBrakeData')}</p>}
          {zones.length > 0 && <p className="pw-hint">{t('brakeTableHint')}</p>}
        </div>
      </Pane>
    </div>
  )
}

// ── Corners ──────────────────────────────────────────────────────────────────
interface CornerRow { c: TrackCorner; key: string; min: (number | null)[]; loss: number | null }

/** A column for every corner in the order they are driven: the slowest speed of
 *  each lap, and under it what the corner cost */
function CornerPlot({ a, rows, on, setOn, open }: {
  a: LapAnalysis; rows: CornerRow[]; on: string | null; setOn: (k: string | null) => void; open: (r: CornerRow) => void
}) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  // Corners without a number have their name up the side of the column
  const tall = rows.some(r => !r.c.id)
  const left = 44, foot = tall ? 128 : 26, low = a.cmp && h > 200 ? Math.round((h - foot) * 0.3) : 0, top = h - foot - low
  const all = rows.flatMap(r => r.min.filter((v): v is number => v != null).map(v => speedFromMps(v, units)))
  if (!all.length) return <div ref={ref} className="flex-1 min-h-0" />
  const step = Math.max(...all) - Math.min(...all) > 130 ? 50 : 20
  const lo = Math.floor((Math.min(...all) - 6) / step) * step, hi = Math.ceil((Math.max(...all) + 4) / step) * step
  const y = (v: number) => 14 + (1 - (v - lo) / (hi - lo)) * (top - 26)
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step)
  const most = Math.max(0.02, ...rows.map(r => Math.abs(r.loss ?? 0)))
  const col = (w - left) / rows.length
  const zero = top + low / 2, gain = getLapColor(a.ref?.colorIndex ?? 0), lose = getLapColor(a.cmp?.colorIndex ?? 1)
  return (
    <div ref={ref} className="relative flex-1 min-h-0 overflow-hidden" data-testid="corner-plot">
      {w > 0 && h > 60 && <>
        <svg width={w} height={h} className="absolute inset-0" aria-hidden="true">
          {ticks.map(v => <g key={v}>
            <path d={`M${left} ${Math.round(y(v)) + 0.5}H${w}`} stroke="var(--x-grid)" />
            <text x={left - 8} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--x-sub)" className="x-num">{v}</text>
          </g>)}
          {low > 0 && <>
            <path d={`M0 ${top + 0.5}H${w}`} stroke="var(--x-line)" />
            <path d={`M${left} ${Math.round(zero) + 0.5}H${w}`} stroke="var(--x-off)" />
            <text x={left - 8} y={zero + 4} textAnchor="end" fontSize={12} fill="var(--x-sub)" className="x-num">0 s</text>
          </>}
          {rows.map((r, i) => {
            const x = left + (i + 0.5) * col
            const ys = r.min.map(v => v == null ? null : y(speedFromMps(v, units))), real = ys.filter((v): v is number => v != null)
            const bar = (r.loss ?? 0) / most * (low / 2 - 8)
            return (
              <g key={r.key}>
                {on === r.key && <rect x={left + i * col} width={col} height={h - foot} fill="var(--x-soft)" />}
                {real.length > 1 && <path d={`M${x} ${Math.min(...real)}V${Math.max(...real)}`} stroke="var(--x-off)" strokeWidth={2} />}
                {ys.map((v, k) => v != null && (
                  <circle key={k} cx={x} cy={v} r={5.5} fill={getLapColor(a.laps[k].colorIndex)} stroke="var(--x-card)" strokeWidth={1.5} />
                )).reverse()}
                {low > 0 && r.loss != null && Math.abs(bar) > 0.4 && (
                  <rect x={x - Math.min(11, col * 0.3)} width={Math.min(22, col * 0.6)} y={bar > 0 ? zero - bar : zero} height={Math.abs(bar)} fill={bar > 0 ? lose : gain} />
                )}
              </g>
            )
          })}
        </svg>
        {low > 0 && <span className="absolute text-[13px] x-sub" style={{ left: left + 6, top: top + 3 }}>{t('lossPerCorner').replace('%n%', String(a.cmp?.lapNumber))}</span>}
        <div className="absolute inset-y-0 right-0 flex" style={{ left }} onPointerLeave={() => setOn(null)}>
          {rows.map(r => (
            <button key={r.key} className={`flex-1 min-w-0 flex justify-center text-[13px] x-sub hover:text-[color:var(--x-ink)] ${tall ? 'items-end' : 'items-end pb-1.5 x-num'}`}
              onPointerEnter={() => setOn(r.key)} onFocus={() => setOn(r.key)} onClick={() => open(r)} aria-label={cornerName(r.c, t)}>
              {tall ? <span className="truncate leading-none rotate-180 text-right" style={{ writingMode: 'vertical-rl', height: foot - 8 }}>{r.c.name ?? r.c.id}</span>
                : col >= 30 ? r.c.id : r.c.id.slice(1)}
            </button>
          ))}
        </div>
      </>}
    </div>
  )
}

function CornersPage({ a, zoom }: PageProps) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const [on, setOn] = useState<string | null>(null)
  const show = useShow({ a, zoom })
  const d = a.cmp ? a.deltas.get(a.cmp.key) : undefined
  const rows = useMemo((): CornerRow[] => a.corners.map(c => ({
    c, key: c.id + c.pct,
    min: a.laps.map(l => slowest(l, c.from, c.to) || null),
    loss: d ? deltaAt(d, c.to) - deltaAt(d, c.from) : null,
  })), [a.corners, a.laps, d])
  if (a.ref && !a.loading && !rows.length) return <Empty>{t('noCornerData')}</Empty>
  const open = (r: CornerRow) => show(r.c.pct - 0.04, r.c.pct + 0.04)
  const speed = (v: number | null | undefined) => v == null ? null : Math.round(speedFromMps(v, units))
  const at = (l: LapData | null) => l ? a.laps.indexOf(l) : -1
  const worst = Math.max(...rows.map(r => r.loss ?? 0))
  return (
    <div className="pw-cols is-corners">
      <Pane title={<>{t('minSpeed')} <small>{speedUnit(units)}</small></>} bar={<Legend a={a} />}>
        <CornerPlot a={a} rows={rows} on={on} setOn={setOn} open={open} />
      </Pane>
      <Pane>
        <div className="pw-scroll">
          <table className="pw-table">
            <thead>
              <tr>
                <th scope="col">{t('corner')}</th>
                {a.laps.map(l => <th key={l.key} scope="col" style={{ color: inkOf(l.colorIndex) }}>{t('lapN').replace('%n%', String(l.lapNumber))}</th>)}
                {a.cmp && <th scope="col">{t('difference')}</th>}
                {a.cmp && <th scope="col">{t('lost')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const p = speed(r.min[at(a.ref)]), q = speed(r.min[at(a.cmp)])
                return (
                  <tr key={r.key} className="is-link" data-on={on === r.key || undefined} onClick={() => open(r)}
                    onPointerEnter={() => setOn(r.key)} onPointerLeave={() => setOn(null)}>
                    <th scope="row">{r.c.id && <span className="x-num x-sub">{r.c.id} </span>}{r.c.name ?? ''}</th>
                    {r.min.map((v, i) => <td key={a.laps[i].key}>{speed(v) ?? '–'}</td>)}
                    {a.cmp && <td className="is-gap">{p != null && q != null ? fmtSigned(q - p, 0) : ''}</td>}
                    {a.cmp && <td style={r.loss === worst && worst > 0 ? { fontWeight: 600 } : undefined}>{r.loss != null ? fmtSigned(r.loss) : ''}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Pane>
    </div>
  )
}

// ── G-G ──────────────────────────────────────────────────────────────────────
const PLOT = { face: "'Barlow Semi Condensed','Segoe UI',sans-serif", size: 1.3 }

function GgPage({ a }: PageProps) {
  const t = useT()
  const model = useGg()
  const { laps, stats, showShares, setShowShares, message } = model
  if (message) return <Empty>{message}</Empty>
  const many = laps.length > 3
  return (
    <div className="pw-cols is-gg">
      <Pane title={t('ggTitle')} bar={<>
        <Legend a={a} />
        <button className="pw-chip ml-auto" aria-pressed={showShares && !many} disabled={many} onClick={() => setShowShares(v => !v)}
          title={t(many ? 'ggSharesTooMany' : 'ggSharesHint')}>{t('ggShares')}</button>
      </>}>
        <div className="relative flex-1 min-h-0" title={t('ggAxes')}><GgCanvas model={model} fill={PLOT} /></div>
      </Pane>
      <Pane>
        <div className="pw-scroll">
          <table className="pw-table">
            <thead>
              <tr>
                <th scope="col">{t('lapTableLap')}</th>
                <th scope="col" title={t('ggLateralHint')}>{t('ggLateral')}</th>
                <th scope="col">{t('ggBraking')}</th>
                <th scope="col" title={t('ggTractionHint')}>{t('ggTraction')}</th>
                <th scope="col" title={t('ggCombinedHint')}>{t('ggCombined')}</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(s => (
                <tr key={s.key}>
                  <th scope="row" className="x-num" style={{ color: inkOf(s.colorIndex) }}>{s.lapNumber}</th>
                  <td>{s.lateral.toFixed(2)}<small>g</small></td>
                  <td>{s.braking.toFixed(2)}<small>g</small></td>
                  <td>{s.traction.toFixed(2)}<small>g</small></td>
                  <td>{s.combined.toFixed(1)}<small>%</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Pane>
      <Pane title={t('ggReadTitle')} className="is-text">
        <div className="pw-scroll pw-prose">
          <p>{t('ggReadShape')}</p><p>{t('ggReadCorner')}</p><p>{t('ggReadTraction')}</p><p className="x-sub">{t('ggCaveat')}</p>
        </div>
      </Pane>
    </div>
  )
}

// ── Tyres and chassis: any channel over the lap ──────────────────────────────
const WHEELS: [string, TKey][] = [['LF', 'wheelLF'], ['RF', 'wheelRF'], ['LR', 'wheelLR'], ['RR', 'wheelRR']]
const ACROSS: Record<string, TKey> = { tempL: 'treadL', tempM: 'treadM', tempR: 'treadR' }
const OTHER: Record<string, TKey> = {
  Pitch: 'chPitch', Roll: 'chRoll', dcBrakeBias: 'chBrakeBias', dcABS: 'chAbs', dcTractionControl: 'chTc', dcThrottleShape: 'chThrottleShape',
}
const wheelOf = (channel: string) => WHEELS.find(([k]) => channel.startsWith(k))
const DIGITS: Record<string, number> = { '°C': 1, '°F': 0, kPa: 0, psi: 1, 'km/h': 0, mph: 0, mm: 1, in: 2, deg: 2, 'm/s': 2, '%': 1 }
const HEAD = 28, FOOT = 24

function ChannelGrid({ a, zoom, group }: PageProps & { group: ChannelGroupDef }) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const { data, ready } = useLapChannels(a.laps, group.channels)

  const tiles = useMemo(() => {
    const found = group.channels.flatMap(channel => {
      const metric = group.units[channel] ?? '', base = group.transforms[channel]
      const by = new Map<string, number[]>()
      const seen: number[] = []
      for (const l of a.laps) {
        const raw = data.get(l.key)?.[channel]
        if (!raw) continue
        const ys = raw.map(v => convertByUnit(base ? base(v) : v, metric, units))
        by.set(l.key, ys)
        seen.push(...ys.filter((_, i) => i % 3 === 0))
      }
      if (!by.size) return []
      seen.sort((x, y) => x - y)
      const flat = seen[seen.length - 1] - seen[0] < (group.minVarianceToShow ?? -1)
      // The ends of the scale leave out the odd spike, or it would press the
      // rest of the lap into a line
      const q = (p: number) => seen[Math.round(p * (seen.length - 1))]
      return [{ channel, by, flat, lo: q(0.002), hi: q(0.998), unit: unitLabel(metric, units) }]
    })
    const use = found.filter(f => !f.flat)
    // Wheels are read against each other, so they share one scale
    const wheels = use.filter(f => wheelOf(f.channel))
    const shared = [Math.min(...wheels.map(f => f.lo)), Math.max(...wheels.map(f => f.hi))]
    return {
      onlyFlat: found.length > 0 && !use.length,
      use: use.map(f => {
        const wheel = wheelOf(f.channel), dom = group.yDomains[f.channel]
        let [lo, hi] = wheel ? shared : [f.lo, f.hi]
        const pad = Math.max((hi - lo) * 0.06, 1e-3)
        lo = typeof dom?.[0] === 'number' ? dom[0] : lo - pad
        hi = typeof dom?.[1] === 'number' ? dom[1] : hi + pad
        const across = wheel && ACROSS[f.channel.slice(2)]
        return {
          id: f.channel,
          own: {
            label: wheel ? t(wheel[1]) + (across ? `, ${t(across)}` : '')
              : OTHER[f.channel] ? t(OTHER[f.channel]) : channelLabel(f.channel),
            unit: f.unit === 'deg' ? '°' : f.unit, of: (l: LapData) => f.by.get(l.key),
            range: [lo, hi] as [number, number], digits: DIGITS[f.unit] ?? 1, signed: lo < 0 && hi > 0,
          },
        }
      }),
    }
  }, [data, group, units, a.laps, t])

  const n = tiles.use.length
  const cols = n > 4 ? (w >= 1000 ? 4 : 2) : n === 4 && w >= 700 ? 2 : 1
  const rows = Math.max(1, Math.ceil(n / cols))
  const height = Math.max(92, Math.floor((h - (rows - 1)) / rows))
  // Tyre temperatures: a column for each wheel, across the tread downwards
  const down = n > 4 && n % cols === 0
  // The corner names once, under the lowest row
  const last = (i: number) => down ? i % rows === rows - 1 : i >= n - cols
  const lanes = useMemo(() => tiles.use.map((u, i): Lane[] =>
    [{ ...u, height: height - HEAD - (last(i) ? FOOT : 0) }]), [tiles, height, cols])

  return (
    <div ref={ref} className="pw-scroll">
      {ready && !a.loading && a.laps.length > 0 && !n && (
        <Empty>{t('noDataSession').replace('%label%', translateChannelLabel(group.label, t))}
          {tiles.onlyFlat && <><br />{t('noDataVariance').replace('%label%', translateChannelLabel(group.label, t))}</>}</Empty>
      )}
      {h > 0 && n > 0 && (
        <div className="pw-grid-tiles" style={{
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: height,
          ...(down && { gridTemplateRows: `repeat(${rows}, ${height}px)`, gridAutoFlow: 'column' }),
        }}>
          {tiles.use.map((u, i) => (
            <div key={u.id}>
              <LaneChart a={a} lanes={lanes[i]} labelWidth={0} head={HEAD} dots grid axis={last(i) ? FOOT : 0} zoom={zoom} keys={i === 0} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ChannelsPage({ a, zoom, labels }: PageProps & { labels: string[] }) {
  const t = useT()
  const setActiveTabLabel = useSessionStore(s => s.setActiveTabLabel)
  const [label, setLabel] = useState(labels[0])
  const group = CHANNEL_GROUPS.find(g => g.label === label)!
  return <>
    <div className="pw-bar is-tabs">
      <div className="pw-tabs" role="tablist">
        {labels.map(l => (
          <button key={l} role="tab" aria-selected={l === label} onClick={() => { setLabel(l); setActiveTabLabel(l) }}>{translateChannelLabel(l, t)}</button>
        ))}
      </div>
      <span className="pw-tabs-legend"><Legend a={a} /></span>
    </div>
    <ChannelGrid key={label} a={a} zoom={zoom} group={group} />
  </>
}

// ── Setup ────────────────────────────────────────────────────────────────────
function SetupPage() {
  const t = useT()
  const { sessions, selectedLapKeys } = useSessionStore()
  const [onlyDiff, setOnlyDiff] = useState(false)
  // Laps of one session were driven on one setup, so it stands there once
  const ids = [...new Set(selectedLapKeys.map(k => parseLapKey(k).sessionId))]
  const yaml = useSessionYaml(ids)
  const ready = ids.every(id => yaml[id])
  const setups = useMemo(() => ready ? ids.map(id => parseCarSetup(yaml[id])) : [], [ids.join(), ready])
  const sections = useMemo(() => setups.length ? buildSections(setups[0]) : [], [setups])

  if (!ids.length) return <Empty>{t('selectLapsCompare')}</Empty>
  if (!ready) return <Empty>{t('loadingSetup')}</Empty>
  if (!sections.length) return <Empty>{t('noSetupData')}</Empty>

  const several = ids.length > 1
  const values = (p: Param) => setups.map(s => getVal(s, p.path))
  const differs = (p: Param) => { const v = values(p); return v.some(x => x !== v[0]) }
  const blocks = sections.flatMap(sec => sec.subsections.map(sub => ({
    key: `${sec.name}/${sub.name}`, section: fmtKey(sec.name), name: sub.name ? fmtKey(sub.name) : '',
    params: several && onlyDiff ? sub.params.filter(differs) : sub.params,
  }))).filter(b => b.params.length)
  const lapsOf = (id: string) => selectedLapKeys.flatMap((k, i) => {
    const p = parseLapKey(k)
    return p.sessionId === id ? [{ n: p.lapNumber, i }] : []
  })
  return <>
    <div className="pw-bar is-low px-3.5 gap-5">
      {ids.map(id => (
        <span key={id} className="flex items-center gap-2">
          <span className="x-num text-[15px]">{fmtDate(sessions.find(s => s.id === id)?.date ?? '')}</span>
          {lapsOf(id).map(l => <span key={l.i} style={{ color: inkOf(l.i) }}>{t('lapN').replace('%n%', String(l.n))}</span>)}
        </span>
      ))}
      {!several && selectedLapKeys.length > 1 && <span className="x-sub truncate">{t('setupSame')}</span>}
      {several && <button className="pw-chip ml-auto" aria-pressed={onlyDiff} onClick={() => setOnlyDiff(v => !v)}>{t('setupOnlyDiff')}</button>}
    </div>
    <div className="pw-scroll">
      {!blocks.length && <Empty>{t('setupNoDiff')}</Empty>}
      <div className="pw-setup" style={{ columnWidth: 270 + 84 * (ids.length - 1) }}>
        {blocks.map(b => (
          <section key={b.key}>
            <h3>{b.name || b.section}{b.name && <small>{b.section}</small>}</h3>
            {b.params.map(p => {
              const v = values(p), same = v.every(x => x === v[0])
              return (
                <div key={p.name}>
                  <span>{fmtKey(p.name)}</span>
                  {v.map((x, i) => <b key={i} className="x-num" style={same ? undefined : { color: inkOf(lapsOf(ids[i])[0].i) }}>{x}</b>)}
                </div>
              )
            })}
          </section>
        ))}
      </div>
    </div>
  </>
}

// ── Engineer ─────────────────────────────────────────────────────────────────
function EngineerPage({ a, zoom }: PageProps) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const show = useShow({ a, zoom })
  const worst = [...a.losses].sort((x, y) => y.loss - x.loss).filter(c => c.loss >= 0.01).slice(0, 6)
  return (
    <div className="pw-cols is-engineer">
      <Pane title={t('dataSays')}>
        <div className="pw-scroll">
          {!a.cmp && a.ref && <p className="pw-hint">{t('pickSecond')}</p>}
          {a.ref && worst.map(c => (
            <button key={c.id + c.pct} className="pw-say" onClick={() => show(c.pct - 0.04, c.pct + 0.04)}>
              <span>{cornerSentence(t, c, a.ref!.lapNumber, units)}</span>
              <b className="x-num" style={{ color: inkOf(a.cmp?.colorIndex ?? 0) }}>{fmtSigned(c.loss)}</b>
            </button>
          ))}
        </div>
      </Pane>
      <Pane><div className="pw-chat"><AutoFeedback /><ChatThread bare /></div></Pane>
    </div>
  )
}

// ── Which one ────────────────────────────────────────────────────────────────
export function Empty({ children }: { children: ReactNode }) {
  return <p className="x-empty flex-1 text-[15px]">{children}</p>
}

export default function PitPage({ view, a, zoom }: PageProps & { view: string }) {
  const p = { a, zoom }
  const groups = VIEWS.find(v => v.id === view)?.groups ?? []
  return (
    <div className="pw-view" data-testid={`page-${view}`}>
      {view === 'delta' && <DeltaPage {...p} />}
      {view === 'laps' && <LapsPage />}
      {view === 'events' && <EventsPage />}
      {view === 'braking' && <BrakingPage {...p} />}
      {view === 'corners' && <CornersPage {...p} />}
      {view === 'gg' && <GgPage {...p} />}
      {(view === 'tyres' || view === 'chassis') && <ChannelsPage {...p} labels={groups} />}
      {view === 'setup' && <SetupPage />}
      {view === 'engineer' && <EngineerPage {...p} />}
    </div>
  )
}

/** The stretch of the lap all charts show. Leaving a page leaves its zoom. */
export function usePitZoom(view: string): Zoom {
  const zoom = useState<Domain>(FULL)
  useEffect(() => { zoom[1](FULL) }, [view])
  return zoom
}

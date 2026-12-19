import { Fragment } from 'react'
import { useSessionStore, getLapColor, lapKey, parseLapKey } from '@/store/session'
import { useT } from '@/lib/i18n'
import { fmtDate } from '@/layouts/parts'
import { fmtLap, type SessionSectors } from '@/lib/lapAnalysis'

/** Sessions whose laps can stand beside the active one's: the same circuit, in
 *  any car. The active one leads. */
export function useComparable() {
  const { sessions, activeSessionId, selectedLapKeys } = useSessionStore()
  const active = sessions.find(s => s.id === activeSessionId) ?? sessions[0]
  if (!active) return []
  const chosen = new Set(selectedLapKeys.map(k => parseLapKey(k).sessionId))
  return [active, ...sessions.filter(s => s !== active && (s.track === active.track || chosen.has(s.id)))]
}

/** Up to this many sectors are written out; more become one small bar each */
const WRITTEN = 3

export const mark = (v: number | undefined, best: number) =>
  !v || !(best > 0) ? '' : v - best < 5e-4 ? 'best' : v - best <= 0.2 ? 'good' : ''

/** Laps with their sectors: violet for the best of the session, green for
 *  within two tenths of it. Click a lap to compare it. */
export default function TimingTable({ sectors, box, maxWritten = WRITTEN }: {
  sectors: Map<string, SessionSectors>; box: 'round' | 'square'; maxWritten?: number
}) {
  const t = useT()
  const { selectedLapKeys, toggleLap } = useSessionStore()
  const groups = useComparable()
  const most = Math.max(0, ...groups.map(s => sectors.get(s.id)?.best.length ?? 0))
  const written = most <= maxWritten

  return (
    <table className="x-timing" data-testid="timing">
      <thead>
        <tr>
          <th scope="col">{t('lapShort')}</th>
          {written
            ? Array.from({ length: most }, (_, i) => <th scope="col" key={i}>S{i + 1}</th>)
            : <th scope="col" className="is-left">{t('sectors')}</th>}
          <th scope="col">{t('lapTableTime')}</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((s, gi) => {
          const laps = s.laps.filter(l => l.is_valid)
          const fastest = Math.min(...laps.filter(l => l.lap_time > 10).map(l => l.lap_time))
          const sec = sectors.get(s.id)
          return (
            <Fragment key={s.id}>
              {gi > 0 && <tr className="x-timing-group"><td colSpan={9}>{s.car}, {fmtDate(s.date)}</td></tr>}
              {laps.map(l => {
                const key = lapKey(s.id, l.lap_number)
                const ci = selectedLapKeys.indexOf(key), on = ci >= 0
                const times = sec?.byLap.get(l.lap_number) ?? []
                return (
                  <tr key={key} data-on={on || undefined} onClick={() => toggleLap(s.id, l.lap_number)}>
                    <th scope="row">
                      <button aria-pressed={on} onClick={e => { e.stopPropagation(); toggleLap(s.id, l.lap_number) }}>
                        <span className={`x-box ${box}`}
                          style={on ? { borderColor: getLapColor(ci), background: getLapColor(ci) } : undefined} />
                        <span className="x-num">{l.lap_number}</span>
                      </button>
                    </th>
                    {written
                      ? Array.from({ length: most }, (_, i) => (
                        <td key={i} className="x-num" data-mark={mark(times[i], sec?.best[i] ?? 0)}>
                          {times[i] > 0 ? times[i].toFixed(2) : '–'}
                        </td>
                      ))
                      : <td className="x-bars" title={times.map((v, i) => `S${i + 1}  ${v.toFixed(2)}`).join('\n')}>
                          <span>{times.map((v, i) => <i key={i} data-mark={mark(v, sec?.best[i] ?? 0)} />)}</span>
                        </td>}
                    <td className="x-num x-time" data-mark={l.lap_time === fastest ? 'best' : ''}>
                      {l.lap_time > 10 ? fmtLap(l.lap_time) : '–'}
                    </td>
                  </tr>
                )
              })}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useSessionStore, lapKey } from '@/store/session'
import { useT } from '@/lib/i18n'
import { speedFromMps, speedUnit } from '@/lib/units'

interface LapEvent {
  lap_number: number
  at: number
  session_time: number
  lap_dist_pct: number
  kind: string
  corner: string | null
  magnitude: number
  duration: number
  speed: number
}

export type EventKind = 'lockup' | 'wheelspin' | 'offTrack' | 'abs' | 'missedShift'
export const KINDS: EventKind[] = ['lockup', 'wheelspin', 'offTrack', 'abs', 'missedShift']
/** ABS starts hidden, every run. In a car that has it there is an engagement
 *  per braking zone — 175 over eighteen laps of the Nordschleife — which would
 *  bury the thirty entries that mean something. Its card still shows the count,
 *  and one click brings it in for as long as the app is open. */
const DEFAULT_HIDDEN = ['abs']

/** Colour per kind, dark and light. Kept away from the lap colours so an event
 *  is never mistaken for a lap. */
export const TINT: Record<string, string> = {
  lockup: 'text-rose-500',
  wheelspin: 'text-amber-500',
  offTrack: 'text-violet-500',
  abs: 'text-teal-500',
  missedShift: 'text-sky-500',
}

/** How far before the moment itself the jump lands. Landing on the peak shows
 *  the aftermath — the wheel already locked, the car already off. A second of
 *  run-up is what makes it possible to see how it happened. */
const LEAD_IN_S = 1

const fmtAt = (t: number) =>
  `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`

/** What happened in the session, which kinds are shown, and how to go and watch
 *  one. Apart from the page, because the pit wall lays it out differently. */
export function useEvents() {
  const t = useT()
  const {
    sessions, activeSessionId, selectedLapKeys, setSelectedLapKeys,
    setCrosshairTime,
  } = useSessionStore()
  const [events, setEvents] = useState<LapEvent[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(DEFAULT_HIDDEN))

  const session = sessions.find(s => s.id === activeSessionId) ?? sessions[0]

  // Laps iRacing timed in full. Events on the others are kept — an out-lap from
  // the garage can still contain the spin of the session — but marked, because
  // they behave differently: those laps are not offered anywhere else in the
  // app, so comparing one against another is not possible.
  const timed = useMemo(
    () => new Set((session?.laps ?? []).filter(l => l.is_valid).map(l => l.lap_number)),
    [session],
  )

  // Jumping to an event shows that car alone; the selection the rest of the app
  // was working with — normally the two fastest laps — is put back on the way
  // out. Without this, walking down the list leaves five or six cars on track.
  // Captured on the first render that has a selection at all: opening the tab
  // while the session is still loading would otherwise remember nothing and
  // put nothing back.
  const enteredWith = useRef<string[] | null>(null)
  if (enteredWith.current === null && selectedLapKeys.length > 0) {
    enteredWith.current = selectedLapKeys
  }
  useEffect(() => () => {
    const before = enteredWith.current
    if (before) useSessionStore.getState().setSelectedLapKeys(before)
  }, [])

  useEffect(() => {
    if (!session) return
    let cancelled = false
    setLoading(true)
    setError(null)
    invoke<LapEvent[]>('get_lap_events', { sessionId: session.id })
      .then(rows => { if (!cancelled) setEvents(rows) })
      .catch(e => { if (!cancelled) setError(String(e)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [session?.id])

  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const e of events) c[e.kind] = (c[e.kind] ?? 0) + 1
    return c
  }, [events])

  const shown = useMemo(
    () => events.filter(e => !hidden.has(e.kind)),
    [events, hidden],
  )

  // Places the driver hits repeatedly are worth more than one-offs: anything
  // within a percent of the lap counts as the same corner.
  const repeats = useMemo(() => {
    const buckets = new Map<string, LapEvent[]>()
    for (const e of shown) {
      const key = `${e.kind}|${Math.round(e.lap_dist_pct * 100)}`
      const arr = buckets.get(key)
      arr ? arr.push(e) : buckets.set(key, [e])
    }
    return [...buckets.values()]
      .filter(g => g.length > 1)
      .sort((a, b) => b.length - a.length)
      .slice(0, 3)
  }, [shown])

  const toggleKind = (k: string) => setHidden(prev => {
    const next = new Set(prev)
    next.has(k) ? next.delete(k) : next.add(k)
    return next
  })

  const jumpTo = (e: LapEvent) => {
    // Only the car that caused it: an event is about one lap, and leaving the
    // others on track makes it impossible to see which one did the thing.
    // The crosshair is measured from the start of a lap rather than from the
    // session, so `at` is the value that lines up with the traces.
    const at = Math.max(0, e.at - LEAD_IN_S)
    setSelectedLapKeys([lapKey(session!.id, e.lap_number)])
    setCrosshairTime(at)
    // And run from there, so the moment plays out rather than waiting to be
    // scrubbed into. The 3D viewer owns playback, hence the event.
    window.dispatchEvent(new CustomEvent('sre-play-from', { detail: at }))
  }

  return {
    timed, hidden, toggleKind, counts, shown, repeats, jumpTo,
    label: (k: string) => t(`event_${k}` as never) as string,
    /** What to say instead of the events, if there are none to show */
    message: !session ? t('noSessionLoaded') : loading && !events.length ? t('lapTableLoading') : error,
  }
}
export type EventsModel = ReturnType<typeof useEvents>

export function EventGrid({ model }: { model: EventsModel }) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const { shown, timed, jumpTo, label } = model
  const su = speedUnit(units)
  return (
    <table className="w-full text-xs tabular-nums">
      <thead>
        <tr className="bg-secondary/40 border-b border-border text-[11px] text-foreground/80">
          <th className="px-2 py-2 text-left font-semibold">{t('lapTableLap')}</th>
          <th className="px-2 py-2 text-right font-semibold">{t('eventAt')}</th>
          <th className="px-2 py-2 text-right font-semibold border-l border-border">{t('eventRound')}</th>
          <th className="px-2 py-2 text-left font-semibold border-l border-border">{t('eventWhat')}</th>
          <th className="px-2 py-2 text-left font-semibold">{t('eventWheel')}</th>
          <th className="px-2 py-2 text-right font-semibold border-l border-border">{t('eventHow')}</th>
          <th className="px-2 py-2 text-right font-semibold">{t('eventFor')}</th>
          <th className="px-2 py-2 text-right font-semibold border-l border-border">{t('lapTableVmax')}</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((e, i) => {
          const full = timed.has(e.lap_number)
          return (
          <tr
            key={`${e.session_time}-${e.kind}-${i}`}
            onClick={() => jumpTo(e)}
            title={full ? t('eventJump') : t('eventUntimedLap')}
            className={`border-b border-border/40 last:border-0 cursor-pointer odd:bg-secondary/15 hover:bg-secondary/40 transition-colors ${
              full ? '' : 'text-muted-foreground'
            }`}
          >
            <td className="px-2 py-1.5 text-left font-semibold">
              {e.lap_number}
              {!full && <span className="text-[9px] font-normal opacity-70 ml-1">{t('eventUntimed')}</span>}
            </td>
            <td className="px-2 py-1.5 text-right">{fmtAt(e.at)}</td>
            <td className="px-2 py-1.5 text-right border-l border-border">
              {(e.lap_dist_pct * 100).toFixed(1)}<span className="opacity-45 text-[10px] ml-0.5">%</span>
            </td>
            <td className={`px-2 py-1.5 text-left font-semibold border-l border-border ${TINT[e.kind]}`}>
              {label(e.kind)}
            </td>
            <td className="px-2 py-1.5 text-left text-muted-foreground">{e.corner ?? ''}</td>
            <td className="px-2 py-1.5 text-right border-l border-border">
              {/* Slip for a wheel, seconds for an excursion — the unit
                  differs by kind, so it is spelled out on every row */}
              {e.kind === 'offTrack' || e.kind === 'abs'
                ? <>{e.magnitude.toFixed(1)}<span className="opacity-45 text-[10px] ml-0.5">s</span></>
                : <>{e.magnitude.toFixed(0)}<span className="opacity-45 text-[10px] ml-0.5">%</span></>}
            </td>
            <td className="px-2 py-1.5 text-right">
              {e.duration.toFixed(2)}<span className="opacity-45 text-[10px] ml-0.5">s</span>
            </td>
            <td className="px-2 py-1.5 text-right border-l border-border">
              {speedFromMps(e.speed, units).toFixed(0)}
              <span className="opacity-45 text-[10px] ml-0.5">{su}</span>
            </td>
          </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export default function EventLog() {
  const t = useT()
  const model = useEvents()
  const { hidden, toggleKind, counts, shown, repeats, jumpTo, label, message } = model
  if (message) {
    return <div className="flex-1 flex items-center justify-center">
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-background">

      {/* One card per kind, doubling as the filter */}
      <div className="grid gap-2 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
        {KINDS.map(k => (
          <button
            key={k}
            onClick={() => toggleKind(k)}
            className={`bg-card rounded-xl border shadow-sm p-3 min-w-0 text-left transition-colors ${
              hidden.has(k) ? 'border-border opacity-40' : 'border-border hover:bg-secondary/40'
            }`}
          >
            <p className="text-muted-foreground text-[10px] font-medium uppercase tracking-wide truncate">
              {label(k)}
            </p>
            <p className={`font-bold text-base mt-0.5 leading-tight tabular-nums ${TINT[k]}`}>
              {counts[k] ?? 0}
            </p>
          </button>
        ))}
      </div>

      {/* Somewhere the same thing keeps happening */}
      {repeats.length > 0 && (
        <div className="bg-card rounded-xl border border-border shadow-sm px-4 py-3">
          <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground mb-1.5">
            {t('eventRepeats')}
          </p>
          <div className="space-y-1">
            {repeats.map(g => (
              <button
                key={`${g[0].kind}-${g[0].lap_dist_pct}`}
                onClick={() => jumpTo(g[0])}
                className="w-full flex items-center gap-2 text-xs hover:bg-secondary/40 rounded px-1.5 py-1 transition-colors text-left"
              >
                <span className={`font-semibold ${TINT[g[0].kind]}`}>{label(g[0].kind)}</span>
                <span className="text-muted-foreground">
                  {t('eventAtPct').replace('%pct%', (g[0].lap_dist_pct * 100).toFixed(0))}
                </span>
                <span className="ml-auto tabular-nums text-muted-foreground">
                  {t('eventTimes').replace('%n%', String(g.length))}
                  {' · '}
                  {g.map(e => `L${e.lap_number}`).join(' ')}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="bg-card rounded-xl border border-border shadow-sm px-4 py-8 flex items-center justify-center">
          <p className="text-sm text-muted-foreground">{t('eventNone')}</p>
        </div>
      ) : (
        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <EventGrid model={model} />
          </div>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">{t('eventHint')}</p>
    </div>
  )
}

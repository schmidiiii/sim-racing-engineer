import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSessionStore, getLapColor } from '@/store/session'
import { useReplayStore, onPlayhead } from '@/store/replay'
import { useT, type TKey } from '@/lib/i18n'
import { speedFromMps, speedUnit, type UnitSystem } from '@/lib/units'
import { inkOf, seekTo, type Lane } from '@/layouts/LaneChart'
import TimingTable from '@/layouts/TimingTable'
import { fmtDate, Icon, isTyping, SessionList, useOpenFiles } from '@/layouts/parts'
import { VIEWS } from '@/layouts/views'
import {
  cornerAt, fmtSigned, pctAt, timeAt, type CornerLoss, type LapAnalysis, type SessionSectors,
} from '@/lib/lapAnalysis'

// What both pit walls are made of: the one with the replay as a page, and the
// one that always shows it

/** One function key per page: the ten views, then the replay and the engineer */
const KEYS: { id: string; label: TKey }[] = [
  ...VIEWS.map(v => ({ id: v.id, label: v.label })),
  { id: 'replay', label: 'replay3d' },
  { id: 'engineer', label: 'engineerShort' },
]

/** How the height is shared out; the whole stack always fills the column */
export const SHARES: [Lane['id'], number][] = [
  ['delta', 78], ['speed', 190], ['throttle', 106], ['brake', 118], ['gear', 90], ['steering', 106],
]
export const BAR = 44, AXIS = 30, KEYS_HEIGHT = 60

/** An element's size, kept up to date */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

/** F1 to F12 open a page, [ and ] step through them, L opens the lap analysis */
export function usePitKeys(view: string, pick: (id: string) => void) {
  const now = useRef({ view, pick })
  now.current = { view, pick }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || useSessionStore.getState().lapMapFullscreen) return
      if (!isTyping(e) && (e.key === 'l' || e.key === 'L')) {
        useSessionStore.getState().setLapMapFullscreen(true)
        e.preventDefault()
        return
      }
      const n = /^F(\d+)$/.exec(e.key)?.[1]
      const step = isTyping(e) ? 0 : e.key === ']' ? 1 : e.key === '[' ? -1 : 0
      const at = n ? Number(n) - 1
        : step ? (KEYS.findIndex(k => k.id === now.current.view) + step + KEYS.length) % KEYS.length : -1
      if (!KEYS[at]) return
      now.current.pick(KEYS[at].id)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function KeyBar({ view, pick }: { view: string; pick: (id: string) => void }) {
  const t = useT()
  return (
    <nav className="pw-keys" aria-label={t('views')}>
      {KEYS.map((k, i) => (
        <button key={k.id} aria-current={view === k.id ? 'page' : undefined} onClick={() => pick(k.id)}>
          <span className="x-num text-[12px]">F{i + 1}</span><span className="text-base font-semibold truncate">{t(k.label)}</span>
        </button>
      ))}
    </nav>
  )
}

/** The laps of the session, what the colours mean, and the other sessions */
export function Laps({ sectors, maxWritten }: { sectors: Map<string, SessionSectors>; maxWritten?: number }) {
  const t = useT()
  const { sessions, activeSessionId } = useSessionStore()
  const session = sessions.find(s => s.id === activeSessionId) ?? sessions[0]
  const openFiles = useOpenFiles()
  const [ref, { w }] = useSize<HTMLDivElement>()
  return <>
    <div className="pw-bar pl-3.5">
      <span className="flex-1 x-num text-[15px]">{session ? fmtDate(session.date) : ''}</span>
      <button className="pw-load" onClick={openFiles}><Icon name="plus" size={15} width={2} />{t('loadFilesBtn')}</button>
    </div>
    <div ref={ref} className="flex-1 min-h-0 overflow-y-auto">
      <TimingTable sectors={sectors} box="square" maxWritten={maxWritten && w >= 360 ? maxWritten : undefined} />
      {session && (
        <p className="flex gap-4 px-3.5 py-2.5 text-[13px] x-sub">
          <span><b data-mark="best">{t('violet')}</b> {t('violetMeans')}</span>
          <span><b data-mark="good">{t('green')}</b> {t('greenMeans')}</span>
        </p>
      )}
    </div>
    {sessions.length > 1 && <div className="pw-sessions"><SessionList /></div>}
  </>
}

export function Position({ a }: { a: LapAnalysis }) {
  const el = useRef<HTMLSpanElement>(null)
  const units = useSessionStore(s => s.units)
  useEffect(() => onPlayhead(time => {
    if (!el.current || !a.focus) return
    const p = pctAt(a.focus, time), c = cornerAt(a.corners, p), miles = units === 'imperial'
    const at = a.trackLength ? `${(p * a.trackLength / (miles ? 1609.344 : 1000)).toFixed(2)} ${miles ? 'mi' : 'km'}` : ''
    el.current.textContent = [c && [c.id, c.name].filter(Boolean).join(' '), at].filter(Boolean).join('   ')
  }), [a, units])
  return <span ref={el} className="pw-position ml-auto min-w-0 overflow-hidden text-ellipsis x-num whitespace-pre" data-testid="position" />
}

/** The selected laps in their colours; click one to look at it */
export function Legend({ a }: { a: LapAnalysis }) {
  const t = useT()
  const setFocusKey = useReplayStore(s => s.setFocusKey)
  return <>
    {a.laps.map(l => (
      <button key={l.key} className="pw-legend" aria-pressed={l === a.focus} onClick={() => setFocusKey(l.key)}>
        <i style={{ background: getLapColor(l.colorIndex) }} />{t('lapN').replace('%n%', String(l.lapNumber))}
      </button>
    ))}
    {!!a.focus?.abs.some(v => v > 0.5) && <span className="pw-legend pw-abs"><i className="is-band" />ABS</span>}
  </>
}

/** Where the compared lap loses, dearest corner first. Click one to go there,
 *  `lead` seconds early. */
export function LossList({ a, lead }: { a: LapAnalysis; lead: number }) {
  const t = useT()
  const { cmp, focus } = a
  if (!cmp) return !a.loading && a.ref ? <p className="px-3.5 py-3 x-sub leading-snug">{t('pickSecond')}</p> : null
  const costly = [...a.losses].sort((x, y) => y.loss - x.loss).filter(c => c.loss > 0.004).slice(0, 12)
  return <>
    <div className="pw-bar is-low px-3.5"><span className="pw-title">{t('lossInLap').replace('%n%', String(cmp.lapNumber))}</span></div>
    <div className="min-h-0 overflow-y-auto" data-testid="losses">
      {costly.map(c => (
        <button key={c.id + c.pct} className="pw-loss" onClick={() => { if (focus) seekTo(Math.max(0, timeAt(focus, c.pct) - lead)) }}>
          {a.corners.some(x => x.id) && <span className="x-num x-sub text-[13px] w-9 shrink-0 text-left">{c.id}</span>}
          <span className="flex-1 truncate text-left text-[15px]">{c.name ?? t('cornerN').replace('%n%', c.id.slice(1))}</span>
          <span className="x-num" style={{ color: inkOf(cmp.colorIndex) }}>{fmtSigned(c.loss)}</span>
        </button>
      ))}
    </div>
  </>
}

/** What the traces say about a corner */
export function cornerSentence(t: ReturnType<typeof useT>, c: CornerLoss, refLap: number, units: UnitSystem) {
  const diff = Math.round(speedFromMps(c.minLap, units)) - Math.round(speedFromMps(c.minRef, units))
  return t(diff < 0 ? 'noteSlower' : diff > 0 ? 'noteFaster' : 'noteSame')
    .replace('%c%', c.name ?? t('cornerN').replace('%n%', c.id.slice(1)))
    .replace('%v%', `${Math.abs(diff)} ${speedUnit(units)}`)
    .replace('%n%', String(refLap))
}

/** One sentence about the corner that costs most */
function Note({ a }: { a: LapAnalysis }) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const worst = a.losses.reduce<CornerLoss | null>((x, c) => !x || c.loss > x.loss ? c : x, null)
  if (!worst || worst.loss < 0.01 || !a.ref) return null
  return <p className="leading-snug text-[15px]" data-testid="note">{cornerSentence(t, worst, a.ref.lapNumber, units)}</p>
}

export function EngineerNote({ a, ask }: { a: LapAnalysis; ask: () => void }) {
  const t = useT()
  return (
    <div className="pw-note px-3.5 py-3 flex flex-col gap-2 shrink-0">
      <span className="pw-title">{t('engineerShort')}</span>
      <Note a={a} />
      <button className="pw-ask" onClick={ask}>{t('askMore')}</button>
    </div>
  )
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSessionStore, parseLapKey } from '@/store/session'
import { useReplayStore, movePlayhead } from '@/store/replay'
import { useT } from '@/lib/i18n'
import Logo from '@/components/Logo'
import Replay3DViewer from '@/components/Replay3DViewer'
import LaneChart, { type Lane } from '@/layouts/LaneChart'
import TrackGlyph, { modesHeight } from '@/layouts/TrackGlyph'
import { useComparable } from '@/layouts/TimingTable'
import { AppMenu, Icon, Popover, WindowButtons, type Chrome } from '@/layouts/parts'
import PitPage, { usePitZoom } from '@/layouts/pitPages'
import { AXIS, BAR, EngineerNote, KeyBar, Laps, Legend, LossList, Position, SHARES, usePitKeys, useSize } from '@/layouts/pitParts'
import { VIEWS } from '@/layouts/views'
import { fmtLap, useLapAnalysis, useSectors, type LapAnalysis } from '@/lib/lapAnalysis'

// ── Header ───────────────────────────────────────────────────────────────────
function Cell({ label, children, best, wide, name }: {
  label: string; children: ReactNode; best?: boolean; wide?: boolean
  /** May be cut short where room is tight; a time may not */
  name?: boolean
}) {
  return (
    <div className={`pw-cell ${wide ? 'pw-wide' : ''} ${name ? 'is-name' : ''}`} data-tauri-drag-region>
      <span className="x-sub text-[13px]" data-tauri-drag-region>{label}</span>
      <span className="x-num text-[15px]" data-mark={best ? 'best' : undefined} data-tauri-drag-region>{children}</span>
    </div>
  )
}

/** The figures over the selected laps, worked out as the classic sidebar does */
function useSelection() {
  const { sessions, selectedLapKeys } = useSessionStore()
  const times: number[] = []
  for (const k of selectedLapKeys) {
    const { sessionId, lapNumber } = parseLapKey(k)
    const lap = sessions.find(s => s.id === sessionId)?.laps.find(l => l.lap_number === lapNumber)
    if (lap?.is_valid && lap.lap_time > 10) times.push(lap.lap_time)
  }
  if (times.length < 2) return null
  const best = Math.min(...times), mean = times.reduce((x, y) => x + y, 0) / times.length
  const dev = Math.sqrt(times.reduce((x, y) => x + (y - mean) ** 2, 0) / times.length)
  return { consistency: Math.max(0, Math.min(100, 100 - dev / best * 800)), spread: Math.max(...times) - best }
}

export function PitwallHeader({ chrome }: { chrome: Chrome }) {
  const t = useT()
  const { sessions, activeSessionId, loading, error } = useSessionStore()
  const active = sessions.find(s => s.id === activeSessionId) ?? sessions[0]
  const sectors = useSectors(active ? [active.id] : [])
  const best = Math.min(...(active?.laps ?? []).filter(l => l.is_valid && l.lap_time > 10).map(l => l.lap_time))
  const ideal = active ? sectors.get(active.id)?.ideal ?? 0 : 0
  const sel = useSelection()
  return (
    <header className="pw-header" data-tauri-drag-region>
      <div className="pw-logo" data-tauri-drag-region><Logo className="pw-logo-img" /></div>
      {active ? <>
        <Cell name label={t('track')}>{active.track}</Cell>
        <Cell name label={t('car')}>{active.car}</Cell>
        {isFinite(best) && <Cell label={t('lapTableBest')} best>{fmtLap(best)}</Cell>}
        {ideal > 0 && <Cell label={t('idealLap')}>{fmtLap(ideal)}</Cell>}
        {sel && <Cell wide label={t('consistencyScore')}>{sel.consistency.toFixed(1)} %</Cell>}
        {sel && <Cell wide label={t('lapSpread')}>+{sel.spread.toFixed(3)}</Cell>}
      </> : <Cell label={t('track')}>{t(error ? 'errorLoadingFile' : loading ? 'loading' : 'noSessionLoaded')}</Cell>}
      <span className="flex-1" data-tauri-drag-region />
      <Popover wrap="flex" align="right" button={(isOpen, toggle) => (
        <button className="pw-icon" onClick={toggle} aria-expanded={isOpen} aria-label={t('menu')} title={t('menu')}><Icon name="menu" /></button>
      )}>{close => <AppMenu chrome={chrome} close={close} />}</Popover>
      <button className="pw-icon" onClick={chrome.toggleDark} aria-label={t('toggleTheme')} title={t('toggleTheme')}>
        <Icon name={chrome.dark ? 'sun' : 'moon'} />
      </button>
      <WindowButtons className="pw-icon pw-win" />
    </header>
  )
}

// ── Traces ───────────────────────────────────────────────────────────────────
function Traces({ a, title }: { a: LapAnalysis; title: string }) {
  const [box, { h }] = useSize<HTMLDivElement>()
  const two = !!a.cmp
  const lanes = useMemo((): Lane[] => {
    const use = SHARES.filter(([id]) => two || id !== 'delta'), sum = use.reduce((x, [, v]) => x + v, 0)
    const room = Math.max(300, h - BAR - AXIS)
    return use.map(([id, v]) => ({ id, height: Math.floor(v / sum * room) }))
  }, [h, two])
  return (
    <div ref={box} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
      <div className="pw-bar gap-5 px-3.5">
        <span className="pw-title">{title}</span>
        <Legend a={a} />
        <Position a={a} />
      </div>
      {h > 0 && <LaneChart a={a} lanes={lanes} labelWidth={116} follow dots grid axis={AXIS} />}
    </div>
  )
}

// ── The page ─────────────────────────────────────────────────────────────────
/** The timing screen without a replay of its own: F11 opens it as a page */
export default function Pitwall() {
  const a = useLapAnalysis()
  const t = useT()
  const { crosshairTime, setActiveTabLabel, setZoomDomain } = useSessionStore()
  const api = useReplayStore(s => s.api)
  const loadedKeys = useReplayStore(s => s.loadedKeys)
  const [view, setView] = useState('general')
  // Watching an event leaves the event log standing behind the replay: closing
  // it would put back the laps that were selected before
  const [fromEvents, setFromEvents] = useState<number | null>(null)
  const groups = useComparable()
  const sectors = useSectors(groups.map(s => s.id))
  const eventsBehind = view === 'replay' && fromEvents != null
  const shown = eventsBehind ? 'events' : view
  const zoom = usePitZoom(shown)

  const pick = (id: string) => {
    setView(id)
    setFromEvents(null)
    setZoomDomain(null)
    const v = VIEWS.find(x => x.id === id)
    if (v) setActiveTabLabel(v.groups[0])
  }
  useEffect(() => { setActiveTabLabel('General') }, [])
  usePitKeys(view, pick)

  // Without the replay on screen the crosshair of the charts is the playhead
  useEffect(() => { if (!api && crosshairTime != null) movePlayhead(crosshairTime) }, [api, crosshairTime])

  // "Play from here" in the event log: the replay is on another page, so open
  // it and pass the wish on once its scene stands
  useEffect(() => {
    const on = (e: Event) => {
      if (useReplayStore.getState().api) return
      setFromEvents((e as CustomEvent<number>).detail)
      setView('replay')
    }
    window.addEventListener('sre-play-from', on)
    return () => window.removeEventListener('sre-play-from', on)
  }, [])
  const passed = useRef<number | null>(null)
  useEffect(() => {
    if (fromEvents == null) { passed.current = null; return }
    if (!api || !loadedKeys.length || passed.current === fromEvents) return
    passed.current = fromEvents
    window.dispatchEvent(new CustomEvent('sre-play-from', { detail: fromEvents }))
  }, [fromEvents, api, loadedKeys])

  const [sideRef, side] = useSize<HTMLElement>()

  return (
    <div className="pw-page" data-testid="pitwall">
      <div className="pw-main">
        <section className="pw-edge-r flex flex-col min-h-0"><Laps sectors={sectors} /></section>

        <section className="pw-edge-r flex flex-col min-h-0 min-w-0">
          {view === 'general' && <Traces a={a} title={t('tabGeneral')} />}
          {view === 'replay' && <div className="relative flex-1 min-h-0"><Replay3DViewer /></div>}
          {shown !== 'general' && shown !== 'replay' && (
            <div className={`flex-1 min-h-0 flex-col ${eventsBehind ? 'hidden' : 'flex'}`} key={shown}><PitPage view={shown} a={a} zoom={zoom} /></div>
          )}
        </section>

        <section ref={sideRef} className="flex flex-col min-h-0 min-w-0">
          <div className="pw-edge-b shrink-0">
            <TrackGlyph a={a} width={side.w} height={Math.round(Math.min(side.h * 0.4, side.w * 1.2)) + modesHeight(side.w)} stroke={2.5} />
          </div>
          <LossList a={a} lead={view === 'replay' ? 2.5 : 0} />
          <EngineerNote a={a} ask={() => pick('engineer')} />
        </section>
      </div>
      <KeyBar view={view} pick={pick} />
    </div>
  )
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useSessionStore, getLapColor } from '@/store/session'
import { useReplayStore, onPlayhead } from '@/store/replay'
import { useT, type TKey } from '@/lib/i18n'
import { speedFromMps, speedUnit } from '@/lib/units'
import Replay3DViewer from '@/components/Replay3DViewer'
import TraceGroup from '@/components/TraceGroup'
import AutoFeedback from '@/components/AutoFeedback'
import ChatThread from '@/components/ChatThread'
import LaneChart, { gearText, inkOf, seekTo, type Lane } from '@/layouts/LaneChart'
import TrackGlyph, { modesHeight } from '@/layouts/TrackGlyph'
import TimingTable, { useComparable } from '@/layouts/TimingTable'
import { AppMenu, fmtDate, Icon, isTyping, Popover, SessionList, useOpenFiles, WindowButtons, type Chrome } from '@/layouts/parts'
import { CAMERAS, Clock, SPEEDS } from '@/layouts/transport'
import { VIEWS } from '@/layouts/views'
import {
  cornerAt, deltaAt, fmtLap, fmtSigned, pctAt, timeAt, useLapAnalysis, useSectors, valueAt, type LapAnalysis,
} from '@/lib/lapAnalysis'

type Mode = '3d' | 'split' | 'data'
const MODES: [Mode, TKey][] = [['3d', 'mode3d'], ['split', 'modeSplit'], ['data', 'modeData']]
const storedMode = (): Mode => {
  try {
    const v = localStorage.getItem('srStageMode')
    return v === '3d' || v === 'data' ? v : 'split'
  } catch { return 'split' }
}

/** Shared by the header, which stands above the Live page too, and the stage */
interface StageState { engineer: boolean; cards: boolean; set: (p: { engineer?: boolean; cards?: boolean }) => void }
const useStage = create<StageState>(set => ({ engineer: false, cards: false, set }))

/** "+ Load file(s)…" without the plus, where an icon already says it */
const noPlus = (s: string) => s.replace(/^\+\s*/, '')

// ── Header ───────────────────────────────────────────────────────────────────
export function StageHeader({ chrome }: { chrome: Chrome }) {
  const t = useT()
  const { sessions, activeSessionId, loading, error } = useSessionStore()
  const active = sessions.find(s => s.id === activeSessionId) ?? sessions[0]
  const { api, cameraMode, cameraMoved, openWheel } = useReplayStore()
  const { engineer, cards, set } = useStage()
  const openFiles = useOpenFiles()
  return (
    <header className="sg-header" data-tauri-drag-region>
      <div className="sg-card sg-bar sg-home" data-tauri-drag-region>
        <span className="sg-brand" data-tauri-drag-region>Sim Racing Engineer</span>
      </div>

      <Popover wrap="sg-card min-w-0" button={(isOpen, toggle) => (
        <button className="sg-session" onClick={toggle} aria-expanded={isOpen} data-testid="session">
          <span className="min-w-0">
            <span className="block font-semibold truncate">{active?.track ?? t(loading ? 'loading' : 'noSessionLoaded')}</span>
            <span className="block text-[13px] x-sub truncate">
              {error ? t('errorLoadingFile') : active ? `${active.car}, ${fmtDate(active.date)}` : noPlus(t('loadFiles'))}
            </span>
          </span>
          <Icon name="down" size={16} width={2} />
        </button>
      )}>
        {close => (
          <div className="w-80 p-2">
            <SessionList close={close} />
            <button className="x-pop-row" onClick={() => { close(); openFiles() }}>
              <Icon name="plus" size={16} />{noPlus(t('loadFiles'))}
            </button>
          </div>
        )}
      </Popover>

      <span className="flex-1 self-stretch" data-tauri-drag-region />

      <div className="sg-card sg-bar">
        <div className="sg-seg" role="group" aria-label={t('camera')}>
          {CAMERAS.map(([m, k]) => (
            <button key={m} aria-pressed={cameraMode === m} disabled={!api} onClick={() => api?.setCameraMode(m)}>
              {t(m === 'cockpit' && openWheel ? 'camHalo' : k)}
            </button>
          ))}
          {cameraMoved && (
            <button onClick={() => api?.resetCamera()} title={t('resetCamera')} aria-label={t('resetCamera')}>
              <Icon name="reset" size={16} width={2} />
            </button>
          )}
        </div>
      </div>

      <div className="sg-card sg-bar">
        <button className="sg-icon" onClick={openFiles} aria-label={noPlus(t('loadFiles'))} title={noPlus(t('loadFiles'))}><Icon name="plus" /></button>
        <button className="sg-icon" aria-pressed={cards} onClick={() => set({ cards: !cards })} aria-label={t('cardsToggle')} title={t('cardsToggle')}><Icon name="weather" /></button>
        <button className="sg-icon" aria-pressed={engineer} onClick={() => set({ engineer: !engineer })} aria-label={t('aiCoach')} title={t('aiCoach')}><Icon name="chat" /></button>
        <button className="sg-icon" onClick={chrome.toggleDark} aria-label={t('toggleTheme')} title={t('toggleTheme')}><Icon name={chrome.dark ? 'sun' : 'moon'} /></button>
        <Popover align="right" button={(isOpen, toggle) => (
          <button className="sg-icon" onClick={toggle} aria-expanded={isOpen} aria-label={t('menu')} title={t('menu')}><Icon name="menu" /></button>
        )}>{close => <AppMenu chrome={chrome} close={close} />}</Popover>
      </div>

      {'__TAURI_INTERNALS__' in window && <div className="sg-card sg-bar"><WindowButtons className="sg-win" /></div>}
    </header>
  )
}

// ── What the car is doing ────────────────────────────────────────────────────
function Readout({ a }: { a: LapAnalysis }) {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const els = useRef<Record<string, HTMLElement | null>>({})
  const keep = (k: string) => (el: HTMLElement | null) => { els.current[k] = el }
  const { focus, ref, deltas, corners, trackLength } = a

  useEffect(() => onPlayhead(time => {
    if (!focus) return
    const p = pctAt(focus, time), e = els.current
    const put = (k: string, v: string) => { const el = e[k]; if (el && el.textContent !== v) el.textContent = v }
    const c = cornerAt(corners, p), miles = units === 'imperial'
    const len = trackLength / (miles ? 1609.344 : 1000)
    put('corner', c ? c.name ?? t('cornerN').replace('%n%', c.id.slice(1)) : '')
    put('dist', len ? t('distOf').replace('%a%', (p * len).toFixed(2)).replace('%b%', len.toFixed(2)) + (miles ? ' mi' : ' km') : '')
    put('speed', String(Math.round(speedFromMps(valueAt(focus, 'speed', p), units))))
    put('gear', focus.gear.length ? gearText(valueAt(focus, 'gear', p)) : '–')
    for (const k of ['brake', 'throttle'] as const) {
      const el = e[k]
      if (el) el.style.transform = `scaleX(${valueAt(focus, k, p).toFixed(3)})`
    }
    if (focus !== ref) put('delta', `${fmtSigned(deltaAt(deltas.get(focus.key), p))} s`)
  }), [a, units, t])

  if (!focus) return null
  return (
    <section className="sg-card sg-readout" aria-label={t('readout')} data-testid="readout">
      <div className="sg-where">
        <div ref={keep('corner')} className="font-bold text-base leading-6 h-6 truncate" />
        <div ref={keep('dist')} className="text-[13px] x-sub whitespace-nowrap" />
      </div>
      <div className="flex items-baseline gap-1.5">
        <span ref={keep('speed')} className="sg-speed" /><span className="x-sub">{speedUnit(units)}</span>
      </div>
      <div className="flex items-baseline gap-1.5">
        <span className="x-sub">{t('laneGear')}</span><span ref={keep('gear')} className="sg-gear" />
      </div>
      <div className="sg-pedals">
        <span>{t('laneBrake')}</span><i><b ref={keep('brake')} style={{ background: 'var(--x-brake)' }} /></i>
        <span>{t('laneThrottle')}</span><i><b ref={keep('throttle')} style={{ background: 'var(--x-good)' }} /></i>
      </div>
      <div className="text-right">
        {focus !== ref && ref ? <>
          <div className="text-[12px] x-sub whitespace-nowrap">{t('toLap').replace('%n%', String(ref.lapNumber))}</div>
          <div ref={keep('delta')} className="sg-delta" style={{ color: inkOf(focus.colorIndex) }} />
        </> : <>
          <div className="text-[12px] x-sub whitespace-nowrap">{t('lapN').replace('%n%', String(focus.lapNumber))}</div>
          <div className="sg-delta">{fmtLap(focus.lapTime, 2)}</div>
        </>}
      </div>
    </section>
  )
}

/** Header and its margins; the gap round everything; the deck's own bar */
const HEAD = 88, EDGE = 20, BAR = 60
/** The engineer's panel, which takes the place of the map */
const PANEL = 384

// ── The page ─────────────────────────────────────────────────────────────────
export default function Stage() {
  const t = useT()
  const a = useLapAnalysis()
  const { setActiveTabLabel, setZoomDomain } = useSessionStore()
  const { api, playing, playbackSpeed, setFocusKey } = useReplayStore()
  const { engineer, cards, set } = useStage()
  const [mode, setModeState] = useState<Mode>(storedMode)
  const [view, setView] = useState('general')
  const general = view === 'general'
  const groups = useComparable()
  const sectors = useSectors(groups.map(s => s.id))
  const ideal = groups[0] ? sectors.get(groups[0].id)?.ideal ?? 0 : 0

  const [winH, setWinH] = useState(window.innerHeight)
  const [narrow, setNarrow] = useState(window.innerWidth < 1300)
  useEffect(() => {
    const on = () => { setWinH(window.innerHeight); setNarrow(window.innerWidth < 1300) }
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  const deckRef = useRef<HTMLElement>(null)
  const [deckH, setDeckH] = useState(300)
  useLayoutEffect(() => {
    const el = deckRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setDeckH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pick = (id: string) => {
    setView(id)
    setZoomDomain(null)
    setActiveTabLabel(VIEWS.find(v => v.id === id)!.groups[0])
    // A page of its own needs the room that 3D mode does not give
    if (id !== 'general' && mode === '3d') setModeState('split')
  }
  const setMode = (m: Mode) => {
    if (m === '3d' && !general) pick('general')
    setModeState(m)
    try { localStorage.setItem('srStageMode', m) } catch { /* storage blocked */ }
  }
  useEffect(() => { setActiveTabLabel('General') }, [])

  const stepRef = useRef<(by: number) => void>(() => {})
  stepRef.current = by => pick(VIEWS[(VIEWS.findIndex(v => v.id === view) + by + VIEWS.length) % VIEWS.length].id)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== '[' && e.key !== ']') || isTyping(e) || useSessionStore.getState().lapMapFullscreen) return
      stepRef.current(e.key === ']' ? 1 : -1)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The lanes give way on a low window, so that the replay keeps its share
  const scale = Math.max(0.66, Math.min(1.25, winH / 900))
  const lanes = useMemo((): Lane[] => {
    const lane = (id: Lane['id'], h: number): Lane => ({ id, height: Math.round(h * scale) })
    if (mode === '3d') return [lane('speed', 62)]
    return [
      ...(a.cmp ? [lane('delta', 46)] : []),
      lane('speed', 96), lane('throttle', 48), lane('brake', 48),
      ...(mode === 'data' ? [lane('gear', 42), lane('steering', 46)] : []),
    ]
  }, [mode, scale, !!a.cmp])

  // A page of its own in data mode takes everything under the header
  const full = mode === 'data' && !general
  const bodyH = full ? winH - HEAD - EDGE - BAR : Math.round((winH - HEAD) * 0.5)
  const insets = useMemo(() => full
    ? { top: 0, right: 0, bottom: 0, left: 0 }
    : { top: HEAD, left: 316, right: engineer ? EDGE + PANEL + 12 : 282, bottom: deckH + EDGE + 150 }, [deckH, full, engineer])

  const costly = [...a.losses].sort((x, y) => y.loss - x.loss).filter(c => c.loss > 0.004).slice(0, 8)

  return (
    <div className="absolute inset-0 overflow-hidden" data-testid="stage">
      <Replay3DViewer bare={{ insets, followKey: a.focus?.key ?? null, cards: cards && !full && !(engineer && narrow) }} />

      <div className="sg-front">
        {!full && (
          <div className="sg-row">
            <aside className="sg-card sg-laps">
              <div className="flex items-baseline justify-between px-3.5 pt-3 pb-1.5">
                <span className="font-bold text-[15px]">{t('tabLaps')}</span>
                {ideal > 0 && <span className="text-[13px] x-sub" title={t('idealSectors')}>{t('idealLap')} {fmtLap(ideal)}</span>}
              </div>
              <div className="sg-scroll"><TimingTable sectors={sectors} box="round" /></div>
            </aside>

            <div className="sg-middle"><Readout a={a} /></div>

            {engineer ? <div className="flex-none" style={{ width: PANEL }} /> : <aside className="sg-card sg-track">
              <div className="flex justify-center shrink-0">
                <TrackGlyph a={a} width={226} height={Math.round(186 * Math.min(1, scale)) + modesHeight(226)} />
              </div>
              {a.cmp ? <>
                <div className="px-4 pt-0.5 pb-1 text-[13px] x-sub shrink-0">{t('lossInLap').replace('%n%', String(a.cmp.lapNumber))}</div>
                <div className="sg-scroll pb-1.5" data-testid="losses">
                  {costly.map(c => (
                    <button key={c.id + c.pct} className="sg-loss"
                      onClick={() => { if (a.focus) seekTo(Math.max(0, timeAt(a.focus, c.pct) - 2.5)) }}>
                      {a.corners.some(x => x.id) && <span className="x-sub text-[13px] w-6 shrink-0 text-left">{c.id.slice(1)}</span>}
                      <span className="flex-1 font-semibold truncate text-left">{c.name ?? t('cornerN').replace('%n%', c.id.slice(1))}</span>
                      <span className="font-bold" style={{ color: inkOf(a.cmp!.colorIndex) }}>{fmtSigned(c.loss)}</span>
                    </button>
                  ))}
                </div>
              </> : !a.loading && a.ref && <p className="px-4 pt-1 pb-3 text-[13px] x-sub leading-snug">{t('pickSecond')}</p>}
            </aside>}
          </div>
        )}

        <section ref={deckRef} className="sg-card sg-deck" aria-label={t('telemetry')}
          style={full && engineer ? { marginRight: PANEL + 12 } : undefined}>
          <div className="sg-deck-bar">
            <button className="sg-play" disabled={!api} onClick={() => api?.togglePlay()}
              aria-label={t(playing ? 'pause' : 'play')} title={t(playing ? 'pause' : 'play')}>
              <Icon name={playing ? 'pause' : 'play'} size={19} width={2.6} />
            </button>
            <Clock className="sg-clock" />
            <button className="sg-rate" disabled={!api} title={t('playbackSpeed')} aria-label={t('playbackSpeed')}
              onClick={() => api?.setPlaybackSpeed(SPEEDS[(SPEEDS.indexOf(playbackSpeed) + 1) % SPEEDS.length])}>{playbackSpeed}×</button>
            <nav className="sg-tabs" aria-label={t('views')} onWheel={e => { e.currentTarget.scrollLeft += e.deltaY || e.deltaX }}>
              {VIEWS.map(v => (
                <button key={v.id} className="sg-tab sm" aria-current={v.id === view ? 'page' : undefined} ref={el => { if (v.id === view) el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) }} onClick={() => pick(v.id)}>{t(v.label)}</button>
              ))}
            </nav>
            <span className="sg-legend">
              {a.laps.map(l => (
                <button key={l.key} aria-pressed={l === a.focus} onClick={() => setFocusKey(l.key)} title={t('cameraFollow')}>
                  <i style={{ background: getLapColor(l.colorIndex) }} />{l.lapNumber}
                </button>
              ))}
            </span>
            <div className="sg-seg" role="group" aria-label={t('split')}>
              {MODES.map(([m, k]) => <button key={m} aria-pressed={m === mode} onClick={() => setMode(m)}>{t(k)}</button>)}
            </div>
          </div>
          {general
            ? <div className="px-4 pb-1.5"><LaneChart a={a} lanes={lanes} labelWidth={132} /></div>
            : <div className="x-view flex flex-col" style={{ height: bodyH }} key={view}>
                <TraceGroup only={VIEWS.find(v => v.id === view)!.groups} />
              </div>}
        </section>
      </div>

      {engineer && (
        <aside className="sg-card sg-engineer" style={{ width: PANEL, bottom: full ? EDGE : deckH + EDGE + 12 }}>
          <AutoFeedback />
          <div className="flex items-center justify-between pl-4 pr-2 pt-2">
            <span className="font-bold text-[15px]">{t('aiCoach')}</span>
            <button className="sg-icon" onClick={() => set({ engineer: false })} aria-label={t('collapse')}><Icon name="close" size={16} width={2} /></button>
          </div>
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden px-4 pb-4 pt-1 gap-2"><ChatThread /></div>
        </aside>
      )}
    </div>
  )
}

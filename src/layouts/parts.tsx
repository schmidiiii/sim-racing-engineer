import { useEffect, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useSessionStore } from '@/store/session'
import { useLayoutStore, LAYOUTS, type AppLayout } from '@/store/layout'
import { useAiStore, LANGUAGES, type Language } from '@/store/ai'
import { useT, type TKey } from '@/lib/i18n'

/** What every layout's header needs from the app around it */
export interface Chrome {
  dark: boolean
  toggleDark: () => void
  openSettings: () => void
  openFeedback: () => void
}

// ── Icons ────────────────────────────────────────────────────────────────────
const ICONS = {
  play: <path d="M7 5l12 7-12 7z" fill="currentColor" stroke="none" />,
  pause: <path d="M8 5v14M16 5v14" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chat: <path d="M4 5h16v11H10l-4 4v-4H4z" />,
  moon: <path d="M19 14.5A7.5 7.5 0 1 1 9.5 5a6 6 0 0 0 9.5 9.500z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600l1.400 1.400M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400" /></>,
  menu: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>,
  down: <path d="M6 9l6 6 6-6" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  reset: <path d="M5 12a7 7 0 1 0 2-5M5 4v4h4" />,
  weather: <><path d="M7 18h10a3.500 3.500 0 0 0 .5-7A5.500 5.500 0 0 0 7 9.500 4.300 4.300 0 0 0 7 18z" /></>,
  wheel: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 11h5.5M15 11h5.5M12 14.5v6" /><circle cx="12" cy="11.5" r="2.8" /></>,
  lock: <><rect x="5.5" y="11" width="13" height="9" rx="1" /><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" /></>,
  unlock: <><rect x="5.5" y="11" width="13" height="9" rx="1" /><path d="M8.5 11V7a3.5 3.5 0 0 1 6.8-1.2" /></>,
  check: <path d="M5 12.500l4.500 4.500L19 7.500" />,
} as const
export function Icon({ name, size = 18, width = 1.7 }: { name: keyof typeof ICONS; size?: number; width?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 block">{ICONS[name]}</svg>
  )
}

// ── Window buttons ───────────────────────────────────────────────────────────
export function WindowButtons({ className }: { className: string }) {
  const t = useT()
  if (!('__TAURI_INTERNALS__' in window)) return null
  const win = getCurrentWindow()
  const items: [TKey, string, () => void][] = [
    ['winMinimize', 'M1 5h8', () => win.minimize()],
    ['winMaximize', 'M1 1h8v8H1z', () => win.toggleMaximize()],
    ['winClose', 'M1 1l8 8M9 1L1 9', () => win.close()],
  ]
  return <>{items.map(([k, d, run]) => (
    <button key={k} onClick={run} aria-label={t(k)} className={`${className} ${k === 'winClose' ? 'is-close' : ''}`}>
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1"><path d={d} /></svg>
    </button>
  ))}</>
}

// ── Something that opens under a button ──────────────────────────────────────
export function Popover({ button, children, align = 'left', wrap = '' }: {
  button: (open: boolean, toggle: () => void) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right'
  wrap?: string
}) {
  const [isOpen, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isOpen) return
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [isOpen])
  return (
    <div ref={ref} className={`relative ${wrap}`}>
      {button(isOpen, () => setOpen(o => !o))}
      {isOpen && <div className={`x-pop ${align === 'right' ? 'right-0' : 'left-0'}`}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

const LAYOUT_NAMES: Record<AppLayout, [TKey, TKey]> = {
  classic: ['layoutClassic', 'layoutClassicHint'],
  stage: ['layoutStage', 'layoutStageHint'],
  pitwall: ['layoutPitwall', 'layoutPitwallHint'],
  pitwall3d: ['layoutPitwall3d', 'layoutPitwall3dHint'],
}

/** For the classic header, in the dress of the language picker beside it */
export function LayoutSelect({ className }: { className: string }) {
  const t = useT()
  const { layout, setLayout } = useLayoutStore()
  return (
    <div className="relative">
      <select value={layout} onChange={e => setLayout(e.target.value as AppLayout)} title={t('layout')}
        aria-label={t('layout')} className={className}>
        {LAYOUTS.map(l => <option key={l} value={l} className="bg-popover text-foreground">{t(LAYOUT_NAMES[l][0])}</option>)}
      </select>
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground text-[10px]">▾</span>
    </div>
  )
}

/** Layout, language and everything else the classic header shows as buttons */
export function AppMenu({ chrome, close }: { chrome: Chrome; close: () => void }) {
  const t = useT()
  const { layout, setLayout } = useLayoutStore()
  const { language, setLanguage } = useAiStore()
  const { autoLoad, setAutoLoad } = useSessionStore()
  return (
    <div className="w-72 p-2">
      <div className="x-pop-label">{t('layout')}</div>
      {LAYOUTS.map(l => (
        <button key={l} className="x-pop-row" aria-pressed={l === layout} onClick={() => { close(); setLayout(l) }}>
          <span className="flex-1 min-w-0">
            <span className="block font-semibold">{t(LAYOUT_NAMES[l][0])}</span>
            <span className="block text-[12px] x-sub leading-snug">{t(LAYOUT_NAMES[l][1])}</span>
          </span>
          {l === layout && <Icon name="check" size={16} width={2.2} />}
        </button>
      ))}
      <div className="x-pop-line" />
      <label className="x-pop-row">
        <span className="flex-1">{t('language')}</span>
        <select value={language} onChange={e => setLanguage(e.target.value as Language)}
          className="bg-transparent text-right font-semibold focus:outline-none cursor-pointer">
          {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
            <option key={code} value={code} className="bg-popover text-foreground">{name}</option>
          ))}
        </select>
      </label>
      <label className="x-pop-row">
        <span className="flex-1">{t('autoLoadFiles')}</span>
        <input type="checkbox" checked={autoLoad} onChange={e => setAutoLoad(e.target.checked)} className="w-4 h-4 accent-current" />
      </label>
      <div className="x-pop-line" />
      <button className="x-pop-row" onClick={() => { close(); chrome.openSettings() }}>{t('settings')}</button>
      <button className="x-pop-row" onClick={() => { close(); chrome.openFeedback() }}>{t('feedback')}</button>
      <button className="x-pop-row" onClick={() => {
        close()
        const url = 'https://ko-fi.com/schmidiiii/donate'
        invoke('open_url', { url }).catch(() => window.open(url, '_blank', 'noopener,noreferrer'))
      }}>{t('donate')}</button>
    </div>
  )
}

// ── Sessions ─────────────────────────────────────────────────────────────────
export function useOpenFiles() {
  const loadFiles = useSessionStore(s => s.loadFiles)
  return async () => {
    const picked = await open({ multiple: true, filters: [{ name: 'iRacing Telemetry', extensions: ['ibt'] }] })
    if (!picked) return
    const paths = Array.isArray(picked) ? picked : [picked]
    if (paths.length) await loadFiles(paths)
  }
}

export const fmtDate = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso.slice(0, 10)
}

export function SessionList({ close }: { close?: () => void }) {
  const t = useT()
  const { sessions, activeSessionId, setActiveSessionId, removeSession } = useSessionStore()
  return <>{sessions.map(s => (
    <div key={s.id} className="x-session group" data-on={s.id === activeSessionId || undefined}>
      <button className="flex-1 min-w-0 text-left" onClick={() => { setActiveSessionId(s.id); close?.() }} title={s.file_path}>
        <span className="block font-semibold truncate">{s.track}</span>
        <span className="block text-[13px] x-sub truncate">{s.car}</span>
      </button>
      <span className="text-[12px] x-sub x-num shrink-0">{fmtDate(s.date)}</span>
      <button className="x-remove" onClick={() => removeSession(s.id)} aria-label={t('removeSession')} title={t('removeSession')}>
        <Icon name="close" size={13} width={2.2} />
      </button>
    </div>
  ))}</>
}

/** Where the replay is not mounted, the crosshair is the only playhead */
export const isTyping = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'range' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

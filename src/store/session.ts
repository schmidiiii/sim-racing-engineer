import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'
import type { UnitSystem } from '@/lib/units'

export interface Lap {
  lap_number: number
  lap_time: number
  is_valid: boolean
  start_sample: number
  end_sample: number
}

export interface Channel {
  name: string
  description: string
  unit: string
  var_type: string
}

export interface Session {
  id: string
  file_path: string
  track: string
  /** iRacing's id for track *and* layout — keys the stored centreline */
  track_id: number | null
  /** The driver this file recorded, when the session listed them */
  driver: string | null
  car: string
  date: string
  tick_rate: number
  record_count: number
  laps: Lap[]
  /** iRacing's own sector lines as fractions of a lap, starting at 0. The count
   *  varies with track length — five at Imola, twelve on the Nordschleife. */
  sector_starts: number[]
  /** Litres the tank holds, or null when the session never said */
  fuel_capacity: number | null
  available_channels: Channel[]
}

export interface LapChannelData {
  lap_number: number
  channel: string
  samples: number[]
  timestamps: number[]
}

// Lap key uniquely identifies a lap across sessions: "sessionId:lapNumber"
export const lapKey = (sessionId: string, lapNumber: number) => `${sessionId}:${lapNumber}`
export const parseLapKey = (key: string): { sessionId: string; lapNumber: number } => {
  const idx = key.lastIndexOf(':')
  return { sessionId: key.slice(0, idx), lapNumber: parseInt(key.slice(idx + 1)) }
}

// No amber and no orange anywhere in here: amber marks ABS inside the brake
// trace, and a lap wearing the same colour would make its own trace look like
// an ABS section. Teal and rose keep the first two places, which is what almost
// every comparison uses.
//
// The rest are spread round the colour wheel and ordered so each new lap lands
// as far as it can from those already picked. Indigo, violet and sky sat within
// a few degrees of each other and of teal, fuchsia next to rose: with five or
// more laps selected half of them looked the same, on the cars most of all.
const LAP_COLORS = [
  '#64AAB2', // Teal
  '#F43F5E', // Rose
  '#84CC16', // Lime
  '#9333EA', // Purple
  '#2563EB', // Blue
  // Mid grey rather than white: the colour is also text on the light theme
  '#64748B', // Slate
  '#059669', // Green
  '#EC4899', // Pink
]

export const getLapColor = (colorIndex: number) => LAP_COLORS[colorIndex % LAP_COLORS.length]

interface SessionStore {
  sessions: Session[]
  activeSessionId: string | null
  setActiveSessionId: (id: string) => void
  removeSession: (id: string) => void
  selectedLapKeys: string[]
  loading: boolean
  error: string | null
  crosshairTime: number | null
  setCrosshairTime: (t: number | null) => void
  zoomDomain: [number, number] | null
  setZoomDomain: (domain: [number, number] | null) => void
  sidebarMapExpanded: boolean
  setSidebarMapExpanded: (v: boolean) => void
  activeTabLabel: string
  setActiveTabLabel: (label: string) => void
  autoLoad: boolean
  setAutoLoad: (v: boolean) => void
  units: UnitSystem
  setUnits: (v: UnitSystem) => void
  lapMapFullscreen: boolean
  setLapMapFullscreen: (v: boolean) => void
  loadLatest: () => Promise<void>
  loadFiles: (paths: string[]) => Promise<void>
  toggleLap: (sessionId: string, lapNumber: number) => void
  /** Replace the whole selection at once. The event log shows one car at a
   *  time and puts the old selection back on the way out, which toggling one
   *  lap after another cannot express. */
  setSelectedLapKeys: (keys: string[]) => void
  lapColorIndex: (key: string) => number
}

export const MAX_ACTIVE_SESSIONS = 5

function pickDefaultLaps(sessions: Session[], existingKeys: string[]): string[] {
  // Pick the 2 fastest valid laps from the last MAX_ACTIVE_SESSIONS sessions
  const keys: string[] = []
  const recent = sessions.slice(-MAX_ACTIVE_SESSIONS)
  for (const session of recent) {
    const best2 = session.laps
      .filter(l => l.is_valid && l.lap_time > 10)
      .sort((a, b) => a.lap_time - b.lap_time)
      .slice(0, 2)
    for (const lap of best2) {
      const k = lapKey(session.id, lap.lap_number)
      if (!existingKeys.includes(k)) keys.push(k)
    }
  }
  return keys
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  selectedLapKeys: [],
  loading: false,
  error: null,
  crosshairTime: null,
  setCrosshairTime: (t) => set({ crosshairTime: t }),

  zoomDomain: null,
  setZoomDomain: (domain) => set({ zoomDomain: domain }),

  sidebarMapExpanded: true,
  setSidebarMapExpanded: (v) => set({ sidebarMapExpanded: v }),

  activeTabLabel: 'General',
  setActiveTabLabel: (label) => set({ activeTabLabel: label }),

  autoLoad: localStorage.getItem('srAutoLoad') !== 'false',
  setAutoLoad: (v) => { localStorage.setItem('srAutoLoad', String(v)); set({ autoLoad: v }) },

  // Metric unless explicitly switched — telemetry itself stays SI either way
  units: (localStorage.getItem('srUnits') === 'imperial' ? 'imperial' : 'metric') as UnitSystem,
  setUnits: (v) => { localStorage.setItem('srUnits', v); set({ units: v }) },

  lapMapFullscreen: false,
  setLapMapFullscreen: (v) => set({ lapMapFullscreen: v }),

  setActiveSessionId: (id) => {
    const { sessions } = get()
    const session = sessions.find(s => s.id === id)
    if (!session) return
    // Picking a session always starts from its own two fastest laps, whatever
    // was selected before. The two gestures mean different things: choosing a
    // session says "show me this one", and ticking a lap says "and this as
    // well" — which still works across every session on the circuit, in any car.
    const newKeys = session.laps
      .filter(l => l.is_valid && l.lap_time > 10)
      .sort((a, b) => a.lap_time - b.lap_time)
      .slice(0, 2)
      .map(l => lapKey(id, l.lap_number))
    set({ activeSessionId: id, selectedLapKeys: newKeys })
  },

  removeSession: (id) => {
    const { sessions, activeSessionId, selectedLapKeys } = get()
    const remaining = sessions.filter(s => s.id !== id)
    const cleanedKeys = selectedLapKeys.filter(k => !k.startsWith(id + ':'))
    const newActive = activeSessionId === id
      ? (remaining[0]?.id ?? null)
      : activeSessionId
    set({ sessions: remaining, selectedLapKeys: cleanedKeys, activeSessionId: newActive })
  },

  loadLatest: async () => {
    set({ loading: true, error: null })
    try {
      const session = await invoke<Session>('get_latest_session')
      const keys = pickDefaultLaps([session], [])
      set({
        sessions: [session],
        selectedLapKeys: keys,
        activeSessionId: session.id,
        loading: false,
      })
    } catch (e) {
      set({ error: String(e), loading: false })
    }
  },

  loadFiles: async (paths: string[]) => {
    set({ loading: true, error: null })
    try {
      const loaded = await Promise.all(
        paths.map(path => invoke<Session>('load_session', { path }))
      )
      set(s => {
        const existingIds = new Set(s.sessions.map(x => x.id))
        const merged = [...s.sessions, ...loaded.filter(x => !existingIds.has(x.id))]
        // Always switch to the newly loaded session — no cross-session auto-selection.
        // The user can manually add laps from other sessions if track+car match.
        const newKeys = pickDefaultLaps(loaded, [])
        return {
          sessions: merged,
          selectedLapKeys: newKeys,
          activeSessionId: loaded[0]?.id ?? s.activeSessionId,
          loading: false,
        }
      })
    } catch (e) {
      set({ error: String(e), loading: false })
    }
  },

  setSelectedLapKeys: (keys) => set({ selectedLapKeys: keys }),

  toggleLap: (sessionId: string, lapNumber: number) => {
    const key = lapKey(sessionId, lapNumber)
    const { selectedLapKeys, sessions } = get()
    if (selectedLapKeys.includes(key)) {
      set({ selectedLapKeys: selectedLapKeys.filter(k => k !== key) })
      return
    }
    // Cross-session guard: the same circuit, and that is all. Two cars round
    // the same track share a lap distance, which is what every comparison in
    // the app is built on — the delta, the traces, the track map. Two circuits
    // share nothing, and laying one over the other says nothing at all.
    //
    // Checked before the session cap — otherwise dropping the oldest session
    // would let an incompatible lap slip in.
    const target = sessions.find(s => s.id === sessionId)
    if (target) {
      const otherIds = new Set(selectedLapKeys.map(k => parseLapKey(k).sessionId).filter(id => id !== sessionId))
      for (const otherId of otherIds) {
        const other = sessions.find(s => s.id === otherId)
        if (other && other.track !== target.track) return
      }
    }
    // Cap active sessions at MAX_ACTIVE_SESSIONS — adding a lap from a new session drops the oldest session's laps
    const activeSessionIds = [...new Set(selectedLapKeys.map(k => parseLapKey(k).sessionId))]
    if (!activeSessionIds.includes(sessionId) && activeSessionIds.length >= MAX_ACTIVE_SESSIONS) {
      const oldest = activeSessionIds[0]
      const trimmed = selectedLapKeys.filter(k => parseLapKey(k).sessionId !== oldest)
      set({ selectedLapKeys: [...trimmed, key] })
      return
    }
    set({ selectedLapKeys: [...selectedLapKeys, key] })
  },

  lapColorIndex: (key: string) => {
    const { selectedLapKeys } = get()
    const idx = selectedLapKeys.indexOf(key)
    return idx >= 0 ? idx : selectedLapKeys.length
  },
}))

import { create } from 'zustand'

/** How the analysis page is laid out. `classic` is the app as it always was,
 *  `stage` puts the 3D replay behind everything, `pitwall` is a timing screen
 *  and `pitwall3d`, the default, the same screen with the replay always in view. */
export type AppLayout = 'classic' | 'stage' | 'pitwall' | 'pitwall3d'
export const LAYOUTS: AppLayout[] = ['classic', 'stage', 'pitwall', 'pitwall3d']

const KEY = 'srLayout'
const read = (): AppLayout => {
  try {
    const v = localStorage.getItem(KEY) as AppLayout
    return LAYOUTS.includes(v) ? v : 'pitwall3d'
  } catch { return 'pitwall3d' }
}

const SIZE = 'srPitSize'
const clamp = (v: number) => Math.max(0.7, Math.min(1.4, v))
const readSize = () => { try { return clamp(Number(localStorage.getItem(SIZE)) || 1) } catch { return 1 } }

const READOUTS = 'srPitReadouts'
const readReadouts = () => { try { return localStorage.getItem(READOUTS) !== '0' } catch { return true } }

/** How large the picture of the pit wall's replay is against its usual size, and
 *  whether the cars' gear, speed and pedals stand in it */
export const usePitStore = create<{
  size: number; setSize: (v: number) => void
  readouts: boolean; setReadouts: (v: boolean) => void
}>(set => ({
  readouts: readReadouts(),
  setReadouts: readouts => {
    try { localStorage.setItem(READOUTS, readouts ? '1' : '0') } catch { /* storage blocked */ }
    set({ readouts })
  },
  size: readSize(),
  setSize: v => {
    const size = clamp(v)
    try { localStorage.setItem(SIZE, String(size)) } catch { /* storage blocked */ }
    set({ size })
  },
}))

const FOLLOW = 'srMapLock'
const readFollow = () => { try { return localStorage.getItem(FOLLOW) !== '0' } catch { return true } }

/** What the colours of the track map say: the line each lap took, who gains and
 *  loses, or one channel of the lap being looked at */
export type MapMode = 'laps' | 'delta' | 'speed' | 'throttle' | 'brake' | 'gear'
export const MAP_MODES: MapMode[] = ['laps', 'delta', 'speed', 'throttle', 'brake', 'gear']
const MODE = 'srMapColours'
const readMode = (): MapMode => {
  try {
    const v = localStorage.getItem(MODE) as MapMode
    return MAP_MODES.includes(v) ? v : 'laps'
  } catch { return 'laps' }
}

/** `follow`: a zoomed-in track map keeps the car in its middle and does not stay
 *  where it has been dragged to */
export const useMapStore = create<{
  follow: boolean; setFollow: (v: boolean) => void
  mode: MapMode; setMode: (v: MapMode) => void
}>(set => ({
  mode: readMode(),
  setMode: mode => {
    try { localStorage.setItem(MODE, mode) } catch { /* storage blocked */ }
    set({ mode })
  },
  follow: readFollow(),
  setFollow: follow => {
    try { localStorage.setItem(FOLLOW, follow ? '1' : '0') } catch { /* storage blocked */ }
    set({ follow })
  },
}))

export const useLayoutStore = create<{ layout: AppLayout; setLayout: (l: AppLayout) => void }>(set => ({
  layout: read(),
  setLayout: layout => {
    try { localStorage.setItem(KEY, layout) } catch { /* storage blocked */ }
    set({ layout })
  },
}))

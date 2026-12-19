import { create } from 'zustand'

export type CameraMode = 'chase' | 'cockpit' | 'front' | 'tv' | 'free' | 'track'
export type LineMode = 'lap' | 'telemetry' | 'delta'

/** The handles the 3D viewer hands out while it is mounted */
export interface ReplayApi {
  togglePlay: () => void
  /** Seconds from the start of the lap */
  seek: (t: number) => void
  resetCamera: () => void
  setPlaybackSpeed: (v: number) => void
  setCameraMode: (m: CameraMode) => void
  setLineMode: (m: LineMode) => void
}

interface ReplayStore {
  api: ReplayApi | null
  attach: (api: ReplayApi | null) => void
  // Mirrored out of the viewer, which owns them
  playing: boolean
  playbackSpeed: number
  cameraMode: CameraMode
  cameraMoved: boolean
  lineMode: LineMode
  /** Laps the scene is showing; empty while it loads */
  loadedKeys: string[]
  openWheel: boolean
  /** The lap being looked at: the camera follows it, the read-outs show it and
   *  the corner list says where it loses. null leaves the choice to the app. */
  focusKey: string | null
  setFocusKey: (k: string | null) => void
}

export const useReplayStore = create<ReplayStore>(set => ({
  api: null,
  attach: api => set(api ? { api } : { api: null, playing: false, loadedKeys: [] }),
  playing: false,
  playbackSpeed: 1,
  cameraMode: 'chase',
  cameraMoved: false,
  lineMode: 'lap',
  loadedKeys: [],
  openWheel: false,
  focusKey: null,
  setFocusKey: focusKey => set({ focusKey }),
}))

// ── The playhead ─────────────────────────────────────────────────────────────
// Where the replay stands, in seconds from the start of the lap. It moves every
// frame, so it is not state: whoever shows it subscribes and writes to the DOM.
let now = 0
const listeners = new Set<(t: number) => void>()

export const playhead = () => now

export function movePlayhead(t: number) {
  if (t === now) return
  now = t
  for (const fn of listeners) fn(t)
}

/** Calls back at once with the current position, then on every move */
export function onPlayhead(fn: (t: number) => void) {
  listeners.add(fn)
  fn(now)
  return () => { listeners.delete(fn) }
}

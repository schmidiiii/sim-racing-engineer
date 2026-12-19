import { useEffect, useRef } from 'react'
import { onPlayhead, type CameraMode, type LineMode } from '@/store/replay'
import type { TKey } from '@/lib/i18n'
import { fmtClock } from '@/lib/lapAnalysis'

// Pieces of the replay controls that the layouts with their own share

export const SPEEDS = [0.25, 0.5, 1, 2, 4]

export const CAMERAS: [CameraMode, TKey][] = [
  ['chase', 'camChase'], ['cockpit', 'camHood'], ['front', 'camFront'], ['tv', 'camTv'], ['track', 'camTrack'],
]

/** What the colour of the driving line says: its name and what it means */
export const LINES: [LineMode, TKey, TKey][] = [
  ['lap', 'lineLap', 'lineByLap'], ['telemetry', 'linePedals', 'lineByPedals'], ['delta', 'lineDelta', 'lineByDelta'],
]

export function Clock({ className }: { className?: string }) {
  const el = useRef<HTMLSpanElement>(null)
  useEffect(() => onPlayhead(time => { if (el.current) el.current.textContent = fmtClock(time) }), [])
  return <span ref={el} className={className} data-testid="clock" />
}

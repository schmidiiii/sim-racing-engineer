import { useState } from 'react'
import { useReplayStore } from '@/store/replay'
import { usePitStore } from '@/store/layout'
import { useT } from '@/lib/i18n'
import Replay3DViewer from '@/components/Replay3DViewer'
import LaneChart, { type Domain, type Lane } from '@/layouts/LaneChart'
import TrackGlyph from '@/layouts/TrackGlyph'
import { Icon } from '@/layouts/parts'
import PitReadouts, { READOUTS_HEIGHT } from '@/layouts/PitReadouts'
import { CAMERAS, Clock, LINES, SPEEDS } from '@/layouts/transport'
import { AXIS, Legend, Position, SHARES, useSize } from '@/layouts/pitParts'
import type { LapAnalysis } from '@/lib/lapAnalysis'

// The tiles of the pit wall that has the replay in it

type Zoom = [Domain, (d: Domain) => void]

// ── Replay ───────────────────────────────────────────────────────────────────
/** The gap round the scene's middle. The readouts cover the
 *  foot of the scene, so its middle moves up by half of them. */
const INSETS = { top: 8, right: 8, bottom: 8, left: 8 }
const ABOVE = { ...INSETS, bottom: READOUTS_HEIGHT + 8 }

export function Scene({ a, sizes }: { a: LapAnalysis; sizes: boolean }) {
  const t = useT()
  const { api, cameraMode, cameraMoved, lineMode, openWheel } = useReplayStore()
  const { size, setSize, readouts, setReadouts } = usePitStore()
  const [cards, setCards] = useState(false)
  return (
    <div className="pw-scene" data-testid="scene">
      <Replay3DViewer bare={{ insets: readouts ? ABOVE : INSETS, followKey: a.focus?.key ?? null, cards, flat: true }} />
      <div className="pw-cams is-top" role="group" aria-label={t('camera')}>
        {CAMERAS.map(([m, k]) => (
          <button key={m} aria-pressed={cameraMode === m} disabled={!api} onClick={() => api?.setCameraMode(m)}>
            {t(m === 'cockpit' && openWheel ? 'camHalo' : k)}
          </button>
        ))}
        <button aria-pressed={readouts} onClick={() => setReadouts(!readouts)} aria-label={t('telemetry')} title={t('telemetry')}><Icon name="wheel" size={16} /></button>
        <button aria-pressed={cards} onClick={() => setCards(c => !c)} aria-label={t('cardsToggle')} title={t('cardsToggle')}><Icon name="weather" size={16} /></button>
        {cameraMoved && (
          <button onClick={() => api?.resetCamera()} aria-label={t('resetCamera')} title={t('resetCamera')}><Icon name="reset" size={16} width={2} /></button>
        )}
      </div>
      <div className="pw-foot" style={readouts ? { marginBottom: READOUTS_HEIGHT } : undefined}>
        <div className="pw-cams is-line" role="group" aria-label={t('line')}>
          {LINES.map(([m, name, hint]) => (
            <button key={m} aria-pressed={lineMode === m} disabled={!api} title={t(hint)} onClick={() => api?.setLineMode(m)}>{t(name)}</button>
          ))}
        </div>
        {sizes && (
          <div className="pw-cams is-size" role="group" aria-label={t('sceneSize')}>
            <button onClick={() => setSize(size / 1.12)} aria-label={t('sceneSmaller')} title={t('sceneSmaller')}>−</button>
            <button onClick={() => setSize(size * 1.12)} aria-label={t('sceneLarger')} title={t('sceneLarger')}>+</button>
          </div>
        )}
      </div>
      {readouts && <PitReadouts a={a} />}
    </div>
  )
}

export function Transport({ a }: { a: LapAnalysis }) {
  const t = useT()
  const { api, playing, playbackSpeed } = useReplayStore()
  return <>
    <button className="pw-play" disabled={!api} onClick={() => api?.togglePlay()}
      aria-label={t(playing ? 'pause' : 'play')} title={t(playing ? 'pause' : 'play')}>
      <Icon name={playing ? 'pause' : 'play'} size={18} width={2.6} />
    </button>
    <Clock className="pw-clock x-num" />
    <button className="pw-rate x-num" disabled={!api} title={t('playbackSpeed')} aria-label={t('playbackSpeed')}
      onClick={() => api?.setPlaybackSpeed(SPEEDS[(SPEEDS.indexOf(playbackSpeed) + 1) % SPEEDS.length])}>{playbackSpeed}×</button>
    <Legend a={a} />
    <Position a={a} />
  </>
}

export function MapBox({ a }: { a: LapAnalysis }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden"><TrackGlyph a={a} width={w} height={h} stroke={2.5} /></div>
  )
}

// ── Traces ───────────────────────────────────────────────────────────────────
/** All traces in one stack that fills the tile. Dragged rather than followed:
 *  every move of the playhead moves the replay. `brief` leaves only the speed. */
export function Stack({ a, zoom, brief = false }: { a: LapAnalysis; zoom: Zoom; brief?: boolean }) {
  const [ref, { h }] = useSize<HTMLDivElement>()
  const room = Math.max(brief ? 60 : 170, h - AXIS)
  // Too little height for all six: the two that say least about time go
  const use = SHARES.filter(([id]) => brief ? id === 'speed' : (a.cmp || id !== 'delta') && !(room < 330 && (id === 'gear' || id === 'steering')))
  const sum = use.reduce((x, [, v]) => x + v, 0)
  const lanes: Lane[] = use.map(([id, v]) => ({ id, height: Math.floor(v / sum * room) }))
  return (
    <div ref={ref} className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${room < 560 ? 'pw-low' : ''}`}>
      {h > 0 && <LaneChart a={a} lanes={lanes} labelWidth={116} dots grid axis={AXIS} zoom={zoom} />}
    </div>
  )
}

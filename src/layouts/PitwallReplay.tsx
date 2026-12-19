import { useEffect, useState, type ReactNode } from 'react'
import { useSessionStore } from '@/store/session'
import { usePitStore } from '@/store/layout'
import { useComparable } from '@/layouts/TimingTable'
import { VIEWS } from '@/layouts/views'
import PitPage, { usePitZoom } from '@/layouts/pitPages'
import { AXIS, BAR, EngineerNote, KeyBar, KEYS_HEIGHT, Laps, LossList, usePitKeys, useSize } from '@/layouts/pitParts'
import { MapBox, Scene, Stack, Transport } from '@/layouts/pitTiles'
import { useLapAnalysis, useSectors } from '@/lib/lapAnalysis'

type Tile = 'laps' | 'scene' | 'transport' | 'map' | 'losses' | 'main' | 'keys'
interface Grid { cols: string; rows: string; areas: Tile[][] }

/** The largest 16:9 picture within a width and a height, at least 256 wide */
const pic = (w: number, h: number) => {
  const n = Math.max(16, Math.floor(Math.min(w / 16, h / 9)))
  return { w: n * 16, h: n * 9 }
}
const px = (...v: (number | string)[]) => v.map(x => typeof x === 'number' ? `${x}px` : x).join(' ')
const FILL = 'minmax(0,1fr)'

/** The replay in the middle at exactly 16:9, the laps on its left, the track
 *  and where the time goes on its right, and the page across the full width */
function grid(w: number, h: number, size: number): Grid {
  const p = pic(Math.min(w * 0.44 * size, w - 500), h * 0.5), top = Math.floor((p.h - 1) / 2)
  return {
    cols: px(FILL, p.w, FILL), rows: px(top, p.h - top - 1, BAR, FILL, KEYS_HEIGHT),
    areas: [
      ['laps', 'scene', 'map'], ['laps', 'scene', 'losses'],
      ['transport', 'transport', 'transport'], ['main', 'main', 'main'], ['keys', 'keys', 'keys'],
    ],
  }
}

/** Height of the one trace under the large replay, at least */
const BRIEF = 76 + AXIS
/** F11: the replay as large as 16:9 goes, over one low trace */
function largeGrid(w: number, h: number): Grid {
  const laps = w < 1240 ? 250 : w < 1700 ? 290 : 320
  const p = pic(w - laps, h - KEYS_HEIGHT - 1 - BAR - BRIEF - 2)
  return {
    cols: px(FILL, p.w), rows: px(p.h, BAR, FILL, KEYS_HEIGHT),
    areas: [['laps', 'scene'], ['laps', 'transport'], ['laps', 'main'], ['keys', 'keys']],
  }
}

/** The pit wall with the replay always in view. The tiles are siblings in one
 *  grid, so another page does not load the scene anew. */
export default function PitwallReplay() {
  const a = useLapAnalysis()
  const { setActiveTabLabel, setZoomDomain } = useSessionStore()
  const size = usePitStore(s => s.size)
  const [view, setView] = useState('general')
  const zoom = usePitZoom(view)
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const groups = useComparable()
  const sectors = useSectors(groups.map(s => s.id))
  const large = view === 'replay'

  const pick = (id: string) => {
    setView(id)
    setZoomDomain(null)
    const v = VIEWS.find(x => x.id === id)
    if (v) setActiveTabLabel(v.groups[0])
  }
  useEffect(() => { setActiveTabLabel('General') }, [])
  usePitKeys(view, pick)

  const g = large ? largeGrid(w, h) : grid(w, h, size)
  const shown = new Set<Tile>(g.areas.flat())
  const tile = (id: Tile, children: ReactNode, className = '') => shown.has(id) && (
    <section key={id} className={`pw-t ${className}`} style={{ gridArea: id }} data-tile={id}>{children}</section>
  )

  return (
    <div ref={ref} className="pw-page" data-testid="pitwall">
      {w > 0 && (
        <div className="pw-grid" style={{
          gridTemplateColumns: g.cols, gridTemplateRows: g.rows,
          gridTemplateAreas: g.areas.map(r => `"${r.join(' ')}"`).join(' '),
        }}>
          {tile('scene', <Scene a={a} sizes={!large} />)}
          {tile('laps', <Laps sectors={sectors} maxWritten={4} />)}
          {tile('transport', <Transport a={a} />, 'is-transport')}
          {tile('map', <MapBox a={a} />)}
          {tile('losses', <><LossList a={a} lead={2.5} /><EngineerNote a={a} ask={() => pick('engineer')} /></>, 'is-losses')}
          {tile('main', large || view === 'general'
            ? <Stack a={a} zoom={zoom} brief={large} />
            : <PitPage key={view} view={view} a={a} zoom={zoom} />)}
          {tile('keys', <KeyBar view={view} pick={pick} />)}
        </div>
      )}
    </div>
  )
}

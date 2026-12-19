import { storedTrack } from '@/lib/trackGeometry'
import official from '@/data/corners.json'

// Corner data for iRacing tracks.
// Sourced from official track guides, Wikipedia, and motorsport-reference.com.
// Two layers:
//   1. GPS lat/lon per corner  → used when available; matched against lap GPS trace
//   2. Corner count only       → used to select the N most prominent GPS curvature peaks

export interface CornerDef {
  /** As the circuit writes it: "5", "11b" — empty where it only has a name */
  turn: string
  name?: string
  lat: number
  lon: number
  /** Where round the lap it is, 0–1 */
  pct?: number
}

// ─── Count-only tracks (speed-minima detection selects deepest N corners) ──

const COUNT_DB: { key: string; layouts: Record<string, number>; default: number }[] = [
  { key: 'summit point',           layouts: { short: 7, shenandoah: 9 },      default: 10 },
  { key: 'road atlanta',           layouts: {},                                 default: 12 },
  { key: 'watkins glen',           layouts: { short: 7, boot: 11 },             default: 11 },
  { key: 'laguna seca',            layouts: {},                                 default: 11 },
  { key: 'sebring',                layouts: { club: 7 },                        default: 17 },
  { key: 'mid-ohio',               layouts: { short: 10 },                      default: 13 },
  { key: 'road america',           layouts: {},                                 default: 14 },
  { key: 'lime rock',              layouts: {},                                 default: 7  },
  { key: 'virginia international', layouts: { north: 11, south: 11, patriot: 8 }, default: 21 },
  { key: 'barber',                 layouts: {},                                 default: 17 },
  { key: 'circuit of the americas',layouts: {},                                 default: 20 },
  { key: 'sonoma',                 layouts: { short: 7 },                       default: 12 },
  { key: 'daytona',                layouts: {},                                 default: 12 },
  { key: 'indianapolis',           layouts: {},                                 default: 16 },
  { key: 'charlotte',              layouts: {},                                 default: 17 },
  { key: 'spa',                    layouts: {},                                 default: 19 },
  { key: 'nürburgring',            layouts: { sprint: 11, nordschleife: 73 },   default: 17 },
  { key: 'nurburgring',            layouts: { sprint: 11, nordschleife: 73 },   default: 17 },
  { key: 'silverstone',            layouts: { national: 10, international: 15 }, default: 18 },
  { key: 'monza',                  layouts: {},                                 default: 11 },
  { key: 'brands hatch',           layouts: { indy: 5 },                        default: 10 },
  { key: 'donington',              layouts: {},                                 default: 12 },
  { key: 'hockenheim',             layouts: { national: 13, short: 9 },         default: 17 },
  { key: 'hungaroring',            layouts: {},                                 default: 14 },
  { key: 'barcelona',              layouts: { national: 14 },                   default: 16 },
  { key: 'imola',                  layouts: {},                                 default: 19 },
  { key: 'zandvoort',              layouts: {},                                 default: 14 },
  { key: 'paul ricard',            layouts: {},                                 default: 15 },
  { key: 'mugello',                layouts: {},                                 default: 15 },
  { key: 'red bull ring',          layouts: {},                                 default: 10 },
  { key: 'zolder',                 layouts: {},                                 default: 10 },
  { key: 'suzuka',                 layouts: { east: 7 },                        default: 18 },
  { key: 'bathurst',               layouts: {},                                 default: 23 },
  { key: 'mount panorama',         layouts: {},                                 default: 23 },
  { key: 'kyalami',                layouts: {},                                 default: 16 },
  { key: 'fuji',                   layouts: {},                                 default: 16 },
  { key: 'okayama',                layouts: { short: 8 },                       default: 12 },
]

// Individual corner coordinates used to be unavailable from any public source,
// so corner positions were derived from the lap's own GPS trace and numbered
// through. iRacing prints the numbers on its own track maps, and those are
// public — where a stored track carries them, they are the real thing: the
// circuit's own numbering, and its names where it has them.
//
// The map prints numbers and names as separate labels — "1" at the corner and
// "La Source" beside it — so read as they are, Spa came out with 33 corners
// where it has 19, every named one listed twice and a straight among them. The
// numbers are the corners. Each name goes to the nearest number along the lap,
// "T1 · La Source"; a name with no number near it — "Kemmel Straight" — is not
// a corner and is left out. A circuit whose map names its corners without
// numbering them keeps the names, numbered in order.
/** How far along the lap a name may sit from its corner's number */
const NAME_REACH = 0.04

// src/data/corners.json has all of that worked out already, from iRacing's own
// track maps (scripts/build-corners.mjs). The labels stored with a track are what
// is left for a circuit that is not in it.
export function getCornersForTrack(trackId: number | null | undefined): CornerDef[] | null {
  const known = (official as unknown as Record<string, [string, string | null, number, number, number][]>)[String(trackId)]
  if (known) return known.map(([turn, name, pct, lat, lon]) => ({ turn, name: name ?? undefined, pct, lat, lon }))
  const stored = storedTrack(trackId)
  if (!stored?.corners?.length) return null
  const isNumber = (label: string) => /^\d+$/.test(label)
  const numbered = stored.corners.filter(c => isNumber(c.label))
  if (!numbered.length) {
    return stored.corners.map((c, i) => ({ turn: String(i + 1), name: c.label, pct: c.pct, lat: c.lat, lon: c.lon }))
  }
  const lapGap = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, 1 - d) }
  const corners: CornerDef[] = numbered.map(c => ({ turn: c.label, pct: c.pct, lat: c.lat, lon: c.lon }))
  // Nearest names first, so where two names reach for one number the closer keeps it
  // Some names come off the map cut short — Bathurst's "The Cutting" reads "The",
  // "Hell Corner" reads "Corner". A word like that alone names nothing.
  const names = stored.corners.filter(c => !isNumber(c.label) && !/^(the|corner|turn|bend|curve)$/i.test(c.label.trim()))
    .map(c => {
      let best = -1, gap = Infinity
      numbered.forEach((nc, k) => { const g = lapGap(c.pct, nc.pct); if (g < gap) { gap = g; best = k } })
      return { label: c.label, best, gap }
    })
    .filter(x => x.best >= 0 && x.gap <= NAME_REACH)
    .sort((a, b) => a.gap - b.gap)
  for (const x of names) if (!corners[x.best].name) corners[x.best].name = x.label
  return corners
}

/** Returns the known corner count for a track+layout, or null if unknown. */
export function getTrackCornerCount(trackName: string): number | null {
  const lower = trackName.toLowerCase()
  for (const entry of COUNT_DB) {
    if (!lower.includes(entry.key)) continue
    for (const [layout, count] of Object.entries(entry.layouts)) {
      if (lower.includes(layout)) return count
    }
    return entry.default
  }
  return null
}

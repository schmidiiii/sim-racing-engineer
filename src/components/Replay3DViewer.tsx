import { useEffect, useRef, useState, useMemo, useCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useReplayStore, movePlayhead, type CameraMode } from '@/store/replay'
import { useSessionStore, parseLapKey, getLapColor, type Session } from '@/store/session'
import { useT } from '@/lib/i18n'
import LoadingIndicator from '@/components/LoadingIndicator'
import { speedFromMps, speedUnit, tempFromC, tempUnit, fuelFromL, fuelUnit, speedFromKph, type UnitSystem } from '@/lib/units'
import * as THREE from 'three'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { storedTrack, type StoredTrack } from '../lib/trackGeometry'
import { centreFromRacingLine } from '../lib/racingLineCentre'
import { roadFromLaps, type RoadSample } from '../lib/roadFromLaps'
import { modelForCar, type CarModelParts, type CarModelSpec } from '../lib/carModels'
import { buildTrackside, onFootprint, paintTimingBoard, type Footprint, type TimingBoard } from '../lib/trackside'
import {
  surfaceMaps, planarUV, tiled, buildSky, skyColours, buildEnvironment, treeModels, bushGeometry, barkTexture,
  foliageTextures, foliageMaterial, woodMaterial, groundShadeTexture, windUniforms, glowTexture, type TreeModel,
  cloudTextures, smokeTextures, sparkTexture, forestEdgeTexture, rng, type SkyDome,
} from '../lib/sceneLook'

const MAX_TRACK_PTS = 1500
// Scene dimensions are metres, converted with tf.unitsPerMetre. They used to be
// fixed world units, which only worked while every track had a similar footprint:
// the world is always 400 units across, so the Nordschleife (6 km wide, 3x Spa)
// got a 152 m wide road and a 21 m long car, and neighbouring sections simply
// overlapped. Life size, like the car: a circuit with no stored width is drawn
// twelve metres wide, about what a racing circuit is.
const ROAD_WIDTH_M = 12    // visible road surface where no width is stored
const LINE_WIDTH_M = 0.17  // per-lap driving line
// Rubber laid down along the racing line: three nested bands, each barely
// tinted, so the line has no edge and fades outwards the way a real one does.
// The values are deliberately small — stacked they darken the middle of the
// line by about a tenth and its outside by a thirtieth, which is what rubber
// looks like from a chase camera rather than a stripe of paint.
const RUBBER_BANDS: readonly (readonly [number, number])[] = [
  [6.4, 0.035],
  [4.0, 0.035],
  [2.4, 0.040],
]
const CURB_W_M = 1.4       // apex kerb width — the striped part of a real one
// Exit kerbs are the wider ones on a real circuit: they carry the car that runs
// out of road, so they reach further into the runoff than an apex kerb does
const CURB_W_OUT_M = 1.9
const EDGE_LINE_M = 0.15   // painted track edge line
const CURB_STRIPE_M = 5    // length of one red/white block
const RUNOFF_W_M = 30      // gravel trap width
const TREE_CLEAR_M = 45    // trees start this far beyond the road edge
// Car models are fitted to this — life size on a stored centreline, where the
// road is life size too, so the car covers the share of the track it really
// does and where it sits across the width means something. Without stored
// geometry the road is still drawn at twice size to read at all, and the car
// has to keep pace or it looks lost.
const CAR_WIDTH_M = 2.1
const CAR_WIDTH_WIDE_M = 4
// Half the width of the ground the sun's shadow map covers, and how far back
// along its light the sun stands from the middle of it
// Daylight: the sun, and the fill from sky and ground
const DAY_SUN = 3.5, DAY_FILL = 1.2
// Whether the video walls show the live TV picture. Switched off for now, to
// find out how much of the frame time the second view of the scene takes.
const VIDEO_WALLS_LIVE = true
// To see the light at another hour: every daylight session is lit as if at this
// hour of the day (9 = nine in the morning). null follows the session's own time.
const SUN_HOUR_OVERRIDE: number | null = null

/** How the scene is lit: daylight, the blue hour around sunset and sunrise, or night */
type LightPhase = 'day' | 'dusk' | 'night'

/** The hour of the day, 0–24, from iRacing's "12:00 pm" — or a 24-hour "17:30" */
function hourOfDay(text?: string | null): number | null {
  const m = text?.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i)
  if (!m) return null
  const h = Number(m[1]), min = Number(m[2]) / 60
  if (!m[3]) return (h % 24) + min
  return (h % 12) + (/pm/i.test(m[3]) ? 12 : 0) + min
}

/** How high the sun stands: 1 at noon, 0 at six in the morning and the evening,
 *  below zero through the night */
const sunHeight = (hour: number) => Math.sin((hour - 6) / 12 * Math.PI)

/** Daylight until the sun is low, the blue hour either side of sunset and
 *  sunrise — some eighty minutes each — and night between */
function phaseAt(hour: number): LightPhase {
  const e = sunHeight(hour)
  return e > 0.15 ? 'day' : e > -0.22 ? 'dusk' : 'night'
}
const SHADOW_HALF_M = 90
const SUN_DIST_M = 300
const WORLD_UP = new THREE.Vector3(0, 1, 0)
const SPEEDS = [0.25, 0.5, 1, 2, 4]
const TRACE_SAMPLES = 220 // rolling telemetry history length (frames)

// Car models as loaded, kept for as long as the app runs. Every switch of
// session rebuilds the scene, and each rebuild fetched, decoded and parsed its
// models again — the cars stood as grey boxes for most of a second while it did.
// Each build gets its own copy: the preparation turns, scales and re-homes the
// wheels on it. The geometry is shared, which the preparation leaves alone apart
// from vertex colours it writes the same way every time.
const loadedModels = new Map<string, Promise<THREE.Group>>()
function loadCarModel(url: string): Promise<THREE.Group> {
  let loading = loadedModels.get(url)
  if (!loading) {
    loading = /\.gl(b|tf)$/i.test(url)
      ? new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then(g => g.scene as unknown as THREE.Group)
      : new OBJLoader().loadAsync(url)
    // A failed load is tried again next time rather than remembered
    loading.catch(() => loadedModels.delete(url))
    loadedModels.set(url, loading)
  }
  return loading.then(model => model.clone(true))
}

interface LapChannelData {
  lap_number: number
  channel: string
  samples: number[]
  timestamps: number[]
  lap_dist_pct: number[]
}

interface LapReplayData {
  lapKey: string
  lapNumber: number
  colorIndex: number
  lat: number[]
  lon: number[]
  alt: number[]
  speed: number[]    // m/s
  gear: number[]
  throttle: number[] // 0-1
  brake: number[]    // 0-1
  steering: number[] // radians
  fuel: number[]     // litres — empty when the session didn't log FuelLevel
  distPct: number[]  // progress along the track, 0–1
  // Measured attitude. Signs verified against the data: Pitch correlates -0.99
  // with the uphill gradient (so positive = nose down) and Roll is positive in a
  // right-hand corner (left side down). Yaw needs a per-session offset, see
  // calibrateYaw. Empty when the session didn't log them.
  yaw: number[]
  pitch: number[]
  roll: number[]
  // Per corner, indexed LF/RF/LR/RR. Wheel speed in m/s, tyre temp in °C,
  // tread remaining in % across the three bands (inner / middle / outer).
  wheelSpeed: Record<Corner, number[]>
  tyreTemp: Record<Corner, number[]>
  // Same three bands as the wear: inner / middle / outer surface temperature
  tyreTempBands: Record<Corner, { l: number[]; m: number[]; r: number[] }>
  tyreWear: Record<Corner, { l: number[]; m: number[]; r: number[] }>
  absActive: number[]   // 1 while the ABS is reducing brake pressure
  // For sparks: vertical acceleration in m/s² (gravity included, so ~9.8 at
  // rest) and ride height per corner in metres. Open-wheel cars log it at the
  // plank and go to zero and below when it touches the road.
  vertAccel: number[]
  rideHeight: Record<Corner, number[]>
  onPitRoad: number[]   // 1 while the car is on pit road
  /** What the car is driving on: iRacing's TrackSurfaceMaterial — 1-4 asphalt,
   *  15-18 grass, 19-22 dirt, 23 sand, 24-25 gravel. Empty until the extras load. */
  surface: number[]
  timestamps: number[]
}

export type Corner = 'LF' | 'RF' | 'LR' | 'RR'


// HUD cards on the right share one width
// Wide enough for two tyres side by side with air between them: three bands of
// 17px plus their gaps is 53px a tyre, and at 128 the two corners touched once
// the bands carried a temperature.
const CARD_W = 146

// Base sky colours — weather tints these toward grey
const SKY_LIGHT = 0x9ec8e8
const SKY_DARK  = 0x1a1e2a

// ── Track / weather conditions ───────────────────────────────────────────────
const SKIES_KEYS  = ['skyClear', 'skyPartly', 'skyMostly', 'skyOvercast'] as const
const WETNESS_KEYS = ['wetDry', 'wetDry', 'wetMostlyDry', 'wetVeryLight', 'wetLight',
                      'wetModerate', 'wetVery', 'wetExtreme'] as const
const COMPASS     = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

interface TrackConditions {
  trackTemp: number | null   // °C
  airTemp: number | null     // °C
  humidity: number | null    // %
  windVel: number | null     // m/s
  windDir: number | null     // rad
  skies: number | null       // enum index
  precip: number | null      // %
  fog: number | null         // %
  wetness: number | null     // enum index
  weatherType: string | null
  timeOfDay: string | null
  rubber: string | null
}

const yamlNum = (yaml: string, key: string): number | null => {
  const m = yaml.match(new RegExp(`^\\s*${key}:\\s*(-?[\\d.]+)`, 'm'))
  return m ? parseFloat(m[1]) : null
}
const yamlStr = (yaml: string, key: string): string | null => {
  const m = yaml.match(new RegExp(`^\\s*${key}:\\s*(\\S.*?)\\s*$`, 'm'))
  return m ? m[1] : null
}
const meanOf = (a?: number[]): number | null =>
  a && a.length ? a.reduce((s, v) => s + v, 0) / a.length : null

/** What the dash would read. iRacing counts reverse as -1 and neutral as 0,
 *  and no car shows a driver "-1". */
const gearLabel = (gear: number): string =>
  gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear)

/** The fixed cameras, plus `free` — the one the middle mouse button drives —
 *  and `track`, the whole circuit from above, which the middle mouse turns. */

interface WorldTF {
  centerLat: number
  centerLon: number
  minAlt: number
  scale: number
  lonScale: number        // cos(centerLat) — a degree of longitude is shorter than one of latitude
  unitsPerMetre: number   // everything sized in metres multiplies by this
}

// Floor search: largest index where arr[i] <= target — guarantees frac ∈ [0,1) for interpolation
function bsearchFloor(arr: number[], target: number): number {
  if (target <= arr[0]) return 0
  let lo = 0, hi = arr.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (arr[mid] <= target) lo = mid; else hi = mid - 1
  }
  return lo
}

// Nearest search — kept for crosshair sync (non-playback lookups)
function bsearchNearest(arr: number[], target: number): number {
  let lo = 0, hi = arr.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] < target) lo = mid + 1; else hi = mid
  }
  if (lo > 0 && Math.abs(arr[lo - 1] - target) < Math.abs(arr[lo] - target)) lo--
  return lo
}

function buildWorldTF(lats: number[], lons: number[], alts: number[]): WorldTF {
  let minLat = Infinity, maxLat = -Infinity
  let minLon = Infinity, maxLon = -Infinity
  let minAlt = Infinity
  for (let i = 0; i < lats.length; i++) {
    if (lats[i] < minLat) minLat = lats[i]
    if (lats[i] > maxLat) maxLat = lats[i]
    if (lons[i] < minLon) minLon = lons[i]
    if (lons[i] > maxLon) maxLon = lons[i]
    if (alts[i] < minAlt) minAlt = alts[i]
  }
  const latR = maxLat - minLat || 1e-9
  const lonR = maxLon - minLon || 1e-9
  const centerLat = (minLat + maxLat) / 2
  // Without this the track comes out stretched east-west by 1/cos(lat) — 1.57x at
  // Spa, 1.40x at Imola. That distorts the shape, the corner radii the geometry
  // is built from, and the heading, which is what made the measured Yaw disagree
  // with the driven path by ~10°.
  const lonScale = Math.cos(centerLat * Math.PI / 180)
  const scale = 400 / Math.max(latR, lonR * lonScale)
  return {
    centerLat,
    centerLon: (minLon + maxLon) / 2,
    minAlt,
    scale,
    lonScale,
    // A degree of latitude is 111_320 m anywhere, so this converts the
    // degrees-based scale into units per metre
    unitsPerMetre: scale / 111320,
  }
}

function toWorld(lat: number, lon: number, alt: number, tf: WorldTF): THREE.Vector3 {
  return new THREE.Vector3(
    (lon - tf.centerLon) * tf.scale * tf.lonScale,
    // Same scale as the ground: a fixed vertical factor exaggerated relief
    // threefold on a track as large as the Nordschleife
    (alt - tf.minAlt) * tf.unitsPerMetre,
    -(lat - tf.centerLat) * tf.scale,
  )
}

// Tangent at point i of a polyline. Repeated GPS samples give a zero-length
// difference — those keep the previous tangent instead of collapsing to (0,0,0),
// which would put the offset point right on the centreline.
function pathTangent(pts: THREE.Vector3[], i: number, lastTan: THREE.Vector3): THREE.Vector3 {
  const prev = pts[Math.max(0, i - 1)]
  const next = pts[Math.min(pts.length - 1, i + 1)]
  const tan = new THREE.Vector3().subVectors(next, prev)
  if (tan.lengthSq() < 1e-8) return lastTan.clone()
  tan.normalize()
  lastTan.copy(tan)
  return tan
}

// Stretch a thinned series back onto the full sample count, so callers can keep
// indexing it with the same idx they use for the core channels
// Stretch a thinned channel back to the full sample count.
//
// These arrive at roughly one value per 0.1 s, and taking the nearest one made
// the result a staircase. That is invisible at full speed, where a step lasts
// about as long as a frame, but at quarter speed each step is held for two dozen
// frames — the car's heading froze and then jumped, and it read as the car
// twitching left and right. Interpolating instead gives the steady sweep the
// channel actually described.
// Channels that are angles, and so cannot simply be interpolated as numbers
const ANGULAR = new Set(['Yaw', 'YawNorth', 'Pitch', 'Roll'])

// Remove the +-pi wraps so the series runs continuously
function unwrapAngles(src: number[]): number[] {
  if (src.length < 2) return src
  const out = new Array<number>(src.length)
  out[0] = src[0]
  let shift = 0
  for (let i = 1; i < src.length; i++) {
    let d = src[i] - src[i - 1]
    if (d > Math.PI) shift -= 2 * Math.PI
    else if (d < -Math.PI) shift += 2 * Math.PI
    out[i] = src[i] + shift
  }
  return out
}

function resampleNearest(src: number[], length: number): number[] {
  if (src.length === 0 || src.length === length) return src
  const ratio = (src.length - 1) / Math.max(1, length - 1)
  return Array.from({ length }, (_, i) => src[Math.round(i * ratio)] ?? 0)
}

function resample(src: number[], length: number): number[] {
  if (src.length === 0 || src.length === length) return src
  const out = new Array<number>(length)
  const ratio = (src.length - 1) / Math.max(1, length - 1)
  for (let i = 0; i < length; i++) {
    const at = i * ratio
    const lo = Math.floor(at)
    const hi = Math.min(src.length - 1, lo + 1)
    const a = src[lo] ?? 0, b = src[hi] ?? a
    out[i] = a + (b - a) * (at - lo)
  }
  return out
}

// Sample a lap into a track centreline. Walking the samples in time order turns
// a spin into a real loop in the geometry — no amount of smoothing removes that.
// LapDistPct is the car's progress along the track and doesn't care which way
// the car is pointing, so stepping through it monotonically simply skips every
// section where the car went backwards or stood still. `back` reports how much
// of the lap ran backwards, which identifies the cleanest lap for the track shape.
// Lay a stored centreline out in world space.
//
// OSM gives position but no elevation, so the height is taken from the nearest
// point of the driven lap: the telemetry's altitude is sound, it was only the
// lateral placement that was wrong. The result is already evenly spaced and
// ordered, so it needs none of the smoothing the driven line does.
function storedCentrelinePts(track: StoredTrack, driven: THREE.Vector3[], tf: WorldTF): THREE.Vector3[] {
  const pts = track.centreline.map(([lat, lon]) => {
    const p = toWorld(lat, lon, 0, tf)
    // Interpolated along the driven line rather than snapped to its nearest
    // sample. Snapping let neighbouring centreline points pick altitudes from
    // quite different places, which turned the road's height into a staircase —
    // the car then bobbed its way round the lap and its shadow dipped under the
    // surface with it.
    let best = Infinity
    let y = driven.length ? driven[0].y : 0
    for (let i = 1; i < driven.length; i++) {
      const a = driven[i - 1], b = driven[i]
      const dx = b.x - a.x, dz = b.z - a.z
      const l2 = dx * dx + dz * dz
      let t = l2 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2 : 0
      t = Math.max(0, Math.min(1, t))
      const qx = a.x + t * dx, qz = a.z + t * dz
      const d = (p.x - qx) ** 2 + (p.z - qz) ** 2
      if (d < best) { best = d; y = a.y + t * (b.y - a.y) }
    }
    p.y = y
    return p
  })
  // A light pass along the height alone. Even interpolated, the altitude comes
  // from a lap that was steering and pitching, and the road should not inherit
  // the kerb strikes of whoever set it.
  const n = pts.length
  const smoothed = pts.map((_, i) => {
    let sum = 0, cnt = 0
    for (let k = i - 3; k <= i + 3; k++) { sum += pts[(k + n) % n].y; cnt++ }
    return sum / cnt
  })
  for (let i = 0; i < n; i++) pts[i].y = smoothed[i]
  return pts
}

/** `pit` counts how much of the lap ran down pit road. The track is shaped from
 *  the driven line, so an out-lap that starts in the garage drags the road into
 *  the pits with it — the same fault that put Spa's stored centreline twenty
 *  metres out until the build script learned to reject those laps. Here the pit
 *  samples are simply left out of the shape, and the count lets a lap that is
 *  mostly pit lane lose to one that is not. */
function sampleCentreline(lap: LapReplayData, tf: WorldTF): { pts: THREE.Vector3[]; back: number; pit: number } {
  const n = lap.lat.length
  const pct = lap.distPct
  const inPit = (i: number) => (lap.onPitRoad[i] ?? 0) > 0.5
  let pitCount = 0
  for (let i = 0; i < n; i++) if (inPit(i)) pitCount++
  // Ground covered, so partial laps still get the full point budget spread over
  // the piece of track they actually cover
  let travelled = 0
  if (pct.length === n) {
    for (let i = 1; i < n; i++) {
      let d = pct[i] - pct[i - 1]
      if (d < -0.5) d += 1                  // start/finish wrap
      if (d > 0) travelled += d
    }
  }

  // No usable progress channel → plain time sampling
  if (pct.length !== n || travelled < 1e-3) {
    const pts: THREE.Vector3[] = []
    const step = Math.max(1, Math.floor(n / MAX_TRACK_PTS))
    for (let i = 0; i < n; i += step) {
      if (inPit(i)) continue
      pts.push(toWorld(lap.lat[i], lap.lon[i], lap.alt[i], tf))
    }
    return { pts, back: 0, pit: pitCount / Math.max(n, 1) }
  }

  // Point count follows the lap length instead of being fixed: 1500 points is
  // 2 m apart at Winton but 14 m on the Nordschleife, where the road turns into
  // visible facets. Capped, because the terrain build is O(vertices x points).
  let spanUnits = 0
  for (let i = 1; i < n; i++) {
    const a = toWorld(lap.lat[i - 1], lap.lon[i - 1], 0, tf)
    const b = toWorld(lap.lat[i], lap.lon[i], 0, tf)
    spanUnits += Math.hypot(b.x - a.x, b.z - a.z)
  }
  const lengthM = spanUnits / Math.max(tf.unitsPerMetre, 1e-9)
  const target = Math.max(900, Math.min(2200, Math.round(lengthM / 5)))
  const stepPct = travelled / target
  const pts: THREE.Vector3[] = []
  let mark = -Infinity, back = 0
  for (let i = 0; i < n; i++) {
    const p = pct[i]
    if (i > 0) {
      const d = p - pct[i - 1]
      if (d < 0 && d > -0.5) back++           // moved backwards (a jump of −1 is the start/finish wrap)
    }
    if (p < mark - 0.5) mark = -Infinity      // crossed start/finish — start a new run
    if (p < mark + stepPct) continue          // backwards, stationary, or not far enough along yet
    mark = p
    // Pit road is not the track. Left out here rather than filtered afterwards,
    // so the spacing of the remaining points is unaffected.
    if (inPit(i)) continue
    pts.push(toWorld(lap.lat[i], lap.lon[i], lap.alt[i], tf))
  }
  return { pts, back: back / n, pit: pitCount / Math.max(n, 1) }
}

/** Where the cars of a session ran and which tyres were on a kerb, for a circuit
 *  with no stored road — see measuredRoad. Every lap counts, shown or not: each
 *  one touches the edges somewhere else. Kept, since a session does not change. */
interface RoadData { lat: number[]; lon: number[]; pass: number[]; kerbL: boolean[]; kerbR: boolean[]; surface: number[] }
const roadData = new Map<string, RoadData>()
const ROAD_LAPS = 40             // more say nothing new and take time to fetch
async function loadRoadData(sess: Session) {
  if (roadData.has(sess.id)) return
  const avail = new Set(sess.available_channels.map(c => c.name))
  if (!avail.has('TireLF_RumblePitch')) return         // recorded before iRacing logged it
  const lapNumbers = sess.laps.filter(l => l.lap_time > 0).slice(0, ROAD_LAPS).map(l => l.lap_number)
  // Ten values a second: a station every five metres or so, a lap at a time
  const get = (channel: string) => avail.has(channel)
    ? invoke<LapChannelData[]>('get_lap_channel_data', { sessionId: sess.id, lapNumbers, channel, stride: 6 })
    : Promise.resolve([] as LapChannelData[])
  const [lat, lon, speed, pit, surface, lf, rf, lr, rr] = await Promise.all(
    ['Lat', 'Lon', 'Speed', 'OnPitRoad', 'PlayerTrackSurfaceMaterial',
      'TireLF_RumblePitch', 'TireRF_RumblePitch', 'TireLR_RumblePitch', 'TireRR_RumblePitch'].map(get))
  const out: RoadData = { lat: [], lon: [], pass: [], kerbL: [], kerbR: [], surface: [] }
  lat.forEach((l, k) => {
    for (let i = 0; i < l.samples.length; i++) {
      if ((speed[k]?.samples[i] ?? 0) < 15 || (pit[k]?.samples[i] ?? 0) > 0.5 || !lon[k]) continue
      out.lat.push(l.samples[i]); out.lon.push(lon[k].samples[i]); out.pass.push(l.lap_number)
      out.kerbL.push((lf[k]?.samples[i] ?? 0) > 0 || (lr[k]?.samples[i] ?? 0) > 0)
      out.kerbR.push((rf[k]?.samples[i] ?? 0) > 0 || (rr[k]?.samples[i] ?? 0) > 0)
      out.surface.push(surface[k]?.samples[i] ?? 1)
    }
  })
  roadData.set(sess.id, out)
}

/** The middle of the road and its half width along a driven line, measured from
 *  where the session's laps touched the edges, with the guess from the racing
 *  line filling in between. Null where the session has no such data. */
function measuredRoad(line: THREE.Vector3[], data: RoadData | undefined, tf: WorldTF): { pts: THREE.Vector3[]; half: number[]; width: number; kerbs: NonNullable<StoredTrack['kerbs']> } | null {
  if (!data?.lat.length || line.length < 50) return null
  const M = tf.unitsPerMetre, n = line.length
  const guess = centreFromRacingLine(line, ROAD_WIDTH_M / 2, CAR_WIDTH_M / 2, M)
  // A plane in metres with north up, as roadFromLaps wants it: world north is -z
  const plane = line.map(p => [p.x / M, -p.z / M] as const)
  const closed = Math.hypot(plane[0][0] - plane[n - 1][0], plane[0][1] - plane[n - 1][1]) < 30
  const left = line.map((_, i) => {
    const a = plane[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = plane[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1
    return [-ty / l, tx / l] as const
  })
  const expected = guess.map((g, i) => (g.x / M - plane[i][0]) * left[i][0] + (-g.z / M - plane[i][1]) * left[i][1])
  const samples: RoadSample[] = data.lat.map((lat, i) => {
    const p = toWorld(lat, data.lon[i], 0, tf), s = data.surface[i]
    // iRacing's surface codes: 9 and 10 are paint, 15 and up grass, dirt, sand
    return { x: p.x / M, y: -p.z / M, pass: data.pass[i], kerbL: data.kerbL[i], kerbR: data.kerbR[i], off: s >= 15, paint: s === 9 || s === 10 }
  })
  const e = roadFromLaps(plane, samples, { closed, expected, width: ROAD_WIDTH_M, trust: 0 })
  return {
    width: e.width, kerbs: e.kerbs,
    half: Array.from(e.left, (l, i) => (l - e.right[i]) / 2),
    pts: line.map((p, i) => {
      const o = (e.left[i] + e.right[i]) / 2 * M
      return new THREE.Vector3(p.x + left[i][0] * o, p.y, p.z - left[i][1] * o)
    }),
  }
}

// Light moving average over a centreline. Raw GPS jitter reads as phantom
// micro-corners: it makes every offset strip zig-zag and produces bogus corner
// radii for the limiter below.
//
// The window is a distance, not a sample count. As a fixed count it covered
// ±57 m on the Nordschleife (1500 points spread over 20 km) versus ±9 m at
// Winton, which cut whole corners off the generated track — the road ended up
// tens of metres away from the line the car actually drove.
function smoothPath(pts: THREE.Vector3[], windowMetres: number, unitsPerMetre: number): THREE.Vector3[] {
  const n = pts.length
  if (n < 3) return pts.map(p => p.clone())
  let span = 0
  for (let i = 1; i < n; i++) span += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
  const spacingM = span / (n - 1) / Math.max(unitsPerMetre, 1e-9)
  const w = Math.max(1, Math.min(8, Math.round(windowMetres / Math.max(spacingM, 0.01))))
  return pts.map((p, i) => {
    let sx = 0, sz = 0, c = 0
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) { sx += pts[k].x; sz += pts[k].z; c++ }
    return new THREE.Vector3(sx / c, p.y, sz / c)
  })
}

// Heights of a path averaged along it, over ±windowMetres with weights falling
// off linearly, round the loop where the path closes.
//
// iRacing records altitude in steps of 10 cm. Every height of the road comes
// from that channel, so the road rose in a staircase of 10 cm treads, and a car
// following it stepped up and down with it — hidden at speed, where a tread
// passes in a frame, but a slow car visibly hopped its way round. A symmetric
// average leaves a steady gradient exactly as it was and only rounds off crests
// and dips, by a few centimetres over ±15 m.
function smoothHeights(pts: THREE.Vector3[], windowMetres: number, unitsPerMetre: number) {
  const n = pts.length
  if (n < 3) return
  const R = windowMetres * unitsPerMetre
  const closed = pts[0].distanceTo(pts[n - 1]) < 30 * unitsPerMetre
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let sum = pts[i].y, weight = 1
    for (const dir of [1, -1]) {
      let dist = 0
      for (let k = 1; k < n; k++) {
        const ia = i + (k - 1) * dir, ib = i + k * dir
        if (!closed && (ib < 0 || ib >= n)) break
        const a = pts[(ia + n) % n], b = pts[(ib + n) % n]
        dist += Math.hypot(b.x - a.x, b.z - a.z)
        if (dist >= R) break
        const w = 1 - dist / R
        sum += b.y * w; weight += w
      }
    }
    out[i] = sum / weight
  }
  for (let i = 0; i < n; i++) pts[i].y = out[i]
}

/** How steeply the track is banked at each point of a path, in radians, read off
 *  the car that drove it.
 *
 *  iRacing's Roll is the car's attitude in the world, and on a banked corner it
 *  is dominated by the road under it — 14° on the Karussell, more than twice
 *  that on a speedway — while a flat circuit only ever shows the two or three
 *  degrees the suspension gives up in a corner. That is the whole separation:
 *  ignore the first couple of degrees as body roll, believe the rest.
 *
 *  It leaves real banking a shade shallower than it is, and a very stiff car in
 *  a fast flat corner may still tilt the road a degree. Both are invisible next
 *  to what this is for — a car leaning through a banked corner while the road
 *  under it stays level.
 */
function bankAlong(base: THREE.Vector3[], lap: LapReplayData, tf: WorldTF): Float64Array | null {
  const n = base.length, m = lap.roll.length
  if (!m || m !== lap.lat.length) return null
  const DEAD = 2 * Math.PI / 180      // body roll, discarded
  const MAX = 35 * Math.PI / 180      // beyond this it is a spin, not a road

  // Projected once — the search below looks at each sample many times over
  const dx = new Float64Array(m), dz = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    const q = toWorld(lap.lat[k], lap.lon[k], 0, tf)
    dx[k] = q.x; dz[k] = q.z
  }

  // Both run round the lap in the same direction, so a moving index finds the
  // nearest driven sample without going round again
  const raw = new Float64Array(n)
  let j = 0
  for (let i = 0; i < n; i++) {
    const p = base[i]
    let best = Infinity, bj = j
    for (let step = 0; step < m; step++) {
      const k = (j + step) % m
      const d = (dx[k] - p.x) ** 2 + (dz[k] - p.z) ** 2
      if (d < best) { best = d; bj = k }
      else if (step > 40) break        // moved past it — the next base point starts here
    }
    j = bj
    const r = lap.roll[bj]
    const mag = Math.max(0, Math.abs(r) - DEAD)
    // Positive = the right-hand side of the road is the high one. Roll is
    // positive with the car's left side up, which is the same road the other
    // way round.
    raw[i] = -Math.sign(r) * Math.min(mag, MAX)
  }

  // A road's camber changes over tens of metres, never between two samples;
  // whatever is left of the car's own movements goes here
  const out = new Float64Array(n)
  const W = 8
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let k = -W; k <= W; k++) sum += raw[(i + k + n) % n]
    out[i] = sum / (W * 2 + 1)
  }
  return out
}

// Local corner radius per vertex, measured over a fixed arc length either side
// (three adjacent samples are far too short a baseline to be meaningful).
// posR/negR hold the radius for the side the path bends toward; the other side
// is Infinity since offsetting away from a corner never folds.
//
// `bank` tilts the cross-section: the perpendicular is rotated about the path,
// so everything laid out along it — the road, its markings, the kerbs — leans
// with the track instead of lying flat under a leaning car.
function lateralLimits(pts: THREE.Vector3[], bank?: Float64Array | null): { perp: THREE.Vector3[]; posR: Float64Array; negR: Float64Array } {
  const n = pts.length
  const perp: THREE.Vector3[] = new Array(n)
  const posR = new Float64Array(n).fill(Infinity)
  const negR = new Float64Array(n).fill(Infinity)
  const lastTan = new THREE.Vector3(0, 0, 1)

  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
  // Baseline for the radius, taken from the line's own sample spacing so it
  // scales with the track instead of assuming a fixed world size
  const RADIUS_ARC = Math.max((cum[n - 1] / Math.max(1, n - 1)) * 4, 1e-6)
  const atArc = (i: number, d: number) => {
    const t = cum[i] + d
    let lo = 0, hi = n - 1
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m }
    return lo
  }

  for (let i = 0; i < n; i++) {
    const tan = pathTangent(pts, i, lastTan)
    perp[i] = new THREE.Vector3(-tan.z, 0, tan.x)
    // Rotated about the path itself, so the cross-section keeps its width and
    // only changes how it sits. Still unit length: cos² + sin² = 1.
    const bnk = bank?.[i]
    if (bnk) {
      perp[i].x *= Math.cos(bnk)
      perp[i].z *= Math.cos(bnk)
      perp[i].y = Math.sin(bnk)
    }
    const ia = atArc(i, -RADIUS_ARC), ic = atArc(i, RADIUS_ARC)
    if (ia === i || ic === i) continue           // too close to either end
    const a = pts[ia], b = pts[i], c = pts[ic]
    const abx = b.x - a.x, abz = b.z - a.z
    const bcx = c.x - b.x, bcz = c.z - b.z
    const area2 = Math.abs(abx * bcz - abz * bcx)
    if (area2 < 1e-9) continue                   // straight — no limit
    // Circumradius of the three points = local corner radius
    const R = (Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(c.x - a.x, c.z - a.z)) / (2 * area2)
    // Second difference points toward the inside of the bend
    if ((bcx - abx) * perp[i].x + (bcz - abz) * perp[i].z > 0) posR[i] = R
    else                                                        negR[i] = R
  }

  // Min-filter so the taper eases in over a few vertices instead of denting one
  const spread = (r: Float64Array) => {
    const out = Float64Array.from(r)
    for (let i = 0; i < n; i++)
      for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++)
        if (r[k] < out[i]) out[i] = r[k]
    return out
  }
  return { perp, posR: spread(posR), negR: spread(negR) }
}

// Soft limit: equals `d` on straights, approaches the corner radius asymptotically
// in tight corners. Never reaches it, so the offset can't fold through the centre,
// and unlike a hard clamp it tapers instead of kinking.
/** How far the ribbon may reach sideways in a corner of radius `R`.
 *
 *  A road is as wide as it is, and it keeps that width through every corner —
 *  the only reason to give any of it up is that the inside of a bend cannot
 *  reach further than the bend's own centre without turning itself inside out.
 *  So the width stands until the offset has all but reached the radius, and only
 *  the impossible remainder is eased away.
 *
 *  It used to start giving way immediately (`d / (1 + d/R)`), which cost width
 *  everywhere: a quarter of a metre on a 200 m sweep, and a third of the road
 *  through Portland's chicane, where nothing was ever in danger of folding. */
const softOffset = (d: number, R: number) => {
  if (!Number.isFinite(R) || R <= 0) return d
  const limit = R * 0.95
  return d <= limit ? d : limit + (d - limit) / (1 + (d - limit) / (R * 0.2))
}

// How far a strip may reach sideways before it runs into a *different* part of
// the track. Corner radius alone isn't enough: the Nordschleife folds back on
// itself constantly, and sections that are minutes apart along the lap pass
// within 26 m of each other — with up to 24 m of height between them. A 140 m
// apron then cuts clean through the tarmac of its neighbour. Each point gets
// half the distance to the nearest section that is far away along the lap, so
// two neighbours meet at the midpoint instead of overlapping.
function selfClearance(pts: THREE.Vector3[], perp: THREE.Vector3[], minArcSep: number) {
  const n = pts.length
  const pos = new Float64Array(n).fill(Infinity)
  const neg = new Float64Array(n).fill(Infinity)
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
  const total = cum[n - 1]

  for (let i = 0; i < n; i++) {
    const pi = pts[i], pe = perp[i]
    for (let j = 0; j < n; j++) {
      // Arc distance the short way round, so the start/finish join isn't
      // mistaken for two separate sections
      let along = Math.abs(cum[i] - cum[j])
      along = Math.min(along, total - along)
      if (along < minArcSep) continue                 // same stretch of road
      const dx = pts[j].x - pi.x, dz = pts[j].z - pi.z
      const d = Math.hypot(dx, dz)
      if (dx * pe.x + dz * pe.z > 0) { if (d < pos[i]) pos[i] = d }
      else                           { if (d < neg[i]) neg[i] = d }
    }
  }
  for (let i = 0; i < n; i++) { pos[i] *= 0.5; neg[i] *= 0.5 }
  return { pos, neg }
}

// Offset a centreline sideways by a signed distance, limited so it can never
// fold through a corner (see lateralLimits).
function offsetPath(pts: THREE.Vector3[], dist: number | number[], yOff = 0, bank?: Float64Array | null): THREE.Vector3[] {
  const { perp, posR, negR } = lateralLimits(pts, bank)
  return pts.map((p, i) => {
    const want = typeof dist === 'number' ? dist : dist[i]
    const mag = Math.abs(want), sign = Math.sign(want)
    const d = sign * softOffset(mag, sign >= 0 ? posR[i] : negR[i])
    // The height follows the tilted perpendicular too. Resetting it to the
    // centreline's height, as this did, put everything on the high side of a
    // banked corner under the tarmac — Spa lost its edge lines through Eau
    // Rouge — and left it floating on the low side.
    return p.clone().addScaledVector(perp[i], d).setY(p.y + perp[i].y * d + yOff)
  })
}

/** Where the racing line sits, station by station, as a signed lateral offset
 *  from the path the road is built on.
 *
 *  Walks both paths together rather than searching: they run roughly parallel
 *  and in the same direction, so a moving index finds the nearest driven point
 *  in one pass. Smoothed afterwards, because a nearest-point offset jumps
 *  wherever the two samplings disagree and a jumping band looks like a fault.
 */
function racingLineOffsets(
  base: THREE.Vector3[],
  perp: THREE.Vector3[],
  driven: THREE.Vector3[],
): Float64Array {
  const n = base.length, m = driven.length
  const raw = new Float64Array(n)
  if (m < 2) return raw
  let j = 0
  for (let i = 0; i < n; i++) {
    const p = base[i]
    // Advance while the next driven point is closer, wrapping once at the end
    let best = p.distanceToSquared(driven[j])
    for (let step = 0; step < m; step++) {
      const k = (j + 1) % m
      const d = p.distanceToSquared(driven[k])
      if (d >= best) break
      best = d; j = k
    }
    const d = driven[j].clone().sub(p)
    raw[i] = d.dot(perp[i])
  }
  // ±6 stations, wrapped: the band has to change slowly to read as rubber
  const out = new Float64Array(n)
  const W = 6
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let k = -W; k <= W; k++) sum += raw[(i + k + n) % n]
    out[i] = sum / (W * 2 + 1)
  }
  return out
}

// Build a flat road ribbon (no colour attribute — colour set via Material).
// close=true connects the last vertex pair back to the first, sealing the loop at start/finish.
// In corners tighter than half the width the ribbon narrows instead of folding.
function buildRibbon(
  pts: THREE.Vector3[],
  // A number is a plain symmetric width. The arrays carry the distance to each
  // edge separately, which is how a real circuit is shaped — Spa runs from 7.4
  // to 16.6 m wide and is up to 1.4 m wider on one side than the other.
  width: number | { pos: number[]; neg: number[] },
  close = false,
  /** Radians per point — tilts the ribbon with the banking of the track */
  bank?: Float64Array | null,
  /** Close the loop on vertices of its own rather than the first pair. A
   *  texture runs along the ribbon by distance, and sharing the first pair made
   *  the closing quad span the whole lap's worth of it — the asphalt at the
   *  start/finish line came out as one smeared grey. Not for ribbons that carry
   *  a per-vertex colour set sized to the points. */
  seamless = false,
): THREE.BufferGeometry {
  const n = pts.length
  const extra = close && seamless && n > 1 ? 1 : 0
  const positions = new Float32Array((n + extra) * 2 * 3)
  const uvs = new Float32Array((n + extra) * 2 * 2)
  const indices: number[] = []
  const { perp, posR, negR } = lateralLimits(pts, bank)
  let along = 0                       // distance travelled, for the texture to run along

  for (let i = 0; i < n; i++) {
    if (i > 0) along += pts[i].distanceTo(pts[i - 1])
    const hPos = typeof width === 'number' ? width / 2 : width.pos[i]
    const hNeg = typeof width === 'number' ? width / 2 : width.neg[i]
    const dPos = softOffset(hPos, posR[i]), dNeg = softOffset(hNeg, negR[i])
    const L = pts[i].clone().addScaledVector(perp[i],  dPos)
    const R = pts[i].clone().addScaledVector(perp[i], -dNeg)

    const o = i * 6
    positions[o]     = L.x; positions[o + 1] = L.y; positions[o + 2] = L.z
    positions[o + 3] = R.x; positions[o + 4] = R.y; positions[o + 5] = R.z
    // World units across and along, so a texture repeats at a fixed size in
    // metres whatever the width. They were allocated but never written, which
    // left every vertex at 0,0 and the asphalt a single flat pixel of its texture.
    uvs[i * 4]     = dPos;  uvs[i * 4 + 1] = along
    uvs[i * 4 + 2] = -dNeg; uvs[i * 4 + 3] = along

    if (i < n - 1) {
      const a = i * 2, b = i * 2 + 1, c = i * 2 + 2, d = i * 2 + 3
      indices.push(a, b, d, a, d, c)
    }
  }
  // Close the loop: connect last vertex pair back to first, sealing the start/finish gap
  if (close && n > 1) {
    const a = (n - 1) * 2, b = (n - 1) * 2 + 1
    if (extra) {
      // A copy of the first pair, carrying on the distance
      positions.copyWithin(n * 6, 0, 6)
      const v = along + pts[n - 1].distanceTo(pts[0])
      uvs[n * 4] = uvs[0]; uvs[n * 4 + 1] = v
      uvs[n * 4 + 2] = uvs[2]; uvs[n * 4 + 3] = v
      indices.push(a, b, n * 2 + 1, a, n * 2 + 1, n * 2)
    } else {
      indices.push(a, b, 1, a, 1, 0)
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geom.setIndex(indices)
  return geom
}

// Reflections for paint and rims. Set by the scene once its renderer exists;
// until then the materials simply go without.
let carEnvMap: THREE.Texture | null = null

// Tint every mesh in a loaded model with the lap colour, wheels excluded — they
// stay black so the car reads as a car rather than a monochrome blob
function applyLapColor(model: THREE.Object3D, hexColor: string, parts?: CarModelParts) {
  const paint = parts?.paint
  const color = new THREE.Color(hexColor)
  model.traverse(child => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.isWheel) return
    if (paint) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      if (!mats.some(m => paint.test(m.name))) {
        // Its own material, given the same reflections as the paint
        mesh.material = mats.length > 1 ? mats.map(m => dressPart(m, parts)) : dressPart(mats[0], parts)
        mesh.castShadow = true
        return
      }
    }
    // Dispose any existing material(s) to avoid leaks
    if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose())
    else if (mesh.material) mesh.material.dispose()
    // vertexColors carries the wing/glass darkening — see shadeDarkParts
    // Lacquered paint: a hard clear coat over a slightly metallic base. It is the
    // reflection of the sky running over the bodywork that makes a car read as
    // solid; flat shading made it look like a painted toy.
    mesh.material = new THREE.MeshPhysicalMaterial({
      color, vertexColors: true, metalness: 0.25, roughness: 0.38,
      clearcoat: 1, clearcoatRoughness: 0.06, envMap: carEnvMap, envMapIntensity: 1.1,
    })
    mesh.castShadow = true
  })
}

/** A model's own material, per car (clone() shares them), with the scene's
 *  reflections on it */
function ownMaterial(m: THREE.Material) {
  const own = m.clone()
  const std = own as THREE.MeshStandardMaterial
  if (std.isMeshStandardMaterial) {
    std.envMap = carEnvMap
    std.envMapIntensity = 1
  }
  return own
}

/** Everything on a car that is not paint: lamps as they are, glazing as dark
 *  tinted glass, rims graphite, the rest satin black — whatever the livery had
 *  there. See CarModelParts.keep. */
function dressPart(m: THREE.Material, parts?: CarModelParts): THREE.Material {
  const own = ownMaterial(m) as THREE.MeshStandardMaterial
  if (!parts || !own.isMeshStandardMaterial || parts.keep?.test(m.name)) return own
  if (parts.glass.test(m.name)) {
    own.dispose()
    return new THREE.MeshPhysicalMaterial({
      color: 0x0b0d10, metalness: 0, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.03,
      envMap: carEnvMap, envMapIntensity: 1.2, side: THREE.DoubleSide,
    })
  }
  if (/rim|wheel/i.test(m.name)) {
    own.color.setHex(0x2a2c30); own.metalness = 0.75; own.roughness = 0.35
  } else {
    own.color.setHex(0x0c0c0d); own.roughness = Math.min(own.roughness, 0.55)
  }
  return own
}

export interface CarWheel {
  pivot: THREE.Object3D  // carries the steering angle (front wheels only)
  mesh: THREE.Object3D   // spins about the axle — the joint the part hangs from
  tyre: boolean          // false for the rim and brake disc, which only turn
  front: boolean
  corner: Corner         // which of the four wheels this is
  radius: number         // world units — sets the rolling speed
  axis: 'x' | 'z'        // axle direction in model space
  spinSign: 1 | -1       // rotation direction that rolls the car forwards
  mat: THREE.MeshStandardMaterial  // per car and wheel, so tyre temp can tint it
}

// The car models name their parts "part 007" / "default3", so wheels have to be
// found by shape: roughly circular in side profile, small relative to the car,
// set off to one side, and low. Verified against both models — it picks exactly
// the four wheels on the Porsche (axle along X) and the F1 (axle along Z).
// Run once on the shared base model: it re-homes each wheel on its own axle and
// tags it, so every per-lap clone inherits ready-to-spin wheels.
//
// This runs *after* the model's rotation.y correction, and Box3 measures world
// space, so both cars arrive here in the same frame regardless of how their OBJ
// was authored: nose at +Z, axles along X. Taking the models' native orientation
// here instead is what previously mislabelled the corners.
function prepareWheels(model: THREE.Object3D, parts?: CarModelParts) {
  const box  = new THREE.Box3().setFromObject(model)
  const size = box.getSize(new THREE.Vector3())
  const mid  = box.getCenter(new THREE.Vector3())
  const lon = 'z' as const                              // longitudinal axis
  const lat = 'x' as const                              // axle axis
  const lonLen = size[lon]

  // Two frames are in play. The corners above are read off the world-space box,
  // where both cars sit nose at +Z. The spin, though, is written to
  // mesh.rotation, which lives in the model's *own* frame — so the axle has to
  // be named there. Expressing the world X axis (the axle) in that frame gives
  // both the axis and its direction:
  const c = Math.cos(model.rotation.y), s = Math.sin(model.rotation.y)
  const axis: 'x' | 'z' = Math.abs(c) >= Math.abs(s) ? 'x' : 'z'
  // Rolling forwards carries the top of the wheel toward the nose, which about
  // world +X is a positive rotation — negated when the model's axle runs the
  // other way, as it does on both of these cars
  const spinSign: 1 | -1 = ((axis === 'x' ? c : s) > 0 ? 1 : -1)

  const meshes: THREE.Mesh[] = []
  model.traverse(c => { const m = c as THREE.Mesh; if (m.isMesh) meshes.push(m) })

  // A named wheel is several parts — sidewall, tread, rim, discs — and each has
  // a slightly different box. Turned and steered about their own centres they
  // drift apart in a corner and wobble as they roll; about the tyre's centre,
  // shared by all of them, they move as one wheel.
  const hubs = new Map<Corner, THREE.Box3>()
  if (parts) for (const mesh of meshes) {
    const hit = parts.corner.exec(mesh.name)
    if (!hit || !parts.spin.test(mesh.name) || !parts.tyre.test(mesh.name) || parts.hide.test(mesh.name)) continue
    const b = hubs.get(hit[1] as Corner) ?? new THREE.Box3()
    hubs.set(hit[1] as Corner, b.union(new THREE.Box3().setFromObject(mesh)))
  }

  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9 })
  // Rims and discs turn with the tyre but keep a look of their own: machined
  // metal, which needs the environment map to be anything but dark grey
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xb4b8bd, metalness: 0.85, roughness: 0.32, envMap: carEnvMap, envMapIntensity: 1,
  })
  for (const mesh of meshes) {
    let mb = new THREE.Box3().setFromObject(mesh)

    // Named model: the part list says outright which mesh is which wheel
    let named: { corner: Corner; tyre: boolean } | null = null
    if (parts) {
      const hit = parts.corner.exec(mesh.name)
      if (!hit || !parts.spin.test(mesh.name) || parts.hide.test(mesh.name)) continue
      named = { corner: hit[1] as Corner, tyre: parts.tyre.test(mesh.name) }
      const hub = hubs.get(named.corner)
      if (hub) mb = hub
    }
    const ms = mb.getSize(new THREE.Vector3())
    const mc = mb.getCenter(new THREE.Vector3())
    const dia   = Math.max(ms.y, ms[lon])
    if (!parts) {
      const round = Math.min(ms.y, ms[lon]) / Math.max(dia, 1e-6)
      const offLat = Math.abs(mc[lat] - mid[lat]) / Math.max(size[lat] / 2, 1e-6)
      const low    = (mc.y - box.min.y) / Math.max(size.y, 1e-6)
      if (!(round > 0.70 && dia > lonLen * 0.08 && dia < lonLen * 0.40 && offLat > 0.20 && low < 0.50)) continue
    }

    if (!mesh.parent) continue
    // Two joints at the wheel's centre, in the car's own frame: the pivot steers
    // about the vertical, the spinner under it rolls about the axle. The part
    // hangs under them exactly where it was. Built in the frame of whatever node
    // it came in, as it used to be, a model whose hubs are turned 90° — the
    // formula car's are — steered its rims about the car's long axis instead,
    // and they tipped over in every corner.
    model.updateMatrixWorld(true)
    const pivot = new THREE.Group()
    pivot.position.copy(model.worldToLocal(mc.clone()))
    model.add(pivot)
    const spinner = new THREE.Group()
    pivot.add(spinner)
    spinner.updateMatrixWorld(true)
    spinner.attach(mesh)

    const isTyre = named ? named.tyre : true
    if (parts?.paint && !isTyre) {
      // A model with real materials keeps its own rims and discs
      mesh.material = dressPart(Array.isArray(mesh.material) ? mesh.material[0] : mesh.material, parts)
    } else {
      if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose())
      else if (mesh.material) mesh.material.dispose()
      mesh.material = isTyre ? wheelMat : rimMat
    }
    mesh.castShadow = true
    // userData survives clone(), so each lap's copy is recognisable again
    mesh.userData.isWheel = true
    mesh.userData.isTyre = isTyre
    // Turning left raises rotation.y, which swings the nose from +z toward +x,
    // so +x is the driver's left
    const corner: Corner = named ? named.corner
      : mc[lon] > mid[lon]
        ? (mc[lat] > mid[lat] ? 'LF' : 'RF')
        : (mc[lat] > mid[lat] ? 'LR' : 'RR')
    mesh.userData.wheelFront = corner.endsWith('F')
    mesh.userData.wheelCorner = corner
    mesh.userData.wheelRadius = dia / 2
    mesh.userData.wheelAxis = axis
    mesh.userData.wheelSpin = spinSign
  }
}

// A model that ships its own tail lamps needs none of the geometry below: the
// parts are already in the right place, so they just take the brake material.
function attachNamedBrakeLights(model: THREE.Object3D, re: RegExp): CarLights {
  const mat = new THREE.MeshBasicMaterial({ color: BRAKE_OFF, side: THREE.DoubleSide })
  model.traverse(c => {
    const mesh = c as THREE.Mesh
    if (mesh.isMesh && re.test(mesh.name)) mesh.material = mat
  })
  return { mat, braking: false }
}

// Neither OBJ model carries separate lamp parts, so their lights are built here and
// added to the car group, whose local frame always has the nose at +Z.
// Unlit materials — a brake light has to glow, not catch the scene lighting.
// Unlit off-state is still a visible red lens, otherwise the lamp vanishes on a
// light car body and you can't tell where it sits until the driver brakes
const BRAKE_OFF = 0x7d1c1c
const BRAKE_ON  = 0xff2b2b
export interface CarLights {
  mat: THREE.MeshBasicMaterial
  braking: boolean
  /** Glows round the tail lamps at the blue hour, brighter under braking */
  tailGlows?: THREE.Sprite[]
}

export interface LampSpot { pos: THREE.Vector3; normal: THREE.Vector3; front: boolean; width: number }

// Where the lamps actually belong on the bodywork. Anchoring them to the
// bounding box put them in mid-air: the box's front edge is the low splitter and
// its rear edge the wing, not the panel at lamp height. So a ray is fired at the
// car from the front/back and the lamp is seated on the first surface it hits.
// Heights come off the wheel radius — a percentage of car height would be thrown
// off by the rear wing.
// openWheel: single centred rain light at the back, no headlights — that's how a
// formula car is lit. Closed-wheel cars get a pair at each end.
function computeLampSpots(model: THREE.Object3D, box: THREE.Box3, openWheel: boolean): LampSpot[] {
  const size = box.getSize(new THREE.Vector3())
  const bodies: THREE.Mesh[] = []
  model.traverse(c => { const m = c as THREE.Mesh; if (m.isMesh && !m.userData.isWheel) bodies.push(m) })
  const ray = new THREE.Raycaster()
  const dirF = new THREE.Vector3(0, 0, -1), dirR = new THREE.Vector3(0, 0, 1)
  // Narrow the offset until the ray finds bodywork — an open wheeler is far
  // narrower at the tail than a GT car, so one fixed offset can't serve both
  const normalMat = new THREE.Matrix3()
  // Panels vary a lot across a few centimetres, so several seats are tried:
  // first the wanted spot, then slightly lower and further inboard, where the
  // bodywork faces forwards/backwards more squarely
  const seat = (xWanted: number, yWanted: number, front: boolean, centred = false): LampSpot | null => {
    const candidates: [number, number][] = []
    for (const dy of [0, -0.04, 0.04, -0.08])
      for (const f of [1, 0.8, 0.6]) candidates.push([xWanted * f, yWanted + size.y * dy])
    for (const [x, y] of candidates) {
      const dir = front ? dirF : dirR
      ray.set(new THREE.Vector3(x, y, front ? box.max.z + 1 : box.min.z - 1), dir)
      const hit = ray.intersectObjects(bodies, true)[0]
      if (!hit?.face) continue
      const normal = hit.face.normal.clone()
        .applyNormalMatrix(normalMat.getNormalMatrix(hit.object.matrixWorld))
        .normalize()
      if (normal.dot(dir) > 0) normal.negate()   // point it outwards
      // Skip panels that face sideways — on the 911's rear haunch the normal
      // swings to (0.83, 0.11, -0.55) and a lamp aligned to it ends up standing
      // on edge against the flank instead of lying across the tail. The limit is
      // loose because the sideways part of the normal gets dropped below anyway,
      // and the tail lights belong on the rounded corner, not the flat middle.
      if (Math.abs(normal.z) < 0.40) continue
      // Follow the panel's rake but not its sideways curve, so the lamp stays
      // square to the car and only tips up or down
      normal.x = 0
      normal.normalize()
      const pos = hit.point.clone()
      if (centred) pos.x = 0

      // How far the same panel carries on either side, so the lamp can be sized
      // to fit instead of hanging off the corner into thin air
      const reach = (step: number) => {
        let out = 0
        for (let k = 1; k <= 14; k++) {
          const px = pos.x + step * k
          ray.set(new THREE.Vector3(px, pos.y, front ? box.max.z + 1 : box.min.z - 1), dir)
          const h2 = ray.intersectObjects(bodies, true)[0]
          if (!h2?.face) break
          const n2 = h2.face.normal.clone()
            .applyNormalMatrix(normalMat.getNormalMatrix(h2.object.matrixWorld)).normalize()
          if (n2.dot(dir) > 0) n2.negate()
          // panel turned away, or the surface fell back — the corner ends here
          // Tolerance is generous: a tail light wraps around the corner, so the
          // panel is expected to fall away somewhat across the lamp's width
          if (Math.abs(n2.z) < 0.40 || Math.abs(h2.point.z - pos.z) > size.z * 0.045) break
          out = Math.abs(px - pos.x)
        }
        return out
      }
      const stepX = size.x * 0.015
      const outward = reach(x >= 0 ? stepX : -stepX)
      const inward  = reach(x >= 0 ? -stepX : stepX)
      // Re-centre in the space that's actually there, then fit the lamp into it
      if (!centred) pos.x += (outward - inward) / 2 * (x >= 0 ? 1 : -1)
      return { pos, normal, front, width: outward + inward }
    }
    return null
  }

  // Grid-mapped off both models: on the GT car the tail lights belong on the
  // corner where the bootlid meets the wing (50% height, 66% of half-width) and
  // the headlights up on the front wing (47%). Lower down they end up in the
  // bumper, further in they slide onto the bonnet. The formula car's light goes
  // at 45% — any lower and it disappears between the rear tyres.
  const xOff = size.x * 0.34   // 68% of half-width — out toward the rear corners
  // Formula car: 40% is the highest point where the tail is still dead vertical
  // (normal 0,0,-1) and the bodywork reaches its rearmost z. Above that the
  // engine cover rakes away and the lamp reads as sitting on top of the car.
  const yRear = box.min.y + size.y * (openWheel ? 0.40 : 0.50)
  // Only brake lights are built as geometry — the headlights are painted onto
  // the model's own lenses in shadeDarkParts, which sits far better than a lamp
  // stuck onto the bodywork
  const spots: LampSpot[] = []
  for (const sx of openWheel ? [0] : [-1, 1]) {
    const rear = seat(sx * xOff, yRear, false, openWheel)
    if (!rear) continue
    if (openWheel) {
      // The engine cover already rakes away 31° at this height, so following the
      // panel would lay the lamp flat on top of the car — a rain light stands
      // upright facing back. It keeps the seat the ray found: anchoring it to
      // box.min.z instead put it behind the rear wing, floating clear of the car.
      rear.normal.set(0, 0, -1)
    }
    spots.push(rear)
  }
  return spots
}

function addCarLights(
  parent: THREE.Object3D, spots: LampSpot[], box: THREE.Box3, openWheel: boolean,
  tailGeo: THREE.BufferGeometry | null,
): CarLights {
  const size = box.getSize(new THREE.Vector3())
  // DoubleSide: the band's winding follows the panel it was probed from, so it
  // must not depend on facing the camera the 'right' way round
  const mat = new THREE.MeshBasicMaterial({ color: BRAKE_OFF, side: THREE.DoubleSide })
  // Lenses built onto the bodywork beat anything stuck on top of it
  if (tailGeo) {
    parent.add(new THREE.Mesh(tailGeo, mat))
    return { mat, braking: false }
  }
  const FWD = new THREE.Vector3(0, 0, 1)
  for (const s of spots) {
    // Width is capped by however much panel the seat actually offers, so a lamp
    // can't stick out past the corner of the car
    const wanted = size.x * (openWheel ? 0.11 : 0.13)
    const w = Math.max(Math.min(wanted, s.width), size.x * 0.05)
    // Formula rain light is a square panel; a GT car's tail light is a strip
    const h = openWheel ? w : Math.max(size.y * 0.07, 0.035)
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), mat)
    // Sit just proud of the panel so it doesn't z-fight with the bodywork
    lamp.position.copy(s.pos).addScaledVector(s.normal, 0.022)
    // Local quaternion, not lookAt — the parent group is already positioned and
    // rotated on track, so a world-space aim would come out wrong
    lamp.quaternion.setFromUnitVectors(FWD, s.normal)
    parent.add(lamp)
  }
  return { mat, braking: false }
}

// Wing and glass are unnamed too, so they're classified by shape. Rather than
// swapping materials (which clone() shares between laps) the darkening rides in
// a vertex colour attribute: white everywhere, near-black on wing and glass.
// three multiplies it with the material colour, so the same shared attribute
// works for every lap colour. Not fully black — a flat 0 loses all the edges.
const DARK_TINT = 0.08
// Lenses go the other way: >1 multiplied with any lap colour clamps to white, so
// the lens reads as a lamp rather than as body paint
const HEAD_TINT = 5
function shadeDarkParts(model: THREE.Object3D, box: THREE.Box3, parts?: CarModelParts): Set<THREE.Mesh> {
  const size = box.getSize(new THREE.Vector3())
  const meshes: THREE.Mesh[] = []
  model.traverse(c => { const m = c as THREE.Mesh; if (m.isMesh && !m.userData.isWheel) meshes.push(m) })

  // A named model says which part is glass and which is a lamp, so none of the
  // shape guessing below is needed — and the triangle-area test would have to
  // walk every triangle of all 166 meshes to reach the same answer
  if (parts) {
    const dark = new Set<THREE.Mesh>()
    for (const mesh of meshes) {
      const lit = parts.head.test(mesh.name) || parts.lamp.test(mesh.name)
      const glass = !lit && parts.glass.test(mesh.name)
      if (glass) dark.add(mesh)
      const tint = lit ? HEAD_TINT : glass ? DARK_TINT : 1
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute
      // Every mesh needs the attribute: applyLapColor builds materials with
      // vertexColors on, and one without it would render undefined
      mesh.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(tint), 3))
    }
    return dark
  }

  // Measured in car space, same as the bounding boxes it gets compared against —
  // the model carries its scale on the root, so raw geometry area would be off
  // by that factor squared and no shell would ever look thin enough
  const triArea = (m: THREE.Mesh) => {
    m.updateWorldMatrix(true, false)
    const pos = m.geometry.attributes.position as THREE.BufferAttribute
    const index = m.geometry.index
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    const ab = new THREE.Vector3(), ac = new THREE.Vector3()
    const count = index ? index.count : pos.count
    let area = 0
    for (let i = 0; i < count; i += 3) {
      const i0 = index ? index.getX(i) : i, i1 = index ? index.getX(i + 1) : i + 1, i2 = index ? index.getX(i + 2) : i + 2
      a.fromBufferAttribute(pos, i0).applyMatrix4(m.matrixWorld)
      b.fromBufferAttribute(pos, i1).applyMatrix4(m.matrixWorld)
      c.fromBufferAttribute(pos, i2).applyMatrix4(m.matrixWorld)
      area += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2
    }
    return area
  }

  const wingZ = box.min.z + size.z * 0.15   // rear 15% of the car
  const wingY = box.min.y + size.y * 0.55
  let wingMesh = false
  const dark = new Set<THREE.Mesh>()
  for (const mesh of meshes) {
    const mb = new THREE.Box3().setFromObject(mesh)
    const ms = mb.getSize(new THREE.Vector3())
    const mc = mb.getCenter(new THREE.Vector3())
    // A shell (glass) covers far less area than its bounding box; solid
    // bodywork of the same extent covers two to three times as much
    const shell = 2 * (ms.x * ms.y + ms.x * ms.z + ms.y * ms.z)
    const ratio = shell > 1e-6 ? triArea(mesh) / shell : 1
    const yTop = (mb.max.y - box.min.y) / size.y
    if (yTop > 0.85 && ratio < 0.35 && mc.y > box.min.y + size.y * 0.5) dark.add(mesh)   // glazing
    if (mc.z < wingZ && mc.y > wingY) { dark.add(mesh); wingMesh = true }                // rear wing
  }

  // The glazing mesh holds the headlight lenses too — a ray at the headlight
  // hits the same part as the windscreen, so those vertices get lit instead of
  // darkened (see HEAD_TINT)
  const headZ = box.min.z + size.z * 0.80        // front fifth of the car
  const headXmin = size.x * 0.18                 // off-centre, not the nose
  const headYmin = box.min.y + size.y * 0.35
  const headYmax = box.min.y + size.y * 0.70

  const v = new THREE.Vector3()
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute
    const col = new Float32Array(pos.count * 3).fill(1)
    const wholeMesh = dark.has(mesh)
    mesh.updateWorldMatrix(true, false)
    for (let i = 0; i < pos.count; i++) {
      // Where the wing is welded into the body mesh (the formula car), fall back
      // to shading the vertices that sit in the wing's corner of the car
      let isDark = wholeMesh
      if (!isDark && !wingMesh) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
        isDark = v.y > wingY && v.z < wingZ
      }
      if (!isDark) continue
      // Only glass can become a headlight, so body panels can't light up by mistake
      let tint = DARK_TINT
      if (wholeMesh) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
        if (v.z > headZ && Math.abs(v.x) > headXmin && v.y > headYmin && v.y < headYmax) tint = HEAD_TINT
      }
      col[i * 3] = tint; col[i * 3 + 1] = tint; col[i * 3 + 2] = tint
    }
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3))
  }
  return dark
}

// A real 911 tail light is a clean narrow band across the tail, so that is what
// gets built: the bodywork is probed at even steps across the width and the hits
// become a smooth strip lying on the panel. Cutting the car's own triangles out
// instead followed the shape but left ragged, blotchy edges wherever the zone
// sliced through them. The band ends by itself where the panel turns into the
// flank, so its width needs no hand-tuning.
function buildTailLightBand(model: THREE.Object3D, box: THREE.Box3, skip: Set<THREE.Mesh>): THREE.BufferGeometry | null {
  const size = box.getSize(new THREE.Vector3())
  const yMid = box.min.y + size.y * 0.46
  const xReach = size.x * 0.48
  const STEPS = 72
  // Like the real car: chunky lamp units out on the corners, joined by a much
  // thinner strip across the middle, with a smooth transition between the two
  const H_OUTER = size.y * 0.024
  const H_INNER = size.y * 0.008
  const halfHAt = (x: number) => {
    const t = Math.min(1, Math.max(0, (Math.abs(x) / xReach - 0.42) / 0.28))
    return H_INNER + (H_OUTER - H_INNER) * (t * t * (3 - 2 * t))
  }

  const bodies: THREE.Mesh[] = []
  model.traverse(o => {
    const m = o as THREE.Mesh
    if (m.isMesh && !m.userData.isWheel && !skip.has(m)) bodies.push(m)
  })
  if (!bodies.length) return null

  const ray = new THREE.Raycaster()
  const back = new THREE.Vector3(0, 0, 1)
  const normalMat = new THREE.Matrix3()
  // One probe: where does the panel sit at this x/y, and which way does it face?
  const probe = (x: number, y: number) => {
    ray.set(new THREE.Vector3(x, y, box.min.z - 1), back)
    const hit = ray.intersectObjects(bodies, true)[0]
    if (!hit?.face) return null
    const n = hit.face.normal.clone()
      .applyNormalMatrix(normalMat.getNormalMatrix(hit.object.matrixWorld)).normalize()
    if (n.dot(back) > 0) n.negate()
    if (-n.z < 0.45) return null           // panel has turned into the flank
    return hit.point.clone().addScaledVector(n, 0.012)
  }

  const out: number[] = []
  let prev: { top: THREE.Vector3; bot: THREE.Vector3 } | null = null
  for (let i = 0; i <= STEPS; i++) {
    const x = -xReach + (2 * xReach * i) / STEPS
    const halfH = halfHAt(x)
    const top = probe(x, yMid + halfH)
    const bot = probe(x, yMid - halfH)
    // One hit is enough: a crease can swallow the upper or lower probe, and
    // dropping the whole column there would tear a hole in the middle of the band
    let cur: { top: THREE.Vector3; bot: THREE.Vector3 } | null = null
    if (top && bot) cur = { top, bot }
    else if (top) cur = { top, bot: new THREE.Vector3(x, yMid - halfH, top.z) }
    else if (bot) cur = { top: new THREE.Vector3(x, yMid + halfH, bot.z), bot }
    if (prev && cur) {
      // Two triangles bridging this column and the previous one. Wound so the
      // face normal points back out of the car — the other way round the strip
      // is culled and simply doesn't show from behind.
      out.push(prev.top.x, prev.top.y, prev.top.z, cur.bot.x, cur.bot.y, cur.bot.z, prev.bot.x, prev.bot.y, prev.bot.z)
      out.push(prev.top.x, prev.top.y, prev.top.z, cur.top.x, cur.top.y, cur.top.z, cur.bot.x, cur.bot.y, cur.bot.z)
    }
    prev = cur
  }
  if (out.length < 9) return null
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
  geo.computeVertexNormals()
  return geo
}

// Gather the tagged wheels out of a cloned car model
function collectWheels(model: THREE.Object3D): CarWheel[] {
  const out: CarWheel[] = []
  model.traverse(c => {
    const mesh = c as THREE.Mesh
    if (!mesh.isMesh || !mesh.userData.isWheel || !mesh.parent) return
    // clone() shares materials — each tyre needs its own to show its own
    // temperature. Rims and discs turn along but keep the shared material.
    const tyre = mesh.userData.isTyre !== false
    const mat = tyre ? new THREE.MeshStandardMaterial({ color: TYRE_BASE, roughness: 0.9 })
                     : (mesh.material as THREE.MeshStandardMaterial)
    if (tyre) mesh.material = mat
    // The part hangs from its spinner, which hangs from its pivot — see prepareWheels
    const spinner = mesh.parent
    if (!spinner.parent) return
    out.push({
      pivot: spinner.parent,
      mesh: spinner,
      tyre,
      front: mesh.userData.wheelFront,
      corner: mesh.userData.wheelCorner,
      radius: mesh.userData.wheelRadius,
      axis: mesh.userData.wheelAxis,
      spinSign: mesh.userData.wheelSpin,
      mat,
    })
  })
  return out
}

// Scale a model so the car WIDTH (shorter horizontal axis) = targetWidth and sit
// it on y = 0 — or, true to size in metres, by the world's own scale. Every car
// used to be drawn 2.1 m wide: a Legends car came out as big as a prototype, and
// sat wider on the road than it drives.
function fitToWorldUnits(model: THREE.Object3D, targetWidth: number | null, unitsPerMetre: number) {
  const box  = new THREE.Box3().setFromObject(model)
  const size = box.getSize(new THREE.Vector3())
  // Use the shorter of X and Z — that's the car width, not the length
  const carWidth = Math.min(size.x, size.z)
  const scale = targetWidth == null ? unitsPerMetre : targetWidth / Math.max(carWidth, 0.001)
  model.scale.setScalar(scale)
  // Re-compute box after scaling and centre + ground the model
  const box2   = new THREE.Box3().setFromObject(model)
  const center = box2.getCenter(new THREE.Vector3())
  model.position.set(-center.x, -box2.min.y, -center.z)
}

// Fallback box-car used while the OBJ is loading
function buildPlaceholderCar(scale = 1): THREE.Group {
  const group = new THREE.Group()
  // Yaw first, pitch about the already-turned lateral axis — with the default
  // XYZ order the pitch would tilt about the world X axis and roll the car
  group.rotation.order = 'YXZ'
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.4 * scale, 0.55 * scale, 3.5 * scale), new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.6 }))
  body.position.y = 0.35 * scale
  body.castShadow = true
  group.add(body)
  return group
}


// ── Tyre temperature colouring ───────────────────────────────────────────────
// Measured range in a Cup car stint: ~30 °C cold, 100 °C hot. Blue → green →
// red across that, kept dark so the wheels still read as tyres rather than sweets.
const TYRE_BASE = 0x141414
const TYRE_COLD = 55, TYRE_HOT = 110   // dead black up to 55 °C, then into the red
const tyreColor = (() => {
  // Black when cold, glowing toward red as the tyre heats up — a tyre should look
  // like a tyre at rest, so the colour only creeps in with temperature
  const cold = new THREE.Color(TYRE_BASE)
  const warm = new THREE.Color(0x6b1512)   // dark red
  const hot  = new THREE.Color(0xe8442c)   // bright red
  const out  = new THREE.Color()
  return (c: number) => {
    const t = Math.max(0, Math.min(1, (c - TYRE_COLD) / (TYRE_HOT - TYRE_COLD)))
    if (t < 0.5) out.copy(cold).lerp(warm, t * 2)
    else out.copy(warm).lerp(hot, (t - 0.5) * 2)
    return out
  }
})()

// iRacing's Yaw is in its own frame, so it needs a per-session offset to line up
// with the viewer's world. Averaged over the lap the car points where it is
// going, so the mean difference between GPS heading and Yaw is that offset —
// measured at 1.5° residual scatter, and the leftover is the slip angle itself.
function calibrateYaw(lap: LapReplayData, tf: WorldTF): number | null {
  if (lap.yaw.length !== lap.lat.length || lap.lat.length < 60) return null
  let sumS = 0, sumC = 0, n = 0
  for (let i = 10; i < lap.lat.length - 10; i += 3) {
    // Fast samples only: at low speed the GPS heading is noisy and the car is
    // often sideways anyway, both of which drag the offset off. Measured scatter
    // over fast samples is 1.5°, which is the slip angle itself.
    if ((lap.speed[i] ?? 0) < 15) continue
    const a = toWorld(lap.lat[i - 10], lap.lon[i - 10], 0, tf)
    const b = toWorld(lap.lat[i + 10], lap.lon[i + 10], 0, tf)
    const dx = b.x - a.x, dz = b.z - a.z
    if (dx * dx + dz * dz < 0.04) continue        // barely moving, heading is noise
    const d = Math.atan2(dx, dz) - lap.yaw[i]
    sumS += Math.sin(d); sumC += Math.cos(d); n++
  }
  return n > 30 ? Math.atan2(sumS / n, sumC / n) : null
}

// Line-art weather glyph for the conditions card
function WeatherIcon({ kind, color }: { kind: 'sun' | 'partly' | 'cloud' | 'rain'; color: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={color}
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'sun' && (<>
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.6v2.1M12 19.3v2.1M2.6 12h2.1M19.3 12h2.1M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M18.7 5.3l-1.5 1.5M6.8 17.2l-1.5 1.5" />
      </>)}
      {kind === 'partly' && (<>
        <circle cx="8.6" cy="8.2" r="2.9" />
        <path d="M8.6 2.8v1.5M3.2 8.2h1.5M4.7 4.3l1.1 1.1M12.5 4.3l-1.1 1.1" />
        <path d="M7.4 19.4h9.1a3.4 3.4 0 0 0 .3-6.8 4.9 4.9 0 0 0-9.4 1.2 2.9 2.9 0 0 0 0 5.6Z" />
      </>)}
      {kind === 'cloud' && (
        <path d="M6.9 18.4h9.6a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.1 3.1 0 0 0 0 5.9Z" />
      )}
      {kind === 'rain' && (<>
        <path d="M6.9 15.2h9.6a3.6 3.6 0 0 0 .3-7.2 5.2 5.2 0 0 0-9.9 1.3 3.1 3.1 0 0 0 0 5.9Z" />
        <path d="M9.2 18.1l-.9 2.4M13 18.1l-.9 2.4M16.8 18.1l-.9 2.4" />
      </>)}
    </svg>
  )
}

/** Compiles in the background and says when it is done, as three's compileAsync
 *  does. That one keeps asking after a material that has been disposed of since,
 *  a layout or a recording changed while it was loading, and throws from its
 *  timer; this one lets go of it. It keeps to the programs asked for here: a
 *  material can be given another one before these are done. */
function compiled(renderer: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene | null = null) {
  const waiting = new Set<{ program?: WebGLProgram; isReady: () => boolean }>()
  for (const m of renderer.compile(root, camera, scene)) {
    const { currentProgram } = renderer.properties.get(m) as { currentProgram?: { program?: WebGLProgram; isReady: () => boolean } }
    if (currentProgram) waiting.add(currentProgram)
  }
  return new Promise<void>(done => {
    const look = () => {
      for (const p of waiting) if (!p.program || p.isReady()) waiting.delete(p)
      if (waiting.size) setTimeout(look, 10)
      else done()
    }
    setTimeout(look, 10)
  })
}

/** For a layout that brings its own controls. The viewer then draws the scene
 *  and nothing else, and is driven through the replay store instead. */
export interface BareOptions {
  /** Pixels covered by the layout's own cards. The view is centred on what is
   *  left, so the car does not end up underneath one of them. */
  insets: { top: number; right: number; bottom: number; left: number }
  /** The lap the camera follows */
  followKey: string | null
  /** Show the weather and tyre cards */
  cards: boolean
  /** Have them in the pit wall's own look: one on each side, square and opaque */
  flat?: boolean
}

export default function Replay3DViewer({ bare }: { bare?: BareOptions } = {}) {
  const t = useT()
  const { sessions, selectedLapKeys, crosshairTime, setCrosshairTime, units } = useSessionStore()
  const mountRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)
  const carMeshesRef = useRef<THREE.Mesh[]>([])  // holds THREE.Group[] at runtime
  const carWheelsRef = useRef<CarWheel[][]>([])  // per lap, once the model has loaded
  const carLightsRef = useRef<CarLights[]>([])
  const cameraPosRef = useRef(new THREE.Vector3())
  const cameraTargetRef = useRef(new THREE.Vector3())
  const cloudGroupsRef = useRef<Array<{group: THREE.Group; vx: number; vz: number}>>([]);

  // Scene handles the weather effect needs to mutate after the scene was built
  const sceneRef   = useRef<THREE.Scene | null>(null)
  const sunRef     = useRef<THREE.DirectionalLight | null>(null)
  const ambientRef = useRef<THREE.HemisphereLight | null>(null)
  const roadMatRef = useRef<THREE.MeshStandardMaterial | null>(null)
  const skyRef = useRef<SkyDome | null>(null)
  const hillMatsRef = useRef<THREE.MeshStandardMaterial[]>([])
  // Which way the sunlight comes from — the light itself moves with the car, so
  // its shadows stay sharp wherever on the circuit the camera is
  const sunDirRef = useRef(new THREE.Vector3(0.45, 0.8, 0.35).normalize())
  // Swap the prepared colours onto the lines. In lap mode the vertex colours are
  // plain white so the material's own colour comes through unchanged.
  const applyLineMode = (mode: 'lap' | 'telemetry' | 'delta') => {
    for (const { mesh, lapColour, isRef, sets } of lineColoursRef.current) {
      const arr = sets[mode] ?? sets.lap
      mesh.geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3))
      const mat = mesh.material as THREE.MeshBasicMaterial
      // Vertex colours *multiply* the material's own. Left on the lap colour,
      // grey came out blue over a teal lap and green came out teal — the shown
      // colour was the product of two, never the one meant. White in the
      // reading modes lets the vertex colour through untouched; in lap mode the
      // vertex colours are white instead and the material carries the colour.
      // The reference lap keeps its own colour in delta mode: there is nothing to
      // compare it against, and a white line reads as a fourth state rather than
      // as the lap everything else is measured from.
      const plain = mode === 'lap' || (mode === 'delta' && isRef)
      mat.color.set(plain ? lapColour : 0xffffff)
      mat.vertexColors = true
      mat.needsUpdate = true
    }
  }
  const wetRef     = useRef(0)   // 0 dry … 1 soaked, set by the weather effect
  const rainRef    = useRef<{ mesh: THREE.Mesh; uniforms: { uTime: { value: number } } }>(null)
  // The renderer outlives the scenes it draws. Each change of laps builds a new
  // scene, and with a new renderer every one of its hundred shaders had to be
  // built by the graphics driver all over again — longer than the scene itself.
  // Scenes taken down wait in `retired` until the next one has its shaders, or
  // the last user of each would take it along.
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const retiredRef = useRef<(() => void)[]>([])
  // The first frame is on screen; until then the loading sign covers the scene
  const [sceneReady, setSceneReady] = useState(false)
  /** The slowest call to the graphics card, for the frame diagnostics */
  const gpuWatchRef = useRef({ wrapped: false, name: '', ms: 0 })
  // Bumped after each scene rebuild so the weather effect can re-apply itself
  const [sceneEpoch, setSceneEpoch] = useState(0)

  // Pick the model from the car name: one for each class of car iRacing has.
  // See lib/carModels.ts.
  //
  // Per lap, not per replay: laps of two cars round the same circuit can be
  // selected together, and one model for all of them put a Mercedes body on the
  // Porsche's line.
  const modelFor = useCallback((lapKeyStr: string): CarModelSpec => {
    const { sessionId } = lapKeyStr ? parseLapKey(lapKeyStr) : { sessionId: '' }
    return modelForCar(sessions.find(s => s.id === sessionId)?.car ?? '')
  }, [sessions])

  // Load the models of every car in the library ahead of time, once the app is
  // idle, so even the first switch to another car finds its model ready
  const libraryModels = [...new Set(sessions.map(s => modelForCar(s.car ?? '').url))].sort().join('|')
  useEffect(() => {
    if (!libraryModels) return
    const urls = libraryModels.split('|')
    let k = 0
    // One at a time, each when the app has a moment: parsing a model holds the
    // main thread for a while, and all of them at once would stall the replay
    const idle = (fn: () => void) => typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(fn, { timeout: 4000 })
      : setTimeout(fn, 400)
    let cancelled = false
    const next = () => {
      if (cancelled || k >= urls.length) return
      loadCarModel(urls[k++]).catch(() => {}).finally(() => idle(next))
    }
    const start = window.setTimeout(() => idle(next), 1500)
    return () => { cancelled = true; window.clearTimeout(start) }
  }, [libraryModels])
  // What the scene has to rebuild for — the models in play, in lap order
  // Set further down, from the laps that have arrived

  // Refs that the animation loop reads (avoids stale closures with useEffect deps)
  const playingRef = useRef(false)
  const speedRef = useRef(1)
  const currentTimeRef = useRef(0)
  const crosshairRef = useRef<number | null>(null)
  const cameraModeRef = useRef<CameraMode>('chase')
  const zoomRef = useRef(1)   // mouse wheel: >1 pulls back, <1 moves in
  // Free camera: where it stands relative to the car it follows. The angles are
  // world-referenced, not car-referenced — a camera that swung round with every
  // corner would be no use for looking at anything but the car. `init` asks the
  // animation loop to read the angles off wherever the last camera stood, so
  // taking over never jumps the view.
  const orbitRef = useRef({ yaw: 0, pitch: 0.25, radius: 0, init: false })
  // The track camera: where it is and which way it looks (pitch above zero
  // looks down), kept across laps. `init` puts it back over the whole circuit.
  // `dist` is how far it is to the spot it looks at and `view` how large the
  // scene in front of it is — what the mouse handlers and the fog need — and
  // `radius`/`metre` the circuit's size and the scene's metre.
  const trackOrbitRef = useRef({ yaw: 0.6, pitch: 0.85, eyeX: 0, eyeY: 0, eyeZ: 0, init: true, dist: 1, view: 1, radius: 1, metre: 1 })
  /** Keys held down to fly the track camera — W A S D, Q E, Shift */
  const flyKeysRef = useRef(new Set<string>())
  const followIdxRef = useRef(0)
  const bareRef = useRef(bare)
  bareRef.current = bare
  const insetsRef = useRef(bare?.insets ?? null)
  insetsRef.current = bare?.insets ?? null
  const unitsRef = useRef<UnitSystem>('metric')   // read by the animation loop

  const [laps, setLaps] = useState<LapReplayData[]>([])
  // Of the laps on hand, not of those just picked: the picked ones arrive a
  // moment later, and a key that changed before them built the whole scene twice,
  // once more with the old laps and then again with the new
  const modelKey = laps.map(l => modelFor(l.lapKey).url).join('|')
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [playbackSpeed, setPlaybackSpeed] = useState(1)
  // currentT is where the slider was last put by hand — a pause, a scrub, a jump.
  // While playing, the slider and the clock are written straight to the DOM like
  // the rest of the HUD: setting this state seven times a second re-rendered the
  // whole viewer each time, and the replay hitched with it.
  const [currentT, setCurrentT] = useState(0)
  const sliderFillRef = useRef<HTMLDivElement | null>(null)
  const sliderKnobRef = useRef<HTMLDivElement | null>(null)
  const sliderInputRef = useRef<HTMLInputElement | null>(null)
  const clockRef = useRef<HTMLSpanElement | null>(null)
  // Frame diagnostics, shown with P: where the time of a frame goes
  const statsRef = useRef<HTMLDivElement | null>(null)
  const statsOnRef = useRef(false)
  // How often the viewer re-renders, and whether extra channels are still
  // loading — both run on the thread the replay is drawn on
  const renderCountRef = useRef(0)
  renderCountRef.current++
  const loadingExtrasRef = useRef(false)
  // The last long task the browser reported (over 50 ms, not a frame of ours)
  const longTaskRef = useRef({ at: 0, ms: 0, name: '' })
  // Switched off with the diagnostics (see the P key below)
  // useEffect(() => {
  //   if (typeof PerformanceObserver === 'undefined') return
  //   let obs: PerformanceObserver | null = null
  //   try {
  //     obs = new PerformanceObserver(list => {
  //       for (const e of list.getEntries()) {
  //         const attribution = (e as PerformanceEntry & { attribution?: { containerType?: string; name?: string }[] }).attribution?.[0]
  //         longTaskRef.current = { at: e.startTime + e.duration, ms: e.duration, name: attribution?.containerType || e.name }
  //       }
  //     })
  //     obs.observe({ type: 'longtask', buffered: false })
  //   } catch { /* not supported */ }
  //   return () => obs?.disconnect()
  // }, [])
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'))
  // The app's theme, under another name for the two effects below that build
  // and light the scene — see there for why they do not follow it directly
  const appDark = isDark
  const [cameraMode, setCameraMode] = useState<CameraMode>('chase')
  // Whether the mouse has taken the view somewhere it cannot be put back with
  // the camera buttons — zoomed, or swung round on the free camera. Only then is
  // there anything for a reset button to do, so only then is one shown. Mirrored
  // in a ref because the wheel fires far too often to re-render on.
  const [cameraMoved, setCameraMoved] = useState(false)
  const cameraMovedRef = useRef(false)
  const syncCameraMoved = useCallback(() => {
    const moved = Math.abs(zoomRef.current - 1) > 0.01 || cameraModeRef.current === 'free'
    if (moved === cameraMovedRef.current) return
    cameraMovedRef.current = moved
    setCameraMoved(moved)
  }, [])
  // How the driving lines are coloured. All three sets are worked out once when
  // the scene is built and swapped on the geometry afterwards — rebuilding the
  // scene on every click would stall for a second on a long circuit.
  const [lineMode, setLineMode] = useState<'lap' | 'telemetry' | 'delta'>('lap')
  const lineModeRef = useRef(lineMode)
  lineModeRef.current = lineMode
  const lineColoursRef = useRef<{
    mesh: THREE.Mesh; lapColour: number; isRef: boolean; sets: Record<string, Float32Array>
  }[]>([])
  const [hudScale, setHudScale] = useState(1)
  const [conditions, setConditions] = useState<TrackConditions | null>(null)
  // Real track time: the scene lit for the hour the session was run at — day,
  // the blue hour, or night — whatever the app's theme. Off, the theme decides:
  // daylight in the light theme, the blue hour in the dark one. Remembered.
  const [realTime, setRealTime] = useState(() => {
    try { return localStorage.getItem('sre.realTrackTime') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('sre.realTrackTime', realTime ? '1' : '0') } catch { /* storage blocked */ }
  }, [realTime])
  const sessionHour = useMemo(() => hourOfDay(conditions?.timeOfDay), [conditions?.timeOfDay])
  const lightPhase: LightPhase = realTime && sessionHour != null ? phaseAt(sessionHour) : appDark ? 'dusk' : 'day'
  const [weatherOpen, setWeatherOpen] = useState(true)
  // Which lap the camera follows — index into `laps`, 0 (the fastest) by default
  const [followIdx, setFollowIdx] = useState(0)

  const hudSpeedRefs  = useRef<(HTMLSpanElement  | null)[]>([])
  const hudGearRefs   = useRef<(HTMLSpanElement  | null)[]>([])
  const hudThrRefs    = useRef<(HTMLDivElement   | null)[]>([])
  const hudBrkRefs    = useRef<(HTMLDivElement   | null)[]>([])
  const hudWheelRefs  = useRef<(HTMLImageElement  | null)[]>([])
  const hudDegRefs    = useRef<(HTMLSpanElement  | null)[]>([])
  const hudFuelRefs   = useRef<(HTMLSpanElement  | null)[]>([])
  const hudDeltaRefs  = useRef<(HTMLSpanElement  | null)[]>([])
  // Tyre card: one entry per corner, three bands each, plus the wear readout
  const tyreBandRefs  = useRef<Record<string, (HTMLDivElement | null)[]>>({ LF: [], RF: [], LR: [], RR: [] })
  const tyreWearRefs  = useRef<Record<string, HTMLSpanElement | null>>({ LF: null, RF: null, LR: null, RR: null })
  const tyreTempRefs  = useRef<Record<string, (HTMLSpanElement | null)[]>>({ LF: [], RF: [], LR: [], RR: [] })
  const absLampRef    = useRef<HTMLSpanElement | null>(null)
  const spinLampRef   = useRef<HTMLSpanElement | null>(null)
  const [tyresOpen, setTyresOpen] = useState(true)
  const mapDotRefs       = useRef<(SVGCircleElement | null)[]>([])
  const hudTraceRefs     = useRef<(HTMLCanvasElement | null)[]>([])
  const trackMapDataRef  = useRef<{ d: string; startXY: [number, number]; toMapXY: (lat: number, lon: number) => [number, number] } | null>(null)

  const lapTimes = useMemo(() =>
    laps.map(lap => {
      const { sessionId, lapNumber } = parseLapKey(lap.lapKey)
      return sessions.find(s => s.id === sessionId)?.laps.find(l => l.lap_number === lapNumber)?.lap_time ?? null
    }),
    [laps, sessions]
  )

  const trackMapData = useMemo(() => {
    if (laps.length === 0 || laps[0].lat.length === 0) return null
    const lap = laps[0]
    const minLat = Math.min(...lap.lat), maxLat = Math.max(...lap.lat)
    const minLon = Math.min(...lap.lon), maxLon = Math.max(...lap.lon)
    const latR = maxLat - minLat || 0.001
    const lonR = maxLon - minLon || 0.001
    // Same longitude correction as the world transform, or the minimap shows a
    // differently distorted track than the 3D scene next to it
    const lonScale = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180)
    const scale = 90 / Math.max(latR, lonR * lonScale)
    const toMapXY = (lat: number, lon: number): [number, number] => [
      5 + (lon - minLon) * scale * lonScale,
      95 - (lat - minLat) * scale,
    ]
    const step = Math.max(1, Math.floor(lap.lat.length / 400))
    let d = ''
    for (let i = 0; i < lap.lat.length; i += step) {
      const [x, y] = toMapXY(lap.lat[i], lap.lon[i])
      d += `${d === '' ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)} `
    }
    d += 'Z'
    return { d, startXY: toMapXY(lap.lat[0], lap.lon[0]), toMapXY }
  }, [laps])

  useEffect(() => { trackMapDataRef.current = trackMapData }, [trackMapData])

  // Always holds the store's crosshair, even while `crosshairRef` is cleared
  const crosshairWantedRef = useRef<number | null>(null)
  useEffect(() => { crosshairWantedRef.current = crosshairTime }, [crosshairTime])

  // A request to run from a given moment, sent by the event log.
  //
  // It has to survive the reload that selecting the event's lap sets off,
  // because the reload puts playback back to paused — so the request is held
  // here and the reload picks it up. Stamped with the time it arrived and
  // honoured only briefly, or a request that never met a reload would fire on
  // some later, unrelated change of laps.
  const playFromRef = useRef<{ t: number; at: number } | null>(null)
  useEffect(() => {
    const onPlayFrom = (e: Event) => {
      const t = (e as CustomEvent<number>).detail
      if (typeof t !== 'number') return
      playFromRef.current = { t, at: performance.now() }
      currentTimeRef.current = t
      crosshairRef.current = t
      setCurrentT(t)
      setPlaying(true)
    }
    window.addEventListener('sre-play-from', onPlayFrom)
    return () => window.removeEventListener('sre-play-from', onPlayFrom)
  }, [])

  // Reset to start on new file load.
  //
  // Except when something has already asked for a position. Jumping to an
  // event selects the lap it belongs to, which reloads `laps` a moment later —
  // and this used to wipe the crosshair the click had just set, dropping the
  // replay back at the start line. The store's value does not change in that
  // sequence, so nothing would have restored it.
  useEffect(() => {
    if (laps.length === 0) return
    const t0 = laps[0].timestamps[0]
    const tEnd = laps[0].timestamps[laps[0].timestamps.length - 1]

    // A request from the event log outranks the reset: it asked for this exact
    // moment and asked to be running at it
    const req = playFromRef.current
    if (req && performance.now() - req.at < 2000 && req.t >= t0 && req.t <= tEnd) {
      playFromRef.current = null
      currentTimeRef.current = req.t
      crosshairRef.current = req.t
      setCurrentT(req.t)
      setPlaying(true)
      return
    }
    playFromRef.current = null

    const wanted = crosshairWantedRef.current
    // Range-checked, so a crosshair left over from another session cannot
    // strand the replay outside the lap
    const keep = wanted != null && wanted >= t0 && wanted <= tEnd
    currentTimeRef.current = keep ? wanted! : t0
    crosshairRef.current = keep ? wanted! : null
    setCurrentT(keep ? wanted! : t0)
    setPlaying(false)
  }, [laps])

  useEffect(() => { cameraModeRef.current = cameraMode }, [cameraMode])
  useEffect(() => { followIdxRef.current = followIdx }, [followIdx])
  useEffect(() => { unitsRef.current = units }, [units])
  // A new lap selection resets the camera to the first (fastest) lap
  useEffect(() => { setFollowIdx(0); followIdxRef.current = 0 }, [laps])
  // …unless the layout around the viewer says which lap to follow
  const followKey = bare?.followKey ?? null
  useEffect(() => {
    if (followKey == null) return
    const i = laps.findIndex(l => l.lapKey === followKey)
    if (i >= 0) setFollowIdx(i)
  }, [laps, followKey])
  useEffect(() => {
    const read = () => setIsDark(document.documentElement.classList.contains('dark'))
    const obs = new MutationObserver(read)
    obs.observe(document.documentElement, { attributeFilter: ['class'] })
    // Read once more now the watch is in place. Mounted together with the app,
    // the viewer read the theme before the app had applied it, and the change
    // could land while no observer was listening — React sets effects up, takes
    // them down and sets them up again in development — so the playback bar and
    // the HUD stayed light in a dark app.
    read()
    return () => obs.disconnect()
  }, [])
  useEffect(() => { playingRef.current = playing }, [playing])
  useEffect(() => { speedRef.current = playbackSpeed }, [playbackSpeed])
  useEffect(() => { crosshairRef.current = crosshairTime }, [crosshairTime])

  // ── Data fetch ─────────────────────────────────────────────────────────────
  useEffect(() => {
    // setLoading(false) matters here: bailing out while an earlier fetch was still
    // running used to leave `loading` stuck on, and the loading branch renders
    // before the empty-selection one — so the viewer sat on "Loading 3D data…"
    if (selectedLapKeys.length === 0 || sessions.length === 0) { setLaps([]); setLoading(false); return }
    setLoading(true)
    // Only what the scene needs to appear. The rest arrives afterwards — a
    // Nordschleife lap is 26k samples, so all 33 channels at once means ~6.6 MB
    // per lap over the IPC bridge, and parsing that blocks the UI outright.
    // Roll comes with them rather than with the extras: the road's banking is
    // read off it while the scene is built, and arriving afterwards it left every
    // banked corner flat under a car leaning with it.
    const CHANNELS = ['Lat', 'Lon', 'Alt', 'Speed', 'Gear', 'Throttle', 'Brake', 'SteeringWheelAngle', 'FuelLevel', 'OnPitRoad', 'Roll'] as const
    // Toggling laps quickly leaves several fetches in flight — without this an
    // older one can land last and overwrite the current selection's data
    let cancelled = false
    // The cars along with their laps, so the scene finds them ready
    for (const url of new Set(selectedLapKeys.map(k => modelFor(k).url))) loadCarModel(url).catch(() => { /* asked for again by the scene */ })

    ;(async () => {
      const out: LapReplayData[] = []
      for (let ci = 0; ci < selectedLapKeys.length && !cancelled; ci++) {
        const key = selectedLapKeys[ci]
        const { sessionId, lapNumber } = parseLapKey(key)
        const sess = sessions.find(s => s.id === sessionId)
        if (!sess) continue
        const avail = new Set(sess.available_channels.map(c => c.name))
        if (!avail.has('Lat') || !avail.has('Lon')) continue
        try {
          const results = await Promise.all(
            CHANNELS.map(ch =>
              avail.has(ch)
                ? invoke<LapChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel: ch })
                    .then(r => r[0] ?? null)
                : Promise.resolve(null)
            )
          )
          const [latD, lonD, altD, speedD, gearD, throttleD, brakeD, steeringD, fuelD, pitD, rollD] = results
          if (!latD || !lonD) continue
          const n = latD.samples.length
          const fill = (d: LapChannelData | null, def = 0) => d ? d.samples : new Array<number>(n).fill(def)
          out.push({
            lapKey: key, lapNumber, colorIndex: ci,
            lat: latD.samples, lon: lonD.samples,
            alt: fill(altD),
            speed: fill(speedD),
            gear: fill(gearD, 1),
            throttle: fill(throttleD),
            brake: fill(brakeD),
            steering: fill(steeringD),
            fuel: fuelD ? fuelD.samples : [],
            distPct: latD.lap_dist_pct ?? [],
            // Filled in by the second pass — see the extras effect below
            // Same samples as Lat, so no resampling — bankAlong needs them aligned
            yaw: [], pitch: [],
            roll: rollD && rollD.samples.length === n ? unwrapAngles(rollD.samples) : [],
            wheelSpeed: { LF: [], RF: [], LR: [], RR: [] },
            tyreTemp: { LF: [], RF: [], LR: [], RR: [] },
            tyreTempBands: {
              LF: { l: [], m: [], r: [] }, RF: { l: [], m: [], r: [] },
              LR: { l: [], m: [], r: [] }, RR: { l: [], m: [], r: [] },
            },
            tyreWear: {
              LF: { l: [], m: [], r: [] }, RF: { l: [], m: [], r: [] },
              LR: { l: [], m: [], r: [] }, RR: { l: [], m: [], r: [] },
            },
            absActive: [],
            vertAccel: [],
            rideHeight: { LF: [], RF: [], LR: [], RR: [] },
            onPitRoad: pitD?.samples ?? [],
            surface: [],
            timestamps: latD.timestamps,
          })
        } catch { /* no GPS */ }
      }
      // No road stored for this circuit: measure one, from all of the session's laps
      const first = out.length ? sessions.find(s => s.id === parseLapKey(out[0].lapKey).sessionId) : undefined
      if (first && !storedTrack(first.track_id)) await loadRoadData(first).catch(() => { /* guessed instead */ })
      if (cancelled) return   // a newer selection is already fetching
      setLaps(out)
      setLoading(false)
    })().catch(() => {
      // Anything unexpected must still clear the flag, or the viewer is stuck
      if (!cancelled) { setLaps([]); setLoading(false) }
    })
    return () => { cancelled = true }
  }, [selectedLapKeys.join(','), sessions.length])


  // ── Extra channels, loaded after the scene is up ───────────────────────────
  // Attitude, wheel speeds, tyre temperatures, wear and ABS are 24 more channels.
  // Fetching them with the core data pushed a Nordschleife lap to ~6.6 MB over
  // the IPC bridge and locked the window. They arrive afterwards, one at a time,
  // and are written into the existing lap objects: the scene reads these arrays
  // every frame, so filling them in takes effect without rebuilding anything.
  useEffect(() => {
    if (!laps.length) return
    let cancelled = false
    const wire: [string, (lap: LapReplayData, v: number[]) => void][] = [
      ['Yaw',   (l, v) => { l.yaw = v }],
      ['Pitch', (l, v) => { l.pitch = v }],
      ['Roll',  (l, v) => { if (!l.roll.length) l.roll = v }],
      ['BrakeABSactive', (l, v) => { l.absActive = v }],
      ['VertAccel', (l, v) => { l.vertAccel = v }],
      ['PlayerTrackSurfaceMaterial', (l, v) => { l.surface = v }],
    ]
    for (const c of ['LF', 'RF', 'LR', 'RR'] as Corner[]) {
      wire.push([`${c}speed`, (l, v) => { l.wheelSpeed[c] = v }])
      wire.push([`${c}tempL`, (l, v) => { l.tyreTempBands[c].l = v }])
      wire.push([`${c}tempM`, (l, v) => { l.tyreTempBands[c].m = v; l.tyreTemp[c] = v }])
      wire.push([`${c}tempR`, (l, v) => { l.tyreTempBands[c].r = v }])
      wire.push([`${c}wearL`, (l, v) => { l.tyreWear[c].l = v }])
      wire.push([`${c}wearM`, (l, v) => { l.tyreWear[c].m = v }])
      wire.push([`${c}wearR`, (l, v) => { l.tyreWear[c].r = v }])
      wire.push([`${c}rideHeight`, (l, v) => { l.rideHeight[c] = v }])
    }

    ;(async () => {
      for (const lap of laps) {
        const { sessionId, lapNumber } = parseLapKey(lap.lapKey)
        const sess = sessions.find(s => s.id === sessionId)
        if (!sess) continue
        const avail = new Set(sess.available_channels.map(c => c.name))
        // Thin these out: they drive colours and flags, not motion, so one value
        // every ~0.1 s is plenty. A 26k-sample lap becomes 4k values per channel.
        const stride = Math.max(1, Math.round(lap.timestamps.length / 4000))
        // …except the ones that set off sparks: a touchdown lasts a tenth of a
        // second, and thinned to that it could fall between two samples
        const fine = Math.max(1, Math.round(lap.timestamps.length / 12000))
        loadingExtrasRef.current = true
        for (const [channel, assign] of wire) {
          if (cancelled) return
          if (!avail.has(channel)) continue
          // Loaded with the core channels already — see CHANNELS
          if (channel === 'Roll' && lap.roll.length) continue
          try {
            const r = await invoke<LapChannelData[]>('get_lap_channel_data',
              { sessionId, lapNumbers: [lapNumber], channel,
                stride: /VertAccel|rideHeight|PlayerTrackSurface/.test(channel) ? fine : stride })
            if (cancelled) return
            // Stretch back to the core series' length so the same index works.
            // Angles have to be made continuous first: yaw steps from +pi to -pi
            // once a lap, and interpolating across that jump sweeps the car
            // through every heading in between — it flicked sideways for a
            // fraction of a second. Values beyond +-pi are fine for three.js.
            // A surface is a code, not a quantity: halfway between asphalt (2)
            // and grass (16) is not paint, so it takes the nearest sample
            if (r[0]) assign(lap, channel === 'PlayerTrackSurfaceMaterial'
              ? resampleNearest(r[0].samples, lap.timestamps.length)
              : resample(ANGULAR.has(channel) ? unwrapAngles(r[0].samples) : r[0].samples, lap.timestamps.length))
          } catch { /* channel missing or unreadable — feature stays off */ }
          // Yield between channels so the UI keeps breathing on long laps
          await new Promise(res => setTimeout(res, 0))
        }
      }
      loadingExtrasRef.current = false
    })()
    return () => { cancelled = true; loadingExtrasRef.current = false }
  }, [laps, sessions])

  // ── Track / weather conditions ─────────────────────────────────────────────
  // Live channel values (averaged over the primary lap) with the session YAML
  // snapshot as fallback for older files that don't log the weather channels
  useEffect(() => {
    if (selectedLapKeys.length === 0 || sessions.length === 0) { setConditions(null); return }
    const { sessionId, lapNumber } = parseLapKey(selectedLapKeys[0])
    const sess = sessions.find(s => s.id === sessionId)
    if (!sess) { setConditions(null); return }
    const avail = new Set(sess.available_channels.map(c => c.name))
    const W_CHANNELS = ['TrackTempCrew', 'AirTemp', 'RelativeHumidity', 'WindVel', 'WindDir',
                        'Skies', 'Precipitation', 'FogLevel', 'TrackWetness'] as const
    let cancelled = false

    ;(async () => {
      const yaml = await invoke<string>('get_session_yaml', { sessionId }).catch(() => '')
      const chans = await Promise.all(W_CHANNELS.map(ch =>
        avail.has(ch)
          ? invoke<LapChannelData[]>('get_lap_channel_data', { sessionId, lapNumbers: [lapNumber], channel: ch })
              .then(r => meanOf(r[0]?.samples)).catch(() => null)
          : Promise.resolve(null)
      ))
      if (cancelled) return
      const [trackTemp, airTemp, humidity, windVel, windDir, skies, precip, fog, wetness] = chans
      setConditions({
        trackTemp:   trackTemp ?? yamlNum(yaml, 'TrackSurfaceTemp'),
        airTemp:     airTemp   ?? yamlNum(yaml, 'TrackAirTemp'),
        // Humidity / precipitation / fog are logged as 0–1 fractions, YAML has them as %
        humidity:    humidity != null ? humidity * 100 : yamlNum(yaml, 'TrackRelativeHumidity'),
        windVel:     windVel   ?? yamlNum(yaml, 'TrackWindVel'),
        windDir:     windDir   ?? yamlNum(yaml, 'TrackWindDir'),
        skies:       skies != null ? Math.round(skies) : null,
        precip:      precip != null ? precip * 100 : yamlNum(yaml, 'TrackPrecipitation'),
        fog:         fog    != null ? fog    * 100 : yamlNum(yaml, 'TrackFogLevel'),
        wetness:     wetness != null ? Math.round(wetness) : null,
        weatherType: yamlStr(yaml, 'TrackSkies') ?? yamlStr(yaml, 'TrackWeatherType'),
        timeOfDay:   yamlStr(yaml, 'TimeOfDay'),
        rubber:      yamlStr(yaml, 'SessionTrackRubberState'),
      })
    })()
    return () => { cancelled = true }
  }, [selectedLapKeys[0], sessions.length])

  // ── World transform ────────────────────────────────────────────────────────
  const tf = useMemo(() => {
    if (laps.length === 0) return null
    const allLat: number[] = [], allLon: number[] = [], allAlt: number[] = []
    for (const lap of laps) {
      for (const v of lap.lat) allLat.push(v)
      for (const v of lap.lon) allLon.push(v)
      for (const v of lap.alt) allAlt.push(v)
    }
    return buildWorldTF(allLat, allLon, allAlt)
  }, [laps])

  // ── Three.js scene ─────────────────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current
    if (!mount || laps.length === 0 || !tf) {
      for (const drop of retiredRef.current.splice(0)) drop()
      return
    }
    setSceneReady(false)

    const { width, height } = mount.getBoundingClientRect()
    const w = width || 300
    const h = height || 400

    // The dark theme is the blue hour: just after sunset, a deep blue sky with
    // the afterglow low on one side, cool soft light and long warm shadows. Dark
    // enough to sit with the dark interface, light enough to read a line in.
    // Every palette below that still asks isDark gets the daylight answer — the
    // evening is made of light, not of darker paint.
    // With real track time on, the session's hour picks it instead, and after
    // dark it is night: the blue hour's lamps and glows, under a darker sky.
    const blueHour = lightPhase !== 'day'
    const night = lightPhase === 'night'
    const isDark = false

    // Scene — colors adapt to light/dark mode
    const skyCol  = isDark ? SKY_DARK : SKY_LIGHT
    const gndCol  = isDark ? 0x111612 : 0x5a7d3a
    // Neutral grey: lit, the old blue-grey of the unlit road turned violet
    const roadCol = isDark ? 0x303032 : 0x3a3a3c
    const scene = new THREE.Scene()
    hillMatsRef.current = []
    scene.background = new THREE.Color(skyCol)
    scene.fog = new THREE.Fog(skyCol, 180 * tf.unitsPerMetre, 1500 * tf.unitsPerMetre)
    sceneRef.current = scene

    // Camera
    const camera = new THREE.PerspectiveCamera(65, w / h, 0.1, 5000)

    // Renderer
    // The discrete graphics card where a laptop has two
    const kept = rendererRef.current?.getContext().isContextLost() ? null : rendererRef.current
    if (!kept) {
      for (const drop of retiredRef.current.splice(0)) drop()
      rendererRef.current?.dispose()
      gpuWatchRef.current = { wrapped: false, name: '', ms: 0 }
    }
    const renderer = kept ?? new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    rendererRef.current = renderer
    // Asking whether a shader came out right makes the browser wait for the
    // graphics driver to finish it, one shader after another
    renderer.debug.checkShaderErrors = false
    // The most pixels per CSS pixel the scene draws at; the animation loop lowers
    // it when frames run slow and brings it back when there is room
    const MAX_PIXEL_RATIO = Math.min(window.devicePixelRatio, 2)
    renderer.setPixelRatio(MAX_PIXEL_RATIO)
    renderer.setSize(w, h)
    // Film-like response: highlights roll off instead of clipping, which is most
    // of the difference between a lit scene and a flat one
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = night ? 1.2 : blueHour ? 1.3 : 1.05
    renderer.shadowMap.enabled = true
    // PCFSoftShadowMap is deprecated in this three and falls back to this anyway
    renderer.shadowMap.type = THREE.PCFShadowMap
    mount.appendChild(renderer.domElement)

    const envRT = buildEnvironment(renderer, blueHour)
    carEnvMap = envRT.texture
    // Textures made for this scene, so they go when it does
    const ownTextures: THREE.Texture[] = []
    const own = (t: THREE.Texture) => { ownTextures.push(t); return t }

    // Light from the sky above and the grass below, rather than one flat fill:
    // the undersides of things take on the ground's colour, the tops the sky's
    // At the blue hour nearly all the light is the sky's — the sun is too low
    // to light anything flat — so the fill is a bright cool blue
    // No image-based sky light on the scene itself: sampling the blurred sky for
    // every pixel of every tree and stretch of verge cost more frames than the
    // shape it gave was worth. The hemisphere does that job cheaply, with the
    // sun a touch stronger against it for depth.
    // At night the fill is moonlit sky: dimmer and cooler, still enough to see
    // the circuit by
    const ambient = night ? new THREE.HemisphereLight(0x8a9ad0, 0x1c2018, 1.25)
      : blueHour ? new THREE.HemisphereLight(0xb0c0ec, 0x3e4434, 1.9) : new THREE.HemisphereLight(
      isDark ? 0x4a5878 : 0xcfe4ff, isDark ? 0x141a12 : 0x4f6636, isDark ? 1.0 : DAY_FILL)
    scene.add(ambient)
    const sun = new THREE.DirectionalLight(0xfff4e5, isDark ? 1.6 : DAY_SUN)
    // Shadows only over what the camera looks at — see the animation loop, which
    // moves the light and its target with the view. A box the size of the
    // circuit would spread the shadow map so thin that nothing would show; one
    // round the followed car alone ended 45 m from it, a hard line across the
    // tarmac in plain view whenever the camera stood back or looked past it.
    // Twice the width at twice the resolution: as sharp as before, four times
    // the ground.
    sun.castShadow = true
    sun.shadow.mapSize.set(4096, 4096)
    {
      const R = SHADOW_HALF_M * tf.unitsPerMetre
      const cam = sun.shadow.camera
      cam.left = -R; cam.right = R; cam.top = R; cam.bottom = -R
      // Deep enough for a low sun, whose light crosses the box at a shallow angle
      cam.near = 1 * tf.unitsPerMetre; cam.far = 2 * SUN_DIST_M * tf.unitsPerMetre
      // The bias is a fraction of that depth: at -0.0004 it moved every shadow
      // 16 cm towards the sun, so a tyre's shadow started a hand's width away
      // from where the tyre met the road and the car looked to hover. A few
      // centimetres is enough with the offset along the normal doing the rest.
      sun.shadow.bias = -0.00008
      sun.shadow.normalBias = 0.05 * tf.unitsPerMetre
    }
    scene.add(sun, sun.target)
    // Reused every frame by the animation loop to place the shadow box
    const shadowFwd = new THREE.Vector3(), shadowCentre = new THREE.Vector3()
    const shadowLightX = new THREE.Vector3(), shadowLightY = new THREE.Vector3()
    ambientRef.current = ambient
    sunRef.current = sun

    // The sky: a dome with a hazy horizon and the sun in it, following the camera
    const sky = buildSky(4000)
    {
      const c = skyColours(new THREE.Color(skyCol), isDark)
      sky.uniforms.topColor.value.copy(c.top)
      sky.uniforms.horizonColor.value.copy(c.horizon)
      sky.uniforms.groundColor.value.set(isDark ? 0x0c0f0c : 0x6f7d68)
      ;(scene.fog as THREE.Fog).color.copy(c.horizon)
    }
    scene.add(sky.mesh)
    skyRef.current = sky

    // ── Track surface ──────────────────────────────────────────────────────
    const pLap = laps[0]

    // Track shape comes from the cleanest selected lap, not necessarily the first
    // one: a lap with a spin or an off would drag the road along with it
    // The lap rides along: the road's banking is read off the same lap its shape
    // comes from
    const sampled = laps.map(l => ({ ...sampleCentreline(l, tf), lap: l }))
    // Pit road first, then backwards-running samples. A lap that spent time in
    // the pits shapes a worse track than one that merely had a moment, however
    // tidy the rest of it was.
    const score = (s: { back: number; pit: number }) => s.pit * 4 + s.back
    const cleanest = sampled.reduce((best, s) => score(s) < score(best) ? s : best, sampled[0])
    // Where the real centreline is known, the road goes around *that* instead.
    // Built from the driven line it centred the reference lap by construction,
    // so no amount of detail could ever show a car taking a kerb or running
    // wide — the one thing the view is for. Without one, the road is measured
    // from where the session's laps touched its edges (see measuredRoad), and
    // failing that the middle is guessed from how the lap was driven: outside
    // into a corner, inside at the apex, outside on the way out.
    const roadSession = sessions.find(s => s.id === parseLapKey(laps[0].lapKey).sessionId)
    const stored = storedTrack(roadSession?.track_id)
    const drivenLine = smoothPath(cleanest.pts, 12, tf.unitsPerMetre)
    const measured = stored ? null : measuredRoad(drivenLine, roadSession && roadData.get(roadSession.id), tf)
    // Everything below (road, curbs, runoff, terrain, trees) is offset from this
    // line, so it also has to be free of GPS jitter — see smoothPath
    // Both get smoothed. The stored line arrives evenly spaced, but its sideways
    // offset is rate-limited in 8 m steps, and those steps leave enough
    // curvature noise to flip which way a corner bends — kerbs then flick from
    // one side of the road to the other every few metres.
    const basePts = smoothPath(
      stored ? storedCentrelinePts(stored, cleanest.pts, tf)
        : measured?.pts ?? centreFromRacingLine(drivenLine, ROAD_WIDTH_M / 2, CAR_WIDTH_M / 2, tf.unitsPerMetre),
      12, tf.unitsPerMetre)                              // ±12 m of track
    smoothHeights(basePts, 15, tf.unitsPerMetre)
    // The middle of the circuit and how far it reaches from there, for the
    // track camera to frame all of it
    const trackCentre = new THREE.Vector3()
    let trackRadius = 1
    {
      const box = new THREE.Box3().setFromPoints(basePts)
      box.getCenter(trackCentre)
      trackRadius = Math.max(50 * tf.unitsPerMetre, Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) / 2)
    }
    // Metres to world units for this track — see the *_M constants
    const M = tf.unitsPerMetre
    // Life size everywhere now. It used to be twice that without a stored
    // track: laid around the driven line, the road had to be wide to read at all.
    // With the middle guessed from the racing line the car's place on the road
    // means something there too.
    // Distance from the centreline to each edge, per point, in world units and
    // aligned with basePts. `perp` points to the car's right, so the positive
    // side takes the right edge. Without stored widths everything falls back to
    // the flat figure it used before.
    const edgePos = (stored ? stored.edgeRight : measured?.half)?.map(v => v * M) ?? null
    const edgeNeg = (stored ? stored.edgeLeft : measured?.half)?.map(v => v * M) ?? null
    const perPoint = !!(edgePos && edgeNeg)
    // How the road leans, from the car that drove it. Everything laid out across
    // the road takes this, so a banked corner is banked under the car instead of
    // leaving it tilted over a level surface.
    const bank = bankAlong(basePts, cleanest.lap, tf)
    const ROAD_WIDTH = (stored?.width ?? measured?.width ?? ROAD_WIDTH_M) * M
    // Kerbs and paint are quoted life size, and the road is life size too
    const DETAIL = 1
    // Chase camera offsets, in metres. Framing follows the car, not the world:
    // a life-size car on a stored centreline is half the size it used to be, so
    // holding these fixed pushed the camera twice as far back as it looks.
    const CAM_SCALE = CAR_WIDTH_M / CAR_WIDTH_WIDE_M
    // Set from the reference shot rather than by eye: its horizon sits 12% of
    // the frame above centre, which is a view axis 7.8 degrees below horizontal.
    // With the aim point half the camera distance up the road, that fixes how
    // high the camera may stand — 9.5 put it at 13.5 degrees and the whole scene
    // tipped downwards.
    const CAM_BACK = 18 * M * CAM_SCALE, CAM_UP = 6.1 * M * CAM_SCALE
    // Scaled like the rest of the trim
    const LINE_WIDTH = LINE_WIDTH_M * DETAIL * M

    // ── Elevation terrain grid ─────────────────────────────────────────────
    // T_NEAR=20: any vertex within 20wu of track center → set to road height (flush, no float).
    // T_FAR=60:  blend to IDW beyond that.
    // Safety clamp ensures terrain ≤ closestY-0.12 in the entire near zone → no clipping.

    // The blend radii must not fall below the terrain's own resolution, or no
    // grid vertex lands inside them and the road floats free of the ground. One
    // cell is 17.8 units — 92 m at Spa but 270 m on the Nordschleife.
    const TERRAIN_CELLS = 160
    const TERRAIN_CELL = 1600 / TERRAIN_CELLS
    const T_NEAR = Math.max(45 * M, TERRAIN_CELL * 1.6)
    const T_FAR  = Math.max(140 * M, TERRAIN_CELL * 4.5)
    const terrainGeo = new THREE.PlaneGeometry(1600, 1600, TERRAIN_CELLS, TERRAIN_CELLS)
    terrainGeo.rotateX(-Math.PI / 2)
    const tPos = terrainGeo.attributes.position as THREE.BufferAttribute
    // Shielding radius kept local: taking the lowest road point across the whole
    // T_NEAR ring pulled the ground down by the elevation change over that ring —
    // 77 m on the Nordschleife, where T_NEAR spans 430 m.
    const SHIELD = Math.max(TERRAIN_CELL * 1.2, 30 * M)
    const SHIELD_SQ = SHIELD * SHIELD
    // Falloff for the distance weighting, in metres rather than a fixed unit
    // count: the old constant behaved like 680 m on a big track, which averaged
    // the whole lap into one flat height.
    const IDW_SOFT = (30 * M) * (30 * M)
    // The lowest the road surface gets at each point: on a banked stretch its low
    // edge, which on an oval's 24° lies three metres under the centreline. The
    // ground was kept 1.8 m under the centreline, so there it rose through the
    // tarmac on the inside of the banking.
    const lowRoadY = basePts.map((p, j) => {
      const tilt = bank ? Math.abs(Math.sin(bank[j])) : 0
      const reach = Math.max(edgePos ? edgePos[j] : ROAD_WIDTH / 2, edgeNeg ? edgeNeg[j] : ROAD_WIDTH / 2)
      // Out past the kerb and the apron beside it, which lean with the road too
      return p.y - (reach + 6 * M) * tilt
    })
    const groundHeightAt = (vx: number, vz: number): number => {
      let minD2 = Infinity, closestY = 0, minNearY = Infinity
      // j+=1: find true nearest road point — j+=2 could skip odd-index nearest → wrong closestY → clipping
      for (let j = 0; j < basePts.length; j++) {
        const dx = basePts[j].x - vx, dz = basePts[j].z - vz
        const d2 = dx * dx + dz * dz
        if (d2 < minD2) { minD2 = d2; closestY = lowRoadY[j] }
        if (d2 < SHIELD_SQ) minNearY = Math.min(minNearY, lowRoadY[j])
      }
      // IDW with j+=2 is fine for smooth height (nearby jitter negligible)
      let totalW = 0, weightedY = 0
      for (let j = 0; j < basePts.length; j += 2) {
        const dx = basePts[j].x - vx, dz = basePts[j].z - vz
        const w = 1 / (dx * dx + dz * dz + IDW_SOFT)
        weightedY += basePts[j].y * w; totalW += w
      }
      const idwY = weightedY / totalW - 0.5 * M
      // Stay under the nearby tarmac so the ground never pokes through it
      const floorY = Math.min(closestY, minNearY < Infinity ? minNearY : closestY) - 1.8 * M
      const minD = Math.sqrt(minD2)
      if (minD <= T_NEAR) return floorY
      if (minD < T_FAR) {
        const st = (minD - T_NEAR) / (T_FAR - T_NEAR)
        return Math.min(floorY * (1 - st) + idwY * st, floorY)
      }
      return idwY
    }
    for (let vi = 0; vi < tPos.count; vi++) {
      tPos.setY(vi, groundHeightAt(tPos.getX(vi), tPos.getZ(vi)))
    }
    tPos.needsUpdate = true
    terrainGeo.computeVertexNormals()

    // Per-vertex colour noise — breaks up the flat single-colour grass
    const gndBase  = new THREE.Color(gndCol)
    const gndAlt1  = new THREE.Color(isDark ? 0x1e2a18 : 0x3d5c22)   // darker/cooler
    const gndAlt2  = new THREE.Color(isDark ? 0x0c110a : 0x728a3a)   // lighter/drier
    const tCol = new Float32Array(tPos.count * 3)
    for (let vi = 0; vi < tPos.count; vi++) {
      const vx = tPos.getX(vi), vz = tPos.getZ(vi)
      // Large-scale variation
      const n1 = (
        Math.sin(vx * 0.031 + vz * 0.027) * 0.40 +
        Math.sin(vx * 0.019 - vz * 0.043) * 0.35 +
        Math.sin((vx + vz) * 0.011)        * 0.25
      ) * 0.5 + 0.5
      // Mid-frequency detail
      const n2 = (
        Math.sin(vx * 0.071 + vz * 0.059) * 0.55 +
        Math.sin(vx * 0.047 - vz * 0.083) * 0.45
      ) * 0.5 + 0.5
      const c = gndBase.clone()
        .lerp(gndAlt1, n1 * 0.70)
        .lerp(gndAlt2, n2 * 0.40)
      tCol[vi * 3] = c.r; tCol[vi * 3 + 1] = c.g; tCol[vi * 3 + 2] = c.b
    }
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3))
    planarUV(terrainGeo)
    // Grass tiles every seven metres. The vertex colours still carry the big
    // patches; the texture adds the clumps a real field has between them.
    const grassMap = own(tiled(surfaceMaps('grass', renderer.capabilities.getMaxAnisotropy()).map, 7 * M))
    const grassMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: grassMap, roughness: 1 })
    const terrain = new THREE.Mesh(terrainGeo, grassMat)
    terrain.receiveShadow = true
    scene.add(terrain)

    // Road surface — material kept in a ref so wet conditions can darken it
    // Asphalt rather than a flat fill. The texture repeats every few metres of
    // track; MeshLambert so it takes the scene light like everything else.
    // Lit, with a roughness map, so it takes the shadows of the cars and a sheen
    // where the sun is low. The colour is lifted from the unlit days, when the
    // same value read correctly without any light on it.
    const asphalt = surfaceMaps('asphalt', renderer.capabilities.getMaxAnisotropy())
    const roadMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(roadCol).multiplyScalar(isDark ? 1.5 : 1.55),
      side: THREE.DoubleSide,
      map: own(tiled(asphalt.map, 4 * M)),
      roughnessMap: own(tiled(asphalt.rough!, 4 * M)),
      roughness: 1, metalness: 0,
    })
    roadMatRef.current = roadMat
    {
      const roadGeo = buildRibbon(basePts,
        perPoint ? { pos: edgePos!, neg: edgeNeg! } : ROAD_WIDTH, true, bank, true)
      // Lit now, so it needs normals to be lit by
      roadGeo.computeVertexNormals()
      const road = new THREE.Mesh(roadGeo, roadMat)
      road.receiveShadow = true
      scene.add(road)
    }

    // Rubber along the racing line. Built on the road's own centreline with
    // offset edges rather than as a ribbon of its own, so it can be clamped to
    // the road: a lap that runs wide would otherwise lay rubber on the grass.
    {
      const { perp } = lateralLimits(basePts, bank)
      const off = racingLineOffsets(basePts, perp, cleanest.pts)
      const limPos = (i: number) => (edgePos ? edgePos[i] : ROAD_WIDTH / 2)
      const limNeg = (i: number) => (edgeNeg ? edgeNeg[i] : ROAD_WIDTH / 2)
      for (const [widthM, opacity] of RUBBER_BANDS) {
        const half = widthM / 2 * M
        const pos = Array.from(basePts, (_, i) => Math.max(0, Math.min(off[i] + half, limPos(i))))
        const neg = Array.from(basePts, (_, i) => Math.max(0, Math.min(half - off[i], limNeg(i))))
        scene.add(new THREE.Mesh(buildRibbon(basePts, { pos, neg }, true, bank),
          new THREE.MeshBasicMaterial({
            color: 0x000000, transparent: true, opacity,
            side: THREE.DoubleSide, depthWrite: false,
            // Coplanar with the road, and weaker than the markings use so the
            // painted lines still draw on top of the rubber
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
          })))
      }
    }

    // The quickest lap is what the others are measured against, the same choice
    // the delta view makes
    const refLapIdx = laps.reduce((best, l, i) =>
      (l.timestamps[l.timestamps.length - 1] - l.timestamps[0])
        < (laps[best].timestamps[laps[best].timestamps.length - 1] - laps[best].timestamps[0]) ? i : best, 0)
    lineColoursRef.current = []

    // Per-lap coloured driving line.
    //
    // Its height comes off the road rather than from the lap's own altitude.
    // The road takes its height from the nearest point of the reference lap, so
    // where the two lie a few metres apart the surface can sit higher than the
    // line — and on Spa's gradients, 18% through Raidillon, a 5 m gap is nearly
    // a metre of height. The line then vanishes into the tarmac.
    // Interpolated along the road, not snapped to the nearest point of it: the
    // centreline is sampled every few metres, and taking the height of whichever
    // sample happens to be closest is out by half that spacing times the
    // gradient — 45 cm on Spa, far more than the 12 cm the line is lifted by.
    // And across it: the road leans with its banking, so a car a few metres off
    // the centreline sits higher or lower than the centreline does. Taking the
    // centreline's height left cars hovering on the low side of every cambered
    // stretch and sunk on the high side — a low formula car most visibly.
    const roadYAt = (p: THREE.Vector3) => {
      let best = Infinity, y = p.y
      const n = basePts.length
      for (let i = 0; i < n; i++) {
        const a = basePts[i], b = basePts[(i + 1) % n]
        const dx = b.x - a.x, dz = b.z - a.z
        const l2 = dx * dx + dz * dz
        let t = l2 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2 : 0
        t = Math.max(0, Math.min(1, t))
        const qx = a.x + t * dx, qz = a.z + t * dz
        const d = (p.x - qx) ** 2 + (p.z - qz) ** 2
        if (d < best) {
          best = d
          // A curve through the heights either side rather than a straight
          // line between two: straight, the gradient changed at every point of
          // the centreline, a few metres apart, and a car felt each one as a jolt
          const y0 = basePts[(i - 1 + n) % n].y, y1 = a.y, y2 = b.y, y3 = basePts[(i + 2) % n].y
          y = y1 + 0.5 * t * ((y2 - y0) + t * ((2 * y0 - 5 * y1 + 4 * y2 - y3) + t * (3 * (y1 - y2) + y3 - y0)))
          if (bank && l2) {
            const len = Math.sqrt(l2)
            // Same side convention as lateralLimits: perp = (-tz, 0, tx)
            const lateral = ((p.x - qx) * -dz + (p.z - qz) * dx) / len
            const bk = bank[i] + t * (bank[(i + 1) % n] - bank[i])
            y += lateral * Math.tan(bk)
          }
        }
      }
      return y
    }
    for (const lap of laps) {
      const lapStep = Math.max(1, Math.floor(lap.lat.length / MAX_TRACK_PTS))
      const lapPts: THREE.Vector3[] = []
      for (let i = 0; i < lap.lat.length; i += lapStep) {
        const p = toWorld(lap.lat[i], lap.lon[i], lap.alt[i], tf)
        p.y = roadYAt(p)
        lapPts.push(p)
      }
      // Closed only when the lap ends where it began. A recording that starts or
      // stops away from the line would otherwise join its ends with a strip
      // straight across the circuit, hanging in the air over the grass.
      const closes = lapPts.length > 2 && lapPts[0].distanceTo(lapPts[lapPts.length - 1]) < 15 * M
      const geo = buildRibbon(lapPts, LINE_WIDTH, closes)
      const lapMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: new THREE.Color(getLapColor(lap.colorIndex)), side: THREE.DoubleSide,
        // The line is a mark on the view, not part of the scene: it keeps the
        // exact lap colour instead of being graded with everything else
        toneMapped: false,
      }))
      lapMesh.position.y = 0.18 * M
      scene.add(lapMesh)

      // Two vertices per sampled point, so each colour set is that doubled
      const idxAt = (k: number) => Math.min(lap.lat.length - 1, k * lapStep)
      const n = lapPts.length
      const fill = (pick: (i: number) => THREE.Color) => {
        const arr = new Float32Array(n * 2 * 3)
        for (let k = 0; k < n; k++) {
          const c = pick(idxAt(k))
          for (const v of [k * 2, k * 2 + 1]) {
            arr[v * 3] = c.r; arr[v * 3 + 1] = c.g; arr[v * 3 + 2] = c.b
          }
        }
        return arr
      }
      const white = new THREE.Color(1, 1, 1)
      const sets: Record<string, Float32Array> = { lap: fill(() => white) }

      // Throttle and brake, which is what a driving line is usually read for
      const brakeC = new THREE.Color(0xef4444), throttleC = new THREE.Color(0x22c55e)
      const coastC = new THREE.Color(0xfacc15)
      sets.telemetry = fill(i => {
        const br = lap.brake[i] ?? 0, th = lap.throttle[i] ?? 0
        if (br > 0.05) return coastC.clone().lerp(brakeC, Math.min(1, br * 1.4))
        return coastC.clone().lerp(throttleC, Math.min(1, th * 1.4))
      })

      // Delta against the reference lap, by distance travelled rather than by
      // time — the two laps only line up along the track, never on the clock
      const refLap = laps[refLapIdx]
      if (refLap && refLap !== lap) {
        const timeAt = (l: LapReplayData) => {
          const cum = [0]
          for (let i = 1; i < l.lat.length; i++) {
            const a = toWorld(l.lat[i - 1], l.lon[i - 1], 0, tf)
            const b = toWorld(l.lat[i], l.lon[i], 0, tf)
            cum.push(cum[i - 1] + a.distanceTo(b))
          }
          return { cum, t: l.timestamps }
        }
        const R = timeAt(refLap), L = timeAt(lap)
        const refTimeAtDist = (d: number) => {
          let lo = 0, hi = R.cum.length - 1
          if (d <= 0) return R.t[0]
          if (d >= R.cum[hi]) return R.t[hi]
          while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R.cum[m] <= d) lo = m; else hi = m }
          const span = R.cum[hi] - R.cum[lo]
          const f = span > 0 ? (d - R.cum[lo]) / span : 0
          return R.t[lo] + (R.t[hi] - R.t[lo]) * f
        }
        const d0 = L.t[0] - R.t[0]
        const rate: number[] = []
        for (let i = 0; i < L.cum.length; i++)
          rate.push((L.t[i] - L.t[0]) - (refTimeAtDist(L.cum[i]) - R.t[0]) - 0)
        // Gaining or losing *here* is the slope, not the accumulated gap
        const WIN = Math.max(2, Math.round(L.cum.length / 120))
        const slope = rate.map((_, i) =>
          rate[Math.min(rate.length - 1, i + WIN)] - rate[Math.max(0, i - WIN)])
        const mag = slope.map(Math.abs).sort((a, b) => a - b)
        const strong = mag[Math.floor(mag.length * 0.9)] || 1e-6
        const grey = new THREE.Color(0x9aa0a6)
        sets.delta = fill(i => {
          const t = Math.max(-1, Math.min(1, slope[i] / strong))
          if (Math.abs(t) < 0.2) return grey
          return grey.clone().lerp(t > 0 ? brakeC : throttleC, Math.abs(t))
        })
        void d0
      } else {
        sets.delta = sets.lap
      }
      lineColoursRef.current.push({
        mesh: lapMesh,
        lapColour: new THREE.Color(getLapColor(lap.colorIndex)).getHex(),
        isRef: lap === laps[refLapIdx],
        sets,
      })
    }

    // White edge strips
    const halfW = ROAD_WIDTH / 2
    // Signed distance to an edge, offset outwards by `extra`
    // Kept once worked out: callers ask for one point at a time, thousands of
    // them, and building the list for the whole lap on every question was well
    // over half the time the scene took to load. Nobody writes to what they get.
    const edgeLists = new Map<string, number[]>()
    const edgeAt = (sign: number, extra = 0): number | number[] => {
      if (!perPoint) return sign * (halfW + extra)
      const key = `${sign},${extra}`
      let list = edgeLists.get(key)
      if (!list) edgeLists.set(key, list = (sign > 0 ? edgePos! : edgeNeg!).map(v => sign * (v + extra)))
      return list
    }
    const edgeSlice = (sign: number, extra: number, from: number, to: number): number | number[] => {
      const d = edgeAt(sign, extra)
      return typeof d === 'number' ? d : d.slice(from, to)
    }
    // Biased in the depth buffer like the grid markings: two centimetres above
    // the road is too little for the depth test to keep apart at a distance
    const edgeMat = new THREE.MeshStandardMaterial({
      color: 0xf2f2f2, roughness: 0.75, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
    })
    // The pit lane is deliberately not drawn. Traced from telemetry it is only
    // as complete as the laps that happened to go through the pits, and a stop
    // breaks the trace — one track came out with 40 m of it. A fragment of pit
    // lane looks worse than none. scripts/build-pitlane.mjs is kept for when a
    // source turns up that gives the whole thing.

    // ── Start/finish line and the grid ────────────────────────────────────────
    //
    // Lap position zero is the line, so that much is known. The grid boxes are
    // not in the telemetry at all — iRacing gives the number of pit stalls but
    // never where the slots are painted — so these follow the standard layout:
    // staggered either side of the centre, eight metres apart, marked at the
    // corners rather than outlined, as they are on a real circuit.
    {
      // Paint lies flat on the road, and 3 cm of clearance is next to nothing in
      // world units on a long circuit — the depth test then cannot separate the
      // two reliably. It hits a bar drawn across the track hardest, because its
      // depth barely changes over its length, which is why the side bars of a
      // grid box survived and the one closing the back did not. polygonOffset is
      // the proper answer: it biases these faces in the depth buffer rather than
      // lifting them into the air.
      const paint = new THREE.MeshStandardMaterial({
        color: 0xf2f2f2, roughness: 0.75, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
      })
      const Y = 0.05 * M
      const quads: number[] = []
      // Walk back from the line along the centreline, so the markings follow the
      // track rather than sitting on a straight line tangent to it
      const cum: number[] = [0]
      for (let i = 1; i < basePts.length; i++)
        cum.push(cum[i - 1] + basePts[i].distanceTo(basePts[i - 1]))
      const total = cum[basePts.length - 1]
      const back = (metres: number) => {
        const want = ((total - metres) % total + total) % total
        let lo = 0, hi = basePts.length - 1
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= want) lo = m; else hi = m }
        const span = cum[hi] - cum[lo]
        const t = span > 0 ? (want - cum[lo]) / span : 0
        const p = basePts[lo].clone().lerp(basePts[hi], t)
        // Worked out here rather than taken from the shared limits, which are
        // not built until further down — reaching for them crashed the scene
        const a = basePts[Math.max(0, lo - 1)], b = basePts[Math.min(basePts.length - 1, lo + 1)]
        const tx = b.x - a.x, tz = b.z - a.z
        const l = Math.hypot(tx, tz) || 1
        return { p, perp: new THREE.Vector3(-tz / l, 0, tx / l) }
      }
      // One rectangle, given its centre, the axes to lay it on and its size
      const quad = (c: THREE.Vector3, perp: THREE.Vector3, fwd: THREE.Vector3, halfW: number, halfL: number) => {
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) =>
          c.clone().addScaledVector(perp, a * halfW).addScaledVector(fwd, b * halfL))
        // Relative to the road at that point, not an absolute height: the track
        // sits at whatever elevation the circuit has — 400 m at Spa — so a flat
        // 3 cm buried every marking far beneath it
        for (const [i0, i1, i2] of [[0, 1, 2], [0, 2, 3]])
          for (const v of [corners[i0], corners[i1], corners[i2]]) quads.push(v.x, v.y + Y, v.z)
      }
      const fwdAt = (o: THREE.Vector3) => new THREE.Vector3(o.z, 0, -o.x)   // perp rotated

      // The line itself, across the full width
      // Each side separately: the road is not symmetric, and taking the average
      // made the line overhang wherever the two differ
      const sf = back(0)
      const sfFwd = fwdAt(sf.perp)
      const hPos = perPoint ? edgePos![0] : halfW
      const hNeg = perPoint ? edgeNeg![0] : halfW
      const mid = sf.p.clone().addScaledVector(sf.perp, (hPos - hNeg) / 2)
      quad(mid, sf.perp, sfFwd, (hPos + hNeg) / 2, 0.25 * M)

      const DRAW_GRID = true
      // Twenty slots, alternating sides, each marked with two short bars
      // Half extents, so a slot is twice these across and along. A real grid box
      // is about 2.5 by 5 m with a hand's width of paint — the first attempt drew
      // it 3 by 6 with a 30 cm line, which is why it read as a fence.
      const SLOTS = 20, PITCH = 8 * M, OFFSET = 2.8 * M
      const BOX_W = 1.25 * M, BOX_L = 2.5 * M, BAR = 0.09 * M
      for (let n = 0; DRAW_GRID && n < SLOTS; n++) {
        const { p, perp } = back(8 * M + n * PITCH)
        const fwd = fwdAt(perp)
        const side = n % 2 === 0 ? 1 : -1
        const c = p.clone().addScaledVector(perp, side * OFFSET)
        // Open towards the start line, as a real grid slot is painted: a bar
        // across the back and one up each side, with nothing across the front.
        // A closed rectangle reads as a box drawn on the road rather than a
        // place a car pulls into.
        // The bar goes at the end away from the line, so the slot opens towards
        // it — the driver pulls in facing the start
        // Runs the full width including the side bars, so the corners close, and
        // a touch heavier than they are: at 2.5 m long it is the shortest mark of
        // the three and the first to disappear on a large circuit
        quad(c.clone().addScaledVector(fwd, BOX_L), perp, fwd, BOX_W + BAR, BAR * 1.4)   // back
        quad(c.clone().addScaledVector(perp,  BOX_W), perp, fwd, BAR, BOX_L)  // one side
        quad(c.clone().addScaledVector(perp, -BOX_W), perp, fwd, BAR, BOX_L)  // the other
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(quads), 3))
      g.computeVertexNormals()
      const marks = new THREE.Mesh(g, paint)
      marks.receiveShadow = true
      scene.add(marks)
    }

    // Painted on the tarmac, not hovering over it: 0.25 was a quarter of a metre,
    // which stood proud of the 6 cm kerbs beside it. And the line sits *inside*
    // the edge — on a real circuit its outer edge marks the limit, so centring
    // it on the boundary pushed half of it under the kerb.
    const lineW = EDGE_LINE_M * DETAIL * M
    for (const sign of [-1, 1]) {
      const g = buildRibbon(offsetPath(basePts, edgeAt(sign, -lineW / 2), 0.02 * M, bank), lineW, true, bank)
      g.computeVertexNormals()
      const line = new THREE.Mesh(g, edgeMat)
      line.receiveShadow = true
      scene.add(line)
    }

    // ── Corner detection → curbs only at corners ───────────────────────────
    // Compute smoothed signed curvature (XZ cross product of consecutive direction vectors)
    // Everything here used to count points rather than metres, and the stored
    // tracks arrive at 5 m spacing where the driven line gave 8 m — which moved
    // every threshold with it. Worse, the curvature was measured as a turn angle
    // over a fixed number of points and compared against a fixed number, so what
    // counted as a corner depended on the sampling: it flagged anything tighter
    // than a 690 m radius, which is most of a straight.
    let spanU = 0
    for (let i = 1; i < basePts.length; i++) spanU += basePts[i].distanceTo(basePts[i - 1])
    const stepM = spanU / Math.max(1, basePts.length - 1) / M
    const idxFor = (metres: number) => Math.max(1, Math.round(metres / stepM))

    const BASE_I = idxFor(15)          // baseline the turn is measured over
    const curvRaw = new Float32Array(basePts.length)
    for (let i = 0; i < basePts.length; i++) {
      const a = basePts[Math.max(0, i - BASE_I)]
      const b = basePts[Math.min(basePts.length - 1, i + BASE_I)]
      const d1 = new THREE.Vector3().subVectors(basePts[i], a)
      const d2 = new THREE.Vector3().subVectors(b, basePts[i])
      const l1 = Math.hypot(d1.x, d1.z), l2 = Math.hypot(d2.x, d2.z)
      if (l1 < 1e-6 || l2 < 1e-6) continue
      const cross = d1.x * d2.z - d1.z * d2.x
      // Turn angle divided by the distance it happened over: curvature in 1/m,
      // which means the same thing whatever the sampling
      const turn = Math.asin(Math.max(-1, Math.min(1, cross / (l1 * l2))))
      curvRaw[i] = turn / ((l1 + l2) / 2 / M)
    }
    const SM_I = idxFor(40)
    const curvSm = new Float32Array(basePts.length)
    for (let i = 0; i < basePts.length; i++) {
      let sum = 0, cnt = 0
      for (let k = i - SM_I; k <= i + SM_I; k++) {
        sum += curvRaw[(k + basePts.length) % basePts.length]; cnt++
      }
      curvSm[i] = sum / cnt
    }
    // A corner is anything tighter than a 300 m radius, and it has to hold for
    // 30 m before it counts — otherwise a kink in the data becomes a kerb
    const CURV_THR = 1 / 300
    const MIN_CORNER_I = idxFor(30)
    const corners2: { start: number; end: number; apex: number; side: number; curv: number }[] = []
    let inC = false, cStart = 0, apexI = 0, apexV = 0
    for (let i = 0; i < basePts.length; i++) {
      if (Math.abs(curvSm[i]) > CURV_THR) {
        if (!inC) { inC = true; cStart = i; apexI = i; apexV = 0 }
        if (Math.abs(curvSm[i]) > apexV) { apexV = Math.abs(curvSm[i]); apexI = i }
      } else if (inC) {
        inC = false
        if (i - cStart > MIN_CORNER_I)
          corners2.push({ start: cStart, end: i - 1, apex: apexI, side: Math.sign(curvSm[apexI]), curv: apexV })
      }
    }
    // Helper: build alternating red/white curb from a slice of basePts, offset to one side
    // Painted concrete, rubbered where the tyres run over it
    const kerbMaps = surfaceMaps('kerb', renderer.capabilities.getMaxAnisotropy())
    const kerbMap = own(tiled(kerbMaps.map, 3 * M)), kerbRough = own(tiled(kerbMaps.rough!, 3 * M))
    const curbRed = new THREE.MeshStandardMaterial({
      color: isDark ? 0x8a1010 : 0xc8141a, map: kerbMap, roughnessMap: kerbRough, roughness: 1, side: THREE.DoubleSide })
    const curbWht = new THREE.MeshStandardMaterial({
      color: isDark ? 0x9a9a9a : 0xf0f0f0, map: kerbMap, roughnessMap: kerbRough, roughness: 1, side: THREE.DoubleSide })
    const CURB_W = CURB_W_M * DETAIL * M
    const CURB_W_OUT = CURB_W_OUT_M * DETAIL * M
    const CURB_STRIPE = CURB_STRIPE_M * DETAIL * M
    const addCurb = (from: number, to: number, side: number, width: number | number[] = CURB_W) => {
      const pts = basePts.slice(from, to)
      if (pts.length < 2) return
      // The same stretch of banking the road under it uses
      const bankSlice = bank ? bank.slice(from, to) : null
      // The kerb hangs off the road edge rather than being centred beside it.
      //
      // Centring it there looked equivalent but is not: in a corner, softOffset
      // pulls every lateral distance inwards so the geometry cannot fold, and it
      // pulls the kerb's centre in further than the road's edge — while the kerb
      // keeps its full width. Round a 30 m radius the road edge lands at 3.99 m
      // and the kerb's inner edge at 3.79, so the kerb cut across the tarmac.
      // Laid on the edge itself, both are limited by the same amount and stay
      // flush whatever the corner does.
      const strip = offsetPath(pts, edgeSlice(side, 0, from, to), 0.06 * DETAIL * M, bankSlice)
      const outward = typeof width === 'number'
        ? new Array(strip.length).fill(width)
        : width.slice(from, from + strip.length)
      const flush = new Array(strip.length).fill(0)
      const w = side > 0 ? { pos: outward, neg: flush } : { pos: flush, neg: outward }
      let dist = 0, ss = 0, ci = 0
      for (let i = 1; i <= strip.length; i++) {
        if (i < strip.length) dist += strip[i].distanceTo(strip[i - 1])
        if (dist >= CURB_STRIPE || i === strip.length) {
          const seg = strip.slice(ss, i + 1)
          if (seg.length > 1) {
            const g = buildRibbon(seg, { pos: w.pos.slice(ss, i + 1), neg: w.neg.slice(ss, i + 1) }, false,
              bankSlice ? bankSlice.slice(ss, i + 1) : null)
            g.computeVertexNormals()
            const kerb = new THREE.Mesh(g, ci % 2 === 0 ? curbRed : curbWht)
            kerb.receiveShadow = true
            scene.add(kerb)
          }
          ss = i; dist = 0; ci++
        }
      }
    }
    const n = basePts.length
    // Merge helper: sort ranges, then join any pair whose gap is ≤ `gap` indices
    const mergeSegs = (segs: {s: number; e: number}[], gap = idxFor(30)) => {
      if (!segs.length) return []
      const sorted = [...segs].sort((a, b) => a.s - b.s)
      const out = [{ ...sorted[0] }]
      for (let i = 1; i < sorted.length; i++) {
        const last = out[out.length - 1]
        if (sorted[i].s <= last.e + gap) last.e = Math.max(last.e, sorted[i].e)
        else out.push({ ...sorted[i] })
      }
      return out
    }
    // Observed kerbs come *in addition to* the detected ones. They only cover
    // where someone actually drove — a handful of places on a single session —
    // so on their own the circuit would look stripped bare. The detector's
    // guesses stay as the base and these correct the places that matter.
    //
    // Sides are swapped on the way in: the analysis measures across the track in
    // map coordinates, the viewer in world ones, and the two run opposite ways.
    //
    // Held back for now: drawn this way the strip comes out as a wedge running
    // well past the track instead of a band along its edge, so the runs are
    // measured but not yet rendered. The data in the track files is sound —
    // depths cap at 1.9 m — so it is the ribbon construction below that is at
    // fault, not the observations.
    const KERBS_FROM_TELEMETRY = false
    const kerbL = stored?.kerbLeft, kerbR = stored?.kerbRight
    if (KERBS_FROM_TELEMETRY && kerbL && kerbR && kerbL.length === basePts.length) {
      for (const [side, series] of [[1, kerbR], [-1, kerbL]] as [number, number[]][]) {
        // Capped here too, so an older track file cannot paint a corner exit red
        const w = series.map(v => Math.min(v, 1.9) * M)
        let run = -1
        for (let i = 0; i <= series.length; i++) {
          const on = i < series.length && series[i] > 0.15
          if (on && run < 0) run = i
          else if (!on && run >= 0) {
            // Two points is a wheel clipping something, not a kerb
            if (i - run > 2) addCurb(run, i, side, w)
            run = -1
          }
        }
      }
    }

    // Inner apex curbs stay per-corner (short, centred on apex, no merging needed)
    const apexCurbs: { side: number; s: number; e: number }[] = []
    for (const c of corners2) {
      const span = c.end - c.start
      const aR = Math.max(5, Math.round(span * 0.28))
      const s = Math.max(0, c.apex - aR), e = Math.min(n, c.apex + aR + 1)
      addCurb(s, e, c.side)
      apexCurbs.push({ side: c.side, s, e })
    }
    // Outer curbs: collect entry + exit ranges per side, then merge adjacent ones
    const outerCurbSegs: Record<string, {s: number; e: number}[]> = { '1': [], '-1': [] }
    for (const c of corners2) {
      const side = String(-c.side)
      const span = c.end - c.start
      const eR = Math.max(10, Math.round(span * 0.45))
      const pad = idxFor(15)
      outerCurbSegs[side].push({ s: Math.max(0, c.start - pad), e: Math.min(n, c.start + eR) })
      outerCurbSegs[side].push({ s: Math.max(0, c.end - eR),    e: Math.min(n, c.end + pad) })
    }
    // And wherever a tyre was felt on one. The part an apex kerb covers already is
    // left out: two on top of each other flicker.
    const felt = stored ? stored.kerbs : measured?.kerbs
    for (const [side, runs] of [[1, felt?.right ?? []], [-1, felt?.left ?? []]] as [number, [number, number][]][]) {
      for (const [from, to] of runs) {
        let parts = [{ s: from, e: Math.min(n, to + 1) }]
        for (const a of apexCurbs) {
          if (a.side !== side) continue
          parts = parts.flatMap(p => a.e <= p.s || a.s >= p.e ? [p]
            : [{ s: p.s, e: Math.min(p.e, a.s + 1) }, { s: Math.max(p.s, a.e - 1), e: p.e }])
        }
        outerCurbSegs[String(side)].push(...parts.filter(p => p.e - p.s > 1))
      }
    }
    for (const [side, segs] of Object.entries(outerCurbSegs)) {
      for (const seg of mergeSegs(segs)) {
        addCurb(seg.s, seg.e, Number(side), CURB_W_OUT)
      }
    }

    // ── Road wear ─────────────────────────────────────────────────────────
    // Tarmac that has been raced on: black skid marks in pairs before the heavy
    // stops, and patches where it has been dug up and relaid. Drawn as strips on
    // the road itself, following its line and banking, biased in the depth
    // buffer like the paint.
    {
      const wr = rng(n * 131 + 7)
      const lerpBank = (from: number, to: number) => bank ? bank.slice(from, to) : null
      const addStrip = (from: number, to: number, lateral: number, widthM: number, mat: THREE.Material, taper: boolean) => {
        from = Math.max(0, from); to = Math.min(n, to)
        if (to - from < 3) return
        const pts = basePts.slice(from, to)
        const bk = lerpBank(from, to)
        const line = offsetPath(pts, lateral, 0.012 * M, bk)
        const half = widthM / 2 * M
        const w = line.map((_, k) => {
          if (!taper) return half
          const t = Math.min(k, line.length - 1 - k) / Math.max(1, line.length * 0.25)
          return half * Math.min(1, t)
        })
        const g = buildRibbon(line, { pos: w, neg: w }, false, bk)
        const m = new THREE.Mesh(g, mat)
        m.renderOrder = 1
        scene.add(m)
      }
      const decal = (opacity: number) => new THREE.MeshBasicMaterial({
        color: 0x000000, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
      })
      const skidMat = decal(0.28), patchMat = decal(0.14)
      const edgeHere = (i: number, sd: number) => Math.abs(typeof edgeAt(sd) === 'number' ? edgeAt(sd) as number : (edgeAt(sd) as number[])[i])
      for (const c of corners2) {
        if (c.curv < 1 / 70) continue
        const pairs = 3 + Math.floor(wr() * 4)
        for (let p = 0; p < pairs; p++) {
          const len = idxFor(25 + wr() * 70)
          const endAt = c.start - idxFor(5 + wr() * 40)
          const from = endAt - len
          const i = Math.max(0, Math.min(n - 1, endAt))
          // Towards the outside of the corner, where the braking line runs
          const room = Math.min(edgeHere(i, 1), edgeHere(i, -1)) - 1.5 * M
          const lat = (-c.side * (0.2 + wr() * 0.6) + (wr() - 0.5) * 0.3) * room
          const track = 1.6 * M
          addStrip(from, endAt, lat - track / 2, 0.28, skidMat, true)
          addStrip(from + idxFor(wr() * 4), endAt, lat + track / 2, 0.28, skidMat, true)
        }
      }
      // Relaid patches: a few per kilometre, some the width of a lane
      const patches = Math.round(stepM * n / 350)
      for (let k = 0; k < patches; k++) {
        const i = Math.floor(wr() * n)
        const len = idxFor(8 + wr() * 30)
        const room = Math.min(edgeHere(i, 1), edgeHere(i, -1))
        const widthM = 2.5 + wr() * 4
        const lat = (wr() - 0.5) * Math.max(0, room * 2 - widthM * M)
        addStrip(i, i + len, lat, widthM, patchMat, false)
      }

      // Marbles: the crumbs of rubber the tyres shed, swept off the racing line
      // — outside it from the apex out, where the cars run wide, and on the
      // inside before the turn-in. And dirt on the exits, dragged back onto the
      // tarmac by whoever put a wheel off. Both are speckled textures on strips
      // that fade towards their long edges, so they have no hard border.
      const speckles = (colour: string, count: number, rMin: number, rMax: number, seed: number, tileM: number) => {
        const cv = document.createElement('canvas')
        cv.width = cv.height = 256
        const c2 = cv.getContext('2d')!
        const r = rng(seed)
        for (let k = 0; k < count; k++) {
          const x = r() * 256, y = r() * 256, rad = rMin + r() * (rMax - rMin)
          c2.globalAlpha = 0.3 + r() * 0.7
          c2.fillStyle = colour
          // Drawn again across the edges it overlaps, so the tile repeats seamlessly
          for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) {
            if ((ox && Math.abs(x + ox - 128) > 128 + rad) || (oy && Math.abs(y + oy - 128) > 128 + rad)) continue
            c2.beginPath(); c2.arc(x + ox, y + oy, rad, 0, Math.PI * 2); c2.fill()
          }
        }
        const t = own(new THREE.CanvasTexture(cv))
        t.colorSpace = THREE.SRGBColorSpace
        t.wrapS = t.wrapT = THREE.RepeatWrapping
        t.repeat.set(1 / (tileM * M), 1 / (tileM * M))
        t.anisotropy = renderer.capabilities.getMaxAnisotropy()
        return t
      }
      // Clear at both long edges, solid across the middle; the strip's u runs
      // from minus to plus half its width
      const fadeAcross = (widthM: number) => {
        const cv = document.createElement('canvas')
        cv.width = 64; cv.height = 4
        const c2 = cv.getContext('2d')!
        const g = c2.createLinearGradient(0, 0, 64, 0)
        g.addColorStop(0, '#000'); g.addColorStop(0.3, '#fff'); g.addColorStop(0.7, '#fff'); g.addColorStop(1, '#000')
        c2.fillStyle = g; c2.fillRect(0, 0, 64, 4)
        const t = own(new THREE.CanvasTexture(cv))
        t.repeat.set(1 / (widthM * M), 1)
        t.offset.set(0.5, 0)
        return t
      }
      const speckleMat = (map: THREE.Texture, widthM: number, opacity: number) => new THREE.MeshBasicMaterial({
        map, alphaMap: fadeAcross(widthM), transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
      })
      const MARBLE_W = 3.2, DIRT_W = 2.6
      const marbleMat = speckleMat(speckles('#0b0b0b', 2200, 0.7, 2.0, n * 7 + 1, 3), MARBLE_W, 0.9)
      const dirtMat = speckleMat(speckles('#6b5638', 900, 1.5, 6.5, n * 11 + 5, 4), DIRT_W, 0.55)
      for (const c of corners2) {
        if (c.curv < 1 / 160) continue
        const out = -c.side
        const apex = Math.max(0, Math.min(n - 1, c.apex))
        const edgeOut = edgeHere(apex, out), edgeIn = edgeHere(apex, -out)
        // Outside, from the apex to well past the exit
        addStrip(c.apex, c.end + idxFor(40 + wr() * 40), out * (edgeOut - (MARBLE_W / 2 + 0.3) * M), MARBLE_W, marbleMat, true)
        // Inside, over the approach to the turn-in
        addStrip(c.start - idxFor(60 + wr() * 40), c.apex - idxFor(10), -out * (edgeIn - (MARBLE_W / 2 + 0.3) * M), MARBLE_W, marbleMat, true)
        // Dirt at the exit of the tighter corners, on most of them
        if (c.curv > 1 / 110 && wr() < 0.75)
          addStrip(c.end - idxFor(10), c.end + idxFor(25 + wr() * 30), out * (edgeOut - (DIRT_W / 2 - 0.2) * M), DIRT_W, dirtMat, true)
      }
    }

    // ── Gravel/sand runoff areas (outside of corners only) ────────────────
    const RUNOFF_W    = RUNOFF_W_M * M
    // Per point, like the kerb it sits behind. As a single figure derived from
    // the median width it drifted away from the road wherever the track was
    // wider than average, leaving a band of grass between kerb and gravel.
    const runoffInner = (side: number): number | number[] => {
      const d = edgeAt(side, CURB_W + 0.3 * DETAIL * M)
      return typeof d === 'number' ? Math.abs(d) : d.map(Math.abs)
    }
    const RUNOFF_INNER = halfW + CURB_W + 0.3 * DETAIL * M    // fallback, and for the verge
    // Stamp noise-based vertex colours onto a ribbon so sand doesn't look uniformly flat
    const noiseRibbon = (geo: THREE.BufferGeometry, c1: THREE.Color, c2: THREE.Color, c3: THREE.Color) => {
      const p = geo.attributes.position as THREE.BufferAttribute
      const buf = new Float32Array(p.count * 3)
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i)
        const n1 = (Math.sin(x * 0.11 + z * 0.09) + Math.sin(x * 0.07 - z * 0.13)) * 0.25 + 0.5
        const n2 = (Math.sin(x * 0.23 + z * 0.19) + Math.sin(x * 0.17 - z * 0.29)) * 0.25 + 0.5
        const c = c1.clone().lerp(c2, Math.max(0, Math.min(1, n1)) * 0.70)
                            .lerp(c3, Math.max(0, Math.min(1, n2)) * 0.45)
        buf[i * 3] = c.r; buf[i * 3 + 1] = c.g; buf[i * 3 + 2] = c.b
      }
      geo.setAttribute('color', new THREE.BufferAttribute(buf, 3))
      return geo
    }
    // Washed-out stone rather than beach sand: lit, the old yellows glared
    const gravelC1 = new THREE.Color(isDark ? 0x3a3326 : 0xb9a47e)
    const gravelC2 = new THREE.Color(isDark ? 0x2a2419 : 0x9c8762)
    const gravelC3 = new THREE.Color(isDark ? 0x463d2e : 0xcab792)
    const fringeC1 = new THREE.Color(isDark ? 0x2c271d : 0xa08c62)
    const fringeC2 = new THREE.Color(isDark ? 0x1a160f : 0x7c6a48)
    const fringeC3 = new THREE.Color(isDark ? 0x362f24 : 0xb09c72)
    const gravelMap = own(tiled(surfaceMaps('gravel', renderer.capabilities.getMaxAnisotropy()).map, 2.5 * M))
    const gravelMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: gravelMap, roughness: 1, side: THREE.DoubleSide })
    const fringeMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: grassMap, roughness: 1, side: THREE.DoubleSide })

    // Limits for everything that runs alongside the road, measured once on the
    // centreline: the corner radius (so a strip can't fold through a hairpin)
    // and the clearance to other sections (so it can't cross them).
    const baseLim   = lateralLimits(basePts)
    const baseClear = selfClearance(basePts, baseLim.perp, 150 * M)
    // A strip between two lateral distances, following the centreline. Both
    // edges obey the limits above, so where a neighbouring section crowds in the
    // strip narrows and finally disappears rather than cutting through it.
    // The road leans with its banking, so beside it the ground has to rise and
    // fall with the edge it meets. Laid flat at the centreline's height, the
    // apron stood above the tarmac on the low side of a banked corner and the
    // grass pushed through it. Out to the edge it follows the tilt; beyond,
    // it stays level with the edge.
    const bankLift = (i: number, side: number, d: number) => {
      if (!bank) return 0
      const edgeD = Math.abs(typeof edgeAt(side) === 'number' ? edgeAt(side) as number : (edgeAt(side) as number[])[i])
      return side * Math.min(d, edgeD) * Math.sin(bank[i])
    }
    const sideStrip = (
      s: number, e: number, side: number,
      innerD: number | number[], outerD: number | number[],
      yIn:  (p: THREE.Vector3, x: number, z: number) => number,
      yOut: (p: THREE.Vector3, x: number, z: number) => number,
      // Points over which the strip opens up at each end. Unused by the gravel
      // now: collapsing it to nothing drew a long thin spike out into the grass,
      // and the hard edge it was meant to soften turned out to be a different
      // fault — the trap was anchored to a fixed distance from the centreline
      // instead of to the road's own edge.
      taper = 0,
      // Whether the outer edge takes the road's banking too. Not for a strip
      // that ends on the terrain, which has its own height there.
      liftOut = true,
    ) => {
      const cnt = e - s + 1
      const pos = new Float32Array(cnt * 6)
      const idx: number[] = []
      for (let k = 0; k < cnt; k++) {
        // Wrapped, so a strip can run on past the last point into the first and
        // close the loop at the start line
        const i = (s + k) % n
        const p = basePts[i], pe = baseLim.perp[i]
        const R   = side > 0 ? baseLim.posR[i] : baseLim.negR[i]
        const cap = side > 0 ? baseClear.pos[i] : baseClear.neg[i]
        const inD = typeof innerD === 'number' ? innerD : innerD[i]
        const outD = typeof outerD === 'number' ? outerD : outerD[i]
        const t = taper > 0
          ? Math.min(1, Math.min(k, cnt - 1 - k) / taper)
          : 1
          // Smoothstep, so the taper has no corner where it reaches full width
        const ease = t * t * (3 - 2 * t)
        const di = Math.min(softOffset(inD, R), cap)
        const dO = Math.min(softOffset(inD + (outD - inD) * ease, R), cap)
        const ix = p.x + pe.x * side * di, iz = p.z + pe.z * side * di
        const ox = p.x + pe.x * side * dO, oz = p.z + pe.z * side * dO
        const o = k * 6
        pos[o]     = ix; pos[o + 1] = yIn(p, ix, iz) + bankLift(i, side, di);  pos[o + 2] = iz
        pos[o + 3] = ox; pos[o + 4] = yOut(p, ox, oz) + (liftOut ? bankLift(i, side, dO) : 0); pos[o + 5] = oz
        if (k < cnt - 1) { const a = k * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, b, d, a, d, c) }
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      geo.setIndex(idx)
      geo.computeVertexNormals()
      return planarUV(geo)
    }
    const grounded = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.Mesh(geo, mat)
      m.receiveShadow = true
      scene.add(m)
    }

    const addRunoff = (s: number, e: number, side: number) => {
      if (e - s < 1) return
      // Gravel sits a little below the tarmac, like a real trap
      const gravelY = (p: THREE.Vector3) => p.y - 0.06 * DETAIL * M
      const fringeY = (p: THREE.Vector3) => p.y - 0.08 * DETAIL * M
      const inner = runoffInner(side)
      const plus = (d: number | number[], by: number): number | number[] =>
        typeof d === 'number' ? d + by : d.map(v => v + by)
      grounded(noiseRibbon(
        sideStrip(s, e, side, inner, plus(inner, RUNOFF_W), gravelY, gravelY),
        gravelC1, gravelC2, gravelC3), gravelMat)
      // The fade out to grass. It used to be one flat band of darker sand, which
      // only moved the hard edge three metres further out — the eye still saw a
      // line. Colouring the two rows of vertices differently makes the strip
      // itself the gradient: sand where it meets the trap, ground colour where
      // it meets the terrain, and the shading between them does the blending.
      const fringe = sideStrip(s, e, side, plus(inner, RUNOFF_W),
        plus(inner, RUNOFF_W + 4 * M), fringeY, fringeY)
      {
        const fp = fringe.attributes.position as THREE.BufferAttribute
        const col = new Float32Array(fp.count * 3)
        const grass = new THREE.Color(gndCol)
        for (let v = 0; v < fp.count; v++) {
          // Vertices alternate inner, outer along the strip
          const outer = v % 2 === 1
          const x = fp.getX(v), z = fp.getZ(v)
          const n = (Math.sin(x * 0.11 + z * 0.09) + Math.sin(x * 0.07 - z * 0.13)) * 0.25 + 0.5
          const c = (outer ? grass.clone() : fringeC1.clone().lerp(fringeC3, n))
            .lerp(outer ? fringeC2 : grass, outer ? 0.25 : 0.15)
          col[v * 3] = c.r; col[v * 3 + 1] = c.g; col[v * 3 + 2] = c.b
        }
        fringe.setAttribute('color', new THREE.BufferAttribute(col, 3))
      }
      grounded(fringe, fringeMat)
    }
    const RUNOFF_CURV_THR = 1 / 120  // gravel only where the corner is genuinely tight
    // Collect runoff ranges per side, then merge so adjacent corners share one continuous zone
    const runoffSegs: Record<string, {s: number; e: number}[]> = { '1': [], '-1': [] }
    for (const c of corners2) {
      if (c.curv < RUNOFF_CURV_THR) continue
      const side = String(-c.side)
      const span = c.end - c.start
      const eR   = Math.max(10, Math.round(span * 0.45))
      const pad = idxFor(15)
      runoffSegs[side].push({ s: Math.max(0, c.start - pad), e: Math.min(n, c.start + eR) })
      runoffSegs[side].push({ s: Math.max(0, c.end - eR),    e: Math.min(n, c.end + pad) })
    }
    // ── Braking boards ────────────────────────────────────────────────────────
    // Only before corners tight enough to brake hard for. The first pass took
    // anything under a 200 m radius and put up four signs each, which on a
    // circuit full of gentle bends meant a board every few metres.
    {
      const board = (n: number) => {
        // 256 px and a heavy face: at 128 with a normal weight the digits shrank
        // into a smeared bar as soon as the sign was any distance away
        // Twice as wide as tall, the shape of the foam block's face
        const S = 256
        const cv = document.createElement('canvas')
        cv.width = S * 2; cv.height = S
        const ctx = cv.getContext('2d')!
        ctx.fillStyle = '#f4f4f4'; ctx.fillRect(0, 0, S * 2, S)
        ctx.fillStyle = '#141414'
        ctx.font = '900 170px "Arial Black", "Segoe UI Black", system-ui, sans-serif'
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        ctx.fillText(String(n), S, S / 2 + 8)
        const tex = own(new THREE.CanvasTexture(cv))
        tex.colorSpace = THREE.SRGBColorSpace
        // Mipmaps are what blurred it away; anisotropy keeps it legible at an angle
        tex.generateMipmaps = false
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy()
        return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 })
      }
      const mats = new Map<number, THREE.Material>()
      // POST is the clearance under the board. It was 1.2 m — the height of a
      // real sign's legs — but nothing was ever drawn there, so the board simply
      // hung in mid air. Standing it on the ground is the honest fix; drawing
      // legs would be the other one.
      // Foam marker blocks: a plain white block standing on the grass, the
      // number on both broad faces so it reads from either way along the track
      const FW = 2.0, FH = 1.0, FD = 0.45
      const foamGeo = new THREE.BoxGeometry(FW * M, FH * M, FD * M).translate(0, FH / 2 * M, 0)
      const foamSide = new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.9 })
      const placed: THREE.Vector3[] = []
      // Corners that run into one another are one braking point, not several.
      // Signposting each of them put boards inside the complex, which reads as
      // a warning for something you are already halfway through.
      let lastEnd = -Infinity
      const distBetween = (a: number, b: number) => {
        let d = 0
        for (let i = Math.min(a, b) + 1; i <= Math.max(a, b); i++)
          d += basePts[i].distanceTo(basePts[i - 1])
        return d
      }
      for (const c of [...corners2].sort((a, b) => a.start - b.start)) {
        // A genuine braking corner: tighter than 90 m radius
        if (c.curv < 1 / 90) continue
        if (lastEnd > -Infinity && distBetween(lastEnd, c.start) < 180 * M) { lastEnd = c.end; continue }
        lastEnd = c.end
        // How far out the boards start depends on how much braking the corner
        // asks for. A hairpin is worth warning about from 300 m; a quick fourth
        // gear turn signposted that early just clutters the approach.
        const marks = c.curv > 1 / 55 ? [300, 150, 100, 50] : [150, 100, 50]
        for (const dist of marks) {
          let i2 = c.start, left = dist * M
          while (left > 0 && i2 > 1) { left -= basePts[i2].distanceTo(basePts[i2 - 1]); i2-- }
          if (left > 0) continue
          const p = basePts[i2], pe = baseLim.perp[i2]
          const side = -c.side
          const off = Math.abs(typeof edgeAt(side) === 'number'
            ? edgeAt(side) as number : (edgeAt(side) as number[])[i2]) + 4 * M
          const at = p.clone().addScaledVector(pe, side * off)
          // Two boards within 40 m of each other would be the same sign twice,
          // from two corners the detector split in the middle
          if (placed.some(q => q.distanceTo(at) < 40 * M)) continue
          placed.push(at.clone())
          // On the ground beside the track, not at the road's height — the two
          // part company as soon as the terrain falls away, and the sign floated
          // groundHeightAt deliberately sits 1.8 m below the road so the terrain
          // cannot push through it — a sign taking that verbatim ends up buried.
          // Four metres from the edge the road's own height is the better guide.
          // On the verge's apron, which is the road's height beside it
          const base = p.y - 0.16 * DETAIL * M + bankLift(i2, side, Infinity)
          if (!mats.has(dist)) mats.set(dist, board(dist))
          // Box faces: +x, -x, +y, -y, +z (towards the cars), -z
          const face = mats.get(dist)!
          const sign = new THREE.Mesh(foamGeo, [foamSide, foamSide, foamSide, foamSide, face, face])
          // Sunk a little into the grass
          sign.position.set(at.x, base - 0.04 * M, at.z)
          // Turned to face back down the track, so it is read on the way in
          sign.rotation.y = Math.atan2(pe.x, pe.z) - Math.PI / 2
          sign.castShadow = true; sign.receiveShadow = true
          scene.add(sign)
        }
      }
    }

    for (const [side, segs] of Object.entries(runoffSegs)) {
      for (const seg of mergeSegs(segs)) {
        addRunoff(seg.s, Math.min(seg.e, n - 1), Number(side))
      }
    }


    // ── Barriers, tyre walls, boards, grandstands, marshals, start gantry ──
    // Where the fence stands on each side; the woodland keeps behind it. Built
    // before the verge, which keeps the ground level under what stands here.
    let fenceDist: Record<string, Float64Array> | null = null
    let videoScreens: THREE.Mesh[] = []
    let timingBoard: TimingBoard | null = null
    let footprints: Footprint[] = []
    let flatTo: Record<string, Float64Array> | null = null
    {
      const abs = (d: number | number[], i: number) => Math.abs(typeof d === 'number' ? d : d[i])
      ;({ fenceDist, footprints, flat: flatTo, videoScreens, timingBoard } = buildTrackside({
        scene, pts: basePts, perp: baseLim.perp,
        radius: { pos: baseLim.posR, neg: baseLim.negR },
        clear: { pos: baseClear.pos, neg: baseClear.neg },
        edge: (side, i) => abs(edgeAt(side), i),
        gravel: side => mergeSegs(runoffSegs[String(side)]).map(g => ({ s: g.s, e: Math.min(g.e, n - 1) })),
        gravelInner: (side, i) => abs(runoffInner(side), i),
        gravelWidth: RUNOFF_W,
        apronOuter: RUNOFF_INNER + RUNOFF_W + 3.5 * M,
        kerbWidth: CURB_W,
        curvature: curvSm,
        corners: corners2,
        softOffset,
        lift: (side, i) => bankLift(i, side, Infinity),
        terrainAt: (x, z) => groundHeightAt(x, z),
        roadMaterial: roadMat,
        M, dark: isDark, envMap: carEnvMap,
        anisotropy: renderer.capabilities.getMaxAnisotropy(),
        own,
      }))
    }

    // Per side and point: where the verge's flat apron ends, where its slope
    // ends and at what height — so what stands beside the road stands on it
    const vergeProfile: Record<number, { apron: number[]; end: number[]; endY: number[] }> = {}

    // ── Verge: ties the road to the ground ────────────────────────────────────
    // The terrain grid samples height at vertices up to half a cell away — 50 m
    // on the Nordschleife — so it can never meet the tarmac exactly, and the road
    // was left floating a good 20 m in the air. This strip runs the length of the
    // track: its inner edge sits at road level, its outer edge on the ground the
    // terrain actually draws, closing the gap regardless of grid resolution.
    // Where two sections crowd each other the strip stops at the midpoint, and
    // since both sides end on groundHeightAt of the same spot they meet flush.
    {
      const inner = RUNOFF_INNER + RUNOFF_W + 4 * M
      const outer = inner + 90 * M
      const vergeMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: grassMap, roughness: 1, side: THREE.DoubleSide })
      const c1 = new THREE.Color(gndCol)
      const c2 = new THREE.Color(isDark ? 0x1e2a18 : 0x3d5c22)
      // Same grass tones as the terrain, mottled so it doesn't read as a band
      const paint = (geo: THREE.BufferGeometry) => {
        const cnt = (geo.attributes.position as THREE.BufferAttribute).count
        const col = new Float32Array(cnt * 3)
        for (let v = 0; v < cnt; v++) {
          const t = (Math.sin((v >> 1) * 0.21) * 0.5 + 0.5) * 0.65
          const ci = new THREE.Color().copy(c1).lerp(c2, t)
          col[v * 3] = ci.r; col[v * 3 + 1] = ci.g; col[v * 3 + 2] = ci.b
        }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
        return geo
      }
      // Where two sections crowd each other the verges of both end at the point
      // between them, and have to arrive there at the same height: the mean of
      // the nearby roads, weighted hard towards the closest. The terrain grid's
      // own height near the circuit is the lowest road less a margin, so ending
      // on that sent the higher section's verge over a cliff.
      const meetY = (x: number, z: number) => {
        let sw = 0, sy = 0
        const soft = (20 * M) ** 2
        for (let j = 0; j < n; j += 2) {
          const d2 = (basePts[j].x - x) ** 2 + (basePts[j].z - z) ** 2
          const w = 1 / ((d2 + soft) * (d2 + soft))
          sw += w; sy += basePts[j].y * w
        }
        return sy / sw - 0.5 * M
      }
      const idxOf = new Map(basePts.map((p, i) => [p, i]))
      const ROWS = 5
      for (const side of [-1, 1]) {
        // How far the flat apron reaches and where the slope ends, per point:
        // the apron gives way to the slope early where there is little room, so
        // the fall is spread over the space there is
        const apron: number[] = [], end: number[] = [], endY: number[] = []
        for (let i = 0; i < n; i++) {
          const cap = side > 0 ? baseClear.pos[i] : baseClear.neg[i]
          // The road's own edge here, which on a stored track is not the median
          const edge = Math.abs(typeof edgeAt(side) === 'number' ? edgeAt(side) as number : (edgeAt(side) as number[])[i])
          const room = Math.max(0, Math.min(cap, outer) - edge)
          // Never shorter than to just past the fence, while there is room for it,
          // so the barrier stands on the flat
          apron[i] = edge + Math.max(2 * M, Math.min(inner - edge, Math.max(room * 0.35, Math.min(room * 0.6, CURB_W + 11 * M))))
          // Level under a pit building or a grandstand, as far as there is room
          const keepFlat = flatTo ? flatTo[String(side)][i] : 0
          if (keepFlat > apron[i]) apron[i] = Math.min(keepFlat, Math.max(apron[i], Math.min(outer, cap) - 4 * M))
          end[i] = Math.max(Math.min(outer, cap), apron[i] + 1 * M)
          const pe = baseLim.perp[i], p = basePts[i]
          const ex = p.x + pe.x * side * end[i], ez = p.z + pe.z * side * end[i]
          endY[i] = cap < outer ? meetY(ex, ez) : groundHeightAt(ex, ez)
        }
        vergeProfile[side] = { apron, end, endY }
        // Flat apron from the road edge. Gravel is only laid at corners, so
        // everywhere else this is the only thing covering the ground between
        // tarmac and terrain. It sits below the road, which keeps the gravel and
        // kerbs on top of it.
        // From just under the road's own edge at each point, not from the median
        // half-width: where the road is narrower than the median that left a
        // slot of open ground between the tarmac and the grass
        const underEdge = basePts.map((_, i) => Math.max(0, Math.abs(typeof edgeAt(side) === 'number'
          ? edgeAt(side) as number : (edgeAt(side) as number[])[i]) - 0.5 * M))
        grounded(paint(sideStrip(0, n, side, underEdge, apron,
          p => p.y - 0.10 * DETAIL * M, p => p.y - 0.16 * DETAIL * M)), vergeMat)
        // …then the slope to the ground, in rows along an S-curve: level where
        // it leaves the apron, level where it arrives, no crease at either end
        for (let k = 0; k < ROWS; k++) {
          const t0 = k / ROWS, t1 = (k + 1) / ROWS
          const at = (t: number) => (p: THREE.Vector3) => {
            const i = idxOf.get(p) ?? 0
            const road = p.y - 0.16 * DETAIL * M + bankLift(i, side, Infinity)
            const u = t * t * (3 - 2 * t)
            // sideStrip adds the banking itself; taken back out here
            return road + (endY[i] - road) * u - bankLift(i, side, Infinity)
          }
          grounded(paint(sideStrip(0, n, side,
            apron.map((a, i) => a + (end[i] - a) * t0),
            apron.map((a, i) => a + (end[i] - a) * t1),
            at(t0), at(t1))), vergeMat)
        }
      }
    }

    // ── Background mountain range — continuous connected ridge ─────────────
    // Build two rings (main range + foothills) as single solid BufferGeometry each.
    // Height profile = layered sine waves → natural ridgeline, no gaps between peaks.
    const buildMtnRing = (innerR: number, outerR: number, segs: number,
      hFn: (t: number) => number, color: number) => {
      // Each segment point has 4 vertices: innerTop, innerBot, outerTop, outerBot
      const pos = new Float32Array((segs + 1) * 4 * 3)
      const idx: number[] = []
      for (let i = 0; i <= segs; i++) {
        const t = i / segs
        const a = t * Math.PI * 2
        const cx = Math.sin(a), cz = Math.cos(a)
        const h = hFn(t), hOut = h * 0.55
        const base = i * 4 * 3
        // innerTop
        pos[base]   = cx * innerR; pos[base+1] = h;   pos[base+2] = cz * innerR
        // innerBot
        pos[base+3] = cx * innerR; pos[base+4] = -20; pos[base+5] = cz * innerR
        // outerTop
        pos[base+6] = cx * outerR; pos[base+7] = hOut; pos[base+8] = cz * outerR
        // outerBot
        pos[base+9] = cx * outerR; pos[base+10]= -20; pos[base+11]= cz * outerR
        if (i < segs) {
          const A = i*4, B=A+1, C=A+2, D=A+3, E=(i+1)*4, F=E+1, G=E+2, H=E+3
          idx.push(A,F,B, A,E,F)   // inner face (toward track)
          idx.push(C,D,H, D,G,H)   // outer face (away from track)  — wait wrong
          idx.push(A,C,G, A,G,E)   // top ridge
        }
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      geo.setIndex(idx); geo.computeVertexNormals()
      // Forest at the foot, thinning to lighter scrub on the ridge, mottled so a
      // hillside is not one flat colour. The fog then lays the distance over it.
      const foot = new THREE.Color(color).lerp(new THREE.Color(isDark ? 0x0b120b : 0x2f4a26), 0.7)
      const ridge = new THREE.Color(color).lerp(new THREE.Color(isDark ? 0x1a2218 : 0x6f8a5a), 0.5)
      const col = new Float32Array(pos.length)
      const tmp = new THREE.Color()
      for (let v = 0; v < pos.length / 3; v++) {
        const y = pos[v * 3 + 1], x = pos[v * 3], z = pos[v * 3 + 2]
        const t = Math.max(0, Math.min(1, y / 180))
        const mottle = (Math.sin(x * 0.05 + z * 0.03) * Math.sin(z * 0.07 - x * 0.02)) * 0.12
        tmp.copy(foot).lerp(ridge, t).multiplyScalar(1 + mottle)
        col[v * 3] = tmp.r; col[v * 3 + 1] = tmp.g; col[v * 3 + 2] = tmp.b
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
      // Kept out of the fog, which at these distances would swallow them whole.
      // The weather effect hazes them towards the horizon itself instead, so
      // they stay as faint shapes behind the mist.
      const hillMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide, fog: false })
      hillMatsRef.current.push(hillMat)
      scene.add(new THREE.Mesh(geo, hillMat))
    }
    // Main range — large connected ridge far away
    buildMtnRing(1050, 1350, 140, t => Math.max(8,
      110 + 100 * Math.sin(t * Math.PI * 2 * 5 + 0.7)
          + 55  * Math.sin(t * Math.PI * 2 * 9 + 1.5)
          + 30  * Math.sin(t * Math.PI * 2 * 13 + 0.3)
          + 20  * Math.sin(t * Math.PI * 2 * 3  + 2.1)
    ), 0x5e6e90)
    // Foothills — closer, lower, slightly different hue
    buildMtnRing(680, 920, 100, t => Math.max(5,
      50 + 45 * Math.sin(t * Math.PI * 2 * 7 + 1.1)
         + 25 * Math.sin(t * Math.PI * 2 * 12 + 0.6)
         + 15 * Math.sin(t * Math.PI * 2 * 4  + 1.8)
    ), 0x6a7a8c)

    // Clouds, rain and fog are built by the weather effect below (they depend on
    // the session's sky/precipitation values, which arrive after the scene data)

    // Each block of woodland at two levels of detail; the animation loop shows
    // one or the other by how far the camera is from it
    const treeLods: { x: number; z: number; near: THREE.Object3D[]; far: THREE.Object3D[] }[] = []

    // ── TV cameras ────────────────────────────────────────────────────────
    // Towers just behind the fence, every couple of hundred metres, alternating
    // sides. Placed before the woodland, and each keeps its view: the lines from
    // the camera to the track either side of it are kept free of trees, so the
    // shot is of the car and not of a fir.
    const tvCamPositions: THREE.Vector3[] = []
    const tvTowers: { x: number; z: number; base: number; top: number; face: THREE.Vector3 }[] = []
    const tvSight: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[] = []
    {
      const lapM = stepM * n
      const count = Math.max(12, Math.min(80, Math.round(lapM / 220)))
      const reach = Math.max(4, Math.round(150 / stepM))
      for (let c = 0; c < count; c++) {
        const i = Math.floor((c / count) * n)
        for (const side of c % 2 ? [1, -1] : [-1, 1]) {
          const cap = side > 0 ? baseClear.pos[i] : baseClear.neg[i]
          const d = (fenceDist ? fenceDist[String(side)][i] : halfW + 12 * M) + 3 * M
          if (d > cap - 2 * M) continue
          const p = basePts[i], pe = baseLim.perp[i]
          const x = p.x + pe.x * side * d, z = p.z + pe.z * side * d
          if (footprints.some(fp => onFootprint(fp, x, z, 4 * M))) continue
          const groundY = p.y + bankLift(i, side, Infinity) - 0.14 * DETAIL * M
          const cam = new THREE.Vector3(x, p.y + bankLift(i, side, Infinity) + (6 + (c % 3) * 1.5) * M, z)
          tvTowers.push({ x, z, base: groundY, top: cam.y - 1.45 * M, face: new THREE.Vector3(-pe.x * side, 0, -pe.z * side) })
          tvCamPositions.push(cam)
          for (let k = -reach; k <= reach; k += 2) {
            const q = basePts[(i + k + n) % n]
            tvSight.push({ ax: cam.x, ay: cam.y, az: cam.z, bx: q.x, by: q.y + 0.8 * M, bz: q.z })
          }
          break
        }
      }
    }
    // The towers the cameras stand on: a scaffold of four legs with cross-bracing
    // on every face, a deck with a handrail at the top, a roof on four corner
    // posts over it, and the camera on its tripod looking at the track
    {
      const steel = new THREE.MeshStandardMaterial({ color: 0xa4aab0, metalness: 0.55, roughness: 0.45 })
      const dark = new THREE.MeshStandardMaterial({ color: 0x1c1f23, roughness: 0.6 })
      const deckMat = new THREE.MeshStandardMaterial({ color: 0x6d7278, roughness: 0.8 })
      const tubes: [THREE.Vector3, THREE.Vector3, number][] = []
      const boxes: { at: THREE.Vector3; yaw: number; size: THREE.Vector3; mat: THREE.Material }[] = []
      const HALF = 1.0 * M, DECK = 1.5 * M
      for (const t of tvTowers) {
        const yaw = Math.atan2(t.face.x, t.face.z)
        const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
        const corner = (sx: number, sz: number, y: number, half = HALF) =>
          new THREE.Vector3(t.x + right.x * sx * half + t.face.x * sz * half, y, t.z + right.z * sx * half + t.face.z * sz * half)
        const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
        const deckY = t.top
        for (const [sx, sz] of C) tubes.push([corner(sx, sz, t.base - 0.3 * M), corner(sx, sz, deckY), 0.07 * M])
        // Bays of three metres, braced across each face in alternating diagonals
        const bays = Math.max(2, Math.round((deckY - t.base) / (3 * M)))
        for (let k = 0; k <= bays; k++) {
          const y0 = t.base + (deckY - t.base) * k / bays, y1 = t.base + (deckY - t.base) * (k + 1) / bays
          for (let e = 0; e < 4; e++) {
            const [ax, az] = C[e], [bx, bz] = C[(e + 1) % 4]
            tubes.push([corner(ax, az, y0), corner(bx, bz, y0), 0.035 * M])
            if (k < bays) tubes.push([corner(ax, az, k % 2 ? y0 : y1), corner(bx, bz, k % 2 ? y1 : y0), 0.03 * M])
          }
        }
        // Deck, handrail and roof posts
        boxes.push({ at: new THREE.Vector3(t.x, deckY, t.z), yaw, size: new THREE.Vector3(DECK * 2, 0.12 * M, DECK * 2), mat: deckMat })
        for (let e = 0; e < 4; e++) {
          const [ax, az] = C[e], [bx, bz] = C[(e + 1) % 4]
          tubes.push([corner(ax, az, deckY + 1.05 * M, DECK), corner(bx, bz, deckY + 1.05 * M, DECK), 0.03 * M])
          tubes.push([corner(ax, az, deckY, DECK), corner(ax, az, deckY + 2.5 * M, DECK), 0.045 * M])
        }
        boxes.push({ at: new THREE.Vector3(t.x, deckY + 2.55 * M, t.z), yaw, size: new THREE.Vector3(DECK * 2.2, 0.1 * M, DECK * 2.2), mat: dark })
        // Tripod and camera, towards the track
        const head = new THREE.Vector3(t.x + t.face.x * 0.5 * M, deckY + 1.45 * M, t.z + t.face.z * 0.5 * M)
        for (let l = 0; l < 3; l++) {
          const ang = yaw + l * (Math.PI * 2 / 3)
          tubes.push([head.clone().setY(deckY + 1.25 * M), new THREE.Vector3(head.x + Math.sin(ang) * 0.45 * M, deckY + 0.06 * M, head.z + Math.cos(ang) * 0.45 * M), 0.02 * M])
        }
        boxes.push({ at: head, yaw, size: new THREE.Vector3(0.32 * M, 0.34 * M, 0.75 * M), mat: dark })
      }
      if (tubes.length) {
        const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), mid = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), m4 = new THREE.Matrix4()
        const inst = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6), steel, tubes.length)
        tubes.forEach(([p0, p1, r], k) => {
          dir.subVectors(p1, p0); const len = dir.length()
          q.setFromUnitVectors(up, dir.normalize())
          inst.setMatrixAt(k, m4.compose(mid.addVectors(p0, p1).multiplyScalar(0.5), q, sc.set(r, len, r)))
        })
        inst.castShadow = true; inst.receiveShadow = true
        inst.computeBoundingSphere()
        scene.add(inst)
      }
      for (const bx of boxes) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(bx.size.x, bx.size.y, bx.size.z), bx.mat)
        m.position.copy(bx.at)
        m.rotation.y = bx.yaw
        m.castShadow = true; m.receiveShadow = true
        scene.add(m)
      }
    }

    /** Whether a tree of this height and crown at x,z would stand in a camera's view */
    const inCameraView = (x: number, z: number, groundY: number, h: number, crown: number) => {
      const r = crown + 2 * M
      for (const sl of tvSight) {
        const dx = sl.bx - sl.ax, dz = sl.bz - sl.az
        const l2 = dx * dx + dz * dz
        if (!l2) continue
        const t = Math.max(0, Math.min(1, ((x - sl.ax) * dx + (z - sl.az) * dz) / l2))
        const ex = sl.ax + dx * t - x, ez = sl.az + dz * t - z
        if (ex * ex + ez * ez > r * r) continue
        // Below the treetop where the line passes it
        if (sl.ay + (sl.by - sl.ay) * t < groundY + h) return true
      }
      return false
    }

    // ── Woodland ──────────────────────────────────────────────────────────
    // A circuit sits in country, and most of that country is trees. They begin
    // a few metres behind the fence — never in a gravel trap — and thicken and
    // thin in patches, with clearings, stands of pine and stands of broadleaf.
    // Bushes dot the grass between fence and wood, and far out a drawn treeline
    // carries the forest on into the haze.
    //
    // Drawn instanced, in blocks of the map: one draw per kind per block, so a
    // block off screen or outside the sun's shadow box is skipped whole.
    {
      const rand = rng(basePts.length * 7919 + 17)
      const trackM = stepM * n
      // Keep-out from the centreline, per point: behind the fence on either side
      const fenceOf = (side: number, i: number) => fenceDist ? fenceDist[String(side)][i] : halfW + TREE_CLEAR_M * M
      const keep = new Float64Array(n)
      for (let i = 0; i < n; i++) keep[i] = Math.max(fenceOf(-1, i), fenceOf(1, i)) + 5 * M

      // Stations in a coarse grid, so "is this near the circuit" looks at a few
      // dozen of them instead of all of them — a Nordschleife has thousands
      const CELL = 70 * M
      const grid = new Map<string, number[]>()
      basePts.forEach((p, i) => {
        const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`
        ;(grid.get(key) ?? grid.set(key, []).get(key)!).push(i)
      })
      const clearOf = (x: number, z: number, margin: (i: number) => number) => {
        const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL)
        for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) {
          const list = grid.get(`${gx},${gz}`)
          if (!list) continue
          for (const j of list) {
            const dx = basePts[j].x - x, dz = basePts[j].z - z
            const m = margin(j)
            if (dx * dx + dz * dz < m * m) return false
          }
        }
        return true
      }

      // Patchy woodland: value noise over the map, in metres
      const hash = (ix: number, iz: number) => { const h = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453; return h - Math.floor(h) }
      const vnoise = (x: number, z: number) => {
        const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz
        const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz)
        const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * sx
        const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * sx
        return a + (b - a) * sz
      }
      const woodland = (x: number, z: number) => {
        const xm = x / M, zm = z / M
        const f = vnoise(xm / 220, zm / 220) * 0.55 + vnoise(xm / 80 + 9, zm / 80) * 0.3 + vnoise(xm / 30, zm / 30 + 4) * 0.15
        const t = Math.max(0, Math.min(1, (f - 0.3) / 0.35))
        return t * t * (3 - 2 * t)
      }
      const pineShare = (x: number, z: number) => 0.08 + 0.5 * vnoise(x / M / 350 + 3, z / M / 350 + 7)

      // The ground a tree stands on: the verge beside the road, the terrain
      // further out, and the slope the verge makes between the two
      // The verge's own profile, apron then S-curve slope — see the verge above
      const groundAt = (i: number, side: number, d: number, x: number, z: number) => {
        const road = basePts[i].y - 0.16 * DETAIL * M + bankLift(i, side, Infinity)
        const vp = vergeProfile[side]
        if (!vp || d <= vp.apron[i]) return road
        if (d >= vp.end[i]) return vp.end[i] < RUNOFF_INNER + RUNOFF_W + 94 * M ? vp.endY[i] : groundHeightAt(x, z)
        const t = (d - vp.apron[i]) / Math.max(1e-6, vp.end[i] - vp.apron[i])
        return road + (vp.endY[i] - road) * t * t * (3 - 2 * t)
      }

      type Tree = { x: number; y: number; z: number; h: number; kind: number; turn: number; tint: number; bush: boolean }
      const trees: Tree[] = []
      const LIMIT = 790
      const plant = (i: number, side: number, d: number, along: number, bush: boolean, prob: number) => {
        if (rand() > prob) return
        const p = basePts[i], pe = baseLim.perp[i]
        const R = side > 0 ? baseLim.posR[i] : baseLim.negR[i]
        const cap = side > 0 ? baseClear.pos[i] : baseClear.neg[i]
        const dd = Math.min(softOffset(d, R), cap)
        if (dd < d * 0.8) return                          // folded into a corner, or another section
        const tx = baseLim.perp[i].z, tz = -baseLim.perp[i].x
        const x = p.x + pe.x * side * dd + tx * along, z = p.z + pe.z * side * dd + tz * along
        if (Math.abs(x) > LIMIT || Math.abs(z) > LIMIT) return
        // Which model: spruce in the pine stands, birch here and there among
        // the broadleaf, bushes (-1) where asked
        const pine = rand() < pineShare(x, z)
        const birch = !pine && rand() < 0.18
        const kind = bush ? -1 : pine ? 5 + Math.floor(rand() * 2) : birch ? 3 + Math.floor(rand() * 2) : Math.floor(rand() * 3)
        const h = bush ? (1.4 + rand() * 1.6) * M
          : (pine ? 16 + rand() * 14 : birch ? 14 + rand() * 8 : 13 + rand() * 11) * M
        // How far the crown reaches out from the trunk, for this size of this
        // species. A fixed gap behind the fence let a big beech's branches, ten
        // metres out, through the wire.
        const crown = h * (bush ? 1.1 : pine ? 0.42 : birch ? 0.35 : 0.5)
        const margin = (j: number) => Math.max(fenceOf(-1, j), fenceOf(1, j)) + crown + 1 * M
        if (!clearOf(x, z, margin)) return
        // Nor in a grandstand or a marshal's hut
        if (footprints.some(fp => onFootprint(fp, x, z, crown + 1 * M))) return
        // Bushes sit down in the grass; trees root a little into it
        const y = groundAt(i, side, dd, x, z) - (bush ? 0.25 * h : 0.4 * M)
        if (!bush && inCameraView(x, z, y, h, crown)) return
        trees.push({ x, z, h, bush, turn: rand() * Math.PI * 2, tint: rand(), kind, y })
      }

      // Spacing grows with the lap, so the Nordschleife does not grow a
      // million trees
      const SPACE_M = Math.max(10, Math.min(16, trackM / 1200))
      const everyI = Math.max(1, Math.round(SPACE_M / stepM))
      for (let i = 0; i < n; i += everyI) {
        for (const side of [-1, 1]) {
          const base = keep[i]
          const probe = basePts[i].clone().addScaledVector(baseLim.perp[i], side * (base + 40 * M))
          const dense = woodland(probe.x, probe.z)
          // The wood: close in, where it hides the empty ground
          for (let d = base + 1 * M; d < base + 120 * M; d += SPACE_M * M)
            plant(i, side, d + (rand() - 0.5) * 0.8 * SPACE_M * M, (rand() - 0.5) * SPACE_M * M, false,
              0.06 + 0.9 * dense)
          // Thinner further out, towards the treeline
          for (let d = base + 120 * M; d < base + 260 * M; d += SPACE_M * 1.8 * M)
            plant(i, side, d + (rand() - 0.5) * SPACE_M * M, (rand() - 0.5) * SPACE_M * 1.8 * M, false,
              0.04 + 0.55 * dense)
          // Bushes between the fence and the wood
          const fence = fenceOf(side, i)
          for (let d = fence + 3 * M; d < base + 25 * M; d += 7 * M)
            plant(i, side, d + (rand() - 0.5) * 4 * M, (rand() - 0.5) * SPACE_M * M, true, 0.1 + 0.25 * dense)
        }
      }

      const models = treeModels()
      const bushGeo = bushGeometry()
      // Leaves on transparent cards, swaying in the session's wind, their cover
      // held up at a distance — see foliageMaterial. The shadow pass gets a
      // material of its own so the shadows sway and have holes too.
      const foliageTex = foliageTextures(renderer.capabilities.getMaxAnisotropy())
      const leafMat = foliageMaterial(foliageTex.leaves, 0.45)
      const needleMat = foliageMaterial(foliageTex.needles, 0.35)
      const barkMap = own(barkTexture().clone())
      barkMap.needsUpdate = true
      // The colour is in the wood itself, per species: brown, dark brown, birch white
      const woodMat = woodMaterial(barkMap)
      // A few trees already turning, so a wood is not one flat green
      const turning = [0xb4a444, 0xa87a3a, 0x9aa03c]
      // Lighter than the trees are meant to look: the leaf texture itself is grey
      const palettes: Record<TreeModel['kind'] | 'bush', number[]> = {
        broadleaf: [0x6a9a3c, 0x5a8a32, 0x78a646, 0x4d7c30],
        birch: [0x8fb04a, 0x9cbc56, 0x84a844],
        spruce: [0x5f8f4e, 0x557f46, 0x6a9a58],
        bush: [0x5e8c36, 0x6b963e, 0x557f30],
      }
      const BLOCK = 250 * M
      const blocks = new Map<string, Tree[]>()
      for (const t of trees) {
        const key = `${Math.floor(t.x / BLOCK)},${Math.floor(t.z / BLOCK)}`
        ;(blocks.get(key) ?? blocks.set(key, []).get(key)!).push(t)
      }
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3()
      const at = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color()
      const instanced = (geo: THREE.BufferGeometry, mat: { material: THREE.Material; depth: THREE.Material },
        list: Tree[], colour: ((t: Tree) => THREE.Color) | null, shadow: boolean) => {
        const inst = new THREE.InstancedMesh(geo, mat.material, list.length)
        inst.customDepthMaterial = mat.depth
        list.forEach((t, k) => {
          q.setFromAxisAngle(up, t.turn)
          const w = t.kind < 0 ? t.h * 1.6 : t.h * (0.9 + t.tint * 0.25)
          sc.set(w, t.h, w)
          at.set(t.x, t.y, t.z)
          inst.setMatrixAt(k, mtx.compose(at, q, sc))
          if (colour) inst.setColorAt(k, colour(t))
        })
        inst.castShadow = shadow
        inst.receiveShadow = true
        inst.computeBoundingSphere()
        scene.add(inst)
        return inst
      }
      for (const list of blocks.values()) {
        let cx = 0, cz = 0
        for (const t of list) { cx += t.x; cz += t.z }
        const lod = { x: cx / list.length, z: cz / list.length, near: [] as THREE.Object3D[], far: [] as THREE.Object3D[] }
        for (let kind = -1; kind < models.length; kind++) {
          const mine = list.filter(t => t.kind === kind)
          if (!mine.length) continue
          const species: TreeModel['kind'] | 'bush' = kind < 0 ? 'bush' : models[kind].kind
          const colour = (t: Tree) => {
            const pal = species === 'broadleaf' && t.tint > 0.93 ? turning : palettes[species]
            return col.set(pal[Math.floor(t.tint * 97) % pal.length]).multiplyScalar(0.85 + t.tint * 0.3)
          }
          const leafM = species === 'spruce' ? needleMat : leafMat
          if (kind < 0) {
            // Bushes are small enough to keep one level of detail
            lod.near.push(instanced(bushGeo, leafM, mine, colour, true))
            continue
          }
          const m = models[kind]
          lod.near.push(instanced(m.near.wood, woodMat, mine, null, true), instanced(m.near.leaf, leafM, mine, colour, true))
          lod.far.push(instanced(m.far.wood, woodMat, mine, null, false), instanced(m.far.leaf, leafM, mine, colour, false))
        }
        treeLods.push(lod)
      }

      // Shade on the ground under every tree
      {
        const standing = trees.filter(t => !t.bush)
        if (standing.length) {
          const g = new THREE.PlaneGeometry(1, 1)
          g.rotateX(-Math.PI / 2)
          const shade = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({
            map: groundShadeTexture(), color: 0x000000, transparent: true, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
          }), standing.length)
          standing.forEach((t, k) => {
            const w = t.h * (t.kind >= 5 ? 0.55 : 0.8)
            shade.setMatrixAt(k, mtx.compose(at.set(t.x, t.y + 0.45 * M, t.z), q.identity(), sc.set(w, 1, w)))
          })
          shade.computeBoundingSphere()
          scene.add(shade)
        }
      }

      // The treeline beyond: a drawn strip of forest well out on either side,
      // broken wherever it would come near another part of the circuit
      const edgeTex = own(forestEdgeTexture().clone())
      edgeTex.needsUpdate = true
      const edgeMat = new THREE.MeshStandardMaterial({
        map: edgeTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1,
        color: isDark ? 0x8a9a88 : 0xcfdccb,
      })
      const EDGE_H = 26 * M, EDGE_TILE = 70 * M
      const step = Math.max(1, Math.round(12 / stepM))
      for (const side of [-1, 1]) {
        let run: THREE.Vector3[] = []
        const flush = () => {
          if (run.length > 3) {
            const pos: number[] = [], uv: number[] = [], idx: number[] = []
            let along = 0
            run.forEach((p, k) => {
              if (k > 0) along += p.distanceTo(run[k - 1])
              pos.push(p.x, p.y - 2 * M, p.z, p.x, p.y + EDGE_H, p.z)
              uv.push(along / EDGE_TILE, 0, along / EDGE_TILE, 1)
              if (k < run.length - 1) { const a = k * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2) }
            })
            const g = new THREE.BufferGeometry()
            g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
            g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
            g.setIndex(idx)
            g.computeVertexNormals()
            scene.add(new THREE.Mesh(g, edgeMat))
          }
          run = []
        }
        for (let i = 0; i <= n; i += step) {
          const k = i % n
          const d = keep[k] + 270 * M
          const R = side > 0 ? baseLim.posR[k] : baseLim.negR[k]
          const cap = side > 0 ? baseClear.pos[k] : baseClear.neg[k]
          const dd = softOffset(d, R)
          const p = basePts[k], pe = baseLim.perp[k]
          const x = p.x + pe.x * side * dd, z = p.z + pe.z * side * dd
          const ok = dd <= cap && dd > d * 0.85 && Math.abs(x) < LIMIT && Math.abs(z) < LIMIT
            && clearOf(x, z, j => keep[j] + 60 * M)
          if (!ok) { flush(); continue }
          const prev = run[run.length - 1]
          // A jump means the offset folded somewhere; start again rather than
          // drawing a wall across the gap
          if (prev && Math.hypot(prev.x - x, prev.z - z) > 40 * M) flush()
          run.push(new THREE.Vector3(x, groundAt(k, side, dd, x, z), z))
        }
        flush()
      }
    }

    // ── Tyre smoke ────────────────────────────────────────────────────────
    // A shared pool of billboards. Locking or spinning wheels spawn soft wisps at
    // the contact patch; each swells, rises, drifts and fades. Recycled
    // oldest-first so the count is fixed no matter how long the lock lasts.
    // They live on replay time: paused, the smoke hangs where it is; at a
    // quarter speed it billows at a quarter speed.
    const SMOKE_MAX = 160
    const smokeMaps = smokeTextures()
    type Puff = {
      sprite: THREE.Sprite; mat: THREE.SpriteMaterial
      life: number; max: number; size: number; vy: number; vx: number; vz: number; spin: number; alpha: number
    }
    const puffs: Puff[] = []
    for (let i = 0; i < SMOKE_MAX; i++) {
      const mat = new THREE.SpriteMaterial({
        map: smokeMaps[i % smokeMaps.length], color: isDark ? 0x9aa0a8 : 0xe6e8ea,
        transparent: true, opacity: 0, depthWrite: false,
      })
      const sprite = new THREE.Sprite(mat)
      sprite.visible = false
      sprite.frustumCulled = false
      sprite.renderOrder = 2
      scene.add(sprite)
      puffs.push({ sprite, mat, life: 0, max: 1, size: 1, vy: 0, vx: 0, vz: 0, spin: 0, alpha: 0 })
    }
    let puffNext = 0
    let frameNow = 0            // animate() stamps this each frame
    const puffPos = new THREE.Vector3()
    // Throttled per wheel so one long lock doesn't burn the whole pool at 60 fps
    const lastPuff: number[][] = laps.map(() => [0, 0, 0, 0])
    const CORNER_IDX: Record<Corner, number> = { LF: 0, RF: 1, LR: 2, RR: 3 }
    // Smoke from a locking or spinning tyre — or, with `spray`, the mist a tyre
    // throws up off a wet track: paler, bigger, thinner and gone sooner
    // `kind`: tyre smoke; spray off a wet track; dust out of gravel, sand or
    // dirt; or the thinner, browner haze thrown off grass
    const puffSmoke = (li: number, w: CarWheel, strength: number, kind: 'smoke' | 'spray' | 'dust' | 'grass' = 'smoke') => {
      const spray = kind === 'spray'
      const slot = CORNER_IDX[w.corner]
      const every = spray ? 70 : kind === 'dust' ? 45 : kind === 'grass' ? 80 : 55
      if (frameNow - lastPuff[li][slot] < every / Math.max(0.25, speedRef.current)) return
      lastPuff[li][slot] = frameNow
      w.mesh.getWorldPosition(puffPos)
      const p = puffs[puffNext]
      puffNext = (puffNext + 1) % SMOKE_MAX
      const jitter = w.radius * 0.6
      p.sprite.position.set(
        puffPos.x + (Math.random() - 0.5) * jitter,
        puffPos.y - w.radius * 0.5,
        puffPos.z + (Math.random() - 0.5) * jitter)
      p.life = 0
      p.max = 0.9 + strength * 1.6 + Math.random() * 0.5          // seconds
      p.size = w.radius * (1.4 + strength * 2.2)
      p.vy = (0.25 + strength * 0.5 + Math.random() * 0.2) * M     // metres a second, upward
      p.vx = (Math.random() - 0.5) * 0.8 * M
      p.vz = (Math.random() - 0.5) * 0.8 * M
      p.spin = (Math.random() - 0.5) * 0.8
      p.mat.rotation = Math.random() * Math.PI * 2
      p.alpha = 0.4 + strength * 0.45
      p.mat.color.setHex(0xe6e8ea)
      if (spray) {
        p.max = 0.5 + strength * 0.6 + Math.random() * 0.3
        p.size = w.radius * (2.4 + strength * 3)
        p.vy = (0.4 + Math.random() * 0.4) * M
        p.alpha = 0.1 + strength * 0.2
        p.mat.color.setHex(0xd4dbe2)
      } else if (kind === 'dust' || kind === 'grass') {
        // Heavier than smoke: it billows out low and wide, rises slowly and hangs
        p.max = 1.4 + strength * 2 + Math.random() * 0.6
        p.size = w.radius * (2.2 + strength * 3.5) * (kind === 'grass' ? 0.8 : 1)
        p.vy = (0.2 + Math.random() * 0.35) * M
        p.vx = (Math.random() - 0.5) * 1.6 * M
        p.vz = (Math.random() - 0.5) * 1.6 * M
        p.alpha = (kind === 'grass' ? 0.2 : 0.38) + strength * 0.3
        p.mat.color.setHex(kind === 'grass' ? 0xa39c72 : 0xc4ad88)
      }
      p.mat.opacity = 0
      p.sprite.scale.setScalar(p.size)
      p.sprite.visible = true
    }

    // ── Sparks ────────────────────────────────────────────────────────────
    // The floor on the road. Each spark is a glowing head and a streak behind it,
    // thrown back and up from under the car, falling, skipping off the tarmac and
    // burning out within half a second. Additive and exempt from the tone
    // mapping, so they glow against a dark car rather than going grey.
    const SPARK_MAX = 500
    const spark = {
      pos: new Float32Array(SPARK_MAX * 3), vel: new Float32Array(SPARK_MAX * 3),
      life: new Float32Array(SPARK_MAX).fill(1), max: new Float32Array(SPARK_MAX).fill(1),
      floor: new Float32Array(SPARK_MAX), next: 0,
    }
    const sparkHeads = new THREE.BufferGeometry()
    const headPos = new Float32Array(SPARK_MAX * 3), headCol = new Float32Array(SPARK_MAX * 3)
    sparkHeads.setAttribute('position', new THREE.BufferAttribute(headPos, 3).setUsage(THREE.DynamicDrawUsage))
    sparkHeads.setAttribute('color', new THREE.BufferAttribute(headCol, 3).setUsage(THREE.DynamicDrawUsage))
    const sparkTrails = new THREE.BufferGeometry()
    const trailPos = new Float32Array(SPARK_MAX * 6), trailCol = new Float32Array(SPARK_MAX * 6)
    sparkTrails.setAttribute('position', new THREE.BufferAttribute(trailPos, 3).setUsage(THREE.DynamicDrawUsage))
    sparkTrails.setAttribute('color', new THREE.BufferAttribute(trailCol, 3).setUsage(THREE.DynamicDrawUsage))
    const glow = {
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexColors: true, toneMapped: false,
    } as const
    const headsMesh = new THREE.Points(sparkHeads, new THREE.PointsMaterial({
      ...glow, map: sparkTexture(), size: 0.22 * M, sizeAttenuation: true,
    }))
    const trailsMesh = new THREE.LineSegments(sparkTrails, new THREE.LineBasicMaterial({ ...glow }))
    for (const m of [headsMesh, trailsMesh]) { m.frustumCulled = false; m.renderOrder = 3; scene.add(m) }
    let sparksLive = false
    const sparkCarry = laps.map(() => 0)          // fractional sparks carried between frames
    // `along` places the source: +1 under the nose, -1 under the tail, 0 between
    const emitSparks = (li: number, car: THREE.Object3D, speedMs: number, along: number, strength: number, dtS: number) => {
      const fwdX = Math.sin(car.rotation.y), fwdZ = Math.cos(car.rotation.y)
      sparkCarry[li] += (40 + 260 * strength) * dtS
      const count = Math.floor(sparkCarry[li])
      sparkCarry[li] -= count
      for (let k = 0; k < count; k++) {
        const i = spark.next
        spark.next = (spark.next + 1) % SPARK_MAX
        const side = (Math.random() - 0.5) * 1.4 * M
        const o = i * 3
        spark.pos[o]     = car.position.x + fwdX * along * 1.7 * M + fwdZ * side
        spark.pos[o + 1] = car.position.y + 0.03 * M
        spark.pos[o + 2] = car.position.z + fwdZ * along * 1.7 * M - fwdX * side
        spark.floor[i] = car.position.y
        // Scraped off a road the car is sliding over: they leave slower than the
        // car, so from the car's point of view they stream out behind it
        const carry = speedMs * (0.35 + Math.random() * 0.45)
        const spread = (Math.random() - 0.5) * 5
        spark.vel[o]     = (fwdX * carry + fwdZ * spread) * M
        spark.vel[o + 1] = (0.8 + Math.random() * 3.2 * (0.5 + strength)) * M
        spark.vel[o + 2] = (fwdZ * carry - fwdX * spread) * M
        spark.life[i] = 0
        spark.max[i] = 0.18 + Math.random() * 0.35
      }
      if (count) sparksLive = true
    }
    const hot = new THREE.Color(1.0, 0.95, 0.75), cool = new THREE.Color(1.0, 0.35, 0.05)
    const stepSparks = (dtS: number) => {
      if (!sparksLive || dtS === 0) return
      let alive = 0
      const g = 9.81 * M
      for (let i = 0; i < SPARK_MAX; i++) {
        const o = i * 3, o2 = i * 6
        if (spark.life[i] >= spark.max[i]) {
          headCol[o] = headCol[o + 1] = headCol[o + 2] = 0
          trailCol.fill(0, o2, o2 + 6)
          continue
        }
        alive++
        spark.life[i] += dtS
        spark.vel[o + 1] -= g * dtS
        spark.pos[o] += spark.vel[o] * dtS
        spark.pos[o + 1] += spark.vel[o + 1] * dtS
        spark.pos[o + 2] += spark.vel[o + 2] * dtS
        // Skip off the tarmac, losing most of the bounce and some of the speed
        if (spark.pos[o + 1] < spark.floor[i] && spark.vel[o + 1] < 0) {
          spark.pos[o + 1] = spark.floor[i]
          spark.vel[o + 1] *= -0.35
          spark.vel[o] *= 0.7; spark.vel[o + 2] *= 0.7
        }
        const k = Math.min(1, spark.life[i] / spark.max[i])
        const fade = 1 - k
        const cr = hot.r + (cool.r - hot.r) * k, cg = hot.g + (cool.g - hot.g) * k, cb = hot.b + (cool.b - hot.b) * k
        headPos[o] = spark.pos[o]; headPos[o + 1] = spark.pos[o + 1]; headPos[o + 2] = spark.pos[o + 2]
        headCol[o] = cr * fade; headCol[o + 1] = cg * fade; headCol[o + 2] = cb * fade
        // The streak is where the spark was a few hundredths of a second ago
        const tail = 0.025
        trailPos[o2] = spark.pos[o]; trailPos[o2 + 1] = spark.pos[o + 1]; trailPos[o2 + 2] = spark.pos[o + 2]
        trailPos[o2 + 3] = spark.pos[o] - spark.vel[o] * tail
        trailPos[o2 + 4] = spark.pos[o + 1] - spark.vel[o + 1] * tail
        trailPos[o2 + 5] = spark.pos[o + 2] - spark.vel[o + 2] * tail
        trailCol[o2] = cr * fade; trailCol[o2 + 1] = cg * fade; trailCol[o2 + 2] = cb * fade
        trailCol[o2 + 3] = cr * fade * 0.2; trailCol[o2 + 4] = cg * fade * 0.1; trailCol[o2 + 5] = 0
      }
      for (const geo of [sparkHeads, sparkTrails]) {
        geo.attributes.position.needsUpdate = true
        geo.attributes.color.needsUpdate = true
      }
      sparksLive = alive > 0
    }

    // ── Stones and clods ──────────────────────────────────────────────────
    // What a tyre throws out of a gravel trap or off the grass: small dark
    // pieces flung up and back, falling, bouncing once and lying still a moment
    // before they go. Round points, lit by nothing, in the colour of the ground.
    const DEBRIS_MAX = 700
    const debris = {
      pos: new Float32Array(DEBRIS_MAX * 3), vel: new Float32Array(DEBRIS_MAX * 3),
      life: new Float32Array(DEBRIS_MAX).fill(1), max: new Float32Array(DEBRIS_MAX).fill(1),
      floor: new Float32Array(DEBRIS_MAX), next: 0,
    }
    const debrisGeo = new THREE.BufferGeometry()
    const debrisPos = new Float32Array(DEBRIS_MAX * 3).fill(-1e7), debrisCol = new Float32Array(DEBRIS_MAX * 3)
    debrisGeo.setAttribute('position', new THREE.BufferAttribute(debrisPos, 3).setUsage(THREE.DynamicDrawUsage))
    debrisGeo.setAttribute('color', new THREE.BufferAttribute(debrisCol, 3).setUsage(THREE.DynamicDrawUsage))
    const pebbleTex = (() => {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 32
      const c2 = cv.getContext('2d')!
      const g = c2.createRadialGradient(13, 12, 2, 16, 16, 15)
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#b8b8b8'); g.addColorStop(1, 'rgba(120,120,120,0)')
      c2.fillStyle = g
      c2.beginPath(); c2.arc(16, 16, 14, 0, Math.PI * 2); c2.fill()
      return own(new THREE.CanvasTexture(cv))
    })()
    const debrisMesh = new THREE.Points(debrisGeo, new THREE.PointsMaterial({
      size: 0.075 * M, sizeAttenuation: true, vertexColors: true, map: pebbleTex, alphaTest: 0.4,
    }))
    debrisMesh.frustumCulled = false
    scene.add(debrisMesh)
    let debrisLive = false
    const debrisCarry = laps.map(() => 0)
    const GRAVEL_COLS = [0x8d877d, 0x6f6a62, 0xa59f93, 0x5a5650].map(c => new THREE.Color(c))
    const GRASS_COLS = [0x4c6a2a, 0x5e4a30, 0x3f5a22, 0x6b5a3a].map(c => new THREE.Color(c))
    const emitDebris = (li: number, car: THREE.Object3D, speedMs: number, kind: 'dust' | 'grass', strength: number, dtS: number) => {
      const fwdX = Math.sin(car.rotation.y), fwdZ = Math.cos(car.rotation.y)
      debrisCarry[li] += (kind === 'dust' ? 90 + 300 * strength : 30 + 90 * strength) * dtS
      const count = Math.floor(debrisCarry[li])
      debrisCarry[li] -= count
      const cols = kind === 'dust' ? GRAVEL_COLS : GRASS_COLS
      for (let k = 0; k < count; k++) {
        const i = debris.next
        debris.next = (debris.next + 1) % DEBRIS_MAX
        const o = i * 3
        // Off the rear tyres, one side or the other
        const side = (Math.random() < 0.5 ? -1 : 1) * (0.7 + Math.random() * 0.2) * M
        const back = -(1.2 + Math.random() * 0.4) * M
        debris.pos[o]     = car.position.x + fwdX * back + fwdZ * side
        debris.pos[o + 1] = car.position.y + 0.08 * M
        debris.pos[o + 2] = car.position.z + fwdZ * back - fwdX * side
        debris.floor[i] = car.position.y + 0.02 * M
        // Left behind by the car: a fraction of its speed, up and out to the side
        const carry = speedMs * (0.15 + Math.random() * 0.4)
        const spread = (Math.random() - 0.5) * 4 + Math.sign(side) * Math.random() * 1.5
        debris.vel[o]     = (fwdX * carry + fwdZ * spread) * M
        debris.vel[o + 1] = (1.2 + Math.random() * 4 * (0.4 + strength)) * M
        debris.vel[o + 2] = (fwdZ * carry - fwdX * spread) * M
        debris.life[i] = 0
        debris.max[i] = 0.6 + Math.random() * 0.8
        const col = cols[Math.floor(Math.random() * cols.length)]
        debrisCol[o] = col.r; debrisCol[o + 1] = col.g; debrisCol[o + 2] = col.b
      }
      if (count) debrisLive = true
    }
    const stepDebris = (dtS: number) => {
      if (!debrisLive || dtS === 0) return
      let alive = 0
      const g = 9.81 * M
      for (let i = 0; i < DEBRIS_MAX; i++) {
        const o = i * 3
        if (debris.life[i] >= debris.max[i]) { debrisPos[o + 1] = -1e7; continue }
        alive++
        debris.life[i] += dtS
        debris.vel[o + 1] -= g * dtS
        debris.pos[o] += debris.vel[o] * dtS
        debris.pos[o + 1] += debris.vel[o + 1] * dtS
        debris.pos[o + 2] += debris.vel[o + 2] * dtS
        if (debris.pos[o + 1] < debris.floor[i]) {
          debris.pos[o + 1] = debris.floor[i]
          // One small bounce, then it rolls to a stop
          debris.vel[o + 1] = Math.abs(debris.vel[o + 1]) > 1 * M ? -debris.vel[o + 1] * 0.2 : 0
          debris.vel[o] *= 0.4; debris.vel[o + 2] *= 0.4
        }
        debrisPos[o] = debris.pos[o]; debrisPos[o + 1] = debris.pos[o + 1]; debrisPos[o + 2] = debris.pos[o + 2]
      }
      debrisGeo.attributes.position.needsUpdate = true
      debrisGeo.attributes.color.needsUpdate = true
      debrisLive = alive > 0
    }

    // All the video walls show one picture, drawn once
    // VIDEO_WALLS_LIVE off: the walls stand with their screens dark and nothing
    // is drawn for them — to see whether the second view is what costs frames
    const wallRT = VIDEO_WALLS_LIVE && videoScreens.length ? new THREE.WebGLRenderTarget(640, 360, { type: THREE.HalfFloatType }) : null
    const wallCam = new THREE.PerspectiveCamera(30, 16 / 9, camera.near, camera.far)
    const wallFrustum = new THREE.Frustum(), wallMat4 = new THREE.Matrix4(), wallPos = new THREE.Vector3()
    const wallLook = new THREE.Vector3()
    let wallTvIdx = -1, wallTvSwitch = 0, wallTvInterval = 6000, wallFov = 30
    let boardPaintedAt = 0
    if (wallRT) {
      // Lit by nothing: it is a picture that gives off its own light
      const wallMat = new THREE.MeshBasicMaterial({ map: wallRT.texture })
      for (const screen of videoScreens) {
        ;(screen.material as THREE.Material).dispose()
        screen.material = wallMat
      }
    }

    // From the track camera a car is a few pixels: a dot in its lap colour marks
    // each one, drawn over everything and only in that view
    const markerTex = (() => {
      const cv = document.createElement('canvas')
      cv.width = cv.height = 64
      const c2 = cv.getContext('2d')!
      c2.fillStyle = 'rgba(0,0,0,0.55)'; c2.beginPath(); c2.arc(32, 32, 30, 0, Math.PI * 2); c2.fill()
      c2.fillStyle = '#ffffff'; c2.beginPath(); c2.arc(32, 32, 25, 0, Math.PI * 2); c2.fill()
      return own(new THREE.CanvasTexture(cv))
    })()
    const carMarkers = laps.map(lap => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: markerTex, color: new THREE.Color(getLapColor(lap.colorIndex)), depthTest: false, depthWrite: false,
        transparent: true, toneMapped: false,
      }))
      sprite.renderOrder = 20
      sprite.visible = false
      scene.add(sprite)
      return sprite
    })
    // The fog and the far plane as the weather left them, while the track
    // camera stretches both to see the whole circuit
    let fogBeforeTrack: { near: number; far: number } | null = null
    const FAR_PLANE = camera.far, NEAR_PLANE = camera.near

    // Computed lazily: Yaw arrives with the extras, after the scene is built.
    // undefined = not tried yet, null = no usable data.
    const yawOffsets: (number | null | undefined)[] = laps.map(() => undefined)

    // Car placeholder groups. They carry the car's position until the model is
    // in, but stay hidden: with the models cached that is a frame or two, and a
    // grey box flashing up on every switch of session looked broken. Only a
    // model that takes a long time — the first load, or a failed one — shows it.
    const carGroups: THREE.Group[] = laps.map(() => {
      const g = buildPlaceholderCar(CAR_WIDTH_M * M / 1.4)
      g.visible = false
      g.userData.placeholder = true
      scene.add(g)
      return g
    })
    const placeholderTimer = window.setTimeout(() => {
      for (const g of carGroups) if (g.userData.placeholder) g.visible = true
    }, 1200)
    // A soft patch under each car. The scene has no shadow casting — it would
    // cost far more than it is worth here — but without anything beneath it a
    // car reads as hovering however carefully it is placed.
    const shadowGeo = new THREE.CircleGeometry(1, 20)
    shadowGeo.rotateX(-Math.PI / 2)
    shadowGeo.scale(CAR_WIDTH_M * 0.62 * M, 1, CAR_WIDTH_M * 1.35 * M)
    const shadows: THREE.Mesh[] = laps.map((_, li) => {
      const m = new THREE.Mesh(shadowGeo, new THREE.MeshBasicMaterial({
        // Lighter now the sun casts real shadows: this is only the contact
        // darkening right under the floor, which a shadow map is too coarse for
        color: 0x000000, transparent: true, opacity: isDark ? 0.22 : 0.16, depthWrite: false,
        // The patch lies all but flat on the tarmac, and a centimetre of
        // clearance is not enough to separate two coplanar surfaces — the same
        // reason the painted markings needed this
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
      }))
      m.renderOrder = 1
      // A formula car is longer and narrower than the GT car the patch is sized for
      if (modelFor(laps[li].lapKey).openWheel) m.scale.set(0.8, 1, 1.3)
      scene.add(m)
      return m
    })
    carMeshesRef.current = carGroups as unknown as THREE.Mesh[]

    // Load the models and replace placeholders per lap. Laps of the same car
    // share one loaded model and one preparation pass — the wheels are re-homed
    // on the shared geometry, so it must happen exactly once per model.
    let loadCancelled = false
    carWheelsRef.current = []
    carLightsRef.current = []

    const byModel = new Map<string, { spec: CarModelSpec; lapIdx: number[] }>()
    laps.forEach((lap, i) => {
      const spec = modelFor(lap.lapKey)
      const entry = byModel.get(spec.url)
      if (entry) entry.lapIdx.push(i)
      else byModel.set(spec.url, { spec, lapIdx: [i] })
    })

    // Headlight beams in the air, shared by every car: a flattened cone laid
    // forwards from each lamp. Drawn so it has no edges — where the surface is
    // seen side-on, at the cone's silhouette, it goes clear, and along its length
    // it fades out — so it reads as light in the air rather than a white wedge.
    // Kept above the road rather than dipped into it, where it cut a hard line.
    // The light on the tarmac is the spotlight's, not this.
    const BEAM_L = 13 * M
    const beamGeo = new THREE.ConeGeometry(1.7 * M, BEAM_L, 32, 8, true)
    beamGeo.rotateX(-Math.PI / 2)
    beamGeo.translate(0, 0, BEAM_L / 2)
    beamGeo.scale(1, 0.32, 1)
    beamGeo.computeVertexNormals()
    const beamMat = new THREE.ShaderMaterial({
      uniforms: { uLen: { value: BEAM_L }, uColor: { value: new THREE.Color(0xfff0d8) }, uOpacity: { value: 0.16 } },
      vertexShader: `
        uniform float uLen;
        varying vec3 vNormal; varying vec3 vView; varying float vAlong;
        void main() {
          vAlong = clamp(position.z / uLen, 0.0, 1.0);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = -mv.xyz;
          vNormal = normalMatrix * normal;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uOpacity;
        varying vec3 vNormal; varying vec3 vView; varying float vAlong;
        void main() {
          float facing = abs(dot(normalize(vNormal), normalize(vView)));
          float edge = facing * facing;
          float along = pow(1.0 - vAlong, 1.8) * smoothstep(0.0, 0.08, vAlong);
          gl_FragColor = vec4(uColor, uOpacity * edge * along);
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, toneMapped: false,
    })

    const tyreShadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
    const tyreShadowMat = new THREE.MeshBasicMaterial({
      map: groundShadeTexture(), color: 0x000000, transparent: true, opacity: 0.95, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -10,
    })

    // The scene is on screen and drawn every frame
    let running = false
    const arrivals: Promise<void>[] = []
    for (const { spec, lapIdx } of byModel.values()) {
      const { url: modelUrl, parts: modelParts, openWheel } = spec
      arrivals.push(loadCarModel(modelUrl)
        .then((baseModel: THREE.Group) => {
          if (loadCancelled) return
          // Parts that are never seen: motion-blur rim copies inside the real
          // rims, and a full interior behind glass the lap colour makes opaque
          if (modelParts) baseModel.traverse(c => { if (modelParts.hide.test(c.name)) c.visible = false })
          // Rotation first, then fit: fitToWorldUnits centres the model on its
          // bounding box, and three applies position outside the rotation. Centring
          // before rotating left the F1 sitting 0.18 units off its own axis — beside
          // its racing line, and every zone measured from the box was off with it.
          // Every model is built nose at +Z, so none needs a turn now.
          fitToWorldUnits(baseModel, spec.width == null ? null : spec.width * M, M)
          // Split the wheels off before cloning — clones share geometry, so the
          // re-homing must happen exactly once
          prepareWheels(baseModel, modelParts)
          // Measured after the rotation correction, so the box is already in the
          // car frame the lights are placed in (nose at +Z)
          const carBox = new THREE.Box3().setFromObject(baseModel)
          const darkParts = shadeDarkParts(baseModel, carBox, modelParts)
          // A model with its own tail lamps uses them; otherwise the closed-wheel
          // car gets a band carved out of the bodywork, and the formula car — which
          // has no such panel — keeps the built lamp.
          const tailGeo = modelParts || openWheel ? null
            : buildTailLightBand(baseModel, carBox, darkParts)
          // Raycast the lamp seats once — same for every lap's copy of the car
          const lampSpots = modelParts ? [] : computeLampSpots(baseModel, carBox, openWheel)
          // Where the lamps are, in the car's frame, for the blue hour's glows
          // and headlight beams: the named lamp parts where the model has them,
          // otherwise the seats found on the bodywork
          // Averaged from the lamps' own vertices, not their boxes — one lens
          // part often spans both sides of the car, and its box centre sits on
          // the bonnet between them — in three groups: left, middle and right.
          // A formula car's rain light is in the middle, with light strips out
          // on the wing endplates; halved into two sides, each glow landed in
          // the air between them.
          const middle = carBox.getSize(new THREE.Vector3()).x * 0.12
          const grouped = (visit: (take: (p: THREE.Vector3) => void) => void) => {
            const sum = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], count = [0, 0, 0]
            visit(p => {
              const sd = p.x < -middle ? 0 : p.x > middle ? 2 : 1
              sum[sd].add(p); count[sd]++
            })
            const most = Math.max(...count)
            // A group with only a sliver of the lamp's vertices is the edge of a
            // lens that belongs to its neighbour
            return [0, 1, 2].filter(sd => most > 0 && count[sd] > most * 0.15).map(sd => sum[sd].multiplyScalar(1 / count[sd]))
          }
          baseModel.updateMatrixWorld(true)
          // Every vertex of the meshes a pattern names — or, on a model that names
          // nothing, of the lens vertices shadeDarkParts marked with HEAD_TINT
          const vertices = (pick: (m: THREE.Mesh) => boolean, tinted = false) => (take: (p: THREE.Vector3) => void) => {
            const v = new THREE.Vector3()
            baseModel.traverse(c => {
              const m = c as THREE.Mesh
              if (!m.isMesh || m.userData.isWheel || !pick(m)) return
              const pos = m.geometry.attributes.position as THREE.BufferAttribute
              const col = m.geometry.attributes.color as THREE.BufferAttribute | undefined
              if (tinted && !col) return
              const step = tinted ? 1 : Math.max(1, Math.floor(pos.count / 400))
              for (let k = 0; k < pos.count; k += step) {
                if (tinted && col!.getX(k) < HEAD_TINT * 0.9) continue
                take(v.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld).clone())
              }
            })
          }
          let headAt = modelParts
            ? grouped(vertices(m => modelParts.head.test(m.name)))
            : grouped(vertices(() => true, true))
          // A closed car whose lenses were not found still has headlights: at the
          // front corners, where a GT car's sit, well back from the splitter. A
          // model that names its parts says so itself: a sprint car has none.
          if (!modelParts && !openWheel && headAt.length < 2) {
            const sz = carBox.getSize(new THREE.Vector3())
            headAt = [-1, 1].map(sx => new THREE.Vector3(sx * sz.x * 0.34, carBox.min.y + sz.y * 0.5, carBox.max.z - sz.z * 0.1))
          }
          // Tail lamps: the named parts, the band carved into the bodywork, or
          // the seats found on the panel — in that order
          const tailAt = modelParts
            ? grouped(vertices(m => modelParts.lamp.test(m.name)))
            : tailGeo
              ? grouped(take => {
                  const p = tailGeo.attributes.position as THREE.BufferAttribute
                  for (let k = 0; k < p.count; k++) take(new THREE.Vector3().fromBufferAttribute(p, k))
                })
              : lampSpots.filter(sp => !sp.front).map(sp => sp.pos.clone())

          const built: { i: number; group: THREE.Group }[] = []
          for (const i of lapIdx) {
            const innerModel = baseModel.clone(true)
            applyLapColor(innerModel, getLapColor(laps[i].colorIndex), modelParts)
            carWheelsRef.current[i] = collectWheels(innerModel)
            // Outer group receives yaw from animation loop; inner model keeps the 180° correction
            const outerGroup = new THREE.Group()
            outerGroup.rotation.order = 'YXZ'   // yaw, then pitch — see buildPlaceholderCar
            outerGroup.add(innerModel)
            // Contact shadows under each tyre, dark and tight — the shade of the
            // tyre's own footprint, which neither the sun's shadow (thrown off
            // to one side) nor the soft patch under the body gives an open wheel
            {
              outerGroup.updateMatrixWorld(true)
              const seen = new Set<Corner>()
              for (const w of carWheelsRef.current[i]) {
                if (!w.tyre || seen.has(w.corner)) continue
                seen.add(w.corner)
                const at = w.pivot.getWorldPosition(new THREE.Vector3())
                const patch = new THREE.Mesh(tyreShadowGeo, tyreShadowMat)
                // On the road, which is above the car's own ground: the car sits
                // 12 mm into the tarmac (see its placement), and a patch 6 mm up
                // from the car was under the surface, where nothing of it showed
                patch.position.set(at.x, 0.018 * M, at.z)
                patch.scale.set((openWheel ? 0.55 : 0.42) * M, 1, w.radius * 1.5)
                patch.renderOrder = 1
                outerGroup.add(patch)
              }
            }
            // A model with real tail lamps drives them directly — applyLapColor has
            // just overwritten their materials, so this has to come after it
            carLightsRef.current[i] = modelParts
              ? attachNamedBrakeLights(innerModel, modelParts.lamp)
              : addCarLights(outerGroup, lampSpots, carBox, openWheel, tailGeo)
            if (blueHour) {
              // Headlights on: the lenses lit, a glow on each, and a beam on
              // the road ahead. Tail lamps glow too, brighter when braking.
              if (modelParts) innerModel.traverse(c => {
                const m = c as THREE.Mesh
                if (m.isMesh && modelParts.head.test(m.name))
                  m.material = new THREE.MeshBasicMaterial({ color: 0xfff2dc, toneMapped: false })
              })
              const glow = (at: THREE.Vector3, colour: number, size: number, opacity: number) => {
                const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
                  map: glowTexture(), color: colour, transparent: true, opacity,
                  depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
                }))
                sprite.position.copy(at)
                sprite.scale.setScalar(size)
                outerGroup.add(sprite)
                return sprite
              }
              for (const p of headAt) {
                // Small, and just behind the lens: the body then hides the one
                // on the far side, where a big glow floated out past the car
                glow(p.clone().setZ(p.z - 0.04 * M), 0xfff0d8, 0.5 * M, 0.95)
              }
              for (const p of headAt) {
                const cone = new THREE.Mesh(beamGeo, beamMat)
                cone.position.copy(p)
                cone.renderOrder = 1
                outerGroup.add(cone)
              }
              const tails = tailAt.map(p => glow(p.clone().setZ(p.z - 0.05 * M), 0xff2a1a, 0.6 * M, 0.45))
              if (carLightsRef.current[i]) carLightsRef.current[i].tailGlows = tails
              if (headAt.length) {
                // What lights the road: strong, wide, soft at its edge, aimed down
                // the track so the pool of light lands ahead of the car
                const beam = new THREE.SpotLight(0xfff0dc, 14, 55 * M, 0.48, 0.7, 0)
                const mid = headAt.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / headAt.length)
                beam.position.copy(mid)
                beam.target.position.set(0, carBox.min.y, carBox.max.z + 18 * M)
                outerGroup.add(beam, beam.target)
              }
            }
            built.push({ i, group: outerGroup })
          }
          // In place once its shaders are built. Compiled on the first frame that
          // drew it, the car's paint and glass held the replay up for a moment
          // just as it appeared; compiled ahead, off the frame, it arrives whole.
          const swap = () => {
            if (loadCancelled) return
            for (const { i, group } of built) {
              group.position.copy(carGroups[i].position)
              group.rotation.copy(carGroups[i].rotation)
              scene.remove(carGroups[i])
              scene.add(group)
              carGroups[i] = group
              // The soft patch takes the car's own footprint: it is cut for one
              // 2.1 m wide and 4.7 m long
              const foot = carBox.getSize(new THREE.Vector3())
              shadows[i].scale.set(foot.x / (2.1 * M), 1, foot.z / (4.7 * M))
            }
            // The cars can bring lights of their own — the headlight beams at
            // the blue hour — and a change in the number of lights makes every
            // shader in the scene out of date. Left alone, each was rebuilt the
            // first time its object came into view: a stretch of wood, a stand,
            // the pit building, one after another, each stopping the replay for
            // a tenth of a second on the way round. Rebuilt now, in the
            // background, for the whole scene at once.
            if (running) compiled(renderer, scene, camera)
          }
          // Before the first frame the cars simply belong to the scene, and
          // their shaders and lamps are built with everything else
          if (!running) { swap(); return }
          const staging = new THREE.Group()
          for (const { group } of built) staging.add(group)
          compiled(renderer, staging, camera, scene).then(swap)
        })
        .catch(() => { /* model failed to load — keep placeholder */ }))
    }


    // Always start from the beginning when a new scene is built (new file loaded)
    const tInit = pLap.timestamps[0]
    const initIdx = bsearchNearest(pLap.timestamps, tInit)
    const initPos = toWorld(pLap.lat[initIdx], pLap.lon[initIdx], pLap.alt[initIdx], tf)
    // Estimate forward direction at init
    const initNext = bsearchNearest(pLap.timestamps, tInit + 0.5)
    const initFwd = initNext > initIdx
      ? toWorld(pLap.lat[initNext], pLap.lon[initNext], pLap.alt[initNext], tf).sub(initPos).normalize()
      : new THREE.Vector3(0, 0, 1)
    cameraPosRef.current.copy(initPos)
      .addScaledVector(initFwd, -8)
      .setY(initPos.y + 3)
    cameraTargetRef.current.copy(initPos).addScaledVector(initFwd, 7).setY(initPos.y + 0.8)
    camera.position.copy(cameraPosRef.current)
    camera.lookAt(cameraTargetRef.current)
    // Whatever already asked for a position keeps it. This effect rebuilds the
    // scene whenever the laps change, and selecting an event's lap does exactly
    // that — so setting the playhead to the lap start here threw away the moment
    // the click had just asked for, and playback ran from the line instead.
    // `crosshairRef` holds what the effect above settled on, request included.
    const tLast = pLap.timestamps[pLap.timestamps.length - 1]
    const asked = crosshairRef.current
    currentTimeRef.current =
      asked != null && asked >= tInit && asked <= tLast ? asked : tInit

    // Resize
    const ro = new ResizeObserver(entries => {
      const { width: nw, height: nh } = entries[0].contentRect
      if (!nw || !nh) return
      renderer.setSize(nw, nh)
      camera.aspect = nw / nh
      camera.updateProjectionMatrix()
    })
    ro.observe(mount)

    // Rolling telemetry buffers — one per lap, reset with each scene

    // TV cam positions are placed with the woodland — see TV cameras above
    let tvCamIndex = 0
    let tvCamLastSwitch = -Infinity  // trigger immediate pick on first frame
    let tvCamInterval = 7000         // ms; randomised on each switch
    let tvFovCurrent = 38

    // What the layout's cards leave free, as the middle of the view. Set again
    // only when the cards or the window changed.
    let insetKey = ''
    const applyInsets = () => {
      const i = insetsRef.current
      const { clientWidth: cw, clientHeight: ch } = mount
      const key = i ? `${cw},${ch},${i.top},${i.right},${i.bottom},${i.left}` : ''
      if (key === insetKey) return
      insetKey = key
      if (!i || !cw || !ch) camera.clearViewOffset()
      else camera.setViewOffset(cw, ch, (i.right - i.left) / 2, (i.bottom - i.top) / 2, cw, ch)
    }

    // Animation loop
    let lastMs: number | null = null
    let frame = 0
    // Smoothed heading the chase camera looks from — see the camera block below
    let camYaw = 0, camYawInit = false
    // …and its height, which needs damping of its own: the car now sits on the
    // road surface, and that height is looked up per frame, so it steps a little
    // wherever the lookup crosses from one stretch of road to the next. The old
    // position smoothing used to hide that; taking it out to fix the distance
    // left the camera hopping vertically.
    let camY = 0, camYInit = false
    // The camera's up: straight up, or the car's own up for the halo cam
    const haloUp = new THREE.Vector3(0, 1, 0)
    // Where the car was last frame, so a jump can be told from driving
    let camLastX = 0, camLastZ = 0
    const tMin = pLap.timestamps[0]
    // The first lap's length, as the slider has it. A layout of its own runs on
    // until the slowest lap is home, or that car would never reach the line.
    const tMax = insetsRef.current
      ? Math.max(...laps.map(l => tMin + l.timestamps[l.timestamps.length - 1] - l.timestamps[0]))
      : pLap.timestamps[pLap.timestamps.length - 1]

    // No resolution that follows the frame rate: judged on an average, a single
    // long frame could pull it down, and every change of it reallocates the
    // frame buffers — a hitch of its own, the very thing it was meant to prevent.
    //
    // Every material the scene can show, compiled before it is needed. Three
    // compiles a shader the first time something using it is drawn, and on
    // Windows that takes long enough to feel: the first puff of smoke, the first
    // stones out of a gravel trap, the full trees of a stretch of wood coming
    // into range each stopped the replay for a moment. The compile takes in
    // hidden objects too, and finishes in the background.
    // See `begin` below, which does that and then starts the animation.
    //
    // Every stretch of wood drawn once, both levels of detail and their shadows,
    // into a corner of the picture, under the loading sign. The first time a stretch came into range its
    // full trees went to the graphics card, and on Windows that held the frame
    // for a tenth of a second — at racing speed one stretch after another, the
    // replay hitching all the way down a wooded straight. Done here, it is part
    // of loading instead.
    const warmUp = () => {
      const shown: THREE.Object3D[] = [], culled: THREE.Object3D[] = []
      for (const b of treeLods) for (const o of [...b.near, ...b.far]) {
        if (!o.visible) { o.visible = true; shown.push(o) }
        if (o.frustumCulled) { o.frustumCulled = false; culled.push(o) }
      }
      sun.castShadow = true
      // Onto the canvas itself: a separate picture has no tone mapping, and
      // three builds every shader a second time for that
      const size = renderer.getSize(new THREE.Vector2())
      renderer.setViewport(0, 0, 64, 64)
      renderer.render(scene, camera)
      renderer.setViewport(0, 0, size.x, size.y)
      for (const o of shown) o.visible = false
      for (const o of culled) o.frustumCulled = true
    }
    const begin = async () => {
      // The cars come first if they can: their lamps count among the lights,
      // and every shader is built for a number of lights. Not for ever, though.
      await Promise.race([Promise.all(arrivals), new Promise(r => setTimeout(r, 1500))])
      if (loadCancelled) return
      running = true
      // The video walls' picture is such a separate one, so it has its own. Both
      // at once: the driver builds them side by side.
      let walls: Promise<void> | null = null
      if (wallRT) {
        renderer.setRenderTarget(wallRT)
        walls = compiled(renderer, scene, camera)
        renderer.setRenderTarget(null)
      }
      await Promise.all([walls, compiled(renderer, scene, camera)])
      if (loadCancelled) return
      warmUp()
      // What the scene before this one held, now that the shaders both use are
      // in use here
      for (const drop of retiredRef.current.splice(0)) drop()
      rafRef.current = requestAnimationFrame(animate)
      setSceneReady(true)
    }
    // Paused with nothing moving, the picture only changes with the wind in the
    // trees: drawn at a quarter of the rate then. Anything that moves the view or
    // the replay brings it straight back to every frame.
    let stillFrames = 0
    const lastEye = new THREE.Vector3(), lastLook = new THREE.Vector3()
    let lastT = NaN

    // ── Frame diagnostics (P) ────────────────────────────────────────────
    // The gap between frames over the last two seconds, and where the CPU's
    // share of each frame went: moving the cars and the HUD, the camera and the
    // effects, and handing the scene to the GPU. The GPU's own work shows only
    // as the gap growing while the three stay small.
    const stats = { gaps: new Float32Array(120), at: 0, cars: 0, rest: 0, draw: 0, frames: 0, calls: 0, tris: 0, shownAt: 0 }
    let tFrameStart = 0
    let lastRenders = renderCountRef.current
    // The worst frame of the last two seconds, taken apart: its gap, the CPU
    // parts of the frame that followed it, the time before that frame began
    // that was not ours (browser, driver, garbage collection), what happened in
    // it, and whether memory was freed on the way
    const EV_TREES = 1, EV_WALL = 2, EV_BOARD = 4
    let frameEvents = 0
    let prevCpuEnd = 0, prevHeap = 0
    const blankFrame = { gap: 0, cars: 0, rest: 0, draw: 0, outside: 0, events: 0, gc: 0, at: 0, late: 0, betweenGc: 0, glName: '', glMs: 0, taskMs: 0, taskName: '', renders: 0, extras: 0 }
    let worstFrame = { ...blankFrame }, prevFrame = { ...blankFrame }
    // The slowest single call to the graphics card in each frame, by name: a
    // texture upload, a shader link, a buffer upload or a draw. Installed the
    // first time the diagnostics are shown, since timing every call costs a
    // little; after that it only measures while they are on.
    const gpuWatch = gpuWatchRef.current
    const wrapGl = () => {
      gpuWatch.wrapped = true
      const gl = renderer.getContext() as unknown as Record<string, unknown>
      const proto = Object.getPrototypeOf(gl)
      for (const name of Object.getOwnPropertyNames(proto)) {
        let fn: unknown
        try { fn = gl[name] } catch { continue }
        if (typeof fn !== 'function' || name === 'constructor') continue
        const orig = fn as (...a: unknown[]) => unknown
        gl[name] = function (...args: unknown[]) {
          if (!statsOnRef.current) return orig.apply(gl, args)
          const t0 = performance.now()
          const r = orig.apply(gl, args)
          const d = performance.now() - t0
          if (d > gpuWatch.ms) { gpuWatch.name = name; gpuWatch.ms = d }
          return r
        }
      }
    }
    const heapMb = () => ((performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6
    const paintStats = (now: number) => {
      const el = statsRef.current
      stats.shownAt = now
      if (!el) return
      const g = Array.from(stats.gaps).filter(v => v > 0)
      const avg = g.length ? g.reduce((a, b) => a + b, 0) / g.length : 0
      const worst = g.length ? Math.max(...g) : 0
      const hitches = g.filter(v => v > 33).length
      const per = (v: number) => (stats.frames ? v / stats.frames : 0).toFixed(1)
      const order = Array.from({ length: stats.gaps.length }, (_, k) => stats.gaps[(stats.at + k) % stats.gaps.length])
      const path = order.map((v, k) => `${k === 0 ? 'M' : 'L'}${k},${(40 - Math.min(40, v * 0.8)).toFixed(1)}`).join('')
      el.innerHTML =
        `<div><b>${avg ? (1000 / avg).toFixed(0) : '–'} fps</b> · Ø ${avg.toFixed(1)} ms · max ${worst.toFixed(0)} ms · Hänger ${hitches}</div>` +
        `<div>React-Renders ${renderCountRef.current - lastRenders} pro 0,5 s${loadingExtrasRef.current ? ' · lädt noch Kanäle' : ''}</div>` +
        `<div>CPU Autos/HUD ${per(stats.cars)} · Kamera/Effekte ${per(stats.rest)} · Zeichnen ${per(stats.draw)} ms</div>` +
        `<div>${stats.calls} Draw Calls · ${(stats.tris / 1000).toFixed(0)}k Dreiecke · Auflösung ${renderer.getPixelRatio().toFixed(2)}× · Schatten ${sun.shadow.mapSize.x}</div>` +
        `<div style="color:#fbbf24">Hänger ${worstFrame.gap.toFixed(0)} ms — Wartezeit zwischen den Frames ${worstFrame.outside.toFixed(0)} (verspätet ${worstFrame.late.toFixed(0)})${worstFrame.taskMs ? ` · lange Aufgabe ${worstFrame.taskMs.toFixed(0)} ms (${worstFrame.taskName})` : ''}${worstFrame.extras ? ' · lädt Kanäle' : ''} · Frame davor: Autos ${worstFrame.cars.toFixed(1)} · Effekte ${worstFrame.rest.toFixed(1)} · Zeichnen ${worstFrame.draw.toFixed(1)} ms` +
        `${worstFrame.events & EV_TREES ? ' · Bäume umgeschaltet' : ''}${worstFrame.events & EV_WALL ? ' · Videowand' : ''}${worstFrame.events & EV_BOARD ? ' · Turm' : ''}` +
        `${worstFrame.glMs > 2 ? ` · langsamster GPU-Befehl: ${worstFrame.glName} ${worstFrame.glMs.toFixed(0)} ms` : ''}${worstFrame.gc + worstFrame.betweenGc ? ` · GC −${(worstFrame.gc + worstFrame.betweenGc).toFixed(0)} MB` : ''}</div>` +
        `<svg width="120" height="40" style="display:block;margin-top:3px;background:rgba(0,0,0,0.35)">` +
        `<line x1="0" x2="120" y1="${40 - 16.7 * 0.8}" y2="${40 - 16.7 * 0.8}" stroke="#3fd0c9" stroke-opacity="0.5"/>` +
        `<line x1="0" x2="120" y1="${40 - 33 * 0.8}" y2="${40 - 33 * 0.8}" stroke="#f43f5e" stroke-opacity="0.5"/>` +
        `<path d="${path}" fill="none" stroke="#fff" stroke-width="1"/></svg>`
      lastRenders = renderCountRef.current
      stats.cars = stats.rest = stats.draw = 0
      stats.frames = 0
    }

    const animate = (now: number) => {
      frameNow = now      // puffSmoke() runs outside this closure and needs the clock
      rafRef.current = requestAnimationFrame(animate)
      const frameMs = lastMs != null ? now - lastMs : 16
      tFrameStart = performance.now()
      if (statsOnRef.current && !gpuWatch.wrapped) wrapGl()
      const dt = lastMs != null ? Math.min((now - lastMs) / 1000, 0.05) : 0
      lastMs = now
      frame++

      // Advance or sync time
      if (playingRef.current) {
        currentTimeRef.current += dt * speedRef.current
        if (currentTimeRef.current >= tMax) currentTimeRef.current = tMin
      } else {
        const ct = crosshairRef.current
        if (ct != null) currentTimeRef.current = ct
      }

      const t = currentTimeRef.current
      movePlayhead(t)
      applyInsets()

      // Update car positions + orientation + HUD DOM (direct writes — no React state)
      // Each lap has its own absolute timestamp base — shift so all laps progress
      // from their own start simultaneously (handles cross-lap and cross-session replay)
      const lapT0 = pLap.timestamps[0]
      const idx0 = bsearchFloor(pLap.timestamps, t)
      const elapsed0 = pLap.timestamps[idx0] - lapT0

      laps.forEach((lap, li) => {
        const group = carGroups[li]
        if (!group || !lap.timestamps.length) return
        const lapT = t + (lap.timestamps[0] - lapT0)
        // Floor search → idx is always the sample BEFORE lapT, so frac is always in [0,1)
        const idx = bsearchFloor(lap.timestamps, lapT)

        // Linear interpolation between idx and idx+1 — fully smooth at any playback speed
        const nIdx1 = Math.min(idx + 1, lap.lat.length - 1)
        let lat: number, lon: number, alt: number
        const t0 = lap.timestamps[idx], t1 = lap.timestamps[nIdx1]
        const frac = nIdx1 > idx && t1 > t0 ? (lapT - t0) / (t1 - t0) : 0
        if (nIdx1 > idx) {
          lat = lap.lat[idx] + (lap.lat[nIdx1] - lap.lat[idx]) * frac
          lon = lap.lon[idx] + (lap.lon[nIdx1] - lap.lon[idx]) * frac
          alt = lap.alt[idx] + (lap.alt[nIdx1] - lap.alt[idx]) * frac
        } else {
          lat = lap.lat[idx]; lon = lap.lon[idx]; alt = lap.alt[idx]
        }
        const pos = toWorld(lat, lon, alt, tf)
        group.position.copy(pos)
        // Sit on the road, not on the car's own recorded altitude. The 0.8 m
        // this used to add was a nudge to keep the car clear of the ribbon, and
        // at twice life size it passed unnoticed; life size it is most of a
        // wheel's diameter and the car visibly hovers. The road takes its height
        // from the reference lap, so the two only agree where the car happens to
        // be on that line — everywhere else it floated or sank.
        // A touch into the road rather than above it: a real tyre is squashed flat
        // where it meets the tarmac, and a perfect circle resting on one line of
        // it reads as hovering
        group.position.y = roadYAt(pos) - 0.012 * M
        // Attitude: measured Yaw/Pitch/Roll where the session logged them, so the
        // car shows what it actually did — oversteer, kerb strikes, dive under
        // braking. Falls back to deriving heading and gradient from the path.
        if (yawOffsets[li] === undefined && lap.yaw.length) yawOffsets[li] = calibrateYaw(lap, tf)
        const yawOff = yawOffsets[li]
        // Attitude is interpolated between samples, like the position above.
        // Taking it from the nearest sample was invisible at full speed and
        // showed as a twitch at a quarter speed, where each 60 Hz step is drawn
        // for four frames.
        const lerpAt = (arr: Float32Array | number[], wrap = false) => {
          const a = arr[idx]
          if (nIdx1 === idx || nIdx1 >= arr.length) return a
          let d = arr[nIdx1] - a
          if (wrap) { while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI }
          return a + d * frac
        }
        if (yawOff != null && lap.yaw.length > idx) {
          group.rotation.y = lerpAt(lap.yaw, true) + yawOff
        } else {
          // Used only while the yaw channel is missing or still loading. The old
          // threshold was 0.001 in world units — a couple of centimetres — so at
          // low speed the heading came out of GPS noise and the car could snap
          // round a full turn between frames. A metre of travel is the shortest
          // baseline that actually points anywhere, and the heading is eased in
          // rather than set, so a bad sample cannot spin the car on its own.
          const dIdx = Math.min(idx + 5, lap.lat.length - 1)
          if (dIdx > idx) {
            const nPos = toWorld(lap.lat[dIdx], lap.lon[dIdx], lap.alt[dIdx], tf)
            const dir = nPos.clone().sub(pos)
            if (Math.hypot(dir.x, dir.z) > 1 * M) {
              const want = Math.atan2(dir.x, dir.z)
              let d = want - group.rotation.y
              while (d > Math.PI) d -= 2 * Math.PI
              while (d < -Math.PI) d += 2 * Math.PI
              group.rotation.y += d * (1 - Math.pow(0.7, dt * 60))
            }
          }
        }
        if (lap.pitch.length > idx) {
          // Pitch is nose-down positive (correlates -0.99 with the uphill
          // gradient), and so is rotation.x — no sign flip needed
          group.rotation.x = lerpAt(lap.pitch)
        } else {
          // No attitude channel: read the gradient off the path instead. Longer
          // baseline than the heading because raw GPS altitude is noisy.
          const pIdx = Math.min(idx + 20, lap.lat.length - 1)
          const qIdx = Math.max(idx - 20, 0)
          if (pIdx > qIdx) {
            const aPos = toWorld(lap.lat[qIdx], lap.lon[qIdx], lap.alt[qIdx], tf)
            const bPos = toWorld(lap.lat[pIdx], lap.lon[pIdx], lap.alt[pIdx], tf)
            const run = Math.hypot(bPos.x - aPos.x, bPos.z - aPos.z)
            if (run > 0.05) {
              const target = -Math.atan2(bPos.y - aPos.y, run)
              group.rotation.x += (target - group.rotation.x) * (1 - Math.pow(0.75, dt * 60))
            }
          }
        }
        // Roll is the car's attitude in the world, so it is dominated by track
        // banking rather than body roll — on the Karussell it reaches 14 deg,
        // far past any suspension travel, and there the car leans *into* the
        // corner. Measured over the steepest points of a Nordschleife lap, a
        // left-hander always gives a negative Roll, i.e. negative = left side
        // down. rotation.z positive lifts the left side (+x), so it goes in
        // as-is: negative Roll then drops the left side to match.
        if (lap.roll.length > idx) group.rotation.z = lerpAt(lap.roll)

        // Set after the car's orientation so it can copy it whole.
        //
        // It used to be kept flat, on the reasoning that pitch and roll belong
        // to the car rather than to the ground. That is backwards for roll:
        // iRacing's Roll is dominated by the banking of the track, which is why
        // a left-hander always reads negative. So a flat patch on a banked
        // corner cuts through the tarmac — the disc is nearly three metres long
        // and the road falls further than that across it. Copying the car's
        // attitude lays the patch parallel to the road instead.
        const shadow = shadows[li]
        if (shadow) {
          // 6 mm above the road — the car itself sits 12 mm into it
          shadow.position.set(group.position.x, group.position.y + 0.018 * M, group.position.z)
          shadow.rotation.copy(group.rotation)
        }

        // Wheels: each one rolls at its own measured speed, so a locked wheel
        // actually stops and a spinning one races ahead. True wheel speed
        // (v / r ~ 150 rad/s at 190 km/h) strobes badly at 60 fps, so it
        // saturates smoothly — correct when crawling, readable when quick.
        const wheels = carWheelsRef.current[li]
        if (wheels?.length) {
          const carV = Math.abs(lap.speed[idx] ?? 0)              // m/s
          const steer = Math.max(-0.55, Math.min(0.55, (lap.steering[idx] ?? 0) / 8))
          for (const w of wheels) {
            const ws = lap.wheelSpeed[w.corner]
            const v = ws.length > idx ? Math.abs(ws[idx]) : carV
            // Only advance while playing: dt keeps running when paused, which had
            // the wheels spinning under a stationary car
            if (playingRef.current) {
              const omega = 16 * Math.tanh(v / (0.34 * 16))       // rad/s, capped near 16
              w.mesh.rotation[w.axis] += omega * w.spinSign * dt
            }
            if (w.front) w.pivot.rotation.y = steer

            // Tyre temperature tints the tyre, not the rim behind it
            const temps = lap.tyreTemp[w.corner]
            if (w.tyre && temps.length > idx) w.mat.color.copy(tyreColor(temps[idx]))

            // Slip: wheel turning slower than the car = locking, faster = spinning.
            // Below walking pace the ratio is meaningless, so it's skipped.
            if (ws.length > idx && carV > 6) {
              const slip = (Math.abs(ws[idx]) - carV) / carV
              if (Math.abs(slip) > 0.15 && playingRef.current)
                puffSmoke(li, w, Math.min(1, (Math.abs(slip) - 0.15) / 0.5))
              // Spray: a wet track and some speed, thickest behind the rear wheels
              else if (wetRef.current > 0.2 && carV > 18 && playingRef.current)
                puffSmoke(li, w, Math.min(1, wetRef.current * (carV - 18) / 40) * (w.front ? 0.5 : 1), 'spray')
            }
          }
        }

        // Sparks where the floor meets the road. A ride height of zero or below is
        // the plank on the tarmac — open-wheel cars log it there. (Taking 4 mm as
        // contact had a Super Formula Lights sparking for a tenth of every lap.) A GT car's splitter is not where its ride height is measured, so
        // for it the tell is the jolt of a compression: 1.7 g upward at speed,
        // which a lap only reaches at an Eau Rouge.
        if (playingRef.current) {
          const v = Math.abs(lap.speed[idx] ?? 0)
          if (v > 25) {
            const rh = lap.rideHeight
            const at = (arr: number[]) => arr.length > idx ? arr[idx] : Infinity
            const front = Math.min(at(rh.LF), at(rh.RF)), rear = Math.min(at(rh.LR), at(rh.RR))
            const scrape = (hgt: number) => hgt > 0 ? 0 : Math.min(1, 0.25 + -hgt / 0.012)
            const jolt = v > 36 && lap.vertAccel.length > idx
              ? Math.min(1, Math.max(0, (lap.vertAccel[idx] - 16.5) / 8)) : 0
            const dtReplay = dt * speedRef.current
            if (scrape(front) > 0) emitSparks(li, group, v, 1, scrape(front), dtReplay)
            if (scrape(rear) > 0) emitSparks(li, group, v, -1, scrape(rear), dtReplay)
            else if (jolt > 0) emitSparks(li, group, v, 0.2, jolt, dtReplay)
          }
        }

        // Off the road: dust and stones out of gravel, sand and dirt, a browner
        // haze and clods of turf off the grass — thrown up behind the wheels
        if (playingRef.current && lap.surface.length > idx) {
          const surf = lap.surface[idx]
          const kind = surf >= 19 && surf <= 25 ? 'dust' as const : surf >= 15 && surf <= 18 ? 'grass' as const : null
          const v = Math.abs(lap.speed[idx] ?? 0)
          if (kind && v > 4) {
            const strength = Math.min(1, v / 35)
            for (const w of carWheelsRef.current[li] ?? []) {
              if (w.tyre) puffSmoke(li, w, strength * (w.front ? 0.55 : 1), kind)
            }
            emitDebris(li, group, v, kind, strength, dt * speedRef.current)
          }
        }

        // Brake lights — 5% pedal, so trailing pressure doesn't make them flicker
        const lights = carLightsRef.current[li]
        if (lights) {
          const braking = (lap.brake[idx] ?? 0) > 0.05
          if (braking !== lights.braking) {
            lights.mat.color.setHex(braking ? BRAKE_ON : BRAKE_OFF)
            lights.braking = braking
            for (const g of lights.tailGlows ?? []) {
              g.material.opacity = braking ? 1 : 0.45
              g.scale.setScalar((braking ? 1.0 : 0.6) * M)
            }
          }
        }

        // Direct DOM HUD updates — bypasses React virtual DOM
        const speed  = Math.round(speedFromMps(lap.speed[idx] ?? 0, unitsRef.current))
        const gear   = Math.round(lap.gear[idx] ?? 1)
        const thr    = Math.round((lap.throttle[idx] ?? 0) * 100)
        const brk    = Math.round((lap.brake[idx] ?? 0) * 100)
        // iRacing SteeringWheelAngle: positive = turn left, so negate for CSS rotate
        const stDeg  = Math.round((lap.steering[idx] ?? 0) * 180 / Math.PI)
        const cssDeg = -stDeg

        const speedEl = hudSpeedRefs.current[li]; if (speedEl) speedEl.textContent = String(speed)
        const gearEl  = hudGearRefs.current[li];  if (gearEl)  gearEl.textContent  = gearLabel(gear)
        const thrEl   = hudThrRefs.current[li];   if (thrEl)   thrEl.style.height   = `${thr}%`
        const brkEl   = hudBrkRefs.current[li];   if (brkEl)   brkEl.style.height   = `${brk}%`
        const wheelEl = hudWheelRefs.current[li]; if (wheelEl) wheelEl.style.transform = `rotate(${cssDeg}deg)`
        const degEl   = hudDegRefs.current[li];
        if (degEl) degEl.textContent = `${Math.abs(stDeg)}°${stDeg > 1 ? 'L' : stDeg < -1 ? 'R' : ''}`
        const fuelEl  = hudFuelRefs.current[li]
        if (fuelEl && lap.fuel.length) fuelEl.textContent =
          `${fuelFromL(lap.fuel[Math.min(idx, lap.fuel.length - 1)] ?? 0, unitsRef.current).toFixed(1)} ${fuelUnit(unitsRef.current)}`

        // Positional delta (lap i vs lap 0)
        if (li > 0 && pLap.lat.length > 1) {
          const frac0 = idx0 / (pLap.lat.length - 1)
          const j = Math.min(Math.round(frac0 * (lap.lat.length - 1)), lap.lat.length - 1)
          const delta = (lap.timestamps[j] - lap.timestamps[0]) - elapsed0
          const deltaEl = hudDeltaRefs.current[li]
          if (deltaEl) {
            deltaEl.textContent = `${delta >= 0 ? '+' : ''}${delta.toFixed(3)}s`
            // Colour by sign — only a delta that actually reads 0.000 stays neutral
            deltaEl.style.color = delta >= 0.0005 ? '#fb7185'
              : delta <= -0.0005 ? '#34d399'
              : isDark ? 'rgba(255,255,255,0.45)' : 'rgba(15,23,42,0.50)'
          }
        }

        // Tyre card — only for the lap the camera follows, since the card shows one car
        if (li === followIdxRef.current) {
          for (const c of ['LF', 'RF', 'LR', 'RR'] as Corner[]) {
            const bands = tyreBandRefs.current[c]
            const temp = lap.tyreTemp[c]
            const wear = lap.tyreWear[c]
            // Bands run left / middle / right across the tyre, each with its
            // own surface temperature — that spread is what reveals camber and
            // pressure
            const tb = lap.tyreTempBands[c]
            const bandTemp = [tb.l, tb.m, tb.r]
            for (let bi = 0; bi < 3; bi++) {
              const el = bands[bi]
              if (!el) continue
              const src = bandTemp[bi].length > idx ? bandTemp[bi] : temp
              if (src.length > idx) el.style.background = '#' + tyreColor(src[idx]).getHexString()
              const te = tyreTempRefs.current[c][bi]
              if (te) {
                te.textContent = src.length > idx
                  ? `${Math.round(tempFromC(src[idx], units))}°` : '—'
              }
            }
            const wl = wear.l.length > idx ? wear.l[idx] : null
            const wm = wear.m.length > idx ? wear.m[idx] : null
            const wr = wear.r.length > idx ? wear.r[idx] : null
            // Tread left shortens the band, so a worn edge is visible at a glance.
            // The channels are 0-1 ratios despite their '%' unit.
            const setH = (el: HTMLDivElement | null, ratio: number | null) => {
              if (!el) return
              el.style.height = `${Math.max(19, Math.min(94, (ratio ?? 1) * 94))}%`
            }
            setH(bands[0], wl); setH(bands[1], wm); setH(bands[2], wr)
            const el = tyreWearRefs.current[c]
            if (el) {
              const avg = [wl, wm, wr].filter((x): x is number => x != null)
              // One decimal: a stint often only moves a couple of percent
              el.textContent = avg.length
                ? `${(avg.reduce((a, b) => a + b, 0) / avg.length * 100).toFixed(1)}%` : '—'
            }
          }
          // ABS is measured; wheelspin is derived — see the driven-wheel slip below
          const absOn = (lap.absActive[idx] ?? 0) > 0.5
          const absEl = absLampRef.current
          if (absEl) {
            absEl.style.color = absOn ? '#ffffff' : bareRef.current?.flat ? '' : (isDark ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.5)')
            absEl.style.background = absOn ? '#e0a020' : 'transparent'
          }
          const rearSlip = (['LR', 'RR'] as Corner[]).some(c => {
            const ws = lap.wheelSpeed[c]
            const v = Math.abs(lap.speed[idx] ?? 0)
            return ws.length > idx && v > 6 && (Math.abs(ws[idx]) - v) / v > 0.06 && (lap.throttle[idx] ?? 0) > 0.15
          })
          const spinEl = spinLampRef.current
          if (spinEl) {
            spinEl.style.color = rearSlip ? '#ffffff' : bareRef.current?.flat ? '' : (isDark ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.5)')
            spinEl.style.background = rearSlip ? '#d8402c' : 'transparent'
          }
        }

        // Minimap dot
        const dot = mapDotRefs.current[li]
        if (dot && trackMapDataRef.current) {
          const [mx, my] = trackMapDataRef.current.toMapXY(lap.lat[idx], lap.lon[idx])
          dot.setAttribute('cx', mx.toFixed(1))
          dot.setAttribute('cy', my.toFixed(1))
        }

        // Telemetry trace — read straight out of the lap data for the window that
        // ends at the current position. It used to be a buffer that only grew
        // while playing, so scrubbing left the trace frozen even though the car
        // moved. Reading the samples means scrubbing (and going backwards) shows
        // the trace up to wherever you are.
        // Every other frame while playing: at 30 a second the trace still runs
        // smoothly, and drawing it is a few hundred canvas calls per car
        const canvas = frame % 2 === 0 || !playingRef.current ? hudTraceRefs.current[li] : null
        if (canvas) {
          const ctx = canvas.getContext('2d')
          if (ctx) {
            const W = canvas.width, H = canvas.height
            const last = Math.min(idx, lap.throttle.length - 1, lap.brake.length - 1)
            const from = Math.max(0, last - TRACE_SAMPLES + 1)
            const n = last - from + 1
            ctx.clearRect(0, 0, W, H)
            // Draw filled area + stroke for each channel. Samples are 0–1 ratios.
            const drawChannel = (src: number[], fillColor: string, strokeColor: string,
                                 flag?: (sampleIdx: number) => boolean, flagColor?: string) => {
              if (n < 2) return
              // Newest sample always anchored to right edge; trace grows left at lap start
              const xOf = (i: number) => ((TRACE_SAMPLES - n + i) / TRACE_SAMPLES) * W
              const yOf = (i: number) => {
                const v = Math.max(0, Math.min(1, src[from + i] ?? 0))
                return H - v * (H - 2) - 1
              }
              ctx.beginPath()
              ctx.moveTo(xOf(0), H)
              for (let i = 0; i < n; i++) ctx.lineTo(xOf(i), yOf(i))
              ctx.lineTo(xOf(n - 1), H)
              ctx.closePath()
              ctx.fillStyle = fillColor
              ctx.fill()
              // Stroke in runs so a flagged stretch can take its own colour —
              // that's how the ABS section shows up inside the brake trace
              let i = 0
              while (i < n - 1) {
                const flagged = flag?.(from + i) ?? false
                // j always ends up > i, so the loop advances even for a run of
                // one sample. `i = j - 1` did not: with a flag that flips every
                // sample — which is exactly how ABS behaves under braking — i
                // never moved and the frame loop hung the whole window.
                let j = i + 1
                while (j < n - 1 && (flag?.(from + j) ?? false) === flagged) j++
                ctx.beginPath()
                ctx.strokeStyle = flagged ? (flagColor ?? strokeColor) : strokeColor
                ctx.lineWidth = flagged ? 2 : 1.5
                ctx.lineJoin = 'round'
                ctx.moveTo(xOf(i), yOf(i))
                for (let k = i + 1; k <= j; k++) ctx.lineTo(xOf(k), yOf(k))
                ctx.stroke()
                i = j
              }
            }
            // Brake trace turns amber wherever the ABS was cutting in
            const absArr = lap.absActive
            drawChannel(lap.brake, 'rgba(239,68,68,0.28)', '#ef4444',
              absArr.length ? (k: number) => (absArr[k] ?? 0) > 0.5 : undefined, '#f5a524')
            drawChannel(lap.throttle, 'rgba(34,197,94,0.28)', '#22c55e')
          }
        }
      })

      const tCars = performance.now()
      // Slider and clock, a few times a second, straight into the DOM
      if (frame % 6 === 0) {
        const pct = Math.max(0, Math.min(100, (t - tMin) / Math.max(1e-6, tMax - tMin) * 100))
        if (sliderFillRef.current) sliderFillRef.current.style.width = `${pct}%`
        if (sliderKnobRef.current) sliderKnobRef.current.style.left = `${pct}%`
        if (sliderInputRef.current && document.activeElement !== sliderInputRef.current)
          sliderInputRef.current.value = String(Math.round(pct * 10))
        if (clockRef.current) {
          const s = Math.max(0, t - tMin)
          clockRef.current.textContent = `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
        }
      }

      // Camera — three modes, all frame-rate-independent
      // Camera follows whichever lap is selected in the HUD strip, first by default
      const car0 = carGroups[followIdxRef.current] ?? carGroups[0]
      if (car0) {
        // The smoothing belongs on the direction the camera looks from, not on
        // where it stands. Chasing the position meant the camera trailed while
        // the car was moving and closed in when it stopped, so the car changed
        // size between playing and paused. Damping the heading instead keeps the
        // view steady through corners while the distance stays exact.
        const ry = car0.rotation.y
        // Dragging the timeline teleports the car. The camera is placed from its
        // damped heading, so easing round to the new one swung it in an arc about
        // the car — it looked like the view was spinning. A car cannot travel
        // this far in one frame, so anything that does is a jump, and the camera
        // simply arrives with it.
        const jumped = camYawInit &&
          Math.hypot(car0.position.x - camLastX, car0.position.z - camLastZ) > 25 * M
        camLastX = car0.position.x; camLastZ = car0.position.z
        if (jumped) { camYawInit = false; camYInit = false }
        let dYaw = ry - camYaw
        while (dYaw >  Math.PI) dYaw -= 2 * Math.PI
        while (dYaw < -Math.PI) dYaw += 2 * Math.PI
        // Softer than it was. The 0.80 came from when the camera's *position*
        // was eased and had to keep up to stop the distance drifting; now the
        // position is exact and this only governs how lazily the view swings
        // round behind the car, so it can afford to be gentle.
        const yawAlpha = 1 - Math.pow(0.91, dt * 60)
        camYaw = camYawInit ? camYaw + dYaw * yawAlpha : ry
        camYawInit = true
        const sy  = Math.sin(camYaw), cy2 = Math.cos(camYaw)
        // forward = (sy, 0, cy2), right = (cy2, 0, -sy)
        const lookAlpha = 1 - Math.pow(0.88, dt * 60)
        const carY = car0.position.y

        // Wheel zoom: the follow cams change distance, the fixed ones change FOV
        const zoom = zoomRef.current
        // zoom > 1 means "further out", so FOV widens with it
        const wantFov = cameraModeRef.current === 'cockpit'
          ? Math.max(30, Math.min(100, 65 * zoom))
          : cameraModeRef.current === 'track' ? 45 : 65
        if (cameraModeRef.current !== 'tv' && camera.fov !== wantFov) {
          camera.fov = wantFov
          camera.updateProjectionMatrix()
        }
        // Upright, except where the halo cam rolls with the car
        const followOpenWheel = modelFor((laps[followIdxRef.current] ?? laps[0]).lapKey).openWheel
        haloUp.set(0, 1, 0)
        if (cameraModeRef.current === 'chase') {
          camY = camYInit ? camY + (carY - camY) * (1 - Math.pow(0.86, dt * 60)) : carY
          camYInit = true
          const behind = new THREE.Vector3(
            car0.position.x - sy * CAM_BACK * zoom, camY + CAM_UP * zoom, car0.position.z - cy2 * CAM_BACK * zoom)
          // Never below the road beneath the camera itself. The height is eased,
          // and dragging the timeline moves the car up and down the circuit far
          // faster than the easing follows — on anything steep the camera ended
          // up under the surface. The jump detector only catches a teleport;
          // this catches every rate in between.
          behind.y = Math.max(behind.y, roadYAt(behind) + 2.5 * M)
          cameraPosRef.current.copy(behind)
          // How high the car sits in the frame is set by the angle between
          // "camera to car" and "camera to what it is aiming at" — not by metres.
          // With the aim a fixed distance up the road, that angle changed with
          // the camera's distance, and the camera trails while the car is moving:
          // the car sat well up the frame in motion and slid to the bottom edge
          // the moment you paused. Scaling the aim with the actual distance keeps
          // the triangle the same shape, so the framing holds either way.
          const dx0 = car0.position.x - cameraPosRef.current.x
          const dz0 = car0.position.z - cameraPosRef.current.z
          const aheadD = Math.max(4 * M, Math.hypot(dx0, dz0) * 0.5)
          const ahead = new THREE.Vector3(
            car0.position.x + sy * aheadD, camY + 1.6 * M, car0.position.z + cy2 * aheadD)
          // Set, not eased into. The aim was the last thing still lagging: while
          // playing it trailed behind the car, and on pausing it slid forward,
          // tipping the view down and carrying the horizon up the frame. It is
          // built from the damped heading and height already, so it is steady
          // without needing any easing of its own.
          cameraTargetRef.current.copy(ahead)
        } else if (cameraModeRef.current === 'cockpit' && followOpenWheel) {
          // Halo cam: a formula car has no bonnet to sit on, so the camera rides
          // above the air box behind the driver, looking down over the halo, the
          // cockpit and the mirrors to the front wheels and the road ahead —
          // fixed to the car, pitching under braking and rolling over the kerbs
          // with it. Placed off the formula model, a car 2 m wide: the air box
          // tops out at 1.06 m, the halo's hoop at 0.95 m around z = 0.
          // The other single-seaters say themselves where it goes.
          const own = modelFor((laps[followIdxRef.current] ?? laps[0]).lapKey).halo
          const y = own?.y ?? 1.36, z = own?.z ?? -0.68
          car0.updateMatrixWorld()
          // Just behind the halo's hoop and above the intake: the whole hoop in
          // frame, the cockpit under it, mirrors and front wheels either side.
          // Tipped some 19° down, which puts the horizon a quarter of the way
          // down the frame and the halo in the lower half.
          cameraPosRef.current.set(0, y * M, z * M).applyMatrix4(car0.matrixWorld)
          cameraTargetRef.current.set(0, (y - 3.4) * M, (z + 10) * M).applyMatrix4(car0.matrixWorld)
          haloUp.set(0, 1, 0).applyQuaternion(car0.quaternion)
        } else if (cameraModeRef.current === 'cockpit') {
          // Bonnet cam — sits just over the nose, snappier follow than the chase
          // cam so the car's rotation reads as the world turning around you
          const cockAlpha = 1 - Math.pow(0.55, dt * 60)
          const eye = new THREE.Vector3(car0.position.x + sy * 2.6 * M, carY + 2.0 * M, car0.position.z + cy2 * 2.6 * M)
          cameraPosRef.current.lerp(eye, cockAlpha)
          const ahead = new THREE.Vector3(car0.position.x + sy * 70 * M, carY + 2.6 * M, car0.position.z + cy2 * 70 * M)
          cameraTargetRef.current.lerp(ahead, cockAlpha)
        } else if (cameraModeRef.current === 'front') {
          // Camera in front of car, looking back
          const front = new THREE.Vector3(car0.position.x + sy * CAM_BACK * zoom, carY + 4.2 * M * zoom, car0.position.z + cy2 * CAM_BACK * zoom)
          cameraPosRef.current.copy(front)
          const carCenter = new THREE.Vector3(car0.position.x, carY + 1.4 * M, car0.position.z)
          cameraTargetRef.current.lerp(carCenter, lookAlpha)
        } else if (cameraModeRef.current === 'track') {
          // A camera to fly round the circuit, standing still whatever the cars
          // do. It opens over the whole of it looking down at its middle. The
          // left mouse looks round from where it is, the middle mouse swings it
          // round the spot it looks at, the right mouse slides it over the
          // ground and the wheel takes it towards that spot or back — see the
          // mouse handlers. The keys fly it: W and S along the line of sight,
          // down towards the ground when it looks down, A and D sideways, E and
          // Q straight up and down, Shift for three times the pace.
          const o = trackOrbitRef.current
          o.radius = trackRadius
          o.metre = M
          if (o.init) {
            const d = trackRadius * 2.2
            o.yaw = 0.6; o.pitch = 0.85
            o.eyeX = trackCentre.x + Math.sin(o.yaw) * Math.cos(o.pitch) * d
            o.eyeY = trackCentre.y + Math.sin(o.pitch) * d
            o.eyeZ = trackCentre.z + Math.cos(o.yaw) * Math.cos(o.pitch) * d
            o.init = false
          }
          const cp = Math.cos(o.pitch)
          const dirX = -Math.sin(o.yaw) * cp, dirY = -Math.sin(o.pitch), dirZ = -Math.cos(o.yaw) * cp
          const eye = new THREE.Vector3(o.eyeX, o.eyeY, o.eyeZ)
          const keys = flyKeysRef.current
          if (keys.size && dt > 0) {
            // The pace grows with the height, so crossing the circuit from high
            // up takes about as long as crossing a corner low down
            const fast = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3 : 1
            const step = Math.max(25 * M, (eye.y - roadYAt(eye)) * 0.8) * fast * dt
            const fly = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0)
            const side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0)
            const lift = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0)
            eye.x += (dirX * fly + Math.cos(o.yaw) * side) * step
            eye.y += (dirY * fly + lift) * step
            eye.z += (dirZ * fly - Math.sin(o.yaw) * side) * step
          }
          // Over the circuit rather than off into the distance, above the ground
          // and no higher than the whole circuit needs
          const offX = eye.x - trackCentre.x, offZ = eye.z - trackCentre.z, off = Math.hypot(offX, offZ)
          const reach = trackRadius * 2
          if (off > reach) { eye.x = trackCentre.x + offX * reach / off; eye.z = trackCentre.z + offZ * reach / off }
          const ground = roadYAt(eye)
          eye.y = Math.min(trackCentre.y + trackRadius * 3, Math.max(ground + 1.5 * M, eye.y))
          o.eyeX = eye.x; o.eyeY = eye.y; o.eyeZ = eye.z
          // What it looks at: where the line of sight meets the ground — found
          // twice, the second time with the height of the ground where the first
          // landed — or, looking out across the circuit, a point well along it
          const far = trackRadius * 3
          let dist = far
          if (dirY < -0.05) {
            dist = Math.min(far, (eye.y - ground) / -dirY)
            const landY = roadYAt(new THREE.Vector3(eye.x + dirX * dist, eye.y, eye.z + dirZ * dist))
            dist = Math.min(far, Math.max(M, (eye.y - landY) / -dirY))
          }
          o.dist = dist
          // How far off the scene in front is, for the fog and the depth range:
          // looking out level from low down that is not the far point it looks at
          o.view = Math.min(dist, Math.max(2 * M, eye.y - ground) * 2.5)
          cameraPosRef.current.copy(eye)
          cameraTargetRef.current.set(eye.x + dirX * dist, eye.y + dirY * dist, eye.z + dirZ * dist)
        } else if (cameraModeRef.current === 'free') {
          // Orbits the car at whatever angle the mouse has been dragged to. The
          // wheel still works: it scales the radius the same way it scales the
          // distance of the follow cams.
          const o = orbitRef.current
          const carCentre = new THREE.Vector3(car0.position.x, carY + 1.2 * M, car0.position.z)
          if (o.init) {
            const d = cameraPosRef.current.clone().sub(carCentre)
            const r = Math.max(3 * M, d.length())
            o.radius = r / Math.max(0.35, zoom)
            o.yaw = Math.atan2(d.x, d.z)
            o.pitch = Math.asin(Math.max(-1, Math.min(1, d.y / r)))
            o.init = false
          }
          const r = o.radius * zoom
          const cp = Math.cos(o.pitch)
          const eye = new THREE.Vector3(
            carCentre.x + Math.sin(o.yaw) * cp * r,
            carCentre.y + Math.sin(o.pitch) * r,
            carCentre.z + Math.cos(o.yaw) * cp * r,
          )
          // Same floor as the chase cam: dropped below the road, the view is of
          // the underside of the circuit
          eye.y = Math.max(eye.y, roadYAt(eye) + 1.5 * M)
          cameraPosRef.current.copy(eye)
          cameraTargetRef.current.copy(carCentre)
        } else if (cameraModeRef.current === 'tv') {
          const n = tvCamPositions.length
          if (n > 0) {
            const distToCamera = tvCamPositions[tvCamIndex].distanceTo(car0.position)
            // Field of view by distance, in metres: the car stays about the same
            // size in the frame — some 56° at 15 m, 23° at 40 m, 9° at 100 m
            const distM = distToCamera / M
            const targetFov = Math.max(6, Math.min(70, 2 * Math.atan(8 / Math.max(1, distM)) * 180 / Math.PI * zoom))

            // Cut to the nearest camera once the car has run out of this one's
            // cleared view, or after a while on the same shot if another is closer
            const outOfView = distM > 140
            if (outOfView || now - tvCamLastSwitch >= tvCamInterval) {
              let bestIdx = tvCamIndex, bestDist = Infinity
              for (let ci = 0; ci < n; ci++) {
                const d = tvCamPositions[ci].distanceTo(car0.position)
                if (d < bestDist) { bestDist = d; bestIdx = ci }
              }
              const cut = bestIdx !== tvCamIndex
              tvCamIndex = bestIdx
              tvCamLastSwitch = now
              tvCamInterval = 5000 + Math.random() * 4000
              cameraPosRef.current.copy(tvCamPositions[tvCamIndex])
              // Burst: start narrower than target for a punch-in, only on a real cut
              if (cut) tvFovCurrent = Math.max(6, targetFov * 0.75)
            }
            // Fixed vantage point — pan look-at to car
            cameraPosRef.current.copy(tvCamPositions[tvCamIndex])
            cameraTargetRef.current.lerp(
              new THREE.Vector3(car0.position.x, carY + 1.2 * M, car0.position.z),
              1 - Math.pow(0.90, dt * 60)
            )
            // Smooth drift to distance-based FOV — car stays visible at any range
            tvFovCurrent += (targetFov - tvFovCurrent) * (1 - Math.pow(0.992, dt * 60))
            camera.fov = tvFovCurrent
            camera.updateProjectionMatrix()
          }
        }

        camera.position.copy(cameraPosRef.current)
        camera.up.copy(haloUp)
        camera.lookAt(cameraTargetRef.current)
      }

      // Tyre smoke and sparks run on replay time, so a pause freezes them
      const dtReplay = playingRef.current ? dt * speedRef.current : 0
      for (const p of puffs) {
        if (!p.sprite.visible || dtReplay === 0) continue
        p.life += dtReplay
        const k = p.life / p.max
        if (k >= 1) { p.sprite.visible = false; continue }
        // Rises and spreads quickly at first, then hangs and thins out
        const ease = 1 - k * 0.8
        p.sprite.position.x += p.vx * dtReplay
        p.sprite.position.y += p.vy * ease * dtReplay
        p.sprite.position.z += p.vz * dtReplay
        p.sprite.scale.setScalar(p.size * (1 + Math.sqrt(k) * 2.6))
        p.mat.rotation += p.spin * dtReplay
        p.mat.opacity = p.alpha * Math.min(1, k * 8) * Math.pow(1 - k, 1.4)
      }
      stepSparks(dtReplay)
      stepDebris(dtReplay)

      // Drift clouds slowly in wind direction; wrap at terrain boundary
      for (const cd of cloudGroupsRef.current) {
        cd.group.position.x += cd.vx * dt
        cd.group.position.z += cd.vz * dt
        if (cd.group.position.x >  1050) cd.group.position.x -= 2100
        if (cd.group.position.x < -1050) cd.group.position.x += 2100
        if (cd.group.position.z >  1050) cd.group.position.z -= 2100
        if (cd.group.position.z < -1050) cd.group.position.z += 2100
      }

      // Rain: the shader places every drop; it only needs the time
      if (rainRef.current) rainRef.current.uniforms.uTime.value = now / 1000

      windUniforms.uWindTime.value = now / 1000

      // Near trees in full, far ones simplified. Checked a few times a second:
      // the switch happens a couple of hundred metres off, where a frame's delay
      // cannot be seen.
      // One stretch per check, every fourth frame, rather than every stretch
      // that crossed the line at once: switching several in the same frame piled
      // their cost into one long one. A little slack either side of the line
      // keeps a stretch right on it from flicking back and forth.
      if (frame % 4 === 0) {
        const NEAR = 385 * M, SLACK = 12 * M
        for (const b of treeLods) {
          const d = Math.hypot(b.x - camera.position.x, b.z - camera.position.z)
          const isClose = b.near.length ? b.near[0].visible : d < NEAR
          const close = isClose ? d < NEAR + SLACK : d < NEAR - SLACK
          if (close === isClose) continue
          frameEvents |= EV_TREES
          for (const o of b.near) o.visible = close
          for (const o of b.far) o.visible = !close
          break
        }
      }

      // The sky stays centred on the viewer, and the sun's shadow box on the
      // ground the camera sees — its light is parallel, so only the direction
      // matters where the light itself stands
      sky.mesh.position.copy(camera.position)
      {
        const R = SHADOW_HALF_M * M
        // Most of the box ahead of the camera, where the view opens out, with a
        // little behind it for what stands beside the lens
        camera.getWorldDirection(shadowFwd).setY(0)
        if (shadowFwd.lengthSq() < 1e-6) shadowFwd.set(0, 0, 1)
        shadowFwd.normalize()
        shadowCentre.copy(camera.position).addScaledVector(shadowFwd, R * 0.62)
        // The followed car always inside it, well clear of the edge: a TV
        // camera can stand far off
        const focus = carGroups[followIdxRef.current] ?? carGroups[0]
        if (focus) {
          shadowCentre.y = focus.position.y
          const dx = focus.position.x - shadowCentre.x, dz = focus.position.z - shadowCentre.z
          const d = Math.hypot(dx, dz), keep = R * 0.7
          if (d > keep) { shadowCentre.x += dx * (1 - keep / d); shadowCentre.z += dz * (1 - keep / d) }
        }
        // Snapped to the shadow map's texels, seen from the sun. Sliding by less
        // than a texel moves every shadow edge from one row of texels to the
        // next and back, and they crawl as the camera moves.
        const texel = (2 * R) / sun.shadow.mapSize.x
        shadowLightX.crossVectors(sunDirRef.current, WORLD_UP)
        if (shadowLightX.lengthSq() < 1e-6) shadowLightX.set(1, 0, 0)
        shadowLightX.normalize()
        shadowLightY.crossVectors(shadowLightX, sunDirRef.current).normalize()
        const u = Math.round(shadowCentre.dot(shadowLightX) / texel) * texel - shadowCentre.dot(shadowLightX)
        const v = Math.round(shadowCentre.dot(shadowLightY) / texel) * texel - shadowCentre.dot(shadowLightY)
        shadowCentre.addScaledVector(shadowLightX, u).addScaledVector(shadowLightY, v)
        sun.target.position.copy(shadowCentre)
        sun.position.copy(shadowCentre).addScaledVector(sunDirRef.current, SUN_DIST_M * M)
      }

      // Nothing has moved since the last frame drawn: paused, the camera where it
      // was, the replay at the same moment. Then only every fourth frame is
      // drawn; the first frame after anything changes is drawn at once.
      {
        const still = !playingRef.current
          && cameraPosRef.current.distanceToSquared(lastEye) < 1e-10
          && cameraTargetRef.current.distanceToSquared(lastLook) < 1e-10
          && t === lastT
        lastEye.copy(cameraPosRef.current); lastLook.copy(cameraTargetRef.current); lastT = t
        stillFrames = still ? stillFrames + 1 : 0
        if (stillFrames > 20 && frame % 4 !== 0) return
      }


      // Track camera: a haze rather than a wall of fog over a circuit seen from
      // a kilometre up, a far plane beyond all of it, and the cars marked
      {
        const overview = cameraModeRef.current === 'track'
        const fog = scene.fog as THREE.Fog | null
        // How far off the scene is: zoomed right in, the planes and the fog go
        // back to what the close cameras use. The track camera knows it best —
        // looking out level, what it looks at is far away but the ground is not.
        const d = overview ? trackOrbitRef.current.view : camera.position.distanceTo(cameraTargetRef.current)
        if (fog) {
          if (overview) {
            if (!fogBeforeTrack) fogBeforeTrack = { near: fog.near, far: fog.far }
            fog.near = fogBeforeTrack.near + d * 0.9
            fog.far = fogBeforeTrack.far + d * 2.2
          } else if (fogBeforeTrack) {
            fog.near = fogBeforeTrack.near; fog.far = fogBeforeTrack.far
            fogBeforeTrack = null
          }
        }
        // The near plane moves out with the far one: stretched to kilometres with
        // the near plane left at 10 cm, the depth buffer could no longer tell the
        // gravel from the grass beneath it, and the traps flickered in stripes
        const far = overview ? Math.max(FAR_PLANE, d * 4) : FAR_PLANE
        const near = overview ? Math.max(NEAR_PLANE, d * 0.02) : NEAR_PLANE
        if (camera.far !== far || camera.near !== near) {
          camera.far = far; camera.near = near
          camera.updateProjectionMatrix()
        }
        carMarkers.forEach((m, li) => {
          const car = carGroups[li]
          // Only while a car is too small to find; zoomed in, it is plain to see
          m.visible = overview && !!car && d > 150 * M
          if (!m.visible) return
          m.position.set(car.position.x, car.position.y + 2 * M, car.position.z)
          m.scale.setScalar(camera.position.distanceTo(m.position) * 0.016)
        })
      }

      // The video walls show the race as television does: the followed car from
      // the nearest trackside camera, cutting to the next as it passes, zoomed
      // to keep it a steady size. The scene is drawn a second time, small, into
      // the screens' picture — every other frame, and only while a wall is in
      // view. The shadow map is the one the main view just drew; the screens are
      // hidden so they do not film themselves.
      if (wallRT && frame % 3 === 0) {
        camera.updateMatrixWorld()
        wallFrustum.setFromProjectionMatrix(wallMat4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
        const focus = carGroups[followIdxRef.current] ?? carGroups[0]
        // Only for a wall in view and near enough to be more than a few pixels:
        // beyond some 200 m its picture could not be made out anyway
        const nearEnough = 7.9 * M / (0.03 * 2 * Math.tan(camera.fov * Math.PI / 360))
        if (focus && videoScreens.some(sc => wallFrustum.intersectsObject(sc)
          && sc.getWorldPosition(wallPos).distanceTo(camera.position) < nearEnough)) {
          const aim = new THREE.Vector3(focus.position.x, focus.position.y + 1.0 * M, focus.position.z)
          const cams = tvCamPositions.length
          let cut = false
          if (cams) {
            const far = wallTvIdx < 0 || tvCamPositions[wallTvIdx].distanceTo(aim) / M > 140
            if (far || now - wallTvSwitch > wallTvInterval) {
              let best = wallTvIdx, bestD = Infinity
              for (let ci = 0; ci < cams; ci++) {
                const d = tvCamPositions[ci].distanceTo(aim)
                if (d < bestD) { bestD = d; best = ci }
              }
              cut = best !== wallTvIdx
              wallTvIdx = best
              wallTvSwitch = now
              wallTvInterval = 5000 + Math.random() * 4000
            }
            wallCam.position.copy(tvCamPositions[wallTvIdx])
          } else {
            // No camera towers on this track: a view from above and behind
            const fx = Math.sin(focus.rotation.y), fz = Math.cos(focus.rotation.y)
            wallCam.position.set(aim.x - fx * 24 * M, aim.y + 12 * M, aim.z - fz * 24 * M)
          }
          const distM = wallCam.position.distanceTo(aim) / M
          const wantFov = Math.max(6, Math.min(70, 2 * Math.atan(8 / Math.max(1, distM)) * 180 / Math.PI))
          if (cut || wallLook.lengthSq() === 0) { wallLook.copy(aim); wallFov = wantFov }
          else {
            // Three times the frame time: the picture is drawn every third frame
            wallLook.lerp(aim, 1 - Math.pow(0.9, dt * 180))
            wallFov += (wantFov - wallFov) * (1 - Math.pow(0.992, dt * 180))
          }
          wallCam.fov = wallFov
          wallCam.updateProjectionMatrix()
          wallCam.lookAt(wallLook)
          for (const sc of videoScreens) sc.visible = false
          const markersShown = carMarkers.map(m => m.visible)
          for (const m of carMarkers) m.visible = false
          const autoShadow = renderer.shadowMap.autoUpdate
          renderer.shadowMap.autoUpdate = false
          sky.mesh.position.copy(wallCam.position)
          frameEvents |= EV_WALL
          renderer.setRenderTarget(wallRT)
          renderer.render(scene, wallCam)
          renderer.setRenderTarget(null)
          sky.mesh.position.copy(camera.position)
          renderer.shadowMap.autoUpdate = autoShadow
          for (const sc of videoScreens) sc.visible = true
          carMarkers.forEach((m, k) => { m.visible = markersShown[k] })
        }
      }

      // The timing tower: the running order, a few times a second
      if (timingBoard && now - boardPaintedAt > 500 && camera.position.distanceTo(timingBoard.at) < 350 * M) {
        boardPaintedAt = now
        frameEvents |= EV_BOARD
        const at = laps.map((lap, li) => {
          const lapT = t + (lap.timestamps[0] - lapT0)
          const i = bsearchFloor(lap.timestamps, lapT)
          const pct = lap.distPct.length > i ? lap.distPct[i] : i / Math.max(1, lap.timestamps.length - 1)
          return { li, lap, pct: pct > 0.98 && i < lap.timestamps.length / 4 ? pct - 1 : pct, elapsed: lap.timestamps[i] - lap.timestamps[0] }
        }).sort((a, b) => b.pct - a.pct)
        const leader = at[0]
        // When the leader passed the point where each of the others is now
        const leaderAt = (pct: number) => {
          const d = leader.lap.distPct
          if (!d.length) return leader.elapsed
          let lo = 0, hi = d.length - 1
          while (lo < hi) { const mid = (lo + hi) >> 1; if (d[mid] < pct) lo = mid + 1; else hi = mid }
          return leader.lap.timestamps[lo] - leader.lap.timestamps[0]
        }
        const clock = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`
        paintTimingBoard(timingBoard, at.map((a, k) => ({
          label: `L${a.lap.lapNumber}`,
          colour: getLapColor(a.lap.colorIndex),
          gap: k === 0 ? 'LEADER' : `+${Math.max(0, a.elapsed - leaderAt(a.pct)).toFixed(3)}`,
        })), clock(Math.max(0, leader.elapsed)))
      }

      const tBeforeDraw = performance.now()
      renderer.render(scene, camera)
      if (statsOnRef.current) {
        const tEnd = performance.now()
        const s = stats
        s.gaps[s.at] = frameMs
        s.at = (s.at + 1) % s.gaps.length
        s.cars += tCars - tFrameStart
        s.rest += tBeforeDraw - tCars
        s.draw += tEnd - tBeforeDraw
        s.frames++
        s.calls = renderer.info.render.calls
        s.tris = renderer.info.render.triangles
        const outside = prevCpuEnd ? tFrameStart - prevCpuEnd : 0
        const heap = heapMb()
        const gc = prevHeap && heap < prevHeap - 0.5 ? prevHeap - heap : 0
        // The gap before this frame is the work of the frame before it and the
        // wait before that one began — so that is the frame it is charged to
        const late = tFrameStart - now            // how long after its vsync this frame's code began
        if (frameMs > worstFrame.gap || now - worstFrame.at > 2000) {
          // The gap is the frame before's own work plus the wait since it ended —
          // this frame's `outside` — and whatever long task fell in that wait
          const lt = longTaskRef.current
          const task = lt.at > now - frameMs - 5 && lt.at <= now + 5 ? lt : null
          worstFrame = { ...prevFrame, gap: frameMs, at: now, outside, late, betweenGc: gc,
            taskMs: task ? task.ms : 0, taskName: task ? task.name : '',
            renders: renderCountRef.current - lastRenders, extras: loadingExtrasRef.current ? 1 : 0 }
        }
        prevFrame = { gap: frameMs, cars: tCars - tFrameStart, rest: tBeforeDraw - tCars, draw: tEnd - tBeforeDraw,
          outside, events: frameEvents, gc, at: now, late, betweenGc: 0, glName: gpuWatch.name, glMs: gpuWatch.ms, taskMs: 0, taskName: '', renders: 0, extras: 0 }
        gpuWatch.name = ''; gpuWatch.ms = 0
        prevCpuEnd = tEnd; prevHeap = heap
        if (now - s.shownAt > 500) paintStats(now)
      }
      frameEvents = 0
    }
    begin()
    // Scene is built — let the weather effect populate clouds / rain / fog
    setSceneEpoch(e => e + 1)

    return () => {
      loadCancelled = true
      window.clearTimeout(placeholderTimer)
      cancelAnimationFrame(rafRef.current)
      ro.disconnect()
      sceneRef.current = null
      sunRef.current = null
      ambientRef.current = null
      roadMatRef.current = null
      skyRef.current = null
      carEnvMap = null
      rainRef.current = null
      cloudGroupsRef.current = []
      carWheelsRef.current = []
      carLightsRef.current = []
      retiredRef.current.push(() => {
        envRT.dispose()
        wallRT?.dispose()
        ownTextures.forEach(t => t.dispose())
        scene.traverse(obj => {
          const mesh = obj as THREE.Mesh
          if (mesh.geometry) mesh.geometry.dispose()
          if ((obj as THREE.InstancedMesh).isInstancedMesh) (obj as THREE.InstancedMesh).dispose()
          if ((obj as THREE.Light).isLight) (obj as THREE.Light).dispose()
          for (const mat of [mesh.material, mesh.customDepthMaterial].flat()) mat?.dispose()
        })
      })
      if (mount.contains(renderer.domElement)) mount.removeChild(renderer.domElement)
    }
    // modelKey, not openWheelCar: switching between two closed-wheel cars leaves
    // that flag unchanged and would keep the previous model on screen. The key
    // names every lap's model, so a swap in any one of them rebuilds.
  }, [laps, tf, modelKey, isDark, lightPhase])

  // The viewer is closed: the last scene goes, and the renderer with it
  useEffect(() => () => {
    for (const drop of retiredRef.current.splice(0)) drop()
    rendererRef.current?.dispose()
    rendererRef.current = null
  }, [])

  // ── Weather visuals ────────────────────────────────────────────────────────
  // Cloud cover follows Skies, rain follows Precipitation, visibility follows
  // FogLevel. Kept separate from the scene build so conditions arriving late
  // don't trigger a full (expensive) terrain rebuild.
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const c = conditions
    // The blue hour in the dark theme, or the session's own hour with real
    // track time on — see the scene effect
    const blueHour = lightPhase !== 'day'
    const night = lightPhase === 'night'
    const isDark = false

    const overcast = c?.skies  != null ? c.skies / 3 : 0.30          // 0 clear … 1 overcast
    const rain     = c?.precip != null ? Math.min(1, c.precip / 25) : 0
    const fogAmt   = Math.max(c?.fog != null ? Math.min(1, c.fog / 40) : 0, rain * 0.35, overcast * 0.05)
    const wet      = Math.max(c?.wetness && c.wetness > 1 ? (c.wetness - 1) / 6 : 0, rain)
    const windRad  = c?.windDir ?? 0.9
    const windSpd  = c?.windVel ?? 3
    // Trees move with it: a stir in a calm, a proper sway in a strong breeze
    windUniforms.uWindStrength.value = 0.004 + Math.min(12, windSpd) * 0.0011

    // ── Sky, light and fog tint ──────────────────────────────────────────────
    const sky = new THREE.Color(night ? 0x0c1633 : blueHour ? 0x2a3f73 : SKY_LIGHT)
      // Cloud turns the sky a softer, paler blue, not grey — grey only comes with rain
      .lerp(new THREE.Color(isDark ? 0x232631 : 0xb2c4d6), overcast * 0.6)
      .lerp(new THREE.Color(isDark ? 0x15171d : 0x6d747d), rain * 0.60)
    ;(scene.background as THREE.Color).copy(sky)
    const tones = skyColours(sky, blueHour)
    // Dusky violet at the horizon all round; the warm glow is added towards the
    // sun by the sky itself
    if (blueHour) {
      // Night: a deep navy overhead, a faint lighter band at the horizon
      tones.top.set(night ? 0x060d24 : 0x21407a)
      tones.horizon.set(night ? 0x2a3152 : 0x7a7a9c).lerp(new THREE.Color(night ? 0x22262f : 0x4a5060), overcast * 0.6)
    }
    const dome = skyRef.current
    if (dome) {
      dome.uniforms.topColor.value.copy(tones.top)
      dome.uniforms.horizonColor.value.copy(tones.horizon)
    }
    // The haze is the horizon's colour, so distant hills fade into the sky
    // instead of into a band of some other grey
    const fog = scene.fog as THREE.Fog
    fog.color.copy(tones.horizon)
    // In metres, not scene units: the scene is scaled to fit each circuit, so a
    // fixed figure in units meant haze from 800 m at Spa and far less on a small
    // track. From 180 m it starts, by a kilometre and a half the empty country
    // beyond the circuit has gone into it.
    const upm = tf?.unitsPerMetre ?? 0.2
    fog.near = (180 - 120 * fogAmt) * upm
    fog.far  = (1500 - 1150 * fogAmt) * upm
    // The hills, which the fog does not reach, hazed most of the way to the horizon
    for (const m of hillMatsRef.current) {
      m.color.setScalar(0.45)
      m.emissive.copy(tones.horizon).multiplyScalar(0.5)
    }

    // Put the light where the session says the sun was. A fixed corner looked
    // the same at nine in the morning as at six in the evening; with the real
    // hour the shadows fall the way they did, and after dark it is the moon
    // standing in — dimmer, cooler and lower.
    // With real track time on the session's hour is followed as it is; off, the
    // light theme may be lit at a trial hour instead (SUN_HOUR_OVERRIDE)
    const realHour = realTime ? sessionHour : null
    const hour = realHour ?? (!blueHour && SUN_HOUR_OVERRIDE != null ? SUN_HOUR_OVERRIDE : hourOfDay(c?.timeOfDay))
    // How far down towards the horizon the real sun is, 0 at noon height
    let sunLow = 0
    if (sunRef.current && hour != null) {
      {
        // Noon overhead, sunrise and sunset on the horizon either side
        const ang = (hour - 6) / 12 * Math.PI
        const elev = Math.sin(ang), azim = Math.cos(ang)
        if (realHour != null && !blueHour) {
          // Real track time: as high as the sun really stands — some 62° at
          // noon, a few degrees over the trees late in the afternoon
          const angle = Math.max(4, Math.asin(Math.min(1, elev)) * 180 / Math.PI * 62 / 90) * Math.PI / 180
          const flatX = azim * 200, flatZ = 110, flatLen = Math.hypot(flatX, flatZ)
          sunDirRef.current.set(flatX / flatLen * Math.cos(angle), Math.sin(angle), flatZ / flatLen * Math.cos(angle))
          sunLow = Math.max(0, 1 - angle / (30 * Math.PI / 180))
        } else {
          // The direction is what carries the time of day. The height is held
          // up: at ten to six the real sun sits on the horizon, and following
          // that literally left the cars in near darkness with everything orange.
          const h = 0.55 + Math.max(0, elev) * 0.45
          // A direction only: the animation loop places the light itself beside
          // the followed car, where its shadows are drawn
          sunDirRef.current.set(azim * 200, h * 240, 110).normalize()
          if (elev < 0.25) sunLow = 0.5
        }
        // The moon at night, well up and across the sky from the sunset; just
        // below the horizon at the blue hour, the light coming in flat
        if (night) sunDirRef.current.set(-azim * 150, 170, -90).normalize()
        else if (blueHour) sunDirRef.current.setY(0.16).normalize()
        sunRef.current.color.set(night ? 0xc8d6ff                      // moonlight, cool
          : sunLow > 0.6 ? 0xffc48c                                    // low sun, golden
          : sunLow > 0.25 ? 0xffddb8                                   // afternoon, warm
          : 0xfff4e5)
        if (dome) {
          dome.uniforms.sunDir.value.copy(sunDirRef.current)
          dome.uniforms.sunColor.value.copy(sunRef.current.color)
        }
      }
    }
    if (sunRef.current) {
      // A low sun comes through more air: weaker, the sky taking over
      sunRef.current.intensity = night ? 0.75 * (1 - 0.6 * overcast - 0.3 * rain)
        : blueHour ? 1.7 * (1 - 0.6 * overcast - 0.3 * rain)
        : DAY_SUN * (1 - 0.35 * sunLow) * (1 - 0.4 * overcast - 0.3 * rain)
      // The afterglow's light: warm, rose-orange
      if (blueHour && !night) sunRef.current.color.set(0xffa27a)
    }
    // Cloud scatters the sunlight it takes away: what the sun loses the sky gives
    if (ambientRef.current) ambientRef.current.intensity = (night ? 1.25 : blueHour ? 1.9 : DAY_FILL) * (1 + 0.3 * overcast + 0.10 * rain)
    // Behind cloud the sun is a brightness in the sky, not a disc
    if (dome) {
      // Sessions without a time of day still get the low light
      if (blueHour && !night && sunDirRef.current.y > 0.2) sunDirRef.current.setY(0.16).normalize()
      // No disc at the blue hour — the sun has set — but a wide glow where it
      // went; at night only the faintest of it
      dome.uniforms.sunStrength.value = blueHour ? 0 : (1 - 0.6 * overcast) * (1 - rain)
      dome.uniforms.horizonGlow.value = blueHour ? (night ? 0.12 : 0.9) * (1 - 0.7 * overcast) * (1 - rain) : 0
      if (blueHour && !night) {
        dome.uniforms.sunColor.value.set(0xff6a3a)
        dome.uniforms.sunDir.value.copy(sunDirRef.current).setY(0.02).normalize()
      }
    }
    // Wet asphalt reads darker than dry, and shines
    if (roadMatRef.current) {
      roadMatRef.current.color.set(isDark ? 0x303032 : 0x3a3a3c).multiplyScalar((isDark ? 1.5 : 1.55) * (1 - 0.35 * wet))
      roadMatRef.current.roughness = 1 - 0.65 * wet
    }

    const group = new THREE.Group()
    scene.add(group)

    // ── Clouds ───────────────────────────────────────────────────────────────
    // Billboards of drawn cumulus, a few to a cloud, always turned to the camera.
    // Unlit: the drawing carries its own light, white on top and grey beneath,
    // and the weather tints the whole of it.
    // Violet-grey, lit from below by the afterglow
    const cloudTint = new THREE.Color(night ? 0x444a5c : blueHour ? 0x8a7c9a : isDark ? 0x8f97ad : 0xffffff)
      .lerp(new THREE.Color(isDark ? 0x4a4f5e : 0xd4dbe3), overcast * 0.6)
      .lerp(new THREE.Color(isDark ? 0x30333d : 0x6a707a), rain * 0.70)
    const cloudMats = cloudTextures().map(map => new THREE.SpriteMaterial({
      // In the sky, not in the haze: the fog would swallow them at that distance
      map, color: cloudTint, transparent: true, depthWrite: false, fog: false,
      opacity: 0.8 + 0.2 * overcast,
    }))
    const cloudR = (s: number) => { const x = Math.sin(s * 91.3 + 3.7) * 5471.2; return x - Math.floor(x) }
    const cloudCount = Math.round(6 + overcast * 30 + rain * 8)
    cloudGroupsRef.current = []
    for (let i = 0; i < cloudCount; i++) {
      const angle = cloudR(i) * Math.PI * 2
      // Overcast pulls the deck lower and closer, so it also covers the sky overhead
      const distMin = 450 - 320 * overcast
      const dist    = distMin + cloudR(i + 10) * (800 - distMin)
      const cloudY  = (175 - 55 * overcast) + cloudR(i + 20) * (110 - 30 * overcast)
      const mainR   = (28 + 16 * overcast) + cloudR(i + 40) * 36
      const cg = new THREE.Group()
      cg.position.set(Math.sin(angle) * dist, 0, Math.cos(angle) * dist)

      // A main heap and a couple of smaller ones trailing off it
      const parts = 2 + Math.floor(cloudR(i + 30) * 3)
      for (let k = 0; k < parts; k++) {
        const sprite = new THREE.Sprite(cloudMats[Math.floor(cloudR(i * 5 + k) * cloudMats.length) % cloudMats.length])
        const size = mainR * (k === 0 ? 3.4 : 1.6 + cloudR(i * 7 + k) * 1.2)
        sprite.scale.set(size, size * 0.5, 1)
        sprite.position.set(
          (cloudR(i * 7 + k + 1) - 0.5) * mainR * (k === 0 ? 0 : 3.2),
          cloudY + (k === 0 ? 0 : (cloudR(i * 7 + k + 2) - 0.6) * mainR * 0.4),
          (cloudR(i * 7 + k + 3) - 0.5) * mainR * (k === 0 ? 0 : 1.6))
        // The heap in front draws over the wisps behind it
        sprite.renderOrder = -k
        cg.add(sprite)
      }

      group.add(cg)
      // Drift along the session's wind direction, speed scaled by wind velocity
      const spd = (1.5 + windSpd * 0.55) * (0.75 + cloudR(i + 60) * 0.5)
      cloudGroupsRef.current.push({
        group: cg,
        vx: Math.sin(windRad) * spd,
        vz: Math.cos(windRad) * spd,
      })
    }

    // ── Rain ─────────────────────────────────────────────────────────────────
    // Streaks with width and a soft edge, bright at the head and fading to the
    // tail, slanted by the wind. Each drop's position is worked out in the vertex
    // shader from its seed and the time, wrapped in a box round the camera, so
    // thousands of them cost nothing on the CPU.
    wetRef.current = wet
    if (rain > 0.01) {
      const rm = tf?.unitsPerMetre ?? 0.2
      const count = Math.round(2500 + rain * 7000)
      const box = new THREE.Vector3(40 * rm, 30 * rm, 40 * rm)
      const seed = new Float32Array(count * 4 * 3), corner = new Float32Array(count * 4 * 2)
      const idx = new Uint32Array(count * 6)
      for (let i = 0; i < count; i++) {
        const sx = Math.random() * box.x, sy = Math.random() * box.y, sz = Math.random() * box.z
        for (let v = 0; v < 4; v++) {
          seed.set([sx, sy, sz], (i * 4 + v) * 3)
          corner.set([v === 0 || v === 3 ? -1 : 1, v < 2 ? 0 : 1], (i * 4 + v) * 2)
        }
        const b = i * 4
        idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 4 * 3), 3))
      geo.setAttribute('seed', new THREE.BufferAttribute(seed, 3))
      geo.setAttribute('corner', new THREE.BufferAttribute(corner, 2))
      geo.setIndex(new THREE.BufferAttribute(idx, 1))
      const fall = (9 + 5 * rain) * rm
      const uniforms = {
        uTime: { value: 0 },
        uBox: { value: box },
        uVel: { value: new THREE.Vector3(Math.sin(windRad) * windSpd * 0.6 * rm, -fall, Math.cos(windRad) * windSpd * 0.6 * rm) },
        uLen: { value: (0.55 + 0.35 * rain) * rm },
        uWidth: { value: 0.02 * rm },
        uColor: { value: new THREE.Color(isDark ? 0x8fa4c0 : 0xdfe7f0) },
        uOpacity: { value: 0.35 + 0.25 * rain },
      }
      const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        // Both sides: which way a streak faces depends on where the camera is
        uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        vertexShader: `
          uniform float uTime; uniform vec3 uBox; uniform vec3 uVel; uniform float uLen; uniform float uWidth;
          attribute vec3 seed; attribute vec2 corner;
          varying vec2 vCorner;
          void main() {
            vec3 local = mod(seed + uVel * uTime - cameraPosition, uBox) - uBox * 0.5;
            vec3 head = cameraPosition + local;
            vec3 dir = normalize(uVel);
            vec3 toCam = normalize(cameraPosition - head);
            vec3 side = normalize(cross(dir, toCam));
            // Never thinner than a pixel and a half on screen: a real drop is a
            // hair's width, and drawn that way it vanished altogether
            float w = max(uWidth, length(cameraPosition - head) * 0.0026);
            vec3 p = head - dir * uLen * corner.y + side * w * corner.x;
            vCorner = corner;
            gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: `
          uniform vec3 uColor; uniform float uOpacity;
          varying vec2 vCorner;
          void main() {
            float across = 1.0 - abs(vCorner.x);
            float along = 1.0 - vCorner.y;
            gl_FragColor = vec4(uColor, uOpacity * across * across * along);
          }`,
      }))
      mesh.frustumCulled = false     // wrapped round the camera, bounds are meaningless
      group.add(mesh)
      rainRef.current = { mesh, uniforms }
    } else {
      rainRef.current = null
    }

    return () => {
      rainRef.current = null
      cloudGroupsRef.current = []
      scene.remove(group)
      group.traverse(obj => {
        const m = obj as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        const mat = m.material
        if (Array.isArray(mat)) mat.forEach(x => x.dispose())
        else if (mat) (mat as THREE.Material).dispose()
      })
    }
  }, [sceneEpoch, conditions, isDark, lightPhase, realTime, sessionHour])

  // ── HUD proportional scaling — shrinks pills when container is narrow ───────
  // Depends on `loading` as well: the loading branch unmounts the canvas container,
  // so the observer has to re-attach to the fresh element afterwards instead of
  // keeping watch on the detached one.
  useEffect(() => {
    const el = mountRef.current
    if (!el) return
    const update = () => {
      const w = el.clientWidth
      // 0 = detached or not laid out yet — scaling to 0 would hide the HUD entirely
      if (w === 0) return
      const n = Math.max(1, laps.length)
      // natural pill width 320px; N pills + (N-1) gaps of 8px between them
      const naturalW = n * 320 + (n - 1) * 8
      setHudScale(Math.min(1, w / naturalW))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [laps.length, loading])

  // Re-applied on a mode change and after every scene rebuild, since the meshes
  // are new each time
  useEffect(() => { applyLineMode(lineMode) }, [lineMode, sceneEpoch])

  // ── Mouse wheel zoom ───────────────────────────────────────────────────────
  // Re-attaches after the loading branch remounts the canvas, same as the HUD scaler
  useEffect(() => {
    const el = mountRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()   // don't scroll the panel behind the viewer
      if (cameraModeRef.current === 'track') {
        // Towards the spot it looks at or back from it, in steps that feel the
        // same at any height, stopping ten metres short of it
        const t = trackOrbitRef.current
        const next = Math.max(10 * t.metre, t.dist * Math.exp(e.deltaY * 0.0015))
        const cp = Math.cos(t.pitch), move = t.dist - next
        t.eyeX += -Math.sin(t.yaw) * cp * move
        t.eyeY += -Math.sin(t.pitch) * move
        t.eyeZ += -Math.cos(t.yaw) * cp * move
        return
      }
      const next = zoomRef.current * Math.exp(e.deltaY * 0.0012)
      zoomRef.current = Math.min(3, Math.max(0.35, next))
      // Scrolled back to where it started, the reset button goes away again
      syncCameraMoved()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [laps.length, loading, syncCameraMoved])

  // ── Middle mouse: free camera ──────────────────────────────────────────────
  // Held down and dragged, it takes the camera off its rails and swings it round
  // the car — from wherever the camera already was, so the view never jumps. It
  // stays free until another camera button is pressed.
  useEffect(() => {
    const el = mountRef.current
    if (!el) return

    let drag: { x: number; y: number; button: number } | null = null
    // What the middle mouse swings the track camera round, and how far off it is
    let pivot: { x: number; y: number; z: number; r: number } | null = null

    const toFree = () => {
      if (cameraModeRef.current === 'free' || cameraModeRef.current === 'track') return
      orbitRef.current.init = true
      cameraModeRef.current = 'free'
      setCameraMode('free')
      syncCameraMoved()
    }

    const move = (e: MouseEvent) => {
      if (!drag) return
      // The left button turns the view only once it is really dragged, so that
      // a mere click on the picture leaves the camera where it is
      if (drag.button === 0 && cameraModeRef.current !== 'free' && cameraModeRef.current !== 'track') {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return
        toFree()
      }
      if (cameraModeRef.current === 'track' && drag.button === 2) {
        // The ground follows the mouse: dragged right, the circuit moves right.
        // A pixel is as much ground as the view spans at the point it looks at.
        const t = trackOrbitRef.current
        const perPixel = t.view * 2 * Math.tan(22.5 * Math.PI / 180) / Math.max(1, el.clientHeight)
        const dx = (e.clientX - drag.x) * perPixel, dy = (e.clientY - drag.y) * perPixel
        // Screen right and screen up, laid flat on the ground; a view tipped
        // towards the horizon moves further per pixel up the screen
        const rightX = Math.cos(t.yaw), rightZ = -Math.sin(t.yaw)
        const upX = -Math.sin(t.yaw), upZ = -Math.cos(t.yaw)
        const tilt = 1 / Math.max(0.35, Math.sin(t.pitch))
        t.eyeX += -rightX * dx + upX * dy * tilt
        t.eyeZ += -rightZ * dx + upZ * dy * tilt
        drag = { x: e.clientX, y: e.clientY, button: drag.button }
        return
      }
      if (cameraModeRef.current === 'track' && drag.button === 0) {
        // Looking round from where it stands: dragged right it turns right,
        // dragged down it looks down — from nearly straight up to straight down
        const t = trackOrbitRef.current
        t.yaw -= (e.clientX - drag.x) * 0.004
        t.pitch = Math.max(-1.3, Math.min(1.52, t.pitch + (e.clientY - drag.y) * 0.004))
        drag = { x: e.clientX, y: e.clientY, button: drag.button }
        return
      }
      if (cameraModeRef.current === 'track') {
        // Swung round the spot it looked at when the drag began
        const t = trackOrbitRef.current
        t.yaw -= (e.clientX - drag.x) * 0.005
        t.pitch = Math.max(-0.3, Math.min(1.5, t.pitch + (e.clientY - drag.y) * 0.005))
        if (pivot) {
          const cp = Math.cos(t.pitch)
          t.eyeX = pivot.x + Math.sin(t.yaw) * cp * pivot.r
          t.eyeY = pivot.y + Math.sin(t.pitch) * pivot.r
          t.eyeZ = pivot.z + Math.cos(t.yaw) * cp * pivot.r
        }
        drag = { x: e.clientX, y: e.clientY, button: drag.button }
        return
      }
      const o = orbitRef.current
      o.yaw -= (e.clientX - drag.x) * 0.006
      // Stops short of straight overhead and of going under the circuit, where
      // there is nothing to see and the up vector flips
      o.pitch = Math.max(-0.2, Math.min(1.35, o.pitch + (e.clientY - drag.y) * 0.005))
      drag = { x: e.clientX, y: e.clientY, button: drag.button }
    }

    const up = (e: MouseEvent) => {
      if (!drag || e.button !== drag.button) return
      drag = null
      el.style.cursor = ''
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
    }

    const down = (e: MouseEvent) => {
      // Right mouse only moves the track camera, and the left only turns it —
      // and only on the picture itself, not on the buttons laid over it
      const trackCam = cameraModeRef.current === 'track'
      const pan = e.button === 2 && trackCam
      // In a layout where the scene is the whole window, the left button turns
      // the other cameras too
      const look = e.button === 0 && (trackCam || !!insetsRef.current) && (e.target as HTMLElement | null)?.tagName === 'CANVAS'
      if (e.button !== 1 && !pan && !look) return
      if (drag) return
      e.preventDefault()   // no middle-click autoscroll
      drag = { x: e.clientX, y: e.clientY, button: e.button }
      if (e.button === 1 && trackCam) {
        const t = trackOrbitRef.current, c = cameraTargetRef.current
        pivot = { x: c.x, y: c.y, z: c.z, r: Math.hypot(t.eyeX - c.x, t.eyeY - c.y, t.eyeZ - c.z) }
      }
      if (pan || look) {
        el.style.cursor = pan ? 'move' : 'grabbing'
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', up)
        return
      }
      // The track camera stays itself and turns; the others give way to the free one
      toFree()
      el.style.cursor = 'grabbing'
      document.addEventListener('mousemove', move)
      document.addEventListener('mouseup', up)
    }

    // Chrome raises autoscroll on auxclick even with mousedown defaulted away
    const aux = (e: MouseEvent) => { if (e.button === 1) e.preventDefault() }
    // No context menu at the end of a right-button drag in the track view
    const menu = (e: MouseEvent) => { if (cameraModeRef.current === 'track') e.preventDefault() }

    el.addEventListener('mousedown', down)
    el.addEventListener('auxclick', aux)
    el.addEventListener('contextmenu', menu)
    return () => {
      el.removeEventListener('mousedown', down)
      el.removeEventListener('auxclick', aux)
      el.removeEventListener('contextmenu', menu)
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', up)
      el.style.cursor = ''
    }
  }, [laps.length, loading, syncCameraMoved])

  // Everything the mouse can change about the view, back to how the viewer
  // opens: chase camera, no zoom, and the free camera's angles forgotten so it
  // starts from the chase position again rather than from where it was left
  const resetCamera = useCallback(() => {
    zoomRef.current = 1
    orbitRef.current = { yaw: 0, pitch: 0.25, radius: 0, init: true }
    // The track view goes back over the whole circuit
    trackOrbitRef.current.init = true
    cameraModeRef.current = 'chase'
    setCameraMode('chase')
    cameraMovedRef.current = false
    setCameraMoved(false)
  }, [])

  // A new selection starts from the rear camera at its usual distance, whatever
  // view the last one was left in
  const selectionKey = selectedLapKeys.join(',')
  useEffect(() => { resetCamera() }, [selectionKey, resetCamera])

  // ── Playback controls ──────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    if (playingRef.current) {
      // Pausing: immediately lock crosshair to current playback position
      // so the animate loop doesn't snap back to a stale crosshairTime
      const t = currentTimeRef.current
      crosshairRef.current = t
      setCrosshairTime(t)
      setCurrentT(t)
    }
    setPlaying(!playingRef.current)
  }, [setCrosshairTime])

  // P shows and hides the frame diagnostics — switched off. Uncomment this, the
  // long-task observer near the top and the overlay in the markup to have it
  // back; the measuring in the animation loop only runs while it is shown.
  // useEffect(() => {
  //   const onKey = (e: KeyboardEvent) => {
  //     if (e.code !== 'KeyP' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
  //     const t = e.target as HTMLElement | null
  //     if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  //     statsOnRef.current = !statsOnRef.current
  //     if (statsRef.current) {
  //       statsRef.current.hidden = !statsOnRef.current
  //       if (statsOnRef.current) statsRef.current.textContent = 'Messe…'
  //     }
  //   }
  //   window.addEventListener('keydown', onKey)
  //   return () => window.removeEventListener('keydown', onKey)
  // }, [])

  // W A S D, Q E and Shift fly the track camera (see the track branch of the
  // animation loop). Only while that camera is the one in use, and not while typing.
  useEffect(() => {
    const FLY = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight'])
    const keys = flyKeysRef.current
    const onDown = (e: KeyboardEvent) => {
      if (!FLY.has(e.code) || e.ctrlKey || e.metaKey || e.altKey) return
      if (cameraModeRef.current !== 'track') return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      e.preventDefault()
      keys.add(e.code)
    }
    const onUp = (e: KeyboardEvent) => { keys.delete(e.code) }
    // A key let go while the window was not listening would keep flying
    const clear = () => keys.clear()
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', clear)
      keys.clear()
    }
  }, [])

  // Space bar toggles playback while the 3D view is open — ignored while typing,
  // and preventDefault stops it from scrolling or re-triggering a focused button
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      e.preventDefault()
      togglePlay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay])

  // ── Remote control ─────────────────────────────────────────────────────────
  // What a layout with its own controls needs: the state it shows and the
  // handles it turns. See store/replay.ts.
  const seek = useCallback((t: number) => {
    currentTimeRef.current = t
    crosshairRef.current = t
    setCurrentT(t)
    setCrosshairTime(t)
  }, [setCrosshairTime])
  useEffect(() => {
    useReplayStore.getState().attach({
      togglePlay, seek, resetCamera,
      setPlaybackSpeed, setCameraMode, setLineMode,
    })
    return () => useReplayStore.getState().attach(null)
  }, [togglePlay, seek, resetCamera])
  useEffect(() => {
    useReplayStore.setState({
      playing, playbackSpeed, cameraMode, cameraMoved, lineMode,
      loadedKeys: loading ? [] : laps.map(l => l.lapKey),
      openWheel: !!laps[followIdx] && modelFor(laps[followIdx].lapKey).openWheel,
    })
  }, [playing, playbackSpeed, cameraMode, cameraMoved, lineMode, loading, laps, followIdx, modelFor])

  const pLap = laps[0]
  const tMin = pLap?.timestamps[0] ?? 0
  const tMax = pLap?.timestamps[pLap.timestamps.length - 1] ?? 1
  const lapDuration = tMax - tMin || 1
  const sliderVal = Math.round(((currentT - tMin) / lapDuration) * 1000)
  const sliderPct = sliderVal / 10  // 0–100, for CSS width/left
  // The range input is left to itself (see currentT): put it where the slider
  // was put by hand whenever that changes
  useEffect(() => {
    if (sliderInputRef.current) sliderInputRef.current.value = String(sliderVal)
  }, [sliderVal])

  const formatTime = (t: number) => {
    const s = Math.max(0, t - tMin)
    const m = Math.floor(s / 60)
    const sec = (s % 60).toFixed(1)
    return `${m}:${sec.padStart(4, '0')}`
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-background">
        <LoadingIndicator label={t('loading3d')} hint={t('loadingBig')} />
      </div>
    )
  }

  if (laps.length === 0) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-background px-4 text-center">
        <p className="text-xs text-muted-foreground">{t('need3dGps')}</p>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden">

      {/* Three.js canvas area — bg prevents flash before canvas mounts */}
      <div ref={mountRef} className="flex-1 min-h-0 relative overflow-hidden" style={{ backgroundColor: isDark ? '#1a1e2a' : '#9ec8e8' }}>

        {!sceneReady && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-background">
            <LoadingIndicator label={t('loading3d')} hint={t('loadingBig')} />
          </div>
        )}

        {/* Line colouring and camera, one row. Not stacked: the weather card
            sits directly underneath and swallowed the second row. */}
        {!bare && <div className="absolute top-2 right-2 flex gap-1 select-none">
          {(['lap', 'telemetry', 'delta'] as const).map(m => (
            <button key={m} onClick={() => setLineMode(m)}
              className={`lg-glass lg-btn text-[8px] font-bold px-1.5 py-0.5 ${lineMode === m ? 'lg-on' : ''}`}
              title={t(m === 'lap' ? 'lineByLap' : m === 'telemetry' ? 'lineByPedals' : 'lineByDelta')}>
              {m === 'lap' ? 'LAP' : m === 'telemetry' ? 'PEDALS' : 'DELTA'}
            </button>
          ))}
          <span className="w-2" />
          {(['chase', 'cockpit', 'front', 'tv', 'track'] as const).map(mode => (
            <button key={mode} onClick={() => setCameraMode(mode)}
              className={`lg-glass lg-btn text-[8px] font-bold px-1.5 py-0.5 ${cameraMode === mode ? 'lg-on' : ''}`}>
              {mode === 'chase' ? 'REAR'
                : mode === 'cockpit' ? (laps[followIdx] && modelFor(laps[followIdx].lapKey).openWheel ? 'HALO' : 'HOOD') :mode === 'front' ? 'FRONT' : mode === 'tv' ? 'TV' : 'TRACK'}
            </button>
          ))}
          {cameraMoved && (
            <button onClick={resetCamera} title={t('resetCamera')}
              className="lg-glass lg-btn text-[8px] font-bold px-1.5 py-0.5">
              RESET
            </button>
          )}
          <span className="w-2" />
          {/* Real track time: lit for the hour the session was run at */}
          <button onClick={() => setRealTime(v => !v)}
            title={sessionHour != null
              ? `Real track time${conditions?.timeOfDay ? ` — ${conditions.timeOfDay}` : ''}`
              : 'Real track time — this session reports no time of day'}
            className={`lg-glass lg-btn text-[8px] font-bold px-1.5 py-0.5 ${realTime ? 'lg-on' : ''}`}>
            REAL TIME
          </button>
        </div>}


        {/* Right-hand HUD column: the cards stack, so the tyre card follows the
            weather card's height instead of guessing an offset from the top */}
        {(!bare || bare.cards) && <div className={bare?.flat ? 'contents' : 'absolute top-9 right-2 flex flex-col gap-1.5 items-end'}
          style={bare && !bare.flat ? { top: bare.insets.top, right: bare.insets.right } : undefined}>

        {/* Tyres — temperature per band, tread left, and the driver aids.
            Shows the lap the camera follows; values are written straight to the
            DOM each frame like the rest of the HUD. */}
        {laps.length > 0 && (() => {
          const txt    = isDark ? 'rgba(255,255,255,0.96)' : 'rgba(15,23,42,0.95)'
          const dim    = isDark ? 'rgba(255,255,255,0.66)' : 'rgba(15,23,42,0.64)'
          if (bare?.flat) {
            const followed = laps[followIdx] ?? laps[0]
            return (
              <div className="pw-card is-tyres" style={{ borderTopColor: getLapColor(followed.colorIndex) }} data-testid="card-tyres">
                <button className="pw-card-head" onClick={() => setTyresOpen(o => !o)} aria-expanded={tyresOpen}>
                  <b>{t('tyres')}</b>
                  <span ref={absLampRef} className="pw-lamp ml-auto">ABS</span><span ref={spinLampRef} className="pw-lamp">SPIN</span>
                  <i className="pw-card-fold" />
                </button>
                {tyresOpen && <div className="pw-tyres">
                  {(['LF', 'RF', 'LR', 'RR'] as Corner[]).map(corner => (
                    <div key={corner}>
                      {/* Left, middle and right of the tyre; the colour stands as high as tread is left */}
                      <div className="pw-tyre">
                        {[0, 1, 2].map(b => (
                          <div key={b}>
                            <div ref={el => { tyreBandRefs.current[corner][b] = el }} />
                            <span ref={el => { tyreTempRefs.current[corner][b] = el }} className="x-num">—</span>
                          </div>
                        ))}
                      </div>
                      <div className="pw-tyre-wear"><span className="x-sub">{corner}</span><span ref={el => { tyreWearRefs.current[corner] = el }} className="x-num">—</span></div>
                    </div>
                  ))}
                </div>}
              </div>
            )
          }
          const tyre = (corner: Corner) => (
            <div className="flex flex-col items-center gap-0.5">
              <div className="text-[7px] font-bold tracking-widest" style={{ color: dim }}>{corner}</div>
              {/* Three bands across the tyre, in the car's own frame: left,
                  middle, right. Which of the outer two is the inside edge
                  depends on the side of the car, so they are not labelled
                  inner and outer.
                  Each band is a fixed box that the colour fills from the
                  bottom by however much tread is left, with the band's own
                  temperature centred on top. Filling rather than shrinking the
                  box keeps the figure readable on a worn tyre. */}
              <div className="flex gap-[1px]">
                {[0, 1, 2].map(b => (
                  <div key={b} className="relative overflow-hidden"
                    style={{ width: 17, height: 16, borderRadius: 3, background: 'rgba(20,20,20,0.85)' }}>
                    <div
                      ref={el => { tyreBandRefs.current[corner][b] = el }}
                      className="absolute inset-x-0 bottom-0"
                      style={{ height: 16, background: '#141414' }} />
                    <span
                      ref={el => { tyreTempRefs.current[corner][b] = el }}
                      className="absolute inset-0 flex items-center justify-center text-[7px] font-bold tabular-nums leading-none"
                      style={{ color: '#fff', textShadow: '0 0 2px rgba(0,0,0,0.95)' }}>—</span>
                  </div>
                ))}
              </div>
              <span ref={el => { tyreWearRefs.current[corner] = el }}
                className="text-[8px] font-semibold tabular-nums" style={{ color: txt }}>—</span>
            </div>
          )
          return (
            <div className="lg-glass lg-regular pointer-events-none select-none rounded-2xl overflow-hidden"
              style={{ order: 2, width: CARD_W }}>
              <button
                onClick={() => setTyresOpen(o => !o)}
                className="pointer-events-auto w-full flex items-center gap-1 px-2 py-1.5 cursor-pointer">
                <span className="text-[9px] font-bold tracking-wide" style={{ color: txt }}>{t('tyres')}</span>
                <span ref={absLampRef}
                  className="ml-auto text-[7px] font-bold tracking-widest px-1 rounded"
                  style={{ color: dim, background: 'transparent' }}>ABS</span>
                <span ref={spinLampRef}
                  className="text-[7px] font-bold tracking-widest px-1 rounded"
                  style={{ color: dim, background: 'transparent' }}>SPIN</span>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke={dim} strokeWidth="3"
                  strokeLinecap="round" strokeLinejoin="round" className="shrink-0"
                  style={{ transform: tyresOpen ? 'rotate(0deg)' : 'rotate(180deg)', transition: 'transform 150ms' }}>
                  <path d="M5 15l7-7 7 7" />
                </svg>
              </button>
              {tyresOpen && (
                <div className="grid grid-cols-2 gap-x-2 gap-y-2 px-2 pb-2 justify-items-center">
                  {tyre('LF')}{tyre('RF')}{tyre('LR')}{tyre('RR')}
                </div>
              )}
            </div>
          )
        })()}

        {/* Track & weather conditions — glass card, top-right below the camera buttons */}
        {conditions && (() => {
          const c = conditions
          const rain = c.precip ?? 0
          const sky  = c.skies != null ? (SKIES_KEYS[c.skies] ? t(SKIES_KEYS[c.skies]) : null) : c.weatherType
          const kind: 'sun' | 'partly' | 'cloud' | 'rain' =
            rain > 1 ? 'rain' : c.skies == null ? 'partly' : c.skies === 0 ? 'sun' : c.skies === 1 ? 'partly' : 'cloud'

          // Secondary readouts — only what the session actually reports
          const rows: [string, string][] = []
          if (c.humidity != null) rows.push([t('wHumidity'), `${Math.round(c.humidity)}%`])
          if (c.windVel  != null) {
            const dir = c.windDir != null
              ? ` ${COMPASS[Math.round((c.windDir % (Math.PI * 2)) / (Math.PI * 2) * 8) % 8]}`
              : ''
            rows.push([t('wWind'), `${speedFromKph(c.windVel * 3.6, units).toFixed(1)} ${speedUnit(units)}${dir}`])
          }
          if (c.precip != null) rows.push([t('wRain'), `${Math.round(c.precip)}%`])
          if (c.fog) rows.push([t('wFog'), `${Math.round(c.fog)}%`])
          if (c.wetness) rows.push([t('wSurface'), t(WETNESS_KEYS[c.wetness] ?? 'wetDry')])
          if (c.rubber) rows.push([t('wRubber'), c.rubber.replace(/ usage$/, '')])
          if (c.timeOfDay) rows.push([t('wTime'), c.timeOfDay])
          if (!rows.length && c.trackTemp == null && !sky) return null
          if (bare?.flat) return (
            <div className="pw-card is-weather" data-testid="card-weather">
              <button className="pw-card-head" onClick={() => setWeatherOpen(o => !o)} aria-expanded={weatherOpen} title={t('conditions')}>
                <WeatherIcon kind={kind} color="currentColor" />
                <b className="truncate">{sky ?? t('conditions')}</b>
                <i className="pw-card-fold ml-auto" />
              </button>
              {weatherOpen && <>
                {(c.trackTemp != null || c.airTemp != null) && <div className="pw-temps">
                  {([[t('track'), c.trackTemp], [t('wAir'), c.airTemp]] as const).map(([label, v]) => v != null && (
                    <div key={label}><span className="x-sub">{label}</span><span className="x-num">{tempFromC(v, units).toFixed(1)}<small>{tempUnit(units)}</small></span></div>
                  ))}
                </div>}
                {rows.length > 0 && <dl className="pw-card-rows">
                  {rows.map(([label, value]) => <div key={label}><dt className="x-sub">{label}</dt><dd>{value}</dd></div>)}
                </dl>}
              </>}
            </div>
          )

          const line   = isDark ? 'rgba(255,255,255,0.12)'  : 'rgba(15,23,42,0.12)'
          const txt    = isDark ? 'rgba(255,255,255,0.96)'  : 'rgba(15,23,42,0.95)'
          const dim    = isDark ? 'rgba(255,255,255,0.66)'  : 'rgba(15,23,42,0.64)'
          const accent = kind === 'rain' ? (isDark ? '#7dd3fc' : '#0ea5e9')
                       : kind === 'cloud' ? (isDark ? '#a1adc0' : '#64748b')
                       : (isDark ? '#fcd34d' : '#f59e0b')

          const temp = (label: string, v: number | null) => v == null ? null : (
            <div className="flex-1">
              <div className="text-[7px] font-bold tracking-[0.12em] uppercase leading-none mb-0.5" style={{ color: dim }}>{label} {tempUnit(units)}</div>
              <div className="text-[13px] font-black tabular-nums leading-none" style={{ color: txt }}>{tempFromC(v, units).toFixed(1)}°</div>
            </div>
          )

          return (
            <div className="lg-glass lg-regular pointer-events-none select-none rounded-2xl overflow-hidden"
              style={{ order: 1, width: weatherOpen ? CARD_W : 'auto' }}>

              {/* Header doubles as the collapse toggle — collapsed it keeps just the
                  glyph and the sky, so the sky stays visible without the full card */}
              <button
                onClick={() => setWeatherOpen(o => !o)}
                title={`${weatherOpen ? t('collapse') : t('expand')} — ${t('conditions')}`}
                className="pointer-events-auto w-full flex items-center gap-1.5 px-2 py-1.5 cursor-pointer">
                <WeatherIcon kind={kind} color={accent} />
                <span className="text-[9px] font-bold tracking-wide truncate" style={{ color: txt }}>
                  {sky ?? t('conditions')}
                </span>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke={dim} strokeWidth="3"
                  strokeLinecap="round" strokeLinejoin="round" className="ml-auto shrink-0"
                  style={{ transform: weatherOpen ? 'rotate(0deg)' : 'rotate(180deg)', transition: 'transform 150ms' }}>
                  <path d="M5 15l7-7 7 7" />
                </svg>
              </button>

              {weatherOpen && (<>
                {/* Temperatures — the two numbers that matter most, side by side */}
                {(c.trackTemp != null || c.airTemp != null) && (
                  <div className="flex gap-2 px-2 pb-1.5">
                    {temp(t('track'), c.trackTemp)}
                    {temp(t('wAir'), c.airTemp)}
                  </div>
                )}

                {rows.length > 0 && (
                  <>
                    <div style={{ height: 1, background: line }} />
                    <div className="grid gap-x-2 gap-y-0.5 px-2 py-1.5" style={{ gridTemplateColumns: 'auto auto' }}>
                      {rows.map(([label, value]) => (
                        <div key={label} className="contents">
                          <span className="text-[7px] font-bold tracking-[0.10em] uppercase self-center" style={{ color: dim }}>{label}</span>
                          <span className="text-[9px] font-semibold tabular-nums text-right whitespace-nowrap self-center" style={{ color: txt }}>{value}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>)}
            </div>
          )
        })()}

        </div>}

        {/* Frame diagnostics — toggled with P, written by the animation loop.
            Switched off, see the P key handler.
        <div ref={el => {
          statsRef.current = el
          if (el) el.hidden = !statsOnRef.current
        }}
          className="absolute left-2 pointer-events-none select-none rounded-md px-2 py-1 font-mono text-[10px] leading-snug"
          style={{ top: 132, background: 'rgba(10,12,16,0.72)', color: '#e8edf2', zIndex: 5 }} /> */}

        {/* Track minimap — top-left, bare SVG on canvas */}
        {!bare && trackMapData && (
          <div className="absolute top-2 left-2 pointer-events-none select-none">
            <svg width="120" height="120" viewBox="0 0 100 100">
              <path d={trackMapData.d}
                fill={isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'}
                stroke={isDark ? 'rgba(255,255,255,0.40)' : 'rgba(0,0,0,0.50)'}
                strokeWidth="1.6" strokeLinejoin="round" />
              <circle cx={trackMapData.startXY[0]} cy={trackMapData.startXY[1]} r="2.5"
                fill={isDark ? 'white' : '#334155'} opacity="0.55" />
              {laps.map((lap, li) => {
                if (lap.lat.length === 0) return null
                const [ix, iy] = trackMapData.toMapXY(lap.lat[0], lap.lon[0])
                return (
                  <circle key={lap.lapKey}
                    ref={el => { mapDotRefs.current[li] = el }}
                    cx={ix} cy={iy} r="4.5"
                    fill={getLapColor(lap.colorIndex)}
                    stroke={isDark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.3)'}
                    strokeWidth="1.2" />
                )
              })}
            </svg>
          </div>
        )}

        {/* HUD panels — natural-width pills centered via translateX, scaled to fit */}
        {!bare && laps.length > 0 && (
          <div className="absolute bottom-2 flex flex-row gap-2 pointer-events-none select-none"
            style={{
              left: '50%',
              transform: `translateX(-50%) scale(${hudScale})`,
              transformOrigin: 'bottom center',
            }}>
            {laps.map((lap, li) => {
              const lapColor = getLapColor(lap.colorIndex)
              const lapTime = lapTimes[li]
              const fmtLapTime = lapTime != null
                ? `${Math.floor(lapTime / 60)}:${(lapTime % 60).toFixed(3).padStart(6, '0')}`
                : null
              // Theme-aware color tokens
              const textMain = isDark ? 'rgba(255,255,255,1)'    : 'rgba(15,23,42,0.95)'
              const textDim  = isDark ? 'rgba(255,255,255,0.62)' : 'rgba(15,23,42,0.62)'
              const divCol   = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'
              const canvasBg = isDark ? 'rgba(0,0,0,0.18)'       : 'rgba(255,255,255,0.25)'
              const stripTxt = isDark ? 'rgba(255,255,255,0.95)' : 'rgba(15,23,42,0.95)'
              const stripSub = isDark ? 'rgba(255,255,255,0.72)' : 'rgba(15,23,42,0.72)'
              return (
                <div key={lap.lapKey} className="flex flex-col gap-0.5" style={{ width: 320 }}>

                  {/* Lap info strip — also picks which car the camera follows */}
                  <div
                    onClick={() => setFollowIdx(li)}
                    title={followIdx === li ? t('cameraFollows') : t('cameraFollow')}
                    className={`lg-glass lg-regular relative flex items-center gap-1.5 px-2 py-0.5 rounded-full pointer-events-auto ${
                      followIdx === li ? 'lg-ring' : 'cursor-pointer'
                    }`}
                    // The followed lap is outlined in its own colour
                    style={{ '--lg-ring': lapColor } as React.CSSProperties}>
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: lapColor }} />
                    <span className="text-[10px] font-bold tracking-wider uppercase" style={{ color: stripTxt }}>L{lap.lapNumber}</span>
                    {followIdx === li && (
                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke={lapColor} strokeWidth="2.4"
                        strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                        <path d="M2 7.5h11v9H2z" />
                        <path d="M13 11l8-4v10l-8-4z" />
                      </svg>
                    )}
                    {fmtLapTime && (
                      <span className="text-[10px] font-mono tabular-nums" style={{ color: stripSub }}>{fmtLapTime}</span>
                    )}
                    {/* Fuel — live tank level plus this lap's consumption, centred in the strip */}
                    {lap.fuel.length > 0 && (() => {
                      const used = lap.fuel[0] - lap.fuel[lap.fuel.length - 1]
                      return (
                        <span className="absolute left-1/2 -translate-x-1/2 flex items-baseline gap-1 whitespace-nowrap">
                          <span className="text-[10px] font-semibold tracking-wider uppercase" style={{ color: stripSub }}>{t('fuel')}</span>
                          <span ref={el => { hudFuelRefs.current[li] = el }}
                            className="text-[10px] font-bold tabular-nums" style={{ color: stripTxt }}>
                            {fuelFromL(lap.fuel[0], units).toFixed(1)} {fuelUnit(units)}
                          </span>
                          {used > 0.01 && (
                            <span className="text-[10px] tabular-nums" style={{ color: stripSub }}>−{fuelFromL(used, units).toFixed(2)}/lap</span>
                          )}
                        </span>
                      )
                    })()}
                    {li > 0 && (
                      <span ref={el => { hudDeltaRefs.current[li] = el }}
                        className="text-[10px] font-bold tabular-nums whitespace-nowrap ml-auto"
                        style={{ color: stripTxt }}>—</span>
                    )}
                  </div>

                  {/* Main pill */}
                  <div className="lg-glass lg-regular flex items-stretch rounded-2xl overflow-hidden"
                    style={{ borderTop: `2px solid ${lapColor}` }}>

                    {/* Left accent stripe */}
                    <div className="w-1 shrink-0" style={{ background: lapColor }} />

                    {/* Telemetry trace canvas */}
                    <div className="flex items-stretch shrink-0">
                      <span className="flex items-center justify-center font-bold tracking-widest uppercase px-0.5"
                        style={{ fontSize: 6, writingMode: 'vertical-rl', transform: 'rotate(180deg)', color: textDim }}>
                        {t('telemetry')}
                      </span>
                      <canvas ref={el => { hudTraceRefs.current[li] = el }}
                        width={120} height={68}
                        style={{ display: 'block', width: 120, height: 68, background: canvasBg }} />
                    </div>

                    {/* BRK + THR vertical bars — current-value bars, grow from bottom */}
                    <div className="flex gap-1 self-stretch shrink-0" style={{ padding: '10px 8px' }}>
                      <div style={{ width: 8, position: 'relative', background: isDark ? 'rgba(239,68,68,0.18)' : 'rgba(239,68,68,0.14)', borderRadius: 3, overflow: 'hidden' }}>
                        <div ref={el => { hudBrkRefs.current[li] = el }}
                          style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '0%', background: '#ef4444', borderRadius: 3 }} />
                      </div>
                      <div style={{ width: 8, position: 'relative', background: isDark ? 'rgba(34,197,94,0.18)' : 'rgba(34,197,94,0.14)', borderRadius: 3, overflow: 'hidden' }}>
                        <div ref={el => { hudThrRefs.current[li] = el }}
                          style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '0%', background: '#22c55e', borderRadius: 3 }} />
                      </div>
                    </div>

                    <div className="w-px self-stretch my-2 shrink-0" style={{ background: divCol }} />

                    {/* Gear (top) → kph label → Speed (bottom), fixed width so digit count doesn't shift layout */}
                    <div className="flex flex-col items-center justify-center shrink-0" style={{ width: 62, gap: 1 }}>
                      <span ref={el => { hudGearRefs.current[li] = el }}
                        className="font-black tabular-nums leading-none"
                        style={{ fontSize: 32, color: textMain, letterSpacing: '-0.02em' }}>1</span>
                      <span className="font-semibold tracking-widest uppercase leading-none"
                        style={{ fontSize: 8, color: textDim }}>{speedUnit(units)}</span>
                      <span ref={el => { hudSpeedRefs.current[li] = el }}
                        className="font-bold tabular-nums leading-none"
                        style={{ fontSize: 16, color: textMain }}>0</span>
                    </div>

                    <div className="w-px self-stretch my-2 shrink-0" style={{ background: divCol }} />

                    {/* Steering wheel — fills remaining space, wheel centered, angle pinned to bottom */}
                    <div className="flex-1 flex flex-col items-center px-1" style={{ minWidth: 48 }}>
                      <div className="flex-1 flex items-center justify-center">
                        <img
                          ref={el => { hudWheelRefs.current[li] = el }}
                          src="/moza-gs-v2p-steering-wheel-pc.webp"
                          alt="wheel" width={46} height={46}
                          className="object-contain" style={{ display: 'block' }}
                          draggable={false}
                        />
                      </div>
                      <span ref={el => { hudDegRefs.current[li] = el }}
                        className="tabular-nums leading-none"
                        style={{ fontSize: 9, color: textDim, paddingBottom: 4 }}>0°</span>
                    </div>

                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Playback controls bar — adapts to light/dark */}
      {!bare && <div className="shrink-0 bg-neutral-900 dark:bg-neutral-900 border-t select-none border-white/8 dark:border-white/8" style={isDark ? {} : { backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' }}>
        {/* Progress timeline. The part already played takes the accent colour —
            grey on grey said how far round the lap you were only by where the
            knob sat. */}
        <div className="group/seek relative h-5 px-3 pt-3">
          <div className="relative h-[4px] rounded-full" style={{ background: isDark ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.10)' }}>
            <div ref={sliderFillRef} className="absolute inset-y-0 left-0 rounded-full bg-primary transition-none" style={{ width: `${sliderPct}%` }} />
            <div ref={sliderKnobRef} className="absolute top-1/2 w-3 h-3 bg-primary rounded-full shadow-md pointer-events-none transition-transform group-hover/seek:scale-125"
              style={{
                left: `${sliderPct}%`, transform: 'translate(-50%, -50%)',
                boxShadow: `0 0 0 2px ${isDark ? 'rgba(20,22,28,0.9)' : 'rgba(255,255,255,0.95)'}, 0 1px 3px rgba(0,0,0,0.35)`,
              }} />
          </div>
          {/* Transparent range input layered on top for native drag */}
          <input ref={sliderInputRef} type="range" min={0} max={1000} defaultValue={sliderVal}
            onChange={e => {
              const pct = Number(e.target.value) / 1000
              const t = tMin + pct * lapDuration
              currentTimeRef.current = t
              setCurrentT(t)
              setCrosshairTime(t)
            }}
            className="absolute inset-0 w-full opacity-0 cursor-pointer"
          />
        </div>
        {/* Transport row. Three columns, the outer two equal: whatever the speed
            pill on the left and the clock on the right happen to measure, the
            play button stands in the middle of the viewer — flowing them in one
            row put it a clock's width off centre. */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 pt-1 pb-2.5"
          style={{ color: isDark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.6)' }}>

          {/* Speed */}
          <div className="justify-self-start flex items-center rounded-full border overflow-hidden"
            style={{ borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.10)' }}>
            <button
              onClick={() => { const i = SPEEDS.indexOf(playbackSpeed); if (i > 0) setPlaybackSpeed(SPEEDS[i - 1]) }}
              disabled={SPEEDS.indexOf(playbackSpeed) === 0}
              className="w-7 h-6 hover:bg-black/8 dark:hover:bg-white/10 transition-colors disabled:opacity-20 text-base font-bold flex items-center justify-center"
            >−</button>
            <span className="text-[11px] font-mono tabular-nums w-9 text-center opacity-70">{playbackSpeed}x</span>
            <button
              onClick={() => { const i = SPEEDS.indexOf(playbackSpeed); if (i < SPEEDS.length - 1) setPlaybackSpeed(SPEEDS[i + 1]) }}
              disabled={SPEEDS.indexOf(playbackSpeed) === SPEEDS.length - 1}
              className="w-7 h-6 hover:bg-black/8 dark:hover:bg-white/10 transition-colors disabled:opacity-20 text-base font-bold flex items-center justify-center"
            >+</button>
          </div>

          {/* Transport — skip, play, skip. Symmetrical, so its middle is the
              play button's middle. */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => { currentTimeRef.current = tMin; setCrosshairTime(tMin) }}
              className="w-8 h-8 rounded-full flex items-center justify-center opacity-60 hover:opacity-100 hover:bg-black/8 dark:hover:bg-white/10 transition-all"
              title={t('toStart')}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                <rect x="1.5" y="2" width="2" height="10" rx="0.5" />
                <path d="M5 7L12 2.5v9L5 7z" />
              </svg>
            </button>

            <button
              onClick={togglePlay}
              className="w-10 h-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg hover:brightness-110 active:scale-95 transition-all"
            >
              {playing ? (
                <svg width="14" height="14" viewBox="0 0 12 12" fill="currentColor">
                  <rect x="2" y="2" width="3" height="8" rx="0.75" />
                  <rect x="7" y="2" width="3" height="8" rx="0.75" />
                </svg>
              ) : (
                // Nudged right by a hair: a triangle centred on its bounding box
                // reads as sitting left of the middle of a circle
                <svg width="14" height="14" viewBox="0 0 12 12" fill="currentColor" style={{ marginLeft: 1.5 }}>
                  <path d="M3 2l7 4-7 4V2z" />
                </svg>
              )}
            </button>

            <button
              onClick={() => { currentTimeRef.current = tMax; setCrosshairTime(tMax) }}
              className="w-8 h-8 rounded-full flex items-center justify-center opacity-60 hover:opacity-100 hover:bg-black/8 dark:hover:bg-white/10 transition-all"
              title={t('toEnd')}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
                <rect x="10.5" y="2" width="2" height="10" rx="0.5" />
                <path d="M9 7L2 2.5v9L9 7z" />
              </svg>
            </button>
          </div>

          {/* Where you are, and how much lap there is */}
          <span className="justify-self-end text-[11px] font-mono tabular-nums whitespace-nowrap">
            <span ref={clockRef}>{formatTime(currentT)}</span>
            <span className="opacity-45"> / {formatTime(tMax)}</span>
          </span>
        </div>
      </div>}
    </div>
  )
}

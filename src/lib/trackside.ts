/** Everything beside the circuit that is built rather than grown: the barriers,
 *  tyre walls, advertising boards, grandstands, marshal posts and the start
 *  gantry.
 *
 *  All of it hangs off one idea — the fence line. It is worked out once per side
 *  from the road's edge and the gravel traps, cleaned of the loops an offset
 *  line throws inside a hairpin, and smoothed; the rest is placed along it or
 *  behind it. */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { barrierTextures, keepCutoutAtDistance, rng } from './sceneLook'

export interface TracksideContext {
  scene: THREE.Scene
  /** Centreline, closed loop, world units */
  pts: THREE.Vector3[]
  /** Unit vectors to the right of travel at each point (unbanked) */
  perp: THREE.Vector3[]
  /** Corner radius each side, and half the distance to other sections */
  radius: { pos: Float64Array; neg: Float64Array }
  clear: { pos: Float64Array; neg: Float64Array }
  /** Distance from the centreline to the painted edge, per side and point */
  edge: (side: number, i: number) => number
  /** Where each side has a gravel trap, and how far out it starts and ends */
  gravel: (side: number) => { s: number; e: number }[]
  gravelInner: (side: number, i: number) => number
  gravelWidth: number
  /** Outer edge of the flat apron the verge lays beside the road */
  apronOuter: number
  kerbWidth: number
  /** Signed curvature per point, 1/metre */
  curvature: Float32Array
  corners: { start: number; end: number; apex: number; side: number; curv: number }[]
  softOffset: (d: number, R: number) => number
  /** How far the road's banking raises (or drops) its edge on one side, which
   *  is the height the ground beside it keeps */
  lift: (side: number, i: number) => number
  /** The track's own surface, so pit roads and the lane look like the same tarmac.
   *  Its texture repeats in world units along planar coordinates. */
  roadMaterial?: THREE.Material
  /** Height of the terrain beyond the verge, world units */
  terrainAt: (x: number, z: number) => number
  M: number
  dark: boolean
  envMap: THREE.Texture | null
  anisotropy: number
  own: (t: THREE.Texture) => THREE.Texture
}

/** Ground something stands on, as a rectangle: centre, the unit axis of its
 *  length, and half its length and depth — for the woodland to keep off */
export interface Footprint { x: number; z: number; ux: number; uz: number; halfL: number; halfD: number }

/** Whether a point is on a footprint, with a margin all round */
export function onFootprint(f: Footprint, x: number, z: number, margin: number) {
  const dx = x - f.x, dz = z - f.z
  const along = dx * f.ux + dz * f.uz, across = -dx * f.uz + dz * f.ux
  return Math.abs(along) < f.halfL + margin && Math.abs(across) < f.halfD + margin
}

interface FenceRun {
  pts: THREE.Vector3[]       // evenly spaced along the fence
  station: number[]          // nearest centreline index for each
  inward: THREE.Vector3[]    // horizontal unit vector towards the track
  closed: boolean
}

const STEP_M = 2.5            // spacing of the cleaned fence line

/** Builds it all, and hands back where the fence stands at each point of each
 *  side, and the ground the buildings stand on — what else is placed beside the
 *  circuit keeps clear of both */
export function buildTrackside(ctx: TracksideContext): {
  fenceDist: Record<string, Float64Array>
  footprints: Footprint[]
  /** Per side and point, how far out the ground has to stay level with the road
   *  for what was built there — the verge keeps its flat apron at least this wide */
  flat: Record<string, Float64Array>
  /** The video walls' screens, for the viewer to put a picture on */
  videoScreens: THREE.Mesh[]
  /** The timing tower's board, for the viewer to write the running order on */
  timingBoard: TimingBoard | null
} {
  const fence: Record<string, FenceRun[]> = { '-1': [], '1': [] }
  /** How far out the fence stands at each centreline point, before cleaning */
  const fenceDist: Record<string, Float64Array> = {}

  for (const side of [-1, 1]) fenceDist[String(side)] = fenceDistances(ctx, side)

  const footprints: Footprint[] = []
  const flat: Record<string, Float64Array> = { '-1': new Float64Array(ctx.pts.length), '1': new Float64Array(ctx.pts.length) }
  // Garages first — the fence has to open where their roads cross it — then the
  // barrier, then the main grandstand across the straight from the garages
  const pits = buildPitBuilding(ctx, fenceDist, footprints, flat)
  const roads = pits ? buildPitRoads(ctx, fenceDist, footprints, flat, pits) : null
  const gap = roads ? roads.gap : () => false
  for (const side of [-1, 1])
    fence[String(side)] = fenceRuns(ctx, side, fenceDist[String(side)], i => gap(side, i))
  // The ground stays level out past the fence. Where another part of the
  // circuit crowds in, the verge used to start its slope short of the fence, and
  // the bank rose through the bottom of it.
  for (const side of [-1, 1]) {
    const f = flat[String(side)], d = fenceDist[String(side)]
    for (let i = 0; i < f.length; i++) f[i] = Math.max(f[i], d[i] + 2.5 * ctx.M)
  }
  if (roads) fence[String(roads.side)].push(...roads.fences)

  buildBarrier(ctx, fence)
  const tecpro = tecproStations(ctx)
  buildTecpro(ctx, fence, tecpro)
  buildTyreWalls(ctx, fence, tecpro)
  buildHoardings(ctx, fence)
  const stands = buildGrandstands(ctx, fenceDist, footprints, flat, pits)
  buildPaddock(ctx, footprints, flat, pits)
  const timingBoard = buildTimingTower(ctx, fenceDist, footprints, flat, pits)
  const videoScreens = buildVideoWalls(ctx, fenceDist, footprints, flat, pits, stands)
  buildRaceControl(ctx, fenceDist, footprints, flat, pits)
  buildFootbridges(ctx, fenceDist, footprints)
  buildMarshalPosts(ctx, fenceDist, footprints)
  buildRecovery(ctx, fenceDist, footprints, flat)
  buildSpectators(ctx, fenceDist, footprints, flat)
  buildFanHills(ctx, fenceDist, footprints, flat)
  buildServiceClutter(ctx, fenceDist, footprints, flat)
  // Car parks behind the main grandstands and behind the paddock
  const parks = stands.slice(0, 2).map(st => ({ ...st, dist: st.dist + 8 * ctx.M }))
  if (pits) parks.push({ i: pits.c, side: pits.side, dist: pits.back + 42 * ctx.M })
  buildCarParks(ctx, footprints, flat, parks)
  buildStartGantry(ctx)
  return { fenceDist, footprints, flat, videoScreens, timingBoard }
}

// ── The fence line ───────────────────────────────────────────────────────────

/** Off the kerb on the straights, behind the gravel at a corner, eased between */
function fenceDistances(ctx: TracksideContext, side: number) {
  const { pts, M } = ctx
  const n = pts.length
  const want = new Float64Array(n)
  for (let i = 0; i < n; i++) want[i] = ctx.edge(side, i) + ctx.kerbWidth + 8 * M
  for (const seg of ctx.gravel(side))
    for (let i = seg.s; i <= Math.min(seg.e, n - 1); i++)
      want[i] = Math.max(want[i], ctx.gravelInner(side, i) + ctx.gravelWidth + 2.5 * M)
  // Widest figure nearby, then averaged: out before the trap, back in after it
  const stepU = arcLength(pts) / n
  const EASE = Math.max(2, Math.round(40 * M / stepU))
  const wide = new Float64Array(n), out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let m = 0
    for (let k = -EASE; k <= EASE; k++) m = Math.max(m, want[(i + k + n) % n])
    wide[i] = m
  }
  for (let i = 0; i < n; i++) {
    let sum = 0
    for (let k = -EASE; k <= EASE; k++) sum += wide[(i + k + n) % n]
    out[i] = Math.min(sum / (2 * EASE + 1), ctx.apronOuter)
  }
  return out
}

function arcLength(pts: THREE.Vector3[]) {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    s += Math.hypot(b.x - a.x, b.z - a.z)
  }
  return s
}

/** The fence as smooth runs of evenly spaced points.
 *
 *  Offsetting a centreline inward round a hairpin gives a line that doubles back
 *  on itself — each point pushed out along its own perpendicular, and those
 *  perpendiculars cross before they reach the fence. Built point by point that
 *  was the zigzag. Here the backtracking points are dropped first, the line is
 *  respaced and smoothed, and only then checked against the road. */
function fenceRuns(ctx: TracksideContext, side: number, dist: Float64Array, gap: (i: number) => boolean = () => false): FenceRun[] {
  const { pts, perp, M } = ctx
  const n = pts.length
  const minFromRoad = (i: number) => ctx.edge(side, i) + ctx.kerbWidth + 2 * M

  // 1. Raw offset line, with the same limits as every strip beside the road
  const raw: ({ p: THREE.Vector3; i: number } | null)[] = []
  for (let i = 0; i < n; i++) {
    const R = side > 0 ? ctx.radius.pos[i] : ctx.radius.neg[i]
    const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
    const d = Math.min(ctx.softOffset(dist[i], R), cap - 1.5 * M)
    if (d < minFromRoad(i) || gap(i)) { raw.push(null); continue }
    const p = pts[i], pe = perp[i]
    raw.push({ p: new THREE.Vector3(p.x + pe.x * side * d, p.y + ctx.lift(side, i) - 0.13 * M, p.z + pe.z * side * d), i })
  }

  // 2. Unbroken stretches; one that runs through the start line is one stretch
  let runs: { p: THREE.Vector3; i: number }[][] = []
  let cur: { p: THREE.Vector3; i: number }[] = []
  for (const r of raw) {
    if (r) cur.push(r)
    else { if (cur.length > 2) runs.push(cur); cur = [] }
  }
  if (cur.length > 2) runs.push(cur)
  let loop = false
  if (runs.length === 1 && runs[0].length === n) loop = true
  else if (runs.length > 1 && runs[0][0].i === 0 && runs[runs.length - 1][runs[runs.length - 1].length - 1].i === n - 1)
    runs = [[...runs.pop()!, ...runs[0]], ...runs.slice(1)]

  const out: FenceRun[] = []
  for (const run of runs) {
    // 3. Drop points that do not move on along the track
    const kept: { p: THREE.Vector3; i: number }[] = [run[0]]
    for (let k = 1; k < run.length; k++) {
      const last = kept[kept.length - 1], q = run[k]
      const i = q.i
      const tx = pts[(i + 1) % n].x - pts[(i - 1 + n) % n].x, tz = pts[(i + 1) % n].z - pts[(i - 1 + n) % n].z
      const tl = Math.hypot(tx, tz) || 1
      const dx = q.p.x - last.p.x, dz = q.p.z - last.p.z
      const step = Math.hypot(dx, dz)
      if (step < 0.4 * M) continue
      if ((dx * tx + dz * tz) / tl < 0.3 * step) continue
      kept.push(q)
    }
    if (kept.length < 3) continue

    // 4. Respace evenly and smooth
    const closed = loop && runs.length === 1
    let line = respace(kept, STEP_M * M, closed)
    for (let pass = 0; pass < 8; pass++) {
      const m = line.length
      line = line.map((q, k) => {
        if (!closed && (k === 0 || k === m - 1)) return q
        const a = line[(k - 1 + m) % m], c = line[(k + 1) % m]
        return { p: new THREE.Vector3((a.p.x + 2 * q.p.x + c.p.x) / 4, q.p.y, (a.p.z + 2 * q.p.z + c.p.z) / 4), i: q.i }
      })
    }

    // 5. Nothing may end up on the road — of this section or any other
    const ok = line.map(q => {
      let best = Infinity, bi = 0
      for (let j = 0; j < n; j++) {
        const dd = (pts[j].x - q.p.x) ** 2 + (pts[j].z - q.p.z) ** 2
        if (dd < best) { best = dd; bi = j }
      }
      q.i = bi
      return Math.sqrt(best) >= minFromRoad(bi) - 0.5 * M
    })
    let piece: { p: THREE.Vector3; i: number }[] = []
    const flush = (isClosed: boolean) => {
      if (piece.length > 3) out.push(finishRun(ctx, piece, isClosed))
      piece = []
    }
    const allOk = ok.every(Boolean)
    line.forEach((q, k) => { if (ok[k]) piece.push(q); else flush(false) })
    flush(closed && allOk)
  }
  return out
}

function respace(src: { p: THREE.Vector3; i: number }[], step: number, closed: boolean) {
  const seq = closed ? [...src, src[0]] : src
  const out: { p: THREE.Vector3; i: number }[] = [{ p: seq[0].p.clone(), i: seq[0].i }]
  let carry = 0
  for (let k = 1; k < seq.length; k++) {
    const a = seq[k - 1], b = seq[k]
    const len = a.p.distanceTo(b.p)
    let t = step - carry
    while (t <= len) {
      const u = t / len
      out.push({ p: a.p.clone().lerp(b.p, u), i: u < 0.5 ? a.i : b.i })
      t += step
    }
    carry = len - (t - step)
  }
  if (closed && out.length > 1 && out[out.length - 1].p.distanceTo(out[0].p) < step * 0.5) out.pop()
  return out
}

function finishRun(ctx: TracksideContext, line: { p: THREE.Vector3; i: number }[], closed: boolean): FenceRun {
  const { pts } = ctx
  const m = line.length
  const inward = line.map((q, k) => {
    const a = line[closed ? (k - 1 + m) % m : Math.max(0, k - 1)].p
    const b = line[closed ? (k + 1) % m : Math.min(m - 1, k + 1)].p
    const t = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize()
    const nrm = new THREE.Vector3(-t.z, 0, t.x)
    const to = new THREE.Vector3(pts[q.i].x - q.p.x, 0, pts[q.i].z - q.p.z)
    return nrm.dot(to) < 0 ? nrm.negate() : nrm
  })
  return { pts: line.map(q => q.p), station: line.map(q => q.i), inward, closed }
}

// ── Guardrail and catch fence ────────────────────────────────────────────────

/** A vertical band along a run, between two heights above its foot, offset
 *  towards the track by `inset` and tipped towards it by `lean` at the top */
function band(run: FenceRun, M: number, h0: number, h1: number, opts: {
  inset?: number; lean?: number; vAcross?: boolean; uScale?: number
} = {}) {
  const { inset = 0, lean = 0, vAcross = false, uScale = 1 } = opts
  const seq = run.closed ? [...run.pts.keys(), 0] : [...run.pts.keys()]
  const pos = new Float32Array(seq.length * 6), uv = new Float32Array(seq.length * 4)
  const idx: number[] = []
  let along = 0
  seq.forEach((k, s) => {
    const q = run.pts[k], inn = run.inward[k]
    if (s > 0) along += q.distanceTo(run.pts[seq[s - 1]])
    const bx = q.x + inn.x * inset * M, bz = q.z + inn.z * inset * M
    pos.set([bx, q.y + h0 * M, bz, bx + inn.x * lean * M, q.y + h1 * M, bz + inn.z * lean * M], s * 6)
    const u = along / M * uScale
    uv.set(vAcross ? [u, 0, u, 1] : [u, h0, u, h1], s * 4)
    if (s < seq.length - 1) { const a = s * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2) }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

function buildBarrier(ctx: TracksideContext, fence: Record<string, FenceRun[]>) {
  const { scene, M, dark } = ctx
  const bt = barrierTextures(ctx.anisotropy)
  const railMap = ctx.own(bt.rail.clone()); railMap.repeat.set(1 / 4, 1); railMap.needsUpdate = true
  const wireMap = ctx.own(bt.wire.clone()); wireMap.repeat.set(0.9, 0.9); wireMap.needsUpdate = true

  const railMat = new THREE.MeshStandardMaterial({
    color: dark ? 0x8a8e94 : 0xd6dade, map: railMap, metalness: 0.7, roughness: 0.38,
    envMap: ctx.envMap, side: THREE.DoubleSide,
  })
  // Blended, not cut out: the fill between the wires is faintly grey, so the
  // fence reads as a screen at any distance instead of dissolving to nothing
  const wireMat = new THREE.MeshStandardMaterial({
    color: dark ? 0x8a9096 : 0xc2c8ce, map: wireMap, metalness: 0.35, roughness: 0.6,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  })
  // Its shadow is the wires alone
  const wireDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: wireMap, alphaTest: 0.5 })
  const postMat = new THREE.MeshStandardMaterial({ color: dark ? 0x34373b : 0x4d5156, metalness: 0.55, roughness: 0.45 })

  const add = (g: THREE.BufferGeometry, mat: THREE.Material, shadow = true) => {
    const mesh = new THREE.Mesh(g, mat)
    mesh.castShadow = shadow
    mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  }
  const railPosts: THREE.Matrix4[] = [], fencePosts: THREE.Matrix4[] = [], stays: THREE.Matrix4[] = []
  const q = new THREE.Quaternion(), s1 = new THREE.Vector3(1, 1, 1)

  for (const runs of Object.values(fence)) {
    for (const run of runs) {
      add(band(run, M, 0.42, 0.74, { vAcross: true }), railMat)
      add(band(run, M, 0.78, 1.10, { vAcross: true }), railMat)
      const wire = add(band(run, M, 1.2, 4.1, { inset: -0.25 }), wireMat)
      wire.customDepthMaterial = wireDepth
      wire.renderOrder = 1
      const top = add(band(run, M, 4.1, 4.7, { inset: -0.25, lean: 0.45 }), wireMat)
      top.customDepthMaterial = wireDepth
      top.renderOrder = 1
      // A rail along the top of the fence and one across the middle
      add(band(run, M, 4.08, 4.16, { inset: -0.25 }), postMat)
      add(band(run, M, 2.6, 2.66, { inset: -0.25 }), postMat)

      run.pts.forEach((p, k) => {
        const inn = run.inward[k]
        q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), inn)
        // Guardrail posts close together, fence posts at twice the spacing
        railPosts.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y + 0.4 * M, p.z), q, s1))
        if (k % 2 === 0) {
          const f = new THREE.Vector3(p.x - inn.x * 0.25 * M, p.y + 2.2 * M, p.z - inn.z * 0.25 * M)
          fencePosts.push(new THREE.Matrix4().compose(f, q, s1))
          // The arm the overhang hangs from
          const arm = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(-inn.z, 0, inn.x), Math.atan2(0.45, 0.6))
          const a = new THREE.Vector3(p.x - inn.x * 0.03 * M, p.y + 4.4 * M, p.z - inn.z * 0.03 * M)
          stays.push(new THREE.Matrix4().compose(a, arm, s1))
        }
      })
    }
  }
  const instanced = (geo: THREE.BufferGeometry, list: THREE.Matrix4[]) => {
    if (!list.length) return
    const inst = new THREE.InstancedMesh(geo, postMat, list.length)
    list.forEach((m, k) => inst.setMatrixAt(k, m))
    inst.castShadow = true
    inst.receiveShadow = true
    inst.computeBoundingSphere()
    scene.add(inst)
  }
  // Posts reach into the ground, which is never quite level with the fence line
  instanced(new THREE.BoxGeometry(0.1 * M, 1.3 * M, 0.16 * M), railPosts)
  instanced(new THREE.CylinderGeometry(0.07 * M, 0.08 * M, 4.9 * M, 10), fencePosts)
  instanced(new THREE.CylinderGeometry(0.04 * M, 0.04 * M, 0.75 * M, 6), stays)
}

// ── Tyre walls ───────────────────────────────────────────────────────────────

/** Stacks of tyres in front of the guardrail wherever there is a gravel trap,
 *  wrapped in the red and white belting real circuits bolt over them */
function buildTyreWalls(ctx: TracksideContext, fence: Record<string, FenceRun[]>, skip: Record<string, Uint8Array>) {
  const { scene, M, dark } = ctx
  const inGravel = (side: number) => {
    const set = new Uint8Array(ctx.pts.length)
    for (const seg of ctx.gravel(side)) for (let i = seg.s; i <= Math.min(seg.e, set.length - 1); i++) set[i] = 1
    return set
  }
  const cv = document.createElement('canvas')
  cv.width = 32; cv.height = 128
  {
    const c2 = cv.getContext('2d')!
    // Three tyres high: a band of belt each, with a dark gap where two meet
    c2.fillStyle = '#ffffff'; c2.fillRect(0, 0, 32, 128)
    for (let k = 0; k < 3; k++) {
      const y = k * 128 / 3
      const g = c2.createLinearGradient(0, y, 0, y + 128 / 3)
      g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(0.18, 'rgba(0,0,0,0)')
      g.addColorStop(0.82, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.55)')
      c2.fillStyle = g; c2.fillRect(0, y, 32, 128 / 3)
    }
  }
  const tex = ctx.own(new THREE.CanvasTexture(cv))
  tex.colorSpace = THREE.SRGBColorSpace
  const geo = new THREE.CylinderGeometry(0.33 * M, 0.33 * M, 0.78 * M, 12)
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 })
  const red = new THREE.Color(dark ? 0x8a1414 : 0xc81e1e), white = new THREE.Color(dark ? 0x9a9a9a : 0xeeeeee)

  const mats: THREE.Matrix4[] = [], cols: THREE.Color[] = []
  for (const [key, runs] of Object.entries(fence)) {
    const gravel = inGravel(Number(key))
    // Where foam blocks stand instead
    for (let i = 0; i < gravel.length; i++) if (skip[key][i]) gravel[i] = 0
    for (const run of runs) {
      let along = 0
      run.pts.forEach((p, k) => {
        if (k > 0) along += p.distanceTo(run.pts[k - 1])
        if (!gravel[run.station[k]]) return
        const inn = run.inward[k]
        // Four to a fence step, which puts them shoulder to shoulder
        const next = run.pts[Math.min(k + 1, run.pts.length - 1)]
        for (let t = 0; t < 4; t++) {
          const u = t / 4
          const x = p.x + (next.x - p.x) * u + inn.x * 0.55 * M
          const z = p.z + (next.z - p.z) * u + inn.z * 0.55 * M
          mats.push(new THREE.Matrix4().makeTranslation(x, p.y + 0.39 * M, z))
          const stripe = Math.floor((along + u * STEP_M * M) / (3 * M))
          cols.push(stripe % 2 ? red : white)
        }
      })
    }
  }
  if (!mats.length) return
  const inst = new THREE.InstancedMesh(geo, mat, mats.length)
  mats.forEach((m, k) => { inst.setMatrixAt(k, m); inst.setColorAt(k, cols[k]) })
  inst.castShadow = true
  inst.receiveShadow = true
  inst.computeBoundingSphere()
  scene.add(inst)
}

// ── Advertising boards ───────────────────────────────────────────────────────

/** Boards along the guardrail and on the grandstands: the app's own branding,
 *  in eight designs on one shared frame, so any order of them reads as one band.
 *  Laid out four across and two down, each five times as wide as it is tall —
 *  the shape of a board — so nothing is stretched:
 *    0  logo and SIM RACING ENGINEER, blue    4  DATA · PACE · SETUP, white
 *    1  SCHMIDIIII, black                     5  the name between logos, blue
 *    2  the logo alone, light blue            6  the name on a panel, black
 *    3  SRE between chevrons, white           7  chevrons only, light blue */
const ATLAS_COLS = 4, ATLAS_ROWS = 2
const CELL_W = 1024, CELL_H = 205
const BLUE = '#1a6fc4', BLUE_DARK = '#155aa2', TEAL = '#3fd0c9'

/** Boards come in runs of one colour — four to seven of a kind, then the
 *  next colour — the way a circuit lets its stretches to one sponsor at a time.
 *  Blue most often. Within a run the colour's two designs take turns. Returns
 *  a function giving the next board's design each time it is called. */
function hoardingSequence(rand: () => number) {
  // Designs by colourway — see SCHEME_OF in paintHoardings
  const BY_COLOUR = [[0, 5], [1, 6], [2, 7], [3, 4]]
  const COLOUR_WEIGHT = [0.4, 0.2, 0.2, 0.2]
  let colour = 0, left = 0, turn = 0
  return () => {
    if (left <= 0) {
      let next = colour
      while (next === colour) {
        const r = rand()
        let acc = 0
        next = 0
        for (let k = 0; k < COLOUR_WEIGHT.length; k++) { acc += COLOUR_WEIGHT[k]; if (r < acc) { next = k; break } }
      }
      colour = next
      left = 4 + Math.floor(rand() * 4)
      turn = Math.floor(rand() * 2)
    }
    left--
    const pair = BY_COLOUR[colour]
    return pair[turn++ % 2]
  }
}

/** Texture coordinates of a design: u across it (t 0…1), and its row's v range */
function hoardingUV(design: number, t: number) {
  const col = design % ATLAS_COLS, row = Math.floor(design / ATLAS_COLS)
  // The canvas is flipped on upload, so its top row is the top of v
  return {
    u: (col + 0.002 + 0.996 * t) / ATLAS_COLS,
    v0: 1 - (row + 1) / ATLAS_ROWS + 0.004,
    v1: 1 - row / ATLAS_ROWS - 0.004,
  }
}

let logoLoad: Promise<HTMLImageElement | null> | null = null
function loadLogo() {
  logoLoad ??= new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = '/LogoSRE.png'
  })
  return logoLoad
}

/** The logo with a white sticker edge round its silhouette, as it is printed */
function stickered(img: HTMLImageElement, size: number) {
  const pad = Math.round(size * 0.05)
  const cv = document.createElement('canvas')
  cv.width = cv.height = size + pad * 2
  const c = cv.getContext('2d')!
  const shape = document.createElement('canvas')
  shape.width = shape.height = size
  const s = shape.getContext('2d')!
  s.drawImage(img, 0, 0, size, size)
  s.globalCompositeOperation = 'source-in'
  s.fillStyle = '#ffffff'
  s.fillRect(0, 0, size, size)
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2
    c.drawImage(shape, pad + Math.cos(ang) * pad * 0.8, pad + Math.sin(ang) * pad * 0.8)
  }
  c.drawImage(img, pad, pad, size, size)
  return cv
}

function paintHoardings(c: CanvasRenderingContext2D, logo: HTMLImageElement | null) {
  const font = (size: number) => `900 ${size}px "Montserrat", "Arial Black", "Segoe UI Black", system-ui, sans-serif`
  const designs: (() => void)[] = []
  const MID = CELL_W / 2

  // Drawn in a cell's own coordinates and clipped to it
  let X = 0, Y = 0
  // The board's colours: set per design below, read by the helpers
  let FG = '#ffffff', LINE = 'rgba(255,255,255,0.9)'
  const text = (s: string, x: number, y: number, size: number, maxW: number, colour = FG, italic = false) => {
    c.font = font(size)
    c.textBaseline = 'middle'; c.textAlign = 'center'
    const fit = Math.min(1, maxW / c.measureText(s).width)
    c.save(); c.translate(X + x, Y + y)
    if (italic) c.transform(1, 0, -0.18, 1, 0, 0)
    c.scale(fit, 1)
    c.fillStyle = colour
    c.fillText(s, 0, 0)
    c.restore()
  }
  const sticker = (cx: number, scale = 0.72) => {
    if (!logo) return 0
    const st = stickered(logo, CELL_H * scale)
    c.drawImage(st, X + cx - st.width / 2, Y + (CELL_H - st.height) / 2)
    return st.width
  }
  const chevrons = (x: number, count: number, dir: 1 | -1, colour: string) => {
    c.strokeStyle = colour; c.lineWidth = 12; c.lineJoin = 'miter'
    for (let k = 0; k < count; k++) {
      const cx = X + x + dir * k * 40
      c.beginPath()
      c.moveTo(cx - dir * 16, Y + CELL_H * 0.34); c.lineTo(cx + dir * 16, Y + CELL_H * 0.5); c.lineTo(cx - dir * 16, Y + CELL_H * 0.66)
      c.stroke()
    }
  }

  // Every board is the same frame — the blue, a white line near the top and
  // bottom, a teal one along the foot — running edge to edge, so boards in any
  // order read as one continuous band. What differs sits in the middle, clear
  // of both ends.
  // 0 — logo and SIM RACING ENGINEER
  designs.push(() => {
    sticker(MID - 250)
    text('SIM RACING', MID + 90, CELL_H * 0.36, 70, 440)
    text('ENGINEER', MID + 90, CELL_H * 0.66, 70, 440)
  })
  // 1 — SCHMIDIIII
  designs.push(() => {
    text('SCHMIDIIII', MID, CELL_H * 0.52, 118, 620, FG, true)
  })
  // 2 — the logo alone
  designs.push(() => {
    sticker(MID, 0.78)
    c.fillStyle = LINE
    c.fillRect(X + MID - 300, Y + CELL_H * 0.5 - 3, 180, 6)
    c.fillRect(X + MID + 120, Y + CELL_H * 0.5 - 3, 180, 6)
  })
  // 3 — the monogram between chevrons
  designs.push(() => {
    chevrons(MID - 150, 3, 1, TEAL)
    chevrons(MID + 150, 3, -1, TEAL)
    text('SRE', MID, CELL_H * 0.53, 120, 180, FG, true)
  })
  // 4 — the slogan
  designs.push(() => {
    text('DATA  ·  PACE  ·  SETUP', MID, CELL_H * 0.52, 80, 700)
  })
  // 5 — the name on one line, a logo either side
  designs.push(() => {
    sticker(MID - 390, 0.6)
    sticker(MID + 390, 0.6)
    text('SIM RACING ENGINEER', MID, CELL_H * 0.52, 66, 600)
  })
  // 6 — a panel in the middle, the name on it
  designs.push(() => {
    c.fillStyle = FG
    const w = 620, h = CELL_H * 0.56
    c.beginPath()
    c.roundRect(X + MID - w / 2, Y + (CELL_H - h) / 2, w, h, 14)
    c.fill()
    text('SIM RACING ENGINEER', MID, CELL_H * 0.52, 62, w - 60, PANEL_TEXT)
  })
  // 7 — arrows only, a quiet board between the others
  designs.push(() => {
    chevrons(MID - 100, 6, 1, LINE)
  })

  // Four colourways — blue, black, white, light blue — spread over the eight
  // designs. The layout of the frame is the same on all of them, and the teal
  // foot line and the dark edges run through unchanged, so neighbours of any
  // colour still join up.
  const SCHEMES = [
    { top: BLUE, bottom: BLUE_DARK, fg: '#ffffff', line: 'rgba(255,255,255,0.9)', panelText: BLUE },
    { top: '#16191e', bottom: '#0b0d10', fg: '#ffffff', line: 'rgba(255,255,255,0.85)', panelText: '#0b0d10' },
    { top: '#ffffff', bottom: '#e6ebf1', fg: BLUE, line: BLUE, panelText: '#ffffff' },
    { top: '#8ec9f0', bottom: '#72b4e2', fg: '#0f2a4a', line: '#0f2a4a', panelText: '#8ec9f0' },
  ]
  const SCHEME_OF = [0, 1, 3, 2, 2, 0, 1, 3]
  let PANEL_TEXT = BLUE
  designs.forEach((draw, d) => {
    X = (d % ATLAS_COLS) * CELL_W
    Y = Math.floor(d / ATLAS_COLS) * CELL_H
    const sc = SCHEMES[SCHEME_OF[d]]
    FG = sc.fg; LINE = sc.line; PANEL_TEXT = sc.panelText
    c.save()
    c.beginPath(); c.rect(X, Y, CELL_W, CELL_H); c.clip()
    // The shared frame
    const g = c.createLinearGradient(0, Y, 0, Y + CELL_H)
    g.addColorStop(0, sc.top); g.addColorStop(1, sc.bottom)
    c.fillStyle = g
    c.fillRect(X, Y, CELL_W, CELL_H)
    c.fillStyle = sc.line
    c.fillRect(X, Y + 12, CELL_W, 5)
    c.fillRect(X, Y + CELL_H - 30, CELL_W, 5)
    c.fillStyle = TEAL
    c.fillRect(X, Y + CELL_H - 18, CELL_W, 10)
    draw()
    c.fillStyle = 'rgba(0,0,0,0.25)'
    c.fillRect(X, Y, CELL_W, 4)
    c.fillRect(X, Y + CELL_H - 5, CELL_W, 5)
    c.restore()
  })
}

function hoardingAtlas() {
  const cv = document.createElement('canvas')
  cv.width = CELL_W * ATLAS_COLS; cv.height = CELL_H * ATLAS_ROWS
  const c = cv.getContext('2d')!
  paintHoardings(c, null)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  // The logo arrives a moment later; the boards are redrawn with it
  void loadLogo().then(img => {
    if (!img) return
    c.clearRect(0, 0, cv.width, cv.height)
    paintHoardings(c, img)
    t.needsUpdate = true
  })
  return t
}

function buildHoardings(ctx: TracksideContext, fence: Record<string, FenceRun[]>) {
  const { scene, M } = ctx
  const n = ctx.pts.length
  const pos: number[] = [], uv: number[] = [], idx: number[] = []
  const hash = (a: number) => { const x = Math.sin(a * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
  for (const [key, runs] of Object.entries(fence)) {
    const side = Number(key)
    const gravel = new Uint8Array(n)
    for (const seg of ctx.gravel(side)) for (let i = seg.s; i <= Math.min(seg.e, n - 1); i++) gravel[i] = 1
    for (const run of runs) {
      const BOARD = 2                       // fence steps per board — five metres
      let seed = (run.station[0] ?? 0) * 13 + side * 7 + 1
      const nextBoard = hoardingSequence(() => hash(seed++))
      for (let k = 0; k + BOARD < run.pts.length; k += BOARD) {
        const st = run.station[k]
        // Straights only, and in blocks: some stretches carry boards, some not
        if (gravel[st] || Math.abs(ctx.curvature[st]) > 1 / 250) continue
        const block = Math.floor(st / 40)
        if (hash(block * 3 + side) < 0.45) continue
        const design = nextBoard()
        const base = pos.length / 3
        // Reads left to right from the track: facing the board, the viewer's
        // right is (inward.z, -inward.x). A run heading the other way flips it.
        const p0 = run.pts[k], p1 = run.pts[k + BOARD], inn0 = run.inward[k]
        const flip = (p1.x - p0.x) * inn0.z - (p1.z - p0.z) * inn0.x < 0
        for (let s = 0; s <= BOARD; s++) {
          const p = run.pts[k + s], inn = run.inward[k + s]
          const x = p.x + inn.x * 0.12 * M, z = p.z + inn.z * 0.12 * M
          pos.push(x, p.y + 0.15 * M, z, x, p.y + 1.15 * M, z)
          const t = flip ? 1 - s / BOARD : s / BOARD
          const { u, v0, v1 } = hoardingUV(design, t)
          uv.push(u, v0, u, v1)
        }
        for (let s = 0; s < BOARD; s++) {
          const a = base + s * 2
          idx.push(a, a + 1, a + 3, a, a + 3, a + 2)
        }
      }
    }
  }
  if (!idx.length) return
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  const atlas = ctx.own(hoardingAtlas())
  atlas.anisotropy = ctx.anisotropy
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.55, side: THREE.DoubleSide }))
  mesh.castShadow = true
  mesh.receiveShadow = true
  scene.add(mesh)
}

// ── Structural helpers ───────────────────────────────────────────────────────

/** Steel tubes between pairs of points, as one instanced mesh. A unit cylinder
 *  along Y is stretched, turned and placed per member — the only way a lattice
 *  of a few hundred members stays one draw call. */
function members(list: [THREE.Vector3, THREE.Vector3, number][], mat: THREE.Material, sides = 6) {
  const geo = new THREE.CylinderGeometry(1, 1, 1, sides)
  const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length))
  const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), mid = new THREE.Vector3()
  const q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4()
  list.forEach(([a, b, r], k) => {
    dir.subVectors(b, a)
    const len = dir.length()
    q.setFromUnitVectors(up, dir.normalize())
    mid.addVectors(a, b).multiplyScalar(0.5)
    s.set(r, len, r)
    inst.setMatrixAt(k, m.compose(mid, q, s))
  })
  inst.count = list.length
  inst.castShadow = true
  inst.receiveShadow = true
  inst.computeBoundingSphere()
  return inst
}

/** Two points of a box truss's four chords, with rings and a diagonal on every
 *  face of every bay. `a` and `b` are the ends of its centreline; `across` and
 *  `upv` are unit vectors spanning its section. */
function truss(out: [THREE.Vector3, THREE.Vector3, number][], a: THREE.Vector3, b: THREE.Vector3,
  across: THREE.Vector3, upv: THREE.Vector3, half: number, bay: number, rChord: number, rWeb: number) {
  const len = a.distanceTo(b)
  const bays = Math.max(1, Math.round(len / bay))
  const corner = (t: number, i: number) => {
    const sx = i === 0 || i === 3 ? -1 : 1, sy = i < 2 ? -1 : 1
    return a.clone().lerp(b, t).addScaledVector(across, sx * half).addScaledVector(upv, sy * half)
  }
  for (let c = 0; c < 4; c++) out.push([corner(0, c), corner(1, c), rChord])
  for (let k = 0; k <= bays; k++) {
    const t = k / bays
    for (let c = 0; c < 4; c++) out.push([corner(t, c), corner(t, (c + 1) % 4), rWeb])
    if (k < bays) {
      const t2 = (k + 1) / bays
      for (let c = 0; c < 4; c++) {
        // Alternating, so the diagonals zigzag down each face
        const flip = (k + c) % 2 === 0
        out.push([corner(flip ? t : t2, c), corner(flip ? t2 : t, (c + 1) % 4), rWeb])
      }
    }
  }
}

function canvasTexture(w: number, h: number, paint: (c: CanvasRenderingContext2D) => void, repeat = false) {
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  // Kept in main memory: `weather` reads the painting back, and fetching each of
  // them from the graphics card held up the loading
  paint(cv.getContext('2d', { willReadFrequently: true })!)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

// ── Grandstands ──────────────────────────────────────────────────────────────

/** Seated spectators, eight of them side by side on transparency: legs, shirt,
 *  arms, head and hair, in different clothes and poses. Each instance of the
 *  crowd shows one cell. */
function spectatorAtlas() {
  const CELL_W = 64, CELL_H = 128, COUNT = 8
  return canvasTexture(CELL_W * COUNT, CELL_H, c => {
    const r = rng(113)
    const shirts = ['#c62828', '#1565c0', '#f9a825', '#2e7d32', '#eeeeee', '#212121', '#ef6c00', '#6a1b9a']
    const skins = ['#f1c7a5', '#d9a47c', '#a86f4c', '#6e4630']
    const hair = ['#2b1d14', '#5a3a22', '#b08a4a', '#1a1a1a', '#8a8a8a']
    for (let k = 0; k < COUNT; k++) {
      const x0 = k * CELL_W, cx = x0 + CELL_W / 2
      const shirt = shirts[k]
      const skin = skins[Math.floor(r() * skins.length)]
      // Legs, bent over the seat edge
      c.fillStyle = ['#2c3e50', '#37474f', '#4e342e', '#1f2a44'][k % 4]
      c.fillRect(cx - 13, 92, 11, 34); c.fillRect(cx + 2, 92, 11, 34)
      // Torso and shoulders
      c.fillStyle = shirt
      c.beginPath()
      c.moveTo(cx - 18, 96); c.lineTo(cx - 16, 58); c.quadraticCurveTo(cx, 50, cx + 16, 58)
      c.lineTo(cx + 18, 96); c.closePath(); c.fill()
      // Arms: down, one raised, or both raised in a cheer
      c.strokeStyle = shirt; c.lineWidth = 8; c.lineCap = 'round'
      const pose = k % 3
      const arm = (sx: number, raised: boolean) => {
        c.beginPath(); c.moveTo(cx + sx * 15, 62)
        if (raised) c.lineTo(cx + sx * 22, 30)
        else c.lineTo(cx + sx * 19, 92)
        c.stroke()
        c.fillStyle = skin
        c.beginPath(); c.arc(cx + sx * (raised ? 22 : 19), raised ? 27 : 95, 4.5, 0, Math.PI * 2); c.fill()
      }
      arm(-1, pose === 2); arm(1, pose >= 1)
      // Head and hair (or a cap)
      c.fillStyle = skin
      c.beginPath(); c.arc(cx, 40, 11, 0, Math.PI * 2); c.fill()
      c.fillStyle = r() < 0.35 ? shirts[(k + 3) % COUNT] : hair[Math.floor(r() * hair.length)]
      c.beginPath(); c.arc(cx, 36, 11.5, Math.PI, Math.PI * 2); c.fill()
    }
  })
}

// ── Building textures ────────────────────────────────────────────────────────

/** Grime over a painted canvas: soft vertical streaks where rain runs down,
 *  darker along the bottom, a fine speckle — what makes a surface look built
 *  and lived in rather than drawn */
function weather(c: CanvasRenderingContext2D, W: number, H: number, seed: number, amount = 1) {
  const r = rng(seed)
  for (let k = 0; k < 60 * amount; k++) {
    const x = r() * W, w = 2 + r() * 10, y0 = r() * H * 0.6, len = H * (0.1 + r() * 0.5)
    const g = c.createLinearGradient(0, y0, 0, y0 + len)
    g.addColorStop(0, `rgba(40,36,30,${0.06 * amount})`); g.addColorStop(1, 'rgba(40,36,30,0)')
    c.fillStyle = g; c.fillRect(x, y0, w, len)
  }
  const foot = c.createLinearGradient(0, H * 0.8, 0, H)
  foot.addColorStop(0, 'rgba(30,28,24,0)'); foot.addColorStop(1, `rgba(30,28,24,${0.18 * amount})`)
  c.fillStyle = foot; c.fillRect(0, H * 0.8, W, H * 0.2)
  const img = c.getImageData(0, 0, W, H)
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 14 * amount
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n
  }
  c.putImageData(img, 0, 0)
}

/** Board-marked concrete: the joints of the formwork, a mottle of wetter and
 *  drier patches, pores and a few stains. Near white; the material tints it. */
function concreteTexture(seed = 7) {
  return canvasTexture(512, 512, c => {
    const S = 512, r = rng(seed)
    c.fillStyle = '#e6e3dc'; c.fillRect(0, 0, S, S)
    for (let k = 0; k < 260; k++) {
      const x = r() * S, y = r() * S, rad = 10 + r() * 60
      const g = c.createRadialGradient(x, y, 0, x, y, rad)
      const d = r() < 0.5 ? '120,114,104' : '255,252,246'
      g.addColorStop(0, `rgba(${d},${0.05 + r() * 0.06})`); g.addColorStop(1, `rgba(${d},0)`)
      c.fillStyle = g; c.fillRect(x - rad, y - rad, rad * 2, rad * 2)
    }
    // Formwork joints and tie holes
    c.fillStyle = 'rgba(90,86,78,0.35)'
    for (let y = 0; y < S; y += 128) c.fillRect(0, y, S, 2)
    for (let x = 0; x < S; x += 256) c.fillRect(x, 0, 2, S)
    c.fillStyle = 'rgba(60,56,50,0.5)'
    for (let y = 64; y < S; y += 128) for (let x = 64; x < S; x += 128) { c.beginPath(); c.arc(x, y, 3, 0, Math.PI * 2); c.fill() }
    for (let k = 0; k < 2500; k++) {
      c.fillStyle = `rgba(70,66,60,${0.15 + r() * 0.3})`
      c.fillRect(r() * S, r() * S, 1 + r() * 1.5, 1 + r() * 1.5)
    }
    weather(c, S, S, seed + 3, 0.7)
  }, true)
}

/** Profiled metal cladding: trapezoidal ribs lit on one flank and shaded on
 *  the other, a panel joint now and then, fasteners in rows and dirt collected
 *  at the foot of each rib */
function claddingTexture() {
  return canvasTexture(512, 512, c => {
    const S = 512, RIB = 32
    for (let x = 0; x < S; x++) {
      const p = (x % RIB) / RIB
      // Crest, flank, trough, flank
      const L = p < 0.25 ? 232 : p < 0.35 ? 250 - (p - 0.25) * 600 : p < 0.85 ? 196 : 196 + (p - 0.85) * 240
      c.fillStyle = `rgb(${L},${L + 2},${L + 5})`
      c.fillRect(x, 0, 1, S)
    }
    c.fillStyle = 'rgba(70,74,80,0.55)'
    for (let y = 0; y < S; y += 256) c.fillRect(0, y, S, 3)
    c.fillStyle = 'rgba(60,64,70,0.6)'
    for (let y = 30; y < S; y += 128) for (let x = RIB * 0.55; x < S; x += RIB) { c.beginPath(); c.arc(x, y, 2, 0, Math.PI * 2); c.fill() }
    weather(c, S, S, 41, 0.9)
  }, true)
}

/** Corrugated roof sheeting: rounded waves, overlaps every few metres, a
 *  bloom of dirt and some rust along the laps */
function roofTexture() {
  return canvasTexture(256, 256, c => {
    const S = 256, r = rng(59)
    for (let x = 0; x < S; x++) {
      const L = 200 + 40 * Math.cos((x / S) * Math.PI * 16)
      c.fillStyle = `rgb(${L},${L + 2},${L + 6})`
      c.fillRect(x, 0, 1, S)
    }
    for (const y of [0, 128]) {
      c.fillStyle = 'rgba(40,40,44,0.35)'; c.fillRect(0, y, S, 3)
      for (let k = 0; k < 30; k++) {
        c.fillStyle = `rgba(${140 + r() * 40},${80 + r() * 20},40,${0.08 + r() * 0.1})`
        c.fillRect(r() * S, y + 3, 3 + r() * 8, 4 + r() * 16)
      }
    }
    weather(c, S, S, 61, 0.6)
  }, true)
}

/** Flat roof membrane with its seams and the odd patch */
function membraneTexture() {
  return canvasTexture(256, 256, c => {
    const S = 256, r = rng(67)
    c.fillStyle = '#dcdee1'; c.fillRect(0, 0, S, S)
    c.fillStyle = 'rgba(120,124,130,0.35)'
    for (let y = 0; y < S; y += 64) c.fillRect(0, y, S, 2)
    for (let k = 0; k < 12; k++) { c.fillStyle = `rgba(150,150,150,${0.1 + r() * 0.15})`; c.fillRect(r() * S, r() * S, 12 + r() * 30, 8 + r() * 20) }
    weather(c, S, S, 71, 0.5)
  }, true)
}

/** The face of the pit building, one tile per two garages: a curtain wall of
 *  glass reflecting the sky over the hospitality floor, a white fascia with a
 *  lit strip and the teams' boards, roller shutters below — one open onto a lit
 *  garage with its tyres and toolboxes */
/** The front of a pair of garages: the glazed floor above, the fascia boards,
 *  and the two doors — a roller shutter where a garage is shut, a hole where it
 *  is open, through which the garage built behind the face shows. */
function pitFaceTexture(open: [boolean, boolean] = [false, true]) {
  return canvasTexture(1024, 512, c => {
    const W = 1024, H = 512, r = rng(83)
    // Structure
    c.fillStyle = '#cdd0d4'; c.fillRect(0, 0, W, H)
    // Curtain wall: sky in the glass, lighter at the top, a band of reflected
    // horizon, darker below; mullions and transoms
    const gy0 = H * 0.05, gy1 = H * 0.4
    const sky = c.createLinearGradient(0, gy0, 0, gy1)
    sky.addColorStop(0, '#9fb8cc'); sky.addColorStop(0.45, '#6f8aa0'); sky.addColorStop(0.55, '#3c4d5c'); sky.addColorStop(1, '#1d2833')
    c.fillStyle = sky; c.fillRect(0, gy0, W, gy1 - gy0)
    // Streaks of reflection across the panes
    for (let k = 0; k < 14; k++) {
      c.fillStyle = `rgba(255,255,255,${0.04 + r() * 0.06})`
      const x = r() * W
      c.beginPath(); c.moveTo(x, gy0); c.lineTo(x + 40, gy0); c.lineTo(x - 30, gy1); c.lineTo(x - 70, gy1); c.fill()
    }
    // Blinds half down behind some panes
    for (let x = 0; x < W; x += 128) if (r() < 0.4) {
      c.fillStyle = 'rgba(210,210,200,0.35)'; c.fillRect(x + 4, gy0 + 2, 120, (gy1 - gy0) * (0.2 + r() * 0.4))
    }
    c.fillStyle = '#8e969e'
    for (let x = 0; x <= W; x += 128) c.fillRect(x - 3, gy0, 6, gy1 - gy0)
    c.fillRect(0, gy0 + (gy1 - gy0) * 0.62, W, 4)
    c.fillStyle = '#6a7178'; c.fillRect(0, gy0 - 4, W, 6); c.fillRect(0, gy1 - 2, W, 6)
    // Fascia: white panel, a lit strip, a board over each garage
    const fy0 = gy1 + 4, fy1 = H * 0.5
    c.fillStyle = '#f1f2f4'; c.fillRect(0, fy0, W, fy1 - fy0)
    c.fillStyle = '#e4f4ff'; c.fillRect(0, fy1 - 8, W, 4)
    for (let g = 0; g < 2; g++) {
      const cx = g * W / 2 + W / 4
      c.fillStyle = g ? '#16191e' : '#1a6fc4'
      c.fillRect(cx - 120, fy0 + 6, 240, fy1 - fy0 - 18)
      c.fillStyle = '#ffffff'
      c.font = '900 26px "Arial Black", system-ui, sans-serif'
      c.textAlign = 'center'; c.textBaseline = 'middle'
      const label = g ? 'SCHMIDIIII' : 'SIM RACING ENGINEER'
      // Squeezed to fit the board rather than running off its ends
      const fit = Math.min(1, 220 / c.measureText(label).width)
      c.save(); c.translate(cx, fy0 + (fy1 - fy0 - 12) / 2 + 3); c.scale(fit, 1)
      c.fillText(label, 0, 0)
      c.restore()
    }
    // Garages
    for (let g = 0; g < 2; g++) {
      const x0 = g * W / 2 + 40, w = W / 2 - 80, y0 = H * 0.55, h = H * 0.45
      // Surround: steel frame
      c.fillStyle = '#3b4046'; c.fillRect(x0 - 10, y0 - 8, w + 20, h + 8)
      if (!open[g]) {
        // Shut: a roller shutter, slat by slat, dirtier towards the bottom
        for (let y = y0; y < y0 + h; y += 12) {
          const g2 = c.createLinearGradient(0, y, 0, y + 12)
          g2.addColorStop(0, '#9aa1a8'); g2.addColorStop(0.5, '#7c838b'); g2.addColorStop(1, '#5c636a')
          c.fillStyle = g2; c.fillRect(x0, y, w, 12)
        }
        c.fillStyle = '#2f3439'; c.fillRect(x0, y0 + h - 14, w, 14)
      }
      // Garage number beside the door
      c.fillStyle = '#ffffff'; c.fillRect(x0 - 34, y0 + 20, 22, 30)
      c.fillStyle = '#16191e'; c.font = '900 20px system-ui, sans-serif'; c.textAlign = 'center'
      c.fillText(String(g + 1), x0 - 23, y0 + 36)
    }
    weather(c, W, H, 89, 0.6)
    // The open doors, cleared last so the grime laid over the face stays off them
    for (let g = 0; g < 2; g++) if (open[g]) c.clearRect(g * W / 2 + 40, H * 0.55, W / 2 - 80, H * 0.45)
  }, true)
}

// ── Inside the garages ───────────────────────────────────────────────────────

/** The back wall of a garage: the team's panel with its name, a tool board of
 *  outlines, a shelf of parts, a screen */
function garageWallTexture() {
  return canvasTexture(512, 360, c => {
    const W = 512, H = 360, r = rng(211)
    c.fillStyle = '#e9ecef'; c.fillRect(0, 0, W, H)
    const panel = c.createLinearGradient(0, 40, 0, 200)
    panel.addColorStop(0, '#1d78d2'); panel.addColorStop(1, '#155aa2')
    c.fillStyle = panel; c.fillRect(0, 36, W, 170)
    c.fillStyle = '#3fd0c9'; c.fillRect(0, 206, W, 8)
    c.fillStyle = '#ffffff'; c.font = '900 34px "Arial Black", system-ui, sans-serif'
    c.textAlign = 'center'; c.textBaseline = 'middle'
    c.fillText('SIM RACING ENGINEER', W / 2, 70)
    // Tool board: pegboard with the outlines of what hangs on it
    c.fillStyle = '#2a2f35'; c.fillRect(30, 100, 220, 96)
    c.fillStyle = '#434a52'
    for (let y = 106; y < 192; y += 8) for (let x = 36; x < 246; x += 8) c.fillRect(x, y, 2, 2)
    c.fillStyle = '#c9ced4'
    for (let k = 0; k < 9; k++) c.fillRect(44 + k * 22, 112 + (k % 2) * 6, 5, 40 + r() * 28)
    // A screen with a timing page
    c.fillStyle = '#0b0e12'; c.fillRect(300, 104, 170, 92)
    c.fillStyle = '#3fd0c9'
    for (let k = 0; k < 7; k++) c.fillRect(310, 112 + k * 11, 60 + r() * 90, 5)
    // Lower wall: cupboards with handles
    c.fillStyle = '#c3c8ce'; c.fillRect(0, 250, W, 110)
    c.fillStyle = '#9aa1a8'
    for (let x = 0; x <= W; x += 64) c.fillRect(x, 250, 3, 110)
    c.fillStyle = '#5c636a'
    for (let x = 26; x < W; x += 64) c.fillRect(x, 268, 12, 3)
    weather(c, W, H, 223, 0.35)
  })
}

/** The floor: grey resin, a painted outline where the car stands */
function garageFloorTexture() {
  return canvasTexture(256, 512, c => {
    c.fillStyle = '#9ea4aa'; c.fillRect(0, 0, 256, 512)
    weather(c, 256, 512, 227, 0.4)
    c.strokeStyle = '#f2c417'; c.lineWidth = 6
    c.strokeRect(34, 70, 188, 380)
    c.fillStyle = 'rgba(255,255,255,0.08)'; c.fillRect(0, 0, 256, 512)
  })
}

/** Crew in team kit, eight to a strip: shirts in the team's colours */
function crewAtlas() {
  const CELL_W = 64, CELL_H = 192, COUNT = 8
  return canvasTexture(CELL_W * COUNT, CELL_H, c => {
    const r = rng(233)
    const shirts = ['#1a6fc4', '#16191e', '#1a6fc4', '#f2f2f2', '#1a6fc4', '#16191e', '#155aa2', '#1a6fc4']
    const skins = ['#f1c7a5', '#d9a47c', '#a86f4c', '#6e4630']
    for (let k = 0; k < COUNT; k++) {
      const cx = k * CELL_W + CELL_W / 2
      c.fillStyle = '#1b1e22'
      c.fillRect(cx - 11, 110, 9, 78); c.fillRect(cx + 2, 110, 9, 78)
      c.fillStyle = shirts[k]
      c.beginPath()
      c.moveTo(cx - 16, 114); c.lineTo(cx - 15, 58); c.quadraticCurveTo(cx, 50, cx + 15, 58); c.lineTo(cx + 16, 114)
      c.closePath(); c.fill()
      // A teal stripe across the chest
      c.fillStyle = '#3fd0c9'; c.fillRect(cx - 15, 74, 30, 4)
      c.strokeStyle = shirts[k]; c.lineWidth = 7; c.lineCap = 'round'
      const reach = k % 3 === 0
      for (const sx of [-1, 1]) {
        c.beginPath(); c.moveTo(cx + sx * 13, 62)
        c.lineTo(cx + sx * (reach ? 24 : 17), reach ? 86 : 108); c.stroke()
      }
      c.fillStyle = skins[Math.floor(r() * skins.length)]
      c.beginPath(); c.arc(cx, 40, 10, 0, Math.PI * 2); c.fill()
      // Cap or headset
      c.fillStyle = k % 2 ? '#16191e' : '#1a6fc4'
      c.beginPath(); c.arc(cx, 36, 10.5, Math.PI, Math.PI * 2); c.fill()
    }
  })
}

/** Everything inside the open garages, gathered from all sections and drawn
 *  once per part: a car up on stands, its tyres in blankets, a toolbox, the
 *  crew. Nothing in there takes the sun's shadow — the garage would be black
 *  inside — its ceiling lights stand in for the light. */
class GarageKit {
  private parts = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.Material; at: THREE.Matrix4[]; cols: THREE.Color[] }>()
  constructor(private ctx: TracksideContext) {}
  put(key: string, geo: () => THREE.BufferGeometry, mat: () => THREE.Material, world: THREE.Matrix4, colour?: THREE.Color) {
    let part = this.parts.get(key)
    if (!part) { part = { geo: geo(), mat: mat(), at: [], cols: [] }; this.parts.set(key, part) }
    part.at.push(world)
    if (colour) part.cols.push(colour)
  }
  build() {
    for (const part of this.parts.values()) {
      const inst = new THREE.InstancedMesh(part.geo, part.mat, part.at.length)
      part.at.forEach((m, k) => { inst.setMatrixAt(k, m); if (part.cols[k]) inst.setColorAt(k, part.cols[k]) })
      inst.receiveShadow = false
      inst.castShadow = false
      inst.computeBoundingSphere()
      this.ctx.scene.add(inst)
    }
  }
}

/** A racing car's shape, low and wide, its nose towards -z */
function carBodyGeometry() {
  const body = new THREE.Shape()
  body.moveTo(-2.3, 0.18); body.lineTo(-2.38, 0.72); body.lineTo(-2.1, 0.92); body.lineTo(-0.9, 0.98)
  body.lineTo(1.0, 0.94); body.lineTo(2.0, 0.72); body.lineTo(2.36, 0.42); body.lineTo(2.3, 0.16); body.closePath()
  const geo = new THREE.ExtrudeGeometry(body, { depth: 1.96, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.05, bevelSegments: 2 })
  return geo.translate(0, 0, -0.98).rotateY(Math.PI / 2)
}
function carCabinGeometry() {
  const cabin = new THREE.Shape()
  cabin.moveTo(-1.0, 0.95); cabin.lineTo(-0.55, 1.26); cabin.lineTo(0.35, 1.28); cabin.lineTo(1.05, 0.93); cabin.closePath()
  return new THREE.ExtrudeGeometry(cabin, { depth: 1.5, bevelEnabled: false }).translate(0, 0, -0.75).rotateY(Math.PI / 2)
}

function fillGarage(kit: GarageKit, ctx: TracksideContext, section: THREE.Matrix4, x: number, z0: number, depth: number, width: number,
  r: () => number, mats: Record<string, () => THREE.Material>, crewCell: () => number) {
  const put = (key: string, geo: () => THREE.BufferGeometry, mat: () => THREE.Material, local: THREE.Matrix4, colour?: THREE.Color) =>
    kit.put(key, geo, mat, section.clone().multiply(local), colour)
  const T = (px: number, py: number, pz: number, rotY = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(
    new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(sx, sy, sz))
  const FLOOR = 0.1, CEIL = 3.6
  const zc = z0 + depth / 2
  // The room: floor, back wall, ceiling with its light panels
  put('floor', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mats.floor, T(x, FLOOR, zc, 0, width, 1, depth))
  put('wall', () => new THREE.PlaneGeometry(1, 1).rotateY(Math.PI), mats.wall, T(x, FLOOR + (CEIL - FLOOR) / 2, z0 + depth - 0.02, 0, width, CEIL - FLOOR, 1))
  put('ceiling', () => new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), mats.ceiling, T(x, CEIL - 0.01, zc, 0, width, 1, depth))
  for (const lz of [z0 + depth * 0.3, z0 + depth * 0.7])
    put('light', () => new THREE.BoxGeometry(1, 0.06, 0.35), mats.light, T(x, CEIL - 0.06, lz, 0, width * 0.7, 1, 1))
  // The car, up on stands, in a colour of the team
  const colours = [0x1a6fc4, 0xf2f2f2, 0x16191e, 0x1a6fc4]
  const car = new THREE.Color(colours[Math.floor(r() * colours.length)])
  const cz = zc + 0.2, lift = 0.24
  put('carBody', carBodyGeometry, mats.carBody, T(x, FLOOR + lift, cz), car)
  put('carCabin', carCabinGeometry, mats.carGlass, T(x, FLOOR + lift, cz))
  put('carWing', () => new THREE.BoxGeometry(1.9, 0.05, 0.36), mats.carbon, T(x, FLOOR + lift + 1.22, cz + 2.05))
  for (const sx of [-0.7, 0.7]) put('carWingPost', () => new THREE.BoxGeometry(0.05, 0.3, 0.2), mats.carbon, T(x + sx, FLOOR + lift + 1.06, cz + 2.0))
  put('carSplitter', () => new THREE.BoxGeometry(2.0, 0.04, 0.5), mats.carbon, T(x, FLOOR + lift + 0.16, cz - 2.2))
  // Wheels standing proud of the bodywork, as a racing car's do
  for (const sx of [-1.04, 1.04]) for (const sz of [-1.38, 1.38]) {
    put('wheel', () => new THREE.CylinderGeometry(0.34, 0.34, 0.3, 20).rotateZ(Math.PI / 2), mats.rubber, T(x + sx, FLOOR + lift + 0.34, cz + sz))
    put('rim', () => new THREE.CylinderGeometry(0.22, 0.22, 0.32, 16).rotateZ(Math.PI / 2), mats.rim, T(x + sx, FLOOR + lift + 0.34, cz + sz))
    put('stand', () => new THREE.BoxGeometry(0.2, 1, 0.2), mats.stand, T(x + sx * 0.55, FLOOR + lift / 2, cz + sz * 0.9, 0, 1, lift + 0.02, 1))
  }
  // Spare tyres in their blankets, stacked by the back wall
  for (const sx of [-1, 1]) {
    const tx = x + sx * (width / 2 - 0.55), tz = z0 + depth - 0.7
    const high = 2 + Math.floor(r() * 3)
    for (let t = 0; t < high; t++)
      put('tyre', () => new THREE.CylinderGeometry(0.34, 0.34, 0.3, 18), mats.blanket, T(tx, FLOOR + 0.15 + t * 0.31, tz), new THREE.Color(r() < 0.7 ? 0x8a1616 : 0x1d1f22))
  }
  // A toolbox against the side wall, and a screen on a stand facing the car
  const side = r() < 0.5 ? -1 : 1
  put('toolbox', () => new THREE.BoxGeometry(0.6, 1.05, 1.3), mats.toolbox, T(x + side * (width / 2 - 0.4), FLOOR + 0.52, z0 + depth * 0.45))
  put('toolboxTop', () => new THREE.BoxGeometry(0.62, 0.05, 1.32), mats.carbon, T(x + side * (width / 2 - 0.4), FLOOR + 1.07, z0 + depth * 0.45))
  // Crew: two to four, standing about the car
  const crew = 2 + Math.floor(r() * 3)
  for (let k = 0; k < crew; k++) {
    const px = x + (r() < 0.5 ? -1 : 1) * (1.35 + r() * 0.6)
    const pz = z0 + 1.2 + r() * (depth - 2.6)
    const h = 0.95 + r() * 0.1
    const cell = crewCell()
    put(`crew${cell}`, () => {
      const g = new THREE.PlaneGeometry(1, 1)
      const uv = g.attributes.uv as THREE.BufferAttribute
      for (let v = 0; v < uv.count; v++) uv.setX(v, (cell + uv.getX(v)) / 8)
      return g
    }, mats.crew, T(px, FLOOR + 0.88 * h, pz, Math.PI + (r() - 0.5) * 1.2, 0.72 * h, 1.8 * h, 1))
  }
  void ctx
}


/** The back of the pit building: rendered wall, a row of small windows and
 *  service doors */
function pitBackTexture() {
  return canvasTexture(512, 256, c => {
    const W = 512, H = 256
    c.fillStyle = '#d6d7d3'; c.fillRect(0, 0, W, H)
    for (let x = 30; x < W; x += 128) {
      const glass = c.createLinearGradient(0, H * 0.15, 0, H * 0.35)
      glass.addColorStop(0, '#8ea3b5'); glass.addColorStop(1, '#2f3c48')
      c.fillStyle = '#6b7178'; c.fillRect(x - 3, H * 0.15 - 3, 76, H * 0.2 + 6)
      c.fillStyle = glass; c.fillRect(x, H * 0.15, 70, H * 0.2)
    }
    for (let x = 60; x < W; x += 256) {
      c.fillStyle = '#4c535a'; c.fillRect(x, H * 0.55, 60, H * 0.45)
      c.fillStyle = '#c9ccd0'; c.fillRect(x + 48, H * 0.78, 6, 4)
    }
    weather(c, W, H, 97, 0.9)
  }, true)
}

interface StandParts {
  group: THREE.Group
  depth: number
}

/** One grandstand, built in its own frame and metres: x along the front, z away
 *  from the track, y up from the ground. */
function buildStand(ctx: TracksideContext, L: number, seed: number): StandParts {
  const r = rng(seed)
  const ROWS = 14, ROW_D = 0.8, RISE = 0.42, PODIUM = 2.4, WALKWAY = 0.9
  const D = WALKWAY + ROWS * ROW_D
  const TOP = PODIUM + (ROWS - 1) * RISE
  const BACK_H = TOP + 2.6
  const ROOF_FRONT = TOP + 5.4, ROOF_BACK = TOP + 4.2, OVERHANG = 1.4
  const AISLE_EVERY = 12, AISLE_W = 1.3
  const group = new THREE.Group()
  const dark = ctx.dark

  const concreteTex = ctx.own(concreteTexture(7 + seed))
  concreteTex.anisotropy = ctx.anisotropy
  // The boxes carry texture coordinates in metres; one tile is eight metres
  concreteTex.repeat.set(1 / 8, 1 / 8)
  const mats = {
    concrete: new THREE.MeshStandardMaterial({ color: dark ? 0x9a978f : 0xc4c0b8, map: concreteTex, roughness: 0.95 }),
    steps: new THREE.MeshStandardMaterial({ color: dark ? 0xaaa79f : 0xdcd8d0, map: concreteTex, roughness: 0.9 }),
    steel: new THREE.MeshStandardMaterial({ color: 0xe6e9ec, metalness: 0.55, roughness: 0.4, envMap: ctx.envMap }),
    column: new THREE.MeshStandardMaterial({ color: 0x5b626a, metalness: 0.5, roughness: 0.45, envMap: ctx.envMap }),
    roof: new THREE.MeshStandardMaterial({ color: 0xaab1b8, map: ctx.own(roofTexture()), metalness: 0.45, roughness: 0.45, envMap: ctx.envMap, side: THREE.DoubleSide }),
    // Graphite, not white: a white box of a stand dominated the view past it
    clad: new THREE.MeshStandardMaterial({ color: 0x8a929a, map: ctx.own(claddingTexture()), metalness: 0.15, roughness: 0.65, side: THREE.DoubleSide }),
    fascia: new THREE.MeshStandardMaterial({ color: 0x1a6fc4, metalness: 0.3, roughness: 0.5, envMap: ctx.envMap }),
    seat: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
  }
  const addMesh = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[]) => {
    const mesh = new THREE.Mesh(g, m)
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  const boxAt = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
    const g = new THREE.BoxGeometry(w, h, d)
    const uv = g.attributes.uv as THREE.BufferAttribute
    // Texture in metres, whatever the size of the box
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(w, d), uv.getY(i) * Math.max(h, d))
    g.translate(x, y, z)
    list.push(g)
  }
  const inAisle = (x: number) => {
    const u = x + L / 2
    const k = Math.round(u / AISLE_EVERY)
    return k > 0 && k * AISLE_EVERY < L && Math.abs(u - k * AISLE_EVERY) < AISLE_W / 2
  }

  // The stepped mass: each row a block down to the ground, the podium in front
  const concrete: THREE.BufferGeometry[] = [], steps: THREE.BufferGeometry[] = []
  boxAt(concrete, L, PODIUM, WALKWAY, 0, PODIUM / 2, WALKWAY / 2)
  for (let row = 0; row < ROWS; row++) {
    const y = PODIUM + row * RISE, z0 = WALKWAY + row * ROW_D
    boxAt(concrete, L, y, D - z0, 0, y / 2, z0 + (D - z0) / 2)
    // Aisle steps: a half step on the back of the row below, so the gangway
    // climbs two steps to a row
    if (row > 0) for (let k = 1; k * AISLE_EVERY < L; k++) {
      const x = -L / 2 + k * AISLE_EVERY
      boxAt(steps, AISLE_W, RISE / 2, ROW_D / 2, x, y - RISE * 0.75, z0 - ROW_D * 0.25)
    }
  }
  // Parapet along the front of the podium
  boxAt(concrete, L, 1.0, 0.25, 0, PODIUM + 0.5, 0.12)
  addMesh(mergeGeometries(concrete)!, mats.concrete)
  addMesh(mergeGeometries(steps)!, mats.steps)

  // An advertising band across the face of the podium, the same boards as
  // along the fence, so the front is not a bare wall of concrete
  {
    const atlas = ctx.own(hoardingAtlas())
    atlas.wrapS = THREE.RepeatWrapping
    atlas.anisotropy = ctx.anisotropy
    // Separate boards of the board's own proportions, mostly the app's
    const BH = 1.3, BW = BH * 5, count = Math.max(1, Math.round(L / BW))
    const bw = L / count
    const pos: number[] = [], uvs: number[] = [], idx: number[] = []
    const nextBoard = hoardingSequence(r)
    for (let k = 0; k < count; k++) {
      const design = nextBoard()
      // Facing the track (-z): seen from there, x runs right to left
      const xa = L / 2 - k * bw, xb = xa - bw
      const y0 = PODIUM * 0.55 - BH / 2, y1 = y0 + BH
      const base = pos.length / 3
      pos.push(xa, y0, -0.02, xb, y0, -0.02, xb, y1, -0.02, xa, y1, -0.02)
      const a0 = hoardingUV(design, 0), a1 = hoardingUV(design, 1)
      uvs.push(a0.u, a0.v0, a1.u, a0.v0, a1.u, a0.v1, a0.u, a0.v1)
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    const band = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.55 }))
    band.receiveShadow = true
    group.add(band)
  }

  // Back wall and the two end walls, clad; the ends follow the rake
  {
    const back = new THREE.BoxGeometry(L + 0.5, BACK_H, 0.3)
    const uv = back.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * L / 4, uv.getY(i) * BACK_H / 4)
    back.translate(0, BACK_H / 2, D + 0.15)
    addMesh(back, mats.clad)
    for (const sx of [-1, 1]) {
      const shape = new THREE.Shape()
      shape.moveTo(0, 0); shape.lineTo(0, PODIUM + 1.0); shape.lineTo(D + 0.3, BACK_H); shape.lineTo(D + 0.3, 0); shape.closePath()
      const g = new THREE.ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: false })
      const uvE = g.attributes.uv as THREE.BufferAttribute
      for (let i = 0; i < uvE.count; i++) uvE.setXY(i, uvE.getX(i) / 4, uvE.getY(i) / 4)
      g.rotateY(-Math.PI / 2)
      g.translate(sx > 0 ? L / 2 + 0.3 : -L / 2, 0, 0)
      addMesh(g, mats.clad)
    }
  }

  // Seats, in coloured blocks between the aisles
  const seatGeo = mergeGeometries([
    new THREE.BoxGeometry(0.46, 0.07, 0.4).translate(0, 0.42, 0),
    new THREE.BoxGeometry(0.46, 0.46, 0.06).translate(0, 0.66, 0.2),
    new THREE.BoxGeometry(0.12, 0.4, 0.2).translate(0, 0.2, 0.05),
  ])!
  // One seat colour for the whole stand, as most circuits have — a deep blue
  // to go with the boards. Blocks of different colours side by side read as a
  // national flag.
  const SEAT = new THREE.Color(0x1d4e8a)
  const seatMs: THREE.Matrix4[] = [], seatCols: THREE.Color[] = []
  const people: THREE.Matrix4[][] = Array.from({ length: 8 }, () => [])
  const m4 = new THREE.Matrix4(), tint = new THREE.Color()
  for (let row = 0; row < ROWS; row++) {
    const y = PODIUM + row * RISE, z = WALKWAY + row * ROW_D + 0.42
    for (let x = -L / 2 + 0.35; x < L / 2 - 0.3; x += 0.52) {
      if (inAisle(x)) continue
      seatMs.push(m4.clone().makeTranslation(x, y, z))
      // Faded unevenly by the sun, a little
      seatCols.push(tint.clone().copy(SEAT).multiplyScalar(0.88 + r() * 0.24))
      // Most seats taken, the front rows fullest
      if (r() < 0.86 - row * 0.012) {
        const person = new THREE.Matrix4().makeTranslation(x + (r() - 0.5) * 0.06, y + 0.55, z - 0.12)
        const s = 0.92 + r() * 0.16
        person.scale(new THREE.Vector3(s, s, 1))
        people[Math.floor(r() * 8)].push(person)
      }
    }
  }
  {
    const inst = new THREE.InstancedMesh(seatGeo, mats.seat, seatMs.length)
    seatMs.forEach((m, k) => { inst.setMatrixAt(k, m); inst.setColorAt(k, seatCols[k]) })
    inst.receiveShadow = true
    inst.computeBoundingSphere()
    group.add(inst)
  }
  {
    const atlas = ctx.own(spectatorAtlas())
    const personMat = keepCutoutAtDistance(new THREE.MeshStandardMaterial({ map: atlas, alphaTest: 0.5, roughness: 0.9, side: THREE.DoubleSide }))
    people.forEach((list, cell) => {
      if (!list.length) return
      const g = new THREE.PlaneGeometry(0.5, 1.0)
      const uv = g.attributes.uv as THREE.BufferAttribute
      for (let i = 0; i < uv.count; i++) uv.setX(i, (cell + uv.getX(i)) / 8)
      // Facing the track, which is -z in the stand's frame
      g.rotateY(Math.PI)
      const inst = new THREE.InstancedMesh(g, personMat, list.length)
      list.forEach((m, k) => inst.setMatrixAt(k, m))
      inst.computeBoundingSphere()
      group.add(inst)
    })
  }

  // Roof: a corrugated sheet over trusses cantilevered off columns at the back
  {
    const rise = ROOF_FRONT - ROOF_BACK, run = D + 0.4 + OVERHANG
    const sheet = new THREE.BoxGeometry(L + 1.2, 0.12, Math.hypot(run, rise))
    const uv = sheet.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (L + 1.2) / 1.5, uv.getY(i) * run / 1.5)
    sheet.rotateX(Math.atan2(rise, run))     // higher at the front
    sheet.translate(0, (ROOF_FRONT + ROOF_BACK) / 2, (D + 0.4 - OVERHANG) / 2)
    addMesh(sheet, mats.roof)
    // Fascia along the front edge, carrying a board
    const fascia = new THREE.BoxGeometry(L + 1.2, 0.9, 0.2)
    fascia.translate(0, ROOF_FRONT - 0.35, -OVERHANG)
    addMesh(fascia, mats.fascia)

    const tubes: [THREE.Vector3, THREE.Vector3, number][] = []
    const cols: [THREE.Vector3, THREE.Vector3, number][] = []
    for (let x = -L / 2; x <= L / 2 + 0.01; x += 10) {
      const backTop = new THREE.Vector3(x, ROOF_BACK - 0.1, D + 0.45)
      const frontTop = new THREE.Vector3(x, ROOF_FRONT - 0.15, -OVERHANG + 0.1)
      const backLow = new THREE.Vector3(x, TOP + 1.2, D + 0.45)
      const frontLow = new THREE.Vector3(x, ROOF_FRONT - 0.55, -OVERHANG + 0.6)
      cols.push([new THREE.Vector3(x, 0, D + 0.45), backTop, 0.22])
      // Top and bottom chords meeting at the tip, webbed between
      tubes.push([backTop, frontTop, 0.09], [backLow, frontLow, 0.09])
      const PANELS = 6
      for (let k = 0; k <= PANELS; k++) {
        const t = k / PANELS
        const top = backTop.clone().lerp(frontTop, t), low = backLow.clone().lerp(frontLow, t)
        tubes.push([top, low, 0.045])
        if (k < PANELS) tubes.push([k % 2 ? top : low, (k % 2 ? backLow.clone().lerp(frontLow, (k + 1) / PANELS) : backTop.clone().lerp(frontTop, (k + 1) / PANELS)), 0.04])
      }
    }
    // Front railing on the parapet
    for (let x = -L / 2; x <= L / 2 + 0.01; x += 2) cols.push([new THREE.Vector3(x, PODIUM + 1.0, 0.12), new THREE.Vector3(x, PODIUM + 1.9, 0.12), 0.03])
    tubes.push([new THREE.Vector3(-L / 2, PODIUM + 1.9, 0.12), new THREE.Vector3(L / 2, PODIUM + 1.9, 0.12), 0.035])
    group.add(members(tubes, mats.steel))
    group.add(members(cols, mats.column, 8))

    // Flags along the roof edge
    // The circuit's own colours rather than a row of nations
    const flagCols = [0x1a6fc4, 0xffffff, 0x1a6fc4, 0x3fd0c9]
    for (let k = 0, x = -L / 2 + 5; x < L / 2; x += 10, k++) {
      group.add(members([[new THREE.Vector3(x, ROOF_FRONT + 0.1, -OVERHANG + 0.3), new THREE.Vector3(x, ROOF_FRONT + 3.2, -OVERHANG + 0.3), 0.035]], mats.column))
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.9),
        new THREE.MeshStandardMaterial({ color: flagCols[(k + seed) % flagCols.length], roughness: 0.8, side: THREE.DoubleSide }))
      flag.position.set(x + 0.72, ROOF_FRONT + 2.7, -OVERHANG + 0.3)
      flag.castShadow = true
      group.add(flag)
    }
  }
  return { group, depth: D + 0.8 }
}

function buildGrandstands(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>, pits: { c: number; side: number } | null) {
  const stands: { i: number; side: number; dist: number }[] = []
  const { scene, pts, perp, M } = ctx
  const n = pts.length
  const stepU = arcLength(pts) / n
  const placed: THREE.Vector3[] = []
  let seed = 0

  const tryPlace = (centre: number, side: number, LENGTH_M = 60) => {
    const halfSpan = Math.ceil(LENGTH_M / 2 * M / stepU)
    const c = ((centre % n) + n) % n
    // Needs a straight to sit beside
    for (let k = -halfSpan; k <= halfSpan; k++)
      if (Math.abs(ctx.curvature[(c + k + n) % n]) > 1 / 220) return false
    if (fenceDist[String(side)][c] + (6 + 18) * M > (side > 0 ? ctx.clear.pos[c] : ctx.clear.neg[c])) return false
    const a = pts[(c - halfSpan + n) % n], b = pts[(c + halfSpan) % n]
    const tan = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize()
    const out = perp[c].clone().setY(0).normalize().multiplyScalar(side)
    // Behind the fence along the whole length, not just at the middle: where
    // the fence swings out behind a trap near one end, the stand went through it
    let fenceMax = 0
    for (let k = -halfSpan; k <= halfSpan; k++) fenceMax = Math.max(fenceMax, fenceDist[String(side)][(c + k + n) % n])
    const front = fenceMax + 6 * M
    const origin = pts[c].clone().addScaledVector(out, front)
    if (placed.some(p => p.distanceTo(origin) < (LENGTH_M / 2 + 80) * M)) return false
    const depth = 14
    const mine: Footprint = { x: origin.x, z: origin.z, ux: tan.x, uz: tan.z, halfL: (LENGTH_M / 2 + 1) * M, halfD: (depth / 2 + 2) * M }
    // Overlap as rectangles — a margin the stand's half-length wide round the
    // point it starts from reached across the track to the garages opposite
    const mid0 = origin.clone().addScaledVector(out, (depth / 2) * M)
    mine.x = mid0.x; mine.z = mid0.z
    const cornersOf = (r: Footprint) => [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]].map(([sx, sz]) => [
      r.x + r.ux * sx * r.halfL - r.uz * sz * r.halfD, r.z + r.uz * sx * r.halfL + r.ux * sz * r.halfD])
    if (footprints.some(o => cornersOf(mine).some(([x, z]) => onFootprint(o, x, z, 2 * M)) ||
      cornersOf(o).some(([x, z]) => onFootprint(mine, x, z, 2 * M)))) return false
    // Its footprint must keep clear of every part of the circuit
    for (const fx of [-0.5, -0.25, 0, 0.25, 0.5]) for (const fz of [0, 1]) {
      const q = origin.clone().addScaledVector(tan, fx * LENGTH_M * M).addScaledVector(out, fz * (depth + 4) * M)
      for (let j = 0; j < n; j++) {
        const dd = Math.hypot(pts[j].x - q.x, pts[j].z - q.z)
        if (dd < ctx.edge(side, j) + ctx.kerbWidth + 10 * M) return false
      }
    }
    // Local x along the straight, z away from the track, y up
    const xAxis = tan.clone()
    if (new THREE.Vector3().crossVectors(xAxis, new THREE.Vector3(0, 1, 0)).dot(out) < 0) xAxis.negate()
    const stand = buildStand(ctx, LENGTH_M, 17 + seed++ * 5)
    // Pitched with the straight, so a long stand on a slope sits on it at both
    // ends rather than level at its middle and in the air at one end
    const iA = (c - halfSpan + n) % n, iB = (c + halfSpan) % n
    const yA = pts[iA].y + ctx.lift(side, iA), yB = pts[iB].y + ctx.lift(side, iB)
    const run = Math.hypot(b.x - a.x, b.z - a.z)
    const signX = xAxis.dot(new THREE.Vector3(b.x - a.x, 0, b.z - a.z)) >= 0 ? 1 : -1
    const pitched = new THREE.Vector3(xAxis.x, signX * (yB - yA) / Math.max(run, 1e-6), xAxis.z).normalize()
    const yAxis = new THREE.Vector3().crossVectors(out, pitched).normalize()
    // How far the road bows below the straight line between the ends: the stand
    // gets a plinth that deep, so no daylight shows under it anywhere
    let bow = 0
    for (let k = -halfSpan; k <= halfSpan; k++) {
      const t = (k + halfSpan) / (2 * halfSpan)
      const j = (c + k + n) % n
      bow = Math.max(bow, yA + (yB - yA) * t - (pts[j].y + ctx.lift(side, j)))
    }
    const skirt = bow / M + 1.2
    const plinthMesh = new THREE.Mesh(new THREE.BoxGeometry(LENGTH_M + 0.6, skirt, stand.depth + 1),
      new THREE.MeshStandardMaterial({ color: 0x9c9890, roughness: 0.95 }))
    plinthMesh.position.set(0, -skirt / 2 + 0.05, stand.depth / 2 - 0.2)
    plinthMesh.receiveShadow = true
    stand.group.add(plinthMesh)
    stand.group.matrixAutoUpdate = false
    stand.group.matrix.makeBasis(pitched, yAxis, out)
      .scale(new THREE.Vector3(M, M, M)).setPosition(origin.x, (yA + yB) / 2 - 0.13 * M, origin.z)
    scene.add(stand.group)
    placed.push(origin)
    stands.push({ i: c, side, dist: front + (depth + 6) * M })
    for (let k = -halfSpan; k <= halfSpan; k++) {
      const i = (c + k + n) % n
      flat[String(side)][i] = Math.max(flat[String(side)][i], front + (depth + 4) * M)
    }
    // Roof overhang in front, columns behind: the whole of it, centred on its depth
    const mid = origin.clone().addScaledVector(out, (depth / 2) * M)
    footprints.push({ x: mid.x, z: mid.z, ux: tan.x, uz: tan.z, halfL: (LENGTH_M / 2 + 1) * M, halfD: (depth / 2 + 2) * M })
    return true
  }

  // The main grandstand: across the straight from the garages, facing them,
  // or failing that just before the line wherever there is room
  // As long as there is room for, and centred like the garages
  let main = false
  const step = Math.max(1, Math.round(10 * M / stepU))
  const centre = pits ? pits.c : 0
  for (const L of [180, 150, 120, 90, 60]) {
    for (let k = 0; k <= 12 && !main; k++)
      for (const sgn of k ? [1, -1] : [1])
        if (!main && (tryPlace(centre + sgn * k * step, pits ? -pits.side : -1, L) || (!pits && tryPlace(centre + sgn * k * step, 1, L)))) main = true
    if (main) break
  }
  // And beside the approach to the biggest stops, on the outside of the corner
  const heavy = [...ctx.corners].sort((a, b) => b.curv - a.curv).slice(0, 5)
  let extra = 0
  for (const c of heavy) {
    if (extra >= 3) break
    const approach = Math.round(130 * M / stepU)
    if (tryPlace(c.start - approach, -c.side) || tryPlace(c.start - approach * 2, -c.side)) extra++
  }
  return stands
}

// ── Marshal posts ────────────────────────────────────────────────────────────

function buildMarshalPosts(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[]) {
  const { scene, pts, perp, M, dark } = ctx
  const n = pts.length
  const stepU = arcLength(pts) / n
  const every = Math.max(10, Math.round(450 * M / stepU))
  const hut: THREE.Matrix4[] = [], roof: THREE.Matrix4[] = [], pole: THREE.Matrix4[] = [], flag: THREE.Matrix4[] = []
  let side = 1
  for (let i = Math.round(every / 2); i < n; i += every, side = -side) {
    const out = perp[i].clone().setY(0).normalize().multiplyScalar(side)
    const d = fenceDist[String(side)][i] + 3 * M
    const at = pts[i].clone().addScaledVector(out, d)
    let clear = true
    for (let j = 0; j < n && clear; j++)
      if (Math.hypot(pts[j].x - at.x, pts[j].z - at.z) < ctx.edge(side, j) + ctx.kerbWidth + 5 * M) clear = false
    if (!clear) continue
    // Not on a pit road, in a garage or under anything else already standing
    if (footprints.some(fp => onFootprint(fp, at.x, at.z, 3 * M))) continue
    const y = pts[i].y + ctx.lift(side, i) - 0.13 * M
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), out)
    const s = new THREE.Vector3(1, 1, 1)
    hut.push(new THREE.Matrix4().compose(new THREE.Vector3(at.x, y + 1.2 * M, at.z), q, s))
    footprints.push({ x: at.x, z: at.z, ux: -out.z, uz: out.x, halfL: 2 * M, halfD: 2 * M })
    roof.push(new THREE.Matrix4().compose(new THREE.Vector3(at.x, y + 2.5 * M, at.z), q, s))
    const tan = new THREE.Vector3(-out.z, 0, out.x)
    const pp = at.clone().addScaledVector(tan, 1.6 * M).addScaledVector(out, -1.2 * M)
    pole.push(new THREE.Matrix4().compose(new THREE.Vector3(pp.x, y + 1.9 * M, pp.z), q, s))
    flag.push(new THREE.Matrix4().compose(
      new THREE.Vector3(pp.x + tan.x * 0.5 * M, y + 3.3 * M, pp.z + tan.z * 0.5 * M),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), out), s))
  }
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) => {
    if (!list.length) return
    const inst = new THREE.InstancedMesh(geo, mat, list.length)
    list.forEach((m, k) => inst.setMatrixAt(k, m))
    inst.castShadow = true
    inst.receiveShadow = true
    inst.computeBoundingSphere()
    scene.add(inst)
  }
  put(new THREE.BoxGeometry(2.2 * M, 2.4 * M, 2.0 * M), new THREE.MeshStandardMaterial({ color: dark ? 0x8a8c8e : 0xf0f0ee, roughness: 0.8 }), hut)
  put(new THREE.BoxGeometry(2.8 * M, 0.18 * M, 2.6 * M), new THREE.MeshStandardMaterial({ color: dark ? 0x8a4a10 : 0xe8741c, roughness: 0.7 }), roof)
  put(new THREE.CylinderGeometry(0.04 * M, 0.04 * M, 3.8 * M, 6), new THREE.MeshStandardMaterial({ color: 0x9a9ea2, metalness: 0.6, roughness: 0.4 }), pole)
  put(new THREE.PlaneGeometry(1.0 * M, 0.65 * M), new THREE.MeshStandardMaterial({ color: dark ? 0x9a8a10 : 0xf6d21a, roughness: 0.8, side: THREE.DoubleSide }), flag)
}

// ── Pit building ─────────────────────────────────────────────────────────────

/** Texture coordinates from world x and z, for surfaces that share the track's
 *  tarmac, whose texture repeats in world units */
function planarWorldUV(g: THREE.BufferGeometry, scale = 1) {
  const p = g.attributes.position as THREE.BufferAttribute
  const uv = new Float32Array(p.count * 2)
  for (let v = 0; v < p.count; v++) { uv[v * 2] = p.getX(v) * scale; uv[v * 2 + 1] = p.getZ(v) * scale }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return g
}

interface PitSite {
  c: number; side: number; back: number; length: number
  /** Stations at the upstream and downstream ends of the building */
  first: number; last: number
  lane: number
}

// ── Pit entry and exit ───────────────────────────────────────────────────────

/** The roads between the track and the pit lane: leaving the track edge a
 *  hundred metres before the building and easing out to the lane at its first
 *  garage, and back from its last garage onto the track. Returns where the
 *  fence has to open for them. */
function buildPitRoads(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>, pit: PitSite): { gap: (side: number, i: number) => boolean; fences: FenceRun[]; side: number } {
  const { scene, pts, perp, M } = ctx
  const n = pts.length
  const stepU = arcLength(pts) / n
  const side = pit.side
  const K = Math.max(6, Math.round(110 * M / stepU))
  // The track's own tarmac, biased in depth where the road runs onto the track
  const asphalt = (ctx.roadMaterial ?? new THREE.MeshStandardMaterial({ color: 0x4a4a4e, roughness: 0.95 })).clone()
  asphalt.polygonOffset = true; asphalt.polygonOffsetFactor = -1; asphalt.polygonOffsetUnits = -2
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.7,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 })
  const gaps: [number, number][] = []
  const runs: FenceRun[] = []

  const road = (ends: number, dir: 1 | -1) => {
    // Station k = 0 at the building end, K out on the track
    const stations = Array.from({ length: K + 1 }, (_, k) => ((ends - dir * k) % n + n) % n)
    // Where the lane is at the building's end, held for the whole road: taken
    // from the fence at each station instead, the road followed the fence out
    // behind a run-off area and wandered away from the track instead of
    // joining it
    const laneMidEnd = fenceDist[String(side)][ends] + (2 + pit.lane / 2) * M
    const pos: number[] = [], idx: number[] = [], line: number[] = [], lidx: number[] = []
    const fenceLine: { p: THREE.Vector3; i: number; k: number }[] = []
    // A painted line along the road: a strip of quads between two lateral
    // offsets, only over the stations where `d` returns one — so a line can
    // start where the road leaves the tarmac and not before
    const lineVerts: (THREE.Vector3[] | null)[][] = [[], []]
    stations.forEach((j, k) => {
      const t = 1 - k / K
      const u = t * t * (3 - 2 * t)
      const edge = ctx.edge(side, j)
      const laneMid = Math.min(laneMidEnd, (side > 0 ? ctx.clear.pos[j] : ctx.clear.neg[j]) - (pit.lane / 2 + 1) * M)
      // The two sides move separately: the outside swings out to the lane first,
      // the inside stays on the track edge longer, and at the far end both run
      // a little onto the track itself so the join has no strip of ground in it.
      // The road narrows to a point there rather than stopping square.
      const halfLane = pit.lane / 2 * M
      const uIn = Math.pow(u, 1.8)
      const dIn = (edge - 1.2 * M) + (laneMid - halfLane - (edge - 1.2 * M)) * uIn
      const dOut = Math.max(dIn + 0.3 * M, (edge + 0.2 * M) + (laneMid + halfLane - (edge + 0.2 * M)) * u)
      const p = pts[j], pe = perp[j].clone().setY(0).normalize()
      const lift = ctx.lift(side, j)
      const yAt = (d: number) => p.y + lift * Math.min(1, d / Math.max(edge, 1e-6)) + (0.02 - 0.08 * u) * M
      for (const d of [dIn, dOut]) pos.push(p.x + pe.x * side * d, yAt(d), p.z + pe.z * side * d)
      // Lines down both sides of the road. The track keeps its own edge line
      // across the junction, as a circuit does; the road's inside line starts
      // where the road has left the tarmac, the outside one where it is wide
      // enough to be off the track at all.
      const at = (d0: number, d1: number) => [d0, d1].map(d => new THREE.Vector3(p.x + pe.x * side * d, yAt(d) + 0.01 * M, p.z + pe.z * side * d))
      lineVerts[0].push(dIn > edge + 0.1 * M ? at(dIn + 0.1 * M, dIn + 0.25 * M) : null)
      lineVerts[1].push(dOut > edge + 1.2 * M ? at(dOut - 0.25 * M, dOut - 0.1 * M) : null)
      if (k < K) {
        const a = k * 2
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2)
      }
      flat[String(side)][j] = Math.max(flat[String(side)][j], dOut + 3 * M)
      // The fence: on its usual line until the road's outside reaches it, then
      // along the road just beyond its outside, into the corner of the building
      fenceLine.push({ p: new THREE.Vector3(0, 0, 0).copy(p).addScaledVector(pe, side * Math.max(fenceDist[String(side)][j], dOut + 1.5 * M)).setY(p.y + lift - 0.13 * M), i: j, k })
      const mid = (dIn + dOut) / 2, half = (dOut - dIn) / 2
      if (k % 6 === 3) {
        const c = p.clone().addScaledVector(pe, side * mid)
        const along = new THREE.Vector3().subVectors(pts[(j + 1) % n], pts[(j - 1 + n) % n]).setY(0).normalize()
        footprints.push({ x: c.x, z: c.z, ux: along.x, uz: along.z, halfL: 4 * stepU, halfD: half + 2 * M })
      }
    })
    const mesh = (p: number[], ix: number[], mat: THREE.Material) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
      g.setIndex(ix)
      g.computeVertexNormals()
      if (mat === asphalt) planarWorldUV(g)
      // Which way the triangles wind depends on the side and on whether the
      // road runs with the lap or against it; turned up if they came out facing
      // down, or the entry road was culled away from above
      const nrm = g.attributes.normal as THREE.BufferAttribute
      let up = 0
      for (let v = 0; v < nrm.count; v++) up += nrm.getY(v)
      if (up < 0) {
        const flipped: number[] = []
        for (let t = 0; t < ix.length; t += 3) flipped.push(ix[t], ix[t + 2], ix[t + 1])
        g.setIndex(flipped)
        g.computeVertexNormals()
      }
      const m = new THREE.Mesh(g, mat)
      m.receiveShadow = true
      m.renderOrder = 1
      scene.add(m)
    }
    mesh(pos, idx, asphalt)
    {
      // From the track end to where the building begins, half a section short
      // of its middle
      const stopK = Math.ceil(7 * M / stepU)
      const pts2 = fenceLine.filter(q => q.k >= stopK).sort((a, b) => b.k - a.k).map(q => ({ p: q.p, i: q.i }))
      if (pts2.length > 3) runs.push(finishRun(ctx, respace(pts2, STEP_M * M, false), false))
    }
    for (const verts of lineVerts) {
      for (let k = 0; k < verts.length - 1; k++) {
        const v0 = verts[k], v1 = verts[k + 1]
        if (!v0 || !v1) continue
        const base = line.length / 3
        for (const v of [...v0, ...v1]) line.push(v.x, v.y, v.z)
        lidx.push(base, base + 1, base + 3, base, base + 3, base + 2)
      }
    }
    if (lidx.length) mesh(line, lidx, lineMat)
    const a = stations[K], b = stations[0]
    gaps.push(dir > 0 ? [a, b] : [b, a])
  }
  // Downstream is +1 along the lap: entry comes from upstream of the first garage
  road(pit.first, 1)
  road(pit.last, -1)
  return {
    gap: (sd, i) => sd === side && gaps.some(([a, b]) => a <= b ? i >= a && i <= b : i >= a || i <= b),
    fences: runs, side,
  }
}

function buildPitBuilding(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>): PitSite | null {
  const { scene, pts, perp, M } = ctx
  const n = pts.length
  const stepU = arcLength(pts) / n
  const D = 16, H = 8, LANE = 14, SEG = 11
  // Wherever there is room along the start straight, before the line first and
  // then after it, as long a building as fits. A straight measured off a real
  // lap is rarely dead straight or level, so the building is laid in sections a
  // pair of garages long, each on the road beside it: it follows a gentle bend
  // and steps down a slope the way a real pit building does.
  const tries: { L: number; at: number }[] = []
  // Centred on the start line first — where the garages of a real circuit
  // are — sliding off it only as far as the straight makes necessary; as long
  // as fits, down to a short block
  const slide = Math.max(2, Math.round(10 * M / stepU))
  for (const L of [264, 220, 176, 132, 99, 66]) {
    tries.push({ L, at: 0 })
    for (let off = slide; off * stepU < 300 * M; off += slide) tries.push({ L, at: -off }, { L, at: off })
  }
  const pitConcreteTex = ctx.own(concreteTexture(113))
  pitConcreteTex.repeat.set(2, 1)
  const concrete = new THREE.MeshStandardMaterial({ color: 0xd8dade, map: pitConcreteTex, roughness: 0.85 })
  const membrane = ctx.own(membraneTexture())
  membrane.repeat.set(2, 3)
  const white = new THREE.MeshStandardMaterial({ color: 0xf2f3f5, map: membrane, roughness: 0.6 })
  const backMat = new THREE.MeshStandardMaterial({ map: ctx.own(pitBackTexture()), roughness: 0.85 })
  const laneMat = ctx.roadMaterial ?? new THREE.MeshStandardMaterial({ color: 0x4a4a4e, roughness: 0.95 })
  const glassBand = new THREE.MeshStandardMaterial({ color: 0x1b2835, roughness: 0.08, metalness: 0.4, envMap: ctx.envMap })

  // On the right, facing the start straight, as most circuits have their
  // garages. Every length and position is tried on the right before any on the
  // left: tried side by side, a spot on the left beat a shorter one or a
  // slightly shifted one on the right.
  for (const side of [1, -1]) for (const { L, at } of tries) {
    const halfSpan = Math.ceil((L / 2 + 5) * M / stepU)
    const c = ((at % n) + n) % n
    let straight = true
    for (let k = -halfSpan; k <= halfSpan && straight; k++)
      if (Math.abs(ctx.curvature[(c + k + n) % n]) > 1 / 220) straight = false
    if (!straight) continue
    {
      const segs = Math.round(L / SEG)
      // Sections at exact eleven-metre spacing along the road, not snapped to
      // the nearest centreline point — snapped, they left gaps and overlaps
      const alongRoad = (metres: number) => {
        let i = c, left = Math.abs(metres) * M
        const dir = metres >= 0 ? 1 : -1
        for (let guard = 0; guard < n; guard++) {
          const j = (i + dir + n) % n
          const seg = Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z)
          if (seg >= left) {
            const t = seg > 0 ? left / seg : 0
            // The tangent keeps the road's gradient: see the sections below
            return { i: t < 0.5 ? i : j, p: pts[i].clone().lerp(pts[j], t), tan: new THREE.Vector3(pts[j].x - pts[i].x, pts[j].y - pts[i].y, pts[j].z - pts[i].z).multiplyScalar(dir).normalize() }
          }
          left -= seg; i = j
        }
        return { i: c, p: pts[c].clone(), tan: new THREE.Vector3(1, 0, 0) }
      }
      const sections = Array.from({ length: segs }, (_, k) => alongRoad((k - (segs - 1) / 2) * SEG))
      const segStations = sections.map(sct => sct.i)
      const laneStartAt = (i: number) => fenceDist[String(side)][i] + 2 * M
      // Not beside a run-off area: the fence swings out behind gravel, and the
      // lane following it would bend away from the straight. Along the building
      // and a little past each end, no gravel on this side and the fence at its
      // plain straight-line distance.
      const pad = Math.ceil(20 * M / stepU)
      let runoff = false
      const gravel = ctx.gravel(side)
      for (let k = -halfSpan - pad; k <= halfSpan + pad && !runoff; k++) {
        const j = (c + k + n) % n
        if (gravel.some(g => g.s <= g.e ? j >= g.s && j <= g.e : j >= g.s || j <= g.e)) runoff = true
        else if (fenceDist[String(side)][j] > ctx.edge(side, j) + ctx.kerbWidth + 10 * M) runoff = true
      }
      if (runoff) continue
      // Clear of the other parts of the circuit, and of the buildings already up
      let clear = true
      for (const i of segStations) {
        const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
        if (laneStartAt(i) + (LANE + D + 4) * M > cap) { clear = false; break }
      }
      if (!clear) continue
      const out0 = perp[c].clone().setY(0).normalize().multiplyScalar(side)
      const mid = pts[c].clone().addScaledVector(out0, laneStartAt(c) + (LANE + D) / 2 * M)
      const a = pts[segStations[0]], b = pts[segStations[segs - 1]]
      const tan0 = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize()
      const fp: Footprint = { x: mid.x, z: mid.z, ux: tan0.x, uz: tan0.z, halfL: (L / 2 + 2) * M, halfD: ((LANE + D) / 2 + 2) * M }
      const cornersOf = (r: Footprint) => [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]].map(([sx, sz]) => [
        r.x + r.ux * sx * r.halfL - r.uz * sz * r.halfD,
        r.z + r.uz * sx * r.halfL + r.ux * sz * r.halfD,
      ])
      if (footprints.some(o =>
        cornersOf(fp).some(([x, z]) => onFootprint(o, x, z, 3 * M)) ||
        cornersOf(o).some(([x, z]) => onFootprint(fp, x, z, 3 * M)))) continue

      // One face texture per pattern of open and shut doors, made as needed.
      // The open doors are holes: alphaTest drops them, and the garage built
      // behind shows through.
      const faceMats = new Map<string, THREE.Material>()
      const faceFor = (open: [boolean, boolean]) => {
        const key = open.map(Number).join('')
        let m = faceMats.get(key)
        if (!m) {
          const face = ctx.own(pitFaceTexture(open))
          face.anisotropy = ctx.anisotropy
          m = new THREE.MeshStandardMaterial({ map: face, roughness: 0.35, metalness: 0.15, envMap: ctx.envMap, envMapIntensity: 0.6, alphaTest: 0.5 })
          faceMats.set(key, m)
        }
        return m
      }
      const garageRand = rng(n * 97 + 13)
      const kit = new GarageKit(ctx)
      // Lit from the ceiling rather than by the sun: a touch of their own light
      const glow = (color: number, amount: number, extra: THREE.MeshStandardMaterialParameters = {}) => () =>
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: amount, roughness: 0.6, ...extra })
      const garageWall = ctx.own(garageWallTexture())
      garageWall.anisotropy = ctx.anisotropy
      const garageFloor = ctx.own(garageFloorTexture())
      garageFloor.anisotropy = ctx.anisotropy
      const crewTex = ctx.own(crewAtlas())
      const garageMats: Record<string, () => THREE.Material> = {
        floor: () => new THREE.MeshStandardMaterial({ map: garageFloor, roughness: 0.35, metalness: 0.1, emissive: 0xffffff, emissiveMap: garageFloor, emissiveIntensity: 0.25 }),
        wall: () => new THREE.MeshStandardMaterial({ map: garageWall, roughness: 0.6, emissive: 0xffffff, emissiveMap: garageWall, emissiveIntensity: 0.3 }),
        ceiling: glow(0xdfe3e7, 0.25),
        light: () => new THREE.MeshBasicMaterial({ color: 0xf4f8ff }),
        carBody: () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.35, envMap: ctx.envMap, emissive: 0x202428, emissiveIntensity: 1 }),
        carGlass: () => new THREE.MeshStandardMaterial({ color: 0x0d1116, roughness: 0.08, metalness: 0.5, envMap: ctx.envMap }),
        carbon: glow(0x1a1c1f, 0.15, { roughness: 0.4 }),
        rubber: glow(0x141414, 0.1, { roughness: 0.9 }),
        rim: glow(0x5a5f66, 0.2, { metalness: 0.7, roughness: 0.35, envMap: ctx.envMap }),
        stand: glow(0xd02a20, 0.2),
        blanket: () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, emissive: 0x201010, emissiveIntensity: 1 }),
        toolbox: glow(0xc1261e, 0.25, { roughness: 0.4, metalness: 0.3 }),
        crew: () => keepCutoutAtDistance(new THREE.MeshStandardMaterial({ map: crewTex, alphaTest: 0.5, roughness: 0.9, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: crewTex, emissiveIntensity: 0.25 })),
      }
      // Painted panels between the garages, lit like the rest of the inside
      const partitionMat = new THREE.MeshStandardMaterial({ color: 0xe4e7ea, roughness: 0.7, emissive: 0xe4e7ea, emissiveIntensity: 0.2 })
      const GARAGE_DEPTH = 9, GARAGE_H = 3.6
      // Pit lane furniture: the wall between lane and track with the teams'
      // stands on it, the speed-limit lines at entry and exit, the exit light
      const wallMat = new THREE.MeshStandardMaterial({ color: 0xe9ebee, roughness: 0.7 })
      // Pit wall stands, as the teams build them: a carbon-grey platform on the
      // lane side of the wall, a desk along the wall with a bank of monitors on
      // it facing the engineers, their chairs, a canopy on posts at the back
      // with the team's colour along its edge, glass wind shields at the ends
      const standMat = new THREE.MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.45, metalness: 0.35 })
      const deskMat = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.35, metalness: 0.2 })
      const accentMat = new THREE.MeshStandardMaterial({ color: 0x1a6fc4, roughness: 0.4, metalness: 0.3 })
      const postMat = new THREE.MeshStandardMaterial({ color: 0x8c939a, roughness: 0.35, metalness: 0.7 })
      const chairMat = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.6 })
      const shieldMat = new THREE.MeshStandardMaterial({ color: 0xa9bccb, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false })
      const telemetry = ctx.own(canvasTexture(256, 160, cv => {
        const rr = rng(131)
        cv.fillStyle = '#05080c'; cv.fillRect(0, 0, 256, 160)
        cv.strokeStyle = 'rgba(80,110,140,0.35)'; cv.lineWidth = 1
        for (let y = 20; y < 160; y += 28) { cv.beginPath(); cv.moveTo(8, y); cv.lineTo(248, y); cv.stroke() }
        for (const [colour, base] of [['#3fd0c9', 50], ['#f2c230', 90], ['#e8442c', 128]] as [string, number][]) {
          cv.strokeStyle = colour; cv.lineWidth = 2; cv.beginPath()
          let y = base
          for (let x = 8; x < 248; x += 4) { y = Math.max(base - 18, Math.min(base + 18, y + (rr() - 0.5) * 9)); x === 8 ? cv.moveTo(x, y) : cv.lineTo(x, y) }
          cv.stroke()
        }
        cv.fillStyle = '#ffffff'; cv.font = 'bold 14px system-ui'; cv.fillText('L12  1:47.311', 10, 16)
      }))
      const screenMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: telemetry, emissiveIntensity: 0.9, roughness: 0.15 })
      const redMat = new THREE.MeshStandardMaterial({ color: 0xd02a20, roughness: 0.6 })
      const limitTex = ctx.own(canvasTexture(256, 128, cv => {
        cv.fillStyle = '#ffffff'; cv.font = '900 96px "Arial Black", system-ui, sans-serif'
        cv.textAlign = 'center'; cv.textBaseline = 'middle'; cv.fillText('80', 128, 70)
      }))
      const limitMat = new THREE.MeshBasicMaterial({ map: limitTex, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 })
      const lamp = (colour: number, on: boolean) => new THREE.MeshStandardMaterial({
        color: colour, emissive: on ? colour : 0x000000, emissiveIntensity: on ? 1.4 : 0, roughness: 0.3 })
      sections.forEach(({ i, p: sectionAt, tan: tanI }, k) => {
        // Each section pitched with the road's gradient. Laid level, an
        // eleven-metre slab on a 5% slope had one end a quarter of a metre under
        // the verge, and the grass came through the pit lane in wedges.
        const out = new THREE.Vector3(-tanI.z, 0, tanI.x).normalize().multiplyScalar(side)
        const xAxis = tanI.clone()
        if (new THREE.Vector3().crossVectors(new THREE.Vector3(xAxis.x, 0, xAxis.z), new THREE.Vector3(0, 1, 0)).dot(out) < 0) xAxis.negate()
        const yAxis = new THREE.Vector3().crossVectors(out, xAxis).normalize()
        const origin = sectionAt.clone().addScaledVector(out, laneStartAt(i))
        const group = new THREE.Group()
        group.matrixAutoUpdate = false
        group.matrix.makeBasis(xAxis, yAxis, out)
          .scale(new THREE.Vector3(M, M, M)).setPosition(origin.x, sectionAt.y + ctx.lift(side, i) - 0.14 * M, origin.z)
        const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
          const mesh = new THREE.Mesh(g, m)
          mesh.castShadow = true; mesh.receiveShadow = true
          group.add(mesh)
        }
        const w = SEG + 0.3            // a little overlap, so no seam shows between sections
        // Lane: a slab rather than a sheet, so a section a step above the next
        // shows an edge rather than a gap
        // Texture coordinates in world units, as the track's: the section is
        // built in metres and scaled by M
        add(planarWorldUV(new THREE.BoxGeometry(w, 0.6, LANE + 0.5).translate(0, -0.22, LANE / 2), M), laneMat)
        add(new THREE.PlaneGeometry(w, 0.2).rotateX(-Math.PI / 2).translate(0, 0.1, LANE * 0.45), white)
        // Most doors open, as on a race weekend; now and then one or both shut
        const roll = garageRand()
        const open: [boolean, boolean] = roll < 0.6 ? [true, true] : roll < 0.8 ? [false, true] : roll < 0.92 ? [true, false] : [false, false]
        // The block behind the garages, the floor over them, and the ground
        // under them; the garages themselves are rooms, open at the front
        add(new THREE.BoxGeometry(w, H + 3, D - GARAGE_DEPTH).translate(0, (H - 3) / 2, LANE + GARAGE_DEPTH + (D - GARAGE_DEPTH) / 2), concrete)
        add(new THREE.BoxGeometry(w, H - GARAGE_H, GARAGE_DEPTH).translate(0, GARAGE_H + (H - GARAGE_H) / 2, LANE + GARAGE_DEPTH / 2), concrete)
        add(new THREE.BoxGeometry(w, 3.1, GARAGE_DEPTH).translate(0, 0.04 - 1.55, LANE + GARAGE_DEPTH / 2), concrete)
        // Walls between the garages, and at the ends of the pair
        for (const px of [-w / 2 + 0.15, 0, w / 2 - 0.15])
          add(new THREE.BoxGeometry(0.3, GARAGE_H, GARAGE_DEPTH).translate(px, GARAGE_H / 2, LANE + GARAGE_DEPTH / 2), partitionMat)
        const frontFace = new THREE.PlaneGeometry(w, H)
        frontFace.rotateY(Math.PI).translate(0, H / 2, LANE - 0.02)
        add(frontFace, faceFor(open))
        // The face is turned about y, so its left half — the first door — is on +x
        for (let g = 0; g < 2; g++) {
          if (!open[g]) continue
          fillGarage(kit, ctx, group.matrix, w * (0.25 - 0.5 * g), LANE, GARAGE_DEPTH, w / 2 - 0.45, garageRand, garageMats,
            () => Math.floor(garageRand() * 8))
        }
        add(new THREE.PlaneGeometry(w, H).translate(0, H / 2, LANE + D + 0.02), backMat)
        add(new THREE.BoxGeometry(w, 0.5, D + 4).translate(0, H + 0.25, LANE + D / 2 - 2), white)
        // Which way the cars run along this section's x
        const travel = xAxis.dot(tanI) > 0 ? 1 : -1
        // The pit wall, the length of the lane
        add(new THREE.BoxGeometry(w, 1.05, 0.35).translate(0, 0.5, 0.35), wallMat)
        // A team's stand on it every third garage pair: a raised desk with screens
        // towards the track and a canopy over it
        if (k % 3 === 1 && k < segs - 1) {
          const SW = 7.0, DECK_Y = 1.0, BACK = 2.9
          // Platform: a deck over a skirt, two steps up from the lane at one end
          add(new THREE.BoxGeometry(SW, DECK_Y, BACK - 0.55).translate(0, DECK_Y / 2, 0.55 + (BACK - 0.55) / 2), standMat)
          add(new THREE.BoxGeometry(SW, 0.08, BACK - 0.5).translate(0, DECK_Y + 0.04, 0.5 + (BACK - 0.5) / 2), deskMat)
          for (let st = 0; st < 2; st++)
            add(new THREE.BoxGeometry(1.1, DECK_Y * (st + 1) / 3, 0.35).translate(SW / 2 - 0.6, DECK_Y * (st + 1) / 6, BACK + 0.35 * (2 - st) - 0.17), standMat)
          // Desk along the wall, the team colour on its front edge
          add(new THREE.BoxGeometry(SW - 0.2, 0.08, 0.75).translate(0, DECK_Y + 0.78, 0.95), deskMat)
          add(new THREE.BoxGeometry(SW - 0.2, 0.7, 0.06).translate(0, DECK_Y + 0.4, 0.6), deskMat)
          add(new THREE.BoxGeometry(SW - 0.2, 0.06, 0.08).translate(0, DECK_Y + 0.84, 1.33), accentMat)
          // Monitors: two rows on a gantry above the desk, facing the engineers
          for (let row = 0; row < 2; row++)
            for (let m = 0; m < 5; m++) {
              const mx = (m - 2) * 1.25
              const my = DECK_Y + 1.2 + row * 0.5
              add(new THREE.BoxGeometry(1.08, 0.46, 0.07).rotateX(0.12).translate(mx, my, 0.72), deskMat)
              const scr = new THREE.PlaneGeometry(1.0, 0.4)
              scr.rotateX(0.12).translate(mx, my, 0.763)
              add(scr, screenMat)
            }
          add(new THREE.BoxGeometry(SW - 0.4, 0.06, 0.06).translate(0, DECK_Y + 0.95, 0.68), postMat)
          // Chairs: a seat and back on a post, turned a little this way and that
          for (let m = 0; m < 5; m++) {
            const chair = new THREE.Group()
            chair.position.set((m - 2) * 1.25, DECK_Y + 0.08, 1.75)
            chair.rotation.y = (Math.sin(m * 7.1 + k) * 0.35)
            const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.48), chairMat); seat.position.set(0, 0.62, 0)
            const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.07), chairMat); back.position.set(0, 1.0, 0.24); back.rotation.x = -0.15
            const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.58, 8), postMat); pole.position.set(0, 0.3, 0)
            const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 10), postMat); foot.position.set(0, 0.02, 0)
            for (const part of [seat, back, pole, foot]) { part.castShadow = true; chair.add(part) }
            group.add(chair)
          }
          // Canopy on two posts at the back, cantilevered over the desk
          for (const px of [-SW / 2 + 0.3, SW / 2 - 0.3]) add(new THREE.BoxGeometry(0.1, 2.8, 0.1).translate(px, DECK_Y + 1.4, BACK - 0.15), postMat)
          add(new THREE.BoxGeometry(SW + 0.4, 0.1, BACK).translate(0, DECK_Y + 2.85, BACK / 2 + 0.1), standMat)
          add(new THREE.BoxGeometry(SW + 0.4, 0.28, 0.06).translate(0, DECK_Y + 2.72, 0.12), accentMat)
          // Glass wind shields at both ends
          for (const px of [-SW / 2, SW / 2]) {
            const glassPanel = new THREE.Mesh(new THREE.PlaneGeometry(BACK - 0.4, 1.6), shieldMat)
            glassPanel.rotation.y = Math.PI / 2
            glassPanel.position.set(px, DECK_Y + 1.1, 0.5 + (BACK - 0.4) / 2)
            group.add(glassPanel)
          }
        }
        // Speed limit: a red and white line across the lane and the limit painted
        // beside it, at the entry end and the exit end
        const entry = k === 0, exit = k === segs - 1
        if (entry || exit) {
          const xEnd = (entry ? -travel : travel) * (w / 2 - 1.5)
          for (let b = 0; b < 7; b++)
            add(new THREE.BoxGeometry(0.3, 0.02, LANE / 7).translate(xEnd, 0.1, 0.9 + (b + 0.5) * (LANE - 1) / 7), b % 2 ? white : redMat)
          const label = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.6), limitMat)
          label.rotation.set(-Math.PI / 2, 0, travel > 0 ? Math.PI / 2 : -Math.PI / 2)
          label.position.set(xEnd - (entry ? -travel : travel) * 2.5, 0.12, LANE * 0.28)
          group.add(label)
        }
        if (exit) {
          // The exit light: a post at the end of the wall, red over green, green lit
          const px = travel * (w / 2 - 0.5)
          add(new THREE.BoxGeometry(0.15, 3.2, 0.15).translate(px, 1.6, 1.1), wallMat)
          const head = new THREE.BoxGeometry(0.5, 1.1, 0.35).translate(px, 3.3, 1.1)
          add(head, new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 }))
          const r = new THREE.Mesh(new THREE.CircleGeometry(0.15, 16), lamp(0xff2a1a, false))
          const g = new THREE.Mesh(new THREE.CircleGeometry(0.15, 16), lamp(0x2aff5a, true))
          for (const [m, y] of [[r, 3.55], [g, 3.05]] as const) {
            // Facing back up the lane, towards the cars leaving
            m.position.set(px - travel * 0.26, y, 1.1)
            m.rotation.y = -travel * Math.PI / 2
            group.add(m)
          }
        }
        // The control tower on the section at the line end
        const lineEnd = at < 0 ? k === segs - 1 : k === 0
        if (lineEnd) {
          add(new THREE.BoxGeometry(12, 9, 12).translate(0, H + 4.5, LANE + 6), concrete)
          add(new THREE.BoxGeometry(12.3, 3.2, 12.3).translate(0, H + 6.5, LANE + 6), glassBand)
          add(new THREE.BoxGeometry(14, 0.5, 14).translate(0, H + 9.25, LANE + 6), white)
        }
        scene.add(group)
      })
      kit.build()
      // The verge stays level under the lane and the building
      for (let k = -halfSpan; k <= halfSpan; k++) {
        const i = (c + k + n) % n
        flat[String(side)][i] = Math.max(flat[String(side)][i], laneStartAt(i) + (LANE + D + 3) * M)
      }
      footprints.push(fp)
      return { c, side, back: laneStartAt(c) + (LANE + D) * M, length: L,
        first: sections[0].i, last: sections[segs - 1].i, lane: LANE }
    }
  }
  return null
}

// ── Footbridges ──────────────────────────────────────────────────────────────

/** A bridge over a straight or two: a lattice deck from beyond one fence to
 *  beyond the other, boards along both faces, a stair tower at each end */
function buildFootbridges(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[]) {
  const { scene, pts, perp, M } = ctx
  const n = pts.length
  const stepU = arcLength(pts) / n
  const halfSpan = Math.ceil(25 * M / stepU)
  const steel = new THREE.MeshStandardMaterial({ color: 0xe6e9ec, metalness: 0.5, roughness: 0.4, envMap: ctx.envMap })
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x5d636a, metalness: 0.5, roughness: 0.5, envMap: ctx.envMap })
  const concrete = new THREE.MeshStandardMaterial({ color: 0xbfc2c6, roughness: 0.9 })
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xdfe3e7, metalness: 0.35, roughness: 0.45, envMap: ctx.envMap, side: THREE.DoubleSide })
  const glass = new THREE.MeshStandardMaterial({ color: 0x9fb4c4, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false })
  const atlas = ctx.own(hoardingAtlas())
  atlas.anisotropy = ctx.anisotropy
  const boardMat = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.55, side: THREE.DoubleSide })
  const placed: number[] = []
  const WANT = n * stepU / M > 4500 ? 2 : 1

  // Plenty of candidates: with the narrow-stretch rule most of them fail
  for (let q = 0; q < 90 && placed.length < WANT; q++) {
    const c = Math.floor(n * (0.18 + ((q * 0.382) % 0.7)))
    if (placed.some(p => Math.min(Math.abs(p - c), n - Math.abs(p - c)) < n * 0.2)) continue
    let straight = true
    for (let k = -halfSpan; k <= halfSpan && straight; k++)
      if (Math.abs(ctx.curvature[(c + k) % n]) > 1 / 500) straight = false
    if (!straight) continue
    // Only over a narrow stretch: no gravel on either side anywhere near, and
    // both fences at their plain straight-line distance, not swung out behind a
    // run-off area — a bridge spanning a trap looks like it lost its way
    const reach = halfSpan * 3
    const nearGravel = [1, -1].some(sd => ctx.gravel(sd).some(g => {
      for (let k = -reach; k <= reach; k++) {
        const i = (c + k + n) % n
        if (g.s <= g.e ? i >= g.s && i <= g.e : i >= g.s || i <= g.e) return true
      }
      return false
    }))
    if (nearGravel) continue
    let narrow = true
    for (let k = -reach; k <= reach && narrow; k++) {
      const i = (c + k + n) % n
      for (const sd of [1, -1])
        if (fenceDist[String(sd)][i] > ctx.edge(sd, i) + ctx.kerbWidth + 10 * M) narrow = false
    }
    if (!narrow) continue
    const p = pts[c], right = perp[c].clone().setY(0).normalize()
    // Stairs stand outside the fences, clear of the barrier and its catch fence
    const dPos = fenceDist['1'][c] + 4 * M, dNeg = fenceDist['-1'][c] + 4 * M
    if (dPos + 7 * M > ctx.clear.pos[c] || dNeg + 7 * M > ctx.clear.neg[c]) continue
    const endsW = [p.clone().addScaledVector(right, dPos), p.clone().addScaledVector(right, -dNeg)]
    if (endsW.some(e => footprints.some(fp => onFootprint(fp, e.x, e.z, 7 * M)))) continue

    // Local frame, in metres: x across the track (towards +right), z along it,
    // y up from the road at the centreline
    // right × up, so the frame is right-handed — the other way round it mirrored
    // the whole bridge, lettering and all
    const fwd = new THREE.Vector3(-right.z, 0, right.x)
    const group = new THREE.Group()
    group.matrixAutoUpdate = false
    group.matrix.makeBasis(right, new THREE.Vector3(0, 1, 0), fwd)
      .scale(new THREE.Vector3(M, M, M)).setPosition(p.x, p.y - 0.14 * M, p.z)
    const xPos = dPos / M, xNeg = -dNeg / M
    const span = xPos - xNeg, midX = (xPos + xNeg) / 2
    const DECK = 7.2, W = 2.8, TH = 2.4
    const tubes: [THREE.Vector3, THREE.Vector3, number][] = []
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
    const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, mat: THREE.Material, rotZ = 0, rotX = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat)
      m.position.set(x, y, z); m.rotation.set(rotX, 0, rotZ)
      m.castShadow = true; m.receiveShadow = true
      group.add(m)
      return m
    }

    // ── The walkway: deck, two Warren trusses, glazing, roof
    box(span, 0.35, W, midX, DECK, 0, concrete)
    const BAY = 2.6
    const bays = Math.max(4, Math.round(span / BAY))
    for (const z of [-W / 2, W / 2]) {
      tubes.push([v(xNeg, DECK + 0.2, z), v(xPos, DECK + 0.2, z), 0.1])
      tubes.push([v(xNeg, DECK + TH, z), v(xPos, DECK + TH, z), 0.1])
      for (let k = 0; k <= bays; k++) {
        const x = xNeg + span * k / bays
        tubes.push([v(x, DECK + 0.2, z), v(x, DECK + TH, z), 0.05])
        if (k < bays) {
          const x2 = xNeg + span * (k + 1) / bays
          tubes.push(k % 2 ? [v(x, DECK + 0.2, z), v(x2, DECK + TH, z), 0.045] : [v(x, DECK + TH, z), v(x2, DECK + 0.2, z), 0.045])
        }
      }
      // Glazing between the chords, and a board along the outside below it
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(span, TH - 1.3), glass)
      pane.position.set(midX, DECK + 1.25 + (TH - 1.3) / 2, z)
      group.add(pane)
    }
    // Roof with a shallow pitch and an overhang
    for (const sz of [-1, 1]) {
      box(span + 1, 0.08, W / 2 + 0.5, midX, DECK + TH + 0.22, sz * (W / 4 + 0.2), roofMat, 0, sz * 0.09)
    }
    // Boards: each face a row of boards the width of one, facing out along the track
    const design = [0, 5, 3][placed.length % 3]
    const repeats = Math.max(1, Math.round(span / 6))
    for (const sz of [-1, 1]) {
      for (let r = 0; r < repeats; r++) {
        const bw = span / repeats
        const g = new THREE.PlaneGeometry(bw, 1.05)
        const ub = g.attributes.uv as THREE.BufferAttribute
        for (let k = 0; k < ub.count; k++) {
          // The far face is turned half round, which already sets it reading
          // the right way from its own side
          const t = ub.getX(k)
          const { u, v0, v1 } = hoardingUV(design, t)
          ub.setXY(k, u, ub.getY(k) > 0.5 ? v1 : v0)
        }
        const m = new THREE.Mesh(g, boardMat)
        m.position.set(xNeg + bw * (r + 0.5), DECK + 0.75, sz * (W / 2 + 0.12))
        if (sz < 0) m.rotation.y = Math.PI
        group.add(m)
      }
    }

    // ── Stair towers: corner columns, a half landing and the top landing, two
    // flights between them, handrails along each
    for (const [ex, sx] of [[xPos, 1], [xNeg, -1]] as const) {
      const TW = 3.2, TL = 6.5          // across and along the track
      const x0 = ex, x1 = ex + sx * TW
      const cx = (x0 + x1) / 2
      for (const xx of [x0, x1]) for (const zz of [-TL / 2, TL / 2])
        tubes.push([v(xx, -0.4, zz), v(xx, DECK + TH, zz), 0.12])
      const MIDL = DECK / 2
      // Landings
      box(TW, 0.2, 1.6, cx, MIDL, TL / 2 - 0.8, concrete)
      box(TW, 0.3, 1.6, cx, DECK, -TL / 2 + 0.8, concrete)
      box(Math.abs(x1 - x0), 0.35, W, cx, DECK, 0, concrete)
      // Flights: ground up to the half landing on one side, back to the top on the other
      const run = TL - 3.2
      const flight = (xa: number, ya: number, yb: number, za: number, zb: number) => {
        const len = Math.hypot(yb - ya, zb - za)
        box(TW / 2 - 0.1, 0.18, len, xa, (ya + yb) / 2, (za + zb) / 2, darkSteel, 0, -Math.atan2(yb - ya, zb - za))
        const railX = xa + (TW / 4 - 0.05) * (xa > cx ? 1 : -1)
        tubes.push([v(railX, ya + 1.0, za), v(railX, yb + 1.0, zb), 0.03])
      }
      flight(cx - sx * TW / 4, 0, MIDL, -run / 2, run / 2)
      flight(cx + sx * TW / 4, MIDL, DECK, run / 2, -run / 2)
      // Roof over the tower
      box(TW + 0.6, 0.1, TL + 0.6, cx, DECK + TH + 0.2, 0, roofMat)
      const wx = p.clone().addScaledVector(right, cx * M)
      footprints.push({ x: wx.x, z: wx.z, ux: right.x, uz: right.z, halfL: (TW / 2 + 1) * M, halfD: (TL / 2 + 1) * M })
    }

    const inst = members(tubes, steel)
    group.add(inst)
    scene.add(group)
    placed.push(c)
  }
}

// ── Shared pieces for the decoration ─────────────────────────────────────────

/** A place beside the track: where along it, which side, how far out, and the
 *  frame there — x along the road, z away from it, y up — in world units */
interface Site { i: number; side: number; at: THREE.Vector3; along: THREE.Vector3; out: THREE.Vector3; y: number }

function siteAt(ctx: TracksideContext, i: number, side: number, dist: number, alongM = 0): Site {
  const { pts, perp, M } = ctx
  const n = pts.length
  const p = pts[i], pe = perp[i].clone().setY(0).normalize()
  const out = pe.clone().multiplyScalar(side)
  const along = new THREE.Vector3().subVectors(pts[(i + 1) % n], pts[(i - 1 + n) % n]).setY(0).normalize()
  const at = p.clone().addScaledVector(out, dist).addScaledVector(along, alongM * M)
  return { i, side, at, along, out, y: p.y + ctx.lift(side, i) - 0.14 * M }
}

/** Whether a rectangle beside the track keeps clear of the circuit and of what
 *  already stands there */
function siteClear(ctx: TracksideContext, footprints: Footprint[], s: Site, halfL: number, halfD: number, fromRoad: number) {
  const { pts, M } = ctx
  const n = pts.length
  const f: Footprint = { x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: halfL * M, halfD: halfD * M }
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]].map(([sx, sz]) => [
    f.x + f.ux * sx * f.halfL - f.uz * sz * f.halfD, f.z + f.uz * sx * f.halfL + f.ux * sz * f.halfD])
  if (footprints.some(o => corners.some(([x, z]) => onFootprint(o, x, z, 1.5 * M)) || onFootprint(f, o.x, o.z, 1.5 * M))) return null
  for (const [x, z] of corners)
    for (let j = 0; j < n; j += 2)
      if (Math.hypot(pts[j].x - x, pts[j].z - z) < ctx.edge(s.side, j) + ctx.kerbWidth + fromRoad * M) return null
  return f
}

/** Keep the verge level out to `dist` over the stations either side of i */
function keepFlat(ctx: TracksideContext, flat: Record<string, Float64Array>, i: number, side: number, halfStations: number, dist: number) {
  const n = ctx.pts.length
  for (let k = -halfStations; k <= halfStations; k++) {
    const j = (i + k + n) % n
    flat[String(side)][j] = Math.max(flat[String(side)][j], dist)
  }
}

/** A group laid out in a site's frame, in metres */
/** An earthwork under a level site that reaches past the verge: its sides go
 *  down to the lowest ground at its corners, so it stands on a bank rather than
 *  in the air where the country falls away */
/** The lowest and highest ground under a site's rectangle, in metres below and
 *  above the site's own level */
function groundSpan(ctx: TracksideContext, s: Site, halfL: number, halfD: number) {
  const { M } = ctx
  let below = 0, above = 0
  for (let sx = -1; sx <= 1; sx += 0.5) for (let sz = -1; sz <= 1; sz += 0.5) {
    const x = s.at.x + s.along.x * sx * halfL * M + s.out.x * sz * halfD * M
    const z = s.at.z + s.along.z * sx * halfL * M + s.out.z * sz * halfD * M
    // Within the verge, which is kept level with the road under what is built
    // on it, the ground is the site's own level; only beyond it is it terrain
    const p = ctx.pts[s.i]
    const lateral = Math.hypot(x - p.x, z - p.z)
    const cap = s.side > 0 ? ctx.clear.pos[s.i] : ctx.clear.neg[s.i]
    if (lateral <= Math.min(ctx.apronOuter + 86 * M, cap - 5 * M)) continue
    const t = ctx.terrainAt(x, z)
    below = Math.max(below, (s.y - t) / M)
    above = Math.max(above, (t - s.y) / M)
  }
  return { below, above }
}

function plinth(ctx: TracksideContext, g: THREE.Object3D, s: Site, halfL: number, halfD: number) {
  const depth = groundSpan(ctx, s, halfL, halfD).below + 1.5
  if (depth <= 1.6) return
  const bank = new THREE.MeshStandardMaterial({ color: 0x4f6b35, roughness: 1 })
  const wall = new THREE.Mesh(new THREE.BoxGeometry(halfL * 2 + 1, depth, halfD * 2 + 1), bank)
  wall.position.set(0, -depth / 2 - 0.05, 0)
  wall.receiveShadow = true
  g.add(wall)
}

function siteGroup(ctx: TracksideContext, s: Site) {
  const g = new THREE.Group()
  g.matrixAutoUpdate = false
  const x = s.along.clone()
  if (new THREE.Vector3().crossVectors(x, new THREE.Vector3(0, 1, 0)).dot(s.out) < 0) x.negate()
  g.matrix.makeBasis(x, new THREE.Vector3(0, 1, 0), s.out)
    .scale(new THREE.Vector3(ctx.M, ctx.M, ctx.M)).setPosition(s.at.x, s.y, s.at.z)
  ctx.scene.add(g)
  return g
}

const box = (g: THREE.Object3D, sx: number, sy: number, sz: number, x: number, y: number, z: number, mat: THREE.Material | THREE.Material[]) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat)
  m.position.set(x, y, z)
  m.castShadow = true; m.receiveShadow = true
  g.add(m)
  return m
}
const wheel = (g: THREE.Object3D, r: number, w: number, x: number, z: number, mat: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 16).rotateX(Math.PI / 2), mat)
  m.position.set(x, r, z)
  m.castShadow = true
  g.add(m)
}

/** A lorry in the frame of a group: cab at +x, its length along x. `body`
 *  builds whatever sits on the chassis. */
function lorry(g: THREE.Object3D, x: number, z: number, length: number, cabColour: number,
  body: (grp: THREE.Group) => void) {
  const grp = new THREE.Group()
  grp.position.set(x, 0, z)
  g.add(grp)
  const cab = new THREE.MeshStandardMaterial({ color: cabColour, roughness: 0.45, metalness: 0.3 })
  const glass = new THREE.MeshStandardMaterial({ color: 0x1b242c, roughness: 0.1, metalness: 0.5 })
  const dark = new THREE.MeshStandardMaterial({ color: 0x1a1b1d, roughness: 0.8 })
  const chassis = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.7 })
  box(grp, length, 0.35, 2.2, 0, 0.95, 0, chassis)
  // Cab: body, windscreen band, and the lights on top
  box(grp, 2.3, 2.0, 2.45, length / 2 - 1.15, 2.1, 0, cab)
  box(grp, 0.08, 0.75, 2.2, length / 2 + 0.01, 2.55, 0, glass)
  box(grp, 1.3, 0.72, 0.06, length / 2 - 1.0, 2.55, 1.23, glass)
  box(grp, 1.3, 0.72, 0.06, length / 2 - 1.0, 2.55, -1.23, glass)
  const beacon = new THREE.MeshStandardMaterial({ color: 0xff9a1a, emissive: 0xff7a00, emissiveIntensity: 0.6, roughness: 0.3 })
  box(grp, 0.35, 0.18, 1.5, length / 2 - 1.2, 3.2, 0, beacon)
  for (const wx of [length / 2 - 1.4, -length / 2 + 2.2, -length / 2 + 1.0])
    for (const wz of [-1.0, 1.0]) wheel(grp, 0.5, 0.35, wx, wz, dark)
  body(grp)
}

// ── Recovery: tow trucks and cranes by the gravel ────────────────────────────

function buildRecovery(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>) {
  const n = ctx.pts.length
  const r = rng(n * 17 + 3)
  const traps: { mid: number; len: number; side: number }[] = []
  for (const side of [-1, 1])
    for (const g of ctx.gravel(side)) {
      const len = ((g.e - g.s) + n) % n
      traps.push({ mid: (g.s + Math.floor(len / 2)) % n, len, side })
    }
  traps.sort((a, b) => b.len - a.len)
  const orange = 0xf28c1a, white = 0xeeeeee
  traps.forEach((t, k) => {
    // Behind the fence at the far end of the trap, where a car would stop
    const i = (t.mid + Math.floor(t.len * 0.25)) % n
    const s = siteAt(ctx, i, t.side, fenceDist[String(t.side)][i] + 7 * ctx.M)
    const crane = k < 2
    if (!siteClear(ctx, footprints, s, crane ? 7 : 6, 3, 8)) return
    const g = siteGroup(ctx, s)
    if (crane) {
      // A mobile crane: an orange body, the boom raised and slewed over the fence
      lorry(g, 0, 0, 10, orange, grp => {
        const yellow = new THREE.MeshStandardMaterial({ color: orange, roughness: 0.5, metalness: 0.2 })
        box(grp, 6.5, 1.1, 2.4, -1.2, 1.6, 0, yellow)
        const turret = box(grp, 2.2, 1.2, 2.2, -2.2, 2.7, 0, yellow)
        const boom = new THREE.Mesh(new THREE.BoxGeometry(11, 0.6, 0.7), yellow)
        boom.geometry.translate(5.5, 0, 0)
        boom.position.set(-2.2, 3.3, 0)
        boom.rotation.set(0, -0.9, 0.55)
        boom.castShadow = true
        grp.add(boom)
        void turret
      })
    } else {
      // A flatbed tow truck, white and orange
      lorry(g, 0, 0, 8, white, grp => {
        const bed = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.5, roughness: 0.4 })
        box(grp, 5.4, 0.25, 2.4, -1.4, 1.3, 0, bed)
        const stripe = new THREE.MeshStandardMaterial({ color: orange, roughness: 0.5 })
        box(grp, 5.4, 0.3, 2.42, -1.4, 1.05, 0, stripe)
      })
    }
    // A gate frame in the fence where the truck gets through
    const gateSite = siteAt(ctx, i, t.side, fenceDist[String(t.side)][i] - 0.25 * ctx.M)
    const gg = siteGroup(ctx, gateSite)
    const post = new THREE.MeshStandardMaterial({ color: 0xd9d9d9, metalness: 0.4, roughness: 0.5 })
    const bar = new THREE.MeshStandardMaterial({ color: 0xd8321e, roughness: 0.5 })
    for (const x of [-2.5, 2.5]) box(gg, 0.14, 4.4, 0.14, x, 2.2, 0, post)
    box(gg, 5, 0.12, 0.12, 0, 4.35, 0, post)
    box(gg, 5, 0.18, 0.06, 0, 1.1, -0.1, bar)
    keepFlat(ctx, flat, i, t.side, Math.ceil(9 / (arcLength(ctx.pts) / n / ctx.M)), fenceDist[String(t.side)][i] + 11 * ctx.M)
    footprints.push({ x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: 7 * ctx.M, halfD: 4 * ctx.M })
    void r
  })
}

// ── Spectators behind the fence at the big corners ───────────────────────────

/** Standing spectators: shirts, jeans, a few with their arms up, one with a flag */
function standingAtlas() {
  const CELL_W = 64, CELL_H = 192, COUNT = 8
  return canvasTexture(CELL_W * COUNT, CELL_H, c => {
    const r = rng(271)
    const shirts = ['#c62828', '#1565c0', '#f9a825', '#2e7d32', '#eeeeee', '#212121', '#ef6c00', '#1a6fc4']
    const skins = ['#f1c7a5', '#d9a47c', '#a86f4c', '#6e4630']
    for (let k = 0; k < COUNT; k++) {
      const cx = k * CELL_W + CELL_W / 2
      const skin = skins[Math.floor(r() * skins.length)]
      c.fillStyle = ['#2c3e50', '#37474f', '#4e342e', '#1f2a44'][k % 4]
      c.fillRect(cx - 11, 110, 9, 78); c.fillRect(cx + 2, 110, 9, 78)
      c.fillStyle = shirts[k]
      c.beginPath()
      c.moveTo(cx - 16, 114); c.lineTo(cx - 15, 58); c.quadraticCurveTo(cx, 50, cx + 15, 58); c.lineTo(cx + 16, 114)
      c.closePath(); c.fill()
      c.strokeStyle = shirts[k]; c.lineWidth = 7; c.lineCap = 'round'
      const up = k % 4 === 1, flag = k === 6
      for (const sx of [-1, 1]) {
        const raised = up || (flag && sx > 0)
        c.beginPath(); c.moveTo(cx + sx * 13, 62)
        c.lineTo(cx + sx * (raised ? 20 : 17), raised ? 22 : 108); c.stroke()
      }
      if (flag) {
        c.fillStyle = '#ffffff'; c.fillRect(cx + 20, 6, 3, 40)
        c.fillStyle = '#1a6fc4'; c.fillRect(cx + 23, 6, 22, 15)
      }
      c.fillStyle = skin
      c.beginPath(); c.arc(cx, 40, 10, 0, Math.PI * 2); c.fill()
      c.fillStyle = r() < 0.4 ? shirts[(k + 3) % COUNT] : '#2b1d14'
      c.beginPath(); c.arc(cx, 36, 10.5, Math.PI, Math.PI * 2); c.fill()
    }
  })
}

function buildSpectators(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>) {
  const { pts, M } = ctx
  const n = pts.length
  const stepM = arcLength(pts) / n / M
  const r = rng(n * 29 + 11)
  const atlas = ctx.own(standingAtlas())
  const mat = keepCutoutAtDistance(new THREE.MeshStandardMaterial({ map: atlas, alphaTest: 0.5, roughness: 0.9, side: THREE.DoubleSide }))
  const cells: THREE.Matrix4[][] = Array.from({ length: 8 }, () => [])
  const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), m4 = new THREE.Matrix4()
  const corners = [...ctx.corners].filter(c => c.curv > 1 / 120).sort((a, b) => b.curv - a.curv).slice(0, 8)
  let total = 0
  for (const c of corners) {
    const side = -c.side
    const pad = Math.round(35 / stepM)
    const from = c.start - pad, to = c.end + pad
    let placedHere = 0
    for (let k = from; k <= to && total < 4000; k++) {
      const i = ((k % n) + n) % n
      const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
      const fence = fenceDist[String(side)][i]
      if (fence + 9 * M > cap) continue
      const per = Math.round(stepM * 1.1)
      for (let p = 0; p < per; p++) {
        if (r() < 0.25) continue
        const row = Math.floor(r() * 4)
        const s = siteAt(ctx, i, side, fence + (1.3 + row * 1.6 + r() * 0.5) * M, (r() - 0.5) * stepM)
        if (footprints.some(fp => onFootprint(fp, s.at.x, s.at.z, 0.5 * M))) continue
        const h = 0.95 + r() * 0.15
        // Facing the track, turned a little this way or that
        q.setFromAxisAngle(up, Math.atan2(-s.out.x, -s.out.z) + (r() - 0.5) * 0.6)
        m4.compose(new THREE.Vector3(s.at.x, s.y + 0.88 * h * M, s.at.z), q, new THREE.Vector3(0.72 * h * M, 1.8 * h * M, 1))
        cells[Math.floor(r() * 8)].push(m4.clone())
        total++; placedHere++
      }
    }
    if (placedHere) {
      const i = ((Math.floor((from + to) / 2) % n) + n) % n
      keepFlat(ctx, flat, i, side, Math.ceil((to - from) / 2), fenceDist[String(side)][i] + 9 * M)
      // A strip for the trees to keep off
      const s = siteAt(ctx, i, side, fenceDist[String(side)][i] + 4 * M)
      footprints.push({ x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: (to - from) / 2 * stepM * M, halfD: 5 * M })
    }
  }
  cells.forEach((list, cell) => {
    if (!list.length) return
    const g = new THREE.PlaneGeometry(1, 1)
    const uv = g.attributes.uv as THREE.BufferAttribute
    for (let k = 0; k < uv.count; k++) uv.setX(k, (cell + uv.getX(k)) / 8)
    const inst = new THREE.InstancedMesh(g, mat, list.length)
    list.forEach((m, k) => inst.setMatrixAt(k, m))
    inst.receiveShadow = true
    inst.computeBoundingSphere()
    ctx.scene.add(inst)
  })
}

// ── Paddock behind the garages ───────────────────────────────────────────────

function truckLivery() {
  return canvasTexture(512, 128, c => {
    const g = c.createLinearGradient(0, 0, 0, 128)
    g.addColorStop(0, '#1a6fc4'); g.addColorStop(1, '#155aa2')
    c.fillStyle = g; c.fillRect(0, 0, 512, 128)
    c.fillStyle = '#ffffff'; c.fillRect(0, 86, 512, 8)
    c.fillStyle = '#3fd0c9'; c.fillRect(0, 98, 512, 6)
    c.font = '900 52px "Montserrat", "Arial Black", system-ui, sans-serif'
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffffff'
    c.fillText('SIM RACING ENGINEER', 256, 48)
  })
}

function buildPaddock(ctx: TracksideContext, footprints: Footprint[], flat: Record<string, Float64Array>,
  pits: { c: number; side: number; back: number; length: number } | null) {
  if (!pits) return
  const { M } = ctx
  const n = ctx.pts.length
  const stepM = arcLength(ctx.pts) / n / M
  const livery = ctx.own(truckLivery())
  const trailerMats = (() => {
    const side = new THREE.MeshStandardMaterial({ map: livery, roughness: 0.5, metalness: 0.2 })
    const plain = new THREE.MeshStandardMaterial({ color: 0x155aa2, roughness: 0.5, metalness: 0.2 })
    return [plain, plain, plain, plain, side, side]
  })()
  const tentWhite = new THREE.MeshStandardMaterial({ color: 0xf4f5f6, roughness: 0.7 })
  const tentGlass = new THREE.MeshStandardMaterial({ color: 0x2a3a48, roughness: 0.15, metalness: 0.3 })
  const tarmac = new THREE.MeshStandardMaterial({ color: 0x55565a, roughness: 0.95 })
  const DEPTH = 34
  const count = Math.max(2, Math.floor(pits.length / 16))
  let built = 0
  for (let k = 0; k < count; k++) {
    const alongM = (k - (count - 1) / 2) * 16
    const i = ((pits.c + Math.round(alongM / stepM)) % n + n) % n
    const s = siteAt(ctx, i, pits.side, pits.back + (DEPTH / 2 + 2) * M)
    const cap = pits.side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
    if (pits.back + (DEPTH + 4) * M > cap) continue
    const g = siteGroup(ctx, s)
    plinth(ctx, g, s, 8.2, DEPTH / 2)
    box(g, 16.4, 0.4, DEPTH, 0, -0.12, 0, tarmac)
    if (k % 3 === 1) {
      // A hospitality tent: glass front, white walls, a pitched roof
      box(g, 13, 3.2, 10, 0, 1.6, 2, tentWhite)
      box(g, 12.6, 2.6, 0.1, 0, 1.5, -3.02, tentGlass)
      const roof = new THREE.Shape()
      roof.moveTo(-5.4, 0); roof.lineTo(0, 1.8); roof.lineTo(5.4, 0); roof.closePath()
      const rg = new THREE.ExtrudeGeometry(roof, { depth: 13.4, bevelEnabled: false })
      rg.rotateY(Math.PI / 2).translate(-6.7, 3.2, 2)
      const rm = new THREE.Mesh(rg, tentWhite)
      rm.castShadow = true
      g.add(rm)
    } else {
      // A team truck, and a van beside it
      lorry(g, 0, -6, 16, 0x1a6fc4, grp => { box(grp, 12.5, 3.3, 2.5, -1.6, 2.8, 0, trailerMats) })
      lorry(g, -1, 6, 6, 0xeeeeee, grp => {
        box(grp, 3.6, 1.6, 2.2, -1.0, 2.0, 0, new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 }))
      })
    }
    built++
  }
  if (built) {
    keepFlat(ctx, flat, pits.c, pits.side, Math.ceil(pits.length / 2 / stepM) + 2, pits.back + (DEPTH + 4) * M)
    const s = siteAt(ctx, pits.c, pits.side, pits.back + (DEPTH / 2 + 2) * M)
    footprints.push({ x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: (pits.length / 2 + 2) * M, halfD: (DEPTH / 2 + 3) * M })
  }
}

// ── Car parks ────────────────────────────────────────────────────────────────

function buildCarParks(ctx: TracksideContext, footprints: Footprint[], flat: Record<string, Float64Array>,
  near: { i: number; side: number; dist: number }[]) {
  const { M } = ctx
  const r = rng(ctx.pts.length * 41 + 5)
  const lines = ctx.own(canvasTexture(256, 256, c => {
    c.fillStyle = '#4b4c50'; c.fillRect(0, 0, 256, 256)
    c.fillStyle = '#e8e8e8'
    for (let x = 0; x < 256; x += 32) c.fillRect(x, 0, 3, 100)
    for (let x = 0; x < 256; x += 32) c.fillRect(x, 156, 3, 100)
  }, true))
  const W = 60, D = 30
  const bodyGeo = new THREE.BoxGeometry(4.3, 0.75, 1.8)
  bodyGeo.translate(0, 0.65, 0)
  const cabinGeo = new THREE.BoxGeometry(2.2, 0.6, 1.62)
  cabinGeo.translate(-0.25, 1.3, 0)
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.4, envMap: ctx.envMap })
  const cabinMat = new THREE.MeshStandardMaterial({ color: 0x1e2429, roughness: 0.15, metalness: 0.5 })
  const colours = [0xe8e8e8, 0x2a2a2e, 0x8a9096, 0xb8bcc2, 0x1f3f7a, 0x8a1c1c, 0xf2f2f2, 0x3d4a3a]
  for (const spot of near) {
    const s = siteAt(ctx, spot.i, spot.side, spot.dist + (D / 2) * M)
    if (!siteClear(ctx, footprints, s, W / 2 + 2, D / 2 + 2, 20)) continue
    // Only on ground that is near enough level with it: a car park on a
    // four-metre bank, or half dug into a hill, looks worse than none
    const span = groundSpan(ctx, s, W / 2, D / 2)
    if (span.below > 1.2 || span.above > 0.6) continue
    const g = siteGroup(ctx, s)
    plinth(ctx, g, s, W / 2, D / 2)
    const lot = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: lines, roughness: 0.95 }))
    const lt = lot.material.map!
    lt.repeat.set(W / 12, D / 12)
    lot.rotation.x = -Math.PI / 2
    lot.position.y = 0.05
    lot.receiveShadow = true
    g.add(lot)
    const bodies: THREE.Matrix4[] = [], cols: THREE.Color[] = []
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion()
    for (const rowZ of [-D / 4, D / 4])
      for (let x = -W / 2 + 2; x < W / 2 - 2; x += 2.5) {
        if (r() < 0.25) continue
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 + (r() < 0.5 ? 0 : Math.PI) + (r() - 0.5) * 0.08)
        bodies.push(m4.compose(new THREE.Vector3(x, 0, rowZ + (r() - 0.5) * 0.4), q, new THREE.Vector3(1, 1, 1)).clone())
        cols.push(new THREE.Color(colours[Math.floor(r() * colours.length)]))
      }
    for (const [geo, mat, tint] of [[bodyGeo, bodyMat, true], [cabinGeo, cabinMat, false]] as const) {
      const inst = new THREE.InstancedMesh(geo, mat, bodies.length)
      bodies.forEach((m, k) => { inst.setMatrixAt(k, m); if (tint) inst.setColorAt(k, cols[k]) })
      inst.castShadow = true; inst.receiveShadow = true
      g.add(inst)
    }
    keepFlat(ctx, flat, spot.i, spot.side, Math.ceil((W / 2 + 4) / (arcLength(ctx.pts) / ctx.pts.length / M)), spot.dist + (D + 4) * M)
    footprints.push({ x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: (W / 2 + 2) * M, halfD: (D / 2 + 2) * M })
  }
}

// ── Service clutter behind the fence ─────────────────────────────────────────

/** What every circuit has lying about behind its barriers: grey electrical
 *  cabinets with a cable tray running from them, and now and then a few
 *  shipping containers stacked by an access road */
function buildServiceClutter(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>) {
  const { pts, M } = ctx
  const n = pts.length
  const stepM = arcLength(pts) / n / M
  const r = rng(n * 53 + 19)
  const cabinet: THREE.Matrix4[] = [], tray: THREE.Matrix4[] = []
  const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0)
  const yawOf = (st: Site) => Math.atan2(st.out.x, st.out.z)

  // Cabinets every 150 m or so, alternating sides, just behind the fence
  const every = Math.max(4, Math.round(150 / stepM))
  for (let i = Math.round(every / 3), k = 0; i < n; i += every, k++) {
    const side = k % 2 ? 1 : -1
    const st = siteAt(ctx, i, side, fenceDist[String(side)][i] + 2.2 * M)
    if (!siteClear(ctx, footprints, st, 1.5, 1, 3)) continue
    q.setFromAxisAngle(up, yawOf(st))
    for (let b = 0; b < 1 + Math.floor(r() * 2); b++) {
      const along = (b - 0.5) * 1.1 * M
      cabinet.push(new THREE.Matrix4().compose(
        new THREE.Vector3(st.at.x + st.along.x * along, st.y + 0.75 * M, st.at.z + st.along.z * along), q, new THREE.Vector3(1, 1, 1)))
    }
    // The cable tray, low along the back of the fence for a stretch
    const len = 20 + r() * 30
    tray.push(new THREE.Matrix4().compose(
      new THREE.Vector3(st.at.x - st.out.x * 1.2 * M + st.along.x * len / 2 * M, st.y + 0.12 * M, st.at.z - st.out.z * 1.2 * M + st.along.z * len / 2 * M),
      new THREE.Quaternion().setFromAxisAngle(up, yawOf(st)), new THREE.Vector3(len, 1, 1)))
    footprints.push({ x: st.at.x, z: st.at.z, ux: st.along.x, uz: st.along.z, halfL: 2 * M, halfD: 1.5 * M })
  }
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) => {
    if (!list.length) return
    const inst = new THREE.InstancedMesh(geo, mat, list.length)
    list.forEach((m, k) => inst.setMatrixAt(k, m))
    inst.castShadow = true; inst.receiveShadow = true
    inst.computeBoundingSphere()
    ctx.scene.add(inst)
  }
  put(new THREE.BoxGeometry(1.0 * M, 1.5 * M, 0.5 * M), new THREE.MeshStandardMaterial({ color: 0x9da3a8, metalness: 0.4, roughness: 0.5 }), cabinet)
  put(new THREE.BoxGeometry(M, 0.12 * M, 0.3 * M), new THREE.MeshStandardMaterial({ color: 0x6f757b, metalness: 0.5, roughness: 0.5 }), tray)

  // Containers: a cluster every kilometre or so, set further back
  const containerMats = [0x2f6db0, 0xb8452c, 0x3d7a4a, 0xd0a030, 0x7a7f86].map(c => {
    const tex = ctx.own(canvasTexture(128, 64, cv => {
      cv.fillStyle = '#ffffff'; cv.fillRect(0, 0, 128, 64)
      cv.fillStyle = 'rgba(0,0,0,0.22)'
      for (let x = 0; x < 128; x += 6) cv.fillRect(x, 0, 2, 64)
    }, true))
    return new THREE.MeshStandardMaterial({ color: c, map: tex, roughness: 0.6, metalness: 0.3 })
  })
  const clusters = Math.max(2, Math.round(stepM * n / 1000))
  for (let c = 0; c < clusters; c++) {
    const i = Math.floor(((c + 0.5 + (r() - 0.5) * 0.4) / clusters) * n) % n
    const side = r() < 0.5 ? 1 : -1
    const dist = fenceDist[String(side)][i] + 9 * M
    const st = siteAt(ctx, i, side, dist)
    if (!siteClear(ctx, footprints, st, 8, 4, 12)) continue
    // Only where the ground can be level under all of them: squeezed against
    // another part of the circuit the verge slopes away, and they stood in the air
    if (!levelSite(ctx, st, 8, 4)) continue
    const g = siteGroup(ctx, st)
    const count = 2 + Math.floor(r() * 3)
    for (let k = 0; k < count; k++) {
      const stacked = k === count - 1 && count > 2
      const x = stacked ? -3 + r() : (k - (count - 1) / 2) * 3.0 - 3
      const cont = new THREE.Mesh(new THREE.BoxGeometry(6.06, 2.59, 2.44), containerMats[Math.floor(r() * containerMats.length)])
      cont.rotation.y = Math.PI / 2 + (r() - 0.5) * 0.12
      cont.position.set(stacked ? x : x, stacked ? 2.59 + 1.3 : 1.3, stacked ? 0 : (r() - 0.5) * 0.6)
      cont.castShadow = true; cont.receiveShadow = true
      g.add(cont)
    }
    claim(ctx, footprints, flat, st, 8, 4)
  }
}

// ── Start gantry ─────────────────────────────────────────────────────────────

/** Over the start line: two lattice towers and a lattice beam in white-painted
 *  steel, a start/finish board on the beam, and the light box hung beneath it
 *  facing the grid — five columns of lamps under their hoods, dark until a start. */
function buildStartGantry(ctx: TracksideContext) {
  const { scene, pts, perp, M } = ctx
  const i = 2 % pts.length
  const p = pts[i]
  const right = perp[i].clone().setY(0).normalize()
  const fwd = new THREE.Vector3(right.z, 0, -right.x)
  const up = new THREE.Vector3(0, 1, 0)
  const base = p.y - 0.13 * M
  const posD = ctx.edge(1, i) + ctx.kerbWidth + 2.5 * M, negD = ctx.edge(-1, i) + ctx.kerbWidth + 2.5 * M
  const H = 9 * M, HALF = 0.55 * M

  const steel = new THREE.MeshStandardMaterial({ color: 0xeef0f2, metalness: 0.5, roughness: 0.4, envMap: ctx.envMap })
  const tubes: [THREE.Vector3, THREE.Vector3, number][] = []
  const towerAt = (d: number) => p.clone().addScaledVector(right, d).setY(base)
  const towers = [towerAt(posD), towerAt(-negD)]
  for (const t of towers) {
    truss(tubes, t, t.clone().setY(base + H), right, fwd, HALF, 1.1 * M, 0.07 * M, 0.035 * M)
    // A footing under each
    const foot = new THREE.Mesh(new THREE.BoxGeometry(1.8 * M, 0.5 * M, 1.8 * M),
      new THREE.MeshStandardMaterial({ color: 0xb8b4ac, roughness: 0.95 }))
    foot.position.copy(t).setY(base + 0.2 * M)
    foot.receiveShadow = true
    scene.add(foot)
  }
  const beamY = base + H - HALF
  const beamA = towers[1].clone().setY(beamY), beamB = towers[0].clone().setY(beamY)
  truss(tubes, beamA, beamB, fwd, up, HALF, 1.1 * M, 0.07 * M, 0.035 * M)
  scene.add(members(tubes, steel))

  const span = posD + negD
  const mid = p.clone().addScaledVector(right, (posD - negD) / 2)
  const face = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], at: THREE.Vector3, facing: THREE.Vector3) => {
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.copy(at)
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), facing)
    mesh.castShadow = true
    mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  }

  // The board on the beam, both faces: chequers at the ends, the words between
  const board = ctx.own(canvasTexture(1024, 128, c => {
    c.fillStyle = '#101418'; c.fillRect(0, 0, 1024, 128)
    const chequer = (x0: number) => {
      for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) {
        c.fillStyle = (x + y) % 2 ? '#ffffff' : '#101418'
        c.fillRect(x0 + x * 24, 16 + y * 24, 24, 24)
      }
    }
    chequer(24); chequer(1024 - 24 - 144)
    c.fillStyle = '#ffffff'
    c.font = '900 64px system-ui, sans-serif'
    c.textAlign = 'center'; c.textBaseline = 'middle'
    c.fillText('START  ·  FINISH', 512, 68)
  }))
  const boardMat = new THREE.MeshStandardMaterial({ map: board, roughness: 0.5 })
  const rim = new THREE.MeshStandardMaterial({ color: 0x101418, roughness: 0.6 })
  const boardGeo = new THREE.BoxGeometry(span * 0.62, 0.95 * M, 0.12 * M)
  for (const facing of [fwd.clone().negate(), fwd]) {
    const at = mid.clone().setY(beamY).addScaledVector(facing, HALF + 0.08 * M)
    face(boardGeo, [rim, rim, rim, rim, boardMat, rim], at, facing)
  }

  // The light box, hung from the beam on two rods, lamps towards the grid
  const toGrid = fwd.clone().negate()
  const boxY = beamY - HALF - 1.35 * M
  const boxAt = mid.clone().setY(boxY)
  face(new THREE.BoxGeometry(4.6 * M, 1.5 * M, 0.45 * M), new THREE.MeshStandardMaterial({ color: 0x141619, roughness: 0.55 }), boxAt, toGrid)
  const rods: [THREE.Vector3, THREE.Vector3, number][] = []
  for (const s of [-1.6, 1.6]) {
    const top = boxAt.clone().addScaledVector(right, s * M).setY(beamY - HALF)
    rods.push([top, top.clone().setY(boxY + 0.75 * M), 0.04 * M])
  }
  scene.add(members(rods, steel))
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x3a0606, emissive: 0x260000, roughness: 0.25, metalness: 0.1 })
  const hoodMat = new THREE.MeshStandardMaterial({ color: 0x0c0d0e, roughness: 0.7 })
  const lampGeo = new THREE.CylinderGeometry(0.2 * M, 0.2 * M, 0.06 * M, 20).rotateX(Math.PI / 2)
  const hoodGeo = new THREE.BoxGeometry(0.5 * M, 0.05 * M, 0.3 * M)
  for (let col = 0; col < 5; col++) for (const row of [0.33, -0.33]) {
    const at = boxAt.clone()
      .addScaledVector(right, (col - 2) * 0.85 * M)
      .setY(boxY + row * M)
      .addScaledVector(toGrid, 0.25 * M)
    face(lampGeo, lampMat, at, toGrid)
    face(hoodGeo, hoodMat, at.clone().setY(at.y + 0.24 * M).addScaledVector(toGrid, 0.1 * M), toGrid)
  }
}

// ── Tecpro barriers at the heaviest stops ────────────────────────────────────

/** Per side, the stations where foam barrier blocks stand in front of the fence
 *  instead of a tyre wall: the gravel traps of the three tightest corners, where
 *  a car arrives hardest */
function tecproStations(ctx: TracksideContext) {
  const n = ctx.pts.length
  const out: Record<string, Uint8Array> = { '-1': new Uint8Array(n), '1': new Uint8Array(n) }
  const heavy = [...ctx.corners].filter(c => c.curv > 1 / 90).sort((a, b) => b.curv - a.curv)
  let taken = 0
  for (const c of heavy) {
    if (taken >= 3) break
    // The outside of the corner, where the trap is
    const side = -c.side
    const trap = ctx.gravel(side).find(g => g.s <= c.end + 5 && g.e >= c.start - 5)
    if (!trap) continue
    const set = out[String(side)]
    if (set[trap.s]) continue
    for (let i = trap.s; i <= Math.min(trap.e, n - 1); i++) set[i] = 1
    taken++
  }
  return out
}

/** Blocks a metre and a half long, strapped, blue and white by turns, laid end to
 *  end along the fence where tecproStations says */
function buildTecpro(ctx: TracksideContext, fence: Record<string, FenceRun[]>, stations: Record<string, Uint8Array>) {
  const { scene, M } = ctx
  const BLOCK = 1.5, H = 1.05, D = 0.95
  const skin = ctx.own(canvasTexture(256, 128, c => {
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, 256, 128)
    // Moulded seams at the ends, the webbing straps round it, a panel between
    const seam = c.createLinearGradient(0, 0, 256, 0)
    seam.addColorStop(0, 'rgba(0,0,0,0.45)'); seam.addColorStop(0.04, 'rgba(0,0,0,0)')
    seam.addColorStop(0.96, 'rgba(0,0,0,0)'); seam.addColorStop(1, 'rgba(0,0,0,0.45)')
    c.fillStyle = seam; c.fillRect(0, 0, 256, 128)
    c.fillStyle = 'rgba(25,25,25,0.9)'
    c.fillRect(0, 22, 256, 9); c.fillRect(0, 97, 256, 9)
    c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(70, 44, 116, 40)
    weather(c, 256, 128, 41, 0.5)
  }))
  skin.anisotropy = ctx.anisotropy
  const geo = new THREE.BoxGeometry(BLOCK * 0.97 * M, H * M, D * M)
  const mat = new THREE.MeshStandardMaterial({ map: skin, roughness: 0.7 })
  // The circuit's own blue and white, as on the boards along the fence
  const colours = [new THREE.Color(0x1a6fc4), new THREE.Color(0xeef0f2)]
  const mats: THREE.Matrix4[] = [], cols: THREE.Color[] = []
  const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1)
  for (const [key, runs] of Object.entries(fence)) {
    const on = stations[key]
    for (const run of runs) {
      let carry = 0, count = 0
      for (let k = 0; k + 1 < run.pts.length; k++) {
        const a = run.pts[k], b = run.pts[k + 1]
        const seg = a.distanceTo(b)
        if (!on[run.station[k]] || seg < 1e-6) { carry = 0; continue }
        const inn = run.inward[k]
        q.setFromAxisAngle(up, Math.atan2(-(b.z - a.z), b.x - a.x))
        let d = carry
        for (; d < seg; d += BLOCK * M) {
          const u = d / seg
          mats.push(new THREE.Matrix4().compose(new THREE.Vector3(
            a.x + (b.x - a.x) * u + inn.x * (D / 2 + 0.25) * M,
            a.y + (b.y - a.y) * u + H / 2 * M,
            a.z + (b.z - a.z) * u + inn.z * (D / 2 + 0.25) * M), q, one))
          cols.push(colours[count++ % 2])
        }
        carry = d - seg
      }
    }
  }
  if (!mats.length) return
  const inst = new THREE.InstancedMesh(geo, mat, mats.length)
  mats.forEach((m, k) => { inst.setMatrixAt(k, m); inst.setColorAt(k, cols[k]) })
  inst.castShadow = true; inst.receiveShadow = true
  inst.computeBoundingSphere()
  scene.add(inst)
}

// ── Places beside the pits for the circuit's own buildings ───────────────────

/** A site near the garages — past either end of them, behind the fence — that
 *  keeps clear of the circuit, of what already stands there, and of ground that
 *  falls or rises too far under it. Without garages, near the start line. */
function siteNearPits(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  pits: PitSite | null, halfL: number, halfD: number) {
  const { M } = ctx
  const n = ctx.pts.length
  const stepM = arcLength(ctx.pts) / n / M
  const centre = pits ? pits.c : 2
  const reach = pits ? pits.length / 2 : 0
  const sides = pits ? [pits.side, -pits.side] : [1, -1]
  for (const side of sides)
    for (const offM of [20, 50, 80, 115, 150, 190])
      for (const sgn of [1, -1])
        for (const back of [halfD + 6, halfD + 22, halfD + 40]) {
          const i = ((centre + sgn * Math.round((reach + offM + halfL) / stepM)) % n + n) % n
          const s = siteAt(ctx, i, side, fenceDist[String(side)][i] + back * M)
          const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
          if (fenceDist[String(side)][i] + (back + halfD + 3) * M > cap) continue
          if (!siteClear(ctx, footprints, s, halfL + 1, halfD + 1, 8)) continue
          const span = groundSpan(ctx, s, halfL, halfD)
          if (span.below > 2.5 || span.above > 1) continue
          if (!levelSite(ctx, s, halfL, halfD)) continue
          return s
        }
  return null
}

/** The road beside a point of a site: the nearest point of the circuit near the
 *  site's own station, how far the point is from it, and the ground's height
 *  there in the site's metres relative to the site's level. A long site laid
 *  level at its middle floats at one end and sinks at the other on a gradient;
 *  this is what each thing on it stands on instead. */
function groundInSite(ctx: TracksideContext, s: Site, x: number, z: number, window: number) {
  const { pts, M } = ctx
  const n = pts.length
  const xAxis = s.along.clone()
  if (new THREE.Vector3().crossVectors(xAxis, new THREE.Vector3(0, 1, 0)).dot(s.out) < 0) xAxis.negate()
  const px = s.at.x + xAxis.x * x * M + s.out.x * z * M
  const pz = s.at.z + xAxis.z * x * M + s.out.z * z * M
  let best = Infinity, y = s.y, station = s.i
  for (let k = -window; k <= window; k++) {
    const j = ((s.i + k) % n + n) % n
    const a = pts[j], b = pts[(j + 1) % n]
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz
    const t = l2 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / l2)) : 0
    const d2 = (px - a.x - t * dx) ** 2 + (pz - a.z - t * dz) ** 2
    if (d2 < best) {
      best = d2
      station = t > 0.5 ? (j + 1) % n : j
      y = a.y + t * (b.y - a.y) + ctx.lift(s.side, station) - 0.14 * M
    }
  }
  const lateral = Math.sqrt(best)
  const cap = s.side > 0 ? ctx.clear.pos[station] : ctx.clear.neg[station]
  // The verge keeps level only so far out, and never right up to another part
  // of the circuit (see the verge's apron)
  const levelTo = Math.min(ctx.apronOuter + 80 * M, cap - 7 * M)
  return { dy: (y - s.y) / M, station, lateral, level: lateral + 3 * M <= levelTo }
}

/** Keeps the ground level under all of a site's rectangle — measured from the
 *  point of the circuit nearest each part of it, which on the outside of a bend
 *  is further out than at its middle — and the trees and later buildings off it.
 *  Returns whether all of it can be level. */
function flattenUnder(ctx: TracksideContext, flat: Record<string, Float64Array>, s: Site, halfL: number, halfD: number) {
  const { M } = ctx
  const n = ctx.pts.length
  const stepM = arcLength(ctx.pts) / n / M
  const window = Math.ceil((halfL + halfD + 30) / stepM)
  const f = flat[String(s.side)]
  let ok = true
  const xs = Math.max(1, Math.ceil(halfL / 3)), zs = Math.max(1, Math.ceil(halfD / 3))
  for (let a = -xs; a <= xs; a++) for (let b = -zs; b <= zs; b++) {
    const g = groundInSite(ctx, s, a / xs * (halfL + 1), b / zs * (halfD + 1), window)
    if (!g.level) ok = false
    for (let k = -2; k <= 2; k++) {
      const j = (g.station + k + n) % n
      f[j] = Math.max(f[j], g.lateral + 3 * M)
    }
  }
  return ok
}

/** Whether a site's rectangle can all be level ground — test before building */
function levelSite(ctx: TracksideContext, s: Site, halfL: number, halfD: number) {
  const n = ctx.pts.length
  const window = Math.ceil((halfL + halfD + 30) / (arcLength(ctx.pts) / n / ctx.M))
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1])
    if (!groundInSite(ctx, s, a * halfL, b * halfD, window).level) return false
  return true
}

/** Keeps the ground level under a site and the trees and later buildings off it */
function claim(ctx: TracksideContext, footprints: Footprint[], flat: Record<string, Float64Array>, s: Site,
  halfL: number, halfD: number) {
  const { M } = ctx
  const stepM = arcLength(ctx.pts) / ctx.pts.length / M
  const dist = Math.hypot(s.at.x - ctx.pts[s.i].x, s.at.z - ctx.pts[s.i].z)
  keepFlat(ctx, flat, s.i, s.side, Math.ceil((halfL + 3) / stepM), dist + (halfD + 3) * M)
  flattenUnder(ctx, flat, s, halfL, halfD)
  footprints.push({ x: s.at.x, z: s.at.z, ux: s.along.x, uz: s.along.z, halfL: (halfL + 1) * M, halfD: (halfD + 1) * M })
}

/** A board with text on it, for the front of a building, shrunk to fit */
function signTexture(text: string, bg: string, fg: string, w = 1024, h = 128, mark?: (c: CanvasRenderingContext2D) => void) {
  return canvasTexture(w, h, c => {
    c.fillStyle = bg; c.fillRect(0, 0, w, h)
    mark?.(c)
    c.fillStyle = fg
    c.textAlign = 'center'; c.textBaseline = 'middle'
    let size = h * 0.62
    c.font = `800 ${size}px system-ui, sans-serif`
    while (c.measureText(text).width > w * (mark ? 0.72 : 0.9) && size > 10) {
      size -= 2
      c.font = `800 ${size}px system-ui, sans-serif`
    }
    c.fillText(text, mark ? w * 0.58 : w / 2, h * 0.54)
  })
}

// ── Race control, medical centre and helipad ─────────────────────────────────

function buildRaceControl(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>, pits: PitSite | null) {
  const concrete = ctx.own(concreteTexture(23))
  concrete.anisotropy = ctx.anisotropy
  const wall = new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.85 })
  const glass = new THREE.MeshStandardMaterial({ color: 0x1c2833, roughness: 0.06, metalness: 0.6, envMap: ctx.envMap })
  const white = new THREE.MeshStandardMaterial({ color: 0xf2f3f4, roughness: 0.6 })
  const steel = new THREE.MeshStandardMaterial({ color: 0xb9bec4, metalness: 0.6, roughness: 0.4, envMap: ctx.envMap })
  // A sign facing the track, which is the site's -z
  const sign = (g: THREE.Object3D, tex: THREE.Texture, w: number, h: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h).rotateY(Math.PI), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }))
    m.position.set(x, y, z)
    g.add(m)
  }

  // Race control: a concrete ground floor, the glazed control room above it
  // looking over the circuit, a mast on the roof
  {
    const s = siteNearPits(ctx, fenceDist, footprints, pits, 11, 7)
    if (s) {
      const g = siteGroup(ctx, s)
      plinth(ctx, g, s, 11, 7)
      box(g, 22, 0.3, 14, 0, 0.0, 0, new THREE.MeshStandardMaterial({ color: 0x6a6b6f, roughness: 0.95 }))
      box(g, 20, 4, 12, 0, 2.15, 0, wall)
      box(g, 20.6, 3.6, 12.6, 0, 5.95, -0.3, glass)
      for (let x = -10; x <= 10; x += 2.5) box(g, 0.14, 3.6, 0.14, x, 5.95, -6.62, white)
      box(g, 21.4, 0.45, 13.6, 0, 7.95, -0.4, white)
      box(g, 20.6, 0.35, 0.9, 0, 4.1, -6.8, white)
      box(g, 11.4, 1.6, 0.25, 0, 9.0, -5.9, white)
      sign(g, ctx.own(signTexture('RACE CONTROL', '#101418', '#ffffff')), 11, 1.35, 0, 9.0, -6.05)
      const mast: [THREE.Vector3, THREE.Vector3, number][] = [[new THREE.Vector3(8, 8.2, 3), new THREE.Vector3(8, 17, 3), 0.08]]
      for (const y of [11, 13.5, 16]) mast.push([new THREE.Vector3(7.2, y, 3), new THREE.Vector3(8.8, y, 3), 0.03])
      g.add(members(mast, steel))
      claim(ctx, footprints, flat, s, 11, 7)
    }
  }

  // Medical centre: low, white, a red cross on the front and on the roof, an
  // ambulance at the door
  {
    const s = siteNearPits(ctx, fenceDist, footprints, pits, 10, 7)
    if (s) {
      const g = siteGroup(ctx, s)
      plinth(ctx, g, s, 10, 7)
      const clinic = new THREE.MeshStandardMaterial({ color: 0xf4f4f1, roughness: 0.7 })
      box(g, 20, 0.3, 14, 0, 0, 0, new THREE.MeshStandardMaterial({ color: 0x6a6b6f, roughness: 0.95 }))
      box(g, 15, 4.2, 9, 0, 2.25, 2, clinic)
      box(g, 15.4, 0.4, 9.4, 0, 4.5, 2, white)
      box(g, 4, 2.6, 0.1, -4, 1.45, -2.52, glass)
      const cross = (c: CanvasRenderingContext2D) => {
        c.fillStyle = '#d42020'; c.fillRect(34, 24, 80, 80)
        c.fillStyle = '#ffffff'; c.fillRect(64, 36, 20, 56); c.fillRect(46, 54, 56, 20)
      }
      sign(g, ctx.own(signTexture('MEDICAL CENTRE', '#ffffff', '#c41c1c', 1024, 128, cross)), 9, 1.1, 2.5, 3.3, -2.56)
      const roofCross = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: ctx.own(canvasTexture(128, 128, c => {
          c.fillStyle = '#ffffff'; c.fillRect(0, 0, 128, 128)
          c.fillStyle = '#d42020'; c.fillRect(46, 12, 36, 104); c.fillRect(12, 46, 104, 36)
        })), roughness: 0.6 }))
      roofCross.position.set(0, 4.72, 2)
      g.add(roofCross)
      lorry(g, 3.5, -4.8, 6.6, 0xf6f6f2, grp => {
        box(grp, 4.2, 2.3, 2.3, -1.1, 2.3, 0, new THREE.MeshStandardMaterial({ color: 0xf6f6f2, roughness: 0.5 }))
        box(grp, 4.22, 0.32, 2.32, -1.1, 1.75, 0, new THREE.MeshStandardMaterial({ color: 0xd42020, roughness: 0.5 }))
        box(grp, 4.22, 0.14, 2.32, -1.1, 2.1, 0, new THREE.MeshStandardMaterial({ color: 0xf0d020, roughness: 0.5 }))
      })
      claim(ctx, footprints, flat, s, 10, 7)
    }
  }

  // Helipad: a square of concrete, the yellow ring and white H, lights at the
  // corners and a windsock to one side
  {
    const s = siteNearPits(ctx, fenceDist, footprints, pits, 13, 13)
    if (s) {
      const g = siteGroup(ctx, s)
      plinth(ctx, g, s, 13, 13)
      box(g, 26, 0.35, 26, 0, 0.02, 0, new THREE.MeshStandardMaterial({ color: 0x9a9da1, roughness: 0.9 }))
      const pad = ctx.own(canvasTexture(512, 512, c => {
        c.fillStyle = '#7d8084'; c.fillRect(0, 0, 512, 512)
        weather(c, 512, 512, 57, 0.8)
        c.strokeStyle = '#ffffff'; c.lineWidth = 10; c.strokeRect(20, 20, 472, 472)
        c.strokeStyle = '#f2c417'; c.lineWidth = 22
        c.beginPath(); c.arc(256, 256, 190, 0, Math.PI * 2); c.stroke()
        c.fillStyle = '#ffffff'
        c.fillRect(176, 146, 44, 220); c.fillRect(292, 146, 44, 220); c.fillRect(176, 234, 160, 44)
      }))
      pad.anisotropy = ctx.anisotropy
      const top = new THREE.Mesh(new THREE.PlaneGeometry(24, 24).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: pad, roughness: 0.85 }))
      top.position.y = 0.2
      top.receiveShadow = true
      g.add(top)
      const lamp = new THREE.MeshStandardMaterial({ color: 0x3fb06a, emissive: 0x2fa05a, emissiveIntensity: 0.5, roughness: 0.3 })
      for (const x of [-11.5, 11.5]) for (const z of [-11.5, 11.5]) box(g, 0.3, 0.25, 0.3, x, 0.32, z, lamp)
      // Windsock: a pole and an orange cone streaming off it
      box(g, 0.12, 6, 0.12, 12.2, 3.2, 12.2, steel)
      const sock = new THREE.Mesh(new THREE.ConeGeometry(0.45, 2.4, 12, 1, true).rotateZ(Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.7, side: THREE.DoubleSide }))
      sock.position.set(11.0, 5.8, 12.2)
      sock.rotation.y = 0.6
      sock.castShadow = true
      g.add(sock)
      claim(ctx, footprints, flat, s, 13, 13)
    }
  }
}

// ── Video wall ───────────────────────────────────────────────────────────────

/** Big screens on steel legs, one across the track from each grandstand, facing
 *  its crowd; with no grandstand, one near the garages. The screens are handed
 *  back: what they show is the viewer's business. */
function buildVideoWalls(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>, pits: PitSite | null, stands: { i: number; side: number; dist: number }[]) {
  const { M } = ctx
  const n = ctx.pts.length
  const stepM = arcLength(ctx.pts) / n / M
  const W = 14
  const screens: THREE.Mesh[] = []
  const placed: THREE.Vector3[] = []
  for (const stand of stands) {
    const side = -stand.side
    for (const offM of [0, 30, -30, 60, -60, 100, -100, 150, -150]) {
      const i = ((stand.i + Math.round(offM / stepM)) % n + n) % n
      const cand = siteAt(ctx, i, side, fenceDist[String(side)][i] + 5 * M)
      const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
      if (fenceDist[String(side)][i] + 10 * M > cap) continue
      // Not two walls side by side where stands are close together
      if (placed.some(p => p.distanceTo(cand.at) < 90 * M)) continue
      if (!siteClear(ctx, footprints, cand, W / 2 + 1, 2.5, 4)) continue
      if (!levelSite(ctx, cand, W / 2, 2.5)) continue
      screens.push(videoWallAt(ctx, footprints, flat, cand))
      placed.push(cand.at)
      break
    }
  }
  if (!screens.length) {
    const s = siteNearPits(ctx, fenceDist, footprints, pits, W / 2 + 1, 2.5)
    if (s) screens.push(videoWallAt(ctx, footprints, flat, s))
  }
  return screens
}

function videoWallAt(ctx: TracksideContext, footprints: Footprint[], flat: Record<string, Float64Array>, s: Site) {
  const W = 14, H = 7.9, LEG = 6.5

  const g = siteGroup(ctx, s)
  const steel = new THREE.MeshStandardMaterial({ color: 0x3a3f45, metalness: 0.6, roughness: 0.45, envMap: ctx.envMap })
  const frame = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 })
  // Two braced legs behind the screen
  const tubes: [THREE.Vector3, THREE.Vector3, number][] = []
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  for (const x of [-W * 0.3, W * 0.3]) {
    for (const dz of [0.4, 1.8])
      tubes.push([v(x - 0.5, 0, dz), v(x - 0.5, LEG + H, dz), 0.14], [v(x + 0.5, 0, dz), v(x + 0.5, LEG + H, dz), 0.14])
    for (let y = 1.5; y < LEG + H - 1; y += 2.2) {
      tubes.push([v(x - 0.5, y, 0.4), v(x + 0.5, y + 1.1, 0.4), 0.05], [v(x - 0.5, y, 1.8), v(x + 0.5, y + 1.1, 1.8), 0.05])
      tubes.push([v(x - 0.5, y, 0.4), v(x - 0.5, y + 1.1, 1.8), 0.05], [v(x + 0.5, y, 0.4), v(x + 0.5, y + 1.1, 1.8), 0.05])
    }
    box(g, 2.2, 0.6, 2.6, x, 0.2, 1.1, new THREE.MeshStandardMaterial({ color: 0xa8a49c, roughness: 0.95 }))
  }
  g.add(members(tubes, steel))
  box(g, W + 0.8, H + 0.8, 0.5, 0, LEG + H / 2, 0.1, frame)
  // A header with the name on it
  box(g, W + 0.8, 1.1, 0.5, 0, LEG + H + 0.95, 0.1, frame)
  const header = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.7, 0.8).rotateY(Math.PI),
    new THREE.MeshStandardMaterial({ map: ctx.own(signTexture('SIM RACING ENGINEER', '#15171a', '#ffffff')), roughness: 0.5 }))
  header.position.set(0, LEG + H + 0.95, -0.16)
  g.add(header)

  const screen = new THREE.Mesh(new THREE.PlaneGeometry(W, H).rotateY(Math.PI), new THREE.MeshBasicMaterial({ color: 0x050607 }))
  screen.position.set(0, LEG + H / 2, -0.16)
  g.add(screen)
  claim(ctx, footprints, flat, s, W / 2 + 1, 3)
  return screen
}

// ── Timing tower ─────────────────────────────────────────────────────────────

const TOWER_CANVAS_W = 256, TOWER_CANVAS_H = 1536

export interface TimingBoard { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; at: THREE.Vector3 }

/** A slim pylon by the straight showing the running order, lit on both faces.
 *  The board is handed back for the viewer to write on. */
function buildTimingTower(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>, pits: PitSite | null): TimingBoard | null {
  const { M } = ctx
  const n = ctx.pts.length
  const stepM = arcLength(ctx.pts) / n / M
  const PW = 2.6, PH = 15.6, BASE = 1.6
  let s: Site | null = null
  // Just past the start line, then further along or before it; the grandstand
  // side first, which leaves the garages their own frontage
  const sides = pits ? [-pits.side, pits.side] : [1, -1]
  search: for (const offM of [60, 110, -90, 160, -150, 220, 280])
    for (const side of sides) {
      const i = ((2 + Math.round(offM / stepM)) % n + n) % n
      const cand = siteAt(ctx, i, side, fenceDist[String(side)][i] + 3.5 * M)
      const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
      if (fenceDist[String(side)][i] + 7 * M > cap) continue
      if (!siteClear(ctx, footprints, cand, 2.5, 2, 4)) continue
      s = cand
      break search
    }
  if (!s) return null

  const g = siteGroup(ctx, s)
  const body = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.45, metalness: 0.4, envMap: ctx.envMap })
  const trim = new THREE.MeshStandardMaterial({ color: 0x3fd0c9, roughness: 0.4, emissive: 0x1a6f6a, emissiveIntensity: 0.4 })
  box(g, 3.6, 1.0, 2.2, 0, 0.3, 0, new THREE.MeshStandardMaterial({ color: 0xa8a49c, roughness: 0.95 }))
  box(g, PW + 0.4, PH + BASE + 1.2, 1.1, 0, (PH + BASE + 1.2) / 2 + 0.6, 0, body)
  box(g, PW + 0.5, 0.18, 1.2, 0, PH + BASE + 1.9, 0, trim)

  const canvas = document.createElement('canvas')
  canvas.width = TOWER_CANVAS_W; canvas.height = TOWER_CANVAS_H
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = ctx.anisotropy
  ctx.own(texture)
  const board = { canvas, texture, at: s.at.clone() }
  paintTimingBoard(board, [], '')
  const panelMat = new THREE.MeshBasicMaterial({ map: texture })
  for (const facing of [-1, 1]) {
    const geo = new THREE.PlaneGeometry(PW, PH)
    if (facing < 0) geo.rotateY(Math.PI)
    const panel = new THREE.Mesh(geo, panelMat)
    panel.position.set(0, BASE + PH / 2 + 0.6, facing * 0.57)
    g.add(panel)
  }
  claim(ctx, footprints, flat, s, 2.5, 2)
  return board
}

/** Writes the running order on a timing board: the name at the top, then a row
 *  per car — position, its colour, which lap, the gap to the leader — and the
 *  leader's running time at the foot. Drawn as a matrix of lamps. */
export function paintTimingBoard(board: TimingBoard,
  rows: { label: string; colour: string; gap: string }[], clock: string) {
  const c = board.canvas.getContext('2d')!
  const W = TOWER_CANVAS_W, H = TOWER_CANVAS_H
  c.fillStyle = '#050607'; c.fillRect(0, 0, W, H)
  c.textBaseline = 'middle'
  c.fillStyle = '#3fd0c9'; c.fillRect(0, 0, W, 150)
  c.fillStyle = '#050607'; c.textAlign = 'center'
  c.font = '900 92px system-ui, sans-serif'
  c.fillText('SRE', W / 2, 80)
  const ROW = 170, TOP = 190
  rows.slice(0, 6).forEach((r, k) => {
    const y = TOP + k * ROW
    c.fillStyle = k === 0 ? '#f6d21a' : '#ffffff'
    c.textAlign = 'left'; c.font = '900 96px system-ui, sans-serif'
    c.fillText(String(k + 1), 14, y + ROW / 2 - 18)
    c.fillStyle = r.colour; c.fillRect(84, y + 22, 12, ROW - 60)
    // Shrunk to the room there is beside the colour bar
    const fit = (text: string, weight: number, size: number, at: number) => {
      c.font = `${weight} ${size}px system-ui, sans-serif`
      while (c.measureText(text).width > W - 116 && size > 12) c.font = `${weight} ${--size}px system-ui, sans-serif`
      c.fillText(text, 108, at)
    }
    c.fillStyle = '#ffffff'
    fit(r.label, 800, 64, y + 58)
    c.fillStyle = k === 0 ? '#9aa3ab' : '#f6d21a'
    fit(r.gap, 700, 44, y + 118)
  })
  if (clock) {
    c.fillStyle = '#10151a'; c.fillRect(0, H - 170, W, 170)
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.font = '800 70px system-ui, sans-serif'
    c.fillText(clock, W / 2, H - 85)
  }
  // The lamp matrix: a dark gap between every little square of light
  c.fillStyle = 'rgba(0,0,0,0.55)'
  for (let x = 0; x < W; x += 6) c.fillRect(x, 0, 2, H)
  for (let y = 0; y < H; y += 6) c.fillRect(0, y, W, 2)
  board.texture.needsUpdate = true
}

// ── Fans camping on the banks at the big corners ─────────────────────────────

/** Flags to wave, eight to a strip */
function flagAtlas() {
  const bands = (c: CanvasRenderingContext2D, x: number, cols: string[], vertical: boolean) => cols.forEach((col, k) => {
    c.fillStyle = col
    if (vertical) c.fillRect(x + k * 128 / cols.length, 0, 128 / cols.length + 1, 96)
    else c.fillRect(x, k * 96 / cols.length, 128, 96 / cols.length + 1)
  })
  const flags: ((c: CanvasRenderingContext2D, x: number) => void)[] = [
    (c, x) => bands(c, x, ['#000000', '#dd0000', '#ffce00'], false),
    (c, x) => bands(c, x, ['#ae1c28', '#ffffff', '#21468b'], false),
    (c, x) => bands(c, x, ['#000000', '#fdda24', '#ef3340'], true),
    (c, x) => bands(c, x, ['#009246', '#ffffff', '#ce2b37'], true),
    (c, x) => { c.fillStyle = '#da291c'; c.fillRect(x, 0, 128, 96); c.fillStyle = '#ffffff'; c.fillRect(x + 54, 20, 20, 56); c.fillRect(x + 36, 38, 56, 20) },
    (c, x) => bands(c, x, ['#ed2939', '#ffffff', '#ed2939'], false),
    (c, x) => { c.fillStyle = '#1a6fc4'; c.fillRect(x, 0, 128, 96); c.fillStyle = '#ffffff'; c.fillRect(x, 40, 128, 16); c.fillStyle = '#3fd0c9'; c.fillRect(x, 60, 128, 8) },
    (c, x) => { for (let k = 0; k < 4; k++) for (let j = 0; j < 3; j++) { c.fillStyle = (k + j) % 2 ? '#ffffff' : '#111111'; c.fillRect(x + k * 32, j * 32, 32, 32) } },
  ]
  return canvasTexture(128 * flags.length, 96, c => flags.forEach((f, k) => f(c, k * 128)))
}

/** On the open ground behind the fence at a few big corners: people standing
 *  at the front, tents, camper vans and flags on poles behind them */
function buildFanHills(ctx: TracksideContext, fenceDist: Record<string, Float64Array>, footprints: Footprint[],
  flat: Record<string, Float64Array>) {
  const { M } = ctx
  const n = ctx.pts.length
  const r = rng(n * 61 + 29)
  const L = 70, D = 26
  const corners = [...ctx.corners].filter(c => c.curv > 1 / 300).sort((a, b) => b.curv - a.curv)
  const tentColours = [0x2e7d32, 0x1565c0, 0xef6c00, 0xc62828, 0xf9a825, 0x6a1b9a, 0x455a64, 0x00838f].map(c => new THREE.Color(c))
  const dome = new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)
  // A three-sided prism along x, an edge up: a ridge tent
  const ridge = new THREE.CylinderGeometry(1, 1, 1, 3).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2).translate(0, 0.5, 0)
  const tentMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, side: THREE.DoubleSide })
  const vanBody = new THREE.BoxGeometry(6.2, 2.5, 2.3).translate(0, 1.6, 0)
  const vanBand = new THREE.BoxGeometry(6.24, 0.6, 2.34).translate(0, 2.1, 0)
  const vanMat = new THREE.MeshStandardMaterial({ color: 0xf1f1ee, roughness: 0.5, metalness: 0.2 })
  const vanGlass = new THREE.MeshStandardMaterial({ color: 0x1c242b, roughness: 0.15, metalness: 0.4 })
  const poleGeo = new THREE.CylinderGeometry(0.04, 0.05, 6, 6).translate(0, 3, 0)
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xb0b4b8, metalness: 0.6, roughness: 0.4 })
  const flagMat = new THREE.MeshStandardMaterial({ map: ctx.own(flagAtlas()), roughness: 0.85, side: THREE.DoubleSide })
  const peopleMat = keepCutoutAtDistance(new THREE.MeshStandardMaterial({ map: ctx.own(standingAtlas()), alphaTest: 0.5, roughness: 0.9, side: THREE.DoubleSide }))
  const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0)
  const cellGeo = (k: number, cells: number) => {
    const geo = new THREE.PlaneGeometry(1, 1)
    const uv = geo.attributes.uv as THREE.BufferAttribute
    for (let v = 0; v < uv.count; v++) uv.setX(v, (k + uv.getX(v)) / cells)
    return geo
  }
  let hills = 0
  for (const c of corners) {
    if (hills >= 3) break
    const side = -c.side
    const i = c.apex
    const back = fenceDist[String(side)][i] + (12 + D / 2) * M
    const cap = side > 0 ? ctx.clear.pos[i] : ctx.clear.neg[i]
    if (back + (D / 2 + 4) * M > cap) continue
    const s = siteAt(ctx, i, side, back)
    if (!siteClear(ctx, footprints, s, L / 2, D / 2, 14)) continue
    const span = groundSpan(ctx, s, L / 2, D / 2)
    if (span.below > 3 || span.above > 1.5) continue
    const g = siteGroup(ctx, s)
    // Each thing at the height of the ground under it, and nothing where the
    // ground beside the circuit is not kept level
    const win = Math.ceil((L / 2 + D / 2 + 30) / (arcLength(ctx.pts) / n / M))
    const ground = (x: number, z: number) => {
      const gr = groundInSite(ctx, s, x, z, win)
      return gr.level ? gr.dy : null
    }
    const domes: THREE.Matrix4[] = [], domeCol: THREE.Color[] = []
    const ridges: THREE.Matrix4[] = [], ridgeCol: THREE.Color[] = []
    const vans: THREE.Matrix4[] = [], poles: THREE.Matrix4[] = []
    const flagCells: THREE.Matrix4[][] = Array.from({ length: 8 }, () => [])
    const fanCells: THREE.Matrix4[][] = Array.from({ length: 8 }, () => [])
    // A loose grid, jittered: the front rows for people standing to watch,
    // tents, vans and flags behind them
    for (let x = -L / 2 + 3; x < L / 2 - 2; x += 4.2) {
      for (let z = -D / 2 + 2; z < D / 2 - 2; z += 4.6) {
        const jx = x + (r() - 0.5) * 2, jz = z + (r() - 0.5) * 2
        const roll = r()
        if (z < -D / 2 + 6) {
          for (let p = 0; p < 3; p++) {
            if (r() < 0.3) continue
            const h = 0.95 + r() * 0.15
            const px = jx + (r() - 0.5) * 3, pz = jz + (r() - 0.5) * 3
            const gy = ground(px, pz)
            if (gy === null) continue
            q.setFromAxisAngle(up, Math.PI + (r() - 0.5) * 0.7)
            fanCells[Math.floor(r() * 8)].push(new THREE.Matrix4().compose(
              new THREE.Vector3(px, gy + 0.88 * h, pz), q, new THREE.Vector3(0.72 * h, 1.8 * h, 1)))
          }
          continue
        }
        const gy = ground(jx, jz)
        if (gy === null) continue
        q.setFromAxisAngle(up, r() * Math.PI * 2)
        if (roll < 0.34) {
          const sz = 1.1 + r() * 0.6
          domes.push(new THREE.Matrix4().compose(new THREE.Vector3(jx, gy - 0.05, jz), q, new THREE.Vector3(sz * 1.2, sz * 0.9, sz)))
          domeCol.push(tentColours[Math.floor(r() * tentColours.length)])
        } else if (roll < 0.5) {
          ridges.push(new THREE.Matrix4().compose(new THREE.Vector3(jx, gy - 0.05, jz), q, new THREE.Vector3(2.6, 1.3, 1.9)))
          ridgeCol.push(tentColours[Math.floor(r() * tentColours.length)])
        } else if (roll < 0.62 && z > 0) {
          vans.push(new THREE.Matrix4().compose(new THREE.Vector3(jx, gy, jz),
            new THREE.Quaternion().setFromAxisAngle(up, (r() - 0.5) * 0.5), new THREE.Vector3(1, 1, 1)))
        } else if (roll < 0.74) {
          poles.push(new THREE.Matrix4().makeTranslation(jx, gy - 0.2, jz))
          q.setFromAxisAngle(up, (r() - 0.5) * 1.2)
          flagCells[Math.floor(r() * 8)].push(new THREE.Matrix4().compose(
            new THREE.Vector3(jx + 0.8, gy + 5.2, jz), q, new THREE.Vector3(1.6, 1.2, 1)))
        }
      }
    }
    const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], cols?: THREE.Color[], shadow = true) => {
      if (!list.length) return
      const inst = new THREE.InstancedMesh(geo, mat, list.length)
      list.forEach((m, k) => { inst.setMatrixAt(k, m); if (cols) inst.setColorAt(k, cols[k]) })
      inst.castShadow = shadow; inst.receiveShadow = true
      g.add(inst)
    }
    put(dome, tentMat, domes, domeCol)
    put(ridge, tentMat, ridges, ridgeCol)
    put(vanBody, vanMat, vans)
    put(vanBand, vanGlass, vans)
    put(poleGeo, poleMat, poles)
    flagCells.forEach((list, k) => put(cellGeo(k, 8), flagMat, list, undefined, false))
    fanCells.forEach((list, k) => put(cellGeo(k, 8), peopleMat, list, undefined, false))
    claim(ctx, footprints, flat, s, L / 2, D / 2)
    hills++
  }
}

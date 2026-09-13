// Turn the downloaded Mazda MX-5 race car into one the replay viewer can ship.
//
// The source is an old 3ds Max OBJ export in inches, turned a few degrees off
// its own axis, textured with a team livery full of sponsors. The viewer paints
// every car in its lap colour, so what it needs is the shape and a handful of
// materials that say what each part is made of:
//
//   Paint         bodywork, bonnet and bumpers — the lap colour goes on these
//   Trim          interior, grilles, underbody, exhausts, mirrors — satin black
//   Glass         windscreen and rear window
//   HeadLight     the headlight lenses (HEADLIGHT_ node)
//   TailLight     the tail lamp lenses (TAILLIGHT_ node)
//   LampHousing   what sits behind the lenses and the side markers
//   Rubber        tyres (TYRE_<corner>_0)
//   RimMetal      rims (RIM_<corner>_0) and discs (DISC_<corner>_0)
//
// The bodywork is one textured shell, livery included. Which of its triangles
// are paint and which are black trim is read off the livery texture: what the
// texture shows dark is trim, everything else paint. It is blurred first so the
// lettering of the sponsors washes out into the paint around it — the logos go
// with it, since nothing of the texture is kept.
//
// The result is centred, in metres, nose at +Z, the driver's left at +X.
//
//   node scripts/prepare-mx5-model.mjs <Mazda.obj> <textures dir> <out.glb>
//
// Needs @gltf-transform/core, /extensions, /functions, meshoptimizer and sharp,
// which are not dependencies of the app — install them wherever you run this.

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { Document, NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions'
import { prune, dedup, weld, quantize, meshopt } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'

const [objPath, texDir, out] = process.argv.slice(2)
if (!objPath || !texDir || !out) {
  console.error('usage: node scripts/prepare-mx5-model.mjs <Mazda.obj> <textures dir> <out.glb>')
  process.exit(1)
}
await MeshoptEncoder.ready

// ── Read the OBJ ────────────────────────────────────────────────────────────
const V = [], VT = [], VN = []
const tris = []          // { group, mtl, p: [i,i,i], t: [i,i,i], n: [i,i,i] }
let group = '', mtl = ''
for (const line of fs.readFileSync(objPath, 'utf8').split(/\r?\n/)) {
  const f = line.trim().split(/\s+/)
  if (f[0] === 'v') V.push([+f[1], +f[2], +f[3]])
  else if (f[0] === 'vt') VT.push([+f[1], +f[2]])
  else if (f[0] === 'vn') VN.push([+f[1], +f[2], +f[3]])
  else if (f[0] === 'g') group = f[1] ?? ''
  else if (f[0] === 'usemtl') mtl = f[1] ?? ''
  else if (f[0] === 'f') {
    const corners = f.slice(1).map(c => {
      const [p, t, n] = c.split('/').map(Number)
      return { p: p < 0 ? V.length + p : p - 1, t: t ? (t < 0 ? VT.length + t : t - 1) : -1, n: n ? (n < 0 ? VN.length + n : n - 1) : -1 }
    })
    for (let k = 1; k + 1 < corners.length; k++) {
      const c = [corners[0], corners[k], corners[k + 1]]
      tris.push({ group, mtl, p: c.map(x => x.p), t: c.map(x => x.t), n: c.map(x => x.n) })
    }
  }
}

// ── Straighten it ───────────────────────────────────────────────────────────
// The wheels say where the car points: the line from the middle of the rear
// axle to the middle of the front one is its axis
const wheelGroup = /^nfmx5_whee\d*$/
const hubs = new Map()
for (const tr of tris) {
  if (!wheelGroup.test(tr.group) || !/^Material__[12]$/.test(tr.mtl)) continue
  const h = hubs.get(tr.group) ?? { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
  for (const i of tr.p) for (let a = 0; a < 3; a++) {
    h.min[a] = Math.min(h.min[a], V[i][a]); h.max[a] = Math.max(h.max[a], V[i][a])
  }
  hubs.set(tr.group, h)
}
const centre = h => h.min.map((m, a) => (m + h.max[a]) / 2)
const wheels = [...hubs.entries()].map(([g, h]) => ({ g, c: centre(h) }))
const mean = list => list.reduce((s, w) => [s[0] + w.c[0] / list.length, s[1] + w.c[1] / list.length, s[2] + w.c[2] / list.length], [0, 0, 0])
const front = mean(wheels.filter(w => w.c[0] > 0)), rear = mean(wheels.filter(w => w.c[0] <= 0))
const yaw = Math.atan2(front[2] - rear[2], front[0] - rear[0])
const mid = mean(wheels)
const INCH = 0.0254
// Source: x forward, y up, z to the driver's right. Turned by -yaw about y so
// the axis runs along x, then x → +Z and z → -X: nose at +Z, left at +X.
const cy = Math.cos(-yaw), sy = Math.sin(-yaw)
const turn = ([x, y, z]) => [-(x * sy + z * cy), y, x * cy - z * sy]
const place = ([x, y, z]) => turn([x - mid[0], y, z - mid[2]]).map(c => c * INCH)
console.log(`straightened by ${(yaw * 180 / Math.PI).toFixed(2)}°`)

// ── Which body triangles are paint ──────────────────────────────────────────
const texOf = { wc_team_body1_pa: '08097_Gabi_BODY1.png', Material__129: '08097_NFMX5_BODY1.png',
  Material__130: '08097_NFMX5_BODY1.png', Material__131: '08097_NFMX5_BODY1.png' }
const images = {}
for (const file of new Set(Object.values(texOf))) {
  const { data, info } = await sharp(path.join(texDir, file)).removeAlpha().blur(9).raw().toBuffer({ resolveWithObject: true })
  images[file] = { data, w: info.width, h: info.height }
}
const dark = (img, u, v) => {
  const x = Math.floor(((u % 1) + 1) % 1 * img.w), y = Math.floor(((1 - v) % 1 + 1) % 1 * img.h)
  const o = (Math.min(img.h - 1, y) * img.w + Math.min(img.w - 1, x)) * 3
  return 0.3 * img.data[o] + 0.59 * img.data[o + 1] + 0.11 * img.data[o + 2] < 50
}
const isPaint = tr => {
  const img = images[texOf[tr.mtl]]
  if (tr.t[0] < 0) return true
  const [a, b, c] = tr.t.map(i => VT[i])
  // The centre and three points halfway to the corners: trim only if all four are dark
  const samples = [[1 / 3, 1 / 3], [2 / 3, 1 / 6], [1 / 6, 2 / 3], [1 / 6, 1 / 6]]
  let darkCount = 0
  for (const [s, t] of samples) {
    const u = a[0] + (b[0] - a[0]) * s + (c[0] - a[0]) * t
    const v = a[1] + (b[1] - a[1]) * s + (c[1] - a[1]) * t
    if (dark(img, u, v)) darkCount++
  }
  return darkCount < samples.length
}

// ── Sort every triangle into a part ─────────────────────────────────────────
const cornerOf = g => {
  const w = wheels.find(x => x.g === g)
  const [X, , Z] = place(w.c)
  return (Z > 0 ? (X > 0 ? 'LF' : 'RF') : (X > 0 ? 'LR' : 'RR'))
}
const parts = new Map()   // node name → { material, positions, normals }
const put = (node, material, tr) => {
  const part = parts.get(node) ?? { material, positions: [], normals: [] }
  for (const i of tr.p) part.positions.push(...place(V[i]))
  for (const i of tr.n) part.normals.push(...(i < 0 ? [0, 1, 0] : turn(VN[i])))
  parts.set(node, part)
}
for (const tr of tris) {
  if (wheelGroup.test(tr.group)) {
    const corner = cornerOf(tr.group)
    if (/^Material__[12]$/.test(tr.mtl)) put(`TYRE_${corner}_0`, 'Rubber', tr)
    else if (tr.mtl === 'Material__0') put(`RIM_${corner}_0`, 'RimMetal', tr)
    else put(`DISC_${corner}_0`, 'RimMetal', tr)
    continue
  }
  if (tr.mtl in texOf) { isPaint(tr) ? put('BODY_Paint', 'Paint', tr) : put('BODY_Trim', 'Trim', tr); continue }
  if (tr.mtl === '16___Default') { put('GLASS_Windows', 'Glass', tr); continue }
  if (tr.mtl === 'wire_088199225') {
    // The lens material covers both ends of the car
    const x = tr.p.reduce((s, i) => s + V[i][0], 0) / 3
    x > 0 ? put('HEADLIGHT_0', 'HeadLight', tr) : put('TAILLIGHT_0', 'TailLight', tr)
    continue
  }
  if (tr.mtl === 'nfmx5_litex' || tr.mtl === 'nfmx5_light_glas') { put('LAMP_Housing', 'LampHousing', tr); continue }
  put('BODY_Detail', 'Trim', tr)
}

// ── Write the glTF ──────────────────────────────────────────────────────────
const LOOK = {
  Paint:       { color: [1, 1, 1, 1], metal: 0.2, rough: 0.35 },
  Trim:        { color: [0.03, 0.03, 0.032, 1], metal: 0.1, rough: 0.55 },
  Glass:       { color: [0.02, 0.025, 0.03, 1], metal: 0.1, rough: 0.05 },
  HeadLight:   { color: [0.78, 0.8, 0.84, 1], metal: 0.7, rough: 0.12 },
  TailLight:   { color: [0.32, 0.02, 0.02, 1], metal: 0.1, rough: 0.2 },
  LampHousing: { color: [0.22, 0.22, 0.24, 1], metal: 0.8, rough: 0.3 },
  Rubber:      { color: [0.03, 0.03, 0.03, 1], metal: 0, rough: 0.88 },
  RimMetal:    { color: [0.08, 0.08, 0.085, 1], metal: 0.8, rough: 0.35 },
}
const doc = new Document()
const buffer = doc.createBuffer()
const materials = {}
for (const [name, look] of Object.entries(LOOK))
  materials[name] = doc.createMaterial(name).setBaseColorFactor(look.color)
    .setMetallicFactor(look.metal).setRoughnessFactor(look.rough).setDoubleSided(true)
const scene = doc.createScene('MX5')
let count = 0
for (const [name, part] of parts) {
  const pos = new Float32Array(part.positions)
  const nrm = new Float32Array(part.normals)
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(nrm).setBuffer(buffer))
    .setMaterial(materials[part.material])
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)))
  count += pos.length / 9
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
await doc.transform(prune(), dedup(), weld(), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }))
doc.createExtension(EXTMeshoptCompression).setRequired(true)
await io.write(out, doc)
console.log(`${parts.size} parts; ${count} triangles; ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`)
for (const [name, part] of parts) console.log(`  ${name.padEnd(14)} ${part.material.padEnd(12)} ${part.positions.length / 9}`)

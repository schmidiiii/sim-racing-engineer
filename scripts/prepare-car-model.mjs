// Turn a downloaded formula car model into one the replay viewer can ship.
//
// The source is a showroom model: 63 MB, textured with a real team's livery and
// sponsors, with a full cockpit nobody sees from behind the car. The viewer paints
// every car in its lap colour, so what it needs is the shape and a handful of
// materials that say what each part is made of:
//
//   Paint         the bodywork the lap colour goes on
//   Carbon        wings, floor, suspension — dark, glossy
//   Rubber        tyres
//   RimMetal      wheels, discs
//   Glass         windscreen, mirrors
//   RearLight     the rain light
//
// Cockpit, steering wheel, screens, decals and numbers are dropped — the decals
// would carry the team's trademarks. Wheels are renamed to TYRE_/RIM_/DISC_ with
// the corner, which is how the viewer finds what spins. Then the mesh is welded,
// simplified and meshopt-compressed.
//
//   node scripts/prepare-car-model.mjs <source.glb> <out.glb>
//
// Needs @gltf-transform/core, /extensions, /functions and meshoptimizer, which
// are not dependencies of the app — install them wherever you run this.

import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions'
import { dedup, prune, weld, simplify, quantize, meshopt } from '@gltf-transform/functions'
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer'

const [src, out] = process.argv.slice(2)
if (!src || !out) { console.error('usage: node scripts/prepare-car-model.mjs <source.glb> <out.glb>'); process.exit(1) }

await MeshoptSimplifier.ready
await MeshoptEncoder.ready
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
const doc = await io.read(src)
const root = doc.getRoot()

// ── What goes ───────────────────────────────────────────────────────────────
const DROP_NODE = /steering_wheel|cockpit_chrome|paddle|_dial|am_wheel|LOD_A_INT|^LED|camera_wing|^cockpit\.00[12]/i
const DROP_MATERIAL = /decal|number|driver_number|sticker|tag|tcam|LCD|indicator_lights|vehicle_revs|astonmartin|cockpit_metal|cockpit_foam/i
let dropped = 0
for (const node of root.listNodes()) {
  const mesh = node.getMesh()
  if (!mesh) continue
  const matName = mesh.listPrimitives().map(p => p.getMaterial()?.getName() ?? '').join(' ')
  if (DROP_NODE.test(node.getName()) || DROP_MATERIAL.test(matName)) {
    node.setMesh(null); dropped++
  }
}

// ── What each material is ───────────────────────────────────────────────────
const category = name =>
  /carbon1_paint|paint/i.test(name) ? 'Paint'
  : /TIRE/i.test(name) ? 'Rubber'
  : /wheel|disc/i.test(name) ? 'RimMetal'
  : /glass|mirror/i.test(name) ? 'Glass'
  : /rear_light/i.test(name) ? 'RearLight'
  : 'Carbon'
const LOOK = {
  Paint:     { color: [1, 1, 1, 1], metal: 0.2, rough: 0.35 },
  Carbon:    { color: [0.035, 0.036, 0.04, 1], metal: 0.1, rough: 0.32 },
  Rubber:    { color: [0.03, 0.03, 0.03, 1], metal: 0, rough: 0.88 },
  RimMetal:  { color: [0.08, 0.08, 0.085, 1], metal: 0.8, rough: 0.35 },
  Glass:     { color: [0.02, 0.025, 0.03, 1], metal: 0.1, rough: 0.05 },
  RearLight: { color: [0.25, 0.02, 0.02, 1], metal: 0, rough: 0.3 },
}
const shared = {}
for (const [cat, look] of Object.entries(LOOK)) {
  shared[cat] = doc.createMaterial(cat)
    .setBaseColorFactor(look.color).setMetallicFactor(look.metal).setRoughnessFactor(look.rough)
    .setDoubleSided(true)
}
for (const mesh of root.listMeshes())
  for (const prim of mesh.listPrimitives()) {
    prim.setMaterial(shared[category(prim.getMaterial()?.getName() ?? '')])
    // Texture coordinates and tangents only served the textures
    for (const sem of prim.listSemantics()) if (/TEXCOORD|TANGENT|COLOR/.test(sem)) prim.setAttribute(sem, null)
  }
for (const m of root.listMaterials()) if (!Object.values(shared).includes(m)) m.dispose()
for (const t of root.listTextures()) t.dispose()

// ── Wheels, named by corner ─────────────────────────────────────────────────
const CORNER = { fr: 'RF', fl: 'LF', br: 'RR', bl: 'LR' }
for (const node of root.listNodes()) {
  const name = node.getName()
  let m = name.match(/^wheel_(fr|fl|br|bl)$/i)
  if (m) { node.setName(`RIM_${CORNER[m[1].toLowerCase()]}_0`); continue }
  m = name.match(/^disc_(fr|fl|br|bl)(\.\d+)?$/i)
  if (m) { node.setName(`DISC_${CORNER[m[1].toLowerCase()]}_${m[2] ? 1 : 0}`); continue }
  m = name.match(/^TYRE_(RF|LF|RR|LR)_SUB(\d)$/)
  if (m) { node.setName(`TYRE_${m[1]}_${m[2]}`); continue }
  if (/^Rain_Lights|^rearwing_top$/.test(name)) node.setName(`RAINLIGHT_${name.replace(/\W/g, '')}`)
}

// ── Lighter ─────────────────────────────────────────────────────────────────
await doc.transform(
  prune(),
  dedup(),
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.35, error: 0.0015 }),
  prune(),
  quantize(),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
)
doc.createExtension(EXTMeshoptCompression).setRequired(true)
await io.write(out, doc)

let tris = 0
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
  const idx = p.getIndices(); tris += (idx ? idx.getCount() : p.getAttribute('POSITION').getCount()) / 3
}
const fs = await import('node:fs')
console.log(`dropped ${dropped} meshes; ${Math.round(tris)} triangles; ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`)

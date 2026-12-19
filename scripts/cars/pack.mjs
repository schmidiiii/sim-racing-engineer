// Check and compress the car models the Blender scripts export.
//
//   node pack.mjs <folder of .glb> <out folder>
//
// Needs @gltf-transform/core, /extensions, /functions and meshoptimizer, which
// are not dependencies of the app — install them wherever you run this.
import fs from 'node:fs'
import path from 'node:path'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { prune, dedup, weld, meshopt } from '@gltf-transform/functions'
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer'
const [from, to] = process.argv.slice(2)
if (!from || !to) { console.error('usage: node pack.mjs <folder of .glb> <out folder>'); process.exit(1) }
await MeshoptEncoder.ready; await MeshoptDecoder.ready
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder })
fs.mkdirSync(to, { recursive: true })
for (const f of fs.readdirSync(from).filter(f => f.endsWith('.glb') && !f.startsWith('_')).sort()) {
  const doc = await io.read(path.join(from, f)), root = doc.getRoot()
  const b = getBounds(root.listScenes()[0]), size = b.max.map((v, i) => (v - b.min[i]).toFixed(2))
  const names = root.listNodes().filter(n => n.getMesh()).map(n => n.getName())
  const missing = ['LF', 'RF', 'LR', 'RR'].flatMap(c => [`TYRE_${c}_0`, `RIM_${c}_0`]).filter(n => !names.includes(n))
  const multi = root.listNodes().filter(n => n.getMesh()?.listPrimitives().length > 1).map(n => n.getName())
  const lf = root.listNodes().find(n => n.getName() === 'TYRE_LF_0'), at = lf && getBounds(lf)
  const turned = at && (at.min[0] < 0 || at.min[2] < 0)          // left is +X, the nose +Z
  // Positions to a tenth of a millimetre or so: the wheels spin about their own middle
  await doc.transform(dedup(), weld(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16 }))
  await io.write(path.join(to, f), doc)
  const kb = p => (fs.statSync(p).size / 1024 | 0)
  console.log(f.padEnd(22), `${size[2]} x ${size[0]} x ${size[1]} m  y0 ${b.min[1].toFixed(3)}  x ${((b.max[0] + b.min[0]) / 2).toFixed(3)} z ${((b.max[2] + b.min[2]) / 2).toFixed(2)}`,
    ` ${kb(path.join(from, f))} -> ${kb(path.join(to, f))} KB`, missing.length ? 'MISSING ' + missing : '', multi.length ? 'multi ' + multi : '', turned ? 'TURNED' : '', [...new Set(root.listMaterials().map(m => m.getName()))].join(','))
}

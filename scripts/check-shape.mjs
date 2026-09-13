// Is the stored road a road?
//
// check-track.mjs asks whether the car stays on it. That misses every fault
// that affects only a sliver of the lap: a 609 m straight across the infield
// where the loop failed to close is 2% of the stations, and the number stayed
// green while the picture was plainly broken. This looks at the line itself —
// the things no real circuit does.
//
//   node scripts/check-shape.mjs src/data/tracks/523.json

import fs from 'node:fs'

const file = process.argv[2]
if (!file) { console.error('usage: node scripts/check-shape.mjs <track json>'); process.exit(1) }
const T = JSON.parse(fs.readFileSync(file, 'utf8'))
const EARTH = 111320
const cs = Math.cos(T.centreline[0][0] * Math.PI / 180)
const P = T.centreline.map(([la, lo]) => [lo * EARTH * cs, la * EARTH])
const n = P.length

const seg = []
for (let i = 0; i < n; i++) {
  const a = P[i], b = P[(i + 1) % n]
  seg.push(Math.hypot(b[0] - a[0], b[1] - a[1]))
}
const sorted = seg.slice().sort((a, b) => a - b)
const step = sorted[n >> 1]
const gaps = seg.map((s, i) => [s, i]).filter(([s]) => s > step * 2.5)

const turn = []
for (let i = 0; i < n; i++) {
  const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n]
  let d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  turn.push(Math.abs(d) * 180 / Math.PI)
}
// A kink is a turn no car could follow at this spacing: tighter than a 12 m
// radius, which is a hairpin at walking pace
const kinkDeg = 2 * Math.asin(Math.min(1, step / 24)) * 180 / Math.PI
const kinks = turn.map((t, i) => [t, i]).filter(([t]) => t > kinkDeg)

let crossings = 0
const ccw = (A, B, C) => (C[1] - A[1]) * (B[0] - A[0]) > (B[1] - A[1]) * (C[0] - A[0])
for (let i = 0; i < n; i++)
  for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue
    const a = P[i], b = P[(i + 1) % n], c = P[j], d = P[(j + 1) % n]
    if (ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d)) crossings++
  }

// Width changing faster than a road can
let widthJump = 0
if (T.edgeLeft) for (let i = 0; i < n; i++) {
  const j = (i + 1) % n
  widthJump = Math.max(widthJump, Math.abs(T.edgeLeft[j] - T.edgeLeft[i]), Math.abs(T.edgeRight[j] - T.edgeRight[i]))
}

const len = seg.reduce((s, v) => s + v, 0)
const pct = i => `${(i / n * 100).toFixed(1)}%`
const ok = v => v ? 'FAIL' : 'ok  '
console.log(`${T.displayName}${T.config ? ' — ' + T.config : ''}: ${n} points, ${(len / 1000).toFixed(2)} km, step ${step.toFixed(1)} m`)
console.log(`  ${ok(gaps.length)} gaps longer than ${(step * 2.5).toFixed(0)} m: ${gaps.length}${gaps.length ? '  (' + gaps.slice(0, 4).map(([s, i]) => `${s.toFixed(0)} m at ${pct(i)}`).join(', ') + ')' : ''}`)
console.log(`  ${ok(kinks.length)} kinks sharper than a 12 m radius: ${kinks.length}${kinks.length ? '  (' + kinks.slice(0, 4).map(([t, i]) => `${t.toFixed(0)}° at ${pct(i)}`).join(', ') + ')' : ''}`)
console.log(`  ${ok(crossings)} self-crossings: ${crossings}`)
if (T.edgeLeft) console.log(`  ${ok(widthJump > step * 0.2)} largest width step between neighbours: ${widthJump.toFixed(2)} m`)
if (T.corners) console.log(`  corners: ${T.corners.map(c => c.label).join(' | ')}`)
process.exitCode = gaps.length || kinks.length || crossings ? 1 : 0

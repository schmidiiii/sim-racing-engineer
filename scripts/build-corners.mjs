// The corners of every circuit, as iRacing numbers and names them.
//
// iRacing draws a map of every layout and serves the layers from a public host:
// the road, the start line, and the numbers and names as text. They are the
// maps the iRacing Overlay app shows. A drawing knows nothing of where on Earth
// it is, so it is laid on the line driven there, and each number then goes from
// where it is printed, beside the road, to the bend it stands at.
//
//   node scripts/build-corners.mjs               every circuit in the telemetry folder
//   node scripts/build-corners.mjs 390 18        just these, by TrackID
//   options: --cache <dir>   keeps the maps and driven lines for the next run
//            --debug <file>  what was placed where, for looking at
//
// Writes src/data/corners.json: { "<TrackID>": [[id, name, pct, lat, lon], …] }.
// Run it again after driving somewhere new. Reading the drawings follows
// svgtrack.js of the overlay project.

import fs from 'node:fs'

const DIR = (process.env.IRACING_TELEMETRY || `${process.env.USERPROFILE}/Documents/iRacing/telemetry`).replace(/\\/g, '/') + '/'
const OUT = new URL('../src/data/corners.json', import.meta.url)
const HOST = 'https://members-assets.iracing.com/public/track-maps'
const EARTH = 111320
const BINS = 2400
const args = process.argv.slice(2)
const opt = k => { const i = args.indexOf(k); return i < 0 ? null : args.splice(i, 2)[1] }
const cache = opt('--cache'), debugFile = opt('--debug')
const only = new Set(args.map(Number))

// ---- what the drawings do not settle ----------------------------------------------
// Names spelt or split oddly on the map, or printed nearer to another corner than
// to their own. By TrackID: id -> name, '' for none.
const SPA = { 5: 'Les Combes', 6: '', 7: 'Malmedy', 9: 'No Name', 10: 'Pouhon', 11: '', 12: 'Fagnes', 13: '', 15: 'Curve Paul Frère' }
const FIX = {
  // Not named on the map
  168: { 3: 'S Curves', 7: 'Dunlop', 8: 'Degner', 11: 'Hairpin', 13: 'Spoon', 14: '130R', 15: 'Casio Triangle' },
  166: { 3: 'Moss S', 5: 'Hairpin' },
  239: { 1: 'Prima Variante', 2: '' },
  250: { 14: 'Veedol-Schikane', 15: '' }, 257: { 10: 'Veedol-Schikane', 11: '' },
  266: { 2: 'Tamburello', 4: '', 5: 'Villeneuve', 6: '', 9: 'Acque Minerali', 10: '' },
  341: { 16: 'Vale' },
  352: { 1: 'Big Bend', 2: '' }, 353: { 1: 'Big Bend', 2: '' },
  390: { 16: 'Südkurve' }, 391: { 15: 'Südkurve' },
  467: { 1: 'Horseshoe', 7: 'Uphill' },
  498: { 5: 'Borgo San Lorenzo' },
  523: SPA, 525: SPA,
}
/** Maps with numbers that are outlines and not writing, in the order they are in the file */
const DRAWN = { 553: ['1', '2', '3', '4', '5'] }
/** Bends with a name and no number */
const ALSO = { 180: ['Lakeside', 'Hilltop'], 239: ['Curva del Serraglio'], 433: ['Inner Loop'], 434: ['Inner Loop'] }
/** Printed on the maps, but not corners */
const NOT_A_CORNER = /straight|gerade|steilstrecke|start|ziel|bridge|brücke|einfahrt nord|entrance|avenue|posten|^t13$|döttinger/i
/** Layouts without a map or without numbers on it, and where to look instead: what
 *  their neighbours at the same venue have, wherever the road is the same */
const BORROW = { 253: [249], 262: [249, 252, 250, 257], 599: [596] }

// ---- telemetry ---------------------------------------------------------------------
function open(file) {
  const fd = fs.openSync(DIR + file, 'r')
  const h = Buffer.alloc(112); fs.readSync(fd, h, 0, 112, 0)
  const y = Buffer.alloc(h.readInt32LE(16)); fs.readSync(fd, y, 0, y.length, h.readInt32LE(20))
  const yaml = y.toString('latin1')
  const get = k => ((yaml.match(new RegExp(`^[ \\t]*${k}:[ \\t]*(.*)`, 'm')) || [])[1] ?? '').trim().replace(/^"(.*)"$/, '$1')
  return { fd, h, id: Number(get('TrackID')), name: get('TrackName') }
}
/** Where the cars went: the middle of everything driven, at even steps of the lap */
function drivenLine(files) {
  const la = Array.from({ length: BINS }, () => []), lo = Array.from({ length: BINS }, () => [])
  for (const file of files) {
    const { fd, h } = open(file)
    const nv = h.readInt32LE(24), bl = h.readInt32LE(36), bo = h.readInt32LE(52)
    const vh = Buffer.alloc(nv * 144); fs.readSync(fd, vh, 0, vh.length, h.readInt32LE(28))
    const V = {}
    for (let i = 0; i < nv; i++) V[vh.toString('latin1', i * 144 + 16, i * 144 + 48).replace(/\0.*/s, '')] = { t: vh.readInt32LE(i * 144), o: vh.readInt32LE(i * 144 + 4) }
    if (V.Lat && V.Lon && V.LapDistPct) {
      const buf = Buffer.alloc(bl * 2000), total = Math.floor((fs.fstatSync(fd).size - bo) / bl)
      for (let s = 0; s < total; s += 2000) {
        const got = Math.min(2000, total - s)
        fs.readSync(fd, buf, 0, got * bl, bo + s * bl)
        for (let i = 0; i < got; i += 5) {
          const g = n => { const v = V[n]; if (!v) return 0; const p = i * bl + v.o; return v.t === 5 ? buf.readDoubleLE(p) : v.t === 4 ? buf.readFloatLE(p) : v.t === 1 ? buf.readUInt8(p) : buf.readInt32LE(p) }
          const p = g('LapDistPct'), surf = g('PlayerTrackSurface')
          if (g('Speed') < 12 || g('OnPitRoad') || surf === 1 || surf === 2 || !g('Lat') || !(p >= 0 && p < 1)) continue
          const b = Math.floor(p * BINS)
          if (la[b].length < 60) { la[b].push(g('Lat')); lo[b].push(g('Lon')) }
        }
      }
    }
    fs.closeSync(fd)
  }
  const med = a => a.length ? a.sort((x, y) => x - y)[a.length >> 1] : null
  const L = la.map((a, i) => a.length ? [med(a), med(lo[i])] : null)
  const have = L.filter(Boolean).length / BINS
  if (have < 0.12) return null
  return { have, pts: L }
}

// ---- the drawing -------------------------------------------------------------------
function parsePath(d) {
  const T = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || []
  const subs = []
  let i = 0, cmd = null, cur = null, x = 0, y = 0, sx = 0, sy = 0, c2 = null, q1 = null
  const isNum = () => i < T.length && !/[a-zA-Z]/.test(T[i]), num = () => parseFloat(T[i++])
  const start = (a, b) => { cur = [[a, b]]; subs.push(cur); sx = a; sy = b }
  const to = (a, b) => { if (!cur) start(x, y); x = a; y = b; cur.push([x, y]); c2 = q1 = null }
  const cubic = (x1, y1, x2, y2, ex, ey) => {
    if (!cur) start(x, y)
    for (let k = 1; k <= 10; k++) { const t = k / 10, m = 1 - t, f = (p, a, b, e) => m*m*m*p + 3*m*m*t*a + 3*m*t*t*b + t*t*t*e; cur.push([f(x, x1, x2, ex), f(y, y1, y2, ey)]) }
    x = ex; y = ey
  }
  while (i < T.length) {
    if (!isNum()) cmd = T[i++]
    const rel = cmd === cmd.toLowerCase(), ox = rel ? x : 0, oy = rel ? y : 0
    switch (cmd.toUpperCase()) {
      case 'M': x = num() + ox; y = num() + oy; start(x, y); cmd = rel ? 'l' : 'L'; c2 = q1 = null; break
      case 'L': { const a = num() + ox, b = num() + oy; to(a, b); break }
      case 'H': to(num() + ox, y); break
      case 'V': to(x, num() + oy); break
      case 'C': { const v = [num()+ox, num()+oy, num()+ox, num()+oy, num()+ox, num()+oy]; cubic(...v); c2 = [v[2], v[3]]; q1 = null; break }
      case 'S': { const [a, b] = c2 ? [2*x - c2[0], 2*y - c2[1]] : [x, y]; const v = [num()+ox, num()+oy, num()+ox, num()+oy]; cubic(a, b, ...v); c2 = [v[0], v[1]]; q1 = null; break }
      case 'Q': case 'T': {
        const [a, b] = cmd.toUpperCase() === 'Q' ? [num() + ox, num() + oy] : q1 ? [2*x - q1[0], 2*y - q1[1]] : [x, y]
        const ex = num() + ox, ey = num() + oy
        cubic(x + 2/3*(a - x), y + 2/3*(b - y), ex + 2/3*(a - ex), ey + 2/3*(b - ey), ex, ey); q1 = [a, b]; c2 = null; break
      }
      case 'A': { for (let k = 0; k < 5; k++) num(); const a = num() + ox, b = num() + oy; to(a, b); break }
      case 'Z': x = sx; y = sy; cur = null; c2 = q1 = null; break
      default: i++
    }
  }
  return subs.filter(s => s.length > 1)
}
function shapes(svg) {
  const out = []
  for (const m of svg.matchAll(/<path\b[^>]*?\sd="([^"]+)"/gs)) out.push(...parsePath(m[1]))
  for (const m of svg.matchAll(/<(polygon|polyline)\b[^>]*?\spoints="([^"]+)"/gs)) {
    const n = m[2].trim().split(/[\s,]+/).map(Number), p = []
    for (let k = 0; k + 1 < n.length; k += 2) p.push([n[k], n[k + 1]])
    if (p.length > 1) out.push(p)
  }
  return out
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const around = p => p.reduce((s, q, i) => s + dist(q, p[(i + 1) % p.length]), 0)
function resample(pts, n) {
  const ring = [...pts, pts[0]], cum = [0], out = []
  for (let k = 1; k < ring.length; k++) cum.push(cum[k - 1] + dist(ring[k - 1], ring[k]))
  for (let k = 0, j = 0; k < n; k++) {
    const d = k / n * cum.at(-1)
    while (j < cum.length - 2 && cum[j + 1] < d) j++
    const f = (d - cum[j]) / (cum[j + 1] - cum[j] || 1)
    out.push([ring[j][0] + (ring[j + 1][0] - ring[j][0]) * f, ring[j][1] + (ring[j + 1][1] - ring[j][1]) * f])
  }
  return out
}
const nearest = (pts, p) => { let b = 0, bd = Infinity; pts.forEach((q, k) => { const d = (q[0]-p[0])**2 + (q[1]-p[1])**2; if (d < bd) { bd = d; b = k } }); return b }
const middle = p => [0, 1].map(a => (Math.min(...p.map(q => q[a])) + Math.max(...p.map(q => q[a]))) / 2)
/** A ribbon with a gap in it, at a bridge, is one contour out along one edge and
 *  back along the other: pair each point with the nearest of the opposite edge */
function folded(ring) {
  const pts = resample(ring, 1200), n = pts.length, step = around(pts) / n
  const arc = (i, j) => Math.min(Math.abs(i - j), n - Math.abs(i - j))
  const beyond = (i, skip) => { let b = -1, bd = Infinity; for (let j = 0; j < n; j++) { if (arc(i, j) <= skip) continue; const d = dist(pts[i], pts[j]); if (d < bd) { bd = d; b = j } } return [b, bd] }
  const wide = Math.round(n * 0.02), width = pts.map((_, i) => beyond(i, wide)[1]).sort((a, b) => a - b)[Math.floor(n * 0.25)]
  if (!(width < wide * step * 0.3)) return null
  const skip = Math.max(3, Math.ceil(4 * width / step)), opp = pts.map((_, i) => beyond(i, skip)[0]), along = opp.map((j, i) => arc(i, j))
  let A = 0, B = -1
  along.forEach((a, i) => { if (a < along[A]) A = i })
  along.forEach((a, i) => { if (arc(i, A) > n / 4 && (B < 0 || a < along[B])) B = i })
  if (B < 0) return null
  const h = Math.ceil(skip / 2) + 2, out = []
  for (let i = (A + h) % n; i !== (B - h + n) % n; i = (i + 1) % n) { const q = pts[opp[i]]; out.push([(pts[i][0] + q[0]) / 2, (pts[i][1] + q[1]) / 2]) }
  return out.length > 10 ? out : null
}
function centreline(svg) {
  const R = shapes(svg).filter(s => s.length > 10).sort((a, b) => around(b) - around(a))
  if (!R.length) throw new Error('no road in the drawing')
  let line = folded(R[0])
  if (line) {
    const rest = R.slice(1).filter(r => around(r) >= around(R[0]) * 0.1).map(folded).filter(Boolean)
    while (rest.length) {
      const tail = line.at(-1); let b = 0, flip = false, bd = Infinity
      rest.forEach((c, k) => { const p = dist(tail, c[0]), q = dist(tail, c.at(-1)); if (Math.min(p, q) < bd) { bd = Math.min(p, q); b = k; flip = q < p } })
      const [c] = rest.splice(b, 1); line = line.concat(flip ? c.reverse() : c)
    }
    return resample(line, 1200)
  }
  const outer = resample(R[0], 1200)
  if (R.length === 1) return outer
  const inner = resample(R[1], 1200)
  return outer.map(p => { const q = inner[nearest(inner, p)]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] })
}

// ---- the writing on it ---------------------------------------------------------------
const plain = s => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/\s+/g, ' ').trim()
const isNumber = s => /^\d+[a-z]?$/.test(s)
/** Every text with its box, in the drawing's units */
function texts(svg, drawn = []) {
  const size = {}
  for (const m of svg.matchAll(/\.([\w-]+)(?:\s*,[^{]*)?\{([^}]*)\}/g)) { const f = /font-size:\s*([\d.]+)/.exec(m[2]); if (f) size[m[1]] = +f[1] }
  const any = Math.max(20, ...Object.values(size)), out = []
  for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const text = plain(m[2]), tr = /(matrix|translate)\(([^)]+)\)/.exec(m[1])
    if (!text || !tr) continue
    const v = tr[2].trim().split(/[\s,]+/).map(Number), [x, y] = tr[1] === 'matrix' ? [v[4], v[5]] : v
    const fs = (/class="([^"]*)"/.exec(m[1])?.[1].split(' ').map(c => size[c]).find(Boolean)) ?? any
    out.push({ text, x0: x, x1: x + 0.54 * fs * text.length, y1: y, y0: y - 0.74 * fs, fs })
  }
  // A number kerned by hand is drawn digit by digit: "1" "1", "1" "1a"
  for (let i = 0; i < out.length; i++) for (let j = 0; j < out.length; j++) {
    const a = out[i], b = out[j]
    if (i === j || !a || !b || !/^\d$/.test(a.text) || !/^\d[a-z]?$/.test(b.text)) continue
    if (Math.abs(a.y1 - b.y1) < 3 && b.x0 > a.x0 && b.x0 - a.x0 < a.fs * 0.75) { out[i] = { ...a, text: a.text + b.text, x1: b.x1 }; out[j] = null }
  }
  // Numbers turned into outlines before the map was saved: what they say is in DRAWN
  drawn.forEach((text, i) => {
    const p = shapes(/<path\b[^>]*>/g[Symbol.match](svg)[i])[0], x = p.map(q => q[0]), y = p.map(q => q[1])
    out.push({ text, x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y), fs: any })
  })
  return out.filter(Boolean)
}
/** Captions are written line by line, each line a text of its own */
function captions(T) {
  const numbered = T.some(t => isNumber(t.text))
  const left = T.filter(t => !isNumber(t.text)).sort((a, b) => a.y1 - b.y1), groups = []
  for (const t of left) {
    const g = groups.find(g => { const l = g.at(-1); if (!numbered && !l.text.endsWith('-')) return false; const gap = (t.y1 - l.y1) / t.fs; return gap > 0.6 && gap < 1.45 && Math.min(l.x1, t.x1) - Math.max(l.x0, t.x0) > 0.35 * Math.min(l.x1 - l.x0, t.x1 - t.x0) })
    if (g) g.push(t); else groups.push([t])
  }
  return groups.map(g => ({
    text: g.map(t => t.text).join(' ').replace(/- /g, '-'), fs: g[0].fs,
    x0: Math.min(...g.map(t => t.x0)), x1: Math.max(...g.map(t => t.x1)), y0: Math.min(...g.map(t => t.y0)), y1: Math.max(...g.map(t => t.y1)),
  }))
}
const boxTo = (b, p) => Math.hypot(Math.max(b.x0 - p[0], 0, p[0] - b.x1), Math.max(b.y0 - p[1], 0, p[1] - b.y1))
const boxBox = (a, b) => Math.hypot(Math.max(a.x0 - b.x1, 0, b.x0 - a.x1), Math.max(a.y0 - b.y1, 0, b.y0 - a.y1))

// ---- laying the drawing on the ground ---------------------------------------------------
/** Turn, scale and move taking A to B, by least squares */
function similarity(A, B) {
  const n = A.length, m = P => [0, 1].map(k => P.reduce((s, p) => s + p[k], 0) / n), a = m(A), b = m(B)
  let re = 0, im = 0, q = 0
  for (let i = 0; i < n; i++) { const x = A[i][0]-a[0], y = A[i][1]-a[1], u = B[i][0]-b[0], v = B[i][1]-b[1]; re += x*u + y*v; im += x*v - y*u; q += x*x + y*y }
  const c = re / q, s = im / q
  const to = p => [c*(p[0]-a[0]) - s*(p[1]-a[1]) + b[0], s*(p[0]-a[0]) + c*(p[1]-a[1]) + b[1]]
  const err = Math.sqrt(A.reduce((e, p, i) => e + dist(to(p), B[i])**2, 0) / n)
  return { to, err, scale: Math.hypot(c, s) }
}
function lay(map, start, G) {
  // Evenly along the drawing and evenly along the lap: the same steps, near enough
  const N = BINS / 4, flip = p => [p[0], -p[1]]
  let C = resample(map, N)
  const s0 = start ? nearest(C, start) : 0
  C = [...C.slice(s0), ...C.slice(0, s0)].map(flip)
  const K = [], P = []
  for (let k = 0; k < N; k++) { const p = G[k * 4] ?? G[k * 4 + 1] ?? G[k * 4 + 2] ?? G[k * 4 + 3]; if (p) { K.push(k); P.push(p) } }
  const wrap = j => ((j % N) + N) % N, thin = K.map((_, i) => i).filter(i => i % 4 === 0)
  let best = null
  for (const dir of [1, -1]) for (let o = 0; o < N; o += 4) {
    const f = similarity(thin.map(i => C[wrap(dir * K[i] + o)]), thin.map(i => P[i]))
    // An oval looks the same half way round: the start line decides
    const far = Math.min(o, N - o) / N, score = f.err * (1 + 1.5 * Math.max(0, far - 0.02)) + far * 20
    if (!best || score < best.score) best = { score, dir, o, f }
  }
  // Then point by point, each to the nearest bit of road near where it should be
  let f = best.f, off = K.map(k => wrap(best.dir * k + best.o))
  for (let r = 0; r < 12; r++) {
    const moved = C.map(f.to)
    off = P.map((p, i) => { let b = off[i], bd = Infinity; for (let w = -8; w <= 8; w++) { const j = wrap(off[i] + w), d = dist(moved[j], p); if (d < bd) { bd = d; b = j } } return b })
    f = similarity(off.map(j => C[j]), P)
  }
  const miss = P.map((p, i) => dist(f.to(C[off[i]]), p)).sort((a, b) => a - b)
  // Where nobody drove, the road as drawn, hung between the two ends of the gap
  const full = G.slice(), n = K.length
  K.forEach((k, i) => {
    const k1 = K[(i + 1) % n] + (i + 1 === n ? N : 0), j0 = off[i]
    let span = (off[(i + 1) % n] - j0) * best.dir; while (span < 0) span += N; while (span > N / 2 + (k1 - k)) span -= N
    const a = f.to(C[j0]), b = f.to(C[off[(i + 1) % n]]), ea = [P[i][0] - a[0], P[i][1] - a[1]], eb = [P[(i + 1) % n][0] - b[0], P[(i + 1) % n][1] - b[1]]
    for (let m = k * 4; m < k1 * 4; m++) {
      if (full[m % BINS]) continue
      const t = (m - k * 4) / (k1 * 4 - k * 4), x = j0 + best.dir * span * t, u = Math.floor(x), q = f.to(C[wrap(u)]), q1 = f.to(C[wrap(u + 1)]), e = x - u
      full[m % BINS] = [0, 1].map(c => q[c] + (q1[c] - q[c]) * e + ea[c] + (eb[c] - ea[c]) * t)
    }
  })
  return { to: p => f.to(flip(p)), scale: f.scale, median: miss[n >> 1], p95: miss[Math.floor(n * 0.95)], o: best.o, dir: best.dir, full }
}

// ---- numbers to bends -----------------------------------------------------------------
function place(numbers, G, per) {
  // How sharply the road turns here, over 25 m to either side
  const L = around(G), n = G.length, reach = Math.max(2, Math.round(25 / (L / n)))
  const head = (i, j) => Math.atan2(G[(j + n) % n][1] - G[(i + n) % n][1], G[(j + n) % n][0] - G[(i + n) % n][0])
  const bend = G.map((_, i) => Math.abs(Math.atan2(Math.sin(head(i, i + reach) - head(i - reach, i)), Math.cos(head(i, i + reach) - head(i - reach, i)))))
  const top = [...bend].sort((a, b) => a - b)[Math.floor(n * 0.93)] || 1
  // Each printed number looks for a bend close to it, all of them in the order of the lap
  const gap = Math.max(1, Math.round(18 / (L / n))), cost = numbers.map(t => {
    const d = G.map(p => dist(p, t.at)), dm = Math.min(...d), u = t.fs * per * 1.3
    return d.map((v, k) => ((v - dm) / u) ** 2 + 0.35 * (v - dm) / u - 1.1 * Math.min(1, bend[k] / top))
  })
  let prev = cost[0].slice(), from = []
  for (let i = 1; i < numbers.length; i++) {
    const cur = new Array(n).fill(Infinity), back = new Array(n).fill(0)
    let b = Infinity, bi = 0
    for (let k = gap; k < n; k++) { if (prev[k - gap] < b) { b = prev[k - gap]; bi = k - gap } cur[k] = cost[i][k] + b; back[k] = bi }
    from.push(back); prev = cur
  }
  let k = prev.indexOf(Math.min(...prev))
  const out = [k]
  for (let i = from.length - 1; i >= 0; i--) { k = from[i][k]; out.unshift(k) }
  return out
}

// ---- one circuit -------------------------------------------------------------------------
async function drawing(id, name) {
  const file = cache && `${cache}/${id}.json`
  if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const w = name.toLowerCase().split(/\s+/), folder = `${id}-${name.replace(/\s+/g, '-')}/`
  for (const base of new Set([w[0], w.slice(0, 2).join('_'), `${w[0]}_gp`, w.join('_')])) {
    const url = `${HOST}/tracks_${base}/${folder}`
    const get = async l => { const r = await fetch(url + l, { signal: AbortSignal.timeout(15000) }); return r.ok ? r.text() : null }
    const active = await get('active.svg')
    if (!active) continue
    const [startFinish, turns] = await Promise.all([get('start-finish.svg'), get('turns.svg')])
    const m = { id, name, url, active, startFinish, turns }
    if (file) fs.writeFileSync(file, JSON.stringify(m))
    return m
  }
  return null
}
const rank = s => parseInt(s) + (s.match(/[a-z]$/) ? (s.charCodeAt(s.length - 1) - 96) / 10 : 0)

const groundOf = line => {
  const cos = Math.cos(line.find(Boolean)[0] * Math.PI / 180)
  return { cos, G: line.map(p => p && [p[1] * EARTH * cos, p[0] * EARTH]) }
}
function corners(id, m, line) {
  const { cos, G: raw } = groundOf(line)
  const T = texts(m.turns ?? '', DRAWN[id]), C = centreline(m.active)
  const sf = shapes(m.startFinish ?? '').map(middle).sort((a, b) => dist(a, C[nearest(C, a)]) - dist(b, C[nearest(C, b)]))[0]
  const fit = lay(C, sf, raw), G = fit.full
  const nums = T.filter(t => isNumber(t.text)).sort((a, b) => rank(a.text) - rank(b.text))
  const names = captions(T)
  const centre = t => [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2]
  let got = [], loose = []
  const real = names.filter(c => !NOT_A_CORNER.test(c.text))
  const back = G.length ? C.map(p => fit.to(p)) : []
  if (nums.length) {
    const at = place(nums.map(t => ({ at: fit.to(centre(t)), fs: t.fs })), G, fit.scale)
    got = nums.map((t, i) => ({ id: t.text, name: null, k: at[i], t }))
    // A name stands by its number or by the bend itself; every corner takes one
    const onMap = k => C[nearest(back, G[k])]
    const pairs = real.flatMap(c => got.map(g => ({ c, g, d: (boxBox(c, g.t) + 0.6 * boxTo(c, onMap(g.k))) / c.fs }))).sort((a, b) => a.d - b.d)
    const used = new Set()
    for (const { c, g, d } of pairs) if (!used.has(c) && !g.name && d < 7) { g.name = c.text; g.d = d; used.add(c) }
    for (const c of real.filter(c => !used.has(c))) {
      if (!(ALSO[id] ?? []).includes(c.text)) { loose.push(c.text); continue }
      let b = 0, bd = Infinity
      C.forEach((q, i) => { const d = boxTo(c, q); if (d < bd) { bd = d; b = i } })
      got.push({ id: '', name: c.text, k: nearest(G, back[b]) })
    }
    got.sort((a, b) => a.k - b.k)
  } else {
    // Named but not numbered, as the Nordschleife: where each name points at
    got = real.map(c => { const p = fit.to(centre(c)); let b = 0, bd = Infinity; back.forEach((q, i) => { const d = boxTo(c, C[i]); if (d < bd) { bd = d; b = i } }); return { id: '', name: c.text, k: nearest(G, back[b]), p } }).sort((a, b) => a.k - b.k)
  }
  return { got, fit, loose, dropped: names.filter(c => !real.includes(c)).map(c => c.text), labels: T.map(t => ({ text: t.text, at: fit.to(centre(t)) })), G, pts: G.map(([x, y]) => [y / EARTH, x / (EARTH * cos)]) }
}

// ---- go ---------------------------------------------------------------------------------------
const groups = new Map()
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.ibt'))) {
  const size = fs.statSync(DIR + f).size
  if (size < 1e6 || size > 7e8) continue
  try { const o = open(f); fs.closeSync(o.fd); if (!o.id) continue; if (!groups.has(o.id)) groups.set(o.id, { name: o.name, files: [] }); groups.get(o.id).files.push([size, f]) } catch { /* unreadable file */ }
}
const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
const lineFile = cache && `${cache}/lines`, out = { ...old }, debug = {}, lines = {}
if (lineFile) fs.mkdirSync(lineFile, { recursive: true })
const lineOf = id => {
  if (lines[id]) return lines[id]
  const f = lineFile && `${lineFile}/${id}.json`
  if (f && fs.existsSync(f)) return lines[id] = JSON.parse(fs.readFileSync(f, 'utf8'))
  const l = drivenLine(groups.get(id).files.sort((a, b) => b[0] - a[0]).slice(0, 4).map(x => x[1]))
  if (f && l) fs.writeFileSync(f, JSON.stringify(l))
  return lines[id] = l
}
const ids = [...groups.keys()].filter(id => !only.size || only.has(id)).sort((a, b) => a - b)
const row = (c, L) => [c.id, c.name, +(c.k / BINS).toFixed(4), +L[c.k][0].toFixed(6), +L[c.k][1].toFixed(6)]
for (const id of ids.filter(id => !BORROW[id])) {
  const { name } = groups.get(id), l = lineOf(id), m = await drawing(id, name)
  if (!l || !m?.turns) { console.log(`${id}  ${name}: ${l ? 'no map' : 'not driven round'}`); continue }
  const c = corners(id, m, l.pts)
  for (const g of c.got) if (FIX[id] && g.id in FIX[id]) g.name = FIX[id][g.id] || null
  if (c.fit.median > 12) { console.log(`${id}  ${name}: the map does not fit (${c.fit.median.toFixed(0)} m off)`); continue }
  out[id] = c.got.map(g => row(g, c.pts))
  lines[id] = { have: 1, pts: c.pts }
  debug[id] = { name, G: c.G, got: c.got.map(({ id, name, k }) => ({ id, name, k })), labels: c.labels, median: c.fit.median }
  console.log(`${id}  ${name}: ${c.got.length} corners, map off by ${c.fit.median.toFixed(1)} m (95 %: ${c.fit.p95.toFixed(0)} m), driven ${(l.have * 100).toFixed(0)} %, shift ${c.fit.o}${c.fit.dir < 0 ? ' REVERSED' : ''}`
    + `\n     ${c.got.map(g => [g.id, g.name].filter(Boolean).join(' ')).join(' | ')}` + (c.loose.length ? `\n     no place for: ${c.loose.join(', ')}` : '') + (c.dropped.length ? `\n     no corner: ${c.dropped.join(', ')}` : ''))
}
// Layouts that go without: the same road has the same corners
for (const id of ids.filter(id => BORROW[id])) {
  const l = lineOf(id), got = []
  if (!l) continue
  // Put together from several maps, the numbers would not count up: names only
  const mixed = BORROW[id].length > 1
  const { cos, G: raw } = groundOf(l.pts), seen = raw.map((p, i) => p && [p, i]).filter(Boolean), G = seen.map(x => x[0])
  for (const from of BORROW[id]) for (const [cid, name, , la, lo] of out[from] ?? []) {
    if (mixed && !name) continue
    const p = [lo * EARTH * cos, la * EARTH], n = nearest(G, p), k = seen[n][1]
    if (dist(G[n], p) < 15 && !got.some(g => (name && g.name === name) || Math.abs(g.k - k) * around(G) / BINS < 25)) got.push({ id: mixed ? '' : cid, name, k })
  }
  got.sort((a, b) => a.k - b.k)
  out[id] = got.map(g => row(g, l.pts))
  debug[id] = { name: groups.get(id).name, G, got, labels: [], median: 0 }
  console.log(`${id}  ${groups.get(id).name}: ${got.length} corners from ${BORROW[id].join(', ')}\n     ${got.map(g => [g.id, g.name].filter(Boolean).join(' ')).join(' | ')}`)
}
fs.writeFileSync(OUT, '{\n' + Object.entries(out).map(([k, v]) => `"${k}":${JSON.stringify(v)}`).join(',\n') + '\n}\n')
if (debugFile) fs.writeFileSync(debugFile, JSON.stringify(debug))
console.log(`\n${Object.keys(out).length} circuits -> src/data/corners.json (${(fs.statSync(OUT).size / 1024).toFixed(0)} kB)`)

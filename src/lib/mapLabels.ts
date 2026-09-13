// Where the corner labels go on a track map.
//
// The first go let labels push each other about like springs. With names added
// they are four times as wide, and on a busy circuit the springs gave up: Spa's
// "Raidillon" ended half the map away from its corner with a line across the
// track to find it. This one tries spots in a ring round each corner — close in
// first, further out only when needed — and takes the one that covers the least:
// no other label, no corner dot, as little of the track as can be had. The most
// crowded corners choose first, and then every label chooses again with all the
// others in place, which settles the ones that had to take what was left.

export interface Pt { x: number; y: number }
export interface LabelBox { x: number; y: number; w: number; h: number }

/** A label's top-left corner and size, and how far it had to move from its dot */
export interface PlacedLabel extends LabelBox { reach: number }

const CELL = 3

export function placeMapLabels(
  dots: Pt[], track: Pt[], sizes: { w: number; h: number }[], width: number, height: number,
): PlacedLabel[] {
  const n = dots.length
  if (!n) return []

  // The track drawn into a grid, summed so any box's share of it is four lookups
  const gw = Math.ceil(width / CELL) + 1, gh = Math.ceil(height / CELL) + 1
  const grid = new Uint8Array(gw * gh)
  const mark = (x: number, y: number) => {
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL)
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const cx = gx + ox, cy = gy + oy
      if (cx >= 0 && cy >= 0 && cx < gw && cy < gh) grid[cy * gw + cx] = 1
    }
  }
  for (let i = 0; i < track.length; i++) {
    const a = track[i], b = track[(i + 1) % track.length]
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / CELL))
    // The last point back to the first only when the lap closes
    if (i === track.length - 1 && steps > 20) break
    for (let s = 0; s <= steps; s++) mark(a.x + (b.x - a.x) * s / steps, a.y + (b.y - a.y) * s / steps)
  }
  const sum = new Uint32Array((gw + 1) * (gh + 1))
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++)
    sum[(y + 1) * (gw + 1) + x + 1] = grid[y * gw + x] + sum[y * (gw + 1) + x + 1] + sum[(y + 1) * (gw + 1) + x] - sum[y * (gw + 1) + x]
  const trackIn = (b: LabelBox) => {
    const x0 = Math.max(0, Math.floor(b.x / CELL)), y0 = Math.max(0, Math.floor(b.y / CELL))
    const x1 = Math.min(gw, Math.ceil((b.x + b.w) / CELL)), y1 = Math.min(gh, Math.ceil((b.y + b.h) / CELL))
    if (x1 <= x0 || y1 <= y0) return 0
    return sum[y1 * (gw + 1) + x1] - sum[y0 * (gw + 1) + x1] - sum[y1 * (gw + 1) + x0] + sum[y0 * (gw + 1) + x0]
  }
  const overlap = (a: LabelBox, b: LabelBox, pad: number) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + pad) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + pad)

  const mid = { x: dots.reduce((a, d) => a + d.x, 0) / n, y: dots.reduce((a, d) => a + d.y, 0) / n }
  const RINGS = [6, 13, 22, 34, 50, 70]
  const ANGLES = 24
  const placed: (PlacedLabel | null)[] = new Array(n).fill(null)

  const choose = (i: number) => {
    const d = dots[i], { w, h } = sizes[i]
    const ox = d.x - mid.x, oy = d.y - mid.y, ol = Math.hypot(ox, oy) || 1
    let best: PlacedLabel | null = null, bestScore = Infinity
    for (const r of RINGS) {
      for (let k = 0; k < ANGLES; k++) {
        const a = (k / ANGLES) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a)
        // The box's near edge r away from the dot, whichever way it lies
        const box = { x: d.x + dx * r + (dx - 1) * w / 2, y: d.y + dy * r + (dy - 1) * h / 2, w, h }
        if (box.x < 2 || box.y < 2 || box.x + w > width - 2 || box.y + h > height - 2) continue
        let score = r * 1.2 - (dx * ox + dy * oy) / ol * 4
        score += trackIn({ x: box.x - 2, y: box.y - 2, w: w + 4, h: h + 4 }) * 40
        for (let j = 0; j < n; j++) {
          const q = dots[j], rad = j === i ? 3 : 5
          if (q.x > box.x - rad && q.x < box.x + w + rad && q.y > box.y - rad && q.y < box.y + h + rad) score += 2000
          const o = placed[j]
          if (j !== i && o) score += overlap(box, o, 3) * 60
        }
        if (score < bestScore) { bestScore = score; best = { ...box, reach: r } }
      }
      // Close in is better; a clean spot here beats anything further out
      if (bestScore < r * 1.2 + 5) break
    }
    placed[i] = best ?? { x: Math.min(Math.max(2, d.x - w / 2), width - w - 2), y: Math.max(2, d.y - h - 6), w, h, reach: 6 }
  }

  const crowd = dots.map(d => dots.filter(q => Math.hypot(q.x - d.x, q.y - d.y) < 60).length)
  const order = dots.map((_, i) => i).sort((a, b) => crowd[b] - crowd[a])
  for (const i of order) choose(i)
  for (let pass = 0; pass < 3; pass++) for (const i of order) { placed[i] = null; choose(i) }
  return placed as PlacedLabel[]
}

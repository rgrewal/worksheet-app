import sharp from 'sharp'
import type { DifficultyLevel } from '@worksheet/shared'
import { blur, joinToBorders, removeSmallComponents, squaredDistanceToValue, thin } from './masks.js'
import { findLines } from './teed.js'

// Lines for photos. Colours in a photo follow the light more than the object, so the
// closed shapes `lineArt.ts` builds from flat colours come out as blobs. TEED finds
// the object's real edges instead, and this tidies them into even pen strokes.

/** Lengths are in points on the printed page. */
interface PhotoLevel {
  /** Long side of the picture TEED sees. A smaller picture gives fewer lines and hides fur. */
  size: number
  /** A line needs one spot this certain, and carries on for as long as it stays above `faint` */
  certain: number
  faint: number
  /** Shortest line kept, and the shortest closed ring, such as an eye */
  minLine: number
  minRing: number
}

const PHOTO_LEVELS: Record<DifficultyLevel, PhotoLevel> = {
  easy:   { size: 320, certain: 0.55, faint: 0.25, minLine: 46, minRing: 15 },
  medium: { size: 448, certain: 0.5,  faint: 0.22, minLine: 27, minRing: 10 },
  hard:   { size: 576, certain: 0.45, faint: 0.2,  minLine: 15, minRing: 7 },
}

/**
 * One-pixel lines inside the subject. `rgb` must be white outside `mask`; `px` is pixels per
 * point; `edge` is how close to the subject's outline, in pixels, a line is just a repeat of it.
 */
export async function findPhotoLines(
  rgb: Uint8Array, mask: Uint8Array, w: number, h: number, difficulty: DifficultyLevel, px: number, edge: number,
): Promise<Uint8Array> {
  const level = PHOTO_LEVELS[difficulty]
  const scale = level.size / Math.max(w, h)
  const [width, height] = [w, h].map(side => Math.max(8, Math.round(side * scale / 8) * 8))
  const small = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } })
    .resize(width, height, { fit: 'fill' }).raw().toBuffer()

  const found = await findLines(small, width, height)
  // Its scores only mean something next to each other. The subject's outline against white is
  // always the surest line there is, so stretching to the full range is safe for any photo.
  const low   = found.reduce((min, v) => Math.min(min, v), 1)
  const range = found.reduce((max, v) => Math.max(max, v), 0) - low || 1
  const large = await sharp(Buffer.from(found.map(v => ((v - low) / range) * 255)), { raw: { width, height, channels: 1 } })
    .resize(w, h, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer()
  const sure  = blur(Float32Array.from(large, v => v / 255), w, h, 1.3)

  const all   = thin(followLines(sure, level.certain, level.faint, w, h), w, h)
  const depth = squaredDistanceToValue(mask, w, h, 0)
  const lines = all.map((v, i) => (depth[i] > edge * edge ? v : 0))
  const kept  = keepLongLines(trimSpurs(lines, w, h, 7 * px), w, h, level.minLine * px, level.minRing * px)

  // Lines that ran on to the outline go back to it, so they close off a space to colour
  const nearOutline = all.map((v, i) => (depth[i] <= edge * edge ? v : 0))
  return joinToBorders(kept, nearOutline.map((v, i) => v | kept[i]), depth, w, h)
}

/** Patches above `faint` that reach `certain` somewhere. */
function followLines(sure: Float32Array, certain: number, faint: number, w: number, h: number): Uint8Array {
  const out  = new Uint8Array(sure.length)
  const todo: number[] = []
  sure.forEach((v, i) => { if (v > certain) { out[i] = 1; todo.push(i) } })
  while (todo.length > 0) {
    forAround(todo.pop()!, w, h, n => {
      if (out[n] === 0 && sure[n] > faint) { out[n] = 1; todo.push(n) }
    })
  }
  return removeSmallComponents(out, w, h, 6)
}

/** Removes short side branches, which thinning leaves wherever a line has a bump. */
function trimSpurs(lines: Uint8Array, w: number, h: number, maxLength: number): Uint8Array {
  const out  = lines.slice()
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]
  /** Separate lines leaving a pixel: 1 at an end, 3 or more where lines meet. */
  const exits = (i: number) => {
    let count = 0
    for (let k = 0; k < 8; k++) if (!out[i + ring[k]] && out[i + ring[(k + 1) % 8]]) count++
    return count
  }
  lines.forEach((v, start) => {
    if (v === 0 || exits(start) !== 1) return
    const branch = [start]
    for (let i = start; branch.length <= maxLength;) {
      const next = ring.map(d => i + d).find(n => out[n] === 1 && !branch.includes(n))
      if (next === undefined) return             // a line of its own, not a branch
      if (exits(next) >= 3) {
        for (const n of branch) out[n] = 0
        return
      }
      branch.push(next)
      i = next
    }
  })
  return out
}

/** Drops lines shorter than `minLine`, except closed rings of at least `minRing`. */
function keepLongLines(lines: Uint8Array, w: number, h: number, minLine: number, minRing: number): Uint8Array {
  const out  = new Uint8Array(lines.length)
  const seen = new Uint8Array(lines.length)
  lines.forEach((v, start) => {
    if (v === 0 || seen[start] === 1) return
    const line = [start]
    seen[start] = 1
    for (let head = 0; head < line.length; head++) {
      forAround(line[head], w, h, n => {
        if (lines[n] === 1 && seen[n] === 0) { seen[n] = 1; line.push(n) }
      })
    }
    if (line.length >= minLine || (line.length >= minRing && isRing(line, w))) for (const i of line) out[i] = 1
  })
  return out
}

/** Whether a line closes off a space worth seeing, found by filling in from outside it. */
function isRing(line: number[], w: number): boolean {
  const xs = line.map(i => i % w)
  const ys = line.map(i => Math.floor(i / w))
  const left   = Math.min(...xs) - 1
  const top    = Math.min(...ys) - 1
  const width  = Math.max(...xs) - left + 2
  const height = Math.max(...ys) - top + 2
  const filled = new Uint8Array(width * height)
  line.forEach((_, k) => { filled[(ys[k] - top) * width + xs[k] - left] = 1 })
  const todo = [0]
  filled[0] = 1
  while (todo.length > 0) {
    const i = todo.pop()!
    const x = i % width
    for (const n of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (n >= 0 && n < filled.length && filled[n] === 0) { filled[n] = 1; todo.push(n) }
    }
  }
  return filled.reduce((sum, v) => sum + 1 - v, 0) > 16
}

/** Visits all eight pixels around one. */
function forAround(i: number, w: number, h: number, visit: (n: number) => void): void {
  const x = i % w
  const y = (i - x) / w
  for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
      if (ny * w + nx !== i) visit(ny * w + nx)
    }
  }
}

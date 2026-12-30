import sharp from 'sharp'
import type { DifficultyLevel } from '@worksheet/shared'
import logger from '../lib/logger.js'
import { dilateMask, removeSmallComponents, squaredDistanceToValue } from './masks.js'

// Turns a picture into a colouring page: closed shapes, even lines, white inside.
//
//   1. Find the subject (transparency, or a plain white surround)
//   2. Find lines already drawn in the picture, such as a cartoon's black outlines
//   3. Flatten the rest into a few colours and split it into shapes
//   4. Merge shapes that are too small to colour, too narrow for a crayon, or only
//      separated by soft shading
//   5. Draw the borders between shapes, the subject's outline, and any drawn lines
//      that don't already sit on a border
//
// A picture that is already a black and white drawing skips all that: its own lines
// are cleaned up and evened out instead.

// ─── Settings ─────────────────────────────────────────────────────────────────

/** Sizes are in points on the printed page (72 to the inch), so they hold for any picture. */
interface Level {
  /** Line thickness inside the subject, and around it */
  line: number
  outline: number
  /** How many colours the picture is flattened to */
  colours: number
  /** Smallest shape worth colouring: area in square points, and half-width in points */
  minArea: number
  minHalfWidth: number
  /** Colour step needed for two shapes to stay apart; lower keeps more detail */
  minContrast: number
  /** How far borders are rounded off */
  smooth: number
  /** Shortest drawn line kept when it isn't the edge of a shape */
  minStroke: number
}

export const COLOURING_LEVELS: Record<DifficultyLevel, Level> = {
  easy:   { line: 3.6, outline: 5,   colours: 6,  minArea: 900, minHalfWidth: 7,   minContrast: 24, smooth: 3.2, minStroke: 20 },
  medium: { line: 2.6, outline: 3.8, colours: 8,  minArea: 330, minHalfWidth: 4.5, minContrast: 19, smooth: 2.2, minStroke: 15 },
  hard:   { line: 1.6, outline: 2.6, colours: 12, minArea: 110, minHalfWidth: 2.6, minContrast: 14, smooth: 1.3, minStroke: 11 },
}

const WORK_PX          = 720   // long side of the picture while finding shapes
const OUTPUT_SCALE     = 3     // the finished lines are drawn this much larger
const WHITE_SURROUND   = 232   // a border pixel this bright in every channel is paper
const LIGHTNESS_WEIGHT = 0.6   // below 1, shading matters less than a change of colour

export interface LineArt {
  /** Black lines on white */
  png: Buffer
  width: number
  height: number
  /** Number of closed shapes to colour */
  shapes: number
}

// ─── Entry point ──────────────────────────────────────────────────────────────

/** `box` is the space on the page, in points, that the finished drawing will fill. */
export async function toLineArt(
  picture: Buffer,
  difficulty: DifficultyLevel,
  box: { width: number; height: number },
): Promise<LineArt> {
  const subject = await loadSubject(picture)
  const { width: w, height: h } = subject

  // A tiny picture only has enough detail for the easy level, whatever was asked for
  const { line, outline } = COLOURING_LEVELS[difficulty]
  const base = subject.enlarged > 3 ? { ...COLOURING_LEVELS.easy, line, outline } : COLOURING_LEVELS[difficulty]
  const px    = 1 / Math.min(box.width / w, box.height / h)   // work pixels per point

  if (isLineDrawing(subject.rgb, w, h)) {
    const ink    = cleanDrawing(subject.rgb, w, h, base, px)
    const shapes = countEnclosed(ink, w, h, base.minArea * px * px * 0.25)
    logger.debug({ difficulty, width: w, height: h, shapes }, 'lineArt: cleaned an existing drawing')
    return { png: await render(ink, w, h, px), width: Math.round(w * OUTPUT_SCALE), height: Math.round(h * OUTPUT_SCALE), shapes }
  }

  // Flat artwork has crisp edges, so faint ones are deliberate; in a photo they are shading
  const share = flatShare(subject.rgb, subject.mask, w, h)
  const flat  = share > 0.8
  const level = flat ? { ...base, minContrast: base.minContrast * 0.35, colours: 14 } : base

  const mask   = smoothMask(subject.mask, w, h, level.smooth * px * (share > 0.45 ? 0.5 : 1.4), level.minArea * px * px * 0.4)
  const { drawn, centre, dots, outlined } = findDrawnLines(subject.rgb, mask, w, h, share, level.minArea * px * px, 350 * px * px)
  const lab    = await flattenedLab(subject.rgb, mask, drawn, w, h, Math.max(1.5, level.smooth * px * 0.7))
  const labels = findShapes(lab, mask, drawn, w, h, level, px)

  const ink = drawLines(labels, mask, drawn, centre, dots, w, h, level, px, flat || outlined)
  const png = await render(ink, w, h, px)

  const shapes = new Set(labels).size - 1   // not counting the surround
  logger.debug({ difficulty, width: w, height: h, shapes }, 'lineArt: done')
  return { png, width: Math.round(w * OUTPUT_SCALE), height: Math.round(h * OUTPUT_SCALE), shapes }
}

// ─── 1. Subject ───────────────────────────────────────────────────────────────

interface Subject {
  rgb: Uint8Array
  mask: Uint8Array
  width: number
  height: number
  /** How much the picture was enlarged; above 1 it holds less detail than it seems to */
  enlarged: number
}

/** Crops to the subject and scales it to the working size, with a margin for the outline. */
async function loadSubject(picture: Buffer): Promise<Subject> {
  const { data, info } = await sharp(picture)
    .toColourspace('srgb')
    .ensureAlpha()
    .resize(WORK_PX, WORK_PX, { fit: 'inside' })
    .png()
    .toBuffer({ resolveWithObject: true })
  const first  = await sharp(data).raw().toBuffer()
  const bounds = maskBounds(subjectMask(first, info.width, info.height), info.width, info.height)
  if (!bounds) throw new Error('lineArt: no visible subject found in the picture')

  // Crop the original rather than the scaled copy, so a small subject keeps its detail
  const meta  = await sharp(picture).metadata()
  const ratio = (meta.width ?? info.width) / info.width
  const left  = Math.floor(bounds.left * ratio)
  const top   = Math.floor(bounds.top * ratio)
  const crop  = await sharp(picture)
    .toColourspace('srgb')
    .ensureAlpha()
    .extract({
      left,
      top,
      width:  Math.min((meta.width  ?? info.width)  - left, Math.ceil(bounds.width  * ratio)),
      height: Math.min((meta.height ?? info.height) - top,  Math.ceil(bounds.height * ratio)),
    })
    .png()
    .toBuffer()

  const margin = Math.round(WORK_PX * 0.012)
  const scaled = await sharp(crop)
    .resize(WORK_PX - margin * 2, WORK_PX - margin * 2, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const inner  = subjectMask(scaled.data, scaled.info.width, scaled.info.height)
  const width  = scaled.info.width + margin * 2
  const height = scaled.info.height + margin * 2
  const rgb    = new Uint8Array(width * height * 3).fill(255)
  const mask   = new Uint8Array(width * height)

  for (let y = 0; y < scaled.info.height; y++) {
    for (let x = 0; x < scaled.info.width; x++) {
      const from = y * scaled.info.width + x
      const to   = (y + margin) * width + x + margin
      mask[to] = inner[from]
      if (inner[from] === 0) continue   // transparent pixels can hide any colour
      for (let c = 0; c < 3; c++) rgb[to * 3 + c] = scaled.data[from * 4 + c]
    }
  }
  return { rgb, mask: removeSmallComponents(mask, width, height, width * height * 0.0015), width, height, enlarged: scaled.info.width / (bounds.width * ratio) }
}

/** Solid pixels; for a picture with no transparency, everything but a white surround. */
function subjectMask(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h)
  let solid = 0
  for (let i = 0; i < mask.length; i++) {
    mask[i] = rgba[i * 4 + 3] > 127 ? 1 : 0
    solid += mask[i]
  }
  if (solid < mask.length * 0.995) return mask

  const isPaper = (i: number) =>
    Math.min(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) >= WHITE_SURROUND
  const queue: number[] = []
  const clear = (i: number) => {
    if (mask[i] === 1 && isPaper(i)) {
      mask[i] = 0
      queue.push(i)
    }
  }
  for (let x = 0; x < w; x++) { clear(x); clear((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { clear(y * w); clear(y * w + w - 1) }
  while (queue.length > 0) forNeighbours(queue.pop()!, w, h, clear)
  return mask
}

function maskBounds(mask: Uint8Array, w: number, h: number) {
  let left = w, top = h, right = -1, bottom = -1
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue
    const x = i % w
    const y = (i - x) / w
    left = Math.min(left, x); right  = Math.max(right, x)
    top  = Math.min(top, y);  bottom = Math.max(bottom, y)
  }
  return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 }
}

/** Evens out the subject's edge and closes holes too small to matter on paper. */
function smoothMask(mask: Uint8Array, w: number, h: number, sigma: number, minHole: number): Uint8Array {
  const soft  = blur(Float32Array.from(mask), w, h, sigma)
  const holes = removeSmallComponents(Uint8Array.from(soft, v => (v > 0.5 ? 0 : 1)), w, h, minHole)
  return holes.map(v => 1 - v)
}

/** Share of the subject's pixels that match their neighbours almost exactly. */
function flatShare(rgb: Uint8Array, mask: Uint8Array, w: number, h: number): number {
  let same = 0
  let total = 0
  for (let i = 0; i < mask.length - w - 1; i++) {
    if (mask[i] === 0 || mask[i + 1] === 0 || mask[i + w] === 0) continue
    total++
    let step = 0
    for (let c = 0; c < 3; c++) {
      step = Math.max(step, Math.abs(rgb[i * 3 + c] - rgb[(i + 1) * 3 + c]), Math.abs(rgb[i * 3 + c] - rgb[(i + w) * 3 + c]))
    }
    if (step <= 3) same++
  }
  return total > 0 ? same / total : 0
}

// ─── 2. Lines already in the picture ──────────────────────────────────────────

const DRAWN_HALF_WIDTH = 11    // widest drawn line, as half its width in work pixels
const DRAWN_MAX_LUMA   = 75    // a drawn line is dark

/**
 * Dark strokes narrower than what surrounds them. Wide dark areas are shapes instead.
 * Photos have to clear a higher bar, or every shadow and crease becomes a line.
 */
function findDrawnLines(
  rgb: Uint8Array, mask: Uint8Array, w: number, h: number,
  flatShare: number, minArea: number, usualDot: number,
): { drawn: Uint8Array; centre: Uint8Array; dots: Uint8Array; outlined: boolean } {
  const flat = flatShare > 0.8
  const luma = new Float32Array(w * h)
  for (let i = 0; i < luma.length; i++) {
    luma[i] = mask[i] === 1 ? 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2] : 255
  }
  const soft   = blur(luma, w, h, 1)
  // Greyscale closing: paints over dark details narrower than the window
  const closed = slidingExtreme(slidingExtreme(soft, w, h, DRAWN_HALF_WIDTH, Math.max), w, h, DRAWN_HALF_WIDTH, Math.min)

  const contrast = flat ? 38 : 55
  const drawn = new Uint8Array(w * h)
  for (let i = 0; i < drawn.length; i++) {
    drawn[i] = mask[i] === 1 && soft[i] < DRAWN_MAX_LUMA && closed[i] - soft[i] > contrast ? 1 : 0
  }
  const kept   = removeSmallComponents(drawn, w, h, 16)
  const centre = thin(kept, w, h)
  const dark   = Uint8Array.from(soft, (v, i) => (mask[i] === 1 && v < DRAWN_MAX_LUMA ? 1 : 0))

  // Comic art: outlines nearly everywhere, over colours that are flat apart from grain or
  // JPEG noise. A photo can have as many dark lines, but never the flat colours.
  const length   = centre.reduce((sum, v) => sum + v, 0)
  const outlined = flatShare > 0.45 && length > 5 * Math.sqrt(mask.reduce((sum, v) => sum + v, 0))

  const cartoon = flat || outlined
  const maxLuma = cartoon ? 62 : 45
  const maxDot  = cartoon ? Math.max(minArea, usualDot) : usualDot
  const dots    = solidDots(dark, soft, maxLuma, maxDot, 1.5, 0, w, h)
  if (outlined) {
    // A nose is often joined to the mouth or the outline. Cut away everything as thin as
    // a line, and judge what is left as a spot of its own.
    const depth  = squaredDistanceToValue(dark, w, h, 0)
    const widths = [...depth].filter((_, i) => centre[i] === 1).sort((a, b) => a - b)
    const usual  = Math.max(2.4, Math.sqrt(widths[Math.floor(widths.length / 2)] ?? 0))
    const reach  = usual * 1.7
    const core   = Uint8Array.from(depth, d => (d > reach * reach ? 1 : 0))
    const spots  = dilateMask(core, w, h, reach).map((v, i) => v & dark[i])
    // Places where lines cross are thicker too, though never this much
    solidDots(spots, soft, maxLuma, maxDot, 1.9, usual * 2.6, w, h).forEach((v, i) => { if (v === 1) dots[i] = 1 })
  }
  return { drawn: kept, centre, dots, outlined }
}

/** Largest or smallest value within `radius` across and down (van Herk's method). */
function slidingExtreme(
  values: Float32Array, w: number, h: number, radius: number, pick: (a: number, b: number) => number,
): Float32Array {
  const size = radius * 2 + 1
  const pass = (from: Float32Array, step: number, length: number, starts: number, startStep: number) => {
    const out    = new Float32Array(from.length)
    const padded = Math.ceil((length + radius * 2) / size) * size
    const ahead  = new Float32Array(padded)
    const back   = new Float32Array(padded)
    for (let s = 0; s < starts; s++) {
      const base = s * startStep
      const at   = (k: number) => from[base + Math.max(0, Math.min(length - 1, k - radius)) * step]
      for (let k = 0; k < padded; k++) ahead[k] = k % size === 0 ? at(k) : pick(ahead[k - 1], at(k))
      for (let k = padded - 1; k >= 0; k--) back[k] = k % size === size - 1 ? at(k) : pick(back[k + 1], at(k))
      for (let k = 0; k < length; k++) out[base + k * step] = pick(back[k], ahead[k + size - 1])
    }
    return out
  }
  return pass(pass(values, 1, w, h, w), w, h, w, 1)
}

// ─── 3. Colours and shapes ────────────────────────────────────────────────────

type Lab = [Float32Array, Float32Array, Float32Array]

/** The subject's colours with drawn lines painted over and texture smoothed away. */
async function flattenedLab(
  rgb: Uint8Array, mask: Uint8Array, drawn: Uint8Array, w: number, h: number, sigma: number,
): Promise<Lab> {
  // The outermost pixels are blended with the old background, so leave them out too
  const depth  = squaredDistanceToValue(mask, w, h, 0)
  const near   = squaredDistanceToValue(drawn, w, h, 1)
  const usable = new Int32Array(w * h)
  let any = false
  for (let i = 0; i < usable.length; i++) {
    usable[i] = depth[i] > 6 && near[i] > 3 ? i : -1
    any ||= usable[i] >= 0
  }
  if (!any) for (let i = 0; i < usable.length; i++) usable[i] = i
  const source = spread(usable, w, h)
  const filled = new Uint8Array(rgb.length)
  for (let i = 0; i < source.length; i++) {
    for (let c = 0; c < 3; c++) filled[i * 3 + c] = rgb[source[i] * 3 + c]
  }

  // A median keeps edges where a blur would smear them
  const size   = Math.min(15, Math.round(sigma) * 2 + 1)
  const smooth = await sharp(filled, { raw: { width: w, height: h, channels: 3 } })
    .median(size).median(size).raw().toBuffer()

  const lab: Lab = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)]
  for (let i = 0; i < w * h; i++) {
    const [l, a, b] = rgbToLab(smooth[i * 3], smooth[i * 3 + 1], smooth[i * 3 + 2])
    lab[0][i] = l * LIGHTNESS_WEIGHT
    lab[1][i] = a
    lab[2][i] = b
  }
  return lab
}

/** Numbered shapes covering the subject; -1 outside it. */
function findShapes(
  lab: Lab, mask: Uint8Array, drawn: Uint8Array, w: number, h: number, level: Level, px: number,
): Int32Array {
  const cluster = clusterColours(lab, mask, level.colours)

  // Split colours into connected shapes, with drawn lines as walls, then let the
  // shapes grow into the walls until they meet in the middle. Pixels right
  // beside a line or the subject's edge are a blend of two colours, and would otherwise
  // count as a sliver of a third, so they are part of the wall.
  const toEdge = squaredDistanceToValue(mask, w, h, 0)
  const toLine = squaredDistanceToValue(drawn, w, h, 1)
  const open   = cluster.map((c, i) => (toEdge[i] <= 9 || toLine[i] <= 9 ? -1 : c))
  let labels = connectedLabels(open, w, h, 12)
  labels = spread(labels, w, h).map((l, i) => (mask[i] === 1 ? l : -1))

  const minArea      = level.minArea * px * px
  const minHalfWidth = (level.minHalfWidth + level.line / 2) * px
  labels = mergeShapes(labels, lab, drawn, w, h, minArea, 0, level.minContrast)
  for (let round = 0; round < 2; round++) {
    labels = roundOff(labels, mask, w, h, level.smooth * px)
    labels = mergeShapes(labels, lab, drawn, w, h, minArea, minHalfWidth, level.minContrast)
  }
  return labels
}

/**
 * K-means. The starting colours are common ones that differ from each other, picked the
 * same way every time, so the same picture always gives the same page.
 */
function clusterColours(lab: Lab, mask: Uint8Array, k: number): Int32Array {
  const [L, A, B] = lab
  const sample: number[] = []
  for (let i = 0; i < mask.length; i += 7) if (mask[i] === 1) sample.push(i)

  const distance = (i: number, c: number[]) => (L[i] - c[0]) ** 2 + (A[i] - c[1]) ** 2 + (B[i] - c[2]) ** 2
  const nearest  = (i: number) => {
    let best = 0
    let bestD = Infinity
    for (let c = 0; c < centres.length; c++) {
      const d = distance(i, centres[c])
      if (d < bestD) { bestD = d; best = c }
    }
    return best
  }

  const binOf = (i: number) => [L[i], A[i], B[i]].map(v => Math.round(v / 4)).join()
  const bins  = new Map<string, { at: number; count: number; gap: number }>()
  for (const i of sample) {
    const bin = bins.get(binOf(i))
    if (bin) bin.count++
    else bins.set(binOf(i), { at: i, count: 1, gap: 40 ** 2 })
  }
  const centres: number[][] = []
  while (centres.length < k) {
    // Common beats rare, but only while it is still far from every colour picked so far
    let next = { at: -1, count: 0, gap: 0 }
    for (const bin of bins.values()) {
      if (bin.gap >= 30 && bin.count * bin.gap > next.count * next.gap) next = bin
    }
    if (next.at < 0) break
    const colour = [L[next.at], A[next.at], B[next.at]]
    centres.push(colour)
    for (const bin of bins.values()) bin.gap = Math.min(bin.gap, distance(bin.at, colour))
  }

  for (let round = 0; round < 12; round++) {
    const sums = centres.map(() => [0, 0, 0, 0])
    for (const i of sample) {
      const s = sums[nearest(i)]
      s[0] += L[i]; s[1] += A[i]; s[2] += B[i]; s[3]++
    }
    sums.forEach((s, c) => { if (s[3] > 0) centres[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]] })
  }

  return Int32Array.from(mask, (m, i) => (m === 1 ? nearest(i) : -1))
}

/** Numbers each connected patch of equal, non-negative values; patches under `minSize` become -1. */
function connectedLabels(values: Int32Array, w: number, h: number, minSize: number): Int32Array {
  const labels = new Int32Array(values.length).fill(-1)
  const seen   = new Uint8Array(values.length)
  let count = 0
  for (let start = 0; start < values.length; start++) {
    if (seen[start] === 1 || values[start] < 0) continue
    const patch = [start]
    seen[start] = 1
    for (let head = 0; head < patch.length; head++) {
      forNeighbours(patch[head], w, h, n => {
        if (seen[n] === 0 && values[n] === values[start]) {
          seen[n] = 1
          patch.push(n)
        }
      })
    }
    if (patch.length < minSize) continue
    for (const i of patch) labels[i] = count
    count++
  }
  return labels
}

// ─── 4. Merging ───────────────────────────────────────────────────────────────

const DRAWN_BORDER = 200   // contrast given to a border that follows a drawn line

/**
 * Joins shapes until each is big enough to colour and every border marks a real
 * change of colour, not a gradual one.
 */
function mergeShapes(
  labels: Int32Array, lab: Lab, drawn: Uint8Array, w: number, h: number,
  minArea: number, minHalfWidth: number, minContrast: number,
): Int32Array {
  const count = labels.reduce((max, l) => Math.max(max, l), -1) + 1
  const area  = new Float64Array(count)
  const reach = new Float64Array(count)   // distance from the deepest point to the edge

  const edge  = borderPixels(labels, w, h)
  labels.forEach((l, i) => { if (l < 0) edge[i] = 1 })   // the subject's outline is a side too
  const depth = minHalfWidth > 0 ? squaredDistanceToValue(edge, w, h, 1) : null
  const pairs = Array.from({ length: count }, () => new Map<number, { sum: number; n: number }>())

  const addPair = (i: number, j: number) => {
    const a = labels[i]
    const b = labels[j]
    if (a < 0 || b < 0 || a === b) return
    const contrast = drawn[i] === 1 ? DRAWN_BORDER : localContrast(lab, i, w, h)
    for (const [from, to] of [[a, b], [b, a]]) {
      const pair = pairs[from].get(to) ?? { sum: 0, n: 0 }
      pair.sum += contrast
      pair.n++
      pairs[from].set(to, pair)
    }
  }

  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]
    if (l >= 0) {
      area[l]++
      if (depth) reach[l] = Math.max(reach[l], Math.sqrt(depth[i]))
    }
    if (i % w < w - 1) addPair(i, i + 1)
    if (i + w < labels.length) addPair(i, i + w)
  }

  const parent = Int32Array.from({ length: count }, (_, i) => i)
  const join = (from: number, to: number) => {
    parent[from] = to
    area[to] += area[from]
    reach[to] = Math.max(reach[to], reach[from])
    for (const [other, pair] of pairs[from]) {
      pairs[other].delete(from)
      if (other === to) continue
      const merged = pairs[to].get(other) ?? { sum: 0, n: 0 }
      merged.sum += pair.sum
      merged.n   += pair.n
      pairs[to].set(other, merged)
      pairs[other].set(to, merged)
    }
    pairs[from].clear()
  }

  const isRoot   = (l: number) => parent[l] === l && area[l] > 0
  const tooSmall = (l: number) => area[l] < minArea || reach[l] < minHalfWidth
  /** The neighbour a shape would blend into best: a soft, long shared border. */
  const bestNeighbour = (l: number) => {
    const total = [...pairs[l].values()].reduce((sum, p) => sum + p.n, 0)
    let best = -1
    let bestScore = Infinity
    for (const [other, p] of pairs[l]) {
      const score = (p.sum / p.n + 8) / (p.n / total)
      if (score < bestScore) { bestScore = score; best = other }
    }
    return best
  }

  // Smallest first, so specks join their surroundings before anything bigger moves
  for (;;) {
    let pick = -1
    for (let l = 0; l < count; l++) {
      if (isRoot(l) && pairs[l].size > 0 && tooSmall(l) && (pick < 0 || area[l] < area[pick])) pick = l
    }
    if (pick < 0) break
    join(pick, bestNeighbour(pick))
  }

  for (;;) {
    let from = -1
    let to = -1
    let weakest = minContrast
    for (let l = 0; l < count; l++) {
      for (const [other, p] of pairs[l]) {
        if (p.sum / p.n < weakest) { weakest = p.sum / p.n; from = l; to = other }
      }
    }
    if (from < 0) break
    if (area[from] > area[to]) [from, to] = [to, from]
    join(from, to)
  }

  const root = (l: number): number => (parent[l] === l ? l : root(parent[l]))
  const compact = new Map<number, number>()
  return labels.map(l => {
    if (l < 0) return -1
    const r = root(l)
    if (!compact.has(r)) compact.set(r, compact.size)
    return compact.get(r)!
  })
}

/** Colour step across a few pixels, the larger of across and down. */
function localContrast(lab: Lab, i: number, w: number, h: number): number {
  const REACH = 3
  const x = i % w
  const y = (i - x) / w
  const step = (a: number, b: number) =>
    Math.hypot(lab[0][a] - lab[0][b], lab[1][a] - lab[1][b], lab[2][a] - lab[2][b])
  const row = y * w
  return Math.max(
    step(row + Math.max(0, x - REACH), row + Math.min(w - 1, x + REACH)),
    step(Math.max(0, y - REACH) * w + x, Math.min(h - 1, y + REACH) * w + x),
  )
}

/** Gives every shape smooth sides: each pixel joins whichever shape is strongest around it. */
function roundOff(labels: Int32Array, mask: Uint8Array, w: number, h: number, sigma: number): Int32Array {
  const count = labels.reduce((max, l) => Math.max(max, l), -1) + 1
  const boxes = Array.from({ length: count }, () => ({ left: w, top: h, right: 0, bottom: 0 }))
  labels.forEach((l, i) => {
    if (l < 0) return
    const x = i % w
    const y = (i - x) / w
    const b = boxes[l]
    b.left = Math.min(b.left, x); b.right  = Math.max(b.right, x)
    b.top  = Math.min(b.top, y);  b.bottom = Math.max(b.bottom, y)
  })

  const pad      = Math.ceil(sigma * 3)
  const strength = new Float32Array(labels.length)
  const out      = labels.slice()
  boxes.forEach((b, l) => {
    const left = Math.max(0, b.left - pad)
    const top  = Math.max(0, b.top - pad)
    const bw   = Math.min(w - 1, b.right + pad) - left + 1
    const bh   = Math.min(h - 1, b.bottom + pad) - top + 1
    const own  = new Float32Array(bw * bh)
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) own[y * bw + x] = labels[(top + y) * w + left + x] === l ? 1 : 0
    }
    const soft = blur(own, bw, bh, sigma)
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const i = (top + y) * w + left + x
        if (mask[i] === 1 && soft[y * bw + x] > strength[i]) {
          strength[i] = soft[y * bw + x]
          out[i] = l
        }
      }
    }
  })
  // Rounding can pinch a shape in two, so number the pieces again
  return spread(connectedLabels(out, w, h, 12), w, h).map((l, i) => (mask[i] === 1 ? l : -1))
}

// ─── 5. Drawing ───────────────────────────────────────────────────────────────

function drawLines(
  labels: Int32Array, mask: Uint8Array, drawn: Uint8Array, centre: Uint8Array, dots: Uint8Array,
  w: number, h: number, level: Level, px: number, cartoon: boolean,
): Uint8Array {
  const inner = borderPixels(labels, w, h)
  const outer = new Uint8Array(w * h)
  for (let i = 0; i < outer.length; i++) {
    if (mask[i] === 1) forNeighbours(i, w, h, n => { if (mask[n] === 0) outer[i] = 1 })
  }

  const toInner = squaredDistanceToValue(inner, w, h, 1)
  const toOuter = squaredDistanceToValue(outer, w, h, 1)

  // A drawn line that already became a border would otherwise be drawn twice. The border
  // runs somewhere inside the drawn line, so that is how far away to look for it.
  const width = squaredDistanceToValue(drawn, w, h, 0)
  const beforeCut = centre.map((v, i) => (dots[i] === 1 ? 0 : v))
  const apart = beforeCut.map((v, i) => {
    if (v === 0) return 0
    const reach = Math.sqrt(width[i]) + 3
    return toInner[i] > reach * reach && toOuter[i] > (reach + 2) ** 2 ? 1 : 0
  })
  // In a cartoon every line was put there on purpose. In a photo only the long, simple ones
  // are worth keeping; the rest are creases and shadows.
  const toBorder   = toInner.map((d, i) => Math.min(d, toOuter[i]))
  const strokes    = cartoon
    ? joinToBorders(removeShortStrokes(apart, w, h, level.minStroke * px, Infinity), beforeCut, toBorder, w, h)
    : removeShortStrokes(apart, w, h, level.minStroke * px * 1.7, 2.2)
  const toStroke = squaredDistanceToValue(strokes, w, h, 1)

  const half      = (level.line * px) / 2
  const outerHalf = (level.outline * px) / 2
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < ink.length; i++) {
    ink[i] = dots[i] === 1
      || toInner[i]  <= half * half
      || toStroke[i] <= half * half
      || toOuter[i]  <= outerHalf * outerHalf ? 1 : 0
  }
  return ink
}

/**
 * Small round dark marks such as eyes. They are too small to colour, but a face without
 * its eyes looks wrong, so they stay solid black.
 */
function solidDots(
  dark: Uint8Array, luma: Float32Array, maxLuma: number, maxArea: number, maxSpread: number, minReach: number,
  w: number, h: number,
): Uint8Array {
  const patches = connectedLabels(Int32Array.from(dark, d => (d === 1 ? 1 : -1)), w, h, 38)
  const count   = patches.reduce((max, l) => Math.max(max, l), -1) + 1
  const area    = new Float64Array(count)
  const reach2  = new Float64Array(count)
  const light   = new Float64Array(count)
  const depth   = squaredDistanceToValue(dark, w, h, 0)
  patches.forEach((l, i) => {
    if (l < 0) return
    area[l]++
    light[l] += luma[i]
    reach2[l] = Math.max(reach2[l], depth[i])
  })
  // A circle's area is pi times its reach squared; a triangle's, line's or ring's is more
  return Uint8Array.from(patches, l =>
    l >= 0
    && area[l] < maxArea
    && reach2[l] >= minReach * minReach
    && area[l] < Math.PI * reach2[l] * maxSpread
    && light[l] / area[l] < maxLuma ? 1 : 0)
}

/** Pixels where one shape meets another. */
function borderPixels(labels: Int32Array, w: number, h: number): Uint8Array {
  const edge = new Uint8Array(labels.length)
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] < 0) continue
    if (i % w < w - 1 && labels[i + 1] >= 0 && labels[i + 1] !== labels[i]) edge[i] = 1
    if (i + w < w * h && labels[i + w] >= 0 && labels[i + w] !== labels[i]) edge[i] = 1
  }
  return edge
}

/** Zhang-Suen thinning: reduces strokes to a line one pixel wide. */
function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = mask.slice()
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]
  let active: number[] = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) if (out[y * w + x] === 1) active.push(y * w + x)
  }
  for (let changed = true; changed;) {
    changed = false
    for (const phase of [0, 1]) {
      const remove = active.filter(i => {
        const p = ring.map(d => out[i + d])
        const on = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + p[7]
        if (on < 2 || on > 6) return false
        let turns = 0
        for (let k = 0; k < 8; k++) if (p[k] === 0 && p[(k + 1) % 8] === 1) turns++
        if (turns !== 1) return false
        return phase === 0
          ? p[0] * p[2] * p[4] === 0 && p[2] * p[4] * p[6] === 0
          : p[0] * p[2] * p[6] === 0 && p[0] * p[4] * p[6] === 0
      })
      if (remove.length === 0) continue
      changed = true
      for (const i of remove) out[i] = 0
      active = active.filter(i => out[i] === 1)
    }
  }
  return out
}

/**
 * Carries each line straight on to the border it was cut off from. `path` holds the lines
 * before cutting, and `distance` the squared distance to the nearest border.
 */
function joinToBorders(lines: Uint8Array, path: Uint8Array, distance: ArrayLike<number>, w: number, h: number): Uint8Array {
  const out = lines.slice()
  const around = (i: number) => {
    const x = i % w
    const y = (i - x) / w
    const found: number[] = []
    for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
        if (ny * w + nx !== i) found.push(ny * w + nx)
      }
    }
    return found
  }
  lines.forEach((v, start) => {
    if (v === 0 || !around(start).some(n => path[n] === 1 && lines[n] === 0)) return
    let i = start
    while (distance[i] > 0) {
      // Straight steps win ties, or the line would bend as it reaches a level edge
      const cost = (n: number) => distance[n] + (Math.abs(n - i) === 1 || Math.abs(n - i) === w ? 0 : 0.1)
      const next = around(i).reduce((best, n) => (cost(n) < cost(best) ? n : best))
      if (distance[next] >= distance[i]) break
      out[next] = 1
      i = next
    }
  })
  return out
}

/** Drops one-pixel lines that are short from end to end, or that wander more than `maxWander` times that. */
function removeShortStrokes(mask: Uint8Array, w: number, h: number, minLength: number, maxWander: number): Uint8Array {
  const out  = new Uint8Array(mask.length)
  const seen = new Uint8Array(mask.length)
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] === 0 || seen[start] === 1) continue
    const patch = [start]
    seen[start] = 1
    let left = w, top = h, right = 0, bottom = 0
    for (let head = 0; head < patch.length; head++) {
      const x = patch[head] % w
      const y = (patch[head] - x) / w
      left = Math.min(left, x); right  = Math.max(right, x)
      top  = Math.min(top, y);  bottom = Math.max(bottom, y)
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const n = ny * w + nx
          if (mask[n] === 1 && seen[n] === 0) { seen[n] = 1; patch.push(n) }
        }
      }
    }
    const span = Math.hypot(right - left, bottom - top)
    if (span >= minLength && patch.length <= span * maxWander) for (const i of patch) out[i] = 1
  }
  return out
}

// ─── Pictures that are already line drawings ───────────────────────────────────

const PAPER_LUMA = 215
const INK_LUMA   = 90
const SOLID_HALF_WIDTH = 19   // black areas wider than twice this are shapes, not lines

const lumaAt = (rgb: Uint8Array, i: number) =>
  0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]

/**
 * Nearly all paper white or ink black, with no colour. A picture with a lot of dark in
 * it also has to be evenly black, or a photo of something black and white would pass.
 */
function isLineDrawing(rgb: Uint8Array, w: number, h: number): boolean {
  let paper = 0
  let ink = 0
  let black = 0
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]]
    if (Math.max(r, g, b) - Math.min(r, g, b) > 40) continue
    const luma = lumaAt(rgb, i)
    if (luma >= PAPER_LUMA) paper++
    else if (luma <= INK_LUMA) ink++
    if (luma <= 50) black++
  }
  const total = w * h
  return ink > 0
    && (paper + ink) / total > 0.9
    && (ink / total < 0.25 || (ink < paper && black / ink > 0.95))
}

/** Removes specks, hollows out solid black areas, and brings the lines to an even thickness. */
function cleanDrawing(rgb: Uint8Array, w: number, h: number, level: Level, px: number): Uint8Array {
  const raw = new Uint8Array(w * h)
  for (let i = 0; i < raw.length; i++) raw[i] = lumaAt(rgb, i) < 140 ? 1 : 0
  const ink   = removeSmallComponents(raw, w, h, (level.outline * px * 1.5) ** 2)
  const depth = squaredDistanceToValue(ink, w, h, 0)

  // What survives shrinking by the widest line is a solid area, unless it is just the
  // thick spot where lines cross. Solid areas keep only their rim.
  const core    = Uint8Array.from(depth, d => (d > SOLID_HALF_WIDTH ** 2 ? 1 : 0))
  const solid   = dilateMask(removeSmallComponents(core, w, h, SOLID_HALF_WIDTH ** 2), w, h, SOLID_HALF_WIDTH + 1)
    .map((v, i) => v & ink[i])
  // Measured from the solid area's own edge, so the rim stays closed where a line joins it
  const inward  = squaredDistanceToValue(solid, w, h, 0)
  const half    = ((level.line + level.outline) / 2 * px) / 2
  const rim     = solid.map((v, i) => (v === 1 && inward[i] <= (half * 2) ** 2 ? 1 : 0))
  const strokes = ink.map((v, i) => (solid[i] === 1 ? 0 : v))
  const withRim = (lines: Uint8Array) => lines.map((v, i) => v | rim[i])

  const centre = thin(strokes, w, h)
  const widths = [...depth].filter((_, i) => centre[i] === 1).sort((a, b) => a - b)
  const usual  = Math.sqrt(widths[Math.floor(widths.length / 2)] ?? 0)

  // Too thin: grow. Too thick: shrink, but never below the wanted line along its centre
  if (usual < half) return withRim(dilateMask(strokes, w, h, half - usual))
  const along = squaredDistanceToValue(centre, w, h, 1)
  return withRim(strokes.map((v, i) =>
    v === 1 && (along[i] <= half * half || depth[i] > (usual - half) ** 2) ? 1 : 0))
}

/** Closed white shapes, not counting the paper around the drawing. */
function countEnclosed(ink: Uint8Array, w: number, h: number, minArea: number): number {
  const labels  = connectedLabels(Int32Array.from(ink, v => (v === 1 ? -1 : 0)), w, h, Math.max(1, minArea))
  const outside = labels[0]
  return new Set(labels.filter(l => l >= 0 && l !== outside)).size
}

/** Enlarges the lines with smooth edges, ready to print. */
async function render(ink: Uint8Array, w: number, h: number, px: number): Promise<Buffer> {
  const paper = Buffer.from(ink.map(v => (v === 1 ? 0 : 255)))
  const large = await sharp(paper, { raw: { width: w, height: h, channels: 1 } })
    .blur(Math.max(0.8, px * 0.7))
    .resize(Math.round(w * OUTPUT_SCALE), Math.round(h * OUTPUT_SCALE), { kernel: 'cubic', fit: 'fill' })
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true })
  // Steepen the soft edge the blur left, keeping a thin grey rim so curves look smooth
  const crisp = large.data.map(v => Math.max(0, Math.min(255, (v - 127.5) * 5 + 127.5)))
  return sharp(crisp, { raw: { width: large.info.width, height: large.info.height, channels: 1 } })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function forNeighbours(i: number, w: number, h: number, visit: (n: number) => void): void {
  const x = i % w
  if (x > 0)         visit(i - 1)
  if (x < w - 1)     visit(i + 1)
  if (i >= w)        visit(i - w)
  if (i < w * h - w) visit(i + w)
}

/** Fills negative entries with the value of the nearest non-negative one. */
function spread(values: Int32Array, w: number, h: number): Int32Array {
  const out   = values.slice()
  const queue = new Int32Array(out.length)
  let tail = 0
  for (let i = 0; i < out.length; i++) if (out[i] >= 0) queue[tail++] = i
  for (let head = 0; head < tail; head++) {
    const i = queue[head]
    forNeighbours(i, w, h, n => {
      if (out[n] < 0) {
        out[n] = out[i]
        queue[tail++] = n
      }
    })
  }
  return out
}

/** Three box blurs, a close and fast match for a Gaussian. */
function blur(values: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const radius = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  let out = values
  for (let i = 0; i < 3; i++) out = boxBlur(boxBlur(out, 1, w, h, w, radius), w, h, w, 1, radius)
  return out
}

function boxBlur(
  from: Float32Array, step: number, length: number, starts: number, startStep: number, radius: number,
): Float32Array {
  const out = new Float32Array(from.length)
  const at  = (base: number, k: number) => from[base + Math.max(0, Math.min(length - 1, k)) * step]
  for (let s = 0; s < starts; s++) {
    const base = s * startStep
    let sum = 0
    for (let k = -radius; k <= radius; k++) sum += at(base, k)
    for (let k = 0; k < length; k++) {
      out[base + k * step] = sum / (radius * 2 + 1)
      sum += at(base, k + radius + 1) - at(base, k - radius)
    }
  }
  return out
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const linear = (v: number) => (v > 10.31 ? ((v / 255 + 0.055) / 1.055) ** 2.4 : v / 3294.6)
  const f      = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const lr = linear(r)
  const lg = linear(g)
  const lb = linear(b)
  const x = f((0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047)
  const y = f(0.2126 * lr + 0.7152 * lg + 0.0722 * lb)
  const z = f((0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

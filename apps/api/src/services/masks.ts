// Pixel-mask operations shared by the cutting outline and the colouring page.
// A mask holds 1 for "in the shape" and 0 for everything else, row by row.

const DISTANCE_INFINITY = 1e20

// ─── Grow and shrink ──────────────────────────────────────────────────────────

export function dilateMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (radius <= 0) return mask.slice()
  const dist = squaredDistanceToValue(mask, width, height, 1)
  const r2   = radius * radius
  const out  = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) {
    out[i] = dist[i] <= r2 ? 1 : 0
  }
  return out
}

export function erodeMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (radius <= 0) return mask.slice()
  const dist = squaredDistanceToValue(mask, width, height, 0)
  const r2   = radius * radius
  const out  = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) {
    out[i] = mask[i] === 1 && dist[i] > r2 ? 1 : 0
  }
  return out
}

// ─── 2-D squared distance transform (Felzenszwalb/Huttenlocher) ───────────────

export function squaredDistanceToValue(
  mask: Uint8Array,
  width: number,
  height: number,
  targetValue: 0 | 1,
): Float64Array {
  let hasTarget = false
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === targetValue) { hasTarget = true; break }
  }

  const size   = width * height
  const result = new Float64Array(size)
  if (!hasTarget) {
    result.fill(DISTANCE_INFINITY)
    return result
  }

  const temp      = new Float64Array(size)
  const maxDim    = Math.max(width, height)
  const values    = new Float64Array(maxDim)
  const distances = new Float64Array(maxDim)

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      values[y] = mask[y * width + x] === targetValue ? 0 : DISTANCE_INFINITY
    }
    squaredDistanceTransform1d(values, height, distances)
    for (let y = 0; y < height; y++) {
      temp[y * width + x] = distances[y]
    }
  }

  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) values[x] = temp[row + x]
    squaredDistanceTransform1d(values, width, distances)
    for (let x = 0; x < width; x++) result[row + x] = distances[x]
  }

  return result
}

function squaredDistanceTransform1d(
  values: Float64Array,
  length: number,
  distances: Float64Array,
): void {
  const locations   = new Int32Array(length)
  const boundaries  = new Float64Array(length + 1)
  let segment = 0

  locations[0]  = 0
  boundaries[0] = -DISTANCE_INFINITY
  boundaries[1] = DISTANCE_INFINITY

  for (let q = 1; q < length; q++) {
    let intersection = parabolaIntersection(values, q, locations[segment])
    while (intersection <= boundaries[segment]) {
      segment--
      intersection = parabolaIntersection(values, q, locations[segment])
    }
    segment++
    locations[segment]     = q
    boundaries[segment]    = intersection
    boundaries[segment + 1] = DISTANCE_INFINITY
  }

  segment = 0
  for (let q = 0; q < length; q++) {
    while (boundaries[segment + 1] < q) segment++
    const d = q - locations[segment]
    distances[q] = d * d + values[locations[segment]]
  }
}

function parabolaIntersection(values: Float64Array, q: number, loc: number): number {
  return (
    (values[q] + q * q - values[loc] - loc * loc) / (2 * q - 2 * loc)
  )
}

// ─── Small component removal ──────────────────────────────────────────────────

export function removeSmallComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
): Uint8Array {
  const visited = new Uint8Array(mask.length)
  const output  = new Uint8Array(mask.length)
  const queue   = new Int32Array(mask.length)

  for (let start = 0; start < mask.length; start++) {
    if (mask[start] === 0 || visited[start] === 1) continue

    let head = 0
    let tail = 0
    visited[start] = 1
    queue[tail++]  = start

    while (head < tail) {
      const idx = queue[head++]
      const x   = idx % width
      const y   = Math.floor(idx / width)
      if (x > 0)          tail = enqueueForeground(mask, visited, queue, tail, idx - 1)
      if (x + 1 < width)  tail = enqueueForeground(mask, visited, queue, tail, idx + 1)
      if (y > 0)          tail = enqueueForeground(mask, visited, queue, tail, idx - width)
      if (y + 1 < height) tail = enqueueForeground(mask, visited, queue, tail, idx + width)
    }

    if (tail >= minArea) {
      for (let i = 0; i < tail; i++) output[queue[i]] = 1
    }
  }

  return output
}

function enqueueForeground(
  mask: Uint8Array,
  visited: Uint8Array,
  queue: Int32Array,
  tail: number,
  idx: number,
): number {
  if (mask[idx] === 1 && visited[idx] === 0) {
    visited[idx]  = 1
    queue[tail++] = idx
  }
  return tail
}

// ─── Thinning, blur and neighbours ────────────────────────────────────────────

/** Zhang-Suen thinning: reduces strokes to a line one pixel wide. */
export function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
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
export function joinToBorders(lines: Uint8Array, path: Uint8Array, distance: ArrayLike<number>, w: number, h: number): Uint8Array {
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

/** Three box blurs, a close and fast match for a Gaussian. */
export function blur(values: Float32Array, w: number, h: number, sigma: number): Float32Array {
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

/** Visits the pixels above, below and to each side. */
export function forNeighbours(i: number, w: number, h: number, visit: (n: number) => void): void {
  const x = i % w
  if (x > 0)         visit(i - 1)
  if (x < w - 1)     visit(i + 1)
  if (i >= w)        visit(i - w)
  if (i < w * h - w) visit(i + w)
}

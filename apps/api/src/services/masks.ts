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

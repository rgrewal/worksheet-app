import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

// Finds the lines in a photo with TEED, a very small edge-detection model (MIT licence,
// see src/models/README.md). It is only a dozen layers, so they are written out here.
// ONNX Runtime does the same work about eight times faster, but it is a 294 MB package and
// needs roughly 100 MB more memory, on a server with 512 MB.

/** One value per pixel for each channel, channel after channel. */
interface Grid { data: Float32Array; channels: number; width: number; height: number }
/** Hands out arrays from one block of memory. See `workspace`. */
interface Space { take(length: number): Float32Array; inside<T>(work: () => T): T; close(): void }
interface Layer { weight: Float32Array; bias: Float32Array }

// Every layer in the order its weights are stored, as [weight count, bias count]
const LAYERS = {
  block1a: [432, 16],    block1b: [2304, 16],
  block2a: [4608, 32],   block2b: [9216, 32],
  block3a: [13824, 48],  block3b: [20736, 48],
  side1:   [512, 32],    pre3:    [1536, 48],
  up1a:    [16, 1],      up1b:    [4, 1],
  up2a:    [32, 1],      up2b:    [4, 1],
  up3a:    [768, 16],    up3b:    [4096, 16],
  up3c:    [16, 1],      up3d:    [16, 1],
  fuse1:   [216, 24],    fuse2:   [216, 24],
} as const

const WEIGHTS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models', 'teed.bin')
const AVERAGE_RGB  = [122.679, 116.669, 104.007]   // of the pictures it was trained on

let cached: Record<keyof typeof LAYERS, Layer> | null = null

function loadLayers() {
  if (cached) return cached
  const file   = readFileSync(WEIGHTS_FILE)
  const values = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length))
  let at = 0
  const take   = (n: number) => values.subarray(at, (at += n))
  const layers = Object.fromEntries(Object.entries(LAYERS).map(([name, [weight, bias]]) =>
    [name, { weight: take(weight), bias: take(bias) }]))
  if (at !== values.length) throw new Error(`teed: weights file has ${values.length} values, expected ${at}`)
  return (cached = layers as Record<keyof typeof LAYERS, Layer>)
}

/**
 * How likely each pixel is to be on a line, from 0 to 1. Width and height must be multiples
 * of 8. Give it a picture with the background already removed, on white: otherwise the
 * background's lines come too, and the subject's own outline goes missing.
 */
export async function findLines(rgb: Uint8Array, width: number, height: number): Promise<Float32Array> {
  if (width % 8 !== 0 || height % 8 !== 0) throw new Error(`teed: ${width}x${height} is not a multiple of 8`)
  const net   = loadLayers()
  const size  = width * height
  const space = workspace(size * WORKSPACE_PER_PIXEL + (width + height) * 256)

  const input = grid(space, 3, width, height)
  for (let i = 0; i < size; i++) {
    // The model expects blue first
    for (let c = 0; c < 3; c++) input.data[c * size + i] = rgb[i * 3 + 2 - c] - AVERAGE_RGB[2 - c]
  }

  // It takes a few seconds on a small server, so let other requests in between layers
  const block1 = smish(conv3(space, smish(conv3(space, input, net.block1a, 1, 2)), net.block1b, 1))
  const fine   = enlarge(space, smish(conv1(space, block1, net.up1a)), net.up1b, 2, 0)
  await pause()
  const half   = smish(conv3(space, block1, net.block2a, 1))
  await pause()
  const block2 = conv3(space, half, net.block2b, 1)
  const middle = enlarge(space, smish(conv1(space, block2, net.up2a)), net.up2b, 2, 0)
  await pause()
  const pooled = maxPool(space, block2)
  const side   = add(conv1(space, block1, net.side1, 2), pooled)
  const wide   = smish(conv3(space, smish(side), net.block3a, 2))
  await pause()
  const block3 = add(conv3(space, wide, net.block3b, 0), conv1(space, pooled, net.pre3))
  for (let i = 0; i < block3.data.length; i++) block3.data[i] *= 0.5
  await pause()
  const up     = enlarge(space, smish(conv1(space, block3, net.up3a)), net.up3b, 4, 1)
  const coarse = enlarge(space, smish(conv1(space, up, net.up3c)), net.up3d, 4, 1)
  await pause()

  // Fuse the three scales: 24 filters, eight for each, and a second filter on top of every one.
  // They are separate from each other, so only one has to be in memory at a time.
  const lines = new Float32Array(size)
  const sum   = (m: Grid) => { for (let i = 0; i < size; i++) lines[i] += m.data[i] }
  ;[fine, middle, coarse].map(smish).forEach((scale, s) => {
    for (let f = s * 8; f < s * 8 + 8; f++) {
      space.inside(() => {
        const first = conv3(space, scale, only(net.fuse1, f), 1)
        sum(first)
        sum(conv3(space, smish(first), only(net.fuse2, f), 1))
      })
    }
  })
  space.close()
  smish({ data: lines, channels: 1, width, height })
  return lines.map(sigmoid)
}

// ─── Memory ───────────────────────────────────────────────────────────────────

const WORKSPACE_PER_PIXEL = 64

/** One block for all of the model's working arrays, which made separately add up to hundreds of MB. */
function workspace(length: number): Space {
  const block = new Float32Array(length)
  let used = 0
  return {
    /** The array may hold old values. */
    take(n) {
      if (used + n > length) throw new Error('teed: the workspace is too small')
      return block.subarray(used, (used += n))
    },
    /** Arrays taken during `work` are free to use again after it. */
    inside(work) {
      const before = used
      const result = work()
      used = before
      return result
    },
    /** Gives the block back now. Otherwise 80 MB can sit unused through the next few requests. */
    close() {
      (block.buffer as { transfer?: (length: number) => unknown }).transfer?.(0)   // Node 21 and later
    },
  }
}

// ─── Layers ───────────────────────────────────────────────────────────────────

const pause   = () => new Promise<void>(resolve => setImmediate(resolve))
const sigmoid = (v: number) => 1 / (1 + Math.exp(-v))

const grid = (space: Space, channels: number, width: number, height: number): Grid =>
  ({ data: space.take(channels * width * height), channels, width, height })

/** One 3×3 filter out of a layer where each has a single input. */
const only = ({ weight, bias }: Layer, f: number): Layer =>
  ({ weight: weight.subarray(f * 9, f * 9 + 9), bias: bias.subarray(f, f + 1) })

/** The model's activation, x · tanh(ln(1 + sigmoid(x))), with the tanh and ln worked out. Changes `m`. */
function smish(m: Grid): Grid {
  const { data } = m
  for (let i = 0; i < data.length; i++) {
    const square = (1 + sigmoid(data[i])) ** 2
    data[i] *= (square - 1) / (square + 1)
  }
  return m
}

/** Adds `b` into `a`. */
function add(a: Grid, b: Grid): Grid {
  for (let i = 0; i < a.data.length; i++) a.data[i] += b.data[i]
  return a
}

function withBorder(space: Space, m: Grid, border: number): Grid {
  if (border === 0) return m
  const out = grid(space, m.channels, m.width + border * 2, m.height + border * 2)
  out.data.fill(0)
  for (let c = 0; c < m.channels; c++) {
    for (let y = 0; y < m.height; y++) {
      const row = (c * m.height + y) * m.width
      out.data.set(m.data.subarray(row, row + m.width), (c * out.height + y + border) * out.width + border)
    }
  }
  return out
}

/** 3×3 convolution. */
function conv3(space: Space, m: Grid, { weight, bias }: Layer, border: number, step = 1): Grid {
  const out = grid(
    space, bias.length,
    Math.floor((m.width + border * 2 - 3) / step) + 1, Math.floor((m.height + border * 2 - 3) / step) + 1,
  )
  const size = out.width * out.height
  space.inside(() => {
    const from = withBorder(space, m, border)
    for (let c = 0; c < out.channels; c++) {
      out.data.fill(bias[c], c * size, (c + 1) * size)
      for (let j = 0; j < m.channels; j++) {
        addFiltered(from, j, out, c, weight.subarray((c * m.channels + j) * 9), step)
      }
    }
  })
  return out
}

/**
 * Adds one filtered input channel into an output channel. Nearly all of the time goes here,
 * so each window keeps the two columns it shares with the last one instead of reading them again.
 */
function addFiltered(from: Grid, input: number, to: Grid, output: number, kernel: Float32Array, step: number): void {
  const [k0, k1, k2, k3, k4, k5, k6, k7, k8] = kernel
  const a = from.data
  const b = to.data
  for (let y = 0; y < to.height; y++) {
    let top    = (input * from.height + y * step) * from.width
    let middle = top + from.width
    let bottom = middle + from.width
    const end  = (output * to.height + y + 1) * to.width
    if (step === 1) {
      let t0 = a[top],    t1 = a[top + 1]
      let m0 = a[middle], m1 = a[middle + 1]
      let b0 = a[bottom], b1 = a[bottom + 1]
      top += 2; middle += 2; bottom += 2
      for (let i = end - to.width; i < end; i++) {
        const t2 = a[top++]
        const m2 = a[middle++]
        const b2 = a[bottom++]
        b[i] += k0 * t0 + k1 * t1 + k2 * t2 + k3 * m0 + k4 * m1 + k5 * m2 + k6 * b0 + k7 * b1 + k8 * b2
        t0 = t1; t1 = t2; m0 = m1; m1 = m2; b0 = b1; b1 = b2
      }
      continue
    }
    for (let i = end - to.width; i < end; i++) {
      b[i] += k0 * a[top]    + k1 * a[top + 1]    + k2 * a[top + 2]
            + k3 * a[middle] + k4 * a[middle + 1] + k5 * a[middle + 2]
            + k6 * a[bottom] + k7 * a[bottom + 1] + k8 * a[bottom + 2]
      top += step; middle += step; bottom += step
    }
  }
}

/** 1×1 convolution: a weighted mix of the channels at each pixel. */
function conv1(space: Space, m: Grid, { weight, bias }: Layer, step = 1): Grid {
  const out = grid(space, bias.length, Math.ceil(m.width / step), Math.ceil(m.height / step))
  for (let c = 0; c < out.channels; c++) {
    out.data.fill(bias[c], c * out.width * out.height, (c + 1) * out.width * out.height)
    for (let j = 0; j < m.channels; j++) {
      const k = weight[c * m.channels + j]
      for (let y = 0; y < out.height; y++) {
        let from  = (j * m.height + y * step) * m.width
        const end = (c * out.height + y + 1) * out.width
        for (let i = end - out.width; i < end; i++, from += step) out.data[i] += k * m.data[from]
      }
    }
  }
  return out
}

/** Doubles the size by stamping the kernel for every pixel (a transposed convolution). */
function enlarge(space: Space, m: Grid, { weight, bias }: Layer, kernel: number, trim: number): Grid {
  const out = grid(space, bias.length, m.width * 2, m.height * 2)
  for (let c = 0; c < out.channels; c++) {
    out.data.fill(bias[c], c * out.width * out.height, (c + 1) * out.width * out.height)
    for (let j = 0; j < m.channels; j++) {
      for (let ky = 0; ky < kernel; ky++) {
        for (let kx = 0; kx < kernel; kx++) {
          const k = weight[((j * out.channels + c) * kernel + ky) * kernel + kx]
          for (let y = 0; y < m.height; y++) {
            const toY = y * 2 + ky - trim
            if (toY < 0 || toY >= out.height) continue
            const from = (j * m.height + y) * m.width
            const to   = (c * out.height + toY) * out.width + kx - trim
            const last = kx - trim > 1 ? m.width - 1 : m.width   // the rest falls off the edge
            for (let x = kx < trim ? 1 : 0; x < last; x++) out.data[to + x * 2] += k * m.data[from + x]
          }
        }
      }
    }
  }
  return out
}

/** Halves the size, keeping the largest value in each 3×3 window. */
function maxPool(space: Space, m: Grid): Grid {
  const out = grid(space, m.channels, Math.ceil(m.width / 2), Math.ceil(m.height / 2))
  for (let c = 0; c < m.channels; c++) {
    for (let y = 0; y < out.height; y++) {
      for (let x = 0; x < out.width; x++) {
        let max = -Infinity
        for (let fromY = Math.max(0, y * 2 - 1); fromY <= Math.min(m.height - 1, y * 2 + 1); fromY++) {
          for (let fromX = Math.max(0, x * 2 - 1); fromX <= Math.min(m.width - 1, x * 2 + 1); fromX++) {
            max = Math.max(max, m.data[(c * m.height + fromY) * m.width + fromX])
          }
        }
        out.data[(c * out.height + y) * out.width + x] = max
      }
    }
  }
  return out
}

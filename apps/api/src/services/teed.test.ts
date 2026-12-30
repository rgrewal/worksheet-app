import { describe, it, expect } from 'vitest'
import { findLines } from './teed.js'

const W = 48
const H = 32

/** An orange circle with a blue block in it, on white. */
function picture(): Uint8Array {
  const rgb = new Uint8Array(W * H * 3).fill(255)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x >= 16 && x < 24 && y >= 12 && y < 18) rgb.set([30, 60, 150], (y * W + x) * 3)
      else if ((x - 20) ** 2 + (y - 15) ** 2 <= 144) rgb.set([200, 90, 40], (y * W + x) * 3)
    }
  }
  return rgb
}

describe('findLines', () => {
  it('gives the same scores as the original model in PyTorch', async () => {
    const found = await findLines(picture(), W, H)
    const expected = [
      [0, 0, 0.45953], [20, 3, 0.89901], [8, 15, 0.98732], [32, 15, 0.83662], [16, 14, 0.963],
      [20, 15, 0.44867], [12, 8, 0.80801], [47, 31, 0.43862], [24, 18, 0.43967],
    ]
    for (const [x, y, score] of expected) expect(found[y * W + x]).toBeCloseTo(score, 4)
  })

  it('gives the same answer when two pictures are done at once', async () => {
    const [a, b] = await Promise.all([findLines(picture(), W, H), findLines(picture(), W, H)])
    expect(a).toEqual(b)
    expect(a[15 * W + 8]).toBeCloseTo(0.98732, 4)
  })

  it('refuses a size the model cannot take', async () => {
    await expect(findLines(new Uint8Array(30 * 32 * 3), 30, 32)).rejects.toThrow(/multiple of 8/)
  })
})

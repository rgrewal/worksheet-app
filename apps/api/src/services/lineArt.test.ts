import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import type { DifficultyLevel } from '@worksheet/shared'
import { toLineArt } from './lineArt.js'
import { MOCK_IMAGES } from './mockImages.js'
import { COLOURING_BOX } from './pdf.js'

async function draw(name: string, difficulty: DifficultyLevel = 'easy') {
  const art = await toLineArt(await MOCK_IMAGES[name].render(), difficulty, COLOURING_BOX)
  const { data, info } = await sharp(art.png).greyscale().raw().toBuffer({ resolveWithObject: true })
  return {
    ...art,
    data,
    /** Darkness at a point given as fractions of the finished drawing. */
    isInk: (x: number, y: number) => data[Math.round(y * info.height) * info.width + Math.round(x * info.width)] < 128,
    inkShare: data.reduce((n, v) => n + (v < 128 ? 1 : 0), 0) / data.length,
    enclosed: enclosedAreas(data, info.width, info.height),
  }
}

/** White areas that the lines completely close off from the paper around them. */
function enclosedAreas(data: Buffer, w: number, h: number): number {
  const seen = new Uint8Array(w * h)
  let count = 0
  for (let start = 0; start < data.length; start++) {
    if (seen[start] === 1 || data[start] < 128) continue
    const stack = [start]
    seen[start] = 1
    let size = 0
    let touchesEdge = false
    while (stack.length > 0) {
      const i = stack.pop()!
      const x = i % w
      size++
      if (x === 0 || x === w - 1 || i < w || i >= w * h - w) touchesEdge = true
      for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (n >= 0 && n < w * h && seen[n] === 0 && data[n] >= 128) { seen[n] = 1; stack.push(n) }
      }
    }
    if (!touchesEdge && size > 400) count++
  }
  return count
}

describe('toLineArt on flat colours', () => {
  it.each(['easy', 'medium', 'hard'] as const)('gives a %s truck seven closed shapes', async (difficulty) => {
    const truck = await draw('cartoon', difficulty)
    expect(truck.shapes).toBe(7)
    expect(truck.enclosed).toBe(7)
  })

  it('leaves dark tyres white so they can be coloured', async () => {
    expect((await draw('cartoon')).inkShare).toBeLessThan(0.1)
  })

  it('draws bolder lines on easy than on hard', async () => {
    expect((await draw('cartoon', 'easy')).inkShare).toBeGreaterThan((await draw('cartoon', 'hard')).inkShare * 1.5)
  })

  it('gives the same page every time', async () => {
    expect((await draw('cartoon')).png.equals((await draw('cartoon')).png)).toBe(true)
  })
})

describe('toLineArt on outlined cartoons', () => {
  it('keeps the eyes and mouth on easy', async () => {
    const face = await draw('outlined')
    expect(face.isInk(0.317, 0.462)).toBe(true)   // left eye
    expect(face.isInk(0.683, 0.462)).toBe(true)   // right eye
    expect([0.79, 0.8, 0.81].some(y => face.isInk(0.5, y))).toBe(true)   // mouth
  })

  it('draws a black outline once, not as two lines', async () => {
    expect((await draw('hole', 'hard')).enclosed).toBe(2)    // the ring and its hole
    expect((await draw('pieces', 'hard')).enclosed).toBe(3)
  })
})

describe('toLineArt on shading', () => {
  it.each(['easy', 'hard'] as const)('adds no lines for highlights and shadow on %s', async (difficulty) => {
    expect((await draw('shiny', difficulty)).enclosed).toBe(1)
  })
})

describe('toLineArt on black and white drawings', () => {
  it('hollows out solid black areas and drops specks', async () => {
    const truck = await draw('line-art', 'hard')
    expect(truck.enclosed).toBeGreaterThanOrEqual(4)   // two tyres, two hubs
    expect(truck.inkShare).toBeLessThan(0.03)
    // One connected drawing plus at most the wheels: no stray marks left inside the box
    const { data, info } = await sharp(truck.png).greyscale().extract({
      left: Math.round(truck.width * 0.03), top: Math.round(truck.height * 0.06),
      width: Math.round(truck.width * 0.5), height: Math.round(truck.height * 0.35),
    }).raw().toBuffer({ resolveWithObject: true })
    expect(data.reduce((n, v) => n + (v < 128 ? 1 : 0), 0) / (info.width * info.height)).toBe(0)
  })
})

describe('toLineArt edge cases', () => {
  it('fails clearly when the picture is empty', async () => {
    const empty = await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
    await expect(toLineArt(empty, 'easy', COLOURING_BOX)).rejects.toThrow(/no visible subject/)
  })

  it('still outlines a white subject', async () => {
    expect((await draw('pale')).enclosed).toBe(1)
  })
})

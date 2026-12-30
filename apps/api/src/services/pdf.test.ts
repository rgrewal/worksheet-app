import { inflateSync } from 'node:zlib'
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { WorksheetSpec, WORD_SEARCH_DIFFICULTY, type Icon } from '@worksheet/shared'
import { prepareReferenceImageFromDataUrl } from './backgroundRemoval.js'
import { generateCuttingIcon } from './cuttingIcon.js'
import { fetchOrGenerateIcon } from './icons.js'
import { generateColouringPicture } from './colouringPicture.js'
import { toLineArt } from './lineArt.js'
import { generateMaze, mazeToSvg } from './maze.js'
import { attachMockUpload, MOCK_IMAGES } from './mockImages.js'
import { CUT_LINE, generateCuttingOutline } from './outline.js'
import { buildColouringPdf, buildCuttingPdf, buildPdf, buildWordSearchPdf, COLOURING_BOX } from './pdf.js'
import { generateWordSearch, wordSearchToSvg } from './wordSearch.js'

// Lays out every offline test image and reads back where the PDF puts it.

const PAGE_W = 612
const PAGE_H = 792
const EDGE   = 36   // half an inch, a safe margin for home and school printers

/** Upright width ÷ height of each test picture. */
const SHAPE: Record<string, number> = {
  'wide': 3, 'tall': 1 / 3, 'off-centre': 1.4, 'comic': 4 / 3,
  'photo-landscape': 4 / 3, 'photo-portrait': 3 / 4, 'photo-sideways': 3 / 4, 'photo-webp': 4 / 3,
}

const names = Object.keys(MOCK_IMAGES)

beforeAll(() => {
  vi.stubEnv('OFFLINE_MODE', 'true')
})
afterAll(() => {
  vi.unstubAllEnvs()
})

/** Decompressed drawing commands of a PDF page. */
function drawing(pdf: Buffer): string {
  const text = pdf.toString('latin1')
  return [...text.matchAll(/stream\n([\s\S]*?)\nendstream/g)]
    .map(([, body]) => {
      try { return inflateSync(Buffer.from(body, 'latin1')).toString('latin1') } catch { return '' }
    })
    .find(body => body.startsWith('1 0 0 -1 0 792 cm')) ?? ''
}

/** Where the page's picture is drawn, in points from the top left. */
function picture(pdf: Buffer) {
  const placed = [...drawing(pdf).matchAll(/^([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\n\/I\d+ Do/gm)]
  expect(placed).toHaveLength(1)
  const [w, h, x, y] = placed[0].slice(1).map(Number)
  return { left: x, right: x + w, top: y + h, bottom: y, width: w, height: -h }
}

function expectOnPage({ left, right, top, bottom }: ReturnType<typeof picture>) {
  expect(left).toBeGreaterThanOrEqual(EDGE)
  expect(right).toBeLessThanOrEqual(PAGE_W - EDGE)
  expect(top).toBeGreaterThanOrEqual(EDGE)
  expect(bottom).toBeLessThanOrEqual(PAGE_H - EDGE)
}

async function specAndIcon(interest: string, activity: string) {
  const spec = await attachMockUpload(WorksheetSpec.parse({ interest, activity, wordSearchWords: ['moon', 'star'] }))
  return { spec, icon: await fetchOrGenerateIcon(interest, spec.referenceImageDataUrl) }
}

function wordSearchPdf(spec: WorksheetSpec, icon: Icon) {
  const wordSearch = generateWordSearch(['moon', 'star'], spec.interest, WORD_SEARCH_DIFFICULTY)
  return buildWordSearchPdf({ spec, wordSearch, activitySvg: wordSearchToSvg(wordSearch), icon })
}

describe.each(names)('%s picture', (name) => {
  it('keeps its shape and stays on the page in a maze', async () => {
    const { spec, icon } = await specAndIcon(name, 'maze')
    const { svg, ...labels } = mazeToSvg(generateMaze('easy'))
    const placed = picture(await buildPdf({ spec, icon, activitySvg: svg, activityLabels: labels }))
    expect(placed.width / placed.height).toBeCloseTo(SHAPE[name] ?? 1, 2)
    expectOnPage(placed)
  })

  it('keeps its shape and stays on the page in a word search', async () => {
    const { spec, icon } = await specAndIcon(name, 'word-search')
    const placed = picture(await wordSearchPdf(spec, icon))
    expect(placed.width / placed.height).toBeCloseTo(SHAPE[name] ?? 1, 2)
    expectOnPage(placed)
  })

  it('fills the space on a colouring page without leaving it', async () => {
    const { spec } = await specAndIcon(name, 'colouring')
    const source  = spec.referenceImageDataUrl
      ? await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
      : await generateColouringPicture(name, 'easy')
    const lineArt = await toLineArt(source, 'easy', COLOURING_BOX)
    const placed  = picture(await buildColouringPdf({ spec, lineArt }))
    expect(placed.width / placed.height).toBeCloseTo(lineArt.width / lineArt.height, 2)
    expect(Math.max(placed.width / COLOURING_BOX.width, placed.height / COLOURING_BOX.height)).toBeCloseTo(1, 2)
    expectOnPage(placed)
  })

  it.each(['easy', 'hard'] as const)('has its whole %s cutting line on the page', async (difficulty) => {
    const { spec } = await specAndIcon(name, 'cutting')
    const pngBuffer = spec.referenceImageDataUrl
      ? await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
      : await generateCuttingIcon(name)
    const outline  = await generateCuttingOutline(pngBuffer, difficulty)
    const commands = drawing(await buildCuttingPdf({ spec: { ...spec, difficulty }, pngBuffer, outline }))

    // The cutting line is the only dashed path on the sheet
    const { width, dash, gap } = CUT_LINE[difficulty]
    const dashAt = commands.indexOf(`[${dash} ${gap}] 0 d`)
    expect(dashAt).toBeGreaterThan(-1)
    expect(commands.slice(dashAt)).toContain(`${width} w`)
    const path   = commands.slice(commands.lastIndexOf('\nq\n', dashAt), dashAt)
    const points = [...path.matchAll(/^([-\d.]+) ([-\d.]+) [ml]$/gm)].map(([, x, y]) => [Number(x), Number(y)])
    expect(points.length).toBeGreaterThan(3)
    expectOnPage({
      left:   Math.min(...points.map(([x]) => x)) - width / 2,
      right:  Math.max(...points.map(([x]) => x)) + width / 2,
      top:    Math.min(...points.map(([, y]) => y)) - width / 2,
      bottom: Math.max(...points.map(([, y]) => y)) + width / 2,
      width: 0,
      height: 0,
    })
  })
})

describe('word search placeholder', () => {
  it('gets its own column, like a real picture, instead of running off the page', async () => {
    vi.stubEnv('OFFLINE_MODE', '')
    vi.stubEnv('FAL_API_KEY', '')
    const { spec, icon } = await specAndIcon('no key set', 'word-search')
    vi.stubEnv('OFFLINE_MODE', 'true')
    expect(icon.url).toMatch(/^data:image\/svg/)

    // The placeholder is drawn from its own coordinates, so its position is a transform
    const moves = [...drawing(await wordSearchPdf(spec, icon)).matchAll(/^[-\d.]+ 0 0 [-\d.]+ ([-\d.]+) [-\d.]+ cm$/gm)]
    expect(Math.max(...moves.map(([, x]) => Number(x)))).toBeLessThanOrEqual(PAGE_W - 48 - 44)
  })
})

/**
 * Makes a worksheet PDF from every offline test image, for checking layout by eye.
 *
 *   cd apps/api
 *   pnpm mock-sheets            # every test image
 *   pnpm mock-sheets tall pale  # just these
 *
 * Uses the real services in offline mode, so it needs no FAL_API_KEY and costs
 * nothing. PDFs are written to test-output/mock-sheets/.
 */
import { mkdir, writeFile } from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { WorksheetSpec, WORD_SEARCH_DIFFICULTY } from '@worksheet/shared'
import { prepareReferenceImageFromDataUrl } from '../services/backgroundRemoval.js'
import { generateCuttingIcon } from '../services/cuttingIcon.js'
import { generateColouringPicture } from '../services/colouringPicture.js'
import { fetchOrGenerateIcon } from '../services/icons.js'
import { toLineArt } from '../services/lineArt.js'
import { generateMaze, mazeToSvg } from '../services/maze.js'
import { attachMockUpload, MOCK_IMAGES } from '../services/mockImages.js'
import { generateCuttingOutline } from '../services/outline.js'
import { buildColouringPdf, buildCuttingPdf, buildPdf, buildWordSearchPdf, COLOURING_BOX } from '../services/pdf.js'
import { generateWordSearch, wordSearchToSvg } from '../services/wordSearch.js'

process.env.OFFLINE_MODE = 'true'
process.env.NODE_ENV = 'development'

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-output', 'mock-sheets')
const WORDS   = ['circle', 'corner', 'edge', 'square', 'tick', 'ring']

const names   = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(MOCK_IMAGES)
const unknown = names.filter((name) => !Object.hasOwn(MOCK_IMAGES, name))
if (unknown.length > 0) {
  console.error(`Unknown test image: ${unknown.join(', ')}\nAvailable: ${Object.keys(MOCK_IMAGES).join(', ')}`)
  process.exit(1)
}

await mkdir(OUT_DIR, { recursive: true })

let failures = 0
for (const name of names) {
  await save(name, 'maze', mazeSheet)
  await save(name, 'word-search', wordSearchSheet)
  await save(name, 'cutting-easy', (spec) => cuttingSheet({ ...spec, difficulty: 'easy' }))
  await save(name, 'cutting-hard', (spec) => cuttingSheet({ ...spec, difficulty: 'hard' }))
  await save(name, 'colouring-easy', (spec) => colouringSheet({ ...spec, difficulty: 'easy' }))
  await save(name, 'colouring-hard', (spec) => colouringSheet({ ...spec, difficulty: 'hard' }))
}

console.log(`\n${OUT_DIR}`)
process.exitCode = failures > 0 ? 1 : 0

async function save(name: string, kind: string, build: (spec: WorksheetSpec) => Promise<Buffer>) {
  const activity = kind.replace(/-(easy|hard)$/, '')
  try {
    const spec = await attachMockUpload(WorksheetSpec.parse({ interest: name, activity, wordSearchWords: WORDS }))
    await writeFile(path.join(OUT_DIR, `${name}-${kind}.pdf`), await build(spec))
    console.log(`ok    ${name} ${kind}`)
  } catch (err) {
    failures++
    console.log(`FAIL  ${name} ${kind}: ${err}`)
  }
}

async function mazeSheet(spec: WorksheetSpec): Promise<Buffer> {
  const { svg, ...labels } = mazeToSvg(generateMaze(spec.difficulty))
  const icon = await fetchOrGenerateIcon(spec.interest, spec.referenceImageDataUrl)
  return buildPdf({ spec, icon, activitySvg: svg, activityLabels: { ...labels, showFinishLabel: true } })
}

async function wordSearchSheet(spec: WorksheetSpec): Promise<Buffer> {
  const wordSearch = generateWordSearch(spec.wordSearchWords ?? [], spec.interest, WORD_SEARCH_DIFFICULTY)
  const icon = await fetchOrGenerateIcon(spec.interest, spec.referenceImageDataUrl)
  return buildWordSearchPdf({ spec, wordSearch, activitySvg: wordSearchToSvg(wordSearch), icon })
}

async function cuttingSheet(spec: WorksheetSpec): Promise<Buffer> {
  const pngBuffer = spec.referenceImageDataUrl
    ? await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
    : await generateCuttingIcon(spec.interest)
  const outline = await generateCuttingOutline(pngBuffer, spec.difficulty)
  return buildCuttingPdf({ spec, pngBuffer, outline })
}

async function colouringSheet(spec: WorksheetSpec): Promise<Buffer> {
  const picture = spec.referenceImageDataUrl
    ? await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
    : await generateColouringPicture(spec.interest, spec.difficulty)
  return buildColouringPdf({ spec, lineArt: await toLineArt(picture, spec.difficulty, COLOURING_BOX) })
}

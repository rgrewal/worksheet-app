import PDFDocument from 'pdfkit'
import SVGtoPDF from 'svg-to-pdfkit'
import sharp from 'sharp'
import path from 'path'
import { fileURLToPath } from 'url'
import type { WorksheetSpec, Icon, WordSearchData } from '@worksheet/shared'
import logger from '../lib/logger.js'
import { getCornerImage } from './cornerImages.js'
import { CUT_LINE, type CuttingOutlineResult } from './outline.js'
import type { LineArt } from './lineArt.js'
import { normaliseUploadedImage } from './uploadedImage.js'

interface GapPosition {
  svgX: number
  svgY: number
}

interface BuildPdfOptions {
  spec: WorksheetSpec
  icon: Icon
  activitySvg: string
  activityLabels?: {
    svgW: number
    svgH: number
    entryGap?: GapPosition
    clearing?: { svgX: number; svgY: number; svgSize: number }
    showFinishLabel?: boolean
  }
}

const PAGE_W = 612
const PAGE_H = 792
const MARGIN = 48
const CONTENT_W = PAGE_W - MARGIN * 2
const ICON_SIZE = 120

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FONT_NUNITO = path.join(__dirname, '..', 'fonts', 'Nunito-Bold.ttf')

// ─── Resolve icon to a buffer before opening the PDF stream ───────────────────
// PDFKit is stream-based; all async work must finish before we touch the doc.

async function resolveIconBuffer(icon: Icon): Promise<Buffer | null> {
  if (icon.url.startsWith('data:image/svg+xml')) {
    logger.debug('pdf: icon is SVG data URL — will render via SVGtoPDF')
    return null
  }
  if (icon.url.startsWith('data:image/')) {
    // Reference photo uploaded by user — decode base64 directly to buffer
    const base64 = icon.url.split(',')[1]
    if (!base64) {
      logger.error({ urlPreview: icon.url.slice(0, 60) }, 'pdf: malformed image data URL')
      return null
    }
    try {
      const { buffer } = await normaliseUploadedImage(Buffer.from(base64, 'base64'), '')
      logger.info({ byteLength: buffer.length }, 'pdf: decoded reference image from data URL')
      return buffer
    } catch (err) {
      logger.error({ err }, 'pdf: could not read the reference image')
      return null
    }
  }
  if (icon.url.startsWith('http://') || icon.url.startsWith('https://')) {
    logger.info({ url: icon.url }, 'pdf: downloading icon buffer')
    const res = await fetch(icon.url)
    if (!res.ok) {
      logger.error({ status: res.status, url: icon.url }, 'pdf: icon download failed')
      return null
    }
    const buf = Buffer.from(await res.arrayBuffer())
    logger.info({ byteLength: buf.length, url: icon.url }, 'pdf: icon buffer downloaded')
    return buf
  }
  logger.warn({ urlPreview: icon.url.slice(0, 60) }, 'pdf: unrecognised icon URL scheme — skipping')
  return null
}

// ─── Main builder ─────────────────────────────────────────────────────────────

export async function buildPdf(opts: BuildPdfOptions): Promise<Buffer> {
  const { spec, icon, activitySvg, activityLabels } = opts

  // Resolve async work before touching PDFKit
  const iconBuffer = await resolveIconBuffer(icon)
  const isSvgIcon  = icon.url.startsWith('data:image/svg+xml')

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 0,
      info: {
        Title: `${spec.interest} ${spec.activity} worksheet`,
        Author: 'WorksheetApp',
      },
    })

    const chunks: Uint8Array[] = []
    doc.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.from(Buffer.concat(chunks))))
    doc.on('error', reject)

    // Register Nunito, fall back to Helvetica if file is missing
    let titleFont = 'Helvetica-Bold'
    try {
      doc.registerFont('Nunito-Bold', FONT_NUNITO)
      titleFont = 'Nunito-Bold'
    } catch {
      // font file not found — Helvetica keeps things running
    }

    let cursor = MARGIN

    // ── Corner illustration — top-right, entirely within the top margin ────
    // Sits from y=4 to y=48 (the margin boundary), so it never crowds content.

    const CORNER_SIZE = 44
    const cornerSvg = getCornerImage(spec.interest)
    SVGtoPDF(doc, cornerSvg, PAGE_W - MARGIN - CORNER_SIZE, 4, {
      width: CORNER_SIZE,
      height: CORNER_SIZE,
    })

    // ── Title ──────────────────────────────────────────────────────────────

    const activityWord = capitalise(spec.activity)
    const title = worksheetTitle(spec.childName, `Adventure ${activityWord}`, spec.interest)

    doc
      .fontSize(22)
      .font(titleFont)
      .fillColor('#111111')
      .text(title, MARGIN, cursor, { width: CONTENT_W, align: 'center' })

    cursor += 32

    // ── Divider ────────────────────────────────────────────────────────────

    doc
      .moveTo(MARGIN, cursor)
      .lineTo(PAGE_W - MARGIN, cursor)
      .lineWidth(1)
      .strokeColor('#cccccc')
      .stroke()

    cursor += 16

    // ── Activity SVG ───────────────────────────────────────────────────────
    // Maze fills the full content width. Gap is sized to balance whitespace
    // above (page-top → maze-top) and below (maze-bottom → page-bottom).
    // With mazeSize = 516: (792 − 516) / 2 = 138; gap = 138 − 96 = 42 pt.

    cursor += 42

    const remainingH = PAGE_H - cursor - MARGIN
    const mazeSize   = Math.min(CONTENT_W, remainingH)
    const mazeX      = MARGIN

    SVGtoPDF(doc, activitySvg, mazeX, cursor, {
      width: mazeSize,
      height: mazeSize,
      preserveAspectRatio: 'xMidYMid meet',
    })

    // ── Labels + icon ──────────────────────────────────────────────────────
    // Recompute the SVG→PDF transform that svg-to-pdfkit applied with 'meet'.

    if (activityLabels) {
      const { svgW, svgH, entryGap, clearing } = activityLabels

      const scale   = Math.min(mazeSize / svgW, mazeSize / svgH)
      const xOffset = (mazeSize - svgW * scale) / 2
      const yOffset = (mazeSize - svgH * scale) / 2

      // ── "Start >" label flush against the entry wall ────────────────────

      if (entryGap) {
        const entryPdfX = mazeX + xOffset + entryGap.svgX * scale
        const entryPdfY = cursor + yOffset + entryGap.svgY * scale

        logger.debug({ x: entryPdfX.toFixed(1), y: entryPdfY.toFixed(1) }, 'pdf: entry gap position')

        const labelSize = 13
        const labelGap  = 4
        const pageEdge  = 4

        doc
          .font(titleFont).fontSize(labelSize).fillColor('#111111')
          .text(
            'Start >',
            pageEdge,
            entryPdfY - labelSize * 0.35,
            { width: entryPdfX - pageEdge - labelGap, align: 'right', lineBreak: false }
          )
      }

      // ── Icon centred in the clearing ─────────────────────────────────────
      // The clearing is an open room; the icon fills ~85% of it with padding
      // on each side so it never touches the surrounding maze walls.

      if (clearing) {
        const clearPdfX    = mazeX + xOffset + clearing.svgX * scale
        const clearPdfY    = cursor + yOffset + clearing.svgY * scale
        const clearPdfSize = clearing.svgSize * scale

        // ── "Finish" label centred at top of clearing (maze only) ──────────
        const finishSize = 13
        if (activityLabels.showFinishLabel) {
          doc
            .font(titleFont).fontSize(finishSize).fillColor('#111111')
            .text(
              'Finish',
              clearPdfX,
              clearPdfY + 4,
              { width: clearPdfSize, align: 'center', lineBreak: false }
            )
        }

        // ── Compute icon position ─────────────────────────────────────────
        const ICON_PAD    = 0.075
        const labelBottom = clearPdfY + 4 + finishSize + 4

        const iconSize = ICON_SIZE
        const iconRendW = iconSize
        const iconRendH = iconSize
        const iconX = clearPdfX + (clearPdfSize - iconSize) / 2
        const iconY = Math.max(clearPdfY + clearPdfSize * ICON_PAD, labelBottom)

        logger.debug({ x: clearPdfX.toFixed(1), y: clearPdfY.toFixed(1), size: clearPdfSize.toFixed(1) }, 'pdf: clearing position')

        if (isSvgIcon) {
          logger.debug({ iconX, iconY, iconRendW, iconRendH }, 'pdf: embedding SVG icon into clearing')
          const svgStr = Buffer.from(icon.url.split(',')[1], 'base64').toString('utf8')
          SVGtoPDF(doc, svgStr, iconX, iconY, { width: iconRendW, height: iconRendH })
          logger.debug('pdf: SVG icon embedded')
        } else if (iconBuffer) {
          logger.debug({ iconX, iconY, iconRendW, iconRendH, byteLength: iconBuffer.length }, 'pdf: embedding raster icon into clearing')
          try {
            // `fit` keeps the picture's shape; width + height would stretch it
            doc.image(iconBuffer, iconX, iconY, { fit: [iconRendW, iconRendH], align: 'center', valign: 'center' })
            logger.debug('pdf: raster icon embedded')
          } catch (err) {
            logger.error({ err }, 'pdf: failed to embed raster icon into clearing')
          }
        } else {
          logger.warn({ isSvgIcon, hasBuffer: !!iconBuffer }, 'pdf: no icon to embed in clearing — icon will be blank')
        }

      }
    }

    // ── Footer ─────────────────────────────────────────────────────────────

    doc
      .fontSize(8)
      .font('Helvetica')
      .fillColor('#aaaaaa')
      .text('worksheetapp.com', MARGIN, PAGE_H - MARGIN + 8, {
        width: CONTENT_W,
        align: 'center',
      })

    doc.end()
  })
}

// ─── Cutting PDF builder ──────────────────────────────────────────────────────

export async function buildCuttingPdf(opts: {
  spec: WorksheetSpec
  pngBuffer: Buffer
  outline: CuttingOutlineResult
}): Promise<Buffer> {
  const { spec, pngBuffer, outline } = opts

  // Pre-compute image dimensions before opening the PDFKit stream
  const { width: imgW = 0, height: imgH = 0 } = await sharp(pngBuffer).metadata()

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 0,
      info: {
        Title: `${spec.interest} cutting worksheet`,
        Author: 'WorksheetApp',
      },
    })

    const chunks: Uint8Array[] = []
    doc.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.from(Buffer.concat(chunks))))
    doc.on('error', reject)

    let titleFont = 'Helvetica-Bold'
    try {
      doc.registerFont('Nunito-Bold', FONT_NUNITO)
      titleFont = 'Nunito-Bold'
    } catch {
      // font file not found — Helvetica keeps things running
    }

    let cursor = MARGIN

    // ── Corner illustration ────────────────────────────────────────────────
    const CORNER_SIZE = 44
    const cornerSvg = getCornerImage(spec.interest)
    SVGtoPDF(doc, cornerSvg, PAGE_W - MARGIN - CORNER_SIZE, 4, {
      width: CORNER_SIZE,
      height: CORNER_SIZE,
    })

    // ── Title ──────────────────────────────────────────────────────────────
    const title = worksheetTitle(spec.childName, 'Cutting', spec.interest)

    doc
      .fontSize(22)
      .font(titleFont)
      .fillColor('#111111')
      .text(title, MARGIN, cursor, { width: CONTENT_W, align: 'center' })

    cursor += 32

    // ── Divider ────────────────────────────────────────────────────────────
    doc
      .moveTo(MARGIN, cursor)
      .lineTo(PAGE_W - MARGIN, cursor)
      .lineWidth(1)
      .strokeColor('#cccccc')
      .stroke()

    cursor += 16

    // ── Picture and cutting line, centred in the remaining space ───────────
    // Sized by the cutting line, which runs outside the picture, so the line can
    // never leave the printable area whatever the picture's size or shape.
    const PAD    = 6
    const boxX   = MARGIN + PAD
    const boxY   = cursor + PAD
    const boxW   = CONTENT_W - PAD * 2
    const boxH   = PAGE_H - MARGIN - boxY - PAD
    const bounds = pathBounds(outline.pathData)
    const s      = Math.min(boxW / bounds.width, boxH / bounds.height)
    const imgX   = boxX + (boxW - bounds.width * s) / 2 - bounds.minX * s
    const imgY   = boxY + (boxH - bounds.height * s) / 2 - bounds.minY * s

    doc.image(pngBuffer, imgX, imgY, { width: imgW * s, height: imgH * s })

    const line    = CUT_LINE[spec.difficulty]
    const scaledD = outline.pathData.replace(PATH_POINT, (_m: string, xs: string, ys: string) => {
      const x = imgX + parseFloat(xs) * s
      const y = imgY + parseFloat(ys) * s
      return `${x.toFixed(2)} ${y.toFixed(2)}`
    })
    doc.save()
    doc.path(scaledD)
      .dash(line.dash, { space: line.gap })
      .lineWidth(line.width)
      .stroke('#333333')
    doc.restore()

    // ── Footer ─────────────────────────────────────────────────────────────
    doc
      .fontSize(8)
      .font('Helvetica')
      .fillColor('#aaaaaa')
      .text('worksheetapp.com', MARGIN, PAGE_H - MARGIN + 8, {
        width: CONTENT_W,
        align: 'center',
      })

    doc.end()
  })
}

// ─── Colouring PDF builder ────────────────────────────────────────────────────

/** Where the drawing goes: everything below the title, inside the margins. */
const COLOURING_TOP = MARGIN + 32 + 16 + 6
export const COLOURING_BOX = {
  width:  CONTENT_W - 12,
  height: PAGE_H - MARGIN - 6 - COLOURING_TOP,
}

export async function buildColouringPdf(opts: { spec: WorksheetSpec; lineArt: LineArt }): Promise<Buffer> {
  const { spec, lineArt } = opts

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 0,
      info: {
        Title: `${spec.interest} colouring page`.trim(),
        Author: 'WorksheetApp',
      },
    })

    const chunks: Uint8Array[] = []
    doc.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.from(Buffer.concat(chunks))))
    doc.on('error', reject)

    let titleFont = 'Helvetica-Bold'
    try {
      doc.registerFont('Nunito-Bold', FONT_NUNITO)
      titleFont = 'Nunito-Bold'
    } catch {
      // font file not found, Helvetica keeps things running
    }

    const CORNER_SIZE = 44
    SVGtoPDF(doc, getCornerImage(spec.interest), PAGE_W - MARGIN - CORNER_SIZE, 4, {
      width: CORNER_SIZE,
      height: CORNER_SIZE,
    })

    doc
      .fontSize(22)
      .font(titleFont)
      .fillColor('#111111')
      .text(worksheetTitle(spec.childName, 'Colouring', spec.interest), MARGIN, MARGIN, {
        width: CONTENT_W,
        align: 'center',
      })

    doc
      .moveTo(MARGIN, MARGIN + 32)
      .lineTo(PAGE_W - MARGIN, MARGIN + 32)
      .lineWidth(1)
      .strokeColor('#cccccc')
      .stroke()

    doc.image(lineArt.png, (PAGE_W - COLOURING_BOX.width) / 2, COLOURING_TOP, {
      fit: [COLOURING_BOX.width, COLOURING_BOX.height],
      align: 'center',
      valign: 'center',
    })

    doc
      .fontSize(8)
      .font('Helvetica')
      .fillColor('#aaaaaa')
      .text('worksheetapp.com', MARGIN, PAGE_H - MARGIN + 8, {
        width: CONTENT_W,
        align: 'center',
      })

    doc.end()
  })
}

export async function buildWordSearchPdf(opts: {
  spec: WorksheetSpec
  wordSearch: WordSearchData
  activitySvg: string
  icon?: Icon
}): Promise<Buffer> {
  const { spec, wordSearch, activitySvg, icon } = opts

  // Resolve async work before opening the PDFKit stream
  const pngBuffer = icon ? await resolveIconBuffer(icon) : null
  const isSvgIcon = icon?.url.startsWith('data:image/svg+xml') ?? false

  // Pre-compute image dimensions before opening the PDFKit stream
  let imgW = 0
  let imgH = 0
  if (pngBuffer) {
    try {
      const meta = await sharp(pngBuffer).metadata()
      imgW = meta.width ?? 0
      imgH = meta.height ?? 0
    } catch (err) {
      logger.warn({ err }, 'buildWordSearchPdf: could not read image dimensions')
    }
  }

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 0,
      info: {
        Title: `${spec.interest} word search worksheet`,
        Author: 'WorksheetApp',
      },
    })

    const chunks: Uint8Array[] = []
    doc.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.from(Buffer.concat(chunks))))
    doc.on('error', reject)

    let titleFont = 'Helvetica-Bold'
    try {
      doc.registerFont('Nunito-Bold', FONT_NUNITO)
      titleFont = 'Nunito-Bold'
    } catch {
      // font file not found, Helvetica keeps things running
    }

    let cursor = MARGIN

    const CORNER_SIZE = 44
    const cornerSvg = getCornerImage(spec.interest)
    SVGtoPDF(doc, cornerSvg, PAGE_W - MARGIN - CORNER_SIZE, 4, {
      width: CORNER_SIZE,
      height: CORNER_SIZE,
    })

    const title = worksheetTitle(spec.childName, 'Word Search', spec.interest)

    doc
      .fontSize(22)
      .font(titleFont)
      .fillColor('#111111')
      .text(title, MARGIN, cursor, { width: CONTENT_W, align: 'center' })

    cursor += 32

    doc
      .fontSize(10)
      .font('Helvetica')
      .fillColor('#666666')
      .text(`Find ${wordSearch.words.length} hidden words in the ${wordSearch.theme || 'personalized'} puzzle.`, MARGIN, cursor, {
        width: CONTENT_W,
        align: 'center',
      })

    cursor += 24

    doc
      .moveTo(MARGIN, cursor)
      .lineTo(PAGE_W - MARGIN, cursor)
      .lineWidth(1)
      .strokeColor('#cccccc')
      .stroke()

    cursor += 18

    const remainingH = PAGE_H - cursor - MARGIN - 12

    // ── Two-column layout when an image is available ───────────────────────
    const IMG_COL_W = 150
    const COL_GAP   = 16
    const hasImage  = isSvgIcon || pngBuffer !== null
    const puzzleW   = hasImage ? CONTENT_W - IMG_COL_W - COL_GAP : CONTENT_W

    SVGtoPDF(doc, activitySvg, MARGIN, cursor, {
      width: puzzleW,
      height: remainingH,
      preserveAspectRatio: 'xMidYMin meet',
    })

    if (icon) {
      const colX = MARGIN + puzzleW + COL_GAP
      if (isSvgIcon) {
        const svgStr = Buffer.from(icon.url.split(',')[1], 'base64').toString('utf8')
        SVGtoPDF(doc, svgStr, colX, cursor, { width: IMG_COL_W, height: remainingH, preserveAspectRatio: 'xMidYMid meet' })
      } else if (pngBuffer && imgW > 0 && imgH > 0) {
        const s     = Math.min(IMG_COL_W / imgW, remainingH / imgH)
        const rendW = imgW * s
        const rendH = imgH * s
        const imgX  = colX + (IMG_COL_W - rendW) / 2
        const imgY  = cursor + (remainingH - rendH) / 2
        doc.image(pngBuffer, imgX, imgY, { width: rendW, height: rendH })
      }
    }

    doc
      .fontSize(8)
      .font('Helvetica')
      .fillColor('#aaaaaa')
      .text('worksheetapp.com', MARGIN, PAGE_H - MARGIN + 8, {
        width: CONTENT_W,
        align: 'center',
      })

    doc.end()
  })
}

/** One "x y" pair in outline path data. */
const PATH_POINT = /([-\d.]+)\s+([-\d.]+)/g

function pathBounds(pathData: string): { minX: number; minY: number; width: number; height: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [, xs, ys] of pathData.matchAll(PATH_POINT)) {
    const x = parseFloat(xs)
    const y = parseFloat(ys)
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, width: maxX - minX, height: maxY - minY }
}

function capitalise(s: string): string {
  return s
    .split(/([\s-]+)/)
    .map(part => /^[a-z]/i.test(part) ? part.charAt(0).toUpperCase() + part.slice(1) : part)
    .join('')
}

/** Builds the worksheet title. Omits the interest suffix when the string is blank. */
function worksheetTitle(childName: string | undefined, activityLabel: string, interest: string): string {
  const prefix = childName ? `${capitalise(childName)}'s ` : ''
  const suffix = interest.trim() ? `: ${capitalise(interest)}` : ''
  return `${prefix}${activityLabel}${suffix}`
}

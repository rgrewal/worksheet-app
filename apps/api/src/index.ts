import './lib/lowMemory.js'
import 'dotenv/config'
import { execSync } from 'child_process'
import sharp from 'sharp'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { zValidator } from '@hono/zod-validator'
import { WorksheetSpec, WORD_SEARCH_DIFFICULTY } from '@worksheet/shared'
import { generateMaze, mazeToSvg } from './services/maze.js'
import { fetchOrGenerateIcon, type IconGenerationOptions } from './services/icons.js'
import { buildPdf, buildColouringPdf, buildCuttingPdf, buildWordSearchPdf, COLOURING_BOX } from './services/pdf.js'
import { generateColouringPicture } from './services/colouringPicture.js'
import { toLineArt } from './services/lineArt.js'
import { generateCuttingIcon } from './services/cuttingIcon.js'
import { generateCuttingOutline } from './services/outline.js'
import { prepareReferenceImageFromDataUrl } from './services/backgroundRemoval.js'
import { generateWordSearch, wordSearchToSvg } from './services/wordSearch.js'
import { attachMockUpload, listMockImages } from './services/mockImages.js'
import { isOffline, logOfflineStatus } from './lib/offline.js'
import { oneAtATime } from './lib/oneAtATime.js'
import logger from './lib/logger.js'

const gitHash = readGitHash()

// The server has 512 MB (see lib/lowMemory.ts). By default sharp keeps a cache of pictures
// and uses every processor it can see, and each of those takes more.
sharp.cache(false)
sharp.concurrency(1)
const drawLineArt = oneAtATime(toLineArt)

const app = new Hono()

// ─── Request logging middleware ───────────────────────────────────────────────
app.use('*', async (c, next) => {
  const start = Date.now()
  await next()
  logger.info({
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    ms: Date.now() - start,
  }, `${c.req.method} ${c.req.path}`)
})

app.use('*', cors({
  origin: (origin) => {
    const allowed = process.env.FRONTEND_URL ?? 'http://localhost:5173'
    // In development, also allow 127.0.0.1 variants and any localhost port
    if (process.env.NODE_ENV !== 'production') {
      if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return origin ?? allowed
      }
    }
    return origin === allowed ? origin : null
  },
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type'],
}))

app.get('/health', (c) => c.json({
  status: 'ok',
  git: gitHash,
  // The form's dev build reads this to offer the test images
  ...(isOffline() ? { offline: true, mockImages: listMockImages() } : {}),
}))

app.post(
  '/generate',
  zValidator('json', WorksheetSpec),
  async (c) => {
    const submitted = c.req.valid('json')
    const spec = isOffline() ? await attachMockUpload(submitted) : submitted

    logger.info({ activity: spec.activity, difficulty: spec.difficulty, interest: spec.interest, hasRef: !!spec.referenceImageDataUrl }, 'route /generate entered')

    try {
      let activitySvg: string
      let activityLabels: Parameters<typeof buildPdf>[0]['activityLabels']
      let iconOptions: IconGenerationOptions | undefined

      if (spec.activity === 'cutting') {
        let pngBuffer: Buffer

        if (spec.referenceImageDataUrl) {
          logger.info('cutting: preparing reference image')
          pngBuffer = await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
          logger.info({ byteLength: pngBuffer.length }, 'cutting: reference image ready')
        } else {
          logger.info('cutting: generating icon via Ideogram')
          pngBuffer = await generateCuttingIcon(spec.interest)
          logger.info({ byteLength: pngBuffer.length }, 'cutting: icon ready')
        }

        logger.info('cutting: tracing outline')
        const outline = await generateCuttingOutline(pngBuffer, spec.difficulty)
        logger.info({ contours: outline.pathData.length }, 'cutting: outline ready')

        logger.info('cutting: rendering PDF')
        const pdfBytes = await buildCuttingPdf({ spec, pngBuffer, outline })
        logger.info({ bytes: pdfBytes.length }, 'cutting: PDF complete')

        return c.newResponse(new Uint8Array(pdfBytes), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${pdfSlug(spec)}-cutting.pdf"`,
          'Cache-Control': 'public, max-age=3600',
        })
      }

      if (spec.activity === 'colouring') {
        logger.info({ hasRef: !!spec.referenceImageDataUrl }, 'colouring: getting picture')
        const picture = spec.referenceImageDataUrl
          ? await prepareReferenceImageFromDataUrl(spec.referenceImageDataUrl)
          : await generateColouringPicture(spec.interest, spec.difficulty)

        logger.info({ byteLength: picture.length }, 'colouring: drawing lines')
        const lineArt = await drawLineArt(picture, spec.difficulty, COLOURING_BOX)

        logger.info({ shapes: lineArt.shapes }, 'colouring: rendering PDF')
        const pdfBytes = await buildColouringPdf({ spec, lineArt })
        logger.info({ bytes: pdfBytes.length }, 'colouring: PDF complete')

        return c.newResponse(new Uint8Array(pdfBytes), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${pdfSlug(spec)}-colouring.pdf"`,
          'Cache-Control': 'public, max-age=3600',
        })
      }

      if (spec.activity === 'word-search') {
        logger.info({ words: spec.wordSearchWords?.length ?? 0 }, 'word-search: generating puzzle')
        const wordSearch = generateWordSearch(spec.wordSearchWords ?? [], spec.interest, WORD_SEARCH_DIFFICULTY)
        const activitySvg = wordSearchToSvg(wordSearch)

        logger.info('word-search: resolving icon')
        const icon = await fetchOrGenerateIcon(spec.interest, spec.referenceImageDataUrl)
        logger.info({ iconCached: icon.cached, iconUrl: icon.url.slice(0, 80) }, 'word-search: icon resolved')

        logger.info({ cols: wordSearch.cols, rows: wordSearch.rows, words: wordSearch.words.length }, 'word-search: rendering PDF')
        const pdfBytes = await buildWordSearchPdf({ spec, wordSearch, activitySvg, icon })
        logger.info({ bytes: pdfBytes.length }, 'word-search: PDF complete')

        return c.newResponse(new Uint8Array(pdfBytes), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${pdfSlug(spec)}-word-search.pdf"`,
          'Cache-Control': 'public, max-age=3600',
        })
      }

      switch (spec.activity) {
        case 'maze': {
          const maze = generateMaze(spec.difficulty)
          const result = mazeToSvg(maze)
          activitySvg = result.svg
          activityLabels = {
            svgW: result.svgW,
            svgH: result.svgH,
            entryGap: result.entryGap,
            clearing: result.clearing,
            showFinishLabel: true,
          }
          logger.debug({ svgW: result.svgW, svgH: result.svgH }, 'maze generated')
          break
        }
        default:
          return c.json({ error: `Activity "${spec.activity}" not yet implemented` }, 501)
      }

      const icon = await fetchOrGenerateIcon(
        spec.interest,
        spec.referenceImageDataUrl,
        iconOptions,
      )
      logger.info({ iconCached: icon.cached, iconUrl: icon.url.slice(0, 80) }, 'icon resolved')

      logger.info('PDF render start')
      const pdfBytes = await buildPdf({ spec, icon, activitySvg, activityLabels })
      logger.info({ bytes: pdfBytes.length }, 'PDF render complete')

      return c.newResponse(new Uint8Array(pdfBytes), 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${pdfSlug(spec)}-${spec.activity}.pdf"`,
        'Cache-Control': 'public, max-age=3600',
      })
    } catch (err) {
      logger.error({ err }, '/generate failed')
      return c.json({ error: 'Failed to generate worksheet', details: String(err) }, 500)
    }
  }
)

/** Returns a safe filename slug: interest if present, child name if not, fallback 'worksheet'. */
function pdfSlug(spec: { interest: string; childName?: string }): string {
  const base = spec.interest.trim() || spec.childName?.trim() || 'worksheet'
  return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Short commit hash for /health, or 'unknown' when not running from a git checkout. */
function readGitHash(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'unknown'
  }
}

export default app

const { serve } = await import('@hono/node-server')
const port = Number(process.env.PORT ?? 3001)
serve({ fetch: app.fetch, port }, () => {
  logger.info(`API running on port ${port}`)
  logOfflineStatus()
})

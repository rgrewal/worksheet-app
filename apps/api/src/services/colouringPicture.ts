import type { DifficultyLevel } from '@worksheet/shared'
import logger from '../lib/logger.js'
import { isOffline } from '../lib/offline.js'
import { mockGeneratedPng } from './mockImages.js'

const DETAIL: Record<DifficultyLevel, string> = {
  easy:   'very simple, a few large shapes, bold thick outlines, colouring book for a young child',
  medium: 'some detail, medium-sized shapes, bold outlines, colouring book for a child',
  hard:   'plenty of detail and pattern, small shapes, fine outlines, colouring book for an older child',
}

/** Draws the interest as a black and white colouring page. lineArt.ts cleans it up afterwards. */
export async function generateColouringPicture(interest: string, difficulty: DifficultyLevel): Promise<Buffer> {
  if (isOffline()) {
    logger.info({ interest }, 'colouringPicture: offline mode, using a test image')
    return mockGeneratedPng(interest)
  }

  const apiKey = process.env.FAL_API_KEY
  if (!apiKey) throw new Error('FAL_API_KEY is not set (or set OFFLINE_MODE=true to use test images)')

  const res = await fetch('https://fal.run/fal-ai/ideogram/v3', {
    method: 'POST',
    headers: {
      'Authorization': `Key ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prompt:
        `Colouring page of a single ${interest}, black outlines on a pure white background, ` +
        `${DETAIL[difficulty]}, clean even lines, closed shapes, nothing filled in, ` +
        `whole subject visible, centred, nothing else in the picture`,
      negative_prompt:
        'colour, grey, shading, hatching, solid black areas, shadows, background, scenery, ' +
        'text, letters, border, frame, cropped, multiple subjects',
      expand_prompt: false,   // the rewriter tends to add colour and scenery
      rendering_speed: 'BALANCED',
    }),
  })
  if (!res.ok) throw new Error(`Ideogram ${res.status}: ${await res.text()}`)

  const { images } = await res.json() as { images: { url: string }[] }
  const picture = await fetch(images[0].url)
  if (!picture.ok) throw new Error(`colouringPicture: image fetch failed ${picture.status}`)
  return Buffer.from(await picture.arrayBuffer())
}

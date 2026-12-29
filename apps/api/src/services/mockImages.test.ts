import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import sharp from 'sharp'
import { WorksheetSpec } from '@worksheet/shared'

const { mockFalUpload, mockFalSubscribe } = vi.hoisted(() => ({
  mockFalUpload:    vi.fn(),
  mockFalSubscribe: vi.fn(),
}))

vi.mock('@fal-ai/client', () => ({
  fal: { config: vi.fn(), storage: { upload: mockFalUpload }, subscribe: mockFalSubscribe },
}))

import { isOffline } from '../lib/offline.js'
import { prepareReferenceImageFromDataUrl } from './backgroundRemoval.js'
import { generateCuttingIcon } from './cuttingIcon.js'
import { clearCacheForTesting, fetchOrGenerateIcon } from './icons.js'
import { attachMockUpload, DEFAULT_MOCK, MOCK_IMAGES, mockNameFor } from './mockImages.js'

const spec = (interest: string, extra: object = {}) =>
  WorksheetSpec.parse({ interest, activity: 'cutting', ...extra })

const bytesOf = (dataUrl: string) => Buffer.from(dataUrl.split(',')[1], 'base64')

beforeEach(() => {
  vi.stubEnv('OFFLINE_MODE', 'true')
  vi.stubEnv('NODE_ENV', 'development')
  // A real-looking key: offline mode has to win over it
  vi.stubEnv('FAL_API_KEY', 'a-real-key')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline mode used the network')))
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  clearCacheForTesting()
})

describe('isOffline', () => {
  it('is on only when OFFLINE_MODE is exactly "true"', () => {
    expect(isOffline()).toBe(true)
    vi.stubEnv('OFFLINE_MODE', 'false')
    expect(isOffline()).toBe(false)
    vi.stubEnv('OFFLINE_MODE', '')
    expect(isOffline()).toBe(false)
  })

  it('is ignored in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(isOffline()).toBe(false)
  })
})

describe('offline mode never calls fal.ai', () => {
  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled()
    expect(mockFalUpload).not.toHaveBeenCalled()
    expect(mockFalSubscribe).not.toHaveBeenCalled()
  })

  it('maze and word search picture', async () => {
    const icon = await fetchOrGenerateIcon('fire truck')
    expect(icon.url).toMatch(/^data:image\/png;base64,/)
  })

  it('cutting picture from a typed interest', async () => {
    const meta = await sharp(await generateCuttingIcon('fire truck')).metadata()
    expect(meta).toMatchObject({ format: 'png', hasAlpha: true })
  })

  it('cutting picture from an uploaded photo with a background', async () => {
    const { referenceImageDataUrl } = await attachMockUpload(spec('photo-landscape'))
    const meta = await sharp(await prepareReferenceImageFromDataUrl(referenceImageDataUrl!)).metadata()
    expect(meta).toMatchObject({ format: 'png', hasAlpha: true })
  })
})

describe('offline pictures do not leak into normal mode', () => {
  it('does not cache a test image as the picture for an interest', async () => {
    await fetchOrGenerateIcon('fire truck')
    vi.stubEnv('OFFLINE_MODE', '')
    vi.stubEnv('FAL_API_KEY', '')
    const icon = await fetchOrGenerateIcon('fire truck')
    expect(icon.cached).toBe(false)
    expect(icon.url).toMatch(/^data:image\/svg\+xml/)
  })
})

describe('choosing a test image', () => {
  it('matches names loosely and falls back to the default', () => {
    expect(mockNameFor('  Photo Sideways ')).toBe('photo-sideways')
    expect(mockNameFor('dinosaurs')).toBe(DEFAULT_MOCK)
    expect(mockNameFor('')).toBe(DEFAULT_MOCK)
    expect(mockNameFor('constructor')).toBe(DEFAULT_MOCK)
  })

  it('attaches only the upload images, and never replaces a real upload', async () => {
    const own = 'data:image/png;base64,AAAA'
    expect((await attachMockUpload(spec('tall'))).referenceImageDataUrl).toBeUndefined()
    expect((await attachMockUpload(spec('photo-webp'))).referenceImageDataUrl).toMatch(/^data:image\/webp;/)
    expect((await attachMockUpload(spec('photo-webp', { referenceImageDataUrl: own }))).referenceImageDataUrl).toBe(own)
  })
})

describe('test images', () => {
  it.each(Object.entries(MOCK_IMAGES))('%s is what it says it is', async (_name, mock) => {
    const meta = await sharp(await mock.render()).metadata()
    expect(`image/${meta.format}`).toBe(mock.mimeType)
    // Generated pictures come back from fal.ai with transparency; photos do not have any
    expect(meta.hasAlpha).toBe(mock.source === 'generated')
  })

  it('photo-sideways holds landscape pixels tagged to be turned upright', async () => {
    const { referenceImageDataUrl } = await attachMockUpload(spec('photo-sideways'))
    const meta = await sharp(bytesOf(referenceImageDataUrl!)).metadata()
    expect(meta).toMatchObject({ width: 1600, height: 1200, orientation: 6 })
  })
})

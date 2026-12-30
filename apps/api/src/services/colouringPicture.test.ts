import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateColouringPicture } from './colouringPicture.js'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('generateColouringPicture', () => {
  it('never uses the network in offline mode, even with a key', async () => {
    vi.stubEnv('OFFLINE_MODE', 'true')
    vi.stubEnv('FAL_API_KEY', 'a-real-key')
    vi.stubGlobal('fetch', vi.fn())
    expect((await generateColouringPicture('fire truck', 'easy')).length).toBeGreaterThan(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks for a black and white drawing, with the prompt rewriter off', async () => {
    vi.stubEnv('OFFLINE_MODE', '')
    vi.stubEnv('FAL_API_KEY', 'key')
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ images: [{ url: 'https://fal.ai/x.png' }] }) })
      .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })
    vi.stubGlobal('fetch', fetchMock)

    expect([...await generateColouringPicture('fire truck', 'hard')]).toEqual([1, 2, 3])
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.prompt).toContain('fire truck')
    expect(body.prompt).toContain('plenty of detail')
    expect(body.expand_prompt).toBe(false)
  })

  it('reports a missing key and a failed request', async () => {
    vi.stubEnv('OFFLINE_MODE', '')
    vi.stubEnv('FAL_API_KEY', '')
    await expect(generateColouringPicture('x', 'easy')).rejects.toThrow(/FAL_API_KEY/)
    vi.stubEnv('FAL_API_KEY', 'key')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 402, text: async () => 'no credit' }))
    await expect(generateColouringPicture('x', 'easy')).rejects.toThrow(/402/)
  })
})

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OfflineBanner from './OfflineBanner'

function stubHealth(health: object) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => health }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OfflineBanner', () => {
  it('shows nothing when the API is not in offline mode', async () => {
    stubHealth({ status: 'ok' })
    const { container } = render(<OfflineBanner apiUrl="http://api" onPick={() => {}} />)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('http://api/health'))
    expect(container).toBeEmptyDOMElement()
  })

  it('reports the chosen test image by name', async () => {
    stubHealth({ status: 'ok', offline: true, mockImages: [{ name: 'tall', description: 'Tall one' }] })
    const onPick = vi.fn()
    render(<OfflineBanner apiUrl="http://api" onPick={onPick} />)
    await userEvent.selectOptions(await screen.findByLabelText(/test image/i), 'tall')
    expect(onPick).toHaveBeenCalledWith('tall')
  })
})

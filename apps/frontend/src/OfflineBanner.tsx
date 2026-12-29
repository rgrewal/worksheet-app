import { useEffect, useState } from 'react'

interface MockImage {
  name: string
  description: string
}

interface Props {
  apiUrl: string
  /** Called with the test image's name, which goes in the interest field. */
  onPick: (name: string) => void
}

/** Developer aid: when the API is in offline mode, says so and offers its test images. */
export default function OfflineBanner({ apiUrl, onPick }: Props) {
  const [mockImages, setMockImages] = useState<MockImage[] | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`${apiUrl}/health`)
      .then(res => res.json())
      .then(health => {
        if (!cancelled && health.offline) setMockImages(health.mockImages ?? [])
      })
      .catch(() => { /* API not up yet: submitting the form reports that */ })
    return () => { cancelled = true }
  }, [apiUrl])

  if (!mockImages) return null

  return (
    <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
      <p className="text-sm text-amber-900">
        <strong>Offline mode.</strong> Sheets use test images and nothing is sent to fal.ai.
      </p>
      <label className="mt-3 block text-sm text-amber-900">
        Test image
        <select
          defaultValue=""
          onChange={e => onPick(e.target.value)}
          className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-gray-900"
        >
          <option value="" disabled>Choose one…</option>
          {mockImages.map(({ name, description }) => (
            <option key={name} value={name}>{name}: {description}</option>
          ))}
        </select>
      </label>
    </div>
  )
}

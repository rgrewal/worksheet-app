import { describe, it, expect } from 'vitest'
import { oneAtATime } from './oneAtATime.js'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('oneAtATime', () => {
  it('finishes each call before starting the next', async () => {
    const log: string[] = []
    const work = oneAtATime(async (name: string, ms: number) => {
      log.push(`${name} starts`)
      await wait(ms)
      log.push(`${name} ends`)
      return name
    })
    expect(await Promise.all([work('a', 20), work('b', 1)])).toEqual(['a', 'b'])
    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends'])
  })

  it('carries on after a call fails', async () => {
    const work = oneAtATime(async (ok: boolean) => {
      if (!ok) throw new Error('no')
      return 'fine'
    })
    const failed = work(false)
    const next = work(true)
    await expect(failed).rejects.toThrow('no')
    expect(await next).toBe('fine')
  })
})

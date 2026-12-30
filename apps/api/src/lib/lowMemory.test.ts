import { describe, it, expect, vi } from 'vitest'
import { ALLOCATOR_SETTINGS, restartWithLowMemory } from './lowMemory.js'

const production = { NODE_ENV: 'production', PORT: '10000' }

describe('restartWithLowMemory', () => {
  it('restarts the same command with the settings added', () => {
    const execve = vi.fn()
    restartWithLowMemory(production, 'linux', execve as never)
    expect(execve).toHaveBeenCalledOnce()
    const [file, args, env] = execve.mock.calls[0]
    expect(file).toBe(process.execPath)
    expect(args[0]).toBe(process.execPath)
    expect(args.slice(-process.argv.slice(1).length)).toEqual(process.argv.slice(1))
    expect(env).toEqual({ ...production, ...ALLOCATOR_SETTINGS })
  })

  it.each([
    ['it has already restarted', { ...production, ...ALLOCATOR_SETTINGS }, 'linux'],
    ['in development', { NODE_ENV: 'development' }, 'linux'],
    ['on another system', production, 'darwin'],
  ])('does nothing when %s', (_, env, platform) => {
    const execve = vi.fn()
    restartWithLowMemory(env, platform, execve as never)
    expect(execve).not.toHaveBeenCalled()
  })
})

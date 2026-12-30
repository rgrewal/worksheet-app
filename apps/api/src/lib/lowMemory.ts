import logger from './logger.js'

// Must be the first import in index.ts, so nothing else has loaded yet.
//
// Linux's memory allocator holds on to big blocks after they are freed, and picture work
// frees hundreds of MB. Three colouring pages at once peaked at 483 MB on a 512 MB server
// without these settings, and 366 MB with them. They are only read when a process starts,
// so the server restarts itself once with them on.

export const ALLOCATOR_SETTINGS = {
  MALLOC_MMAP_THRESHOLD_: '131072',
  MALLOC_TRIM_THRESHOLD_: '131072',
}

type Execve = (file: string, args: string[], env: NodeJS.ProcessEnv) => never

export function restartWithLowMemory(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  execve: Execve | undefined = (process as { execve?: Execve }).execve?.bind(process),
): void {
  if (env.NODE_ENV !== 'production' || platform !== 'linux' || env.MALLOC_MMAP_THRESHOLD_) return
  if (!execve) {   // before Node 22.15
    const settings = Object.entries(ALLOCATOR_SETTINGS).map(([name, value]) => `${name}=${value}`).join(' and ')
    logger.warn(`This version of Node can't restart itself. Set ${settings} on the server, or it can run out of memory`)
    return
  }
  // Replaces this process rather than starting a second one, so it costs no memory
  execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], { ...env, ...ALLOCATOR_SETTINGS })
}

restartWithLowMemory()

import logger from './logger.js'

/**
 * Offline mode: worksheets are built from the test images in
 * services/mockImages.ts and nothing calls fal.ai, even when FAL_API_KEY is set.
 *
 * Ignored in production, so a stray variable there can't put a test image on a
 * sheet that gets handed to a child.
 */
export function isOffline(): boolean {
  return process.env.OFFLINE_MODE === 'true' && process.env.NODE_ENV !== 'production'
}

/** Logs which mode the API started in. Call once at startup. */
export function logOfflineStatus(): void {
  if (isOffline()) {
    logger.warn('OFFLINE_MODE is on: using test images, fal.ai will not be called')
  } else if (process.env.OFFLINE_MODE === 'true') {
    logger.error('OFFLINE_MODE is ignored because NODE_ENV is production')
  }
}

import type { Directive } from 'vue'
import { isAndroidApp } from './android/detect'

/**
 * Let go of a media element's decoder and buffers now. A <video> taken out of
 * the page keeps both until it is garbage-collected, which on a phone can be
 * long enough for a few of them to get the WebView's renderer killed for
 * memory. Taking the src away and calling load() frees them at once.
 */
export function releaseMedia(el: HTMLMediaElement) {
  try {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
  catch {}
}

/** Time a paused decoder gets to hand back its last frames before it goes. */
const SETTLE_MS = 250
/** Longest wait for a seek that is still under way. */
const SEEK_WAIT_MS = 1500

let freeing: Promise<void> = Promise.resolve()

function seekLanded(el: HTMLMediaElement): Promise<void> {
  if (!el.seeking)
    return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, SEEK_WAIT_MS)
    el.addEventListener('seeked', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

/**
 * Free a decoder of our own (a hidden <video> for thumbnails, scrub previews
 * or a share card), then run `after` (revoke its URL, say).
 *
 * In the Android app it waits first: the WebView can crash natively, in its
 * GPU thread (AImageReader_delete), when a decoder is shut down while a frame
 * is still being handed over, mid-seek or just after a drawImage. So a seek
 * under way lands, the decoder sits paused for a moment, and decoders go one
 * at a time. Elsewhere it frees at once.
 */
export function freeDecoder(el: HTMLMediaElement, after?: () => void): void {
  if (!isAndroidApp) {
    releaseMedia(el)
    after?.()
    return
  }
  try {
    el.pause()
  }
  catch {}
  freeing = freeing.then(async () => {
    await seekLanded(el)
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS))
    releaseMedia(el)
    try {
      after?.()
    }
    catch {}
  })
}

/**
 * `v-release-media` on a <video> or <audio>: released once it leaves the page.
 * Only in the Android app; elsewhere the browser's own clean-up is fine and
 * a leave transition keeps showing the last frame.
 */
export const vReleaseMedia: Directive<HTMLMediaElement> = {
  unmounted: (el) => {
    if (isAndroidApp)
      freeDecoder(el)
  },
}

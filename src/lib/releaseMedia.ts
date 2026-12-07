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

/**
 * Hidden decoders alive at once in the Android app, counting the ones still
 * being let go. Letting one go takes a quarter second or more, one at a time,
 * so without a cap the makers ran ahead: reading the lengths of a big library
 * left hundreds waiting to be freed (a crash report listed ~200 ImageReaders)
 * until the GPU driver crashed the app.
 */
const MAX_HIDDEN = 2
/** A slot is handed on anyway after this long, so one never freed can't stall the rest. */
const SLOT_WAIT_MS = 15_000

let live = 0
const waiting: (() => void)[] = []
/** Elements made by hiddenVideo() that still hold a slot. */
const held = new WeakSet<HTMLMediaElement>()

function takeSlot(): Promise<void> {
  if (live < MAX_HIDDEN) {
    live++
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const give = () => {
      clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(() => {
      const i = waiting.indexOf(give)
      if (i >= 0) {
        waiting.splice(i, 1)
        live++
        resolve()
      }
    }, SLOT_WAIT_MS)
    waiting.push(give)
  })
}

function giveSlot() {
  const next = waiting.shift()
  if (next)
    next() // the slot passes straight on
  else
    live = Math.max(0, live - 1)
}

/**
 * A new <video> for frames or metadata that never goes on the page
 * (thumbnails, lengths, scrub previews, share cards). Hand it to
 * freeDecoder() when done. In the Android app it waits until fewer than
 * MAX_HIDDEN such decoders are alive, the ones being freed included.
 */
export async function hiddenVideo(): Promise<HTMLVideoElement> {
  if (!isAndroidApp)
    return document.createElement('video')
  await takeSlot()
  const v = document.createElement('video')
  held.add(v)
  return v
}

/** For tests: how many hidden decoders hold a slot, and how many wait for one. */
export function hiddenDecoderState() {
  return { live, waiting: waiting.length }
}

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
    if (held.has(el)) {
      held.delete(el)
      giveSlot()
    }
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

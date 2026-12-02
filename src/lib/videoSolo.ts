import { shallowRef } from 'vue'

/**
 * The video is on its own: fullscreen, or in the pop-out window (VideoPlayer
 * sets it). Then nothing else in the main window repaints every frame.
 *
 * On some Windows PCs (reported on an RTX 5090 decoding through D3D11, in
 * Electron 44) a hardware-decoded video stops presenting frames, and the whole
 * pipeline stalls, sound too, while other content repaints every frame at the
 * same time: a canvas hidden under the fullscreen video, or the main window
 * while the pop-out's bar draws. It's a Chromium or driver bug, reproduced
 * with a bare video in Electron, and no switch fixed it short of turning
 * hardware decoding off, which loses HEVC. So the main window holds still
 * instead: playhead bars move on `timeupdate` (useSmoothPlayhead), panels'
 * live pictures draw a few times a second (requestPaint below), and CSS
 * animations outside the player pause (main.css, `html.ph-video-solo`).
 *
 * Anything new that repaints every frame in the main window must do the same,
 * or the stall comes back on those machines.
 */
export const videoSolo = shallowRef(false)

export function setVideoSolo(on: boolean) {
  if (videoSolo.value === on)
    return
  videoSolo.value = on
  document.documentElement.classList.toggle('ph-video-solo', on)
}

/** How often a main-window panel repaints while the video is on its own. */
export const SOLO_PAINT_MS = 250

/**
 * requestAnimationFrame for a picture in the main window that isn't shown
 * with the video (a panel's live trace or marker): while the video is on its
 * own, the next paint comes after SOLO_PAINT_MS instead. The id is negative
 * then; pass it to cancelPaint either way.
 */
export function requestPaint(cb: (now: number) => void): number {
  if (!videoSolo.value)
    return requestAnimationFrame(cb)
  return -window.setTimeout(() => cb(performance.now()), SOLO_PAINT_MS)
}

export function cancelPaint(id: number) {
  if (id < 0)
    window.clearTimeout(-id)
  else
    cancelAnimationFrame(id)
}

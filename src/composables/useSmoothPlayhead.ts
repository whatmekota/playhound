import { onScopeDispose, watch } from 'vue'
import { cancelFrame, requestFrame } from '~/lib/frames'
import { videoSolo } from '~/lib/videoSolo'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * Calls `draw(t)` once per animation frame while the video plays, with the
 * playback position extrapolated between `timeupdate` events.
 *
 * The media element only reports its time about four times a second, so a
 * progress bar bound to the store steps visibly. Re-rendering a component at
 * 60 Hz to smooth it would be worse, so callers write straight to the DOM (a
 * CSS variable, a canvas) from `draw` instead.
 *
 * While paused it calls `draw` only when the time actually changes, and so
 * it does while the video is on its own (fullscreen or popped out) unless
 * `withVideo`: the bars shown with the video (its own bar and progress line)
 * keep moving smoothly, and everything else in the main window holds still
 * between `timeupdate`s (see lib/videoSolo).
 */
export function useSmoothPlayhead(draw: (t: number) => void, withVideo = false) {
  const player = usePlayerStore()

  let base = player.currentTime
  let baseAt = performance.now()
  let raf = 0
  /** Drawn on `timeupdate` alone: paused, or out of sight behind the video. */
  const held = () => !player.isPlaying || (!withVideo && videoSolo.value)

  function now() {
    if (!player.isPlaying)
      return base
    // Never run more than half a second ahead of the last real report, so a
    // stall (buffering, a dropped event) cannot carry the bar off on its own.
    const ahead = Math.min(0.5, (performance.now() - baseAt) / 1000) * player.playbackSpeed
    const end = player.videoDuration > 0 ? player.videoDuration : Number.POSITIVE_INFINITY
    return Math.min(end, base + ahead)
  }

  function frame() {
    draw(now())
    raf = requestFrame(frame)
  }

  function sync() {
    cancelFrame(raf)
    raf = 0
    if (held())
      draw(base)
    else
      raf = requestFrame(frame)
  }

  watch(() => player.currentTime, (t) => {
    base = t
    baseAt = performance.now()
    if (held())
      draw(t)
  })
  if (!withVideo)
    watch(videoSolo, sync)
  watch(() => [player.isPlaying, player.videoDuration], () => {
    baseAt = performance.now()
    sync()
  })

  sync()
  onScopeDispose(() => cancelFrame(raf))

  /** Redraw now, e.g. after the element it draws into was resized. */
  return { redraw: () => draw(now()) }
}

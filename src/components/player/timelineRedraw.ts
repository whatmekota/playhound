/**
 * When the timeline's canvas has to be painted again.
 *
 * While a video plays the timeline is asked to draw every animation frame,
 * but on a long video the playhead moves a pixel a second or less: nearly
 * every one of those frames would paint the picture already there. So a frame
 * that comes from the clock alone is skipped unless the playhead has reached
 * another device pixel. Everything else that changes the picture (a new
 * script, markers, the loop, colours, the pointer, a resize) asks for its
 * redraw outright, and nothing is skipped while the pointer is on
 * the bar or dragging it (`live`).
 */
export interface TimelineFrame {
  /** The playhead, in device pixels from the left. */
  px: number
  w: number
  h: number
  dpr: number
}

/** The playhead's device pixel for a time. */
export function playheadPixel(time: number, duration: number, width: number, dpr: number): number {
  if (!(duration > 0) || !(width > 0))
    return 0
  const x = Math.max(0, Math.min(width, (time / duration) * width))
  return Math.round(x * dpr)
}

/**
 * `last`: what the canvas shows, or null when it must be painted anyway (never
 * painted, or a redraw was asked for). `live`: the pointer is on the bar.
 */
export function shouldRedraw(last: TimelineFrame | null, next: TimelineFrame, live: boolean): boolean {
  if (live || !last)
    return true
  return last.px !== next.px || last.w !== next.w || last.h !== next.h || last.dpr !== next.dpr
}

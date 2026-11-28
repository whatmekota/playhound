/**
 * Where a phone's panels open (the phone layout, useCompactLayout). On the
 * player with something loaded, a tool panel or the player's "…" controls
 * sit beside the video instead of over it: under it upright, on its right
 * sideways, so loops, offsets and the like can be set while watching. Over
 * the other views, an empty player and phone fullscreen they still cover the
 * page as before.
 */

export interface PanelPlace {
  /** The phone layout. */
  compact: boolean
  onPlayer: boolean
  /** A video or audio file is loaded. */
  loaded: boolean
  /** Phone fullscreen: the player alone, its sheet over the video. */
  fullscreen: boolean
  /** The script editor is docked under the video (development only on a phone). */
  editor: boolean
}

/** Whether panels open beside the video rather than over the page. */
export function panelsBeside(s: PanelPlace): boolean {
  return s.compact && s.onPlayer && s.loaded && !s.fullscreen && !s.editor
}

/** The most of the screen's height the video keeps above a panel, upright. */
export const VIDEO_STRIP_MAX = 0.42
/** Below this a picture is too small to be worth keeping (CSS px). */
export const VIDEO_STRIP_MIN = 140

/**
 * Upright, the height the video keeps above a panel: its own shape across the
 * full width, but never more than VIDEO_STRIP_MAX of the screen, so the panel
 * has room. A shape not known yet (or nonsense) counts as 16:9.
 */
export function videoStripHeight(width: number, height: number, aspect: number): number {
  const ar = Number.isFinite(aspect) && aspect > 0.2 && aspect < 8 ? aspect : 16 / 9
  const cap = height * VIDEO_STRIP_MAX
  return Math.round(Math.max(Math.min(VIDEO_STRIP_MIN, cap), Math.min(width / ar, cap)))
}

/**
 * The scroll that puts an item in the middle of a strip scrolling sideways
 * (the chapter chips), kept within what the strip can scroll.
 */
export function centredScroll(itemLeft: number, itemWidth: number, viewWidth: number, scrollWidth: number): number {
  const max = Math.max(0, scrollWidth - viewWidth)
  return Math.round(Math.min(max, Math.max(0, itemLeft - (viewWidth - itemWidth) / 2)))
}

/**
 * Interface size "Auto": the zoom for the screen the window is on, from its
 * size in Windows' (or macOS's) own scaled pixels. A screen the system
 * already scales to about 1080p or 1440p (and an ultrawide) stays at 100%,
 * since the rest of the system looks that size too; one it leaves much
 * larger (a 4K screen at 100%) gets the app larger, so text isn't tiny.
 */

export const SCALES = [1, 1.25, 1.5, 1.75, 2]

/** The size for a screen of `width` × `height` scaled pixels. */
export function autoZoom(size) {
  const w = Number(size?.width) || 0
  const h = Number(size?.height) || 0
  if (!w || !h)
    return 1
  const want = 0.85 * Math.min(w / 1920, h / 1080)
  return SCALES.filter(s => s <= want + 1e-9).at(-1) ?? 1
}

/**
 * Saved media walls and slideshows, and how their pictures come back.
 *
 * A tile's or a slide's picture comes from one of three places, and each
 * comes back differently after playhound restarts:
 *
 * - YouTube: the video's id, kept as it is.
 * - The library: its path and name (LibraryRef). The playable URL is made
 *   again from the library's own file every session (a blob: URL on the
 *   desktop, the media server's address on Android), so it is never stored.
 * - Your disk (the file picker or a drop): an object URL, which only lives
 *   until playhound closes. It is kept for as long as that URL works, and
 *   counted as gone after a restart, so the user can be told.
 *
 * Pure, so the rules are tested; the stores do the storing.
 */

/** A library video, as a saved setup remembers it. */
export interface LibraryRef {
  /** From its library folder down: "Videos/sub/clip.mp4". */
  path: string
  /** The file's name: "clip.mp4". */
  name: string
}

/** What every tile, slide and overlay has in common. */
export interface MediaRef {
  type: 'image' | 'video' | 'youtube'
  /** The playable URL; the video id for YouTube; '' while a library item waits for the library. */
  src: string
  lib?: LibraryRef
}

export type Origin = 'youtube' | 'library' | 'disk'

export function originOf(i: MediaRef): Origin {
  return i.type === 'youtube' ? 'youtube' : i.lib ? 'library' : 'disk'
}

/** Whether an item can be written down for good (not one from the disk). */
export const lasts = (i: MediaRef) => originOf(i) !== 'disk'

/** An item as written down: a library item's URL is left out, it's made again next time. */
export function storable<T extends MediaRef>(i: T): T {
  return i.lib ? { ...i, src: '' } : { ...i }
}

/**
 * Saved items back again. Disk items come back while their URL still works
 * (`alive`), which is only ever until playhound closes; the rest are counted.
 */
export function revive<T extends MediaRef>(saved: readonly T[], alive: (url: string) => boolean): { items: T[], dropped: T[] } {
  const items: T[] = []
  const dropped: T[] = []
  for (const s of saved) {
    if (originOf(s) === 'disk' && !(s.src && alive(s.src)))
      dropped.push(s)
    else
      items.push(storable(s))
  }
  return { items, dropped }
}

/**
 * The library's video for a saved reference: by its path, else by its name
 * (the file moved within the folder, or the folder was added again).
 */
export function findByRef<T extends { path: string, name: string }>(videos: readonly T[], ref: LibraryRef): T | null {
  return videos.find(v => v.path === ref.path) ?? videos.find(v => v.name === ref.name) ?? null
}

/** "1 picture", "2 clips", "2 pictures and 1 clip"; for videos and YouTube alike, "clip". */
export function mediaCount(items: readonly Pick<MediaRef, 'type'>[]): string {
  const pics = items.filter(i => i.type === 'image').length
  const clips = items.length - pics
  const parts = [
    pics ? `${pics} picture${pics === 1 ? '' : 's'}` : '',
    clips ? `${clips} clip${clips === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  return parts.join(' and ')
}

export interface SetupBase {
  id: string
  name: string
  savedAt: number
}

/** A stored list of setups, keeping only entries that look whole. */
export function parseSetups<T extends SetupBase>(raw: unknown, whole: (x: Record<string, unknown>) => boolean): T[] {
  if (!Array.isArray(raw))
    return []
  return raw.filter((x): x is T => !!x && typeof x === 'object'
    && typeof x.id === 'string' && typeof x.name === 'string' && Array.isArray(x.items)
    && whole(x as Record<string, unknown>))
}

/** A name not already taken: "Evening", then "Evening 2", "Evening 3"… */
export function freeName(name: string, taken: readonly string[]): string {
  const base = name.trim() || 'Untitled'
  const used = new Set(taken.map(t => t.trim().toLowerCase()))
  if (!used.has(base.toLowerCase()))
    return base
  let n = 2
  while (used.has(`${base} ${n}`.toLowerCase()))
    n++
  return `${base} ${n}`
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A wall laid out on a bigger screen, made to fit this one: scaled down as
 * a whole (never up), so it keeps its look instead of spilling off the edge.
 */
export function fitLayout<T extends Box>(items: readonly T[], bounds: { w: number, h: number }, margin = 8): T[] {
  if (!items.length || bounds.w <= 0 || bounds.h <= 0)
    return items.map(i => ({ ...i }))
  const right = Math.max(...items.map(i => i.x + i.width))
  const bottom = Math.max(...items.map(i => i.y + i.height))
  const s = Math.min(1, (bounds.w - margin) / right, (bounds.h - margin) / bottom)
  if (s >= 1)
    return items.map(i => ({ ...i }))
  return items.map(i => ({
    ...i,
    x: Math.round(i.x * s),
    y: Math.round(i.y * s),
    width: Math.round(i.width * s),
    height: Math.round(i.height * s),
  }))
}

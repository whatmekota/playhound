import type { LibraryRef, MediaRef } from '~/lib/mediaSetups'
import type { VideoEntry } from '~/stores/libraryStore'
import { effectScope, watch } from 'vue'
import { findByRef } from '~/lib/mediaSetups'
import { useLibraryStore } from '~/stores/libraryStore'

/**
 * Library videos on the media wall and in the slideshow.
 *
 * They are remembered by path and name, never by URL: the URL is made from
 * the library's own file each session, the way the player opens it
 * (URL.createObjectURL: a blob: URL on the desktop, the media server's
 * address for an Android folder's file, see android/nativeFile.ts).
 */

/** One URL per file for the session, shared by every tile and slide that shows it. */
const urls = new WeakMap<File, string>()

/** What the pickers offer: videos from the library's folders (not audio tracks, not a plugin's streams). */
export function pickable(e: VideoEntry): boolean {
  return e.kind !== 'audio' && !e.remote
}

export function refOf(e: VideoEntry): LibraryRef {
  return { path: e.path, name: e.name }
}

/** A playable URL for a library video; null when its file can't be read now. */
export function libraryUrl(e: VideoEntry): string | null {
  let url = urls.get(e.file)
  if (!url) {
    try {
      url = URL.createObjectURL(e.file)
    }
    catch {
      // Android's media server not running (yet).
      return null
    }
    urls.set(e.file, url)
  }
  return url
}

/** The URL for a saved library item, if the library has it now. */
export function resolveLibraryRef(ref: LibraryRef): string | null {
  const e = findByRef(useLibraryStore().videos.filter(pickable), ref)
  return e ? libraryUrl(e) : null
}

/**
 * Whether the library has been read, so a video it doesn't list is gone
 * rather than still on its way (the folder restoring, or waiting for the
 * desktop's permission prompt).
 */
export function libraryOpen(): boolean {
  const lib = useLibraryStore()
  return !lib.restoring && !lib.scanning && !lib.needsReconnect && lib.videos.some(pickable)
}

/**
 * Fill in the URL of every library item still waiting for one. Returns how
 * many are still waiting afterwards.
 */
export function fillLibraryUrls<T extends MediaRef>(items: readonly T[], set: (item: T, src: string) => void): number {
  let waiting = 0
  for (const i of items) {
    if (!i.lib || i.src)
      continue
    const src = resolveLibraryRef(i.lib)
    if (src)
      set(i, src)
    else
      waiting++
  }
  return waiting
}

const listeners = new Set<() => void>()
let scope: ReturnType<typeof effectScope> | null = null

/**
 * Call `fn` now and every time the library is read again, for the rest of
 * the session: library items saved last time get their URLs once it opens.
 */
export function onLibraryRead(fn: () => void) {
  listeners.add(fn)
  if (!scope) {
    // Detached: whichever component asked first may come and go.
    scope = effectScope(true)
    scope.run(() => {
      const lib = useLibraryStore()
      watch(() => [lib.loadedAt, lib.videos.length], () => {
        for (const f of listeners)
          f()
      })
    })
  }
  fn()
}

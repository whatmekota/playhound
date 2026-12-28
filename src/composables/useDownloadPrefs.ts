import type { RouteMode } from '~/lib/downloadRoutes'
import { useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'
import { cleanRouteMode } from '~/lib/downloadRoutes'
import { KEYS } from '~/lib/persist'

/**
 * How downloads go, set at the top of the Downloads page:
 *
 * - threads: connections per download, 1 to 6. The backend gives each
 *   download this many of its own, each kept open for all its pieces, end to
 *   end to the host. Where the page downloads, the browser keeps at most six
 *   open to the local proxy's address, for all downloads together.
 * - maxActive: videos downloading at the same time, 1 to 5; the rest wait
 *   their turn in the list.
 * - speedLimit: bytes a second for every download together, 0 for none.
 * - route: automatic (the fastest when a download starts, kept), one route
 *   only (via:<id>), or every route at once (downloadRoutes.ts). A download
 *   can have its own, set on its card.
 * - chunkSize: the most one connection asks for at a time, 16 MiB to 16 GiB.
 *   A piece is min(chunk size, an even share of what is left), so every
 *   connection has work: 4 connections and 10 GB at 5 GB chunks are 4 pieces
 *   of 2.5 GB. For downloads the backend makes (server/downloads.mjs), which
 *   write each piece where it belongs. Where the page downloads itself (the
 *   Android app, a folder outside the library) pieces stay small: it writes
 *   in order, holding later pieces in memory, and big ones would stall it.
 */

export interface DownloadPrefs {
  threads: number
  maxActive: number
  speedLimit: number
  route: RouteMode
  chunkSize: number
  /** Check each file when it has come (spot re-reads, the host's checksum, a look inside); false skips all but "every byte came". */
  verify: boolean
  /** A finished VR video gets the tag headset players read (`_180_LR`), with its scripts. */
  vrNames: boolean
  /**
   * Pause downloads: nothing downloads while it is on. Not Pause all: each
   * download keeps its own state, and they go on as they were when it is off.
   */
  paused: boolean
}

export const MAX_THREADS = 6
export const MAX_ACTIVE = 5
const MiB = 1024 * 1024
export const MIN_CHUNK = 16 * MiB
export const MAX_CHUNK = 16 * 1024 * MiB
// One field a line: unplugin-auto-import reads names after a comma on an `export` line as more exports.
export const DOWNLOAD_DEFAULTS: DownloadPrefs = {
  threads: 4,
  maxActive: 2,
  speedLimit: 0,
  route: 'auto',
  chunkSize: 500 * MiB,
  verify: true,
  vrNames: true,
  paused: false,
}

function whole(v: unknown, min: number, max: number, fallback: number) {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** A saved or typed value made sound: numbers in range, a known route. */
export function cleanPrefs(raw: Partial<DownloadPrefs> | null | undefined): DownloadPrefs {
  const p = raw ?? {}
  return {
    threads: whole(p.threads, 1, MAX_THREADS, DOWNLOAD_DEFAULTS.threads),
    maxActive: whole(p.maxActive, 1, MAX_ACTIVE, DOWNLOAD_DEFAULTS.maxActive),
    speedLimit: whole(p.speedLimit, 0, 10 * 1024 ** 3, 0),
    route: cleanRouteMode(p.route),
    chunkSize: whole(p.chunkSize, MIN_CHUNK, MAX_CHUNK, DOWNLOAD_DEFAULTS.chunkSize),
    verify: p.verify !== false,
    vrNames: p.vrNames !== false,
    paused: p.paused === true,
  }
}

const stored = useLocalStorage<DownloadPrefs>(KEYS.downloadPrefs.key, { ...DOWNLOAD_DEFAULTS }, { mergeDefaults: true })

/** The settings, always sound; set a field to change it. */
export const downloadPrefs = computed(() => cleanPrefs(stored.value))

export function setDownloadPrefs(change: Partial<DownloadPrefs>) {
  stored.value = cleanPrefs({ ...stored.value, ...change })
}
